/**
 * 基地长程自主与日常「烟火气」内置工作脚本（借鉴车万女仆 TaskTorch / TaskNormalFarm / TaskFeedAnimal / 仓管归类、
 * Baritone FarmProcess 与 AltoClef TaskCatalogue / SmeltInFurnaceTask）。
 *
 * 所有动作均通过现有 mc.do 身体执行器串行派发，完整继承战斗中断、低血保护、权限检查、防误拆与背包确认机制，
 * 零新增顶层工具、零常驻提示词膨胀。
 */
import type { RoutineCategory } from './movement-routines.ts';
import { FEED_ITEMS } from './animal-state.ts';

const cell = {
  type: 'array',
  items: { type: 'integer', minimum: -30_000_000, maximum: 30_000_000 },
  minItems: 3,
  maxItems: 3,
};

const shared = {
  dimension: { type: 'string', minLength: 1, maxLength: 96, pattern: '^[a-z0-9_:./-]+$' },
  minHealth: { type: 'number', minimum: 0, maximum: 1000, description: 'Stop below this observed health; default 6.' },
};

const COMMON = String.raw`
let state = await mc.state();
const initial = state;
const dim = value => String(value).replace(/^minecraft:/, '');
const counts = s => {
  if (!s || !s.snapshot || s.snapshot.invSynced !== true || !Array.isArray(s.snapshot.inventory)) return null;
  const result = Object.create(null);
  for (const item of s.snapshot.inventory || []) result[item.name] = (result[item.name] || 0) + item.count;
  return result;
};
const before = counts(initial);
const records = [];
const unsafe = () => {
  if (!state || !state.snapshot) return 'observation_unavailable';
  if (state.connectionGeneration !== initial.connectionGeneration) return 'connection_changed';
  if (dim(state.snapshot.dimension) !== dim(params.dimension)) return 'dimension_mismatch';
  if (state.snapshot.invSynced !== true || !Array.isArray(state.snapshot.inventory)) return 'inventory_unavailable';
  if (state.snapshot.cursorItem) return 'cursor_not_empty';
  if (state.bodyRestriction) return 'body_restricted';
  if (state.combatActive) return 'combat_active';
  if (!Number.isFinite(state.snapshot.health)) return 'health_unknown';
  if (state.snapshot.health <= 0) return 'dead';
  if (state.snapshot.health < (params.minHealth === undefined ? 6 : params.minHealth)) return 'low_health';
  return null;
};
const finish = (reason, remaining, extra = {}) => {
  const after = counts(state);
  const delta = before && after ? Object.fromEntries([...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(id => (after[id] || 0) !== (before[id] || 0)).map(id => [id, (after[id] || 0) - (before[id] || 0)])) : null;
  const changed = records.some(r => r.outcome === 'ok' || r.changed === true);
  return { schema: 'agent-mc.work/v1', routine: ROUTINE_ID, version: 1,
    outcome: reason ? (changed ? 'partial' : 'blocked') : (changed ? 'completed' : 'noop'),
    goalCompleted: !reason, reason: reason || null, remaining, records, inventoryDelta: delta,
    startedAt: initial.sampledAt, sampledAt: state && state.sampledAt,
    connectionGeneration: initial.connectionGeneration, dimension: params.dimension,
    position: state && state.snapshot && state.snapshot.position, ...extra };
};
const firstStop = unsafe();
if (firstStop) return finish(firstStop, []);
`;

// 1. Touhou Little Maid TaskTorch: light-level scan + greedy spacing + safe torch placement
const CAMP_TORCH_PATROL = `const ROUTINE_ID = 'camp_torch_patrol';\n` + COMMON + String.raw`
const pos = state.snapshot.position;
const center = params.center || [Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)];
const radius = params.radius === undefined ? 12 : params.radius;
const threshold = params.lightThreshold === undefined ? 3 : params.lightThreshold;
const minSpacing = params.minSpacing === undefined ? 6 : params.minSpacing;
const maxTorches = params.maxTorches === undefined ? 6 : params.maxTorches;
const stride = radius >= 12 ? 2 : 2;
const airSet = new Set(['air', 'cave_air', 'void_air']);
const badFloorExact = new Set([
  'air','cave_air','void_air','water','lava','bedrock','barrier','glass','tinted_glass',
  'ice','packed_ice','blue_ice','farmland','dirt_path','soul_sand','honey_block','slime_block',
  'chest','trapped_chest','ender_chest','barrel','furnace','blast_furnace','smoker',
  'crafting_table','stonecutter','anvil','chipped_anvil','damaged_anvil','enchanting_table',
  'brewing_stand','cauldron','composter','hopper','lectern','loom','grindstone','smithing_table',
  'scaffolding','ladder','torch','wall_torch','soul_torch','lantern','soul_lantern',
  'campfire','soul_campfire','snow','powder_snow','hay_block','moss_carpet'
]);
const badFloorSuffix = ['_leaves','_slab','_stairs','_fence','_fence_gate','_wall','_door','_trapdoor',
  '_carpet','_bed','_glass','_glass_pane','_sign','_button','_pressure_plate','_rail'];
const isSpawnableFloor = b => {
  if (!b || b.boundingBox !== 'block') return false;
  if (badFloorExact.has(b.name)) return false;
  for (const s of badFloorSuffix) if (b.name.endsWith(s)) return false;
  return true;
};

if (((counts(state) || {}).torch || 0) < 1) return finish('missing_torch', [], { scannedCenter: center });

const rawDark = [];
for (let dx = -radius; dx <= radius; dx += stride) {
  for (let dz = -radius; dz <= radius; dz += stride) {
    if (dx * dx + dz * dz > radius * radius) continue;
    for (let dy = 3; dy >= -3; dy--) {
      const ax = center[0] + dx, ay = center[1] + dy, az = center[2] + dz;
      const foot = await bot.blockAt(new Vec3(ax, ay, az));
      if (!foot || !airSet.has(foot.name)) continue;
      const below = await bot.blockAt(new Vec3(ax, ay - 1, az));
      if (!isSpawnableFloor(below)) continue;
      const head = await bot.blockAt(new Vec3(ax, ay + 1, az));
      if (!head || !airSet.has(head.name)) continue;
      const light = typeof foot.light === 'number' && Number.isFinite(foot.light) ? foot.light : 15;
      if (light <= threshold) rawDark.push({ floor: [ax, ay - 1, az], air: [ax, ay, az], light });
      break;
    }
  }
}

rawDark.sort((a, b) => {
  const az = a.light === 0 ? 0 : 1, bz = b.light === 0 ? 0 : 1;
  if (az !== bz) return az - bz;
  if (a.light !== b.light) return a.light - b.light;
  const da = (a.air[0] - center[0]) ** 2 + (a.air[1] - center[1]) ** 2 + (a.air[2] - center[2]) ** 2;
  const db = (b.air[0] - center[0]) ** 2 + (b.air[1] - center[1]) ** 2 + (b.air[2] - center[2]) ** 2;
  return da - db;
});

const targets = [];
const minSq = minSpacing * minSpacing;
for (const cand of rawDark) {
  if (targets.length >= maxTorches) break;
  const tooClose = targets.some(t => ((t.air[0] - cand.air[0]) ** 2 + (t.air[1] - cand.air[1]) ** 2 + (t.air[2] - cand.air[2]) ** 2) < minSq);
  if (!tooClose) targets.push(cand);
}

if (targets.length === 0) return finish(null, [], { scannedCenter: center, darkFound: 0, placed: 0 });

let placed = 0;
for (let i = 0; i < targets.length; i++) {
  const stop = unsafe();
  if (stop) return finish(stop, targets.slice(i).map(t => t.air), { placed, darkFound: rawDark.length });
  if (((counts(state) || {}).torch || 0) < 1) return finish('missing_torch', targets.slice(i).map(t => t.air), { placed, darkFound: rawDark.length });
  const t = targets[i];
  const freshAir = await bot.blockAt(new Vec3(...t.air));
  if (!freshAir || !airSet.has(freshAir.name)) { records.push({ at: t.air, outcome: 'noop', reason: 'cell_occupied' }); continue; }
  if (typeof freshAir.light === 'number' && freshAir.light > threshold) { records.push({ at: t.air, outcome: 'noop', reason: 'already_lit', light: freshAir.light }); continue; }
  const group = await mc.do([{ skill: 'build', on: [{ at: t.floor, face: 'up' }], material: 'torch', expect: { at: t.air, block: 'torch' } }]);
  state = group.state;
  const stopAfter = unsafe();
  const after = await bot.blockAt(new Vec3(...t.air));
  const ok = !stopAfter && group.done && after && (after.name === 'torch' || after.name === 'wall_torch');
  if (ok) placed += 1;
  records.push({ at: t.air, lightBefore: t.light, taskId: group.taskId, outcome: ok ? 'ok' : 'blocked', changed: !!ok,
    receipt: String(group.receipt || '').slice(0, 300) });
  if (stopAfter) return finish(stopAfter, targets.slice(i + 1).map(x => x.air), { placed, darkFound: rawDark.length });
}
return finish(null, [], { scannedCenter: center, darkFound: rawDark.length, placed });
`;

// 2. Touhou Little Maid TaskNormalFarm + Baritone FarmProcess: auto-scan farm, serpentine harvest+replant & sow empty farmland
const CAMP_FARM_TEND = `const ROUTINE_ID = 'camp_farm_tend';\n` + COMMON + String.raw`
const pos = state.snapshot.position;
const center = params.center || [Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)];
const radius = params.radius === undefined ? 10 : params.radius;
const maxActions = params.maxActions === undefined ? 10 : params.maxActions;
const plantEmpty = params.plantEmptyFarmland !== false;
const allowedCrops = new Set(params.crops || ['wheat', 'carrots', 'potatoes', 'beetroots']);
const maxAge = { wheat: 7, carrots: 7, potatoes: 7, beetroots: 3 };
const seedOf = { wheat: 'wheat_seeds', carrots: 'carrot', potatoes: 'potato', beetroots: 'beetroot_seeds' };
const seedPriority = [
  ['wheat', 'wheat_seeds'],
  ['carrots', 'carrot'],
  ['potatoes', 'potato'],
  ['beetroots', 'beetroot_seeds'],
].filter(([c]) => allowedCrops.has(c));
const airSet = new Set(['air', 'cave_air', 'void_air']);

const farmCells = await bot.findBlocks({ point: new Vec3(...center), matching: 'farmland', maxDistance: radius, count: 64 });
const mature = [];
const emptySoil = [];
for (const fp of farmCells) {
  const above = await bot.blockAt(new Vec3(fp.x, fp.y + 1, fp.z));
  if (!above) continue;
  if (allowedCrops.has(above.name)) {
    const rawAge = above.getProperties().age;
    const age = typeof rawAge === 'number' ? rawAge : (typeof rawAge === 'string' && /^\d+$/.test(rawAge) ? Number(rawAge) : NaN);
    if (Number.isInteger(age) && age >= maxAge[above.name]) {
      mature.push({ kind: 'harvest', crop: above.name, at: [fp.x, fp.y + 1, fp.z], soil: [fp.x, fp.y, fp.z] });
    }
  } else if (plantEmpty && airSet.has(above.name)) {
    emptySoil.push({ kind: 'sow', at: [fp.x, fp.y + 1, fp.z], soil: [fp.x, fp.y, fp.z] });
  }
}

const orderNearest = list => {
  const pool = [...list], out = [];
  let cur = [Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)];
  while (pool.length) {
    let best = 0, bestD = Infinity;
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i].at;
      const d = (p[0] - cur[0]) ** 2 + (p[1] - cur[1]) ** 2 + (p[2] - cur[2]) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    const [picked] = pool.splice(best, 1);
    out.push(picked);
    cur = picked.at;
  }
  return out;
};

const jobs = [...orderNearest(mature), ...orderNearest(emptySoil)].slice(0, maxActions);
if (jobs.length === 0) return finish(null, [], { farmlandFound: farmCells.length, harvested: 0, sown: 0 });

let harvested = 0, sown = 0;
for (let i = 0; i < jobs.length; i++) {
  const stop = unsafe();
  if (stop) return finish(stop, jobs.slice(i).map(j => j.at), { farmlandFound: farmCells.length, harvested, sown });
  const job = jobs[i];
  const inv = counts(state) || {};
  if (job.kind === 'harvest') {
    const needSeed = seedOf[job.crop];
    const hasSeed = (inv[needSeed] || 0) >= 1;
    const group = await mc.do([{ skill: 'harvest', block: job.crop, at: job.at, replant: hasSeed }]);
    state = group.state;
    const stopAfter = unsafe();
    const after = await bot.blockAt(new Vec3(...job.at));
    const ok = !stopAfter && group.done && (!hasSeed || (after && after.name === job.crop));
    if (ok) harvested += 1;
    records.push({ kind: 'harvest', crop: job.crop, at: job.at, replanted: hasSeed, taskId: group.taskId,
      outcome: ok ? 'ok' : 'blocked', changed: !!ok, receipt: String(group.receipt || '').slice(0, 300) });
    if (stopAfter) return finish(stopAfter, jobs.slice(i + 1).map(j => j.at), { farmlandFound: farmCells.length, harvested, sown });
  } else {
    const chosen = seedPriority.find(([, seed]) => (inv[seed] || 0) >= 1);
    if (!chosen) { records.push({ kind: 'sow', at: job.at, outcome: 'noop', reason: 'no_seeds_for_empty_farmland' }); break; }
    const [cropName, seedItem] = chosen;
    const freshSoil = await bot.blockAt(new Vec3(...job.soil));
    const freshAir = await bot.blockAt(new Vec3(...job.at));
    if (!freshSoil || freshSoil.name !== 'farmland' || !freshAir || !airSet.has(freshAir.name)) {
      records.push({ kind: 'sow', at: job.at, outcome: 'noop', reason: 'soil_changed' });
      continue;
    }
    const group = await mc.do([{ skill: 'use', item: seedItem, at: job.soil, face: 'up' }]);
    state = group.state;
    const stopAfter = unsafe();
    const after = await bot.blockAt(new Vec3(...job.at));
    const ok = !stopAfter && group.done && after && after.name === cropName;
    if (ok) sown += 1;
    records.push({ kind: 'sow', crop: cropName, at: job.at, taskId: group.taskId,
      outcome: ok ? 'ok' : 'blocked', changed: !!ok, receipt: String(group.receipt || '').slice(0, 300) });
    if (stopAfter) return finish(stopAfter, jobs.slice(i + 1).map(j => j.at), { farmlandFound: farmCells.length, harvested, sown });
  }
}
return finish(null, [], { farmlandFound: farmCells.length, matureFound: mature.length, emptyFound: emptySoil.length, harvested, sown });
`;

// 3. Touhou Little Maid TaskFeedAnimal: scan nearby adults, enforce population cap, breed matched pairs only when >=2 feed carried
const FEED_TABLE_JSON = JSON.stringify({
  cow: FEED_ITEMS.cow,
  mooshroom: FEED_ITEMS.mooshroom,
  sheep: FEED_ITEMS.sheep,
  pig: FEED_ITEMS.pig,
  chicken: FEED_ITEMS.chicken,
  rabbit: FEED_ITEMS.rabbit,
  goat: FEED_ITEMS.goat,
  wolf: FEED_ITEMS.wolf,
  cat: FEED_ITEMS.cat,
  horse: FEED_ITEMS.horse,
  llama: FEED_ITEMS.llama,
});

const CAMP_ANIMAL_CARE = `const ROUTINE_ID = 'camp_animal_care';\nconst FEED_TABLE = ${FEED_TABLE_JSON};\n` + COMMON + String.raw`
const radius = params.radius === undefined ? 14 : params.radius;
const maxPairs = params.maxPairs === undefined ? 3 : params.maxPairs;
const capPerSpecies = params.capPerSpecies === undefined ? 10 : params.capPerSpecies;
const wantedSpecies = params.species ? new Set(params.species) : null;

const snap = await bot.read('entitySnapshot');
if (!snap || !snap.availability || !snap.availability.entities || !snap.self || !snap.self.position) {
  return finish('entity_snapshot_unavailable', []);
}
const me = snap.self.position;
const bySpecies = Object.create(null);
for (const e of Object.values(snap.entities || {})) {
  if (!e || !e.name || !e.position || !FEED_TABLE[e.name]) continue;
  if (wantedSpecies && !wantedSpecies.has(e.name)) continue;
  const dist = Math.hypot(e.position.x - me.x, e.position.y - me.y, e.position.z - me.z);
  if (dist > radius) continue;
  if (!bySpecies[e.name]) bySpecies[e.name] = { total: 0, adults: [] };
  bySpecies[e.name].total += 1;
  if (e.isBaby !== true) bySpecies[e.name].adults.push({ id: e.id, dist });
}

const inv = counts(state) || {};
const pairs = [];
for (const [species, info] of Object.entries(bySpecies)) {
  if (info.total >= capPerSpecies) continue;
  if (info.adults.length < 2) continue;
  const feed = FEED_TABLE[species].find(f => (inv[f] || 0) >= 2);
  if (!feed) continue;
  info.adults.sort((a, b) => a.dist - b.dist);
  const maxForSpecies = Math.min(Math.floor(info.adults.length / 2), Math.floor((inv[feed] || 0) / 2), Math.max(1, Math.floor((capPerSpecies - info.total) / 2)));
  for (let p = 0; p < maxForSpecies && pairs.length < maxPairs; p++) {
    pairs.push({ species, feed, ids: [info.adults[p * 2].id, info.adults[p * 2 + 1].id] });
  }
}

if (pairs.length === 0) {
  return finish(null, [], { fedAnimals: 0, speciesSeen: Object.fromEntries(Object.entries(bySpecies).map(([k, v]) => [k, v.total])) });
}

let fedAnimals = 0;
for (let i = 0; i < pairs.length; i++) {
  const pair = pairs[i];
  const curInv = counts(state) || {};
  if ((curInv[pair.feed] || 0) < 2) break;
  for (const entityId of pair.ids) {
    const stop = unsafe();
    if (stop) return finish(stop, pairs.slice(i), { fedAnimals });
    const prevFeed = (counts(state) || {})[pair.feed] || 0;
    const group = await mc.do([{ skill: 'use', target: pair.species, entityId, item: pair.feed }]);
    state = group.state;
    const stopAfter = unsafe();
    const afterFeed = (counts(state) || {})[pair.feed] || 0;
    const spent = afterFeed < prevFeed;
    if (!stopAfter && group.done && spent) fedAnimals += 1;
    records.push({ species: pair.species, entityId, feed: pair.feed, taskId: group.taskId,
      outcome: (!stopAfter && group.done && spent) ? 'ok' : 'blocked', changed: spent,
      receipt: String(group.receipt || '').slice(0, 300) });
    if (stopAfter) return finish(stopAfter, pairs.slice(i), { fedAnimals });
  }
}
return finish(null, [], { fedAnimals, pairsAttempted: pairs.length });
`;

// 4. Touhou Little Maid warehouse manager + Cormy item-categories: affinity-based chest tidy + inventory sort & tool repair
const CAMP_STORAGE_TIDY = `const ROUTINE_ID = 'camp_storage_tidy';\n` + COMMON + String.raw`
const chests = params.chests || [];
const maxTransfers = params.maxTransfers === undefined ? 8 : params.maxTransfers;
const keepMin = Object.assign({
  torch: 16, bread: 16, cooked_beef: 16, cooked_porkchop: 16, baked_potato: 16,
  cooked_mutton: 16, cooked_chicken: 16, cooked_cod: 16, cooked_salmon: 16,
  golden_carrot: 16, dirt: 32, arrow: 32,
}, params.keep || {});

const protectedExact = new Set([
  'shield','bow','crossbow','trident','mace','elytra','totem_of_undying','shears','flint_and_steel',
  'fishing_rod','bucket','water_bucket','milk_bucket','compass','clock','spyglass','lead','saddle',
  'name_tag','diamond','emerald','netherite_ingot','golden_apple','enchanted_golden_apple','ender_pearl',
  'written_book','writable_book','filled_map','shulker_box','ender_chest'
]);
const protectedSuffix = ['_sword','_pickaxe','_axe','_shovel','_hoe','_helmet','_chestplate','_leggings','_boots','_boat','_raft'];
const foodNames = new Set(['bread','cooked_beef','cooked_porkchop','cooked_mutton','cooked_chicken','cooked_cod','cooked_salmon','baked_potato','golden_carrot','apple','carrot','potato','sweet_berries','melon_slice','pumpkin_pie']);
const miscNames = new Set(['rotten_flesh','spider_eye','poisonous_potato','gravel','diorite','granite','andesite','tuff','flint','feather','string','bone','gunpowder','leather','clay_ball','wheat','wheat_seeds','beetroot_seeds','vine','bamboo','sugar_cane','egg','snowball','slime_ball','ink_sac','paper','book']);

const catOf = name => {
  if (protectedExact.has(name) || protectedSuffix.some(s => name.endsWith(s))) return 'tool';
  if (foodNames.has(name) || name === 'torch' || name === 'lantern' || name === 'arrow') return 'consumable';
  if (miscNames.has(name) || name.endsWith('_leaves') || name.endsWith('_sapling') || name.endsWith('_seeds') || name.endsWith('_dye')) return 'misc';
  return 'material';
};

const rawItems = await bot.inventory.items();
const unsafeNames = new Set();
const totals = Object.create(null);
for (const it of rawItems) {
  totals[it.name] = (totals[it.name] || 0) + it.count;
  if (it.customName || (it.enchants && it.enchants.length > 0) || (it.durabilityUsed && it.durabilityUsed > 0)) {
    unsafeNames.add(it.name);
  }
}

const pickChest = name => {
  const cat = catOf(name);
  const exact = chests.find(c => Array.isArray(c.items) && c.items.includes(name));
  if (exact) return exact.at;
  const byCat = chests.find(c => Array.isArray(c.categories) && c.categories.includes(cat));
  if (byCat) return byCat.at;
  const general = chests.find(c => (!c.categories || c.categories.length === 0) && (!c.items || c.items.length === 0));
  return general ? general.at : null;
};

const plan = [];
for (const [name, total] of Object.entries(totals)) {
  if (unsafeNames.has(name)) continue;
  if (protectedExact.has(name) || protectedSuffix.some(s => name.endsWith(s))) continue;
  const keep = keepMin[name] || 0;
  const surplus = total - keep;
  if (surplus <= 0) continue;
  const targetChest = pickChest(name);
  if (!targetChest) continue;
  plan.push({ item: name, count: Math.min(64, surplus), at: targetChest });
}
plan.sort((a, b) => b.count - a.count || a.item.localeCompare(b.item));
const bounded = plan.slice(0, maxTransfers);

let stowed = 0;
for (let i = 0; i < bounded.length; i++) {
  const stop = unsafe();
  if (stop) return finish(stop, bounded.slice(i), { stowed });
  const leg = bounded[i];
  const beforeItem = (counts(state) || {})[leg.item] || 0;
  const group = await mc.do([{ skill: 'stow', item: leg.item, count: leg.count, at: leg.at }]);
  state = group.state;
  const stopAfter = unsafe();
  const afterItem = (counts(state) || {})[leg.item] || 0;
  const moved = Math.max(0, beforeItem - afterItem);
  if (moved > 0) stowed += moved;
  records.push({ item: leg.item, at: leg.at, requested: leg.count, moved, taskId: group.taskId,
    outcome: (!stopAfter && group.done && moved > 0) ? 'ok' : 'blocked', changed: moved > 0,
    receipt: String(group.receipt || '').slice(0, 300) });
  if (stopAfter) return finish(stopAfter, bounded.slice(i + 1), { stowed });
}

let organized = false;
if (params.organizeAfter !== false && !unsafe()) {
  const group = await mc.do([{ skill: 'organize', target: 'inventory', sort: true, repair: params.repairTools !== false }]);
  state = group.state;
  organized = !unsafe() && group.done;
  records.push({ kind: 'organize', taskId: group.taskId, outcome: organized ? 'ok' : 'blocked', changed: organized,
    receipt: String(group.receipt || '').slice(0, 300) });
}
return finish(null, [], { stowed, transfers: bounded.length, organized });
`;

// 5. AltoClef CollectRecipeCataloguedResourcesTask + SmeltInFurnaceTask: deterministic withdraw -> smelt -> craft pipeline
const SUPPLY_CHAIN = `const ROUTINE_ID = 'supply_chain';\n` + COMMON + String.raw`
const withdrawals = params.withdrawals || [];
const smelts = params.smelts || [];
const crafts = params.crafts || [];
const furnace = params.furnace;
const defaultFuel = params.fuel || 'coal';

if (withdrawals.length === 0 && smelts.length === 0 && crafts.length === 0) {
  return finish(null, [], { stage: 'noop' });
}

for (let i = 0; i < withdrawals.length; i++) {
  const stop = unsafe();
  if (stop) return finish(stop, withdrawals.slice(i), { stage: 'withdraw' });
  const w = withdrawals[i];
  const beforeItem = (counts(state) || {})[w.item] || 0;
  const group = await mc.do([{ skill: 'take', item: w.item, count: w.count, at: w.chest }]);
  state = group.state;
  const stopAfter = unsafe();
  const afterItem = (counts(state) || {})[w.item] || 0;
  const gained = Math.max(0, afterItem - beforeItem);
  records.push({ stage: 'withdraw', item: w.item, chest: w.chest, requested: w.count, gained, taskId: group.taskId,
    outcome: (!stopAfter && group.done && gained > 0) ? 'ok' : 'blocked', changed: gained > 0,
    receipt: String(group.receipt || '').slice(0, 300) });
  if (stopAfter || !group.done || gained <= 0) return finish(stopAfter || 'withdraw_blocked', withdrawals.slice(i), { stage: 'withdraw' });
}

for (let i = 0; i < smelts.length; i++) {
  const stop = unsafe();
  if (stop) return finish(stop, smelts.slice(i), { stage: 'smelt' });
  const s = smelts[i];
  const fuel = s.fuel || defaultFuel;
  const step = { skill: 'smelt', input: s.input, count: s.count, fuel, ...(s.at ? { at: s.at } : furnace ? { at: furnace } : {}) };
  const group = await mc.do([step]);
  state = group.state;
  const stopAfter = unsafe();
  records.push({ stage: 'smelt', input: s.input, count: s.count, fuel, taskId: group.taskId,
    outcome: (!stopAfter && group.done) ? 'ok' : 'blocked', changed: !!group.done,
    receipt: String(group.receipt || '').slice(0, 300) });
  if (stopAfter || !group.done) return finish(stopAfter || 'smelt_blocked', smelts.slice(i), { stage: 'smelt' });
}

for (let i = 0; i < crafts.length; i++) {
  const stop = unsafe();
  if (stop) return finish(stop, crafts.slice(i), { stage: 'craft' });
  const c = crafts[i];
  const beforeItem = (counts(state) || {})[c.item] || 0;
  const group = await mc.do([{ skill: 'craft', item: c.item, count: c.count }]);
  state = group.state;
  const stopAfter = unsafe();
  const afterItem = (counts(state) || {})[c.item] || 0;
  const gained = Math.max(0, afterItem - beforeItem);
  records.push({ stage: 'craft', item: c.item, requested: c.count, gained, taskId: group.taskId,
    outcome: (!stopAfter && group.done && gained > 0) ? 'ok' : 'blocked', changed: gained > 0,
    receipt: String(group.receipt || '').slice(0, 300) });
  if (stopAfter || !group.done || gained <= 0) return finish(stopAfter || 'craft_blocked', crafts.slice(i), { stage: 'craft' });
}

return finish(null, [], { stage: 'completed' });
`;

export const HOMESTEAD_ROUTINES = [
  {
    id: 'camp_torch_patrol',
    categories: ['homestead', 'work'] as readonly RoutineCategory[],
    title: '营地暗处巡逻补火把（车万女仆 TaskTorch 算法）',
    description: '本地扫描营地附近照度过低的刷怪实心地面，按间距均匀插放火把；0 照度刷怪点优先，不扎堆不乱挖。',
    conditions: [
      '随身须携带火把 torch；自动跳过树叶/半砖/耕地/箱子/工作台等非刷怪格',
      '默认半径 12 格、照度阈值 ≤3、火把间距 ≥6 格、单次最多插 6 根；遇战斗/低血/权限保护立即停止',
    ],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...shared,
        center: cell,
        radius: { type: 'integer', minimum: 6, maximum: 16 },
        lightThreshold: { type: 'integer', minimum: 0, maximum: 7 },
        minSpacing: { type: 'integer', minimum: 4, maximum: 10 },
        maxTorches: { type: 'integer', minimum: 1, maximum: 8 },
      },
      required: ['dimension'],
    },
    code: CAMP_TORCH_PATROL,
  },
  {
    id: 'camp_farm_tend',
    categories: ['homestead', 'work'] as readonly RoutineCategory[],
    title: '自动巡田收割补种与补播（车万女仆农田 + Baritone 蛇形路径）',
    description: '自动发现范围内成熟作物与空闲耕地，按最近邻蛇形顺序收割补种并给空耕地播下随身种子，不踩坏耕地。',
    conditions: [
      '支持小麦/胡萝卜/马铃薯/甜菜根；有对应种子时原格原子收割补种，缺种也能收割',
      '单次最多处理 12 格（默认 10 格）；遇战斗/低血立即停止并回报剩余格与库存净变化',
    ],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...shared,
        center: cell,
        radius: { type: 'integer', minimum: 4, maximum: 14 },
        maxActions: { type: 'integer', minimum: 1, maximum: 12 },
        plantEmptyFarmland: { type: 'boolean' },
        crops: {
          type: 'array',
          items: { type: 'string', enum: ['wheat', 'carrots', 'potatoes', 'beetroots'] },
          minItems: 1,
          maxItems: 4,
          uniqueItems: true,
        },
      },
      required: ['dimension'],
    },
    code: CAMP_FARM_TEND,
  },
  {
    id: 'camp_animal_care',
    categories: ['homestead', 'animals'] as readonly RoutineCategory[],
    title: '牧场自动巡检喂养繁殖（车万女仆 TaskFeedAnimal）',
    description: '自动识别附近同种成年动物与随身饲料，严格遵守种群上限与成对饲料门槛（≥2 只且 ≥2 份饲料才喂）。',
    conditions: [
      '自动跳过幼体与超出 capPerSpecies（默认 10 只）的种群，避免牧场过载',
      '单次最多喂 3 对（可配 1–4 对），每喂一只均核验饲料消耗',
    ],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...shared,
        radius: { type: 'integer', minimum: 6, maximum: 20 },
        maxPairs: { type: 'integer', minimum: 1, maximum: 4 },
        capPerSpecies: { type: 'integer', minimum: 4, maximum: 16 },
        species: {
          type: 'array',
          items: { type: 'string', enum: ['cow', 'mooshroom', 'sheep', 'pig', 'chicken', 'rabbit', 'goat', 'wolf', 'cat', 'horse', 'llama'] },
          minItems: 1,
          maxItems: 8,
          uniqueItems: true,
        },
      },
      required: ['dimension'],
    },
    code: CAMP_ANIMAL_CARE,
  },
  {
    id: 'camp_storage_tidy',
    categories: ['homestead', 'work'] as readonly RoutineCategory[],
    title: '营地多箱分类归仓与工具合修（车万女仆仓管归类）',
    description: '按箱子物品亲和度与大类自动把随身余料归入对应箱子，自动保护装备/工具/附魔品/口粮/火把，并可选理包合修旧工具。',
    conditions: [
      'chests 声明每只箱子坐标及偏好 items / categories（material/consumable/misc/tool），空配置作兜底箱',
      '自动保留随身武器装备、工具、附魔/命名品、火把≥16、熟食≥16、垫脚泥土≥32；可用 keep 自定义保留量',
    ],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...shared,
        chests: {
          type: 'array',
          minItems: 1,
          maxItems: 8,
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              at: cell,
              categories: { type: 'array', items: { type: 'string', enum: ['material', 'consumable', 'misc', 'tool'] }, maxItems: 4 },
              items: { type: 'array', items: { type: 'string', pattern: '^[a-z0-9_]+$', maxLength: 64 }, maxItems: 16 },
            },
            required: ['at'],
          },
        },
        keep: { type: 'object', additionalProperties: { type: 'integer', minimum: 0, maximum: 1728 } },
        maxTransfers: { type: 'integer', minimum: 1, maximum: 10 },
        organizeAfter: { type: 'boolean' },
        repairTools: { type: 'boolean' },
      },
      required: ['dimension', 'chests'],
    },
    code: CAMP_STORAGE_TIDY,
  },
  {
    id: 'supply_chain',
    categories: ['homestead', 'work'] as readonly RoutineCategory[],
    title: '零思考确定性备料流水线（AltoClef 取仓→烧炼→合成）',
    description: '一次脚本连续完成精确箱库取料、熔炉烧炼与自底向上多级合成，省去中间多轮大模型来回调度。',
    conditions: [
      '建议直接传入 mc_blueprint {"prep":...} 生成的 withdrawals / smelts / crafts 参数',
      '每步核验实际净增量，遇缺料/箱空/战斗/低血立即停机并回报未完成阶段',
    ],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...shared,
        withdrawals: {
          type: 'array',
          maxItems: 8,
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              chest: cell,
              item: { type: 'string', pattern: '^[a-z0-9_]+$', maxLength: 64 },
              count: { type: 'integer', minimum: 1, maximum: 512 },
            },
            required: ['chest', 'item', 'count'],
          },
        },
        smelts: {
          type: 'array',
          maxItems: 4,
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              input: { type: 'string', pattern: '^[a-z0-9_]+$', maxLength: 64 },
              count: { type: 'integer', minimum: 1, maximum: 128 },
              fuel: { type: 'string', pattern: '^[a-z0-9_]+$', maxLength: 64 },
              at: cell,
            },
            required: ['input', 'count'],
          },
        },
        crafts: {
          type: 'array',
          maxItems: 8,
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              item: { type: 'string', pattern: '^[a-z0-9_]+$', maxLength: 64 },
              count: { type: 'integer', minimum: 1, maximum: 512 },
            },
            required: ['item', 'count'],
          },
        },
        furnace: cell,
        fuel: { type: 'string', pattern: '^[a-z0-9_]+$', maxLength: 64 },
      },
      required: ['dimension'],
    },
    code: SUPPLY_CHAIN,
  },
];
