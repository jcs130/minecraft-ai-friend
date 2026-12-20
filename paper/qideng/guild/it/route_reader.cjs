'use strict'

const { EventEmitter } = require('node:events')
const assert = require('node:assert/strict')
const { attach } = require('../mineflayer/reader.cjs')

async function exercise () {
  const bot = new EventEmitter()
  const wire = bot._client = new EventEmitter()
  const base = {
    schema: 1, active: true, kind: 'resident', role: 'r01', world: 'minecraft:overworld', title: '找木槿',
    ttlTicks: 26, target: [4, 71, 5], next: [[-0.5, 71, 3.5], [0.5, 71, 4.5], [1.5, 71.5, 4.5]]
  }
  const send = d => wire.emit('custom_payload', { channel: 'qideng:guide', data: Buffer.isBuffer(d) ? d : Buffer.from(JSON.stringify(d)) })
  let registered = []
  wire.state = 'play'
  wire.writeChannel = (ch, values) => { assert.equal(ch, 'minecraft:register'); assert.equal(values.length, 1); registered.push(...values) }
  const off = attach(bot)
  send(base)
  assert.equal(off.guide(), null)
  off.detach()
  registered = []
  const reader = attach(bot, null, { home: true, guide: true })
  assert.deepEqual(registered, ['qideng:album', 'qideng:home', 'qideng:guide'])
  let updates = 0
  bot.on('qideng:guide', value => { updates++; if (value) value.next.length = 0 })
  send({ ...base, uuid: 'injected', cmd: '/stop' })
  assert.equal(updates, 1)
  assert.equal(reader.guide().uuid, undefined)
  assert.equal(reader.guide().cmd, undefined)
  const view = reader.guide()
  view.next.length = 0
  assert.deepEqual(reader.guide().next, base.next)
  for (const invalid of [
    { schema: 2 }, { world: 'elsewhere' }, { target: [1, 2, 32000001] }, { role: '@someone' },
    { next: [[2, 71, 1]] }, { next: [[1.5, 71, 1.5], [2.5, 72, 2.5]] },
    { next: [[1.5, 71, 1.5], [3.5, 71, 1.5]] }, { next: Array(9).fill([1.5, 71, 1.5]) },
    { ttlTicks: 2600 }, { title: '\u0000' }, { kind: 'player' }, { kind: 'waypoint' }
  ]) {
    send({ ...base, ...invalid })
    assert.equal(reader.guide(), null)
  }
  send(Buffer.alloc(2049))
  send(Buffer.from('not-json'))
  assert.equal(updates, 1)
  send({ ...base, kind: 'district', next: [] })
  assert.equal(reader.guide().kind, 'district')
  wire.emit('respawn')
  assert.equal(reader.guide(), null)
  send(base)
  send({ active: false, schema: 1 })
  assert.equal(reader.guide(), null)
  send(base)
  await new Promise(resolve => setTimeout(resolve, 1350))
  assert.equal(reader.guide(), null)
  reader.detach()
  send(base)
  assert.equal(reader.guide(), null)
  console.log('PASS reader opt-in, safe coordinates, role and dimension, snapshots, expiry, explicit stop, detach')
}

exercise().catch(e => { console.error(e); process.exitCode = 1 })
