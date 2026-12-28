// Runs the API (restarting on change) and the Vite dev server together.
import { spawn } from 'node:child_process'
const run = (cmd, args) => spawn(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32' })
const jobs = [run('node', ['--disable-warning=ExperimentalWarning', '--watch', 'server/index.ts']), run('npx', ['vite'])]
const stop = () => { jobs.forEach((j) => j.kill()); process.exit() }
jobs.forEach((j) => j.on('exit', stop))
process.on('SIGINT', stop)
