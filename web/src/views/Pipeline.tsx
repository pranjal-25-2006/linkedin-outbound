import { useState } from 'react'
import { ago, api, INTENT, money, pct, plural, refresh, STAGE, useApi, type Any } from '../api'
import { fail, Head, Loading, Person } from '../ui'

const COLS = ['replied', 'meeting', 'proposal', 'won', 'lost'], TINT: Record<string, string> = { replied: 's3', meeting: 's1', proposal: 's1', won: 's2', lost: 'axis' }
export function Pipeline({ onLead, now }: { onLead: (id: number) => void; now: number }) {
  const { data, error } = useApi<Any[]>('/pipeline')
  const [over, setOver] = useState('')
  const [more, setMore] = useState<string[]>([])
  if (!data) return <Loading error={error} />
  const move = (id: number, stage: string) => api('PATCH', `/leads/${id}`, { stage }).then(refresh, fail)
  const of = (s: string) => data.filter((l) => l.stage === s), sum = (x: Any[]) => x.reduce((a, l) => a + l.deal_value, 0)
  const open = [...of('meeting'), ...of('proposal')], won = of('won'), lost = of('lost')
  return <>
    <Head title="Pipeline" sub="Drag a card, or use its menu, to move a deal." />
    <dl className="strip">
      <div><dt>Open now</dt><dd id="open-value">{money(sum(open))}</dd><small>{plural(open.length, 'deal')}</small></div>
      <div><dt>Won</dt><dd>{money(sum(won))}</dd><small>{plural(won.length, 'deal')}</small></div>
      <div><dt>Win rate</dt><dd>{pct(won.length, won.length + lost.length)}</dd><small>{won.length} of {won.length + lost.length} closed deals</small></div>
      <div><dt>Average deal won</dt><dd>{won.length ? money(Math.round(sum(won) / won.length)) : '–'}</dd><small>across won deals</small></div>
    </dl>
    <div className="board">{COLS.map((s) => {
      const all = of(s), rows = more.includes(s) ? all : all.slice(0, 8)
      return <section key={s} style={{ '--c': `var(--${TINT[s]})` } as any} className={over === s ? 'over' : ''} onDragOver={(e) => { e.preventDefault(); setOver(s) }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver('') }}
        onDrop={(e) => { e.preventDefault(); setOver(''); const id = Number(e.dataTransfer.getData('text/plain')); if (data.some((l) => l.id === id && l.stage !== s)) move(id, s) }}>
        <h2>{s === 'replied' ? 'Warm replies' : STAGE[s]}<b>{all.length}</b>{s !== 'replied' && <small>{money(sum(all))}</small>}</h2>
        {rows.map((l) => <article key={l.id} draggable onDragStart={(e) => { e.dataTransfer.setData('text/plain', String(l.id)); e.dataTransfer.effectAllowed = 'move' }}>
          <Person of={`${l.first_name} ${l.last_name}`} size={32} name={<button className="link" onClick={() => onLead(l.id)}><b>{l.company}</b></button>} sub={`${l.first_name} ${l.last_name}`} />
          <p><b>{s === 'replied' ? INTENT[l.intent] : money(l.deal_value)}</b><small>{ago(l.stage_at, now)}</small></p>
          <select aria-label={`Stage for ${l.first_name} ${l.last_name}`} value={s} onChange={(e) => move(l.id, e.target.value)}>{COLS.map((c) => <option key={c} value={c}>{c === 'replied' ? 'Warm reply' : STAGE[c]}</option>)}</select></article>)}
        {all.length > rows.length && <button className="wide" onClick={() => setMore([...more, s])}>Show {all.length - rows.length} more</button>}
        {!all.length && <p className="empty">Drop a deal here</p>}
      </section>
    })}</div>
  </>
}
