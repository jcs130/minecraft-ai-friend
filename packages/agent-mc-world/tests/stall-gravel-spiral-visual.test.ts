import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installMineflayerFixes } from '../core/mineflayer-fixes.ts';
import { firstBlockingBlock, observedBlock } from '../core/perception-sight.ts';
import { SkillBlocked, type SkillContext } from '../core/skill-context.ts';
import { skillTunnel } from '../core/skills-dig.ts';
import { eyeInsideOpaqueBlock } from '../core/spatial-observation.ts';
import { methodHarness } from './method-harness.ts';

const noopLog = {
  child() { return this; },
  info() {},
  warn() {},
  error() {},
  debug() {},
  trace() {},
  emit() {},
};

afterEach(() => vi.restoreAllMocks());

describe('PR 1 stall fixes: gravel self-occlusion, spiral 1-block align, and inside-block visual preflight', () => {
  it('treats a solid block enclosing the player eye as observable/diggable while reporting concrete blockers for occluded targets', async () => {
    const h = methodHarness('1.21.11');
    h.bot.physicsEnabled = false;
    try {
      const bot = h.bot as unknown as Bot & {
        dig: (b: unknown) => Promise<void>;
        _updateBlockState: (p: Vec3, s: number) => void;
        _genericPlace: () => Promise<void>;
        lookAt: () => Promise<void>;
        canDigBlock: () => boolean;
        craft: () => Promise<void>;
        openContainer: () => Promise<void>;
        clickWindow: () => Promise<void>;
      };
      let rawDigCalled = 0;
      Object.assign(bot, {
        craft: async () => {},
        placeBlock: async () => {},
        _genericPlace: async () => {},
        lookAt: async () => {},
        canDigBlock: () => true,
        openContainer: async () => {},
        clickWindow: async () => {},
        _updateBlockState: () => {},
        digTime: () => 20,
        dig: async (b: { position: Vec3 }) => {
          rawDigCalled++;
          h.set(b.position.x, b.position.y, b.position.z, 'air');
          const oldBlock = h.bot.blockAt(b.position);
          const airBlock = Object.assign(h.bot.blockAt(new Vec3(0, 80, 0)), { position: b.position });
          bot.emit('blockUpdate', oldBlock, airBlock);
        },
      });
      installMineflayerFixes(bot, noopLog as never);

      // Eye is at (0.5, 65.62, 0.5) => cell (0, 65, 0) enclosed in gravel
      h.set(0, 65, 0, 'gravel');
      h.set(1, 65, 0, 'diamond_ore');
      expect(observedBlock(bot, new Vec3(0, 65, 0))).toBe(true);
      expect(observedBlock(bot, new Vec3(1, 65, 0))).toBe(false);
      expect(firstBlockingBlock(bot, new Vec3(1, 65, 0))).toEqual({
        cell: { x: 0, y: 65, z: 0 },
        name: 'gravel',
      });
      await expect(bot.dig(bot.blockAt(new Vec3(0, 65, 0))!)).resolves.toBeUndefined();
      expect(rawDigCalled).toBe(1);

      // Clear gravel at eye, place a stone wall at (2, 65, 0) occluding target (4, 65, 0)
      h.set(0, 65, 0, 'air');
      h.set(1, 65, 0, 'air');
      h.set(2, 65, 0, 'stone');
      h.set(4, 65, 0, 'copper_ore');
      expect(observedBlock(bot, new Vec3(4, 65, 0))).toBe(false);
      expect(firstBlockingBlock(bot, new Vec3(4, 65, 0))).toEqual({
        cell: { x: 2, y: 65, z: 0 },
        name: 'stone',
      });
      await expect(bot.dig(bot.blockAt(new Vec3(4, 65, 0))!)).rejects.toMatchObject({
        code: 'target-not-visible',
        message: expect.stringContaining('(2, 65, 0) 的石头遮挡'),
      });
    } finally {
      h.close();
    }
  });

  it('auto-aligns 1-block horizontal drift on runtime spiral tunnel when landing cell is safe, and rejects unsafe or >=2 drift', async () => {
    const h = methodHarness('1.21.11');
    h.bot.physicsEnabled = false;
    try {
      const bot = h.bot as unknown as Bot & {
        dig: ReturnType<typeof vi.fn>;
        equip: ReturnType<typeof vi.fn>;
        canDigBlock: () => boolean;
      };
      const movements = { canDig: true, scafoldingBlocks: [123] };
      const goto = vi.fn(async (goal: { x: number; y: number; z: number }) => {
        if (goal.constructor.name === 'GoalNear') return;
        h.bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5);
      });
      // Player starts at (0.5, 64, 0.5); target is (1, 61, 0) (1 block east, going down 3 -> dryRun rejects, runtime aligns!)
      // Clear a simple 2x2 spiral shaft to air above target's descent or let dig clear it.
      // Fill descending spiral shaft layers with dirt so wooden/iron pickaxe type IDs are not needed
      for (let x = 0; x <= 2; x++) {
        for (let z = -2; z <= 2; z++) {
          for (let y = 61; y <= 63; y++) {
            h.set(x, y, z, 'dirt');
          }
        }
      }
      Object.assign(bot, {
        canDigBlock: () => true,
        digTime: () => 20,
        equip: vi.fn(async () => {}),
        dig: vi.fn(async (block: NonNullable<ReturnType<Bot['blockAt']>>) => {
          h.set(block.position.x, block.position.y, block.position.z, 'air');
        }),
        pathfinder: {
          goal: null,
          movements,
          isMoving: () => false,
          isMining: () => false,
          stop: () => {},
          setGoal: (goal: { x?: number; y?: number; z?: number } | null) => {
            if (goal && typeof goal.x === 'number' && typeof goal.y === 'number' && typeof goal.z === 'number') {
              h.bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5);
            }
          },
          goto,
        },
      });
      const ctx = { aborted: () => false, escape: { active: false }, noLight: true,
        spiralApproach: { x: 1, y: 64, z: 0 },
      } as SkillContext;

      await expect(skillTunnel(bot, { skill: 'tunnel', at: [1, 61, 0], spiral: true, dryRun: true }, ctx))
        .rejects.toThrow(/spiral 是垂直升降用的螺旋楼梯/);
      expect(goto).not.toHaveBeenCalled();

      // 1) Unsafe alignment cell (lava at target foot) must remain blocked without moving
      h.set(1, 64, 0, 'lava');
      await expect(skillTunnel(bot, { skill: 'tunnel', at: [1, 61, 0], spiral: true }, ctx))
        .rejects.toThrow(/spiral 是垂直升降用的螺旋楼梯/);
      expect(Math.floor(bot.entity.position.x)).toBe(0);

      // 2) >= 2 horizontal blocks away must remain blocked without moving
      h.set(1, 64, 0, 'air');
      await expect(skillTunnel(bot, { skill: 'tunnel', at: [2, 61, 0], spiral: true }, ctx))
        .rejects.toThrow(/spiral 是垂直升降用的螺旋楼梯/);

      // A failed approach retains its cause and releases the temporary movement settings.
      goto.mockImplementationOnce(async () => {
        expect(movements).toEqual({ canDig: false, scafoldingBlocks: [] });
        throw new Error('alignment failed');
      });
      await expect(skillTunnel(bot, { skill: 'tunnel', at: [1, 61, 0], spiral: true }, ctx))
        .rejects.toThrow(/alignment failed/);
      expect(bot.dig).not.toHaveBeenCalled();
      expect(movements).toEqual({ canDig: true, scafoldingBlocks: [123] });

      // The public queue carries the completed fuzzy approach into execution.
      // It starts one block away and is already inside GoalNear's allowed range.
      goto.mockClear();
      expect(h.exec.submitDetailed([
        { skill: 'goto', at: [1, 64, 0] },
        { skill: 'tunnel', at: [1, 61, 0], spiral: true },
      ], 'append').accepted).toBe(true);
      await vi.waitFor(() => expect(h.exec.status().running).toBeNull());
      const [nearArrival, aligned] = goto.mock.calls;
      expect(nearArrival?.[0].constructor.name).toBe('GoalNear');
      expect(aligned?.[0].constructor.name).toBe('GoalBlock');
      expect(aligned?.[0]).toMatchObject({ x: 1, y: 64, z: 0 });
      expect(bot.dig).toHaveBeenCalled();
      expect(Math.floor(bot.entity.position.y)).toBe(61);
      expect(Math.floor(bot.entity.position.x)).toBeGreaterThanOrEqual(0);
      expect(Math.floor(bot.entity.position.x)).toBeLessThanOrEqual(2);
    } finally {
      h.close();
    }
  });

  it('skips inside-block first-person mc_visual captures even when force_image is true', async () => {
    const h = methodHarness('1.21.11');
    h.bot.physicsEnabled = false;
    try {
      Object.assign(h.world, {
        bridge: { bot: h.bot, viewerUrl: 'http://127.0.0.1:19999', invSynced: true, connected: true },
      });
      // Eye inside gravel at (0, 65, 0)
      h.set(0, 65, 0, 'gravel');
      const inside = eyeInsideOpaqueBlock(h.bot as unknown as Bot);
      expect(inside).toMatchObject({ block: 'gravel', at: [0, 65, 0] });

      const mcVisual = h.world.tools().find(t => t.name === 'mc_visual')!;
      const res = await mcVisual.handler(
        { mode: 'first', force_image: true, include_hud: true, background: false },
        { role: 'test', log: h.host.log },
      );
      expect(res.failed).not.toBe(true);
      expect(res.text).toContain('头部正处于实心方块');
      expect(res.meta).toMatchObject({
        visualPreflight: { captureSkipped: true, reason: 'eye-inside-opaque-block', block: 'gravel' },
      });

      const photoWorld = h.world as unknown as { capturePhoto(args: { mode: string }, signal: AbortSignal): Promise<unknown> };
      await expect(photoWorld.capturePhoto({ mode: 'first' }, new AbortController().signal))
        .rejects.toThrow(/第一人称未拍摄/);

      // Transparent glass at eye does NOT trigger inside-opaque-block skip
      h.set(0, 65, 0, 'glass');
      expect(eyeInsideOpaqueBlock(h.bot as unknown as Bot)).toBeNull();
    } finally {
      h.close();
    }
  });

  it('checks the shape containing the eye and uses the standing height if eyeHeight is unavailable', () => {
    const h = methodHarness('1.21.11');
    h.bot.physicsEnabled = false;
    try {
      const bot = h.bot as unknown as Bot;
      h.set(0, 65, 0, 'stone_slab');
      h.bot.entity.eyeHeight = Number.NaN;
      expect(eyeInsideOpaqueBlock(bot)).toBeNull();
      h.bot.entity.eyeHeight = 1.25;
      expect(eyeInsideOpaqueBlock(bot)).toMatchObject({ block: 'stone_slab', at: [0, 65, 0] });
    } finally {
      h.close();
    }
  });
});
