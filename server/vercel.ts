// The API as one Vercel function, for the public demo. `npm run build:vercel` bundles this file; the client is served as static files.
import { getRequestListener } from '@hono/node-server'
import { createApp } from './app.ts'
import { Auth, createUser, type User } from './auth.ts'
import { SimulatedChannel } from './channel.ts'
import { openPg } from './db.pg.ts'
import { migrate, saveSetting, setting, type DB } from './db.ts'
import { Engine } from './engine.ts'
import { demoNow, seedDemo } from './seed.ts'

const PEOPLE = { admin: { email: 'admin@foreword.example', name: 'Priya Venn' }, rep: { email: 'rep@foreword.example', name: 'Marcus Hale' } }
const today = () => new Date().toISOString().slice(0, 10)

/** Puts back the original demo. Webhooks aren't part of the workspace data, so they are cleared here. */
const startOver = (db: DB) => db.tx(async (t) => {
  await seedDemo(t, demoNow(Date.now()))
  await t.run('DELETE FROM webhooks')
  await saveSetting(t, 'demo_day', today())
})
/** The first visit of a day starts the data over. Checked again inside the transaction, where only one visitor can be. */
async function startDay(db: DB) {
  const old = async (d: DB) => await setting(d, 'demo_day', '') !== today()
  if (await old(db)) await db.tx(async (t) => { if (await old(t)) await startOver(t) })
}

async function start(url: string) {
  const db = openPg(url)
  await migrate(db)
  await startDay(db)
  return createApp({
    db, engine: new Engine(db, new SimulatedChannel()), clockMode: 'simulated', auth: new Auth(db), secureCookies: true,
    reset: () => startOver(db),
    // No `post`: a server anyone can use must not call addresses that visitors type in.
    openDemo: {
      address: (c) => c.req.header('x-real-ip') ?? 'unknown',
      async enter(role) {
        await startDay(db)
        const find = () => db.get('SELECT id, email, name, role FROM users WHERE email=?', PEOPLE[role].email)
        // Nobody is told this password, so the role picker is the only way in.
        const make = () => createUser(db, { ...PEOPLE[role], role, password: crypto.randomUUID() }).catch((e) => { if (e.code !== '23505') throw e })
        return (await find() ?? (await make(), await find())) as User
      },
    },
  })
}

let ready: ReturnType<typeof start> | undefined
export default getRequestListener(async (req) => {
  const url = process.env.DATABASE_URL ?? process.env.POSTGRES_URL
  if (!url) return Response.json({ error: 'No database is connected yet. Add Neon to this project in Vercel under Storage, then redeploy.' }, { status: 503 })
  // Started once per copy of the function and kept between requests. A failed start is tried again on the next one.
  const app = await (ready ??= start(url).catch((e) => { ready = undefined; throw e }))
  return app.fetch(req)
})
