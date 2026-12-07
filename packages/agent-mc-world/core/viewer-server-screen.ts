import { zhName } from './names.ts';
import { bookPage } from './window-protocol.ts';
import { serverScreen } from './server-screens.ts';
import { windowTitleText } from './nbt-text.mjs';
import { readOpenWindow } from './window-readout.ts';

/** Only the current client's screen is exposed. Book pages are fetched one at a time. */
export function viewerServerScreen(bot: unknown, page = 1, bookOpenedAt: number | null = null) {
  const current = serverScreen(bot as object | null);
  if (current?.kind === 'book' && current.book) {
    const count = current.bookPageCount;
    const index = count && count > 0 && current.openedAt === bookOpenedAt && Number.isSafeInteger(page)
      ? Math.max(1, Math.min(count, page)) : 1;
    const sheet = count ? bookPage(current.book, index) : null;
    return { kind: 'book', title: current.title, at: current.openedAt,
      book: { author: current.book.author, page: sheet?.page ?? null, count,
        text: sheet?.text ?? null, truncated: sheet?.truncated ?? false } };
  }

  const r = readOpenWindow(bot);
  const s = r.screen;
  if (s) return { kind: s.kind, title: s.title, subtitle: s.dialogType, body: s.body.slice(0, 20),
    buttons: s.buttons.slice(0, 24).map((b) => ({ index: b.index, label: b.label, action: b.action?.type ?? null })),
    inputs: s.inputs, items: [], at: s.openedAt };
  const title = windowTitleText(r.title) || (r.windowId != null ? `窗口 #${r.windowId}` : '服务端界面');
  if (r.state === 'server-only') return { kind: 'server-only', title, body: ['正在等待服务器发来的格子内容。'] };
  if (r.state !== 'tracked') return { kind: 'none' };

  const readOnly = /仅查看/.test(title);
  const furnace = /^青穗里熔炉\s*·\s*仅查看$/.test(title);
  const workbench = title === '青穗里工作台';
  const cosmetics = / · (音色|皮肤) (\d+)\/(\d+)$/.exec(title);
  const formatItem = (x: typeof r.slots[number]) =>
    ({ slot: x.slot, name: windowTitleText(x.name) || zhName(x.id), count: x.count, lore: x.lore.slice(0, 3).map((line) => windowTitleText(line)) });
  const items = r.slots.filter((x) => !(x.id.endsWith('glass_pane') && !x.name)).slice(0, 54).map(formatItem);
  const sections = furnace ? ['原料', '燃料', '成品'].map((label, slot) => ({ label, item: items.find((it) => it.slot === slot) ?? null }))
    : workbench ? [{ label: '成品', item: items.find((it) => it.slot === 0) ?? null }] : [];
  return { kind: furnace ? 'furnace' : workbench ? 'crafting' : 'menu', title, readOnly,
    subtitle: cosmetics ? `第 ${cosmetics[2]} / ${cosmetics[3]} 页` : furnace ? null : `${r.containerSlots} 格`,
    items: furnace ? [] : workbench ? items.filter((it) => it.slot !== 0) : items,
    sections, cosmetics: cosmetics?.[1] ?? null };
}

export const SERVER_SCREEN_SCRIPT = String.raw`(() => {
  const style = document.createElement('style');
  style.textContent = '.corti-server-screen{position:fixed;z-index:9;left:14px;top:22%;width:min(360px,40vw);max-height:56vh;overflow:auto;box-sizing:border-box;padding:12px;border:1px solid #c9b37a88;border-left:3px solid #e6c773;border-radius:6px;background:#141a22f2;box-shadow:0 4px 16px #000a;color:#f4f1e8;font:13px/1.5 system-ui;pointer-events:auto}.corti-server-screen[hidden]{display:none}.corti-server-screen header{display:flex;flex-wrap:wrap;gap:6px;align-items:baseline;margin-bottom:8px}.corti-server-screen header strong{font-size:15px;color:#ffe7a8}.corti-server-screen small{color:#a9c3d0}.corti-server-screen .k{padding:0 5px;border-radius:3px;background:#2d3b49;color:#bfe0ef;font-size:11px}.corti-server-screen p{margin:4px 0;white-space:pre-wrap;overflow-wrap:anywhere}.corti-server-screen ol,.corti-server-screen ul{margin:6px 0;padding-left:20px}.corti-server-screen .book-page{min-height:5em;color:#eedeb5}.corti-server-screen nav{display:flex;justify-content:space-between;align-items:center;margin-top:12px;gap:8px}.corti-server-screen button{min-height:32px;border:1px solid #806f49;border-radius:4px;background:#302b22;color:#ffe7a8;font:inherit}.corti-server-screen button:disabled{opacity:.45}.corti-server-screen .process{display:grid;grid-template-columns:repeat(auto-fit,minmax(75px,1fr));gap:6px;margin:8px 0}.corti-server-screen .process div{padding:6px;border:1px solid #34444f;border-radius:4px;min-width:0}.corti-server-screen .process strong{display:block;overflow-wrap:anywhere}@media(max-width:720px){.corti-server-screen{width:min(280px,75vw);top:15%;font-size:12px}}';
  // The locked renderer hides the fallback book when its interaction overlay is present.
  // This panel owns the controls for a known multi-page book, so show only its copy.
  style.textContent += 'body[data-server-book-paging][data-interaction-view=true] #corti-server-screen[data-kind=book]:not([hidden]){display:block}body[data-server-book-paging] .corti-interaction[data-kind=book-read]{display:none}';
  document.head.appendChild(style);
  const panel = document.createElement('section');
  panel.className = 'corti-server-screen';
  panel.id = 'corti-server-screen';
  panel.setAttribute('aria-label', '服务端界面');
  panel.hidden = true;
  document.body.appendChild(panel);
  const names = { dialog: '对话框', book: '书本', death: '死亡界面', menu: '菜单', furnace: '熔炉', crafting: '工作台', 'server-only': '服务端界面' };
  const node = (tag, label, cls) => {
    const element = document.createElement(tag);
    if (cls) element.className = cls;
    element.textContent = label;
    return element;
  };
  const quantity = (item) => item.name + (item.count > 1 ? ' ×' + item.count : '');
  let last = '', at = null, page = 1, serial = 0;
  function render(screen) {
    const key = JSON.stringify(screen);
    if (key === last) return;
    last = key;
    panel.dataset.kind = screen?.kind || 'none';
    document.body.toggleAttribute('data-server-book-paging', (screen?.book?.count || 0) > 1);
    panel.replaceChildren();
    if (!screen || screen.kind === 'none') { panel.hidden = true; at = null; page = 1; return; }
    const header = document.createElement('header');
    header.append(node('span', names[screen.kind] || '界面', 'k'), node('strong', screen.title || ''));
    if (screen.subtitle) header.append(node('small', screen.subtitle));
    if (screen.readOnly && !screen.title.includes('仅查看')) header.append(node('small', '仅查看'));
    panel.append(header);
    if (screen.book) {
      const book = screen.book;
      at = screen.at;
      page = book.page || 1;
      if (book.author) panel.append(node('small', '作者 ' + book.author));
      panel.append(node('p', book.text ?? (book.count === 0 ? '空白书页' : '客户端尚未收到书页'), 'book-page'));
      if (book.truncated) panel.append(node('small', '本页的长文本已截断'));
      if (book.count > 1) {
        const nav = document.createElement('nav');
        nav.setAttribute('aria-label', '书页');
        const button = (label, target, disabled) => {
          const el = node('button', label);
          el.type = 'button';
          el.disabled = disabled;
          el.addEventListener('click', () => { page = target; void refresh(); });
          return el;
        };
        nav.append(button('上一页', page - 1, page === 1),
          node('span', page + ' / ' + book.count), button('下一页', page + 1, page === book.count));
        panel.append(nav);
      }
    } else {
      at = null;
      page = 1;
    }
    for (const text of screen.body || []) panel.append(node('p', text));
    if (screen.buttons?.length) {
      const list = document.createElement('ol');
      for (const button of screen.buttons) list.append(node('li', button.label));
      panel.append(list);
    }
    if (screen.inputs?.length) panel.append(node('p', '输入框 ' + screen.inputs.join('、')));
    if (screen.sections?.length) {
      const group = document.createElement('div');
      group.className = 'process';
      for (const section of screen.sections) {
        const el = document.createElement('div');
        el.append(node('small', section.label), node('strong', section.item ? quantity(section.item) : '空'));
        group.append(el);
      }
      panel.append(group);
    }
    if (screen.items?.length) {
      const list = document.createElement('ul');
      for (const item of screen.items) {
        const line = node('li', quantity(item));
        if (item.lore?.length) line.append(' ', node('small', item.lore.join(' · ')));
        list.append(line);
      }
      panel.append(list);
    }
    panel.hidden = false;
  }
  async function refresh() {
    const request = ++serial;
    const query = at === null ? '' : '?page=' + page + '&openedAt=' + at;
    try {
      const response = await fetch('/server-screen' + query, { cache: 'no-store' });
      if (response.ok) {
        const screen = await response.json();
        if (request === serial) render(screen);
      }
    } catch {}
  }
  async function poll() { await refresh(); setTimeout(poll, 1000); }
  void poll();
})();`;
