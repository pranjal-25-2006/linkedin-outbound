import type { DB } from './db.ts'
import { DAY, HOUR } from './domain/time.ts'
import { hash, pick, rng } from './domain/rng.ts'

export interface Outbound { enrollmentId: number; leadId: number; at: number; body: string; step: number }
export interface Inbound { at: number; kind: 'accept' | 'reply'; enrollmentId: number; body: string }

/** Where outreach leaves the system. The engine only knows this interface, so a provider can be
 *  swapped without touching scheduling, limits or analytics. */
export interface Channel {
  name: string
  visit(m: Outbound): void
  like(m: Outbound): void
  invite(m: Outbound): void
  message(m: Outbound): void
  /** A person's own reply, typed in the inbox. */
  reply(m: Outbound & { intent: string }): void
  withdraw(enrollmentId: number): void
  /** Everything that came in up to `now`, oldest first. Each item is returned once. */
  poll(now: number): Inbound[]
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

/** Made-up prospects. Nothing leaves this process: actions are scored, and the answer is put in `sim_queue`.
 *  Better-fitting leads and more personal, shorter copy get better odds, so edits to a campaign have an effect. */
export class SimulatedChannel implements Channel {
  name = 'simulated'
  private db: DB
  private seed: number
  constructor(db: DB, seed = 7) { this.db = db; this.seed = seed }

  private roll(m: Outbound, salt: number) { return rng(hash(this.seed, m.enrollmentId, m.step, salt)) }
  private score(leadId: number) { return this.db.get<{ score: number }>('SELECT score FROM leads WHERE id=?', leadId)!.score / 100 }
  private company(leadId: number) { return this.db.get<{ company: string }>('SELECT company FROM leads WHERE id=?', leadId)!.company }
  private queue(at: number, kind: string, enrollmentId: number, body = '') {
    this.db.run('INSERT INTO sim_queue(at,kind,enrollment_id,body) VALUES(?,?,?,?)', Math.round(at), kind, enrollmentId, body)
  }

  visit() {}
  like() {}
  invite(m: Outbound) {
    const r = this.roll(m, 1)
    const personal = m.body.includes(this.company(m.leadId)) ? 0.14 : 0
    if (r() < 0.16 + 0.27 * this.score(m.leadId) + personal) this.queue(m.at + (0.1 + r() ** 2 * 8) * DAY, 'accept', m.enrollmentId)
  }
  message(m: Outbound) {
    const r = this.roll(m, 2)
    let p = 0.05 + 0.13 * this.score(m.leadId)
    if (m.body.includes(this.company(m.leadId))) p += 0.05
    if (m.body.trim().endsWith('?')) p += 0.03
    if (m.body.length > 450) p -= 0.05
    if (r() >= p) return
    let x = r(), intent = 'question'
    for (const [name, share] of MIX) { if ((x -= share) <= 0) { intent = name; break } }
    this.queue(m.at + (0.05 + r() ** 2 * 3) * DAY, 'reply', m.enrollmentId, pick(r, REPLIES[intent]!))
  }
  reply(m: Outbound & { intent: string }) {
    const r = this.roll({ ...m, step: Math.floor(m.at / HOUR) }, 3)
    const p = m.intent === 'interested' || m.intent === 'question' ? 0.8 : m.intent === 'referral' ? 0.5 : 0
    if (r() < p) this.queue(m.at + (2 + r() * 20) * HOUR, 'reply', m.enrollmentId, pick(r, FOLLOW_UP))
  }
  withdraw(enrollmentId: number) { this.db.run('DELETE FROM sim_queue WHERE enrollment_id=?', enrollmentId) }
  poll(now: number) {
    const rows = this.db.all<any>('SELECT * FROM sim_queue WHERE at<=? ORDER BY at, id', now)
    if (rows.length) this.db.run('DELETE FROM sim_queue WHERE at<=?', now)
    return rows.map((q): Inbound => ({ at: q.at, kind: q.kind, enrollmentId: q.enrollment_id, body: q.body }))
  }
}
