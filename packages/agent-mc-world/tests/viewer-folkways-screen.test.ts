import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { installServerScreens } from '../core/server-screens.ts';
import { viewerServerScreen } from '../core/viewer-server-screen.ts';

function client() {
  return Object.assign(new EventEmitter(), {
    _client: Object.assign(new EventEmitter(), { write() { throw Error('The viewer is read-only'); } }),
    quickBarSlot: 1,
    heldItem: { name: 'stick' },
  });
}

describe('rendering current Folkways screens', () => {
  it('keeps native book metadata and four readable pages after the temporary slot is restored', () => {
    const bot = client();
    const dispose = installServerScreens(bot);
    bot._client.emit('set_slot', { windowId: 0, slot: 37, item: {
      itemCount: 1,
      components: [{ type: 'written_book_content', data: {
        rawTitle: '§6§l千灯纪新手指引', author: '§e千灯纪',
        pages: ['迎新', '马车', '互助仓', '试炼塔'].map(text => ({ content: { type: 'string', value: text } })),
      } }],
    } });
    bot._client.emit('open_book', { hand: 0 });
    bot._client.emit('set_slot', { windowId: 0, slot: 37, item: { name: 'stick' } });
    const opening = viewerServerScreen(bot);
    expect(opening).toMatchObject({ kind: 'book', title: '千灯纪新手指引', book: { author: '千灯纪', count: 4, page: 1, text: '迎新' } });
    const openedAt = (opening as { at: number }).at;
    expect(viewerServerScreen(bot, 4, openedAt)).toMatchObject({ book: { count: 4, page: 4, text: '试炼塔' } });
    expect(viewerServerScreen(bot, 4, openedAt - 1)).toMatchObject({ book: { page: 1 } });
    bot._client.emit('open_book', { hand: 0 });
    expect(viewerServerScreen(bot)).toMatchObject({ book: { text: null, count: null } });
    dispose();
  });

  it('keeps the three read-only furnace slots and their actual quantities', () => {
    const bot = { currentWindow: { id: 11, title: '青穗里熔炉 · 仅查看', inventoryStart: 27,
      slots: [{ name: 'raw_iron', count: 2 }, null, { name: 'iron_ingot', count: 8 }] } };
    expect(viewerServerScreen(bot)).toMatchObject({ kind: 'furnace', readOnly: true, items: [],
      sections: [{ label: '原料', item: { count: 2 } }, { label: '燃料', item: null }, { label: '成品', item: { count: 8 } }] });
  });

  it('renders only observed cosmetics pages and readable window titles', () => {
    const currentWindow = { id: 11, title: '§b伙伴 · 音色 3/3', inventoryStart: 54,
      slots: Array.from({length: 12}, () => ({ name: 'note_block', count: 1 })) };
    const screen = viewerServerScreen({ currentWindow });
    expect(screen).toMatchObject({ kind: 'menu', title: '伙伴 · 音色 3/3', subtitle: '第 3 / 3 页', cosmetics: '音色' });
    expect((screen as { items: unknown[] }).items).toHaveLength(12);
    currentWindow.title = '§b书衡';
    expect(viewerServerScreen({ currentWindow })).toMatchObject({ title: '书衡' });
  });
});
