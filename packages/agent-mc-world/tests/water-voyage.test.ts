import { describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import {
  assessShoreEmbarkation,
  classifyWaterCrossing,
  classifyWaterFailure,
  ConfirmedShoreTracker,
  formatReturnShoreHint,
  WaterFailureGuard,
} from '../core/water-voyage.ts';
import { JourneyObserver, journeyOpportunityText } from '../core/journey.ts';
import { minecraftOptionsFromSnapshot, renderMinecraftTravelOptions } from '../core/options.ts';
import { skillCraft } from '../core/skills-craft.ts';
import { CRAFTING_STATION, placeBlockNearby } from '../core/placement.ts';
import { methodHarness } from './method-harness.ts';

function fillWaterWorld(
  h: ReturnType<typeof methodHarness>,
  { waterFromX, waterToX, bankAfter, halfWidthZ = 3 }: { waterFromX: number; waterToX: number; bankAfter: boolean; halfWidthZ?: number },
) {
  for (let x = -4; x <= waterToX + 6; x++) {
    for (let z = -halfWidthZ; z <= halfWidthZ; z++) {
      const inWaterZone = x >= waterFromX && x <= waterToX;
      if (inWaterZone) {
        h.set(x, 60, z, 'sand');
        h.set(x, 61, z, 'water');
        h.set(x, 62, z, 'water');
        h.set(x, 63, z, 'water');
        h.set(x, 64, z, 'air');
        h.set(x, 65, z, 'air');
      } else if (x < waterFromX || bankAfter) {
        h.set(x, 62, z, 'dirt');
        h.set(x, 63, z, 'grass_block');
        h.set(x, 64, z, 'air');
        h.set(x, 65, z, 'air');
      } else {
        h.set(x, 60, z, 'sand');
        h.set(x, 61, z, 'water');
        h.set(x, 62, z, 'water');
        h.set(x, 63, z, 'water');
        h.set(x, 64, z, 'air');
        h.set(x, 65, z, 'air');
      }
    }
  }
}

describe('water-voyage: ditch skip, shore prep, confirmed shore & anti-repeat guard', () => {
  it('classifies a narrow creek (<=10 blocks with opposite dry bank) as ditch and skips boat prompts', () => {
    const h = methodHarness('1.21.1');
    try {
      fillWaterWorld(h, { waterFromX: 2, waterToX: 7, bankAfter: true }); // 6-block wide creek
      h.bot.entity.position = new Vec3(0.5, 64, 0.5);
      h.bot.entity.onGround = true;
      h.bot.inventory.items = (() => [{ name: 'oak_boat', count: 1 }]) as never;

      const crossing = classifyWaterCrossing(h.bot as unknown as Bot, { x: 25, y: 64, z: 0 });
      expect(crossing.kind).toBe('ditch');
      expect(crossing.waterBlocks).toBeLessThanOrEqual(10);
      expect(crossing.oppositeBank).not.toBeNull();

      // Shore embarkation proceeds directly without forcing a boat on a small ditch
      const decision = assessShoreEmbarkation(h.bot as unknown as Bot, { x: 25, y: 64, z: 0 });
      expect(decision.action).toBe('proceed');

      // JourneyObserver suppresses [水路交通复核] on a ditch
      const obs = new JourneyObserver();
      const base = {
        scope: 's:1', generation: '1', atMs: 1_000, dimension: 'overworld',
        position: [4.5, 63, 0.5] as [number, number, number],
        intent: { taskId: 1, stepIndex: 0, destination: [55, 64, 0], dimension: 'overworld' },
        safeToConsider: true, cues: [], surfaceWater: true, bodyWater: true, waterCrossing: 'ditch' as const,
      };
      expect(obs.observe(base)).toBeNull();
      expect(obs.observe({ ...base, atMs: 25_000 })).toBeNull();

      // Travel options suppress boat hint on a ditch when not riding and no boat nearby
      const opts = minecraftOptionsFromSnapshot({
        realTime: '2026-12-06T12:00:00Z', dimension: 'overworld', position: { x: 4, y: 63, z: 0 },
        health: 20, food: 20, oxygen: 20, inWater: true, invSynced: true,
        inventory: [], equipment: [], entities: [], vehicle: null, footing: { block: 'water' },
      } as never, {}, { freeSlots: 10, task: null, travelling: false, restriction: null, waterCrossing: 'ditch' });
      expect(renderMinecraftTravelOptions(opts)).toBeNull();
    } finally {
      h.close();
    }
  });

  it('requires shore-side boat confirmation/crafting before plunging into long open water, without deadlocking if woodless', () => {
    const h = methodHarness('1.21.1');
    try {
      fillWaterWorld(h, { waterFromX: 2, waterToX: 28, bankAfter: false }); // 27+ blocks open ocean
      h.bot.entity.position = new Vec3(0.5, 64, 0.5);
      h.bot.entity.onGround = true;

      const crossing = classifyWaterCrossing(h.bot as unknown as Bot, { x: 45, y: 64, z: 0 });
      expect(crossing.kind).toBe('long_water');
      expect(crossing.waterBlocks).toBeGreaterThanOrEqual(14);

      // 1) Already carrying a boat -> use carried boat with concrete observed water coordinate, do not craft again
      h.bot.inventory.items = (() => [{ name: 'spruce_boat', count: 1 }]) as never;
      const withBoat = assessShoreEmbarkation(h.bot as unknown as Bot, { x: 45, y: 64, z: 0 });
      expect(withBoat.action).toBe('use_carried_boat');
      if (withBoat.action === 'use_carried_boat') {
        expect(withBoat.boatName).toBe('spruce_boat');
        expect(withBoat.crossing.firstWaterCell).toEqual([2, 63, 0]);
        expect(withBoat.message).toContain('无需再造船');
        expect(withBoat.message).toContain('[2,63,0]');
      }

      // 1b) Carrying a boat 6 blocks inland -> directs walking to last dry shore cell before placing boat
      h.bot.entity.position = new Vec3(-4.5, 64, 0.5);
      const inlandBoat = assessShoreEmbarkation(h.bot as unknown as Bot, { x: 45, y: 64, z: 0 });
      expect(inlandBoat.action).toBe('use_carried_boat');
      if (inlandBoat.action === 'use_carried_boat') {
        expect(inlandBoat.crossing.lastShoreCell).toEqual([1, 64, 0]);
        expect(inlandBoat.message).toContain('[1, 64, 0]');
      }
      h.bot.entity.position = new Vec3(0.5, 64, 0.5);

      // 2) No boat in bag, but empty visible boat on shore -> board existing boat
      h.bot.inventory.items = (() => []) as never;
      Object.assign(h.bot.world, { raycast: () => null });
      h.bot.entities[77] = {
        id: 77, name: 'oak_boat', isValid: true, passengers: [],
        position: new Vec3(3.5, 64, 0.5), height: 0.6, width: 1.4,
      } as never;
      const withNear = assessShoreEmbarkation(h.bot as unknown as Bot, { x: 45, y: 64, z: 0 });
      expect(withNear.action).toBe('use_nearby_boat');
      if (withNear.action === 'use_nearby_boat') {
        expect(withNear.boat.entityId).toBe(77);
      }
      delete h.bot.entities[77];

      // 3) No boat, has planks on shore -> craft 1 boat on dry shore before entering water
      h.bot.inventory.items = (() => [{ name: 'oak_planks', count: 10 }]) as never;
      h.bot.inventory.emptySlotCount = () => 3;
      const withWood = assessShoreEmbarkation(h.bot as unknown as Bot, { x: 45, y: 64, z: 0 });
      expect(withWood.action).toBe('craft_boat_on_shore');
      if (withWood.action === 'craft_boat_on_shore') {
        expect(withWood.message).toContain('干燥岸点');
        expect(withWood.message).toContain('切勿下水后再造船');
      }

      // 4) No boat and no wood -> warn_no_wood (never deadlocks)
      h.bot.inventory.items = (() => [{ name: 'cobblestone', count: 16 }]) as never;
      const woodless = assessShoreEmbarkation(h.bot as unknown as Bot, { x: 45, y: 64, z: 0 });
      expect(woodless.action).toBe('warn_no_wood');
    } finally {
      h.close();
    }
  });

  it('tracks confirmed dry shore and stops repeated water failures while allowing return-to-shore moves', () => {
    const h = methodHarness('1.21.1');
    try {
      fillWaterWorld(h, { waterFromX: 2, waterToX: 40, bankAfter: false, halfWidthZ: 16 });
      const tracker = new ConfirmedShoreTracker();
      const guard = new WaterFailureGuard();

      // Record confirmed dry shore at (0, 64, 0) before swimming out
      h.bot.entity.position = new Vec3(0.5, 64, 0.5);
      h.bot.entity.onGround = true;
      const recorded = tracker.record(h.bot as unknown as Bot, 's:1', '1', 1_000);
      expect(recorded).toMatchObject({ at: [0, 64, 0], nearWater: true });

      // Now floating 26 blocks out in deep water at (26.5, 63, 0.5)
      h.bot.entity.position = new Vec3(26.5, 63, 0.5);
      h.bot.entity.onGround = false;
      const shore = tracker.bestReturnShore(h.bot as unknown as Bot, 's:1', '1');
      expect(shore).not.toBeNull();
      expect(shore!.at).toEqual([0, 64, 0]);
      expect(shore!.direction).toBe('西');
      expect(shore!.distanceBlocks).toBe(26);
      expect(formatReturnShoreHint(shore)).toContain('[0, 64, 0]');

      // 1st in-water craft failure immediately blocks repeating craft in water
      const cat = classifyWaterFailure('craft', '当前泡在水里，无法在水中放置工作台');
      expect(cat).toBe('craft_in_water');
      guard.recordFailure(h.bot as unknown as Bot, 's:1', '1', cat!, '泡在水里', 2_000);
      const blockedCraft = guard.checkBlockedRetry(
        h.bot as unknown as Bot, 's:1', '1', [{ skill: 'craft', item: 'oak_boat' }], shore, 3_000,
      );
      expect(blockedCraft?.blocked).toBe(true);
      expect(blockedCraft?.message).toContain('[0, 64, 0]');

      // 2 consecutive swim failures block blind outward swim, but ALLOW swimming back toward confirmed shore (0, 64, 0)
      guard.recordFailure(h.bot as unknown as Bot, 's:1', '1', 'swim_blocked', 'target_not_swimmable', 4_000);
      guard.recordFailure(h.bot as unknown as Bot, 's:1', '1', 'swim_blocked', 'target_not_swimmable', 5_000);
      const blockedOutward = guard.checkBlockedRetry(
        h.bot as unknown as Bot, 's:1', '1', [{ skill: 'swim', at: [45, 63, 0] }], shore, 6_000,
      );
      expect(blockedOutward?.blocked).toBe(true);
      const allowedReturn = guard.checkBlockedRetry(
        h.bot as unknown as Bot, 's:1', '1', [{ skill: 'swim', at: [5, 63, 0] }], shore, 6_000,
      );
      expect(allowedReturn).toBeNull();

      // Returning to dry shore resets failure guard cleanly
      h.bot.entity.position = new Vec3(0.5, 64, 0.5);
      h.bot.entity.onGround = true;
      expect(guard.checkBlockedRetry(
        h.bot as unknown as Bot, 's:1', '1', [{ skill: 'craft', item: 'oak_boat' }], shore, 7_000,
      )).toBeNull();

      // Journey water text without boat forbids in-water crafting and cites confirmed shore
      const jText = journeyOpportunityText({
        schema: 'agent-mc-journey-observation/v1', reason: 'water', id: 'j:1', atMs: 10_000,
        scope: 's:1', generation: '1', dimension: 'overworld', position: [26.5, 63, 0.5],
        journey: { taskId: 1, stepIndex: 0, destination: [120, 64, 0], dimension: 'overworld' },
        remainingBlocks: 94, observations: [], novelty: 'not-recently-announced',
        choices: ['continue', 'inspect'], goalCompleted: false, carriedBoat: null, confirmedShore: shore,
      });
      expect(jText).toContain('严禁在水里放工作台造船');
      expect(jText).toContain('[0,64,0]');
    } finally {
      h.close();
    }
  });

  it('blocks redundant single plain-boat crafting when already carrying a boat or in water without a shore table', async () => {
    const h = methodHarness('1.21.1');
    try {
      const ctx = { aborted: () => false } as never;
      // 1) Already carries spruce_boat -> crafting oak_boat x1 is blocked as redundant
      h.bot.inventory.items = (() => [
        { name: 'spruce_boat', count: 1, type: h.bot.registry.itemsByName.spruce_boat.id },
        { name: 'oak_planks', count: 10, type: h.bot.registry.itemsByName.oak_planks.id },
      ]) as never;
      await expect(skillCraft(h.bot as unknown as Bot, { skill: 'craft', item: 'oak_boat', count: 1 }, ctx))
        .rejects.toThrow('无需重复造船');

      // 2) No boat, floating in water without a reachable crafting table -> water-specific error (no excavate suggestion!)
      fillWaterWorld(h, { waterFromX: -2, waterToX: 10, bankAfter: false, halfWidthZ: 8 });
      h.bot.entity.position = new Vec3(4.5, 63, 0.5);
      h.bot.entity.onGround = false;
      h.bot.inventory.items = (() => [
        { name: 'oak_planks', count: 10, type: h.bot.registry.itemsByName.oak_planks.id },
        { name: 'crafting_table', count: 1, type: h.bot.registry.itemsByName.crafting_table.id },
      ]) as never;
      const fakeTableRecipe = {
        result: { id: h.bot.registry.itemsByName.oak_boat.id, count: 1 },
        delta: [{ id: h.bot.registry.itemsByName.oak_planks.id, count: -5 }],
        requiresTable: true,
      };
      Object.assign(h.bot, {
        recipesAll: () => [fakeTableRecipe],
        recipesFor: (_id: number, _meta: unknown, _min: unknown, table: unknown) => (table ? [fakeTableRecipe] : []),
      });
      let errMsg = '';
      try {
        await skillCraft(h.bot as unknown as Bot, { skill: 'craft', item: 'oak_boat', count: 1 }, ctx);
      } catch (e) {
        errMsg = String(e);
      }
      expect(errMsg).toContain('泡在水里');
      expect(errMsg).toContain('干燥岸点');
      expect(errMsg).not.toContain('或者 excavate');

      // 3) Mounted in a boat -> crafting plain boat is blocked immediately
      Object.assign(h.bot, { vehicle: { id: 99, name: 'oak_boat' } });
      await expect(skillCraft(h.bot as unknown as Bot, { skill: 'craft', item: 'oak_boat', count: 1 }, ctx))
        .rejects.toThrow('已经坐在船上');

      // 4) placeBlockNearby for crafting_table in water fails with shore guidance, never excavate
      Object.assign(h.bot, { vehicle: null });
      let placeErr = '';
      try {
        await placeBlockNearby(h.bot as unknown as Bot, 'crafting_table', ctx, false, CRAFTING_STATION);
      } catch (e) {
        placeErr = String(e);
      }
      expect(placeErr).toContain('泡在水里');
      expect(placeErr).not.toContain('或者 excavate');
    } finally {
      h.close();
    }
  });
});

describe.each(['1.21.1', '1.21.11'] as const)('waterline versus a raised platform (%s)', version => {
  it('prefers a visible low exit to a closer high deck and never labels the latter a confirmed exit', () => {
    const h = methodHarness(version);
    try {
      const bot = h.bot as unknown as Bot;
      for (let x = -12; x <= 14; x++) for (let z = -12; z <= 12; z++) {
        for (let y = 60; y <= 65; y++) h.set(x, y, z, y <= 62 ? 'water' : 'air');
      }
      h.set(0, 63, 0, 'oak_planks');
      bot.entity.position = new Vec3(0.5, 64, 0.5);
      bot.entity.onGround = true;
      const tracker = new ConfirmedShoreTracker();
      expect(tracker.record(bot, 'server-a', '1')).toMatchObject({ at: [0, 64, 0] });
      bot.entity.position = new Vec3(1.5, 61.5, 0.5);
      bot.entity.onGround = false;
      const dock = tracker.bestReturnShore(bot, 'server-a', '1');
      expect(dock).toMatchObject({ at: [0, 64, 0], raisedAboveY: 63 });
      expect(formatReturnShoreHint(dock)).toContain('只是地标');
      expect(formatReturnShoreHint(dock)).not.toContain('"skill":"goto"');
      h.set(4, 62, 0, 'stone');
      const lower = tracker.bestReturnShore(bot, 'server-a', '1');
      expect(lower).toMatchObject({ at: [4, 63, 0], source: 'nearby-observed' });
      expect(lower?.raisedAboveY).toBeUndefined();
      h.set(1, 63, 0, 'stone');
      expect(tracker.bestReturnShore(bot, 'server-a', '1')?.raisedAboveY).toBeUndefined();
    } finally {
      h.close();
    }
  });
});
