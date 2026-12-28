import { useDeferredValue, useEffect, useRef, useState } from 'react'
import { Ban, Copy, Download, Search, Tag as TagIcon, Upload, X } from 'lucide-react'
import { ago, api, day, DEMO, money, num, plural, refresh, STAGE, time, useApi, type Any } from '../api'
import { Confirm, Dialog, fail, Field, Fit, Head, Loading, Person, Tag, toast, useBusy } from '../ui'

const NONE = { q: '', stage: '', industry: '', seniority: '', tag: '', campaign: '', min_score: '', available: '', suppressed: '', sort: 'score' }
const TYPES: Record<string, string> = { visit: 'Profile viewed', like: 'Post liked', invite: 'Invitation sent', accept: 'Invitation accepted', message: 'Message sent', reply: 'Replied', manual: 'Answered from the inbox', withdraw: 'Invitation withdrawn', opt_out: 'Do not contact', meeting: 'Meeting booked', proposal: 'Proposal sent', won: 'Won', lost: 'Lost' }

export function Leads({ me, onLead }: { me: Any; onLead: (id: number) => void }) {
  const [f, setF] = useState<Record<string, string>>(NONE)
  const [page, setPage] = useState(1)
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [everyone, setEveryone] = useState(false)
  const [dialog, setDialog] = useState<'import' | 'enroll' | 'suppress' | 'tag' | null>(null)
  const q = useDeferredValue(f.q)
  const params = Object.fromEntries(Object.entries({ ...f, q }).filter(([, v]) => v)) as Record<string, string>
  const { data, error, stale } = useApi(`/leads?${new URLSearchParams({ ...params, page: String(page) })}`)
  const { data: campaigns } = useApi<Any[]>('/campaigns')
  const [busy, run] = useBusy()
  const clear = () => { setPicked(new Set()); setEveryone(false) }
  const set = (k: string, v: string) => { setF((x) => ({ ...x, [k]: v })); setPage(1); clear() }
  const target = everyone ? { filter: params } : { ids: [...picked] }
  const count = everyone ? data?.total ?? 0 : picked.size
  const pages = data ? Math.max(1, Math.ceil(data.total / data.per)) : 1
  const allHere = !!data?.rows.length && data.rows.every((l: Any) => picked.has(l.id))
  const act = (action: Any, done: (r: Any) => string) => run(async () => { const r = await api('POST', '/leads/bulk', { ...target, action }); clear(); setDialog(null); refresh(); toast(done(r)) })
  const select = (k: string, label: string, opts: [string, string][]) => <select id={`f-${k}`} aria-label={label} value={f[k]} onChange={(e) => set(k, e.target.value)}><option value="">{label}</option>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
  return <>
    <Head title="Leads" sub={data ? `${plural(data.total, 'lead')} ${Object.keys(params).some((k) => k !== 'sort') ? 'match these filters' : 'you can contact'}.` : ' '}>
      {DEMO ? <button onClick={() => api<string>('GET', `/leads/export?${new URLSearchParams(params)}`).then((t) => navigator.clipboard.writeText(t)).then(() => toast('Copied as CSV.'), () => fail('Your browser blocked the copy.'))}><Copy size={16} />Copy as CSV</button>
        : <a className="button" href={`/api/leads/export?${new URLSearchParams(params)}`}><Download size={16} />Export</a>}
      <button className="primary" onClick={() => setDialog('import')}><Upload size={16} />Import CSV</button></Head>
    <section className="panel">
    <div className="filters">
      <label className="search"><Search size={16} /><input id="lead-search" type="search" placeholder="Name, company or title" aria-label="Search leads" value={f.q} onChange={(e) => set('q', e.target.value)} /></label>
      {select('stage', 'Any stage', me.stages.map((s: string) => [s, STAGE[s]!]))}
      {select('industry', 'Any industry', me.industries.map((s: string) => [s, s]))}
      {select('seniority', 'Any seniority', me.seniorities.map((s: string) => [s, s]))}
      {me.tags.length > 0 && select('tag', 'Any tag', me.tags.map((s: string) => [s, s]))}
      {select('campaign', 'Any campaign', (campaigns ?? []).map((c) => [String(c.id), c.name]))}
      {select('min_score', 'Any fit', [['80', 'Fit 80 and up'], ['60', 'Fit 60 and up'], ['40', 'Fit 40 and up']])}
      <label className="check"><input type="checkbox" id="f-available" checked={!!f.available} onChange={(e) => set('available', e.target.checked ? '1' : '')} />Free to contact</label>
      <label className="check"><input type="checkbox" id="f-suppressed" checked={!!f.suppressed} onChange={(e) => set('suppressed', e.target.checked ? '1' : '')} />Do not contact list</label>
    </div>
    {!data ? <Loading error={error} /> : <>
      <div className="bar">{count ? <><b>{plural(count, 'lead')} chosen</b>
          {!everyone && allHere && data.total > picked.size && <button className="link" onClick={() => setEveryone(true)}>Choose all {num(data.total)}</button>}
          {f.suppressed ? <button disabled={busy} onClick={() => act({ type: 'unsuppress' }, (r) => `${plural(r.changed, 'lead')} can be contacted again.`)}>Allow contact</button> : <><button className="primary" onClick={() => setDialog('enroll')}>Add to campaign</button><button onClick={() => setDialog('tag')}><TagIcon size={16} />Tag</button><button onClick={() => setDialog('suppress')}><Ban size={16} />Do not contact</button></>}
          <button className="link" onClick={clear}>Clear</button></>
        : <><span>{plural(data.total, 'lead')}</span>{Object.keys(params).some((k) => k !== 'sort') && <button className="link" onClick={() => { setF(NONE); setPage(1) }}>Clear filters</button>}</>}
        <select id="f-sort" className="end" aria-label="Sort by" value={f.sort} onChange={(e) => set('sort', e.target.value)}><option value="score">Best fit first</option><option value="recent">Latest movement</option><option value="name">Name</option><option value="company">Company</option></select></div>
      {data.rows.length ? <div className={`scroll ${stale ? 'stale' : ''}`}><table className="stack picks"><thead><tr><th><input type="checkbox" aria-label="Choose this page" checked={allHere} onChange={(e) => { setEveryone(false); setPicked((p) => { const n = new Set(p); data.rows.forEach((l: Any) => e.target.checked ? n.add(l.id) : n.delete(l.id)); return n }) }} /></th><th>Lead</th><th>Company</th><th>Stage</th><th>Campaign</th><th>Fit</th></tr></thead>
        <tbody>{data.rows.map((l: Any) => <tr key={l.id}><td><input type="checkbox" aria-label={`Choose ${l.first_name} ${l.last_name}`} checked={everyone || picked.has(l.id)} onChange={(e) => { setEveryone(false); setPicked((p) => { const n = new Set(p); e.target.checked ? n.add(l.id) : n.delete(l.id); return n }) }} /></td>
          <td data-l="Lead"><Person of={`${l.first_name} ${l.last_name}`} size={36} name={<button className="link" onClick={() => onLead(l.id)}><b>{l.first_name} {l.last_name}</b></button>} sub={l.title} /></td><td data-l="Company"><div>{l.company}<small>{l.industry}, {num(l.company_size)} people</small></div></td><td data-l="Stage"><Tag of={l.stage} /></td><td data-l="Campaign"><div>{l.campaign ?? <span className="muted">None</span>}{l.tags.length > 0 && <p className="tags">{l.tags.map((t: string) => <span key={t}>{t}</span>)}</p>}</div></td><td data-l="Fit"><Fit score={l.score} /></td></tr>)}</tbody></table></div>
        : <p className="empty">No leads match. Try fewer filters{f.suppressed ? '' : ', or import a list'}.</p>}
      {pages > 1 && <div className="pager"><button disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><span>Page {page} of {pages}</span><button disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button></div>}
    </>}
    </section>
    {dialog === 'tag' && <Tagging count={count} tags={me.tags} busy={busy} onClose={() => setDialog(null)} onDo={(type, tag) => act({ type, tag }, (r) => type === 'tag' ? `${plural(r.changed, 'lead')} tagged ${tag}.` : `${tag} taken off ${plural(r.changed, 'lead')}.`)} />}
    {dialog === 'import' && <Import onClose={() => setDialog(null)} />}
    {dialog === 'suppress' && <Confirm title={`Stop contacting ${plural(count, 'lead')}?`} text="Any sequence they are in stops now, and they can't be added to a campaign until someone allows contact again." action="Do not contact" onClose={() => setDialog(null)} onYes={() => act({ type: 'suppress' }, (r) => `${plural(r.changed, 'lead')} moved to the do not contact list.`)} />}
    {dialog === 'enroll' && <Dialog title={`Add ${plural(count, 'lead')} to a campaign`} onClose={() => setDialog(null)}>
      <ul className="choose">{campaigns?.filter((c) => c.status !== 'completed').map((c) => <li key={c.id}><button disabled={busy} onClick={() => act({ type: 'enroll', campaign_id: c.id }, report)}><b>{c.name}</b><Tag of={c.status} /></button></li>)}</ul>
      <p className="muted">People already in a sequence, already talking to you or on the do not contact list are left out.</p></Dialog>}
  </>
}
function Tagging({ count, tags, busy, onClose, onDo }: { count: number; tags: string[]; busy: boolean; onClose: () => void; onDo: (type: 'tag' | 'untag', tag: string) => void }) {
  const [t, setT] = useState('')
  return <Dialog title={`Tag ${plural(count, 'lead')}`} onClose={onClose}><form onSubmit={(e) => { e.preventDefault(); onDo('tag', t.trim()) }}>
    <Field label="Tag" hint="Use one that exists, or type a new one."><input id="tag-name" list="tag-list" autoFocus maxLength={40} value={t} onChange={(e) => setT(e.target.value)} /></Field><datalist id="tag-list">{tags.map((x) => <option key={x} value={x} />)}</datalist>
    <p className="chips">{tags.slice(0, 12).map((x) => <button key={x} type="button" onClick={() => setT(x)}>{x}</button>)}</p>
    <footer><button type="button" disabled={!tags.includes(t.trim()) || busy} onClick={() => onDo('untag', t.trim())}>Take it off</button><button className="primary" disabled={!t.trim() || busy}>Add tag</button></footer></form></Dialog>
}
function report(r: Any) {
  const why = [[r.skipped.busy, 'already in a sequence'], [r.skipped.already_in, 'already in this campaign'], [r.skipped.in_pipeline, 'already talking to you'], [r.skipped.suppressed, 'not to be contacted']].filter(([n]) => n).map(([n, l]) => `${n} ${l}`)
  return `${plural(r.added, 'lead')} added.${why.length ? ` Left out: ${why.join(', ')}.` : ''}`
}

const SAMPLE = 'First name,Last name,Job title,Company,Industry,Employees,Location,LinkedIn URL\nTeodora,Blackwood,VP Operations,Hollin Freight,Logistics,420,"Leeds, UK",https://linkedin.example/in/teodora-blackwood\nAnselm,Greaves,Warehouse Director,Pike Trade Supply,Wholesale,260,"Dublin, IE",https://linkedin.example/in/anselm-greaves'
function Import({ onClose }: { onClose: () => void }) {
  const [csv, setCsv] = useState('')
  const [r, setR] = useState<Any | null>(null)
  const [error, setError] = useState('')
  const [busy, run] = useBusy()
  const file = useRef<HTMLInputElement>(null)
  useEffect(() => {
    setR(null); setError('')
    if (!csv.trim()) return
    let on = true
    const t = setTimeout(() => api('POST', '/leads/import', { csv, dry: true }).then((x) => on && setR(x), (e) => on && setError(e.message)), 300)
    return () => { on = false; clearTimeout(t) }
  }, [csv])
  return <Dialog title="Import leads" onClose={onClose}>
    <div className="row"><button onClick={() => file.current!.click()}><Upload size={16} />Choose a file</button><button className="link" onClick={() => setCsv(SAMPLE)}>Use a sample</button>
      <input ref={file} type="file" accept=".csv,text/csv" hidden onChange={(e) => { const x = e.target.files?.[0]; e.target.value = ''; if (!x) return; if (x.size > 2_900_000) setError('That file is over 3 MB.'); else x.text().then(setCsv, fail) }} /></div>
    <Field label="Or paste rows, with a header line" hint="Needed: name, job title, company and profile URL. Industry, employees and location improve the fit score."><textarea id="csv" rows={6} value={csv} onChange={(e) => setCsv(e.target.value)} spellCheck={false} /></Field>
    {error && <p className="error" role="alert">{error}</p>}
    {r && <><p><b>{plural(r.ready, 'lead')} ready to import.</b>{r.duplicates > 0 && ` ${plural(r.duplicates, 'duplicate')} skipped.`}{r.error_count > 0 && ` ${plural(r.error_count, 'row')} can't be used.`}</p>
      {r.preview.length > 0 && <div className="scroll"><table><thead><tr><th>Lead</th><th>Company</th><th className="n">Fit</th></tr></thead><tbody>{r.preview.map((l: Any) => <tr key={l.profile_url}><td>{l.first_name} {l.last_name}<br /><span className="muted">{l.title}</span></td><td>{l.company}</td><td className="n">{l.score}</td></tr>)}</tbody></table></div>}
      {r.errors.length > 0 && <details><summary>Rows with problems</summary><ul>{r.errors.map((e: Any) => <li key={e.row}>Row {e.row}: {e.reason}</li>)}</ul></details>}</>}
    <footer><button onClick={onClose}>Cancel</button><button className="primary" disabled={!r?.ready || busy} onClick={() => run(async () => { const x = await api('POST', '/leads/import', { csv, dry: false }); refresh(); toast(`${plural(x.ready, 'lead')} imported.`); onClose() })}>Import</button></footer>
  </Dialog>
}

export function LeadDrawer({ id, me, onClose }: { id: number; me: Any; onClose: () => void }) {
  const { data: l, error } = useApi(`/leads/${id}`)
  const [note, setNote] = useState('')
  const [value, setValue] = useState<string | null>(null), [tag, setTag] = useState('')
  const [busy, run] = useBusy()
  const patch = (b: Any) => run(async () => { await api('PATCH', `/leads/${id}`, b); setValue(null); refresh() })
  return <Dialog side title={l ? `${l.first_name} ${l.last_name}` : 'Lead'} onClose={onClose}>
    {!l ? <Loading error={error} /> : <>
      <Person of={`${l.first_name} ${l.last_name}`} size={48} name={<b>{l.title}, {l.company}</b>} sub={`${l.industry}, ${num(l.company_size)} people, ${l.location}`} />
      <form className="tags" onSubmit={(e) => { e.preventDefault(); const t = tag.trim(); if (t) { patch({ tags: [...l.tags, t] }); setTag('') } }}>{l.tags.map((t: string) => <span key={t}>{t}<button type="button" aria-label={`Take off ${t}`} onClick={() => patch({ tags: l.tags.filter((x: string) => x !== t) })}><X size={13} /></button></span>)}<input id="lead-tag" aria-label="Add a tag" placeholder="Add a tag" maxLength={40} value={tag} onChange={(e) => setTag(e.target.value)} /></form>
      {!!l.suppressed && <p className="notice">On the do not contact list.</p>}
      <div className="pair"><Field label="Stage"><select id="lead-stage" value={l.stage} disabled={busy} onChange={(e) => patch({ stage: e.target.value })}>{me.stages.map((s: string) => <option key={s} value={s}>{STAGE[s]}</option>)}</select></Field>
        <Field label="Deal value, $"><input id="lead-value" inputMode="numeric" value={value ?? l.deal_value} onChange={(e) => setValue(e.target.value.replace(/\D/g, '').slice(0, 9))} onBlur={() => value !== null && Math.min(1e8, +value) !== l.deal_value && patch({ deal_value: Math.min(1e8, +value) })} /></Field></div>
      <section><h3>Fit {l.fit.score} of 100</h3><ul className="states">{l.fit.parts.map((p: Any) => <li key={p.rule}><span>{p.rule} <span className="muted">{p.why}</span></span><b>{p.got} of {p.max}</b><div className="track"><i style={{ width: `${p.max ? (p.got / p.max) * 100 : 0}%` }} /></div></li>)}</ul></section>
      {l.conversation && <p><a href={`#inbox-${l.id}`}>Open the conversation</a></p>}
      <section><h3>Notes</h3>
        <form onSubmit={(e) => { e.preventDefault(); run(async () => { await api('POST', `/leads/${id}/notes`, { body: note }); setNote(''); refresh() }) }}><textarea id="lead-note" rows={2} aria-label="New note" placeholder="Add a note" value={note} onChange={(e) => setNote(e.target.value)} /><button disabled={!note.trim() || busy}>Save note</button></form>
        {l.notes.map((n: Any) => <div className="note" key={n.id}><p>{n.body}</p><small>{n.author}, {time(n.at)}</small></div>)}</section>
      <section><h3>History</h3><ol className="history">{l.events.map((e: Any) => <li key={e.id}><b>{TYPES[e.type]}</b><span className="muted">{[e.sender, e.campaign].filter(Boolean).join(', ')}</span><time title={time(e.at)}>{ago(e.at, me.clock)}</time></li>)}<li><b>Added to Foreword</b><span className="muted">{l.source}</span><time>{day(l.created_at)}</time></li></ol></section>
      {l.deal_value > 0 && l.stage === 'won' && <p className="notice">Closed at {money(l.deal_value)}.</p>}
    </>}
  </Dialog>
}
