export const HOUR = 3_600_000
export const DAY = 24 * HOUR
/** All scheduling is in UTC so that a workspace behaves the same wherever the server runs. */
export const startOfDay = (t: number) => Math.floor(t / DAY) * DAY
export const hourOf = (t: number) => new Date(t).getUTCHours()
export const isWeekend = (t: number) => { const d = new Date(t).getUTCDay(); return d === 0 || d === 6 }
/** Monday 00:00 UTC of the week holding t. */
export const startOfWeek = (t: number) => startOfDay(t) - ((new Date(t).getUTCDay() + 6) % 7) * DAY
