import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import { describe, expect, it, vi } from 'vitest';
import { Executor } from '../core/executor.ts';
import { unknownCraftItemText } from '../core/precheck.ts';

const load = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
for (const version of ['1.21.1', '1.21.11']) describe('field recovery ' + version, () => {
  const registry = load('prismarine-registry')(version);
  const Item = load('prismarine-item')(registry);
  const Block = load('prismarine-block')(registry);
  function rig(soil = 'grass_block', held = 'wooden_hoe') {
    const cells = new Map<string, string | null>([['1,63,0', soil]]);
    const slots = Array(46).fill(null);
    slots[9] = new Item(registry.itemsByName[held].id, 1);
    const write = vi.fn();
    const bot = Object.assign(new EventEmitter(), {
      registry, version, _client: Object.assign(new EventEmitter(), { write }),
      entity: { id: 1, position: new Vec3(0.5, 64, 0.5), onGround: true, height: 1.8, yaw: 0 },
      game: { dimension: 'overworld', gameMode: 'survival' }, entities: {}, players: {},
      health: 20, food: 20, time: { timeOfDay: 0 }, currentWindow: null,
      inventory: { slots, selectedItem: null, items: () => slots.slice(9, 45).filter(Boolean) },
      blockAt(p: Vec3) {
        const pos = p.floored();
        const key = pos.toArray().join(',');
        const name = cells.has(key) ? cells.get(key) : 'air';
        if (!name) return null;
        const block = Block.fromStateId(registry.blocksByName[name].defaultState, 0);
        block.position = pos;
        return block;
      },
      findBlocks: () => [], heldItem: null,
    });
    let id = 0;
    const protectedRegion = vi.fn((_at: {x:number; y:number; z:number}): string | null => null);
    const exec = new Executor({ getBot: () => bot as never, protectedRegion, nextId: () => ++id,
      report: vi.fn(), busyWith: () => 'kept task',
      log: { child() { return this; }, info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {} } as never });
    const click = (at: [number, number, number] = [1,64,1]) =>
      exec.submitDetailed([{ skill:'use', item:held, at }], 'replace');
    return { bot, slots, exec, write, cells, click, protectedRegion };
  }

  it('names a nearby visible top face after a miss without changing the queue or performing a click', () => {
    const r = rig();
    expect(r.exec.submitDetailed([{skill:'chat', text:'retained'}], 'append').accepted).toBe(true);
    const prior = r.exec.status().waiting.map(x => x.id);
    const res = r.click();
    expect(res.rejection?.rule).toBe('farm.soil');
    expect(res.receipt).toContain('上表面可见');
    expect(res.receipt).toContain('"at":[1,63,0]');
    expect(res.receipt).toContain('"item":"wooden_hoe"');
    expect(res.receipt).toContain('"face":"up"');
    expect(r.exec.status().waiting.map(x=>x.id)).toEqual(prior);
    expect(r.write).not.toHaveBeenCalled();
  });

  it('rechecks observed soil, space, permission and current stock on every rejection', () => {
    const r = rig('dirt');
    expect(r.click().receipt).toContain('"at":[1,63,0]');
    for (const name of ['water','crafting_table','leaf_litter','torch',null]) {
      if (name && !registry.blocksByName[name]) continue;
      r.cells.set('1,64,0', name);
      expect(r.click().receipt).not.toContain('上表面可见');
    }
    r.cells.delete('1,64,0');
    r.protectedRegion.mockReturnValue('protected');
    expect(r.click().receipt).not.toContain('上表面可见');
    r.protectedRegion.mockReturnValue(null);
    r.bot.inventory.selectedItem = r.slots[9];
    expect(r.click().receipt).not.toContain('上表面可见');
    r.bot.inventory.selectedItem = null;
    r.slots[9] = null;
    expect(r.click().receipt).not.toContain('上表面可见');
  });

  it('never directs tilling into an occupied, hidden or distant cell, even on a flat floor', () => {
    const r = rig();
    r.cells.delete('1,63,0');
    r.cells.set('2,63,0','grass_block');
    for (let y=63;y<=66;y++) r.cells.set('1,'+y+',0','stone');
    expect(r.click([2,64,1]).receipt).not.toContain('上表面可见');
    r.cells.set('8,63,0','grass_block');
    expect(r.click([8,64,1]).receipt).not.toContain('上表面可见');
    r.cells.clear();
    r.cells.set('1,63,0','farmland');
    expect(r.click().receipt).not.toContain('上表面可见');
  });

  it('does not change rejection rules when permission lookup throws or a move must happen first', () => {
    const r = rig();
    r.protectedRegion.mockImplementationOnce(() => { throw new Error('unreadable'); });
    const result = r.click();
    expect(result.rejection?.rule).toBe('farm.soil');
    expect(result.receipt).not.toContain('上表面可见');
    const later = r.exec.submitDetailed([{ skill:'goto', at:[0,64,1] },
      { skill:'use', at:[1,64,1], item:'wooden_hoe' }], 'append');
    expect(later.receipt).not.toContain('上表面可见');
    expect(r.write).not.toHaveBeenCalled();
  });

  it('offers farmland for seeds, not for nether wart, and ignores a blocked crop space', () => {
    const r = rig('farmland','wheat_seeds');
    expect(r.click().receipt).toContain('"at":[1,63,0]');
    r.cells.set('1,64,0','water');
    expect(r.click().receipt).not.toContain('上表面可见');
    expect(rig('farmland','nether_wart').click().receipt).not.toContain('上表面可见');
    expect(rig('soul_sand','nether_wart').click().receipt).toContain('"at":[1,63,0]');
  });

  it('preserves a valid target and the same-batch till-before-sowing dependency', () => {
    const r = rig();
    r.slots[10] = new Item(registry.itemsByName.wheat_seeds.id, 4);
    const answer = r.exec.submitDetailed([{skill:'use',item:'wooden_hoe',at:[1,63,0]},
      {skill:'use',item:'wheat_seeds',at:[1,64,0]}], 'append');
    expect(answer.accepted).toBe(true);
    expect(answer.receipt).not.toContain('上表面可见');
    expect(r.write).not.toHaveBeenCalled();
  });

  it('keeps the wrong tool family rejected and exposes exact registry IDs rather than reciting all carried names', () => {
    const r = rig('grass_block', 'stone_hoe');
    const reply = r.exec.submitDetailed([{skill:'craft',item:'hoe',count:1}], 'append');
    expect(reply.accepted).toBe(false);
    expect(reply.receipt).toContain('wooden_hoe');
    expect(reply.receipt).toContain('stone_hoe');
    expect(reply.receipt).not.toContain('当前随身物品 ID');
    expect(r.write).not.toHaveBeenCalled();
    const minimal = Object.assign({}, r.bot, {registry: {itemsByName:{iron_hoe:registry.itemsByName.iron_hoe}}});
    const text = unknownCraftItemText(minimal as never, 'hoe');
    expect(text).toContain('iron_hoe');
    expect(text).not.toContain('wooden_hoe');
  });
});
