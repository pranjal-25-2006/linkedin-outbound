import { after } from 'node:test'
import pg from 'pg'
import { migrate, type DB } from '../db.ts'
import { openPg } from '../db.pg.ts'
import { openPglite } from '../db.pglite.ts'

/** One database per test file: on the server in TEST_DATABASE_URL if there is one, otherwise embedded. */
async function open(): Promise<DB> {
  const url = process.env.TEST_DATABASE_URL
  if (!url) return openPglite()
  const name = `foreword_test_${process.pid}`
  const admin = async (sql: string) => { const c = new pg.Client(url); await c.connect(); await c.query(sql); await c.end() }
  await admin(`CREATE DATABASE ${name}`)
  const own = new URL(url)
  own.pathname = `/${name}`
  const db = openPg(own.href)
  return { ...db, close: async () => { await db.close(); await admin(`DROP DATABASE ${name}`) } }
}
const db = await open()
after(() => db.close())

/** The same database, emptied. */
export async function freshDb() {
  await db.run('DROP SCHEMA public CASCADE')
  await db.run('CREATE SCHEMA public')
  await migrate(db)
  return db
}
