import { useEffect, useRef, useState } from 'react'
import { day, num, pct, type Any } from './api'

const STEPS = [['invited', 'Invited'], ['accepted', 'Accepted'], ['replied', 'Replied'], ['meetings', 'Meeting'], ['won', 'Won']] as const

const OF = ['invitations', 'acceptances', 'replies', 'meetings']

/** One row per step. The bar is the share of everyone invited; the text on the right is the step from the row above. */
export function Funnel({ data }: { data: Any }) {
  return <ol className="funnel">{STEPS.map(([k, label], i) => {
    const prev = i ? data[STEPS[i - 1]![0]] : 0
    return <li key={k}>
      <span>{label}</span>
      <div className="track"><i style={{ width: `${data.invited ? Math.max(data[k] ? 0.6 : 0, (data[k] / data.invited) * 100) : 0}%` }} /></div>
      <b>{num(data[k])}</b>
      <small>{i ? <>{pct(data[k], prev)} of {OF[i - 1]}</> : ''}</small>
    </li>
  })}</ol>
}

const SERIES = [['invite', 'Invitations', 'var(--s1)'], ['accept', 'Acceptances', 'var(--s2)'], ['reply', 'Replies', 'var(--s3)']] as const
const nice = (max: number) => { const p = 10 ** Math.floor(Math.log10(Math.max(1, max))); return ([1, 2, 2.5, 5, 10].map((m) => m * p).find((x) => x * 4 >= max && x >= 1) ?? p * 10) }

export function WeeklyChart({ weeks }: { weeks: Any[] }) {
  const box = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(600)
  const [at, setAt] = useState<number | null>(null)
  useEffect(() => { const ro = new ResizeObserver(([e]) => setW(e!.contentRect.width)); ro.observe(box.current!); return () => ro.disconnect() }, [])
  const H = 240, L = 36, R = 12, T = 12, B = 28
  const step = nice(Math.max(1, ...weeks.flatMap((x) => SERIES.map(([k]) => x[k]))))
  const top = step * Math.max(1, Math.ceil(Math.max(1, ...weeks.flatMap((x) => SERIES.map(([k]) => x[k]))) / step))
  const x = (i: number) => (weeks.length < 2 ? (L + w - R) / 2 : L + (i / (weeks.length - 1)) * (w - L - R))
  const y = (v: number) => T + (1 - v / top) * (H - T - B)
  const every = Math.max(1, Math.ceil(weeks.length / Math.max(2, Math.floor((w - L) / 70))))
  const cur = at === null ? undefined : weeks[at]
  const move = (d: number) => setAt((a) => Math.min(weeks.length - 1, Math.max(0, (a ?? weeks.length - 1) + (a === null ? 0 : d))))
  return <div>
    <ul className="legend">{SERIES.map(([k, l, c]) => <li key={k}><i style={{ background: c }} />{l}</li>)}</ul>
    <div className="chart" ref={box}>
      <svg width={w} height={H} role="img" tabIndex={0} aria-label="Invitations, acceptances and replies by week. Use the arrow keys to read each week, or the table below."
        onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setAt(Math.min(weeks.length - 1, Math.max(0, Math.round(((e.clientX - r.left - L) / Math.max(1, w - L - R)) * (weeks.length - 1))))) }}
        onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)} onFocus={(e) => e.currentTarget.matches(':focus-visible') && move(0)}
        onKeyDown={(e) => { if (e.key === 'ArrowLeft') { e.preventDefault(); move(-1) } if (e.key === 'ArrowRight') { e.preventDefault(); move(1) } }}>
        {Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step).map((v) => <g key={v}><line x1={L} x2={w - R} y1={y(v)} y2={y(v)} stroke={v ? 'var(--grid)' : 'var(--axis)'} /><text x={L - 8} y={y(v) + 4} textAnchor="end">{num(v)}</text></g>)}
        {weeks.map((k, i) => (weeks.length - 1 - i) % every === 0 && <text key={k.week} x={x(i)} y={H - 6} textAnchor={i === weeks.length - 1 && i ? 'end' : i ? 'middle' : 'start'}>{day(k.week)}</text>)}
        {at !== null && <line x1={x(at)} x2={x(at)} y1={T} y2={H - B} stroke="var(--axis)" />}
        {SERIES.map(([k, , c]) => <g key={k}><polyline points={weeks.map((d, i) => `${x(i)},${y(d[k])}`).join(' ')} fill="none" stroke={c} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {(at !== null || weeks.length) && <circle cx={x(at ?? weeks.length - 1)} cy={y(weeks[at ?? weeks.length - 1]![k])} r={4.5} fill={c} stroke="var(--surface)" strokeWidth={2} />}</g>)}
      </svg>
      {cur && <div className="tip" style={x(at!) > w / 2 ? { right: w - x(at!) + 12 } : { left: x(at!) + 12 }}><p>Week of {day(cur.week)}</p>{SERIES.map(([k, l, c]) => <p key={k}><i style={{ background: c }} /><b>{num(cur[k])}</b> {l.toLowerCase()}</p>)}</div>}
    </div>
    <details><summary>Show as a table</summary><div className="scroll"><table><thead><tr><th>Week of</th>{SERIES.map(([k, l]) => <th key={k} className="n">{l}</th>)}</tr></thead><tbody>{weeks.map((k) => <tr key={k.week}><td>{day(k.week)}</td>{SERIES.map(([s]) => <td key={s} className="n">{num(k[s])}</td>)}</tr>)}</tbody></table></div></details>
  </div>
}

export const Meter = ({ used, of, label }: { used: number; of: number; label: string }) => <div className="meter" role="img" aria-label={`${label}: ${used} of ${of}`}>
  <span>{label}</span><span>{used} of {of}</span><div><i style={{ width: `${of ? Math.min(100, (used / of) * 100) : 0}%` }} /></div></div>
