/** Reviewed player-work recipes, separate from an agent's editable/learned method library. */
import { createHash } from 'node:crypto';
import { Ajv } from 'ajv';
import { METHOD_LIMITS, type MethodRequest, type MethodRun } from './method-runner.ts';
import { MOVEMENT_ROUTINES, ROUTINE_CATEGORIES, type RoutineCategory } from './movement-routines.ts';
import { HOMESTEAD_ROUTINES } from './homestead-routines.ts';
import { FEED_ITEMS, TAME_ITEMS } from './animal-state.ts';
import { ROUTINE_WORLD_SCOPE } from './routine-world-scope.ts';

export { ROUTINE_CATEGORIES, type RoutineCategory };
export const WORK_ROUTINE_VERSION = 1;
/** A method can exit normally after a blocked or partially completed built-in
 * routine. Keep the JavaScript result in MethodRun; execution describes work.
 * A free-form script cannot promote its own return value to trusted evidence. */
export function workTermination(run: Pick<MethodRun, 'status'|'routine'|'result'>): {
  phase: 'validated'|'completed'|'blocked'|'partial'|'cancelled'; code?: string;
} {
  if (run.status === 'validated' || run.status === 'cancelled') return { phase:run.status };
  if (run.status !== 'completed') return { phase:'blocked' };
  if (!run.routine) return { phase:'completed' };
  const result = run.result as Record<string, unknown> | null;
  if (result?.schema === 'agent-mc.work/v1' && result.routine === run.routine.id && result.version === run.routine.version) {
    if (result.outcome === 'blocked' || result.outcome === 'partial') {
      const code = typeof result.reason === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(result.reason)
        ? result.reason : 'work_' + result.outcome;
      return { phase:result.outcome, code };
    }
    if (result.outcome === 'noop') return { phase:'completed', code:'work_noop' };
    if (result.outcome === 'completed' && result.goalCompleted === true) return { phase:'completed', code:'work_completed' };
  }
  return { phase:'blocked', code:'work_unverified' };
}

export const WORK_ROUTINE_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    op: { type: 'string', enum: ['list', 'read', 'run'] },
    id: { type: 'string' },
    params: { type: 'object', additionalProperties: true, description: '仅 run 可将顶层 params 放在此处，二选一。用 {routine:{op:"read",id}} 查参数。' },
    category: { type: 'string', enum: [...ROUTINE_CATEGORIES], description: '仅 op:"list" 可按场景分类筛选，减少返回目录长度。' },
  }, required: ['op'],
};
const cellSchema = { type: 'array', items: { type: 'integer', minimum: -30_000_000, maximum: 30_000_000 },
  minItems: 3, maxItems: 3 };
const ladderHeight = Math.floor((METHOD_LIMITS.calls - 1) / 4);
const scaffoldHeight = Math.floor((METHOD_LIMITS.calls - 1) / 3);
const shared = { dimension: { type: 'string', minLength: 1, maxLength: 96, pattern: '^[a-z0-9_:./-]+$' },
  minHealth: { type: 'number', minimum: 0, maximum: 1000, description: 'Stop below this observed health; default 6.' } };
const cropSchema = { type: 'object', additionalProperties: false, properties: { ...shared,
  crop: { type: 'string', enum: ['wheat', 'carrots', 'potatoes', 'beetroots'] },
  cells: { type: 'array', items: cellSchema, minItems: 1, maxItems: 8, uniqueItems: true } },
  required: ['dimension', 'crop', 'cells'] };
const logSchema = { type: 'object', additionalProperties: false, properties: { ...shared,
  block: { type: 'string', enum: ['oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log', 'mangrove_log', 'cherry_log'] },
  cells: { type: 'array', items: cellSchema, minItems: 1, maxItems: 8, uniqueItems: true },
  tool: { type: 'string', minLength: 1, maxLength: 80, pattern: '^[a-z0-9_:.-]+$' } },
  required: ['dimension', 'block', 'cells'] };
const storageSchema = { type: 'object', additionalProperties: false, properties: { ...shared, chest: cellSchema,
  items: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'object', additionalProperties: false,
    properties: { item: { type: 'string', pattern: '^[a-z0-9_]+$', maxLength: 80 },
      count: { type: 'integer', minimum: 0, maximum: 64 } }, required: ['item', 'count'] } } },
  required: ['dimension', 'chest', 'items'] };
const ladderShaftSchema = { type: 'object', additionalProperties: false, properties: { ...shared, base: cellSchema,
  wallFace: { type: 'string', enum: ['north', 'south', 'east', 'west'] },
  height: { type: 'integer', minimum: 2, maximum: ladderHeight } },
  required: ['dimension', 'base', 'wallFace', 'height'] };
const bambooScaffoldSchema = { type: 'object', additionalProperties: false, properties: { ...shared, base: cellSchema,
  height: { type: 'integer', minimum: 2, maximum: 20 },
  mode: { type: 'string', enum: ['build', 'teardown'] } },
  required: ['dimension', 'base', 'height', 'mode'],
  if: { properties: { mode: { const: 'build' } }, required: ['mode'] },
  then: { properties: { height: { type: 'integer', maximum: scaffoldHeight } }, required: ['height'] } };

const COMMON = String.raw`
let state = await mc.state();
const initial = state;
${ROUTINE_WORLD_SCOPE}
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
  if (!inLevel(params.dimension)) return 'dimension_mismatch';
  if (state.snapshot.invSynced !== true || !Array.isArray(state.snapshot.inventory)) return 'inventory_unavailable';
  if (state.snapshot.cursorItem) return 'cursor_not_empty';
  if (state.bodyRestriction) return 'body_restricted';
  if (state.combatActive) return 'combat_active';
  if (!Number.isFinite(state.snapshot.health)) return 'health_unknown';
  if (state.snapshot.health <= 0) return 'dead';
  if (state.snapshot.health < (params.minHealth === undefined ? 6 : params.minHealth)) return 'low_health';
  return null;
};
const finish = (reason, remaining) => {
  const after = counts(state);
  const delta = before && after ? Object.fromEntries([...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(id => (after[id] || 0) !== (before[id] || 0)).map(id => [id, (after[id] || 0) - (before[id] || 0)])) : null;
  const changed = records.some(r => r.outcome === 'ok' || r.changed === true);
  return { schema: 'agent-mc.work/v1', routine: ROUTINE_ID, version: 1,
    outcome: reason ? (changed ? 'partial' : 'blocked') : (changed ? 'completed' : 'noop'),
    goalCompleted: !reason, reason: reason || null, remaining, records, inventoryDelta: delta,
    startedAt: initial.sampledAt, sampledAt: state && state.sampledAt,
    connectionGeneration: initial.connectionGeneration, dimension: levelOf(state),
    position: state && state.snapshot && state.snapshot.position };
};
`;

function harvestSource(farm: boolean): string {
  return `const ROUTINE_ID = '${farm ? 'farm_harvest' : 'gather_logs'}';\n` + COMMON + String.raw`
const wanted = params.crop || params.block;
const farm = ROUTINE_ID === 'farm_harvest';
const maxAge = {wheat:7,carrots:7,potatoes:7,beetroots:3};
const ageOf = block => {
  const raw = block.getProperties().age;
  if (typeof raw !== 'number' && (typeof raw !== 'string' || !/^\d+$/.test(raw))) return NaN;
  const age = Number(raw);
  return Number.isInteger(age) && age >= 0 && age <= maxAge[wanted] ? age : NaN;
};
for (let i = 0; i < params.cells.length; i++) {
  let reason = unsafe();
  if (reason) return finish(reason, params.cells.slice(i));
  const at = params.cells[i];
  const cell = new Vec3(...at);
  const block = await bot.blockAt(cell);
  if (!block) return finish('target_unobserved', params.cells.slice(i));
  if (block.name !== wanted) return finish('target_changed', params.cells.slice(i));
  if (farm) {
    const age = ageOf(block);
    if (!Number.isFinite(age)) return finish('age_unknown', params.cells.slice(i));
    if (age < maxAge[wanted]) { records.push({at, outcome:'noop', reason:'not_mature', age}); continue; }
  }
  const group = await mc.do([{skill:'harvest',block:wanted,at,
    ...(farm ? {replant:true} : {expect:{block:'air',at}}),...(params.tool ? {tool:params.tool} : {})}]);
  state = group.state;
  reason = unsafe();
  if (reason) {
    records.push({at,outcome:'unknown',taskId:group.taskId,receipt:group.receipt});
    return finish(reason, params.cells.slice(i));
  }
  const afterBlock = await bot.blockAt(cell);
  // Removing a lower log can put its now-empty cell behind the upper log. Keep current sight
  // unknown; the explicit executor postcondition still records the known action result.
  const confirmedRemoval = !farm && group.done && group.steps && group.steps[0] && group.steps[0].outcome === 'ok'
    && (!afterBlock || afterBlock.name === 'air');
  const verified = farm ? afterBlock && afterBlock.name === wanted && ageOf(afterBlock) === 0
    : confirmedRemoval && (!afterBlock || afterBlock.name === 'air');
  records.push({at,taskId:group.taskId,outcome:group.done && verified ? 'ok' : 'blocked',
    changed: !!confirmedRemoval || (!!afterBlock && (afterBlock.name !== wanted || (farm && ageOf(afterBlock) === 0))),
    block:afterBlock ? {name:afterBlock.name,properties:afterBlock.getProperties()} : null,
    ...(confirmedRemoval ? {verification:{source:'executor_postcondition',at,block:'air',sampledAt:state.sampledAt}} : {}),
    receipt:String(group.receipt || '').slice(0,600)});
  if (!group.done || !verified) return finish(!group.done ? 'operation_blocked' : 'postcondition_unconfirmed', params.cells.slice(i));
}
return finish(null, []);
`;
}

function storageSource(deposit: boolean): string {
  return `const ROUTINE_ID = '${deposit ? 'deposit_surplus' : 'restock'}';\n` + COMMON + String.raw`
const deposit = ROUTINE_ID === 'deposit_surplus';
for (let i = 0; i < params.items.length; i++) {
  const reason = unsafe();
  if (reason) return finish(reason, params.items.slice(i));
  const request = params.items[i];
  if (!await bot.read('registry.itemsByName.' + request.item)) return finish('unknown_item_id', params.items.slice(i));
  const current = (counts(state) || {})[request.item] || 0;
  const amount = deposit ? Math.max(0, current - request.count) : Math.max(0, request.count - current);
  if (amount === 0) { records.push({item:request.item,outcome:'noop',count:current}); continue; }
  if (deposit) {
    const items = await bot.inventory.items();
    if (items.some(item => item.name === request.item && (item.customName || (item.enchants || []).length || item.durabilityUsed > 0))) {
      return finish('component_selection_required', params.items.slice(i));
    }
  }
  const group = await mc.do([{skill:deposit?'stow':'take',item:request.item,count:Math.min(64,amount),at:params.chest}]);
  state = group.state;
  const stop = unsafe();
  const after = counts(state);
  const value = after ? (after[request.item] || 0) : null;
  const met = value !== null && (deposit ? value <= request.count : value >= request.count);
  records.push({item:request.item,at:params.chest,taskId:group.taskId,before:current,after:value,
    outcome:group.done && met && !stop?'ok':'blocked',changed:value !== null && value !== current,
    receipt:String(group.receipt || '').slice(0,600)});
  if (stop || !group.done || !met) return finish(stop || (!group.done?'operation_blocked':'quantity_unconfirmed'), params.items.slice(i));
}
return finish(null, []);
`;
}

interface WorkRoutine {
  id: string; categories: readonly RoutineCategory[]; title: string; description: string; conditions: string[];
  parameters: Record<string, unknown>; code: string;
}
const ROUTINES: WorkRoutine[] = [
  { id: 'craft_to_stock', categories: ['work'], title: '按目标数量连续合成',
    description: '从当前库存和版本配方推导中间材料，依次制作并核对净增量。count 是目标持有量。',
    conditions: ['缺原料先返回清单；不采集、不凭空补足，不自动重试失败的配方'],
    parameters: {type:'object',additionalProperties:false,properties:{...shared,
      item:{type:'string',pattern:'^(?:minecraft:)?[a-z0-9_]+$',maxLength:80},count:{type:'integer',minimum:1,maximum:64}},
      required:['dimension','item','count']},
    code: "const ROUTINE_ID = 'craft_to_stock';\n" + COMMON + String.raw`
const target = params.item.replace(/^minecraft:/, ''), amount = params.count;
const initialStop = unsafe();
if (initialStop) return finish(initialStop, [target]);
if (!await bot.read('registry.itemsByName.' + target)) return finish('unknown_item_id', [params.item]);
if ((before[target] || 0) >= amount) return finish(null, []);
const plan = world.getDetailedCraftingPlan(bot, target, amount);
if (!plan.ready) return {...finish(plan.limited ? 'recipe_search_limit' : 'missing_ingredients', [target]), missing:plan.missing};
for (const step of plan.steps) {
  const start = counts(state)[step.item] || 0;
  const crafted = await skills.craftRecipe(bot, step.item, step.applications);
  state = await mc.state();
  const stop = unsafe(), after = counts(state);
  const actual = after ? after[step.item] || 0 : null;
  const verified = crafted && actual !== null && actual - start >= step.output;
  records.push({item:step.item,before:start,after:actual,changed:actual!==null && actual!==start,outcome:verified?'ok':'blocked'});
  if (stop || !verified) return finish(stop || 'craft_unconfirmed', [target]);
}
const met = (counts(state)[target] || 0) >= amount;
return finish(met ? null : 'quantity_unconfirmed', met ? [] : [target]);
` },
  { id: 'farm_harvest', categories: ['work'], title: '收割补种',
    description: '逐格检查指定田地，只收成熟作物并补种；返回方块状态、库存净变化和未完成坐标。',
    conditions: ['原版四种耕地作物；at/cells 指植株格，不是土格', '预留种子；只用已存在的步行通路',
      '未成熟保留；未知、目标变化、缺料、保护、战斗或失败时停止，不自行重试'], parameters: cropSchema, code: harvestSource(true) },
  { id: 'gather_logs', categories: ['work'], title: '定点采木',
    description: '只采指定自然原木格，不扩展到附近建筑或整片树林；报告实际入包结果。',
    conditions: ['调用者须确认是可采自然林木；未登记建筑的原木不能仅凭材质自动辨认',
      '只用已有步行通路，够不到的树冠停止；不自动挖路、搭高或补树', '每次最多8格，未加载或不可见不作为可采事实'],
    parameters: logSchema, code: harvestSource(false) },
  { id: 'deposit_surplus', categories: ['work'], title: '余料入仓',
    description: '将明确点名物资超过 count（随身保留量）的部分存到指定箱子；不自动清空整个背包。',
    conditions: ['count 是保留数量，不是本次移动数量；每项最多移动64个，多余仍需核验',
      '仅按精确物品名计数；命名、附魔或有耐久损耗的同名物品要求带 pick 的 stow；其他组件原样保留，不把传输标记当专属装备', '箱满、库存未同步或数量未达标返回部分完成，不丢物也不反复开箱'],
    parameters: storageSchema, code: storageSource(true) },
  { id: 'restock', categories: ['work'], title: '按需补给',
    description: '从指定箱子补足明确点名物资，使随身数量达到 count；已有足量时不取。',
    conditions: ['count 是目标随身总量，不是追加数量；每项0–64，最多8种',
      '缺货、背包满或数量未达标即返回；不会自动换箱或重复取物', '模组物品须有正确的原生物品身份，不能把投影 paper 当原生物品名'],
    parameters: storageSchema, code: storageSource(false) },
  ...MOVEMENT_ROUTINES,
  ...HOMESTEAD_ROUTINES,
  { id: 'install_ladder_shaft', categories: ['building', 'travel'], title: '竖井贴墙铺梯子',
    description: '沿指定实心墙面从下到上逐格贴装 ladder，构建可重复攀爬且不破坏建筑的垂直通道。',
    conditions: ['base 为本段最低一格梯子的空气格，wallFace 为所贴实心墙的方向', '每格墙须为完整实心方块；分段施工，缺梯子或贴不住即返回剩余格'],
    parameters: ladderShaftSchema,
    code: "const ROUTINE_ID = 'install_ladder_shaft';\n" + COMMON + String.raw`
const [bx, by, bz] = params.base;
const offsets = { north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0] };
const opposite = { north: 'south', south: 'north', west: 'east', east: 'west' };
const [dx, , dz] = offsets[params.wallFace];
const facing = opposite[params.wallFace];
const air = new Set(['air', 'cave_air', 'void_air']);
const matches = b => b && b.name === 'ladder' && b.getProperties().facing === facing;
const full = b => b && b.shapes && b.shapes.some(shape => shape.length === 6
  && shape.every((coordinate, i) => coordinate === (i < 3 ? 0 : 1)));
const cells = Array.from({ length: params.height }, (_, i) => [bx, by + i, bz]);
for (let i = 0; i < cells.length; i++) {
  const stop = unsafe();
  if (stop) return finish(stop, cells.slice(i));
  const at = cells[i];
  const cur = await bot.blockAt(new Vec3(...at));
  if (!cur || (!matches(cur) && !air.has(cur.name))) return finish(cur ? 'ladder_cell_occupied' : 'ladder_cell_unobserved', cells.slice(i));
  const wallAt = [at[0] + dx, at[1], at[2] + dz];
  const wall = await bot.blockAt(new Vec3(...wallAt));
  if (!full(wall)) {
    records.push({ at, outcome: 'blocked', reason: 'no_solid_wall', wallAt });
    return finish('no_solid_wall', cells.slice(i));
  }
  if (matches(cur)) { records.push({ at, outcome: 'noop', reason: 'already_ladder' }); continue; }
  if (((counts(state) || {}).ladder || 0) < 1) return finish('missing_ladder', cells.slice(i));
  const group = await mc.do([{ skill: 'build', on: [{ at: wallAt, face: facing }], material: 'ladder',
    expect: { at, block: 'ladder' } }]);
  state = group.state;
  const interrupted = unsafe();
  if (interrupted) return finish(interrupted, cells.slice(i));
  const placed = await bot.blockAt(new Vec3(...at));
  const ok = group.done && !!matches(placed);
  records.push({ at, taskId: group.taskId, outcome: ok ? 'ok' : 'blocked', changed: ok, receipt: String(group.receipt || '').slice(0, 400) });
  if (!ok) return finish('ladder_place_failed', cells.slice(i));
}
return finish(null, []);
` },
  { id: 'bamboo_scaffold_tower', categories: ['building', 'travel'], title: '竹脚手架搭建与底座一键拆除',
    description: '用 scaffolding 分段搭设竖柱；完工落地后 mode:"teardown" 只尝试拆本连接自建、与其他结构隔离的整柱底座。',
    conditions: ['base 为本段最低脚手架格，须有实心底或已搭的竖柱支撑', '拆除须传整柱实际高度，并核对入包结果'],
    parameters: bambooScaffoldSchema,
    code: "const ROUTINE_ID = 'bamboo_scaffold_tower';\n" + COMMON + String.raw`
const [bx, by, bz] = params.base;
const cells = Array.from({ length: params.height }, (_, i) => [bx, by + i, bz]);
if (params.mode === 'teardown') {
  const stop = unsafe();
  if (stop) return finish(stop, cells);
  const group = await mc.do([{ skill: 'cleanup', tower: { base: params.base, height: params.height } }]);
  state = group.state;
  const interrupted = unsafe();
  const ok = group.done && !interrupted && group.steps && group.steps[0] && group.steps[0].outcome === 'ok';
  records.push({ at: params.base, taskId: group.taskId, outcome: ok ? 'ok' : 'blocked', changed: !!ok,
    receipt: String(group.receipt || '').slice(0, 400) });
  return finish(ok ? null : interrupted || 'teardown_unconfirmed', ok ? [] : cells);
}
const air = new Set(['air', 'cave_air', 'void_air']);
for (let i = 0; i < cells.length; i++) {
  const stop = unsafe();
  if (stop) return finish(stop, cells.slice(i));
  const at = cells[i];
  const cur = await bot.blockAt(new Vec3(...at));
  if (cur && cur.name === 'scaffolding') { records.push({ at, outcome: 'noop', reason: 'already_scaffolding' }); continue; }
  if (!cur || !air.has(cur.name)) return finish(cur ? 'scaffolding_cell_occupied' : 'scaffolding_cell_unobserved', cells.slice(i));
  if (((counts(state) || {}).scaffolding || 0) < 1) return finish('missing_scaffolding', cells.slice(i));
  const group = await mc.do([{ skill: 'build', on: [{ at: [at[0], at[1] - 1, at[2]], face: 'up' }],
    material: 'scaffolding', temporary: true, expect: { at, block: 'scaffolding' } }]);
  state = group.state;
  const interrupted = unsafe();
  if (interrupted) return finish(interrupted, cells.slice(i));
  const placed = await bot.blockAt(new Vec3(...at));
  const ok = group.done && !!placed && placed.name === 'scaffolding';
  records.push({ at, taskId: group.taskId, outcome: ok ? 'ok' : 'blocked', changed: ok, receipt: String(group.receipt || '').slice(0, 400) });
  if (!ok) return finish('scaffolding_place_failed', cells.slice(i));
}
return finish(null, []);
` },
];

/** Only preflight failures of the built-in routine contract. Execution and body failures stay distinct. */
export class WorkRoutineInputError extends Error {}

const ajv = new Ajv({ allErrors: true, strict: true });
const validators = new Map(ROUTINES.map(routine => [routine.id, ajv.compile(routine.parameters)]));

export function listWorkRoutines(category?: unknown) {
  if (category !== undefined && (typeof category !== 'string' || !(ROUTINE_CATEGORIES as readonly string[]).includes(category))) {
    throw new WorkRoutineInputError(`未知工作脚本分类；可用分类：${ROUTINE_CATEGORIES.join('、')}`);
  }
  const matched = category === undefined
    ? ROUTINES
    : ROUTINES.filter(routine => routine.categories.includes(category as RoutineCategory));
  return matched.map(({ id, categories, title, description }) => ({
    id, categories: [...categories], title, description, version: WORK_ROUTINE_VERSION,
  }));
}

export function readWorkRoutine(id: unknown) {
  const routine = ROUTINES.find(value => value.id === id);
  if (!routine) throw new WorkRoutineInputError(`未知工作脚本；用 routine:{op:"list"} 查看`);
  return { ...structuredClone(routine), version: WORK_ROUTINE_VERSION,
    sourceHash: createHash('sha256').update(routine.code).digest('hex'), limits: METHOD_LIMITS,
    control: 'existing-body-queue', automaticallyReplayed: false, supportedTransport: 'mineflayer' };
}

export function prepareWorkRoutine(id: unknown, params: unknown): MethodRequest {
  const routine = readWorkRoutine(id);
  const validate = validators.get(routine.id)!;
  if (!validate(params)) {
    // Describe the reviewed schema. Never echo arbitrary additional keys, argument values, or an inferred correction.
    const issues = (validate.errors ?? []).slice(0, 3);
    const keys = Object.keys(routine.parameters.properties ?? {});
    const extra = issues.filter(e => e.keyword === 'additionalProperties' && !e.instancePath);
    const hint = routine.id === 'camp_farm_tend' && keys.includes('maxActions')
      && extra.some(e => e.params.additionalProperty === 'maxHarvest')
      ? '不支持 maxHarvest。maxActions 限制本轮处理的总格数（含补种），不能只限制收割。'
      : extra.length ? '顶层 params 支持 ' + keys.slice(0, 16).join('、') + '。' : '';
    throw new WorkRoutineInputError(`工作脚本 ${routine.id} 参数无效：${ajv.errorsText(issues, { separator: '; ' })}。${hint}用 {routine:{op:"read",id:"${routine.id}"}} 查看参数。`);
  }
  const input = params as { items?: Array<{ item: string }>; target?: string; item?: string };
  if (input.items && new Set(input.items.map(item => item.item)).size !== input.items.length) {
    throw new WorkRoutineInputError('items 不可重复列出同一物品名');
  }
  if (routine.id === 'tame_pet' || routine.id === 'breed_pair') {
    const registry = routine.id === 'tame_pet' ? TAME_ITEMS : FEED_ITEMS;
    const items = input.target && Object.hasOwn(registry, input.target) ? registry[input.target] : [];
    if (!input.item || !items?.includes(input.item)) {
      throw new Error(`工作脚本 ${routine.id} 不会对 ${input.target} 使用 ${input.item}；先查询对应动物的可用道具`);
    }
  }
  return { name: `work:${routine.id}`, code: routine.code, params: structuredClone(params) as Record<string, unknown>,
    durationMs: METHOD_LIMITS.maxDurationMs, routine: { id: routine.id, version: WORK_ROUTINE_VERSION } };
}
