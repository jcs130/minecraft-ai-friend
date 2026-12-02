import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import pathfinderPkg from 'mineflayer-pathfinder';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  defaultPolicy,
  parsePolicy,
  PolicyBook,
  POLICY_SCHEMA,
  renderPolicy,
  renderPolicyEnv,
  FALLBACK_DEFAULTS,
} from '../core/policy.ts';
import { Reflexes } from '../core/executor.ts';
import type { TaskReport } from '../core/executor.ts';
import { hasDryFooting } from '../core/skills-build.ts';
import { installWallGap } from '../core/mineflayer-fixes.ts';
import { installPathfinderPerf } from '../core/pathfinder-perf.ts';
import { installPartialBlockStartRepair } from '../core/pathfinder-start.ts';
import { installDoorWaypointRepair } from '../core/path-waypoints.ts';
import { installTreadWater, setOwnedGoal } from '../core/travel.ts';
import { methodHarness } from './method-harness.ts';

describe('agent-controllable reflex policy and underwater goto fallthrough', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-02T13:45:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('exposes antiDrown, emergencyDrown, and antiLava in mc_policy and resets them to default on restart', () => {
    for (const key of ['antiDrown', 'emergencyDrown', 'antiLava']) {
      expect(POLICY_SCHEMA).toHaveProperty(`properties.${key}.enum`, ['default', 'on', 'off']);
    }
    const parsed = parsePolicy({ antiDrown: 'off', emergencyDrown: 'off', antiLava: 'on' });
    expect(parsed.notes).toEqual([]);
    expect(parsed.patch).toEqual({ antiDrown: 'off', emergencyDrown: 'off', antiLava: 'on' });
    expect(parsePolicy({ emergencyDrown: 'invalid' }).notes).toHaveLength(1);

    const state = { ...defaultPolicy(), ...parsed.patch };
    expect(renderPolicy(state, FALLBACK_DEFAULTS)).toContain('紧急防溺水关闭');
    expect(renderPolicy(state, FALLBACK_DEFAULTS)).toContain('普通踩水关闭');
    expect(renderPolicy(state, FALLBACK_DEFAULTS)).toContain('防烧逃逸开启');
    expect(renderPolicyEnv(state)).toContain('紧急防溺水关闭');

    const dir = mkdtempSync(join(tmpdir(), 'mc-reflex-policy-'));
    try {
      const file = join(dir, 'policy.json');
      const book = new PolicyBook(file);
      book.set({ emergencyDrown: 'off' });
      expect(existsSync(file)).toBe(false);
      book.set({ jump: 'off', retaliate: 'off', antiDrown: 'off', emergencyDrown: 'off', antiLava: 'off' });
      expect(book.get()).toMatchObject({ antiDrown: 'off', emergencyDrown: 'off', antiLava: 'off' });
      expect(JSON.parse(readFileSync(file, 'utf8'))).not.toHaveProperty('emergencyDrown');
      const restored = new PolicyBook(file);
      expect(restored.get()).toMatchObject({
        jump: 'off',
        retaliate: 'off',
        antiDrown: 'default',
        emergencyDrown: 'default',
        antiLava: 'default',
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('synchronously releases active drowning reflex and unblocks frozen queue via Reflexes.syncPolicy()', async () => {
    let emergency = true;
    const h = methodHarness('1.21.1');
    for (let x = -6; x <= 6; x++) {
      for (let z = -6; z <= 6; z++) {
        for (let y = 64; y <= 66; y++) h.set(x, y, z, 'water');
        h.set(x, 67, z, 'stone');
      }
    }
    h.set(0, 67, -2, 'air');
    h.bot.entity.position = new Vec3(0.5, 65.2, 0.5);
    h.bot.entity.onGround = false;
    h.bot.oxygenLevel = 3;
    h.bot.physicsEnabled = false;
    Object.assign(h.bot.pathfinder, { isMoving: () => false });

    const reflexes = new Reflexes({
      getBot: () => h.bot as unknown as Bot,
      report: () => {},
      log: h.host.log,
      preempt: why => h.exec.preempt(why),
      pauseEnvironment: why => h.exec.pauseForEnvironment(why),
      resumeEnvironment: token => h.exec.resumeAfterEnvironment(token),
      stopFallTask: why => h.exec.stopCurrent(why),
      resumeAfterFall: token => h.exec.resumeQueue(token),
      escapeActive: () => false,
      fightBack: () => false,
      fleeHealth: () => 6,
      reactCooldownSec: () => 10,
      antiDrown: () => true,
      emergencyDrown: () => emergency,
      antiLava: () => false,
    });
    reflexes.start();
    try {
      await vi.advanceTimersByTimeAsync(2300);
      expect(reflexes.environmentOwnerKind).toBe('drown');
      expect(h.bot.pathfinder.goal).not.toBeNull();
      expect(h.keys.jump).toBe(true);

      const submitted = h.exec.submit([{ skill: 'chat', text: 'free to build out' }], 'append');
      expect(h.said).not.toContain('free to build out');

      emergency = false;
      reflexes.syncPolicy();
      expect(reflexes.envActive).toBe(false);
      expect(h.bot.pathfinder.goal).toBeNull();
      expect(h.keys.jump).toBe(false);
      await vi.advanceTimersByTimeAsync(50);
      await submitted;
      expect(h.said).toContain('free to build out');
    } finally {
      reflexes.stop();
      h.close();
    }
  });

  it.each([false, true])('stops current lava ownership with no false safe exit, even with a replacement goal (%s)', async replaceGoal => {
    let lava = true;
    const h = methodHarness('1.21.1');
    const bot = h.bot as unknown as Bot;
    Object.assign(bot, { physicsEnabled: false, isAlive: true, lookAt: vi.fn(async () => {}) });
    const resume = vi.fn((token: Parameters<typeof h.exec.resumeAfterEnvironment>[0]) => h.exec.resumeAfterEnvironment(token));
    const report = vi.fn();
    const reflexes = new Reflexes({
      getBot: () => bot, report, log: h.host.log, preempt: why => h.exec.preempt(why),
      pauseEnvironment: why => h.exec.pauseForEnvironment(why), resumeEnvironment: resume,
      stopFallTask: why => h.exec.stopCurrent(why), resumeAfterFall: token => h.exec.resumeQueue(token),
      escapeActive: () => false, fightBack: () => false, fleeHealth: () => 6, reactCooldownSec: () => 10,
      antiDrown: () => false, antiLava: () => lava,
    });
    reflexes.start();
    try {
      h.set(0, 64, 0, 'lava');
      await vi.advanceTimersByTimeAsync(200);
      expect(reflexes.environmentOwnerKind).toBe('lava');
      expect(h.keys.forward).toBe(true);
      const goal = new pathfinderPkg.goals.GoalBlock(2, 64, 0);
      if (replaceGoal) {
        setOwnedGoal(bot, goal, false, 'combat', 'test replacement owner');
        bot.setControlState('forward', true);
      }
      lava = false;
      reflexes.syncPolicy();
      expect(reflexes.environmentOwnerKind).toBeNull();
      expect(resume).toHaveBeenCalledTimes(1);
      expect(h.keys.forward).toBe(replaceGoal);
      expect(bot.pathfinder.goal).toBe(replaceGoal ? goal : null);
      await vi.advanceTimersByTimeAsync(1000);
      expect(report.mock.calls.map(([event]) => event.text).join('\n')).not.toContain('从火里出来了');
      expect(h.bot.blockAt(new Vec3(0, 64, 0)).name).toBe('lava');
    } finally { reflexes.stop(); h.close(); }
  });

  it('releases passive jump on policy change without waiting for a physics tick', () => {
    const h = methodHarness('1.21.1');
    const bot = h.bot as unknown as Bot;
    let passive = true;
    h.set(0, 64, 0, 'water');
    h.set(0, 65, 0, 'water');
    const dispose = installTreadWater(bot, () => passive);
    const reflexes = new Reflexes({
      getBot: () => bot, report: () => {}, log: h.host.log, preempt: why => h.exec.preempt(why),
      pauseEnvironment: why => h.exec.pauseForEnvironment(why),
      resumeEnvironment: token => h.exec.resumeAfterEnvironment(token),
      stopFallTask: why => h.exec.stopCurrent(why), resumeAfterFall: token => h.exec.resumeQueue(token),
      escapeActive: () => false, fightBack: () => false, fleeHealth: () => 6, reactCooldownSec: () => 10,
      antiDrown: () => passive, emergencyDrown: () => false, antiLava: () => false,
    });
    try {
      bot.emit('physicsTick');
      expect(h.keys.jump).toBe(true);
      passive = false;
      reflexes.syncPolicy();
      expect(h.keys.jump).toBe(false);
    } finally { dispose(); h.close(); }
  });

  function submerged() {
    installWallGap();
    const h = methodHarness('1.21.11');
    const bot = h.bot as unknown as Bot;
    h.bot.entity.position = new Vec3(.5, 64.1, .5);
    h.bot.entity.onGround = false;
    h.bot.oxygenLevel = -1;
    for (const x of [-1, 0]) for (let z = -2; z <= 2; z++) {
      h.set(x, 64, z, 'water');
      h.set(x, 65, z, 'water');
    }
    h.set(1, 64, 0, 'cobblestone');
    Object.assign(bot, { isAlive: true,
      supportFeature: (name: string) => h.bot.registry.supportFeature(name),
      getControlState: (key: string) => h.keys[key] });
    Object.assign(bot.game, { minY: -64, height: 384 });
    Object.assign(bot.world, { getBlockStateId: (at: Vec3) => h.bot.blockAt(at).stateId, getColumn: () => ({}) });
    pathfinderPkg.pathfinder(bot);
    installPathfinderPerf(); installPartialBlockStartRepair(bot); installDoorWaypointRepair(bot); installTreadWater(bot);
    bot.pathfinder.thinkTimeout = 250; bot.pathfinder.tickTimeout = 5;
    const reports: TaskReport[] = [];
    (h.exec as unknown as { opts: { report: (report: TaskReport) => void } }).opts.report = report => reports.push(report);
    return { ...h, bot, reports };
  }

  it('uses the native pathfinder and physics to land on a short dry bank with unknown oxygen', async () => {
    const h = submerged();
    try {
      const movements = h.bot.pathfinder.movements;
      movements.canDig = true;
      movements.scafoldingBlocks = [h.bot.registry.itemsByName.cobblestone.id];
      let plannedSteps = 0;
      let plannedEdits = 0;
      h.bot.on('path_update', ({ path }) => {
        // Pathfinder consumes its mutable path array as the body advances.
        plannedSteps += path.length;
        plannedEdits += path.reduce((sum, step) => sum + step.toBreak.length + step.toPlace.length, 0);
      });
      h.exec.submit([{ skill: 'goto', at: [1, 65, 0] }], 'append');
      await vi.advanceTimersByTimeAsync(9_700);
      expect(h.reports.at(-1), JSON.stringify({ at: h.bot.entity.position, reports: h.reports })).toMatchObject({ kind: 'done' });
      expect(h.bot.entity.position.floored()).toEqual(new Vec3(1, 65, 0));
      expect(hasDryFooting(h.bot)).toBe(true);
      expect(plannedSteps).toBeGreaterThan(0);
      expect(plannedEdits).toBe(0);
      expect(movements.canDig).toBe(true);
      expect(movements.scafoldingBlocks).toHaveLength(1);
    } finally { h.close(); }
  });

  it.each(['stone', 'lava'])('rejects a non-bank %s target while oxygen is unknown', async block => {
    const h = submerged();
    try {
      h.set(1, 65, 0, block);
      const goto = vi.spyOn(h.bot.pathfinder, 'goto');
      h.exec.submit([{ skill: 'goto', at: [1, 65, 0] }], 'append');
      await vi.advanceTimersByTimeAsync(500);
      expect(h.reports.at(-1)).toMatchObject({ kind: 'blocked', text: expect.stringContaining('oxygen_unknown') });
      expect(goto).not.toHaveBeenCalled();
    } finally { h.close(); }
  });
});
