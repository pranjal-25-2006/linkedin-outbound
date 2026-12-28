import { PGlite, type PGliteOptions } from '@electric-sql/pglite'
import { makeDb, type DB } from './db.ts'

/** Postgres itself, compiled to WebAssembly and running in this process. No path keeps the data in memory. */
export async function openPglite(options: PGliteOptions = {}): Promise<DB> {
  const lite = await PGlite.create(options)
  const on = (c: Pick<PGlite, 'query'>) => async (sql: string, params: any[]) => { const r = await c.query<any>(sql, params); return { rows: r.rows, count: r.affectedRows ?? 0 } }
  return makeDb(on(lite), (fn) => lite.transaction((t) => fn(on(t as any))) as Promise<any>, () => lite.close())
}
