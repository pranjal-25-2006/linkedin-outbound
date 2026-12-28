import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/schibsted-grotesk'
import './style.css'
import { App } from './App'
import { setTransport } from './api'

const root = document.getElementById('root')!
async function start() {
  if (import.meta.env.MODE === 'demo') {
    root.innerHTML = '<div class="boot"><div class="loading"><i></i><i></i><i></i></div><p>Playing twelve weeks of outreach into the demo database…</p></div>'
    await new Promise((r) => setTimeout(r, 60)) // let that line paint first
    const { openDemo } = await import('./demo')
    setTransport(await openDemo())
  }
  createRoot(root).render(<StrictMode><App /></StrictMode>)
}
start().catch((e) => { root.innerHTML = '<div class="boot"><p>The demo could not start in this browser. Reload to try again.</p></div>'; console.error(e) })
