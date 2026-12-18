import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { skillCraft } from '../core/skills-craft.ts';
import { installMineflayerFixes } from '../core/mineflayer-fixes.ts';

const mf = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const registry = mf('prismarine-registry')('1.21.1');
const Item = mf('prismarine-item')(registry);
const windows = mf('prismarine-windows')('1.21.1');

afterEach(() => vi.useRealTimers());

function makeTool(name: string, slot: number, damage = 0, opts?: { enchants?: Array<{ id: number; level: number }>; customName?: string }) {
  const item = new Item(registry.itemsByName[name].id, 1);
  item.slot = slot;
  item.durabilityUsed = damage;
  item.components = [];
  if (damage > 0) item.components.push({ type: 'damage', data: damage });
  if (opts?.enchants?.length) {
    item.components.push({ type: 'enchantments', data: { enchantments: opts.enchants, showInTooltip: true } });
  }
  if (opts?.customName) item.components.push({ type: 'custom_name', data: JSON.stringify(opts.customName) });
  return item;
}

function makeBot(items: any[]) {
  const slots = Array(46).fill(null);
  for (const item of items) slots[item.slot] = item;
  const craftSpy = vi.fn(async () => {});
  const bot = Object.assign(new EventEmitter(), {
    registry,
    version: '1.21.1',
    _client: new EventEmitter(),
    inventory: { slots, selectedItem: null, items: () => slots.filter(Boolean) },
    currentWindow: null,
    findBlocks: () => [],
    recipesAll: () => [],
    craft: craftSpy,
    game: { dimension: 'overworld' },
  });
  return { bot, slots, craftSpy };
}

const ctx = { aborted: () => false };

it('identifies a confirmed grid shortage before dispatching craft', async () => {
  const {bot,craftSpy}=makeBot([]);
  await expect(skillCraft(bot as never, {skill:'craft',grid:[['oak_log']],count:1}, ctx as never))
    .rejects.toMatchObject({code:'craft-grid-shortage',source:'local'});
  expect(craftSpy).not.toHaveBeenCalled();
});

describe('2x2 bare-hand tool repair combining', () => {
  it('selects the two most-damaged unenchanted tools and skips full or enchanted ones', async () => {
    const full = makeTool('stone_pickaxe', 9, 0);
    const enchanted = makeTool('stone_pickaxe', 10, 120, { enchants: [{ id: 17, level: 3 }] });
    const lightWear = makeTool('stone_pickaxe', 11, 40);
    const heavyWear1 = makeTool('stone_pickaxe', 12, 115);
    const heavyWear2 = makeTool('stone_pickaxe', 13, 95);
    const { bot, slots, craftSpy } = makeBot([full, enchanted, lightWear, heavyWear1, heavyWear2]);

    craftSpy.mockImplementation(async (recipe: any) => {
      const picked = recipe.preferredSlots.get(registry.itemsByName.stone_pickaxe.id);
      expect(picked).toEqual([12, 13]);
      slots[12] = null;
      slots[13] = makeTool('stone_pickaxe', 13, 0);
    });

    const out = await skillCraft(
      bot as never,
      { skill: 'craft', grid: [['stone_pickaxe', 'stone_pickaxe']], count: 1 },
      ctx as never,
    );
    expect(craftSpy).toHaveBeenCalledOnce();
    expect(slots[9]).toBe(full);
    expect(slots[10]).toBe(enchanted);
    expect(slots[11]).toBe(lightWear);
    expect(out).toContain('石镐');
  });

  it('refuses to consume enchanted or custom-named gear and points to anvil', async () => {
    const enchanted = makeTool('iron_pickaxe', 9, 100, { enchants: [{ id: 17, level: 2 }] });
    const plain = makeTool('iron_pickaxe', 10, 80);
    const { bot, craftSpy } = makeBot([enchanted, plain]);

    await expect(skillCraft(
      bot as never,
      { skill: 'craft', grid: [['iron_pickaxe', 'iron_pickaxe']], count: 1 },
      ctx as never,
    )).rejects.toThrow(/anvil/i);
    expect(craftSpy).not.toHaveBeenCalled();

    const named = makeTool('iron_pickaxe', 11, 90, { customName: 'Lucky Pick' });
    const { bot: bot2, craftSpy: spy2 } = makeBot([named, plain]);
    await expect(skillCraft(
      bot2 as never,
      { skill: 'craft', grid: [['iron_pickaxe', 'iron_pickaxe']], count: 1 },
      ctx as never,
    )).rejects.toThrow(/附魔或自定义命名/);
    expect(spy2).not.toHaveBeenCalled();
  });

  it('refuses when all plain tools are undamaged', async () => {
    const { bot, craftSpy } = makeBot([makeTool('stone_axe', 9, 0), makeTool('stone_axe', 10, 0)]);
    await expect(skillCraft(
      bot as never,
      { skill: 'craft', grid: [['stone_axe', 'stone_axe']], count: 1 },
      ctx as never,
    )).rejects.toThrow(/满耐久/);
    expect(craftSpy).not.toHaveBeenCalled();
  });

  it('honors preferredSlots inside craftOnce instead of grabbing earlier slots', async () => {
    vi.useFakeTimers();
    const server = windows.createWindow(0, 'minecraft:inventory', 'Inventory');
    let revision = 0;
    const clicks: Array<{ slot: number; button: number }> = [];
    const pickId = registry.itemsByName.stone_pickaxe.id;
    const planSlots = [1, 2];
    const updateResult = () => {
      server.updateSlot(0, server.slots[1]?.type === pickId && server.slots[2]?.type === pickId
        ? new Item(pickId, 1) : null);
    };
    const client = Object.assign(new EventEmitter(), {
      write: vi.fn((name: string, packet: any) => {
        if (name !== 'window_click') return;
        clicks.push({ slot: packet.slot, button: packet.mouseButton });
        const taking = packet.slot === 0 && server.slots[0];
        server.acceptClick({
          slot: packet.slot, mouseButton: packet.mouseButton, mode: packet.mode,
          item: server.slots[packet.slot],
        });
        if (taking) for (const s of planSlots) server.updateSlot(s, null);
        updateResult();
        queueMicrotask(full);
      }),
    });
    const bot = Object.assign(new EventEmitter(), {
      registry, version: '1.21.1', _client: client, QUICK_BAR_START: 36,
      supportFeature: (name: string) => registry.supportFeature(name),
      craft: async () => {}, placeBlock: async () => {}, _updateBlockState() {},
      entity: { id: 1, position: new Vec3(0, 64, 0) }, game: { dimension: 'overworld' },
    }) as any;
    mf('mineflayer/lib/plugins/inventory.js')(bot, { hideErrors: true });
    function full() {
      client.emit('window_items', {
        windowId: 0, stateId: ++revision,
        items: server.slots.map((item: unknown) => Item.toNotch(item)),
        carriedItem: Item.toNotch(server.selectedItem),
      });
    }
    server.updateSlot(9, new Item(pickId, 1));
    server.updateSlot(12, new Item(pickId, 1));
    server.updateSlot(15, new Item(pickId, 1));
    full();
    installMineflayerFixes(bot, { info() {}, warn() {}, error() {}, debug() {} } as never);

    const recipe = {
      result: { id: null, count: 1 },
      inShape: [[{ id: pickId }, { id: pickId }]],
      requiresTable: false,
      preferredSlots: new Map([[pickId, [12, 15]]]),
    };
    const done = bot.craft(recipe, 1).catch((e: Error) => e);
    await vi.runAllTimersAsync();
    expect(await done).toBeUndefined();
    expect(clicks.some((c) => c.slot === 9)).toBe(false);
    expect(clicks.some((c) => c.slot === 12)).toBe(true);
    expect(clicks.some((c) => c.slot === 15)).toBe(true);
    expect(server.slots[9]?.type).toBe(pickId);
  });
});
