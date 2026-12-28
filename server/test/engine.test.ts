import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openNodeDb } from '../db.node.ts'
import { saveSetting } from '../db.ts'
import { Engine, dailyInvites } from '../engine.ts'
import type { Channel, Inbound, Outbound } from '../channel.ts'
import { createCampaign, enroll, getCampaign, setCampaignStatus, updateCampaign, type CampaignInput } from '../campaigns.ts'
import { insertLead } from '../leads.ts'
import { DAY, HOUR, isWeekend } from '../domain/time.ts'
import { seedDemo } from '../seed.ts'
import { funnel } from '../analytics.ts'

const MONDAY = Date.UTC(2026, 9, 5) // 5 October 2026
class FakeChannel implements Channel {
  name = 'fake'; sent: (Outbound & { type: string })[] = []; inbox: Inbound[] = []; withdrawn: number[] = []
  visit(m: Outbound) { this.sent.push({ ...m, type: 'visit' }) }
  like(m: Outbound) { this.sent.push({ ...m, type: 'like' }) }
  invite(m: Outbound) { this.sent.push({ ...m, type: 'invite' }) }
  message(m: Outbound) { this.sent.push({ ...m, type: 'message' }) }
  reply(m: Outbound) { this.sent.push({ ...m, type: 'reply' }) }
  withdraw(id: number) { this.withdrawn.push(id) }
  poll(now: number) { const out = this.inbox.filter((m) => m.at <= now); this.inbox = this.inbox.filter((m) => m.at > now); return out }
}
const SEQ: CampaignInput = {
  name: 'Test', goal: '', sender_ids: [1],
  steps: [{ type: 'invite', wait_days: 0, variants: [{ body: 'Hi {{firstName}}' }] }, { type: 'message', wait_days: 1, variants: [{ body: 'Hello {{firstName}} at {{company}}?' }] }, { type: 'message', wait_days: 3, variants: [{ body: 'Again, {{firstName}}' }] }],
}
function setup(n: number, limits = { daily: 10, weekly: 30 }) {
  const db = openNodeDb(':memory:'), ch = new FakeChannel(), engine = new Engine(db, ch)
  saveSetting(db, 'clock', MONDAY)
  db.run('INSERT INTO senders(id,name,title,daily_invites,weekly_invites) VALUES(1,?,?,?,?)', 'Sam Test', '', limits.daily, limits.weekly)
  const ids = Array.from({ length: n }, (_, i) => insertLead(db, { first_name: `P${i}`, last_name: 'X', title: 'COO', seniority: 'C-level', company: 'Acme', industry: 'Retail', company_size: 10, location: '', profile_url: `https://linkedin.example/in/${i}`, score: 50 }, 'test', MONDAY))
  const id = createCampaign(db, SEQ, MONDAY)
  enroll(db, id, ids, MONDAY)
  setCampaignStatus(db, id, 'active', MONDAY)
  return { db, ch, engine, id, ids }
}

test('invitations respect the daily limit, the rolling weekly limit, working hours and weekends', () => {
  const { ch, engine } = setup(100)
  engine.tick(MONDAY + 14 * DAY)
  const at = ch.sent.map((m) => m.at)
  const perDay = new Map<number, number>()
  for (const t of at) {
    perDay.set(Math.floor(t / DAY), (perDay.get(Math.floor(t / DAY)) ?? 0) + 1)
    assert.ok(!isWeekend(t))
    const h = new Date(t).getUTCHours()
    assert.ok(h >= 8 && h < 17, `sent at ${h}:00`)
    assert.ok(at.filter((x) => x > t - 7 * DAY && x <= t).length <= 30)
  }
  assert.ok(Math.max(...perDay.values()) <= 10)
  assert.ok(new Set(at.slice(0, 10).map((t) => Math.floor(t / HOUR))).size >= 5, 'spread over the day')
})

test('messages wait for the acceptance, and a reply stops the sequence', () => {
  const { db, ch, engine, ids } = setup(1)
  engine.tick(MONDAY + 3 * DAY)
  assert.deepEqual(ch.sent.map((m) => m.type), ['invite'])
  ch.inbox.push({ at: MONDAY + 3 * DAY + HOUR, kind: 'accept', enrollmentId: 1, body: '' })
  engine.tick(MONDAY + 5 * DAY)
  assert.equal(ch.sent[1]!.body, 'Hello P0 at Acme?')
  ch.inbox.push({ at: MONDAY + 5 * DAY + HOUR, kind: 'reply', enrollmentId: 1, body: 'Happy to have a call.' })
  engine.tick(MONDAY + 30 * DAY)
  assert.equal(ch.sent.length, 2)
  assert.equal(db.get('SELECT stage FROM leads WHERE id=?', ids[0]!)!.stage, 'replied')
  assert.equal(db.get('SELECT intent FROM conversations')!.intent, 'interested')
})

test('an out-of-office reply pauses the sequence for a week instead of ending it', () => {
  const { ch, engine } = setup(1)
  ch.inbox.push({ at: MONDAY + 1 * DAY, kind: 'accept', enrollmentId: 1, body: '' }, { at: MONDAY + 3 * DAY, kind: 'reply', enrollmentId: 1, body: 'I am out of the office.' })
  engine.tick(MONDAY + 21 * DAY)
  assert.equal(ch.sent.length, 3)
  assert.ok(ch.sent[2]!.at >= MONDAY + 10 * DAY)
})

test('an opt-out suppresses the lead and blocks later campaigns', () => {
  const { db, ch, engine, ids } = setup(1)
  ch.inbox.push({ at: MONDAY + 1 * DAY, kind: 'accept', enrollmentId: 1, body: '' }, { at: MONDAY + 3 * DAY, kind: 'reply', enrollmentId: 1, body: 'Please remove me.' })
  engine.tick(MONDAY + 10 * DAY)
  assert.equal(db.get('SELECT suppressed s FROM leads')!.s, 1)
  const r = enroll(db, createCampaign(db, SEQ, MONDAY), ids, MONDAY)
  assert.deepEqual([r.added, r.skipped.suppressed], [0, 1])
})

test('unanswered invitations are withdrawn after 21 days', () => {
  const { db, ch, engine } = setup(1)
  engine.tick(MONDAY + 25 * DAY)
  assert.deepEqual(ch.withdrawn, [1])
  assert.equal(db.get('SELECT state FROM enrollments')!.state, 'withdrawn')
})

test('a paused campaign sends nothing', () => {
  const { db, ch, engine, id } = setup(20)
  setCampaignStatus(db, id, 'paused', MONDAY)
  engine.tick(MONDAY + 5 * DAY)
  assert.equal(ch.sent.length, 0)
})

test('ticking in small or large steps sends the same thing', () => {
  const a = setup(40), b = setup(40)
  a.engine.tick(MONDAY + 4 * DAY)
  for (let t = MONDAY; t <= MONDAY + 4 * DAY; t += 7 * 60_000) b.engine.tick(t)
  b.engine.tick(MONDAY + 4 * DAY)
  const key = (c: FakeChannel) => c.sent.map((m) => `${m.at}:${m.leadId}:${m.type}`)
  assert.deepEqual(key(a.ch), key(b.ch))
})

test('a live server does not send its backlog in a burst after downtime', () => {
  const { ch, engine } = setup(100)
  engine.tick(MONDAY + 3 * DAY + 12 * HOUR, { skipMissed: true })
  assert.ok(ch.sent.length <= 3, String(ch.sent.length))
})

test('a lead can only be in one live sequence', () => {
  const { db, ids } = setup(2)
  assert.equal(enroll(db, createCampaign(db, SEQ, MONDAY), ids, MONDAY).skipped.busy, 2)
  assert.throws(() => db.run('INSERT INTO enrollments(campaign_id,lead_id,sender_id,due_at,created_at) VALUES(2,?,1,0,0)', ids[0]!), /UNIQUE/)
})

test('editing a paused campaign keeps old results with the old wording', () => {
  const { db, engine, id } = setup(10)
  engine.tick(MONDAY + 2 * DAY)
  assert.throws(() => updateCampaign(db, id, SEQ), /Pause/)
  setCampaignStatus(db, id, 'paused', MONDAY)
  assert.throws(() => updateCampaign(db, id, { ...SEQ, steps: SEQ.steps.slice(0, 2) }), /part-way/)
  const steps = structuredClone(SEQ.steps)
  steps[0]!.variants[0]!.body = 'New note for {{firstName}}'
  updateCampaign(db, id, { ...SEQ, steps })
  const c = getCampaign(db, id) as any
  assert.equal(c.steps[0].variants[0].sent, 0)
  assert.equal(c.steps[0].done, 10)
})

test('moving a deal back removes the outcomes that no longer hold', () => {
  const { db, engine, ids } = setup(1)
  const types = () => db.all(`SELECT type FROM events WHERE type IN ('meeting','proposal','won','lost') ORDER BY id`).map((e) => e.type)
  engine.setStage(ids[0]!, 'won', MONDAY, 5000)
  assert.deepEqual(types(), ['meeting', 'proposal', 'won'])
  engine.setStage(ids[0]!, 'meeting', MONDAY)
  assert.deepEqual(types(), ['meeting'])
})

test('new senders warm up week by week', () => {
  const s = { daily_invites: 14, warmup_from: MONDAY }
  assert.deepEqual([0, 7, 14, 21, 28].map((d) => dailyInvites(s, MONDAY + d * DAY)), [5, 8, 11, 14, 14])
})

test('the demo workspace is repeatable and its funnel never widens', () => {
  const end = Date.UTC(2026, 11, 18, 14)
  const run = () => { const db = openNodeDb(':memory:'); seedDemo(db, end); return db }
  const db = run(), f = funnel(db, { from: 0, to: end + 1, campaign: 0, sender: 0 }) as any
  assert.ok(f.invited > 500 && f.invited >= f.accepted && f.accepted >= f.replied && f.replied >= f.meetings && f.meetings >= f.won && f.won > 0)
  assert.deepEqual(run().get('SELECT COUNT(*) n, SUM(at) s FROM events'), db.get('SELECT COUNT(*) n, SUM(at) s FROM events'))
  assert.equal(db.get(`SELECT COUNT(*) n FROM events WHERE type='message' AND NOT EXISTS (SELECT 1 FROM events a WHERE a.enrollment_id=events.enrollment_id AND a.type='accept' AND a.at<=events.at)`)!.n, 0)
  assert.equal(db.get(`SELECT COUNT(*) n FROM events WHERE at>?`, end)!.n, 0)
})
