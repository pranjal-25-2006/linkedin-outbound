import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { secureHeaders } from 'hono/secure-headers'
import { openPg } from './db.pg.ts'
import { migrate, saveSetting, setting } from './db.ts'
import { Auth, createUser } from './auth.ts'
import { Engine } from './engine.ts'
import { SimulatedChannel } from './channel.ts'
import { demoNow, seedDemo } from './seed.ts'
import { createApp } from './app.ts'
import { deliver } from './webhooks.ts'
import { post } from './post.ts'

const env = process.env
const PORT = Number(env.PORT ?? 8787)
const DEMO = env.DEMO !== 'false'
const clockMode = env.CLOCK === 'real' ? 'real' : 'simulated'

async function open() {
  if (env.DATABASE_URL) return openPg(env.DATABASE_URL)
  if (env.NODE_ENV === 'production') { console.error('Set DATABASE_URL to your Neon connection string.'); process.exit(1) }
  console.log('DATABASE_URL is not set, so this uses an embedded Postgres in ./data. Set it to use Neon.')
  mkdirSync('data', { recursive: true })
  return (await import('./db.pglite.ts')).openPglite({ dataDir: 'data/postgres' })
}
const db = await open()
await migrate(db)
const engine = new Engine(db, new SimulatedChannel())

if (!(await db.get('SELECT 1 FROM users LIMIT 1'))) {
  if (DEMO) {
    await createUser(db, { email: 'admin@foreword.example', name: 'Priya Venn', role: 'admin', password: 'demo-admin' })
    await createUser(db, { email: 'rep@foreword.example', name: 'Marcus Hale', role: 'rep', password: 'demo-rep' })
  } else {
    if (!env.ADMIN_EMAIL || (env.ADMIN_PASSWORD ?? '').length < 12) {
      console.error('First run without demo data: set ADMIN_EMAIL and an ADMIN_PASSWORD of 12 characters or more.')
      process.exit(1)
    }
    await createUser(db, { email: env.ADMIN_EMAIL, name: env.ADMIN_NAME ?? 'Admin', role: 'admin', password: env.ADMIN_PASSWORD! })
    await db.run(`INSERT INTO senders(name,title) VALUES(?,'')`, env.ADMIN_NAME ?? 'Admin')
  }
}
const seed = () => seedDemo(db, clockMode === 'real' ? Date.now() : demoNow(Date.now()))
if (!(await setting(db, 'clock', 0))) {
  if (DEMO) { console.log('Building the demo workspace…'); await seed() } else await saveSetting(db, 'clock', Date.now())
}

const root = new Hono()
root.use(secureHeaders({
  contentSecurityPolicy: { defaultSrc: [`'self'`], styleSrc: [`'self'`, `'unsafe-inline'`], imgSrc: [`'self'`, 'data:'], fontSrc: [`'self'`, 'data:'], frameAncestors: [`'none'`], objectSrc: [`'none'`], baseUri: [`'self'`] },
}))
root.route('/', createApp({ db, engine, clockMode, post, auth: new Auth(db), secureCookies: env.SECURE_COOKIES === 'true', reset: (await setting(db, 'demo', false)) ? seed : undefined }))
if (existsSync('dist/index.html')) {
  const page = readFileSync('dist/index.html', 'utf8')
  const web = new Hono()
  web.use('/assets/*', serveStatic({ root: 'dist' }))
  web.get('/', (c) => c.html(page))
  root.notFound(async (c) => (c.req.path.startsWith('/api') ? c.json({ error: 'Not found.' }, 404) : web.fetch(c.req.raw, c.env)))
}

if (clockMode === 'real') {
  const work = async () => { try { await engine.tick(Date.now(), { skipMissed: true }); await deliver(db, post) } catch (err) { console.error('Worker failed, will retry:', err) } }
  await work()
  setInterval(work, 60_000)
}
const server = serve({ fetch: root.fetch, port: PORT }, () => console.log(`Foreword is running on http://localhost:${PORT}`))
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => server.close(() => void db.close().finally(() => process.exit(0))))
