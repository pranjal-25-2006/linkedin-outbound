import { test } from 'node:test'
import assert from 'node:assert/strict'
import { freshDb } from './db.ts'
import { insertMany, migrate, saveSetting, setting } from '../db.ts'
import { Engine } from '../engine.ts'
import { dailyInvites } from '../world.ts'
import { SimulatedChannel, type Channel, type Inbound, type Outbound } from '../channel.ts'
import { createCampaign, enroll, getCampaign, setCampaignStatus, updateCampaign, type CampaignInput } from '../campaigns.ts'
import { LEAD_COLS } from '../leads.ts'
import { DAY, HOUR, isWeekend } from '../domain/time.ts'
import { buildDemo, seedDemo } from '../seed.ts'
import { funnel } from '../analytics.ts'

const MONDAY = Date.UTC(2026, 9, 5) // 5 October 2026
class FakeChannel implements Channel {
  name = 'fake'; sent: Outbound[] = []; inbox: Inbound[] = []; withdrawn: number[] = []
  async open() {}
  async close() {}
  send(m: Outbound) { this.sent.push(m) }
  withdraw(id: number) { this.withdrawn.push(id) }
  poll(now: number) { const out = this.inbox.filter((m) => m.at <= now); this.inbox = this.inbox.filter((m) => m.at > now); return out }
  expecting() { return this.inbox.map((m) => m.enrollmentId) }
}
const SEQ: CampaignInput = {
  name: 'Test', goal: '', sender_ids: [1],
  steps: [{ type: 'invite', wait_days: 0, variants: [{ body: 'Hi {{firstName}}' }] }, { type: 'message', wait_days: 1, variants: [{ body: 'Hello {{firstName}} at {{company}}?' }] }, { type: 'message', wait_days: 3, variants: [{ body: 'Again, {{firstName}}' }] }],
}
async function setup(n: number, limits = { daily: 10, weekly: 30 }) {
  const db = await freshDb(), ch = new FakeChannel(), engine = new Engine(db, ch)
  await saveSetting(db, 'clock', MONDAY)
  await db.run('INSERT INTO senders(name,title,daily_invites,weekly_invites) VALUES(?,?,?,?)', 'Sam Test', '', limits.daily, limits.weekly)
  await insertMany(db, 'leads', LEAD_COLS, Array.from({ length: n }, (_, i) => ({ first_name: `P${i}`, last_name: 'X', title: 'COO', seniority: 'C-level', company: 'Acme', industry: 'Retail', company_size: 10, location: '', profile_url: `https://linkedin.example/in/${i}`, source: 'test', score: 50, stage_at: MONDAY, created_at: MONDAY })))
  const ids = (await db.all('SELECT id FROM leads ORDER BY id')).map((l) => l.id as number)
  const id = await createCampaign(db, SEQ, MONDAY)
  await enroll(db, id, ids, MONDAY)
  await setCampaignStatus(db, id, 'active', MONDAY)
  return { db, ch, engine, id, ids }
}

test('invitations respect the daily limit, the rolling weekly limit, working hours and weekends', async () => {
  const { ch, engine } = await setup(100)
  await engine.tick(MONDAY + 14 * DAY)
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

test('messages wait for the acceptance, and a reply stops the sequence', async () => {
  const { db, ch, engine, ids } = await setup(1)
  await engine.tick(MONDAY + 3 * DAY)
  assert.deepEqual(ch.sent.map((m) => m.type), ['invite'])
  ch.inbox.push({ at: MONDAY + 3 * DAY + HOUR, kind: 'accept', enrollmentId: 1, body: '' })
  await engine.tick(MONDAY + 5 * DAY)
  assert.equal(ch.sent[1]!.body, 'Hello P0 at Acme?')
  ch.inbox.push({ at: MONDAY + 5 * DAY + HOUR, kind: 'reply', enrollmentId: 1, body: 'Happy to have a call.' })
  await engine.tick(MONDAY + 30 * DAY)
  assert.equal(ch.sent.length, 2)
  assert.equal((await db.get('SELECT stage FROM leads WHERE id=?', ids[0]!))!.stage, 'replied')
  assert.equal((await db.get('SELECT intent FROM conversations'))!.intent, 'interested')
})

test('an out-of-office reply pauses the sequence for a week instead of ending it', async () => {
  const { ch, engine } = await setup(1)
  ch.inbox.push({ at: MONDAY + 1 * DAY, kind: 'accept', enrollmentId: 1, body: '' }, { at: MONDAY + 3 * DAY, kind: 'reply', enrollmentId: 1, body: 'I am out of the office.' })
  await engine.tick(MONDAY + 21 * DAY)
  assert.equal(ch.sent.length, 3)
  assert.ok(ch.sent[2]!.at >= MONDAY + 10 * DAY)
})

test('an opt-out suppresses the lead and blocks later campaigns', async () => {
  const { db, ch, engine, ids } = await setup(1)
  ch.inbox.push({ at: MONDAY + 1 * DAY, kind: 'accept', enrollmentId: 1, body: '' }, { at: MONDAY + 3 * DAY, kind: 'reply', enrollmentId: 1, body: 'Please remove me.' })
  await engine.tick(MONDAY + 10 * DAY)
  assert.equal((await db.get('SELECT suppressed s FROM leads'))!.s, true)
  const r = await enroll(db, await createCampaign(db, SEQ, MONDAY), ids, MONDAY)
  assert.deepEqual([r.added, r.skipped.suppressed], [0, 1])
})

test('unanswered invitations are withdrawn after 21 days', async () => {
  const { db, ch, engine } = await setup(1)
  await engine.tick(MONDAY + 25 * DAY)
  assert.deepEqual(ch.withdrawn, [1])
  assert.equal((await db.get('SELECT state FROM enrollments'))!.state, 'withdrawn')
})

test('a paused campaign sends nothing', async () => {
  const { db, ch, engine, id } = await setup(20)
  await setCampaignStatus(db, id, 'paused', MONDAY)
  await engine.tick(MONDAY + 5 * DAY)
  assert.equal(ch.sent.length, 0)
})

test('ticking in small or large steps sends the same thing', async () => {
  const run = async (step: number) => {
    const { ch, engine } = await setup(40)
    for (let t = MONDAY + step; t <= MONDAY + 4 * DAY; t += step) await engine.tick(t)
    return ch.sent.map((m) => `${m.at}:${m.lead.id}:${m.type}`)
  }
  const whole = await run(4 * DAY)
  assert.ok(whole.length > 20)
  assert.deepEqual(await run(40 * 60_000), whole)
})
test('two servers ticking at once do the work once', async () => {
  const { db, ch, engine } = await setup(30)
  await Promise.all([engine.tick(MONDAY + DAY), new Engine(db, ch).tick(MONDAY + DAY), engine.tick(MONDAY + DAY)])
  assert.equal(ch.sent.length, 10)
  assert.equal((await db.get('SELECT COUNT(*) n FROM events'))!.n, 10)
})
test('a failed run changes nothing', async () => {
  const { db, ch, engine } = await setup(5)
  ch.close = async () => { throw new Error('provider down') }
  await assert.rejects(engine.tick(MONDAY + DAY), /provider down/)
  assert.equal((await db.get('SELECT COUNT(*) n FROM events'))!.n, 0)
  assert.equal(await setting(db, 'clock', 0), MONDAY)
})
test('a database that belongs to another app is refused', async () => {
  const db = await freshDb()
  await db.run('DROP SCHEMA public CASCADE')
  await db.run('CREATE SCHEMA public')
  await db.run('CREATE TABLE users (id int)')
  await assert.rejects(migrate(db), /separate database/)
})

test('a live server does not send its backlog in a burst after downtime', async () => {
  const { ch, engine } = await setup(100)
  await engine.tick(MONDAY + 3 * DAY + 12 * HOUR, { skipMissed: true })
  assert.ok(ch.sent.length <= 3, String(ch.sent.length))
})

test('a lead can only be in one live sequence', async () => {
  const { db, ids } = await setup(2)
  assert.equal((await enroll(db, await createCampaign(db, SEQ, MONDAY), ids, MONDAY)).skipped.busy, 2)
  await assert.rejects(db.run('INSERT INTO enrollments(campaign_id,lead_id,sender_id,due_at,created_at) VALUES(2,?,1,0,0)', ids[0]!), /one_live_enrollment/)
})

test('editing a paused campaign keeps old results with the old wording', async () => {
  const { db, engine, id } = await setup(10)
  await engine.tick(MONDAY + 2 * DAY)
  await assert.rejects(updateCampaign(db, id, SEQ), /Pause/)
  await setCampaignStatus(db, id, 'paused', MONDAY)
  await assert.rejects(updateCampaign(db, id, { ...SEQ, steps: SEQ.steps.slice(0, 2) }), /part-way/)
  const steps = structuredClone(SEQ.steps)
  steps[0]!.variants[0]!.body = 'New note for {{firstName}}'
  await updateCampaign(db, id, { ...SEQ, steps })
  const c = await getCampaign(db, id)
  assert.equal(c.steps[0].variants[0].sent, 0)
  assert.equal(c.steps[0].done, 10)
})

test('moving a deal back removes the outcomes that no longer hold', async () => {
  const { db, engine, ids } = await setup(1)
  const types = async () => (await db.all(`SELECT type FROM events WHERE type IN ('meeting','proposal','won','lost') ORDER BY id`)).map((e) => e.type)
  await engine.forLeads(ids, MONDAY, (w) => w.setStage(ids[0]!, 'won', MONDAY, 5000))
  assert.deepEqual(await types(), ['meeting', 'proposal', 'won'])
  await engine.forLeads(ids, MONDAY, (w) => w.setStage(ids[0]!, 'meeting', MONDAY))
  assert.deepEqual(await types(), ['meeting'])
})

test('new senders warm up week by week', async () => {
  const s = { daily_invites: 14, warmup_from: MONDAY }
  assert.deepEqual([0, 7, 14, 21, 28].map((d) => dailyInvites(s, MONDAY + d * DAY)), [5, 8, 11, 14, 14])
})

test('the demo workspace is repeatable and its funnel never widens', async () => {
  const end = Date.UTC(2026, 11, 18, 14), db = await freshDb()
  await seedDemo(db, end)
  const f = await funnel(db, { from: 0, to: end + 1, campaign: 0, sender: 0 })
  assert.ok(f.invited > 500 && f.invited >= f.accepted && f.accepted >= f.replied && f.replied >= f.meetings && f.meetings >= f.won && f.won > 0)
  assert.deepEqual(buildDemo(end).w.events, buildDemo(end).w.events)
  const n = async (sql: string, ...p: number[]) => (await db.get(sql, ...p))!.n
  assert.equal(await n(`SELECT COUNT(*) n FROM events m WHERE type='message' AND NOT EXISTS (SELECT 1 FROM events a WHERE a.enrollment_id=m.enrollment_id AND a.type='accept' AND a.at<=m.at)`), 0)
  assert.equal(await n('SELECT COUNT(*) n FROM events WHERE at>?', end), 0)
  // New rows must not collide with the ids the seed wrote.
  await new Engine(db, new SimulatedChannel()).tick(end + 3 * DAY)
  assert.ok(await createCampaign(db, SEQ, end) > 5)
  assert.ok(await n('SELECT COUNT(*) n FROM events WHERE at>?', end) > 10)
})
