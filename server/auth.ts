import type { DB, Row } from './db.ts'
import { ApiError } from './errors.ts'

export const MIN_PASSWORD = 10
export interface User { id: number; email: string; name: string; role: 'admin' | 'rep' }
const ITERATIONS = 210_000
const SESSION_MS = 14 * 86_400_000
const enc = new TextEncoder()
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b as ArrayBuffer)].map((x) => x.toString(16).padStart(2, '0')).join('')
const unhex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16))

async function derive(password: string, salt: Uint8Array, iterations: number) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits'])
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-512', salt: salt as BufferSource, iterations }, key, 256))
}
export async function hashPassword(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  return `${ITERATIONS}:${hex(salt)}:${await derive(password, salt, ITERATIONS)}`
}
async function verify(password: string, stored: string) {
  const [n, salt, want] = stored.split(':') as [string, string, string]
  const got = await derive(password, unhex(salt), Number(n))
  let diff = got.length ^ want.length
  for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ want.charCodeAt(i)
  return diff === 0
}
const digest = async (token: string) => hex(await crypto.subtle.digest('SHA-256', enc.encode(token)))
// Checked when the email is unknown, so both cases take the same time.
const DECOY = `${ITERATIONS}:${'00'.repeat(16)}:${'00'.repeat(32)}`

export class Auth {
  private db: DB
  private fails = new Map<string, { n: number; until: number }>()
  constructor(db: DB) { this.db = db }

  async login(email: string, password: string) {
    const key = email.trim().toLowerCase(), now = Date.now()
    const f = this.fails.get(key)
    if (f && f.n >= 5 && f.until > now) throw new ApiError(429, 'Too many attempts. Wait 15 minutes and try again.')
    // Counted before the slow check, so parallel guesses can't slip past the limit.
    if (this.fails.size > 10_000) this.fails.clear()
    this.fails.set(key, { n: f && f.until > now ? f.n + 1 : 1, until: now + 15 * 60_000 })
    const user = await this.db.get('SELECT * FROM users WHERE email=?', key)
    const ok = await verify(password, user?.pass_hash ?? DECOY)
    if (!user || !ok) throw new ApiError(401, 'That email and password don\'t match.')
    this.fails.delete(key)
    return this.open(user)
  }
  /** Signs someone in without a password check. Only for a caller that has already decided they may come in. */
  async open(user: Row) {
    const now = Date.now()
    const token = hex(crypto.getRandomValues(new Uint8Array(32)))
    await this.db.run('DELETE FROM sessions WHERE expires_at<?', now)
    // Only a hash is stored: a leaked database holds no usable sessions.
    await this.db.run('INSERT INTO sessions VALUES(?,?,?)', await digest(token), user.id, now + SESSION_MS)
    return { token, maxAge: SESSION_MS / 1000, user: publicUser(user) }
  }
  async user(token: string | undefined): Promise<User | null> {
    if (!token) return null
    const u = await this.db.get('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?', await digest(token), Date.now())
    return u ? publicUser(u) : null
  }
  async logout(token: string | undefined) { if (token) await this.db.run('DELETE FROM sessions WHERE token_hash=?', await digest(token)) }
}

/** Accounts. At least one admin always stays, so nobody can lock the whole team out. */
export const listUsers = (db: DB) => db.all('SELECT id, name, email, role, created_at FROM users ORDER BY id')
const lastAdmin = async (db: DB, id: number) => !(await db.get(`SELECT 1 FROM users WHERE role='admin' AND id<>?`, id))
export async function changeUser(root: DB, id: number, b: { role?: 'admin' | 'rep'; password?: string }) {
  const hash = b.password && await hashPassword(b.password)
  await root.tx(async (db) => {
    await db.run('LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE')
    if (!(await db.get('SELECT 1 FROM users WHERE id=?', id))) throw new ApiError(404, 'That account no longer exists.')
    if (b.role === 'rep' && await lastAdmin(db, id)) throw new ApiError(409, 'Someone has to stay admin.')
    if (b.role) await db.run('UPDATE users SET role=? WHERE id=?', b.role, id)
    if (hash) { await db.run('UPDATE users SET pass_hash=? WHERE id=?', hash, id); await db.run('DELETE FROM sessions WHERE user_id=?', id) }
  })
}
export async function removeUser(root: DB, id: number) {
  await root.tx(async (db) => {
    await db.run('LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE')
    if (await lastAdmin(db, id)) throw new ApiError(409, 'Someone has to stay admin.')
    await db.run('DELETE FROM users WHERE id=?', id)
  })
}
const publicUser = (u: Row): User => ({ id: u.id, email: u.email, name: u.name, role: u.role })

export async function createUser(db: DB, u: { email: string; name: string; role: 'admin' | 'rep'; password: string }) {
  await db.run('INSERT INTO users(email,name,role,pass_hash,created_at) VALUES(?,?,?,?,?)', u.email.trim().toLowerCase(), u.name, u.role, await hashPassword(u.password), Date.now())
}
