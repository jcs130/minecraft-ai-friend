const $ = selector => document.querySelector(selector)
const all = selector => [...document.querySelectorAll(selector)]
const titles = { home: '栖灯云城', people: '城中百业', trails: '冒险手册', tides: '世界任务', art: '艺术长廊', play: '进服指南' }
const old = /^(?:account|connections|overview|agents|events|live|inventory|archives|gallery|growth|challenges|memories|help)(?:[?\/]|$)/
const number = n => String(n).padStart(2, '0')
const scenes = [
  ['veranda', '西街 · 樱花公会', '樱花树下的池塘与公会正门'],
  ['dusk', '南岸 · 雾礁暮色', '落日照在引潮门和海面上'],
  ['roses', '云津里 · 北门', '越过粉色屋顶望向主城北门']
]
let view = 'home', world, district = '全部', lot, timer, landscape = 0
let shelf = 'gallery', leaf = 1, reading, update = 0, showId = 0, worldHash = ''
const dialog = $('#reader')
function tag (name, cls = '', text) {
  const node = document.createElement(name)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}
function make (name, cls, ...children) {
  const el = tag(name, cls)
  el.append(...children)
  return el
}
const p = (s, cls) => tag('p', cls, s)
const h2 = title => tag('h2', '', title)
const h3 = title => tag('h3', '', title)
const explain = s => p(s, 'hint')
const head = s => p(s, 'kicker')
function picture (src, alt, cls = '') {
  const node = tag('img', cls)
  node.alt = alt
  node.src = src
  node.loading = 'lazy'
  return node
}
function portrait (person) {
  return picture('/qideng/people/' + person.portrait + '.png', '', 'paint')
}
function link (where, label) {
  const node = tag('a', 'ink', label)
  node.href = '#' + where
  return node
}
function button (label, onClick, cls = '', pressed) {
  const node = tag('button', cls, label)
  if (pressed !== undefined) node.setAttribute('aria-pressed', String(pressed))
  node.addEventListener('click', onClick)
  return node
}
function progress (current, total) {
  const meter = tag('progress')
  meter.max = Math.max(1, total)
  meter.value = current
  meter.setAttribute('aria-label', '进度 ' + current + ' / ' + total)
  return meter
}
function toast (text) {
  clearTimeout(timer)
  $('#notice').hidden = false
  $('#notice').textContent = text
  timer = setTimeout(() => { $('#notice').hidden = true }, 3500)
}
function closeMenu () { $('#menu').setAttribute('aria-expanded', 'false'); $('#topnav').classList.remove('open') }
function route () {
  const key = location.hash.slice(1)
  if (old.test(key)) return location.replace('/station' + location.search + location.hash)
  if (key === 'content') return $('#content').focus()
  closeMenu()
  dialog.close()
  if (view === 'art') putAway()
  view = Object.hasOwn(titles, key) ? key : 'home'
  for (const el of all('.view')) el.hidden = el.id !== view
  for (const el of all('#topnav a')) {
    if (el.hash === '#' + view) el.setAttribute('aria-current', 'page')
    else el.removeAttribute('aria-current')
  }
  document.title = '千灯纪 · ' + titles[view]
  if (view === 'art') loadShelf(true)
  else if (world || !checking) render()
  window.scrollTo(0, 0)
  $('#content').focus({ preventScroll: true })
}
function turn (step) {
  landscape = (landscape + scenes.length + step) % scenes.length
  const [name, caption, alt] = scenes[landscape]
  const img = $('#scene')
  img.alt = alt
  img.src = '/qideng/' + name + '.png'
  $('#caption').replaceChildren(tag('span', '', number(landscape + 1) + ' / 03'), ' ' + caption)
}
$('#next').onclick = () => turn(1)
$('#prev').onclick = () => turn(-1)
$('#menu').onclick = () => {
  const open = $('#topnav').classList.toggle('open')
  $('#menu').setAttribute('aria-expanded', String(open))
}
window.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu() })
document.addEventListener('click', e => { if (!e.target.closest('#menu')) closeMenu() })
for (const el of all('.copy')) el.onclick = async () => {
  const text = el.closest('section').querySelector('.address')
  try { await navigator.clipboard.writeText(text.textContent); toast('已复制 ' + text.textContent) }
  catch {
    const r = document.createRange()
    r.selectNodeContents(text)
    const sel = getSelection()
    sel.removeAllRanges()
    sel.addRange(r)
    toast('地址已选中，长按或按 Ctrl + C 复制')
  }
}
async function request (path) {
  const res = await fetch('/api/v1/qideng/' + path, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(10000) })
  if (!res.ok) throw new Error(res.status === 404 ? '作品已撤展' : '还没有收到城中消息，请稍后重试。')
  return res.json()
}
function sum (items, key) { return items.reduce((n, it) => n + it[key], 0) }
function active (w) { return w.lots[w.built] }
function caption (w) {
  return w.paused ? '等待复核' : w.underway ? '正在搭建' : !active(w) ? '五期落成' : '第 ' + (w.built + 1) + ' 期'
}
function signal (h) {
  if (h.quiet) return '这一潮已经平息，五点后再集合。'
  if (h.health) return h.name + '　' + h.health + ' / ' + h.max
  if (h.lights === 3 && h.rations >= h.need) return '灯已齐，去引潮门集合。'
  return '航灯 ' + h.lights + ' / 3　　 干粮 ' + h.rations + ' / ' + h.need
}
function materials (l) {
  return make('ul', 'materials', ...l.materials.map(m => make('li', '', tag('strong', '', m.title),
    tag('span', 'hint', '每份 ' + m.per + ' 个'), progress(m.delivered, m.need), tag('b', '', m.delivered + ' / ' + m.need + ' 份'))))
}
function bulletin (w) {
  const project = active(w)
  const cards = []
  const heading = head('共建潮汐里　 / 　' + caption(w))
  if (project) {
    const who = world.residents.find(x => x.name === project.speaker)
    const note = make('div', 'note', heading, h2(project.title), p(project.speaker + '说，“' + project.reason + '”'))
    cards.push(make('article', 'lot', ...(who ? [portrait(who)] : []), note, make('div', 'donations',
      p('已交付 ' + sum(project.materials, 'delivered') + ' / ' + sum(project.materials, 'need') + ' 份'),
      link('tides', '看所需材料 →'))))
  } else cards.push(make('article', 'lot', make('div', 'note', heading, h2('潮汐里亮灯了'), p('从客栈出发，走上灯塔，看看大家一起建起的家。'), link('tides', '看工程簿 →'))))
  cards.push(make('article', 'hunt', picture('/qideng/dusk.png', '南岸的雾礁潮台'),
    make('div', 'note', head('共同守潮　 / 　第 ' + w.hunt.round + ' 潮'), h2('雾礁讨伐'), p(signal(w.hunt)), link('tides', '去哪里集合 →'))))
  $('#today').replaceChildren(...cards)
  const cast = ['r01', 's02', 'r07', 'mia'].map(id => world.residents.find(r => r.portrait === id)).filter(Boolean)
  $('#faces').replaceChildren(...cast.map(person => {
    const node = button('', () => meet(person), 'friend')
    node.append(portrait(person), make('div', '', h3(person.name), p(person.job), explain(person.district)))
    return node
  }))
}

function tides (w) {
  const current = w.built === 5 ? 4 : w.built
  const i = lot ?? current
  const project = w.lots[i]
  const who = world.residents.find(x => x.name === project.speaker)
  const nav = make('div', 'ladder', ...w.lots.map((x, j) => {
    const node = button('', () => {
      lot = j
      tides(w)
      $('#coast [aria-pressed="true"]').focus({ preventScroll: true })
    }, '', i === j)
    node.append(tag('small', '', number(j + 1)), tag('b', '', x.title), tag('small', '', j < w.built ? '已落成' : j === current ? caption(w) : '下一程'))
    return node
  }))
  const donation = make('div', 'details',
    head('潮汐里　/　' + (i === current && w.built < 5 ? caption(w) : i < w.built ? '已落成' : '尚未开工')),
    h2(project.title), p(project.reason), materials(project),
    explain('在西街公会或南岸码头交付。每人每天最多五份，每天清晨五点换日。')
  )
  if (who) donation.append(make('div', 'sender', portrait(who), p(who.name + '　·　' + who.job)))
  const vote = w.built >= 2 || w.underway && w.built === 1
  const h = w.hunt
  const c = world.council
  $('#coast').replaceChildren(nav, make('div', 'paired',
    make('article', 'sheet', donation),
    make('article', 'sheet vote', head('渡市的屋顶'), h2(vote ? (w.red > w.blue ? '赤瓦' : '青瓦') + '已选定' : '你想看哪种颜色？'),
      p('每人有一票，渡市开工前，在“共建潮汐里”里选瓦色。平票时铺青瓦。'),
      make('div', 'ballots', tag('b', 'red', '赤瓦　' + w.red + ' 票'), tag('b', 'blue', '青瓦　' + w.blue + ' 票')),
      tag('hr'), head('本期城议　/　' + c.district), h3(c.title), progress(c.progress, c.target),
      explain('合力进度　' + c.progress + ' / ' + c.target))),
    make('section', 'routeCover', picture('/qideng/dusk.png', '栈桥向西，走过引潮门'),
      make('div', '', head('雾礁讨伐　/　第 ' + h.round + ' 潮'), h2(h.name), p(signal(h), 'goldText'),
        ...(h.health ? [progress(h.health, h.max)] : []),
        p('从南岸码头往西走，右键磁石校对三处航灯。每份干粮交三个面包。到引潮门后，选“加入守潮”再登台。'),
        p('站在门口不会自动参战。波纹出现时注意避让。在四格内可以照料受伤的队友。队伍离开后，首领剩余的生命值会保留。'),
        explain('引潮门　−70　64　111　　·　　主世界'))))
}
function order (o) {
  return make('div', 'line',
    tag('b', o.side === 'sale' ? 'sell' : 'buy', o.side === 'sale' ? '卖出' : '收购'),
    tag('span', '', o.item + ' × ' + o.count), tag('strong', '', o.price + ' 绿宝石'), tag('span', 'hint', o.left ? '余 ' + o.left + ' 份' : '已结束'))
}
function openDialog (title, ...nodes) {
  const heading = h2(title)
  heading.id = 'subject'
  $('#pages').replaceChildren(heading, ...nodes)
  if (!dialog.open) dialog.showModal()
  dialog.scrollTop = 0
}
const tourTabs = all('#arrivalTabs [role="tab"]')
function chooseStop (active) {
  for (const tab of tourTabs) {
    const on = tab === active
    tab.setAttribute('aria-selected', String(on))
    tab.tabIndex = on ? 0 : -1
    document.getElementById(tab.getAttribute('aria-controls')).hidden = !on
  }
}
tourTabs.forEach((tab, i) => {
  tab.onclick = () => chooseStop(tab)
  tab.onkeydown = event => {
    const n = tourTabs.length
    const keys = { ArrowLeft: (i + n - 1) % n, ArrowRight: (i + 1) % n, Home: 0, End: n - 1 }
    if (event.altKey || event.ctrlKey || event.metaKey || !Object.hasOwn(keys, event.key)) return
    event.preventDefault()
    const next = tourTabs[keys[event.key]]
    chooseStop(next)
    next.focus()
  }
})
function direction (name) {
  // Only nouns accepted by the public resident guide. Never turn an arbitrary value into a chat line.
  if (!/^[\p{Script=Han}]{2,10}$/u.test(name)) return explain('空手按 F，从「任务指引 → 找人」按街区找。')
  const phrase = tag('span', 'phrase', name + '在哪？')
  const status = tag('span', 'hint', '在游戏附近聊天里问，跟着金色光点走。')
  status.setAttribute('role', 'status')
  const copy = button('复制问路句', async () => {
    try {
      await navigator.clipboard.writeText(phrase.textContent)
      status.textContent = '已复制。回到游戏，在附近聊天里粘贴发送。'
    } catch {
      if (!phrase.isConnected || !dialog.open) return
      const range = document.createRange()
      range.selectNodeContents(phrase)
      const selection = getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      status.textContent = '已选中问路句，长按或按 Ctrl + C 复制。'
    }
  }, 'ask')
  return make('div', 'askRow', phrase, copy, status)
}
function meet (person) {
  const offers = world.orders.filter(o => o.name === person.name)
  reading = null
  openDialog(person.name, make('div', 'bio', portrait(person), make('div', '', head(person.district), h3(person.job),
    p(person.work), explain('“' + person.name + '，今天有什么委托？”'))),
    direction(person.name), ...offers.map(order), explain('货单余量由全服共用。实际价格和每人限购以游戏里的货单为准。'))
}
function renderPeople () {
  const towns = ['全部', ...new Set(world.residents.map(x => x.district))]
  $('#districts').replaceChildren(...towns.map((name, i) => button(name, () => {
    district = name
    renderPeople()
    $('#districts').children[i].focus({ preventScroll: true })
  }, '', name === district)))
  const query = $('#search').value.trim().toLocaleLowerCase()
  const people = world.residents.filter(r => (district === '全部' || r.district === district) &&
    [r.name, r.job, r.district, r.work, r.raw, r.product].some(s => s.toLocaleLowerCase().includes(query)))
  $('#peopleCount').textContent = people.length ? '找到 ' + people.length + ' 位街坊' : '没有找到，换个名字或物品试试。'
  $('#roster').replaceChildren(...people.map(r => {
    const node = button('', () => meet(r), 'person')
    node.append(portrait(r), make('div', '', tag('span', 'district', r.district), h3(r.name), p(r.job),
      tag('span', 'product', r.raw + ' → ' + r.product)))
    return node
  }))
  const needs = world.orders.filter(o => o.side === 'supply' && (!query || o.title.includes(query) || o.item.includes(query)))
  $('#orders').hidden = !needs.length
  $('#orders').replaceChildren(head('冒险者公会'), h2('公用物资收购'), ...needs.map(order))
}
$('#search').addEventListener('input', () => { if (world) renderPeople() })
function trails () {
  const t = world.routes.find(r => r.tower)
  const ruins = world.routes.filter(r => !r.tower)
  const tower = make('div', 'floors', ...t.rooms.map((room, i) => make('div', '',
    tag('small', '', number(i + 1)), tag('b', '', room))))
  const list = make('div', 'ruins', ...ruins.map((r, n) => make('details', '',
    make('summary', '', tag('small', '', number(n + 1)), tag('b', '', r.title), tag('small', '', r.rooms.length + ' 室')),
    make('ol', '', ...r.rooms.map(x => tag('li', '', x))))))
  $('#paths').replaceChildren(head('公会以北　/　' + t.rooms.length + ' 层'), h2(t.title), tower,
    head('主世界　/　' + ruins.length + ' 处'), h2('远征副本'), list)
}
function render () {
  if (view === 'art' || view === 'play') return
  if (!world) {
    const place = { home: '#today', people: '#roster', tides: '#coast', trails: '#paths' }[view]
    if (view === 'home') $('#faces').replaceChildren(link('play', '先看看怎样进服 →'))
    if (view === 'people') for (const el of ['#peopleCount', '#orders', '#districts']) $(el).replaceChildren()
    if (place) $(place).replaceChildren(make('aside', 'offline', p('还没收到城中近况，正在尝试重新连接。'), button('重新获取', loadWorld, 'quiet')))
    return
  }
  if (view === 'home') bulletin(world.waterfront)
  if (view === 'tides') tides(world.waterfront)
  if (view === 'trails') trails()
  if (view === 'people') renderPeople()
}
let checking = false
async function loadWorld () {
  if (checking) return
  checking = true
  try {
    const data = await request('world')
    if (!data.waterfront) throw new Error()
    const { sampledAt, ticks, online, weather, ...sections } = data
    world = data
    $('#online').textContent = online + ' / ' + data.capacity + ' 人在线'
    $('.dot').classList.add('on')
    $('#clock').textContent = '城中 ' + number((Math.floor(ticks / 1000) + 6) % 24) + ':' + number(Math.floor(ticks % 1000 * .06)) + '　' + weather
    const hash = JSON.stringify(sections)
    if (hash !== worldHash) { worldHash = hash; render() }
  } catch {
    worldHash = ''
    world = null
    $('#online').textContent = '暂时收不到近况'
    $('#clock').textContent = ''
    $('.dot').classList.remove('on')
    render()
  } finally { checking = false }
}

const kind = { ART: '图画', PHOTO: '留影', NOTE: '日记', BOOK: '书' }
function byline (entry) {
  const date = new Date(entry.published).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })
  return kind[entry.kind] + ' · ' + entry.by + '　' + date
}
function photo (key, small = false) {
  const node = picture('/api/v1/qideng/' + (small ? 'thumb/' : 'image/') + key, '获准展出的配图', 'print')
  node.onerror = () => { node.replaceWith(explain('相片暂不可用或已撤展')) }
  return node
}
function withdrawn () {
  reading = null
  if (dialog.open) openDialog('暂时无法阅读', p('这件作品已经撤展，或展册暂时无法连接。'))
}
async function read (entry, check = false) {
  const id = ++showId
  reading = entry
  if (!check) openDialog('翻开作品…')
  try {
    const { work, pages } = await request('work/' + entry.key)
    if (id !== showId || !dialog.open || !reading || check) return
    const content = [explain(byline(work))]
    if (work.kind === 'PHOTO' || work.kind === 'ART') content.push(photo(work.key))
    for (const page of pages) {
      if (page.image) content.push(photo(page.image))
      content.push(p(page.text, 'prose'))
    }
    openDialog(work.title, ...content)
  } catch {
    if (id === showId && reading) withdrawn()
  }
}
dialog.addEventListener('close', () => { showId++; reading = null; $('#pages').replaceChildren() })
dialog.addEventListener('click', e => {
  if (e.target !== dialog) return
  const box = dialog.getBoundingClientRect()
  if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) dialog.close()
})
let shelfHash
async function loadShelf (explicit = false) {
  const run = ++update
  const works = $('#works')
  for (const b of all('#shelves button')) b.setAttribute('aria-pressed', String(b.dataset.book === shelf))
  if (explicit) {
    works.replaceChildren(explain('正在打开展册…'))
    shelfHash = null
    $('#pager').replaceChildren()
  }
  try {
    const result = await request(shelf + '/' + leaf)
    if (run !== update || view !== 'art') return
    if (leaf > Math.max(result.pages, 1)) { leaf = 1; return loadShelf(true) }
    const next = shelf + JSON.stringify(result)
    if (shelfHash === next) return
    shelfHash = next
    const photos = shelf === 'gallery'
    $('#pager').replaceChildren()
    if (!result.items.length) {
      works.replaceChildren(make('div', 'empty', head(photos ? '留影与绘画' : '日记与书'),
        h2(photos ? '还没有公开的照片' : '还没有公开的书页'),
        p('第一次展出，从行旅手册里的“留影手账”开始。'), link('play', '进服看看 →')))
      return
    }
    const grid = make('div', 'artGrid', ...result.items.map(entry => {
      const tile = button('', () => read(entry), 'exhibit')
      tile.append(photos ? photo(entry.key, true) : tag('span', 'bookMark', kind[entry.kind]), h3(entry.title), explain(byline(entry)))
      return tile
    }))
    works.replaceChildren(grid)
    if (result.pages > 1) {
      if (leaf > 1) $('#pager').append(button('上一页', () => { leaf--; loadShelf(true) }))
      $('#pager').append(p(leaf + ' / ' + result.pages))
      if (leaf < result.pages) $('#pager').append(button('下一页', () => { leaf++; loadShelf(true) }))
    }
  } catch {
    if (run !== update || view !== 'art') return
    shelfHash = null
    $('#pager').replaceChildren()
    works.replaceChildren(p('正在等长廊传来近况，请稍后刷新。', 'offline'))
  }
}
for (const el of all('#shelves button')) el.onclick = () => { shelf = el.dataset.book; leaf = 1; loadShelf(true) }
$('#reload').onclick = () => loadShelf(true)
function refresh () {
  if (document.hidden) return
  loadWorld()
  if (view === 'art') {
    loadShelf()
    if (reading && dialog.open) read(reading, true)
  }
}
function putAway () {
  if (view !== 'art') return
  update++
  dialog.close()
  $('#pages').replaceChildren()
  $('#works').replaceChildren()
  $('#pager').replaceChildren()
  shelfHash = null
}
document.addEventListener('visibilitychange', () => document.hidden ? putAway() : refresh())
window.addEventListener('pagehide', putAway)
window.addEventListener('pageshow', e => { if (e.persisted) refresh() })
window.addEventListener('hashchange', route)
if (old.test(location.hash.slice(1))) route()
else {
  route()
  loadWorld()
  setInterval(refresh, 15000)
}
