import { useState } from 'react'
import { api, plural, refresh, useApi, type Any } from '../api'
import { Field, Loading, toast, useBusy } from '../ui'
import { Meter } from '../charts'

export function Senders({ me }: { me: Any }) {
  const { data, error } = useApi<Any[]>('/senders')
  const admin = me.user.role === 'admin'
  if (!data) return <Loading error={error} />
  return <>
    <h1>Senders and rules</h1>
    <p className="lede">Limits belong to the person, not the campaign. However many campaigns share a sender, the total stays under these numbers, spread across the working day.{!admin && ' Only an admin can change them.'}</p>
    <div className="cards">{data.map((s) => <Sender key={`${s.id}-${s.status}-${s.daily_invites}-${s.weekly_invites}-${s.daily_messages}-${s.hour_start}-${s.hour_end}`} s={s} admin={admin} />)}</div>
    <Scoring me={me} admin={admin} />
    {admin && <Audit />}
  </>
}
const FIELDS = [['daily_invites', 'Invitations a day', 40], ['weekly_invites', 'Invitations in 7 days', 200], ['daily_messages', 'Messages a day', 150], ['hour_start', 'Starts, hour (UTC)', 23], ['hour_end', 'Ends, hour (UTC)', 24]] as const
function Sender({ s, admin }: { s: Any; admin: boolean }) {
  const [d, setD] = useState<Record<string, string>>({})
  const [busy, run] = useBusy()
  const save = (b: Any, msg: string) => run(async () => { await api('PATCH', `/senders/${s.id}`, b); setD({}); refresh(); toast(msg) })
  return <form className="card" onSubmit={(e) => { e.preventDefault(); save(Object.fromEntries(Object.entries(d).map(([k, v]) => [k, Number(v)])), `${s.name}'s limits saved.`) }}>
    <header><div><h2>{s.name}</h2><p className="muted">{s.title}. {s.status === 'paused' ? 'Paused' : s.working ? 'Sending now' : 'Outside working hours'}</p></div>{admin && <button type="button" disabled={busy} onClick={() => save({ status: s.status === 'active' ? 'paused' : 'active' }, s.status === 'active' ? `${s.name} is paused.` : `${s.name} is sending again.`)}>{s.status === 'active' ? 'Pause' : 'Resume'}</button>}</header>
    <Meter label="Invitations today" used={s.invitesToday} of={s.dailyLimit} /><Meter label="Invitations, last 7 days" used={s.invitesWeek} of={s.weekly_invites} /><Meter label="Messages today" used={s.messagesToday} of={s.daily_messages} />
    <p className="muted">{plural(s.queued, 'lead')} queued, {plural(s.pending, 'invitation')} waiting for an answer.{s.dailyLimit < s.daily_invites && ` New account: held to ${s.dailyLimit} a day while it warms up.`}</p>
    <fieldset disabled={!admin} className="grid">{FIELDS.map(([k, l, max]) => <Field key={k} label={l}><input id={`s${s.id}-${k}`} type="number" min={k === 'hour_end' ? 1 : 0} max={max} required value={d[k] ?? s[k]} onChange={(e) => setD({ ...d, [k]: e.target.value })} /></Field>)}</fieldset>
    {Object.keys(d).length > 0 && <p className="row"><button className="primary" disabled={busy}>Save limits</button><button type="button" onClick={() => setD({})}>Discard</button></p>}
  </form>
}
const RULE: Record<string, string> = { seniority: 'Seniority', industry: 'Industry', size: 'Company size', role: 'Role words in title' }
function Scoring({ me, admin }: { me: Any; admin: boolean }) {
  const { data } = useApi('/scoring')
  const [edit, setEdit] = useState<Any | null>(null)
  const [busy, run] = useBusy()
  if (!data) return null
  const r = edit ?? data, set = (f: (x: Any) => void) => { const n = structuredClone(r); f(n); setEdit(n) }
  const total = Object.values(r.weights as Record<string, number>).reduce((a, b) => a + b, 0)
  return <section><h2>Who counts as a good fit</h2><p>Every lead gets a score out of 100 from these four rules. Better fits are invited first.</p>
    <form onSubmit={(e) => { e.preventDefault(); run(async () => { await api('PUT', '/scoring', { ...r, roleWords: r.roleWords.map((w: string) => w.trim()).filter(Boolean) }); setEdit(null); refresh(); toast('Every lead has a new score.') }) }}><fieldset disabled={!admin} className="rules">
      <div>{Object.keys(RULE).map((k) => <Field key={k} label={`${RULE[k]}: ${total ? Math.round((r.weights[k] / total) * 100) : 0}% of the score`}><input id={`w-${k}`} type="range" min={0} max={100} step={5} value={r.weights[k]} onChange={(e) => set((x) => { x.weights[k] = +e.target.value })} /></Field>)}</div>
      <div><fieldset><legend>Target industries</legend>{me.industries.map((i: string) => <label key={i} className="check"><input type="checkbox" checked={r.industries.includes(i)} onChange={(e) => set((x) => { x.industries = e.target.checked ? [...x.industries, i] : x.industries.filter((y: string) => y !== i) })} />{i}</label>)}</fieldset>
        <div className="pair"><Field label="Smallest company"><input id="w-min" type="number" min={0} value={r.sizeMin} onChange={(e) => set((x) => { x.sizeMin = Math.round(+e.target.value) })} /></Field><Field label="Largest company"><input id="w-max" type="number" min={1} value={r.sizeMax} onChange={(e) => set((x) => { x.sizeMax = Math.round(+e.target.value) })} /></Field></div>
        <Field label="Role words, separated by commas"><input id="w-role" value={r.roleWords.join(edit ? ',' : ', ')} onChange={(e) => set((x) => { x.roleWords = e.target.value.split(',') })} /></Field></div>
    </fieldset>{edit && <p className="row"><button className="primary" disabled={busy}>Save and rescore</button><button type="button" onClick={() => setEdit(null)}>Discard</button></p>}</form></section>
}
function Audit() {
  const { data } = useApi<Any[]>('/audit')
  return <section><details><summary>Change log</summary>{data?.length ? <ul className="plain">{data.map((a) => <li key={a.id}><span>{a.user}: {a.action.replace('.', ' ')} <span className="muted">{a.detail}</span></span></li>)}</ul> : <p className="empty">No changes yet.</p>}</details></section>
}
