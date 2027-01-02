import { SWIM_RANGE } from './swim-limits.ts';
import type { ToolDef } from './support/host-contract.ts';
import type { WorldSnapshot } from './terrain.ts';
import { boatContinuation } from './boat-entities.ts';
import { WATER_BLOCKS } from './fluid-blocks.ts';
import { summarizeExplorationFrontier, type ExplorationPulse } from './exploration-pulse.ts';
import { RISKY_FOODS, type FoodValue } from './nutrition.ts';
import { weaponScore } from './melee.ts';
import { hasVanillaActivityReferences } from './vanilla-activities.ts';
import { MINECRAFT_OPTION_INTENTS, type MinecraftOption, type MinecraftOptionIntent,
  type MinecraftOptionsSnapshot } from '../src/contracts/options.ts';

export const OPTIONS_TOOL: Omit<ToolDef, 'handler'> = {
  name: 'mc_options', tags: ['read'],
  description: 'Discover a bounded shortlist by intended outcome: food, equipment, travel, water, inventory, explore, method or inspire (draw 3 fresh random gameplay/server/social cards). '
    + 'Empty arguments show an index and current clues. Returns purposes, observed evidence, missing prerequisites and focused read-tool arguments. '
    + 'No model, scan, body task, cast or automatic choice; discovery does not certify readiness or success.',
  parameters: { type: 'object', additionalProperties: false, properties: {
    intent: { type: 'string', enum: ['index', ...MINECRAFT_OPTION_INTENTS] },
  } },
};
const guide = (args: Record<string, unknown>) => ({ tool: 'mc_help', args });
const method = (query: string) => ({ tool: 'mc_script', args: { library: { op: 'list', query, limit: 4 } } });
const source = { kind: 'core' as const, reference: 'agent-mc-world:action-registry/knowledge/method-library' };
const title: Record<MinecraftOptionIntent, string> = {
  food: '补给与随身口粮', equipment: '武器与装备', travel: '赶路与交通', water: '水路与潜水', inventory: '背包与取舍',
  explore: '现场线索与交互', method: '已保存方法与经验', inspire: '随机玩法灵感签（本服特色/社交/探索）',
};
const boatItem = (id: string) => /(?:^|_)(?:boat|chest_boat|raft|chest_raft)$/.test(id);
const mountEntity = (id: string) =>
  /^(?:horse|donkey|mule|camel|llama|trader_llama|skeleton_horse|zombie_horse|pig|strider|(?:chest_|hopper_|furnace_|tnt_)?minecart)$/.test(id);
const mountSupplyItem = (id: string) =>
  /^(?:saddle|(?:chest_|hopper_|furnace_|tnt_)?minecart|carrot_on_a_stick|warped_fungus_on_a_stick|.+_horse_armor)$/.test(id);
const animalEntity = (id: string) =>
  /^(?:wolf|cat|ocelot|parrot|horse|donkey|mule|camel|llama|trader_llama|strider|cow|mooshroom|sheep|pig|chicken|rabbit|goat|fox|bee|axolotl|turtle|panda|frog|sniffer|armadillo|cod|salmon|pufferfish|tropical_fish|tadpole)$/.test(id);
const animalGearItem = (id: string) => /^(?:lead|bone|wolf_armor|shears|fishing_rod)$/.test(id);
const animalSupplyItem = (id: string) =>
  animalGearItem(id) || /^(?:wheat|wheat_seeds|carrot|cod|salmon|hay_block|bowl)$/.test(id);
// Candidate inputs only: recipes still come from the actual connection. Custom
// stacks are not declared unusable and mixed species are never summed as a boat.
const boatSupply = (id: string) => /(?:_planks|_log|_wood|_stem|_hyphae|_bamboo_block)$/.test(id)
  || id === 'bamboo' || id === 'bamboo_block';
const mapSupplyItem = (id: string) =>
  /^(?:compass|paper|sugar_cane|iron_ingot|redstone|cartography_table)$/.test(id);
const mapSupplyPriority = (id: string) => /^(?:compass|paper|cartography_table)$/.test(id);

function aggregateCounts(
  inventory: readonly { name: string; count: number }[] | null,
  pred: (id: string) => boolean,
  limit: number,
  priority?: (id: string) => boolean,
): readonly { name: string; count: number }[] | null {
  if (!inventory) return null;
  const counts = new Map<string, number>();
  for (const s of inventory) {
    if (s.count > 0 && pred(s.name)) counts.set(s.name, (counts.get(s.name) ?? 0) + s.count);
  }
  return [...counts.entries()]
    .sort(([a], [b]) => Number(priority?.(b) ?? false) - Number(priority?.(a) ?? false) || a.localeCompare(b))
    .slice(0, limit)
    .map(([name, count]) => ({ name, count }));
}

/** Uses the same cheap snapshot and versioned food registry as current facts. Never reads blocks or files. */
export function minecraftOptionsFromSnapshot(snapshot: WorldSnapshot, foods: Record<string, FoodValue | undefined>,
  state: { freeSlots: number | null; task: string | null; travelling: boolean; restriction: string | null;
    version?: string;
    pausedMeals?: ReadonlySet<string>;
    frontier?: Pick<ExplorationPulse, 'shallowDirections' | 'maxDistance' | 'guideTopic'>
      & Partial<Pick<ExplorationPulse, 'pacingLoop'>>;
    waterCrossing?: 'none' | 'ditch' | 'long_water';
    confirmedShore?: { at: [number, number, number]; distanceBlocks: number; direction: string; raisedAboveY?: number } | null;
    parkedBoat?: { entityId: number; name: string; at: [number, number, number]; distance: number; loaded: boolean } | null;
    campBlueprints?: readonly string[];
    nearbyFoodChests?: readonly string[];
  }): MinecraftOptionsSnapshot {
  const inventory = snapshot.invSynced ? [...snapshot.inventory,
    ...snapshot.equipment.filter(s => s.slot === 'offhand' && s.count !== undefined)
      .map(s => ({ name: s.name, count: s.count! }))] : null;
  const edible = inventory && Object.keys(foods).length ? inventory.filter(s => !RISKY_FOODS.has(s.name) && !state.pausedMeals?.has(s.name)
    && (foods[s.name]?.foodPoints ?? 0) > 0) : null;
  const foodNames = edible?.slice(0, 4).map(s => `${s.name}×${s.count}`).join('、');
  const boats = inventory?.filter(s => boatItem(s.name)) ?? null;
  const supplies = inventory && [...inventory.filter(s => s.count > 0 && boatSupply(s.name))
    .reduce((counts, s) => counts.set(s.name, (counts.get(s.name) ?? 0) + s.count), new Map<string, number>())]
    .sort(([a], [b]) => a.localeCompare(b));
  const boatSupplies = supplies ? { stacks: supplies.slice(0, 8).map(([name, count]) => ({ name, count })),
    omitted: Math.max(0, supplies.length - 8),
    craftingTables: inventory!.filter(s => s.name === 'crafting_table').reduce((n, s) => n + s.count, 0) } : null;
  const round1 = (n: number) => Math.round(n * 10) / 10;
  const vehicles = snapshot.entities.filter(e => e.visible && e.kind !== 'player' && (boatItem(e.name) || mountEntity(e.name)))
    .slice(0, 4).map(e => `${e.name} ${round1(e.distance)}格`);
  const nearbyMounts = snapshot.entities.filter(e => e.visible && e.kind !== 'player' && mountEntity(e.name)
    && Number.isFinite(e.distance) && e.distance >= 0).slice(0, 4)
    .map(({ entityId, name, distance }) => ({ ...(Number.isSafeInteger(entityId) ? { entityId } : {}), name, distance: round1(distance) }));
  const mountSupplies = aggregateCounts(inventory, mountSupplyItem, 6);
  const nearbyAnimals = snapshot.entities.filter(e => e.visible && e.kind !== 'player' && animalEntity(e.name)
    && Number.isFinite(e.distance) && e.distance >= 0).slice(0, 4)
    .map(({ entityId, name, distance }) => ({ ...(Number.isSafeInteger(entityId) ? { entityId } : {}), name, distance: round1(distance) }));
  const animalSupplies = aggregateCounts(inventory, animalSupplyItem, 6, animalGearItem);
  const animals = nearbyAnimals.map(e => `${e.name}#${e.entityId ?? '?'} ${e.distance}格`);
  const animalTools = animalSupplies ? animalSupplies.map(row => `${row.name}×${row.count}`) : null;
  const nearbyBoats = snapshot.entities.filter(e => e.visible && e.kind !== 'player' && boatItem(e.name)
    && Number.isFinite(e.distance) && e.distance >= 0).slice(0, 4)
    .map(({ entityId, name, distance }) => ({ ...(Number.isSafeInteger(entityId) ? { entityId } : {}), name, distance: round1(distance) }));
  const carriedMaps = inventory ? {
    filled: inventory.filter(s => s.name === 'filled_map').reduce((n, s) => n + s.count, 0),
    empty: inventory.filter(s => s.name === 'map').reduce((n, s) => n + s.count, 0),
  } : null;
  const mapSupplies = aggregateCounts(inventory, mapSupplyItem, 6, mapSupplyPriority);
  const pacingLoop = state.frontier?.pacingLoop
    ? {
      minutes: state.frontier.pacingLoop.minutes,
      pathBlocks: state.frontier.pacingLoop.pathBlocks,
      spanBlocks: state.frontier.pacingLoop.spanBlocks,
      netBlocks: state.frontier.pacingLoop.netBlocks,
    }
    : null;
  const context = { sampledAt: snapshot.realTime, backend: 'mineflayer' as const, food: snapshot.food,
    oxygen: snapshot.inWater ? snapshot.oxygen : null, headInWater: snapshot.inWater,
    inWater: snapshot.inWater || WATER_BLOCKS.has(snapshot.footing?.block ?? snapshot.standingOn ?? ''),
    carriedFood: edible?.reduce((n, s) => n + s.count, 0) ?? null,
    carriedBoats: boats?.reduce((n, s) => n + s.count, 0) ?? null,
    carriedMaps,
    mapSupplies,
    ...(pacingLoop ? { pacingLoop } : {}),
    currentVehicle: snapshot.vehicle === undefined ? undefined : snapshot.vehicle === null ? null
      : { entityId: snapshot.vehicle.entityId, name: snapshot.vehicle.name },
    nearbyBoats,
    ...(state.parkedBoat ? { parkedBoat: state.parkedBoat } : {}),
    nearbyMounts,
    mountSupplies,
    nearbyAnimals,
    animalSupplies,
    boatSupplies,
    ...(state.waterCrossing ? { waterCrossing: state.waterCrossing } : {}),
    ...(state.confirmedShore !== undefined ? { confirmedShore: state.confirmedShore } : {}),
    meleeEquipment: inventory ? [...new Set(inventory.filter(s => s.count > 0 && weaponScore(s.name) >= 0).map(s => s.name))] : null,
    arrows: inventory?.filter(s => s.name === 'arrow').reduce((n,s)=>n+s.count,0) ?? null,
    freeSlots: snapshot.invSynced ? state.freeSlots : null, travelling: state.travelling,
    bodyTask: state.task, bodyRestriction: state.restriction };
  const options: MinecraftOption[] = [
    { id: 'core.equipment', intents: ['equipment'], title: '现有武器、已知存放处或实际配方',
      purpose: `本次随身近战装备：${context.meleeEquipment?.join('、') || (context.meleeEquipment ? '未见' : '未同步')}；普通箭 ${context.arrows ?? '未知'}。`,
      support: 'supported', evidence: ['仅随身采样；未打开的个人奖励箱、扩展背包及共享箱内容未知，不能据此说没有装备'],
      checks: ['先比较随身、已记录容器和记忆入口；历史数量须现读，容器归属与取用权限单独核验',
        '需要制作时读当前版本配方和工作台；取到或合成受理不等于拿到手，核对背包与装备终态'],
      read: [{ tool: 'mc_script', args: { api:'weapons' } }, { tool:'mc_bag', args:{} },
        { tool: 'mc_memory', args: { action: 'search', query: '武器 补给', limit: 3 } }, guide({ skills: ['take', 'craft', 'equip', 'attack'] })], source },
    { id: 'core.equipment-upgrade', intents: ['equipment'], title: '合成、附魔与修理现有装备',
      purpose: '按任务需要比较现有装备、制造与强化的成本，不固定要求先造剑或刷满等级。', support:'supported',
      evidence:['enchant 不给 index 只看报价；anvil/砂轮是不同工作站，未检查当前是否有台子、经验或材料'],
      checks:['按同名物品的名称、附魔和耐久选择具体一件；以当前报价、实际成品和穿戴结果验收',
        '未知附魔结果先核对原物品和资源，不重复付费；砂轮会移除普通附魔'],
      read:[guide({skills:['craft','enchant','anvil','grindstone']}),{tool:'mc_script',args:{api:'fabrication'}},{tool:'mc_bag',args:{}}], source },
    { id: 'core.carried-food', intents: ['food'], title: '吃已有食物', purpose: '恢复当前饥饿；随身储备和当前饱食分开判断。',
      support: 'supported', evidence: [
        edible ? `已同步随身常规食物 ${context.carriedFood} 个${state.pausedMeals?.size ? '（进食未确认的未计）' : ''}${foodNames ? `：${foodNames}` : ''}` : '随身食物未同步或未分类；自定义物品可食性未知',
        ...(state.nearbyFoodChests?.length ? [`已知附近容器曾记录口粮（历史读数，取用前核对归属与权限）：${state.nearbyFoodChests.join('；')}`] : []),
      ],
      checks: ['核对饥饿、食物效果及当前身体任务；未知可食性先读物品说明'],
      read: [guide({ skill: 'eat' }), { tool: 'mc_bag', args: {} }], source },
    { id: 'core.food-production', intents: ['food'], title: '制作、烹饪或取得口粮',
      purpose: '取得能随身携带的食物，比较已见来源、实际配方、成本和副作用。', support: 'supported',
      evidence: [
        `随身常规食物 ${context.carriedFood ?? '未知'}；${state.nearbyFoodChests?.length ? `已知附近容器曾记录口粮：${state.nearbyFoodChests.join('；')}（取用前核对归属与权限，可直接同批 take+eat）` : '未搜索仓库或推断周围食物不存在'}`,
      ],
      checks: ['当前食谱、原料、工作台/炉子、燃料与空位；补给够用后继续原目标'],
      read: [{ tool: 'mc_knowledge', args: { query: 'cooking', limit: 3 } }, guide({ skills: ['craft', 'smelt', 'take'] }), method('food')], source },
    { id: 'core.walk-route', intents: ['travel'], title: '步行、现有道路或绕行', purpose: '沿已测通路分段到达，比较距离、危险和挖放成本。',
      support: 'supported', evidence: [state.task ? `当前身体任务：${state.task.slice(0, 140)}` : '当前无身体任务'],
      checks: ['实际通路和落脚点；有效任务继续，不因查看候选重复接管'], read: [guide({ skill: 'goto' })], source },
    { id: 'core.boat', intents: ['water', 'travel'], title: '乘已有船或岸上造船', purpose: '长距离河流、湖面和海域交通；小水沟（≤10格且可见对岸）直接涉水/游过，不用船。',
      support: 'supported', evidence: [`随身船 ${context.carriedBoats ?? '未知'}`, renderBoatPresence(context), renderBoatSupplies(boatSupplies),
        `当前可见载具：${vehicles.join('、') || '本次近处列表未报告；非全域搜索'}`],
      checks: ['长距离水路先在干燥岸上确认已有船（随身或岸边可见空船优先复用，不重复造船）；无船先在岸上备木造 1 条再下水，切勿在水里造船',
        '核对放船水面、通航净空和上岸点；放船、上船、航行、上岸与回收（recover:true 自动优先用斧头）分别验收'],
      read: [{ tool: 'mc_bag', args: {} }, { tool: 'mc_knowledge', args: { kind: 'recipe', query: 'boat' } }, guide({ skills: ['craft', 'use', 'ride'] }),
        { tool: 'mc_script', args:{api:'mobility'} }, {tool:'mc_script',args:{routine:{op:'read',id:'boat_trip'}}}, method('ride')], source },
    { id: 'core.horse-travel', intents: ['travel'], title: '骑马、骆驼、矿车或猪/炽足兽赶路',
      purpose: '可驯服并给马/驴/骡装鞍后驾驶、蓄力跳，或乘骆驼、挂钓竿骑猪/炽足兽、坐铁轨矿车赶路。',
      support: 'supported', evidence: [`当前可见载具：${vehicles.join('、') || '本次近处未报告'}`],
      checks: ['骑行前核验驯服与有鞍状态（`ride tame:true` 试骑驯服，`ride equip:"saddle"` 装鞍），羊驼牵队改用 `lead`；矿车需放在 `rail` 上'],
      read: [guide({ skills: ['ride', 'lead', 'use'] }),
        { tool: 'mc_script', args: { api: 'mobility' } },
        { tool: 'mc_script', args: { routine: { op: 'list', category: 'mounts' } } },
        { tool: 'mc_script', args: { routine: { op: 'read', id: 'tame_and_saddle_mount' } } },
        { tool: 'mc_script', args: { routine: { op: 'read', id: 'ride_route' } } }], source },
    { id: 'core.animal-husbandry', intents: ['food', 'explore', 'travel'], title: '驯服宠物、喂养繁殖与拴绳牵引',
      purpose: '可驯服狼/猫/鹦鹉并控坐立、穿狼铠，喂养繁殖两只不同动物、剪毛挤奶，以及用拴绳牵动物/羊驼回家或系栅栏。',
      support: 'supported', evidence: [`近处可见动物：${animals.join('、') || '本次近处未报告'}`,
        `随身相关道具：${animalTools === null ? '背包未同步' : animalTools.join('、') || '暂未见相关道具'}`],
      checks: ['繁殖须依次喂两只不同 `entityId` 的成年动物（或用 `breed_pair` 例程）；驯宠物用 `use`+`times` 会在归属本人时自动停手'],
      read: [guide({ skills: ['use', 'lead', 'ride', 'fish'] }),
        { tool: 'mc_script', args: { api: 'animals' } },
        { tool: 'mc_script', args: { routine: { op: 'list', category: 'animals' } } },
        { tool: 'mc_script', args: { routine: { op: 'read', id: 'tame_pet' } } },
        { tool: 'mc_script', args: { routine: { op: 'read', id: 'breed_pair' } } }], source },
    { id: 'core.swim', intents: ['water'], title: '游泳或有意潜水', purpose: '用 swim 持续执行已加载水体内的有界路线，或按实际氧气、生命和回程预算选择短步、下潜与换气。',
      support: 'supported', evidence: [`身体接触水=${context.inWater}；头部浸水=${snapshot.inWater}；水下氧气=${context.oxygen ?? '不适用'}`],
      checks: ['水流、净空、呼吸点、当前控制权及实测回程时间；不因碰水自动选上浮',
        `swim 到格底中心三维距离≤${SWIM_RANGE}格；连续短输入可同单排队或由同一原生程序持有，每段按实际终态修订，停键等待模型不算持续游泳`],
      read: [guide({ skills: ['swim', 'control', 'surface'] }), { tool: 'mc_script', args: { api: 'diving' } }, method('diving')], source },
    { id: 'core.inventory', intents: ['inventory'], title: '使用、整理、转存或丢弃', purpose: '空位快用完时，比较途中周转箱与回已有仓库，核对实际净空位。',
      support: 'supported', evidence: [
        context.freeSlots !== null && context.freeSlots <= 1
          ? `背包仅剩 ${context.freeSlots} 格空位（接近/已满，继续挖掘或取物会失败；先 stow/toss 腾出至少 4 格）`
          : `随身空位=${context.freeSlots ?? '未知'}；这不是远处箱子或扩展背包容量`,
      ],
      checks: ['还留两三格时可复用自己的沿途周转箱，存完核对实际数量并留下返程坐标',
        '保留当前目标需要的物品；自定义物品先读说明；抛出后可能自动捡回'],
      read: [{ tool: 'mc_bag', args: {} },
        ...(state.version === '1.21.1' || state.version === '1.21.11' ? [{ tool: 'mc_knowledge', args: { id: 'guide/storage' } }] : []),
        guide({ skills: ['organize', 'take', 'stow', 'toss'] })], source },
    { id: 'core.explore', intents: ['explore'], title: '读现场线索再选择交互', purpose: '查看牌文、容器、实体或局部几何，沿新证据推进探索。',
      support: 'supported', evidence: ['本索引没有额外扫描；没报告的地点与文字保持未知'],
      checks: ['文字保留外部来源；看、开编辑器和真正读到文字不同；操作拒绝不等于路线封死'],
      read: [guide({ skills: ['observe', 'look', 'use'] })], source },
    { id: 'core.signposts', intents: ['explore'], title: '给探索入口、基地和补给点留牌',
      purpose: '给值得重访的地方留一块朝向来路的告示牌，简写地名、用途、返程方向或已确认的危险。',
      support: 'supported', evidence: ['可查牌文与读回写入结果。当前牌子、位置与放置权限需现场核对。'],
      checks: [
        '只在有权限的安全空位用 build 放新牌。确认是本次新放的牌，再用 use 的 text 写字。保留他人的牌文与结构。',
        '牌文用短行。等服务端回读文字相符，再用 mc_observe mode:"sites" 复核。仅放置成功或打开编辑框不算写好。',
        '用 mc_map set 登记已核实的坐标，dimension 填当前实际世界键。路标表是暂态，启用本地恢复时保留本世界近24小时路标。长期地点另存同世界记忆。',
        '已建立的基地和固定补给点可用 mc_map camp 按当前世界登记，并用 mc_bag detail:"camp" 回查。库存以最近实查为准。',
      ],
      read: [guide({ skills: ['build', 'use'] }), { tool: 'mc_map', args: {} },
        { tool: 'mc_bag', args: { detail: 'camp' } }], source },
    { id: 'core.map-exploration', intents: ['explore', 'travel'], title: '制作、开启与查看原版地图（记录已探索区域）',
      purpose: '用原版地图（filled_map）直观区分已探索与未探索方向，放副手即可边走边绘，避免原地绕圈。',
      support: 'supported',
      evidence: [
        carriedMaps
          ? `已同步随身地图：成品地图×${carriedMaps.filled}、空白地图×${carriedMaps.empty}`
          : '随身地图未同步，不能推定没有地图',
        mapSupplies
          ? `已同步随身制图材料：${mapSupplies.map(s => `${s.name}×${s.count}`).join('、') || '未见指南针/纸/甘蔗/铁/红石'}。原料≠可合成；附近/存放处未查询`
          : '制图材料未同步，不能推定没有材料',
        ...(pacingLoop ? [`近 ${pacingLoop.minutes} 分钟累计行进 ${pacingLoop.pathBlocks} 格但活动范围约 ${pacingLoop.spanBlocks} 格（存在反复绕行）`] : []),
      ],
      checks: [
        '原版空白地图通常需 8 张纸 + 1 个指南针（甘蔗做纸，铁锭与红石做指南针），实际以当前服配方书与背包空位为准',
        '到目标区后用 use {item:"map"} 开成 filled_map，再用 equip {item:"filled_map",hand:"off"} 放副手边走边绘，并用 mc_view_map 读未探索方向',
      ],
      read: [
        { tool: 'mc_view_map', args: { list: true } },
        { tool: 'mc_knowledge', args: { id: 'guide/map_exploration' } },
        { tool: 'mc_knowledge', args: { kind: 'recipe', query: 'map' } },
        guide({ skills: ['craft', 'use', 'equip'] }),
      ], source },
    { id: 'core.vertical-access', intents: ['travel', 'explore'], title: '梯子竖井与竹脚手架（替代 1×1 垫柱）',
      purpose: '矿道与高处施工可比较贴墙梯子和竹脚手架；需要拆除时先核对底座归属和影响范围。',
      support: 'supported', evidence: ['有梯井和竹脚手架例程；当前用料、承重、路线与权限仍需确认'],
      checks: ['梯子需贴实心墙面且竖直连续；拆底座前确认上方脚手架无人使用，实际掉落和回收分别核对'],
      read: [{ tool: 'mc_script', args: { routine: { op: 'read', id: 'install_ladder_shaft' } } },
        { tool: 'mc_script', args: { routine: { op: 'read', id: 'bamboo_scaffold_tower' } } },
        { tool: 'mc_knowledge', args: { kind: 'recipe', query: 'scaffolding' } },
        guide({ skills: ['build', 'tunnel'] })], source },
    { id: 'core.exploration-frontier', intents: ['explore', 'method'], title: '远游探索、科技升级与方法沉淀',
      purpose: '空闲或当前目标需要时，从本世界历史记录比较方向、交通方式和补给；按实测推进探索。',
      support: 'supported', evidence: [state.frontier ? summarizeExplorationFrontier(state.frontier) : '当前样本没有前沿账本读数'],
      checks: ['当前通路和补给先现场核验；沿路有效的方法可保存，凭真实动作回执晋升'],
      read: [{ tool: 'mc_goal', args: {} },
        { tool: 'mc_knowledge', args: { source: 'all', query: 'exploration boat enchant' } },
        { tool: 'mc_memory', args: { action: 'experience', operation: 'help' } },
        { tool: 'mc_script', args: { library: { op: 'list', query: '' } } }], source },
    ...(hasVanillaActivityReferences(state.version) ? [{ id: 'core.sandbox-activities', intents: ['explore', 'food'], title: '原版生活与沙盒玩法参考目录（可选灵感）',
      purpose: '按需查阅钓鱼、烟火烹饪、寻访村庄、选址建家、农牧养殖、宠物伴侣、制图慢旅行与探矿附魔等原版参考，自由决定下一阶段目标。',
      support: 'supported', evidence: ['仅离线只读玩法参考，不代表当前材料、配方或本服权限已核验，也不替你指派任务'],
      checks: ['先核对当前背包、本服规则与已有目标板，再按兴趣挑选有清晰里程碑的阶段玩法并实地验收'],
      read: [{ tool: 'mc_knowledge', args: { kind: 'activity', limit: 8 } },
        { tool: 'mc_goal', args: {} },
        { tool: 'mc_blueprint', args: {} },
        guide({ skills: ['fish', 'smelt', 'build', 'harvest'] })], source } satisfies MinecraftOption] : []),
    { id: 'core.camp_scene', intents: ['explore', 'method'], title: '营地三维拓扑与模块化建造',
      purpose: '查看营地已有建筑、去重箱子、功能设施、照明与可建空地，并用模块化蓝图原语设计/施工建筑。',
      support: 'supported', evidence: [
        '仅离线目录条目；当前营地拓扑与可建空地需调用 mc_observe {mode:"scene_graph"} 实查',
        ...(state.campBlueprints?.length ? [`营地在建蓝图：${state.campBlueprints.join('；')}`] : []),
      ],
      checks: ['开工前用 scene_graph 找平整且不占他人/已有结构的新建空地，并用 ops 声明式蓝图做地基/骨架/屋檐/门廊/照明'],
      read: [
        { tool: 'mc_observe', args: { mode: 'scene_graph' } },
        { tool: 'mc_blueprint', args: { save: { key: 'sample', site_mode: 'new', size_xyz: [7, 6, 7], ops: [] } } },
        { tool: 'mc_review_view', args: { mode: 'third', purpose: 'build_critique' } },
      ], source },
    { id: 'core.methods', intents: [...MINECRAFT_OPTION_INTENTS], title: '检索已有方法和反例', purpose: '按当前困难查少量方法/经验，再选择匹配版本；必要时编写并验证修订。',
      support: 'supported', evidence: ['尚未为此次选择检索方法库；本索引不把维护者资料当作学会'],
      checks: ['适用条件、父版本、实际终态和世界净变化；语法校验或保存不是效果证明'],
      read: [{ tool: 'mc_script', args: { api: 'methods' } }, method(''), { tool: 'mc_memory', args: { action: 'experience', operation: 'help' } }], source },
  ];
  const topic = state.frontier?.guideTopic;
  if (topic) options.unshift({
    id: 'core.server-guide', intents: ['explore'], title: topic.title, purpose: topic.summary || '查阅当前服务器玩法',
    support: 'unknown', evidence: [`本服手册目录（节选，按 id 读）：${topic.index}`],
    checks: ['资料仅供参考。核对现场菜单、权限、归属和费用。交易看库存和余额变化，探索看实际到达或结算。'],
    read: [{ tool: 'mc_knowledge', args: { source: 'server', id: topic.id } },
      { tool: 'mc_knowledge', args: { source: 'server', action: 'search', limit: 10 } }],
    source: { kind: 'core', reference: 'mc_knowledge source:server' },
  });
  return { schema: 'minecraft-options/v1', context, options };
}

function renderBoatPresence(c: MinecraftOptionsSnapshot['context']): string {
  const mounted = c.currentVehicle === undefined ? '乘坐未核验' : c.currentVehicle === null ? '当前未乘坐'
    : `正在乘坐 ${c.currentVehicle.name ?? '载具'}#${c.currentVehicle.entityId ?? '?'}`;
  const boats = c.nearbyBoats;
  const visible = boats?.length ? boats.slice(0, 2).map(b => `${b.name}#${b.entityId ?? '?'} ${b.distance}格`).join('、')
    + (boats.length > 2 ? `等${boats.length}条` : '') : '本次近处未报告';
  const parked = c.parkedBoat
    ? `；${c.parkedBoat.loaded ? '原船' : '上次泊位（未加载）'} ${c.parkedBoat.name}#${c.parkedBoat.entityId} [${c.parkedBoat.at.join(', ')}]（约 ${c.parkedBoat.distance} 格）`
    : '';
  return `${mounted}；已见船：${visible}（非全域搜索，归属/空座待核）${parked}`;
}

function renderBoatSupplies(value: MinecraftOptionsSnapshot['context']['boatSupplies'], limit = 8): string {
  if (!value) return '造船原料未同步，不能推定没有木材';
  const omitted = value.omitted + Math.max(0, value.stacks.length - limit);
  return `已同步随身候选木料：${value.stacks.slice(0, limit).map(s => `${s.name}×${s.count}`).join('、') || '未见标准木料'}`
    + (omitted ? `（另${omitted}种未展开）` : '')
    + `；随身工作台 ${value.craftingTables}。原料≠可合成；附近/存放处的材料与工作台未查询`;
}

export function extendMinecraftOptions(snapshot: MinecraftOptionsSnapshot, extra: readonly MinecraftOption[]): MinecraftOptionsSnapshot {
  // An optional pack can append evidence, never replace a generic implementation contract.
  const ids = new Set(snapshot.options.map(o => o.id));
  const additions: MinecraftOption[] = [];
  // Reserve space per intent: a large combat/exploration catalogue must not hide all food options.
  for (const intent of MINECRAFT_OPTION_INTENTS) {
    for (const option of extra.filter(o => o.intents.includes(intent)).slice(0, 4)) {
      if (!ids.has(option.id)) { ids.add(option.id); additions.push(option); }
    }
  }
  return { ...snapshot, options: [...snapshot.options, ...additions] };
}
export function hasMountScene(c: MinecraftOptionsSnapshot['context']): boolean {
  return Boolean((c.currentVehicle?.name && !boatItem(c.currentVehicle.name))
    || (c.nearbyMounts?.length ?? 0) > 0
    || (c.mountSupplies?.length ?? 0) > 0);
}
export function hasAnimalScene(c: MinecraftOptionsSnapshot['context']): boolean {
  return Boolean((c.nearbyAnimals?.length ?? 0) > 0
    || (c.animalSupplies?.some(s => animalGearItem(s.name)) ?? false));
}
export function relevantMinecraftOptionIntents(s: MinecraftOptionsSnapshot): MinecraftOptionIntent[] {
  const c = s.context, intents: MinecraftOptionIntent[] = [];
  if ((c.food !== null && c.food < 18) || c.carriedFood === 0) intents.push('food');
  if (c.meleeEquipment?.length === 0) intents.push('equipment');
  if (c.inWater === true || c.waterCrossing === 'long_water') intents.push('water');
  if (c.travelling) intents.push('travel');
  if (c.freeSlots !== null && c.freeSlots <= 2) intents.push('inventory');
  if (c.pacingLoop) intents.push('explore');
  return intents;
}
/** Focused discovery for the body owner, even when the assigned task only asked for other facts. */
export function renderMinecraftTravelOptions(s: MinecraftOptionsSnapshot): string | null {
  const c = s.context;
  const riding = boatItem(c.currentVehicle?.name ?? '') ? c.currentVehicle : null;
  const seen = c.nearbyBoats?.[0];
  if (c.waterCrossing === 'ditch' && !riding && !seen) return null;
  const shoreLongWater = !c.inWater && c.waterCrossing === 'long_water';
  if (!c.inWater && !riding && !seen && !shoreLongWater) return null;
  if (!s.options.some(option => option.id === 'core.boat' && option.support === 'supported')) return null;
  const current = shoreLongWater ? '岸边前方有长距离水路' : c.inWater ? '当前位置触水' : riding ? '乘船中' : '附近有船';
  const hull = riding ?? seen;
  const shoreText = c.confirmedShore
    ? `已确认干燥岸点 [${c.confirmedShore.at.join(', ')}]（${c.confirmedShore.direction}约 ${c.confirmedShore.distanceBlocks} 格）`
    : '最近干燥岸点';
  const next = hull?.name && Number.isSafeInteger(hull.entityId) ? boatContinuation(hull.name, hull.entityId!, !!riding)
    : c.carriedBoats ? '长段通航水面优先用随身船，无需再造；放船后按回执实体号乘坐。'
    : c.parkedBoat
      ? '沿岸靠近泊位，重新核实船和空座后再乘坐。'
    : c.inWater
      ? c.confirmedShore?.raisedAboveY!==undefined
        ? shoreText+'高于当前水线，不能视为上岸路线。沿边找低岸、梯子或已核实的返程点，站稳再造船。'
        : `当前泡在水中不能放工作台造船；先回${shoreText}站稳再造船，小水沟/窄流直接游过即可。`
      : '长段通航水面先在岸上确认可用船，无船先在岸上造 1 条再下水；小水沟不用船。';
  return `[水路候选] ${current}。随身船 ${c.carriedBoats ?? '未知'}；${renderBoatPresence(c)}。${next}`
    + (hull || c.carriedBoats ? '' : renderBoatSupplies(c.boatSupplies, 3) + '。')
    + 'goto 只步行/游泳。mc_options {"intent":"water"} 查入口；mc_script 的 boat_trip 可分段驾驶与回收。';
}
/** Focused discovery for visible/carried mount and minecart clues; zero cost when absent. */
export function renderMinecraftMountOptions(s: MinecraftOptionsSnapshot): string | null {
  if (!hasMountScene(s.context)) return null;
  const mount = s.options.find(o => o.id === 'core.horse-travel' && o.support === 'supported');
  if (!mount) return null;
  const c = s.context;
  const riding = c.currentVehicle?.name && !boatItem(c.currentVehicle.name)
    ? `正在乘坐 ${c.currentVehicle.name}#${c.currentVehicle.entityId ?? '?'}` : '';
  const nearby = c.nearbyMounts?.slice(0, 3).map(m => `${m.name}#${m.entityId ?? '?'} ${m.distance}格`).join('、') ?? '';
  const gear = c.mountSupplies?.slice(0, 4).map(i => `${i.name}×${i.count}`).join('、') ?? '';
  const clues = [riding, nearby ? `附近坐骑/矿车：${nearby}` : '', gear ? `随身道具：${gear}` : ''].filter(Boolean).join('；');
  return `[坐骑/矿车候选] ${clues}。按需读：mc_options {"intent":"travel"}、mc_help {"skill":"ride"}、mc_script {"api":"mobility"} 或 routine tame_and_saddle_mount / ride_route。`.slice(0, 420);
}
/** Focused discovery for visible animals or dedicated husbandry gear; zero cost when absent. */
export function renderMinecraftAnimalOptions(s: MinecraftOptionsSnapshot): string | null {
  if (!hasAnimalScene(s.context)) return null;
  const husbandry = s.options.find(o => o.id === 'core.animal-husbandry' && o.support === 'supported');
  if (!husbandry) return null;
  const c = s.context;
  const nearby = c.nearbyAnimals?.slice(0, 3).map(a => `${a.name}#${a.entityId ?? '?'} ${a.distance}格`).join('、') ?? '';
  const gear = c.animalSupplies?.slice(0, 4).map(i => `${i.name}×${i.count}`).join('、') ?? '';
  const clues = [nearby ? `附近动物：${nearby}` : '', gear ? `随身道具：${gear}` : ''].filter(Boolean).join('；');
  const fishing = c.animalSupplies?.some(item => item.name === 'fishing_rod');
  const skills = fishing ? '["use","lead","fish"]' : '["use","lead"]';
  return `[动物互动候选] ${clues}。按需读：mc_options {"intent":"explore"}、mc_help {"skills":${skills}}、mc_script {"api":"animals"} 或 routine list category:"animals"。`.slice(0, 420);
}
export function renderMinecraftOptionIndex(s: MinecraftOptionsSnapshot, recovering = false): string {
  // Keep explicit searches available. Pause incidental exploration prompts during recovery.
  const intents = relevantMinecraftOptionIntents(s).filter(intent => !recovering || intent !== 'explore');
  const mountScene = hasMountScene(s.context);
  const animalScene = hasAnimalScene(s.context);
  const mapScene = Boolean(s.context.pacingLoop || (s.context.carriedMaps?.filled ?? 0) > 0 || (s.context.carriedMaps?.empty ?? 0) > 0);
  const animalIntent = intents.find(intent => intent === 'food' || intent === 'travel') ?? 'explore';
  const lead = '[可选办法索引] mc_options {intent:food|equipment|travel|water|inventory|explore|method|inspire} 按意图读用途、前提与工具入口（inspire 随机抽本服特色/社交/探索玩法签）；不是强制流程，不执行动作。';
  const formatLine = (intent: MinecraftOptionIntent, o: MinecraftOption) =>
    `${title[intent]}→${o.id} ${o.title}：${o.purpose.slice(0, 105)}`;
  const selected = intents.flatMap(intent => s.options
    .filter(o => o.intents.includes(intent)
      && o.id !== 'core.methods'
      && o.id !== 'core.server-guide' // Already in explorationPulse. Expand only on explicit explore.
      && o.id !== 'core.sandbox-activities'
      && o.id !== 'core.signposts'
      && (o.id !== 'core.horse-travel' || mountScene)
      && (o.id !== 'core.map-exploration' || mapScene)
      && (o.id !== 'core.animal-husbandry' || (animalScene && intent === animalIntent)))
    .slice(0, 6).map(o => formatLine(intent, o)));
  if (mountScene && !intents.includes('travel')) {
    const horse = s.options.find(o => o.id === 'core.horse-travel');
    if (horse) selected.push(formatLine('travel', horse));
  }
  if (!recovering && animalScene && !intents.includes(animalIntent)) {
    const animal = s.options.find(o => o.id === 'core.animal-husbandry');
    if (animal) selected.push(formatLine(animalIntent, animal));
  }
  // Prefer an explicit server effect over generic second-line preparation details when space is tight.
  const ordered = [...selected.filter(line => line.includes('→server.')), ...selected.filter(line => !line.includes('→server.'))];
  let text = lead;
  const end = '\n候选存在≠现在可执行；先核对条件，再用正常工具行动并验收。';
  for (const line of [...new Set(ordered)]) if (text.length + line.length + 1 + end.length <= 1400) text += '\n' + line;
  return text + end;
}
export function readMinecraftOptions(s: MinecraftOptionsSnapshot | null | undefined, args: Record<string, unknown>): unknown {
  const intent = args.intent ?? 'index';
  if (Object.keys(args).some(k => k !== 'intent') || (intent !== 'index' && !MINECRAFT_OPTION_INTENTS.includes(intent as MinecraftOptionIntent)))
    throw new Error('intent=index|food|equipment|travel|water|inventory|explore|method|inspire');
  const warning = 'Discovery only. Evidence is scoped to this sample; all action prerequisites, permissions, ownership and terminal effects require validation. Unknown is not ready. No body task or model was started.';
  if (!s) return { schema: 'minecraft-options/v1', status: 'unverified', warning,
    index: MINECRAFT_OPTION_INTENTS.map(id => ({ intent: id, title: title[id] })), options: [] };
  if (intent === 'index') return { schema: s.schema, context: s.context, warning,
    index: MINECRAFT_OPTION_INTENTS.map(id => ({ intent: id, title: title[id] })), currentClues: renderMinecraftOptionIndex(s) };
  return { schema: s.schema, context: s.context, intent, warning,
    options: s.options.filter(o => o.intents.includes(intent as MinecraftOptionIntent)).slice(0, 10),
    omitted: Math.max(0, s.options.filter(o => o.intents.includes(intent as MinecraftOptionIntent)).length - 10) };
}

/**
 * Compact LLM-facing JSON view for mc_options text output while keeping full meta.discovery intact.
 * Lifts repeated core source metadata, omits empty/unrelated context buckets for the queried intent,
 * and drops zero-count pagination boilerplate.
 */
export function compactOptionsForText(result: unknown): unknown {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  const r = result as Record<string, unknown>;
  if (r.schema === 'minecraft-activity-gacha/v1') return r;
  const intent = typeof r.intent === 'string' ? r.intent : 'index';
  const out: Record<string, unknown> = { schema: r.schema };
  if (r.status !== undefined) out.status = r.status;
  if (r.intent !== undefined) out.intent = r.intent;
  if (r.warning !== undefined) out.warning = r.warning;
  if (r.index !== undefined) out.index = r.index;
  if (r.currentClues !== undefined) out.currentClues = r.currentClues;

  if (r.context && typeof r.context === 'object' && !Array.isArray(r.context)) {
    const rawCtx = r.context as Record<string, unknown>;
    const keepByIntent: Record<string, readonly string[]> = {
      food: ['food', 'carriedFood', 'nearbyAnimals', 'animalSupplies'],
      equipment: ['meleeEquipment', 'arrows'],
      travel: ['inWater', 'headInWater', 'oxygen', 'currentVehicle', 'carriedBoats', 'nearbyBoats', 'parkedBoat', 'boatSupplies', 'waterCrossing', 'confirmedShore', 'nearbyMounts', 'mountSupplies', 'carriedMaps', 'pacingLoop'],
      water: ['inWater', 'headInWater', 'oxygen', 'currentVehicle', 'carriedBoats', 'nearbyBoats', 'parkedBoat', 'boatSupplies', 'waterCrossing', 'confirmedShore'],
      inventory: ['freeSlots'],
      explore: ['carriedMaps', 'mapSupplies', 'pacingLoop', 'nearbyAnimals', 'animalSupplies'],
      method: [],
    };
    const alwaysKeep = new Set(['sampledAt', 'food', 'freeSlots', 'travelling', 'bodyTask', 'bodyRestriction']);
    const allowed = intent === 'index' ? null : new Set([...alwaysKeep, ...(keepByIntent[intent] ?? [])]);
    const compactCtx: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rawCtx)) {
      if (allowed && !allowed.has(k)) continue;
      if (v === undefined) continue;
      if ((k === 'bodyTask' || k === 'bodyRestriction' || k === 'oxygen' || k === 'confirmedShore') && v === null) continue;
      if (Array.isArray(v) && v.length === 0) continue;
      compactCtx[k] = v;
    }
    out.context = compactCtx;
  }

  if (Array.isArray(r.options)) {
    const usesDefaultSource = (candidate: unknown) => {
      const src = candidate as Partial<MinecraftOption['source']> | null | undefined;
      return src?.kind === source.kind && src.reference === source.reference && src.observedAt === undefined;
    };
    if (r.options.some(o => o && typeof o === 'object' && usesDefaultSource(o.source))) out.defaultSource = source;
    out.options = r.options.map((raw) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
      const o = raw as Record<string, unknown>;
      const compact: Record<string, unknown> = {
        id: o.id,
        title: o.title,
        purpose: o.purpose,
        support: o.support,
        evidence: o.evidence,
        checks: o.checks,
        read: o.read,
      };
      if (intent === 'index' && o.intents !== undefined) compact.intents = o.intents;
      if (o.source && !usesDefaultSource(o.source)) compact.source = o.source;
      return compact;
    });
  }
  if (typeof r.omitted === 'number' && r.omitted > 0) out.omitted = r.omitted;
  return out;
}
