import { useEffect, useId, useRef, useState } from 'react'
import { day, num, pct, type Any } from './api'

function useWidth(first: number) {
  const ref = useRef<HTMLDivElement>(null)
  const [w, set] = useState(first)
  useEffect(() => { const ro = new ResizeObserver(([e]) => set(e!.contentRect.width)); ro.observe(ref.current!); return () => ro.disconnect() }, [])
  return [ref, w] as const
}
const nice = (max: number) => { const p = 10 ** Math.floor(Math.log10(max)); return [1, 2, 2.5, 5, 10].map((m) => m * p).find((x) => x * 4 >= max)! }

/** A curve through every point that never overshoots them (Fritsch and Carlson), so a smooth line can't suggest values that were not there. */
function curve(p: [number, number][]) {
  if (p.length < 2) return p.length ? `M${p[0]}` : ''
  const slope = p.slice(1).map((b, i) => (b[1] - p[i]![1]) / (b[0] - p[i]![0]))
  const m = p.map((_, i) => { const a = slope[i - 1], b = slope[i]; return a === undefined ? b! : b === undefined ? a : a * b <= 0 ? 0 : (2 * a * b) / (a + b) })
  return `M${p[0]}` + p.slice(1).map((b, i) => { const a = p[i]!, d = (b[0] - a[0]) / 3; return `C${a[0] + d},${a[1] + m[i]! * d} ${b[0] - d},${b[1] - m[i + 1]! * d} ${b}` }).join('')
}

export interface Series { key: string; label: string; color: string }
/** Invitations, acceptances, replies and meetings keep these colours everywhere. */
export const FLOW: Series[] = [
  { key: 'invite', label: 'Invitations', color: 'var(--s1)' }, { key: 'accept', label: 'Accepted', color: 'var(--s2)' },
  { key: 'reply', label: 'Replies', color: 'var(--s3)' }, { key: 'meeting', label: 'Meetings', color: 'var(--s4)' },
]

/** Overlaid areas on one scale. The legend switches series on and off, arrow keys walk the points, and every value is also in the table. */
export function AreaChart({ rows, series, at, title, height = 280, digits = 0, name }: { rows: Any[]; series: Series[]; at: string; title: (t: number) => string; height?: number; digits?: number; name: string }) {
  const [box, w] = useWidth(700), gid = useId()
  const [i, setI] = useState<number | null>(null)
  const [off, setOff] = useState<string[]>([])
  const on = series.filter((s) => !off.includes(s.key))
  const L = 34, R = 10, T = 12, B = 28, max = Math.max(1, ...rows.flatMap((r) => on.map((s) => r[s.key])))
  const step = nice(max), top = step * Math.ceil(max / step), show = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: digits })
  const x = (n: number) => (rows.length < 2 ? (L + w - R) / 2 : L + (n / (rows.length - 1)) * (w - L - R)), y = (v: number) => T + (1 - v / top) * (height - T - B)
  const every = Math.max(1, Math.ceil(rows.length / Math.max(2, Math.floor((w - L) / 84))))
  const cur = i === null ? undefined : rows[i]
  const clamp = (n: number) => Math.min(rows.length - 1, Math.max(0, n))
  const move = (d: number) => setI((a) => clamp(a === null ? rows.length - 1 : a + d))
  return <div>
    <ul className="legend">{series.map((s) => <li key={s.key}><button aria-pressed={!off.includes(s.key)} disabled={on.length === 1 && on[0] === s} onClick={() => setOff((o) => (o.includes(s.key) ? o.filter((k) => k !== s.key) : [...o, s.key]))}><i style={{ background: s.color }} />{s.label}</button></li>)}</ul>
    <div className="chart" ref={box}>
      <svg width={w} height={height} role="img" tabIndex={0} aria-label={`${name}. Use the left and right arrow keys to read each point, or the table below.`}
        onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setI(clamp(Math.round(((e.clientX - r.left - L) / Math.max(1, w - L - R)) * (rows.length - 1)))) }}
        onPointerLeave={() => setI(null)} onBlur={() => setI(null)} onFocus={(e) => e.currentTarget.matches(':focus-visible') && move(0)}
        onKeyDown={(e) => { const d = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0; if (d) { e.preventDefault(); move(d) } }}>
        <defs>{on.map((s) => <linearGradient key={s.key} id={`${gid}${s.key}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" style={{ stopColor: s.color, stopOpacity: 0.28 }} /><stop offset="1" style={{ stopColor: s.color, stopOpacity: 0.02 }} /></linearGradient>)}</defs>
        {Array.from({ length: Math.round(top / step) + 1 }, (_, n) => n * step).map((v) => <g key={v}><line x1={L} x2={w - R} y1={y(v)} y2={y(v)} stroke={v ? 'var(--grid)' : 'var(--axis)'} /><text x={L - 8} y={y(v) + 4} textAnchor="end">{v.toLocaleString('en-US')}</text></g>)}
        {rows.map((r, n) => (rows.length - 1 - n) % every === 0 && <text key={n} x={x(n)} y={height - 6} textAnchor={n === rows.length - 1 && n ? 'end' : x(n) < L + 24 ? 'start' : 'middle'}>{day(r[at])}</text>)}
        {on.map((s) => { const d = curve(rows.map((r, n) => [x(n), y(r[s.key])])); return <g key={s.key}><path d={`${d}L${x(rows.length - 1)},${y(0)}L${x(0)},${y(0)}Z`} fill={`url(#${CSS.escape(gid + s.key)})`} /><path d={d} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" /></g> })}
        {cur && <><line x1={x(i!)} x2={x(i!)} y1={T} y2={height - B} stroke="var(--axis)" strokeDasharray="3 3" />{on.map((s) => <circle key={s.key} cx={x(i!)} cy={y(cur[s.key])} r={5} fill={s.color} stroke="var(--panel)" strokeWidth={2} />)}</>}
      </svg>
      {cur && <div className="tip" style={x(i!) > w / 2 ? { right: w - x(i!) + 14 } : { left: x(i!) + 14 }}><p><b>{title(cur[at])}</b></p>{on.map((s) => <p key={s.key}><i style={{ background: s.color }} />{s.label}<b>{show(cur[s.key])}</b></p>)}</div>}
    </div>
    <details><summary>Show as a table</summary><div className="scroll short"><table><thead><tr><th>Date</th>{series.map((s) => <th key={s.key} className="n">{s.label}</th>)}</tr></thead><tbody>{rows.map((r) => <tr key={r[at]}><td>{day(r[at])}</td>{series.map((s) => <td key={s.key} className="n">{show(r[s.key])}</td>)}</tr>)}</tbody></table></div></details>
  </div>
}

export function Spark({ values, color = 'var(--s1)', width = 84, height = 30 }: { values: number[]; color?: string; width?: number; height?: number }) {
  const max = Math.max(1e-9, ...values), pts = values.map((v, i): [number, number] => [1 + (i / Math.max(1, values.length - 1)) * (width - 2), height - 2 - (v / max) * (height - 5)])
  const d = curve(pts)
  return <svg className="spark" viewBox={`0 0 ${width} ${height}`} width={width} height={height} aria-hidden="true"><path d={`${d}L${width - 1},${height}L1,${height}Z`} fill={color} opacity=".13" /><path d={d} fill="none" stroke={color} strokeWidth="1.75" strokeLinecap="round" /></svg>
}

const STEPS = [['invited', 'Invited', ''], ['accepted', 'Accepted', 'of invitations'], ['replied', 'Replied', 'of acceptances'], ['meetings', 'Meeting', 'of replies'], ['won', 'Won', 'of meetings']] as const
/** The same people from left to right. Height is the share of everyone invited, the figure underneath is the step from the one before. */
export function Funnel({ data }: { data: Any }) {
  const [box, w] = useWidth(700), gid = useId(), wide = w >= 520
  const col = w / STEPS.length, H = 128, mid = H / 2
  const h = STEPS.map(([k]) => (data.invited && data[k] ? Math.max(3, (data[k] / data.invited) * H) : 0) / 2)
  const edge = (s: 1 | -1) => STEPS.map((_, i) => { const a = i * col, b = a + col * 0.62, n = (i + 1) * col, y = mid + s * h[i]!, z = mid + s * (h[i + 1] ?? h[i]!); return i < STEPS.length - 1 ? `L${a},${y}L${b},${y}C${(b + n) / 2},${y} ${(b + n) / 2},${z} ${n},${z}` : `L${a},${y}L${w},${y}` })
  // The lower edge is the upper one mirrored, walked back from right to left.
  const back = STEPS.map((_, i) => { const j = STEPS.length - 1 - i, a = j * col, b = a + col * 0.62, n = (j + 1) * col, y = mid + h[j]!, z = mid + (h[j + 1] ?? h[j]!); return j < STEPS.length - 1 ? `C${(b + n) / 2},${z} ${(b + n) / 2},${y} ${b},${y}L${a},${y}` : `L${w},${y}L${a},${y}` })
  return <div ref={box}>{wide ? <div className="flow">
    <ol>{STEPS.map(([k, label]) => <li key={k}><span>{label}</span><b>{num(data[k])}</b></li>)}</ol>
    <svg width={w} height={H} aria-hidden="true"><defs><linearGradient id={gid}><stop offset="0" style={{ stopColor: 'var(--s1)' }} /><stop offset=".5" style={{ stopColor: 'var(--s2)' }} /><stop offset="1" style={{ stopColor: 'var(--s4)' }} /></linearGradient></defs>
      <path d={`M0,${mid - h[0]!}${edge(-1).join('')}${back.join('')}Z`} fill={`url(#${CSS.escape(gid)})`} opacity=".88" />
      {STEPS.slice(1).map((_, i) => <line key={i} x1={(i + 1) * col} x2={(i + 1) * col} y1="0" y2={H} stroke="var(--panel)" strokeWidth="2" />)}</svg>
    <ol>{STEPS.map(([k, , of], i) => <li key={k}><small>{i ? <><b>{pct(data[k], data[STEPS[i - 1]![0]])}</b> {of}</> : 'Everyone invited'}</small></li>)}</ol>
  </div> : <ol className="funnel">{STEPS.map(([k, label, of], i) => <li key={k}><span>{label}</span><div className="track"><i style={{ width: `${data.invited ? Math.max(data[k] ? 1 : 0, (data[k] / data.invited) * 100) : 0}%` }} /></div><b>{num(data[k])}</b><small>{i > 0 && `${pct(data[k], data[STEPS[i - 1]![0]])} ${of}`}</small></li>)}</ol>}</div>
}

export function Donut({ parts, total, label }: { parts: { name: string; n: number; color: string }[]; total: number; label: string }) {
  const R = 52, C = 2 * Math.PI * R, live = parts.filter((p) => p.n)
  let from = 0
  return <div className="donut"><svg viewBox="0 0 132 132" width="132" height="132" role="img" aria-label={`${label}: ${parts.map((p) => `${p.name} ${p.n}`).join(', ')}`}>
    <circle cx="66" cy="66" r={R} fill="none" stroke="var(--track)" strokeWidth="15" />
    {live.map((p) => { const len = (p.n / total) * C, gap = live.length > 1 ? 2.5 : 0, at = from; from += len; return <circle key={p.name} cx="66" cy="66" r={R} fill="none" stroke={p.color} strokeWidth="15" strokeDasharray={`${Math.max(1, len - gap)} ${C}`} strokeDashoffset={-at} transform="rotate(-90 66 66)"><title>{`${p.name}: ${p.n}`}</title></circle> })}
    <text x="66" y="67" textAnchor="middle" className="big">{num(total)}</text><text x="66" y="84" textAnchor="middle">{label}</text></svg></div>
}

/** How much of a limit is used. The number is always beside it. */
export function Ring({ used, of, size = 58, children }: { used: number; of: number; size?: number; children?: React.ReactNode }) {
  const r = size / 2 - 4, c = 2 * Math.PI * r, share = of ? Math.min(1, used / of) : 0
  return <div className="ring" style={{ width: size, height: size }}><svg viewBox={`0 0 ${size} ${size}`} aria-hidden="true"><circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--track)" strokeWidth="5" />{share > 0 && <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--s1)" strokeWidth="5" strokeLinecap="round" strokeDasharray={`${share * c} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />}</svg><span>{children}</span></div>
}
export const Meter = ({ used, of, label }: { used: number; of: number; label: string }) => <div className="meter" role="img" aria-label={`${label}: ${used} of ${of}`}>
  <span>{label}</span><b>{used} of {of}</b><div className="track"><i style={{ width: `${of ? Math.min(100, (used / of) * 100) : 0}%` }} /></div></div>

/** Acceptance by industry and seniority. One hue, darker is higher, and every cell carries its number. */
export function Heat({ cells }: { cells: Any[] }) {
  const ys = [...new Set(cells.map((c) => c.industry as string))], xs = [...new Set(cells.map((c) => c.seniority as string))]
  const enough = cells.filter((c) => c.invited >= 10), rates = enough.map((c) => c.accepted / c.invited), lo = Math.min(...rates), hi = Math.max(...rates)
  return <div className="scroll"><table className="heat"><thead><tr><th /><>{xs.map((x) => <th key={x}>{x}</th>)}</></tr></thead><tbody>{ys.map((y) => <tr key={y}><th scope="row">{y}</th>{xs.map((x) => {
    const c = cells.find((k) => k.industry === y && k.seniority === x)
    if (!c || c.invited < 10) return <td key={x}><span className="thin" title={c ? `${c.accepted} of ${c.invited}` : 'Nobody invited'}>{c ? 'Too few' : '–'}</span></td>
    const v = c.accepted / c.invited, k = hi > lo ? (v - lo) / (hi - lo) : 0.5
    return <td key={x}><span className={k < 0.35 ? 'lo' : k < 0.72 ? 'mid' : 'hi'} style={{ background: `color-mix(in oklab, var(--heat1) ${Math.round(k * 100)}%, var(--heat0))` }} title={`${c.accepted} of ${c.invited} accepted`}>{pct(c.accepted, c.invited)}</span></td>
  })}</tr>)}</tbody></table></div>
}
