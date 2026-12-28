import { insertMany, updateMany, type DB, type Row } from './db.ts'
import type { Channel, Outbound } from './channel.ts'
import { classify } from './domain/classify.ts'
import { render } from './domain/template.ts'
import { DAY, HOUR, hourOf, isWeekend, startOfDay } from './domain/time.ts'
import { hash } from './domain/rng.ts'

export const STAGES = ['new', 'contacted', 'connected', 'replied', 'meeting', 'proposal', 'won', 'lost'] as const
export type Stage = (typeof STAGES)[number]
const OUTCOMES = ['meeting', 'proposal', 'won', 'lost'] as const
/** An invitation nobody answers is withdrawn after this long. */
export const WITHDRAW_DAYS = 21
const WARMUP_START = 5
const WARMUP_STEP = 3

export function dailyInvites(sender: Row, t: number) {
  if (!sender.warmup_from) return sender.daily_invites as number
  const weeks = Math.max(0, Math.floor((t - sender.warmup_from) / (7 * DAY)))
  return Math.min(sender.daily_invites, WARMUP_START + weeks * WARMUP_STEP)
}
export interface Usage { invitesToday: number; invitesWeek: number; messagesToday: number }
export function capacity(sender: Row, used: Usage, t: number) {
  const dailyLimit = dailyInvites(sender, t)
  return {
    ...used, dailyLimit,
    invitesLeft: Math.max(0, Math.min(dailyLimit - used.invitesToday, sender.weekly_invites - used.invitesWeek)),
    messagesLeft: Math.max(0, sender.daily_messages - used.messagesToday),
  }
}
export const leadVars = (l: Row, sender?: Row) => ({
  firstName: l.first_name, lastName: l.last_name, title: l.title, company: l.company, industry: l.industry, location: l.location,
  senderName: sender?.name.split(' ')[0],
})

/** The part of the workspace a run needs, held in memory. All outreach rules live here and none of them touch the database:
 *  `load` reads what is needed in a handful of queries, the rules run, and `save` writes every change in a handful more.
 *  A day of sending costs the same few round trips whether it moves ten leads or a thousand. */
export class World {
  readonly channel: Channel
  senders = new Map<number, Row>()
  campaigns = new Map<number, { id: number; status: string; steps: Row[] }>()
  leads = new Map<number, Row>()
  enrollments = new Map<number, Row>()
  conversations = new Map<number, Row>()
  /** Outcome events each lead already has. */
  outcomes = new Map<number, Set<string>>()
  sent = new Map<number, { invites: number[]; messages: number[] }>()
  events: Row[] = []
  messages: Row[] = []
  private removed: { lead_id: number; type: string }[] = []
  private dirty = { enrollments: new Set<Row>(), leads: new Set<Row>(), conversations: new Set<Row>() }
  constructor(channel: Channel) { this.channel = channel }

  // ---- reading and writing

  /** With leads, loads those people and everything about them. Without, loads all live sequences. */
  static async load(db: DB, channel: Channel, now: number, leadIds?: number[]) {
    const w = new World(channel)
    await channel.open(db)
    const enrollments = leadIds
      ? await db.all('SELECT * FROM enrollments WHERE lead_id = ANY(?::int[]) ORDER BY id', leadIds)
      : await db.all(`SELECT * FROM enrollments WHERE state IN ('active','waiting') OR id = ANY(?::int[]) ORDER BY id`, channel.expecting())
    for (const e of enrollments) w.enrollments.set(e.id, e)
    const people = leadIds ?? [...new Set(enrollments.map((e) => e.lead_id as number))]
    for (const s of await db.all('SELECT * FROM senders ORDER BY id')) w.senders.set(s.id, s)
    for (const l of await db.all('SELECT * FROM leads WHERE id = ANY(?::int[])', people)) w.leads.set(l.id, l)
    for (const c of await db.all('SELECT * FROM conversations WHERE lead_id = ANY(?::int[])', people)) w.conversations.set(c.lead_id, c)
    for (const o of await db.all(`SELECT DISTINCT lead_id, type FROM events WHERE type IN ('meeting','proposal','won','lost') AND lead_id = ANY(?::int[])`, people)) w.outcomesOf(o.lead_id).add(o.type)
    for (const s of await db.all(`SELECT sender_id, type, at FROM events WHERE type IN ('invite','message','manual') AND at>=? AND sender_id IS NOT NULL`, now - 9 * DAY)) w.count(s.sender_id, s.type, s.at)
    for (const s of await db.all(`SELECT s.*, c.status, COALESCE((SELECT json_agg(json_build_object('id', v.id, 'body', v.body) ORDER BY v.label) FROM variants v WHERE v.step_id=s.id AND NOT v.archived), '[]') variants
      FROM steps s JOIN campaigns c ON c.id=s.campaign_id WHERE c.status<>'draft' ORDER BY s.campaign_id, s.position`)) {
      if (!w.campaigns.has(s.campaign_id)) w.campaigns.set(s.campaign_id, { id: s.campaign_id, status: s.status, steps: [] })
      w.campaigns.get(s.campaign_id)!.steps.push(s)
    }
    return w
  }

  async save(db: DB) {
    for (const type of new Set(this.removed.map((r) => r.type))) await db.run('DELETE FROM events WHERE type=? AND lead_id = ANY(?::int[])', type, this.removed.filter((r) => r.type === type).map((r) => r.lead_id))
    await insertMany(db, 'events', ['at', 'type', 'lead_id', 'enrollment_id', 'campaign_id', 'sender_id', 'step_id', 'variant_id'], this.events)
    await insertMany(db, 'messages', ['lead_id', 'direction', 'author', 'body', 'at'], this.messages)
    await updateMany(db, 'enrollments', 'id', ['state', 'position', 'due_at', 'last_step_id', 'last_variant_id', 'has_reply'], [...this.dirty.enrollments])
    await updateMany(db, 'leads', 'id', ['stage', 'stage_at', 'deal_value', 'suppressed'], [...this.dirty.leads])
    await insertMany(db, 'conversations', ['lead_id', 'enrollment_id', 'first_intent', 'intent', 'state', 'unread', 'last_at'], [...this.dirty.conversations],
      'ON CONFLICT(lead_id) DO UPDATE SET enrollment_id=excluded.enrollment_id, intent=excluded.intent, state=excluded.state, unread=excluded.unread, last_at=excluded.last_at')
    await this.channel.close(db)
  }

  private outcomesOf(leadId: number) { let s = this.outcomes.get(leadId); if (!s) this.outcomes.set(leadId, (s = new Set())); return s }
  private count(senderId: number, type: string, at: number) {
    let s = this.sent.get(senderId)
    if (!s) this.sent.set(senderId, (s = { invites: [], messages: [] }))
    if (type === 'invite') s.invites.push(at)
    else if (type === 'message' || type === 'manual') s.messages.push(at)
  }
  usage(senderId: number, t: number, weekFrom = t - 7 * DAY): Usage {
    const s = this.sent.get(senderId), day = startOfDay(t - 1), since = (xs: number[] = [], from: number) => { let n = 0; for (let i = xs.length - 1; i >= 0; i--) if (xs[i]! >= from) n++; return n }
    return { invitesToday: since(s?.invites, day), invitesWeek: since(s?.invites, weekFrom), messagesToday: since(s?.messages, day) }
  }
  private event(at: number, type: string, e: Row, credit = false) {
    this.events.push({ at, type, lead_id: e.lead_id, enrollment_id: e.id, campaign_id: e.campaign_id, sender_id: e.sender_id, step_id: credit ? e.last_step_id : null, variant_id: credit ? e.last_variant_id : null })
    if (e.sender_id) this.count(e.sender_id, type, at)
  }
  private change(e: Row, to: Row) { Object.assign(e, to); this.dirty.enrollments.add(e) }
  private changeLead(l: Row, to: Row) { Object.assign(l, to); this.dirty.leads.add(l) }
  private converse(leadId: number, to: Row) {
    let c = this.conversations.get(leadId)
    if (!c) this.conversations.set(leadId, (c = { lead_id: leadId, first_intent: to.intent }))
    Object.assign(c, to)
    this.dirty.conversations.add(c)
  }
  private outbound(type: Outbound['type'], e: Row, at: number, body: string, intent?: string) {
    const lead = this.leads.get(e.lead_id)!
    this.channel.send({ type, enrollmentId: e.id, at, body, step: e.position, lead: { id: lead.id, company: lead.company, score: lead.score }, intent })
    if (body) this.messages.push({ lead_id: e.lead_id, direction: 'out', author: this.senders.get(e.sender_id)!.name, body, at })
  }

  // ---- time passing

  /** Works through every whole hour after `last`, up to `now`: first what came in, then what is due. */
  run(last: number, now: number) {
    for (let t = Math.floor(last / HOUR) * HOUR + HOUR; t <= now; t += HOUR) this.hour(t)
    this.receive(now)
  }

  private hour(t: number) {
    this.receive(t)
    const slot = t - HOUR // this call does the work of the hour that ends at t
    if (isWeekend(slot)) return
    const h = hourOf(slot)
    const due = new Map<number, { e: Row; step: Row }[]>()
    for (const e of this.enrollments.values()) {
      if (e.state !== 'active' || e.due_at > t || this.leads.get(e.lead_id)!.suppressed) continue
      const c = this.campaigns.get(e.campaign_id), step = c?.steps[e.position]
      if (c?.status !== 'active' || !step) continue
      if (!due.has(e.sender_id)) due.set(e.sender_id, [])
      due.get(e.sender_id)!.push({ e, step })
    }
    for (const s of this.senders.values()) {
      const mine = due.get(s.id)
      if (!mine || s.status !== 'active' || h < s.hour_start || h >= s.hour_end) continue
      mine.sort((a, b) => this.leads.get(b.e.lead_id)!.score - this.leads.get(a.e.lead_id)!.score || a.e.id - b.e.id)
      // Sends are stamped inside the hour, so the week is measured from its start. Otherwise a send early in the hour could be one too many.
      const cap = capacity(s, this.usage(s.id, t, slot - 7 * DAY), t)
      // Spread what is left over the rest of the working day.
      const left = s.hour_end - h
      const quota: Record<string, number> = { invite: Math.ceil(cap.invitesLeft / left), message: Math.ceil(cap.messagesLeft / left), visit: 12, like: 12 }
      for (const { e, step } of mine) if (quota[step.type]!-- > 0) this.act(e, step, s, t - (hash(e.id, e.position) % (HOUR - 60_000)) - 1)
    }
    if (h === 9) for (const e of this.enrollments.values()) if (e.state === 'waiting' && e.due_at <= t) {
      this.channel.withdraw(e.id)
      this.event(t - 1, 'withdraw', e)
      this.change(e, { state: 'withdrawn' })
    }
  }

  private act(e: Row, step: Row, sender: Row, at: number) {
    const written = step.type === 'invite' || step.type === 'message'
    const variant = written ? step.variants[hash(e.id, step.id) % Math.max(1, step.variants.length)] : undefined
    this.outbound(step.type, e, at, written ? render(variant?.body ?? '', leadVars(this.leads.get(e.lead_id)!, sender)) : '')
    if (written) this.change(e, { last_step_id: step.id, last_variant_id: variant?.id ?? null })
    this.event(at, step.type, e, written)
    if (!written) this.events.at(-1)!.step_id = step.id
    if (step.type === 'invite') {
      this.change(e, { state: 'waiting', due_at: at + WITHDRAW_DAYS * DAY })
      this.promote(e.lead_id, 'contacted', at)
    } else this.advance(e, at)
  }

  /** Moves an enrolment to its next step, or finishes it. */
  private advance(e: Row, at: number) {
    const next = this.campaigns.get(e.campaign_id)?.steps[e.position + 1]
    this.change(e, next ? { state: 'active', position: e.position + 1, due_at: at + next.wait_days * DAY } : { state: 'completed', due_at: at })
  }

  private receive(now: number) {
    for (const m of this.channel.poll(now)) {
      const e = this.enrollments.get(m.enrollmentId)
      if (!e) continue
      if (m.kind === 'reply') this.receiveReply(e, m.at, m.body)
      else if (e.state === 'waiting') {
        this.event(m.at, 'accept', e, true)
        this.promote(e.lead_id, 'connected', m.at)
        this.advance(e, m.at)
      }
    }
  }

  private receiveReply(e: Row, at: number, body: string) {
    const lead = this.leads.get(e.lead_id)!
    if (lead.suppressed) return
    const intent = classify(body)
    this.messages.push({ lead_id: lead.id, direction: 'in', author: `${lead.first_name} ${lead.last_name}`.trim(), body, at })
    this.converse(lead.id, { enrollment_id: e.id, intent, state: 'open', unread: true, last_at: at })
    if (intent === 'out_of_office') {
      // Not an answer. The sequence waits a week and carries on.
      if (e.state === 'active') this.change(e, { due_at: Math.max(e.due_at, at + 7 * DAY) })
      return
    }
    // One reply counts per enrolment, credited to the message it answered.
    if (!e.has_reply) this.event(at, 'reply', e, true)
    this.change(e, { has_reply: true, ...(['active', 'waiting', 'completed'].includes(e.state) && { state: 'replied' }) })
    this.promote(lead.id, 'replied', at)
    if (intent === 'opt_out') this.suppress(lead.id, at)
  }

  /** Automatic moves only ever go forward. */
  private promote(leadId: number, stage: Stage, at: number) {
    const l = this.leads.get(leadId)!
    if (STAGES.indexOf(stage) > STAGES.indexOf(l.stage)) this.changeLead(l, { stage, stage_at: at })
  }

  // ---- what people do

  /** Never contact again: stops every live sequence. */
  suppress(leadId: number, at: number) {
    this.changeLead(this.leads.get(leadId)!, { suppressed: true })
    for (const e of this.enrollments.values()) if (e.lead_id === leadId && (e.state === 'active' || e.state === 'waiting')) {
      this.channel.withdraw(e.id)
      this.change(e, { state: 'stopped' })
    }
    this.event(at, 'opt_out', { lead_id: leadId })
  }

  /** A person's move, in either direction. Going back removes the outcomes that no longer hold, so reports stay true. */
  setStage(leadId: number, stage: Stage, at: number, value?: number) {
    const has = this.outcomesOf(leadId), i = (OUTCOMES as readonly string[]).indexOf(stage)
    let source: Row = { lead_id: leadId }
    for (const e of this.enrollments.values()) if (e.lead_id === leadId && (!source.id || e.state === 'replied' || source.state !== 'replied')) source = e
    const stale = i < 0 ? OUTCOMES : stage === 'won' ? ['lost'] : stage === 'lost' ? ['won'] : OUTCOMES.slice(i + 1)
    for (const type of stale) if (has.delete(type)) {
      const before = this.events.length
      this.events = this.events.filter((v) => v.lead_id !== leadId || v.type !== type)
      if (this.events.length === before) this.removed.push({ lead_id: leadId, type })
    }
    // A deal that is proposed or won has, by definition, had a meeting.
    const add = i < 0 ? [] : stage === 'lost' ? ['lost'] : OUTCOMES.slice(0, i + 1)
    for (const type of add) if (!has.has(type)) { has.add(type); this.event(at, type, source) }
    this.changeLead(this.leads.get(leadId)!, { stage, stage_at: at, ...(value !== undefined && { deal_value: value }) })
  }

  /** A typed answer from the inbox. It counts towards the sender's daily messages. */
  reply(leadId: number, body: string, at: number) {
    const c = this.conversations.get(leadId)!, e = this.enrollments.get(c.enrollment_id)!
    this.outbound('reply', e, at, body, c.intent)
    this.converse(leadId, { unread: false, state: 'done', last_at: at })
    this.event(at, 'manual', e)
  }
}
