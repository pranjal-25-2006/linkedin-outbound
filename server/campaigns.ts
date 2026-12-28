import { z } from 'zod'
import { insertMany, type DB, type Row } from './db.ts'
import { lint } from './domain/template.ts'
import { abVerdict } from './domain/stats.ts'
import { ApiError } from './errors.ts'

export const StepInput = z.object({
  type: z.enum(['visit', 'like', 'invite', 'message']),
  wait_days: z.number().int().min(0).max(60),
  variants: z.array(z.object({ body: z.string().max(8000) })).max(2),
})
export const CampaignInput = z.object({
  name: z.string().trim().min(1, 'Give the campaign a name.').max(80),
  goal: z.string().trim().max(200).default(''),
  sender_ids: z.array(z.number().int().min(0).max(2_147_483_647)).max(50),
  steps: z.array(StepInput).max(12),
})
export type CampaignInput = z.infer<typeof CampaignInput>

/** What stops a campaign from starting. Drafts can be saved with problems; they can't be started. */
export function problems(c: Pick<CampaignInput, 'steps' | 'sender_ids'>): string[] {
  const out: string[] = []
  const invites = c.steps.filter((s) => s.type === 'invite').length
  const firstInvite = c.steps.findIndex((s) => s.type === 'invite')
  if (!c.sender_ids.length) out.push('Choose at least one sender.')
  if (invites !== 1) out.push('A sequence needs exactly one invitation step.')
  c.steps.forEach((s, i) => {
    if (s.type === 'message' && (firstInvite < 0 || i < firstInvite)) out.push(`Step ${i + 1}: messages only reach connections, so the invitation has to come first.`)
    if (s.type === 'invite' || s.type === 'message') {
      const type = s.type
      if (type === 'message' && !s.variants.length) out.push(`Step ${i + 1}: write a message.`)
      s.variants.forEach((v, j) => lint(v.body, type).filter((x) => x.level === 'error').forEach((x) => out.push(`Step ${i + 1}${s.variants.length > 1 ? ` version ${'AB'[j]}` : ''}: ${x.text}`)))
    }
  })
  return out
}

const METRICS = `
  (SELECT COUNT(*) FROM enrollments e WHERE e.campaign_id=c.id) enrolled,
  (SELECT COUNT(*) FROM enrollments e WHERE e.campaign_id=c.id AND e.state IN ('active','waiting')) live,
  COALESCE((SELECT json_agg(sender_id ORDER BY sender_id) FROM campaign_senders x WHERE x.campaign_id=c.id), '[]') sender_ids,
  v.* FROM campaigns c CROSS JOIN LATERAL (SELECT
    COUNT(*) FILTER (WHERE type='invite') invited, COUNT(*) FILTER (WHERE type='accept') accepted, COUNT(*) FILTER (WHERE type='reply') replied,
    COUNT(*) FILTER (WHERE type='meeting') meetings, COUNT(*) FILTER (WHERE type='won') won FROM events WHERE campaign_id=c.id) v`

export const listCampaigns = (db: DB) =>
  db.all(`SELECT c.*, ${METRICS} ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 WHEN 'draft' THEN 2 ELSE 3 END, c.id DESC`)

export async function getCampaign(db: DB, id: number): Promise<Row> {
  const [c, steps, variants, states] = await Promise.all([
    db.get(`SELECT c.*, ${METRICS} WHERE c.id=?`, id),
    db.all(`SELECT s.*, (SELECT COUNT(*) FROM enrollments e WHERE e.campaign_id=s.campaign_id AND e.position=s.position AND e.state IN ('active','waiting')) waiting,
      (SELECT COUNT(*) FROM events v WHERE v.campaign_id=s.campaign_id AND v.step_id=s.id AND v.type=s.type) done FROM steps s WHERE s.campaign_id=? ORDER BY s.position`, id),
    db.all(`SELECT v.*, COUNT(e.id) FILTER (WHERE e.type=s.type) sent, COUNT(e.id) FILTER (WHERE e.type = CASE s.type WHEN 'invite' THEN 'accept' ELSE 'reply' END) hits
      FROM variants v JOIN steps s ON s.id=v.step_id LEFT JOIN events e ON e.campaign_id=s.campaign_id AND e.variant_id=v.id
      WHERE s.campaign_id=? AND NOT v.archived GROUP BY v.id ORDER BY v.label`, id),
    db.all('SELECT state, COUNT(*) n FROM enrollments WHERE campaign_id=? GROUP BY state', id),
  ])
  if (!c) throw new ApiError(404, 'That campaign no longer exists.')
  const full = steps.map((s) => {
    const own = variants.filter((v) => v.step_id === s.id)
    return { ...s, variants: own, verdict: abVerdict(own.map((v) => ({ label: v.label, sent: v.sent, hits: v.hits }))) }
  })
  return { ...c, steps: full, states, problems: problems({ sender_ids: c.sender_ids, steps: full as any }) }
}

async function writeSteps(db: DB, id: number, steps: CampaignInput['steps']) {
  for (const [i, s] of steps.entries()) {
    const step = (await db.get('INSERT INTO steps(campaign_id,position,type,wait_days) VALUES(?,?,?,?) RETURNING id', id, i, s.type, s.wait_days))!.id
    if (s.type === 'invite' || s.type === 'message') await insertMany(db, 'variants', ['step_id', 'label', 'body', 'archived'], s.variants.map((v, j) => ({ step_id: step, label: 'AB'[j], body: v.body, archived: false })))
  }
}
async function writeSenders(db: DB, id: number, ids: number[]) {
  const unique = [...new Set(ids)]
  await db.run('DELETE FROM campaign_senders WHERE campaign_id=?', id)
  if (await db.run('INSERT INTO campaign_senders SELECT ?::int, id FROM senders WHERE id = ANY(?::int[])', id, unique) < unique.length) throw new ApiError(400, 'One of those senders no longer exists.')
}

export function createCampaign(root: DB, input: CampaignInput, now: number): Promise<number> {
  return root.tx(async (db) => {
    const id = (await db.get('INSERT INTO campaigns(name,goal,created_at) VALUES(?,?,?) RETURNING id', input.name, input.goal, now))!.id
    await writeSteps(db, id, input.steps)
    await writeSenders(db, id, input.sender_ids)
    return id
  })
}

export function updateCampaign(root: DB, id: number, input: CampaignInput) {
  return root.tx(async (db) => {
    const c = await getCampaign(db, id)
    if (c.status === 'completed') throw new ApiError(409, 'A finished campaign can\'t be edited. Duplicate it instead.')
    if (c.status === 'active') throw new ApiError(409, 'Pause the campaign before you edit it.')
    await db.run('UPDATE campaigns SET name=?, goal=? WHERE id=?', input.name, input.goal, id)
    await writeSenders(db, id, input.sender_ids)
    if (c.status === 'draft') {
      await db.run('DELETE FROM steps WHERE campaign_id=?', id)
      await writeSteps(db, id, input.steps)
      return
    }
    // Leads are part-way through a paused sequence, so its shape is fixed. Wording and waits can change.
    if (input.steps.length !== c.steps.length || input.steps.some((s, i) => s.type !== c.steps[i].type)) {
      throw new ApiError(409, 'Leads are part-way through this sequence, so steps can\'t be added, removed or reordered. Duplicate the campaign to change them.')
    }
    const bad = problems(input)
    if (bad.length) throw new ApiError(400, bad[0]!, bad)
    for (const [i, s] of input.steps.entries()) {
      const old = c.steps[i]
      await db.run('UPDATE steps SET wait_days=? WHERE id=?', s.wait_days, old.id)
      for (const [j, label] of ['A', 'B'].entries()) {
        const was = old.variants.find((v: Row) => v.label === label), next = s.variants[j]
        if (was && next && was.body === next.body) continue
        // New wording is a new variant, so results of the old text are never credited to it.
        if (was) await db.run('UPDATE variants SET archived=TRUE WHERE id=?', was.id)
        if (next) await db.run('INSERT INTO variants(step_id,label,body) VALUES(?,?,?)', old.id, label, next.body)
      }
    }
  })
}

export function setCampaignStatus(root: DB, id: number, status: 'active' | 'paused' | 'completed', now: number) {
  return root.tx(async (db) => {
    const c = await getCampaign(db, id)
    const allowed: Record<string, string[]> = { draft: ['active'], active: ['paused', 'completed'], paused: ['active', 'completed'], completed: [] }
    if (!allowed[c.status]!.includes(status)) throw new ApiError(409, `A ${c.status} campaign can't become ${status}.`)
    if (status === 'active') {
      if (c.problems.length) throw new ApiError(400, c.problems[0], c.problems)
      if (!c.enrolled) throw new ApiError(400, 'Add leads to the campaign before you start it.')
    }
    await db.run('UPDATE campaigns SET status=?, started_at=COALESCE(started_at, ?::bigint) WHERE id=?', status, status === 'active' ? now : null, id)
    if (status === 'completed') await db.run(`UPDATE enrollments SET state='stopped' WHERE campaign_id=? AND state IN ('active','waiting')`, id)
  })
}

export async function duplicateCampaign(db: DB, id: number, now: number) {
  const c = await getCampaign(db, id)
  return createCampaign(db, { name: `${c.name} (copy)`.slice(0, 80), goal: c.goal, sender_ids: c.sender_ids, steps: c.steps }, now)
}

/** Adds leads, sharing them evenly between the campaign's senders. Says why any were left out. */
export function enroll(root: DB, id: number, leadIds: number[], now: number) {
  return root.tx(async (db) => {
    const c = await getCampaign(db, id)
    if (c.status === 'completed') throw new ApiError(409, 'That campaign has finished.')
    if (!c.sender_ids.length) throw new ApiError(400, 'Choose at least one sender for the campaign first.')
    const load = new Map<number, number>(c.sender_ids.map((s: number) => [s, 0]))
    for (const r of await db.all(`SELECT sender_id, COUNT(*) n FROM enrollments WHERE state IN ('active','waiting') AND sender_id = ANY(?::int[]) GROUP BY sender_id`, c.sender_ids)) load.set(r.sender_id, r.n)
    const unique = [...new Set(leadIds)]
    const found = new Map((await db.all(`SELECT l.id, l.suppressed, l.stage, COALESCE(BOOL_OR(e.campaign_id=?), FALSE) already_in, COALESCE(BOOL_OR(e.state IN ('active','waiting')), FALSE) busy
      FROM leads l LEFT JOIN enrollments e ON e.lead_id=l.id WHERE l.id = ANY(?::int[]) GROUP BY l.id`, id, unique)).map((l) => [l.id as number, l]))
    const skipped = { suppressed: 0, already_in: 0, busy: 0, in_pipeline: 0, missing: 0 }
    const rows: Row[] = []
    for (const leadId of unique) {
      const l = found.get(leadId)
      if (!l) skipped.missing++
      else if (l.suppressed) skipped.suppressed++
      else if (l.already_in) skipped.already_in++
      else if (l.busy) skipped.busy++
      else if (!['new', 'contacted'].includes(l.stage)) skipped.in_pipeline++
      else {
        const sender = [...load].sort((a, b) => a[1] - b[1])[0]![0]
        load.set(sender, load.get(sender)! + 1)
        rows.push({ campaign_id: id, lead_id: leadId, sender_id: sender, due_at: now + (c.steps[0]?.wait_days ?? 0) * 86_400_000, created_at: now })
      }
    }
    await insertMany(db, 'enrollments', ['campaign_id', 'lead_id', 'sender_id', 'due_at', 'created_at'], rows)
    return { added: rows.length, skipped }
  })
}
