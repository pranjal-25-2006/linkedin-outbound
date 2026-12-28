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
const SUMS = `COUNT(*) invited, COALESCE(SUM(r.accepted),0) accepted, COALESCE(SUM(r.replied),0) replied, COALESCE(SUM(r.meeting),0) meetings, COALESCE(SUM(r.won),0) won,
  COALESCE(SUM(CASE WHEN r.won THEN l.deal_value ELSE 0 END),0) won_value`

export function funnel(db: DB, s: Slice) {
  const [cte, p] = cohort(s)
  return db.get(`${cte} SELECT ${SUMS} FROM reached r JOIN leads l ON l.id=r.lead_id`, ...p)!
}

export function analytics(db: DB, s: Slice) {
  const [cte, p] = cohort(s)
  const by = (select: string, join: string, group: string) =>
    db.all(`${cte} SELECT ${select}, ${SUMS} FROM reached r JOIN leads l ON l.id=r.lead_id ${join} GROUP BY ${group} ORDER BY invited DESC`, ...p)
  const w = ['at>=?', 'at<?'], q: Param[] = [s.from, s.to]
  if (s.campaign) { w.push('campaign_id=?'); q.push(s.campaign) }
  if (s.sender) { w.push('sender_id=?'); q.push(s.sender) }
  const weeks: Row[] = []
  for (let t = startOfWeek(s.from); t < s.to; t += 7 * DAY) weeks.push({ week: t, invite: 0, accept: 0, reply: 0 })
  const base = startOfWeek(s.from)
  for (const r of db.all(`SELECT CAST((at-?)/? AS INTEGER) k, type, COUNT(*) n FROM events WHERE type IN ('invite','accept','reply') AND ${w.join(' AND ')} GROUP BY k, type`, base, 7 * DAY, ...q)) {
    if (weeks[r.k]) weeks[r.k]![r.type] = r.n
  }
  return {
    from: s.from, to: s.to,
    funnel: funnel(db, s),
    weeks,
    campaigns: by('c.id, c.name', 'JOIN campaigns c ON c.id=r.campaign_id', 'c.id'),
    senders: by('n.id, n.name', 'JOIN senders n ON n.id=r.sender_id', 'n.id'),
    industries: by('l.industry name', '', 'l.industry'),
    seniorities: by('l.seniority name', '', 'l.seniority'),
    intents: db.all(`${cte} SELECT v.first_intent intent, COUNT(*) n FROM reached r JOIN conversations v ON v.enrollment_id=r.enrollment_id WHERE r.replied GROUP BY v.first_intent ORDER BY n DESC`, ...p),
  }
}

export const pipeline = (db: DB) => db.all(`SELECT l.id, l.first_name, l.last_name, l.title, l.company, l.stage, l.stage_at, l.deal_value, l.score, v.intent
  FROM leads l LEFT JOIN conversations v ON v.lead_id=l.id
  WHERE l.stage IN ('meeting','proposal','won','lost') OR (l.stage='replied' AND l.suppressed=0 AND v.intent IN ('interested','question','referral'))
  ORDER BY l.stage_at DESC`)

export function overview(db: DB, now: number) {
  const day = startOfDay(now - 1)
  const count = (sql: string, ...p: Param[]) => db.get<{ n: number }>(sql, ...p)!.n
  return {
    today: Object.fromEntries(db.all('SELECT type, COUNT(*) n FROM events WHERE at>=? AND at<=? GROUP BY type', day, now).map((r) => [r.type, r.n])),
    unread: count(`SELECT COUNT(*) n FROM conversations WHERE state='open' AND unread=1`),
    waiting: db.all(`SELECT v.*, l.first_name, l.last_name, l.title, l.company,
        (SELECT body FROM messages m WHERE m.lead_id=l.id AND m.direction='in' ORDER BY m.at DESC LIMIT 1) last
      FROM conversations v JOIN leads l ON l.id=v.lead_id WHERE v.state='open' AND v.intent IN ('interested','question','referral')
      ORDER BY CASE v.intent WHEN 'interested' THEN 0 WHEN 'question' THEN 1 ELSE 2 END, v.last_at LIMIT 6`),
    waiting_total: count(`SELECT COUNT(*) n FROM conversations WHERE state='open' AND intent IN ('interested','question','referral')`),
    open_value: count(`SELECT COALESCE(SUM(deal_value),0) n FROM leads WHERE stage IN ('meeting','proposal')`),
    open_deals: count(`SELECT COUNT(*) n FROM leads WHERE stage IN ('meeting','proposal')`),
    unassigned: count(`SELECT COUNT(*) n FROM leads l WHERE l.stage='new' AND l.suppressed=0 AND NOT EXISTS (SELECT 1 FROM enrollments e WHERE e.lead_id=l.id)`),
    month: funnel(db, { from: now - 30 * DAY, to: now + 1, campaign: 0, sender: 0 }),
  }
}
