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
    <div className="dialog"><header><h2>{title}</h2><button className="icon" aria-label="Close" onClick={onClose}><X size={20} /></button></header>{children}</div>
  </dialog>
}
export function Confirm({ title, text, action, onYes, onClose }: { title: string; text: string; action: string; onYes: () => void; onClose: () => void }) {
  return <Dialog title={title} onClose={onClose}><p>{text}</p><footer><button onClick={onClose}>Cancel</button><button className="primary" onClick={() => { onClose(); onYes() }}>{action}</button></footer></Dialog>
}

const TONE: Record<string, string> = { interested: 'go', question: 'go', referral: 'go', active: 'go', won: 'go', opt_out: 'stop', not_interested: 'stop', lost: 'stop', paused: 'wait', not_now: 'wait', out_of_office: 'wait' }
export const Tag = ({ of }: { of: string }) => <span className={`tag ${TONE[of] ?? ''}`}>{INTENT[of] ?? STATUS[of] ?? STAGE[of] ?? of}</span>
export const Field = ({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) => <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>
export const Loading = ({ error }: { error?: string }) => <p className="empty">{error ?? 'Loading…'}</p>
export function useBusy() {
  const [busy, set] = useState(false)
  return [busy, async (fn: () => Promise<unknown>) => { set(true); try { await fn() } catch (e) { fail(e) } finally { set(false) } }] as const
}
