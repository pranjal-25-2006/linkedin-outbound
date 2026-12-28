/** The static demo: the same Hono app, rules and SQL as the server, on Postgres compiled to WebAssembly. */
import { files } from 'virtual:pglite-files'
import { migrate } from '../../server/db.ts'
import { openPglite } from '../../server/db.pglite.ts'
import { Engine } from '../../server/engine.ts'
import { SimulatedChannel } from '../../server/channel.ts'
import { createApp } from '../../server/app.ts'
import { demoNow, seedDemo } from '../../server/seed.ts'

const unpack = async (base64: string) => {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
}

export async function openDemo() {
  const [wasm, initdb, data] = await Promise.all([files.wasm, files.initdb, files.data].map(unpack)) as [ArrayBuffer, ArrayBuffer, ArrayBuffer]
  const db = await openPglite({ pgliteWasmModule: await WebAssembly.compile(wasm), initdbWasmModule: await WebAssembly.compile(initdb), fsBundle: new Blob([data]) })
  await migrate(db)
  const reset = () => seedDemo(db, demoNow(Date.now()))
  await reset()
  const app = createApp({ db, engine: new Engine(db, new SimulatedChannel()), clockMode: 'simulated', reset, fixedUser: { id: 1, name: 'Priya Venn', email: 'admin@foreword.example', role: 'admin' } })
  return (path: string, init: RequestInit) => Promise.resolve(app.request(path, init))
}
