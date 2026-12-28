import { useDeferredValue, useEffect, useState, type FormEvent, type KeyboardEvent } from 'react'
import { ChartLine, Columns3, FastForward, Inbox as InboxIcon, LayoutDashboard, LogOut, Megaphone, RotateCcw, Search, SendHorizontal, SlidersHorizontal, Users } from 'lucide-react'
import { api, DEMO, refresh, time, useApi, type Any } from './api'
import { Avatar, Confirm, Dialog, fail, Field, Loading, Tag, toast, Toasts, useBusy } from './ui'
import { Dusk, Mark } from './art'
import { Overview } from './views/Overview'
import { CampaignPage, Campaigns } from './views/Campaigns'
import { LeadDrawer, Leads } from './views/Leads'
import { Inbox } from './views/Inbox'
import { Pipeline } from './views/Pipeline'
import { Analytics } from './views/Analytics'
import { Senders } from './views/Senders'
import { Workspace } from './views/Workspace'

const NAV = [
  ['overview', 'Dashboard', LayoutDashboard], ['campaigns', 'Campaigns', Megaphone], ['inbox', 'Inbox', InboxIcon], ['leads', 'Leads', Users],
  ['pipeline', 'Pipeline', Columns3], ['analytics', 'Analytics', ChartLine], ['senders', 'Senders and rules', SendHorizontal], ['workspace', 'Workspace', SlidersHorizontal],
] as const
const here = () => location.hash.slice(1) || 'overview'
export const go = (view: string) => { location.hash = view }

export function App() {
  const [route, setRoute] = useState(here)
  const [out, setOut] = useState(false)
  const [lead, setLead] = useState<number | null>(null)
  const [find, setFind] = useState(false)
  const { data: me, error } = useApi('/me')
  useEffect(() => {
    const onHash = () => { setRoute(here()); setLead(null); scrollTo(0, 0) }
    const onOut = () => setOut(true)
    const onKey = (e: globalThis.KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (!document.querySelector('dialog')) setFind(true) } }
    addEventListener('hashchange', onHash); addEventListener('signed-out', onOut); addEventListener('keydown', onKey)
    return () => { removeEventListener('hashchange', onHash); removeEventListener('signed-out', onOut); removeEventListener('keydown', onKey) }
  }, [])
  useEffect(() => { document.querySelector('.links [aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'center' }) }, [route, !me])
  // A live server sends and receives on its own, so look again every half minute.
  useEffect(() => { if (me?.clockMode !== 'real' || out) return; const t = setInterval(refresh, 30_000); return () => clearInterval(t) }, [me?.clockMode, out])

  if (out) return <><Login onDone={() => { setOut(false); refresh() }} /><Toasts /></>
  if (!me) return <Loading error={error} />
  const [view, id] = route.split('-')
  const nav = view === 'campaign' ? 'campaigns' : view
  return <div className="app">
    <nav aria-label="Main">
      <Dusk />
      <a className="brand" href="#overview"><Mark />Foreword</a>
      <div className="links">{NAV.map(([k, label, Icon]) => <a key={k} href={`#${k}`} aria-current={nav === k ? 'page' : undefined}><Icon size={18} /><span>{label}</span>{k === 'inbox' && me.unread > 0 && <b aria-label={`${me.unread} unread`}>{me.unread}</b>}</a>)}</div>
    </nav>
    <div className="main">
      <div className="top">
        <button className="find" onClick={() => setFind(true)}><Search size={16} /><span>Find a lead, company or campaign</span><kbd>Ctrl K</kbd></button>
        <Clock me={me} />
        <div className="who"><Avatar name={me.user.name} size={34} /><p><b>{me.user.name}</b><small>{me.user.role === 'admin' ? 'Admin' : 'Sales rep'}</small></p>
          {me.hasLogin && <button className="icon ghost" aria-label="Sign out" title="Sign out" onClick={() => api('POST', '/auth/logout').then(() => setOut(true), fail)}><LogOut size={17} /></button>}</div>
      </div>
      <main key={view}>
        {view === 'campaigns' ? <Campaigns /> : view === 'campaign' && Number(id) ? <CampaignPage key={id} id={Number(id)} onLead={setLead} />
          : view === 'leads' ? <Leads me={me} onLead={setLead} /> : view === 'inbox' ? <Inbox me={me} first={Number(id) || null} onLead={setLead} />
          : view === 'pipeline' ? <Pipeline onLead={setLead} now={me.clock} /> : view === 'analytics' ? <Analytics />
          : view === 'senders' ? <Senders me={me} /> : view === 'workspace' ? <Workspace me={me} /> : <Overview me={me} onLead={setLead} />}
      </main>
    </div>
    {lead !== null && <LeadDrawer key={lead} id={lead} me={me} onClose={() => setLead(null)} />}
    {find && <Find onClose={() => setFind(false)} onLead={setLead} />}
    <Toasts />
  </div>
}

function Find({ onClose, onLead }: { onClose: () => void; onLead: (id: number) => void }) {
  const [q, setQ] = useState(''), [i, setI] = useState(0)
  const late = useDeferredValue(q.trim())
  const { data: people } = useApi(late ? `/leads?per=6&q=${encodeURIComponent(late)}` : null)
  const { data: campaigns } = useApi<Any[]>('/campaigns')
  const has = (s: string) => s.toLowerCase().includes(late.toLowerCase())
  const items = [
    ...(late ? people?.rows ?? [] : []).map((l: Any) => ({ key: `l${l.id}`, icon: <Avatar name={`${l.first_name} ${l.last_name}`} size={30} />, text: `${l.first_name} ${l.last_name}`, sub: `${l.title}, ${l.company}`, end: <Tag of={l.stage} />, run: () => onLead(l.id) })),
    ...(campaigns ?? []).filter((c) => has(c.name)).slice(0, late ? 4 : 3).map((c) => ({ key: `c${c.id}`, icon: <Megaphone size={17} />, text: c.name, sub: 'Campaign', end: <Tag of={c.status} />, run: () => go(`campaign-${c.id}`) })),
    ...NAV.filter(([, l]) => has(l)).map(([k, l, Icon]) => ({ key: k, icon: <Icon size={17} />, text: l, sub: 'Go to', end: null, run: () => go(k) })),
  ]
  const at = Math.min(i, items.length - 1), pick = (x?: (typeof items)[number]) => { if (x) { onClose(); x.run() } }
  const keys = (e: KeyboardEvent) => { const d = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0; if (d && items.length) { e.preventDefault(); setI((at + d + items.length) % items.length) } if (e.key === 'Enter') { e.preventDefault(); pick(items[at]) } }
  return <Dialog title="Find" onClose={onClose}>
    <label className="search big"><Search size={18} /><input id="find" type="search" autoFocus aria-label="Find a lead, company or campaign" placeholder="Name, company, title or campaign" value={q} onChange={(e) => { setQ(e.target.value); setI(0) }} onKeyDown={keys} /></label>
    <ul className="found">{items.map((x, n) => <li key={x.key}><button aria-current={n === at} onMouseMove={() => setI(n)} onClick={() => pick(x)}><span className="lead">{x.icon}</span><span><b>{x.text}</b><small>{x.sub}</small></span>{x.end}</button></li>)}{!items.length && <li className="empty">Nothing matches.</li>}</ul>
  </Dialog>
}

const EVENT: Record<string, string> = { invite: 'invitations', accept: 'accepted', message: 'messages', reply: 'replies', withdraw: 'withdrawn' }
function Clock({ me }: { me: Any }) {
  const [busy, run] = useBusy()
  const [ask, setAsk] = useState(false)
  const advance = (hours: number) => run(async () => {
    const r = await api('POST', '/engine/advance', { hours })
    refresh()
    const parts = Object.entries(EVENT).filter(([k]) => r.counts[k]).map(([k, l]) => `${r.counts[k]} ${l}`)
    toast(parts.length ? `Done: ${parts.join(', ')}.` : 'Nothing was due in that time.')
  })
  if (me.clockMode === 'real') return <div className="clock"><p><b>{time(me.clock)}</b><small>UTC. Sending is simulated.</small></p></div>
  return <div className="clock" title="People are invented and nothing is really sent. Move the clock to see the system work.">
    <p><b>{time(me.clock)}</b><small>Demo clock<span>, nothing is really sent</span></small></p>
    <button disabled={busy} onClick={() => advance(1)}>Run 1 hour</button>
    <button disabled={busy} onClick={() => advance(24)}><FastForward size={15} />Run 1 day</button>
    {me.canReset && me.user.role === 'admin' && <button className="icon ghost" aria-label="Reset the demo" title="Reset the demo" disabled={busy} onClick={() => setAsk(true)}><RotateCcw size={16} /></button>}
    {ask && <Confirm title="Reset the demo?" text="Your campaigns, replies and imported leads in this workspace will be replaced with the original demo data." action="Reset" onClose={() => setAsk(false)} onYes={() => run(async () => { await api('POST', '/engine/reset'); go('overview'); refresh(); toast('The demo is back to its starting point.') })} />}
  </div>
}

const ROLES = [['admin', 'Priya Venn', 'Admin. Runs campaigns, limits and scoring'], ['rep', 'Marcus Hale', 'Sales rep. Works leads and replies']] as const
function Login({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState(''), [password, setPassword] = useState(''), [error, setError] = useState('')
  const [busy, run] = useBusy()
  const { data: health, error: down } = useApi('/health')
  const enter = (path: string, b: unknown) => run(async () => { try { await api('POST', path, b); onDone() } catch (x) { setError((x as Error).message) } })
  const submit = (e: FormEvent) => { e.preventDefault(); enter('/auth/login', { email, password }) }
  return <div className="login"><Dusk wide /><div className="pitch"><p className="brand"><Mark />Foreword</p><p>LinkedIn outreach your team can see: who was invited, who answered, and what it earned.</p></div>
    {!health && !down ? null : health?.open_demo ? <section className="enter">
      <h1>Come in and try it</h1>
      <p>Choose who you want to be. No password needed.</p>
      {ROLES.map(([role, name, what]) => <button key={role} disabled={busy} onClick={() => enter('/auth/demo', { role })}><Avatar name={name} size={42} /><span><b>{name}</b><small>{what}</small></span></button>)}
      {error && <p className="error" role="alert">{error}</p>}
      <p className="hint">{busy ? 'Opening the workspace…' : 'Everyone in it is invented and nothing is sent to LinkedIn. All visitors share this demo and it starts over each day, so don’t add real names.'}</p>
    </section> : <form onSubmit={submit}>
      <h1>Sign in</h1>
      <Field label="Email"><input id="email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
      <Field label="Password"><input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" disabled={busy}>Sign in</button>
      {!DEMO && <p className="hint">Accounts for the demo workspace are in the README.</p>}
    </form>}</div>
}
