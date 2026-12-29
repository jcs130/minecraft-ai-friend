import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SkillContext } from '../core/skill-context.ts';
import { boatSurfaceSupport, boatWaterEdge, rideDrive, skillRide } from '../core/skills-interact.ts';
import { parseSteps } from '../core/skills.ts';
import { methodHarness } from './method-harness.ts';

const ctx = { aborted: () => false } as SkillContext;
const hull = { width: 1.375, height: 0.5625 };

function mountedBoat(h: ReturnType<typeof methodHarness>) {
  h.bot.physicsEnabled = false;
  const vehicle = { id: 821, name: 'spruce_boat', position: new Vec3(0.5, 63.56, 0.5), ...hull };
  Object.assign(h.bot, { vehicle });
  return vehicle;
}

afterEach(() => vi.useRealTimers());

describe('boat ride shoreline and surface contract', () => {
  it.each([false, true])('reports a dry shoreline touched by the hull before the boat center reaches land (allowLand=%s)', async allowLand => {
    vi.useFakeTimers();
    const h = methodHarness('1.21.11');
    const bot = h.bot as unknown as Bot;
    const vehicle = mountedBoat(h);
    try {
      for (let x = -2; x < 3; x++) {
        for (let z = -2; z <= 2; z++) h.set(x, 63, z, 'water');
      }
      const ride = rideDrive(bot, ctx, { x: 8, y: 64, z: 0 }, { allowLand }).catch(error => error);
      await vi.advanceTimersByTimeAsync(5_000);
      const result = await ride;
      expect(result).toBeInstanceOf(Error);
      expect(result.message).toContain('已在岸边停船');
      expect(result.message).toContain('仅是上岸候选');
      expect(result.message).toContain('"off":true');
      expect(result.message).toContain('"entityId":821');
      expect(vehicle.position.x + hull.width / 2).toBeLessThanOrEqual(3);
      expect(vehicle.position.y).toBe(63.56);
      expect(bot.vehicle).toBe(vehicle);
      expect(boatSurfaceSupport(bot, vehicle.position.x, vehicle.position.y, vehicle.position.z).kind).toBe('water');
    } finally {
      h.close();
    }
  });

  it('keeps the rider aboard at a two-high quay and distinguishes a blocked wall from a landing', async () => {
    vi.useFakeTimers();
    const h = methodHarness('1.21.11');
    const bot = h.bot as unknown as Bot;
    const boat = mountedBoat(h);
    try {
      for (let z = -12; z <= 12; z++) {
        for (let x = -8; x < 3; x++) h.set(x, 63, z, 'water');
        for (const y of [63, 64]) h.set(3, y, z, 'cobblestone');
      }
      const drive = rideDrive(bot, ctx, {x:5,y:65,z:0}).catch(e => e);
      await vi.advanceTimersByTimeAsync(5000);
      const result = await drive;
      expect(result).toBeInstanceOf(Error);
      expect(result.message).toContain('碰撞处未核实可上岸');
      expect(result.message.slice(0, 110)).toMatch(/低岸候选|沿岸另选/);
      expect(result.message).not.toContain('仅是上岸候选');
      expect(result.message).toContain('entityId=821');
      expect(bot.vehicle).toBe(boat);
    } finally { h.close(); }
  });

  it('keeps water detours available when a driver opts into land portage', async () => {
    vi.useFakeTimers();
    const h = methodHarness('1.21.11');
    const bot = h.bot as unknown as Bot;
    const vehicle = mountedBoat(h);
    try {
      for (let x = -8; x <= 12; x++) {
        for (let z = -8; z <= 8; z++) h.set(x, 63, z, 'water');
      }
      for (let x = 2; x <= 3; x++) {
        for (let z = -1; z <= 1; z++) h.set(x, 63, z, 'sand');
      }
      const ride = rideDrive(bot, ctx, { x: 9, y: 64, z: 0 }, { allowLand: true }).catch(error => error);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await ride).toContain('局部水面绕行');
      expect(vehicle.position.x).toBeGreaterThan(6.5);
      expect(vehicle.position.y).toBe(63.56);
    } finally {
      h.close();
    }
  });

  it('does not drive a grounded boat down a full dry block during flat portage', async () => {
    vi.useFakeTimers();
    const h = methodHarness('1.21.11');
    const bot = h.bot as unknown as Bot;
    const vehicle = mountedBoat(h);
    vehicle.position.y = 64;
    try {
      for (let x = 3; x <= 10; x++) {
        for (let z = -2; z <= 2; z++) h.set(x, 63, z, 'air');
      }
      const ride = rideDrive(bot, ctx, { x: 8, y: 63, z: 0 }, { allowLand: true }).catch(error => error);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await ride).toBeInstanceOf(Error);
      expect(vehicle.position.x).toBeLessThan(3);
      expect(vehicle.position.y).toBe(64);
    } finally {
      h.close();
    }
  });

  it('rides over a submerged waterlogged bottom slab and water plants without climbing', async () => {
    vi.useFakeTimers();
    const h = methodHarness('1.21.11');
    const bot = h.bot as unknown as Bot;
    const vehicle = mountedBoat(h);
    try {
      const slab = h.bot.registry.blocksByName.stone_slab;
      let slabState: number | undefined;
      for (let stateId = slab.minStateId; stateId <= slab.maxStateId; stateId++) {
        h.set(2, 63, 0, stateId);
        const block = h.bot.blockAt(new Vec3(2, 63, 0));
        if (block.isWaterlogged && block.getProperties().type === 'bottom') {
          slabState = stateId;
          break;
        }
      }
      expect(slabState).toBeDefined();
      for (let x = -2; x <= 10; x++) {
        for (let z = -2; z <= 2; z++) {
          const surface = x === 2 ? slabState! : x === 3 ? 'seagrass' : x === 4 ? 'bubble_column' : 'water';
          h.set(x, 63, z, surface);
        }
      }
      expect(boatSurfaceSupport(bot, 2.5, 63.56, 0.5)).toEqual({ kind: 'water', blockName: 'stone_slab' });
      expect(boatWaterEdge(bot, vehicle.position, { x: 6.5, y: 63.56, z: 0.5 }, hull)).toBe(true);
      const ride = rideDrive(bot, ctx, { x: 9, y: 64, z: 0 });
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(ride).resolves.toContain('骑着');
      expect(vehicle.position.x).toBeGreaterThan(6.5);
      expect(vehicle.position.y).toBe(63.56);
    } finally {
      h.close();
    }
  });

  it('rejects land portage on an explicit or already mounted non-boat before sending movement', async () => {
    const h = methodHarness('1.21.11');
    const bot = h.bot as unknown as Bot;
    const write = vi.spyOn(h.bot._client, 'write');
    try {
      const options = { skill: 'ride', to: [8, 64, 0], allowLand: true } as const;
      const target = { ...options, to: [8, 64, 0] as [number, number, number], target: 'pig' };
      expect(parseSteps([target], new Set(), new Map())).toHaveProperty('error', expect.stringContaining('ride.allowLand'));
      await expect(skillRide(bot, target, ctx)).rejects.toThrow('ride.allowLand');
      Object.assign(h.bot, { vehicle: { id: 822, name: 'pig', position: new Vec3(0.5, 64, 0.5) } });
      await expect(rideDrive(bot, ctx, { x: 8, y: 64, z: 0 }, { allowLand: true })).rejects.toThrow('ride.allowLand');
      expect(write).not.toHaveBeenCalled();
    } finally {
      h.close();
    }
  });
});
