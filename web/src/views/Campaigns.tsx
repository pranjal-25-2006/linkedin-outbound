import { useEffect, useRef, useState } from 'react'
import { Copy, Eye, MessageSquare, Pause, Play, Plus, ThumbsUp, Trash2, UserPlus } from 'lucide-react'
import { api, day, num, pct, plural, refresh, useApi, type Any } from '../api'
import { Avatar, Confirm, fail, Field, Head, Loading, Panel, Person, Tag, toast, useBusy } from '../ui'
import { Rate } from './Overview'
import { go } from '../App'

const START = {
  name: 'New campaign', goal: '', sender_ids: [] as number[],
  steps: [
    { type: 'visit', wait_days: 0, variants: [] },
    { type: 'invite', wait_days: 1, variants: [{ body: 'Hi {{firstName}}, I work with {{industry}} teams and would like to connect.' }] },
    { type: 'message', wait_days: 1, variants: [{ body: 'Thanks for connecting, {{firstName}}. How does {{company}} handle this today?' }] },
  ],
}
export function Campaigns() {
  const { data, error } = useApi<Any[]>('/campaigns')
  const { data: senders } = useApi<Any[]>('/senders')
  const [busy, run] = useBusy()
  if (!data) return <Loading error={error} />
  const sum = (k: string) => data.reduce((a, c) => a + c[k], 0), name = (id: number) => senders?.find((s) => s.id === id)?.name ?? ''
  return <>
    <Head title="Campaigns" sub={`${plural(data.filter((c) => c.status === 'active').length, 'campaign')} running, ${plural(sum('live'), 'lead')} in a sequence.`}><button className="primary" disabled={busy} onClick={() => run(async () => { const r = await api('POST', '/campaigns', START); refresh(); go(`campaign-${r.id}`) })}><Plus size={18} />New campaign</button></Head>
    <dl className="strip">
      <div><dt>Invited</dt><dd>{num(sum('invited'))}</dd><small>across every campaign</small></div>
      <div><dt>Accepted</dt><dd>{pct(sum('accepted'), sum('invited'))}</dd><small>{num(sum('accepted'))} people</small></div>
      <div><dt>Replied</dt><dd>{pct(sum('replied'), sum('accepted'))}</dd><small>{num(sum('replied'))} of those who accepted</small></div>
      <div><dt>Meetings</dt><dd>{num(sum('meetings'))}</dd><small>{num(sum('won'))} won</small></div>
    </dl>
    <Panel><div className="scroll"><table className="stack"><thead><tr><th>Campaign</th><th>Status</th><th>Senders</th><th>Leads reached</th><th>Acceptance</th><th>Reply rate</th><th className="n">Meetings</th><th className="n">Won</th></tr></thead>
      <tbody>{data.map((c) => <tr key={c.id}><td data-l="Campaign"><a href={`#campaign-${c.id}`}><b>{c.name}</b></a><small>{c.goal || (c.started_at ? `Started ${day(c.started_at)}` : 'Not started')}</small></td><td data-l="Status"><Tag of={c.status} /></td><td data-l="Senders"><span className="faces">{c.sender_ids.map((s: number) => <span key={s} title={name(s)}><Avatar name={name(s) || '?'} size={28} /></span>)}</span></td><td data-l="Reached"><div className="rate"><b>{num(c.invited)}</b><span className="muted">of {num(c.enrolled)}</span></div></td><td data-l="Acceptance"><Rate a={c.accepted} b={c.invited} color="var(--s2)" /></td><td data-l="Reply rate"><Rate a={c.replied} b={c.accepted} color="var(--s3)" /></td><td className="n" data-l="Meetings">{c.meetings}</td><td className="n" data-l="Won">{c.won}</td></tr>)}</tbody></table></div>
    <p className="muted">Acceptance is a share of invitations. Reply rate is a share of acceptances, because only connections can be messaged.</p></Panel>
  </>
}

const STEP: Record<string, [string, typeof Eye]> = { visit: ['View profile', Eye], like: ['Like a recent post', ThumbsUp], invite: ['Send invitation', UserPlus], message: ['Send message', MessageSquare] }
const STATE: Record<string, string> = { active: 'Next step queued', waiting: 'Invitation pending', replied: 'Replied', completed: 'Finished, no reply', withdrawn: 'Invitation withdrawn', stopped: 'Stopped' }
const toDraft = (c: Any) => ({ name: c.name, goal: c.goal, sender_ids: c.sender_ids as number[], steps: c.steps.map((s: Any) => ({ type: s.type as string, wait_days: s.wait_days as number, variants: s.variants.map((v: Any) => ({ body: v.body as string })) })) })
type Draft = ReturnType<typeof toDraft>

export function CampaignPage({ id, onLead }: { id: number; onLead: (id: number) => void }) {
  const { data: c, error } = useApi(`/campaigns/${id}`)
  const { data: senders } = useApi<Any[]>('/senders')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [ask, setAsk] = useState<'finish' | 'delete' | null>(null)
  const [busy, run] = useBusy()
  if (!c) return <Loading error={error} />
  const d = draft ?? toDraft(c)
  const editable = c.status === 'draft' || c.status === 'paused', shape = c.status === 'draft'
  const edit = (f: (x: Draft) => void) => { const n = structuredClone(d); f(n); setDraft(n) }
  const save = () => run(async () => { await api('PUT', `/campaigns/${id}`, d); setDraft(null); refresh(); toast('Campaign saved.') })
  const status = (s: string, msg: string) => run(async () => { if (draft) { await api('PUT', `/campaigns/${id}`, d); setDraft(null) } try { await api('POST', `/campaigns/${id}/status`, { status: s }); toast(msg) } finally { refresh() } })
  const move = (i: number, by: number) => edit((x) => { const [s] = x.steps.splice(i, 1); x.steps.splice(i + by, 0, s) })
  return <>
    <a className="crumb" href="#campaigns">All campaigns</a>
    <header className="head">
      <div><h1>{c.name}</h1><p className="row"><Tag of={c.status} /><span className="muted">{c.started_at ? `Started ${day(c.started_at)}` : 'Not started'}{c.goal && `. Goal: ${c.goal}`}</span></p></div>
      <div className="row">
        {c.status === 'active' && <button disabled={busy} onClick={() => status('paused', 'Paused. Nothing more will be sent until you resume.')}><Pause size={16} />Pause to edit</button>}
        {editable && <button className="primary" disabled={busy} onClick={() => status('active', 'Campaign is running.')}><Play size={16} />{c.status === 'draft' ? 'Start' : 'Resume'}</button>}
        <button disabled={busy} onClick={() => run(async () => { const r = await api('POST', `/campaigns/${id}/duplicate`); refresh(); go(`campaign-${r.id}`); toast('Copied without its leads.') })}><Copy size={16} />Duplicate</button>
        {(c.status === 'active' || c.status === 'paused') && <button onClick={() => setAsk('finish')}>Finish</button>}
        {c.status === 'draft' && <button className="icon" aria-label="Delete draft" title="Delete draft" onClick={() => setAsk('delete')}><Trash2 size={18} /></button>}
      </div>
    </header>
    {c.status === 'draft' && c.problems.length > 0 && !draft && <ul className="problems">{c.problems.map((p: string) => <li key={p}>{p}</li>)}</ul>}
    {!c.enrolled && c.status === 'draft' && <p className="notice">This campaign has no leads yet. <a href="#leads">Choose them in Leads</a>, then add them to it.</p>}

    {c.invited > 0 && <dl className="strip stats">
      <div><dt>Leads</dt><dd>{num(c.enrolled)}</dd><small>{num(c.live)} still in the sequence</small></div><div><dt>Accepted</dt><dd>{pct(c.accepted, c.invited)}</dd><small>{num(c.accepted)} of {num(c.invited)} invited</small></div>
      <div><dt>Replied</dt><dd>{pct(c.replied, c.accepted)}</dd><small>{num(c.replied)} of {num(c.accepted)} accepted</small></div><div><dt>Meetings</dt><dd>{c.meetings}</dd><small>{c.won} won</small></div></dl>}
    <div className="editor">
      <Panel title="Sequence" note="What each lead gets, in order. It stops by itself when they reply.">
        {c.status === 'paused' && <p className="muted">Leads are part-way through, so steps are fixed. You can change wording and waits. New wording starts with fresh results.</p>}
        <ol className="steps">{d.steps.map((s: Any, i: number) => {
          const [label, Icon] = STEP[s.type]!, was = c.steps[i]
          return <li key={i}>
            <p className="wait">{editable ? <label>{i ? 'Wait' : 'Start after'} <input id={`wait-${i}`} type="number" min={0} max={60} value={s.wait_days} onChange={(e) => edit((x) => { x.steps[i].wait_days = Math.min(60, Math.max(0, Math.round(+e.target.value) || 0)) })} /> days{i > 0 && d.steps[i - 1].type === 'invite' ? ' after they accept' : ''}</label>
              : `${i ? `Wait ${plural(s.wait_days, 'day')}` : s.wait_days ? `Starts after ${plural(s.wait_days, 'day')}` : 'Starts right away'}${i > 0 && d.steps[i - 1].type === 'invite' ? ' after they accept' : ''}`}</p>
            <div className="step">
              <header><span className="chip" style={{ '--c': `var(--${s.type === 'invite' ? 's1' : s.type === 'message' ? 's3' : 'mute'})` } as any}><Icon size={17} /></span><h3>{label}</h3>
                {c.invited > 0 && was && <span className="muted">{num(was.done)} done{was.waiting ? `, ${num(was.waiting)} at this step` : ''}</span>}
                {shape && <span className="tools"><button onClick={() => move(i, -1)} disabled={!i} aria-label={`Move step ${i + 1} up`}>↑</button><button onClick={() => move(i, 1)} disabled={i === d.steps.length - 1} aria-label={`Move step ${i + 1} down`}>↓</button><button aria-label={`Remove step ${i + 1}`} onClick={() => edit((x) => { x.steps.splice(i, 1) })}><Trash2 size={16} /></button></span>}</header>
              {(s.type === 'invite' || s.type === 'message') && <>
                {s.variants.map((v: Any, j: number) => <Variant key={j} id={`body-${i}-${j}`} name={s.variants.length > 1 ? `Version ${'AB'[j]}` : ''} type={s.type} body={v.body} editable={editable} sender={d.sender_ids[0]} result={!draft && was?.variants[j]} verdict={!draft && was?.verdict}
                  onChange={(b) => edit((x) => { x.steps[i].variants[j].body = b })} onRemove={editable && s.variants.length > 1 ? () => edit((x) => { x.steps[i].variants.splice(j, 1) }) : undefined} />)}
                {!draft && was?.variants.length > 1 && <Verdict v={was.verdict} type={s.type} />}
                {editable && s.variants.length < 2 && <button onClick={() => edit((x) => { x.steps[i].variants.push({ body: s.variants[0]?.body ?? '' }) })}><Plus size={16} />{s.variants.length ? 'Test a second version' : 'Write a note'}</button>}
              </>}
            </div>
          </li>
        })}</ol>
        {shape && d.steps.length < 12 && <div className="row">{Object.entries(STEP).map(([t, [l]]) => <button key={t} onClick={() => edit((x) => { x.steps.push({ type: t, wait_days: t === 'message' ? 3 : 1, variants: t === 'invite' || t === 'message' ? [{ body: '' }] : [] }) })}><Plus size={16} />{l}</button>)}</div>}
      </Panel>
      <aside>
        {c.enrolled > 0 && <Enrolled id={id} c={c} onLead={onLead} />}
        <Panel title="Details">
          {editable ? <><Field label="Name"><input id="c-name" maxLength={80} value={d.name} onChange={(e) => edit((x) => { x.name = e.target.value })} /></Field>
            <Field label="Goal"><input id="c-goal" maxLength={200} value={d.goal} onChange={(e) => edit((x) => { x.goal = e.target.value })} /></Field></> : <p>{c.goal || 'No goal written.'}</p>}
          <fieldset disabled={!editable}><legend>Senders</legend>{senders?.map((s) => <label key={s.id} className="check"><input type="checkbox" id={`sender-${s.id}`} checked={d.sender_ids.includes(s.id)} onChange={(e) => edit((x) => { x.sender_ids = e.target.checked ? [...x.sender_ids, s.id] : x.sender_ids.filter((n: number) => n !== s.id) })} />{s.name}<span className="muted">{s.title}</span></label>)}</fieldset>
        </Panel>
      </aside>
    </div>
    {draft && <div className="savebar"><span>Unsaved changes</span><button onClick={() => setDraft(null)}>Discard</button><button className="primary" disabled={busy} onClick={save}>Save</button></div>}
    {ask === 'finish' && <Confirm title="Finish this campaign?" text={`${plural(c.live, 'lead')} still in the sequence will be stopped. Results stay. This can't be undone.`} action="Finish campaign" onClose={() => setAsk(null)} onYes={() => status('completed', 'Campaign finished.')} />}
    {ask === 'delete' && <Confirm title="Delete this draft?" text="The sequence and its list of leads will be removed. The leads themselves stay." action="Delete draft" onClose={() => setAsk(null)} onYes={() => api('DELETE', `/campaigns/${id}`).then(() => { go('campaigns'); refresh() }, fail)} />}
  </>
}

function Verdict({ v, type }: { v: Any; type: string }) {
  const what = type === 'invite' ? 'acceptances' : 'replies'
  return <p className="verdict">{v.kind === 'winner' ? <><b>Version {v.winner} gets more {what}.</b> The chance of a gap this big by luck is {v.p < 0.01 ? 'under 1%' : `${Math.round(v.p * 100)}%`}.</> : v.kind === 'no_difference' ? `No clear winner yet. A gap this size could easily be luck.` : 'Too early to compare. Each version needs 50 sends.'}</p>
}

function Variant({ id, name, type, body, editable, sender, result, verdict, onChange, onRemove }: { id: string; name: string; type: string; body: string; editable: boolean; sender?: number; result?: Any | false; verdict?: Any | false; onChange: (b: string) => void; onRemove?: () => void }) {
  const [p, setP] = useState<Any | null>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    let on = true
    const t = setTimeout(() => api('POST', '/preview', { body, type, sender_id: sender }).then((r) => on && setP(r), () => {}), 250)
    return () => { on = false; clearTimeout(t) }
  }, [body, type, sender])
  const insert = (v: string) => { const a = area.current!, s = a.selectionStart; onChange(body.slice(0, s) + `{{${v}}}` + body.slice(a.selectionEnd)); requestAnimationFrame(() => { a.focus(); a.selectionEnd = a.selectionStart = s + v.length + 4 }) }
  return <div className="variant">
    {(name || result) && <p className="row"><b>{name}</b>{result && result.sent > 0 && <span className="muted">{pct(result.hits, result.sent)} {type === 'invite' ? 'accepted' : 'replied'} ({num(result.hits)} of {num(result.sent)})</span>}{verdict && verdict.kind === 'winner' && name.endsWith(verdict.winner) && <span className="tag go">Winner</span>}{onRemove && <button className="icon" aria-label={`Remove ${name}`} onClick={onRemove}><Trash2 size={16} /></button>}</p>}
    {editable ? <>
      <textarea id={id} ref={area} rows={type === 'invite' ? 3 : 4} aria-label={`${name || 'Text'} of this ${type === 'invite' ? 'invitation' : 'message'}`} value={body} onChange={(e) => onChange(e.target.value)} placeholder={type === 'invite' ? 'Leave empty to invite without a note' : 'Write a message'} />
      <p className="chips">{['firstName', 'company', 'title', 'industry', 'senderName'].map((v) => <button key={v} type="button" onClick={() => insert(v)}>{v}</button>)}{p && type === 'invite' && <span className={p.length > 200 ? 'over' : 'muted'}>{p.length} of 200</span>}</p>
      {p?.issues.map((x: Any) => <p key={x.text} className={x.level}>{x.text}</p>)}
      {p?.lead && body.trim() && <div className="preview"><small>As {p.lead} sees it</small><p>{p.text}</p></div>}
    </> : <blockquote>{body || 'No note'}</blockquote>}
  </div>
}

function Enrolled({ id, c, onLead }: { id: number; c: Any; onLead: (id: number) => void }) {
  const { data } = useApi(`/leads?campaign=${id}&per=6&sort=recent`)
  return <Panel title={plural(c.enrolled, 'lead')}>
    <ul className="states">{c.states.sort((a: Any, b: Any) => b.n - a.n).map((s: Any) => <li key={s.state}><span>{STATE[s.state]}</span><b>{num(s.n)}</b><div className="track"><i style={{ width: `${(s.n / c.enrolled) * 100}%` }} /></div></li>)}</ul>
    <h3>Latest movement</h3>
    <ul className="plain">{data?.rows.map((l: Any) => <li key={l.id}><Person of={`${l.first_name} ${l.last_name}`} size={30} name={<button className="link" onClick={() => onLead(l.id)}>{l.first_name} {l.last_name}</button>} sub={l.company} /><Tag of={l.stage} /></li>)}</ul></Panel>
}
