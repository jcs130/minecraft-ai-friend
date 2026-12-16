'use strict'

// Receive only the current player's own packets. No auto-clicking or command execution.
// Pass prismarine-nbt from the same installation as the Mineflayer client.
function attach (bot, nbt) {
  const tiles = new Map()
  const wire = bot._client
  let current, manifest, revision = 0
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
  function describe ({ channel, data }) {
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
    if (wire.state === 'play') wire.writeChannel('minecraft:register', ['qideng:album'])
  }
  if (wire.state === 'play') subscribe()
  else bot.once('spawn', subscribe)
  wire.on('custom_payload', describe)
  function clear () { manifest = null; close(); tiles.clear() }
  wire.on('map', map)
  wire.on('show_dialog', open)
  wire.on('clear_dialog', close)
  wire.on('respawn', clear)
  bot.on('end', clear)
  return {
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
