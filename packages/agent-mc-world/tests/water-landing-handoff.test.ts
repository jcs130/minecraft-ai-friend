import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Bot } from 'mineflayer';
import pathfinder from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import type { Executor, TaskReport } from '../core/executor.ts';
import { installPathfinderPerf } from '../core/pathfinder-perf.ts';
import type { SkillCall } from '../core/skills.ts';
import { methodHarness } from './method-harness.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function rig() {
  const h = methodHarness('1.21.11');
  const bot = h.bot as unknown as Bot;
  for (let x = -2; x <= 14; x++) for (let z = -2; z <= 2; z++) {
    h.set(x, 64, z, x < 4 ? 'water' : 'stone');
    if (x < 4) h.set(x, 63, z, 'water');
  }
  bot.entity.position = new Vec3(.5, 64.9, .5);
  bot.entity.onGround = false;
  Object.assign(bot, { supportFeature: (name: string) => bot.registry.supportFeature(name),
    getControlState: (key: string) => h.keys[key], isAlive: true });
  Object.assign(bot.game, { minY: -64, height: 384 });
  Object.assign(bot.world, { getBlockStateId: (at: Vec3) => h.bot.blockAt(at).stateId, getColumn: () => ({}) });
  pathfinder.pathfinder(bot);
  installPathfinderPerf();
  bot.pathfinder.movements.canDig = false;
  bot.pathfinder.movements.scafoldingBlocks = [];
  const reports: TaskReport[] = [];
  const opts = (h.exec as unknown as { opts: ConstructorParameters<typeof Executor>[0] }).opts;
  opts.report = report => reports.push(report);
  async function execute(steps: SkillCall[]) {
    h.exec.submit(steps, 'append');
    for (let i = 0; i < 320 && !reports.length; i++) await vi.advanceTimersByTimeAsync(50);
    return reports.at(-1);
  }
  return { ...h, bot, opts, execute };
}

it.each(['goto', 'swim'] as const)('only a parent goto can continue on land after a verified early shore exit (%s)', async skill => {
  const h = rig();
  try {
    const send = h.bot.setControlState.bind(h.bot);
    let landed = false;
    h.bot.setControlState = (key, value) => {
      send(key, value);
      if (!landed && key === 'forward' && value) {
        // The native body reached an earlier dry bank during the water stroke.
        landed = true;
        h.bot.entity.position = new Vec3(4.5, 65, .5);
        h.bot.entity.onGround = true;
      }
    };
    const call: SkillCall = skill === 'goto'
      ? { skill, at: [10, 65, 0], exact: true, walkOnly: true }
      : { skill, at: [3, 64, 0] };
    const report = await h.execute([call]);
    expect(landed).toBe(true);
    if (skill === 'goto') {
      expect(report).toMatchObject({ kind: 'done' });
      expect(Math.floor(h.bot.entity.position.x)).toBe(10);
    } else {
      expect(report).toMatchObject({ kind: 'blocked' });
      expect(Math.floor(h.bot.entity.position.x)).toBe(4);
    }
    expect(h.keys.jump).toBe(false);
  } finally { h.close(); }
});

it('rechecks water safety for goto behind another step and never blocks a dry-run query', async () => {
  const h = rig();
  try {
    const check = vi.fn(() => 'open water has no confirmed exit');
    h.opts.blockOpenWaterTravel = check;
    await h.execute([{ skill: 'goto', at: [3, 64, 0], dryRun: true }]);
    expect(check).not.toHaveBeenCalled();
  } finally { h.close(); }
  const queued = rig();
  try {
    const check = vi.fn(() => 'open water has no confirmed exit');
    queued.opts.blockOpenWaterTravel = check;
    const report = await queued.execute([{ skill: 'look', at: [2, 64, 0] }, { skill: 'goto', at: [16, 64, 0] }]);
    expect(check).toHaveBeenCalledWith({ x: 16, y: 64, z: 0 });
    expect(report).toMatchObject({ kind: 'blocked', text: expect.stringContaining('open water has no confirmed exit') });
    expect(Math.floor(queued.bot.entity.position.x)).toBe(0);
  } finally { queued.close(); }
});
