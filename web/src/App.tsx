import { useEffect, useState, type FormEvent } from 'react'
import { ChartLine, Columns3, FastForward, Inbox as InboxIcon, LayoutDashboard, LogOut, Megaphone, RotateCcw, SendHorizontal, Users } from 'lucide-react'
import { api, DEMO, refresh, time, useApi, type Any } from './api'
import { Confirm, fail, Field, Loading, toast, Toasts, useBusy } from './ui'
import { Overview } from './views/Overview'
import { CampaignPage, Campaigns } from './views/Campaigns'
import { LeadDrawer, Leads } from './views/Leads'
import { Inbox } from './views/Inbox'
import { Pipeline } from './views/Pipeline'
import { Analytics } from './views/Analytics'
import { Senders } from './views/Senders'

const NAV = [
  ['overview', 'Overview', LayoutDashboard], ['campaigns', 'Campaigns', Megaphone], ['leads', 'Leads', Users], ['inbox', 'Inbox', InboxIcon],
  ['pipeline', 'Pipeline', Columns3], ['analytics', 'Analytics', ChartLine], ['senders', 'Senders and rules', SendHorizontal],
] as const
const here = () => location.hash.slice(1) || 'overview'
export const go = (view: string) => { location.hash = view }

export const Mark = () => <svg className="mark" viewBox="0 0 34 26" aria-hidden="true"><rect x="1" y="1" width="32" height="24" rx="2" fill="#fff" /><path d="M1 3 17 15 33 3" fill="none" stroke="#b3263f" strokeWidth="2.4" /><path d="M1 24h6M13 24h6M25 24h6" stroke="#b3263f" strokeWidth="2.6" /><path d="M7 24h6M19 24h6" stroke="#2b6fd0" strokeWidth="2.6" /></svg>

export function App() {
  const [route, setRoute] = useState(here)
  const [out, setOut] = useState(false)
  const [lead, setLead] = useState<number | null>(null)
  const { data: me, error } = useApi('/me')
  useEffect(() => {
    const onHash = () => { setRoute(here()); setLead(null); scrollTo(0, 0) }
    const onOut = () => setOut(true)
    addEventListener('hashchange', onHash); addEventListener('signed-out', onOut)
    return () => { removeEventListener('hashchange', onHash); removeEventListener('signed-out', onOut) }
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
      <a className="brand" href="#overview"><Mark />Foreword</a>
      <div className="links">{NAV.map(([k, label, Icon]) => <a key={k} href={`#${k}`} aria-current={nav === k ? 'page' : undefined}><Icon size={18} /><span>{label}</span>{k === 'inbox' && me.unread > 0 && <b aria-label={`${me.unread} unread`}>{me.unread}</b>}</a>)}</div>
      <footer><p>{me.user.name}<small>{me.user.role === 'admin' ? 'Admin' : 'Sales rep'}</small></p>
        {me.hasLogin && <button className="icon" aria-label="Sign out" title="Sign out" onClick={() => api('POST', '/auth/logout').then(() => setOut(true), fail)}><LogOut size={18} /></button>}</footer>
    </nav>
    <div className="main">
      <ClockBar me={me} />
      <main>
        {view === 'campaigns' ? <Campaigns /> : view === 'campaign' && Number(id) ? <CampaignPage key={id} id={Number(id)} onLead={setLead} />
          : view === 'leads' ? <Leads me={me} onLead={setLead} /> : view === 'inbox' ? <Inbox me={me} first={Number(id) || null} onLead={setLead} />
          : view === 'pipeline' ? <Pipeline onLead={setLead} now={me.clock} /> : view === 'analytics' ? <Analytics />
          : view === 'senders' ? <Senders me={me} /> : <Overview me={me} />}
      </main>
    </div>
    {lead !== null && <LeadDrawer id={lead} me={me} onClose={() => setLead(null)} />}
    <Toasts />
  </div>
}

const EVENT: Record<string, string> = { invite: 'invitations', accept: 'accepted', message: 'messages', reply: 'replies', withdraw: 'withdrawn' }
function ClockBar({ me }: { me: Any }) {
  const [busy, run] = useBusy()
  const [ask, setAsk] = useState(false)
  const advance = (hours: number) => run(async () => {
    const r = await api('POST', '/engine/advance', { hours })
    refresh()
    const parts = Object.entries(EVENT).filter(([k]) => r.counts[k]).map(([k, l]) => `${r.counts[k]} ${l}`)
    toast(parts.length ? `Done: ${parts.join(', ')}.` : 'Nothing was due in that time.')
  })
  if (me.clockMode === 'real') return <div className="clock"><p>Sending is simulated, on the real clock. {time(me.clock)} UTC</p></div>
  return <div className="clock">
    <p><b>{time(me.clock)}</b> UTC, demo clock. People are invented and nothing is really sent.</p>
    <div>
      <button disabled={busy} onClick={() => advance(1)}>Run 1 hour</button>
      <button disabled={busy} onClick={() => advance(24)}><FastForward size={16} />Run 1 day</button>
      {me.canReset && me.user.role === 'admin' && <button className="icon" aria-label="Reset the demo" title="Reset the demo" disabled={busy} onClick={() => setAsk(true)}><RotateCcw size={16} /></button>}
    </div>
    {ask && <Confirm title="Reset the demo?" text="Your campaigns, replies and imported leads in this workspace will be replaced with the original demo data." action="Reset" onClose={() => setAsk(false)} onYes={() => run(async () => { await api('POST', '/engine/reset'); go('overview'); refresh(); toast('The demo is back to its starting point.') })} />}
  </div>
}

function Login({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState(''), [password, setPassword] = useState(''), [error, setError] = useState('')
  const [busy, run] = useBusy()
  const submit = (e: FormEvent) => { e.preventDefault(); run(async () => { try { await api('POST', '/auth/login', { email, password }); onDone() } catch (x) { setError((x as Error).message) } }) }
  return <div className="login"><form onSubmit={submit}>
    <p className="brand"><Mark />Foreword</p>
    <h1>Sign in</h1>
    <Field label="Email"><input id="email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
    <Field label="Password"><input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
    {error && <p className="error" role="alert">{error}</p>}
    <button className="primary" disabled={busy}>Sign in</button>
    {!DEMO && <p className="hint">Accounts for the demo workspace are in the README.</p>}
  </form></div>
}
