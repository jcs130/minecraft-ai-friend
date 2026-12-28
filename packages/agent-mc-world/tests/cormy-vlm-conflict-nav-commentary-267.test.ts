import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import type { MinecraftGoal } from '../core/goal-board.ts';
import { goalMaterialRows } from '../core/goal-materials.ts';
import { projectReading } from '../core/project-reading.ts';
import { useBoat } from '../core/skills-interact.ts';
import { goals, gotoGoal, stallBlocked } from '../core/travel.ts';
import { assessShoreEmbarkation, classifyWaterCrossing, shouldBlockShoreEmbarkation } from '../core/water-voyage.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

const rigs: ReturnType<typeof methodHarness>[] = [];
afterEach(() => {
  for (const h of rigs.splice(0)) h.close();
  vi.useRealTimers();
});

describe('267 closure regressions: VLM sight cue, retrofit blueprint conflicts, water/stall nav & commentary snapshots', () => {
  it('diagnoses retrofit protected foreign conflicts and door orientation conflicts instead of deadlocking on retry-from-side', () => {
    const goal = { slot: 1, revision: 7, blueprint: 'starter-house-v1-facilities', status: 'blocked', recheckHold: true } as MinecraftGoal;
    const site = { anchor: [-695, 67, 457], startedAt: null, protectExisting: true, matchedCells: 6, totalCells: 10 };
    const rows = goalMaterialRows(
      [{ item: 'torch', required: 3, slots: [1] }, { item: 'oak_door', required: 1, slots: [1] }],
      [{ name: 'torch', count: 16 }, { name: 'oak_door', count: 2 }],
      [],
    );
    const read = projectReading(goal, site, rows, new Set(), 7, undefined, {
      matched: 6,
      total: 10,
      conflicts: 5,
      orientationConflicts: 2,
      foreignConflicts: 3,
      allRemainingConflicted: true,
      conflictSample: '[-695,67,457]oak_door(朝向/形态不符)、[-694,70,458]jungle_planks→torch',
    })!;
    expect(read.next).toContain('mc_blueprint patch');
    expect(read.next).toContain('minecraft:structure_void');
    expect(read.next).toContain('同材质朝向/形态不符');
    expect(read.next).toContain('jungle_planks→torch');
    expect(read.next).not.toContain('回工地从安全外沿换侧站位复测可见放置面');
    expect(read.other).toContain('mc_blueprint {"inspect":{"key":"starter-house-v1-facilities"}}');

    // Live world survey on a coupled door + retrofit torch blueprint still surfaces conflict breakdown in localProjectReading & projectDecisionLine.
    const h = methodHarness('1.21.11');
    rigs.push(h);
    const w = h.world as any;
    const bot = h.bot as any;
    const detach = installWorldIdentity(bot);
    try {
      w.bridge.retune = () => {};
      bot._client.emit('respawn', { worldName: 'minecraft:test' });
      w.goalTable();
      const plan = acceptBlueprint({
        size_xyz: [2, 2, 1],
        axis_order: 'YZX',
        site_mode: 'retrofit',
        palette: [
          'minecraft:structure_void',
          'minecraft:oak_door[facing=south,half=lower,hinge=left,open=false,powered=false]',
          'minecraft:oak_door[facing=south,half=upper,hinge=left,open=false,powered=false]',
          'minecraft:torch',
        ],
        layers: [
          [[1, 0]],
          [[2, 3]],
        ],
      });
      if (!plan.ok) throw new Error(JSON.stringify(plan));
      w.blueprints.save({ key: 'retrofit-door-test', name: 'retrofit-door-test' }, plan);
      w.blueprints.bind('retrofit-door-test', [2, 64, 2], Date.now() - 1000);
      w.blueprints.binding('retrofit-door-test').protectExisting = true;
      h.set(2, 64, 2, 'oak_door', { facing: 'east', half: 'lower', hinge: 'left', open: 'false', powered: 'false' });
      h.set(2, 65, 2, 'oak_door', { facing: 'east', half: 'upper', hinge: 'left', open: 'false', powered: 'false' });
      h.set(3, 65, 2, 'jungle_planks');
      w.setGoal({ add: { text: 'retrofit door test', blueprint: 'retrofit-door-test', plan: [{ do: 'finish', judgment: '0 conflicts' }] } });
      bot.inventory.items = () => [{ name: 'oak_door', count: 1 }, { name: 'torch', count: 4 }];
      const survey = w.billSurvey('retrofit-door-test', 'refresh');
      expect(survey).toBeTruthy();
      expect(survey.counts.conflicts).toBe(3);
      expect(survey.counts.orientationConflicts).toBe(2);
      expect(survey.counts.foreignConflicts).toBe(1);
      expect(survey.counts.allRemainingConflicted).toBe(true);
      expect(survey.counts.conflictSample).toContain('oak_door(朝向/形态不符)');
      expect(survey.counts.conflictSample).toContain('jungle_planks→torch');
      const decision = w.projectDecisionLine();
      expect(decision).toContain('mc_blueprint patch');
      expect(decision).toContain('同材质朝向/形态不符');
      const constructionPart = w.requestFacts().parts.find((p: any) => p.key === 'construction')?.text ?? '';
      expect(constructionPart).toContain('jungle_planks→torch');
      expect(constructionPart).toContain('mc_blueprint patch');
    } finally {
      detach();
    }
  });

  it('scans full river width when starting inland and hints dry-land boat target & nearby empty boats', async () => {
    const h = methodHarness('1.21.11');
    rigs.push(h);
    // Start 10 blocks inland (x = 0.5), river spans x = 10..34 (25 blocks wide), dry opposite bank at x = 35..44
    for (let x = -2; x <= 44; x++) {
      for (let z = -3; z <= 3; z++) {
        if (x >= 10 && x <= 34) {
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
    h.bot.entity.position = new Vec3(0.5, 64, 0.5);
    h.bot.entity.onGround = true;
    h.bot.inventory.items = (() => [{ name: 'oak_boat', count: 1 }]) as never;

    const crossing = classifyWaterCrossing(h.bot as unknown as Bot, { x: 42, y: 64, z: 0 });
    expect(crossing.oppositeBank).not.toBeNull();
    expect(crossing.openEnded).toBe(false);
    expect(crossing.waterBlocks).toBeLessThanOrEqual(36);

    const embark = assessShoreEmbarkation(h.bot as unknown as Bot, { x: 42, y: 64, z: 0 });
    expect(shouldBlockShoreEmbarkation(embark)).toBe(false);

    // When open ocean AND both carried boat and nearby floating empty boat exist, mention the nearby empty boat
    for (let x = 2; x <= 44; x++) {
      for (let z = -3; z <= 3; z++) {
        h.set(x, 61, z, 'water');
        h.set(x, 62, z, 'water');
        h.set(x, 63, z, 'water');
      }
    }
    h.bot.entities[777] = {
      id: 777, name: 'jungle_boat', type: 'object', isValid: true,
      position: new Vec3(4.5, 63, 0.5), passengers: [],
    } as never;
    const withBoth = assessShoreEmbarkation(h.bot as unknown as Bot, { x: 45, y: 64, z: 0 });
    expect(withBoth.action).toBe('use_carried_boat');
    if (withBoth.action === 'use_carried_boat') {
      expect(withBoth.message).toContain('jungle_boat#777');
    }

    // Explicit dry grass block target for useBoat explains land vs water and recommends omitting `at`
    h.set(1, 63, 0, 'grass_block');
    h.set(1, 64, 0, 'air');
    h.bot.entity.position = new Vec3(0.5, 64, 0.5);
    h.bot.lookAt = async () => {};
    h.bot.activateItem = async () => {};
    (h.bot as any).waitForTicks = async () => {};
    await expect(useBoat(h.bot as unknown as Bot, { x: 1, y: 63, z: 0 }, 'oak_boat', '橡木船')).rejects.toThrow(/陆地草方块而非水面[\s\S]*省略 at/);
  });

  it('fails fast on empty partial path updates and reports exact target cell obstruction on planning stalls', async () => {
    vi.useFakeTimers();
    const h = methodHarness('1.21.11');
    rigs.push(h);
    h.set(2, 64, 0, 'jungle_planks');
    h.set(2, 65, 0, 'air');
    h.set(2, 66, 0, 'air');

    // Direct stallBlocked geometry diagnostics: solid feet block with clear top suggests y+1
    const solidErr = stallBlocked(h.bot as unknown as Bot, {
      best: 2, now: 2, at: { x: 0, y: 64, z: 0 }, metric: '直线', ms: 1200,
      gate: 'idle', wedged: false, activity: 'planning', leg: { x: 2, y: 64, z: 0 },
    });
    expect(solidErr.code).toBe('pathfinder-planning-stalled');
    expect(solidErr.message).toContain('本身是实心丛林木板无法站入');
    expect(solidErr.message).toContain('(2, 65, 0)');

    // Low-headroom ceiling diagnostic
    h.set(3, 64, 0, 'air');
    h.set(3, 65, 0, 'cobblestone');
    const headErr = stallBlocked(h.bot as unknown as Bot, {
      best: 2, now: 2, at: { x: 0, y: 64, z: 0 }, metric: '直线', ms: 1200,
      gate: 'idle', wedged: false, activity: 'planning', leg: { x: 3, y: 64, z: 0 },
    });
    expect(headErr.message).toContain('被圆石挡住，净空不足 2 格');

    // Empty partial path fails fast (~1.2s) instead of waiting 3s
    let resolveGoto!: () => void;
    const goal = new goals.GoalNear(2, 64, 0, 1);
    Object.assign(h.bot.pathfinder, {
      isMoving: () => false,
      isMining: () => false,
      isBuilding: () => false,
      goto: async (next: unknown) => {
        h.bot.pathfinder.goal = next as never;
        h.bot.emit('path_update', { status: 'partial', path: [] });
        await new Promise<void>(done => { resolveGoto = done; });
      },
      setGoal: (next: unknown) => {
        h.bot.pathfinder.goal = next as never;
        if (next === null) resolveGoto?.();
      },
    });
    const start = Date.now();
    const work = gotoGoal(h.bot as unknown as Bot, goal, { aborted: () => false } as never)
      .then(() => null, err => ({ err, elapsed: Date.now() - start }));
    await vi.advanceTimersByTimeAsync(2_000);
    const out = await work;
    expect(out?.err?.code).toBe('pathfinder-planning-stalled');
    expect(out?.elapsed).toBeLessThan(2_000);
    expect(out?.err?.message).toContain('本身是实心丛林木板无法站入');
  });

  it('surfaces rate-limited live visualSight cues in requestFacts and emits fresh post-task commentary snapshots', async () => {
    const h = methodHarness('1.21.11');
    rigs.push(h);
    const w = h.world as any;
    const bot = h.bot as any;
    const detach = installWorldIdentity(bot);
    try {
      w.bridge.viewerUrl = 'http://127.0.0.1:7793';
      w.bridge.viewerKind = 'modern';
      h.host.reviewMinecraftScene = vi.fn(async () => 'ok');
      bot._client.emit('respawn', { worldName: 'minecraft:test' });

      // Immediately after connect (<45s): no visualSight nudge yet
      w.connectedAtMs = Date.now() - 10_000;
      expect(w.requestFacts().parts.find((p: any) => p.key === 'visualSight')).toBeUndefined();

      // After 60s with no capture: emits initial visualSight cue
      w.connectedAtMs = Date.now() - 60_000;
      const firstCue = w.requestFacts().parts.find((p: any) => p.key === 'visualSight')?.text ?? '';
      expect(firstCue).toContain('mc_review_view');

      // A recent capture in another world of the same type cannot suppress this world's cue.
      w.lastVisualCapture = {
        at: Date.now() - 5_000,
        pos: { x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z },
        dimension: 'minecraft:overworld',
        scope: w.realmKey(),
      };
      expect(w.requestFacts().parts.find((p: any) => p.key === 'visualSight')?.text).toContain('mc_review_view');
      w.lastVisualCapture.dimension = 'minecraft:test';
      expect(w.requestFacts().parts.find((p: any) => p.key === 'visualSight')).toBeUndefined();

      // After 7 minutes: reminds again
      w.lastVisualCapture.at = Date.now() - 7 * 60_000;
      const agedCue = w.requestFacts().parts.find((p: any) => p.key === 'visualSight')?.text ?? '';
      expect(agedCue).toContain('mc_review_view');

      // Post-task commentary snapshot emits AFTER minecraft.task with deliver:false and full scene text
      const emitted: Array<{ type: string; text: string; deliver?: boolean }> = [];
      const origEmit = w.emit.bind(w);
      w.emit = (type: string, text: string, urgent: boolean, opts?: any, senderKey?: string) => {
        emitted.push({ type, text, deliver: opts?.deliver });
        return origEmit(type, text, urgent, opts, senderKey);
      };
      w.lastCommentarySnapshotAt = 0;
      w.onTaskReport({
        kind: 'done',
        taskId: 99,
        text: '去坐标 (10,64,10): 到了',
        lastSkill: 'goto',
        steps: [{ skill: 'goto', outcome: 'ok', detail: '到了' }],
      });
      await Promise.resolve();
      const taskIdx = emitted.findIndex(e => e.type === 'minecraft.task');
      const snapIdx = emitted.findIndex(e => e.type === 'minecraft.commentary.snapshot');
      expect(taskIdx).toBeGreaterThanOrEqual(0);
      expect(snapIdx).toBeGreaterThan(taskIdx);
      expect(emitted[snapIdx]!.deliver).toBe(false);
      expect(emitted[snapIdx]!.text).toContain('[Minecraft]');
    } finally {
      detach();
    }
  });
});
