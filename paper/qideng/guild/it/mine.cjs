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
const pass = []
function out (line) {
  console.log('MINE ' + line)
}
function fail (err) {
  const s = pass.reduce((t, key) => t.replaceAll(key, '<lab>'), err?.stack || String(err)).slice(0, 400)
  out('FAIL ' + s.replace(/\r?\n/g, ' '))
  process.exit(1)
}
process.on('uncaughtException', fail)
process.on('unhandledRejection', fail)

async function connect (name) {
  assert.ok(['26.1', '26.3'].includes(edition) && Number(port) > 1024)
  const password = (await lines.next()).value
  pass.push(password)
  assert.ok(/^[0-9a-zA-Z]{22}$/.test(password))
  const version = dep('mineflayer/package.json').version
  out('library ' + version + ' ' + edition)
  const bot = client.createBot({ host: '127.0.0.1', port: Number(port), auth: 'offline', username: name, version: edition, hideErrors: true })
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
  const reader = attach(bot, nbt, { home: process.argv[5] === 'garden', guide: process.argv[5] === 'garden' })
  const owner = name === 'QdCity'
  const observations = new Set()
  bot.on('qideng:page', p => {
    if (!owner) assert.ok(!/萌萌|睡莲|雨夜里的公会|原位清单/.test(JSON.stringify(p)))
    out(name + ' page ' + p.title)
  })
  bot.on('qideng:tile', id => observations.add(hash(reader.pixels(id))))
  bot.on('qideng:album', label => {
    if (!owner) assert.ok(!/萌萌|睡莲|雨夜里的公会/.test(label))
  })
  await wait(() => register && joined, 'spawn and registration prompt', 32000)
  assert.equal(reader.home(), null)
  assert.equal(reader.guide(), null)
  bot.chat('/register ' + password + ' ' + password)
  await wait(() => verified, 'verified')
  return {
    bot, reader, owner, observations,
    async stop () {
      reader.detach()
      done = true
      bot.quit()
      await delay(1300)
    }
  }
}
const hash = data => crypto.createHash('sha256').update(data).digest('hex')

async function wall ({ bot, reader, owner }) {
  await delay(1400)
  bot.chat('阿莉娅，我的相册在哪')
  const expected = owner ? '雨夜里的公会' : '我的相册'
  await wait(() => reader.page()?.title === expected, 'album label')
  const page = reader.page()
  if (owner) assert.ok(page.text.includes('萌萌') && page.text.includes('睡莲'))
  else assert.ok(page.text.includes('自己的照片'))
  await wait(() => reader.image() != null, 'album')
  const plate = reader.image()
  assert.ok(plate.caption === expected && plate.width === 256 && plate.height === 256)
  assert.ok(plate.rgba.length === 262144 && plate.rgba.filter((_, i) => i % 4 === 3).every(n => n === 255))
  const digest = hash(plate.rgba)
  const tiles = plate.maps.map(id => hash(reader.pixels(id)))
  reader.select(page.revision, '看旧物')
  assert.throws(() => reader.select(page.revision, '看旧物'))
  await wait(() => reader.page()?.title === '西墙旧物', 'exhibition')
  const v = reader.page()
  assert.ok(v.text.includes('夜空之弦') && v.choices.some(c => c.label.includes('木桶')) === owner)
  return { digest, maps: plate.maps, tiles }
}

async function main () {
  const a = await connect('QdCity')
  out('ONE')
  const b = await connect('QdOther')
  out('READY')
  if (process.argv[5] === 'companion') {
    assert.equal((await lines.next()).value, 'COMPANION')
    await require('../../agents/it/companion.cjs')({ a, b, out, wait, delay, assert })
    await b.stop()
    await a.stop()
    out('COMPANION_COMPLETE')
    process.exit(0)
  }
  if (process.argv[5] === 'garden') {
    assert.equal((await lines.next()).value, 'GARDEN')
    await require('./garden.cjs')({ a, b, out, wait, lines, delay, assert, dep })
    await b.stop()
    await a.stop()
    out('GARDEN_COMPLETE')
    process.exit(0)
  }
  if (['studio', 'site'].includes(process.argv[5])) {
    await require('./studio.cjs')({ a, b, out, wait, hash, lines, delay, assert })
    await a.stop()
    await b.stop()
    out('PASS')
    process.exit(0)
  }
  assert.equal((await lines.next()).value, 'WALL')
  await delay(2600)
  const [mine, cover] = await Promise.all([wall(a), wall(b)])
  assert.equal(mine.digest, '71aa0b98f5ac3fbd12f42f04db872ff7a066e3bfd8a3a42f005baec7612fe948')
  assert.notEqual(mine.digest, cover.digest)
  assert.equal(cover.digest, 'c52a729371422458723166261ddd1913f7aa361786b31b409eb52a9d8532f97f')
  assert.deepEqual(mine.maps, cover.maps)
  assert.equal(new Set(mine.tiles).size, 4)
  out('MAPS ' + JSON.stringify(mine.maps))
  out('COVER ' + cover.digest)
  await a.stop()
  await delay(1700)
  assert.equal(hash(b.reader.image().rgba), cover.digest)
  assert.ok(!mine.tiles.some(id => b.observations.has(id)))
  await b.stop()
  out('PASS')
  process.exit(0)
}
main().catch(fail)
