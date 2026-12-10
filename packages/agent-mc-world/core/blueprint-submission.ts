import {
  forEachCell, isAirState, isStructureVoidState, validateBlueprintLabel, type BlueprintLabel,
  type NormalizedBlueprint, type PositionXYZ, type SizeXYZ, type VoxelMetrics,
} from './blueprint.ts';
import {
  BLUEPRINT_MATERIAL_NOTE, billForSteps, BLUEPRINT_MAX_OUTPUT_CHARS, renderBlueprintFailures, type BlueprintPlan,
} from './blueprint-plan.ts';
import {
  BLUEPRINT_CELL_INSPECT_LIMIT, BLUEPRINT_CELL_STATE_LIMIT, BLUEPRINT_PATCH_LIMIT, BLUEPRINT_REPLACE_LIMIT,
  isBlueprintCellPosition, type BlueprintCellPosition, type BlueprintCellEdit, type BlueprintMaterialReplacement,
} from './blueprint-patch.ts';
import type { BlueprintVersionIdentity } from './blueprint-resource.ts';
import { BLUEPRINT_SUPPORT_DOC, type BlueprintStateFailure } from './blueprint-registry.ts';
import { zhName } from './names.ts';


/** 交稿格式那一段。认知档的 brief 读这一份;交上来的东西过同一个 save。 */
const BLUEPRINT_FORMAT_DOC = [
  '交稿格式二选一：',
  '1) 声明式原语 ops（建筑首选，自动处理朝向/门窗/轮廓）:',
  '{"key":"<键>","name":"<人话名字>","site_mode":"new|retrofit","size_xyz":[X,Y,Z],"fill_default":"air|structure_void",',
  ' "ops":[{"op":"plinth",...},{"op":"frame",...},{"op":"walls",...},{"op":"gable_roof",...},{"op":"porch",...},{"op":"chimney",...},{"op":"flower_box",...},{"op":"lantern_post",...},{"op":"archway",...}]}',
  '2) Palette 矩阵方案:',
  '{"key":"<键>","name":"<人话名字>","site_mode":"new|retrofit","size_xyz":[X,Y,Z],"axis_order":"YZX",',
  ' "palette":["minecraft:air","minecraft:oak_planks","minecraft:oak_stairs[facing=north,half=bottom]"],',
  ' "layers":[ 第0层, 第1层, … ]}',
  '· layers[y][z][x] 是 palette 的整数索引;实际画出的矩阵是尺寸权威,size_xyz 写偏会按实测尺寸登记并在回执说明;',
  '· y=0 是最低层(地面那层),X 从西到东,Z 从北到南;',
  '· site_mode 必须选:new=空地新建;retrofit=在现有结构上改,第一次 build 只探测不动方块。'
    + '两种一样:矩阵里有冲突格就得审阅后带 confirm:true 才清掉,谁都不会自动清场;',
  '· palette 写完整的 Java block-state 串,带属性就整串写;不写属性会按 1.20.6 的默认值补;',
  `· 不限某一条边;palette 编码后的整份输出 ≤${BLUEPRINT_MAX_OUTPUT_CHARS} 字符,超了按层 append 也不会绕过总预算;`,
  '· 不属于设计的格默认用 minecraft:structure_void(保留原状);minecraft:air 只表示明确清空,施工仍需 confirm:true;',
  '· 水/岩浆源、耕地、土径、age=0 作物、火会编译成桶/工具/种植动作;'
    + '刷怪塔、农场、陷阱坑与红石机构都按最终方块状态画进同一张图;',
  '· 流动液体、成熟作物等过程状态不收;传送门等没有可靠施工动作的状态仍会点名拒收;',
  '· 门、床这类占两格的:只写主部件那一格与它的从部件(上半格/床头),两格都要在矩阵里对得上。',
  BLUEPRINT_SUPPORT_DOC,
].join('\n');

/** 蓝图工具的用法说明(schema description) */
export const BLUEPRINT_CATALOG_QUERY_MAX = 160;

export const BLUEPRINT_DOC = [
  '一次只受理一项蓝图操作（建房/造景优先查阅内置精品模板库 catalog + import_template，可配 replace_material 一键换料；若现成模板不满足特殊地形/改建/定制创意，也开放 design 或 save 直接生成）:',
  '· {"catalog":{"query":"城堡"}} —— 搜索内置精品参考模板（涵盖住宅大厅、城堡防御、村落工坊、东方奇幻、园林地标等 22 套）。catalog:{} 列出全部模板；只返回尺寸、用料和说明。',
  '· {"import_template":{"id":"stone-castle-keep","key":"my-keep"}} —— 把选中的现成模板装载为新蓝图。'
    + '可加 name；已有键须保留。导入后会自动附带备料工序拆解，缺料可用 replace_material 换成本地易得材料，并用 mc_scout 预演后施工。',
  '· {"prep":{"key":"my-keep"}} —— 按当前随身与箱库库存，把该蓝图剩余方块拆解为四段工序：①箱库直取 ②原材料采集 ③烧炼与合成加工（含燃料/切石机提示）④专用泥土脚手架与工具准备，以及可选本地换料提示。',
  '· {"design":{"key":"…","at":[x,y,z],"size":[sx,sy,sz],"brief":"…"}} —— 当现成模板均不匹配特殊地形改建或定制风格时，由强模型结合现场高程与库存现算精确体素蓝图（单模块体积 ≤2800 格）。',
  '· {"save":{…}} —— 直接交一份大模型生成的设计（支持 ops 声明式原语或 palette 矩阵）;',
  '  太大就分批:每批带同样的 key/size_xyz/palette,加 "append":true,layers 只放接着的几层。'
    + '分批齐了先成为 draft,不会替换当前可执行版本。',
  '  替换已有工地的设计也会先成为 draft，回执会列出明确清空格的变化。',
  '· {"inspect":{"key":"castle","cells":[[0,0,0]]}} —— 读局部 [x,y,z] 的精确设计状态与版本摘要。',
  '· {"replace_material":{"key":"home-v2","from":"white_wool","to":"spruce_planks"}} —— '
    + '一键整图换料（支持多条 replacements:[{from,to,y_min?,y_max?}]），自动保留朝向等属性并保留当前工地锚点，换完直接 build 续建。',
  '· {"patch":{"key":"castle","base_content_hash":"…","edits":[{"at":[0,0,0],"from":"minecraft:stone","to":"minecraft:cobblestone"}]}}'
    + ' —— 只改点名格并重新编译成草稿，其他格保留；核对后 accept，再用 mc_scout 复测工地。',
  '· {"accept":{"key":"farm-v2","version_id":"…","content_hash":"…"}} —— '
    + '核对回执里的版本与摘要后,把完整 draft 提升成当前可执行版本。',
  '· {"reserve_override":{"reason":"紧急脱困","ttl_sec":30,"max_blocks":8}} —— '
    + '限时借用蓝图保留料;原因、时效和最大块数缺一不可,用后标记需补料。',
  '· {} —— 看现在装载着哪几份、施工到哪儿了、还缺什么。',
  '· {"unload":"home-v2"} —— 卸掉一份(设计连缓存一起没,本世界的施工进度也没)。',
  '装载着的图用 mc_do 的 build 施工:{"skill":"build","blueprint":"farm-v2","at":[x,y,z]}。',
  BLUEPRINT_MATERIAL_NOTE,
  'retrofit 首次只做初探。两种工地同待遇:有冲突格就要审阅无误后同锚点加 "confirm":true,'
    + '才会清掉那些格再施工——没有哪一种会自动清场。',
  '',
  BLUEPRINT_FORMAT_DOC,
].join('\n');

/**
 * 语义写(save / unload)之后那句提醒。**只跟增删改**:施工进度、锚点这类机械变化
 * 一个字都不催(PWSR 收紧第二条)。设计本身能跨重启,所以这句说的是"记键",
 * 不是"要丢了"。
 */
export const BLUEPRINT_OVERNIGHT_NOTE = '\n(键和一句描述记进你的笔记;整份数据别抄进去,那是这边的活。)';

export type BlueprintOp =
  | { kind: 'query' }
  | { kind: 'catalog'; query?: string }
  | { kind: 'import'; id: string; label: BlueprintLabel }
  | { kind: 'inspect'; key: string; cells?: BlueprintCellPosition[] }
  | { kind: 'prep'; key: string }
  | { kind: 'patch'; key: string; baseContentHash: string; edits: BlueprintCellEdit[] }
  | { kind: 'replaceMaterial'; key: string; replacements: BlueprintMaterialReplacement[]; onlyUnbuilt?: boolean }
  | {
      kind: 'save'; submission: Record<string, unknown>; label: BlueprintLabel; append: boolean;
      jobId: string | null; versionId: string | null;
    }
  | { kind: 'design'; key: string; name: string | null; brief: string; at?: PositionXYZ; size?: PositionXYZ }
  | { kind: 'accept'; key: string; versionId: string; contentHash: string }
  | { kind: 'reserveOverride'; reason: string; ttlMs: number; maxBlocks: number }
  | { kind: 'unload'; key: string };

const BLUEPRINT_OPERATIONS = ['save', 'design', 'accept', 'reserve_override', 'unload', 'catalog', 'import_template', 'inspect', 'prep', 'patch', 'replace_material', 'replaceMaterial'] as const;

function parseMaterialReplacements(body: Record<string, unknown>): BlueprintMaterialReplacement[] | { error: string } {
  const listRaw: unknown[] = [];
  if (typeof body.from === 'string' && typeof body.to === 'string') {
    listRaw.push({
      from: body.from,
      to: body.to,
      ...(body.y_min !== undefined ? { y_min: body.y_min } : {}),
      ...(body.y_max !== undefined ? { y_max: body.y_max } : {}),
    });
  } else if (Array.isArray(body.replacements)) {
    listRaw.push(...body.replacements);
  } else if (Array.isArray(body.replace)) {
    listRaw.push(...body.replace);
  } else if (Array.isArray(body.ops)) {
    for (const item of body.ops) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return { error: 'replace_material 每项需要 {from, to}' };
      }
      const rec = item as Record<string, unknown>;
      const opNorm = typeof rec.op === 'string' ? rec.op.trim().toLowerCase().replace(/[^a-z]/g, '') : '';
      if (rec.op !== undefined && !['replacematerial', 'replace', 'swapmaterial', 'swap'].includes(opNorm)) {
        return { error: `不支持的 patch.ops 类型「${String(rec.op)}」；换料请用 replace_material` };
      }
      listRaw.push(rec);
    }
  }
  if (listRaw.length < 1 || listRaw.length > BLUEPRINT_REPLACE_LIMIT) {
    return { error: `replace_material 要提供 from+to 或 1–${BLUEPRINT_REPLACE_LIMIT} 条 replacements:[{from,to}]` };
  }
  const out: BlueprintMaterialReplacement[] = [];
  for (const item of listRaw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { error: 'replace_material 每项需要 {from, to}' };
    }
    const rec = item as Record<string, unknown>;
    const from = typeof rec.from === 'string' ? rec.from.trim() : '';
    const to = typeof rec.to === 'string' ? rec.to.trim() : '';
    if (!from || !to || from.length > BLUEPRINT_CELL_STATE_LIMIT || to.length > BLUEPRINT_CELL_STATE_LIMIT) {
      return { error: 'replace_material 每项要写非空的原方块 from 和目标方块 to（如 white_wool → spruce_planks）' };
    }
    const yMin = rec.y_min;
    const yMax = rec.y_max;
    if (yMin !== undefined && (!Number.isSafeInteger(yMin) || (yMin as number) < 0)) {
      return { error: 'replace_material.y_min 要是非负整数' };
    }
    if (yMax !== undefined && (!Number.isSafeInteger(yMax) || (yMax as number) < 0)) {
      return { error: 'replace_material.y_max 要是非负整数' };
    }
    out.push({
      from,
      to,
      ...(yMin !== undefined ? { y_min: yMin as number } : {}),
      ...(yMax !== undefined ? { y_max: yMax as number } : {}),
    });
  }
  return out;
}

/** `{}` 查询已装载的图纸。每次只受理一个顶层操作。 */
export function parseBlueprintArgs(args: Record<string, unknown>, allowDesign = false): BlueprintOp | { error: string } {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return { error: 'mc_blueprint 要一个对象;仅 {} 是查询。' };
  if (Object.keys(args).some(key => !BLUEPRINT_OPERATIONS.some(op => op === key))) {
    return { error: 'mc_blueprint 不接受 action/op 等未知顶层字段。查询用 {};交稿用 {save:{key,site_mode,size_xyz,palette,layers}}。先查 mc_tool_help 的真实 schema;未保存、未设计或施工。' };
  }
  const given = BLUEPRINT_OPERATIONS.filter((k) => Object.hasOwn(args, k));
  if (given.length === 0) return { kind: 'query' };
  if (given.length > 1) {
    return { error: `一次只受理一件事,这次给了 ${given.join(' 和 ')};分开调用` };
  }
  const which = given[0];
  if (which === 'design' && !allowDesign) return { error: 'No background design service is connected. Submit {save:{key,site_mode,size_xyz,palette,layers}}.' };
  if (which === 'unload') {
    const key = typeof args.unload === 'string' ? args.unload.trim() : '';
    if (!key) return { error: 'unload 要一个蓝图键(字符串)' };
    return { kind: 'unload', key };
  }
  const raw = args[which];
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { error: `${which} 要一个对象` };
  }
  const body = raw as Record<string, unknown>;
  if (which === 'catalog') {
    if (Object.keys(body).some(key => key !== 'query')) return { error: 'catalog 只接受可选的 query' };
    const query = body.query;
    if (query === undefined) return { kind: 'catalog' };
    if (typeof query !== 'string' || query.length > BLUEPRINT_CATALOG_QUERY_MAX) {
      return { error: `catalog.query 要一个不超过 ${BLUEPRINT_CATALOG_QUERY_MAX} 字符的字符串` };
    }
    return { kind: 'catalog', query };
  }
  if (which === 'reserve_override') {
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    const ttlSec = body.ttl_sec;
    const maxBlocks = body.max_blocks;
    if (!reason) return { error: 'reserve_override.reason 要写明这次为什么必须动蓝图保留料' };
    if (!Number.isSafeInteger(ttlSec) || (ttlSec as number) < 1 || (ttlSec as number) > 600) {
      return { error: 'reserve_override.ttl_sec 要 1..600 秒的整数' };
    }
    if (!Number.isSafeInteger(maxBlocks) || (maxBlocks as number) < 1 || (maxBlocks as number) > 64) {
      return { error: 'reserve_override.max_blocks 要 1..64 的整数' };
    }
    return { kind: 'reserveOverride', reason, ttlMs: (ttlSec as number) * 1000, maxBlocks: maxBlocks as number };
  }
  let label: BlueprintLabel;
  try {
    label = validateBlueprintLabel(body);
  } catch (e) {
    const err = e as { path?: string; reason?: string; message?: string };
    return { error: `${which}.${err.path ?? '?'}: ${err.reason ?? err.message ?? '写法不对'}` };
  }
  if (which === 'design') {
    if (Object.keys(body).some(key => !['key', 'name', 'brief', 'at', 'size'].includes(key))
      || typeof body.brief !== 'string' || !body.brief.trim() || body.brief.length > 4000) {
      return { error: 'design 要 key、最多 4000 字的 brief 及可选 name、at([x,y,z])、size([sx,sy,sz])。' };
    }
    let at: PositionXYZ | undefined;
    if (body.at !== undefined) {
      if (!Array.isArray(body.at) || body.at.length !== 3 || !body.at.every(v => typeof v === 'number' && Number.isSafeInteger(v))) {
        return { error: 'design.at 要是 [x, y, z] 整数世界坐标。' };
      }
      at = [body.at[0], body.at[1], body.at[2]];
    }
    let size: PositionXYZ | undefined;
    if (body.size !== undefined) {
      if (!Array.isArray(body.size) || body.size.length !== 3
        || !body.size.every(v => typeof v === 'number' && Number.isSafeInteger(v) && v >= 3 && v <= 24)) {
        return { error: 'design.size 要是 [sx, sy, sz]（每维 3..24 的整数）。' };
      }
      const volume = body.size[0] * body.size[1] * body.size[2];
      if (volume > 2800) {
        return {
          error: `design.size 体积 ${body.size[0]}×${body.size[1]}×${body.size[2]}=${volume} 超过单份蓝图设计上限 2800 格（易导致后台构思超时或超出预演体积）；大型城堡/建筑群请拆成多份相邻模块（如主堡 <=13×11×13、角塔 <=7×13×7、城墙/庭院模块）分块设计。`,
        };
      }
      size = [body.size[0], body.size[1], body.size[2]];
    }
    return { kind: 'design', key: label.key, name: label.name ?? null, brief: body.brief.trim(), ...(at ? { at } : {}), ...(size ? { size } : {}) };
  }
  if (which === 'import_template') {
    if (Object.keys(body).some(key => key !== 'id' && key !== 'key' && key !== 'name')) {
      return { error: 'import_template 只接受 id、key 和可选的 name' };
    }
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) return { error: 'import_template.id 要填目录中的模板 ID' };
    return { kind: 'import', id, label };
  }
  if (which === 'prep') {
    if (Object.keys(body).some(key => key !== 'key')) {
      return { error: 'prep 只接受 key（已装载的蓝图键）' };
    }
    return { kind: 'prep', key: label.key };
  }
  if (which === 'inspect') {
    const { cells } = body;
    if (Object.keys(body).some(key => key !== 'key' && key !== 'cells')) {
      return { error: `inspect 只接受 key 和可选的 cells（1–${BLUEPRINT_CELL_INSPECT_LIMIT} 个局部 [x,y,z] 整数坐标）` };
    }
    if (cells === undefined) {
      return { kind: 'inspect', key: label.key };
    }
    if (!Array.isArray(cells) || cells.length < 1 || cells.length > BLUEPRINT_CELL_INSPECT_LIMIT
      || ![...cells].every(isBlueprintCellPosition)) {
      return { error: `inspect.cells 要 1–${BLUEPRINT_CELL_INSPECT_LIMIT} 个局部 [x,y,z] 整数坐标，查整张摘要时省略 cells` };
    }
    return { kind: 'inspect', key: label.key, cells };
  }
  if (which === 'replace_material' || which === 'replaceMaterial') {
    if (Object.keys(body).some(key => !['key', 'from', 'to', 'y_min', 'y_max', 'only_unbuilt', 'onlyUnbuilt', 'replacements', 'replace', 'ops'].includes(key))) {
      return { error: 'replace_material 接受 key + (from, to[, y_min, y_max, only_unbuilt]) 或 key + replacements:[{from,to}]' };
    }
    const rawOnly = body.only_unbuilt ?? body.onlyUnbuilt;
    if (rawOnly !== undefined && typeof rawOnly !== 'boolean') {
      return { error: 'replace_material.only_unbuilt 要是布尔值（true 仅换未建格、false 含已建格整图换）' };
    }
    const parsed = parseMaterialReplacements(body);
    if ('error' in parsed) return parsed;
    return { kind: 'replaceMaterial', key: label.key, replacements: parsed, ...(rawOnly !== undefined ? { onlyUnbuilt: rawOnly } : {}) };
  }
  if (which === 'patch') {
    if (body.replace !== undefined || body.ops !== undefined || (typeof body.from === 'string' && typeof body.to === 'string')) {
      const rawOnly = body.only_unbuilt ?? body.onlyUnbuilt;
      if (rawOnly !== undefined && typeof rawOnly !== 'boolean') {
        return { error: 'patch.only_unbuilt 要是布尔值' };
      }
      const parsed = parseMaterialReplacements(body);
      if ('error' in parsed) return parsed;
      return { kind: 'replaceMaterial', key: label.key, replacements: parsed, ...(rawOnly !== undefined ? { onlyUnbuilt: rawOnly } : {}) };
    }
    const baseContentHash = typeof body.base_content_hash === 'string' ? body.base_content_hash.toLowerCase() : '';
    if (Object.keys(body).some(key => !['key', 'base_content_hash', 'edits'].includes(key))
      || !/^[0-9a-f]{64}$/.test(baseContentHash)) {
      return { error: 'patch 要 key、base_content_hash(照原图 64 位摘要)和 edits；整图换料请用 replace_material:{key,from,to}' };
    }
    if (!Array.isArray(body.edits) || body.edits.length < 1 || body.edits.length > BLUEPRINT_PATCH_LIMIT) {
      return { error: `patch.edits 要 1–${BLUEPRINT_PATCH_LIMIT} 项局部修改` };
    }
    const edits: BlueprintCellEdit[] = [];
    for (const value of body.edits) {
      if (!value || typeof value !== 'object' || Array.isArray(value)
        || Object.keys(value).some(key => !['at', 'from', 'to'].includes(key))
        || !isBlueprintCellPosition(value.at) || typeof value.from !== 'string' || typeof value.to !== 'string'
        || [value.from, value.to].some(state => state.length < 1 || state.length > BLUEPRINT_CELL_STATE_LIMIT)) {
        return { error: 'patch.edits 每项要局部坐标 at:[x,y,z]、原状态 from 和新状态 to' };
      }
      edits.push({ at: value.at, from: value.from, to: value.to });
    }
    return { kind: 'patch', key: label.key, baseContentHash, edits };
  }
  if (which === 'accept') {
    const versionId = typeof body.version_id === 'string' ? body.version_id.trim() : '';
    const contentHash = typeof body.content_hash === 'string' ? body.content_hash.trim().toLowerCase() : '';
    if (!versionId) return { error: 'accept.version_id 要照 draft 回执原样填写' };
    if (!/^[0-9a-f]{64}$/.test(contentHash)) return { error: 'accept.content_hash 要照 draft 回执填写 64 位摘要' };
    return { kind: 'accept', key: label.key, versionId, contentHash };
  }
  const jobId = typeof body.job_id === 'string' && body.job_id.trim() ? body.job_id.trim() : null;
  const versionId = typeof body.version_id === 'string' && body.version_id.trim() ? body.version_id.trim() : null;
  return { kind: 'save', submission: body, label, append: body.append === true, jobId, versionId };
}

/** 分批 save 的缓冲：层数按声明的 Y 齐了才进入完整 draft。 */
export interface BlueprintStreamDraft {
  kind: 'stream';
  versionId: string;
  sourceJobId: string | null;
  label: BlueprintLabel;
  size: SizeXYZ;
  siteMode: 'new' | 'retrofit';
  paletteKey: string;
  palette: unknown[];
  layers: unknown[];
  at: number;
}

/** 完整但尚未提升的版本；只可按 version id + content hash 精确接受。 */
export interface BlueprintReadyDraft extends BlueprintVersionIdentity {
  kind: 'ready';
  sourceJobId: string | null;
  label: BlueprintLabel;
  blueprint: NormalizedBlueprint;
  plan: BlueprintPlan;
  metrics: VoxelMetrics;
  repairText: string;
  at: number;
  replacementBase?: BlueprintVersionIdentity & { preserveAnchors: boolean };
}

export interface BlueprintDesignJob {
  id: string;
  key: string;
  name?: string;
  at: number;
  baseVersionId: string | null;
  baseGeneration: number;
  outputVersionId: string | null;
}

/** 一份提交里 size_xyz 的浅读(分批要在受理之前就知道总层数) */
export function readSize(value: unknown): SizeXYZ | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const nums = value.map((v) => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null));
  return nums.every((n): n is number => n !== null) ? [nums[0], nums[1], nums[2]] : null;
}

/**
 * 每一批的廉价形状检查:行数、每行格数、索引在不在 palette 里。
 * 精确到 `layers[y][z][x]`——分批的错要能当场指出来,不能攒到最后一批才说。
 */
export function checkLayerShape(
  layer: unknown,
  y: number,
  size: SizeXYZ,
  paletteSize: number,
): string | null {
  if (!Array.isArray(layer)) return `layers[${y}]: 这一层应该是一个数组`;
  if (layer.length !== size[2]) return `layers[${y}]: 这一层应有 ${size[2]} 行(Z),给了 ${layer.length} 行`;
  for (let z = 0; z < layer.length; z++) {
    const row: unknown = layer[z];
    if (!Array.isArray(row)) return `layers[${y}][${z}]: 这一行应该是一个数组`;
    if (row.length !== size[0]) {
      return `layers[${y}][${z}]: 这一行应有 ${size[0]} 格(X),给了 ${row.length} 格`;
    }
    for (let x = 0; x < row.length; x++) {
      const cell: unknown = row[x];
      if (!Number.isSafeInteger(cell)) return `layers[${y}][${z}][${x}]: 这一格应该是 palette 的整数索引`;
      const index = cell as number;
      if (index < 0 || index >= paletteSize) {
        return `layers[${y}][${z}][${x}]: palette 索引 ${index} 越界,对照表只有 0..${paletteSize - 1}`;
      }
    }
  }
  return null;
}

export { renderBlueprintFailures };

export function blueprintCompanionConflictText(key: string, plan: BlueprintPlan): string | null {
  const conflicts = plan.companionConflicts;
  if (!conflicts?.length) return null;
  return `蓝图「${key}」有 ${conflicts.length} 个多格方块的伴随格冲突。施工未开始；请先修订蓝图。\n`
    + renderBlueprintFailures(conflicts);
}

/** 用料 top:「橡木木板 96、圆石 60、玻璃 24」 */
export function materialsTop(plan: BlueprintPlan, top = 3): string {
  const lines = billForSteps(plan.steps).lines
    .sort((left, right) => right.need - left.need || left.item.localeCompare(right.item))
    .slice(0, top);
  return lines.length === 0
    ? '无需施工物品'
    : lines.map((line) => `${zhName(line.item)} ${line.need}`).join('、');
}

export function blueprintVoidCounts(blueprint: NormalizedBlueprint): { clear: number; preserve: number } {
  let clear = 0;
  let preserve = 0;
  forEachCell(blueprint, (_x, _y, _z, state) => {
    if (isStructureVoidState(state)) preserve++;
    else if (isAirState(state)) clear++;
  });
  return { clear, preserve };
}

export function blueprintModeText(blueprint: NormalizedBlueprint): string {
  return blueprint.site_mode === 'new' ? '空地新建' : '现有结构改造';
}

/** 认知档的任务说明:她读到的是"World 交办的一件事",所以只说要办什么与怎么交稿 */
function blueprintDesignBrief(
  key: string,
  name: string | null,
  brief: string,
  previous = '',
  jobId = '',
): string {
  return [
    `设计一项 Minecraft 结构或工程,这一份的键是「${key}」${name ? `,名字叫「${name}」` : ''}。`,
    previous.trim() ? `这是同键修订轮。上一版与现场反馈:\n${previous.trim()}` : '',
    '',
    '我在主意识那一侧刚写下的要求原文:',
    '"""',
    brief.trim(),
    '"""',
    '',
    '若要求涉及外观、房间布局或既有建筑改造，可先用 mc_visual 看当前位置的真实画面；'
      + '看不到的背面和隐藏结构不要从截图臆测。图只给外观依据，方块与权限仍以现场试算为准。',
    `交稿 = 调 mc_blueprint 的 save 把设计交回来,key 必须是「${key}」。`,
    jobId ? `这轮构思的不可变 job_id 是「${jobId}」；每次 save 都必须原样带 job_id。` : '',
    '先根据需求选择 site_mode:new 用于空地新建;retrofit 用于在现有结构上修改。',
    '先把原要求逐项写成验收点，再确定外形、空间和功能，最后编码逐层矩阵；提交前对照矩阵核验，不能只在说明里声称已经画了。',
    '建筑按用途与原要求检查入口、门窗、室内可用空间、层间通路和屋顶：入口与通路能实际走通，居住空间留足两格净高；要求多层时楼梯连通各层。农场、轨道、红石等工程按自身功能验收，家具只按实际需求配置。',
    '屋顶的坡度、楼梯朝向和高差应与要求一致；门、床等多格部件要配对。材料和装饰形成一致风格，避免随机拼接。未知现场条件列为待核验，不能算作已满足。',
    BLUEPRINT_MATERIAL_NOTE,
    '交稿说明列出原要求与设计对应的位置、尚待现场验证的条件，以及适合本工程的施工阶段；每阶段写明需用物品和完成判据。可按地基、主体、屋顶、功能布置分段备料和施工，不以收齐整项工程全部材料为开工前提。',
    BLUEPRINT_FORMAT_DOC,
    'save 会当场校验:不过就把精确到某一格的错误回给你,照着改再交一次;',
    '一次交不下就分批(带 "append":true,layers 只放接着的几层,层数齐了自动收下)。',
    '**以「带本轮 job_id 的 save 成功」为准算交稿完成**;最后一段用第一人称写回(“我设计了……”),' +
      '说清我设计了什么、交了什么,它会原样浮到主意识那一侧。',
  ].join('\n');
}
