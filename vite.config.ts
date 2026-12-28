import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { viteSingleFile } from 'vite-plugin-singlefile'

/** `vite build` makes the client for the Node server. `--mode demo` makes one HTML file with the backend inside it. */
export default defineConfig(({ mode }) => ({
  root: 'web',
  plugins: [react(), ...(mode === 'demo' ? [viteSingleFile()] : [])],
  build: { outDir: mode === 'demo' ? '../dist-demo' : '../dist', emptyOutDir: true, chunkSizeWarningLimit: 4000 },
  server: { proxy: { '/api': 'http://localhost:8787' } },
}))
