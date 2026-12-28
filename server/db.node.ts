import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { makeTx, SCHEMA, type DB } from './db.ts'

export function openNodeDb(path: string): DB & { close(): void } {
  const raw = new DatabaseSync(path)
  raw.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000; PRAGMA synchronous=NORMAL;')
  raw.exec(SCHEMA)
  const cache = new Map<string, StatementSync>()
  const prep = (sql: string) => {
    let s = cache.get(sql)
    if (!s) cache.set(sql, (s = raw.prepare(sql)))
    return s
  }
  return {
    exec: (sql) => raw.exec(sql),
    run: (sql, ...p) => {
      const r = prep(sql).run(...p)
      return { changes: Number(r.changes), id: Number(r.lastInsertRowid) }
    },
    get: (sql, ...p) => prep(sql).get(...p) as any,
    all: (sql, ...p) => prep(sql).all(...p) as any,
    tx: makeTx((sql) => raw.exec(sql)),
    close: () => raw.close(),
  }
}
