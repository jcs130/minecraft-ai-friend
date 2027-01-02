import { bearing, DIRECTION_ZH } from './terrain.ts';
import { zhDimension, zhName } from './names.ts';
import { normalizeDimension, type Vec3like } from './escape.ts';
import { type PwsrTableDecl, PWSR_OVERNIGHT_NOTE } from './realm-tables.ts';


// mc_map：路标表。

/**
 * 路标格数上限。24 是"一张地图记得住的地方"这个量级 —— 它是她的地名表,
 * 不是坐标数据库;真要记满一整个世界,那份东西属于她的笔记。
 */
export const MAP_SLOTS = 24;

/**
 * kind 词表初版。收口成有限词表不是为了管她,是因为**核验与危险区都按 kind 分流**:
 * 床/箱/工作站能对世界查证,危险区带半径参与受理刻的陈述,其余只是分类。
 * 她写词表外的词当场退回并把词表念给她,不静默改成"地标"(静默归类 = 她记的东西
 * 变成了另一样东西)。
 */
export const MAP_KINDS = [
  '家', '床', '箱', '工作站', '危险区', '资源点', '门户', '农田', '地标',
] as const;
type MapKind = (typeof MAP_KINDS)[number];

/** 一处路标。`name` 是主键 —— 她按名字认地方,槽位号在这里没有意义 */
export interface MinecraftMark {
  name: string;
  /** 坐标所属维度；空间距离只在同维度内计算。 */
  dimension: string;
  pos: [number, number, number];
  kind: MapKind;
  note: string | null;
  /** 危险区的半径(格);别的 kind 上没有意义,恒为 null */
  radius: number | null;
  /** 登记那一刻的毫秒戳 */
  at: number;
}

export interface MapTable {
  list: MinecraftMark[];
}

/** 「工作站」认哪些方块 */
const MARK_STATION_BLOCKS = new Set([
  'crafting_table', 'furnace', 'blast_furnace', 'smoker', 'brewing_stand',
  'enchanting_table', 'anvil', 'chipped_anvil', 'damaged_anvil', 'smithing_table',
  'grindstone', 'loom', 'cartography_table', 'fletching_table', 'stonecutter',
  'composter', 'cauldron', 'lectern', 'beacon', 'campfire', 'soul_campfire',
]);

/**
 * 能对世界查证的那几类 kind → 那一格该是什么方块。
 *
 * 危险区、资源点、家、地标这些**不可查证**:世界里没有一格叫"危险",核不了就
 * 老实不核。查得了的才对账 —— 装载回执的价值全在这一句上(「你登记的旧箱那格
 * 现在是空气」),而假装核过了比不核更贵。
 */
const MARK_VERIFY: Partial<Record<MapKind, (blockName: string) => boolean>> = {
  床: (n) => n.endsWith('_bed'),
  箱: (n) => n === 'chest' || n === 'trapped_chest' || n === 'barrel'
    || n === 'ender_chest' || n.endsWith('shulker_box'),
  工作站: (n) => MARK_STATION_BLOCKS.has(n),
};

/**
 * 一格方块的读数来源:区块没加载 / 读不到时给 `null`,读到了给方块 id
 * (空气也是一个读数,给 `'air'`)。没连上服务器时整个句柄为 null。
 */
export type BlockPeek = (pos: readonly [number, number, number]) => string | null;

/** 一条路标的核验结论 */
type MarkVerdict = 'ok' | 'mismatch' | 'unloaded' | 'other-dimension' | 'unchecked';

interface MarkCheck {
  mark: MinecraftMark;
  verdict: MarkVerdict;
  /** 对不上时那一格现在是什么(中文名);其余为 null */
  found: string | null;
}

/** 逐条对世界查证。不可查证的 kind 一律 `unchecked`,不硬凑一个结论 */
export function checkMark(m: MinecraftMark, peek: BlockPeek | null, currentDimension?: string | null): MarkCheck {
  if (currentDimension && normalizeDimension(m.dimension) !== normalizeDimension(currentDimension)) {
    return { mark: m, verdict: 'other-dimension', found: null };
  }
  const match = MARK_VERIFY[m.kind];
  if (!match) return { mark: m, verdict: 'unchecked', found: null };
  if (!peek) return { mark: m, verdict: 'unloaded', found: null };
  const name = peek(m.pos);
  if (name === null) return { mark: m, verdict: 'unloaded', found: null };
  if (match(name)) return { mark: m, verdict: 'ok', found: null };
  return { mark: m, verdict: 'mismatch', found: zhName(name) };
}

/**
 * 核验那一段回执。对上的只报个数(对上是常态,逐条念是噪音),对不上的**逐条点名**
 * —— 那正是她需要动笔改笔记的那几条。没加载的说没加载,不含糊成"没找到"。
 */
function renderMarkChecks(checks: readonly MarkCheck[]): string | null {
  const ok = checks.filter((c) => c.verdict === 'ok');
  const bad = checks.filter((c) => c.verdict === 'mismatch');
  const off = checks.filter((c) => c.verdict === 'unloaded');
  const elsewhere = checks.filter((c) => c.verdict === 'other-dimension');
  const bits: string[] = [];
  if (ok.length > 0) bits.push(`${ok.length} 处对上了`);
  for (const c of bad) {
    bits.push(`「${c.mark.name}」登记的是${c.mark.kind},那一格现在是${c.found}`);
  }
  if (off.length > 0) {
    bits.push(`${off.map((c) => `「${c.mark.name}」`).join('')}`
      + `${off.length > 1 ? '那几格' : '那一格'}区块没加载,没法核`);
  }
  if (elsewhere.length > 0) {
    bits.push(`${elsewhere.map((c) => `「${c.mark.name}」`).join('')}`
      + `${elsewhere.length > 1 ? '分属别的维度' : `在${zhDimension(elsewhere[0].mark.dimension)}`},当前维度没核`);
  }
  return bits.length > 0 ? `核对了一遍:${bits.join(';')}。` : null;
}

/**
 * 「在你东北边 82 格」/「在你下方 40 格」/「就在你脚下」;拿不到她的位置时 null。
 * 高低差按世界快照 `whereIs` 那一套(±3 格才点出上下),两处口径不该不一样。
 */
export function markBearing(
  from: Vec3like | null | undefined,
  pos: readonly [number, number, number],
): string | null {
  if (!from) return null;
  const d = Math.round(Math.hypot(from.x - pos[0], from.y - pos[1], from.z - pos[2]));
  if (d === 0) return '就在你脚下';
  const dy = pos[1] - from.y;
  const vertical = dy >= 3 ? '上方' : dy <= -3 ? '下方' : '';
  const dir = bearing(pos[0] - from.x, pos[2] - from.z);
  if (!dir) return `在你正${vertical || '上下'} ${d} 格`;
  return `在你${DIRECTION_ZH[dir]}边${vertical} ${d} 格`;
}

/** A directional probe is relative. Compare only a bare, exact name in the
 * current actor's active map. Never turn a remembered mark into an authorized
 * destination, a new task or proof that the site still exists. */
export function namedProbeCourse(list: readonly MinecraftMark[], name: string,
  world: string | null, from: Vec3like, at: readonly unknown[]) {
  if (!world || !name || name.length>64 || /[\r\n]/u.test(name) ||
      !Number.isFinite(from.x) || !Number.isFinite(from.z) || at.length!==2 ||
      !at.every((v):v is number=>typeof v==='number' && Number.isSafeInteger(v) && Math.abs(v)<=30_000_000)) return;
  const matches=list.filter(m=>m.name===name && m.dimension?.trim() && normalizeDimension(m.dimension)===world);
  const mark=matches[0];
  if (matches.length!==1 || mark?.kind!=='地标' || !Array.isArray(mark.pos) || mark.pos.length!==3 ||
      !mark.pos.every(v=>Number.isSafeInteger(v) && Math.abs(v)<=30_000_000)) return;
  const [x,,z]=mark.pos, dx=x-from.x, dz=z-from.z;
  const here=Math.hypot(dx,dz), leg=Math.hypot(at[0]!-from.x,at[1]!-from.z);
  const there=Math.hypot(x-at[0]!,z-at[1]!);
  // Leave nearby searches and short, intentional detours alone. Silence a
  // materially improving choice. A long tangent gets advice without a veto.
  if (here<24 || leg<32 || there<24 || here-there>=leg/4) return;
  const heading=bearing(dx,dz);
  if (!heading) return;
  const decline=there-here>=Math.max(6,leg/12);
  const text='同名地标在'+DIRECTION_ZH[heading]+'，按此方位探路与地标的水平距离约从'+Math.round(here)+'变成'+Math.round(there)+
    '格。回该处可用 goto.at=['+x+','+z+']，先核实现场。绕行可指定中途坐标。';
  return {decline,text};
}


/**
 * 路标回读；from 提供方向与距离，clock 为 note 附登记时刻。
 * note 记录登记时的观察，不代表世界当前状态。
 */
function markLine(m: MinecraftMark, from?: Vec3like | null, clock?: (ms: number) => string): string {
  const radius = m.radius !== null ? `,半径 ${m.radius} 格` : '';
  const stamp = m.note && clock ? ` · 记于 ${clock(m.at)}` : '';
  const note = m.note ? `,${m.note}${stamp}` : '';
  const where = markBearing(from, m.pos);
  return `「${m.name}」${m.kind} [${zhDimension(m.dimension)}] (${m.pos[0]}, ${m.pos[1]}, ${m.pos[2]})${radius}${note}`
    + `${where ? ` —— ${where}` : ''}`;
}

/**
 * 相对化只在这个半径内做。再远的「离『家』1400 格」不是参照物,是噪音 ——
 * 她读到的应该是"这儿离哪个我知道的地方近",没有近的就什么都不说。
 */
export const MARK_NEAR_MAX = 256;

/** 离这一点最近的那处路标;一处都没有、或最近的也超出 `MARK_NEAR_MAX` 时 null */
export function nearestMark(
  list: readonly MinecraftMark[],
  pos: Vec3like,
  dimension?: string,
): { mark: MinecraftMark; distance: number } | null {
  let best: { mark: MinecraftMark; distance: number } | null = null;
  for (const m of list) {
    if (dimension && normalizeDimension(m.dimension) !== normalizeDimension(dimension)) continue;
    const d = Math.hypot(pos.x - m.pos[0], pos.y - m.pos[1], pos.z - m.pos[2]);
    if (best === null || d < best.distance) best = { mark: m, distance: d };
  }
  return best !== null && best.distance <= MARK_NEAR_MAX ? best : null;
}

/**
 * 坐标旁边那一句相对化:「离『新家』82 格」。`approx` 给上界一类的估算用
 * (「走满时离『家』约 130 格」)—— 是不是估算必须写在字面上。
 */
export function nearMarkText(
  list: readonly MinecraftMark[],
  pos: Vec3like,
  approx = false,
  dimension?: string,
): string | null {
  const hit = nearestMark(list, pos, dimension);
  if (!hit) return null;
  return `按已存路标，离「${hit.mark.name}」${approx ? '约 ' : ''}${Math.round(hit.distance)} 格（非现场目击）`;
}

/** 这一点落进了她标的哪几个危险区(带半径的才算;没标半径的危险区只是一个点) */
export function dangerZonesAt(list: readonly MinecraftMark[], pos: Vec3like, dimension?: string): MinecraftMark[] {
  return list.filter((m) => m.kind === '危险区' && m.radius !== null
    && (!dimension || normalizeDimension(m.dimension) === normalizeDimension(dimension))
    && Math.hypot(pos.x - m.pos[0], pos.y - m.pos[1], pos.z - m.pos[2]) <= m.radius);
}

type MapOp =
  | { kind: 'query' }
  | { kind: 'set'; marks: Array<Omit<MinecraftMark, 'at'>>; notes: string[] }
  | { kind: 'drop'; name: string }
  | { kind: 'rename'; from: string; to: string };

/**
 * 一条 set 入参 → 一处路标(不带时间戳);错了当场说清是第几条、哪个字段。
 *
 * `dimension` 缺省不再整条驳回:重启后她按笔记批量装载的旧地图整批没有这个字段,
 * 硬性必填会把整份地图挡在门外。缺省按主世界记,并在回执里把这件事说出来
 * —— 默认值不许是静默的(下界/末地的坐标被记成主世界比没记更贵)。
 */
function parseMark(
  raw: unknown,
  where: string,
  noDimension: string[],
  defaultDimension = 'minecraft:overworld',
): Omit<MinecraftMark, 'at'> | { error: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { error: `${where}要一个 {name, pos, kind} 对象` };
  }
  const { name, dimension, pos, kind, note, radius } = raw as Record<string, unknown>;
  if (typeof name !== 'string' || name.trim() === '') return { error: `${where}的 name 要一个名字,不能空` };
  if (!Array.isArray(pos) || pos.length !== 3 || pos.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
    return { error: `${where}的 pos 要 [x, y, z] 三个数,给的是 ${JSON.stringify(pos)}` };
  }
  if (dimension !== undefined && dimension !== null && typeof dimension !== 'string') {
    return { error: `${where}的 dimension 要写维度名(overworld/the_nether/the_end)` };
  }
  const dimensionGiven = typeof dimension === 'string' && dimension.trim() !== '';
  if (typeof kind !== 'string' || !(MAP_KINDS as readonly string[]).includes(kind)) {
    return { error: `${where}的 kind 只收这几个词:${MAP_KINDS.join('/')};给的是 ${JSON.stringify(kind)}` };
  }
  if (note !== undefined && note !== null && typeof note !== 'string') {
    return { error: `${where}的 note 要一句话(字符串)` };
  }
  if (radius !== undefined && radius !== null
    && (typeof radius !== 'number' || !Number.isFinite(radius) || radius <= 0)) {
    return { error: `${where}的 radius 要一个正数(格)` };
  }
  const text = typeof note === 'string' ? note.trim() : '';
  if (!dimensionGiven) noDimension.push(name.trim());
  return {
    name: name.trim(),
    dimension: dimensionGiven ? normalizeDimension(dimension as string) : normalizeDimension(defaultDimension),
    pos: [Math.floor(pos[0] as number), Math.floor(pos[1] as number), Math.floor(pos[2] as number)],
    kind: kind as MapKind,
    note: text === '' ? null : text,
    // 半径只在危险区上有意义:别的 kind 上收了也不知道该拿它做什么,不留
    radius: kind === '危险区' && typeof radius === 'number' ? Math.round(radius) : null,
  };
}

/**
 * `{}` = 查询;`{set}`(单条或数组=批量装载)/ `{drop}` / `{rename}` 各是一次语义写。
 * 一次只受理一件事 —— 与 mc_goal 同一条规矩。
 */
export function parseMap(args: Record<string, unknown>, defaultDimension = 'minecraft:overworld'): MapOp | { error: string } {
  const given = (['set', 'drop', 'rename'] as const).filter((k) => args[k] !== undefined && args[k] !== null);
  if (given.length === 0) return { kind: 'query' };
  if (given.length > 1) {
    return { error: `一次只受理一件事,这次给了 ${given.join(' 和 ')};分开调用` };
  }
  const which = given[0];
  if (which === 'drop') {
    const n = args.drop;
    if (typeof n !== 'string' || n.trim() === '') return { error: 'drop 要一个路标名字' };
    return { kind: 'drop', name: n.trim() };
  }
  if (which === 'rename') {
    const r = args.rename;
    if (typeof r !== 'object' || r === null || Array.isArray(r)) return { error: 'rename 要一个 {from, to} 对象' };
    const { from, to } = r as Record<string, unknown>;
    if (typeof from !== 'string' || from.trim() === '') return { error: 'rename.from 要一个现有的路标名字' };
    if (typeof to !== 'string' || to.trim() === '') return { error: 'rename.to 要一个新名字' };
    return { kind: 'rename', from: from.trim(), to: to.trim() };
  }
  const raw = Array.isArray(args.set) ? args.set : [args.set];
  if (raw.length === 0) return { error: 'set 给的是空数组,没有可登记的东西' };
  const marks: Array<Omit<MinecraftMark, 'at'>> = [];
  const noDimension: string[] = [];
  const resolvedDefault = normalizeDimension(defaultDimension);
  for (let i = 0; i < raw.length; i++) {
    const one = parseMark(raw[i], raw.length > 1 ? `第 ${i + 1} 条` : 'set ', noDimension, resolvedDefault);
    if ('error' in one) return one;
    marks.push(one);
  }
  const dup = marks.map((m) => m.name).find((n, i, all) => all.indexOf(n) !== i);
  if (dup !== undefined) return { error: `这一批里「${dup}」出现了两次;一个名字只能有一处` };
  // 缺维度的那几条一句话说完:批量装载 20 条就刷 20 行提醒等于没提醒
  const notes = noDimension.length > 0
    ? [resolvedDefault === 'minecraft:overworld'
      ? `${noDimension.length} 条没写 dimension(${noDimension.join('、')}),按主世界记的;在下界/末地的那几处要重记一次并写明 dimension。`
      : `${noDimension.length} 条没写 dimension(${noDimension.join('、')}),按当前世界 ${resolvedDefault} 记的;在其他世界/维度的那几处要重记一次并写明 dimension。`]
    : [];
  return { kind: 'set', marks, notes };
}

/** 受理一次 mc_map 要的三样外部读数 */
interface MapContext {
  at: number;
  /** 当前维度；没连上时为 null，只展示记录而不计算跨维度距离。 */
  dimension: string | null;
  /** 她此刻站在哪(查询时算距离与方向用);没连上时 null */
  me: Vec3like | null;
  /** 世界核验的读数口;没连上时 null(那时如实说核不了) */
  peek: BlockPeek | null;
  /** 毫秒戳 → 挂钟 HH:MM:SS;note 的登记时刻按它渲染 */
  clock: (ms: number) => string;
}

function samePos(a: readonly [number, number, number], b: readonly [number, number, number]): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

/** 用掉几格起把格数写进登记回执:撞上限不该是登记那一刻才知道的事 */
export const MAP_SLOTS_TIGHT = 20;

/** 「24 格已用 21」;还宽裕的时候一个字都不说 */
function slotsLeftNote(used: number): string {
  return used >= MAP_SLOTS_TIGHT ? `(${MAP_SLOTS} 格已用 ${used})` : '';
}

/** 查询那一份:列全,每条带方向与距离。不带过夜提醒 —— 看一眼不是写 */
function renderMapQuery(
  list: readonly MinecraftMark[],
  me: Vec3like | null,
  dimension: string | null,
  clock?: (ms: number) => string,
): string {
  if (list.length === 0) {
    return `暂态里一处路标都没有(${MAP_SLOTS} 格全空)。`
      + '要接着上次那份地图,从你的笔记里读回来一次 set 批量装载(set 收数组)。';
  }
  return [
    `记着 ${list.length} 处(共 ${MAP_SLOTS} 格)${me ? '' : ',这会儿没连上服务器,方向和距离算不出来'}:`,
    ...list.map((m) => markLine(
      m,
      dimension && normalizeDimension(m.dimension) === normalizeDimension(dimension) ? me : null,
      clock,
    )),
  ].join('\n');
}

/**
 * 受理一次 mc_map,就地改表并给回执。
 *
 * 回执 diff 式(与 mc_goal 同口径):只说这一次发生了什么,不全量复述。
 * 真写进去了才带过夜提醒 —— 满格、名字不存在这些没写成的路不提醒。
 */
export function applyMap(table: MapTable, op: MapOp, ctx: MapContext): string {
  if (op.kind === 'query') return renderMapQuery(table.list, ctx.me, ctx.dimension, ctx.clock);
  if (op.kind === 'set') {
    // 同一坐标只占一个路标名，改名通过 rename。
    const clashes: string[] = [];
    const marks = op.marks.filter((one) => {
      const owner = table.list.find((m) => m.name !== one.name
        && normalizeDimension(m.dimension) === normalizeDimension(one.dimension)
        && samePos(m.pos, one.pos));
      if (!owner) return true;
      clashes.push(`「${one.name}」没登记:(${one.pos.join(', ')}) 已登记为「${owner.name}」`
        + `(${owner.kind});想换名先 drop 或 rename。`);
      return false;
    });
    // 缺维度提醒与撞坐标提醒同走回执抬头:她读到的第一行就是「这次没照原样收下什么」
    const heads = [...op.notes, ...clashes];
    const clashText = heads.length > 0 ? `${heads.join('\n')}\n` : '';
    if (marks.length === 0) return `${clashText}${renderMapQuery(table.list, ctx.me, ctx.dimension, ctx.clock)}`;
    const room = MAP_SLOTS - table.list.filter((m) => !marks.some((n) => n.name === m.name)).length;
    if (marks.length > room) {
      return `${clashText}${MAP_SLOTS} 格里只剩 ${Math.max(0, room)} 格,这一批 ${marks.length} 条一条都没登记`
        + `(要么先 drop 几处,要么分批交)。\n${renderMapQuery(table.list, ctx.me, ctx.dimension, ctx.clock)}`;
    }
    const added: MinecraftMark[] = [];
    const changed: Array<{ before: MinecraftMark; after: MinecraftMark }> = [];
    for (const one of marks) {
      const mark: MinecraftMark = { ...one, at: ctx.at };
      const idx = table.list.findIndex((m) => m.name === mark.name);
      if (idx >= 0) {
        changed.push({ before: table.list[idx], after: mark });
        table.list[idx] = mark;
      } else {
        added.push(mark);
        table.list.push(mark);
      }
    }
    const checks = [...added, ...changed.map((c) => c.after)]
      .map((m) => checkMark(m, ctx.peek, ctx.dimension));
    const head = marks.length > 1
      ? `这次装载 ${marks.length} 处:${added.length > 0 ? `新记 ${added.length} 处` : ''}`
        + `${added.length > 0 && changed.length > 0 ? '、' : ''}${changed.length > 0 ? `改了 ${changed.length} 处` : ''}。`
        + `\n${[...added, ...changed.map((c) => c.after)].map((m) => markLine(m)).join('\n')}`
      : added.length > 0
        ? `这次记下 ${markLine(added[0])}。`
        : `「${changed[0].after.name}」改了:${markLine(changed[0].before)} → ${markLine(changed[0].after)}。`;
    const rest = table.list.length - marks.length;
    const tail = rest > 0 ? `其余 ${rest} 处没动。` : '别的没有了。';
    const verified = renderMarkChecks(checks);
    return `${clashText}${head}${verified ? `\n${verified}` : ''}${tail}${slotsLeftNote(table.list.length)}`
      + PWSR_OVERNIGHT_NOTE;
  }
  if (op.kind === 'drop') {
    const hit = table.list.find((m) => m.name === op.name);
    if (!hit) {
      return `没有叫「${op.name}」的路标,什么都没动。\n${renderMapQuery(table.list, ctx.me, ctx.dimension, ctx.clock)}`;
    }
    table.list = table.list.filter((m) => m.name !== op.name);
    const rest = table.list.length;
    return `${markLine(hit)} 撤了。${rest > 0 ? `其余 ${rest} 处没动。` : '别的没有了。'}`
      + PWSR_OVERNIGHT_NOTE;
  }
  const hit = table.list.find((m) => m.name === op.from);
  if (!hit) return `没有叫「${op.from}」的路标,什么都没动。\n${renderMapQuery(table.list, ctx.me, ctx.dimension, ctx.clock)}`;
  if (op.from === op.to) return `「${op.from}」本来就叫这个名字,什么都没动。`;
  if (table.list.some((m) => m.name === op.to)) {
    return `已经有一处叫「${op.to}」了,没改名(一个名字只能有一处)。\n${renderMapQuery(table.list, ctx.me, ctx.dimension, ctx.clock)}`;
  }
  hit.name = op.to;
  return `「${op.from}」改名叫「${op.to}」了:${markLine(hit)}。${PWSR_OVERNIGHT_NOTE}`;
}

/**
 * 世界快照的路标行:只报数与前几个名字,不念坐标(那份清单归 mc_map 的查询)。
 * 与目标尾行同一条规矩,空表照样渲染;已用格数写成 N/24,撞上限不该是个意外。
 */
export function mapSnapshotLine(list: readonly MinecraftMark[]): string {
  if (list.length === 0) return `路标:0 处(${MAP_SLOTS} 格全空,用 mc_map 记)`;
  const head = list.slice(0, 6).map((m) => `「${m.name}」`).join('');
  return `路标:${list.length}/${MAP_SLOTS} 处(${head}${list.length > 6 ? '等' : ''})`;
}

/** 路标表在「暂态:」现状一行里那一段。24 处全念太长,前 6 个名字加个「等」 */
function mapTableStatus(t: MapTable): string {
  if (t.list.length === 0) return '路标 0 处';
  const head = t.list.slice(0, 6).map((m) => `「${m.name}」`).join('');
  return `路标 ${t.list.length} 处(${head}${t.list.length > 6 ? '等' : ''})`;
}

/** 路标表的登记项:骨架按 realm 存它,公告与现状一行的措辞在这里 */
export const MAP_TABLE_DECL: PwsrTableDecl<MapTable> = {
  key: 'marks',
  create: () => ({ list: [] }),
  cleared: (t) => (t.list.length === 0 ? null : `${t.list.length} 处地点`),
  status: (t) => mapTableStatus(t),
  hint: 'mc_map',
};
