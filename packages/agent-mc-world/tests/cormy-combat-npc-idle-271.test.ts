import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { EventEmitter } from 'node:events';
import { io } from 'socket.io-client';
import { Vec3 } from 'vec3';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { positiveDimension } from '../core/geometry.ts';
import { canSeeEntity } from '../core/terrain.ts';
import { CombatSession, type CombatTuning } from '../core/combat.ts';
import { isNativeAggressor, noteNativeAggressor } from '../core/entity-threat.ts';
import { startModernViewer, viewerEntity } from '../core/modern-viewer.ts';
import { isKnownTarget } from '../core/entity-facts.ts';
import { useEntityOf } from '../core/skills-interact.ts';
import { skillTrade } from '../core/skills-gather.ts';
import { precheckStep } from '../core/precheck.ts';
import { IdleReadinessWakePolicy } from '../src/client/idle-readiness-wake.ts';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { freeViewerPort, viewerBot } from './fixtures/viewer-bot.ts';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

describe('271 fix 1: zero-dimension entity safety & unknown provoked ranged combat', () => {
  it('positiveDimension rejects zero, negative, NaN and non-numbers', () => {
    expect(positiveDimension(0, 1.8)).toBe(1.8);
    expect(positiveDimension(-0.5, 1)).toBe(1);
    expect(positiveDimension(Number.NaN, 0.6)).toBe(0.6);
    expect(positiveDimension(undefined, 1)).toBe(1);
    expect(positiveDimension(0.9, 1.8)).toBe(0.9);
  });

  it('canSeeEntity aims into positive body height when prismarine-entity defaults height to 0', () => {
    const rayTargets: number[] = [];
    const bot = {
      entity: { id: 1, position: new Vec3(0, 64, 0), eyeHeight: 1.62 },
      world: {
        raycast(eye: Vec3, dir: Vec3, dist: number) {
          const endY = eye.y + dir.y * dist;
          rayTargets.push(endY);
          // Simulate hitting the solid floor block when a ray terminates at y <= 64.05.
          return endY <= 64.05 ? { name: 'stone', position: new Vec3(5, 63, 0) } : null;
        },
      },
    };
    const bareEntity = { id: 72142850, position: new Vec3(5, 64, 0), height: 0, width: 0, isValid: true };
    expect(canSeeEntity(bot, bareEntity)).toBe(true);
    expect(rayTargets.some(y => y > 64.2)).toBe(true);
  });

  it('keeps an untyped provoked ranged attacker in combat scan beyond melee chaseMax', () => {
    const bot = Object.assign(new EventEmitter(), {
      entity: {
        id: 1, position: new Vec3(0, 64, 0), velocity: new Vec3(0, 0, 0),
        yaw: 0, pitch: 0, onGround: true, isInWater: false, height: 1.8, width: 0.6,
      },
      health: 20,
      food: 20,
      heldItem: { name: 'iron_sword', type: 1, count: 1 },
      quickBarSlot: 0,
      inventory: {
        hotbarStart: 36,
        slots: Array.from({ length: 46 }, (_, i) => i === 36 ? { name: 'iron_sword', type: 1, count: 1, slot: 36 } : null),
        items: () => [{ name: 'iron_sword', type: 1, count: 1, slot: 36 }],
      },
      controlState: { forward: false, back: false, left: false, right: false, sprint: false, jump: false, sneak: false },
      setControlState() {},
      lookAt: async () => {},
      attack: vi.fn(),
      blockAt: (p: Vec3) => ({
        name: p.y < 64 ? 'stone' : 'air',
        boundingBox: p.y < 64 ? 'block' : 'empty',
        shapes: p.y < 64 ? [[0, 0, 0, 1, 1, 1]] : [],
      }),
      world: { raycast: () => null },
      entities: {} as Record<number, any>,
      pathfinder: { setGoal() {}, stop() {} },
    });
    const unknownArcher = {
      id: 72142850,
      name: undefined,
      type: undefined,
      position: new Vec3(14, 64, 0),
      velocity: new Vec3(0, 0, 0),
      width: 0,
      height: 0,
      isValid: true,
    };
    bot.entities[unknownArcher.id] = unknownArcher;
    const tuning: CombatTuning = {
      enabled: true, engageRadius: 3, chaseMax: 6, maxSec: 30, space: 2.6,
      busyRatio: 60, cooldownSec: 60, fleeHealth: 6,
    };
    const emitted: string[] = [];
    const session = new CombatSession({
      getBot: () => bot as any,
      tuning: () => tuning,
      envBusy: () => false,
      suspendTasks: () => {},
      resumeTasks: () => null,
      emit: (text) => emitted.push(text),
      log: { debug() {}, info() {}, warn() {}, error() {} },
    });
    try {
      expect(session.onHurtBy(unknownArcher.id, 'unknown', true, 'minecraft:arrow')).toBe(true);
      expect(emitted.join(' ')).toContain('中箭了，没看清射手');
      expect(emitted.join(' ')).not.toMatch(/伤害来源|unknown|盔甲架|骷髅/);
      expect(session.fighting).toBe(true);
      const scanned = (session as any).scan(bot, tuning);
      expect(scanned.some((f: { id: number; visible: boolean }) => f.id === unknownArcher.id && f.visible)).toBe(true);
      Object.assign(bot.entities, { [unknownArcher.id]: { ...unknownArcher, name:'cow', type:'animal' } });
      expect((session as any).scan(bot, tuning).some((f: { id: number }) => f.id === unknownArcher.id)).toBe(false);
    } finally {
      session.stop();
    }
  });
});

describe('271 fix 2: viewer separates verified impacts from unspawned shells', () => {
  let assetsDir: string;
  const version = '1.21.1';

  beforeAll(async () => {
    assetsDir = await mkdtemp(join(tmpdir(), 'mc-viewer-aggressor-271-'));
    const client = '/* fixture browser */';
    const worker = '/* fixture worker */';
    const jar = 'c'.repeat(64);
    const files = {
      'dist/modern-viewer.js': client,
      'public/mesher.js': worker,
      'public/mesherWasm.js': '{}',
      'public/threeWorker.js': '{}',
      [`public/blocksStates/${version}.json`]: '{}',
      [`public/textures/${version}.png`]: '{}',
      'render-assets/blockStatesModels.json': '{}',
      'render-assets/blocksAtlases.json': '{}',
      'render-assets/itemsAtlases.json': '{}',
      'viewer-assets.json': JSON.stringify({ minecraftVersion: version }),
      'public/asset-source.json': JSON.stringify({ minecraftVersion: version, clientJarSha256: jar }),
      'viewer-client.json': JSON.stringify({
        minecraftVersion: version,
        clientJarSha256: jar,
        browserBundleSha256: hash(client),
        mesherSha256: hash(worker),
        runtimeRegistryVersion: 1,
        preset: null,
      }),
    };
    for (const [file, contents] of Object.entries(files)) {
      const target = join(assetsDir, file);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, contents);
    }
  });

  afterAll(async () => {
    if (assetsDir) await rm(assetsDir, { recursive: true, force: true });
  });

  it('viewerEntity never invents a body for an unidentified attacker, and preserves a real armor stand', () => {
    const { bot } = viewerBot(version);
    const bare = {
      id: 72142850, position: new Vec3(3, 64, 0), velocity: new Vec3(0, 0, 0),
      width: 0, height: 0, isValid: true, metadata: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 16],
    };
    expect(isNativeAggressor(bot, bare)).toBe(false);
    expect(viewerEntity(bot as any, bare as any).name).toBe('unknown');

    noteNativeAggressor(bot, bare);
    expect(isNativeAggressor(bot, bare)).toBe(true);
    const rendered = viewerEntity(bot as any, bare as any);
    expect(rendered.name).toBe('unknown');
    expect(rendered.username).toBeUndefined();
    expect(viewerEntity(bot as any, { ...bare, name: 'armor_stand' } as any).name).toBe('armor_stand');
    expect(rendered.metadata).toBeUndefined();
    expect(rendered.height).toBeGreaterThan(0);
    // Must never mutate the live mineflayer entity object.
    expect((bare as any).name).toBeUndefined();
  });

  it('shows one transient impact, never streams a placeholder, then streams the real spawn', async () => {
    const { bot, protocol } = viewerBot(version);
    const ghost = { id: 8801, position: new Vec3(4, 64, 0), velocity: new Vec3(0, 0, 0), width: 0, height: 0, isValid: true };
    const attacker = { id: 8802, position: new Vec3(5, 64, 0), velocity: new Vec3(0, 0, 0), width: 0, height: 0, isValid: true };
    const column = { minY: -64, worldHeight: 384, toJson: () => '{}', getBlockStateId: () => 0 };
    Object.assign(bot, {
      entities: { 8801: ghost, 8802: attacker },
      world: { getColumn: () => column, getColumnAt: async () => column },
    });
    const viewer = await startModernViewer(bot as never, {
      assetsDir, port: await freeViewerPort(), remoteTextures: false,
    });
    const socket = io(viewer.url, { autoConnect: false, reconnection: false, transports: ['websocket'] });
    const received = new Map<number, Record<string, unknown>>();
    const alerts: string[] = [];
    socket.on('gameMessage', (row) => { if (row.kind === 'actionbar') alerts.push(row.text); });
    socket.on('entity', (row: Record<string, unknown>) => {
      if (typeof row.id === 'number' && !row.delete) received.set(row.id, row);
    });
    try {
      socket.connect();
      await expect.poll(() => protocol.listenerCount('damage_event')).toBeGreaterThan(0);
      // Neither unspawned ghost nor non-aggressor shell should be streamed before damage_event.
      expect(received.has(8801)).toBe(false);
      expect(received.has(8802)).toBe(false);

      // Server reports attacker 8802 hit Cormy (sourceCauseId is +1 encoded in vanilla damage_event).
      protocol.emit('damage_event', {
        entityId: bot.entity.id,
        sourceTypeId: 0,
        sourceCauseId: 8802 + 1,
        sourceDirectId: 0,
      });
      await expect.poll(() => alerts).toEqual(['受到攻击，没看清对方']);
      protocol.emit('damage_event', { entityId: bot.entity.id, sourceCauseId: 8803 });
      bot.emit('entityUpdate', attacker);
      bot.emit('actionBar', '任务提示');
      await expect.poll(() => alerts.at(-1)).toBe('任务提示');
      expect(alerts.length).toBe(2);
      expect(received.has(8802)).toBe(false);
      Object.assign(attacker, {name:'skeleton', type:'hostile', width:0.6, height:1.99});
      bot.emit('entitySpawn', attacker);
      await expect.poll(() => received.get(8802)?.name, {timeout:3000}).toBe('skeleton');
      expect(received.get(8802)?.username).toBeUndefined();
      expect(received.has(8801)).toBe(false);
    } finally {
      socket.disconnect();
      await viewer.close();
    }
    expect(bot.listenerCount('respawn')).toBe(0);
    expect(protocol.listenerCount('damage_event')).toBe(0);
  }, 10_000);
});

describe('271 fix 3: player-type plugin NPC diagnostics & use(target:"player", entityId)', () => {
  function npcBot() {
    const npc = {
      id: 72399821,
      type: 'player',
      name: 'player',
      username: '村庄补给商',
      position: new Vec3(1.5, 64, 0),
      height: 1.8,
      width: 0.6,
      isValid: true,
    };
    return {
      entity: { id: 1, position: new Vec3(0, 64, 0), eyeHeight: 1.62 },
      entities: { 72399821: npc } as Record<number, any>,
      players: {},
      registry: { entitiesByName: { villager: { id: 1 }, player: { id: 2 } } },
      inventory: { slots: [], items: () => [] },
      world: { raycast: () => null },
    } as any;
  }

  it('useEntityOf reports actual player type on villager mismatch and resolves target:"player" with entityId', () => {
    const bot = npcBot();
    expect(() => useEntityOf(bot, 'villager', 72399821)).toThrow(/村庄补给商.*实际实体类型为 player.*"target":"player","entityId":72399821/);
    const resolved = useEntityOf(bot, 'player', 72399821);
    expect(resolved.id).toBe(72399821);
    expect(resolved.username).toBe('村庄补给商');
    expect(isKnownTarget(bot, '村庄补给商')).toBe(true);
  });

  it('skillTrade reports exact player-type NPC mismatch instead of missing/expired error', async () => {
    const bot = npcBot();
    const ctx = { aborted: () => false, signal: new AbortController().signal } as any;
    await expect(skillTrade(bot, { target: 'villager', entityId: 72399821 }, ctx))
      .rejects.toThrow(/实际实体类型为 player.*无法用 trade.*"skill":"use","target":"player","entityId":72399821/);
  });

  it('precheckStep flags villager->player entityId mismatch and accepts use target:"player"', () => {
    const bot = npcBot();
    const deps = { resolve: () => null, blockAt: () => null, cellsOf: () => null } as any;
    const mismatchUse = precheckStep(bot, { skill: 'use', target: 'villager', entityId: 72399821 } as any, deps);
    expect(mismatchUse?.rule).toBe('use.noTarget.typeMismatch');
    expect(mismatchUse?.text).toContain('"target":"player","entityId":72399821');

    const validUse = precheckStep(bot, { skill: 'use', target: 'player', entityId: 72399821 } as any, deps);
    expect(validUse).toBeNull();
  });
});

describe('271 fix 4: anti-paralysis followThrough across goal edits & calmer idle stroll pacing', () => {
  function idleFacts(at: number, slot: number, revision: number, next: string, completed = 0) {
    return {
      world: { key: 'minecraft:overworld' },
      performanceActivity: { mode: 'idle', scopeId: 'qdj:1', observedAt: at },
      liveQueue: { observedAt: at, waiting: [], running: null, hold: null },
      readiness: { at },
      idleWork: {
        sampledAtMs: at,
        goal: { slot, revision, text: '试炼或采花', next, completed, total: 2 },
      },
    } as any;
  }

  it('detects zero-body-progress stalls even when goal slot or revision is edited between cues', () => {
    const policy = new IdleReadinessWakePolicy();
    expect(policy.followThrough(idleFacts(10_000, 1, 18, '采第8朵虞美人'), 10_000)).toBeUndefined();
    const switched = policy.followThrough(idleFacts(40_000, 2, 51, '继续留在试炼平台等同行确认'), 40_000);
    expect(switched).toBeDefined();
    expect(switched?.observations).toBe(2);
    expect(switched?.note).toContain('还没有推进凭证');
    expect(switched?.note).toContain('mc_do');

    // Real goal progress resets the stall counter.
    expect(policy.followThrough(idleFacts(70_000, 2, 52, '进入下一层', 1), 70_000)).toBeUndefined();

    // Explicit clearFollowThrough also resets cleanly.
    policy.clearFollowThrough();
    expect(policy.followThrough(idleFacts(100_000, 1, 19, '重新开始'), 100_000)).toBeUndefined();
  });

  it('uses calmer default minMovementIdleMs while keeping look actions responsive', () => {
    expect(MINECRAFT_DEFAULTS.idle.minMovementIdleMs).toBe(15_000);
  });
});
