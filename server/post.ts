import { request } from 'node:https'
import { lookup } from 'node:dns'
import { BlockList, isIP, type LookupFunction } from 'node:net'
import type { Post } from './webhooks.ts'

// A webhook address is typed by a user, so it must not reach the server's own network or a cloud metadata service.
const inside = new BlockList()
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) inside.addSubnet(net, bits)
for (const [net, bits] of [['::', 127], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) inside.addSubnet(net, bits, 'ipv6')
export const isInside = (ip: string) => {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1]
  return inside.check(mapped ?? ip, !mapped && isIP(ip) === 6 ? 'ipv6' : 'ipv4')
}
/** Checks the address the connection will really use, so a name can't change its answer between the check and the call. */
const guarded: LookupFunction = (host, options, done) => lookup(host, { ...options, all: true }, (err, found) => {
  if (err) return done(err, '')
  if (!found.length || found.some((a) => isInside(a.address))) return done(new Error('that address is not on the public internet'), '')
  if (options.all) (done as unknown as (e: null, a: typeof found) => void)(null, found)
  else done(null, found[0]!.address, found[0]!.family)
})

export const post: Post = (url, body, headers) => new Promise((resolve) => {
  const u = new URL(url), host = u.hostname.replace(/^\[|\]$/g, '')
  if (u.protocol !== 'https:' || (isIP(host) && isInside(host))) return resolve('that address is not on the public internet')
  const req = request(u, { method: 'POST', headers: { ...headers, 'content-length': Buffer.byteLength(body) }, lookup: guarded, signal: AbortSignal.timeout(8000) }, (res) => {
    res.resume()
    resolve(res.statusCode! >= 200 && res.statusCode! < 300 ? '' : `the receiver answered ${res.statusCode}`)
  })
  req.on('error', (err) => resolve(err.name === 'AbortError' || err.name === 'TimeoutError' ? 'no answer within 8 seconds' : err.message))
  req.end(body)
})
