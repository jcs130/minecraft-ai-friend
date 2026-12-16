'use strict'

// Only the temporary loopback fixture started by mine.py, never a deployed identity.
const { createRequire } = require('node:module')
const { createInterface } = require('node:readline')
const path = require('node:path')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { attach } = require('../mineflayer/reader.cjs')
const [home, edition, port] = process.argv.slice(2)
const dep = createRequire(path.join(home, 'package.json'))
const client = dep('mineflayer')
const nbt = dep('prismarine-nbt')
const input = createInterface({ input: process.stdin })
const lines = input[Symbol.asyncIterator]()
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const wait = async (match, description, timeout = 18000) => {
  const t = Date.now()
  while (!match()) {
    if (Date.now() - t > timeout) throw new Error('timeout ' + description)
    await delay(75)
  }
}
let bot, password
function out (line) {
  console.log('MINE ' + line)
}
function fail (err) {
  const s = (err?.stack || String(err)).replaceAll(password || '\0', '<lab>').slice(0, 400)
  out('FAIL ' + s.replace(/\r?\n/g, ' '))
  process.exit(1)
}
process.on('uncaughtException', fail)
process.on('unhandledRejection', fail)

async function main () {
  assert.ok(['26.1', '26.3'].includes(edition) && Number(port) > 1024)
  password = (await lines.next()).value
  assert.ok(/^[0-9a-zA-Z]{22}$/.test(password))
  const version = dep('mineflayer/package.json').version
  out('library ' + version + ' ' + edition)
  bot = client.createBot({ host: '127.0.0.1', port: Number(port), auth: 'offline', username: 'QdCity', version: edition, hideErrors: true })
  let verified = false
  let joined = false
  let register = false
  let done = false
  bot.on('error', fail)
  bot.on('kicked', reason => fail(new Error('disconnected ' + JSON.stringify(reason).slice(0, 190))))
  bot.on('end', () => { if (!done) fail(new Error('unexpected disconnect')) })
  bot.on('spawn', () => { joined = true; out('SPAWN') })
  bot.on('messagestr', msg => {
    if (msg.includes('首次 /register')) register = true
    if (msg.includes('验证通过')) verified = true
  })
  const reader = attach(bot, nbt)
  bot.on('qideng:page', p => out('page ' + p.title))
  await wait(() => register && joined, 'spawn and registration prompt', 32000)
  bot.chat('/register ' + password + ' ' + password)
  await wait(() => verified, 'verified')
  out('READY')
  assert.equal((await lines.next()).value, 'WALL')
  await delay(2600)
  bot.chat('阿莉娅，萌萌的照片在哪')
  await wait(() => reader.page()?.title === '雨夜里的公会', 'caption')
  const page = reader.page()
  assert.ok(page.text.includes('萌萌') && page.text.includes('睡莲') && page.choices.some(x => x.label === '看旧物'))
  await wait(() => reader.ids().length >= 4, 'visible map pixels')
  await wait(() => reader.image() != null, 'album')
  const plate = reader.image()
  assert.ok(plate.caption.includes('萌萌') && plate.width === 256 && plate.height === 256)
  assert.ok(plate.rgba.length === 262144 && plate.rgba.filter((_, i) => i % 4 === 3).every(n => n === 255))
  out('RGBA ' + crypto.createHash('sha256').update(plate.rgba).digest('hex'))
  const prints = Object.fromEntries(reader.ids().map(id => [id, crypto.createHash('sha256').update(reader.pixels(id)).digest('hex')]))
  out('MAPS ' + JSON.stringify(prints))
  reader.select(page.revision, '看旧物')
  assert.throws(() => reader.select(page.revision, '看旧物'))
  await wait(() => reader.page()?.title === '西墙旧物', 'exhibition')
  const v = reader.page()
  assert.ok(v.text.includes('萌萌') && v.text.includes('夜空之弦') && !v.choices.some(c => c.label.includes('木桶')))
  reader.detach()
  done = true
  bot.quit()
  await delay(450)
  out('PASS')
  process.exit(0)
}
main().catch(fail)
