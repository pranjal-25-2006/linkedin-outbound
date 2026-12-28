import { useState } from 'react'
import { day, INTENT, money, num, pct, useApi, type Any } from '../api'
import { Head, Loading, Panel, Person, Switch } from '../ui'
import { AreaChart, FLOW, Funnel, Heat } from '../charts'
import { MOOD, Rate } from './Overview'

const BY = [['campaigns', 'Campaign'], ['senders', 'Sender'], ['industries', 'Industry'], ['seniorities', 'Seniority']] as const
export function Analytics() {
  const [days, setDays] = useState('60'), [campaign, setCampaign] = useState(''), [sender, setSender] = useState('')
  const [by, setBy] = useState<(typeof BY)[number][0]>('campaigns')
  const { data: a, error, stale } = useApi(`/analytics?days=${days}&campaign=${campaign || 0}&sender=${sender || 0}`)
  if (!a) return <Loading error={error} />
  const f = a.funnel, most = Math.max(1, ...a.intents.map((i: Any) => i.n))
  return <>
    <Head title="Analytics" sub={f.invited ? `${num(f.invited)} invitations led to ${num(f.meetings)} meeting${f.meetings === 1 ? '' : 's'} and ${money(f.won_value)} won.` : 'No invitations in this period.'}>
      <select id="a-days" aria-label="Period" value={days} onChange={(e) => setDays(e.target.value)}><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="60">Last 60 days</option><option value="90">Last 90 days</option><option value="365">Last 12 months</option></select>
      <select id="a-campaign" aria-label="Campaign" value={campaign} onChange={(e) => setCampaign(e.target.value)}><option value="">Every campaign</option>{a.all_campaigns.map((c: Any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
      <select id="a-sender" aria-label="Sender" value={sender} onChange={(e) => setSender(e.target.value)}><option value="">Every sender</option>{a.all_senders.map((c: Any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
    </Head>
    <div className={`board-grid ${stale ? 'stale' : ''}`}>
      <dl className="strip">
        <div><dt>Acceptance rate</dt><dd>{pct(f.accepted, f.invited, 1)}</dd><small>{num(f.accepted)} of {num(f.invited)} invited</small></div>
        <div><dt>Reply rate</dt><dd>{pct(f.replied, f.accepted, 1)}</dd><small>{num(f.replied)} of {num(f.accepted)} accepted</small></div>
        <div><dt>Meeting rate</dt><dd>{pct(f.meetings, f.replied, 1)}</dd><small>{num(f.meetings)} of {num(f.replied)} replied</small></div>
        <div><dt>Invitations per meeting</dt><dd>{f.meetings ? (f.invited / f.meetings).toFixed(0) : '–'}</dd><small>{num(f.meetings)} meetings so far</small></div>
        <div><dt>Won per 100 invitations</dt><dd>{f.invited ? money(Math.round((f.won_value / f.invited) * 100)) : '–'}</dd><small>{money(f.won_value)} from {f.won} deals</small></div>
      </dl>
      <Panel className="w12" title="How far those people got" note="Counts the same people all the way across, by the date they were invited. Recent invitations can still be accepted for up to 21 days."><Funnel data={f} /></Panel>
      <Panel className="w7" title="Activity by week" note="The first and last weeks are usually incomplete"><AreaChart rows={a.weeks} series={FLOW} at="week" name="Invitations, acceptances, replies and meetings by week" title={(t) => `Week of ${day(t)}`} height={260} /></Panel>
      <Panel className="w5" title="What the first reply said">{a.intents.length ? <ul className="states">{a.intents.map((i: Any) => <li key={i.intent}><span>{INTENT[i.intent]}</span><b>{num(i.n)}</b><div className="track"><i style={{ width: `${(i.n / most) * 100}%`, background: MOOD.find((m) => m.of.includes(i.intent))!.color }} /></div></li>)}</ul> : <p className="empty">No replies in this period.</p>}
        <ul className="legend plainkey">{MOOD.map((m) => <li key={m.name}><i style={{ background: m.color }} />{m.name}</li>)}</ul></Panel>
      <Panel className="w12" title="What works where" action={<Switch label="Break down by" value={by} options={BY} onChange={setBy} />}>
        <div className="scroll"><table className="stack"><thead><tr><th>{BY.find(([k]) => k === by)![1]}</th><th className="n">Invited</th><th>Acceptance</th><th>Reply rate</th><th className="n">Meetings</th><th className="n">Won</th><th className="n">Value won</th></tr></thead>
          <tbody>{a[by].map((r: Any) => <tr key={r.name}><td data-l="Name">{by === 'senders' ? <Person of={r.name} size={30} /> : <b>{r.name}</b>}{r.invited < 50 && <small>Small sample</small>}</td><td className="n" data-l="Invited">{num(r.invited)}</td><td data-l="Acceptance"><Rate a={r.accepted} b={r.invited} color="var(--s2)" /></td><td data-l="Reply rate"><Rate a={r.replied} b={r.accepted} color="var(--s3)" /></td><td className="n" data-l="Meetings">{r.meetings}</td><td className="n" data-l="Won">{r.won}</td><td className="n" data-l="Value won"><b>{money(r.won_value)}</b></td></tr>)}</tbody></table></div>
        {!a[by].length && <p className="empty">Nothing was sent in this period.</p>}</Panel>
      {a.matrix.length > 0 && <Panel className="w12" title="Who accepts" note="Share of invitations accepted, by industry and seniority. Groups under 10 invitations are too small to judge."><Heat cells={a.matrix} /></Panel>}
    </div>
  </>
}
