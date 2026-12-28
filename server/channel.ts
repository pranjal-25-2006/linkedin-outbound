import { insertMany, type DB } from './db.ts'
import { DAY, HOUR } from './domain/time.ts'
import { hash, pick, rng } from './domain/rng.ts'

export interface Outbound {
  type: 'visit' | 'like' | 'invite' | 'message' | 'reply'
  enrollmentId: number; at: number; body: string; step: number
  lead: { id: number; company: string; score: number }
  /** For a person's own reply: what the lead had said. */
  intent?: string
}
export interface Inbound { at: number; kind: 'accept' | 'reply'; enrollmentId: number; body: string }

/** Where outreach leaves the system. The engine only knows this interface, so a provider can be swapped without
 *  touching scheduling, limits or analytics. `open` and `close` run inside the engine's transaction: a real provider
 *  would read its webhook inbox in `open` and write an outbox in `close`, so nothing is sent for work that was rolled back. */
export interface Channel {
  name: string
  open(db: DB): Promise<void>
  close(db: DB): Promise<void>
  send(m: Outbound): void
  withdraw(enrollmentId: number): void
  /** Everything that came in up to `now`, oldest first. Each item is returned once. */
  poll(now: number): Inbound[]
  /** Enrolments that still have something on the way in. */
  expecting(): number[]
}

const REPLIES: Record<string, string[]> = {
  interested: [
    'Hi, this is timely. We are looking at exactly this for next season. Happy to have a call.',
    'Sounds interesting. Can you send over a couple of times that work for you?',
    'Yes, open to a quick chat. Our stock counts have been a headache since the second site opened.',
    'Tell me more. We tried something similar two years ago and it never got past the pilot.',
  ],
  question: [
    'Does it work alongside the ERP we already have, or does it replace part of it?',
    'What does pricing look like for a business with three sites?',
    'How long does it usually take to get the first site running?',
    'Who else in our sector is using this?',
  ],
  referral: [
    'I am not the best person for this. Our head of planning looks after it, I can introduce you.',
    'You should speak to my colleague who runs the warehouse side.',
  ],
  not_now: [
    'Not right now, we are mid-migration. Try me next quarter.',
    'Budget is locked until the new year. Worth circling back then.',
  ],
  not_interested: ['Thanks, but we are happy with our current setup.', 'No thanks, not interested.'],
  opt_out: ['Please remove me from your list.', 'Please stop messaging me.'],
  out_of_office: ['Thanks for your message. I am out of the office this week with limited access to messages.'],
}
const MIX: [string, number][] = [['interested', 0.3], ['question', 0.2], ['not_now', 0.17], ['not_interested', 0.15], ['referral', 0.08], ['out_of_office', 0.06], ['opt_out', 0.04]]
const FOLLOW_UP = [
  'Thursday at 11 works for me. Can you send an invite?',
  'That answers it, thanks. Let\'s set up a call early next week.',
  'Great, Tuesday afternoon is good. My colleague from planning will join.',
]

type Queued = Inbound & { id?: number }

/** Made-up prospects. Nothing leaves this process: actions are scored, and the answer is put in `sim_queue`.
 *  Better-fitting leads and more personal, shorter copy get better odds, so edits to a campaign have an effect. */
export class SimulatedChannel implements Channel {
  name = 'simulated'
  queue: Queued[] = []
  private gone: number[] = []
  private seed: number
  constructor(seed = 7) { this.seed = seed }

  async open(db: DB) {
    this.gone = []
    this.queue = (await db.all('SELECT * FROM sim_queue ORDER BY at, id')).map((q) => ({ id: q.id, at: q.at, kind: q.kind, enrollmentId: q.enrollment_id, body: q.body }))
  }
  async close(db: DB) {
    if (this.gone.length) await db.run('DELETE FROM sim_queue WHERE id = ANY(?::int[])', this.gone)
    await insertMany(db, 'sim_queue', ['at', 'kind', 'enrollment_id', 'body'], this.queue.filter((q) => q.id === undefined).map((q) => ({ ...q, enrollment_id: q.enrollmentId })))
  }
  expecting() { return [...new Set(this.queue.map((q) => q.enrollmentId))] }

  private drop(test: (q: Queued) => boolean) {
    const out = this.queue.filter(test)
    if (out.length) { this.queue = this.queue.filter((q) => !test(q)); for (const q of out) if (q.id !== undefined) this.gone.push(q.id) }
    return out
  }
  private later(m: Outbound, wait: number, kind: Inbound['kind'], body = '') { this.queue.push({ at: Math.round(m.at + wait), kind, enrollmentId: m.enrollmentId, body }) }

  send(m: Outbound) {
    const personal = m.body.includes(m.lead.company), fit = m.lead.score / 100
    const roll = (step: number, salt: number) => rng(hash(this.seed, m.enrollmentId, step, salt))
    if (m.type === 'invite') {
      const r = roll(m.step, 1)
      if (r() < 0.16 + 0.27 * fit + (personal ? 0.14 : 0)) this.later(m, (0.1 + r() ** 2 * 8) * DAY, 'accept')
    } else if (m.type === 'message') {
      const r = roll(m.step, 2)
      const p = 0.05 + 0.13 * fit + (personal ? 0.05 : 0) + (m.body.trim().endsWith('?') ? 0.03 : 0) - (m.body.length > 450 ? 0.05 : 0)
      if (r() >= p) return
      let x = r(), intent = 'question'
      for (const [name, share] of MIX) { if ((x -= share) <= 0) { intent = name; break } }
      this.later(m, (0.05 + r() ** 2 * 3) * DAY, 'reply', pick(r, REPLIES[intent]!))
    } else if (m.type === 'reply') {
      const r = roll(Math.floor(m.at / HOUR), 3)
      const p = m.intent === 'interested' || m.intent === 'question' ? 0.8 : m.intent === 'referral' ? 0.5 : 0
      if (r() < p) this.later(m, (2 + r() * 20) * HOUR, 'reply', pick(r, FOLLOW_UP))
    }
  }
  withdraw(enrollmentId: number) { this.drop((q) => q.enrollmentId === enrollmentId) }
  poll(now: number) { return this.drop((q) => q.at <= now).sort((a, b) => a.at - b.at) }
}
