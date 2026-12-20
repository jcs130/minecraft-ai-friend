// A second, independent allowlist at the public origin. Never forward an arbitrary object
// supplied by a client or serialize a database row or a game object.
const check = value => { if (!value) throw new TypeError('outside public contract') }
const integer = (n, max = Number.MAX_SAFE_INTEGER) => {
  check(Number.isSafeInteger(n) && n >= 0 && n <= max)
  return n
}
const word = (s, max = 72) => {
  check(typeof s === 'string' && s.length <= max && !/[\p{Cc}\p{Cf}]/u.test(s.replaceAll('\n', '')))
  return s
}
function list (xs, limit, safe) {
  check(Array.isArray(xs) && xs.length <= limit)
  return xs.map(safe)
}
function flag (f) { check(typeof f === 'boolean'); return f }
function choice (x, set) { check(set.includes(x)); return x }
export const key = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
const re = new RegExp('^' + key + '$')
function valid (id) { check(typeof id === 'string' && re.test(id)); return id }
export const portraits = Object.freeze([
  'allen', 'armor', 'barton', 'cleric', 'flag', 'fletch', 'linxi', 'mia', 'sheep', 'smith', 'suli', 'vera', 'ward',
  ...Array.from({ length: 12 }, (_, i) => 'r' + String(i + 1).padStart(2, '0')),
  ...Array.from({ length: 15 }, (_, i) => 's' + Math.floor(i / 5) + (i % 5))
])
const kinds = ['PHOTO', 'ART', 'NOTE', 'BOOK']
export function world (x) {
  const c = x.council
  const out = {
    edition: choice(x.edition, [1]),
    sampledAt: integer(x.sampledAt),
    online: integer(x.online, 500), capacity: integer(x.capacity, 500),
    weather: choice(x.weather, ['晴', '雨', '雷雨']), ticks: integer(x.ticks, 24000),
    council: {
      season: integer(c.season), title: word(c.title), district: word(c.district),
      progress: integer(c.progress), target: integer(c.target)
    },
    residents: list(x.residents, 100, p => ({
      portrait: choice(p.portrait, portraits), name: word(p.name), job: word(p.job), district: word(p.district), work: word(p.work),
      raw: word(p.raw), product: word(p.product)
    })),
    orders: list(x.orders, 256, o => ({
      name: word(o.name), side: choice(o.side, ['supply', 'sale', 'take']), title: word(o.title),
      item: word(o.item), count: integer(o.count), price: integer(o.price), left: integer(o.left)
    })),
    routes: list(x.routes, 32, r => ({
      title: word(r.title), tower: flag(r.tower), rooms: list(r.rooms, 32, s => word(s))
    }))
  }
  const w = x.waterfront
  if (w) {
    const h = w.hunt
    check(w.lots?.length === 5)
    out.waterfront = {
      built: integer(w.built, w.lots.length), underway: flag(w.underway), paused: flag(w.paused),
      red: integer(w.red), blue: integer(w.blue),
      lots: list(w.lots, 5, l => ({
        title: word(l.title), reason: word(l.reason, 160), speaker: word(l.speaker),
        materials: list(l.materials, 10, it => ({
          title: word(it.title), per: integer(it.per), need: integer(it.need), delivered: integer(it.delivered, it.need)
        }))
      })),
      hunt: {
        round: integer(h.round), name: word(h.name), lights: integer(h.lights, 3),
        rations: integer(h.rations, h.need), need: integer(h.need, 6),
        health: integer(h.health, h.max), max: integer(h.max), quiet: flag(h.quiet)
      }
    }
  }
  return out
}
function entry (a) {
  return { key: valid(a.key), kind: choice(a.kind, kinds), title: word(a.title, 28), by: word(a.by, 32), published: integer(a.published) }
}
export function exhibit (path, body) {
  const [op, id] = path.split('/')
  if (op === 'image' || op === 'thumb') {
    const png = Buffer.from('89504e470d0a1a0a', 'hex')
    check(body.length <= 2300000 && body.length >= 45 && body.subarray(0, 8).equals(png))
    const side = op === 'image' ? 768 : 256
    check(body.readUInt32BE(16) === side && body.readUInt32BE(20) === side)
    return body
  }
  check(body.length < 100000)
  const data = JSON.parse(body.toString('utf8'))
  if (op === 'work') {
    const work = entry(data.work)
    check(work.key === id)
    return { work, pages: list(data.pages, 32, p => ({ text: word(p.text, 360), image: p.image ? valid(p.image) : null })) }
  }
  const items = list(data.items, 12, entry)
  check(items.every(a => (op === 'gallery') === (a.kind === 'PHOTO' || a.kind === 'ART')))
  check(data.page === Number(id) && Math.ceil(data.total / 12) === data.pages)
  return { items, page: integer(data.page), total: integer(data.total), pages: integer(data.pages) }
}
