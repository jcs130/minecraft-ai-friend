import type { GoalMaterialRow } from './goal-materials.ts';
import type { MinecraftGoal } from './goal-board.ts';

interface SiteReading {
  protectExisting?: boolean;
  anchor: readonly number[];
  startedAt: number | null;
  matchedCells?: number;
  totalCells?: number;
}

export interface ProjectLiveReading {
  matched: number;
  total: number;
  conflicts: number;
  orientationConflicts?: number;
  foreignConflicts?: number;
  allRemainingConflicted?: boolean;
  conflictSample?: string;
}

/** A read model, not another journal. The original goal and its predicates
 * stay intact. Never turn inventory, a material lead or a cursor into a pass. */
export function projectReading(goal: MinecraftGoal, site: SiteReading | undefined,
  materials: readonly GoalMaterialRow[], pending: ReadonlySet<string>, free: number | null,
  position?: {x: number; z: number}, live?: ProjectLiveReading) {
  const key = goal.blueprint;
  if (!key || goal.status === 'paused' || !site || (site.startedAt == null && !site.protectExisting)
    || site.anchor.length !== 3 || !site.anchor.every(Number.isSafeInteger)) return;
  const {matchedCells, totalCells} = site;
  const measured = matchedCells != null && totalCells != null && Number.isSafeInteger(matchedCells)
    && Number.isSafeInteger(totalCells) && matchedCells >= 0 && matchedCells <= totalCells && totalCells > 0;
  const where = '[' + site.anchor.join(',') + ']';
  const incomplete = pending.has(key);
  const current = !incomplete && live && [live.matched,live.total,live.conflicts].every(Number.isSafeInteger)
    && live.matched>=0 && live.matched<=live.total && live.total>0 && live.conflicts>=0;
  const state = '#' + goal.slot + ' 工地' + where + (current
    ? ` 现场匹配${live.matched}/${live.total}格，冲突${live.conflicts}格，余${live.total-live.matched}格`
    : measured ? ' 上次匹配' + matchedCells + '/' + totalCells + '格' : ' 格数待核');
  if (incomplete && position && Number.isFinite(position.x) && Number.isFinite(position.z)) {
    const dx = site.anchor[0]! - position.x, dz = site.anchor[2]! - position.z;
    const distance = Math.hypot(dx, dz);
    // Four chunks is a presentation threshold only. The anchor is not a safe landing cell.
    if (distance >= 64 && Number.isSafeInteger(Math.round(distance))) {
      const octant = (Math.round(Math.atan2(dx, -dz) * 4 / Math.PI) + 8) % 8;
      const direction = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'][octant];
      return {
        slot: goal.slot, revision: goal.revision ?? 1,
        summary: state + `，工地在${direction}方，水平相距约${Math.round(distance)}格，余量待复测`,
        next: '可查本世界已验证的返程方式，回工地安全外沿复测，别在远处试摆或按旧缺口补采。',
        other: '可按地形分段靠近工地安全外沿，每段核对实到位置与剩余距离，避免绕圈。',
      };
    }
  }
  const rows = materials.filter(r=>r.slots.includes(goal.slot));
  const gaps = rows.filter(r=>r.carried<r.required);
  const held = rows.filter(r=>r.carried>=r.required);
  const own = gaps.find(r=>r.retrieve && r.sources[0]);
  const lead = gaps.find(r=>r.lead);
  const need = gaps.find(r=>r.missing && !r.lead && r.item!=='water_bucket');
  const verify = '从安全外沿换侧站位复测可见放置面，别拆主体或在原位重试。';
  const foreignConflicts = current ? (live.foreignConflicts ?? 0) : 0;
  const orientationConflicts = current ? (live.orientationConflicts ?? 0) : 0;
  const conflictSample = current && live.conflictSample ? `（${live.conflictSample}）` : '';
  const retrofitConflictBlocked = Boolean(current && live.conflicts > 0 && !gaps.length && site.protectExisting && foreignConflicts > 0);
  const orientationConflictBlocked = Boolean(current && live.conflicts > 0 && !gaps.length && orientationConflicts > 0);
  const allConflictBlocked = Boolean(current && live.conflicts > 0 && !gaps.length && live.allRemainingConflicted);
  let next: string;
  if (incomplete) next = '余料未知，先回工地附近复测，不按旧缺口补采。';
  else if (retrofitConflictBlocked && orientationConflictBlocked) {
    next = `清单用料已随身备够，但现场有 ${live!.conflicts} 处冲突${conflictSample}：既有建筑占格不可硬拆，核实属原结构后用 mc_blueprint patch 改为 minecraft:structure_void 或移至空位并 accept；同材质朝向/形态不符格核准属自建后先单格拆除再按图重放，或 patch 对齐朝向，勿在原位反复换侧重试。`;
  } else if (retrofitConflictBlocked) {
    next = `清单用料已随身备够，但现场有 ${live!.conflicts} 处既有占格冲突${conflictSample}，不可硬拆主体；核实属原结构后用 mc_blueprint patch 将冲突格改为 minecraft:structure_void 或移至空位再 accept，勿在原位反复换侧重试。`;
  } else if (orientationConflictBlocked && allConflictBlocked) {
    next = `清单用料已随身备够，但剩余格均存在同材质朝向/形态冲突${conflictSample}，无法直接覆盖；核准属自建后先单格拆除再按图重放，或用 mc_blueprint patch 对齐现场朝向。`;
  } else if (allConflictBlocked) {
    next = `清单用料已随身备够，但所有剩余待建格均被占格冲突${conflictSample}；先用 mc_blueprint inspect 逐格核实，确认属可清杂物/自建块时按格清理，属受保护结构时用 mc_blueprint patch 调整蓝图再 accept。`;
  } else if (!gaps.length) next = held.length ? '清单用料已随身备够，回工地' + verify : '回工地核对剩余格与净空，按全图验收。';
  else if (own) {
    const s = own.sources[0];
    next = '先核对自有' + (s.at?'箱['+s.at.join(',')+']':'储物') + '，确认后取' + own.item + '×' + Math.min(s.count,own.retrieve,64) + '。';
  } else if (lead?.lead) {
    const l=lead.lead;
    next = (l.stale?'旧':'')+'箱['+l.at.join(',')+']曾见'+lead.item+'×'+l.seenCount+'，先核归属与余量，无权勿取。';
  } else if (need) next = '先核配方或已有来源补'+need.item+'×'+need.missing+'，以入包为准。';
  else next = '先到场复核水源和可复用工具。';
  if (!incomplete && gaps.length && free===0) {
    next = '背包已满，先在获准处存一整组非预留杂物腾格，再核对缺口。' + next;
  }
  // Try a different location, not another item in the same unreachable box.
  const firstAt = own ? own.sources[0]?.at : lead?.lead?.at;
  const alternative = firstAt && gaps.find(r=>r.lead && r.lead.at.some((n,i)=>n!==firstAt[i]));
  const missing = own ?? lead ?? need;
  const other = incomplete ? verify : need && (lead || own)
    ? '取不到就改补'+need.item+'×'+need.missing+'，先核配方。'
    : alternative?.lead
    ? '原箱走不通就换线索。箱['+alternative.lead.at.join(',')+']曾见'+alternative.item+'，先核归属与余量，有权才补差额×'+(alternative.required-alternative.carried)+'。'
    : missing && missing.item!=='water_bucket' && missing.required<=64
    ? '原路不通可先查本服配方；能自制且不占其他预留时，可用 craft_to_stock 补'+missing.item+'到随身'+missing.required+'个，按入包验收。'
    : (retrofitConflictBlocked || allConflictBlocked)
    ? `先用 mc_blueprint {"inspect":{"key":"${key}"}} 核对冲突局部坐标与摘要，再决定 patch 改图或单格清理；暂不处理就保留工程，改做能独立验收的小事。`
    : gaps.length ? '暂不可得就'+verify : '仍受阻就保留工程，改做能独立验收的小事。';
  const summary = state + (incomplete ? '，余量待复测' :
    (gaps.length ? '，随身不足 '+gaps.slice(0,4).map(r=>r.item+' '+r.carried+'/'+r.required).join('、') : '') +
    (held.length ? '；已带够 '+held.slice(0,10).map(r=>r.item+'×'+r.carried).join('、') : ''));
  return {slot:goal.slot,revision:goal.revision??1,summary,next,other};
}
