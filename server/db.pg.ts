import pg from 'pg'
import { makeDb, type DB } from './db.ts'

/** Neon, or any Postgres server. Works with Neon's pooled address: nothing here depends on a session outliving a transaction. */
export function openPg(url: string): DB {
  const types = { getTypeParser: (oid: number, format?: any) => (oid === 20 ? Number : pg.types.getTypeParser(oid, format)) } // BIGINT as a number
  // Neon suspends when idle, so the first connection may take a few seconds and idle ones may be dropped.
  const pool = new pg.Pool({ connectionString: url, max: 8, connectionTimeoutMillis: 20_000, idleTimeoutMillis: 30_000, types: types as any })
  pool.on('error', (err) => console.error('An idle database connection was closed:', err.message))
  const on = (c: pg.Pool | pg.PoolClient) => async (sql: string, params: any[]) => { const r = await c.query(sql, params); return { rows: r.rows, count: r.rowCount ?? 0 } }
  return makeDb(on(pool), async (fn) => {
    const c = await pool.connect()
    let broken: Error | undefined
    try {
      await c.query('BEGIN')
      // One connection runs one query at a time, so queries a caller starts together wait their turn here.
      const exec = on(c)
      let last: Promise<unknown> = Promise.resolve()
      const out = await fn((sql, params) => { const next = last.then(() => exec(sql, params)); last = next.catch(() => {}); return next })
      await c.query('COMMIT')
      return out
    } catch (err) {
      await c.query('ROLLBACK').catch((e) => { broken = e })
      throw err
    } finally {
      c.release(broken)
    }
  }, () => pool.end())
}
