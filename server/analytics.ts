import type { DB, Param, Row } from './db.ts'
import { DAY, startOfWeek } from './domain/time.ts'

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
  const [all, activity, campaigns, senders, industries, seniorities, intents] = await Promise.all([
    funnel(db, s),
    db.all(`SELECT (at-?::bigint)/?::bigint k, type, COUNT(*) n FROM events WHERE type IN ('invite','accept','reply') AND ${w.join(' AND ')} GROUP BY 1, 2`, base, 7 * DAY, ...q),
    by('c.id, c.name', 'JOIN campaigns c ON c.id=r.campaign_id', 'c.id'),
    by('n.id, n.name', 'JOIN senders n ON n.id=r.sender_id', 'n.id'),
    by('l.industry AS name', '', 'l.industry'),
    by('l.seniority AS name', '', 'l.seniority'),
    db.all(`${cte} SELECT v.first_intent intent, COUNT(*) n FROM reached r JOIN conversations v ON v.enrollment_id=r.enrollment_id WHERE r.replied GROUP BY 1 ORDER BY n DESC, 1`, ...p),
  ])
  const weeks: Row[] = []
  for (let t = base; t < s.to; t += 7 * DAY) weeks.push({ week: t, invite: 0, accept: 0, reply: 0 })
  for (const r of activity) if (weeks[r.k]) weeks[r.k]![r.type] = r.n
  return { from: s.from, to: s.to, funnel: all, weeks, campaigns, senders, industries, seniorities, intents }
}

export const pipeline = (db: DB) => db.all(`SELECT l.id, l.first_name, l.last_name, l.title, l.company, l.stage, l.stage_at, l.deal_value, l.score, v.intent
  FROM leads l LEFT JOIN conversations v ON v.lead_id=l.id
  WHERE l.stage IN ('meeting','proposal','won','lost') OR (l.stage='replied' AND NOT l.suppressed AND v.intent IN ('interested','question','referral'))
  ORDER BY l.stage_at DESC, l.id`)

export async function overview(db: DB, now: number) {
  const [counts, waiting, month] = await Promise.all([
    db.get(`SELECT
      (SELECT COUNT(*) FROM conversations WHERE state='open' AND intent IN ('interested','question','referral')) waiting_total,
      (SELECT COALESCE(SUM(deal_value),0) FROM leads WHERE stage IN ('meeting','proposal')) open_value,
      (SELECT COUNT(*) FROM leads WHERE stage IN ('meeting','proposal')) open_deals,
      (SELECT COUNT(*) FROM leads l WHERE l.stage='new' AND NOT l.suppressed AND NOT EXISTS (SELECT 1 FROM enrollments e WHERE e.lead_id=l.id)) unassigned`),
    db.all(`SELECT v.*, l.first_name, l.last_name, l.title, l.company,
        (SELECT body FROM messages m WHERE m.lead_id=l.id AND m.direction='in' ORDER BY m.at DESC LIMIT 1) last
      FROM conversations v JOIN leads l ON l.id=v.lead_id WHERE v.state='open' AND v.intent IN ('interested','question','referral')
      ORDER BY CASE v.intent WHEN 'interested' THEN 0 WHEN 'question' THEN 1 ELSE 2 END, v.last_at LIMIT 6`),
    funnel(db, { from: now - 30 * DAY, to: now + 1, campaign: 0, sender: 0 }),
  ])
  return { ...counts, waiting, month }
}
