import { z } from 'zod'
import type { DB, Row } from './db.ts'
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
  sender_ids: z.array(z.number().int()).max(50),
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
  (SELECT COUNT(*) FROM events v WHERE v.campaign_id=c.id AND v.type='invite') invited,
  (SELECT COUNT(*) FROM events v WHERE v.campaign_id=c.id AND v.type='accept') accepted,
  (SELECT COUNT(*) FROM events v WHERE v.campaign_id=c.id AND v.type='reply') replied,
  (SELECT COUNT(*) FROM events v WHERE v.campaign_id=c.id AND v.type='meeting') meetings,
  (SELECT COUNT(*) FROM events v WHERE v.campaign_id=c.id AND v.type='won') won`

export const listCampaigns = (db: DB) =>
  db.all(`SELECT c.*, ${METRICS} FROM campaigns c ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 WHEN 'draft' THEN 2 ELSE 3 END, c.id DESC`)
    .map((c) => ({ ...c, sender_ids: senderIds(db, c.id) }))

const senderIds = (db: DB, id: number) => db.all<{ sender_id: number }>('SELECT sender_id FROM campaign_senders WHERE campaign_id=?', id).map((r) => r.sender_id)

export function getCampaign(db: DB, id: number) {
  const c = db.get(`SELECT c.*, ${METRICS} FROM campaigns c WHERE id=?`, id)
  if (!c) throw new ApiError(404, 'That campaign no longer exists.')
  const steps = db.all('SELECT * FROM steps WHERE campaign_id=? ORDER BY position', id).map((s) => {
    const hit = s.type === 'invite' ? 'accept' : 'reply'
    const variants = db.all(`SELECT v.*,
      (SELECT COUNT(*) FROM events e WHERE e.campaign_id=? AND e.variant_id=v.id AND e.type=?) sent,
      (SELECT COUNT(*) FROM events e WHERE e.campaign_id=? AND e.variant_id=v.id AND e.type=?) hits
      FROM variants v WHERE v.step_id=? AND v.archived=0 ORDER BY v.label`, id, s.type, id, hit, s.id)
    const at = db.get<{ n: number }>(`SELECT COUNT(*) n FROM enrollments WHERE campaign_id=? AND position=? AND state IN ('active','waiting')`, id, s.position)!.n
    const done = db.get<{ n: number }>('SELECT COUNT(*) n FROM events WHERE campaign_id=? AND step_id=? AND type=?', id, s.id, s.type)!.n
    return { ...s, variants, waiting: at, done, verdict: abVerdict(variants.map((v) => ({ label: v.label, sent: v.sent, hits: v.hits }))) }
  })
  const states = db.all('SELECT state, COUNT(*) n FROM enrollments WHERE campaign_id=? GROUP BY state', id)
  const sender_ids = senderIds(db, id)
  return { ...c, sender_ids, steps, states, problems: problems({ sender_ids, steps: steps as any }) }
}

function writeSteps(db: DB, id: number, steps: CampaignInput['steps']) {
  steps.forEach((s, i) => {
    const step = db.run('INSERT INTO steps(campaign_id,position,type,wait_days) VALUES(?,?,?,?)', id, i, s.type, s.wait_days).id
    if (s.type === 'invite' || s.type === 'message') s.variants.forEach((v, j) => db.run('INSERT INTO variants(step_id,label,body) VALUES(?,?,?)', step, 'AB'[j]!, v.body))
  })
}
function writeSenders(db: DB, id: number, ids: number[]) {
  db.run('DELETE FROM campaign_senders WHERE campaign_id=?', id)
  for (const s of new Set(ids)) {
    if (!db.get('SELECT 1 FROM senders WHERE id=?', s)) throw new ApiError(400, 'One of those senders no longer exists.')
    db.run('INSERT INTO campaign_senders VALUES(?,?)', id, s)
  }
}

export function createCampaign(db: DB, input: CampaignInput, now: number) {
  return db.tx(() => {
    const id = db.run('INSERT INTO campaigns(name,goal,created_at) VALUES(?,?,?)', input.name, input.goal, now).id
    writeSteps(db, id, input.steps)
    writeSenders(db, id, input.sender_ids)
    return id
  })
}

export function updateCampaign(db: DB, id: number, input: CampaignInput) {
  db.tx(() => {
    const c = getCampaign(db, id) as Row
    if (c.status === 'completed') throw new ApiError(409, 'A finished campaign can\'t be edited. Duplicate it instead.')
    if (c.status === 'active') throw new ApiError(409, 'Pause the campaign before you edit it.')
    db.run('UPDATE campaigns SET name=?, goal=? WHERE id=?', input.name, input.goal, id)
    writeSenders(db, id, input.sender_ids)
    if (c.status === 'draft') {
      db.run('DELETE FROM steps WHERE campaign_id=?', id)
      writeSteps(db, id, input.steps)
      return
    }
    // Leads are part-way through a paused sequence, so its shape is fixed. Wording and waits can change.
    if (input.steps.length !== c.steps.length || input.steps.some((s, i) => s.type !== c.steps[i].type)) {
      throw new ApiError(409, 'Leads are part-way through this sequence, so steps can\'t be added, removed or reordered. Duplicate the campaign to change them.')
    }
    const bad = problems(input)
    if (bad.length) throw new ApiError(400, bad[0]!, bad)
    input.steps.forEach((s, i) => {
      const old = c.steps[i]
      db.run('UPDATE steps SET wait_days=? WHERE id=?', s.wait_days, old.id)
      for (const [j, label] of ['A', 'B'].entries()) {
        const was = old.variants.find((v: Row) => v.label === label), next = s.variants[j]
        if (was && next && was.body === next.body) continue
        // New wording is a new variant, so results of the old text are never credited to it.
        if (was) db.run('UPDATE variants SET archived=1 WHERE id=?', was.id)
        if (next) db.run('INSERT INTO variants(step_id,label,body) VALUES(?,?,?)', old.id, label, next.body)
      }
    })
  })
}

export function setCampaignStatus(db: DB, id: number, status: 'active' | 'paused' | 'completed', now: number) {
  db.tx(() => {
    const c = getCampaign(db, id) as Row
    const allowed: Record<string, string[]> = { draft: ['active'], active: ['paused', 'completed'], paused: ['active', 'completed'], completed: [] }
    if (!allowed[c.status]!.includes(status)) throw new ApiError(409, `A ${c.status} campaign can't become ${status}.`)
    if (status === 'active') {
      if (c.problems.length) throw new ApiError(400, c.problems[0], c.problems)
      if (!c.enrolled) throw new ApiError(400, 'Add leads to the campaign before you start it.')
    }
    db.run('UPDATE campaigns SET status=?, started_at=COALESCE(started_at, ?) WHERE id=?', status, status === 'active' ? now : null, id)
    if (status === 'completed') db.run(`UPDATE enrollments SET state='stopped' WHERE campaign_id=? AND state IN ('active','waiting')`, id)
  })
}

export function duplicateCampaign(db: DB, id: number, now: number) {
  const c = getCampaign(db, id) as Row
  return createCampaign(db, { name: `${c.name} (copy)`.slice(0, 80), goal: c.goal, sender_ids: c.sender_ids, steps: c.steps }, now)
}

/** Adds leads, sharing them evenly between the campaign's senders. Says why any were left out. */
export function enroll(db: DB, id: number, leadIds: number[], now: number) {
  return db.tx(() => {
    const c = getCampaign(db, id) as Row
    if (c.status === 'completed') throw new ApiError(409, 'That campaign has finished.')
    if (!c.sender_ids.length) throw new ApiError(400, 'Choose at least one sender for the campaign first.')
    const load = new Map<number, number>(c.sender_ids.map((s: number) => [s, db.get<{ n: number }>('SELECT COUNT(*) n FROM enrollments WHERE sender_id=? AND state IN (\'active\',\'waiting\')', s)!.n]))
    const first = c.steps[0]
    const skipped = { suppressed: 0, already_in: 0, busy: 0, in_pipeline: 0, missing: 0 }
    let added = 0
    for (const leadId of new Set(leadIds)) {
      const lead = db.get('SELECT * FROM leads WHERE id=?', leadId)
      if (!lead) skipped.missing++
      else if (lead.suppressed) skipped.suppressed++
      else if (db.get('SELECT 1 FROM enrollments WHERE campaign_id=? AND lead_id=?', id, leadId)) skipped.already_in++
      else if (db.get(`SELECT 1 FROM enrollments WHERE lead_id=? AND state IN ('active','waiting')`, leadId)) skipped.busy++
      else if (!['new', 'contacted'].includes(lead.stage)) skipped.in_pipeline++
      else {
        const sender = [...load].sort((a, b) => a[1] - b[1])[0]![0]
        load.set(sender, load.get(sender)! + 1)
        db.run('INSERT INTO enrollments(campaign_id,lead_id,sender_id,due_at,created_at) VALUES(?,?,?,?,?)', id, leadId, sender, now + (first?.wait_days ?? 0) * 86_400_000, now)
        added++
      }
    }
    return { added, skipped }
  })
}
