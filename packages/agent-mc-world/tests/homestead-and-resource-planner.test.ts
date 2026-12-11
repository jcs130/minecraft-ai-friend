import { describe, expect, it } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildResourceDependencyPlan,
  formatResourceDependencyPlan,
} from '../core/resource-planner.ts';
import {
  inferCampChestRouting,
  isTorchSpawnableFloor,
  orderNearestCells,
  pickSpacedTorchSpots,
  type HomesteadPulse,
} from '../core/homestead-pulse.ts';
import { listWorkRoutines, prepareWorkRoutine, readWorkRoutine } from '../core/work-routines.ts';
import { preflightMethodCode } from '../core/method-preflight.ts';
import { METHOD_LIMITS } from '../core/method-runner.ts';
import { BLUEPRINT_DOC, parseBlueprintArgs } from '../core/blueprint-submission.ts';
import { drawActivityInspiration } from '../core/activity-gacha.ts';

it('AltoClef-style resource dependency planner resolves multi-tier survival chains with exact chest routing & charcoal fallback', () => {
  const plan = buildResourceDependencyPlan({
    label: '营地照明与装修补给',
    targets: [
      { item: 'lantern', count: 4 },
      { item: 'stone_bricks', count: 16 },
    ],
    carried: {
      stick: 4,
    },
    chests: [
      { at: [10, 64, 10], items: { cobblestone: 32, charcoal: 8, raw_iron: 4 } },
      { at: [80, 64, 80], items: { cobblestone: 64, iron_ingot: 10 } },
    ],
    origin: [8, 64, 8],
  });

  // Should pick nearest chest [10,64,10] first and fallback to charcoal since coal=0
  assert.equal(plan.recommendedFuel, 'charcoal');
  assert.equal(plan.gather.length, 0);
  assert.equal(plan.readyToExecuteLocal, true);
  assert.ok(plan.withdrawals.some((w) => w.chest[0] === 10 && w.item === 'cobblestone' && w.count === 16));
  assert.ok(plan.withdrawals.some((w) => w.chest[0] === 10 && w.item === 'charcoal'));
  // Smelt cobblestone -> stone and raw_iron -> iron_ingot
  assert.ok(plan.smelt.some((s) => s.input === 'cobblestone' && s.output === 'stone' && s.count === 16));
  // Craft order: intermediate before final (iron_nugget / torch before lantern)
  const nuggetIdx = plan.craft.findIndex((c) => c.output === 'iron_nugget');
  const lanternIdx = plan.craft.findIndex((c) => c.output === 'lantern');
  assert.ok(nuggetIdx >= 0 && lanternIdx > nuggetIdx, 'iron_nugget must be crafted before lantern');
  // Protected items include final targets + intermediates + fuel
  assert.ok(plan.protectedItems.includes('lantern'));
  assert.ok(plan.protectedItems.includes('stone_bricks'));
  assert.ok(plan.protectedItems.includes('charcoal'));

  const text = formatResourceDependencyPlan(plan, { dimension: 'overworld', furnaceAt: [12, 64, 10] });
  assert.match(text, /精确箱库直取/);
  assert.match(text, /"id":"supply_chain"/);
  assert.match(text, /"furnace":\[12,64,10\]/);
});

it('mc_blueprint prep op parses arbitrary survival targets and rejects invalid inputs', () => {
  const ok = parseBlueprintArgs({
    prep: {
      label: '补给面包和灯笼',
      targets: [{ item: 'minecraft:bread', count: 16 }, { item: 'lantern', count: 8 }],
    },
  });
  assert.ok(!('error' in ok));
  assert.equal(ok.kind, 'prep');
  if (ok.kind === 'prep') {
    assert.equal(ok.targets?.length, 2);
    assert.equal(ok.targets?.[0]?.item, 'bread');
    assert.equal(ok.label, '补给面包和灯笼');
  }

  const both = parseBlueprintArgs({ prep: { key: 'a', targets: [{ item: 'torch', count: 4 }] } });
  assert.ok('error' in both);

  const empty = parseBlueprintArgs({ prep: {} });
  assert.ok('error' in empty);
  assert.ok(BLUEPRINT_DOC.length < 1500, `BLUEPRINT_DOC must stay compact, got ${BLUEPRINT_DOC.length}`);
});

it('TouhouLittleMaid TaskTorch floor filter & greedy spacing prioritize zero-light spots', () => {
  assert.equal(isTorchSpawnableFloor('stone', 'block'), true);
  assert.equal(isTorchSpawnableFloor('grass_block', 'block'), true);
  assert.equal(isTorchSpawnableFloor('oak_planks', 'block'), true);
  assert.equal(isTorchSpawnableFloor('oak_leaves', 'block'), false);
  assert.equal(isTorchSpawnableFloor('farmland', 'block'), false);
  assert.equal(isTorchSpawnableFloor('oak_slab', 'block'), false);
  assert.equal(isTorchSpawnableFloor('chest', 'block'), false);
  assert.equal(isTorchSpawnableFloor('water', 'empty'), false);

  const spots = pickSpacedTorchSpots(
    [
      { floor: [2, 63, 0], air: [2, 64, 0], light: 2 },
      { floor: [4, 63, 0], air: [4, 64, 0], light: 0 },
      { floor: [5, 63, 1], air: [5, 64, 1], light: 0 }, // too close (<6) to [4,64,0]
      { floor: [12, 63, 0], air: [12, 64, 0], light: 0 },
      { floor: [-8, 63, 0], air: [-8, 64, 0], light: 3 },
    ],
    [0, 64, 0],
    6,
    4,
  );
  assert.equal(spots[0]?.air[0], 4, 'light=0 spot must come before closer light=2 spot');
  assert.equal(spots[1]?.air[0], 12, 'second light=0 spot spaced >= 6');
  assert.ok(!spots.some((s) => s.air[0] === 5), 'clumped spot < 6 blocks away must be skipped');
  assert.ok(spots.some((s) => s.air[0] === -8), 'well-spaced light=3 spot retained');
});

it('Baritone-style nearest-neighbor farm sweep & chest affinity routing work deterministically', () => {
  const ordered = orderNearestCells(
    [
      { at: [10, 64, 0] as [number, number, number], id: 'far' },
      { at: [2, 64, 0] as [number, number, number], id: 'near' },
      { at: [4, 64, 0] as [number, number, number], id: 'mid' },
    ],
    [0, 64, 0],
  );
  assert.deepEqual(ordered.map((x) => x.id), ['near', 'mid', 'far']);

  const routing = inferCampChestRouting([
    { at: [0, 64, 0], items: { cobblestone: 128, oak_planks: 64 } },
    { at: [2, 64, 0], items: { bread: 32, cooked_beef: 16, torch: 24 } },
  ]);
  assert.equal(routing.length, 2);
  assert.equal(routing[0]?.categories[0], 'material');
  assert.ok(routing[0]?.items.includes('cobblestone'));
  assert.equal(routing[1]?.categories[0], 'consumable');
  assert.ok(routing[1]?.items.includes('bread'));
});

it('all 5 homestead routines validate schemas, pass preflight, compile cleanly, and fit source budget', () => {
  const list = listWorkRoutines('homestead');
  const ids = list.map((r) => r.id).sort();
  assert.deepEqual(ids, [
    'camp_animal_care',
    'camp_farm_tend',
    'camp_storage_tidy',
    'camp_torch_patrol',
    'supply_chain',
  ]);

  const sampleParams: Record<string, Record<string, unknown>> = {
    camp_torch_patrol: { dimension: 'overworld', radius: 12, lightThreshold: 3, maxTorches: 6 },
    camp_farm_tend: { dimension: 'overworld', radius: 10, maxActions: 10, plantEmptyFarmland: true },
    camp_animal_care: { dimension: 'overworld', radius: 14, maxPairs: 3, capPerSpecies: 10 },
    camp_storage_tidy: {
      dimension: 'overworld',
      chests: [{ at: [0, 64, 0], categories: ['material'], items: ['cobblestone'] }],
      organizeAfter: true,
    },
    supply_chain: {
      dimension: 'overworld',
      withdrawals: [{ chest: [0, 64, 0], item: 'cobblestone', count: 16 }],
      smelts: [{ input: 'cobblestone', count: 16, fuel: 'coal' }],
      crafts: [{ item: 'stone_bricks', count: 16 }],
    },
  };

  for (const id of ids) {
    const routine = readWorkRoutine(id);
    assert.ok(routine.code.length < METHOD_LIMITS.sourceChars, `${id} code exceeds sourceChars limit`);
    preflightMethodCode(routine.code, { waitForTicks: true, gameLibrary: true });
    // Syntax check inside async wrapper identical to method-worker.mjs
    new Function(`return (async () => {\n${routine.code}\n})`);
    const prepared = prepareWorkRoutine(id, sampleParams[id]);
    assert.equal(prepared.routine?.id, id);
  }
});

it('activity gacha surfaces live homestead cards when camp pulse reports mature crops or dark spots', () => {
  const pulse: HomesteadPulse = {
    center: [-680, 72, 410],
    radius: 12,
    darkHotspots: [{ floor: [-682, 71, 412], air: [-682, 72, 412], light: 0 }],
    zeroLightCount: 1,
    matureCrops: [
      { at: [-675, 72, 415], crop: 'wheat' },
      { at: [-676, 72, 415], crop: 'wheat' },
    ],
    emptyFarmland: [],
    breedablePairs: [{ species: 'cow', adults: 4, feedItem: 'wheat', carriedFeed: 6 }],
    bagFreeSlots: 4,
    carriedTorchCount: 12,
    summaryLine: 'test',
  };

  const seenIds = new Set<string>();
  for (let i = 0; i < 30; i++) {
    const res = drawActivityInspiration(
      {
        dimension: 'overworld',
        homesteadPulse: pulse,
        chestRouting: [{ at: [-678, 60, 434], categories: ['material'], items: ['cobblestone'] }],
      },
      [],
      () => (i % 10) / 10,
    );
    for (const c of res.cards) seenIds.add(c.id);
  }
  assert.ok(
    seenIds.has('camp:farm_tend') || seenIds.has('camp:torch_patrol') || seenIds.has('camp:animal_care') || seenIds.has('camp:storage_garden'),
    `expected live homestead cards in gacha pool, saw: ${[...seenIds].join(', ')}`,
  );

  // Verify ENV_PROMPT.md stayed within tight char budget
  const envPrompt = fs.readFileSync(
    'D:\\workspace\\ai主播\\cortico-world-qiandengji\\integrations\\mc-task-agent\\src\\ENV_PROMPT.md',
    'utf8',
  );
  assert.ok(envPrompt.length <= 8200, `ENV_PROMPT.md should stay compact (<=8200), got ${envPrompt.length}`);
});
