export const rate = (a: number, b: number) => (b ? a / b : 0)

/** Two-sided p-value for a difference between two proportions (pooled z-test). */
export function pValue(hitA: number, nA: number, hitB: number, nB: number): number {
  if (!nA || !nB) return 1
  const pool = (hitA + hitB) / (nA + nB)
  const se = Math.sqrt(pool * (1 - pool) * (1 / nA + 1 / nB))
  if (!se) return 1
  const z = Math.abs(hitA / nA - hitB / nB) / se
  // Abramowitz & Stegun 7.1.26 approximation of erfc(z/√2)
  const x = z / Math.SQRT2
  const t = 1 / (1 + 0.3275911 * x)
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))))
  return Math.min(1, poly * Math.exp(-x * x))
}

export type Verdict = { kind: 'too_early' | 'no_difference' | 'winner'; winner?: string; p?: number }
/** Needs 50 sends a side before it will say anything, and p < 0.05 before it names a winner. */
export function abVerdict(rows: { label: string; sent: number; hits: number }[]): Verdict {
  if (rows.length !== 2) return { kind: 'too_early' }
  const [a, b] = rows as [(typeof rows)[0], (typeof rows)[0]]
  if (a.sent < 50 || b.sent < 50) return { kind: 'too_early' }
  const p = pValue(a.hits, a.sent, b.hits, b.sent)
  if (p >= 0.05) return { kind: 'no_difference', p }
  return { kind: 'winner', winner: rate(a.hits, a.sent) > rate(b.hits, b.sent) ? a.label : b.label, p }
}
