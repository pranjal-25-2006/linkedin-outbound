import { useEffect, useRef, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { INTENT, STAGE, STATUS } from './api'

let push: (t: { text: string; bad?: boolean }) => void = () => {}
export const toast = (text: string) => push({ text })
export const fail = (e: unknown) => push({ text: e instanceof Error ? e.message : String(e), bad: true })
export function Toasts() {
  const [items, set] = useState<{ id: number; text: string; bad?: boolean }[]>([])
  useEffect(() => {
    push = (t) => {
      const id = Math.random()
      set((x) => [...x.slice(-2), { ...t, id }])
      setTimeout(() => set((x) => x.filter((i) => i.id !== id)), t.bad ? 8000 : 5000)
    }
  }, [])
  return <div className="toasts" role="status">{items.map((t) => <div key={t.id} className={t.bad ? 'bad' : ''}><span>{t.text}</span><button aria-label="Dismiss" onClick={() => set((x) => x.filter((i) => i.id !== t.id))}><X size={16} /></button></div>)}</div>
}

export function Dialog({ title, onClose, children, side }: { title: string; onClose: () => void; children: ReactNode; side?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close() }, [])
  return <dialog ref={ref} className={side ? 'side' : ''} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose() }} onMouseDown={(e) => e.target === ref.current && onClose()}>
    <div className="dialog"><header><h2>{title}</h2><button className="icon ghost" aria-label="Close" onClick={onClose}><X size={20} /></button></header>{children}</div>
  </dialog>
}
export function Confirm({ title, text, action, onYes, onClose }: { title: string; text: string; action: string; onYes: () => void; onClose: () => void }) {
  return <Dialog title={title} onClose={onClose}><p>{text}</p><footer><button onClick={onClose}>Cancel</button><button className="primary" onClick={() => { onClose(); onYes() }}>{action}</button></footer></Dialog>
}

const TONE: Record<string, string> = { interested: 'go', question: 'go', referral: 'go', active: 'go', won: 'go', opt_out: 'stop', not_interested: 'stop', lost: 'stop', paused: 'wait', not_now: 'wait', out_of_office: 'wait' }
export const Tag = ({ of }: { of: string }) => <span className={`tag ${TONE[of] ?? ''}`}>{INTENT[of] ?? STATUS[of] ?? STAGE[of] ?? of}</span>
/** Initials on one of six quiet tints. The tint follows the name, so a person looks the same on every screen. */
export function Avatar({ name, size = 34 }: { name: string; size?: number }) {
  let h = 0
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return <span className={`avatar a${h % 6}`} style={{ width: size, height: size, fontSize: Math.max(11, size * 0.37) }} aria-hidden="true">{name.split(' ').map((w) => w[0]).slice(0, 2).join('')}</span>
}
export const Person = ({ of, name, sub, size }: { of: string; name?: ReactNode; sub?: ReactNode; size?: number }) => <div className="person"><Avatar name={of} size={size} /><div>{name ?? <b>{of}</b>}{sub && <small>{sub}</small>}</div></div>
export const Panel = ({ title, note, action, children, className = '' }: { title?: ReactNode; note?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) => <section className={`panel ${className}`}>
  {title && <header><div><h2>{title}</h2>{note && <p>{note}</p>}</div>{action}</header>}{children}</section>
export const Head = ({ title, sub, children }: { title: ReactNode; sub?: ReactNode; children?: ReactNode }) => <header className="head"><div><h1>{title}</h1>{sub && <p>{sub}</p>}</div>{children && <div className="row">{children}</div>}</header>
export const Fit = ({ score }: { score: number }) => <span className="fit"><i style={{ background: `conic-gradient(var(--s1) ${score}%, var(--track) 0)` }} aria-hidden="true" /><b>{score}</b></span>
export const Switch = <T extends string>({ value, options, onChange, label }: { value: T; options: readonly (readonly [T, ReactNode])[]; onChange: (v: T) => void; label: string }) => <div className="switch" role="group" aria-label={label}>{options.map(([k, l]) => <button key={k} type="button" aria-pressed={value === k} onClick={() => onChange(k)}>{l}</button>)}</div>
export const Field = ({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) => <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>
export const Loading = ({ error }: { error?: string }) => (error ? <p className="empty">{error}</p> : <div className="loading" role="status" aria-label="Loading"><i /><i /><i /></div>)
export function useBusy() {
  const [busy, set] = useState(false)
  return [busy, async (fn: () => Promise<unknown>) => { set(true); try { await fn() } catch (e) { fail(e) } finally { set(false) } }] as const
}
