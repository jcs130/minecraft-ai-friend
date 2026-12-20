// This is a fresh key pair, valid only for this in-memory receiver.
import { generateKeyPairSync } from 'node:crypto'
import { readFileSync, writeFileSync, realpathSync } from 'node:fs'
import { basename, join } from 'node:path'
import { portal } from '../server.mjs'

const root = realpathSync(process.argv[2])
if (!basename(root).startsWith('qd-') || !readFileSync(join(root, 'server.properties'), 'utf8').split(/\r?\n/).includes('server-ip=127.0.0.1')) {
  throw new Error('Use a disposable loopback server')
}
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const key = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
const receiver = portal(key, process.argv.includes('--pages') ? undefined : new Map())
const config = join(root, 'plugins', 'QidengGuild')
writeFileSync(join(config, 'portal.pk8'), privateKey.export({ format: 'der', type: 'pkcs8' }), { flag: 'wx', mode: 0o600 })
receiver.server.listen(0, '127.0.0.1', () => {
  const port = receiver.server.address().port
  writeFileSync(join(config, 'lab-portal.port'), String(port), { flag: 'wx' })
  console.log('PORTAL LAB', port)
})
process.stdin.on('end', receiver.stop)
process.stdin.resume()
setTimeout(() => receiver.stop(), 12 * 60 * 1000).unref()
