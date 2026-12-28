import { saveSetting, setting, type DB, type Row } from './db.ts'
import type { Channel } from './channel.ts'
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

export const clock = (db: DB) => setting(db, 'clock', 0)

export function dailyInvites(sender: Row, t: number) {
  if (!sender.warmup_from) return sender.daily_invites
  const weeks = Math.max(0, Math.floor((t - sender.warmup_from) / (7 * DAY)))
  return Math.min(sender.daily_invites, WARMUP_START + weeks * WARMUP_STEP)
}

/** What a sender has used and has left at t. The weekly count is a rolling seven days, not a calendar week. */
export function capacity(db: DB, sender: Row, t: number, weekFrom = t - 7 * DAY) {
  const count = (types: string, from: number) =>
    db.get<{ n: number }>(`SELECT COUNT(*) n FROM events WHERE sender_id=? AND type IN (${types}) AND at>=?`, sender.id, from)!.n
  const day = startOfDay(t - 1)
  const invitesToday = count(`'invite'`, day), invitesWeek = count(`'invite'`, weekFrom), messagesToday = count(`'message','manual'`, day)
  const limit = dailyInvites(sender, t)
  return {
    invitesToday, invitesWeek, messagesToday, dailyLimit: limit,
    invitesLeft: Math.max(0, Math.min(limit - invitesToday, sender.weekly_invites - invitesWeek)),
    messagesLeft: Math.max(0, sender.daily_messages - messagesToday),
  }
}

export class Engine {
  readonly db: DB
  readonly channel: Channel
  constructor(db: DB, channel: Channel) { this.db = db; this.channel = channel }

  event(at: number, type: string, e: Row, step?: Row | null, variantId?: number | null) {
    this.db.run('INSERT INTO events(at,type,lead_id,enrollment_id,campaign_id,sender_id,step_id,variant_id) VALUES(?,?,?,?,?,?,?,?)',
      at, type, e.lead_id, e.id, e.campaign_id, e.sender_id, step?.id ?? null, variantId ?? null)
  }

  /** Processes every hour between the stored clock and `now`: first what came in, then what is due. */
  tick(now: number, opts: { skipMissed?: boolean } = {}) {
    return this.db.tx(() => {
      let last = clock(this.db)
      if (now <= last) return { from: last, to: last, actions: 0 }
      // After downtime a live server carries on from now. Sending a backlog in one burst is what limits exist to stop.
      if (opts.skipMissed) last = Math.max(last, now - HOUR)
      const before = this.db.get<{ n: number }>('SELECT COALESCE(MAX(id),0) n FROM events')!.n
      for (let t = Math.floor(last / HOUR) * HOUR + HOUR; t <= now; t += HOUR) this.hour(t)
      this.receive(now)
      saveSetting(this.db, 'clock', now)
      return { from: last, to: now, actions: this.db.get<{ n: number }>('SELECT COUNT(*) n FROM events WHERE id>?', before)!.n }
    })
  }

  private hour(t: number) {
    this.receive(t)
    const slot = t - HOUR // this call does the work of the hour that ends at t
    if (isWeekend(slot)) return
    const h = hourOf(slot)
    for (const s of this.db.all(`SELECT * FROM senders WHERE status='active'`)) {
      if (h < s.hour_start || h >= s.hour_end) continue
      // Sends are stamped inside the hour, so the week is measured from its start. Otherwise a send early in the hour could be one too many.
      const cap = capacity(this.db, s, t, slot - 7 * DAY)
      const hoursLeft = s.hour_end - h
      // Spread what is left over the rest of the working day.
      this.send(s, t, `='invite'`, Math.ceil(cap.invitesLeft / hoursLeft))
      this.send(s, t, `='message'`, Math.ceil(cap.messagesLeft / hoursLeft))
      this.send(s, t, `IN ('visit','like')`, 12)
    }
    if (h === 9) this.withdrawStale(t)
  }

  private send(sender: Row, t: number, types: string, quota: number) {
    if (quota <= 0) return
    const due = this.db.all(`
      SELECT e.*, s.id step_id, s.type step_type FROM enrollments e
      JOIN campaigns c ON c.id=e.campaign_id AND c.status='active'
      JOIN steps s ON s.campaign_id=e.campaign_id AND s.position=e.position AND s.type ${types}
      JOIN leads l ON l.id=e.lead_id AND l.suppressed=0
      WHERE e.sender_id=? AND e.state='active' AND e.due_at<=? ORDER BY l.score DESC, e.id LIMIT ?`, sender.id, t, quota)
    for (const e of due) this.act(e, sender, t - (hash(e.id, e.position) % (HOUR - 60_000)) - 1)
  }

  private act(e: Row, sender: Row, at: number) {
    const step = { id: e.step_id, type: e.step_type }
    let variant: Row | undefined
    let body = ''
    if (step.type === 'invite' || step.type === 'message') {
      const vs = this.db.all('SELECT * FROM variants WHERE step_id=? AND archived=0 ORDER BY label', step.id)
      variant = vs[hash(e.id, step.id) % Math.max(1, vs.length)]
      body = render(variant?.body ?? '', leadVars(this.db.get('SELECT * FROM leads WHERE id=?', e.lead_id)!, sender))
    }
    const msg = { enrollmentId: e.id, leadId: e.lead_id, at, body, step: e.position }
    if (step.type === 'visit') this.channel.visit(msg)
    else if (step.type === 'like') this.channel.like(msg)
    else if (step.type === 'invite') this.channel.invite(msg)
    else this.channel.message(msg)
    this.event(at, step.type, e, step, variant?.id)
    if (body) this.db.run(`INSERT INTO messages(lead_id,direction,author,body,at) VALUES(?,'out',?,?,?)`, e.lead_id, sender.name, body, at)
    if (step.type === 'invite') {
      this.db.run(`UPDATE enrollments SET state='waiting', due_at=? WHERE id=?`, at + WITHDRAW_DAYS * DAY, e.id)
      this.promote(e.lead_id, 'contacted', at)
    } else this.advance(e, at)
  }

  /** Moves an enrolment to its next step, or finishes it. */
  private advance(e: Row, at: number) {
    const next = this.db.get('SELECT * FROM steps WHERE campaign_id=? AND position=?', e.campaign_id, e.position + 1)
    if (next) this.db.run(`UPDATE enrollments SET state='active', position=?, due_at=? WHERE id=?`, e.position + 1, at + next.wait_days * DAY, e.id)
    else this.db.run(`UPDATE enrollments SET state='completed', due_at=? WHERE id=?`, at, e.id)
  }

  private withdrawStale(t: number) {
    for (const e of this.db.all(`SELECT * FROM enrollments WHERE state='waiting' AND due_at<=?`, t)) {
      this.channel.withdraw(e.id)
      this.event(t - 1, 'withdraw', e)
      this.db.run(`UPDATE enrollments SET state='withdrawn' WHERE id=?`, e.id)
    }
  }

  private receive(now: number) {
    for (const m of this.channel.poll(now)) {
      const e = this.db.get('SELECT * FROM enrollments WHERE id=?', m.enrollmentId)
      if (!e) continue
      if (m.kind === 'accept') {
        if (e.state !== 'waiting') continue
        const sent = this.db.get(`SELECT step_id, variant_id FROM events WHERE enrollment_id=? AND type='invite'`, e.id)
        this.event(m.at, 'accept', e, sent && { id: sent.step_id }, sent?.variant_id)
        this.promote(e.lead_id, 'connected', m.at)
        this.advance(e, m.at)
      } else this.receiveReply(e, m.at, m.body)
    }
  }

  private receiveReply(e: Row, at: number, body: string) {
    const lead = this.db.get('SELECT * FROM leads WHERE id=?', e.lead_id)!
    if (lead.suppressed) return
    const intent = classify(body)
    this.db.run(`INSERT INTO messages(lead_id,direction,author,body,at) VALUES(?,'in',?,?,?)`, e.lead_id, `${lead.first_name} ${lead.last_name}`, body, at)
    this.db.run(`INSERT INTO conversations(lead_id,enrollment_id,first_intent,intent,last_at) VALUES(?,?,?,?,?)
      ON CONFLICT(lead_id) DO UPDATE SET enrollment_id=excluded.enrollment_id, intent=excluded.intent, state='open', unread=1, last_at=excluded.last_at`, e.lead_id, e.id, intent, intent, at)
    if (intent === 'out_of_office') {
      // Not an answer. The sequence waits a week and carries on.
      this.db.run(`UPDATE enrollments SET due_at=MAX(due_at, ?) WHERE id=? AND state='active'`, at + 7 * DAY, e.id)
      return
    }
    // One reply counts per enrolment, credited to the message it answered.
    if (!this.db.get(`SELECT 1 FROM events WHERE enrollment_id=? AND type='reply'`, e.id)) {
      const sent = this.db.get(`SELECT step_id, variant_id FROM events WHERE enrollment_id=? AND type='message' ORDER BY at DESC LIMIT 1`, e.id)
      this.event(at, 'reply', e, sent && { id: sent.step_id }, sent?.variant_id)
    }
    this.db.run(`UPDATE enrollments SET state='replied' WHERE id=? AND state IN ('active','waiting','completed')`, e.id)
    this.promote(e.lead_id, 'replied', at)
    if (intent === 'opt_out') this.suppress(e.lead_id, at)
  }

  /** Never contact again: stops every live sequence. */
  suppress(leadId: number, at: number) {
    this.db.run('UPDATE leads SET suppressed=1 WHERE id=?', leadId)
    const live = this.db.all(`SELECT * FROM enrollments WHERE lead_id=? AND state IN ('active','waiting')`, leadId)
    for (const e of live) { this.channel.withdraw(e.id); this.db.run(`UPDATE enrollments SET state='stopped' WHERE id=?`, e.id) }
    this.db.run(`INSERT INTO events(at,type,lead_id) VALUES(?,'opt_out',?)`, at, leadId)
  }

  /** Automatic moves only ever go forward. */
  promote(leadId: number, stage: Stage, at: number) {
    const now = this.db.get<{ stage: Stage }>('SELECT stage FROM leads WHERE id=?', leadId)!.stage
    if (STAGES.indexOf(stage) > STAGES.indexOf(now)) this.db.run('UPDATE leads SET stage=?, stage_at=? WHERE id=?', stage, at, leadId)
  }

  /** A person's move, in either direction. Going back removes the outcomes that no longer hold, so reports stay true. */
  setStage(leadId: number, stage: Stage, at: number, value?: number) {
    this.db.tx(() => {
      const e = this.db.get('SELECT * FROM enrollments WHERE lead_id=? ORDER BY (state=\'replied\') DESC, id DESC LIMIT 1', leadId) ?? { lead_id: leadId, id: null, campaign_id: null, sender_id: null }
      const i = (OUTCOMES as readonly string[]).indexOf(stage)
      const stale = i < 0 ? OUTCOMES : stage === 'won' ? ['lost'] : stage === 'lost' ? ['won'] : OUTCOMES.slice(i + 1)
      for (const type of stale) this.db.run('DELETE FROM events WHERE lead_id=? AND type=?', leadId, type)
      // A deal that is proposed or won has, by definition, had a meeting.
      const add = i < 0 ? [] : stage === 'lost' ? ['lost'] : OUTCOMES.slice(0, i + 1)
      for (const type of add) if (!this.db.get('SELECT 1 FROM events WHERE lead_id=? AND type=?', leadId, type)) this.event(at, type, e)
      if (value !== undefined) this.db.run('UPDATE leads SET deal_value=? WHERE id=?', value, leadId)
      this.db.run('UPDATE leads SET stage=?, stage_at=? WHERE id=?', stage, at, leadId)
    })
  }

  /** A typed answer from the inbox. It counts towards the sender's daily messages. */
  reply(leadId: number, body: string, at: number) {
    this.db.tx(() => {
      const c = this.db.get('SELECT * FROM conversations WHERE lead_id=?', leadId)!
      const e = this.db.get('SELECT * FROM enrollments WHERE id=?', c.enrollment_id)!
      const sender = this.db.get('SELECT * FROM senders WHERE id=?', e.sender_id)!
      this.channel.reply({ enrollmentId: e.id, leadId, at, body, step: e.position, intent: c.intent })
      this.db.run(`INSERT INTO messages(lead_id,direction,author,body,at) VALUES(?,'out',?,?,?)`, leadId, sender.name, body, at)
      this.db.run(`UPDATE conversations SET unread=0, state='done', last_at=? WHERE lead_id=?`, at, leadId)
      this.event(at, 'manual', e)
    })
  }
}

export const leadVars = (l: Row, sender?: Row) => ({
  firstName: l.first_name, lastName: l.last_name, title: l.title, company: l.company, industry: l.industry, location: l.location,
  senderName: sender?.name.split(' ')[0],
})
