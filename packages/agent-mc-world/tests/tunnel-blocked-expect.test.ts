import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { deriveExpect, Executor, type TaskReport } from '../core/executor.ts';
import { SkillBlocked, type SkillContext } from '../core/skill-context.ts';
import { skillTunnel } from '../core/skills-dig.ts';

const req = createRequire(createRequire(import.meta.url).resolve('mineflayer'));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function createBedrockWallBot(version = '1.21.1') {
  const registry = req('prismarine-registry')(version);
  const Blocks = req('prismarine-block')(registry);
  const cells = new Map<string, string>();
  const blockAt = (at: Vec3) => {
    const pos = at.floored();
    const name = cells.get(pos.toString()) ?? (pos.y < 64 ? 'stone' : 'air');
    const block = Blocks.fromStateId(registry.blocksByName[name].defaultState, 0);
    block.position = pos;
    return block;
  };
  const pickaxe = {
    name: 'stone_pickaxe',
    count: 1,
    type: registry.itemsByName.stone_pickaxe.id,
    maxDurability: registry.itemsByName.stone_pickaxe.maxDurability,
  };
  const bot = Object.assign(new EventEmitter(), {
    _client: Object.assign(new EventEmitter(), { state: 'play', write() {} }),
    registry,
    version,
    world: { getBlock: blockAt, raycast: () => null },
    game: { dimension: 'overworld', gameMode: 'survival' },
    entities: {},
    players: {},
    health: 20,
    food: 20,
    time: { timeOfDay: 1000 },
    rainState: 0,
    oxygenLevel: 20,
    entity: {
      id: 1,
      position: new Vec3(0.5, 64, 0.5),
      velocity: new Vec3(0, 0, 0),
      yaw: 0,
      pitch: 0,
      onGround: true,
      height: 1.8,
      eyeHeight: 1.62,
      effects: {},
      attributes: {},
    },
    inventory: { slots: Array(46).fill(null), items: () => [pickaxe] as never },
    heldItem: null as typeof pickaxe | null,
    currentWindow: null,
    controlState: {},
    physicsEnabled: false,
    blockAt,
    findBlocks: () => [],
    canDigBlock: (block: NonNullable<ReturnType<Bot['blockAt']>>) =>
      block.diggable !== false && block.name !== 'bedrock',
    digTime: () => 40,
    canSeeBlock: () => true,
    equip: vi.fn(async () => { bot.heldItem = pickaxe; }),
    dig: vi.fn(async () => { throw new Error('dig must not run on unbreakable blocks'); }),
    setControlState: vi.fn(),
    clearControlStates: vi.fn(),
    look: async (yaw: number, pitch: number) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch; },
    stopDigging() {},
    chat() {},
    pathfinder: { goal: null, setGoal(goal: unknown) { this.goal = goal as null; }, stop() {} },
  }) as unknown as Bot;

  const set = (x: number, y: number, z: number, block: string) => cells.set(new Vec3(x, y, z).toString(), block);
  set(0, 63, -1, 'stone');
  set(0, 64, -1, 'bedrock');
  set(0, 65, -1, 'bedrock');
  const ctx: SkillContext = { aborted: () => false, escape: { active: false }, noLight: true };
  return { bot, ctx, set };
}

it('reports unbreakable-block instead of target-not-visible when skillTunnel hits bedrock', async () => {
  const { bot, ctx } = createBedrockWallBot();
  const p = skillTunnel(bot, { skill: 'tunnel', at: [0, 64, -1] }, ctx);
  await expect(p).rejects.toBeInstanceOf(SkillBlocked);
  await expect(p).rejects.toMatchObject({ code: 'unbreakable-block' });
  await expect(p).rejects.toThrow(/基岩.*不可破坏方块/);
  expect(bot.dig).not.toHaveBeenCalled();
});

it('reports unbreakable-block in carveExposedFaces even when first blocked cell is air and second is bedrock', async () => {
  const { bot, ctx, set } = createBedrockWallBot();
  set(0, 64, -1, 'air');
  set(0, 65, -1, 'bedrock');
  const p = skillTunnel(bot, { skill: 'tunnel', at: [0, 64, -1] }, ctx);
  await expect(p).rejects.toMatchObject({ code: 'unbreakable-block' });
  await expect(p).rejects.toThrow(/不可破坏方块/);
});

it('does not derive a vacuous near expectation within NEAR_DEFAULT for tunnel', () => {
  const { bot } = createBedrockWallBot();
  expect(deriveExpect(bot, { skill: 'tunnel', at: [0, 64, -1] })).toBeNull();
  expect(deriveExpect(bot, { skill: 'tunnel', at: [0, 64, -2] })).toBeNull();
  expect(deriveExpect(bot, { skill: 'tunnel', at: [0, 64, -3] })).toEqual({ near: [0, 64, -3] });
});

it('settles a 1-block blocked tunnel as blocked/fail (never completed/ok) and emits repeatFailure at 2 and 3', async () => {
  vi.useFakeTimers();
  const { bot } = createBedrockWallBot();
  const reports: TaskReport[] = [];
  let seq = 0;
  const log = { child() { return this; }, info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {} };
  const exec = new Executor({
    getBot: () => bot,
    report: (report) => reports.push(report),
    log: log as never,
    nextId: () => ++seq,
    fleeHealth: () => 0,
  });
  try {
    const submitAndFlush = async (taskId: number) => {
      const admission = exec.submitDetailed([{ skill: 'tunnel', at: ['~', '~', '~-1'] }], 'now');
      expect(admission.accepted).toBe(true);
      await vi.runAllTimersAsync();
      return reports.find((entry) => entry.taskId === taskId && (entry.kind === 'blocked' || entry.kind === 'done'));
    };

    const firstTerminal = await submitAndFlush(1);
    expect(firstTerminal?.kind).toBe('blocked');
    expect(firstTerminal?.steps?.[0].outcome).toBe('fail');
    expect(firstTerminal?.repeatFailure).toBeUndefined();

    const secondTerminal = await submitAndFlush(2);
    expect(secondTerminal?.kind).toBe('blocked');
    expect(secondTerminal?.repeatFailure).toMatchObject({ attempts: 2, scope: 'target', observation: 'unchanged' });

    const thirdTerminal = await submitAndFlush(3);
    expect(thirdTerminal?.kind).toBe('blocked');
    expect(thirdTerminal?.repeatFailure).toMatchObject({ attempts: 3, scope: 'target', observation: 'unchanged' });
  } finally {
    exec.shutdown();
  }
});

it.each(['1.21.1', '1.21.11'])('accepts loaded cave air as already clear without digging on %s', async version => {
  vi.useFakeTimers();
  const { bot, set } = createBedrockWallBot(version);
  const reports: TaskReport[] = [];
  let id = 0;
  const log = { child() { return this; }, info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {} };
  const exec = new Executor({ getBot: () => bot, report: r => reports.push(r), log: log as never,
    nextId: () => ++id, fleeHealth: () => 0 });
  try {
    const at: [number, number, number] = [0, 64, -1];
    for (const name of ['cave_air', 'void_air', 'air', 'water']) {
      set(...at, name);
      const admission = exec.submitDetailed([{skill:'excavate', shape:'box', anchors:[at, at]}], 'now');
      expect(admission.accepted).toBe(true);
      await vi.runAllTimersAsync();
      const report = reports.find(r => r.taskId === id && (r.kind === 'blocked' || r.kind === 'done'));
      expect(report?.kind, name).toBe(name === 'water' ? 'blocked' : 'done');
      if (name !== 'water') {
        expect(JSON.stringify(report)).toContain('本来就是空的');
        expect(JSON.stringify(report)).not.toContain('核验:落空');
      }
    }
    expect(bot.dig).not.toHaveBeenCalled();
  } finally { exec.shutdown(); }
});
