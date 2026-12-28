import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { viteSingleFile } from 'vite-plugin-singlefile'

/** Packs Postgres into the demo page, compressed, so the page needs no other file. */
function pgliteFiles(): Plugin {
  const dist = 'node_modules/@electric-sql/pglite/dist/'
  const pack = (name: string) => gzipSync(readFileSync(dist + name), { level: 9 }).toString('base64')
  return {
    name: 'pglite-files',
    enforce: 'pre',
    resolveId: (id) => (id === 'virtual:pglite-files' ? '\0pglite-files' : undefined),
    load: (id) => (id === '\0pglite-files' ? `export const files = ${JSON.stringify({ wasm: pack('pglite.wasm'), initdb: pack('initdb.wasm'), data: pack('pglite.data') })}` : undefined),
    // PGlite would otherwise pull in uncompressed copies of the same files by URL. The demo hands them over itself.
    transform: (code, id) => (id.includes('@electric-sql/pglite/dist') ? code.replace(/new URL\((["'`])([^"'`]+\.(?:wasm|data))\1,\s*import\.meta\.url\)/g, 'new URL("https://unused.invalid/$2")') : undefined),
  }
}

/** `vite build` makes the client for the Node server. `--mode demo` makes one HTML file with the backend inside it. */
export default defineConfig(({ mode }) => ({
  root: 'web',
  plugins: [react(), ...(mode === 'demo' ? [pgliteFiles(), viteSingleFile()] : [])],
  build: { outDir: mode === 'demo' ? '../dist-demo' : '../dist', emptyOutDir: true, chunkSizeWarningLimit: 9000 },
  server: { proxy: { '/api': 'http://localhost:8787' } },
}))
