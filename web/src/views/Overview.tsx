import { useState } from 'react'
import { ArrowDownRight, ArrowRight, ArrowUpRight, CalendarCheck, CircleDollarSign, Flame, Handshake, MessageSquareReply, Send } from 'lucide-react'
import { ago, day, INTENT, money, num, pct, plural, STAGE, STATUS, time, useApi, type Any } from '../api'
import { Avatar, Head, Loading, Panel, Person, Switch } from '../ui'
import { AreaChart, Donut, FLOW, Funnel, Ring, Spark } from '../charts'

const DAY = 86_400_000
const PERIODS = [['7', '7 days'], ['30', '30 days'], ['60', '60 days'], ['90', '90 days']] as const
const TILES = [
  ['invite', 'Invitations sent', Send, 's1'], ['accept', 'Accepted', Handshake, 's2'], ['reply', 'Replies', MessageSquareReply, 's3'], ['warm', 'Warm replies', Flame, 's3'], ['meeting', 'Meetings booked', CalendarCheck, 's4'],
] as const
/** Warm wants an answer, later is a "not now", closed is a no. */
export const MOOD = [
  { name: 'Warm', of: ['interested', 'question', 'referral'], color: 'var(--s2)' },
  { name: 'Later', of: ['not_now', 'out_of_office'], color: 'var(--s3)' },
  { name: 'Closed', of: ['not_interested', 'opt_out'], color: 'var(--s4)' },
]
const DID: Record<string, string> = { reply: 'replied', meeting: 'has a meeting booked', proposal: 'was sent a proposal', won: 'became a customer' }

export function Overview({ me, onLead }: { me: Any; onLead: (id: number) => void }) {
  const [days, setDays] = useState<(typeof PERIODS)[number][0]>('30'), [campaign, setCampaign] = useState(''), [sender, setSender] = useState('')
  const [smooth, setSmooth] = useState<'avg' | 'day'>('avg')
  const { data: d, error, stale } = useApi(`/overview?days=${days}&campaign=${campaign || 0}&sender=${sender || 0}`)
  if (!d) return <Loading error={error} />
  const n = d.period as number, all = d.days as Any[], now = all.slice(-n), before = all.slice(-2 * n, -n)
  const sum = (rows: Any[], k: string) => rows.reduce((a, r) => a + r[k], 0)
  const comparable = before[0]!.day >= d.first_event - DAY
  const rows = smooth === 'day' ? now : now.map((r, i) => ({ day: r.day, ...Object.fromEntries(FLOW.map(({ key }) => [key, sum(all.slice(all.length - n + i - 6, all.length - n + i + 1), key) / 7])) }))
  const live = d.campaigns.filter((c: Any) => c.started_at), stage = (s: string) => d.stages.find((x: Any) => x.stage === s) ?? { n: 0, value: 0 }
  const said = (of: string[]) => d.intents.filter((i: Any) => of.includes(i.intent)).reduce((a: number, i: Any) => a + i.n, 0)
  const most = Math.max(1, ...['meeting', 'proposal', 'won'].map((s) => stage(s).value))
  return <>
    <Head title="Dashboard" sub={`${day(now[0]!.day)} to ${day(now.at(-1)!.day)}. ${d.waiting_total ? `${plural(d.waiting_total, 'person is', 'people are')} waiting for an answer.` : 'Every warm reply is answered.'}`}>
      <Switch label="Period" value={days} options={PERIODS} onChange={setDays} />
      <select id="d-campaign" aria-label="Campaign" value={campaign} onChange={(e) => setCampaign(e.target.value)}><option value="">Every campaign</option>{d.campaigns.filter((c: Any) => c.started_at).map((c: Any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
      <select id="d-sender" aria-label="Sender" value={sender} onChange={(e) => setSender(e.target.value)}><option value="">Every sender</option>{d.senders.map((s: Any) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
    </Head>
    <div className={`board-grid ${stale ? 'stale' : ''}`}>
      <div className="tiles">
        {TILES.map(([k, label, Icon, c]) => { const v = sum(now, k); return <div className="tile" key={k}>
          <p><span className="chip" style={{ '--c': `var(--${c})` } as any}><Icon size={17} /></span>{label}</p>
          <strong>{num(v)}</strong>
          <div>{comparable ? <Delta now={v} was={sum(before, k)} /> : <small>{k === 'invite' ? `${(v / n).toFixed(1)} a day` : pct(v, sum(now, 'invite'))}</small>}<Spark values={weekly(now, k)} color={`var(--${c})`} /></div>
        </div> })}
        <a className="tile" href="#pipeline"><p><span className="chip" style={{ '--c': 'var(--s1)' } as any}><CircleDollarSign size={17} /></span>Open pipeline</p>
          <strong>{money(d.open_value)}</strong><div><small>{plural(d.open_deals, 'deal')} in play</small><ArrowRight size={17} /></div></a>
      </div>

      <Panel className="w8" title="Outreach activity" note={smooth === 'avg' ? 'Per day, averaged over the 7 days before each point' : 'Each day on its own'} action={<Switch label="Show" value={smooth} options={[['avg', 'Average'], ['day', 'Daily']]} onChange={setSmooth} />}>
        <AreaChart rows={rows} series={FLOW} at="day" name="Invitations, acceptances, replies and meetings by day" digits={1} title={(t) => day(t)} />
      </Panel>
      <Panel className="w4" title="Waiting for an answer" action={<span className="count">{d.waiting_total}</span>}>
        {d.waiting.length ? <ul className="queue">{d.waiting.map((w: Any) => <li key={w.lead_id}><a href={`#inbox-${w.lead_id}`}><Avatar name={`${w.first_name} ${w.last_name}`} /><div><p><b>{w.first_name} {w.last_name}</b><small>{ago(w.last_at, me.clock)}</small></p><p className="clip">{w.last}</p></div></a></li>)}</ul> : <p className="empty">Nobody is waiting on you. Run the clock forward to see new replies come in.</p>}
        <a className="button wide" href="#inbox">Open the inbox</a>
      </Panel>

      <Panel className="w8" title="From invitation to customer" note="The same people all the way across, by the day they were invited. The newest can still accept or answer.">
        <Funnel data={d.funnel} />
      </Panel>
      <Panel className="w4" title="What first replies said">
        {d.intents.length ? <div className="mood"><Donut label="replies" total={said(Object.keys(INTENT))} parts={MOOD.map((m) => ({ name: m.name, n: said(m.of), color: m.color }))} />
          <ul>{MOOD.map((m) => <li key={m.name}><p><i style={{ background: m.color }} /><b>{m.name}</b><b>{pct(said(m.of), said(Object.keys(INTENT)))}</b></p><small>{m.of.filter((i) => said([i])).map((i) => `${INTENT[i]} ${said([i])}`).join(', ')}</small></li>)}</ul></div> : <p className="empty">No replies from this group yet.</p>}
      </Panel>

      <Panel className="w8" title="Campaign performance" action={<a href="#campaigns">All campaigns</a>}>
        {live.length ? <div className="scroll"><table className="stack"><thead><tr><th>Campaign</th><th>Accepted, 12 weeks</th><th className="n">Invited</th><th>Acceptance</th><th>Reply rate</th><th className="n">Meetings</th></tr></thead>
          <tbody>{live.map((c: Any) => <tr key={c.id}><td data-l="Campaign"><a href={`#campaign-${c.id}`}><b>{c.name}</b></a><small>{c.status === 'active' ? `${num(c.live)} in the sequence` : STATUS[c.status]}</small></td><td data-l="Trend"><Spark values={d.trend[c.id] ?? [0, 0]} color="var(--s2)" width={96} /></td><td className="n" data-l="Invited">{num(c.invited)}</td><td data-l="Acceptance"><Rate a={c.accepted} b={c.invited} color="var(--s2)" /></td><td data-l="Reply rate"><Rate a={c.replied} b={c.accepted} color="var(--s3)" /></td><td className="n" data-l="Meetings"><b>{c.meetings}</b></td></tr>)}</tbody></table></div> : <p className="empty">No campaign has started yet. <a href="#campaigns">Start one</a>.</p>}
      </Panel>
      <Panel className="w4" title="Sending today" note="Invitations against each person's limit" action={<a href="#senders">Limits</a>}>
        <ul className="people">{d.senders.map((s: Any) => <li key={s.id}><Ring used={s.invitesToday} of={s.dailyLimit}><Avatar name={s.name} size={38} /></Ring><div><b>{s.name}</b><small><i className={`dot ${s.working ? 'on' : ''}`} />{s.status === 'paused' ? 'Paused' : s.working ? 'Sending now' : 'Outside hours'}</small></div><p><b>{s.invitesToday}</b> of {s.dailyLimit}<small>{s.invitesWeek} of {s.weekly_invites} this week</small></p></li>)}</ul>
      </Panel>

      <Panel className="w6" title="Money in the pipeline" note="Every deal, whatever the filters above" action={<a href="#pipeline">Open pipeline</a>}>
        <ul className="money">{['meeting', 'proposal', 'won'].map((s) => <li key={s}><p><span>{STAGE[s]}<small>{plural(stage(s).n, 'deal')}</small></span><b>{money(stage(s).value)}</b></p><div className="track"><i style={{ width: `${(stage(s).value / most) * 100}%`, background: s === 'won' ? 'var(--s2)' : undefined }} /></div></li>)}</ul>
        {d.unassigned > 0 && <p className="nudge"><span><b>{plural(d.unassigned, 'lead')}</b> not in any campaign yet</span><a href="#leads">Choose leads</a></p>}
      </Panel>
      <Panel className="w6" title="Latest replies and deals" note="The whole team, newest first">
        <ul className="feed">{d.recent.map((e: Any) => <li key={e.id}><Person of={`${e.first_name} ${e.last_name}`} name={<><button className="link" onClick={() => onLead(e.lead_id)}>{e.first_name} {e.last_name}</button> {DID[e.type]}</>} sub={`${e.company}${e.sender ? `, with ${e.sender}` : ''}`} /><time title={time(e.at)}>{ago(e.at, me.clock)}</time></li>)}</ul>
      </Panel>
    </div>
  </>
}

/** Weekends are empty, so a sparkline of raw days would only show the weekend. */
const weekly = (rows: Any[], k: string) => { const size = rows.length <= 7 ? 1 : 5, out: number[] = []; for (let i = rows.length; i > 0; i -= size) out.unshift(rows.slice(Math.max(0, i - size), i).reduce((a, r) => a + r[k], 0) / Math.min(size, i)); return out }
const Delta = ({ now, was }: { now: number; was: number }) => {
  const up = now >= was, Icon = up ? ArrowUpRight : ArrowDownRight
  // A percentage of a handful is noise, so small numbers show the difference itself.
  return <span className={`delta ${now === was ? '' : up ? 'go' : 'stop'}`} title={`${num(was)} in the period before`}>{now !== was && <Icon size={14} />}{now === was ? 'No change' : was < 20 ? `${Math.abs(now - was)} ${up ? 'more' : 'fewer'}` : `${Math.round((Math.abs(now - was) / was) * 100)}%`}</span>
}
export const Rate = ({ a, b, color }: { a: number; b: number; color?: string }) => <div className="rate"><b>{pct(a, b)}</b><div className="track"><i style={{ width: `${b ? (a / b) * 100 : 0}%`, background: color }} /></div></div>
