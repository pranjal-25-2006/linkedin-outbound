import { saveSetting, setting, type DB } from './db.ts'
import type { Channel } from './channel.ts'
import { World } from './world.ts'
import { HOUR } from './domain/time.ts'

export const clock = (db: DB) => setting(db, 'clock', 0)

/** Runs the rules in `World` against the database, one transaction at a time. */
export class Engine {
  readonly channel: Channel
  private db: DB
  constructor(db: DB, channel: Channel) { this.db = db; this.channel = channel }

  /** Processes everything between the stored clock and `now`. Safe to call from several servers at once. */
  tick(now: number, opts: { skipMissed?: boolean } = {}) {
    return this.db.tx(async (db) => {
      let last = await clock(db)
      if (now <= last) return
      // After downtime a live server carries on from now. Sending a backlog in one burst is what limits exist to stop.
      if (opts.skipMissed) last = Math.max(last, now - HOUR)
      const w = await World.load(db, this.channel, last)
      w.run(last, now)
      await w.save(db)
      await saveSetting(db, 'clock', now)
    })
  }

  /** Applies a person's action to some leads. */
  forLeads<T>(leadIds: number[], now: number, fn: (w: World, db: DB) => T | Promise<T>): Promise<T> {
    return this.db.tx(async (db) => {
      const w = await World.load(db, this.channel, now, leadIds)
      const out = await fn(w, db)
      await w.save(db)
      return out
    })
  }
}
