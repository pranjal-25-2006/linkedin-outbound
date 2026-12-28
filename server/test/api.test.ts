import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { freshDb } from './db.ts'
import { Auth, createUser } from '../auth.ts'
import { Engine } from '../engine.ts'
import { SimulatedChannel } from '../channel.ts'
import { createApp } from '../app.ts'
import { seedDemo } from '../seed.ts'

const END = Date.UTC(2026, 11, 18, 14)
const db = await freshDb()
const engine = new Engine(db, new SimulatedChannel())
const app = createApp({ db, engine, clockMode: 'simulated', auth: new Auth(db), reset: () => seedDemo(db, END) })
const cookies: Record<string, string> = {}
async function call(who: string, method: string, path: string, body?: unknown) {
  const res = await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json', cookie: cookies[who] ?? '' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await res.text()
  return { status: res.status, headers: res.headers, data: res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text }
}
before(async () => {
  await createUser(db, { email: 'a@x.example', name: 'Ada', role: 'admin', password: 'correct horse' })
  await createUser(db, { email: 'r@x.example', name: 'Rex', role: 'rep', password: 'battery staple' })
  await seedDemo(db, END)
  for (const [who, email, password] of [['admin', 'A@x.example', 'correct horse'], ['rep', 'r@x.example', 'battery staple']] as const) {
    const r = await call('', 'POST', '/auth/login', { email, password })
    assert.equal(r.status, 200)
    assert.match(r.headers.get('set-cookie')!, /HttpOnly.*SameSite=Lax/i)
    cookies[who] = r.headers.get('set-cookie')!.split(';')[0]!
  }
})

test('nothing is readable without signing in', async () => {
  for (const p of ['/me', '/leads', '/leads/1', '/inbox', '/analytics', '/leads/export']) assert.equal((await call('', 'GET', p)).status, 401, p)
  cookies.fake = 'foreword_session=abc'
  assert.equal((await call('fake', 'GET', '/me')).status, 401)
})
test('sign-in is limited after five wrong passwords, and sign-out ends the session', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await call('', 'POST', '/auth/login', { email: 'nobody@x.example', password: 'no' })).status, 401)
  assert.equal((await call('', 'POST', '/auth/login', { email: 'nobody@x.example', password: 'no' })).status, 429)
  const r = await call('', 'POST', '/auth/login', { email: 'r@x.example', password: 'battery staple' })
  cookies.temp = r.headers.get('set-cookie')!.split(';')[0]!
  await call('temp', 'POST', '/auth/logout', {})
  assert.equal((await call('temp', 'GET', '/me')).status, 401)
})
test('requests that are not JSON are refused, which blocks cross-site forms', async () => {
  const res = await app.request('/api/engine/reset', { method: 'POST', headers: { cookie: cookies.admin!, 'content-type': 'text/plain' }, body: '{}' })
  assert.equal(res.status, 400)
})
test('reps can work but not change limits, scoring or the workspace', async () => {
  assert.equal((await call('rep', 'PATCH', '/senders/1', { status: 'paused' })).status, 403)
  assert.equal((await call('rep', 'PUT', '/scoring', {})).status, 403)
  assert.equal((await call('rep', 'POST', '/engine/reset', {})).status, 403)
  assert.equal((await call('rep', 'GET', '/audit')).status, 403)
  assert.equal((await call('rep', 'POST', '/leads/1/notes', { body: 'Called.' })).status, 201)
})
test('a campaign goes from draft to sending', async () => {
  const input = { name: 'New one', goal: '', sender_ids: [1], steps: [{ type: 'message', wait_days: 0, variants: [{ body: 'Hi {{firstName}}' }] }] }
  const id = (await call('rep', 'POST', '/campaigns', input)).data.id
  const bad = await call('rep', 'POST', `/campaigns/${id}/status`, { status: 'active' })
  assert.equal(bad.status, 400)
  assert.match(bad.data.error, /exactly one invitation/)
  input.steps.unshift({ type: 'invite', wait_days: 0, variants: [{ body: '' }] })
  assert.equal((await call('rep', 'PUT', `/campaigns/${id}`, input)).status, 200)
  assert.match((await call('rep', 'POST', `/campaigns/${id}/status`, { status: 'active' })).data.error, /Add leads/)
  const added = await call('rep', 'POST', '/leads/bulk', { filter: { available: '1', industry: 'Software' }, action: { type: 'enroll', campaign_id: id } })
  assert.ok(added.data.added > 10)
  assert.equal((await call('rep', 'POST', `/campaigns/${id}/status`, { status: 'active' })).status, 200)
  await call('rep', 'POST', '/engine/advance', { hours: 96 })
  assert.ok((await call('rep', 'GET', `/campaigns/${id}`)).data.invited > 0)
  assert.equal((await call('rep', 'DELETE', `/campaigns/${id}`)).status, 409)
})
test('import previews, saves, skips duplicates and explains bad rows', async () => {
  const csv = 'Full name,Job title,Company,LinkedIn URL,Employees\nNia Vale,VP Operations,Oak Co,linkedin.example/in/nia-vale/,"1,200"\nNia Vale,VP Operations,Oak Co,https://linkedin.example/in/nia-vale?x=1,1200\n,CEO,Oak Co,https://linkedin.example/in/x,5\nBo Lane,CEO,Oak Co,nope,5'
  const dry = await call('rep', 'POST', '/leads/import', { csv, dry: true })
  assert.deepEqual([dry.data.ready, dry.data.duplicates, dry.data.error_count], [1, 1, 2])
  assert.equal(dry.data.preview[0].company_size, 1200)
  assert.equal((await call('rep', 'GET', '/leads?q=Nia Vale')).data.total, 0)
  await call('rep', 'POST', '/leads/import', { csv, dry: false })
  assert.equal((await call('rep', 'GET', '/leads?q=Nia Vale')).data.total, 1)
  assert.equal((await call('rep', 'POST', '/leads/import', { csv, dry: false })).data.ready, 0)
  assert.equal((await call('rep', 'POST', '/leads/import', { csv: 'a,b\n1,2', dry: true })).status, 400)
})
test('search treats wildcards and quotes as text', async () => {
  assert.equal((await call('rep', 'GET', '/leads?q=%25')).data.total, 0)
  assert.equal((await call('rep', 'GET', `/leads?q=${encodeURIComponent(`' OR 1=1 --`)}`)).data.total, 0)
})
test('answering clears the conversation, and opted-out people cannot be answered', async () => {
  const row = (await call('rep', 'GET', '/inbox')).data.rows.find((r: any) => r.intent !== 'opt_out')
  assert.equal((await call('rep', 'POST', `/inbox/${row.lead_id}/reply`, { body: 'Tuesday at 10?' })).status, 201)
  const after = (await call('rep', 'GET', `/inbox/${row.lead_id}`)).data
  assert.equal(after.conversation.state, 'done')
  assert.equal(after.messages.at(-1).body, 'Tuesday at 10?')
  await call('rep', 'PATCH', `/inbox/${row.lead_id}`, { intent: 'opt_out' })
  assert.equal((await call('rep', 'POST', `/inbox/${row.lead_id}/reply`, { body: 'Hi' })).status, 409)
})
test('analytics parts add up to the whole', async () => {
  const a = (await call('rep', 'GET', '/analytics?days=90')).data
  for (const part of ['campaigns', 'senders', 'industries', 'seniorities']) for (const k of ['invited', 'accepted', 'replied', 'meetings', 'won']) {
    assert.equal(a[part].reduce((n: number, r: any) => n + r[k], 0), a.funnel[k], `${part}.${k}`)
  }
  assert.equal(a.weeks.reduce((n: number, w: any) => n + w.invite, 0), a.funnel.invited)
  assert.equal(a.intents.reduce((n: number, r: any) => n + r.n, 0), a.funnel.replied)
})
test('two replies at the same moment cannot pass the daily message limit', async () => {
  const rows = (await call('rep', 'GET', '/inbox')).data.rows.filter((r: any) => r.intent !== 'opt_out').slice(0, 6)
  for (const r of rows) assert.equal(r.sender_id > 0, true)
  const senders = (await call('admin', 'GET', '/senders')).data
  for (const s of senders) await call('admin', 'PATCH', `/senders/${s.id}`, { daily_messages: Math.min(150, s.messagesToday + 1) })
  const out = await Promise.all(rows.map((r: any) => call('rep', 'POST', `/inbox/${r.lead_id}/reply`, { body: 'Hello' })))
  const allowed = new Set(rows.map((r: any) => r.sender_id)).size
  assert.equal(out.filter((o) => o.status === 201).length, allowed)
  assert.equal(out.filter((o) => o.status === 409).length, rows.length - allowed)
})
test('bad input gets a 400, unknown things a 404', async () => {
  assert.equal((await call('rep', 'POST', '/engine/advance', { hours: -1 })).status, 400)
  assert.equal((await call('rep', 'GET', '/leads?sort=;drop')).status, 400)
  assert.equal((await call('rep', 'GET', '/leads/999999')).status, 404)
  assert.equal((await call('rep', 'GET', '/leads/99999999999')).status, 404)
  assert.equal((await call('rep', 'POST', '/leads/1/notes', { body: 'a\u0000b' })).status, 400)
  assert.equal((await call('rep', 'GET', '/campaigns/abc')).status, 404)
  assert.equal((await call('admin', 'PATCH', '/senders/1', { hour_start: 18, hour_end: 9 })).status, 400)
})
test('the dashboard has every day of the period and the one before it, and its parts agree', async () => {
  const o = (await call('rep', 'GET', '/overview?days=30')).data
  assert.equal(o.days.length, 66)
  const month = o.days.slice(-30), sum = (k: string) => month.reduce((n: number, d: any) => n + d[k], 0)
  assert.equal(sum('invite'), o.funnel.invited)
  assert.ok(sum('warm') > 0 && sum('warm') <= sum('reply'))
  assert.equal(o.stages.filter((s: any) => s.stage !== 'won').reduce((n: number, s: any) => n + s.value, 0), o.open_value)
  const parts = await Promise.all([1, 2, 3, 4].map((id) => call('rep', 'GET', `/overview?days=30&sender=${id}`)))
  assert.equal(parts.reduce((n, p) => n + p.data.funnel.invited, 0), o.funnel.invited)
  assert.equal((await call('rep', 'GET', '/overview?days=3')).status, 400)
})
test('tags are added once, filter the list, travel with the export and come off again', async () => {
  const ids = (await call('rep', 'GET', '/leads?per=3')).data.rows.map((l: any) => l.id)
  for (let i = 0; i < 2; i++) assert.equal((await call('rep', 'POST', '/leads/bulk', { ids, action: { type: 'tag', tag: 'Priority, EU' } })).status, 200)
  const q = `tag=${encodeURIComponent('Priority, EU')}`, r = (await call('rep', 'GET', `/leads?${q}`)).data
  assert.equal(r.total, 3)
  assert.equal(r.rows[0].tags.filter((t: string) => t === 'Priority, EU').length, 1)
  assert.match((await call('rep', 'GET', `/leads/export?${q}`)).data, /Priority, EU/)
  assert.ok((await call('rep', 'GET', '/me')).data.tags.includes('Priority, EU'))
  await call('rep', 'POST', '/leads/bulk', { ids: [ids[0]], action: { type: 'untag', tag: 'Priority, EU' } })
  assert.deepEqual((await call('rep', 'PATCH', `/leads/${ids[1]}`, { tags: [] })).data.tags, [])
  assert.equal((await call('rep', 'GET', `/leads?${q}`)).data.total, 1)
})
test('saved replies can be written, changed and removed, and a broken variable is refused', async () => {
  const mine = async () => (await call('rep', 'GET', '/replies')).data.find((r: any) => r.name === 'Send the deck')
  assert.equal((await call('rep', 'POST', '/replies', { name: 'Send the deck', intent: 'question', body: 'Hi {{nope}}' })).status, 400)
  assert.equal((await call('rep', 'POST', '/replies', { name: 'Send the deck', intent: 'question', body: 'Here it is, {{firstName}}.' })).status, 201)
  const { id } = await mine()
  await call('rep', 'PUT', `/replies/${id}`, { name: 'Send the deck', intent: 'interested', body: 'Here you go, {{firstName}}.' })
  assert.equal((await mine()).intent, 'interested')
  await call('rep', 'DELETE', `/replies/${id}`)
  assert.equal(await mine(), undefined)
  assert.equal((await call('rep', 'PUT', `/replies/${id}`, { name: 'x', intent: 'question', body: 'y' })).status, 404)
})
test('admins manage accounts, a new password ends old sessions, and one admin always stays', async () => {
  assert.equal((await call('rep', 'GET', '/team')).status, 403)
  const person = { name: 'Sam', email: 'S@x.example', role: 'rep', password: 'long enough' }
  assert.equal((await call('admin', 'POST', '/team', { ...person, password: 'short' })).status, 400)
  assert.equal((await call('admin', 'POST', '/team', person)).status, 201)
  assert.equal((await call('admin', 'POST', '/team', person)).status, 409)
  const team = (await call('admin', 'GET', '/team')).data
  assert.equal(JSON.stringify(team).includes('pass_hash'), false)
  const sam = team.find((u: any) => u.name === 'Sam').id, ada = team.find((u: any) => u.name === 'Ada').id
  cookies.sam = (await call('', 'POST', '/auth/login', person)).headers.get('set-cookie')!.split(';')[0]!
  await call('admin', 'PATCH', `/team/${sam}`, { password: 'another long one' })
  assert.equal((await call('sam', 'GET', '/me')).status, 401)
  assert.equal((await call('admin', 'PATCH', `/team/${ada}`, { role: 'rep' })).status, 409)
  assert.equal((await call('admin', 'DELETE', `/team/${ada}`)).status, 409)
  assert.equal((await call('admin', 'DELETE', `/team/${sam}`)).status, 200)
})
test('the public demo lets a visitor pick a role, and keeps its shared accounts fixed', async () => {
  const demo = createApp({
    db, engine, clockMode: 'simulated', auth: new Auth(db), secureCookies: true, reset: () => seedDemo(db, END),
    openDemo: { address: () => '1', enter: async (role) => (await db.get('SELECT id, email, name, role FROM users WHERE email=?', role === 'admin' ? 'a@x.example' : 'r@x.example')) as any },
  })
  const ask = (method: string, path: string, body?: unknown, cookie = '') => demo.request(`/api${path}`, { method, headers: { 'content-type': 'application/json', cookie }, body: body === undefined ? undefined : JSON.stringify(body) })
  assert.equal((await ask('GET', '/me')).status, 401)
  assert.equal((await ask('POST', '/auth/demo', { role: 'owner' })).status, 400)
  const r = await ask('POST', '/auth/demo', { role: 'admin' }), cookie = r.headers.get('set-cookie')!.split(';')[0]!
  assert.match(r.headers.get('set-cookie')!, /HttpOnly.*Secure/i)
  assert.equal((await ask('GET', '/me', undefined, cookie)).status, 200)
  assert.equal((await ask('POST', '/team', { name: 'Sam', email: 's@x.example', role: 'rep', password: 'long enough' }, cookie)).status, 409)
  assert.equal((await call('', 'POST', '/auth/demo', { role: 'admin' })).status, 401) // not there on a normal server
})
