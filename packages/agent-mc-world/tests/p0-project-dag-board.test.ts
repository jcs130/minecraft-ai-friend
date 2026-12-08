import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { selectBlueprintCatalog } from '../core/blueprint-catalog.ts';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { applyGoal, parseGoal, type GoalTable } from '../core/goal-board.ts';
import { GoalCheckpointBook } from '../core/goal-checkpoint.ts';
import { coordinateGoalPlan, isStepReady, parseGoalPlan, recordGoalJudgment, type GoalProbeContext } from '../core/goal-plan.ts';
import { MinecraftWorld } from '../core/world.ts';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';

const dirs: string[] = [];
const directory = () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-p0-goal-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const emptyProbeCtx = (inventory: Record<string, number> = {}): GoalProbeContext => ({
  observedAt: 1_700_000_000_000,
  connectionGeneration: 1,
  realm: 'test-realm',
  dimension: 'minecraft:overworld',
  world: {
    cell: () => null,
    inventory: () => new Map(Object.entries(inventory)),
    site: () => null,
    mark: () => null,
  },
  position: () => [0, 64, 0],
  status: () => ({ health: 20, food: 20, oxygen: 20, burning: false }),
  entities: () => [],
  items: () => [],
});

it('rejects cycles and executes ready parallel DAG steps out of linear order', () => {
  const cyclic = parseGoalPlan([
    { id: 'a', dependsOn: ['b'], do: 'Step A', judgment: 'ok' },
    { id: 'b', dependsOn: ['a'], do: 'Step B', judgment: 'ok' },
  ]);
  expect(cyclic).toHaveProperty('error');
  expect((cyclic as { error: string }).error).toMatch(/循环依赖/);

  const dag = parseGoalPlan([
    { id: 'wood', do: 'Get wood', verify: { source: 'inventory', item: 'oak_log', count: '>=4' } },
    { id: 'stone', do: 'Get stone', verify: { source: 'inventory', item: 'cobblestone', count: '>=4' } },
    { id: 'build', dependsOn: ['wood', 'stone'], do: 'Assemble house', judgment: 'Built and checked' },
  ]);
  expect('error' in dag).toBe(false);
  if ('error' in dag) return;

  expect(isStepReady(dag, 0)).toBe(true);
  expect(isStepReady(dag, 1)).toBe(true);
  expect(isStepReady(dag, 2)).toBe(false);

  // Even if step 1 completes before step 0, DAG readiness updates accurately
  coordinateGoalPlan(dag, emptyProbeCtx({ cobblestone: 4 }));
  expect(dag.steps[1]!.state).toBe('verified');
  expect(isStepReady(dag, 2)).toBe(false);

  // Cannot judge final step while 'wood' is pending
  const premature = recordGoalJudgment(dag, 3, 'Tried early', 1_700_000_000_100);
  expect(premature.ok).toBe(false);

  coordinateGoalPlan(dag, emptyProbeCtx({ oak_log: 4, cobblestone: 4 }));
  expect(isStepReady(dag, 2)).toBe(true);
  const doneJudge = recordGoalJudgment(dag, 3, 'All joined cleanly', 1_700_000_000_200);
  expect(doneJudge.ok).toBe(true);
});

it('supports block, pause, resume, anchorSign and persists DAG + board state across GoalCheckpointBook', () => {
  const dir = directory();
  const table: GoalTable = { list: [] };
  const stamp = { day: 12, realTime: '2026-12-08T10:00:00.000Z', at: 1_700_000_000_000 };
  const opAdd = parseGoal({
    add: {
      text: 'Build river bridge',
      projectId: 'proj-bridge',
      siteId: 'site-east',
      structureId: 'bridge-1',
      plan: [
        { id: 'prep', do: 'Clear banks', judgment: 'Cleared' },
        { id: 'span', dependsOn: ['prep'], do: 'Lay slabs', judgment: 'Laid' },
      ],
    },
  }, table);
  expect('error' in opAdd).toBe(false);
  if ('error' in opAdd) return;
  applyGoal(table, opAdd, stamp);

  const opAnchor = parseGoal({ anchorSign: { slot: 1, pos: [12, 65, -4], dimension: 'minecraft:overworld', text: 'Bridge Project' } }, table);
  if ('error' in opAnchor) throw new Error(opAnchor.error);
  applyGoal(table, opAnchor, { ...stamp, at: stamp.at + 100 });

  const opBlock = parseGoal({ block: { slot: 1, reason: 'Missing dark oak slabs', step: 2 } }, table);
  if ('error' in opBlock) throw new Error(opBlock.error);
  applyGoal(table, opBlock, { ...stamp, at: stamp.at + 200 });
  expect(table.list[0]!.status).toBe('blocked');
  expect(table.list[0]!.plan.steps[1]!.blocker?.reason).toBe('Missing dark oak slabs');

  const queryBlocked = applyGoal(table, parseGoal({}, table) as never, { ...stamp, at: stamp.at + 300 });
  expect(queryBlocked).toContain('[阻塞:Missing dark oak slabs]');
  expect(queryBlocked).toContain('告示牌锚点: (12,65,-4)');

  const scope = { realm: 'r1', account: 'offline:cormy', agent: 'cormy' };
  const checkpoints = new GoalCheckpointBook(dir);
  checkpoints.save(scope, table.list);
  const restored = checkpoints.load(scope);
  expect(restored[0]!.projectId).toBe('proj-bridge');
  expect(restored[0]!.status).toBe('blocked');
  expect(restored[0]!.signAnchor?.text).toBe('Bridge Project');
  expect(restored[0]!.plan.steps[1]!.dependsOn).toEqual(['prep']);
  expect(restored[0]!.plan.steps[1]!.blocker?.reason).toBe('Missing dark oak slabs');

  const resumedTable: GoalTable = { list: restored };
  const opResume = parseGoal({ resume: 1 }, resumedTable);
  if ('error' in opResume) throw new Error(opResume.error);
  applyGoal(resumedTable, opResume, { ...stamp, at: stamp.at + 500 });
  expect(resumedTable.list[0]!.status).toBe('active');
  expect(resumedTable.list[0]!.plan.steps[1]!.blocker).toBeUndefined();
});

it('scopes syncBlueprintResources to active non-paused goals or latest started site', () => {
  const dir = directory();
  const world = new MinecraftWorld({
    cfg: {
      ...MINECRAFT_DEFAULTS,
      host: 'sandbox.invalid',
      username: 'Cormy',
      version: '1.21.1',
    },
    dataDir: dir,
    botName: 'Cormy',
  });
  const w = world as unknown as {
    blueprints: {
      save: (label: { key: string; name: string }, accepted: { blueprint: unknown; plan: unknown; metrics: unknown }) => void;
      bind: (key: string, at: [number, number, number], atMs?: number) => void;
    };
    blueprintResources: { reserve(): Record<string, number> };
    setGoal: (args: Record<string, unknown>) => string;
    syncBlueprintResources: () => void;
  };
  w.setGoal({});
  const cabin = acceptBlueprint(selectBlueprintCatalog('cozy-cabin')!.plan);
  const bridge = acceptBlueprint(selectBlueprintCatalog('stone-bridge')!.plan);
  w.blueprints.save({ key: 'hut-a', name: 'Hut A' }, { blueprint: cabin.blueprint!, plan: cabin.plan!, metrics: cabin.metrics! });
  w.blueprints.save({ key: 'bridge-b', name: 'Bridge B' }, { blueprint: bridge.blueprint!, plan: bridge.plan!, metrics: bridge.metrics! });
  w.blueprints.bind('hut-a', [0, 64, 0], 1000);
  w.blueprints.bind('bridge-b', [40, 64, 40], 2000);

  // With both started and 0 goals, only latest started site (bridge-b) is reserved
  w.syncBlueprintResources();
  const latestOnlyReserve = w.blueprintResources.reserve();
  expect(latestOnlyReserve.stone_bricks ?? 0).toBeGreaterThan(0);
  expect(latestOnlyReserve.spruce_planks ?? latestOnlyReserve.oak_planks).toBeUndefined();

  // Pin active goal to hut-a -> reserves hut-a materials instead of bridge-b
  w.setGoal({ add: { text: 'Finish Hut A', blueprint: 'hut-a', plan: [{ do: 'Build hut-a', judgment: 'Built' }] } });
  const pinnedReserve = w.blueprintResources.reserve();
  expect(Object.keys(pinnedReserve).length).toBeGreaterThan(0);
  expect(pinnedReserve.stone_bricks).toBeUndefined();

  // Pausing hut-a goal excludes hut-a and drops its reserve
  w.setGoal({ pause: 1 });
  expect(w.blueprintResources.reserve()).not.toEqual(pinnedReserve);
});
