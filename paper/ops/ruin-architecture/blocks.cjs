'use strict';
// Build-time only. Resolve the installed offline 1.21.1 block registry. Nothing is downloaded.
const fs = require('node:fs')
const data = require('minecraft-data')('1.21.1')
const Block = require('prismarine-block')('1.21.1')
if (data.version.version !== 767) throw new Error('wrong protocol')
const blocks = Object.create(null)
for (const def of data.blocksArray) {
  const base = Block.fromStateId(def.defaultState)
  const defaults = base.getProperties()
  const props = Object.fromEntries(Object.keys(defaults).map(k => [k, new Set()]))
  for (let id = def.minStateId; id <= def.maxStateId; id++) {
    for (const [k, v] of Object.entries(Block.fromStateId(id).getProperties())) props[k].add(String(v))
  }
  blocks[def.name] = {
    defaults: Object.fromEntries(Object.entries(defaults).map(([k,v]) => [k, String(v)])),
    values: Object.fromEntries(Object.entries(props).map(([k,v]) => [k, Array.from(v)])),
    full: base.shapes.some(shape => shape.join(',') === '0,0,0,1,1,1'),
    collides: base.shapes.length > 0, light: def.emitLight
  }
}
fs.writeFileSync(process.argv[2], JSON.stringify({ protocol: 767, blocks }), {flag:'wx'})
console.log('1.21.1 physical block states:', Object.keys(blocks).length)
