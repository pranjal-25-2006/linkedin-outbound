import { useCallback, useEffect, useRef, useState } from 'react'

export type Any = Record<string, any>
export const DEMO = import.meta.env.MODE === 'demo'
type Transport = (path: string, init: RequestInit) => Promise<Response>
let transport: Transport = (path, init) => fetch(path, init)
export const setTransport = (t: Transport) => { transport = t }

export class RequestError extends Error {
  readonly status: number
  readonly details: string[]
  constructor(status: number, message: string, details: string[] = []) { super(message); this.status = status; this.details = details }
}
export async function api<T = Any>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await transport(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) })
  } catch { throw new RequestError(0, 'Can\'t reach the server. Check your connection and try again.') }
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text()
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth')) dispatchEvent(new Event('signed-out'))
    throw new RequestError(res.status, data.error ?? 'The server sent an unexpected answer.', data.details)
  }
  return data
}

let version = 0
const listeners = new Set<() => void>()
/** Tells every open view to load again after something changed. */
export const refresh = () => { version++; listeners.forEach((f) => f()) }

/** Loads a path, keeps the previous answer on screen while the next one loads, and ignores answers that arrive late. */
export function useApi<T = Any>(path: string | null) {
  const [state, set] = useState<{ data?: T; error?: string; path?: string }>({})
  const seq = useRef(0)
  const load = useCallback(() => {
    const n = ++seq.current
    if (!path) { set({}); return }
    api<T>('GET', path).then((data) => n === seq.current && set({ data, path }), (e) => n === seq.current && set((s) => ({ ...s, error: e.message, path })))
  }, [path])
  useEffect(() => { load(); listeners.add(load); return () => { listeners.delete(load) } }, [load])
  return { ...state, stale: state.path !== path }
}

export const time = (t: number) => new Date(t).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })
export const day = (t: number) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
export function ago(t: number, now: number) {
  const h = Math.max(0, Math.floor((now - t) / 3_600_000))
  return h < 1 ? 'under an hour ago' : h < 24 ? `${h} hour${h === 1 ? '' : 's'} ago` : `${Math.floor(h / 24)} day${h < 48 ? '' : 's'} ago`
}
export const num = (n: number) => n.toLocaleString('en-US')
export const money = (n: number) => `$${num(n)}`
export const pct = (a: number, b: number, digits = 0) => (b ? `${((a / b) * 100).toFixed(digits)}%` : '–')
export const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`
export const INTENT: Record<string, string> = { interested: 'Interested', question: 'Question', referral: 'Referral', not_now: 'Not now', not_interested: 'Not interested', opt_out: 'Opted out', out_of_office: 'Out of office' }
export const STAGE: Record<string, string> = { new: 'New', contacted: 'Invited', connected: 'Connected', replied: 'Replied', meeting: 'Meeting', proposal: 'Proposal', won: 'Won', lost: 'Lost' }
export const STATUS: Record<string, string> = { active: 'Active', paused: 'Paused', draft: 'Draft', completed: 'Finished' }
