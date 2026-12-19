import { EventEmitter } from 'node:events';
import minecraftData from 'minecraft-data';
import { Vec3 } from 'vec3';
import { describe, expect, it, vi } from 'vitest';
import { emergencyStarvationMeal, pauseAutomaticMeal } from '../core/auto-meal.ts';
import { ChestBook, findNearbyFoodChests } from '../core/chests.ts';
import { actionSemanticKey, Executor } from '../core/executor.ts';
import { applyGoal, isTemporaryDeferralReason, parseGoal, type GoalTable } from '../core/goal-board.ts';
import { createGoalCheckpoint, restoreGoalCheckpoint } from '../core/goal-checkpoint.ts';
import { NutritionNeedObserver, nutritionNeedText } from '../core/nutrition.ts';
import { minecraftOptionsFromSnapshot } from '../core/options.ts';
import { precheckStep, type PrecheckDeps } from '../core/precheck.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

const registry = minecraftData('1.21.1');

describe('272 P0-1: starvation self-rescue closure & nearby food leads', () => {
  it('emergencyStarvationMeal only triggers at food=0 for plain unpaused golden_apple and rejects risky foods', () => {
    const bag: Array<{ name: string; count: number; customName?: string }> = [
      { name: 'pufferfish', count: 2 },
      { name: 'spider_eye', count: 1 },
      { name: 'golden_apple', count: 1 },
    ];
    const bot = {
      food: 6,
      health: 20,
      currentWindow: null,
      registry,
      inventory: { slots: Array(46).fill(null), selectedItem: null, items: () => bag },
    } as any;
    // Mark inventory synced via bot bridge or check inventoryReadConfirmed:
    // inventoryReadConfirmed defaults to true when no bridge sync gate is attached.
    expect(emergencyStarvationMeal(bot)).toBeNull(); // food=6 -> do NOT spend golden_apple yet
    bot.food = 0;
    expect(emergencyStarvationMeal(bot)).toBe('golden_apple');

    pauseAutomaticMeal(bot, 'golden_apple');
    expect(emergencyStarvationMeal(bot)).toBeNull();

    // Custom-named golden apple or only poisonous foods are never auto-eaten.
    const bot2 = {
      food: 0,
      health: 20,
      currentWindow: null,
      registry,
      inventory: {
        slots: Array(46).fill(null),
        selectedItem: null,
        items: () => [{ name: 'pufferfish', count: 1 }, { name: 'golden_apple', count: 1, customName: '徽章' }],
      },
    } as any;
    expect(emergencyStarvationMeal(bot2)).toBeNull();
  });

  it('findNearbyFoodChests prioritizes routine food over special, skips risky food, and formats distance/owner', () => {
    const book = new ChestBook(null);
    book.remember('overworld', { x: -486, y: 71, z: -211 }, [
      { name: 'golden_apple', count: 2 },
      { name: 'pufferfish', count: 5 },
    ], 2, 27, 'chest', { owner: 'self' });
    book.remember('overworld', { x: -470, y: 71, z: -211 }, [
      { name: 'cooked_beef', count: 6 },
    ], 1, 27, 'chest', { owner: 'shared' });
    const result = findNearbyFoodChests(book.chestsIn('overworld'), registry.foodsByName, { x: -483, y: 71, z: -209 });
    expect(result.leads).toHaveLength(2);
    // Routine food chest ranks before special-only chest.
    expect(result.leads[0].routine[0].name).toBe('cooked_beef');
    expect(result.leads[1].special[0].name).toBe('golden_apple');
    expect(result.texts[0]).toContain('(-470,71,-211)');
    expect(result.texts[0]).toContain('共享');
    expect(result.texts[1]).toContain('(-486,71,-211)');
    expect(result.texts[1]).toContain('本人');
    expect(result.texts.join(' ')).not.toContain('pufferfish');
  });

  it('NutritionNeedObserver attaches nearby storage/wild leads and re-alerts on ongoing starvation HP loss', () => {
    const obs = new NutritionNeedObserver();
    const base = {
      scope: 'qdj:overworld',
      generation: '1',
      synced: true,
      stacks: [{ name: 'spider_eye', count: 1 }],
      foods: registry.foodsByName,
      knownItems: registry.itemsByName,
      travelling: false,
      pendingMeal: false,
      nearbyStorageLeads: ['(-486,71,-211)[约3格,本人] 金苹果(golden_apple)×2'],
      nearbyWildLeads: ['牛#42(约8格)'],
    };
    const first = obs.observe({ ...base, atMs: 100_000, food: 0, health: 75 });
    expect(first?.urgency).toBe('starving');
    expect(first?.nearbyStorageLeads?.[0]).toContain('-486,71,-211');
    const txt = nutritionNeedText(first!);
    expect(txt).toContain('已知附近容器曾记录口粮');
    expect(txt).toContain('-486,71,-211');
    expect(txt).toContain('牛#42');
    expect(txt).toContain('已饿到 0/20');

    // Too soon (10s later) -> suppressed.
    expect(obs.observe({ ...base, atMs: 110_000, food: 0, health: 74 })).toBeNull();
    // 35s later with HP drop 75 -> 64 -> bounded starvation re-alert fires!
    const reAlert = obs.observe({ ...base, atMs: 135_000, food: 0, health: 64 });
    expect(reAlert?.urgency).toBe('starving');
    expect(reAlert?.nearbyStorageLeads?.[0]).toContain('-486,71,-211');
  });

  it('precheckEat (eat egg & empty bag) and mc_options surface nearby food chest coordinates and true max health', () => {
    const book = new ChestBook(null);
    book.remember('overworld', { x: -486, y: 71, z: -211 }, [{ name: 'golden_apple', count: 2 }], 1, 27, 'chest', { owner: 'self' });
    const bot = {
      registry,
      food: 0,
      health: 63,
      game: { dimension: 'overworld' },
      entity: {
        id: 1,
        position: new Vec3(-483, 71, -208),
        attributes: { 'minecraft:generic.max_health': { value: 92.5 } },
      },
      inventory: { items: () => [{ name: 'egg', count: 4 }], slots: Array(46).fill(null) },
    } as any;
    const deps = { chests: book, resolve: () => null, blockAt: () => null, cellsOf: () => null } as unknown as PrecheckDeps;

    const eggNote = precheckStep(bot, { skill: 'eat', item: 'egg' } as any, deps);
    expect(eggNote?.rule).toBe('eat.notFood');
    expect(eggNote?.text).toContain('不是可进食物品');
    expect(eggNote?.text).toContain('(-486,71,-211)');

    const breadNote = precheckStep(bot, { skill: 'eat', item: 'bread' } as any, deps);
    expect(breadNote?.rule).toBe('eat.none');
    expect(breadNote?.text).toContain('63/93');
    expect(breadNote?.text).toContain('(-486,71,-211)');

    const opts = minecraftOptionsFromSnapshot({
      realTime: '2026-12-19T20:10:00+08:00',
      food: 0,
      inWater: false,
      oxygen: 20,
      invSynced: true,
      inventory: [{ name: 'egg', count: 4 }],
      equipment: [],
      entities: [],
    } as any, registry.foodsByName, {
      freeSlots: 2, task: null, travelling: false, restriction: null,
      nearbyFoodChests: ['(-486,71,-211)[约3格,本人] 金苹果(golden_apple)×2'],
    });
    const carriedFoodOpt = opts.options.find(o => o.id === 'core.carried-food');
    const prodFoodOpt = opts.options.find(o => o.id === 'core.food-production');
    expect(carriedFoodOpt?.evidence.join(' ')).toContain('(-486,71,-211)');
    expect(prodFoodOpt?.evidence.join(' ')).toContain('(-486,71,-211)');
  });
});

describe('272 P0-2: structured material-shortage goal protection without fragile keyword regexes', () => {
  const scope = { realm: 'test', account: 'acc', agent: 'cormy' };

  it('catches all reviewer-replayed shortage drop phrasings including bare 材料不足 and 缺两块橡木板，补齐后续建', () => {
    for (const reason of [
      '材料不够，回头材料齐了再盖',
      '原木不够，先去砍树再回来',
      '材料不足',
      '缺两块橡木板，补齐后续建',
      '缺料',
      'out of oak planks',
    ]) {
      expect(isTemporaryDeferralReason(reason), reason).toBe('shortage');
      expect(parseGoal({ drop: { slot: 1, expectedRevision: 1, reason } }))
        .toMatchObject({ code: 'MATERIAL_SHORTAGE_DROP' });
    }
    for (const reason of [
      '材料不足，委托人已明确取消',
      '缺两块橡木板，已明确放弃不再继续',
      '重复目标，合并到 #1',
    ]) {
      expect(isTemporaryDeferralReason(reason), reason).toBeNull();
      expect(parseGoal({ drop: { slot: 1, expectedRevision: 1, reason } })).toMatchObject({ kind: 'drop', slot: 1 });
    }
  });

  it('blocks drop via structured blockerKind across checkpoint restart even when drop reason has zero shortage keywords', () => {
    const table: GoalTable = { list: [] };
    const add = parseGoal({
      add: { text: '盖营地木屋', kind: 'build', plan: [{ do: '施工', judgment: '完工' }] },
    }, table);
    if ('error' in add) throw Error(add.error);
    applyGoal(table, add, { day: 1, realTime: '2026-12-19T20:00:00+08:00', at: 1000 });

    const blk = parseGoal({ block: { slot: 1, reason: '橡木板库存归零', kind: 'material_shortage' } }, table);
    if ('error' in blk) throw Error(blk.error);
    applyGoal(table, blk, { day: 1, realTime: '2026-12-19T20:01:00+08:00', at: 2000 });
    expect(table.list[0].blockerKind).toBe('material_shortage');

    // Checkpoint round-trip preserves structured blockerKind.
    const reloaded: GoalTable = { list: restoreGoalCheckpoint(createGoalCheckpoint(scope, table.list), scope) };
    expect(reloaded.list[0].blockerKind).toBe('material_shortage');

    // Dropping with a generic non-keyword reason is STILL rejected structurally!
    const denied = parseGoal({ drop: { slot: 1, expectedRevision: 1, reason: '先腾个槽位换别的事做' } }, reloaded);
    expect(denied).toMatchObject({ code: 'MATERIAL_SHORTAGE_DROP' });

    // Explicit permanent cancellation still passes.
    const allowed = parseGoal({ drop: { slot: 1, expectedRevision: 1, reason: '已明确永久取消该工程' } }, reloaded);
    expect(allowed).toMatchObject({ kind: 'drop', slot: 1 });
  });

  it('protects a build goal with live unmet material deficit in world boundary regardless of drop wording', async () => {
    const h = methodHarness('1.21.1');
    try {
      const w = h.world as any;
      installWorldIdentity(h.bot as never);
      (h.bot._client as any).emit('login', { worldName: 'minecraft:overworld' });
      w.goalLoadedRealm = w.realmKey();
      w.bridge.invSynced = true;
      h.bot.inventory.items = (() => [{ name: 'oak_planks', count: 2 }]) as never;
      Object.assign(w, {
        recentMaterialStock: () => [{ source: 'chest:(1,64,1)', item: 'oak_planks', count: 4, checkedAt: Date.now() }],
      });
      const mcGoal = w.tools().find((t: any) => t.name === 'mc_goal');
      await mcGoal.handler({
        add: {
          text: '营地储物棚',
          kind: 'build',
          plan: [
            { do: '备齐橡木板', verify: { source: 'inventory', item: 'oak_planks', count: '>=8' } },
            { do: '盖棚子', judgment: '完工' },
          ],
        },
      }, {} as never);

      // Zero shortage keywords in reason, yet live material deficit protects slot #1 structurally!
      const rejected = await mcGoal.handler({
        drop: { slot: 1, expectedRevision: 1, reason: '先换别的方向试试' },
      }, {} as never);
      expect(rejected.failed).toBe(true);
      expect(rejected.feedback).toEqual({ outcomeKind: 'fail_precondition', code: 'MATERIAL_SHORTAGE_DROP' });
      expect(rejected.text).toContain('结构化材料缺口');
      expect(rejected.text).toContain('oak_planks');
      expect(w.goalTable().list).toHaveLength(1);
    } finally {
      h.close();
    }
  });
});

describe('272 P0-3: semantic action deduplication prevents duplicate queuing and mc_stop cascades', () => {
  it('actionSemanticKey collapses trailing read-only observe/look/probe tweaks while preserving distinct physical actions', () => {
    const task68 = [
      { skill: 'goto', at: [-483, 71, -209], exact: true },
      { skill: 'use', at: [-483, 70, -209] },
      { skill: 'observe', mode: 'voxels', bounds: [-3, -1, -3, 3, 3, 3], format: 'dense' },
    ] as any;
    const task69 = [
      { skill: 'goto', at: [-483, 71, -209], exact: true },
      { skill: 'use', at: [-483, 70, -209] },
      { skill: 'observe', mode: 'voxels', bounds: [-4, -1, -4, 4, 3, 4], format: 'dense' },
    ] as any;
    const diffAction = [
      { skill: 'goto', at: [-483, 71, -209], exact: true },
      { skill: 'use', at: [-484, 70, -209] },
      { skill: 'observe', mode: 'voxels', bounds: [-3, -1, -3, 3, 3, 3], format: 'dense' },
    ] as any;
    const pureObserve = [{ skill: 'observe', mode: 'voxels', bounds: [-4, -1, -4, 4, 3, 4] }] as any;
    const dryRunGoto = [{ skill: 'goto', at: [-483, 71, -209], dryRun: true }] as any;

    expect(actionSemanticKey(task68)).not.toBeNull();
    expect(actionSemanticKey(task68)).toBe(actionSemanticKey(task69));
    expect(actionSemanticKey(task68)).not.toBe(actionSemanticKey(diffAction));
    expect(actionSemanticKey(pureObserve)).toBeNull();
    expect(actionSemanticKey(dryRunGoto)).toBeNull();
  });

  it('Executor rejects duplicate #69 when only trailing observe bounds changed while #68 is running', () => {
    const bot = Object.assign(new EventEmitter(), {
      entity: { id: 1, position: new Vec3(-482, 71, -207), yaw: 0, pitch: 0, onGround: true },
      entities: {},
      registry,
      game: { dimension: 'overworld' },
      inventory: { items: () => [], slots: Array(46).fill(null) },
      world: { raycast: () => null },
      blockAt: () => ({ name: 'stone', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] }),
      pathfinder: { setGoal() {}, stop() {} },
      setControlState() {},
      clearControlStates() {},
    }) as any;
    let seq = 67;
    const exec = new Executor({
      getBot: () => bot,
      nextId: () => ++seq,
      report: vi.fn(),
      log: { debug() {}, info() {}, warn() {}, error() {} },
      precheck: () => false,
    } as any);
    // Hold queue externally so task #1 stays running/in-flight deterministically during replay.
    const hold = exec.pauseForExternal('test-replay');
    try {
      const task68 = [
        { skill: 'goto', at: [-483, 71, -209], exact: true },
        { skill: 'use', at: [-483, 70, -209] },
        { skill: 'observe', mode: 'voxels', bounds: [-3, -1, -3, 3, 3, 3], format: 'dense' },
      ] as any;
      const task69 = [
        { skill: 'goto', at: [-483, 71, -209], exact: true },
        { skill: 'use', at: [-483, 70, -209] },
        { skill: 'observe', mode: 'voxels', bounds: [-4, -1, -4, 4, 3, 4], format: 'dense' },
      ] as any;

      const first = exec.submitDetailed(task68, 'replace');
      expect(first.accepted).toBe(true);
      expect(exec.status().waiting).toHaveLength(1);

      const second = exec.submitDetailed(task69, 'replace');
      expect(second.accepted).toBe(false);
      expect(second.rejection?.rule).toBe('queue.pending');
      expect(second.rejection?.existingTask?.id).toBe(first.taskId);
      expect(second.receipt).toContain('相同的实际行动步骤');
      expect(exec.status().waiting).toHaveLength(1);

      // Simulate active task #68 directly and test semantic dedup against running task.
      const now = Date.now();
      (exec as any).task = {
        id: first.taskId,
        steps: task68,
        label: 'task68',
        stepIndex: 0,
        startedAt: now,
        stepStartedAt: now,
        count: 0,
        flag: { aborted: false, by: null, controller: new AbortController() },
      };
      (exec as any).queue = [];
      const third = exec.submitDetailed(task69, 'replace');
      expect(third.accepted).toBe(false);
      expect(third.rejection?.rule).toBe('queue.pending');
      expect(third.rejection?.existingTask).toEqual({ id: first.taskId, phase: 'running' });
      expect(third.receipt).toContain('勿用 mc_stop 叫停');
      expect(exec.status().waiting).toHaveLength(0);

      // Pure observe with different bounds is still accepted normally!
      const pureObs = exec.submitDetailed([{ skill: 'observe', mode: 'voxels', bounds: [-5, -1, -5, 5, 3, 5] }] as any, 'append');
      expect(pureObs.accepted).toBe(true);
    } finally {
      (exec as any).task = null;
      if (hold) exec.resumeAfterExternal(hold);
      exec.shutdown();
    }
  });
});
