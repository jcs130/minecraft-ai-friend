import test from 'node:test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { once } from 'node:events'
import WebSocket from 'ws'
import { portal } from '../server.mjs'
import { world, exhibit, portraits } from '../project.mjs'

const key = '12345678-1111-4444-a555-0123456789ab'
const work = { key, kind: 'PHOTO', title: '草色入帘', by: 'Author', published: 2 }
const secret = { owner: 'NEVER', guest: 'NEVER', id: 32, photos: 'NEVER', pin: 'NEVER', uuid: 'NEVER' }
const draft = { ...secret, ...work }
const board = {
  ...secret,
  edition: 1, sampledAt: 3, online: 0, capacity: 16, weather: '雨', ticks: 56,
  council: { ...secret, season: 5, title: '修桥', district: '西街', progress: 3, target: 10 },
  residents: [{ ...secret, name: '木槿', job: '药师', district: '云津里', portrait: 'r01', work: '药箱', raw: '玻璃瓶', product: '蜂蜜瓶' }],
  orders: [{ ...secret, name: '木槿', side: 'sale', item: '蜂蜜瓶', title: '药箱', count: 2, price: 3, left: 5 }],
  routes: [{ ...secret, title: '试炼塔', rooms: ['苔藓洞穴'], tower: true }]
}
async function open (t) {
  const kp = generateKeyPairSync('ed25519')
  const service = portal(kp.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'))
  t.after(() => service.stop())
  const listening = once(service.server, 'listening')
  service.server.listen(0, '127.0.0.1')
  await listening
  const host = '127.0.0.1:' + service.server.address().port
  const url = 'ws://' + host + '/api/v1/internal/qideng/live'
  function get (path, opt = {}) { return fetch('http://' + host + path, opt) }
  function read (path, opt) { return get('/api/v1/qideng/' + path, opt) }
  async function login () {
    const ws = new WebSocket(url)
    const [challenge] = await once(ws, 'message')
    const proof = 'proof ' + sign(null, Buffer.from('qiandengji/qideng-portal/v1/' + challenge.toString().slice(6)), kp.privateKey).toString('base64')
    ws.send(proof)
    const [ok] = await once(ws, 'message')
    assert.equal(ok.toString(), 'ready')
    ws.send(Buffer.from('world\n' + JSON.stringify(board)))
    for (let i = 0; i < 20; i++) if ((await read('world')).ok) return { ws, proof }
    assert.fail('did not receive public board')
  }
  return { get, read, login, url }
}
test('allowlisted board and gallery projections do not transport private record properties', () => {
  assert.doesNotMatch(JSON.stringify(world(board)), /NEVER/)
  assert.throws(() => world({ ...board, residents: [{ ...board.residents[0], portrait: '../../x' }] }))
  assert.throws(() => world({ ...board, ticks: Infinity }))
  const body = Buffer.from(JSON.stringify({ ...secret, work: draft, pages: [{ ...secret, text: '图', image: key }] }))
  assert.deepEqual(exhibit('work/' + key, body), { work, pages: [{ text: '图', image: key }] })
  assert.throws(() => exhibit('work/wrong', body))
  assert.throws(() => exhibit('image/' + key, body))
  const list = Buffer.from(JSON.stringify({ items: [draft], page: 1, total: 1, pages: 1 }))
  assert.deepEqual(exhibit('gallery/1', list).items, [work])
  assert.throws(() => exhibit('library/1', list))
})
test('only static assets including 40 registered portraits are served, no directory browsing or account endpoints', async t => {
  const { get } = await open(t)
  for (const path of ['/', '/index.html', '/qideng/home.mjs', '/qideng/home.css', '/qideng/dusk.png']) {
    const r = await get(path)
    assert.equal(r.status, 200)
    assert.match(r.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/)
    assert.ok((await r.arrayBuffer()).byteLength > 100)
  }
  for (const title of ['local', 'lights', 'lesson', 'sakura']) {
    const r = await get('/qideng/guide/' + title + '.png')
    assert.equal(r.status, 200)
    assert.equal(r.headers.get('Content-Type'), 'image/png')
    const bytes = Buffer.from(await r.arrayBuffer())
    assert.equal(bytes.readUInt32BE(16), 1100)
    assert.equal(bytes.readUInt32BE(20), 680)
  }
  assert.equal(new Set(portraits).size, 40)
  for (const id of portraits) {
    const r = await get('/qideng/people/' + id + '.png')
    assert.equal(r.headers.get('Content-Type'), 'image/png')
    await r.body.cancel()
  }
  for (const url of ['/api/v1/session', '/qideng/people/', '/qideng/.env', '/qideng/albums.sqlite', '/qideng/people/unknown.png', '/qideng/guide/people.png', '/reports/qd28/lesson.png']) {
    assert.equal((await get(url)).status, 404)
  }
})
test('no publication before proof, no replay, wrong signature cannot evict a verified publisher', async t => {
  const { read, login, url } = await open(t)
  assert.equal((await read('world')).status, 503)
  const { ws, proof } = await login()
  const stranger = new WebSocket(url)
  await once(stranger, 'message')
  const end = once(stranger, 'close')
  stranger.send(proof)
  await end
  assert.equal((await read('world')).status, 200)
  assert.doesNotMatch(await (await read('world')).text(), /NEVER/)
  for (const path of ['image/4', 'work/aaa', 'gallery/0', 'library/01', 'gallery/1?guest=test', 'gallery/000', 'gallery/90000']) {
    assert.equal((await read(path)).status, 404)
  }
  assert.equal((await read('world', { method: 'POST' })).status, 405)
  ws.terminate()
})
test('an authenticated fresh query is needed even for a previously seen work, disconnect clears all access', async t => {
  const { login, read } = await open(t)
  const { ws } = await login()
  const route = 'work/' + key
  async function query (code, body = '') {
    const pending = once(ws, 'message')
    const response = read(route)
    const [message] = await pending
    const [op, id, path] = message.toString().split(' ')
    assert.equal(op, 'get')
    assert.equal(path, route)
    if (!code) ws.terminate()
    else ws.send(Buffer.from('reply ' + id + ' ' + code + '\n' + body))
    return response
  }
  const published = await query(200, JSON.stringify({ work: draft, pages: [] }))
  assert.equal(published.status, 200)
  assert.match(published.headers.get('cache-control'), /no-store/)
  assert.deepEqual((await published.json()).work, work)
  assert.equal((await query(404)).status, 404)
  assert.equal((await query(null)).status, 503)
  assert.equal((await read('gallery/1')).status, 503)
  assert.equal((await read('world')).status, 503)
})

test('serve only the versioned client download and advertise it on both entry points', async t => {
  const { get } = await open(t)
  const file = 'qideng-26.3-1.1.0.mrpack'
  const url = '/qideng/' + file
  const expected = readFileSync(new URL('../public/' + file, import.meta.url))
  const anchors = (await (await get('/')).text()).match(/<a [^>]*\bdownload\b[^>]*>/g)
  assert.equal(anchors.filter(tag => tag.includes('href="' + url + '"')).length, 2)
  for (const method of ['GET', 'HEAD']) {
    const response = await get(url, { method, headers: { 'Accept-Encoding': 'gzip, deflate' } })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Content-Disposition'), 'attachment; filename="' + file + '"')
    assert.equal(response.headers.get('Content-Type'), 'application/octet-stream')
    assert.equal(response.headers.get('Content-Encoding'), null)
    assert.equal(Number(response.headers.get('Content-Length')), expected.length)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), method === 'GET' ? expected : Buffer.alloc(0))
  }
  assert.equal((await get(url, { method: 'POST' })).status, 405)
  for (const name of ['qideng-26.3-1.0.0.mrpack', 'qideng-closet-1.1.0.jar']) {
    const response = await get('/qideng/' + name)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Content-Disposition'), 'attachment; filename="' + name + '"')
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), readFileSync(new URL('../public/' + name, import.meta.url)))
  }
  for (const path of ['/qideng/other.jar', '/qideng/other.mrpack', '/qideng/servers.dat', '/qideng/modrinth.index.json']) {
    assert.equal((await get(path)).status, 404)
  }
})
