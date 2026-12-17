import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bot } from 'mineflayer';
import { afterEach, expect, it, vi } from 'vitest';
import { installWorldIdentity, readWorldIdentity, worldDimensionOf, worldScopedRealm } from '../core/world-scope.ts';
import { narrateWorldSegments } from '../core/terrain.ts';
import { applyMap, checkMark, nearestMark, parseMap } from '../core/landmarks.ts';
import { followRoute } from '../core/follow-route.ts';
import { ChestBook } from '../core/chests.ts';
import { Executor, runSkill } from '../core/executor.ts';
import { MinecraftWorld } from '../core/world.ts';
import { MINECRAFT_CLIENT_DEFAULTS, nullLogger } from '../src/client/index.ts';

const require = createRequire(import.meta.url);
const mf = createRequire(require.resolve('mineflayer'));
const directories: string[] = [];
afterEach(() => { for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks(); });
function bot() {
  return Object.assign(new EventEmitter(), {
    _client: Object.assign(new EventEmitter(), { registerChannel: vi.fn(), writeChannel: vi.fn() }),
    game: { dimension: 'overworld' }, username: 'fixture',
  }) as unknown as Bot;
}
function enter(b: Bot, key: string, event = 'login') {
  b._client.emit(event, { worldState: { name: key, dimension: 0, gamemode: 0 } });
}
function file() {
  const dir = mkdtempSync(join(tmpdir(), 'mc-world-scope-')); directories.push(dir);
  return join(dir, 'chests.json');
}
const at = { x: -500, y: 68, z: -475 };

it('retains the native level name with the real pinned Mineflayer game plugin, without changing its physics type', () => {
  const b = bot();
  const registry = require('minecraft-data')('1.21.1');
  // The native server registry_data packet maps dimension index 0 to this type.
  Object.assign(b, { registry: { ...registry, dimensionsArray: [{ name: 'minecraft:overworld' }],
    dimensionsByName: { overworld: { minY: -64, height: 384 } } },
    supportFeature: (name: string) => require('minecraft-data')('1.21.1').supportFeature(name) });
  mf('mineflayer/lib/plugins/game.js')(b, { brand: 'fixture' });
  const dispose = installWorldIdentity(b);
  const observed: unknown[] = [];
  b.on('game', () => observed.push(readWorldIdentity(b).key));
  enter(b, 'minecraft:overworld');
  expect(b.game.dimension).toBe('overworld');
  enter(b, 'minecraft:aincrad', 'respawn');
  expect(b.game.dimension).toBe('overworld');
  expect(readWorldIdentity(b)).toMatchObject({ key: 'minecraft:aincrad', dimensionType: 'overworld',
    uuid: null, instanceId: null, source: 'vanilla-respawn' });
  expect(observed).toEqual(['minecraft:overworld', 'minecraft:aincrad']);
  dispose();
});

it('keeps same-world identity and revision stable on respawn, and changes the namespace for a different world', () => {
  const b = bot(); installWorldIdentity(b); enter(b, 'minecraft:overworld');
  const original = worldScopedRealm('server-A', b), revision = readWorldIdentity(b).revision;
  enter(b, 'minecraft:overworld', 'respawn');
  expect(worldScopedRealm('server-A', b)).toBe(original);
  expect(readWorldIdentity(b).revision).toBe(revision);
  enter(b, 'minecraft:aincrad', 'respawn');
  expect(worldScopedRealm('server-A', b)).not.toBe(original);
  expect(readWorldIdentity(b).revision).toBeGreaterThan(revision);
});

it('restores only a known native world namespace across connections, and never merges different servers', () => {
  const first = bot(), second = bot(); installWorldIdentity(first); installWorldIdentity(second);
  expect(worldScopedRealm('server-A', first)).not.toBe(worldScopedRealm('server-A', second));
  enter(first, 'minecraft:aincrad'); enter(second, 'minecraft:aincrad');
  expect(worldScopedRealm('server-A', first)).toBe(worldScopedRealm('server-A', second));
  expect(worldScopedRealm('server-A', first)).not.toBe(worldScopedRealm('server-B', first));
});

it('accepts legacy worldName fields by payload capability, without mistaking a type for a world key', () => {
  const b = bot(); installWorldIdentity(b);
  b._client.emit('login', { worldName: 'custom:another_world', worldType: 'minecraft:overworld' });
  expect(readWorldIdentity(b).key).toBe('custom:another_world');
  const known = worldScopedRealm('server', b);
  b._client.emit('respawn', { dimension: 'minecraft:overworld' });
  expect(readWorldIdentity(b)).toMatchObject({ key: null, uuid: null, source: 'unknown' });
  const unknown = worldScopedRealm('server', b);
  expect(unknown).not.toBe(known);
  b._client.emit('respawn', {});
  expect(worldScopedRealm('server', b)).not.toBe(unknown);
});

it('does not resample identity timestamps on reads, sends nothing, and removes its listeners on connection end', () => {
  const b = bot(); const before = b._client.listenerCount('login'); installWorldIdentity(b); enter(b, 'minecraft:aincrad');
  const reading = readWorldIdentity(b);
  expect(readWorldIdentity(b)).toEqual(reading);
  expect(b._client.listenerCount('login')).toBe(before + 1);
  b.emit('end', 'fixture');
  expect(b._client.listenerCount('login')).toBe(before);
  expect(readWorldIdentity(b).key).toBeNull();
  expect((b._client as any).writeChannel).not.toHaveBeenCalled();
});

it('keeps identical chest coordinates, item counts and due furnaces separate in two overworld worlds', () => {
  const book = new ChestBook(file());
  const main = book.forRealm('server/world:overworld'), aincrad = book.forRealm('server/world:aincrad');
  main.remember('overworld', at, [{ name: 'arrow', count: 16 }], 1, 27);
  aincrad.remember('overworld', at, [{ name: 'oak_log', count: 2 }], 1, 27);
  aincrad.rememberFurnace('overworld', { ...at, x: at.x + 1 }, 'furnace',
    { input: null, fuel: null, output: { name: 'iron_ingot', count: 1 } }, 1, 2);
  expect(main.get('overworld', at)?.items).toEqual([{ name: 'arrow', count: 16 }]);
  expect(aincrad.get('overworld', at)?.items).toEqual([{ name: 'oak_log', count: 2 }]);
  expect(main.tally('overworld')).toEqual({ arrow: 16 });
  expect(main.itemSources('overworld', 'oak_log')).toEqual([]);
  expect(main.due(3)).toEqual([]);
  expect(aincrad.due(3)).toHaveLength(1);
  expect(main.inCells('overworld', [at])).toHaveLength(1);
  expect(main.loadedFurnaces('overworld')).toEqual([]);
});

it('preserves legacy records without silently assigning them to a newly observed world', () => {
  const path = file(), legacy = new ChestBook(path);
  legacy.remember('overworld', at, [{ name: 'diamond', count: 5 }], 1, 27);
  const bytes = readFileSync(path);
  const restored = new ChestBook(path), modern = restored.forRealm('server/world:overworld');
  expect(modern.get('overworld', at)).toBeUndefined();
  expect(modern.chestsIn('overworld')).toEqual([]);
  expect(readFileSync(path)).toEqual(bytes);
  modern.remember('overworld', at, [{ name: 'arrow', count: 16 }], 1, 27);
  const again = new ChestBook(path);
  expect(again.get('overworld', at)?.items).toEqual([{ name: 'diamond', count: 5 }]);
  expect(again.forRealm('server/world:overworld').get('overworld', at)?.items).toEqual([{ name: 'arrow', count: 16 }]);
  modern.clear();
  expect(new ChestBook(path).get('overworld', at)?.items).toEqual([{ name: 'diamond', count: 5 }]);
});

it('freezes operation views so late old-world window results cannot overwrite the current world', () => {
  const book = new ChestBook(null); let realm = 'world-A';
  const executor = new Executor({ getBot: () => null, report() {}, nextId: () => 1, log: nullLogger(),
    getChests: () => book.forRealm(realm) });
  const oldView = (executor as any).precheckDeps(bot()).chests as ChestBook;
  realm = 'world-B';
  const newView = (executor as any).precheckDeps(bot()).chests as ChestBook;
  newView.remember('overworld', at, [{ name: 'arrow', count: 16 }], 1, 27);
  oldView.remember('overworld', at, [{ name: 'oak_log', count: 2 }], 1, 27);
  expect(newView.get('overworld', at)?.items).toEqual([{ name: 'arrow', count: 16 }]);
  expect(oldView.get('overworld', at)?.items).toEqual([{ name: 'oak_log', count: 2 }]);
});

it('recovers scoped keys after a legacy consumer omits the added record field while preserving old map keys', () => {
  const path = file(), book = new ChestBook(path);
  book.forRealm('world-A').remember('overworld', at, [{ name: 'arrow', count: 16 }], 1, 27);
  book.forRealm('world-B').remember('overworld', at, [{ name: 'oak_log', count: 2 }], 1, 27);
  const data = JSON.parse(readFileSync(path, 'utf8'));
  for (const value of Object.values(data) as Array<Record<string, unknown>>) delete value.realm;
  writeFileSync(path, JSON.stringify(data));
  const restored = new ChestBook(path);
  expect(restored.forRealm('world-A').get('overworld', at)?.items).toEqual([{ name: 'arrow', count: 16 }]);
  expect(restored.forRealm('world-B').get('overworld', at)?.items).toEqual([{ name: 'oak_log', count: 2 }]);
  expect(restored.get('overworld', at)).toBeUndefined();
});

it('the actual World realm key changes for a native level switch even when the dimension type stays overworld', () => {
  const b = bot(); installWorldIdentity(b); enter(b, 'minecraft:overworld');
  const world: any = Object.assign(Object.create(MinecraftWorld.prototype), {
    cfg: { host: 'fixture.test', port: 25565 }, bridge: { bot: b },
    worldIdentity: () => ({ key: 'fixture.test:25565', local: false }),
  });
  const original = world.realmKey();
  enter(b, 'minecraft:aincrad', 'respawn');
  expect(world.realmKey()).not.toBe(original);
  expect(world.realmKey()).toContain('minecraft:aincrad');
  expect(b.game.dimension).toBe('overworld');
});

it('the actual memory tool retains the server service identity while local notes follow the native map', async () => {
  const b = bot(); installWorldIdentity(b); enter(b, 'minecraft:overworld');
  const world: any = new MinecraftWorld({ cfg: { ...structuredClone(MINECRAFT_CLIENT_DEFAULTS), enabled: false,
    host: 'fixture.test', username: 'fixture', memoryAgentId: 'fixture-agent' } });
  world.bridge = { bot: b };
  world.host = { log: nullLogger() };
  const execute = vi.fn(async () => ({ fixture: true }));
  world.gameMemoryService = { execute };
  const tool = world.tools().find((value: any) => value.name === 'mc_memory');
  const args = { action: 'service', operation: 'prepare', payload: { query: 'historical route' } };
  await tool.handler(args, { role: 'main', log: nullLogger() });
  enter(b, 'minecraft:aincrad', 'respawn');
  await tool.handler(args, { role: 'main', log: nullLogger() });
  const [first, second] = execute.mock.calls.map(call => call[1] as any);
  expect(second.scope.realm).not.toBe(first.scope.realm);
  expect(second.serviceScope).toEqual(first.serviceScope);
  expect(first.serviceScope).toEqual({ realm: world.serverRealmKey(), account: 'offline:fixture', agent: 'fixture-agent' });
});

it('actual World request facts keep service scope stable across native levels and dimensions but isolate endpoints and accounts', async () => {
  const { methodHarness } = await import('./method-harness.ts');
  const r = methodHarness('1.21.1'), world = r.world as any, b = r.bot as unknown as Bot;
  const cfg = { host: 'fixture.test', port: 25565, auth: undefined, username: 'fixture', memoryAgentId: 'fixture-agent' };
  Object.assign(world.cfg, cfg);
  vi.spyOn(world, 'worldIdentity').mockImplementation(() => ({ key: `${world.cfg.host}:${world.cfg.port}`, local: false }));
  const dispose = installWorldIdentity(b);
  try {
    enter(b, 'minecraft:overworld');
    const first = r.world.requestFacts()!;
    expect(first.experience?.observation).not.toBeNull();
    expect(first.experience?.serviceScope).toEqual({ realm: world.serverRealmKey(), account: 'offline:fixture', agent: 'fixture-agent' });
    for (const [key, dimension] of [['minecraft:aincrad', 'overworld'], ['minecraft:the_nether', 'the_nether']]) {
      b.game.dimension = dimension;
      enter(b, key, 'respawn');
      const next = r.world.requestFacts()!;
      expect(next.world?.key).toBe(key);
      expect(next.experience?.scope.realm).not.toBe(first.experience?.scope.realm);
      expect(next.experience?.serviceScope).toEqual(first.experience?.serviceScope);
      expect(next.experience?.observation?.dimension).toBe(key);
      expect(next.world?.dimensionType).toBe(dimension);
      expect(next.experience?.scope.account).toBe(next.experience?.serviceScope?.account);
      expect(next.experience?.scope.agent).toBe(next.experience?.serviceScope?.agent);
    }
    for (const change of [{ host: 'another.test' }, { port: 25566 }, { username: 'another' }, { auth: 'microsoft' }]) {
      Object.assign(world.cfg, cfg, change);
      const next = r.world.requestFacts()!.experience!;
      expect(next.serviceScope).not.toEqual(first.experience?.serviceScope);
      expect(next.serviceScope).toEqual({ realm: world.serverRealmKey(),
        account: `${world.cfg.auth ?? 'offline'}:${world.cfg.username}`, agent: next.scope.agent });
    }
  } finally { dispose(); r.close(); }
});

it.each(['disconnected', 'stopped', 'snapshot-unavailable', 'body-not-ready'] as const)(
  'actual World request facts expose configured scope without spatial observation when %s', async phase => {
    const { methodHarness } = await import('./method-harness.ts');
    const r = methodHarness('1.21.1'), world = r.world as any;
    const dispose = installWorldIdentity(r.bot as unknown as Bot);
    try {
      enter(r.bot as unknown as Bot, 'minecraft:aincrad');
      const first = r.world.requestFacts()!.experience!;
      const snapshot = vi.spyOn(world, 'snapshot').mockReturnValue(null);
      if (phase === 'disconnected' || phase === 'stopped') {
        world.bridge = { connected: false, connectionState: { active: true, phase,
          serverLogin: { stage: 'required', reason: 'fixture' } } };
      } else if (phase === 'body-not-ready') {
        const { installNativeBodyReadiness } = await import('../core/body-readiness.ts');
        const body = installNativeBodyReadiness(r.bot as any);
        r.bot.emit('respawn');
        try {
          const facts = r.world.requestFacts()!;
          expect(facts.experience?.serviceScope).toEqual(first.serviceScope);
          expect(facts.experience?.observation).toBeNull();
          expect(facts.world?.key).toBeNull();
          expect(facts.decision).toBeUndefined();
          expect(snapshot).not.toHaveBeenCalled();
        } finally { body.dispose(); }
        return;
      }
      const facts = r.world.requestFacts()!;
      expect(facts.experience?.serviceScope).toEqual(first.serviceScope);
      expect(facts.experience?.observation).toBeNull();
      expect(facts.world).toMatchObject({ key: null, uuid: null, instanceId: null, source: 'unknown' });
      const identity = JSON.parse(facts.parts!.find(part => part.key === 'identity')!.text);
      expect(identity.realm).toBeNull();
      expect(identity.world.key).toBeNull();
      expect(facts.decision).toBeUndefined();
      expect(facts.decisionStability).toBeUndefined();
      expect(facts.options).toBeUndefined();
      if (phase !== 'snapshot-unavailable') expect(snapshot).not.toHaveBeenCalled();
      world.cfg.username = 'another-account';
      expect(r.world.requestFacts()!.experience?.serviceScope).not.toEqual(first.serviceScope);
      world.cfg.host = 'another.test';
      expect(r.world.requestFacts()!.experience?.serviceScope?.realm).not.toBe(first.serviceScope?.realm);
    } finally { dispose(); r.close(); }
  });

it.each([false, true])('World invalidates spatial facts only when the native world actually changes (switch=%s)', change => {
  const b = bot(); installWorldIdentity(b); enter(b, 'minecraft:overworld');
  const oldFacts = { world: readWorldIdentity(b) };
  const world: any = Object.assign(Object.create(MinecraftWorld.prototype), {
    cfg: { host: 'fixture.test', port: 25565 }, bridge: { bot: b },
    worldIdentity: () => ({ key: 'fixture.test:25565', local: false }),
    serverQueries: { reset: vi.fn() }, proximityVoice: {disconnect:vi.fn()}, setBodyInhibited: vi.fn(), attention: { reset: vi.fn() },
    extensionRespawn: vi.fn(), bodyLease: { revive: vi.fn() }, resetBodyOwners: vi.fn(),
    idleContext: { clear: vi.fn() }, setPersonalSpawn: vi.fn(), syncRealm: vi.fn(),
    voluntaryTravelCutTimes: [], recentGoalActions: [],
    goals: () => ({ list: [{}] }), noteWorldSwitch: vi.fn(), scheduleRespawnConfirmation: vi.fn(),
    proximity: { clear: vi.fn() }, playerObservations: { clear: vi.fn() }, flocks: { clear: vi.fn() },
    matureAnnounced: { clear: vi.fn() }, emit: vi.fn(), resyncSpectatorForDimension: vi.fn(),
    executor: { cancelForDimensionChange: vi.fn() },
    combat: { onConnectionLost: vi.fn() }, reflexes: { stop: vi.fn(), start: vi.fn() },
    publicChatFloor: { reset: vi.fn() }, lastDirectSpeakerAt: new Map([['Alex', 1]]),
    lastWhisperFrom: new Map(), speakerRepliesSinceIncoming: new Map(), chatEpoch: 0,
    publicBystanders: new Map(), incomingChatBindings: new Map([['old', {}]]),
    requestFactsCache: oldFacts, lastReported: oldFacts, journeyBlocks: { dimension: 'overworld' },
  });
  world.spatialRealm = world.realmKey();
  enter(b, change ? 'minecraft:aincrad' : 'minecraft:overworld', 'respawn');
  world.onRespawn();
  expect(world.syncRealm).toHaveBeenCalledTimes(change ? 1 : 0);
  expect(world.proximityVoice.disconnect).toHaveBeenCalledTimes(change ? 1 : 0);
  expect(world.noteWorldSwitch).toHaveBeenCalledTimes(change ? 1 : 0);
  expect(world.publicChatFloor.reset).toHaveBeenCalledTimes(change ? 1 : 0);
  expect(world.lastDirectSpeakerAt.has('Alex')).toBe(!change);
  expect(world.incomingChatBindings.has('old')).toBe(!change);
  expect(world.executor.cancelForDimensionChange).toHaveBeenCalledTimes(change ? 1 : 0);
  expect(world.combat.onConnectionLost).toHaveBeenCalledTimes(change ? 1 : 0);
  expect(world.reflexes.stop).toHaveBeenCalledTimes(change ? 1 : 0);
  expect(world.reflexes.start).toHaveBeenCalledTimes(change ? 1 : 0);
  if (change) expect(world.executor.cancelForDimensionChange).toHaveBeenCalledWith('minecraft:overworld', 'minecraft:overworld',
    { from: 'minecraft:overworld', to: 'minecraft:aincrad' });
  expect(world.lastReported).toBe(change ? null : oldFacts);
  expect(world.requestFactsCache).toBe(change ? null : oldFacts);
  expect(world.idleContext.clear).toHaveBeenCalledTimes(change ? 1 : 0);
  if (change) {
    enter(b, 'minecraft:world_new', 'respawn');
    world.observeNativeWorldChange(b);
    expect(world.emit.mock.calls.at(-1)[1]).toContain('本服仍有 1 条目标');
    expect(world.executor.cancelForDimensionChange).toHaveBeenLastCalledWith('minecraft:overworld', 'minecraft:overworld',
      { from: 'minecraft:aincrad', to: 'minecraft:world_new' });
    expect(world.emit).toHaveBeenLastCalledWith('minecraft.event', expect.stringContaining('从「minecraft:aincrad」'), true,
      expect.objectContaining({ meta: { worldTransition: { from: 'minecraft:aincrad', to: 'minecraft:world_new', dimensionType: 'minecraft:overworld' } } }));
  }
});

it('separates custom overworld-type worlds (e.g. minecraft:world_new vs minecraft:overworld) in snapshots, mc_map, and follow_route', async () => {
  const b = bot(); installWorldIdentity(b); enter(b, 'minecraft:world_new');
  expect(worldDimensionOf(b)).toBe('minecraft:world_new');

  // 1. Snapshot does not misleadingly label custom world_new with bare "主世界"
  const segs = narrateWorldSegments({
    biome: 'savanna', dimension: 'overworld', world: readWorldIdentity(b), gameMode: 'survival',
    position: { x: -1304, y: 80, z: -205 }, standingOn: 'grass_block', footing: { name: 'grass_block', onGround: true } as never, vehicle: null,
    facing: 'north', heading: null, motion: 'still', speed: 0, onGround: true,
    timeOfDay: 6000, raining: false, light: 15, realTime: '00:40:00',
    health: 20, maxHealth: 20, food: 20, oxygen: 20, inWater: false, xpLevel: 0,
    equipment: [], effects: [], entities: [], entitiesOmitted: 0,
    nearbyBlocks: [], players: [], terrain: [], blocksScanned: true,
    inventory: [], invSynced: true, heldItem: null,
  });
  const place = segs.find(s => s.key === 'place')?.text ?? '';
  expect(place).toContain('minecraft:world_new');
  expect(place).toContain('坐标不通用');
  expect(place).not.toContain('，主世界，世界 minecraft:world_new');

  // 2. mc_map defaults omitted dimension to worldDimensionOf(bot) and isolates it from minecraft:overworld
  const table = { list: [] as any[] };
  const op = parseMap({ set: [{ name: '白菊村仓库', pos: [-1304, 80, -205], kind: '箱' }] }, worldDimensionOf(b));
  expect('error' in op).toBe(false);
  if (!('error' in op)) {
    applyMap(table, op, { at: 1, dimension: 'minecraft:world_new', me: { x: -1300, y: 80, z: -200 }, peek: null, clock: () => '00:40:00' });
  }
  expect(table.list[0].dimension).toBe('minecraft:world_new');
  expect(nearestMark(table.list, { x: -1300, y: 80, z: -200 }, 'minecraft:overworld')).toBeNull();
  expect(checkMark(table.list[0], () => 'chest', 'minecraft:overworld').verdict).toBe('other-dimension');

  // 3. followRoute rejects dimension:'overworld' while standing in minecraft:world_new
  (b as any).entity = { position: { x: 0, y: 64, z: 0, clone: () => ({ x: 0, y: 64, z: 0 }) } };
  await expect(followRoute(b, { waypoints: [{ at: [1, 64, 0], posture: 'walk' }], avoid: [], avoidBlocks: [], radius: 0.12, timeoutMs: 5000, dimension: 'overworld' },
    { aborted: () => false } as never)).rejects.toThrow(/minecraft:world_new/);
  const ctx = { aborted: () => false, log: nullLogger() };
  await expect(runSkill(b, { skill: 'goto', at: [0, 64, 0], dimension: 'overworld' }, ctx as never))
    .rejects.toThrow(/minecraft:world_new/);
  await expect(runSkill(b, { skill: 'swim', at: [0, 64, 0], dimension: 'overworld', reserveOxygen: 2,
    maxDurationMs: 1000 }, ctx as never)).rejects.toThrow(/世界不符/);
});

it('reads a custom world mark in the actual World snapshot without measuring vanilla marks', async () => {
  const { methodHarness } = await import('./method-harness.ts');
  const r = methodHarness('1.21.11');
  const b = r.bot as unknown as Bot;
  const dispose = installWorldIdentity(b);
  try {
    enter(b, 'world_new');
    const map = r.world.tools().find(tool => tool.name === 'mc_map')!;
    const context = { role: 'main' as const, log: nullLogger() };
    await map.handler({ set: [
      { name: '该世界作坊', pos: [7, 64, 0], kind: '地标' },
      { name: '旧世界作坊', dimension: 'minecraft:overworld', pos: [0, 64, 0], kind: '地标' },
    ] }, context);
    const reply = await map.handler({}, context);
    const marks = String(reply).split('\n');
    expect(marks.find(line => line.includes('该世界作坊'))).toMatch(/minecraft:world_new.*在你/);
    expect(marks.find(line => line.includes('旧世界作坊'))).not.toMatch(/在你|脚下/);
    const place = r.world.requestFacts()?.parts?.find(part => part.key === 'place')?.text;
    expect(place).toContain('世界 minecraft:world_new（主世界类型，与 minecraft:overworld 坐标不通用）');
    expect(place).toContain('离「该世界作坊」');
    expect(place).not.toContain('旧世界作坊');
  } finally { dispose(); r.close(); }
});

// Both levels below have the same dimension type and coordinates.
it('projects the native level for fast travel without changing the physics dimension', async () => {
  const {methodHarness}=await import('./method-harness.ts');
  const r=methodHarness('1.21.11'), b=r.bot as unknown as Bot;
  const dispose=installWorldIdentity(b);
  try {
    const read=()=>r.world.requestFacts()!;
    const assertScope=(key:string)=>{
      const facts=read();
      expect(facts.decisionStability?.dimension).toBe(key);
      expect(facts.decision?.state.dimension).toBe(key);
      expect(b.game.dimension).toBe('overworld');
    };
    assertScope('minecraft:overworld');
    enter(b,'valley');
    assertScope('minecraft:valley');
    enter(b,'server:harbor','respawn');
    assertScope('server:harbor');
  } finally {dispose();r.close();}
});

it('dispatches fast exploration only in the selected level even across the body IPC gap', async () => {
  const {methodHarness}=await import('./method-harness.ts');
  const {explorationActions}=await import('../src/client/exploration.ts');
  const r=methodHarness('1.21.11'), b=r.bot as unknown as Bot;
  const dispose=installWorldIdentity(b);
  try {
    enter(b,'valley');
    const requested:unknown[]=[];
    const host={decisions:{request:async(input:any)=>{
      requested.push(input.state.dimension);
      const choices=Object.keys(input.questions.action.criteria);
      return {model:'fixture',answers:{action:{choice:'south',confidence:1,
        probabilities:Object.fromEntries(choices.map(k=>[k,k==='south'?1:0]))}}};
    }}} as unknown as import('../src/client/contracts.ts').WorldHost;
    const original=r.world.tools().find(t=>t.name==='mc_do')!;
    const args={explore:{direction:'south',distance:64}};
    const context={role:'main' as const, log:r.host.log};
    const prepare=explorationActions(()=>host,()=>r.world.requestFacts(),()=> 'fixture');
    const blocked=await prepare({...original,handler:(x,c)=>{
      enter(b,'highlands','respawn');
      return original.handler(x,c);
    }}).handler(args,context);
    expect(blocked).toMatchObject({failed:true,data:{status:'stale',executed:false}});
    expect(r.exec.status()).toMatchObject({running:null,waiting:[]});
    const roundTrip=await prepare({...original,handler:(x,c)=>{
      enter(b,'valley','respawn');
      enter(b,'highlands','respawn');
      return original.handler(x,c);
    }}).handler(args,context);
    expect(roundTrip).toMatchObject({failed:true,data:{status:'stale',executed:false}});
    expect(r.exec.status()).toMatchObject({running:null,waiting:[]});
    const ok=await prepare(original).handler(args,context);
    expect(requested).toEqual(['minecraft:valley','minecraft:highlands','minecraft:highlands']);
    expect(ok).toMatchObject({data:{exploration:{dimension:'minecraft:highlands',choice:'south'}},execution:{kind:'task',phase:'accepted',terminal:false,evidence:{localId:1}}});
  } finally {dispose();r.close();}
});
