/** The static demo: the same Hono app, engine and SQL as the server, on SQLite compiled to WebAssembly. */
import initSqlJs from 'sql.js/dist/sql-wasm-inline.js'
import type { Statement } from 'sql.js'
import { makeTx, SCHEMA, type DB } from '../../server/db.ts'
import { Engine } from '../../server/engine.ts'
import { SimulatedChannel } from '../../server/channel.ts'
import { createApp } from '../../server/app.ts'
import { demoNow, seedDemo } from '../../server/seed.ts'

export async function openDemo() {
  const SQL = await initSqlJs()
  const raw = new SQL.Database()
  raw.exec('PRAGMA foreign_keys=ON;')
  raw.exec(SCHEMA)
  const cache = new Map<string, Statement>()
  const prep = (sql: string) => {
    let s = cache.get(sql)
    if (!s) cache.set(sql, (s = raw.prepare(sql)))
    return s
  }
  const all = (sql: string, p: (string | number | null)[]) => {
    const s = prep(sql), out: any[] = []
    s.bind(p)
    while (s.step()) out.push(s.getAsObject())
    s.reset()
    return out
  }
  const db: DB = {
    exec: (sql) => void raw.exec(sql),
    run: (sql, ...p) => { prep(sql).run(p); return { changes: raw.getRowsModified(), id: all('SELECT last_insert_rowid() id', [])[0].id } },
    get: (sql, ...p) => all(sql, p)[0],
    all: (sql, ...p) => all(sql, p),
    tx: makeTx((sql) => void raw.exec(sql)),
  }
  const reset = () => seedDemo(db, demoNow(Date.now()))
  reset()
  const app = createApp({ db, engine: new Engine(db, new SimulatedChannel(db)), clockMode: 'simulated', reset, fixedUser: { id: 1, name: 'Priya Venn', email: 'admin@foreword.example', role: 'admin' } })
  return (path: string, init: RequestInit) => Promise.resolve(app.request(path, init))
}
