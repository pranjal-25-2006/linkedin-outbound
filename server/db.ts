/** The small database surface the whole backend is written against.
 *  `db.node.ts` implements it with node:sqlite, `web/src/demo.ts` with SQLite compiled to WebAssembly. */
export type Param = string | number | null
export type Row = Record<string, any>
export interface DB {
  exec(sql: string): void
  run(sql: string, ...params: Param[]): { changes: number; id: number }
  get<T = Row>(sql: string, ...params: Param[]): T | undefined
  all<T = Row>(sql: string, ...params: Param[]): T[]
  /** Runs fn atomically. Nested calls join the outer transaction. */
  tx<T>(fn: () => T): T
}

export function makeTx(exec: (sql: string) => void) {
  let depth = 0
  return function tx<T>(fn: () => T): T {
    if (depth > 0) return fn()
    exec('BEGIN IMMEDIATE')
    depth++
    try {
      const out = fn()
      exec('COMMIT')
      return out
    } catch (err) {
      exec('ROLLBACK')
      throw err
    } finally {
      depth--
    }
  }
}

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','rep')), pass_hash TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS senders (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused')),
  daily_invites INTEGER NOT NULL DEFAULT 15, weekly_invites INTEGER NOT NULL DEFAULT 80, daily_messages INTEGER NOT NULL DEFAULT 40,
  hour_start INTEGER NOT NULL DEFAULT 8, hour_end INTEGER NOT NULL DEFAULT 17, warmup_from INTEGER);
CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY, first_name TEXT NOT NULL, last_name TEXT NOT NULL, title TEXT NOT NULL, seniority TEXT NOT NULL,
  company TEXT NOT NULL, industry TEXT NOT NULL, company_size INTEGER NOT NULL, location TEXT NOT NULL,
  profile_url TEXT NOT NULL UNIQUE, source TEXT NOT NULL, score INTEGER NOT NULL DEFAULT 0,
  stage TEXT NOT NULL DEFAULT 'new' CHECK (stage IN ('new','contacted','connected','replied','meeting','proposal','won','lost')),
  stage_at INTEGER NOT NULL, deal_value INTEGER NOT NULL DEFAULT 0, suppressed INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS leads_stage ON leads(stage);
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY, lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE, author TEXT NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, goal TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','paused','completed')),
  created_at INTEGER NOT NULL, started_at INTEGER);
CREATE TABLE IF NOT EXISTS campaign_senders (
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE, sender_id INTEGER NOT NULL REFERENCES senders(id),
  PRIMARY KEY (campaign_id, sender_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS steps (
  id INTEGER PRIMARY KEY, campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  position INTEGER NOT NULL, type TEXT NOT NULL CHECK (type IN ('visit','like','invite','message')), wait_days INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS steps_campaign ON steps(campaign_id, position);
CREATE TABLE IF NOT EXISTS variants (
  id INTEGER PRIMARY KEY, step_id INTEGER NOT NULL REFERENCES steps(id) ON DELETE CASCADE,
  label TEXT NOT NULL, body TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS variants_step ON variants(step_id);
CREATE TABLE IF NOT EXISTS enrollments (
  id INTEGER PRIMARY KEY, campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE, sender_id INTEGER NOT NULL REFERENCES senders(id),
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','waiting','replied','completed','withdrawn','stopped')),
  position INTEGER NOT NULL DEFAULT 0, due_at INTEGER NOT NULL, created_at INTEGER NOT NULL, UNIQUE (campaign_id, lead_id));
CREATE INDEX IF NOT EXISTS enrollments_due ON enrollments(sender_id, state, due_at);
CREATE INDEX IF NOT EXISTS enrollments_lead ON enrollments(lead_id);
CREATE UNIQUE INDEX IF NOT EXISTS one_live_enrollment ON enrollments(lead_id) WHERE state IN ('active','waiting');
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('visit','like','invite','accept','message','reply','manual','withdraw','opt_out','meeting','proposal','won','lost')),
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE, enrollment_id INTEGER REFERENCES enrollments(id) ON DELETE CASCADE,
  campaign_id INTEGER, sender_id INTEGER, step_id INTEGER, variant_id INTEGER);
CREATE INDEX IF NOT EXISTS events_sender ON events(sender_id, type, at);
CREATE INDEX IF NOT EXISTS events_enrollment ON events(enrollment_id, type);
CREATE INDEX IF NOT EXISTS events_lead ON events(lead_id, at);
CREATE INDEX IF NOT EXISTS events_type ON events(type, at);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY, lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE, direction TEXT NOT NULL CHECK (direction IN ('out','in')),
  author TEXT NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS messages_lead ON messages(lead_id, at);
CREATE TABLE IF NOT EXISTS conversations (
  lead_id INTEGER PRIMARY KEY REFERENCES leads(id) ON DELETE CASCADE, enrollment_id INTEGER NOT NULL REFERENCES enrollments(id) ON DELETE CASCADE,
  first_intent TEXT NOT NULL, intent TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open','done')), unread INTEGER NOT NULL DEFAULT 1, last_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS conversations_state ON conversations(state, last_at);
CREATE TABLE IF NOT EXISTS saved_replies (id INTEGER PRIMARY KEY, name TEXT NOT NULL, intent TEXT NOT NULL, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, user TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL);
-- Owned by the simulated channel: what made-up prospects will do next.
CREATE TABLE IF NOT EXISTS sim_queue (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, enrollment_id INTEGER NOT NULL REFERENCES enrollments(id) ON DELETE CASCADE, body TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS sim_queue_at ON sim_queue(at);
`

export const TABLES = ['sim_queue', 'audit', 'saved_replies', 'conversations', 'messages', 'events', 'enrollments', 'variants', 'steps',
  'campaign_senders', 'campaigns', 'notes', 'leads', 'senders', 'settings']

export const setting = <T,>(db: DB, key: string, fallback: T): T => {
  const row = db.get<{ value: string }>('SELECT value FROM settings WHERE key=?', key)
  return row ? (JSON.parse(row.value) as T) : fallback
}
export const saveSetting = (db: DB, key: string, value: unknown) =>
  db.run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(value))
