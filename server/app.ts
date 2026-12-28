import { Hono, type Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { saveSetting, type DB, type Row } from './db.ts'
import { ApiError } from './errors.ts'
import { changeUser, createUser, listUsers, MIN_PASSWORD, removeUser, type Auth, type User } from './auth.ts'
import { deliver, HOOK_EVENTS, newSecret, ping, type Post } from './webhooks.ts'
import { clock, type Engine } from './engine.ts'
import { capacity, leadVars, STAGES } from './world.ts'
import { INTENTS } from './domain/classify.ts'
import { lint, render, VARIABLES } from './domain/template.ts'
import { DAY, HOUR, hourOf, isWeekend, startOfDay } from './domain/time.ts'
import * as campaigns from './campaigns.ts'
import * as leads from './leads.ts'
import { analytics, overview, pipeline } from './analytics.ts'

export interface AppOptions {
  db: DB
  engine: Engine
  /** `simulated`: time moves when someone presses "Run". `real`: a worker follows the wall clock. */
  clockMode: 'simulated' | 'real'
  auth?: Auth
  /** The in-browser demo has no login and passes its user here instead. */
  fixedUser?: User
  secureCookies?: boolean
  /** Sends one webhook call. Absent in the in-browser demo, which never talks to the network. */
  post?: Post
  /** Rebuilds the demo workspace. Absent on a workspace with real data. */
  reset?: () => Promise<void>
  /** A public demo: visitors pick a role instead of signing in, accounts are fixed, and the first visit of a day starts the data over. */
  openDemo?: { enter(role: User['role']): Promise<User>; address(c: Context): string }
}
type Env = { Variables: { user: User } }
const COOKIE = 'foreword_session'
const Int = z.number().int().min(0).max(2_147_483_647)
const Ref = z.coerce.number().int().min(0).max(2_147_483_647).default(0)
const Tag = z.string().trim().min(1, 'Write a tag first.').max(40)
const Id = z.coerce.number().int().positive().max(2_147_483_647)

export function createApp({ db, engine, clockMode, auth, fixedUser, secureCookies, post, reset, openDemo }: AppOptions) {
  const app = new Hono<Env>()
  const now = async () => (clockMode === 'real' ? Date.now() : clock(db))
  const id = (c: Context) => { const r = Id.safeParse(c.req.param('id')); if (!r.success) throw new ApiError(404, 'Not found.'); return r.data }
  const body = async <T,>(c: Context, schema: z.ZodType<T>): Promise<T> => {
    const text = await c.req.text()
    if (text.includes('\\u0000')) throw new ApiError(400, 'That text has a character that can\'t be stored.')
    let json: unknown
    try { json = JSON.parse(text) } catch { throw new ApiError(400, 'Send JSON.') }
    return schema.parse(json)
  }
  const admin = (c: Context<Env>) => { if (c.get('user').role !== 'admin') throw new ApiError(403, 'Only an admin can do that.') }
  const audit = async (c: Context<Env>, action: string, detail = '') => db.run('INSERT INTO audit(at,user_name,action,detail) VALUES(?,?,?,?)', await now(), c.get('user').name, action, detail)

  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json({ error: err.message, details: err.details }, err.status)
    if (err instanceof z.ZodError) {
      const i = err.issues[0]!
      return c.json({ error: i.path.length && i.code !== 'custom' ? `${i.path.join('.')}: ${i.message}` : i.message }, 400)
    }
    console.error(err)
    return c.json({ error: 'Something went wrong on the server.' }, 500)
  })
  app.notFound((c) => c.json({ error: 'Not found.' }, 404))

  const api = new Hono<Env>()
  api.use(bodyLimit({ maxSize: 3 * 1024 * 1024, onError: (c) => c.json({ error: 'That is over the 3 MB limit.' }, 413) }))
  api.use(async (c, next) => {
    // A cross-site form can't send JSON without a CORS preflight, and none is ever granted. SameSite cookies are the second lock.
    if (!['GET', 'HEAD'].includes(c.req.method) && !c.req.header('content-type')?.startsWith('application/json')) throw new ApiError(400, 'Send JSON.')
    await next()
  })

  api.get('/health', async (c) => { await db.get('SELECT 1'); return c.json({ ok: true, open_demo: !!openDemo }) })
  if (auth) {
    const cookie = (c: Context, s: { token: string; maxAge: number }) => setCookie(c, COOKIE, s.token, { httpOnly: true, sameSite: 'Lax', secure: secureCookies, path: '/', maxAge: s.maxAge })
    if (openDemo) {
      const visits = new Map<string, { n: number; until: number }>()
      api.post('/auth/demo', async (c) => {
        const { role } = await body(c, z.object({ role: z.enum(['admin', 'rep']) }))
        const who = openDemo.address(c), t = Date.now(), v = visits.get(who)
        if (v && v.until > t && v.n >= 30) throw new ApiError(429, 'Too many visits from this address. Try again in an hour.')
        if (visits.size > 5000) visits.clear()
        visits.set(who, v && v.until > t ? { ...v, n: v.n + 1 } : { n: 1, until: t + HOUR })
        const s = await auth.open(await openDemo.enter(role))
        cookie(c, s)
        return c.json({ user: s.user })
      })
    }
    api.post('/auth/login', async (c) => {
      const b = await body(c, z.object({ email: z.string().max(200), password: z.string().max(200) }))
      const s = await auth.login(b.email, b.password)
      cookie(c, s)
      return c.json({ user: s.user })
    })
    api.post('/auth/logout', async (c) => { await auth.logout(getCookie(c, COOKIE)); deleteCookie(c, COOKIE, { path: '/' }); return c.json({ ok: true }) })
  }
  api.use(async (c, next) => {
    const user = fixedUser ?? (await auth?.user(getCookie(c, COOKIE)))
    if (!user) throw new ApiError(401, 'Sign in to continue.')
    c.set('user', user)
    await next()
    // Whatever that request changed may be news for a webhook. Nobody waits for it.
    if (post && c.req.method !== 'GET' && c.res.ok) deliver(db, post).catch((err) => console.error('Webhooks:', err))
  })

  // Everything below needs a signed-in user.
  const usage = async (t: number) => new Map((await db.all(`SELECT sender_id, COUNT(*) FILTER (WHERE type='invite' AND at>=?) "invitesToday", COUNT(*) FILTER (WHERE type='invite') "invitesWeek",
      COUNT(*) FILTER (WHERE type IN ('message','manual') AND at>=?) "messagesToday" FROM events WHERE type IN ('invite','message','manual') AND at>=? AND sender_id IS NOT NULL GROUP BY sender_id`, startOfDay(t - 1), startOfDay(t - 1), t - 7 * DAY)).map((u) => [u.sender_id as number, u]))
  const senders = async () => {
    const t = await now()
    const [rows, used] = await Promise.all([
      db.all(`SELECT s.*, (SELECT COUNT(*) FROM enrollments e JOIN campaigns c ON c.id=e.campaign_id WHERE e.sender_id=s.id AND e.state='active' AND c.status='active') queued,
        (SELECT COUNT(*) FROM enrollments e WHERE e.sender_id=s.id AND e.state='waiting') pending FROM senders s ORDER BY s.id`),
      usage(t),
    ])
    return rows.map((s) => {
      const u = used.get(s.id)
      return { ...s, ...capacity(s, { invitesToday: u?.invitesToday ?? 0, invitesWeek: u?.invitesWeek ?? 0, messagesToday: u?.messagesToday ?? 0 }, t), working: s.status === 'active' && !isWeekend(t) && hourOf(t) >= s.hour_start && hourOf(t) < s.hour_end }
    })
  }
  api.get('/me', async (c) => {
    const [t, unread, facets] = await Promise.all([now(), db.get(`SELECT COUNT(*) n FROM conversations WHERE state='open' AND unread`), leads.facets(db)])
    return c.json({ user: c.get('user'), clock: t, clockMode, channel: engine.channel.name, canReset: !!reset, hasLogin: !!auth, unread: unread!.n, variables: VARIABLES, intents: INTENTS, stages: STAGES, ...facets })
  })
  api.get('/overview', async (c) => {
    const f = z.object({ days: z.coerce.number().int().min(7).max(365).default(30), campaign: Ref, sender: Ref }).parse(c.req.query())
    const [o, s, all] = await Promise.all([now().then((t) => overview(db, t, f)), senders(), campaigns.listCampaigns(db)])
    return c.json({ ...o, senders: s, campaigns: all })
  })

  api.get('/campaigns', async (c) => c.json(await campaigns.listCampaigns(db)))
  api.post('/campaigns', async (c) => {
    const newId = await campaigns.createCampaign(db, await body(c, campaigns.CampaignInput) as campaigns.CampaignInput, await now())
    await audit(c, 'campaign.create', String(newId))
    return c.json({ id: newId }, 201)
  })
  api.get('/campaigns/:id', async (c) => c.json(await campaigns.getCampaign(db, id(c))))
  api.put('/campaigns/:id', async (c) => { await campaigns.updateCampaign(db, id(c), await body(c, campaigns.CampaignInput) as campaigns.CampaignInput); await audit(c, 'campaign.update', String(id(c))); return c.json(await campaigns.getCampaign(db, id(c))) })
  api.post('/campaigns/:id/status', async (c) => {
    const { status } = await body(c, z.object({ status: z.enum(['active', 'paused', 'completed']) }))
    await campaigns.setCampaignStatus(db, id(c), status, await now())
    await audit(c, `campaign.${status}`, String(id(c)))
    return c.json(await campaigns.getCampaign(db, id(c)))
  })
  api.post('/campaigns/:id/duplicate', async (c) => c.json({ id: await campaigns.duplicateCampaign(db, id(c), await now()) }, 201))
  api.delete('/campaigns/:id', async (c) => {
    const x = await campaigns.getCampaign(db, id(c)) as any
    if (x.status !== 'draft') throw new ApiError(409, 'Only drafts can be deleted. Finish the campaign instead, so its results are kept.')
    await db.run('DELETE FROM campaigns WHERE id=?', x.id)
    await audit(c, 'campaign.delete', x.name)
    return c.json({ ok: true })
  })
  api.post('/preview', async (c) => {
    const b = await body(c, z.object({ body: z.string().max(8000), type: z.enum(['invite', 'message']), lead_id: Int.optional(), sender_id: Int.optional() }))
    const lead = await db.get('SELECT * FROM leads WHERE id=?', b.lead_id ?? 0) ?? await db.get('SELECT * FROM leads ORDER BY score DESC, id LIMIT 1')
    const sender = await db.get('SELECT * FROM senders WHERE id=?', b.sender_id ?? 0) ?? await db.get('SELECT * FROM senders LIMIT 1')
    const text = lead ? render(b.body, leadVars(lead, sender)) : b.body
    return c.json({ text, length: text.length, issues: lint(b.body, b.type), lead: lead && `${lead.first_name} ${lead.last_name}, ${lead.company}` })
  })

  const query = (c: Context) => leads.LeadQuery.parse(c.req.query())
  api.get('/leads', async (c) => c.json(await leads.listLeads(db, query(c))))
  api.get('/leads/export', async (c) => c.body(await leads.exportCsv(db, query(c)), 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="leads.csv"' }))
  api.post('/leads/import', async (c) => {
    const b = await body(c, z.object({ csv: z.string().max(3_000_000), dry: z.boolean() }))
    const out = await leads.importCsv(db, b.csv, await now(), b.dry)
    if (!b.dry) await audit(c, 'leads.import', String(out.ready))
    return c.json(out)
  })
  api.post('/leads/bulk', async (c) => {
    const b = await body(c, z.object({
      ids: z.array(Int).max(5000).optional(), filter: z.record(z.string(), z.string()).optional(),
      action: z.discriminatedUnion('type', [z.object({ type: z.literal('enroll'), campaign_id: Int }), z.object({ type: z.literal('suppress') }), z.object({ type: z.literal('unsuppress') }),
        z.object({ type: z.literal('tag'), tag: Tag }), z.object({ type: z.literal('untag'), tag: Tag })]),
    }))
    const ids = b.ids ?? (b.filter ? await leads.matchingIds(db, leads.LeadQuery.parse(b.filter)) : [])
    if (!ids.length) throw new ApiError(400, 'Choose at least one lead.')
    const a = b.action
    if (a.type === 'enroll') { const r = await campaigns.enroll(db, a.campaign_id, ids, await now()); await audit(c, 'leads.enroll', `${r.added} to ${a.campaign_id}`); return c.json(r) }
    if (a.type === 'tag') await db.run('UPDATE leads SET tags=array_append(tags, ?) WHERE id = ANY(?::int[]) AND NOT ?=ANY(tags)', a.tag, ids, a.tag)
    else if (a.type === 'untag') await db.run('UPDATE leads SET tags=array_remove(tags, ?) WHERE id = ANY(?::int[])', a.tag, ids)
    else if (a.type === 'unsuppress') await db.run('UPDATE leads SET suppressed=FALSE WHERE id = ANY(?::int[])', ids)
    else {
      const t = await now()
      await engine.forLeads(ids, t, (w) => { for (const l of w.leads.values()) if (!l.suppressed) w.suppress(l.id, t) })
    }
    await audit(c, `leads.${a.type}`, String(ids.length))
    return c.json({ changed: ids.length })
  })
  api.get('/leads/:id', async (c) => c.json(await leads.getLead(db, id(c))))
  api.patch('/leads/:id', async (c) => {
    const b = await body(c, z.object({ stage: z.enum(STAGES).optional(), deal_value: z.number().int().min(0).max(100_000_000).optional(), tags: z.array(Tag).max(20).optional() }))
    const l = await leads.getLead(db, id(c)), t = await now()
    if (b.stage && b.stage !== l.stage) await engine.forLeads([l.id], t, (w) => w.setStage(l.id, b.stage!, t, b.deal_value))
    else if (b.deal_value !== undefined) await db.run('UPDATE leads SET deal_value=? WHERE id=?', b.deal_value, l.id)
    if (b.tags) await db.run('UPDATE leads SET tags=?::text[] WHERE id=?', [...new Set(b.tags)], l.id)
    await audit(c, 'lead.update', `${l.id} ${b.stage ?? ''}`)
    return c.json(await leads.getLead(db, l.id))
  })
  api.post('/leads/:id/notes', async (c) => {
    const b = await body(c, z.object({ body: z.string().trim().min(1, 'Write a note first.').max(4000) }))
    await leads.getLead(db, id(c))
    await db.run('INSERT INTO notes(lead_id,author,body,at) VALUES(?,?,?,?)', id(c), c.get('user').name, b.body, await now())
    return c.json(await leads.getLead(db, id(c)), 201)
  })

  api.get('/inbox', async (c) => {
    const f = z.object({ state: z.enum(['open', 'done']).default('open'), intent: z.enum(INTENTS).or(z.literal('')).default(''), sender: z.coerce.number().int().min(0).max(2_147_483_647).default(0), q: z.string().max(100).default('') }).parse(c.req.query())
    const like = `%${f.q.replace(/[\\%_]/g, '\\$&')}%`
    const rows = await db.all(`SELECT v.*, l.first_name, l.last_name, l.title, l.company, l.stage, e.sender_id, s.name sender, c.name campaign,
        (SELECT body FROM messages m WHERE m.lead_id=v.lead_id ORDER BY m.at DESC, m.id DESC LIMIT 1) last,
        (SELECT direction FROM messages m WHERE m.lead_id=v.lead_id ORDER BY m.at DESC, m.id DESC LIMIT 1) direction
      FROM conversations v JOIN leads l ON l.id=v.lead_id JOIN enrollments e ON e.id=v.enrollment_id JOIN senders s ON s.id=e.sender_id JOIN campaigns c ON c.id=e.campaign_id
      WHERE v.state=? AND (?::text='' OR v.intent=?) AND (?::int=0 OR e.sender_id=?) AND (l.first_name||' '||l.last_name ILIKE ? OR l.company ILIKE ?)
      ORDER BY v.last_at DESC LIMIT 200`, f.state, f.intent, f.intent, f.sender, f.sender, like, like)
    return c.json({ rows, counts: await db.all('SELECT state, intent, COUNT(*) n FROM conversations GROUP BY state, intent') })
  })
  const convo = async (leadId: number) => { const v = await db.get('SELECT * FROM conversations WHERE lead_id=?', leadId); if (!v) throw new ApiError(404, 'There is no conversation with that lead.'); return v }
  api.get('/inbox/:id', async (c) => {
    await convo(id(c))
    const lead = await leads.getLead(db, id(c))
    const sender = await db.get('SELECT s.* FROM senders s JOIN enrollments e ON e.sender_id=s.id WHERE e.id=?', lead.conversation.enrollment_id)
    const replies = (await db.all('SELECT * FROM saved_replies ORDER BY intent=? DESC, id', lead.conversation.intent)).map((r) => ({ ...r, body: render(r.body, leadVars(lead, sender)) }))
    return c.json({ ...lead, replies })
  })
  api.post('/inbox/:id/reply', async (c) => {
    const b = await body(c, z.object({ body: z.string().trim().min(1, 'Write a reply first.').max(8000) }))
    const leadId = (await convo(id(c))).lead_id, t = await now()
    // Checked inside the transaction, so two replies at once can't both use the last message of the day.
    await engine.forLeads([leadId], t, (w) => {
      const s = w.senders.get(w.enrollments.get(w.conversations.get(leadId)!.enrollment_id)!.sender_id)!
      if (w.leads.get(leadId)!.suppressed) throw new ApiError(409, 'This person asked not to be contacted.')
      if (capacity(s, w.usage(s.id, t), t).messagesLeft < 1) throw new ApiError(409, `${s.name} has used today's message limit.`)
      w.reply(leadId, b.body, t)
    })
    return c.json({ ok: true }, 201)
  })
  api.patch('/inbox/:id', async (c) => {
    const b = await body(c, z.object({ state: z.enum(['open', 'done']).optional(), unread: z.boolean().optional(), intent: z.enum(INTENTS).optional() }))
    const v = await convo(id(c)), t = await now()
    await db.run('UPDATE conversations SET state=?, unread=?, intent=? WHERE lead_id=?', b.state ?? v.state, b.unread ?? v.unread, b.intent ?? v.intent, v.lead_id)
    if (b.intent === 'opt_out') await engine.forLeads([v.lead_id], t, (w) => { if (!w.leads.get(v.lead_id)!.suppressed) w.suppress(v.lead_id, t) })
    return c.json({ ok: true })
  })

  api.get('/pipeline', async (c) => c.json(await pipeline(db)))
  api.get('/analytics', async (c) => {
    const f = z.object({ days: z.coerce.number().int().min(1).max(730).default(30), campaign: z.coerce.number().int().min(0).max(2_147_483_647).default(0), sender: z.coerce.number().int().min(0).max(2_147_483_647).default(0) }).parse(c.req.query())
    const to = startOfDay(await now()) + DAY
    return c.json({ ...await analytics(db, { from: to - f.days * DAY, to, campaign: f.campaign, sender: f.sender }), all_campaigns: await db.all('SELECT id, name FROM campaigns WHERE started_at IS NOT NULL ORDER BY id'), all_senders: await db.all('SELECT id, name FROM senders ORDER BY id') })
  })

  api.get('/senders', async (c) => c.json(await senders()))
  api.patch('/senders/:id', async (c) => {
    admin(c)
    const b = await body(c, z.object({
      status: z.enum(['active', 'paused']), daily_invites: z.number().int().min(0).max(40), weekly_invites: z.number().int().min(0).max(200),
      daily_messages: z.number().int().min(0).max(150), hour_start: z.number().int().min(0).max(23), hour_end: z.number().int().min(1).max(24),
    }).partial())
    const s = await db.get('SELECT * FROM senders WHERE id=?', id(c))
    if (!s) throw new ApiError(404, 'That sender no longer exists.')
    const n: Row = { ...s, ...b }
    if (n.hour_end <= n.hour_start) throw new ApiError(400, 'The working day has to end after it starts.')
    await db.run('UPDATE senders SET status=?, daily_invites=?, weekly_invites=?, daily_messages=?, hour_start=?, hour_end=? WHERE id=?', n.status, n.daily_invites, n.weekly_invites, n.daily_messages, n.hour_start, n.hour_end, s.id)
    await audit(c, 'sender.update', s.name)
    return c.json(await senders())
  })
  api.get('/scoring', async (c) => c.json(await leads.rules(db)))
  api.put('/scoring', async (c) => {
    admin(c)
    const w = z.number().int().min(0).max(100)
    const b = await body(c, z.object({
      weights: z.object({ seniority: w, industry: w, size: w, role: w }), industries: z.array(z.string().max(60)).max(50),
      sizeMin: Int, sizeMax: Int.min(1), roleWords: z.array(z.string().trim().min(1).max(40)).max(30),
    }))
    if (b.sizeMax < b.sizeMin) throw new ApiError(400, 'The largest company size has to be above the smallest.')
    if (!Object.values(b.weights).some(Boolean)) throw new ApiError(400, 'At least one rule needs some weight.')
    await db.tx(async (t) => { await saveSetting(t, 'score_rules', b); await leads.rescore(t, b) })
    await audit(c, 'scoring.update')
    return c.json(b)
  })
  const Reply = z.object({ name: z.string().trim().min(1, 'Give the reply a name.').max(60), intent: z.enum(INTENTS), body: z.string().trim().min(1, 'Write the reply first.').max(4000) })
  api.get('/replies', async (c) => c.json(await db.all('SELECT * FROM saved_replies ORDER BY id')))
  const checked = async (c: Context) => {
    const b = await body(c, Reply), issues = lint(b.body, 'message').filter((i) => i.level === 'error')
    if (issues.length) throw new ApiError(400, issues[0]!.text)
    return b
  }
  api.post('/replies', async (c) => { const b = await checked(c); await db.run('INSERT INTO saved_replies(name,intent,body) VALUES(?,?,?)', b.name, b.intent, b.body); return c.json({ ok: true }, 201) })
  api.put('/replies/:id', async (c) => {
    const b = await checked(c)
    if (!(await db.run('UPDATE saved_replies SET name=?, intent=?, body=? WHERE id=?', b.name, b.intent, b.body, id(c)))) throw new ApiError(404, 'That reply no longer exists.')
    return c.json({ ok: true })
  })
  api.delete('/replies/:id', async (c) => { await db.run('DELETE FROM saved_replies WHERE id=?', id(c)); return c.json({ ok: true }) })

  const Password = z.string().min(MIN_PASSWORD, `Use at least ${MIN_PASSWORD} characters.`).max(200)
  const accounts = () => { if (openDemo) throw new ApiError(409, 'Accounts are fixed in the public demo, because everyone shares it.'); if (!auth) throw new ApiError(409, 'Accounts are managed on the full version, not in this demo.') }
  api.get('/team', async (c) => { admin(c); return c.json(auth ? await listUsers(db) : [fixedUser]) })
  api.post('/team', async (c) => {
    admin(c); accounts()
    const b = await body(c, z.object({ name: z.string().trim().min(1, 'Write a name.').max(80), email: z.email('That email address is not complete.').max(200), role: z.enum(['admin', 'rep']), password: Password }))
    if (await db.get('SELECT 1 FROM users WHERE email=?', b.email.trim().toLowerCase())) throw new ApiError(409, 'Someone already uses that email.')
    await createUser(db, b)
    await audit(c, 'team.add', b.name)
    return c.json({ ok: true }, 201)
  })
  api.patch('/team/:id', async (c) => {
    admin(c); accounts()
    const b = await body(c, z.object({ role: z.enum(['admin', 'rep']).optional(), password: Password.optional() }))
    await changeUser(db, id(c), b)
    await audit(c, 'team.update', String(id(c)))
    return c.json({ ok: true })
  })
  api.delete('/team/:id', async (c) => {
    admin(c); accounts()
    if (id(c) === c.get('user').id) throw new ApiError(409, 'You can\'t remove your own account.')
    await removeUser(db, id(c))
    await audit(c, 'team.remove', String(id(c)))
    return c.json({ ok: true })
  })

  const Hook = z.object({ name: z.string().trim().min(1, 'Give the webhook a name.').max(60), url: z.url({ protocol: /^https$/, error: 'Use a full https address.' }).max(500), events: z.array(z.enum(HOOK_EVENTS)).min(1, 'Choose at least one event.') })
  api.get('/webhooks', async (c) => { admin(c); return c.json({ live: !!post, hooks: await db.all('SELECT id, name, url, events, secret, active, sent, last_at, last_error FROM webhooks ORDER BY id') }) })
  api.post('/webhooks', async (c) => {
    admin(c)
    const b = await body(c, Hook)
    await db.run('INSERT INTO webhooks(name,url,events,secret,cursor) VALUES(?,?,?::text[],?,(SELECT COALESCE(MAX(id),0) FROM events))', b.name, b.url, [...new Set(b.events)], newSecret())
    await audit(c, 'webhook.add', b.name)
    return c.json({ ok: true }, 201)
  })
  api.patch('/webhooks/:id', async (c) => {
    admin(c)
    const { active } = await body(c, z.object({ active: z.boolean() }))
    // Switched back on, it starts from now instead of sending everything it missed.
    if (!(await db.run('UPDATE webhooks SET active=?, last_error=\'\', cursor=CASE WHEN ? AND NOT active THEN (SELECT COALESCE(MAX(id),0) FROM events) ELSE cursor END WHERE id=?', active, active, id(c)))) throw new ApiError(404, 'That webhook no longer exists.')
    return c.json({ ok: true })
  })
  api.post('/webhooks/:id/test', async (c) => {
    admin(c)
    const h = await db.get('SELECT * FROM webhooks WHERE id=?', id(c))
    if (!h) throw new ApiError(404, 'That webhook no longer exists.')
    if (!post) throw new ApiError(409, 'This demo never talks to the network. Webhooks send from the full version.')
    const problem = await ping(h, post)
    if (problem) throw new ApiError(400, `The test failed: ${problem}`)
    return c.json({ ok: true })
  })
  api.delete('/webhooks/:id', async (c) => { admin(c); await db.run('DELETE FROM webhooks WHERE id=?', id(c)); await audit(c, 'webhook.remove', String(id(c))); return c.json({ ok: true }) })

  api.get('/audit', async (c) => { admin(c); return c.json(await db.all('SELECT * FROM audit ORDER BY id DESC LIMIT 100')) })

  api.post('/engine/advance', async (c) => {
    const { hours } = await body(c, z.object({ hours: z.number().int().min(1).max(24 * 14) }))
    if (clockMode === 'real') throw new ApiError(409, 'This workspace follows the real clock.')
    const from = await clock(db), to = from + hours * HOUR
    await engine.tick(to)
    const n = Object.fromEntries((await db.all('SELECT type, COUNT(*) n FROM events WHERE at>? AND at<=? GROUP BY type', from, to)).map((r) => [r.type, r.n]))
    return c.json({ clock: to, counts: n })
  })
  api.post('/engine/reset', async (c) => {
    admin(c)
    if (!reset) throw new ApiError(409, 'Only a demo workspace can be reset.')
    await reset()
    return c.json({ ok: true })
  })

  app.route('/api', api)
  return app
}
