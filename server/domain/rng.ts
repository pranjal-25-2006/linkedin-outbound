export type Rng = () => number
/** mulberry32: small, seedable, the same in Node and the browser. */
export function rng(seed: number): Rng {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
export const pick = <T,>(r: Rng, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
export const hash = (...n: number[]) => {
  let h = 2166136261
  for (const x of n) for (let s = 0; s < 32; s += 8) { h ^= (x >>> s) & 255; h = Math.imul(h, 16777619) }
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12
  return h >>> 0
}
