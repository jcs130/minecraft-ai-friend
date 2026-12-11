import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runEscape } from '../core/escape.ts';
import { Executor, type TaskReport } from '../core/executor.ts';
import { flyToPosition, watchFlightAbilities } from '../core/flight.ts';

const require = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const registry = require('minecraft-data')('1.21.1');

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('mc_escape playerCommand guards', () => {
  it('drops reflex goal, uses real worldDimension, and warns on repeated playerCommand escape', async () => {
    const pos = { x: -690, y: 74, z: 408 };
    const bot = {
      entity: { position: pos },
      game: { dimension: 'overworld' },
    };
    const dropReflexGoal = vi.fn(() => '撤掉了登岸目标');
    const seenTargets: Array<{ x: number; y: number; z: number; dimension: string; source: string; name?: string }> = [];
    const noteRepeat = vi.fn((target) => {
      seenTargets.push(target);
      return seenTargets.length > 1 ? `这是 2 分钟内第 ${seenTargets.length} 次回到同一个脱困指令落点(${target.name})。` : '';
    });

    const first = await runEscape({
      getBot: () => bot,
      playerName: 'cormy',
      personalSpawn: null,
      clearQueue: () => null,
      dropReflexGoal,
      sendConsole: () => false,
      chat: () => {
        pos.x = -682;
        pos.y = 54;
        pos.z = 428;
      },
      worldDimension: () => 'minecraft:world_new',
      playerCommand: '/warp nest',
      hold: () => {},
      waitMove: async () => true,
      noteRepeat,
    });

    expect(dropReflexGoal).toHaveBeenCalledTimes(1);
    expect(first).toContain('[minecraft:world_new] (-682, 54, 428)');
    expect(first).toContain('撤掉了登岸目标');
    expect(seenTargets[0]).toMatchObject({ dimension: 'minecraft:world_new', source: 'command', name: '/warp nest' });

    // Second escape from nearby (distance < 8) warns that she is already at the landing spot.
    pos.x = -681;
    pos.y = 54;
    pos.z = 428;
    const second = await runEscape({
      getBot: () => bot,
      playerName: 'cormy',
      personalSpawn: null,
      clearQueue: () => null,
      dropReflexGoal,
      sendConsole: () => false,
      chat: () => {
        pos.x = -682;
        pos.y = 54;
        pos.z = 428;
      },
      worldDimension: () => 'minecraft:world_new',
      playerCommand: '/warp nest',
      hold: () => {},
      waitMove: async () => false,
      noteRepeat,
    });

    expect(second).toContain('[mc_escape 失败]');
    expect(second).toContain('minecraft:world_new');
    expect(second).toContain('第 2 次回到同一个脱困指令落点(/warp nest)');
    expect(second).toContain('重复调用 mc_escape 不会离开这里');

    // Third escape from far away (> 8 blocks) warns not to keep escaping to the same landing point.
    pos.x = -695;
    pos.y = 74;
    pos.z = 408;
    const third = await runEscape({
      getBot: () => bot,
      playerName: 'cormy',
      personalSpawn: null,
      clearQueue: () => null,
      dropReflexGoal,
      sendConsole: () => false,
      chat: () => {
        pos.x = -682;
        pos.y = 54;
        pos.z = 428;
      },
      worldDimension: () => 'minecraft:world_new',
      playerCommand: '/warp nest',
      hold: () => {},
      waitMove: async () => true,
      noteRepeat,
    });

    expect(third).toContain('已通过玩家指令脱困');
    expect(third).toContain('第 3 次回到同一个脱困指令落点(/warp nest)');
    expect(third).toContain('不要继续重复 mc_escape');
  });
});

describe('flight permission-before-distance guard', () => {
  it('immediately reports lack of flight permission when target > 12 blocks and server has not granted flight', async () => {
    const client = Object.assign(new EventEmitter(), { write: vi.fn() });
    const bot = Object.assign(new EventEmitter(), {
      _client: client,
      controlState: {},
      entity: { position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, onGround: true },
      physics: { gravity: 0.08 },
      physicsEnabled: true,
      clearControlStates() {},
      setControlState() {},
      blockAt: () => ({ name: 'air', shapes: [] as number[][], boundingBox: 'empty' }),
    }) as unknown as Bot;
    const unwatch = watchFlightAbilities(bot);
    client.emit('abilities', { flags: 0, flyingSpeed: 0.05 });

    await expect(flyToPosition(bot, { x: 24.5, y: 74, z: 0.5 }, () => false))
      .rejects.toThrow(/服务端尚未授予飞行能力.*不要反复缩短距离重试 flight/);

    // When permission IS granted, >12 blocks still reports the plain distance limit.
    client.emit('abilities', { flags: 4, flyingSpeed: 0.05 });
    await expect(flyToPosition(bot, { x: 24.5, y: 74, z: 0.5 }, () => false))
      .rejects.toThrow(/客户端飞行单段最多 12 格/);
    unwatch();
  });
});

describe('executor missingBuildMaterialNote guard', () => {
  function rig(items: Array<{ name: string; count: number }> = [], blockName = 'air') {
    vi.useFakeTimers();
    let id = 0;
    const reports: TaskReport[] = [];
    const bot = Object.assign(new EventEmitter(), {
      registry,
      entity: { id: 1, position: new Vec3(0.5, 64, 0.5), onGround: true },
      game: { dimension: 'overworld' },
      health: 20,
      food: 20,
      entities: {},
      players: {},
      inventory: { items: () => items, slots: Array(46).fill(null) },
      currentWindow: null,
      blockAt: (position: Vec3) => ({
        name: blockName,
        stateId: 0,
        position,
        boundingBox: blockName === 'air' ? 'empty' : 'block',
        getProperties: () => ({}),
      }),
      setControlState: vi.fn(),
      pathfinder: { stop: vi.fn(), setGoal: vi.fn(), goto: vi.fn(async () => {}), isMoving: () => false },
    }) as unknown as Bot;
    const log = { child() { return this; }, info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {} };
    const exec = new Executor({ getBot: () => bot, report: (r) => reports.push(r), log: log as never, nextId: () => ++id, fleeHealth: () => 0 });
    return { bot, exec, reports };
  }

  it('rejects missing-material build at admission without cancelling an active task on queue:"now"', async () => {
    const { exec } = rig([]);
    const refused = exec.submitDetailed([{ skill: 'build', material: 'torch', anchors: [[1, 64, 0]] }], 'now');
    expect(refused.accepted).toBe(false);
    expect(refused.rejection).toMatchObject({ kind: 'correction', rule: 'build.missingMaterial' });
    expect(refused.receipt).toContain('包里没有火把');

    // Travel + build with 0 stock is also rejected immediately before walking.
    const travelRefused = exec.submitDetailed([
      { skill: 'goto', at: [5, 64, 0] },
      { skill: 'build', material: 'torch', anchors: [[5, 64, 1]] },
    ], 'append');
    expect(travelRefused.accepted).toBe(false);
    expect(travelRefused.rejection).toMatchObject({ rule: 'build.missingMaterial' });

    // dryRun is exempt.
    const dry = exec.submitDetailed([{ skill: 'build', material: 'torch', anchors: [[1, 64, 0]], dryRun: true }], 'append');
    expect(dry.accepted).toBe(true);
    await vi.runAllTimersAsync();
    exec.shutdown();
  });

  it('allows build when target cell already matches material even with 0 stock, or when stock is present', async () => {
    const already = rig([], 'torch');
    expect(already.exec.submitDetailed([{ skill: 'build', material: 'torch', anchors: [[1, 64, 0]] }], 'append').accepted).toBe(true);
    already.exec.shutdown();

    const stocked = rig([{ name: 'torch', count: 4 }], 'air');
    expect(stocked.exec.submitDetailed([{ skill: 'build', material: 'torch', anchors: [[1, 64, 0]] }], 'append').accepted).toBe(true);
    stocked.exec.shutdown();
  });
});
