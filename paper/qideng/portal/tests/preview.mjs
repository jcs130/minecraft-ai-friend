/** Preview one synthetic public projection under the same rules as the website, without any credentials. */
import { portal } from '../server.mjs'
import WebSocket from 'ws'
import { generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, dirname } from 'node:path'

const file = process.argv[2]
if (basename(file) !== 'public-board.json' || !basename(dirname(file)).startsWith('qd-')) throw new Error('Need lab projection')
const board = JSON.parse(readFileSync(file, 'utf8'))
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const receiver = portal(publicKey.export({ format: 'der', type: 'spki' }).toString('base64'))
receiver.server.listen(0, '127.0.0.1', () => {
  const port = receiver.server.address().port
  const ws = new WebSocket('ws://127.0.0.1:' + port + '/api/v1/internal/qideng/live')
  const send = () => ws.send(Buffer.from('world\n' + JSON.stringify(board)))
  ws.on('message', data => {
    const [op, id, item] = data.toString().split(' ')
    if (op === 'nonce') ws.send('proof ' + sign(null, Buffer.from('qiandengji/qideng-portal/v1/' + id), privateKey).toString('base64'))
    else if (op === 'ready') {
      send()
      setInterval(send, 9000).unref()
      console.log('PREVIEW', port)
    } else if (op === 'get' && /^(?:gallery|library)\/1$/.test(item)) {
      ws.send(Buffer.from('reply ' + id + ' 200\n' + JSON.stringify({ items: [], total: 0, page: 1, pages: 0 })))
    }
  })
})
process.stdin.on('end', receiver.stop)
process.stdin.resume()
setTimeout(receiver.stop, 600000).unref()
