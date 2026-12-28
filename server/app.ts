import { Hono, type Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { saveSetting, type DB, type Row } from './db.ts'
import { ApiError } from './errors.ts'
import type { Auth, User } from './auth.ts'
import { capacity, clock, Engine, leadVars, STAGES } from './engine.ts'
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
  /** Rebuilds the demo workspace. Absent on a workspace with real data. */
  reset?: () => void
}
type Env = { Variables: { user: User } }
const COOKIE = 'foreword_session'
const Id = z.coerce.number().int().positive()

export function createApp({ db, engine, clockMode, auth, fixedUser, secureCookies, reset }: AppOptions) {
  const app = new Hono<Env>()
  const now = () => (clockMode === 'real' ? Date.now() : clock(db))
  const id = (c: Context) => { const r = Id.safeParse(c.req.param('id')); if (!r.success) throw new ApiError(404, 'Not found.'); return r.data }
  const body = async <T,>(c: Context, schema: z.ZodType<T>): Promise<T> => schema.parse(await c.req.json().catch(() => { throw new ApiError(400, 'Send JSON.') }))
  const admin = (c: Context<Env>) => { if (c.get('user').role !== 'admin') throw new ApiError(403, 'Only an admin can do that.') }
  const audit = (c: Context<Env>, action: string, detail = '') => db.run('INSERT INTO audit(at,user,action,detail) VALUES(?,?,?,?)', now(), c.get('user').name, action, detail)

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

  api.get('/health', (c) => { db.get('SELECT 1'); return c.json({ ok: true }) })
  if (auth) {
    api.post('/auth/login', async (c) => {
      const b = await body(c, z.object({ email: z.string().max(200), password: z.string().max(200) }))
      const s = await auth.login(b.email, b.password)
      setCookie(c, COOKIE, s.token, { httpOnly: true, sameSite: 'Lax', secure: secureCookies, path: '/', maxAge: s.maxAge })
      return c.json({ user: s.user })
    })
    api.post('/auth/logout', async (c) => { await auth.logout(getCookie(c, COOKIE)); deleteCookie(c, COOKIE, { path: '/' }); return c.json({ ok: true }) })
  }
  api.use(async (c, next) => {
    const user = fixedUser ?? (await auth?.user(getCookie(c, COOKIE)))
    if (!user) throw new ApiError(401, 'Sign in to continue.')
    c.set('user', user)
    await next()
  })

  // Everything below needs a signed-in user.
  const senders = () => {
    const t = now()
    return db.all('SELECT * FROM senders ORDER BY id').map((s) => ({
      ...s, ...capacity(db, s, t),
      queued: db.get<{ n: number }>(`SELECT COUNT(*) n FROM enrollments e JOIN campaigns c ON c.id=e.campaign_id WHERE e.sender_id=? AND e.state='active' AND c.status='active'`, s.id)!.n,
      pending: db.get<{ n: number }>(`SELECT COUNT(*) n FROM enrollments WHERE sender_id=? AND state='waiting'`, s.id)!.n,
      working: s.status === 'active' && !isWeekend(t) && hourOf(t) >= s.hour_start && hourOf(t) < s.hour_end,
    }))
  }
  api.get('/me', (c) => c.json({
    user: c.get('user'), clock: now(), clockMode, channel: engine.channel.name, canReset: !!reset, hasLogin: !!auth,
    unread: db.get<{ n: number }>(`SELECT COUNT(*) n FROM conversations WHERE state='open' AND unread=1`)!.n,
    variables: VARIABLES, intents: INTENTS, stages: STAGES, ...leads.facets(db),
  }))
  api.get('/overview', (c) => c.json({ ...overview(db, now()), senders: senders(), campaigns: campaigns.listCampaigns(db) }))

  api.get('/campaigns', (c) => c.json(campaigns.listCampaigns(db)))
  api.post('/campaigns', async (c) => {
    const newId = campaigns.createCampaign(db, await body(c, campaigns.CampaignInput) as campaigns.CampaignInput, now())
    audit(c, 'campaign.create', String(newId))
    return c.json({ id: newId }, 201)
  })
  api.get('/campaigns/:id', (c) => c.json(campaigns.getCampaign(db, id(c))))
  api.put('/campaigns/:id', async (c) => { campaigns.updateCampaign(db, id(c), await body(c, campaigns.CampaignInput) as campaigns.CampaignInput); audit(c, 'campaign.update', String(id(c))); return c.json(campaigns.getCampaign(db, id(c))) })
  api.post('/campaigns/:id/status', async (c) => {
    const { status } = await body(c, z.object({ status: z.enum(['active', 'paused', 'completed']) }))
    campaigns.setCampaignStatus(db, id(c), status, now())
    audit(c, `campaign.${status}`, String(id(c)))
    return c.json(campaigns.getCampaign(db, id(c)))
  })
  api.post('/campaigns/:id/duplicate', (c) => c.json({ id: campaigns.duplicateCampaign(db, id(c), now()) }, 201))
  api.delete('/campaigns/:id', (c) => {
    const x = campaigns.getCampaign(db, id(c)) as any
    if (x.status !== 'draft') throw new ApiError(409, 'Only drafts can be deleted. Finish the campaign instead, so its results are kept.')
    db.run('DELETE FROM campaigns WHERE id=?', x.id)
    audit(c, 'campaign.delete', x.name)
    return c.json({ ok: true })
  })
  api.post('/preview', async (c) => {
    const b = await body(c, z.object({ body: z.string().max(8000), type: z.enum(['invite', 'message']), lead_id: z.number().int().optional(), sender_id: z.number().int().optional() }))
    const lead = db.get('SELECT * FROM leads WHERE id=?', b.lead_id ?? 0) ?? db.get('SELECT * FROM leads ORDER BY score DESC, id LIMIT 1')
    const sender = db.get('SELECT * FROM senders WHERE id=?', b.sender_id ?? 0) ?? db.get('SELECT * FROM senders LIMIT 1')
    const text = lead ? render(b.body, leadVars(lead, sender)) : b.body
    return c.json({ text, length: text.length, issues: lint(b.body, b.type), lead: lead && `${lead.first_name} ${lead.last_name}, ${lead.company}` })
  })

  const query = (c: Context) => leads.LeadQuery.parse(c.req.query())
  api.get('/leads', (c) => c.json(leads.listLeads(db, query(c))))
  api.get('/leads/export', (c) => c.body(leads.exportCsv(db, query(c)), 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="leads.csv"' }))
  api.post('/leads/import', async (c) => {
    const b = await body(c, z.object({ csv: z.string().max(3_000_000), dry: z.boolean() }))
    const out = leads.importCsv(db, b.csv, now(), b.dry)
    if (!b.dry) audit(c, 'leads.import', String(out.ready))
    return c.json(out)
  })
  api.post('/leads/bulk', async (c) => {
    const b = await body(c, z.object({
      ids: z.array(z.number().int()).max(5000).optional(), filter: z.record(z.string(), z.string()).optional(),
      action: z.discriminatedUnion('type', [z.object({ type: z.literal('enroll'), campaign_id: z.number().int() }), z.object({ type: z.literal('suppress') }), z.object({ type: z.literal('unsuppress') })]),
    }))
    const ids = b.ids ?? (b.filter ? leads.matchingIds(db, leads.LeadQuery.parse(b.filter)) : [])
    if (!ids.length) throw new ApiError(400, 'Choose at least one lead.')
    const a = b.action
    if (a.type === 'enroll') { const r = campaigns.enroll(db, a.campaign_id, ids, now()); audit(c, 'leads.enroll', `${r.added} to ${a.campaign_id}`); return c.json(r) }
    db.tx(() => {
      for (const i of ids) {
        const l = db.get('SELECT suppressed FROM leads WHERE id=?', i)
        if (!l) continue
        if (a.type === 'suppress' && !l.suppressed) engine.suppress(i, now())
        if (a.type === 'unsuppress') db.run('UPDATE leads SET suppressed=0 WHERE id=?', i)
      }
    })
    audit(c, `leads.${a.type}`, String(ids.length))
    return c.json({ changed: ids.length })
  })
  api.get('/leads/:id', (c) => c.json(leads.getLead(db, id(c))))
  api.patch('/leads/:id', async (c) => {
    const b = await body(c, z.object({ stage: z.enum(STAGES).optional(), deal_value: z.number().int().min(0).max(100_000_000).optional() }))
    const l = leads.getLead(db, id(c)) as any
    if (b.stage && b.stage !== l.stage) engine.setStage(l.id, b.stage, now(), b.deal_value)
    else if (b.deal_value !== undefined) db.run('UPDATE leads SET deal_value=? WHERE id=?', b.deal_value, l.id)
    audit(c, 'lead.update', `${l.id} ${b.stage ?? ''}`)
    return c.json(leads.getLead(db, l.id))
  })
  api.post('/leads/:id/notes', async (c) => {
    const b = await body(c, z.object({ body: z.string().trim().min(1, 'Write a note first.').max(4000) }))
    leads.getLead(db, id(c))
    db.run('INSERT INTO notes(lead_id,author,body,at) VALUES(?,?,?,?)', id(c), c.get('user').name, b.body, now())
    return c.json(leads.getLead(db, id(c)), 201)
  })

  api.get('/inbox', (c) => {
    const f = z.object({ state: z.enum(['open', 'done']).default('open'), intent: z.enum(INTENTS).or(z.literal('')).default(''), sender: z.coerce.number().int().default(0), q: z.string().max(100).default('') }).parse(c.req.query())
    const like = `%${f.q.replace(/[\\%_]/g, '\\$&')}%`
    const rows = db.all(`SELECT v.*, l.first_name, l.last_name, l.title, l.company, l.stage, e.sender_id, s.name sender, c.name campaign,
        (SELECT body FROM messages m WHERE m.lead_id=v.lead_id ORDER BY m.at DESC, m.id DESC LIMIT 1) last,
        (SELECT direction FROM messages m WHERE m.lead_id=v.lead_id ORDER BY m.at DESC, m.id DESC LIMIT 1) direction
      FROM conversations v JOIN leads l ON l.id=v.lead_id JOIN enrollments e ON e.id=v.enrollment_id JOIN senders s ON s.id=e.sender_id JOIN campaigns c ON c.id=e.campaign_id
      WHERE v.state=? AND (?='' OR v.intent=?) AND (?=0 OR e.sender_id=?) AND (l.first_name||' '||l.last_name LIKE ? ESCAPE '\\' OR l.company LIKE ? ESCAPE '\\')
      ORDER BY v.last_at DESC LIMIT 200`, f.state, f.intent, f.intent, f.sender, f.sender, like, like)
    return c.json({ rows, counts: db.all('SELECT state, intent, COUNT(*) n FROM conversations GROUP BY state, intent') })
  })
  const convo = (leadId: number) => { const v = db.get('SELECT * FROM conversations WHERE lead_id=?', leadId); if (!v) throw new ApiError(404, 'There is no conversation with that lead.'); return v }
  api.get('/inbox/:id', (c) => {
    convo(id(c))
    const lead = leads.getLead(db, id(c)) as any
    const sender = db.get('SELECT s.* FROM senders s JOIN enrollments e ON e.sender_id=s.id WHERE e.id=?', lead.conversation.enrollment_id)
    const replies = db.all('SELECT * FROM saved_replies ORDER BY intent=? DESC, id', lead.conversation.intent).map((r) => ({ ...r, body: render(r.body, leadVars(lead, sender)) }))
    return c.json({ ...lead, replies })
  })
  api.post('/inbox/:id/reply', async (c) => {
    const b = await body(c, z.object({ body: z.string().trim().min(1, 'Write a reply first.').max(8000) }))
    convo(id(c))
    const lead = leads.getLead(db, id(c)) as any
    if (lead.suppressed) throw new ApiError(409, 'This person asked not to be contacted.')
    const s = db.get('SELECT s.* FROM senders s JOIN enrollments e ON e.sender_id=s.id WHERE e.id=?', lead.conversation.enrollment_id)!
    if (capacity(db, s, now()).messagesLeft < 1) throw new ApiError(409, `${s.name} has used today's message limit.`)
    engine.reply(lead.id, b.body, now())
    return c.json({ ok: true }, 201)
  })
  api.patch('/inbox/:id', async (c) => {
    const b = await body(c, z.object({ state: z.enum(['open', 'done']).optional(), unread: z.boolean().optional(), intent: z.enum(INTENTS).optional() }))
    const v = convo(id(c))
    db.run('UPDATE conversations SET state=?, unread=?, intent=? WHERE lead_id=?', b.state ?? v.state, b.unread === undefined ? v.unread : +b.unread, b.intent ?? v.intent, v.lead_id)
    if (b.intent === 'opt_out' && !db.get('SELECT suppressed s FROM leads WHERE id=?', v.lead_id)!.s) engine.suppress(v.lead_id, now())
    return c.json({ ok: true })
  })

  api.get('/pipeline', (c) => c.json(pipeline(db)))
  api.get('/analytics', (c) => {
    const f = z.object({ days: z.coerce.number().int().min(1).max(730).default(30), campaign: z.coerce.number().int().default(0), sender: z.coerce.number().int().default(0) }).parse(c.req.query())
    const to = startOfDay(now()) + DAY
    return c.json({ ...analytics(db, { from: to - f.days * DAY, to, campaign: f.campaign, sender: f.sender }), all_campaigns: db.all('SELECT id, name FROM campaigns WHERE started_at IS NOT NULL ORDER BY id'), all_senders: db.all('SELECT id, name FROM senders ORDER BY id') })
  })

  api.get('/senders', (c) => c.json(senders()))
  api.patch('/senders/:id', async (c) => {
    admin(c)
    const b = await body(c, z.object({
      status: z.enum(['active', 'paused']), daily_invites: z.number().int().min(0).max(40), weekly_invites: z.number().int().min(0).max(200),
      daily_messages: z.number().int().min(0).max(150), hour_start: z.number().int().min(0).max(23), hour_end: z.number().int().min(1).max(24),
    }).partial())
    const s = db.get('SELECT * FROM senders WHERE id=?', id(c))
    if (!s) throw new ApiError(404, 'That sender no longer exists.')
    const n: Row = { ...s, ...b }
    if (n.hour_end <= n.hour_start) throw new ApiError(400, 'The working day has to end after it starts.')
    db.run('UPDATE senders SET status=?, daily_invites=?, weekly_invites=?, daily_messages=?, hour_start=?, hour_end=? WHERE id=?', n.status, n.daily_invites, n.weekly_invites, n.daily_messages, n.hour_start, n.hour_end, s.id)
    audit(c, 'sender.update', s.name)
    return c.json(senders())
  })
  api.get('/scoring', (c) => c.json(leads.rules(db)))
  api.put('/scoring', async (c) => {
    admin(c)
    const w = z.number().int().min(0).max(100)
    const b = await body(c, z.object({
      weights: z.object({ seniority: w, industry: w, size: w, role: w }), industries: z.array(z.string().max(60)).max(50),
      sizeMin: z.number().int().min(0), sizeMax: z.number().int().min(1), roleWords: z.array(z.string().trim().min(1).max(40)).max(30),
    }))
    if (b.sizeMax < b.sizeMin) throw new ApiError(400, 'The largest company size has to be above the smallest.')
    if (!Object.values(b.weights).some(Boolean)) throw new ApiError(400, 'At least one rule needs some weight.')
    db.tx(() => { saveSetting(db, 'score_rules', b); leads.rescore(db, b) })
    audit(c, 'scoring.update')
    return c.json(b)
  })
  api.get('/audit', (c) => { admin(c); return c.json(db.all('SELECT * FROM audit ORDER BY id DESC LIMIT 100')) })

  api.post('/engine/advance', async (c) => {
    const { hours } = await body(c, z.object({ hours: z.number().int().min(1).max(24 * 14) }))
    if (clockMode === 'real') throw new ApiError(409, 'This workspace follows the real clock.')
    const from = clock(db)
    engine.tick(from + hours * HOUR)
    const n = Object.fromEntries(db.all('SELECT type, COUNT(*) n FROM events WHERE at>? AND at<=? GROUP BY type', from, clock(db)).map((r) => [r.type, r.n]))
    return c.json({ clock: clock(db), counts: n })
  })
  api.post('/engine/reset', (c) => {
    admin(c)
    if (!reset) throw new ApiError(409, 'Only a demo workspace can be reset.')
    reset()
    return c.json({ ok: true })
  })

  app.route('/api', api)
  return app
}
