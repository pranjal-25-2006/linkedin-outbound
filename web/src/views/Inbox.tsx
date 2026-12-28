import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, Search } from 'lucide-react'
import { ago, api, INTENT, num, refresh, time, useApi, type Any } from '../api'
import { Avatar, Dialog, Field, Fit, Head, Loading, Person, Switch, Tag, toast, useBusy } from '../ui'

export function Inbox({ me, first, onLead }: { me: Any; first: number | null; onLead: (id: number) => void }) {
  const [state, setState] = useState<'open' | 'done'>('open'), [intent, setIntent] = useState(''), [sender, setSender] = useState(''), [q, setQ] = useState('')
  const [picked, setPicked] = useState<number | null>(first)
  const { data, error } = useApi(`/inbox?${new URLSearchParams({ state, intent, sender: sender || '0', q })}`)
  const { data: senders } = useApi<Any[]>('/senders')
  useEffect(() => { if (first) setPicked(first) }, [first])
  const list = useRef<HTMLUListElement>(null), loaded = !!data
  useEffect(() => { list.current?.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' }) }, [picked, loaded])
  if (!data) return <Loading error={error} />
  const wide = matchMedia('(min-width:901px)').matches
  const current = picked ?? (wide ? data.rows[0]?.lead_id ?? null : null)
  const n = (s: string, i?: string) => data.counts.filter((c: Any) => c.state === s && (!i || c.intent === i)).reduce((a: number, c: Any) => a + c.n, 0)
  return <>
    <Head title="Inbox" sub={`${num(n('open'))} to answer across every sender.`} />
    <div className="filters">
      <Switch label="Show" value={state} options={[['open', `To answer ${num(n('open'))}`], ['done', `Handled ${num(n('done'))}`]]} onChange={(k) => { setState(k); setPicked(null) }} />
      <select id="i-intent" aria-label="Intent" value={intent} onChange={(e) => { setIntent(e.target.value); setPicked(null) }}><option value="">Any intent</option>{me.intents.map((i: string) => <option key={i} value={i}>{INTENT[i]} ({n(state, i)})</option>)}</select>
      <select id="i-sender" aria-label="Sender" value={sender} onChange={(e) => { setSender(e.target.value); setPicked(null) }}><option value="">Every sender</option>{senders?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
      <label className="search"><Search size={16} /><input id="i-search" type="search" aria-label="Search conversations" placeholder="Name or company" value={q} onChange={(e) => setQ(e.target.value)} /></label>
    </div>
    <div className={`inbox ${current ? 'reading' : ''}`}>
      <ul className="threads" ref={list}>{data.rows.map((r: Any) => <li key={r.lead_id}><button aria-current={current === r.lead_id} onClick={() => setPicked(r.lead_id)}>
        <Avatar name={`${r.first_name} ${r.last_name}`} size={38} /><div><p><b>{r.first_name} {r.last_name}</b><small>{ago(r.last_at, me.clock)}</small></p><p className="muted">{r.company}</p><p className={`clip ${r.unread ? 'new' : ''}`}>{r.direction === 'out' && 'You: '}{r.last}</p><Tag of={r.intent} />{!!r.unread && <i aria-label="Unread" />}</div></button></li>)}
        {!data.rows.length && <li className="empty">{state === 'open' ? 'Nothing to answer here.' : 'Nothing here yet.'}</li>}</ul>
      {current ? <Thread key={current} id={current} me={me} onLead={onLead} onBack={() => setPicked(null)} onNext={() => { const i = data.rows.findIndex((r: Any) => r.lead_id === current); setPicked(state === 'open' ? (data.rows[i + 1] ?? data.rows[i - 1])?.lead_id ?? null : current) }} /> : <p className="empty">Choose a conversation.</p>}
    </div>
  </>
}

function Thread({ id, me, onLead, onBack, onNext }: { id: number; me: Any; onLead: (id: number) => void; onBack: () => void; onNext: () => void }) {
  const { data: l, error } = useApi(`/inbox/${id}`)
  const [text, setText] = useState('')
  const [book, setBook] = useState(false)
  const [value, setValue] = useState('12000')
  const [busy, run] = useBusy()
  const end = useRef<HTMLDivElement>(null)
  const unread = l?.conversation.unread, count = l?.messages.length
  useEffect(() => { if (unread) api('PATCH', `/inbox/${id}`, { unread: false }).then(refresh, () => {}) }, [id, unread])
  useEffect(() => { const b = end.current?.parentElement; if (b) b.scrollTop = b.scrollHeight }, [count])
  if (!l) return <Loading error={error} />
  const patch = (b: Any, then?: () => void) => run(async () => { await api('PATCH', `/inbox/${id}`, b); then?.(); refresh() })
  const send = () => run(async () => { await api('POST', `/inbox/${id}/reply`, { body: text }); setText(''); onNext(); refresh(); toast(`Reply to ${l.first_name} sent.`) })
  const sales = ['meeting', 'proposal', 'won', 'lost'].includes(l.stage)
  return <><section className="thread">
    <header><button className="icon ghost back" aria-label="Back to the list" onClick={onBack}><ArrowLeft size={20} /></button><Person of={`${l.first_name} ${l.last_name}`} size={40} name={<h2><button className="link" onClick={() => onLead(l.id)}>{l.first_name} {l.last_name}</button></h2>} sub={`${l.title}, ${l.company}`} />
      <div className="row"><select id="t-intent" aria-label="Intent" value={l.conversation.intent} disabled={busy} onChange={(e) => patch({ intent: e.target.value })}>{me.intents.map((i: string) => <option key={i} value={i}>{INTENT[i]}</option>)}</select>
        {sales ? <Tag of={l.stage} /> : !l.suppressed && <button onClick={() => setBook(true)}>Book meeting</button>}
        {l.conversation.state === 'open' ? <button disabled={busy} onClick={() => patch({ state: 'done' }, onNext)}><Check size={16} />Mark handled</button> : <button disabled={busy} onClick={() => patch({ state: 'open' })}>Reopen</button>}</div></header>
    <div className="messages">{l.messages.map((m: Any) => <div key={m.id} className={m.direction}><p>{m.body}</p><small>{m.author}, {time(m.at)}</small></div>)}<div ref={end} /></div>
    {l.suppressed ? <p className="notice">{l.first_name} asked not to be contacted, so replies are off.</p> : <form onSubmit={(e) => { e.preventDefault(); send() }}>
      <p className="chips">{l.replies.map((r: Any) => <button key={r.id} type="button" onClick={() => setText(r.body)}>{r.name}</button>)}</p>
      <textarea id="reply" rows={3} aria-label={`Reply to ${l.first_name}`} placeholder={`Reply to ${l.first_name}, or start from a saved reply above`} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && text.trim() && !busy) { e.preventDefault(); send() } }} />
      <p className="row"><button className="primary" disabled={!text.trim() || busy}>Send reply</button><small className="muted">From {l.enrollments.find((e: Any) => e.id === l.conversation.enrollment_id)?.sender}. Ctrl or ⌘ + Enter also sends.</small></p></form>}
    {book && <Dialog title={`Book a meeting with ${l.first_name}`} onClose={() => setBook(false)}><form onSubmit={(e) => { e.preventDefault(); run(async () => { await api('PATCH', `/leads/${id}`, { stage: 'meeting', deal_value: Math.min(1e8, +value || 0) }); await api('PATCH', `/inbox/${id}`, { state: 'done' }); setBook(false); onNext(); refresh(); toast(`${l.first_name} is in the pipeline.`) }) }}>
      <Field label="Expected deal value, $" hint="An estimate is fine. You can change it in the pipeline."><input id="book-value" inputMode="numeric" autoFocus value={value} onChange={(e) => setValue(e.target.value.replace(/\D/g, '').slice(0, 9))} /></Field><footer><button type="button" onClick={() => setBook(false)}>Cancel</button><button className="primary" disabled={busy}>Book meeting</button></footer></form></Dialog>}
  </section>
  <aside className="about">
    <h3>About {l.first_name}</h3>
    <dl><div><dt>Company</dt><dd>{l.company}</dd></div><div><dt>Industry</dt><dd>{l.industry}</dd></div><div><dt>Size</dt><dd>{num(l.company_size)} people</dd></div><div><dt>Location</dt><dd>{l.location}</dd></div><div><dt>Stage</dt><dd><Tag of={l.stage} /></dd></div><div><dt>Fit</dt><dd><Fit score={l.score} /></dd></div></dl>
    {l.tags.length > 0 && <p className="tags">{l.tags.map((t: string) => <span key={t}>{t}</span>)}</p>}
    <h3>Campaign</h3>{l.enrollments.map((e: Any) => <p key={e.id}><a href={`#campaign-${e.campaign_id}`}>{e.campaign}</a><small>with {e.sender}</small></p>)}
    <h3>Notes</h3>{l.notes.length ? l.notes.slice(0, 3).map((x: Any) => <p key={x.id}>{x.body}<small>{x.author}</small></p>) : <p className="muted">None yet.</p>}
    <button className="wide" onClick={() => onLead(l.id)}>Open full record</button>
  </aside></>
}
