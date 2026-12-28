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
import type { LandscapeKind, LandscapePlanRequest, LandscapePointInput, PaddyCrop } from './blueprint-landscape.ts';
import type { ResourceTarget } from './resource-planner.ts';
import { zhName } from './names.ts';


/** 交稿格式那一段。认知档的 brief 读这一份;交上来的东西过同一个 save。 */
const BLUEPRINT_FORMAT_DOC = [
  'save 格式二选一：1) ops 原语 {"key","site_mode":"new|retrofit","size_xyz":[X,Y,Z],"ops":[...]}；2) Palette 矩阵 {"key","site_mode","size_xyz","axis_order":"YZX","palette":[...],"layers":[[[...]]]}（y=0最低，X西→东，Z北→南）。',
  `总编码≤${BLUEPRINT_MAX_OUTPUT_CHARS}字；非设计格用 minecraft:structure_void，air 表示清空（清场需 confirm:true）；水/耕地/土径/age=0作物自动编译为桶/锄/锹/种植动作；作物下方画 farmland，门/床须含主从两格。`,
].join('\n');

/** 蓝图工具的用法说明(schema description) */
export const BLUEPRINT_CATALOG_QUERY_MAX = 160;

export const BLUEPRINT_DOC = [
  '一次只受理一项操作（先选模板或零开销 plan；开工前建议 rehearse 虚拟沙盒预演或 prebuild_review 3D 验收）：',
  '· catalog:{query?} 24套模板 | import_template:{id,key} | import_file:{list:true|path,key,rotate?} 导 .litematic/.schem/.nbt。',
  '· plan:{kind:"road|paddy|plaza|grade",key,...} 零开销地形现算：road(from,to,width?:1|3|5,routing?:auto|straight，1=两端三维路面，沿坡绕行)、paddy、plaza、grade(from:"<蓝图键>",margin?:2..6)。',
  '· rehearse:{key,at?:[x,y,z]} 虚拟空间四阶段施工预演(清场/托底/退场施工与脚手架/零残留拆架)并推 3D 播放器。',
  '· prep:{key|targets} 备料依赖树 | design:{key,brief,at?,size?} 定制(≤2800格) | save/patch/accept/inspect/replace_material/{}/unload。',
  '施工：mc_do {"skill":"build","blueprint":"<key>","at":[x,y,z]}。',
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
  | {
      kind: 'importFile';
      list?: true;
      path?: string;
      key?: string;
      name?: string;
      rotate?: 0 | 90 | 180 | 270;
      siteMode?: 'new' | 'retrofit';
      replace?: Record<string, string>;
    }
  | { kind: 'plan'; request: LandscapePlanRequest }
  | { kind: 'inspect'; key: string; cells?: BlueprintCellPosition[]; gapOffset?: number }
  | { kind: 'rehearse'; key: string; at?: PositionXYZ }
  | { kind: 'prep'; key?: string; targets?: ResourceTarget[]; label?: string }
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

const BLUEPRINT_OPERATIONS = ['save', 'design', 'plan', 'rehearse', 'accept', 'reserve_override', 'unload', 'catalog', 'import_template', 'import_file', 'inspect', 'prep', 'patch', 'replace_material', 'replaceMaterial'] as const;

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
  if (which === 'import_file') {
    const allowed = new Set(['list', 'path', 'key', 'name', 'rotate', 'site_mode', 'replace']);
    if (Object.keys(body).some(k => !allowed.has(k))) {
      return { error: 'import_file 只接受 list:true 或 path/key 及可选 name/rotate(0|90|180|270)/site_mode/replace' };
    }
    if (body.list === true) {
      if (Object.keys(body).length !== 1) return { error: 'import_file list:true 请单独使用' };
      return { kind: 'importFile', list: true };
    }
    const filePath = typeof body.path === 'string' ? body.path.trim() : '';
    if (!filePath || filePath.length > 260) {
      return { error: 'import_file 需要 path（.litematic/.schem/.nbt 文件路径或目录内文件名）或 list:true' };
    }
    let fileLabel: BlueprintLabel;
    try {
      fileLabel = validateBlueprintLabel(body);
    } catch (e) {
      const err = e as { path?: string; reason?: string; message?: string };
      return { error: `import_file.${err.path ?? 'key'}: ${err.reason ?? err.message ?? '写法不对'}` };
    }
    const rotate = body.rotate === undefined ? 0 : body.rotate;
    if (rotate !== 0 && rotate !== 90 && rotate !== 180 && rotate !== 270) {
      return { error: 'import_file.rotate 只支持 0、90、180、270' };
    }
    const siteMode = body.site_mode === undefined ? 'new' : body.site_mode;
    if (siteMode !== 'new' && siteMode !== 'retrofit') {
      return { error: 'import_file.site_mode 只支持 new 或 retrofit' };
    }
    let replace: Record<string, string> | undefined;
    if (body.replace !== undefined) {
      if (!body.replace || typeof body.replace !== 'object' || Array.isArray(body.replace)) {
        return { error: 'import_file.replace 须为 {旧方块id: 新方块id} 对象' };
      }
      replace = {};
      for (const [k, v] of Object.entries(body.replace as Record<string, unknown>)) {
        if (typeof v !== 'string' || !k.trim() || !v.trim()) {
          return { error: 'import_file.replace 键值须为非空方块英文 id' };
        }
        replace[k.trim()] = v.trim();
      }
    }
    return {
      kind: 'importFile',
      path: filePath,
      key: fileLabel.key,
      ...(fileLabel.name ? { name: fileLabel.name } : {}),
      rotate,
      siteMode,
      ...(replace ? { replace } : {}),
    };
  }
  if (which === 'rehearse') {
    if (Object.keys(body).some(k => k !== 'key' && k !== 'at' && k !== 'anchor')) {
      return { error: 'rehearse 只接受 key（已装载蓝图键）和可选 at/anchor:[x,y,z]' };
    }
    if (body.key === undefined) return { error: 'rehearse 需要 key（已装载蓝图键）' };
    let rehearseLabel: BlueprintLabel;
    try {
      rehearseLabel = validateBlueprintLabel({ key: body.key });
    } catch (e) {
      const err = e as { path?: string; reason?: string; message?: string };
      return { error: `rehearse.${err.path ?? 'key'}: ${err.reason ?? err.message ?? '写法不对'}` };
    }
    const rawAt = body.at ?? body.anchor;
    let at: PositionXYZ | undefined;
    if (rawAt !== undefined) {
      if (!Array.isArray(rawAt) || rawAt.length !== 3 || !rawAt.every(n => typeof n === 'number' && Number.isFinite(n))) {
        return { error: 'rehearse.at 须为 3 个整数坐标 [x,y,z]' };
      }
      at = [Math.floor(rawAt[0]), Math.floor(rawAt[1]), Math.floor(rawAt[2])];
    }
    return { kind: 'rehearse', key: rehearseLabel.key, ...(at ? { at } : {}) };
  }
  if (which === 'prep') {
    if (Object.keys(body).some(key => key !== 'key' && key !== 'targets' && key !== 'label')) {
      return { error: 'prep 只接受 key（已装载蓝图键）或 targets（[{item,count}] 目标物资清单）及可选 label' };
    }
    if (body.key !== undefined && body.targets !== undefined) {
      return { error: 'prep 的 key 与 targets 二选一，请勿同时填写' };
    }
    if (body.targets !== undefined) {
      if (!Array.isArray(body.targets) || body.targets.length < 1 || body.targets.length > 16) {
        return { error: 'prep.targets 要 1..16 条 {item,count} 目标清单' };
      }
      const targets: ResourceTarget[] = [];
      for (const rawItem of body.targets) {
        if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
          return { error: 'prep.targets 每项须为 {item,count}' };
        }
        const entry = rawItem as Record<string, unknown>;
        const item = typeof entry.item === 'string' ? entry.item.trim().replace(/^minecraft:/u, '') : '';
        const count = entry.count;
        if (!/^[a-z0-9_]+$/u.test(item) || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1 || count > 2048) {
          return { error: `prep.targets 项无效：item 须英文 ID，count 须 1..2048 整数（收到 ${JSON.stringify(rawItem)}）` };
        }
        targets.push({ item, count });
      }
      const labelText = typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 48) : undefined;
      return { kind: 'prep', targets, ...(labelText ? { label: labelText } : {}) };
    }
    if (body.key === undefined) {
      return { error: 'prep 需要 key（已装载蓝图键）或 targets（[{item,count}]）' };
    }
    try {
      const prepLabel = validateBlueprintLabel({ key: body.key });
      return { kind: 'prep', key: prepLabel.key };
    } catch (e) {
      const err = e as { path?: string; reason?: string; message?: string };
      return { error: `prep.${err.path ?? 'key'}: ${err.reason ?? err.message ?? '写法不对'}` };
    }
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
  if (which === 'plan') {
    const allowedPlanKeys = new Set(['kind', 'key', 'name', 'from', 'to', 'at', 'width', 'size', 'style', 'crop', 'terraces', 'lanterns', 'routing', 'margin']);
    if (Object.keys(body).some(key => !allowedPlanKeys.has(key))) {
      return { error: 'plan 只接受 kind、key 及可选 name/from/to/at/width/size/style/crop/terraces/lanterns/routing/margin' };
    }
    const rawKind = typeof body.kind === 'string' ? body.kind.trim().toLowerCase() : '';
    const kindMap: Record<string, LandscapeKind> = {
      road: 'road', path: 'road', bridge: 'road', street: 'road',
      paddy: 'paddy', farm: 'paddy', field: 'paddy', rice: 'paddy', terrace: 'paddy',
      plaza: 'plaza', square: 'plaza', hub: 'plaza', courtyard: 'plaza',
      grade: 'grade', grading: 'grade', slope: 'grade', foundation: 'grade',
    };
    const kind = kindMap[rawKind];
    if (!kind) return { error: 'plan.kind 必须是 road（道路）、paddy/farm（稻田/农田）、plaza（广场）或 grade（地基渐变修坡）' };
    const parsePoint = (val: unknown, field: string): LandscapePointInput | undefined | { error: string } => {
      if (val === undefined) return undefined;
      if (typeof val === 'string') {
        const s = val.trim();
        return s ? s : { error: `plan.${field} 蓝图键不能为空` };
      }
      if (Array.isArray(val) && (val.length === 2 || val.length === 3) && val.every(n => typeof n === 'number' && Number.isFinite(n))) {
        return val.length === 2
          ? [Math.round(val[0] as number), Math.round(val[1] as number)]
          : [Math.round(val[0] as number), Math.round(val[1] as number), Math.round(val[2] as number)];
      }
      return { error: `plan.${field} 须是 [x,z]、[x,y,z] 或既有蓝图键` };
    };
    const fromPt = parsePoint(body.from, 'from');
    if (fromPt && typeof fromPt === 'object' && 'error' in fromPt) return fromPt;
    const toPt = parsePoint(body.to, 'to');
    if (toPt && typeof toPt === 'object' && 'error' in toPt) return toPt;
    let atPt: [number, number, number] | [number, number] | undefined;
    if (body.at !== undefined) {
      if (!Array.isArray(body.at) || (body.at.length !== 2 && body.at.length !== 3)
        || !body.at.every(n => typeof n === 'number' && Number.isFinite(n))) {
        return { error: 'plan.at 须是 [x,z] 或 [x,y,z] 坐标' };
      }
      atPt = body.at.length === 2
        ? [Math.round(body.at[0] as number), Math.round(body.at[1] as number)]
        : [Math.round(body.at[0] as number), Math.round(body.at[1] as number), Math.round(body.at[2] as number)];
    }
    let sizePair: [number, number] | undefined;
    if (body.size !== undefined) {
      if (!Array.isArray(body.size) || body.size.length !== 2
        || !body.size.every(n => typeof n === 'number' && Number.isSafeInteger(n) && n >= 7 && n <= 19)) {
        return { error: 'plan.size 须是 [sx, sz]（每维 7..19 的整数）' };
      }
      sizePair = [body.size[0] as number, body.size[1] as number];
    }
    const width = body.width === undefined ? undefined : body.width;
    if (width !== undefined && width !== 3 && width !== 5 && !(kind==='road' && width===1)) {
      return { error: 'plan.width 只支持 3 或 5，road 也可用 1' };
    }
    const terraces = body.terraces === undefined ? undefined : body.terraces;
    if (terraces !== undefined && terraces !== 1 && terraces !== 2) {
      return { error: 'plan.terraces 只支持 1（平田）或 2（双层梯田）' };
    }
    const crop = body.crop === undefined ? undefined : String(body.crop).trim().toLowerCase();
    if (crop !== undefined && !['wheat', 'carrots', 'potatoes', 'beetroots'].includes(crop)) {
      return { error: 'plan.crop 只支持 wheat、carrots、potatoes、beetroots' };
    }
    if (body.style !== undefined && (typeof body.style !== 'string' || body.style.length > 24)) {
      return { error: 'plan.style 必须是字符串（如 cobble/stone/path/wood/rural）' };
    }
    if (body.lanterns !== undefined && typeof body.lanterns !== 'boolean') {
      return { error: 'plan.lanterns 必须是布尔值' };
    }
    const routing = body.routing === undefined ? undefined : String(body.routing).trim().toLowerCase();
    if (routing !== undefined && !['auto', 'organic', 'straight'].includes(routing)) {
      return { error: 'plan.routing 只支持 auto、organic 或 straight' };
    }
    const margin = body.margin === undefined ? undefined : body.margin;
    if (margin !== undefined && (typeof margin !== 'number' || !Number.isSafeInteger(margin) || margin < 2 || margin > 6)) {
      return { error: 'plan.margin 须为 2..6 整数（修坡环带宽度）' };
    }
    return {
      kind: 'plan',
      request: {
        kind,
        key: label.key,
        ...(label.name ? { name: label.name } : {}),
        ...(fromPt !== undefined ? { from: fromPt } : {}),
        ...(toPt !== undefined ? { to: toPt } : {}),
        ...(atPt !== undefined ? { at: atPt } : {}),
        ...(width !== undefined ? { width } : {}),
        ...(sizePair !== undefined ? { size: sizePair } : {}),
        ...(body.style !== undefined ? { style: body.style.trim().toLowerCase() } : {}),
        ...(crop !== undefined ? { crop: crop as PaddyCrop } : {}),
        ...(terraces !== undefined ? { terraces } : {}),
        ...(body.lanterns !== undefined ? { lanterns: body.lanterns } : {}),
        ...(routing !== undefined ? { routing: routing as 'auto' | 'organic' | 'straight' } : {}),
        ...(margin !== undefined ? { margin } : {}),
      },
    };
  }
  if (which === 'inspect') {
    const { cells } = body;
    if (Object.keys(body).some(key => key !== 'key' && key !== 'cells' && key !== 'gapOffset')) {
      return { error: `inspect 只接受 key 和可选的 gapOffset 或 cells（1–${BLUEPRINT_CELL_INSPECT_LIMIT} 个局部 [x,y,z] 整数坐标）` };
    }
    if (body.gapOffset!==undefined) {
      if(cells!==undefined || typeof body.gapOffset!=='number' || !Number.isSafeInteger(body.gapOffset) || body.gapOffset<0)
        return { error:'inspect.gapOffset 要非负整数，查实测缺口时不传设计坐标 cells' };
      return {kind:'inspect',key:label.key,gapOffset:body.gapOffset};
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
  replacementBase?: BlueprintVersionIdentity & { preserveAnchors: boolean; continueWork?: boolean };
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
