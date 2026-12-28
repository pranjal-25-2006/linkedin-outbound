import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { freshDb } from './db.ts'
import { migrate } from '../db.ts'
import { isInside, post as realPost } from '../post.ts'
import { deliver, type Post } from '../webhooks.ts'
import { createApp } from '../app.ts'
import { Engine } from '../engine.ts'
import { SimulatedChannel } from '../channel.ts'
import { seedDemo } from '../seed.ts'

const db = await freshDb()
await seedDemo(db, Date.UTC(2026, 11, 18, 14))
let answer = ''
const got: { url: string; body: any; raw: string; sign: string }[] = []
const post: Post = async (url, raw, h) => { if (!answer) got.push({ url, raw, body: JSON.parse(raw), sign: h['x-foreword-signature']! }); return answer }
const app = createApp({ db, engine: new Engine(db, new SimulatedChannel()), clockMode: 'simulated', post, fixedUser: { id: 1, name: 'Ada', email: 'a@x.example', role: 'admin' } })
const call = async (method: string, path: string, body?: unknown) => { const r = await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, data: await r.json() as any } }

test('a webhook gets new events once, signed, and catches up after a failure', async () => {
  assert.equal((await call('POST', '/webhooks', { name: 'CRM', url: 'http://crm.example/in', events: ['reply'] })).status, 400)
  assert.equal((await call('POST', '/webhooks', { name: 'CRM', url: 'https://crm.example/in', events: ['reply', 'meeting'] })).status, 201)
  await deliver(db, post)
  assert.equal(got.length, 0, 'nothing from before it was added')
  answer = 'the receiver answered 500'
  await new Engine(db, new SimulatedChannel()).tick(Date.UTC(2026, 11, 23, 14))
  await deliver(db, post)
  assert.equal((await call('GET', '/webhooks')).data.hooks[0].last_error, answer)
  answer = ''
  await Promise.all([deliver(db, post), deliver(db, post)])
  while ((await db.get('SELECT 1 FROM events WHERE id>(SELECT cursor FROM webhooks) AND type IN (\'reply\',\'meeting\')'))) await deliver(db, post)
  assert.ok(got.length > 0)
  assert.equal(new Set(got.map((g) => g.body.id)).size, got.length)
  assert.ok(got.every((g) => g.body.event === 'reply' && g.body.message && g.body.lead.name))
  const hook = (await call('GET', '/webhooks')).data.hooks[0]
  assert.equal(got[0]!.sign, `sha256=${createHmac('sha256', hook.secret).update(got[0]!.raw).digest('hex')}`)
  assert.deepEqual([hook.sent, hook.last_error], [got.length, ''])
})
test('webhooks can not reach the server\'s own network', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.1.1', '172.20.0.1', '::1', 'fd00::1', '::ffff:127.0.0.1']) assert.equal(isInside(ip), true, ip)
  for (const ip of ['93.184.216.34', '2606:2800:220:1::1']) assert.equal(isInside(ip), false, ip)
  assert.match(await realPost('https://127.0.0.1/x', '{}', {}), /not on the public internet/)
  assert.match(await realPost('https://localhost/x', '{}', {}), /not on the public internet/)
})
test('a database from the first release is upgraded in place and keeps its data', async () => {
  await db.run('DROP TABLE webhooks')
  await db.run('ALTER TABLE leads DROP COLUMN tags')
  await db.run('UPDATE foreword_meta SET version=1')
  const before = await db.get('SELECT COUNT(*) n FROM leads')
  await Promise.all([migrate(db), migrate(db)])
  assert.deepEqual(await db.get('SELECT COUNT(*) n FROM leads WHERE tags=\'{}\''), before)
  assert.equal((await db.get('SELECT version FROM foreword_meta'))!.version, 2)
})
