import { createPublicKey, randomBytes, verify } from 'node:crypto'
import { WebSocket, WebSocketServer } from 'ws'
import { world, exhibit, key } from './project.mjs'

const lookup = new RegExp('^(?:(?:gallery|library)/[1-9][0-9]{0,3}|(?:work|image|thumb)/' + key + ')$')
const reply = /^reply ([0-9a-f]{24}) (200|404|503)$/
const nonce = n => randomBytes(n).toString('hex')
const unavailable = () => ({ status: 503 })
const upgradePath = '/api/v1/internal/qideng/live'
const period = 30000

// There is one active signing client. No art or text cache, credentials, player names,
// login database, filesystem upload or generic RPC in the web process.
export function bridge (server, spki) {
  const publicKey = createPublicKey({ key: Buffer.from(spki, 'base64'), format: 'der', type: 'spki' })
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new TypeError('Expected Ed25519 portal key')
  const bus = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 2310000 })
  let current = null
  let lastBoard = null
  let lastTime = 0
  let latest = 0
  let issued = 0
  const pending = new Map()

  function finish (id, answer) {
    const request = pending.get(id)
    if (request) {
      pending.delete(id)
      clearTimeout(request.timer)
      request.resolve(answer)
    }
  }
  function clear () {
    current = lastBoard = null
    lastTime = 0
    for (const id of pending.keys()) finish(id, unavailable())
  }
  const live = () => current?.readyState === WebSocket.OPEN && lastBoard && performance.now() - lastTime < period
  function accept (ws, bytes, binary) {
    const minus = bytes.indexOf(10)
    if (!binary || minus < 1 || minus > 40 || current !== ws) return ws.terminate()
    const heading = bytes.toString('utf8', 0, minus)
    const body = bytes.subarray(minus + 1)
    if (heading === 'world' && body.length < 180001) {
      lastBoard = world(JSON.parse(body.toString('utf8')))
      lastTime = performance.now()
      return
    }
    const parts = reply.exec(heading)
    if (!parts) return ws.terminate()
    const [, id, code] = parts
    const task = pending.get(id)
    if (!task) return
    if (code !== '200' || !live()) return finish(id, { status: code === '404' ? 404 : 503 })
    finish(id, { status: 200, data: exhibit(task.path, body) })
  }
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    if (req.url !== upgradePath || req.method !== 'GET' || req.headers.origin ||
        bus.clients.size >= 6 || req.headers.upgrade?.toLowerCase() !== 'websocket') return socket.destroy()
    bus.handleUpgrade(req, socket, head, ws => {
      const challenge = nonce(32)
      const limit = setTimeout(() => ws.terminate(), 6500).unref()
      ws.on('error', () => ws.terminate())
      ws.on('close', () => {
        clearTimeout(limit)
        if (current === ws) clear()
      })
      ws.once('message', (msg, binary) => {
        const proof = msg.toString('utf8')
        if (binary || !/^proof [A-Za-z0-9+/]{86}==$/.test(proof) ||
            !verify(null, Buffer.from('qiandengji/qideng-portal/v1/' + challenge), publicKey, Buffer.from(proof.slice(6), 'base64'))) {
          return ws.terminate()
        }
        clearTimeout(limit)
        current?.terminate()
        clear()
        current = ws
        ws.on('message', (bytes, binary) => {
          try { accept(ws, bytes, binary) } catch { ws.terminate() }
        })
        ws.send('ready')
      })
      ws.send('nonce ' + challenge)
    })
  })
  const clock = setInterval(() => {
    if (current?.readyState === WebSocket.OPEN) {
      if (lastBoard && !live()) current.terminate()
      else current.ping()
    }
  }, 14000).unref()

  async function resolve (path) {
    if (path === 'world') return live() ? { status: 200, data: lastBoard } : unavailable()
    if (!lookup.test(path)) return { status: 404 }
    if (!live()) return unavailable()
    if (performance.now() - latest > 1000) { latest = performance.now(); issued = 0 }
    if (pending.size >= 24 || ++issued > 36 || current.bufferedAmount > 32768) return { status: 429 }
    const id = nonce(12)
    return new Promise(resolve => {
      const timer = setTimeout(() => finish(id, unavailable()), 8500).unref()
      pending.set(id, { path, timer, resolve })
      current.send('get ' + id + ' ' + path, e => { if (e) finish(id, unavailable()) })
    })
  }
  function stop () {
    clearInterval(clock)
    for (const ws of bus.clients) ws.terminate()
    bus.close()
    clear()
  }
  return { resolve, stop }
}
