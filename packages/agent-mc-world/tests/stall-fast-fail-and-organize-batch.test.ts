import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { methodHarness } from './method-harness.ts';
import { goals, gotoGoal } from '../core/travel.ts';
import { skillBuild } from '../core/skills-build.ts';

const rigs: ReturnType<typeof methodHarness>[] = [];
afterEach(() => {
  for (const h of rigs.splice(0)) h.close();
  vi.useRealTimers();
});

describe('fast-fail planning stalls and jitter-resistant build stall budget', () => {
  it('fast-fails motionless planning stall in ~3s instead of 6s, and <=1.6s when path_update reports empty noPath', async () => {
    vi.useFakeTimers();
    const h = methodHarness('1.21.1');
    rigs.push(h);
    h.bot.physicsEnabled = false;
    let resolveGoto: (() => void) | undefined;
    Object.assign(h.bot.pathfinder, {
      isMoving: () => false,
      isMining: () => false,
      isBuilding: () => false,
      goto: async (next: unknown) => {
        h.bot.pathfinder.goal = next as never;
        await new Promise<void>(r => { resolveGoto = r; });
      },
      setGoal: (next: unknown) => {
        h.bot.pathfinder.goal = next as never;
        if (next === null) resolveGoto?.();
      },
    });

    // Case 1: no path_update -> trips at GOTO_PLANNING_STALL_MS (2.8s)
    const t0 = Date.now();
    const p1 = gotoGoal(h.bot as unknown as Bot, new goals.GoalBlock(0, 72, 0), { aborted: () => false } as never)
      .then(() => ({ err: null, elapsed: Date.now() - t0 }), err => ({ err, elapsed: Date.now() - t0 }));
    await vi.advanceTimersByTimeAsync(3_600);
    const r1 = await p1;
    expect(r1.err).toMatchObject({ code: 'pathfinder-planning-stalled' });
    expect(r1.elapsed).toBeLessThanOrEqual(3_400);

    // Case 2: empty noPath event -> trips at ~1.2s
    const t1 = Date.now();
    const p2 = gotoGoal(h.bot as unknown as Bot, new goals.GoalBlock(0, 74, 0), { aborted: () => false } as never)
      .then(() => ({ err: null, elapsed: Date.now() - t1 }), err => ({ err, elapsed: Date.now() - t1 }));
    await vi.advanceTimersByTimeAsync(200);
    h.bot.emit('path_update', { status: 'noPath', path: [] });
    await vi.advanceTimersByTimeAsync(1_600);
    const r2 = await p2;
    expect(r2.err).toMatchObject({ code: 'pathfinder-planning-stalled' });
    expect(r2.elapsed).toBeLessThanOrEqual(1_800);
  });

  it('caps cumulative dry approach stalls in skillBuild even when the bot micro-jitters >= 0.35 blocks between attempts', async () => {
    vi.useFakeTimers();
    const h = methodHarness('1.21.1');
    rigs.push(h);
    h.bot.physicsEnabled = false;
    let resolveGoto: (() => void) | undefined;
    let calls = 0;
    const goto = vi.fn(async (next: unknown) => {
      calls++;
      h.bot.pathfinder.goal = next as never;
      // Simulate real-world 0.35-block micro-jitter along a wall edge before stalling
      h.bot.entity.position.x += calls % 2 === 1 ? 0.36 : -0.36;
      await new Promise<void>(r => { resolveGoto = r; });
    });
    Object.assign(h.bot.pathfinder, {
      isMoving: () => false,
      isMining: () => false,
      isBuilding: () => false,
      goto,
      setGoal: (next: unknown) => {
        h.bot.pathfinder.goal = next as never;
        if (next === null) resolveGoto?.();
      },
    });
    const dirt = { name: 'dirt', type: h.bot.registry.itemsByName.dirt.id, count: 64 };
    Object.assign(h.bot, { heldItem: dirt, placeBlock: vi.fn(async () => {}) });
    h.bot.inventory.items = (() => [dirt]) as never;

    // 15 unreachable high cells across different directions
    const targets: [number, number, number][] = [];
    for (let i = 0; i < 15; i++) {
      const x = (i % 5) * 3 - 6;
      const z = Math.floor(i / 5) * 3 + 10;
      targets.push([x, 72, z]);
      h.set(x, 71, z, 'stone');
    }
    const pending = skillBuild(h.bot as unknown as Bot,
      { skill: 'build', anchors: targets, material: 'dirt', face: 'up' },
      { aborted: () => false } as never)
      .then(ok => ({ ok, err: null }), err => ({ ok: null, err }));
    await vi.advanceTimersByTimeAsync(20_000);
    const out = await pending;
    expect(out.err).toBeTruthy();
    // Capped at MAX_DRY_APPROACH_STALLS (4) instead of burning 15 * 6s = 90s!
    expect(goto).toHaveBeenCalledTimes(4);
    expect(String(out.err?.message ?? out.err)).toContain('连续多次接近施工格寻路停滞');
  });
});
