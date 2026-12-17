import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { portraits } from './project.mjs'
import { bridge } from './bridge.mjs'

const downloads = ['qideng-26.3-1.1.0.mrpack', 'qideng-closet-1.1.0.jar', 'qideng-26.3-1.0.0.mrpack']
const base = '/api/v1/qideng/'
const types = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', mjs: 'text/javascript; charset=utf-8', png: 'image/png', svg: 'image/svg+xml' }
const json = 'application/json; charset=utf-8'
const status = Object.freeze({
  404: '未找到公开作品', 405: '仅供阅览', 429: '阅览人数较多，请稍后再试', 503: '未收到城中近况'
})
function assets () {
  const files = new Map()
  for (const name of ['home.html', 'home.mjs', 'station.mjs', 'home.css', 'lantern.svg', 'veranda.png', 'roses.png', 'dusk.png']) {
    const data = readFileSync(new URL('./public/' + name, import.meta.url))
    const type = types[name.split('.').at(-1)]
    const file = { data, type, gz: type === types.png ? null : gzipSync(data) }
    if (name === 'home.html') {
      files.set('/', file)
      files.set('/index.html', file)
    } else files.set('/qideng/' + name, file)
  }
  for (const name of downloads) {
    const data = readFileSync(new URL('./public/' + name, import.meta.url))
    files.set('/qideng/' + name, { type: 'application/octet-stream', data, download: name })
  }
  for (const [edition, title] of [['qd28', 'lesson'], ['qd28', 'lights'], ['qd21', 'sakura'], ['qd27', 'local']]) {
    const data = readFileSync(new URL('../reports/' + edition + '/' + title + '.png', import.meta.url))
    files.set('/qideng/guide/' + title + '.png', { type: types.png, data })
  }
  for (const id of portraits) {
    const data = readFileSync(new URL('../society/portraits/' + id + '.png', import.meta.url))
    files.set('/qideng/people/' + id + '.png', { type: types.png, data })
  }
  return files
}

export function portal (spki, staticFiles = assets()) {
  const server = createServer({ requestTimeout: 10000, headersTimeout: 6000, maxHeaderSize: 16384 })
  const link = bridge(server, spki)
  server.on('request', async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
    res.setHeader('Permissions-Policy', 'camera=(),microphone=(),geolocation=()')
    res.setHeader('Cache-Control', 'private, no-store')
    function send (code, type, bytes) {
      if (res.destroyed) return
      res.writeHead(code, { 'Content-Type': type, 'Content-Length': bytes.length })
      res.end(req.method === 'HEAD' ? undefined : bytes)
    }
    function data (code, object) {
      send(code, json, Buffer.from(JSON.stringify(object ?? { message: status[code] })))
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD')
      return data(405)
    }
    const path = req.url.split('?')[0]
    const file = staticFiles.get(path)
    if (file) {
      if (file.download) {
        res.setHeader('Content-Disposition', 'attachment; filename="' + file.download + '"')
        return send(200, file.type, file.data)
      }
      if (file.type === types.png) res.setHeader('Cache-Control', 'public, max-age=86400')
      res.setHeader('Vary', 'Accept-Encoding')
      if (file.gz && /(?:^|,\s*)gzip(?:\s*,|$)/i.test(req.headers['accept-encoding'] || '')) {
        res.setHeader('Content-Encoding', 'gzip')
        return send(200, file.type, file.gz)
      }
      return send(200, file.type, file.data)
    }
    if (path === '/ready') return data(200, { service: 'qideng-public-square', edition: 1 })
    if (!path.startsWith(base) || path !== req.url || path.length > 88) return data(404)
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('X-Robots-Tag', 'noindex, noarchive')
    try {
      const result = await link.resolve(path.slice(base.length))
      if (Buffer.isBuffer(result.data)) return send(result.status, types.png, result.data)
      return data(result.status, result.data)
    } catch { return data(503) }
  })
  server.on('clientError', (_, socket) => socket.destroy())
  server.maxConnections = 160
  return { server, stop () { link.stop(); server.close(); server.closeAllConnections() } }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = portal(process.env.QD_PORTAL_SPKI)
  const port = process.env.QD_PORTAL_PORT ?? '8793'
  if (!/^(?:0|[1-9]\d{3,4})$/.test(port)) throw new Error('Bad local port')
  host.server.listen(Number(port), '127.0.0.1', () => console.log('QIDENG READY', host.server.address().port))
  process.once('SIGTERM', host.stop)
  process.once('SIGINT', host.stop)
}
