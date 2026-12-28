import { useState } from 'react'
import { INTENT, money, num, pct, useApi, type Any } from '../api'
import { Loading } from '../ui'
import { Funnel, WeeklyChart } from '../charts'

const BY = [['campaigns', 'Campaign'], ['senders', 'Sender'], ['industries', 'Industry'], ['seniorities', 'Seniority']] as const
export function Analytics() {
  const [days, setDays] = useState('60'), [campaign, setCampaign] = useState(''), [sender, setSender] = useState('')
  const [by, setBy] = useState<(typeof BY)[number][0]>('campaigns')
  const { data: a, error, stale } = useApi(`/analytics?days=${days}&campaign=${campaign || 0}&sender=${sender || 0}`)
  if (!a) return <Loading error={error} />
  const f = a.funnel, best = Math.max(0.01, ...a[by].map((r: Any) => r.accepted / r.invited)), most = Math.max(1, ...a.intents.map((i: Any) => i.n))
  return <>
    <h1>{f.invited ? `${num(f.invited)} invitations led to ${num(f.meetings)} meeting${f.meetings === 1 ? '' : 's'}` : 'No invitations in this period'}</h1>
    <div className="filters">
      <select id="a-days" aria-label="Period" value={days} onChange={(e) => setDays(e.target.value)}><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="60">Last 60 days</option><option value="90">Last 90 days</option><option value="365">Last 12 months</option></select>
      <select id="a-campaign" aria-label="Campaign" value={campaign} onChange={(e) => setCampaign(e.target.value)}><option value="">Every campaign</option>{a.all_campaigns.map((c: Any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
      <select id="a-sender" aria-label="Sender" value={sender} onChange={(e) => setSender(e.target.value)}><option value="">Every sender</option>{a.all_senders.map((c: Any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
    </div>
    <div className={stale ? 'stale' : ''}>
      <section className="two">
        <div><h2>How far those people got</h2><Funnel data={f} />
          <p className="muted">Counts the same people all the way down, by the date they were invited. Recent invitations can still be accepted for up to 21 days.</p>
          <dl className="stats"><div><dt>Invitations per meeting</dt><dd>{f.meetings ? (f.invited / f.meetings).toFixed(0) : '–'}</dd></div><div><dt>Won so far</dt><dd>{money(f.won_value)}</dd></div></dl></div>
        <div><h2>Activity by week</h2><WeeklyChart weeks={a.weeks} /><p className="muted">The first and last weeks are usually incomplete.</p></div>
      </section>
      <section><header className="head"><h2>What works where</h2><div className="switch" role="group" aria-label="Break down by">{BY.map(([k, l]) => <button key={k} aria-pressed={by === k} onClick={() => setBy(k)}>{l}</button>)}</div></header>
        <div className="scroll"><table className="stack"><thead><tr><th>{BY.find(([k]) => k === by)![1]}</th><th className="n">Invited</th><th>Accepted</th><th className="n">Replied</th><th className="n">Meetings</th><th className="n">Won</th><th className="n">Value won</th></tr></thead>
          <tbody>{a[by].map((r: Any) => <tr key={r.name}><td data-l="Name"><b>{r.name}</b>{r.invited < 50 && <><br /><span className="muted">Small sample</span></>}</td><td className="n" data-l="Invited">{num(r.invited)}</td><td data-l="Accepted" className="barcell"><span>{pct(r.accepted, r.invited)}</span><div className="track"><i style={{ width: `${(r.accepted / r.invited / best) * 100}%` }} /></div></td><td className="n" data-l="Replied">{pct(r.replied, r.accepted)}</td><td className="n" data-l="Meetings">{r.meetings}</td><td className="n" data-l="Won">{r.won}</td><td className="n" data-l="Value won">{money(r.won_value)}</td></tr>)}</tbody></table></div>
        {!a[by].length && <p className="empty">Nothing was sent in this period.</p>}</section>
      <section><h2>What the first reply said</h2>{a.intents.length ? <ul className="states wide">{a.intents.map((i: Any) => <li key={i.intent}><span>{INTENT[i.intent]}</span><b>{num(i.n)}</b><div className="track"><i style={{ width: `${(i.n / most) * 100}%` }} /></div></li>)}</ul> : <p className="empty">No replies in this period.</p>}</section>
    </div>
  </>
}
