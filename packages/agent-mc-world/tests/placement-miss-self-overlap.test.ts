import { installPavedSpace } from '../core/paved-space.ts';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installMineflayerFixes } from '../core/mineflayer-fixes.ts';
import { pathSupportBackoffs } from '../core/path-support-backoff.ts';

const require = createRequire(import.meta.url);
const registry = require('minecraft-data')('1.21.1');
const Blocks = createRequire(require.resolve('mineflayer'))('prismarine-block')('1.21.1');
const log = { info() {}, warn() {}, error() {}, debug() {} };

afterEach(() => {
  vi.useRealTimers();
});

function makePlacementRig(feet: Vec3, heldName = 'cobblestone') {
  const world = new Map<string, any>();
  const block = (name: string, position: Vec3) => {
    const b = Blocks.fromStateId(registry.blocksByName[name].minStateId, 0);
    b.position = position;
    return b;
  };
  const set = (p: Vec3, name: string) => world.set(p.toString(), block(name, p));
  const dest = new Vec3(-693, 63, 419);
  const support = dest.offset(0, -1, 0);
  set(support, 'stone');

  const events: Array<{ event: string; msg?: string; data?: Record<string, unknown> }> = [];
  let accept = false;
  let pathBuilding = false;
  const item = { name: heldName, count: 16, type: registry.itemsByName[heldName].id };

  const bot = Object.assign(new EventEmitter(), {
    registry,
    game: { dimension: 'overworld' },
    entity: { position: feet.clone(), width: 0.6, height: 1.8, eyeHeight: 1.62, onGround: false, effects: {} },
    entities: {},
    heldItem: item,
    inventory: { items: () => [item], slots: [] },
    _client: Object.assign(new EventEmitter(), { write() {} }),
    craft: async () => {},
    placeBlock: async () => {},
    lookAt: async () => {},
    setControlState: vi.fn(),
    pathfinder: { isBuilding: () => pathBuilding, setGoal() {} },
    blockAt: (p: Vec3) => world.get(p.toString()) ?? block('air', p),
    _genericPlace: async (ref: any, face: Vec3) => {
      const target = ref.position.plus(face);
      if (accept) set(target, heldName);
    },
  }) as unknown as Bot & { placeMisses?: Array<{ was: string; x: number; y: number; z: number; at: number }> };

  Object.assign(bot, { world: { getBlock: bot.blockAt } });
  installMineflayerFixes(bot, log as never, { write: (entry: any) => events.push(entry) } as never);

  return {
    bot,
    dest,
    support,
    events,
    setAccept: (v: boolean) => { accept = v; },
    setPathBuilding: (v: boolean) => { pathBuilding = v; },
    place: () => bot.placeBlock(bot.blockAt(support)!, new Vec3(0, 1, 0)),
  };
}

describe('placement negative cache avoids self-hitbox poisoning and prunes on confirmation', () => {
  it('does not add a cell to placeMisses when the player hitbox overlaps the target block', async () => {
    vi.useFakeTimers();
    // Exact live geometry from 21:46:09 where feet.x=-692.5 (halfWidth 0.3 -> -692.8 < -692) overlaps (-693, 63, 419)
    const r = makePlacementRig(new Vec3(-692.5, 63.43, 419.45), 'cobblestone');
    const failed = r.place().then(() => null, (e) => e as Error);
    await vi.runAllTimersAsync();
    expect(await failed).toBeInstanceOf(Error);
    expect(r.bot.placeMisses ?? []).toHaveLength(0);
    const diag = r.events.find((e) => e.event === 'place-unconfirmed');
    expect(diag?.data?.selfOverlap).toBe(true);
    expect(diag?.msg).toContain('自身碰撞箱与目标格重叠');
  });

  it('backs off repeating a path-owned overlap without forbidding an explicit placement', async () => {
    vi.useFakeTimers();
    const r = makePlacementRig(new Vec3(-692.5, 63.43, 419.45));
    r.setPathBuilding(true);
    const failed = r.place().catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    expect(await failed).toBeInstanceOf(Error);
    expect(r.bot.placeMisses ?? []).toHaveLength(0);
    expect(pathSupportBackoffs(r.bot, Date.now())?.get('-693,63,419')).toMatchObject({ block: 'air' });
    expect(r.events.find(e => e.event === 'path-support-unconfirmed')?.data?.backedOff).toBe(true);

    r.setPathBuilding(false);
    r.setAccept(true);
    const accepted = r.place();
    await vi.runAllTimersAsync();
    await accepted;
    expect(r.bot.blockAt(r.dest)?.name).toBe('cobblestone');
    expect(pathSupportBackoffs(r.bot, Date.now())).toBeUndefined();
  });

  it('still caches genuine unconfirmed placements when player hitbox does not overlap', async () => {
    vi.useFakeTimers();
    const r = makePlacementRig(new Vec3(-691.0, 63.0, 419.5), 'cobblestone');
    const failed = r.place().then(() => null, (e) => e as Error);
    await vi.runAllTimersAsync();
    expect(await failed).toBeInstanceOf(Error);
    expect(r.bot.placeMisses).toHaveLength(1);
    expect(r.bot.placeMisses?.[0]).toMatchObject({ x: -693, y: 63, z: 419, was: 'air' });
    const diag = r.events.find((e) => e.event === 'place-unconfirmed');
    expect(diag?.data?.selfOverlap).toBe(false);
  });

  it('prunes stale placeMisses entries for a cell once a placement is confirmed there', async () => {
    vi.useFakeTimers();
    const r = makePlacementRig(new Vec3(-691.0, 63.0, 419.5), 'cobblestone');
    r.bot.placeMisses = [
      { x: -693, y: 63, z: 419, was: 'air', at: Date.now() - 500_000 },
      { x: -690, y: 63, z: 419, was: 'air', at: Date.now() },
    ];
    r.setAccept(true);
    const p = r.place();
    await vi.runAllTimersAsync();
    await expect(p).resolves.toBeUndefined();
    expect(r.bot.placeMisses).toHaveLength(1);
    expect(r.bot.placeMisses?.[0]).toMatchObject({ x: -690, y: 63, z: 419 });
  });
});

it('guards the final placement attempt, leaving off-road placement available', async()=>{
  const r=makePlacementRig(new Vec3(-691.5,63,419.5),'crafting_table');
  const {x,y,z}=r.dest;
  const site:any={key:'lane',versionId:'v1',startedAt:1,pavedTrail:true,anchor:[x,y-1,z],
    blueprint:{size_xyz:[1,1,2],layers:[[['cobblestone'],['cobblestone']]],site_mode:'retrofit'}};
  let active=true;
  installPavedSpace(r.bot,()=>active?{desk:{get:()=>site,keys:()=>['lane']},paths:[]}:undefined);
  const place=vi.spyOn(r.bot as any,'_genericPlace');
  r.setAccept(true);
  await expect(r.place()).rejects.toMatchObject({code:'protection-denied'});
  expect(place).not.toHaveBeenCalled();
  expect(r.bot.placeMisses??[]).toHaveLength(0);
  active=false;
  await r.place();
  expect(place).toHaveBeenCalledOnce();
});
