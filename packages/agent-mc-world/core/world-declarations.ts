import { methodLearningCall } from '../src/learning/method-capability.ts';
import { MINECRAFT_ANALYSIS_TOOL, SCENE_REVIEW_MODES, SCENE_REVIEW_PURPOSES } from './analysis-jobs.ts';
import { BLUEPRINT_SUBMIT_TOOL } from './blueprint-compact.ts';
import { MAX_DSL_OPS } from './blueprint-dsl.ts';
import { PROXIMITY_VOICE_TOOL } from './proximity-voice-lane.ts';
import { SIMPLE_VOICE_CHAT_TOOL } from './simple-voice-chat-lane.ts';
import { MINECRAFT_CHAT_TOOL } from '../src/contracts/communication.ts';
import { PLAYER_COMMAND_TOOL } from './player-command.ts';
import { GAME_MEMORY_TOOL } from './game-memory.ts';
import { KNOWLEDGE_TOOL } from './knowledge.ts';
import { OPTIONS_TOOL } from './options.ts';
import { WORK_ROUTINE_SCHEMA } from './work-routines.ts';
import { GOAL_CLOSURE_CONTRACT } from '../src/client/goal-closure.ts';
import type { ToolDef } from './support/host-contract.ts';
import { SERVER_QUERY_TOOL, SERVER_QUERY_RECEIPT_TOOL } from './server-query.ts';
import { PHOTO_TOOL } from './photography.ts';
import { OVERVIEW_SCHEMA } from './visual-overview.ts';
import { GODVIEW_CAMERA_SCHEMA, GODVIEW_COMPACT_SCHEMA } from './visual-godview.ts';
import { FLIGHT_PLAN_MAX_POINTS } from './flight-preview.ts';
import { METHOD_LIMITS } from './method-runner.ts';
import { METHOD_LIBRARY_SCHEMA } from './method-library.ts';
import { BLOCK_FIND_SCHEMA } from './block-find-method.ts';
import { NATIVE_INVOCATION_SCHEMA } from './mineflayer-call.ts';
import { PERCEPTION_TOOLS } from './perception-tools.ts';
import { APPEARANCE_DECL } from '../src/appearance.ts';
import { RAILWAY_TOOL_DECL } from '../src/railway.ts';
import { CHECK_BOX_CELL_CAP, CHECK_MAX_ASSERTS, CHECK_SEALED_VOLUME_CAP } from './check.ts';
import { GOAL_PLAN_SCHEMA } from './goal-plan.ts';
import { QUEUE_SCHEMA, SCOUT_SKILL_DOC, SCOUT_STEP_SCHEMA, SKILL_STEP_SCHEMA, SKILL_HELP_MAX_SKILLS, SKILL_SIGNATURE_DOC } from './skills.ts';
import { IMMEDIATE_SPATIAL_SCHEMA, SPATIAL_QUERY_EXAMPLE } from './spatial-query-schema.ts';
import { SPATIAL_QUERY_LIMITS, VOXEL_QUERY_DOC } from './voxel-query-contract.ts';
import { TOOL_HELP_TOOL } from '../src/client/tool-help.ts';
import { POLICY_DOC, POLICY_SCHEMA } from './policy.ts';
import { GOAL_SLOTS } from './goal-board.ts';
import { MAP_KINDS } from './landmarks.ts';
import { BLUEPRINT_CATALOG_QUERY_MAX, BLUEPRINT_DOC } from './blueprint-submission.ts';
import { BLUEPRINT_CELL_INSPECT_LIMIT, BLUEPRINT_CELL_STATE_LIMIT, BLUEPRINT_PATCH_LIMIT } from './blueprint-patch.ts';
export { MINECRAFT_PANEL_DECLS, MINECRAFT_STORAGE_DECLS } from './world-panels.ts';

const BLUEPRINT_CELL_SCHEMA = {
  type: 'array', items: { type: 'integer', minimum: 0 }, minItems: 3, maxItems: 3,
  description: '蓝图局部 [x,y,z]，从原点向东、向上、向南。',
};


/** 一处路标在工具面上的形状;`set` 单条与批量数组共用这一份 */
const MARK_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string', description: '这地方叫什么,你说了算;名字就是主键,重名 = 改那一处。' },
    dimension: {
      type: 'string',
      description: '坐标所属维度:overworld / the_nether / the_end(或完整 minecraft: id)。'
        + '不写按主世界记,回执会点名是哪几条 —— 下界/末地的坐标一定要写。',
    },
    pos: {
      type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3,
      description: '[x, y, z] 整数格。',
    },
    kind: { type: 'string', enum: [...MAP_KINDS], description: `这地方是什么（仅收中文：${MAP_KINDS.join('/')}）。` },
    note: { type: 'string', description: '一句备注(可不填)。' },
    radius: {
      type: 'integer',
      description: '只对危险区有用:圈多大(格)。标了半径,受理任务时目标点落进圈里我会说一声。',
    },
  },
  // dimension 缺省为主世界，并在回执注明；允许导入未带此字段的地图。
  required: ['name', 'pos', 'kind'],
} as const;

/**
 * mc_check 的用法说明。断言词汇全部复用别处已有的口径(方块名、蓝图键、路标名),
 * 不另立一套写法。
 */
const CHECK_DOC = [
  `一次最多 ${CHECK_MAX_ASSERTS} 条断言,写成 checks 数组。按序逐条给出符合、不符、未观察或格式错误。`,
  '· {"at":[x,y,z],"is":"chest"} —— 这一格该是什么。只比方块种类,朝向、连接面不算数;'
    + '"is":"air" = 这格该空着。',
  '· {"box":[[x1,y1,z1],[x2,y2,z2]],"count":{"chest":4,"torch":">=8"}} —— 区域里各有几个。'
    + '整数 = 恰好,">=N" / "<=N" = 一侧的界。',
  '· {"box":…,"all":"oak_planks"} —— 区域里每一格都是它;{"box":…,"air":true} —— 区域里每一格都空着。',
  '· {"box":…,"sealed":true,"from":[x,y,z]} —— 这个盒子封不封得住(from 可不填,默认从盒中心起)。'
    + '水和岩浆按通路算(会灌进来),不当墙;漏口报盒内那一格。',
  '· {"inv":{"torch":">=8","bread":1}} —— 包里现有多少。物品名精确对(torch 只数火把,'
  + '不含灵魂火把);要数一整族就每样写一条。'
  + '值写成 {"enchant":"efficiency"} 就改问「带这个附魔的有几件」(默认至少一件,可加 "count")。',
  '· {"blueprint":"home-v2"} —— 这份图的工地现在对上多少格、缺哪几格。',
  '· {"mark":"熔炉"} —— 路标登记的东西那一格还在不在。',
  `区域断言一次最多 ${CHECK_BOX_CELL_CAP} 格,sealed 最多 ${CHECK_SEALED_VOLUME_CAP} 格;超了那一条不算,会说清。`,
  '只读已加载的区块:没加载的格照实说"没加载",既不算符合也不算不符——走近了再对一次。',
].join('\n');

export const SCOUT_QUEUE_SCHEMA = {
  type: 'string', enum: ['append'], default: 'append',
  description: '侦察只按提交顺序排到队尾（可省略 queue）。立即观察可用 mc_observe。'
    + '需要显式调整动作队列时，由身体控制者使用 mc_do 的 queue；以试算代替执行时，为支持的技能显式设置 dryRun:true。',
};

export const MINECRAFT_TOOL_DECLS: ReadonlyArray<Omit<ToolDef, 'handler'>> = [
  TOOL_HELP_TOOL,
  APPEARANCE_DECL,
  PHOTO_TOOL,
  GAME_MEMORY_TOOL,
  KNOWLEDGE_TOOL,
  OPTIONS_TOOL,
  SERVER_QUERY_TOOL,
  SERVER_QUERY_RECEIPT_TOOL,
  PROXIMITY_VOICE_TOOL,
  SIMPLE_VOICE_CHAT_TOOL,
  MINECRAFT_CHAT_TOOL,
  PLAYER_COMMAND_TOOL,
  ...PERCEPTION_TOOLS,
  RAILWAY_TOOL_DECL,
  {
    name: 'mc_help',
    tags: ['read'],
    description:
      'Read Minecraft action skill documentation. Empty arguments return the complete compact '
      + 'directory with parameter signatures. Choose skill, skills, or natural-language query to read matching '
      + 'full examples and execution conditions. This reads the action registry without executing '
      + 'actions or contacting the server.',
    parameters: {
      type: 'object',
      properties: {
        skill: { type: 'string', description: 'One action skill name from the directory.' },
        skills: { type: 'array', minItems: 1, maxItems: SKILL_HELP_MAX_SKILLS, uniqueItems: true,
          items: { type: 'string' }, description: 'Several action skill names; omit skill when using this.' },
        query: { type: 'string', minLength: 1, maxLength: 200, description: 'Natural-language intent query (zh/en) to recall full docs of the top matching skills.' },
        limit: { type: 'integer', minimum: 1, maximum: SKILL_HELP_MAX_SKILLS, description: 'Max skills returned for query (default 3).' },
      },
      required: [],
    },
  },
  {
    name: 'mc_script',
    tags: ['act'],
    learningCall: methodLearningCall,
    readOnlyCall: args => !!args.find || (args.api !== undefined && Object.keys(args).length===1) || ['list','read'].includes(String((args.scene as {op?:unknown}|undefined)?.op)) || ['list', 'read', 'evidence', 'candidates'].includes(String((args.library as { op?: unknown } | undefined)?.op))
      || Object.keys(args).length===1 && ['list','read'].includes(String((args.routine as {op?:unknown}|undefined)?.op)),
    description: 'Run async JavaScript with {code} (help: {api:"authoring"}). Start with {code} or {routine:{op:"run",id},params}; runId only for later reads. Omit api when running. Use await mc.state() and await bot.waitForTicks(n); no setTimeout. '
      + 'Read state.snapshot only after awaiting the state. For spatial grids use mc_observe, so a block scan does not spend the 32 script calls on individual blocks. For multi-stage crafting read {routine:{op:"read",id:"craft_to_stock"}}. '
      + 'The guide covers writing, validation, saving, execution, review and reuse. Use feedback, calculations or conditional steps to adapt your actions. {library:{op:"list",query:"purpose"}} searches this scoped game-method library. A host procedure_find may use a different library. '
      + 'scene:{op:"capture",id,target:[x,y,z],radius?:8} records current local collision geometry and initial pose for isolated replay without moving. scene list/read discovers immutable cases; unloaded cells remain unknown. This is not a combat/plugin simulator. '
      + 'Nearby blocks: {find:{names:["water"],maxDistance:8,count:4},waitMs:1000} runs a bounded read recipe without scan loops. name is optional for code; omitted names use its stable source hash. Explicit names are1–80 characters. '
      + 'await mc.state() returns {sampledAt,connectionGeneration,snapshot,flight,queue,combatActive,combat,method}. '
      + 'Read position, dimension, health, food, inventory and equipment under snapshot, which can be null. '
      + 'snapshot.entities is a bounded array of {entityId?,name,kind,distance,direction,dy,visible,observation?}; observation distinguishes visible from nearby tracked occluded/unknown entities, never inferred sound or attack permission. snapshot.entitiesOmitted reports truncation. '
      + 'snapshot.blocksScanned is false here; empty nearbyBlocks/terrain do not establish water depth or traversability. Missing fields are unknown observations. '
      + 'await mc.do(steps,options?) submits one ordered group to the normal executor and waits for its actual terminal result: accepted, taskId, kind, done, receipt, steps and fresh state. Default append waits behind existing work; explicit {queue:"now"} hands over current work, {queue:"afterCheckpoint"} requests a resumable detour. '
      + 'A sent server command still needs observed effects; done is the executor result, not proof of an external quest. '
      + 'await mc.flightPlan(args) uses the same read-only geometry/budget contract as mc_flight_plan. '
      + 'Use JavaScript conditions, calculations and bounded loops to adapt to feedback. Prepare a timed route before casting; combine already-known cast/movement/blink steps with needs in one mc.do to avoid model delays. '
      + '{api:"mindcraft"} alone reads the world and skills index; omit api when running code. Valid older {api:"mindcraft",code} calls still work. '
      + 'bot and Vec3 expose a bounded asynchronous transport for Mineflayer public primitives; use {api:"index"} then {api:"blockAt"}, {api:"activateItem"}, etc. for native signatures and differences. '
      + 'One public method can pass directly to this body with native:{name:"lookAt",args:[{x,y,z},true]}; read the returned run as usual. '
      + 'Native calls preserve the current hand and do not navigate or select tools. bot.blockAt returns Block|null with getProperties() for your own JavaScript result checks. '
      + 'The first native body call queues a body lease held until program end; after it, mc.do is unavailable in that program. Read calls do not acquire the body. '
      + 'No imports, process, filesystem, network or protected raw bot access. Calls must be awaited serially. For a delay use await bot.waitForTicks(ticks) with an integer from 1 to 200. The sandbox has no global setTimeout. '
      + `Limits: ${METHOD_LIMITS.sourceChars} chars, ${METHOD_LIMITS.calls} action/SDK calls (${METHOD_LIMITS.reads} local reads), ${METHOD_LIMITS.actions} action groups, ${METHOD_LIMITS.durationMs}ms (max ${METHOD_LIMITS.maxDurationMs}ms). `
      + 'One body program and one offline syntax validation may run concurrently. New admitted body work, stop, death, disconnect, World stop or timeout revoke body execution and its own pending task; validation has no body lease. '
      + 'Omit waitMs for immediate admission; {runId} reads result and call summaries, {runId,call} expands one complete SDK call; {} lists the last eight run summaries, {stop:true} cancels the current run. '
      + '{validate:true,name,code} checks syntax without running any action. Program completion does not certify a learned method. '
      + 'Expand an SDK call to inspect its actual fields before interpreting results; compare the returned observations with the method objective before saving verified claims. '
      + 'Alternatively use {procedure:{handle,revision},params,validate?} to resolve and run a pinned agent-mc.procedure/v1 dependency graph (legacy cortico.procedure/v1 is also accepted) for adapter minecraft-method/v1. '
      + 'await methods.run(alias,params) composes only declared dependency versions; all share this program\'s budgets and body lease. Source is loaded directly from the selected blobs, without copying it through model context. '
      + 'Procedure terminal events carry an execution UUID and persistent receipt for explicit goal review/adoption by the owning Persona; completion alone is not proof of improvement. '
      + '{library:{op:"list"}} lists your scoped editable methods; read uses id and optional revision. '
      + 'promote requires a completed mc.do with observed effect. candidates reads the safe System 1 pool without running code. '
      + 'Reviewed built-in work scripts use {routine:{op:"list"}}, {routine:{op:"read",id:"farm_harvest"}} and {routine:{op:"run",id},params}. Only run also accepts routine.params instead of top-level params. '
      + 'Read supplies the exact parameter schema/source/conditions; run uses the same queue, cancellation and runId receipts without copying code through the model. '
      + 'Built-in work result outcome/goalCompleted/remaining are observed task evidence; a completed JavaScript program can still report blocked or partial work. '
      + 'After a validated syntax run, save uses id, code, description, conditions, parent (null for new; current revision for edits), validationRunId. '
      + 'dependencies maps aliases to exact saved references for methods.run; existing parents retain old child versions. '
      + 'evidence reads persisted actual executionId/call; review links an explicit outcome/assessment/context to that version and receipt; adopt selects an assessed version for later retrieval, without changing a running program. '
      + 'Returns a pinned procedure reference; execution is explicit. Earlier revisions and negative assessments remain readable for revision/rollback. Library saves never edit engine files or claim verified improvement.',
    parameters: { type: 'object', properties: {
      name: { type: 'string', minLength: 1, maxLength: 80 },
      library: METHOD_LIBRARY_SCHEMA,
      find: BLOCK_FIND_SCHEMA,
      native:NATIVE_INVOCATION_SCHEMA,
      routine: WORK_ROUTINE_SCHEMA,
      code: { type: 'string', minLength: 1, maxLength: METHOD_LIMITS.sourceChars },
      procedure: { type: 'object', properties: { handle: { type: 'string' }, revision: { type: 'string' } }, required: ['handle', 'revision'] },
      params: { type: 'object', additionalProperties: true },
      durationMs: { type: 'integer', minimum: 1000, maximum: METHOD_LIMITS.maxDurationMs },
      waitMs: { type: 'integer', minimum: 0, maximum: 30000, description: 'Wait for the same run within this reply; zero keeps immediate admission. Expiring this wait does not cancel execution.' },
      scene:{type:'object',additionalProperties:false,properties:{op:{type:'string',enum:['capture','list','read']},id:{type:'string',pattern:'^[a-z][a-z0-9-]{0,63}$'},target:{type:'array',items:{type:'number'},minItems:3,maxItems:3},radius:{type:'integer',minimum:3,maximum:16}},required:['op']},
      validate: { type: 'boolean' }, runId: { type: 'integer', minimum: 1 },
      api: { type: 'string', description: 'index lists the program SDK and exposed Mineflayer API; mc.do/mc.state/mc.flightPlan or a native method name returns its result contract on demand.' },
      call: { type: 'integer', minimum: 1, maximum: METHOD_LIMITS.reads + METHOD_LIMITS.calls }, stop: { type: 'boolean' },
    }, required: [] },
  },
  {
    name: 'mc_do',
    tags: ['act'],
    description:
      'Task ID=acceptance. Await terminal minecraft.task. queue顶层勿轮询。goto:at[x,z]/[x,y,z]；goto_player/follow:name；look/swim/tunnel:at[x,y,z]；server_travel:command+at；eat/equip/grindstone:item；harvest:block+at；collect:block 勿填 at；smelt:input+fuel；take:item+count（at、from互斥）或at+all:true；stow/toss:item+count≤64；build:material+anchors:[[x,y,z]]|blueprint+at。方块at；实体不写 at，use/find/attack:target。entityId整数 never UUID。anvil combine/repair:item+with。craft:item；line锚点2个。stow禁slot。use:方块at。build 也可 material+on:[{at,face}]。实体填类型/玩家名，跟随只认在线。示例 {"steps":[{"skill":"menu_close"}]}。server_travel:command+at[x,y,z]. observe:sites/voxels/rays，勿填 radius。No goto direction, look yaw or attack selectors. menu_close not window. needs:prior steps. flight:at. chat:text. Use only skill enum. ride: board {target:"boat"}, steer {to:[x,y,z]}, dismount {off:true}. keepBoat:true only with off. recover:true separately. '
      + 'Submit known steps together. Queued work continues in the background. Link a timed permission command and its movement with needs in one group. Flight waits up to 2 seconds for the server to confirm permission after sending the command. '
      + 'Default submission waits for combat and replaces pending tasks. Use queue:"now" for immediate food or escape. Start with eat, flee or surface to take control during low-health combat. Environmental rescue still has priority. '
      + 'Use queue:"append" to add work, or queue:"afterCheckpoint" for a safe detour that resumes the original task. Container and transaction groups finish their operation first. A blocked task leaves later tasks queued. '
      + 'A single plain chat or vanilla /msg, /tell, /w to a named player with default queue and no needs/expect sends immediately while movement continues. Send independent replies separately from a long goto. Other commands and chat inside multi-step groups retain queue order.',
    parameters: {
      type: 'object',
      properties: {
        queue: QUEUE_SCHEMA,
        // items 是一份扁平字段池,由 skills.ts 注册表生成:每技能的必填与横向规则
        // 由签名与 mc_help 陈述,parseSteps 裁决(判别式 oneOf 见 stepSchemaOf 注释)
        steps: {
          type: 'array', minItems: 1,
          description: SKILL_SIGNATURE_DOC,
          items: SKILL_STEP_SCHEMA,
        },
        lessonRef: { type: 'string', description: 'Only when applying a lesson: mc-memory:<id>:<revision>.' },
      },
      examples: [{ steps: [{ skill: 'observe', ...SPATIAL_QUERY_EXAMPLE }] }],
      required: ['steps'],
    }
  },
  {
    name: 'mc_flight_plan',
    tags: ['read'],
    description: 'Preview a whole flight route before casting, without moving or consuming permission. Use subdivide:true to turn distant endpoints into short diagonal or vertical legs with executable dependent steps. Each point starts at the previous projected endpoint, including relative coordinates. Returns collisions, total time, budget fit and final support. Only loaded geometry is checked; execution revalidates. Unknown duration is not unlimited.',
    parameters: {
      type: 'object',
      properties: {
        points: { type: 'array', minItems: 1, maxItems: FLIGHT_PLAN_MAX_POINTS,
          items: { type: 'object', properties: {
            at: { anyOf: [{ type: 'string' }, { type: 'array', minItems: 3, maxItems: 3,
              items: { anyOf: [{ type: 'number' }, { type: 'string' }] } }] },
            land: { type: 'boolean', description: 'false=hover; default=true requires safe support at this point' },
          }, required: ['at'], additionalProperties: false } },
        budgetMs: { type: 'integer', minimum: 1,
          description: 'Available milliseconds from current server instructions, supplied by caller; does not grant or renew flight' },
        subdivide: { type: 'boolean', description: 'Split distant endpoints into client-sized legs; intermediate legs hover, each requested point keeps its land choice. Returns absolute mc_do steps with needs dependencies.' },
      },
      required: ['points'],
    },
  },
  {
    name: 'mc_observe', tags: ['read', 'snapshot'],
    description: 'summary 无过滤。原始页加 detail:"full"。仅 {"mode":"scene_graph","radius":16} 收 radius (8..28)。{"mode":"rays"} 前方扇扫 15 条，24 格。水平环视只改第2项 {"mode":"rays","rays":[[0,0,24],[0,90,24],[0,180,24],[0,-90,24]]} 1..' + SPATIAL_QUERY_LIMITS.rays + ' [pitch,yaw,range] 相对， pitch ±90°, yaw ±180° (left +90, right -90), 0<range<=64。query_anchor=脚位，非容器。{"mode":"sites","sites":[[1,64,2]]} 绝对坐标，至多4格. voxels: bounds=[-2,-1,-2,2,2,2], 脚位相对偏移，6个整数 -16..16，Y 也相对。dense 自最低 Y 排列；续页仅用 next_safe_read 的 cursor，不带 bounds/format。 modes: summary/voxels/rays/sites/camp/scene_graph. '
      + VOXEL_QUERY_DOC,
    parameters: IMMEDIATE_SPATIAL_SCHEMA,
  },
  {
    name: 'mc_scout',
    tags: ['read'],
    description:
      'Queue read-only observations in steps:[{skill,...}]. Use mc_observe for immediate data without queue admission. Queued observe preserves full step observation data. ' + VOXEL_QUERY_DOC + ' For probe, shape is required: line/rect/triangle/arc/box, together with that shape’s coordinates; use mc_help skill:probe for its exact signature. For a simple nearby scene use mc_visual or observe. Also supports observe (compact site geometry, voxels or collision rays), plus goto/flight/build/excavate/tunnel (always dry-run). Each trial uses the actual current position and world, without projecting an earlier trial destination or materials. needs gates on prior trial outcomes only, not hypothetical execution. Flight checks one segment before permission is granted; use mc_flight_plan for a projected multi-leg flight. Same queue and task events; does not change the world.',
    parameters: {
      type: 'object',
      properties: {
        steps: {
          type: 'array',
          description: SCOUT_SKILL_DOC,
          items: SCOUT_STEP_SCHEMA,
        },
        queue: SCOUT_QUEUE_SCHEMA,
      },
      examples: [{ steps: [{ skill: 'observe', ...SPATIAL_QUERY_EXAMPLE }] }],
      required: ['steps'],
    },
  },
  {
    name: 'mc_review_view', tags: ['read'], bodyControl: 'independent', interruptible: true,
    description: 'Live VLM eyes (non-blocking) for surroundings, entrances, buildings, conflicts, companions & scenery. Top level: mode, purpose, focus (text). structure_survey only first/third. overview for seen terrain, submap BEV. godview 3D prebuild_review/build_critique: only camera/blueprint fields inside godview.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        force_image: { type: 'boolean' },
        mode: { type: 'string', enum: [...SCENE_REVIEW_MODES] },
        focus: { type: 'string', maxLength: 200 },
        purpose: { type: 'string', enum: [...SCENE_REVIEW_PURPOSES] },
        godview: GODVIEW_COMPACT_SCHEMA,
      },
    },
  },
  { ...MINECRAFT_ANALYSIS_TOOL, bodyControl: 'independent' },
  { ...BLUEPRINT_SUBMIT_TOOL, bodyControl: 'independent' },
  {
    name: 'mc_visual',
    tags: ['read'],
    barrierAfter: true,
    description:
      'Capture the actual rendered Minecraft scene with time, location and physical readings. The host interprets the image. '
      + 'A first-person request can return inexpensive voxel evidence if a nearby solid wall fills the view. Set force_image:true when appearance or wall text matters. '
      + 'Inspect entrances, routes and visible players. background=true accepts one observation job immediately and later delivers its result as a minecraft.visual event; '
      + 'acceptance does not mean the image is ready. Only one observation may remain in flight, '
      + 'including synchronous calls; wait for its result instead of switching call modes to repeat it. '
      + 'Pending results arrive as events. A call made while an observation '
      + 'is pending ends the current decision turn; queued game actions keep running. Inspect '
      + 'combat situations, item icons and open menus, as well as buildings and landscapes. '
      + 'Compare fresh observations to check action results. include_hud includes the current game '
      + 'interface. A still image does not prove intent, motion or hidden facts; move to a useful vantage '
      + 'or compare another view when needed. '
      + 'This is observation only and never places or breaks blocks.',
    parameters: {
      type: 'object',
      properties: {
        mode: {
          type: 'string', enum: ['first', 'third', '3dview', 'godview', 'overview', 'submap'],
          description: 'Default first: eye view without avatar. godview=pure-client 4-corner 3D aerial building showcase/inspection. submap=compact local BEV + fixed 6-face HUD keyframe (auto-reused within 24m). third=external view, 3dview=angled spectator view, overview=north-up coordinate photograph.',
        },
        overview: OVERVIEW_SCHEMA,
        godview: GODVIEW_CAMERA_SCHEMA,
        fov: { type: 'number', minimum: 30, maximum: 140, description: 'first/third vertical field of view in degrees; default 120. Does not change look direction or reveal occluded terrain.' },
        focus: {
          type: 'string', maxLength: 160,
          description: 'What you want to inspect: an entrance, nearby player, combat result, menu, item or building. This labels the observation; it does not move the camera.',
        },
        include_hud: { type: 'boolean', description: 'Include visible health, items, notices and open menus. Default false captures the 3D scene alone.' },
        raw: { type: 'boolean', description: 'Return the image directly instead of a separate focused observation. Default false.' },
        force_image: { type: 'boolean', description: 'Skip the nearby-wall voxel preflight. Useful for a sign, surface detail or targeted still image.' },
        background: { type: 'boolean', description: 'Accept a background observation job and deliver its actual result in a minecraft.visual event. Analyzed reports retain saved image references; raw or fallback results include the image. Omitted follows the World visual.background setting (default false). Explicit false waits for the result. Local background waiting is capped at 75 seconds; a model request already running may finish later.' },
      },
      required: [],
    },
  },
  {
    // 规矩是常驻内部状态,不是外部世界,也不是记忆/工作区——`write` 是四个 tag 里唯一
    // 说得通的那个,同时保证它不进只读 fork 的装配。没有 barrierAfter:没有要复核的东西。
    name: 'mc_policy',
    tags: ['write'],
    readOnlyCall: args => Object.keys(args).length === 0,
    description:
      'Set standing rules for how the work gets done in Minecraft. Takes effect immediately, '
      + 'does not queue behind tasks. Call with no fields to read the current rules back.',
    parameters: { ...POLICY_SCHEMA, description: POLICY_DOC },
  },
  {
    name: 'mc_social',
    tags: ['write'],
    bodyControl: 'independent',
    readOnlyCall: args => {
      const action = typeof args.action === 'string' ? args.action : 'list';
      return action === 'list' || action === 'get' || action === 'resolve';
    },
    description:
      'Manage the server-wide social roster (player accounts, unique nicknames/aliases, relationship, familiarity 0..100, '
      + 'affinity -100..100, and notes). Shared across worlds on the same server so frequent players and nicknames are not '
      + 'forgotten or mixed up. Duplicate nicknames across different players are rejected unless reassign:true.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'get', 'set', 'resolve'], description: 'Operation (default list).' },
        account: { type: 'string', minLength: 1, maxLength: 40, description: 'Exact Minecraft login account name.' },
        player: { type: 'string', minLength: 1, maxLength: 40, description: 'Alias for account.' },
        query: { type: 'string', minLength: 1, maxLength: 40, description: 'Account or nickname for get/resolve.' },
        aliases: { type: 'array', items: { type: 'string' }, description: 'Replace player nickname list.' },
        addAliases: { type: 'array', items: { type: 'string' }, description: 'Add one or more unique nicknames.' },
        removeAliases: { type: 'array', items: { type: 'string' }, description: 'Remove nicknames from this player.' },
        relation: { type: 'string', maxLength: 64, description: 'Short relationship label (e.g. 队友/好友/领居).' },
        notes: { type: 'string', maxLength: 300, description: 'Concise profile note.' },
        familiarity: { type: 'number', minimum: 0, maximum: 100 },
        affinity: { type: 'number', minimum: -100, maximum: 100 },
        affinityDelta: { type: 'number', minimum: -100, maximum: 100 },
        pinned: { type: 'boolean', description: 'Keep this friend pinned in roster summaries and protect against eviction.' },
        reassign: { type: 'boolean', description: 'Allow moving an alias currently bound to another account.' },
        all: { type: 'boolean', description: 'Include low-familiarity strangers in list.' },
      },
      required: [],
    },
  },
  {
    // 目标表与规矩同一档:常驻内部状态,不是外部世界也不是记忆 —— `write`。
    // 没有 barrierAfter:登记完没有要复核的世界事实。
    name: 'mc_goal',
    tags: ['write'],
    bodyControl: 'independent',
      description:
      'Optionally track projects in this world in five slots (#1..#5). '
      + 'Operations (one per call): {} lists slots; no top-level status/action; add:{text,plan:[{id?,dependsOn?,do,verify|judgment}],kind?,target?,projectId?,siteId?,structureId?}; '
      + 'revise:{slot,expectedRevision,text,plan,reason} (reason optional); milestone:{slot,step,judgment,evidenceId?}; '
      + 'reopen:{slot,step,reason}; block:{slot,reason,step?,kind?} (material_shortage keeps stock); defer with pause:slot or pause:{slot,reason}; resume:slot after conditions change; anchorSign:{slot,pos,dimension?,text?}; done:slot; cancel permanently with drop:{slot,expectedRevision,reason}. Actions can run without a slot. '
      + 'Try alternatives when blocked. Keep the slot while doing other work. Recheck before resuming. '
      + 'A verify condition must directly establish its milestone result. The evaluator only tests '
      + 'the supplied predicate; it does not check its semantic relevance. Use judgment with actual '
      + 'evidence for understood information, conversation and server command results. '
      + 'Use verify for current position, stock, equipment or entities. inventory excludes gear and offhand. For materials to be consumed use judgment with the actual receipt. equipment uses slot and item. A failed observation or a scan without a hit does not establish absence or safety. '
      + 'Judgment registration records the host claim; it is not independent world verification. '
      + 'Call with no fields to read them all back. Scoped to world, account and Agent. When dataDir is configured, '
      + 'intentions and historical judgments survive restarts; mechanical conditions are rechecked and no actions are replayed. '
      + 'Without dataDir this table is temporary. Personal memories remain in your own notes.' + GOAL_CLOSURE_CONTRACT,
    parameters: {
      type: 'object',
      additionalProperties: false,
      examples: [
        {
          add: {
            text: 'Have a diamond sword',
            kind: '收集',
            target: 'diamond_sword',
            plan: [{ do: 'Have a diamond sword in inventory', verify: { source: 'inventory', item: 'minecraft:diamond_sword', count: '>=1' } }],
          },
        },
        {
          revise: {
            slot: 1,
            expectedRevision: 1,
            text: 'Updated project goal',
            reason: 'Observed terrain or priorities changed',
            plan: [{ do: 'Complete the updated milestone', judgment: 'Confirm from live observation' }],
          },
        },
        { milestone: { slot: 1, step: 1, judgment: 'Verified from live observation' } },
      ],
      properties: {
        add: {
          type: 'object',
          description: '挂一条新目标并给出可核验的实施计划,落在最小的空格上;五格全占着就不挂。',
          properties: {
            text: { type: 'string', description: '一句话说清这条目标是什么。' },
            plan: GOAL_PLAN_SCHEMA,
            blueprint: {
              type: 'string',
              description: '这条目标对应的蓝图键(可不填)。绑了蓝图就不再收计数:'
                + '进度以蓝图游标为准,current/total/unit 会被丢掉。',
            },
            kind: {
              type: 'string',
              description: '可选追踪类型,自由写:建造/收集/击杀/捕获/探索/运输/种植/收获/红石/生存等。',
            },
            target: { type: 'string', description: '可选计数对象:物品、实体、地点、距离或工程阶段。' },
            current: { type: 'number', minimum: 0, description: '可选初始进度,默认 0。' },
            total: { type: 'number', minimum: 0, description: '可选目标总数。' },
            unit: { type: 'string', description: '可选单位,如 个/只/格/趟/分钟/阶段。' },
            projectId: { type: 'string', description: '可选项目 ID。' },
            siteId: { type: 'string', description: '可选营地/工地 ID。' },
            structureId: { type: 'string', description: '可选建筑结构 ID。' },
          },
          required: ['text', 'plan'],
        },
        revise: {type:'object',additionalProperties:false,required:['slot','expectedRevision','text','plan'],
          description:'Host-authored revision of an existing goal; preserves identity and returns both original and replacement plans and recorded counts. New milestones require fresh evidence. Numeric progress is a host report, not a live world reading or proof of completion.',
          properties:{slot:{type:'integer',minimum:1,maximum:GOAL_SLOTS},expectedRevision:{type:'integer',minimum:1},
            restartAttempt:{type:'boolean',description:'仅已确认本人新场次时配合 target 和新 plan；不沿用原进度。'},
            text:{type:'string',minLength:1,maxLength:2000},reason:{type:'string',minLength:1,maxLength:2000},plan:GOAL_PLAN_SCHEMA,
            blueprint:{anyOf:[{type:'string'},{type:'null'}]},
            target:{anyOf:[{type:'string'},{type:'null'}]},
            progress: {
              anyOf: [
                {
                  type: 'object', additionalProperties: false, required: ['current'],
                  properties: {
                    current: { type: 'number', minimum: 0 },
                    total: { anyOf: [{ type: 'number', minimum: 0 }, { type: 'null' }] },
                    unit: { anyOf: [{ type: 'string' }, { type: 'null' }] },
                  },
                },
                { type: 'null' },
              ],
              description: '显式修订登记计数，非实时观测或成果证明；请在 reason 引用实际依据。省略整个 progress 保留旧计数，null 清除；对象里的 total/unit 省略则保留，null 表示未知。不适用于蓝图目标。',
            }}},
        milestone: {
          type: 'object',
          description: '完成当前最前面的 judgment 里程碑；机械里程碑不能用它代填。',
          properties: {
            slot: { type: 'integer', minimum: 1, maximum: GOAL_SLOTS },
            step: { anyOf: [{ type: 'integer' }, { type: 'string' }], description: '1 起序号、id 或唯一完整步骤文字。' },
            judgment: { type: 'string', description: '现场复看后的明确判断及依据。' },
            evidenceId: { type: 'string', description: '可选。仅本世界当前步骤的地标观察编号或转存凭证，16位小写十六进制，mc_goal 空参查。绑定原位置和时间。' },
          },
          required: ['slot', 'step', 'judgment'],
        },
        reopen: {
          type: 'object',
          description: '显式撤回一项已经登记的 judgment 里程碑。',
          properties: {
            slot: { type: 'integer', minimum: 1, maximum: GOAL_SLOTS },
            step: { anyOf: [{ type: 'integer' }, { type: 'string' }], description: '1 起序号、id 或唯一完整步骤文字。' },
            reason: { type: 'string', description: '为什么需要重新判断。' },
          },
          required: ['slot', 'step', 'reason'],
        },
        block: {
          type: 'object',
          description: '受阻保留计划。明确缺料时保留用料，实测随身补齐登记的缺口后恢复，不自动施工或交付。',
          properties: {
            kind: { type:'string', enum:['material_shortage','access','dependency','other'], description:'仅缺料选 material_shortage。权限选 access，等队友等前置条件选 dependency。' },
            slot: { type: 'integer', minimum: 1, maximum: GOAL_SLOTS },
            reason: { type: 'string' },
            step: { anyOf: [{ type: 'integer' }, { type: 'string' }], description: '1 起序号、id 或唯一完整步骤文字。' },
          },
          required: ['slot', 'reason'],
        },
        pause: {
          anyOf: [
            { type: 'integer', minimum: 1, maximum: GOAL_SLOTS },
            { type: 'object', properties: { slot: { type: 'integer', minimum: 1, maximum: GOAL_SLOTS }, reason: { type: 'string' } }, required: ['slot'] },
          ],
          description: '暂停挂起目标（保留计划并释放材料预留）。',
        },
        resume: { type: 'integer', minimum: 1, maximum: GOAL_SLOTS, description: '恢复已暂停或阻塞的目标。' },
        anchorSign: {
          type: 'object',
          description: '登记目标对应的实体告示牌/成书锚点坐标。',
          properties: {
            slot: { type: 'integer', minimum: 1, maximum: GOAL_SLOTS },
            pos: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3 },
            dimension: { type: 'string' },
            text: { type: 'string' },
          },
          required: ['slot', 'pos'],
        },
        done: {
          type: 'integer',
          description: '明确结案,槽位号 1..5。plan 的每项里程碑都有新鲜旁证后才受理。',
        },
        drop: {
          anyOf: [{ type: 'integer', minimum: 1, maximum: GOAL_SLOTS }, {
            type: 'object', additionalProperties: false, required: ['slot', 'expectedRevision', 'reason'],
            properties: { slot: { type: 'integer', minimum: 1, maximum: GOAL_SLOTS },
              expectedRevision: { type: 'integer', minimum: 1 }, reason: { type: 'string', minLength: 1, maxLength: 2000 },
              cancelProject: { type:'string', minLength:1, description:'永久撤销已开工项目须明确原蓝图键。受阻请用 block 或 pause。' } },
          }],
          description: '永久撤销。仅未开工的活动目标可只给槽位号。',
        },
      },
      required: [],
    },
  },
  {
    // 路标属于常驻内部状态，使用 write；set 自行核验世界事实，无 barrierAfter。
    // 工具只提供查询与写入；移动由 mc_do 的 goto 执行。
    name: 'mc_map',
    tags: ['write'],
    bodyControl: 'independent',
    readOnlyCall: args => Object.keys(args).length === 0,
    description:
      'Use camp:{name,pos,radius} to persist a named camp in the current server/world/account. Read its observed facilities and container contents via mc_bag detail:camp. '
      + `Register dimension-tagged named places in this world (kind MUST be one of Chinese enum: ${MAP_KINDS.join('/')}) — up to 24. Call with no fields to read them all back with the bearing `
      + 'and distance for places in your current dimension. Tied to the current world and empty after a restart '
      + 'or a world change, so the lasting copy belongs in your own notes.' + GOAL_CLOSURE_CONTRACT,
    parameters: {
      type: 'object',
      description: '一次只受理一件事。set 收数组 = 一次把笔记里那份地图整个装载回来。',
      properties: {
        camp: {type:'object',additionalProperties:false,required:['name'],properties:{
          action:{type:'string',enum:['register','archive','merge'],description:'Default register.'},
          name:{type:'string',minLength:1,maxLength:64},
          mergeFrom:{type:'string',minLength:1,maxLength:64,description:'Camp to merge & archive when action=merge.'},
          pos:{type:'array',items:{type:'integer'},minItems:3,maxItems:3,description:'Defaults to your current block.'},
          radius:{type:'integer',minimum:1,maximum:128,description:'3D radius in blocks, default 24.'}}},
        // schema 中 set 一律为数组；受理侧也兼容单个对象。
        set: {
          type: 'array',
          items: MARK_SCHEMA,
          description: '登记路标:一条也写成一条的数组,一次交多条 = 把笔记里那份地图整个装载回来。'
            + '名字已经有了 = 改那一处。',
        },
        drop: { type: 'string', description: '撤掉这个名字的路标。' },
        rename: {
          type: 'object',
          description: '给一处路标改名。',
          properties: {
            from: { type: 'string', description: '现在的名字。' },
            to: { type: 'string', description: '改成的新名字。' },
          },
          required: ['from', 'to'],
        },
      },
      required: [],
    },
  },
  {
    // 蓝图与目标、规矩同一档:常驻内部状态。`write` 同时保证它不进只读 fork 的装配;
    // 没有 barrierAfter:save 的回执自己就说清了收没收下,没有另一份要复核的世界事实。
    name: 'mc_blueprint',
    tags: ['write'],
    readOnlyCall: args => Object.keys(args).every(key =>
      key === 'catalog' || key === 'inspect' || key === 'prep' || key === 'rehearse'
      || (key === 'import_file' && (args.import_file as { list?: unknown } | undefined)?.list === true)),
    description:
      'Use one top-level operation, no action field. Manage blueprints: catalog, import_template, import_file, plan, rehearse (3D virtual build sim), prep, design, inspect, replace_material, patch, save, accept, unload.',
    parameters: {
      type: 'object',
      description: BLUEPRINT_DOC,
      additionalProperties: false,
      properties: {
        plan: {
          type: 'object', additionalProperties: false,
          description: 'Terrain planner: road/paddy/plaza/grade.',
          properties: {
            kind: { type: 'string', enum: ['road', 'paddy', 'farm', 'plaza', 'grade'] },
            key: { type: 'string' },
            name: { type: 'string' },
            from: {},
            to: {},
            at: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 3 },
            width: { type: 'integer', enum: [1, 3, 5], description:'1: narrow road. Exact XYZ deck blocks from/to, auto routing.' },
            margin: { type: 'integer', minimum: 2, maximum: 6 },
            routing: { type: 'string', enum: ['auto', 'organic', 'straight'] },
            size: { type: 'array', items: { type: 'integer', minimum: 5, maximum: 24 }, minItems: 2, maxItems: 2 },
            style: { type: 'string', maxLength: 24 },
            crop: { type: 'string', enum: ['wheat', 'carrots', 'potatoes', 'beetroots'] },
            terraces: { type: 'integer', enum: [1, 2] },
            lanterns: { type: 'boolean' },
          },
          required: ['kind', 'key'],
        },
        import_file: {
          type: 'object', additionalProperties: false,
          description: 'Import .litematic/.schem/.nbt (or list:true).',
          properties: {
            list: { type: 'boolean' },
            path: { type: 'string', maxLength: 260 },
            key: { type: 'string' },
            name: { type: 'string' },
            rotate: { type: 'integer', enum: [0, 90, 180, 270] },
            site_mode: { type: 'string', enum: ['new', 'retrofit'] },
            replace: { type: 'object', additionalProperties: { type: 'string' } },
          },
        },
        rehearse: {
          type: 'object', additionalProperties: false,
          description: '3D virtual build sim (clear->foundation->build+scaffold->teardown) + viewer stream.',
          properties: {
            key: { type: 'string' },
            at: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3 },
          },
          required: ['key'],
        },
        design: {
          type: 'object', additionalProperties: false,
          description: 'Async deep-model site-adapted blueprint design (no build starts).',
          properties: {
            key: { type: 'string' },
            name: { type: 'string' },
            brief: { type: 'string', maxLength: 4000 },
            at: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3 },
            size: { type: 'array', items: { type: 'integer', minimum: 3, maximum: 24 }, minItems: 3, maxItems: 3 },
          },
          required: ['key', 'brief'],
        },
        catalog: {
          type: 'object',
          description: '查询参考蓝图目录。',
          additionalProperties: false,
          properties: { query: { type: 'string', maxLength: BLUEPRINT_CATALOG_QUERY_MAX } },
        },
        import_template: {
          type: 'object',
          description: '装载参考蓝图。',
          additionalProperties: false,
          properties: { id: { type: 'string' }, key: { type: 'string' }, name: { type: 'string' } },
          required: ['id', 'key'],
        },
        prep: {
          type: 'object',
          description: '零开销生存备料依赖树(key或targets)。',
          additionalProperties: false,
          properties: {
            key: { type: 'string' },
            label: { type: 'string', maxLength: 48 },
            targets: {
              type: 'array',
              minItems: 1,
              maxItems: 16,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  item: { type: 'string', maxLength: 64 },
                  count: { type: 'integer', minimum: 1, maximum: 2048 },
                },
                required: ['item', 'count'],
              },
            },
          },
        },
        inspect: {
          type: 'object',
          description: '查摘要与现场缺口。gapOffset 从 0 分页，不能与设计格 cells 同传。',
          additionalProperties: false,
          properties: {
            key: { type: 'string' },
            gapOffset: { type: 'integer', minimum: 0 },
            cells: { type: 'array', items: BLUEPRINT_CELL_SCHEMA, minItems: 1, maxItems: BLUEPRINT_CELL_INSPECT_LIMIT },
          },
          required: ['key'],
        },
        replace_material: {
          type: 'object',
          description: '一键将已装载蓝图中的指定材质替换为另一种现有材料（如 white_wool → spruce_planks），自动保留朝向属性与当前工地锚点，立即生效可直接 build 续建。',
          additionalProperties: false,
          properties: {
            key: { type: 'string' },
            from: { type: 'string', description: '原方块英文 id（如 white_wool）' },
            to: { type: 'string', description: '目标方块英文 id（如 spruce_planks）' },
            y_min: { type: 'integer', minimum: 0, description: '可选：仅替换该局部层及以上' },
            y_max: { type: 'integer', minimum: 0, description: '可选：仅替换该局部层及以下' },
            only_unbuilt: { type: 'boolean', description: '工地默认保留全部已建格，true 仅换未建格；确需改动已建部分才传 false' },
            replacements: {
              type: 'array', minItems: 1, maxItems: 16,
              description: '可选：一次提交多组 {from, to, y_min?, y_max?} 换料规则',
              items: {
                type: 'object', additionalProperties: false,
                properties: {
                  from: { type: 'string' },
                  to: { type: 'string' },
                  y_min: { type: 'integer', minimum: 0 },
                  y_max: { type: 'integer', minimum: 0 },
                },
                required: ['from', 'to'],
              },
            },
          },
          required: ['key'],
        },
        patch: {
          type: 'object',
          description: '局部格修订（key+base_content_hash+edits，需 accept），或整图换料（key+ops:[{op:"replace_material",from,to}] / key+from+to，立即生效）。',
          additionalProperties: false,
          properties: {
            key: { type: 'string' },
            base_content_hash: { type: 'string', pattern: '^[0-9a-fA-F]{64}$' },
            from: { type: 'string', minLength: 1, maxLength: BLUEPRINT_CELL_STATE_LIMIT },
            to: { type: 'string', minLength: 1, maxLength: BLUEPRINT_CELL_STATE_LIMIT },
            y_min: { type: 'integer', minimum: 0 },
            y_max: { type: 'integer', minimum: 0 },
            only_unbuilt: { type: 'boolean' },
            ops: {
              type: 'array', minItems: 1, maxItems: 16,
              items: {
                type: 'object', additionalProperties: false,
                properties: {
                  op: { type: 'string' },
                  from: { type: 'string', minLength: 1, maxLength: BLUEPRINT_CELL_STATE_LIMIT },
                  to: { type: 'string', minLength: 1, maxLength: BLUEPRINT_CELL_STATE_LIMIT },
                  y_min: { type: 'integer', minimum: 0 },
                  y_max: { type: 'integer', minimum: 0 },
                },
                required: ['from', 'to'],
              },
            },
            replace: {
              type: 'array', minItems: 1, maxItems: 16,
              items: {
                type: 'object', additionalProperties: false,
                properties: {
                  from: { type: 'string', minLength: 1, maxLength: BLUEPRINT_CELL_STATE_LIMIT },
                  to: { type: 'string', minLength: 1, maxLength: BLUEPRINT_CELL_STATE_LIMIT },
                  y_min: { type: 'integer', minimum: 0 },
                  y_max: { type: 'integer', minimum: 0 },
                },
                required: ['from', 'to'],
              },
            },
            edits: {
              type: 'array', minItems: 1, maxItems: BLUEPRINT_PATCH_LIMIT,
              items: {
                type: 'object', additionalProperties: false,
                properties: {
                  at: BLUEPRINT_CELL_SCHEMA,
                  from: { type: 'string', minLength: 1, maxLength: BLUEPRINT_CELL_STATE_LIMIT },
                  to: { type: 'string', minLength: 1, maxLength: BLUEPRINT_CELL_STATE_LIMIT },
                },
                required: ['at', 'from', 'to'],
              },
            },
          },
          required: ['key'],
        },
        save: {
          type: 'object',
          description: '交一份现成的设计（推荐用 ops 声明式建造原语，或用 palette+layers；分批仅支持 layers 时加 append:true）。后台构思必须带任务说明里的 job_id。',
          properties: {
            key: { type: 'string' },
            name: { type: 'string' },
            job_id: { type: 'string', description: '只给后台构思交稿：照任务说明里的不可变 job_id 原样填写。' },
            version_id: {
              type: 'string',
              description: '分批续交时照首批回执里的不可变 version_id 原样填写；首批不填。',
            },
            site_mode: {
              type: 'string', enum: ['new', 'retrofit'],
              description: 'new=空地新建;retrofit=先探测再改造现有结构。两种都不会自动清场。',
            },
            size_xyz: { type: 'array', items: { type: 'integer' }, minItems: 3, maxItems: 3 },
            fill_default: { type: 'string', enum: ['air', 'structure_void'], description: 'ops 默认背景格。' },
            ops: {
              type: 'array', minItems: 1, maxItems: MAX_DSL_OPS,
              description: '声明式建造原语（set/fill/walls/frame/gable_roof/hip_roof/window/door/staircase/plinth/porch/chimney/flower_box/lantern_post/archway），与 palette/layers 二选一。',
              items: { type: 'object' },
            },
            axis_order: { type: 'string', enum: ['YZX'], description: '轴序只有这一种;不写按它解释。' },
            palette: { type: 'array', items: { type: 'string' } },
            layers: {
              type: 'array',
              description: '满矩阵 layers[y][z][x],每个值是 palette 的整数索引。',
              items: {
                type: 'array',
                items: {
                  type: 'array',
                  items: { type: 'integer', minimum: 0 },
                },
              },
            },
            append: { type: 'boolean', description: '这一批接着上一批的层往后放。' },
          },
          // 支持 ops 或 palette+layers 两种交稿；axis_order 仅支持 YZX，缺失时自动补齐。
          required: ['key', 'site_mode', 'size_xyz'],
        },
        accept: {
          type: 'object',
          description: '把完整 draft 提升成当前可执行版本；版本 id 与内容摘要都要照回执原样填写。',
          properties: {
            key: { type: 'string' },
            version_id: { type: 'string' },
            content_hash: { type: 'string' },
          },
          required: ['key', 'version_id', 'content_hash'],
        },
        reserve_override: {
          type: 'object',
          description: '紧急情况下限时借用蓝图保留料；首次实际借料后登记需补料。',
          properties: {
            reason: { type: 'string', description: '为什么这次必须动保留料。' },
            ttl_sec: { type: 'integer', minimum: 1, maximum: 600 },
            max_blocks: { type: 'integer', minimum: 1, maximum: 64 },
          },
          required: ['reason', 'ttl_sec', 'max_blocks'],
        },
        unload: { type: 'string', description: '卸掉这一份(设计连缓存一起没)。' },
      },
      required: [],
    },
  },
  {
    // 只读查询:同步返回,不进队列(排在正在做的那件事后面
    // 等于对的是那件事做完之后的世界,而她问的是现在)。
    name: 'mc_check',
    tags: ['read'],
    description:
      'Check what you believe against the world: hand in a list of assertions, get back only the differences. '
      + 'Read-only and instant: it never moves you and never touches the world, it only reads chunks that are '
      + 'already loaded. Use it before writing a conclusion (where something is, whether it exists, whether it '
      + 'worked) into your notes.',
    parameters: {
      type: 'object',
      description: CHECK_DOC,
      properties: {
        checks: {
          type: 'array',
          description: `1–${CHECK_MAX_ASSERTS} 条。单格 {"at":[x,y,z],"is":"stone"}，背包 {"inv":{"torch":">=8"}}。更多格式见工具帮助。`,
          items: { type: 'object' },
        },
      },
      required: ['checks'],
    },
  },
  {
    name: 'mc_view_map',
    tags: ['read'],
    bodyControl: 'independent',
    readOnlyCall: () => true,
    description:
      'Read a carried in-game filled map. List maps with list:true, or get its north-up picture, scale, '
      + 'coverage and landmarks. The main hand takes priority, followed by off hand and inventory; pass id to choose. '
      + 'Choose target:[x,z] from the 128×128 map to get a route clue. World coordinates require map metadata; '
      + 'a lone fresh player marker gives only a conditional relative estimate. image:false gives text alone. Never moves or changes equipment.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'integer', minimum: 0, maximum: 2147483647, description: '成品地图编号。默认优先手持。' },
        list: { type: 'boolean', description: '只列出身上地图和画面接收状态。与 id、target 分开用。' },
        target: { type: 'array', minItems: 2, maxItems: 2,
          items: { type: 'number', minimum: 0, maximum: 127.5 }, description: '地图左上为 [0,0]，指定目标 [x,z]。' },
        image: { type: 'boolean', description: '默认返回 PNG，false 只返回文字和数据。' },
      },
      required: [],
      additionalProperties: false,
    },
  },
  /* 同轮且读数指纹相同的重复查询返回短回执。 */
  {
    name: 'mc_bag',
    tags: ['read', 'snapshot'],
    description:
      'Read inventory. detail:"slots" is personal (no at). Use at:[x,y,z] only with detail:"storage" for prior chest counts. item filters stacks by name. windowSlot/pages only for detail:"book". Or compare requirements (required = total needed, keep = amount you choose to retain) to current stock. Shows how many of the 36 slots are used, what is in them, '
      + 'what is in your hand, and what armour you are wearing. Read-only and instant — '
      + 'it never moves you, never touches the world and never touches the work queue. '
      + 'Use detail:"camp" to list durable camps, then pass camp by name for last-observed facilities and storage, optional item and offset. These positions are not proof of ownership or live stock. '
      + 'Set item to a material ID, Chinese material name, or exact custom display name to count current carried stock. Use detail:"storage" with item to also locate equipment, open container and historical chest records, or detail:"storage" (optionally with category:"weapon_gear"|"tool"|"consumable"|"material"|"misc"|"special") without item for a structured warehouse overview. '
      + 'To recall a specific chest or look for items mentioned in a question, use detail:"storage" with at:[x,y,z] and/or query. Counts are the last window totals, not trade amounts. '
      + 'Closed virtual backpacks are not included. Chest locations and counts are historical until reopened; they remain available when carried inventory is still syncing. '
      + 'Use detail:"slots" for both identifiers of each carried stack: inventorySlot for player inventory 0–35, windowSlot for the player window 9–44. Use the field required by the transfer. item and category filter stacks together; freeSlots always covers the entire carried inventory. '
      + 'Use detail:"equipment" by itself for exact enchantments and durability of worn items and the offhand. '
      + 'Use detail:"changes" for the latest confirmed net change across carried slots, or item alone for a typed current carried quantity. '
      + 'Read game guidebooks and custom books in your synced inventory without opening them: detail:"book" lists books, then pass windowSlot and page (1-based) to read a page. '
      + 'Ask this instead of re-submitting a task to find out what you are carrying. '
      + 'Once per turn: asking again in the same turn returns a one-line pointer to the answer above.',
    parameters: { type: 'object', properties: {
      item: { type: 'string', description: 'Optional focused stock lookup by material ID, Chinese material name, or exact custom display name.' },
      detail: { type: 'string', enum: ['summary', 'slots', 'changes','storage','book','camp','equipment'], description: 'Default summary; slots reads the player window (9–44); changes returns latest net changes; storage gives a categorized warehouse overview or locates a specific item; book lists or reads carried books; equipment expands worn items and the offhand.' },
      category: { type: 'string', description: 'For detail:slots or detail:storage without item. Filter by weapon_gear(武器装备), tool(实用工具), consumable(消耗品), material(耗材建材), misc(杂物), or special(特殊珍贵). Slots also accept food(食物) for registry foods including risky items.' },
      at:{type:'array',items:{type:'integer'},minItems:3,maxItems:3,description:'Implies detail:storage when omitted. Recall the chest at exact XYZ and separately labelled adjacent elevations.'},
      query:{type:'string',maxLength:512,description:'detail:storage searches chest history. With detail:slots alone, a short item name (1–128) is an alias for item.'},
      camp: {type:'string',maxLength:64,description:'Registered camp name for detail:camp.'},
      windowSlot: { type: 'integer', minimum: 9, maximum: 45, description: 'detail:book only. Use the player window slot from the book list (45 is offhand).' },
      page: { type: 'integer', minimum: 1, description: 'detail:book with windowSlot only. One book page, first page is 1.' },
      offset: {type:'integer',minimum:0,description:'For a changes continuation, copy offset and revision; for camp pass nextOffset.'},
      revision: {type:'string',maxLength:64,description:'Inventory-change revision returned with a continuation.'},
      requirements: { type: 'array', minItems: 1, description: 'Targeted planning read, instead of item/detail. Material IDs count all stack variants. Keep amounts are your assumptions for this query.',
        items: { type: 'object', additionalProperties: false, required: ['item', 'required'], properties: {
          item: { type: 'string', description: 'Exact registered material ID.' },
          required: { type: 'integer', minimum: 0, description: 'Total input needed for this task, before subtracting stock.' },
          keep: { type: 'integer', minimum: 0, description: 'Amount of this material to leave untouched; defaults to zero.' },
        } } },
    }, required: [] },
  },
  {
    name: 'mc_window',
    tags: ['read', 'snapshot'],
    description:
      'Read the server window/menu that is open right now: its title and every '
      + 'container slot with item id, display name and lore lines. Read-only and instant — it clicks nothing. '
      + 'Also reports when the server still has a window open that the client could not model (commands are then refused). '
      + 'For an opened book set bookPage to its 1-based page number; for carried books use mc_bag detail:book. '
      + 'Use the slot numbers with mc_do {"skill":"menu_click","slot":N}; close with {"skill":"menu_close"}.',
    parameters: { type: 'object', properties: { bookPage: { type: 'integer', minimum: 1 } }, required: [] },
  },
  {
    name: 'mc_queue',
    tags: ['read', 'snapshot'],
    description:
      'Inspect a missing historical receipt or recover queue state after a gap. Read-only. '
      + 'Prefer current state and task events to polling or resubmitting. '
      + 'Default output includes a compact historical terminal summary; taskId reads that task’s full original receipt (latest 64 tasks in this World), '
      + 'or detail:"full" expands the latest receipt. Task terminal events arrive automatically; queued work continues without polling or another model turn. '
      + 'Once per turn: asking again in the same turn returns a one-line pointer to the answer above.',
    parameters: { type: 'object', properties: {
      taskId: { type: 'integer', minimum: 1, description: 'Optional task identity for its complete historical terminal receipt.' },
      detail: { type: 'string', enum: ['summary', 'full'], description: 'Default summary; full expands the latest terminal receipt.' },
    }, required: [] },
  },
  {
    name: 'mc_blocked',
    tags: ['read', 'snapshot'],
    description:
      'Read the last few steps that did not work out: when, which task, which step, and the '
      + 'verbatim reason each one reported. Read-only and instant. Ask this instead of re-submitting '
      + 'a task to find out why it failed. '
      + 'Once per turn: asking again in the same turn returns a one-line pointer to the answer above.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'mc_stop',
    tags: ['act'],
    description:
      'Clear the Minecraft work queue: stop what is being done right now and drop everything waiting behind it. '
      + 'Death recovery continues on this connection; stopping the World or disconnecting cancels it.',
    parameters: { type: 'object', properties: {}, required: [] }
  },
  {
    name: 'mc_escape',
    tags: ['act'],
    description:
      'Cheat: teleport to the NEAREST safe anchor (your respawn bed/anchor, the world spawn, '
      + 'or a place you marked as 家/床 on mc_map) keeping all items, and clear the work queue. '
      + 'ONLY for getting genuinely unstuck — when movement or the task truly cannot make progress. '
      + 'It is NOT a way to travel: do not use it to get somewhere you could walk to. '
      + 'Say something to the audience first. The nearest anchor may still be far from here; '
      + 'the receipt lists every candidate with its distance and says which one it used.',
    parameters: { type: 'object', properties: {}, required: [] }
  },
];

/** Only generic Minecraft tools are declared here; server extensions supply their own tools. */
export function minecraftToolDecls(): ReadonlyArray<Omit<ToolDef, 'handler'>> { return MINECRAFT_TOOL_DECLS; }
