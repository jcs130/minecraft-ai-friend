'use strict'

// Receive only the current player's own packets. No auto-clicking or command execution.
// Pass prismarine-nbt from the same installation as the Mineflayer client.
function attach (bot, nbt, { home = false, guide = false } = {}) {
  const tiles = new Map()
  const wire = bot._client
  let current, manifest, deed, route, revision = 0
  function plain (obj) {
    if (!obj) return ''
    if (typeof obj === 'string') return obj.replace(/[\ue000-\uf8ff]/g, '')
    if (Array.isArray(obj)) return obj.map(plain).join('')
    if (typeof obj !== 'object') return ''
    const msg = obj.text ?? obj.contents ?? obj.description ?? obj.translate ?? ''
    return plain(msg) + plain(obj.extra)
  }
  function close () { current = null }
  function open (packet) {
    close()
    if (!packet.dialog?.data) return
    const d = nbt.simplify(packet.dialog.data)
    if (!d || !Array.isArray(d.actions) || d.actions.length > 128) return
    const text = (Array.isArray(d.body) ? d.body : [d.body]).map(plain).join('\n')
    const choices = d.actions.map(a => ({ label: plain(a.label), hint: plain(a.tooltip) }))
    const fields = (d.inputs || []).filter(x => x.type === 'minecraft:text').map(x => ({
      key: x.key, label: plain(x.label), limit: Math.min(4096, x.max_length ?? 32)
    }))
    current = { native: d, page: { revision: ++revision, title: plain(d.title), text, choices, fields } }
    bot.emit('qideng:page', structuredClone(current.page))
  }
  function select (rev, label, values = {}) {
    if (current?.page.revision !== rev) throw new Error('stale page')
    const actions = current.native.actions.filter(a => plain(a.label) === label)
    if (actions.length !== 1) throw new Error('select one exact label')
    const a = actions[0].action
    const id = a?.additions?.id
    if (a?.type !== 'minecraft:dynamic/custom' || a.id !== 'paper:dialog_click_callback' ||
        !Array.isArray(id) || id.length !== 4 || id.some(n => !Number.isInteger(n))) throw new Error('unrecognized action')
    const args = Object.create(null)
    args.id = nbt.intArray(id)
    for (const [key, value] of Object.entries(values)) {
      const field = current.page.fields.find(f => f.key === key)
      if (!field || key === 'id' || !/^[a-z][a-z0-9_]{0,31}$/.test(key) ||
          typeof value !== 'string' || value.length > field.limit) throw new Error('invalid input')
      args[key] = nbt.string(value)
    }
    // In 775/777 the custom dialog payload is a length-prefixed anonymous compound.
    // minecraft-data 3.120 still describes option<anonymousNbt> for this packet.
    if (![775, 777].includes(bot.protocolVersion) || wire.state !== 'play') throw new Error('unsupported dialog protocol')
    const name = Buffer.from(a.id, 'ascii')
    const tag = nbt.protos.big.createPacketBuffer('anonymousNbt', nbt.comp({ ...args }))
    if (tag.length > 16383) throw new Error('input too large')
    const size = tag.length < 128 ? [tag.length] : [(tag.length & 127) | 128, tag.length >> 7]
    close()
    wire.writeRaw(Buffer.concat([Buffer.from([0x44, name.length]), name, Buffer.from(size), tag]))
  }
  function map (msg) {
    const id = msg.itemDamage
    if (!Number.isInteger(id) || !msg.columns) return
    const { x, y, columns: w, rows: h, data } = msg
    if (![x, y, w, h].every(Number.isInteger) || x < 0 || y < 0 || w < 1 || h < 1 ||
        x + w > 128 || y + h > 128 || data?.length !== w * h) return
    let part = tiles.get(id)
    if (!part) part = { pixels: Buffer.alloc(128 * 128), seen: new Uint8Array(128 * 128), count: 0 }
    tiles.delete(id)
    if (tiles.size >= 64) tiles.delete(tiles.keys().next().value)
    tiles.set(id, part)
    for (let dy = 0, k = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) {
      const n = (y + dy) * 128 + x + dx
      part.pixels[n] = data[k++]
      if (!part.seen[n]) { part.seen[n] = 1; part.count++ }
    }
    if (part.count === 16384) bot.emit('qideng:tile', id)
  }
  const lessons = ['claim', 'unpack', 'light', 'plant', 'return', 'greet', 'board']
  function homePage (data) {
    deed = null
    if (!Buffer.isBuffer(data) || data.length > 2048) return
    let d
    try { d = JSON.parse(data.toString('utf8')) } catch { return }
    if (d?.edition !== 1 || typeof d.quiet !== 'boolean' || typeof d.world !== 'string' ||
        !/^[a-z0-9_.-]{1,64}:[a-z0-9_/.-]{1,128}$/.test(d.world) ||
        typeof d.instruction !== 'string' || d.instruction.length > 250 ||
        !Array.isArray(d.done) || d.done.length > lessons.length ||
        d.done.some((k, i) => !lessons.includes(k) || (i && lessons.indexOf(d.done[i - 1]) >= lessons.indexOf(k))) ||
        (lessons.find(k => !d.done.includes(k)) ?? 'complete') !== d.next ||
        (d.done.length > 0 && d.done[0] !== 'claim') || Boolean(d.deed) !== (d.done.length > 0)) return
    const result = { edition: 1, world: d.world, quiet: d.quiet, next: d.next, instruction: d.instruction, done: d.done }
    if (d.deed) {
      const { address, plan, world, gate, low, high, barrel, bench } = d.deed
      if (world !== 'qideng:homestead' || typeof address !== 'string' || !/^樱渡里 [1-9]\d{0,4} 号$/.test(address) ||
          !['SAKURA', 'BAMBOO', 'PINE', 'FIELD'].includes(plan) ||
          ![gate, low, high, barrel, bench].every(pt => Array.isArray(pt) && pt.length === 3 &&
            pt.every(v => Number.isSafeInteger(v) && Math.abs(v) < 4096))) return
      const [x, y, z] = gate
      const at = (pt, dx, dy, dz) => pt[0] === x + dx && pt[1] === dy && pt[2] === z + dz
      if (y !== 65 || (x - 8) % 64 || (z - 31) % 64 ||
          !at(low, -20, 48, -43) || !at(high, 19, 319, -4) ||
          !at(barrel, -2, 65, -3) || !at(bench, 2, 65, -3)) return
      result.deed = { address, plan, world, gate, low, high, barrel, bench }
    }
    deed = result
    bot.emit('qideng:home', structuredClone(result))
  }
  // Optional owner-only footpath. A suggested next position never authorizes movement.
  // Treat a missed refresh as a stop, even across a paused game tick or dimension change.
  const now = () => Number(process.hrtime.bigint() / 1000000n)
  function routePage (data) {
    route = null
    if (!Buffer.isBuffer(data) || data.length >= 2048) return
    let v
    try { v = JSON.parse(data.toString('utf8')) } catch { return }
    if (v?.schema !== 1) return
    if (v.active === false) {
      bot.emit('qideng:guide', null)
      return
    }
    const point = p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite) &&
      Math.abs(p[0]) < 30000000 && Math.abs(p[2]) < 30000000 && p[1] >= -64 && p[1] < 320
    if (v.active !== true || v.ttlTicks !== 26 ||
        !['minecraft:overworld', 'qideng:homestead', 'qideng:sky'].includes(v.world) ||
        !['waypoint', 'resident', 'district'].includes(v.kind) ||
        (v.kind === 'waypoint' ? v.role !== undefined : typeof v.role !== 'string' || !/^[a-z0-9]{2,8}$/.test(v.role)) ||
        typeof v.title !== 'string' || !v.title || v.title.length > 96 || /[\u0000-\u001f\u007f]/.test(v.title) ||
        !point(v.target) || !v.target.every(Number.isInteger) ||
        !Array.isArray(v.next) || v.next.length > 8) return
    for (const [i, step] of v.next.entries()) {
      if (!point(step) || !Number.isInteger(step[0] - 0.5) || !Number.isInteger(step[2] - 0.5) ||
          !Number.isInteger(step[1] * 16)) return
      if (!i) continue
      const prev = v.next[i - 1]
      const dx = Math.abs(step[0] - prev[0])
      const dz = Math.abs(step[2] - prev[2])
      const dy = Math.abs(step[1] - prev[1])
      if (Math.max(dx, dz) !== 1 || dy > 1 || (dx && dz && dy)) return
    }
    const result = { world: v.world, kind: v.kind, title: v.title, target: v.target, next: v.next, ttlTicks: v.ttlTicks }
    if (v.role !== undefined) result.role = v.role
    route = { value: result, expires: now() + result.ttlTicks * 50 }
    bot.emit('qideng:guide', structuredClone(result))
  }
  function describe ({ channel, data }) {
    if (channel === 'qideng:guide' && guide === true) return routePage(data)
    if (channel === 'qideng:home' && home === true) return homePage(data)
    if (channel !== 'qideng:album' || !Buffer.isBuffer(data) || data.length > 8192) return
    manifest = null
    let d
    try { d = JSON.parse(data.toString('utf8')) } catch { return }
    if (d?.edition !== 1 || typeof d.caption !== 'string' || d.caption.length > 256 ||
        !Array.isArray(d.maps) || ![1, 4].includes(d.maps.length) ||
        d.maps.some(k => !Number.isSafeInteger(k) || k < 0) ||
        new Set(d.maps).size !== d.maps.length || !Array.isArray(d.palette) ||
        d.palette.length < 200 || d.palette.length > 256 || !d.palette.every(Number.isInteger)) return
    manifest = d
    bot.emit('qideng:album', d.caption)
  }
  function image () {
    if (!manifest || manifest.maps.some(k => tiles.get(k)?.count !== 16384)) return null
    const n = Math.sqrt(manifest.maps.length)
    const width = n * 128
    const rgba = Buffer.alloc(width * width * 4)
    for (const [i, id] of manifest.maps.entries()) {
      const b = tiles.get(id).pixels
      const start = Math.floor(i / n) * width * 128 + i % n * 128
      for (let j = 0; j < b.length; j++) {
        const index = 4 * (start + (j >> 7) * width + (j & 127))
        const rgb = manifest.palette[b[j]]
        if (rgb == null) return null
        rgba[index] = rgb >> 16
        rgba[index + 1] = rgb >> 8
        rgba[index + 2] = rgb
        rgba[index + 3] = rgb >>> 24
      }
    }
    return { width, height: width, rgba, caption: manifest.caption, maps: [...manifest.maps] }
  }
  function subscribe () {
    const channels = ['qideng:album']
    if (home === true) channels.push('qideng:home')
    if (guide === true) channels.push('qideng:guide')
    // Some versions of minecraft-protocol add an absolute offset twice when writing
    // a third cstring. The server accepts incremental registrations on the same socket.
    if (wire.state === 'play') {
      for (const name of channels) wire.writeChannel('minecraft:register', [name])
    }
  }
  if (wire.state === 'play') subscribe()
  else bot.once('spawn', subscribe)
  wire.on('custom_payload', describe)
  function clear () { manifest = null; deed = null; route = null; close(); tiles.clear() }
  wire.on('map', map)
  wire.on('show_dialog', open)
  wire.on('clear_dialog', close)
  wire.on('respawn', clear)
  bot.on('end', clear)
  return {
    guide () {
      if (!route || now() >= route.expires) { route = null; return null }
      return structuredClone(route.value)
    },
    home: () => deed ? structuredClone(deed) : null,
    page: () => current ? structuredClone(current.page) : null,
    select,
    image,
    ids: () => [...tiles.keys()].filter(k => tiles.get(k).count === 16384),
    pixels (id) {
      const part = tiles.get(id)
      return part?.count === 16384 ? Buffer.from(part.pixels) : null
    },
    detach () {
      clear()
      bot.off('spawn', subscribe)
      wire.off('custom_payload', describe)
      wire.off('map', map)
      wire.off('show_dialog', open)
      wire.off('clear_dialog', close)
      wire.off('respawn', clear)
      bot.off('end', clear)
    }
  }
}

module.exports = { attach }
