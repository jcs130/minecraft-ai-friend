'use strict'

// No network, no Minecraft install. Deliver exactly the one-way channel payloads.
const { EventEmitter } = require('node:events')
const assert = require('node:assert/strict')
const { attach } = require('../mineflayer/reader.cjs')
const card = {
  edition: 1, world: 'qideng:homestead', quiet: false, next: 'light',
  instruction: '往前走进院子。', done: ['claim', 'unpack', 'plant'],
  deed: {
    address: '樱渡里 5 号', plan: 'SAKURA', world: 'qideng:homestead',
    gate: [-56, 65, 95], low: [-76, 48, 52], high: [-37, 319, 91],
    barrel: [-58, 65, 92], bench: [-54, 65, 92]
  }
}
const bot = new EventEmitter()
const wire = bot._client = new EventEmitter()
const send = data => wire.emit('custom_payload', {
  channel: 'qideng:home', data: Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data))
})
let registered = []
wire.state = 'play'
wire.writeChannel = (channel, values) => { assert.equal(channel, 'minecraft:register'); assert.equal(values.length, 1); registered.push(...values) }
const silent = attach(bot)
assert.deepEqual(registered, ['qideng:album'])
send(card)
assert.equal(silent.home(), null)
silent.detach()
registered = []
const reader = attach(bot, null, { home: true })
assert.deepEqual(registered, ['qideng:album', 'qideng:home'])
let updates = 0
bot.on('qideng:home', d => { updates++; d.quiet = true })
send({ ...card, extra: 'ignore this' })
assert.deepEqual(reader.home(), card)
reader.home().deed.gate[0]++
assert.deepEqual(reader.home(), card)
for (const bad of [
  Buffer.alloc(2049), Buffer.from('['), null, { ...card, world: null },
  { ...card, edition: 2 }, { ...card, done: [] },
  { ...card, done: ['claim', 'claim'] }, { ...card, done: ['unpack', 'claim'] },
  { ...card, next: 'complete' }, { ...card, next: '/give' },
  { ...card, deed: null }, { ...card, deed: { ...card.deed, plan: 'unknown' } },
  { ...card, deed: { ...card.deed, low: [-76, 47, 52] } },
  { ...card, deed: { ...card.deed, barrel: [-55, 65, 92] } }
]) {
  send(bad)
  assert.equal(reader.home(), null)
}
assert.equal(updates, 1)
const first = { edition: 1, world: 'minecraft:overworld', quiet: false, done: [], next: 'claim', instruction: '请选房。' }
for (const how of ['respawn', 'end']) {
  send(first)
  assert.deepEqual(reader.home(), first)
  if (how === 'end') bot.emit('end')
  else wire.emit('respawn')
  assert.equal(reader.home(), null)
}
reader.detach()
send(card)
assert.equal(updates, 3)
assert.equal(wire.listenerCount('custom_payload'), 0)
console.log('PASS opt-in, reordered progress, negative coordinates, immutable copies, malformed data, lifecycle')
