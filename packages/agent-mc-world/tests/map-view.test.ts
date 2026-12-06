import { EventEmitter } from 'node:events';
import { inflateSync } from 'node:zlib';
import type { Bot } from 'mineflayer';
import { expect, it, vi } from 'vitest';
import { readHeldMap } from '../core/map-inspect.ts';
import { mapStateOf, trackMaps } from '../core/map-view.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { skillUse } from '../core/skills-interact.ts';
import type { SkillContext } from '../core/skill-context.ts';

const filled = (id: number) => ({
  name: 'filled_map', count: 1, componentMap: new Map([['map_id', { data: id }]]),
});
const empty = { name: 'map', count: 2 };
const legacy = { name: 'filled_map', count: 1, nbt: { value: { map: { value: 4 } } } };
const own = { type: 0, x: 0, z: 0, direction: 0 };
const monument = { type: 9, x: 2, z: -4, direction: 0, displayName: { value: 'Ocean' } };
const rect = {
  itemDamage: 5, scale: 2, locked: true, columns: 2, rows: 1, x: 64, y: 62, data: Buffer.from([0, 6]),
};

function mapBot() {
  const main = filled(5);
  const off = filled(7);
  const client = new EventEmitter();
  const fake = Object.assign(new EventEmitter(), {
    _client: client, heldItem: main,
    entity: { position: { x: 100, z: 200 } }, game: { dimension: 'overworld' },
    inventory: { slots: [off], items: () => [main, off, empty, legacy, { name: 'filled_map', count: 1 }] },
    getEquipmentDestSlot: () => 0,
    registry: { mapIcons: { 0: { name: 'player' }, 6: { name: 'player_off_map' }, 9: { name: 'monument' } } },
  });
  const bot = fake as unknown as Bot;
  trackMaps(bot);
  return { fake, bot, client };
}

function pngPixels(png: Buffer) {
  expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const width = png.readUInt32BE(16);
  expect(width).toBe(512);
  expect(png.readUInt32BE(20)).toBe(512);
  const bytes = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
  return (x: number, y: number) => [...bytes.subarray(y * (width * 3 + 1) + 1 + x * 3,
    y * (width * 3 + 1) + 4 + x * 3)];
}

it('lists held, off-hand and NBT maps, keeps empty forms distinct, and selects only carried IDs', () => {
  const { bot } = mapBot();
  const list = readHeldMap(bot, { list: true });
  expect(list).toMatchObject({ data: {
    status: 'listed', maps: [
      { id: 5, location: 'main_hand', knownPixels: 0 }, { id: 7, location: 'off_hand', knownPixels: 0 },
      { id: 4, location: 'inventory', knownPixels: 0 },
    ], emptyMaps: 2, unresolvedMaps: 1,
  } });
  expect(list.blobs).toBeUndefined();
  expect(readHeldMap(bot, { id: 8 }).data.status).toBe('not_carried');
  expect(readHeldMap(bot, {}).data.status).toBe('waiting');
  expect(readHeldMap(bot, { list: true }, { inventorySynced: false }).data.status).toBe('inventory_syncing');
});

it('merges only valid server rectangles and renders unsent pixels separately from known blank map paper', () => {
  const { bot, client } = mapBot();
  trackMaps(bot);
  expect(client.listenerCount('map')).toBe(1);
  client.emit('map', { ...rect, icons: [own, monument] });
  client.emit('map', { ...rect, columns: 1, x: 65, y: 63, data: Buffer.from([6]) });
  client.emit('map', { ...rect, x: 127 });
  client.emit('map', { ...rect, data: Buffer.from([6]) });
  const map = readHeldMap(bot, {});
  expect(map.data.selected).toMatchObject({
    id: 5, knownPixels: 3, locked: true, scale: 2, exploredRatio: 2 / 16384,
    icons: [{ type: 'player', px: 64, pz: 64 }, { type: 'monument', px: 65, pz: 62, label: 'Ocean' }],
  });
  client.emit('map', { itemDamage: 5, scale: 2, locked: true, columns: 0, icons: [] });
  const px = pngPixels(readHeldMap(bot, {}).blobs![0].bytes);
  expect(px(64 * 4 + 1, 62 * 4 + 1)).toEqual([214, 190, 150]);
  expect(px(128, 128)).toEqual([78, 82, 90]);
  expect(readHeldMap(bot, { image: false }).blobs).toBeUndefined();
  expect(readHeldMap(bot, {}).data.selected?.icons).toEqual([]);
});

it('offers only a conditional relative bearing for a current lone player marker on a remote map', () => {
  const { bot, fake, client } = mapBot();
  client.emit('map', { ...rect, icons: [own, monument] });
  const target = [65, 62];
  const relative = readHeldMap(bot, { target });
  expect(relative.data.selected?.target).toEqual({
    pixel: target, sample: 'charted',
    offset: { x: 4, z: -8, distance: 9, bearing: '东北', source: 'possible_player_marker' },
  });
  expect(relative.text).toContain('若唯一的图内玩家标记确实是你');
  expect(relative.data.selected?.centerXZ).toBeNull();

  fake.entity.position.x += 4;
  expect(readHeldMap(bot, { target, image: false }).data.selected?.target?.offset).toBeUndefined();
  client.emit('map', { ...rect, icons: [own, { ...own, type: 6, x: 127 }] });
  expect(readHeldMap(bot, { target, image: false }).data.selected?.target?.offset).toBeUndefined();
  const at = Date.now();
  client.emit('map', { ...rect, icons: [own] });
  const timer = vi.spyOn(Date, 'now').mockReturnValue(at + 20_000);
  try {
    expect(readHeldMap(bot, { target, image: false }).data.selected?.target?.offset).toBeUndefined();
  } finally { timer.mockRestore(); }
});

it('isolates sector origins and offsets across same-type worlds, even after returning at the same XYZ', () => {
  const { bot, client } = mapBot();
  const dispose = installWorldIdentity(bot);
  try {
    const read = (dimension?: string) => readHeldMap(bot, { target: [65, 62], image: false },
      dimension ? { metadata: () => ({ xCenter: 100, zCenter: 200, dimension, scale: 2 }) } : {}).data.selected!;
    client.emit('login', { worldName: 'minecraft:overworld' });
    client.emit('map', { ...rect, icons: [own] });
    expect(read().sectorOrigin).toBe('possible_player_marker');
    client.emit('respawn', { worldName: 'minecraft:world_new' });
    expect(read().target?.offset).toBeUndefined();
    expect(read().sectorOrigin).toBe('map_center');
    expect(read('minecraft:world_new').sectorOrigin).toBe('map_metadata');
    expect(read('minecraft:world_new').target?.offset?.source).toBe('map_metadata');
    client.emit('respawn', { worldName: 'minecraft:overworld' });
    expect(read().target?.offset).toBeUndefined();
    client.emit('map', { ...rect, icons: [own] });
    expect(read().sectorOrigin).toBe('possible_player_marker');
    expect(read('minecraft:world_new').sectorOrigin).toBe('map_center');
    expect(read('minecraft:world_new').target?.offset).toBeUndefined();
    const mismatched = readHeldMap(bot, { target: [65, 62], image: false }, {
      metadata: () => ({ xCenter: 100, zCenter: 200, dimension: 'minecraft:world_new', scale: 1 }),
    });
    expect(mismatched.text).toContain('坐标不通用');
    expect(mismatched.data.selected?.target?.offset).toBeUndefined();
  } finally { dispose(); }
});

it('projects target coordinates only with matching authoritative metadata and checks the current dimension', () => {
  const { bot, fake, client } = mapBot();
  client.emit('map', { ...rect, icons: [own, monument] });
  const target = [65, 62];
  const metadata = () => ({ xCenter: 100, zCenter: 200, dimension: 'minecraft:overworld', scale: 2 });
  expect(readHeldMap(bot, { target, image: false }, { metadata }).data.selected?.target).toMatchObject({
    worldXZ: [104, 192], offset: { x: 4, z: -8, distance: 9, bearing: '东北', source: 'map_metadata' },
  });
  fake.game.dimension = 'the_nether';
  expect(readHeldMap(bot, { target, image: false }, { metadata }).data.selected?.target).toEqual({
    pixel: target, sample: 'charted', worldXZ: [104, 192],
  });
  const wrongScale = () => ({ ...metadata(), scale: 1 });
  expect(readHeldMap(bot, { target, image: false }, { metadata: wrongScale }).data.selected?.target?.worldXZ).toBeUndefined();
  for (const args of [{ id: -1 }, { target: [1, 128] }, { target: [1] }, { list: true, id: 5 }, { image: 'false' }]) {
    expect(readHeldMap(bot, args).data.status).toBe('invalid');
  }
});

it('discards cached maps after a connection state change and never reads a cache from a different bot', () => {
  const { bot, client } = mapBot();
  client.emit('map', rect);
  const other = mapBot();
  expect(readHeldMap(other.bot, { id: 5 }).data.status).toBe('waiting');
  client.emit('start_configuration');
  expect(mapStateOf(bot, 5)).toBeNull();
  client.emit('map', rect);
  client.emit('end');
  expect(mapStateOf(bot, 5)).toBeNull();
});

it('reports directional uncharted sectors, offhand painting hint, and map crafting guidance when empty-handed', () => {
  const { bot, fake, client } = mapBot();
  // Paint the entire west half (x < 64) as charted terrain and leave east half (x >= 64) uncharted map paper
  const data = Buffer.alloc(128 * 128);
  for (let z = 0; z < 128; z++) {
    for (let x = 0; x < 128; x++) {
      data[z * 128 + x] = x < 64 ? 4 : 0; // 4 => base color 1 (grass), 0 => uncharted paper
    }
  }
  client.emit('map', { itemDamage: 4, scale: 1, locked: false, columns: 128, rows: 128, x: 0, y: 0, data, icons: [own] });
  // Map #4 is sitting in inventory (not main/off hand)
  const invRead = readHeldMap(bot, { id: 4, image: false });
  expect(invRead.data.status).toBe('ready');
  expect(invRead.data.selected?.location).toBe('inventory');
  expect(invRead.data.selected?.sectors).toHaveLength(8);
  const east = invRead.data.selected?.sectors.find((s) => s.direction === '东')!;
  const west = invRead.data.selected?.sectors.find((s) => s.direction === '西')!;
  expect(east.unexploredRatio).toBeGreaterThan(0.9);
  expect(west.chartedRatio).toBeGreaterThan(0.9);
  expect(invRead.text).toContain('未绘较多');
  expect(invRead.text).toContain('若唯一的图内玩家标记确实是你');
  expect(invRead.text).toContain('东(');
  expect(invRead.text).toContain('放到副手');

  // With authoritative local metadata matching current dimension, sectorOrigin upgrades to map_metadata
  const metaRead = readHeldMap(bot, { id: 4, image: false }, {
    metadata: () => ({ xCenter: 100, zCenter: 200, dimension: 'minecraft:overworld', scale: 1 }),
  });
  expect(metaRead.data.selected?.sectorOrigin).toBe('map_metadata');
  expect(metaRead.text).toContain('以当前所在位置为参考');

  // Empty-handed bot receives actionable map crafting guidance without overclaiming server recipes
  fake.heldItem = null as any;
  fake.inventory.slots = [null as any];
  fake.inventory.items = () => [];
  const none = readHeldMap(bot, {});
  expect(none.data.status).toBe('no_maps');
  expect(none.text).toContain('8 张纸 + 1 个指南针');
  expect(none.text).toContain('以当前服配方为准');
  expect(none.text).toContain('guide/map_exploration');
});

it('reports the newly created filled_map id and offhand painting guidance only when an empty map is actually consumed', async () => {
  vi.useFakeTimers();
  try {
    const items: any[] = [{ name: 'map', count: 1, slot: 36 }];
    const bot = {
      _client: { write: vi.fn() },
      heldItem: items[0],
      currentWindow: null,
      inventory: {
        items: () => items,
        slots: Array.from({ length: 46 }, (_, i) => (i === 36 ? items[0] : null)),
      },
      registry: { foodsByName: {}, blocksByName: {} },
      equip: vi.fn(async () => {}),
      activateItem: vi.fn(() => {
        items.length = 0;
        const created = filled(12);
        items.push(created);
        bot.heldItem = created;
      }),
      deactivateItem: vi.fn(),
    } as unknown as Bot;
    const ctx = { aborted: () => false } as SkillContext;
    const pending = skillUse(bot, { skill: 'use', item: 'map' }, ctx);
    await vi.runAllTimersAsync();
    const receipt = await pending;
    expect(receipt).toContain('消耗空白地图并新增成品地图 #12');
    expect(receipt).toContain('"hand":"off"');
    expect(receipt).toContain('mc_view_map {"id":12}');
  } finally {
    vi.useRealTimers();
  }
});
