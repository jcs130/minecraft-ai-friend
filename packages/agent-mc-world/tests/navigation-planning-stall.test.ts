import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { afterEach, expect, it, vi } from 'vitest';
import { methodHarness } from './method-harness.ts';
import { goals, gotoGoal, navigationMotionEvidence, stallBlocked } from '../core/travel.ts';
import { skillBuild } from '../core/skills-build.ts';
import { skillAttack } from '../core/melee.ts';

const rigs: ReturnType<typeof methodHarness>[] = [];
afterEach(() => { for (const h of rigs.splice(0)) h.close(); vi.useRealTimers(); });

const stuckPathfinder = (h: ReturnType<typeof methodHarness>) => {
  h.bot.physicsEnabled = false;
  let resolve: (() => void) | undefined;
  const goto = vi.fn(async (next: unknown) => {
    h.bot.pathfinder.goal = next as never;
    await new Promise<void>(done => { resolve = done; });
  });
  Object.assign(h.bot.pathfinder, { isMoving: () => false, isMining: () => false, isBuilding: () => false,
    goto, setGoal: (next: unknown) => { h.bot.pathfinder.goal = next as never; if (next === null) resolve?.(); },
  });
  return goto;
};

function combatRig(x: number) {
  const h = methodHarness('1.21.1'); rigs.push(h);
  const target = { id: 7, uuid: 'visible-zombie', name: 'zombie', type: 'mob',
    isValid: true, position: new Vec3(x, 64, .5), height: 1.9, width: .6 };
  const lease = { targetId: 7, swings: 0, arrows: 0, meleeHits: 0, rangedHits: 0, hurts: 0, dead: false };
  const attack = vi.fn(() => { lease.dead = true; });
  Object.assign(h.bot, { entities: { 7: target }, attack, lookAt: async () => {} });
  Object.assign(h.bot.world, { raycast: () => null });
  const release = vi.fn();
  const ctx = { aborted: () => false, fleeHealth: () => 0, escape: { active: false },
    attack: { acquire: () => lease, release } } as never;
  return { h, target, lease, attack, release, ctx };
}

it('ends an owned route that never issues motion without running collision recovery or claiming a frozen player', async () => {
  vi.useFakeTimers();
  const h = methodHarness('1.21.1'); rigs.push(h);
  let resolve!: () => void;
  const goal = new goals.GoalBlock(0, 67, 0);
  Object.assign(h.bot.pathfinder, { isMoving: () => false, isMining: () => false, isBuilding: () => false,
    goto: async (next: unknown) => { h.bot.pathfinder.goal = next as never; await new Promise<void>(done => { resolve = done; }); },
    setGoal: (next: unknown) => { h.bot.pathfinder.goal = next as never; if (next === null) resolve(); },
  });
  const keys = vi.spyOn(h.bot, 'setControlState');
  const work = gotoGoal(h.bot as unknown as Bot, goal, { aborted: () => false } as never).catch(error => error);
  await vi.advanceTimersByTimeAsync(11000);
  const error = await work;
  expect(error.code).toBe('pathfinder-planning-stalled');
  expect(error.message).toContain('未观察到行走或移动按键');
  expect(error.message).not.toMatch(/人动不了|跳\/退解卡也没能动|服务器冻结(?!。)/);
  expect(keys.mock.calls.some(([, value]) => value === true)).toBe(false);
  expect(h.bot.pathfinder.goal).toBeNull();
});

it('reads non-enumerable native motor accessors and keeps missing readings unknown', () => {
  const h = methodHarness('1.21.1'); rigs.push(h);
  Object.assign(h.bot.pathfinder, { isMoving: () => false });
  expect(navigationMotionEvidence(h.bot as unknown as Bot)).toBe(false);
  let pressed = true;
  Object.defineProperty(h.keys, 'forward', { get: () => pressed, set: value => { pressed = value; }, enumerable: false });
  expect(navigationMotionEvidence(h.bot as unknown as Bot)).toBe(true);
  expect(navigationMotionEvidence({ pathfinder: { isMoving: () => false } } as unknown as Bot)).toBeNull();
});

it('keeps a collision distinct and does not turn an unavailable support reading into empty space', () => {
  const h = methodHarness('1.21.1'); rigs.push(h);
  h.bot.blockAt = () => null as never;
  const error = stallBlocked(h.bot as unknown as Bot, { best: 3, now: 3, at: { x: 0, y: 64, z: 0 },
    metric: '直线', ms: 10000, gate: 'idle', wedged: true, leg: { x: 0, y: 67, z: 0 }, activity: 'movement' }, 0);
  expect(error.message).toContain('钉在原地');
  expect(error.message).toContain('安全解卡未取得有效位移');
  expect(error.message).toContain('脚下方块未读取');
  expect(error.message).not.toContain('人动不了');
});

it('ends a fixed no-motion chase within twelve seconds and keeps the original attack target', async () => {
  vi.useFakeTimers();
  const { h, lease, attack, release, ctx } = combatRig(11);
  const goto = stuckPathfinder(h);
  const start = Date.now();
  const result = skillAttack(h.bot as unknown as Bot, 'zombie', 'melee', ctx, 7)
    .then(() => null, error => ({ error, elapsed: Date.now() - start }));
  await vi.advanceTimersByTimeAsync(12_000);
  const terminal = await Promise.race([result, Promise.resolve(null)]);
  expect(terminal?.elapsed).toBeLessThanOrEqual(12_000);
  expect(terminal?.error).toMatchObject({ code: 'pathfinder-planning-stalled', source: 'local' });
  expect(terminal?.error.message).toContain('追不上');
  expect(terminal?.error.message).toContain('未观察到行走或移动按键');
  expect(release).toHaveBeenCalledWith(lease);
  expect(goto).toHaveBeenCalledTimes(1);
  expect(goto.mock.calls[0][0]).toBeInstanceOf(goals.GoalFollow);
  expect(attack).not.toHaveBeenCalled();
});

it('releases stalled direct melee controls and tries one real route instead of staying under fire', async () => {
  vi.useFakeTimers();
  const { h, lease, release, attack, ctx } = combatRig(4.8);
  const goto = stuckPathfinder(h);
  const pending = skillAttack(h.bot as unknown as Bot, 'zombie', 'melee', ctx, 7)
    .then(() => null, error => error);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(h.keys.forward).toBe(true);
  expect(goto).not.toHaveBeenCalled();
  lease.hurts++;
  await vi.advanceTimersByTimeAsync(1_500);
  expect(h.keys.forward).toBe(false);
  expect(goto).toHaveBeenCalledTimes(1);
  expect(goto.mock.calls[0][0]).toBeInstanceOf(goals.GoalFollow);
  await vi.advanceTimersByTimeAsync(10_000);
  const error = await Promise.race([pending, Promise.resolve(null)]);
  expect(error).toMatchObject({ code: 'pathfinder-planning-stalled', source: 'local' });
  expect(release).toHaveBeenCalledWith(lease);
  expect(attack).not.toHaveBeenCalled();
});

it.each(['direct-progress', 'routing-reposition'] as const)(
  'allows %s to reach and hit the same mob', async mode => {
    vi.useFakeTimers();
    const { h, target, lease, attack, ctx } = combatRig(4.8);
    h.bot.physicsEnabled = false;
    const goto = vi.fn(async (next: unknown) => {
      h.bot.pathfinder.goal = next as never;
      h.bot.entity.position.set(3.5, 64, .5);
    });
    Object.assign(h.bot.pathfinder, { goto });
    const advancing = setInterval(() => {
      if (mode === 'direct-progress' && h.keys.forward && h.bot.entity.position.x < 2.5) {
        h.bot.entity.position.x += .14;
      }
    }, 500);
    try {
      const pending = skillAttack(h.bot as unknown as Bot, 'zombie', 'melee', ctx, 7);
      await vi.advanceTimersByTimeAsync(8_000);
      expect(attack).toHaveBeenCalledOnce();
      expect(attack).toHaveBeenCalledWith(target);
      await expect(pending).resolves.toContain('确认');
      expect(lease.swings).toBe(1);
      expect(goto).toHaveBeenCalledTimes(mode === 'routing-reposition' ? 1 : 0);
    } finally { clearInterval(advancing); }
  },
);

it('bounds fixed-stance dry construction searches across the frontier and still places a reachable cell', async () => {
  vi.useFakeTimers();
  const h = methodHarness('1.21.1'); rigs.push(h);
  const goto = stuckPathfinder(h);
  const dirt = { name: 'dirt', type: h.bot.registry.itemsByName.dirt.id, count: 10 };
  const placeBlock = vi.fn(async (ref: ReturnType<typeof h.bot.blockAt>, face: Vec3) => {
    const to = ref.position.plus(face);
    h.set(to.x, to.y, to.z, 'dirt');
    dirt.count--;
  });
  Object.assign(h.bot, { heldItem: dirt, placeBlock });
  h.bot.inventory.items = (() => [dirt]) as never;
  const far: [number, number, number][] = [[0, 68, 15], [0, 68, 16], [0, 68, 17], [15, 68, 0], [-15, 68, 0]];
  for (const [x, y, z] of far) h.set(x, y - 1, z, 'stone');
  const ctx = { aborted: () => false, partial: vi.fn() };
  const start = Date.now();
  const result = skillBuild(h.bot as unknown as Bot,
    { skill: 'build', anchors: [...far, [2, 64, 0]], material: 'dirt', face: 'up' }, ctx as never)
    .then(value => ({ value, elapsed: Date.now() - start }));
  await vi.advanceTimersByTimeAsync(22_000);
  expect(ctx.partial).toHaveBeenCalled();
  const terminal = await result;
  expect(terminal.elapsed).toBeLessThanOrEqual(22_000);
  expect(terminal.value).toContain('放上了 1/6');
  expect(terminal.value).toContain('同一站位及支撑条件下接近阶段已停滞');
  expect(terminal.value).toContain('尚未发出对该目标的放置');
  expect(goto).toHaveBeenCalledTimes(2);
  expect(placeBlock).toHaveBeenCalledTimes(1);
  expect(h.bot.blockAt(new Vec3(2, 64, 0)).name).toBe('dirt');
  expect(h.bot.blockAt(new Vec3(0, 68, 15)).name).toBe('air');
});
