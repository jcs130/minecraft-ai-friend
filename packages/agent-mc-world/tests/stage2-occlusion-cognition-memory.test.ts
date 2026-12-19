import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Vec3 } from 'vec3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Bot } from 'mineflayer';
import { GameMemoryBook } from '../core/game-memory.ts';
import { applyGoal, parseGoal, type GoalTable } from '../core/goal-board.ts';
import { OperationExperienceBook } from '../core/operation-experience.ts';
import { skillExcavate } from '../core/skills-dig.ts';
import type { SkillContext } from '../core/skill-context.ts';
import { MinecraftWorld } from '../core/world.ts';

const require = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const registry = require('minecraft-data')('1.21.1');

const dirs: string[] = [];
function tempDir() {
  const d = mkdtempSync(join(tmpdir(), 'agent-mc-stage2-'));
  dirs.push(d);
  return d;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeBlock(name: string, x: number, y: number, z: number) {
  const def = registry.blocksByName[name];
  return {
    name,
    type: def?.id ?? 0,
    stateId: def?.defaultState ?? 0,
    boundingBox: name === 'air' ? 'empty' : 'block',
    shapes: name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]],
    position: new Vec3(x, y, z),
    diggable: true,
    canHarvest: () => true,
  };
}

describe('occlusion diagnostics, cognition retry, idle wander suppression & Stage 2 memory/goal ergonomics', () => {
  it('reports exact occluding block coordinate & name when excavate target is occluded', async () => {
    // Bot at (0, 64, 0); oak_leaves at (0, 65, 2) blocks sightline to target oak_leaves at (0, 65, 3)
    const bot = Object.assign(new EventEmitter(), {
      registry,
      entity: { id: 1, position: new Vec3(0.5, 64, 0.5), yaw: 0, pitch: 0, onGround: true, height: 1.8 },
      game: { dimension: 'overworld' },
      health: 20,
      food: 20,
      inventory: { items: () => [], slots: Array(46).fill(null) },
      entities: {},
      players: {},
      blockAt: (v: Vec3) => {
        const x = Math.floor(v.x), y = Math.floor(v.y), z = Math.floor(v.z);
        if (y <= 63) return makeBlock('stone', x, y, z);
        if (x === 0 && y === 65 && (z === 2 || z === 3)) return makeBlock('oak_leaves', x, y, z);
        return makeBlock('air', x, y, z);
      },
      world: {
        raycast: (from: Vec3, dir: Vec3, range: number) => {
          // Ray toward (0,65,3) hits (0,65,2) first
          const steps = Math.ceil(range * 10);
          for (let i = 1; i <= steps; i++) {
            const p = from.plus(dir.scaled((range * i) / steps));
            const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
            if (x === 0 && y === 65 && z === 2) return makeBlock('oak_leaves', 0, 65, 2);
            if (x === 0 && y === 65 && z === 3) return makeBlock('oak_leaves', 0, 65, 3);
          }
          return null;
        },
      },
      canDigBlock: () => true,
      setControlState() {},
    }) as unknown as Bot;

    const ctx = { aborted: () => false, escape: { active: false } } as SkillContext;
    await expect(
      skillExcavate(bot, { skill: 'excavate', shape: 'box', anchors: [[0, 65, 3], [0, 65, 3]] }, ctx, { approachOccluded: false }),
    ).rejects.toThrow(/视线被 \(0, 65, 2\) 的橡木树叶挡住/);
  });

  it('retries transient Malformed Qwen4 tool call errors in requestCognitionWithRetry', async () => {
    const world = Object.create(MinecraftWorld.prototype) as any;
    world.diag = { write: vi.fn() };
    let calls = 0;
    const fn = vi.fn(async () => {
      calls++;
      if (calls < 2) return { error: 'Malformed Qwen4 tool call: text outside a parameter' };
      return { text: 'root cause found' };
    });

    const res = await world.requestCognitionWithRetry(fn, { brief: 'test', tools: [] });
    expect(res).toEqual({ text: 'root cause found' });
    expect(fn).toHaveBeenCalledTimes(2);
    expect(world.diag.write).toHaveBeenCalledWith(expect.objectContaining({ event: 'cognition-transient-retry' }));
  });

  it('suppresses canWander while analysis/design is running or within 12s after task on active goal', () => {
    const bot = {
      entity: { id: 1, position: new Vec3(0.5, 64, 0.5) },
      entities: {},
    };
    const world = Object.create(MinecraftWorld.prototype) as any;
    world.bridge = { bot };
    world.designInFlight = null;
    world.analysisJobs = { hasAnyActive: () => false };
    world.lastFinishedTask = null;
    world.goalTable = () => ({ list: [{ slot: 1, status: 'active' }] });

    expect(world.canWander()).toBe(true);

    // Active analysis suppresses wander
    world.analysisJobs = { hasAnyActive: () => true };
    expect(world.canWander()).toBe(false);
    world.analysisJobs = { hasAnyActive: () => false };

    // A blocked task also needs the handoff interval for a new approach.
    world.lastFinishedTask = { at: Date.now() - 5_000, kind:'blocked' };
    expect(world.canWander()).toBe(false);

    // Older finished task (>12s) re-enables wander
    world.lastFinishedTask = { at: Date.now() - 13_000, kind:'done' };
    expect(world.canWander()).toBe(true);
  });

  it('accepts optional reason on mc_memory archive and evidenceIds/auto-requestId on experience.reflect', async () => {
    const dir = tempDir();
    const memory = new GameMemoryBook(dir);
    const scope = { realm: 'test', account: 'offline:cormy', agent: 'cormy' };
    const ctx = { scope, dimension: 'overworld' };

    const saved = memory.execute({
      action: 'remember',
      kind: 'note',
      summary: 'old task note',
      content: 'temporary status note',
      source: { kind: 'agent_note', speaker: 'cormy', reference: 'task:1' },
    }, ctx) as { entry: { id: string; revision: number } };

    const archived = memory.execute({
      action: 'archive',
      id: saved.entry.id,
      expectedRevision: saved.entry.revision,
      reason: 'superseded by completed castle',
    }, ctx) as { entry: { archived: boolean; revision: number } };
    expect(archived.entry.archived).toBe(true);
    expect(archived.entry.revision).toBe(2);

    const exp = new OperationExperienceBook(dir);
    const row = exp.begin(scope, 'run-1', 'req-1', 'mc_do', { skill: 'build' }, {
      observedAt: new Date().toISOString(),
      dimension: 'overworld',
      position: [0, 64, 0],
      health: 20,
      food: 20,
      inventoryCount: 1,
      inventoryHash: 'h',
    });
    const reflected = await exp.query({
      action: 'experience',
      operation: 'reflect',
      input: {
        evidenceIds: [row.id],
        summary: 'Occluded leaves need clearing first',
        lesson: 'Clear blocking leaves before placing parapet blocks',
        conditions: 'Standing within 4.5 blocks with leaf occlusion',
        counterexample: 'No leaves in sightline',
        verdict: 'unclear',
      },
    }, ctx, memory);
    expect(reflected).toMatchObject({ saved: true, verdict: 'unclear' });
  });

  it('allows revising blueprint/target on mc_goal and auto-links stale build goal to active loaded blueprint', () => {
    const table: GoalTable = { list: [] };
    const stamp = { at: 1000, realTime: '2026-12-10T16:00:00+08:00', day: 5 };
    const addOp = parseGoal({
      add: {
        text: '建完主城堡 castle-keep-v3',
        kind: 'build',
        target: 'castle-keep-v2',
        plan: [{ do: '完工 castle-keep-v3', judgment: '确认无缺格' }],
      },
    }, table);
    if ('error' in addOp) throw new Error(addOp.error);
    applyGoal(table, addOp, stamp);
    expect(table.list[0]!.blueprint).toBeNull();
    expect(table.list[0]!.target).toBe('castle-keep-v2');

    // Explicit revise updates blueprint & target
    const revOp = parseGoal({
      revise: {
        slot: 1,
        expectedRevision: 1,
        text: '建完主城堡 castle-keep-v3',
        reason: '绑定新版蓝图',
        blueprint: 'castle-keep-v3',
        target: 'castle-keep-v3',
        plan: [{ do: '完工 castle-keep-v3', judgment: '确认无缺格' }],
      },
    }, table);
    if ('error' in revOp) throw new Error(revOp.error);
    applyGoal(table, revOp, stamp);
    expect(table.list[0]!.blueprint).toBe('castle-keep-v3');
    expect(table.list[0]!.target).toBe('castle-keep-v3');

    // Auto-link fixes stale goal when blueprint was null and target pointed to unloaded v2
    table.list[0]!.blueprint = null;
    table.list[0]!.target = 'castle-keep-v2';
    const world = Object.create(MinecraftWorld.prototype) as any;
    world.blueprints = {
      list: () => [{ key: 'castle-keep-v3' }],
      get: (k: string) => (k === 'castle-keep-v3' ? { key: 'castle-keep-v3' } : undefined),
    };
    expect(world.syncGoalBlueprintLinks(table)).toBe(true);
    expect(table.list[0]!.blueprint).toBe('castle-keep-v3');
    expect(table.list[0]!.target).toBe('castle-keep-v3');
  });
});
