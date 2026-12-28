import { ago, money, num, pct, plural, useApi, type Any } from '../api'
import { Loading, Tag } from '../ui'
import { Funnel, Meter } from '../charts'

export function Overview({ me }: { me: Any }) {
  const { data: d, error } = useApi('/overview')
  if (!d) return <Loading error={error} />
  const [first, ...rest] = d.waiting
  const live = d.campaigns.filter((c: Any) => c.status === 'active')
  return <>
    <h1>{d.waiting_total ? `${plural(d.waiting_total, 'person is', 'people are')} waiting for an answer` : 'Every warm reply is answered'}</h1>
    <div className="hero">
      {first ? <a className="letter" href={`#inbox-${first.lead_id}`}>
        <blockquote>{first.last}</blockquote>
        <p><b>{first.first_name} {first.last_name}</b><br />{first.title}, {first.company}</p>
        <p className="row"><Tag of={first.intent} /><span className="muted">{ago(first.last_at, me.clock)}</span><span className="fake">Answer</span></p>
      </a> : <div className="letter"><blockquote>Nobody is waiting on you.</blockquote><p>Run the clock forward to see new replies come in.</p></div>}
      {rest.length > 0 && <div className="queue">{rest.map((w: Any) => <a key={w.lead_id} href={`#inbox-${w.lead_id}`}><p><b>{w.first_name} {w.last_name}</b><span className="muted">{ago(w.last_at, me.clock)}</span></p><p className="clip">{w.last}</p></a>)}
        {d.waiting_total > d.waiting.length && <a className="more" href="#inbox">All {d.waiting_total} in the inbox</a>}</div>}
    </div>

    <section className="two">
      <div>
        <h2>The last 30 days, from invitation to deal</h2>
        <Funnel data={d.month} />
        <p className="muted">People invited in the last 30 days, and how far those same people have got. The most recent can still accept or answer.</p>
      </div>
      <div>
        <h2>Today's sending</h2>
        <div className="senders">{d.senders.map((s: Any) => <div key={s.id}><p><b>{s.name}</b><span className="muted">{s.status === 'paused' ? 'Paused' : s.working ? 'Sending now' : 'Outside working hours'}</span></p>
          <Meter label="Invitations today" used={s.invitesToday} of={s.dailyLimit} /><Meter label="Last 7 days" used={s.invitesWeek} of={s.weekly_invites} /></div>)}</div>
        <a href="#senders">Change limits</a>
      </div>
    </section>

    <section>
      <h2>Running campaigns</h2>
      {live.length ? <div className="scroll"><table className="stack"><thead><tr><th>Campaign</th><th className="n">Invited</th><th className="n">Accepted</th><th className="n">Replied</th><th className="n">Meetings</th></tr></thead>
        <tbody>{live.map((c: Any) => <tr key={c.id}><td data-l="Campaign"><a href={`#campaign-${c.id}`}>{c.name}</a></td><td className="n" data-l="Invited">{num(c.invited)}</td><td className="n" data-l="Accepted">{pct(c.accepted, c.invited)}</td><td className="n" data-l="Replied">{pct(c.replied, c.accepted)}</td><td className="n" data-l="Meetings">{c.meetings}</td></tr>)}</tbody></table></div> : <p className="empty">No campaign is running. <a href="#campaigns">Start one</a>.</p>}
      <p className="facts"><a href="#pipeline">{money(d.open_value)} open in {plural(d.open_deals, 'deal')}</a><a href="#leads">{plural(d.unassigned, 'lead')} not in any campaign yet</a></p>
    </section>
  </>
}
