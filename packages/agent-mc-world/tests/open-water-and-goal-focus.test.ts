import { describe, expect, it, vi } from 'vitest';
import type { Bot } from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import { setImmediate as yieldEventLoop } from 'node:timers/promises';
import { Vec3 } from 'vec3';
import { Bridge } from '../core/bridge.ts';
import {
  GOAL_HIGH_CHURN_COOLDOWN_MS,
  GOAL_HIGH_CHURN_MS,
  GOAL_HIGH_CHURN_TASKS,
  GOAL_STALE_COOLDOWN_MS,
  GOAL_STALE_MS,
  GOAL_STALE_TASKS,
  isGoalBoardStale,
  staleGoalNotice,
  type MinecraftGoal,
} from '../core/goal-board.ts';
import { parseGoalPlan } from '../core/goal-plan.ts';
import { JourneyObserver, journeyOpportunityText, type JourneySample } from '../core/journey.ts';
import {
  assessShoreEmbarkation,
  classifyWaterCrossing,
  ConfirmedShoreTracker,
  OPEN_WATER_DRIFT_MS,
  shouldBlockShoreEmbarkation,
  WaterFailureGuard,
} from '../core/water-voyage.ts';
import { nullLogger } from '../src/client/index.ts';
import { methodHarness } from './method-harness.ts';

function fillOpenSeaWorld(
  h: ReturnType<typeof methodHarness>,
  { waterFromX, waterToX, bankAfter, halfWidthZ = 4 }: { waterFromX: number; waterToX: number; bankAfter: boolean; halfWidthZ?: number },
) {
  for (let x = -4; x <= waterToX + 8; x++) {
    for (let z = -halfWidthZ; z <= halfWidthZ; z++) {
      const inWater = x >= waterFromX && x <= waterToX;
      if (inWater || (!bankAfter && x > waterToX)) {
        h.set(x, 60, z, 'sand');
        h.set(x, 61, z, 'water');
        h.set(x, 62, z, 'water');
        h.set(x, 63, z, 'water');
        h.set(x, 64, z, 'air');
        h.set(x, 65, z, 'air');
      } else {
        h.set(x, 62, z, 'dirt');
        h.set(x, 63, z, 'grass_block');
        h.set(x, 64, z, 'air');
        h.set(x, 65, z, 'air');
      }
    }
  }
}

describe('open-water swim guards, journey cues, bobbing tolerance & goal focus', () => {
  it('detects short 16-block dry-shore plunges into open sea and blocks woodless open-sea goto while allowing visible-bank crossings', () => {
    const h = methodHarness('1.21.11');
    try {
      fillOpenSeaWorld(h, { waterFromX: 2, waterToX: 36, bankAfter: false });
      h.bot.entity.position = new Vec3(0.5, 64, 0.5);
      h.bot.entity.onGround = true;
      h.bot.inventory.items = (() => [{ name: 'oak_planks', count: 2 }]) as never;

      // 16-block target lands inside endless ocean -> extended scan sees open-ended long_water
      const shortOpenCrossing = classifyWaterCrossing(h.bot as unknown as Bot, { x: 16, y: 64, z: 0 });
      expect(shortOpenCrossing.kind).toBe('long_water');
      expect(shortOpenCrossing.openEnded).toBe(true);
      expect(shortOpenCrossing.oppositeBank).toBeNull();

      const embarkOpen = assessShoreEmbarkation(h.bot as unknown as Bot, { x: 16, y: 64, z: 0 });
      expect(embarkOpen.action).toBe('warn_no_wood');
      expect(shouldBlockShoreEmbarkation(embarkOpen)).toBe(true);
      if (embarkOpen.action === 'warn_no_wood') {
        expect(embarkOpen.message).toContain('不要空身用 goto 下海硬游');
        expect(embarkOpen.message).toContain('swim');
      }

      // 4-block shoreline step stays allowed (does not block coastal pickup / positioning)
      const shorelineStep = assessShoreEmbarkation(h.bot as unknown as Bot, { x: 4, y: 64, z: 0 });
      expect(shorelineStep.action).toBe('proceed');
      expect(shouldBlockShoreEmbarkation(shorelineStep)).toBe(false);

      // Finite 18-block river WITH visible opposite dry bank -> woodless warn does NOT deadlock
      fillOpenSeaWorld(h, { waterFromX: 2, waterToX: 19, bankAfter: true });
      const embarkFinite = assessShoreEmbarkation(h.bot as unknown as Bot, { x: 24, y: 64, z: 0 });
      expect(embarkFinite.action).toBe('warn_no_wood');
      expect(embarkFinite.crossing.oppositeBank).not.toBeNull();
      expect(shouldBlockShoreEmbarkation(embarkFinite)).toBe(false);
    } finally {
      h.close();
    }
  });

  it('blocks sustained unboated open-sea goto drift while allowing return-to-shore, visible-bank landing, and explicit swim', () => {
    const h = methodHarness('1.21.11');
    try {
      fillOpenSeaWorld(h, { waterFromX: 2, waterToX: 60, bankAfter: false, halfWidthZ: 12 });
      const tracker = new ConfirmedShoreTracker();
      const guard = new WaterFailureGuard();

      // Stand on dry shore first so confirmed shore is recorded at [0, 64, 0]
      h.bot.entity.position = new Vec3(0.5, 64, 0.5);
      h.bot.entity.onGround = true;
      tracker.record(h.bot as unknown as Bot, 's:1', '1', 1_000);
      guard.syncPosition(h.bot as unknown as Bot, 's:1', '1', 1_000);

      // Enter open water at t=5s
      h.bot.entity.position = new Vec3(26.5, 63, 0.5);
      h.bot.entity.onGround = false;
      h.bot.inventory.items = (() => []) as never;
      guard.syncPosition(h.bot as unknown as Bot, 's:1', '1', 5_000);
      const shore = tracker.bestReturnShore(h.bot as unknown as Bot, 's:1', '1');
      expect(shore?.at).toEqual([0, 64, 0]);

      // Before OPEN_WATER_DRIFT_MS (at t=25s, only 20s wet, 0 displacement from wetStartPos) -> not blocked yet
      expect(guard.checkOpenWaterDrift(
        h.bot as unknown as Bot, 's:1', '1', [{ skill: 'goto', at: [52, 0] }], shore, 25_000,
      )).toBeNull();

      // After OPEN_WATER_DRIFT_MS (at t=55s, 50s continuous unboated swim) -> outward goto into open ocean is BLOCKED
      const blockedNoBoat = guard.checkOpenWaterDrift(
        h.bot as unknown as Bot, 's:1', '1', [{ skill: 'goto', at: [52, 0] }], shore, 5_000 + OPEN_WATER_DRIFT_MS + 5_000,
      );
      expect(blockedNoBoat?.blocked).toBe(true);
      expect(blockedNoBoat?.reason).toBe('water-open-sea-no-boat');
      expect(blockedNoBoat?.message).toContain('[0, 64, 0]');
      expect(blockedNoBoat?.message).toContain('显式 swim');

      // With carried boat -> still blocks blind outward goto and directs placing carried boat
      h.bot.inventory.items = (() => [{ name: 'jungle_boat', count: 1 }]) as never;
      const blockedCarried = guard.checkOpenWaterDrift(
        h.bot as unknown as Bot, 's:1', '1', [{ skill: 'goto', at: [52, 0] }], shore, 5_000 + OPEN_WATER_DRIFT_MS + 6_000,
      );
      expect(blockedCarried?.blocked).toBe(true);
      expect(blockedCarried?.message).toContain('jungle_boat');
      expect(blockedCarried?.message).toContain('无需再造船');
      h.bot.inventory.items = (() => []) as never;

      // Return-to-shore goto is ALWAYS allowed
      expect(guard.checkOpenWaterDrift(
        h.bot as unknown as Bot, 's:1', '1', [{ skill: 'goto', at: [2, 0] }], shore, 5_000 + OPEN_WATER_DRIFT_MS + 7_000,
      )).toBeNull();

      // Explicit swim (e.g. diving) is ALWAYS allowed
      expect(guard.checkOpenWaterDrift(
        h.bot as unknown as Bot, 's:1', '1', [{ skill: 'swim', at: [52, 54, 0] }], shore, 5_000 + OPEN_WATER_DRIFT_MS + 7_000,
      )).toBeNull();

      // If dry land is visible ahead in the target direction, heading onto that island is allowed
      for (let x = 38; x <= 44; x++) {
        for (let z = -2; z <= 2; z++) {
          h.set(x, 62, z, 'dirt');
          h.set(x, 63, z, 'grass_block');
          h.set(x, 64, z, 'air');
          h.set(x, 65, z, 'air');
        }
      }
      expect(guard.checkOpenWaterDrift(
        h.bot as unknown as Bot, 's:1', '1', [{ skill: 'goto', at: [42, 0] }], shore, 5_000 + OPEN_WATER_DRIFT_MS + 8_000,
      )).toBeNull();

      // Returning to dry shore resets continuous dwell cleanly
      h.bot.entity.position = new Vec3(0.5, 64, 0.5);
      h.bot.entity.onGround = true;
      guard.syncPosition(h.bot as unknown as Bot, 's:1', '1', 70_000);
      expect(guard.continuousWaterDurationMs(70_000)).toBe(0);
    } finally {
      h.close();
    }
  });

  it('allows submerged escape after a minute in open water and resumes drift checks at the surface', () => {
    const h = methodHarness('1.21.1');
    try {
      fillOpenSeaWorld(h, { waterFromX: 2, waterToX: 60, bankAfter: false });
      const bot = h.bot as unknown as Bot;
      bot.entity.position = new Vec3(26.5, 61, 0.5);
      bot.entity.onGround = false;
      bot.inventory.items = (() => [{ name: 'oak_boat', count: 1 }]) as never;
      const guard = new WaterFailureGuard();
      guard.syncPosition(bot, 's', '1', 0);
      const escape = [{ skill: 'goto', at: [30, 63, 0] }];
      bot.oxygenLevel = 0;
      expect(guard.checkOpenWaterDrift(bot, 's', '1', escape, null, 60_000)).toBeNull();

      guard.recordFailure(bot, 's', '1', 'boat_place_blocked', 'blocked', 60_100);
      guard.recordFailure(bot, 's', '1', 'boat_place_blocked', 'blocked', 60_200);
      const blocked = guard.checkBlockedRetry(bot, 's', '1', [{ skill: 'use', item: 'oak_boat' }], null, 60_300);
      expect(blocked?.message).toContain('换气');
      expect(guard.checkBlockedRetry(bot, 's', '1', [{ skill: 'surface' }], null, 60_400)).toBeNull();

      bot.entity.position.y = 63;
      const onward = [{ skill: 'goto', at: [52, 0] }];
      expect(guard.checkOpenWaterDrift(bot, 's', '1', onward, null, 61_000)).toMatchObject({
        reason: 'water-open-sea-no-boat', wetDurationMs: 61_000,
      });
    } finally {
      h.close();
    }
  });

  it('never mislabels long/sustained open-water hops as short water legs and suppresses seabed P1 cues while surface swimming', () => {
    const observer = new JourneyObserver();
    const base: JourneySample = {
      scope: 'realm:account',
      generation: '1',
      atMs: 1_000,
      dimension: 'overworld',
      position: [0, 62, 0],
      safeToConsider: true,
      surfaceWater: true,
      bodyWater: true,
      waterCrossing: 'long_water',
      carriedBoat: null,
      confirmedShore: { at: [-30, 64, 0], distanceBlocks: 30, direction: '西' },
      intent: { taskId: 10, stepIndex: 0, destination: [22, 62, 0], dimension: 'overworld' },
      cues: [],
    };
    expect(observer.observe(base)).toBeNull();
    const report = observer.observe({ ...base, atMs: 22_000, position: [10, 62, 0] })!;
    expect(report).not.toBeNull();
    expect(report.reason).toBe('water');
    expect(report.waterCrossing).toBe('long_water');
    const text = journeyOpportunityText(report);
    expect(text).not.toContain('短段水路');
    expect(text).toContain('严禁在水里放工作台造船');
    expect(text).toContain('[-30,64,0]');

    // Underwater seabed block cue (y=52, 10 blocks below surface swimmer at y=62) must NOT fire P1 detour cue
    const cueObs = new JourneyObserver();
    const submergedCueSample: JourneySample = {
      scope: 'realm:account',
      generation: '1',
      atMs: 1_000,
      dimension: 'overworld',
      position: [0, 62, 0],
      safeToConsider: true,
      surfaceWater: true,
      bodyWater: true,
      intent: { taskId: 11, stepIndex: 0, destination: [120, 63, 0], dimension: 'overworld' },
      cues: [
        { kind: 'landmark', key: 'crying_obsidian:4,52,2', label: '哭泣的黑曜石', position: [4, 52, 2], submerged: true, source: 'visible-block', observedAtMs: 1_000 },
        { kind: 'landmark', key: 'chest:5,52,2', label: '箱子', position: [5, 52, 2], submerged: true, source: 'visible-block', observedAtMs: 1_000 },
      ],
    };
    expect(cueObs.observe(submergedCueSample)).toBeNull();

    // Surface-level coastal landmark (y=64) while swimming IS still reported
    const coastalSample: JourneySample = {
      ...submergedCueSample,
      atMs: 2_000,
      cues: [
        { kind: 'landmark', key: 'bell:10,64,2', label: 'bell', position: [10, 64, 2], source: 'visible-block', observedAtMs: 2_000 },
      ],
    };
    const coastalReport = cueObs.observe(coastalSample);
    expect(coastalReport?.reason).toBe('cue');
    expect(coastalReport?.observations[0]?.label).toBe('bell');
  });

  it('tolerates normal buoyancy bobbing in water during probeRoutesAsync while still aborting teleports and dry-land shifts', async () => {
    function makeProbeRig(inWater: boolean) {
      const fixture = methodHarness('1.21.11');
      const bot = fixture.bot as unknown as Bot;
      Object.assign(bot, { supportFeature: (feature: string) => bot.registry.supportFeature(feature), isAlive: true });
      Object.assign(bot.world, { getColumn: () => ({}) });
      Object.assign(bot.game, { minY: -64, height: 384 });
      if (inWater) {
        for (let x = -3; x <= 3; x++) {
          for (let z = -3; z <= 3; z++) {
            fixture.set(x, 62, z, 'water');
            fixture.set(x, 63, z, 'water');
            fixture.set(x, 64, z, 'air');
          }
        }
        bot.entity.position = new Vec3(0.5, 63.1, 0.5);
        bot.entity.onGround = false;
      }
      pathfinderPkg.pathfinder(bot);
      class FixtureBridge extends Bridge {
        attach() { this._bot = bot; this.applyTuning(bot, bot.pathfinder.movements); }
      }
      const bridge = new FixtureBridge({
        host: 'fixture.invalid', port: 25565, username: 'Fixture',
        version: '1.21.11', viewerPort: 0, log: nullLogger(), onSnapshot() {}, onEvent() {}, onMessage() {},
      } as never);
      bridge.attach();
      return { fixture, bot, bridge };
    }

    // 1) In water: 1.8-block drift across slices does NOT fail with navigation-location-changed
    const wet = makeProbeRig(true);
    try {
      const moved = yieldEventLoop().then(() => {
        wet.bot.entity.position.translate(1.2, 0.8, 1.0); // dist ~= 1.75 <= 2.5
      });
      const probes = await wet.bridge.probeRoutesAsync({ x: 8, y: 64, z: 0 });
      await moved;
      expect(probes).not.toBeNull();
    } finally {
      wet.fixture.close();
    }

    // 2) In water: real 6-block teleport STILL fails with navigation-location-changed
    const wetTp = makeProbeRig(true);
    try {
      const moved = yieldEventLoop().then(() => {
        wetTp.bot.entity.position.translate(6, 0, 0);
      });
      await expect(wetTp.bridge.probeRoutesAsync({ x: 8, y: 64, z: 0 }))
        .rejects.toMatchObject({ code: 'navigation-location-changed' });
      await moved;
    } finally {
      wetTp.fixture.close();
    }

    // 3) On dry land: 1.8-block shift STILL fails with navigation-location-changed (strict 1.25 limit preserved)
    const dry = makeProbeRig(false);
    try {
      const moved = yieldEventLoop().then(() => {
        dry.bot.entity.position.translate(1.8, 0, 0);
      });
      await expect(dry.bridge.probeRoutesAsync({ x: 8, y: 64, z: 0 }))
        .rejects.toMatchObject({ code: 'navigation-location-changed' });
      await moved;
    } finally {
      dry.fixture.close();
    }
  });

  it('triggers earlier observational stale-goal notice under high task churn and notes repeated voluntary queue:"now" travel cuts', async () => {
    // Part A: Goal board staleness predicate & notice text
    expect(isGoalBoardStale(GOAL_HIGH_CHURN_MS - 1, GOAL_HIGH_CHURN_TASKS, Infinity)).toBe(false);
    expect(isGoalBoardStale(GOAL_HIGH_CHURN_MS, GOAL_HIGH_CHURN_TASKS - 1, Infinity)).toBe(false);
    expect(isGoalBoardStale(GOAL_HIGH_CHURN_MS, GOAL_HIGH_CHURN_TASKS, Infinity)).toBe(true);
    expect(isGoalBoardStale(GOAL_HIGH_CHURN_MS, GOAL_HIGH_CHURN_TASKS, GOAL_HIGH_CHURN_COOLDOWN_MS - 1)).toBe(false);
    expect(isGoalBoardStale(GOAL_STALE_MS, GOAL_STALE_TASKS, GOAL_STALE_COOLDOWN_MS)).toBe(true);

    const parsedPlan = parseGoalPlan([{ do: '向西探索', judgment: '记录新地标' }]);
    if ('error' in parsedPlan) throw new Error(parsedPlan.error);
    const sampleGoal: MinecraftGoal = {
      slot: 1, revision: 4, text: '向西探索新地标', blueprint: null,
      plan: parsedPlan, day: 12, realTime: '2026-12-06T12:00:00Z', at: 1_000,
    };
    const notice = staleGoalNotice([sampleGoal], 20 * 60_000, 24);
    expect(notice).toContain('20 分钟没动了');
    expect(notice).toContain('24 条行动回执');
    expect(notice).toContain('mc_goal');
    expect(notice).toContain('revise');

    // Part B: Repeated voluntary queue:"now" cutting active goto -> observational receipt note (never rejects)
    vi.useFakeTimers();
    const r = methodHarness('1.21.11');
    try {
      const mcDo = r.world.tools().find((t) => t.name === 'mc_do')!;
      const ctx = { role: 'test', log: r.host.log, round: 1 };

      // 1st goto starts running
      const r1 = await mcDo.handler({ steps: [{ skill: 'goto', at: [100, 64, 0] }] }, ctx) as { failed?: boolean; text: string };
      expect(r1.failed).not.toBe(true);

      // 1st voluntary now-cut -> allowed without churn warning
      const r2 = await mcDo.handler({ queue: 'now', steps: [{ skill: 'goto', at: [120, 64, 0] }] }, ctx) as { failed?: boolean; text: string };
      expect(r2.failed).not.toBe(true);
      expect(r2.text).not.toContain('已累计主动打断进行中任务');

      // 2nd voluntary now-cut within 3 minutes -> still admitted, appends observational churn note
      const r3 = await mcDo.handler({ queue: 'now', steps: [{ skill: 'goto', at: [140, 64, 0] }] }, ctx) as { failed?: boolean; text: string };
      expect(r3.failed).not.toBe(true);
      expect(r3.text).toContain('已累计主动打断进行中任务 2 次');
      expect(r3.text).toContain('append');
      expect(r3.text).toContain('afterCheckpoint');
    } finally {
      r.close();
      vi.useRealTimers();
    }
  });
});

it('rechecks the actual coast and wood shortfall before another empty-handed dispatch', async()=>{
  const h=methodHarness('1.21.11');
  try {
    fillOpenSeaWorld(h,{waterFromX:2,waterToX:38,bankAfter:false,halfWidthZ:9});
    h.bot.physicsEnabled=false;
    h.bot.entity.position=new Vec3(0.5,64,0.5);
    h.bot.entity.onGround=true;
    const bag=[{name:'oak_planks',count:2}];
    h.bot.inventory.items=(()=>bag) as never;
    const route=(x:number,z:number)=>({skill:'goto' as const,at:[x,0,z] as [number,number,number],groundY:true as const});
    const e=h.exec as any;
    const outcomes:any[]=[];
    e.opts.report=(report:any)=>outcomes.push(report);
    expect(h.exec.submitDetailed([route(30,0)],'now').accepted).toBe(true);
    await vi.waitFor(()=>expect(outcomes.some(r=>r.kind==='blocked')).toBe(true),{timeout:3500});
    expect(outcomes.at(-1).steps[0].code).toBe('shore-boat-prep-required');
    const next=route(31,2);
    const short=assessShoreEmbarkation(h.bot as unknown as Bot,{x:31,y:64,z:2});
    expect([!!e.shoreRecheck.get(h.bot),short.action,short.crossing.openEnded,shouldBlockShoreEmbarkation(short)]).toEqual([true,'warn_no_wood',true,true]);
    expect(e.repeatedShoreDeparture([next],'now',Date.now())).toContain('至少还需 7 块');
    const refusal=h.exec.submitDetailed([next],'now');
    expect(refusal.rejection?.rule).toBe('navigation.shore-supplies');
    expect(refusal.receipt).toContain('至少还需 7 块');
    expect(e.repeatedShoreDeparture([route(-2,0)],'now',Date.now())).toBeNull();
    expect(e.repeatedShoreDeparture([{...next,walkOnly:true}],'now',Date.now())).toBeNull();
    expect(e.repeatedShoreDeparture([{...next,dryRun:true}],'now',Date.now())).toBeNull();
    expect(e.repeatedShoreDeparture([next],'now',Date.now()+31_000)).toBeNull();
    bag.push({name:'crafting_table',count:1});
    expect(e.repeatedShoreDeparture([next],'now',Date.now())).toContain('至少还需 3 块');
    bag.push({name:'oak_boat',count:1});
    expect(e.repeatedShoreDeparture([next],'now',Date.now())).toBeNull();
  } finally {h.close()}
});
