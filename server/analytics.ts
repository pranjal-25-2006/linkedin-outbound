import type { DB, Param, Row } from './db.ts'
import { DAY, startOfDay, startOfWeek } from './domain/time.ts'

export interface Slice { from: number; to: number; campaign: number; sender: number }

/** Everything about people is a cohort: leads INVITED in the period, and how far those same leads got.
 *  Counting replies in a period against invitations in the same period mixes different people and flatters or punishes a busy week. */
function cohort(s: Slice): [string, Param[]] {
  const w = [`i.type='invite'`, 'i.at>=?', 'i.at<?'], p: Param[] = [s.from, s.to]
  if (s.campaign) { w.push('i.campaign_id=?'); p.push(s.campaign) }
  if (s.sender) { w.push('i.sender_id=?'); p.push(s.sender) }
  return [`WITH reached AS (
    SELECT i.enrollment_id, i.lead_id, i.campaign_id, i.sender_id,
      EXISTS(SELECT 1 FROM events x WHERE x.enrollment_id=i.enrollment_id AND x.type='accept') accepted,
      EXISTS(SELECT 1 FROM events x WHERE x.enrollment_id=i.enrollment_id AND x.type='reply') replied,
      EXISTS(SELECT 1 FROM events x WHERE x.enrollment_id=i.enrollment_id AND x.type='meeting') meeting,
      EXISTS(SELECT 1 FROM events x WHERE x.enrollment_id=i.enrollment_id AND x.type='won') won
    FROM events i WHERE ${w.join(' AND ')})`, p]
}
const SUMS = `COUNT(*) invited, COUNT(*) FILTER (WHERE r.accepted) accepted, COUNT(*) FILTER (WHERE r.replied) replied, COUNT(*) FILTER (WHERE r.meeting) meetings, COUNT(*) FILTER (WHERE r.won) won,
  COALESCE(SUM(l.deal_value) FILTER (WHERE r.won), 0) won_value`

export async function funnel(db: DB, s: Slice) {
  const [cte, p] = cohort(s)
  return (await db.get(`${cte} SELECT ${SUMS} FROM reached r JOIN leads l ON l.id=r.lead_id`, ...p))!
}

export async function analytics(db: DB, s: Slice) {
  const [cte, p] = cohort(s)
  const by = (select: string, join: string, group: string) =>
    db.all(`${cte} SELECT ${select}, ${SUMS} FROM reached r JOIN leads l ON l.id=r.lead_id ${join} GROUP BY ${group} ORDER BY invited DESC, 1`, ...p)
  const w = ['at>=?', 'at<?'], q: Param[] = [s.from, s.to]
  if (s.campaign) { w.push('campaign_id=?'); q.push(s.campaign) }
  if (s.sender) { w.push('sender_id=?'); q.push(s.sender) }
  const base = startOfWeek(s.from)
  const [all, activity, campaigns, senders, industries, seniorities, matrix, intents] = await Promise.all([
    funnel(db, s),
    db.all(`SELECT (at-?::bigint)/?::bigint k, type, COUNT(*) n FROM events WHERE type IN ('invite','accept','reply','meeting') AND ${w.join(' AND ')} GROUP BY 1, 2`, base, 7 * DAY, ...q),
    by('c.id, c.name', 'JOIN campaigns c ON c.id=r.campaign_id', 'c.id'),
    by('n.id, n.name', 'JOIN senders n ON n.id=r.sender_id', 'n.id'),
    by('l.industry AS name', '', 'l.industry'),
    by('l.seniority AS name', '', 'l.seniority'),
    by('l.industry, l.seniority', '', 'l.industry, l.seniority'),
    db.all(`${cte} SELECT v.first_intent intent, COUNT(*) n FROM reached r JOIN conversations v ON v.enrollment_id=r.enrollment_id WHERE r.replied GROUP BY 1 ORDER BY n DESC, 1`, ...p),
  ])
  const weeks: Row[] = []
  for (let t = base; t < s.to; t += 7 * DAY) weeks.push({ week: t, invite: 0, accept: 0, reply: 0, meeting: 0 })
  for (const r of activity) if (weeks[r.k]) weeks[r.k]![r.type] = r.n
  return { from: s.from, to: s.to, funnel: all, weeks, campaigns, senders, industries, seniorities, matrix, intents }
}

export const pipeline = (db: DB) => db.all(`SELECT l.id, l.first_name, l.last_name, l.title, l.company, l.stage, l.stage_at, l.deal_value, l.score, v.intent
  FROM leads l LEFT JOIN conversations v ON v.lead_id=l.id
  WHERE l.stage IN ('meeting','proposal','won','lost') OR (l.stage='replied' AND NOT l.suppressed AND v.intent IN ('interested','question','referral'))
  ORDER BY l.stage_at DESC, l.id`)

const WARM = `('interested','question','referral')`
const DAILY = ['invite', 'accept', 'message', 'reply', 'warm', 'meeting', 'won'] as const

/** The dashboard. `days` covers the chosen period, the one before it for comparison, and a week more so a 7-day average has a full week behind every point. */
export async function overview(db: DB, now: number, f: { days: number; campaign: number; sender: number }) {
  const to = startOfDay(now) + DAY, from = to - f.days * DAY, start = from - (f.days + 6) * DAY
  const slice = { from, to, campaign: f.campaign, sender: f.sender }
  const [cte, p] = cohort(slice)
  const w = ['e.at>=?', 'e.at<?'], q: Param[] = [start, to]
  if (f.campaign) { w.push('e.campaign_id=?'); q.push(f.campaign) }
  if (f.sender) { w.push('e.sender_id=?'); q.push(f.sender) }
  const base = startOfWeek(to - 1) - 11 * 7 * DAY
  const [counts, waiting, reached, activity, intents, stages, trends, recent] = await Promise.all([
    db.get(`SELECT
      (SELECT COUNT(*) FROM conversations WHERE state='open' AND intent IN ${WARM}) waiting_total,
      (SELECT COALESCE(SUM(deal_value),0) FROM leads WHERE stage IN ('meeting','proposal')) open_value,
      (SELECT COUNT(*) FROM leads WHERE stage IN ('meeting','proposal')) open_deals,
      (SELECT MIN(at) FROM events) first_event,
      (SELECT COUNT(*) FROM leads l WHERE l.stage='new' AND NOT l.suppressed AND NOT EXISTS (SELECT 1 FROM enrollments e WHERE e.lead_id=l.id)) unassigned`),
    db.all(`SELECT v.*, l.first_name, l.last_name, l.title, l.company,
        (SELECT body FROM messages m WHERE m.lead_id=l.id AND m.direction='in' ORDER BY m.at DESC LIMIT 1) last
      FROM conversations v JOIN leads l ON l.id=v.lead_id WHERE v.state='open' AND v.intent IN ${WARM}
      ORDER BY CASE v.intent WHEN 'interested' THEN 0 WHEN 'question' THEN 1 ELSE 2 END, v.last_at LIMIT 5`),
    funnel(db, slice),
    db.all(`SELECT (e.at-?::bigint)/?::bigint k, e.type, COUNT(*) n, COUNT(*) FILTER (WHERE e.type='reply' AND v.first_intent IN ${WARM}) warm
      FROM events e LEFT JOIN conversations v ON v.enrollment_id=e.enrollment_id
      WHERE e.type IN ('invite','accept','message','reply','meeting','won') AND ${w.join(' AND ')} GROUP BY 1, 2`, start, DAY, ...q),
    db.all(`${cte} SELECT v.first_intent intent, COUNT(*) n FROM reached r JOIN conversations v ON v.enrollment_id=r.enrollment_id WHERE r.replied GROUP BY 1 ORDER BY n DESC, 1`, ...p),
    db.all(`SELECT stage, COUNT(*) n, COALESCE(SUM(deal_value),0) value FROM leads WHERE stage IN ('meeting','proposal','won') GROUP BY stage`),
    db.all(`SELECT campaign_id, (at-?::bigint)/?::bigint k, COUNT(*) n FROM events WHERE type='accept' AND at>=? AND campaign_id IS NOT NULL GROUP BY 1, 2`, base, 7 * DAY, base),
    db.all(`SELECT e.id, e.at, e.type, e.lead_id, l.first_name, l.last_name, l.company, s.name sender FROM events e JOIN leads l ON l.id=e.lead_id LEFT JOIN senders s ON s.id=e.sender_id
      WHERE e.type IN ('reply','meeting','proposal','won') ORDER BY e.at DESC, e.id DESC LIMIT 6`),
  ])
  const days: Row[] = []
  for (let t = start; t < to; t += DAY) days.push({ day: t, ...Object.fromEntries(DAILY.map((k) => [k, 0])) })
  for (const r of activity) { days[r.k]![r.type] = r.n; if (r.type === 'reply') days[r.k]!.warm = r.warm }
  const trend: Record<number, number[]> = {}
  for (const r of trends) if (r.k < 12) (trend[r.campaign_id] ??= Array(12).fill(0))[r.k] = r.n
  return { ...counts, period: f.days, waiting, funnel: reached, days, intents, stages, trend, recent }
}
