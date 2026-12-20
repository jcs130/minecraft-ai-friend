'use strict'

// Synthetic new accounts, the actual native reader, unmodified Mineflayer controls.
// Neither coordinates nor a home action are supplied by the test server console.
module.exports = async ({ a, b, out, wait, delay, assert, dep }) => {
  const { Vec3 } = dep('vec3')
  const progress = new Set()
  a.bot.on('messagestr', value => {
    const m = /安家\s+(\d) \/ 7/.exec(value)
    if (m && value.includes('完成')) progress.add(Number(m[1]))
  })
  let leaked = false
  b.bot.on('messagestr', value => {
    if (value.includes('樱渡里 2 号') || value.includes('木槿你好')) leaked = true
  })
  async function page (s, token, rev = 0) {
    await wait(() => (s.reader.page()?.revision || 0) > rev && s.reader.page()?.title.includes(token), token)
    return s.reader.page()
  }
  async function choose (s, label, token) {
    const old = s.reader.page()
    assert.ok(old?.choices.some(c => c.label === label), 'no ' + label)
    await delay(330)
    s.reader.select(old.revision, label)
    if (token) return page(s, token, old.revision)
  }
  async function read (s, token) {
    await delay(1100)
    const rev = s.reader.page()?.revision || 0
    s.bot.chat('/house')
    return page(s, token, rev)
  }
  const here = bot => bot.entity.position
  const horizontal = (bot, x, z) => Math.hypot(here(bot).x - x, here(bot).z - z)
  async function walk (bot, x, z, radius) {
    const goal = new Vec3(x, here(bot).y + 1.5, z)
    await bot.lookAt(goal, true)
    bot.setControlState('forward', true)
    try {
      await wait(() => horizontal(bot, x, z) < radius, 'reach local position', 6200)
    } finally {
      bot.clearControlStates()
    }
    await delay(570)
  }
  async function claim (s, style) {
    await wait(() => s.reader.home()?.next === 'claim', 'authenticated opt-in guide')
    assert.deepEqual(s.reader.home().done, [])
    const page = await read(s, '初到樱渡里')
    assert.ok(page.choices.length >= 6 && page.text.includes('40 × 40'))
    const card = await choose(s, style, '入住')
    assert.ok(card.text.includes('不换地') && card.text.includes('路人也看得见'))
    await choose(s, '确认入住并前往')
    assert.throws(() => s.reader.select(card.revision, '确认入住并前往'))
    await wait(() => Math.abs(here(s.bot).y - 65) < 0.2 && Math.abs(here(s.bot).z) > 10, 'trip', 30000)
    await delay(2200)
    const first = await read(s, '安家 1 / 7')
    assert.ok(first.text.includes('打开门廊木桶'))
    const title = await choose(s, '查看地契', '地契')
    const found = /门廊\s+(-?\d+)\s+65\s+(-?\d+)/.exec(title.text)
    assert.ok(found, 'gate shown on deed')
    const [x, z] = found.slice(1).map(Number)
    assert.ok(horizontal(s.bot, x + 0.5, z + 0.5) < 0.6)
    await wait(() => s.reader.home()?.next === 'unpack' && s.reader.home()?.world === 'qideng:homestead', 'private guide')
    const { deed } = s.reader.home()
    assert.deepEqual(deed.gate, [x, 65, z])
    assert.ok(title.text.includes(deed.address))
    assert.equal(deed.plan, style === '竹影小院' ? 'BAMBOO' : 'FIELD')
    return { x, z, deed }
  }
  await wait(() => a.reader.guide()?.kind === 'resident' && b.reader.guide()?.kind === 'resident', 'two real resident guides', 21000)
  const path = a.reader.guide()
  assert.equal(path.world, 'minecraft:overworld')
  assert.match(path.role, /^r0[1-4]$/)
  assert.ok(path.next.length <= 8)
  assert.ok(!Object.hasOwn(path, 'uuid'))
  a.bot.chat('木槿在哪')
  await wait(() => a.reader.guide()?.title === '找木槿', 'named guide')
  assert.equal(a.reader.guide().role, 'r01')
  assert.notEqual(b.reader.guide()?.title, '找木槿')
  out('PASS private guide, named public role and isolated bystander')
  const [{ x, z, deed }, other] = await Promise.all([claim(a, '竹影小院'), claim(b, '留白空庭')])
  await wait(() => [a, b].every(s => s.reader.guide()?.world === 'qideng:homestead'), 'barrel markers')
  assert.deepEqual(a.reader.guide().target, deed.barrel)
  assert.deepEqual(b.reader.guide().target, other.deed.barrel)
  assert.ok(Math.abs(x - other.x) >= 64 || Math.abs(z - other.z) >= 64)
  await choose(b, '返回家园', '安家')
  const quiet = await choose(b, '暂停引导', '安家')
  assert.ok(quiet.text.includes('已暂停'))
  await wait(() => b.reader.home()?.quiet, 'quiet on this connection')
  assert.equal(a.reader.home().quiet, false)
  out('PASS homes; two real accounts, independent titles and quiet mode, private guides agree with deeds')
  const { bot } = a
  const at = (dx, dy, dz) => bot.blockAt(new Vec3(x + dx, 65 + dy, z + dz))
  const up = new Vec3(0, 1, 0)
  const locker = bot.blockAt(new Vec3(...deed.barrel))
  assert.equal(locker?.name, 'barrel')
  const chest = await bot.openContainer(locker, new Vec3(0, 0, 1))
  await wait(() => chest.containerItems().some(i => i.name === 'wheat_seeds'), 'barrel')
  for (const kind of ['torch', 'wheat_seeds']) {
    const item = chest.containerItems().find(i => i.name === kind)
    assert.equal(item.count, 8)
    await chest.withdraw(item.type, null, 8)
  }
  chest.close()
  await delay(450)
  await wait(() => progress.has(2) && a.reader.home()?.next === 'light', 'open proof')
  out('PASS private starter barrel, ordinary inventory transfers')
  await walk(bot, x + 0.5, z - 2.7, 0.85)
  const place = async (name, dx, dz, kind) => {
    const item = bot.inventory.items().find(i => i.name === name)
    assert.equal(item?.count, 8)
    await bot.equip(item, 'hand')
    await delay(360)
    const floor = at(dx, -1, dz)
    assert.ok(floor && at(dx, 0, dz)?.name === 'air')
    assert.ok([x + dx, 65, z + dz].every((v, i) => v >= deed.low[i] && v <= deed.high[i]))
    await bot.placeBlock(floor, up)
    await wait(() => at(dx, 0, dz)?.name === kind, kind)
    await wait(() => bot.inventory.items().find(i => i.name === name)?.count === 7, name + ' inventory confirmation', 3800)
  }
  await place('torch', 0, -5, 'torch')
  await wait(() => progress.has(3) && a.reader.home()?.next === 'plant', 'light proof')
  await place('wheat_seeds', -2, -5, 'wheat')
  await wait(() => progress.has(4) && a.reader.home()?.next === 'return', 'seed proof')
  out('PASS walked, equipped, placed and planted, each stack 8 to 7')
  bot.chat('/spawn')
  await wait(() => progress.has(5) && a.reader.home()?.next === 'greet', 'station')
  await delay(2600)
  assert.ok(horizontal(bot, 0.5, 0.5) < 1)
  // Follow only the name selected by this bot. There are no resident coordinates in this test.
  // A route packet is a suggestion. Recheck the nearby blocks in this bot's own loaded view.
  bot.chat('木槿在哪')
  const match = () => {
    const route = a.reader.guide()
    return route?.kind === 'resident' && route.role === 'r01' && route.title === '找木槿' &&
      route.world === 'minecraft:overworld' ? route : null
  }
  await wait(() => match()?.next.length, 'a current route to the named pharmacist')
  let footsteps = 0
  const start = here(bot).clone()
  for (let i = 0; i < 25; i++) {
    await wait(match, 'fresh public role')
    const r = match()
    if (horizontal(bot, r.target[0] + 0.5, r.target[2] + 0.5) <= 3.5 && Math.abs(here(bot).y - r.target[1]) < 1) break
    const step = r.next.find(([sx, , sz]) => horizontal(bot, sx, sz) > 0.65)
    if (!step) { await delay(350); continue }
    const [sx, sy, sz] = step
    assert.ok(horizontal(bot, sx, sz) <= 2.5 && Math.abs(sy - here(bot).y) < 0.13, 'short level step')
    const at = new Vec3(sx, sy, sz).floored()
    const under = bot.blockAt(at.offset(0, -1, 0))
    assert.ok(under?.boundingBox === 'block' && !['magma_block', 'campfire', 'cactus'].includes(under.name))
    for (const dy of [0, 1]) {
      const block = bot.blockAt(at.offset(0, dy, 0))
      assert.ok(block && ['air', 'short_grass', 'tall_grass', 'dandelion', 'poppy'].includes(block.name), 'known empty step')
    }
    await walk(bot, sx, sz, 0.43)
    footsteps++
  }
  assert.ok(footsteps >= 1 && here(bot).distanceTo(start) > 1)
  const finish = match()
  assert.ok(finish && horizontal(bot, finish.target[0] + 0.5, finish.target[2] + 0.5) < 4)
  out('PASS followed ' + footsteps + ' personal route steps to a moving resident')
  bot.chat('木槿你好')
  await wait(() => progress.has(6) && a.reader.home()?.next === 'board', 'nearby greeting')
  await read(a, '安家 6 / 7')
  await choose(a, '翻开委托', '公会委托')
  await wait(() => progress.has(7) && a.reader.home()?.next === 'complete', 'real jobs')
  assert.equal(leaked, false)
  bot.chat('/house go')
  await wait(() => horizontal(bot, x + 0.5, z + 0.5) < 0.6, 'return')
  await delay(1800)
  assert.equal(at(0, 0, -5).name, 'torch')
  assert.equal(at(-2, 0, -5).name, 'wheat')
  await wait(() => a.reader.home()?.world === deed.world, 'confirmed world')
  assert.deepEqual(a.reader.home().deed, deed)
  assert.equal(a.reader.home().done.length, 7)
  assert.deepEqual(b.reader.home().done, ['claim'])
  assert.deepEqual(b.reader.home().deed, other.deed)
  out('PASS personal 7/7, resident conversation, guild choices, return, no private receipt to second bot')
}
