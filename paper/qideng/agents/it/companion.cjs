'use strict'

// Launched by guild/it/mine.py only. A real Mineflayer client without custom fonts or YSM.
module.exports = async ({ a, b, out, wait, delay, assert }) => {
  const wish = '一起去看南山的樱花'
  const seen = []
  b.bot.on('messagestr', line => seen.push(line))
  b.bot.on('qideng:page', page => seen.push(JSON.stringify(page)))
  async function page (peer, title) {
    await wait(() => peer.reader.page()?.title === title, title)
    const page = peer.reader.page()
    assert.doesNotMatch(JSON.stringify(page), /[\ue000-\uf8ff]/)
    return page
  }
  async function main (peer) {
    await delay(650)
    peer.bot.chat('/partner')
    return page(peer, '我的伙伴')
  }
  async function choose (label, title, words) {
    const p = a.reader.page()
    const options = p.choices.filter(x => x.label.trim() === label)
    assert.equal(options.length, 1, label + ' on ' + p.title)
    const fields = words ? { words } : {}
    if (words) assert.ok(p.fields.some(f => f.key === 'words' && f.limit >= words.length))
    a.reader.select(p.revision, options[0].label, fields)
    assert.throws(() => a.reader.select(p.revision, options[0].label, fields))
    if (title) return page(a, title)
  }
  const front = await main(a)
  assert.match(front.text, /QdCity的伙伴/)
  assert.ok(front.choices.some(x => x.label === '行囊与装备'))
  assert.match((await main(b)).text, /QdOther的伙伴/)
  await choose('伙伴人设', '伙伴人设')
  await choose('写下心愿', '写下心愿')
  assert.ok((await choose('保存心愿', '伙伴人设', wish)).text.includes(wish))
  await choose('换个小名', '怎样称呼你')
  const renamed = await choose('用这个小名', '我的伙伴', '霜叶')
  assert.match(renamed.text, /霜叶/)
  await delay(1400)
  await choose('说说话', '灯下说说话')
  await choose('悄悄话', '灯下悄悄话')
  assert.ok((await choose('你的心愿', '伙伴的回答')).text.includes(wish))
  await choose('返回伙伴', '我的伙伴')
  await choose('工作模式', '工作模式')
  const book = await choose('伙伴工坊', '伙伴工坊')
  assert.match(book.text, /第 1 \/ 5 页/)
  assert.match((await choose('下一页', '伙伴工坊')).text, /第 2 \/ 5 页/)
  assert.ok(!seen.some(x => x.includes(wish)))
  assert.ok(!b.reader.page().text.includes('霜叶'))
  out('PASS owner names, editable private wish, nickname, dialogue, inventory and recipe navigation, stale click and observer isolation')
}
