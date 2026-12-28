/** On-demand contracts for the program SDK; native primitives retain their own guide. */
import { libraryHelp } from './mindcraft/help.mjs';
import { gameLibrary } from './mindcraft/catalog.mjs';
import { nativeApiHelp } from './method-mineflayer.ts';
import { METHOD_CAPABILITIES_HELP } from './method-capabilities.ts';
import { adaptiveDivingDecision } from './diving-budget.mjs';

const SDK_API = Object.freeze({
  writing: 'Mineflayer 写作与命名：mc_help {skills:["book","use","anvil","build"]} 查询参数。'
    + '书与笔先用 mc_bag {detail:"book"} 查书目；await mc.do([{skill:"book",windowSlot:36,pages:["营地手记"]}]) 保存草稿，带 title 才原版署名。'
    + '用 build 放告示牌，再 use{at,text,back?} 写指定面；用 anvil{op:"rename",item:"name_tag",name:"团子"} 改牌名，再 use{item:"团子",target:已观察类型,entityId:已观察ID} 给目标命名。'
    + '署名、写牌和命名均等待服务端状态；结果不明先重新观察，不重放。',
  routes:'模型可以自行观察、选择路点、避开具体机关，并写 JavaScript 在同一脚本中连续执行。'
    +'同脚高精确地面路线用 await mc.do([{skill:"follow_route",waypoints:[{at:[x,y,z],posture:"sneak"}],avoid:[[trapX,trapY,trapZ]],avoidBlocks:["tripwire","stone_pressure_plate"]}])。验走已绑定的窄路用 {skill:"follow_route",blueprint:"trail",to:[x,y,z]} 从脚下沿成品走到终点路面，支持一格高差。mc_help {skills:["follow_route"]} 按需取完整契约。'
    +'路点是绝对脚位置，保留小数；按顺序走并在转角前减速，不自动改道。先 dryRun 检查身体净空/支撑与已声明禁入格，执行仍重验；未知或新的障碍会停止并给已抵达索引。'
    +'这是Mineflayer地面控制器，不是跳跃/爬行/水路规划器。蹲行不能保证不触发压力板/绊线；脚本必须自行选择身体不接触的路径，不把未知方块或被遮挡区域当安全。'
    +'原生 bot.setControlState/look/waitForTicks 仍可用于自己编写不同姿态和控制方法；遵守原身体租约、取消和现场读数。mc.do 后按返回steps/receipt/state核验，再记录或修改方法；不要因等待重放旧段。'
    +'\n沿途留火把时，先等 goto 的终态；二维 at:[x,z] 只要求水平接近，落脚高度由地形决定。'
    +'确认到达后，将下面的代码传给 mc_script 的 {api:"mindcraft",code}。此例只选脚边四邻中的可见空气格，要求下方碰撞箱的顶面齐格且覆盖整格。以放置回执确认结果。'
    +'\n```javascript\n' + `const feet = world.getPosition(bot);
for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
  const target = world.getBlockAtPosition(bot, dx, 0, dz);
  const support = world.getBlockAtPosition(bot, dx, -1, dz);
  const fullTop = support?.shapes?.some(([x0, , z0, x1, y1, z1]) =>
    x0 === 0 && z0 === 0 && x1 === 1 && y1 === 1 && z1 === 1);
  if (target?.name !== "air" || !fullTop) continue;
  const at = [target.position.x, target.position.y, target.position.z];
  const base = [support.position.x, support.position.y, support.position.z];
  const marker = await mc.do([{skill:"build", material:"torch",
    on:[{at:base, face:"up"}], expect:{at, block:"torch"}}]);
  return {feet, at, placed:marker.done && marker.steps?.[0]?.outcome === "ok", receipt:marker.receipt};
}
return {feet, placed:false, reason:"周围四格未观察到空气格和下方齐格的完整顶面"};` + '\n```',
  fabrication: '制造与强化按用途选择，不必新起人格：craft 合成/锻造，smelt 冶炼，enchant 附魔台，anvil 修理/附魔书合并，grindstone 去普通附魔。mc_help {skills:["craft","enchant","anvil","grindstone"]} 按需读当前契约。'
    + '先 mc_bag 核对具体物品/名称/附魔/耐久、现场经验等级、青金石与材料；观察当前工作站，不把旧仓库记录当库存。'
    + 'enchant:{at,item,pick?} 不给 index 只查看本件三档报价；给 index:1|2|3 才扣费。等级门槛与实际扣的1/2/3级不同，报价只透露一条附魔，结果可能不同；回执与新物品组件为准。'
    + '已有附魔通常用 anvil 加书/合并；砂轮会去掉普通附魔，不能作为默认准备步骤。不要为凑更高等级无限刷经验。'
    + '报价/效果未确认先核对原物品，不重新提交付费动作。成品入包、实际装备与当前任务是否达标分别验收。'
    + '有宿主 worker 时可交给已有制造/补给 worker，附上用途、数量、可花资源、保留物品及完成条件；只加载这些资料，执行仍走单身体队列。原生技能程序用 api:"authoring" 保存、评估和选择版本。',
  weapons: '先 mc_bag 按需读取物品 ID、槽位、附魔和耐久；mc_combat_tactic {battlefield:true} 的 loadout.choices 是当前武器模式索引。'
    + '与玩家切磋可按约定点名对手、武器和次数，如 attack 的 mode:"melee",weapon:"unarmed",times:3 或指定武器；省略 weapon 时按当前主手顺手执行（主手拿着武器就用该武器，空手则保持空手），看回执里的实际主手和出手数决定是否继续。'
    + '近战支持剑、斧、三叉戟、重锤及工具；单步 mc.do([{skill:"attack",target:实际类型,entityId:实际编号,mode:"melee",weapon:"trident"}]) 精确指定，缺失不替换。'
    + '反射/快战斗的偏好用 mc_combat_tactic {meleeWeapons:["trident","iron_sword"]}，不存在的跳过再回退，[]复原；仅设置不开始战斗。'
    + '原生远程支持弓、已装填箭或有普通箭、光灵箭、药箭的弩、以及忠诚三叉戟。用 attack 的 mode:"ranged",weapon:"crossbow" 或 weapon:"trident" 明确选择；无忠诚的三叉戟投出后可能丢失，激流三叉戟不能投掷。'
    + '弩的装填/发射、特殊投掷可由你编写原生方法：bot.inventory.items、bot.equip、bot.lookAt、bot.activateItem、bot.waitForTicks、bot.deactivateItem；逐项 api 查询真实契约。近战使用 mc.do 的 attack，不能假设原生脚本存在 bot.attack。'
    + '原生按键/发包不等于成功装填、命中、回收或安全落地；按物品与实体实际变化核验。取消蓄力须切槽，不能用松手假装取消而误发射。'
    + 'api:"authoring" 给校验、保存父版本、执行、证据、采用和回退链。保存后可用 mc_combat_tactic.routines 登记精确 procedure 给系统一选择，program 按现场重排。维护者支持某动作不等于你已学会。',
  mobility: '交通能力按实际载具分类与条件区分，仅在需要驾乘时按需读取：'
    + '\n1. 船与箱船（boat / *_chest_boat）：小水沟（≤10格且可见对岸）直接涉水/游过，不用船；长距离水路先在干燥岸上 mc_bag 核对已有船和木料，已有船或岸边空船优先复用不重造，确无船先在岸上造 1 条（严禁在水中造船）；use item:船物品,at:水面 放船并读取新船 entityId；ride.to 沿水面/冰面分段划行（遇陆地默认在岸边停船，平地短移才显式传 allowLand:true），核对干燥岸点后 ride off:true，不用时点名空普通船 recover:true（会自动优先装备斧头快速拆船）。标准流程读 routine:{op:"read",id:"boat_trip"}。'
    + '\n2. 马/驴/骡/骆驼/骷髅马/僵尸马：野生马/驴/骡先 ride {target:"horse",entityId,tame:true} 试骑并核对驯服状态；随后 ride {target:"horse",entityId,equip:"saddle"} 核对原生装鞍槽，可另用 equip 装马铠。ride.to 驾驶与 ride.jump 1..100 蓄力跳按实际到达或起跳证据回执；标准流程读 routine tame_and_saddle_mount 与 ride_route。'
    + '\n3. 羊驼/行商羊驼：ride {target:"llama",entityId,tame:true} 可驯服、ride {equip:"white_carpet"} 可铺地毯、use item:"chest" 可装箱，但羊驼不支持骑手转向（ride.to 会拒绝并引导），长途带走改用 lead {target:"llama",entityId,to:[x,y,z]} 牵引。'
    + '\n4. 猪与炽足兽：use item:"saddle" 上鞍后骑上并手持 carrot_on_a_stick / warped_fungus_on_a_stick 驾驭；1.21.5+–1.21.11 的鞍已兼容从实体装备槽位读取。'
    + '\n5. 矿车（minecart）：用 use item:"minecart",at:[铁轨格] 放置并核对新实体 ID；上车后 ride.to 沿铁轨输入并核对实际移动（1.21.2+ 发 player_input，1.21.1 发 steer_vehicle）。实体容器先下车，详见 api:"animals"。',
  animals: '宠物驯服、繁殖、动物交互与拴绳契约（按需读取，日常挖矿赶路不占上下文）：'
    + '\n1. 宠物驯服与坐立：wolf(bone)、cat(cod/salmon)、parrot(seeds) 用 use {target,entityId,item,times:6} 尝试，只要 tamedByMe 变为 true 会立刻停手，不浪费多余道具也不会多点误坐；之后显式使用 use {target,entityId,sit:true|false} 控制坐下待命或站立跟随（仅限归属本人的宠物）。标准流程读 routine:{op:"read",id:"tame_pet"}。'
    + '\n2. 动物繁殖：用 routine:{op:"read",id:"breed_pair"} 或分别点名两只不同 entityId 的成年同类动物。例程核对饲料消耗，幼体出生须随后观察确认。'
    + '\n3. 专属交互探针：wolf_armor 给驯服狼穿狼铠、shears 剪狼铠或剪羊毛、water_bucket 捞鱼/美西螈/蝌蚪、bowl 给哞菇盛蘑菇煲、chest 给已驯服驴/骡/羊驼装侧箱；1.21.5+–1.21.11 鞍、动物护甲与装箱状态均由 animalStateNote 如实报出。'
    + '\n4. 拴绳与容器：用 lead {target,entityId,to,tie?} 点名牵引，缺少拴绳时用 mc_knowledge {kind:"recipe",query:"lead"} 查当前版本配方。先下车，再用 use {target,entityId} 读箱船或储物矿车。在同一 mc_do 批次紧接 take {from:"open"} 或 stow {into:"open"} 才会使用这一份窗口。',
  authoring: '可以直接写新的 JavaScript async 函数体，不必等待现有脚本提供所需动作。'
    + '精确路线、逐段姿态及禁入格用 api:"routes" 按需读取；无需每个路点返回主人格派工。'
    + '保持按键、按实际读数计算、条件分支或重复编排适合写成有界方法；一次普通动作仍可直接用 mc_do。'
    + '先 library:{op:"list",query:"当前目的"} 检索本作用域的小索引；没有适用方法就按 api:"index" 和具体原生方法帮助构造候选。'
    + '例如同一程序内持续蹲走：await bot.setControlState("sneak",true); await bot.setControlState("forward",true); '
    + 'try { await bot.waitForTicks(20); return await bot.read("entity.position"); } finally { await bot.clearControlStates(); }。'
    + '按键跨 await 保持，正常结束/取消/超时释放；先核验支撑、净空、方向和当前身体任务，再按反馈调整。示例只是维护者资料，不是已学会的动作。'
    + '\n积累：{name:"method-id",code:"候选源码",validate:true}→{runId}读 validated；'
    + '{library:{op:"save",id:"method-id",code:"同一源码",description:"目的、参数与结果字段",conditions:["适用条件和失败边界"],parent:null,validationRunId:实际校验编号}}。'
    + '保存返回 reference，再 {procedure:reference,params:{...}} 显式执行；可用 waitMs 等同一运行，不能因等待超时重新发动作。'
    + '\n组合：save 可带 dependencies:{alias:已有reference}，代码 await methods.run("alias",params)。只解析精确子版本；同一身体和预算，不复制整段源码，不随子方法新版本自动改变父方法。'
    + '修订先 read 当前候选 revision，save 的 parent 填它；已有选择继续指向旧版，直到你明确采用新版本。'
    + '\n核验：终态给 executionId。{library:{op:"evidence",id:"method-id",executionId:"原UUID"}}读摘要，加 call:实际编号 展开原始 SDK 回执；跨重载仍能按 UUID 读。'
    + '比较原目标、前后位置/生命/方块/库存和外部回执，不用 return {ok:true} 或 completed 代替净变化。'
    + '{library:{op:"review",id:"method-id",revision:"实际版本",executionId:"原UUID",outcome:"achieved|not-achieved|unknown",assessment:"核验依据",context:"场景/样本边界",measurements:{"distance-blocks":实际数值或null},counterexamples:["失败/不适用条件"]}}。'
    + '语法回执不能作为执行复盘。你的评估与原回执分开保留，不自动证明因果或长期改善。'
    + '\n采用/回退：{library:{op:"adopt",id:"method-id",revision:"已评估版本",reviewId:"复盘UUID",expectedAdopted:null,reason:"选择理由"}}；'
    + '依赖服务器条目时附 mc_knowledge 的 server/get 返回的 rule；场景召回会提醒规则变更。已有选择时 expectedAdopted 填其 revision。以后 list 返回 selected.reference，核对本次前提后显式复用。'
    + '失败也保留回执与反例，改源码并另存父版本；候选仍可显式试用，不因未采用而禁止运行。'
    + '只有下一次相似场景实际检索、采用并得到可比较的世界净变化，才有复用/改善证据；不为学习凑次数制造危险或打断伙伴。',
  'mc.capabilities': METHOD_CAPABILITIES_HELP,
  'diving-budget': '维护者编写的纯计算参考代码，不是已学会的方法、不执行身体动作。'
    + '可在 mc_script 中校验/改写。params: samples（本次 bot.read("breathing") 的样本）, returnSeconds（实测返程秒数）, '
    + 'reserveSeconds, minHealth, sampleMaxAgeMs（调用者选择的新鲜度容忍值）, nowMs?（默认当前时间，仅离线回放才覆盖）。'
    + '只用最后连续的同一 observationId/实体/维度/epoch 水下段；旧读数、换气和未知身份不能证明还能继续。'
    + '\n```js\n' + adaptiveDivingDecision + '\n```',
  entities: 'Mineflayer: bot.entity returns a fresh, detached, read-only self snapshot per access. await bot.read("entitySnapshot") returns {sampledAt,source,dimension,coverage,availability,self,entities,players}. Entity equipment retains protocol slot indices with name (registry ID), customName (received instance text or null) and count; null equipment is unobserved, not empty. '
    + 'entities is keyed by entity id and players by online name. Entries are detached, read-only observations, not live bot objects. '
    + 'await bot.read("entity"), await bot.read("entities") and await bot.read("players") read the corresponding fresh projection. '
    + 'Online does not mean nearby; a tracked entity is not proof of line of sight. Compare positions yourself and preserve sampledAt. availability:false means the corresponding source is unavailable, not an empty world. '
    + 'Synchronous bot.entity/bot.entities/bot.players are unavailable in the isolated worker; never infer an empty world from that TypeError.',
  work: 'mc_script 的内置工作脚本（非 mc 对象方法）：routine:{op:"list",category?} 按场景分类筛选（work/travel/water/mounts/animals/building），省去一次读取全部目录；'
    + 'routine:{op:"read",id:"farm_harvest"} 读取参数 schema、源码、版本与适用条件。'
    + 'routine:{op:"run",id},params:{...} 显式执行。仅 run 兼容 routine.params，与顶层 params 二选一。返回 runId 后继续等 minecraft.method 终态或按 runId 查询。'
    + 'work: craft_to_stock / farm_harvest / gather_logs / deposit_surplus / restock；'
    + 'travel/water/mounts: boat_trip / navigate_route / swim_to / flight_route / swim_route / ride_route / tame_and_saddle_mount / portal_route；'
    + 'animals: tame_pet / breed_pair / tame_and_saddle_mount；building: install_ladder_shaft / bamboo_scaffold_tower。'
    + '所有坐标为绝对坐标并要求 dimension；现有单写者队列、保护、取消/死亡/断线收尾保持。'
    + '运行结果含 outcome/goalCompleted/reason/remaining/records/inventoryDelta；completed 脚本不等于工作成功。'
    + '停止或部分完成后先核验 remaining 的现场，不自动重放；这不是后台 NPC 自主循环。',
  'mc.state': 'await mc.state(): {sampledAt,connectionGeneration,snapshot,flight,movement,lastSwim,queue,temporaryScaffolds,combatActive,combat,method}. '
    + 'movement contains self-local feetWet/headWet/bodyWet (boolean|null), raw oxygen (0..20|null), yaw/pitch (native radians|null), onGround and vehicleAttached. Unknown oxygen is not replaced with 20; dry-land oxygen may be a stale reading. '
    + 'snapshot can be null; position/dimension/health/food/inventory/equipment are under snapshot. '
    + 'lastSwim is the last swim action report for this connection (historical, with its own taskId/time), not a live assertion that the body remains at that position. '
    + 'No block scan is performed. Missing readings are unknown. Preserve sampledAt and connectionGeneration when comparing observations.',
  'mc.do': 'await mc.do(steps, options?): {accepted,taskId?,kind,done,receipt,steps?,state}. '
    + 'On Mineflayer, options is {queue:"append"|"now"|"afterCheckpoint"}. Default append waits behind existing work; a long goto can outlast the program deadline. '
    + 'Use an explicit queue:"now" only for an intended handoff from current work (for example walking to boat travel), reconcile discarded queued work and retain the destination yourself. '
    + 'afterCheckpoint requests a safe resumable detour; it is not an immediate cancellation. Native Java does not support these queue overrides and rejects them. '
    + 'Waits for this group\'s executor terminal, unlike the mc_do tool which returns on admission. '
    + 'Rejected groups have accepted:false, done:false, kind:"rejected" and no executed steps. '
    + 'Executed steps are {step,outcome,why,detail?}; step is one-based; outcome is ok/noop/fail/skip/partial/cut; why is string|null. '
    + 'why is a short preview; detail:{text,chars,truncated} retains the bounded original reason and recovery condition. Inspect the original SDK call for detail; compact trace summaries omit it. '
    + 'There is no steps[n].done or steps[n].receipt. Read the group receipt for the actual operation and state for the fresh observation. '
    + 'done:true and outcome:"ok" certify the requested operation, not your program\'s declared objective or a new world change. '
    + 'A successful right click can leave blocks and inventory unchanged. use without item explicitly uses an empty hand; it does not infer an item from the program name or previous equip. '
    + 'For a known local postcondition, existing steps accept expect:{block:"<id>",at:[x,y,z]}, '
    + 'expect:{has:{item:"<id>",count:n}}, expect:{holding:{item:"<id>"}}, or expect:{near:[x,y,z],within:n}. '
    + 'These test current state, not a delta: an already-satisfied condition is not evidence that this action changed it. '
    + 'For net progress, compare relevant before/after block or inventory readings yourself; keep unknowns unknown. '
    + 'Server transactions still need authoritative replies. Expand mc_script {runId,call} for the complete task result before saving a claim.',
  'mc.flightPlan': 'await mc.flightPlan(args): the same read-only geometry and budget preview as mc_flight_plan. '
    + 'It does not move, cast, grant permission or prove arrival. Read mc_flight_plan schema for arguments; execution revalidates geometry and permission.',
  diving: 'Mineflayer 潜水程序：await bot.read("breathing") 按需取带采样/更新时刻的氧气、生命、浸水状态、位置与速度。'
    + '浸水按实际眼高和已加载流体高度读取；eyeHeightSource=standing-default 时是站姿默认眼高。控制工具不再用固定氧气 6 的阈值禁止下潜。'
    + '在同一原生程序中 await bot.setControlState("jump",false) 接管输入，await bot.waitForTicks(n) 和连续读取期间保持；结束/取消会释放。reflex.antiDrown 只控制普通踩水；关闭不影响手动上浮。独立 reflex.emergencyDrown 默认开启，低氧或溺水危急时可接管身体并取消程序；脱险后重新观察现场，不重放已中断的控制段。'
    + '按实际时间差比较多次读数；headWet=true 且有多次氧气递减才估计消耗率，读数不变或缺失不等于无限氧气。生命下降和回复分别留证据，不以回血抵消伤害。'
    + '返程预算=已核验呼吸点路线耗时+实际上浮/横移耗时+控制延迟与不确定性余量；剩余氧气秒数=当前氧气/实测保守消耗率。'
    + '预计返程时间接近氧气余量、生命余量不足、通路变化或读数失效时，脚本自行决定返程；不以入水或固定水下秒数直接判定必须上浮。'
    + '先观察上方/返程通路和呼吸点，低顶不能按垂直距离当上浮时间。仅凭跳跃输入、程序结束或头出水不证明登岸/目标完成。'
    + '既有 surface/防溺水是应急兜底，不是完整潜水规划器。原生身体程序取得队列后不要嵌套 mc.do 等待自己的身体；用原生按键并在终态后核验。'
    + 'api:"diving-budget" 按需读可改写的预算参考；维护者资料不是已学会的方法。由 Agent 自己构造、校验、保存版本，记录实际效果/失败边界，下次检索后再评估复用。',
  'mc.swimPlan':'await mc.swimPlan({at:[absoluteX,feetY,absoluteZ],reserveOxygen?:6..16}): read-only loaded-water A* with collision and oxygen budgeting. '
    +'Returns {schema,sampledAt,from,at,complete,reason,waypoints:[{at,breathe}],expanded,planningMs,estimatedMs,reserveOxygen,terrainSource,unknownCells}. '
    +'Does not move, reveal hidden material identities, guarantee arrival or certify future air refills. Execute swim skill through mc.do; read lastSwim for actual controls, replans and elapsedMs.',
  methods: '通过 mc_script 工具操作自己的方法库（不是 mc 对象的方法）：'
    + 'api:"authoring" 给完整编写、组合、执行、复盘和采用路径。'
    + '先 library:{op:"list",query:"关键词",limit:8} 找适用条件，再 library:{op:"read",id:"method-id"} 读取源码/版本。'
    + '编写或修改后提交 {name:"method-id",code:"…",validate:true}，再用 {runId} 等待 validated；校验不执行动作。'
    + '保存 {library:{op:"save",id:"method-id",code:"同一源码",description:"目的",conditions:["适用条件/失败边界"],parent:null,validationRunId:1}}。'
    + '新建 parent:null，修订 parent 必须是 read 返回的当前 revision，冲突先重读；作者、时间、源码哈希和父版本自动保留。'
    + 'dependencies:{alias:已有reference} 组合固定子版本，await methods.run("alias",params) 共用身体与预算；父方法不会自动跟随子方法的新版本。'
    + '保存不安装、不执行；用 {procedure:保存返回的reference} 显式运行，旧 reference 可回退。'
    + '读取 runId 并按 call 展开实际 SDK 终态，再比较位置/方块/库存净变化。只把有证据的适用性记入 mc_memory 或宿主记忆，记录版本和失败条件。'
    + '下次先检索再复用；程序结束不等于方法有效。运行保留身体占用、取消清理和资源限额，不开放任意文件/网络/引擎源码。'
    + '核心库的 procedure 原执行回执跨重启保留；library evidence 按 executionId/call 读，review 保存明确的结果/场景/反例，adopt 选择已评估版本供后来显式调用，失败候选不覆盖已选择版本。'
    + '宿主的 procedure_find 可能是另一套人物/跨World库；本游戏库以 mc_script library 为准，不把一处无命中当作另一处也为空。'
    + '库按服务器与账号隔离；有 dataDir 才跨重启持久化，persistent:false 时须由宿主另存。每库128方法、每方法64版本，list最多20项，源码按需读。',
  building: '临时垫脚由核心记录实际放置证据，当前事实和 await mc.state().temporaryScaffolds 持续列出待办。'
    + '自行搭临时支撑用 build 的 material/on/anchors 形态并加 temporary:true；blueprint 形态是作品，不能整体标为临时。'
    + '用完先到稳定地面，再 cleanup；dryRun:true 只查。安全的移动/采集/施工收尾也会做有限清理；仍承重、够不到、缺权限、来源失效的保留并说明。'
    + '不能把旧地形猜成自己的垫脚。重连后来源连续性丢失的只作待核验，不能据此自动拆。'
    + '建造先定用途/尺度/入口，蓝图回执给图内净空与外观指标（不是美观评分或现场事实）；以 observe sites/voxels/rays 检查落点、支撑和净空，图纸原点与站位分开。'
    + '完工比较实际方块，从常用视角看比例、主辅材、立面与屋顶并修订。没有图像就明确外观未验证。'
    + '收到路径内部几何错误时保存原路径/高度和读数，改走实测台阶或可达路线；不要重复同参尝试，也不要把单次失败写成永久不可达。',
});

export function methodApiHelp(name: string): string {
  if (name === 'mindcraft') return 'Mineflayer: world reads are synchronous snapshots. await skills.name(bot, ...) for actions; see bot.output and original run trace. One script can branch, loop, and use native bot calls on the same connection. Read api:"skills.craftRecipe" etc. Blocks use observed cells within 32, at most 64 candidates per query; null can mean hidden or unloaded. Function block predicates filter up to 64 visible non-air candidates; request specific block names or numeric IDs for targeted searches. goToGoal accepts GoalBlock/GoalNear. craftRecipe num counts recipe applications.\n' + Object.entries(gameLibrary).map(([group,entries]) => group + ': ' + Object.keys(entries).join(', ')).join('\n');
  const [group, helper] = name.split('.');
  if ((group === 'skills' || group === 'world') && helper && Object.hasOwn(gameLibrary[group],helper)) return group + '.' + helper + '(' + gameLibrary[group][helper] + '). ' + libraryHelp[name];
  if (name === 'index') return `mindcraft (world + skills), 程序 SDK（按需用 api:"mc.do" 等读取）：${Object.keys(SDK_API).join(', ')}\n${nativeApiHelp('index')}`;
  if (Object.hasOwn(SDK_API, name)) return SDK_API[name as keyof typeof SDK_API];
  return nativeApiHelp(name);
}
