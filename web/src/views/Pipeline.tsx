import { useState } from 'react'
import { ago, api, INTENT, money, plural, refresh, STAGE, useApi, type Any } from '../api'
import { fail, Loading } from '../ui'

const COLS = ['replied', 'meeting', 'proposal', 'won', 'lost']
export function Pipeline({ onLead, now }: { onLead: (id: number) => void; now: number }) {
  const { data, error } = useApi<Any[]>('/pipeline')
  const [over, setOver] = useState('')
  const [more, setMore] = useState<string[]>([])
  if (!data) return <Loading error={error} />
  const move = (id: number, stage: string) => api('PATCH', `/leads/${id}`, { stage }).then(refresh, fail)
  const open = data.filter((l) => l.stage === 'meeting' || l.stage === 'proposal'), won = data.filter((l) => l.stage === 'won'), lost = data.filter((l) => l.stage === 'lost')
  const sum = (x: Any[]) => x.reduce((a, l) => a + l.deal_value, 0)
  return <>
    <h1>{money(sum(open))} open in {plural(open.length, 'deal')}</h1>
    <p>{won.length + lost.length > 0 && `${won.length} of ${won.length + lost.length} closed deals were won, worth ${money(sum(won))}. `}Drag a card, or use its menu, to move it.</p>
    <div className="board">{COLS.map((s) => {
      const all = data.filter((l) => l.stage === s), rows = more.includes(s) ? all : all.slice(0, 8)
      return <section key={s} className={over === s ? 'over' : ''} onDragOver={(e) => { e.preventDefault(); setOver(s) }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver('') }}
        onDrop={(e) => { e.preventDefault(); setOver(''); const id = Number(e.dataTransfer.getData('text/plain')); if (data.some((l) => l.id === id && l.stage !== s)) move(id, s) }}>
        <h2>{s === 'replied' ? 'Warm replies' : STAGE[s]} <span className="muted">{all.length}{s !== 'replied' && all.length > 0 && `, ${money(sum(all))}`}</span></h2>
        {rows.map((l) => <article key={l.id} draggable onDragStart={(e) => { e.dataTransfer.setData('text/plain', String(l.id)); e.dataTransfer.effectAllowed = 'move' }}>
          <button className="link" onClick={() => onLead(l.id)}><b>{l.company}</b></button><p>{l.first_name} {l.last_name}</p><p className="muted">{s === 'replied' ? INTENT[l.intent] : money(l.deal_value)}, {ago(l.stage_at, now)}</p>
          <select aria-label={`Stage for ${l.first_name} ${l.last_name}`} value={s} onChange={(e) => move(l.id, e.target.value)}>{COLS.map((c) => <option key={c} value={c}>{c === 'replied' ? 'Warm reply' : STAGE[c]}</option>)}</select></article>)}
        {all.length > rows.length && <button onClick={() => setMore([...more, s])}>Show {all.length - rows.length} more</button>}
        {!all.length && <p className="empty">Empty</p>}
      </section>
    })}</div>
  </>
}
