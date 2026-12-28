import { z } from 'zod'
import { insertMany, setting, updateMany, type DB, type Param, type Row } from './db.ts'
import { DEFAULT_RULES, scoreLead, seniorityOf, type ScoreRules } from './domain/score.ts'
import { mapHeaders, parseCsv, toCsv } from './domain/csv.ts'
import { ApiError } from './errors.ts'
import { STAGES } from './world.ts'

export const rules = (db: DB): Promise<ScoreRules> => setting(db, 'score_rules', DEFAULT_RULES)

export const LeadQuery = z.object({
  q: z.string().max(100).default(''),
  stage: z.enum(STAGES).or(z.literal('')).default(''),
  industry: z.string().max(60).default(''),
  seniority: z.string().max(20).default(''),
  tag: z.string().max(40).default(''),
  campaign: z.coerce.number().int().min(0).max(2_147_483_647).default(0),
  min_score: z.coerce.number().int().min(0).max(100).default(0),
  available: z.enum(['', '1']).default(''),
  suppressed: z.enum(['', '1']).default(''),
  sort: z.enum(['score', 'name', 'company', 'recent']).default('score'),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  per: z.coerce.number().int().min(1).max(100).default(25),
})
export type LeadQuery = z.infer<typeof LeadQuery>

function where(f: LeadQuery): [string, Param[]] {
  const w = ['l.suppressed=?'], p: Param[] = [!!f.suppressed]
  if (f.q) {
    const like = `%${f.q.replace(/[\\%_]/g, '\\$&')}%`
    w.push(`(l.first_name||' '||l.last_name ILIKE ? OR l.company ILIKE ? OR l.title ILIKE ?)`)
    p.push(like, like, like)
  }
  if (f.stage) { w.push('l.stage=?'); p.push(f.stage) }
  if (f.industry) { w.push('l.industry=?'); p.push(f.industry) }
  if (f.seniority) { w.push('l.seniority=?'); p.push(f.seniority) }
  if (f.tag) { w.push('?=ANY(l.tags)'); p.push(f.tag) }
  if (f.min_score) { w.push('l.score>=?'); p.push(f.min_score) }
  if (f.campaign) { w.push('EXISTS (SELECT 1 FROM enrollments e WHERE e.lead_id=l.id AND e.campaign_id=?)'); p.push(f.campaign) }
  if (f.available) w.push(`l.stage IN ('new','contacted') AND NOT EXISTS (SELECT 1 FROM enrollments e WHERE e.lead_id=l.id AND e.state IN ('active','waiting'))`)
  return [w.join(' AND '), p]
}
const ORDER = { score: 'l.score DESC, l.id', name: 'l.first_name, l.last_name, l.id', company: 'l.company, l.id', recent: 'l.stage_at DESC, l.id' }
const COLS = `l.*, (SELECT c.name FROM enrollments e JOIN campaigns c ON c.id=e.campaign_id WHERE e.lead_id=l.id ORDER BY e.id DESC LIMIT 1) campaign`

export async function listLeads(db: DB, f: LeadQuery) {
  const [w, p] = where(f)
  const [total, rows] = await Promise.all([
    db.get(`SELECT COUNT(*) n FROM leads l WHERE ${w}`, ...p),
    db.all(`SELECT ${COLS} FROM leads l WHERE ${w} ORDER BY ${ORDER[f.sort]} LIMIT ? OFFSET ?`, ...p, f.per, (f.page - 1) * f.per),
  ])
  return { total: total!.n as number, page: f.page, per: f.per, rows }
}
export async function matchingIds(db: DB, f: LeadQuery) {
  const [w, p] = where(f)
  return (await db.all<{ id: number }>(`SELECT l.id FROM leads l WHERE ${w} ORDER BY ${ORDER[f.sort]} LIMIT 5000`, ...p)).map((r) => r.id)
}
export async function exportCsv(db: DB, f: LeadQuery) {
  const cols = ['first_name', 'last_name', 'title', 'company', 'industry', 'company_size', 'location', 'profile_url', 'score', 'stage', 'campaign', 'tags']
  const [w, p] = where(f)
  const rows = await db.all(`SELECT ${COLS} FROM leads l WHERE ${w} ORDER BY ${ORDER[f.sort]}`, ...p)
  return toCsv([cols, ...rows.map((r) => cols.map((c) => (c === 'tags' ? r.tags.join('; ') : r[c] ?? '')))])
}
export async function facets(db: DB) {
  const r = await db.get(`SELECT COALESCE((SELECT json_agg(DISTINCT industry) FROM leads), '[]') industries, COALESCE((SELECT json_agg(DISTINCT seniority) FROM leads), '[]') seniorities,
    COALESCE((SELECT json_agg(DISTINCT x) FROM leads, unnest(tags) x), '[]') tags`)
  return { tags: r!.tags as string[], industries: r!.industries as string[], seniorities: r!.seniorities as string[] }
}

export async function getLead(db: DB, id: number): Promise<Row> {
  const [l, r, notes, messages, conversation, enrollments, events] = await Promise.all([
    db.get('SELECT * FROM leads WHERE id=?', id),
    rules(db),
    db.all('SELECT * FROM notes WHERE lead_id=? ORDER BY at DESC, id DESC', id),
    db.all('SELECT * FROM messages WHERE lead_id=? ORDER BY at, id', id),
    db.get('SELECT * FROM conversations WHERE lead_id=?', id),
    db.all('SELECT e.*, c.name campaign, s.name sender FROM enrollments e JOIN campaigns c ON c.id=e.campaign_id JOIN senders s ON s.id=e.sender_id WHERE e.lead_id=? ORDER BY e.id DESC', id),
    db.all('SELECT v.id, v.at, v.type, s.name sender, c.name campaign FROM events v LEFT JOIN senders s ON s.id=v.sender_id LEFT JOIN campaigns c ON c.id=v.campaign_id WHERE v.lead_id=? ORDER BY v.at DESC, v.id DESC', id),
  ])
  if (!l) throw new ApiError(404, 'That lead no longer exists.')
  return { ...l, fit: scoreLead(l as any, r), notes, messages, conversation: conversation ?? null, enrollments, events }
}

const cleanUrl = (u: string) => {
  const s = u.trim().replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase()
  return s && !/^https?:\/\//.test(s) ? `https://${s}` : s.replace(/^http:/, 'https:')
}

/** `dry` returns the same report without saving, for the preview. */
export async function importCsv(db: DB, text: string, now: number, dry: boolean) {
  const [head, ...body] = parseCsv(text)
  if (!head || !body.length) throw new ApiError(400, 'That file has no rows under its header.')
  if (body.length > 5000) throw new ApiError(400, 'Import up to 5,000 rows at a time.')
  const map = mapHeaders(head)
  const missing = [!('name' in map) && !('first_name' in map) && 'name', !('company' in map) && 'company', !('title' in map) && 'title', !('profile_url' in map) && 'profile URL'].filter(Boolean)
  if (missing.length) throw new ApiError(400, `Missing column: ${missing.join(', ')}.`)
  const r = await rules(db)
  const urls = 'profile_url' in map ? body.map((c) => cleanUrl(c[map.profile_url!] ?? '')) : []
  const seen = new Set((await db.all<{ profile_url: string }>('SELECT profile_url FROM leads WHERE profile_url = ANY(?::text[])', urls)).map((l) => l.profile_url))
  const errors: { row: number; reason: string }[] = []
  const good: Row[] = []
  let duplicates = 0
  body.forEach((cells, i) => {
    const at = (f: string) => (f in map ? (cells[map[f]!] ?? '').trim() : '')
    const [first, ...rest] = (at('first_name') ? `${at('first_name')} ${at('last_name')}` : at('name')).trim().split(/\s+/)
    const url = cleanUrl(at('profile_url'))
    const why = !first ? 'no name' : !at('company') ? 'no company' : !at('title') ? 'no title' : !/^https:\/\/[^\s/]+\.[^\s/]+\/\S+$/.test(url) ? 'profile URL is not a link' : ''
    if (why) { errors.push({ row: i + 2, reason: why }); return }
    if (seen.has(url)) { duplicates++; return }
    seen.add(url)
    const l = { first_name: first!, last_name: rest.join(' '), title: at('title'), seniority: seniorityOf(at('title')), company: at('company'), industry: at('industry') || 'Unknown', company_size: Math.min(10_000_000, parseInt(at('company_size').replace(/,/g, ''), 10) || 0), location: at('location') || 'Unknown', profile_url: url }
    good.push({ ...l, score: scoreLead(l, r).score })
  })
  if (!dry) await insertMany(db, 'leads', LEAD_COLS, good.map((l) => ({ ...l, source: 'CSV import', stage_at: now, created_at: now })), 'ON CONFLICT(profile_url) DO NOTHING')
  return { ready: good.length, duplicates, errors: errors.slice(0, 50), error_count: errors.length, preview: good.slice(0, 5), columns: Object.keys(map) }
}

export const LEAD_COLS = ['first_name', 'last_name', 'title', 'seniority', 'company', 'industry', 'company_size', 'location', 'profile_url', 'source', 'score', 'stage_at', 'created_at']

export async function rescore(db: DB, r: ScoreRules) {
  const leads = await db.all('SELECT id, seniority, industry, company_size, title FROM leads')
  await updateMany(db, 'leads', 'id', ['score'], leads.map((l) => ({ id: l.id, score: scoreLead(l as any, r).score })))
}
