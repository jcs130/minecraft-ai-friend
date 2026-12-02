import { mkdtempSync, rmSync } from 'node:fs';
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
      book.set({ jump: 'off', retaliate: 'off', antiDrown: 'off', emergencyDrown: 'off', antiLava: 'off' });
      expect(book.get()).toMatchObject({ antiDrown: 'off', emergencyDrown: 'off', antiLava: 'off' });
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

  it('allows goto to dry footing within 8 blocks even when underwater oxygen is unknown (-1)', async () => {
    const h = methodHarness('1.21.1');
    try {
      for (let x = -4; x <= 4; x++) {
        for (let z = -4; z <= 4; z++) {
          h.set(x, 63, z, 'stone');
          h.set(x, 64, z, 'air');
          h.set(x, 65, z, 'air');
        }
      }
      // Put a dry 1-block-step cobblestone shelf at (2, 64, 0) while bot is submerged at (0, 64, 0)
      h.set(0, 64, 0, 'water');
      h.set(0, 65, 0, 'water');
      h.set(1, 64, 0, 'water');
      h.set(2, 64, 0, 'cobblestone');
      h.set(2, 65, 0, 'air');
      h.set(2, 66, 0, 'air');

      h.bot.entity.position = new Vec3(0.5, 64, 0.5);
      h.bot.oxygenLevel = -1; // oxygen_unknown
      h.bot.physicsEnabled = true;
      Object.assign(h.bot, {
        supportFeature: (name: string) => h.bot.registry.supportFeature(name),
        getControlState: (key: string) => h.keys[key],
      });
      pathfinderPkg.pathfinder(h.bot as unknown as Bot);

      let gotoCalled = false;
      h.bot.pathfinder.goto = async () => {
        gotoCalled = true;
        h.bot.entity.position = new Vec3(2.5, 65, 0.5);
      };

      const receipt = h.exec.submit([{ skill: 'goto', at: [2, 65, 0] }], 'append');
      await vi.advanceTimersByTimeAsync(1_000);
      const result = await receipt;
      expect(gotoCalled).toBe(true);
      expect(JSON.stringify(result)).not.toContain('oxygen_unknown');
    } finally {
      h.close();
    }
  });
});
