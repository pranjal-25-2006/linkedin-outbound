import { useState } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { api, day, INTENT, plural, refresh, time, useApi, type Any } from '../api'
import { Confirm, Dialog, Field, Head, Loading, Panel, Person, Switch, Tag, toast, useBusy } from '../ui'

const HOOKS: Record<string, string> = { accept: 'Invitation accepted', reply: 'First reply', meeting: 'Meeting booked', proposal: 'Proposal sent', won: 'Deal won', lost: 'Deal lost' }
export function Workspace({ me }: { me: Any }) {
  const admin = me.user.role === 'admin'
  const [tab, setTab] = useState<'replies' | 'team' | 'hooks' | 'log'>('replies')
  return <>
    <Head title="Workspace" sub="Shared wording, people and connections.">{admin && <Switch label="Section" value={tab} onChange={setTab} options={[['replies', 'Saved replies'], ['team', 'Team'], ['hooks', 'Webhooks'], ['log', 'Change log']]} />}</Head>
    {tab === 'replies' ? <Replies me={me} /> : tab === 'team' ? <Team me={me} /> : tab === 'hooks' ? <Hooks /> : <Log />}
  </>
}

function Replies({ me }: { me: Any }) {
  const { data, error } = useApi<Any[]>('/replies')
  const [edit, setEdit] = useState<Any | null>(null), [gone, setGone] = useState<Any | null>(null)
  const [busy, run] = useBusy()
  if (!data) return <Loading error={error} />
  return <Panel title="Saved replies" note="They appear in the inbox, filled in for the person you are answering. The ones that match what was said come first." action={<button className="primary" onClick={() => setEdit({ name: '', intent: 'interested', body: '' })}><Plus size={16} />New reply</button>}>
    <ul className="rows">{data.map((r) => <li key={r.id}><div><p className="row"><b>{r.name}</b><Tag of={r.intent} /></p><p className="muted">{r.body}</p></div>
      <div className="row"><button className="icon ghost" aria-label={`Change ${r.name}`} title="Change" onClick={() => setEdit(r)}><Pencil size={16} /></button><button className="icon ghost" aria-label={`Delete ${r.name}`} title="Delete" onClick={() => setGone(r)}><Trash2 size={16} /></button></div></li>)}</ul>
    {!data.length && <p className="empty">No saved replies yet.</p>}
    {edit && <Dialog title={edit.id ? 'Change reply' : 'New reply'} onClose={() => setEdit(null)}><form onSubmit={(e) => { e.preventDefault(); run(async () => { await api(edit.id ? 'PUT' : 'POST', `/replies${edit.id ? `/${edit.id}` : ''}`, { name: edit.name, intent: edit.intent, body: edit.body }); setEdit(null); refresh(); toast('Reply saved.') }) }}>
      <div className="pair"><Field label="Name"><input id="r-name" autoFocus required maxLength={60} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
        <Field label="Best for"><select id="r-intent" value={edit.intent} onChange={(e) => setEdit({ ...edit, intent: e.target.value })}>{me.intents.map((i: string) => <option key={i} value={i}>{INTENT[i]}</option>)}</select></Field></div>
      <Field label="Message"><textarea id="r-body" rows={5} required value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} /></Field>
      <p className="chips">{me.variables.map((v: string) => <button key={v} type="button" onClick={() => setEdit({ ...edit, body: `${edit.body}{{${v}}}` })}>{`{{${v}}}`}</button>)}</p>
      <footer><button type="button" onClick={() => setEdit(null)}>Cancel</button><button className="primary" disabled={busy}>Save reply</button></footer></form></Dialog>}
    {gone && <Confirm title={`Delete "${gone.name}"?`} text="It disappears from the inbox for everyone." action="Delete reply" onClose={() => setGone(null)} onYes={() => run(async () => { await api('DELETE', `/replies/${gone.id}`); refresh() })} />}
  </Panel>
}

function Team({ me }: { me: Any }) {
  const { data, error } = useApi<Any[]>('/team')
  const [add, setAdd] = useState<Any | null>(null), [pass, setPass] = useState<Any | null>(null), [gone, setGone] = useState<Any | null>(null)
  const [busy, run] = useBusy()
  if (!data) return <Loading error={error} />
  return <Panel title="Team" note={me.hasLogin ? 'Admins change limits, scoring, accounts and webhooks. Sales reps do everything else.' : 'This demo has one account and no sign-in. On the full version you add your team here.'} action={me.hasLogin && <button className="primary" onClick={() => setAdd({ name: '', email: '', role: 'rep', password: '' })}><Plus size={16} />Add a person</button>}>
    <ul className="rows">{data.map((u) => <li key={u.id}><Person of={u.name} name={<b>{u.name}{u.id === me.user.id && ' (you)'}</b>} sub={u.email} />
      {me.hasLogin ? <div className="row"><select aria-label={`Role of ${u.name}`} value={u.role} disabled={busy} onChange={(e) => run(async () => { try { await api('PATCH', `/team/${u.id}`, { role: e.target.value }) } finally { refresh() } })}><option value="admin">Admin</option><option value="rep">Sales rep</option></select>
        <button onClick={() => setPass({ ...u, password: '' })}>New password</button>{u.id !== me.user.id && <button className="icon ghost" aria-label={`Remove ${u.name}`} title="Remove" onClick={() => setGone(u)}><Trash2 size={16} /></button>}</div> : <span className="tag">Admin</span>}</li>)}</ul>
    {add && <Dialog title="Add a person" onClose={() => setAdd(null)}><form onSubmit={(e) => { e.preventDefault(); run(async () => { await api('POST', '/team', add); setAdd(null); refresh(); toast(`${add.name} can sign in now.`) }) }}>
      <Field label="Name"><input id="u-name" autoFocus required value={add.name} onChange={(e) => setAdd({ ...add, name: e.target.value })} /></Field>
      <Field label="Email"><input id="u-email" type="email" required value={add.email} onChange={(e) => setAdd({ ...add, email: e.target.value })} /></Field>
      <Field label="Role"><select id="u-role" value={add.role} onChange={(e) => setAdd({ ...add, role: e.target.value })}><option value="rep">Sales rep</option><option value="admin">Admin</option></select></Field>
      <Field label="First password" hint="At least 10 characters. Foreword sends no email, so pass it on yourself."><input id="u-pass" type="text" autoComplete="off" required minLength={10} value={add.password} onChange={(e) => setAdd({ ...add, password: e.target.value })} /></Field>
      <footer><button type="button" onClick={() => setAdd(null)}>Cancel</button><button className="primary" disabled={busy}>Add person</button></footer></form></Dialog>}
    {pass && <Dialog title={`New password for ${pass.name}`} onClose={() => setPass(null)}><form onSubmit={(e) => { e.preventDefault(); run(async () => { await api('PATCH', `/team/${pass.id}`, { password: pass.password }); setPass(null); refresh(); toast('Password changed.') }) }}>
      <Field label="New password" hint="At least 10 characters. Every device signed in to this account is signed out."><input id="p-pass" type="text" autoComplete="off" autoFocus required minLength={10} value={pass.password} onChange={(e) => setPass({ ...pass, password: e.target.value })} /></Field>
      <footer><button type="button" onClick={() => setPass(null)}>Cancel</button><button className="primary" disabled={busy}>Change password</button></footer></form></Dialog>}
    {gone && <Confirm title={`Remove ${gone.name}?`} text="They are signed out at once and can't sign in again. Their replies and notes stay." action="Remove" onClose={() => setGone(null)} onYes={() => run(async () => { await api('DELETE', `/team/${gone.id}`); refresh() })} />}
  </Panel>
}

function Hooks() {
  const { data, error } = useApi('/webhooks')
  const [add, setAdd] = useState<{ name: string; url: string; events: string[] } | null>(null), [gone, setGone] = useState<Any | null>(null)
  const [busy, run] = useBusy()
  if (!data) return <Loading error={error} />
  return <Panel title="Webhooks" note="Foreword calls an address of yours when something happens, so your CRM or automation tool hears about replies and deals without anyone copying them." action={<button className="primary" onClick={() => setAdd({ name: '', url: '', events: ['reply', 'meeting', 'won'] })}><Plus size={16} />Add a webhook</button>}>
    {!data.live && <p className="notice">This demo never talks to the network. You can set a webhook up here, and it sends from the full version.</p>}
    <ul className="rows">{data.hooks.map((h: Any) => <li key={h.id}><div><p className="row"><b>{h.name}</b><span className={`tag ${h.last_error ? 'stop' : h.active ? 'go' : 'wait'}`}>{h.last_error ? 'Failing, will retry' : h.active ? 'On' : 'Off'}</span></p><p className="muted break">{h.url}</p><p className="muted">{h.events.map((e: string) => HOOKS[e]).join(', ')}. {plural(h.sent, 'call')} sent{h.last_at ? `, last tried ${time(h.last_at)}` : ''}.{h.last_error && ` Last answer: ${h.last_error}.`}</p>
        <details><summary>Signing secret</summary><p className="muted break"><code>{h.secret}</code></p><p className="muted">Each call carries <code>x-foreword-signature</code>, an HMAC SHA-256 of the body made with this secret, so you can check it came from here.</p></details></div>
      <div className="row"><button disabled={busy} onClick={() => run(async () => { await api('POST', `/webhooks/${h.id}/test`); toast('The receiver accepted the test.') })}>Send a test</button><button disabled={busy} onClick={() => run(async () => { await api('PATCH', `/webhooks/${h.id}`, { active: !h.active }); refresh() })}>{h.active ? 'Switch off' : 'Switch on'}</button><button className="icon ghost" aria-label={`Delete ${h.name}`} title="Delete" onClick={() => setGone(h)}><Trash2 size={16} /></button></div></li>)}</ul>
    {!data.hooks.length && <p className="empty">No webhooks yet.</p>}
    {add && <Dialog title="Add a webhook" onClose={() => setAdd(null)}><form onSubmit={(e) => { e.preventDefault(); run(async () => { await api('POST', '/webhooks', add); setAdd(null); refresh(); toast('Webhook added. It hears about everything from now on.') }) }}>
      <Field label="Name"><input id="h-name" autoFocus required maxLength={60} placeholder="Our CRM" value={add.name} onChange={(e) => setAdd({ ...add, name: e.target.value })} /></Field>
      <Field label="Address"><input id="h-url" type="url" required placeholder="https://" value={add.url} onChange={(e) => setAdd({ ...add, url: e.target.value })} /></Field>
      <fieldset className="ticks"><legend>Call it when</legend>{Object.entries(HOOKS).map(([k, l]) => <label key={k} className="check"><input type="checkbox" checked={add.events.includes(k)} onChange={(e) => setAdd({ ...add, events: e.target.checked ? [...add.events, k] : add.events.filter((x) => x !== k) })} />{l}</label>)}</fieldset>
      <footer><button type="button" onClick={() => setAdd(null)}>Cancel</button><button className="primary" disabled={busy || !add.events.length}>Add webhook</button></footer></form></Dialog>}
    {gone && <Confirm title={`Delete "${gone.name}"?`} text="Nothing more is sent to that address." action="Delete webhook" onClose={() => setGone(null)} onYes={() => run(async () => { await api('DELETE', `/webhooks/${gone.id}`); refresh() })} />}
  </Panel>
}

function Log() {
  const { data, error } = useApi<Any[]>('/audit')
  if (!data) return <Loading error={error} />
  return <Panel title="Change log" note="The last 100 changes to campaigns, leads, limits and accounts">{data.length ? <ul className="feed">{data.map((a) => <li key={a.id}><Person of={a.user_name} sub={`${a.action.replace('.', ' ')}${a.detail ? `, ${a.detail}` : ''}`} /><time title={time(a.at)}>{day(a.at)}</time></li>)}</ul> : <p className="empty">No changes yet.</p>}</Panel>
}
