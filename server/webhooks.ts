import type { DB, Row } from './db.ts'

export const HOOK_EVENTS = ['accept', 'reply', 'meeting', 'proposal', 'won', 'lost'] as const
/** Makes one call and says what went wrong, or nothing if it was accepted. */
export type Post = (url: string, body: string, headers: Record<string, string>) => Promise<string>

const enc = new TextEncoder()
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b as ArrayBuffer)].map((x) => x.toString(16).padStart(2, '0')).join('')
export const newSecret = () => `fw_${hex(crypto.getRandomValues(new Uint8Array(20)))}`

async function send(hook: Row, payload: unknown, post: Post) {
  const body = JSON.stringify(payload)
  const key = await crypto.subtle.importKey('raw', enc.encode(hook.secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return post(hook.url, body, { 'content-type': 'application/json', 'x-foreword-signature': `sha256=${hex(await crypto.subtle.sign('HMAC', key, enc.encode(body)))}` })
}
export const ping = (hook: Row, post: Post) => send(hook, { event: 'test', sent_from: 'Foreword' }, post)

const BATCH = 30, LEASE = 5 * 60_000 // a full batch of timeouts still ends inside the lease
/** Sends each webhook the events it has not had yet, oldest first. A failed call is tried again on the next run, so
 *  receivers can get an event twice but never miss one; `id` tells repeats apart. */
async function run(db: DB, post: Post) {
  for (const { id } of await db.all('SELECT id FROM webhooks WHERE active')) {
    // Whoever moves `busy_until` owns the webhook, so two servers never send the same event together.
    const now = Date.now()
    if (!(await db.run('UPDATE webhooks SET busy_until=? WHERE id=? AND busy_until<?', now + LEASE, id, now))) continue
    try {
      const hook = await db.get('SELECT * FROM webhooks WHERE id=?', id)
      if (!hook?.active) continue
      const events = await db.all(`SELECT e.id, e.type, e.at, l.id lead_id, l.first_name, l.last_name, l.title, l.company, l.profile_url, l.stage, l.deal_value, c.name campaign, s.name sender,
          CASE WHEN e.type='reply' THEN (SELECT body FROM messages m WHERE m.lead_id=l.id AND m.direction='in' AND m.at<=e.at ORDER BY m.at DESC LIMIT 1) END message
        FROM events e JOIN leads l ON l.id=e.lead_id LEFT JOIN campaigns c ON c.id=e.campaign_id LEFT JOIN senders s ON s.id=e.sender_id
        WHERE e.id>? AND e.type=ANY(?::text[]) ORDER BY e.id LIMIT ?`, hook.cursor, hook.events, BATCH)
      for (const e of events) {
        const problem = await send(hook, {
          id: e.id, event: e.type, at: new Date(e.at).toISOString(), campaign: e.campaign, sender: e.sender, ...(e.message && { message: e.message }),
          lead: { id: e.lead_id, name: `${e.first_name} ${e.last_name}`.trim(), title: e.title, company: e.company, profile_url: e.profile_url, stage: e.stage, deal_value: e.deal_value },
        }, post)
        if (problem) { await db.run('UPDATE webhooks SET last_error=?, last_at=? WHERE id=?', problem, Date.now(), id); break }
        await db.run(`UPDATE webhooks SET cursor=GREATEST(cursor, ?), sent=sent+1, last_at=?, last_error='' WHERE id=?`, e.id, Date.now(), id)
      }
    } finally { await db.run('UPDATE webhooks SET busy_until=0 WHERE id=?', id) }
  }
}

const running = new WeakMap<DB, { done: Promise<void>; again: boolean }>()
/** Runs one pass at a time. Asked again while one is running, it makes another pass, so news that arrives mid-pass is not left behind. */
export function deliver(db: DB, post: Post): Promise<void> {
  const now = running.get(db)
  if (now) { now.again = true; return now.done }
  const job = { again: false, done: Promise.resolve() }
  running.set(db, job)
  job.done = (async () => { try { do { job.again = false; await run(db, post) } while (job.again) } finally { running.delete(db) } })()
  return job.done
}
