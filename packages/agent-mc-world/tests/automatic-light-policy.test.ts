import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bot } from 'mineflayer';
import minecraftData from 'minecraft-data';
import { Vec3 } from 'vec3';
import { expect, it, vi } from 'vitest';
import { PolicyBook, loadPolicy, parsePolicy } from '../core/policy.ts';
import { lightNames, Upkeep } from '../core/placement.ts';
import type { SkillContext } from '../core/skill-context.ts';

const rubble = ['cobblestone', 'diorite', 'granite', 'cobbled_deepslate'];

it('rejects a mistaken list without changing lighting, scaffold, or other independent settings', () => {
  const p = parsePolicy({ light: ['torch', ...rubble], lightWhen: 'anywhere', scaffold: rubble });
  expect(p.patch).toEqual({ lightWhen: 'anywhere', scaffold: rubble });
  expect(p.notes).toEqual([expect.objectContaining({ field: 'light', why: expect.stringMatching(/torch.*scaffold/u) })]);
  expect(parsePolicy({ light: [] }).patch).toEqual({ light: [] });
  expect(parsePolicy({ light: ['minecraft:soul_torch', 'torch', 'soul_torch'] }).patch.light).toEqual(['soul_torch', 'torch']);
  for (const name of ['redstone_wall_torch', 'stone', 'lantern', 'glowstone', 'unknown_torch', '']) {
    expect(parsePolicy({ light: [name] }).patch).not.toHaveProperty('light');
  }
});

it('loads only safe lights from old files, preserving opt-out and never spending a substitute', () => {
  const dir = mkdtempSync(join(tmpdir(), 'torch-ledger-'));
  try {
    const path = join(dir, 'policy.json');
    for (const [bad, good] of [
      [rubble, []], [['torch', 'granite', 'soul_torch'], ['torch', 'soul_torch']], [[], []],
    ]) {
      const source = JSON.stringify({ light: bad, scaffold: rubble, lightWhen: 'anywhere' });
      writeFileSync(path, source);
      expect(loadPolicy(path)).toMatchObject({ light: good, scaffold: rubble, lightWhen: 'anywhere' });
      expect(readFileSync(path, 'utf8')).toEqual(source);
      const book = new PolicyBook(path);
      book.set({ light: rubble, travel: 'dig' });
      expect(book.get()).toMatchObject({ light: good, travel: 'dig' });
      expect(loadPolicy(path).light).toEqual(good);
    }
    expect(loadPolicy(null).light).toBeNull();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function scene(materials: string[], version = '1.21.11') {
  const data = minecraftData(version);
  const items = materials.map((name, i) => ({ name, count: 1, slot: i + 9, type: data.itemsByName[name]?.id }));
  const bot = {
    entity: { position: new Vec3(.5, 60, .5) }, registry: data,
    world: { getBlockLight: () => 0, getSkyLight: () => 0 },
    blockAt: vi.fn((p: Vec3) => ({ position: p, name: p.y < 60 ? 'stone' : 'air', boundingBox: p.y < 60 ? 'block' : 'empty' })),
    inventory: { items: vi.fn(() => items) }, equip: vi.fn(), placeBlock: vi.fn(), setControlState: vi.fn(),
  } as unknown as Bot;
  const ctx = {
    aborted: () => false,
    policy: { get: () => ({ light: materials, lightWhen: 'anywhere' }) },
    permitResourcePlacement: vi.fn(() => ({ ok: true, finish: vi.fn() })),
  } as unknown as SkillContext;
  return { bot, ctx };
}

it.each(['1.21.1', '1.21.11'])('does not queue inventory swaps or face retries at every dark stair on %s', async version => {
  const { bot, ctx } = scene(rubble, version);
  for (let i = 0; i < 29; ++i) {
    bot.entity.position.y--;
    await new Upkeep(bot, ctx).light(undefined, i % 2 ? 'travel' : 'dig');
  }
  expect(ctx.permitResourcePlacement).not.toHaveBeenCalled();
  expect(bot.equip).not.toHaveBeenCalled();
  expect(bot.placeBlock).not.toHaveBeenCalled();
  expect(lightNames(ctx)).toBeNull();
});

it('honors enabled lights and the connected registry before any placement', async () => {
  const { bot, ctx } = scene(['torch']);
  expect(lightNames(ctx, bot.registry)).toEqual(['torch']);
  const old = scene(['copper_torch'], '1.21.1');
  const modern = scene(['copper_torch']);
  expect(lightNames(old.ctx, old.bot.registry)).toBeNull();
  expect(lightNames(modern.ctx, modern.bot.registry)).toEqual(['copper_torch']);
  expect(lightNames(scene(['redstone_torch', 'granite']).ctx, bot.registry)).toEqual(['redstone_torch']);
  expect(lightNames({} as SkillContext)).toEqual(['torch']);
  expect(lightNames(scene([]).ctx)).toBeNull();
  // Even a matching name must not cause repeated attempts if the block collides.
  const registry = { blocksByName: { torch: { boundingBox: 'block', emitLight: 14 } } } as unknown as Bot['registry'];
  expect(lightNames(ctx, registry)).toBeNull();
});

it('never sends a placement or spends a permit as successful if the actual hand disagrees', async () => {
  const { bot, ctx } = scene(['torch']);
  const finish = vi.fn();
  ctx.permitResourcePlacement = vi.fn(() => ({ ok: true as const, finish }));
  Object.assign(bot, { heldItem: { name: 'cobblestone', count: 3 } });
  await new Upkeep(bot, ctx).light();
  expect(bot.equip).toHaveBeenCalledOnce();
  expect(bot.placeBlock).not.toHaveBeenCalled();
  expect(finish).toHaveBeenCalledWith(false);
});

it.each(['1.21.1', '1.21.11'])('places an available torch on a confirmed support on %s', async version => {
  const { bot, ctx } = scene(['torch'], version);
  const finish = vi.fn();
  ctx.permitResourcePlacement = vi.fn(() => ({ ok: true as const, finish }));
  const feet = bot.entity.position.floored();
  let placed = false;
  const oldRead = bot.blockAt;
  bot.blockAt = ((p: Vec3) => placed && p.equals(feet)
    ? { name: 'torch', position: p, boundingBox: 'empty' }
    : oldRead(p)) as Bot['blockAt'];
  bot.equip = vi.fn(async item => { Object.assign(bot, { heldItem: item }); });
  bot.placeBlock = vi.fn(async () => { placed = true; });
  await new Upkeep(bot, ctx).light();
  expect(bot.placeBlock).toHaveBeenCalledOnce();
  expect(finish).toHaveBeenCalledWith(true);
});

it('does not swap a stack from an unconfirmed snapshot, an open window or a loaded cursor', async () => {
  for (const mode of ['sync', 'open', 'cursor']) {
    const { bot, ctx } = scene(['torch']);
    if (mode === 'sync') ctx.inventorySynced = () => false;
    if (mode === 'open') Object.assign(bot, { currentWindow: {} });
    if (mode === 'cursor') Object.assign(bot.inventory, { selectedItem: { name: 'dirt' } });
    await new Upkeep(bot, ctx).light();
    expect(bot.equip).not.toHaveBeenCalled();
    expect(ctx.permitResourcePlacement).not.toHaveBeenCalled();
  }
});
