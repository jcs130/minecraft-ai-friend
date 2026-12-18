import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { toWorld, type BlueprintDiff, type BlueprintStep, type ItemTally } from './blueprint-plan.ts';
import type { PositionXYZ } from './blueprint.ts';
import type { Cell } from './geometry.ts';
import { orderedPlacementFaces, planBlockPlacement } from './block-orientation.ts';
import { blockAtCell, cellKeyOf, NEIGHBORS6, nearLavaAt } from './cell-facts.ts';
import { usableReferenceForMaterial, usableVisibleReference, hitboxBlocks } from './placement.ts';
import { currentEyeHeight } from './perception-sight.ts';
import { dryLanding } from './travel.ts';

// Only finish small, fully surveyed sets. The main compiler owns coupled
// operations (water, tilling, paired structures and post-placement use).
const MAX_UNITS = 32;
const DIRECTIONS = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]] as const;

export interface ConstructionUnit {
  step: BlueprintStep;
  at: PositionXYZ;
  access: 'here' | 'stance' | 'approach' | 'support' | 'enclosed' | 'conflict';
  stance?: PositionXYZ;
  below?: PositionXYZ;
}

function assess(bot: Bot, step: BlueprintStep, at: PositionXYZ, conflict: boolean): ConstructionUnit {
  const [x,y,z] = at;
  const cell = {x,y,z};
  if (conflict) return {step,at,access:'conflict'};
  if (isSealedCavity(bot,cell)) return {step,at,access:'enclosed'};
  const faces = orderedPlacementFaces(planBlockPlacement(step.state), undefined, step.item)
    .filter(face => usableReferenceForMaterial(bot,cell,face,step.item));
  if (!faces.length) return {step,at,access:'support'};
  const visible = (eye?: Cell) => faces.some(face => usableVisibleReference(bot,cell,face,4.6,step.item,eye));
  if (!hitboxBlocks(bot,cell) && visible()) return {step,at,access:'here'};
  // A geometric candidate never proves a route. Walking, rechecking sight
  // and issuing a permitted placement all remain the executor's job.
  for (const dy of [0,-1,1]) for (const r of [2,1,3]) for (const [dx,dz] of DIRECTIONS) {
    const pos = new Vec3(x+dx*r,y+dy,z+dz*r);
    if (dryLanding(bot,pos) && !nearLavaAt(bot,pos) && visible(pos.offset(.5,currentEyeHeight(bot),.5))) {
      return {step,at,access:'stance',stance:[pos.x,pos.y,pos.z]};
    }
  }
  return {step,at,access:'approach'};
}

/** Local coordinates belong to the compiler. Each unit retains its original
 * step index, state and material. Never infer completion from the split. */
export function constructionUnits(bot: Bot, diff: BlueprintDiff, anchor: PositionXYZ,
  steps: readonly BlueprintStep[], checks: readonly {mainStep:number}[]): ConstructionUnit[] | undefined {
  if (diff.unknown || !steps.length || steps.length>MAX_UNITS || !bot.entity?.position ||
      diff.conflicts.length < diff.conflictCounts['wrong-block'] + diff.conflictCounts['should-be-air']) return;
  const coupled = new Set(checks.map(c=>c.mainStep));
  const cells: BlueprintStep[] = [];
  for (const step of steps) {
    const needed = diff.placements[step.index];
    if (step.method.kind!=='place' || step.method.postUse || coupled.has(step.index) || !needed?.length
        || cells.length + needed.length > MAX_UNITS) return;
    for (const pos of needed) cells.push({...step, from:pos, to:pos, cells:1});
  }
  const conflicts = new Set(diff.conflicts.map(c=>c.pos.join(',')));
  const units = cells.map(step=>{
    const at = toWorld(anchor,step.from);
    return assess(bot,step,at,conflicts.has(at.join(',')));
  });
  const byCell = new Map(units.map(u=>[u.at.join(','),u]));
  for (const unit of units) {
    const [x,y,z] = unit.at;
    const lower = byCell.get([x,y-1,z].join(','));
    if (lower) unit.below = lower.at;
  }
  return units;
}

const priority = {here:0,stance:1,approach:2,support:3,enclosed:4,conflict:5};

/** Stable topological order. A dependent may follow its support only after
 * that support has had a turn; the executor checks its actual result. */
export function orderUnits(units: readonly ConstructionUnit[], stock: ItemTally): ConstructionUnit[] {
  const remaining = new Set(units.map(u=>u.at.join(',')));
  const sorted = [...units].sort((a,b) =>
    Number(!stock[a.step.item])-Number(!stock[b.step.item]) ||
    priority[a.access]-priority[b.access] || a.step.y-b.step.y);
  const ordered: ConstructionUnit[] = [];
  while (sorted.length) {
    const index = sorted.findIndex(u=>!u.below || !remaining.has(u.below.join(',')));
    const unit = sorted.splice(index,1)[0]!;
    remaining.delete(unit.at.join(','));
    ordered.push(unit);
  }
  return ordered;
}

/** A revised project on hold can expose measured alternatives without issuing a build. */
export function unitInspection(key: string, units?: readonly ConstructionUnit[]): string {
  if (!units?.length) return '';
  const pick = units.find(u=>!u.below && u.access==='here') ?? units.find(u=>!u.below && u.stance);
  const check = pick ? '['+pick.at.join(',')+']'+pick.step.item+
    (pick.stance ? ' 候选脚格['+pick.stance.join(',')+']（仅几何，需核路）' : ' 当前有贴面')+'。' : '';
  return check+'仅复核 mc_blueprint '+JSON.stringify({inspect:{key}})+'，有新证据再决定是否恢复。';
}

export function unitGuidance(key: string, units: readonly ConstructionUnit[] | undefined, conflicts: number,
  stock?: ItemTally): string {
  if (!units?.length) return '';
  const pick = orderUnits(units,stock??{}).find(u=>!u.below && u.access!=='conflict' && u.access!=='enclosed'
    && u.access!=='support' && (!stock || stock[u.step.item]));
  const point = (p:PositionXYZ) => '['+p.join(',')+']';
  const sealed = units.find(u=>u.access==='enclosed');
  const conflict = units.find(u=>u.access==='conflict');
  const lines:string[] = [];
  const step = {skill:'build',blueprint:key,...(conflicts?{skipConflicts:true}:{})};
  const action = 'mc_do '+JSON.stringify({steps:[step]});
  if (pick) {
    lines.push('独立施工先试'+point(pick.at)+pick.step.item+
      (pick.stance?'，候选脚格'+point(pick.stance)+'（三维核路，非已到达）':'')+
      '。获准续建时用 '+action+'，局部受阻换单元。');
  }
  if (sealed) {
    const item = sealed.step.item;
    const spare = (stock?.[item] ?? 0) >= 2;
    lines.push(point(sealed.at)+'封腔另处理，仅限可复原的同工程自建封口。另备封口材料一块，若同为'+item+
      '需带两块'+(stock && !spare ? '（现有'+(stock[item]??0)+'，先补足）' : '')+'。'+
      (!pick && spare ? '获准后用 '+action+'。' : ''));
  }
  if (conflict) lines.push(point(conflict.at)+'核对'+conflict.step.state+'，同材质不代表朝向正确。'+
    (units.every(u=>u.access==='conflict') ? '核准自建格和安全后再单独确认清理并按图复装。' : '保留冲突，单独纠正。'));
  return lines.join('');
}

/** True when `cell` sits inside a tiny hermetically sealed cavity (<=16 non-solid cells with no escape to y>=cell.y+2). */
export function isSealedCavity(bot: Bot, cell: Cell): boolean {
  if (typeof bot.blockAt !== 'function') return false;
  const visited = new Set<string>([cellKeyOf(cell)]);
  const queue: Cell[] = [cell];
  const MAX_CAVITY = 16;
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head]!;
    if (cur.y >= cell.y + 2) return false;
    for (const [dx, dy, dz] of NEIGHBORS6) {
      const next: Cell = { x: cur.x + dx, y: cur.y + dy, z: cur.z + dz };
      const k = cellKeyOf(next);
      if (visited.has(k)) continue;
      const b = blockAtCell(bot, next);
      if (!b) return false;
      if (b.boundingBox === 'block') continue;
      if (next.y >= cell.y + 2) return false;
      visited.add(k);
      if (visited.size > MAX_CAVITY) return false;
      queue.push(next);
    }
  }
  return true;
}
