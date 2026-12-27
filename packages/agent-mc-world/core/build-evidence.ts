import type { Bot } from 'mineflayer';
import { blockIdOf, isAirState, isStructureVoidState, type PositionXYZ } from './blueprint.ts';
import { blueprintPlacementMethod } from './blueprint-registry.ts';
import { matchMaterialName } from './chests.ts';
import type { BlueprintDiff } from './blueprint-plan.ts';
import type { Cell } from './geometry.ts';
import type { BlueprintSite, SkillContext } from './skill-context.ts';
import { bboxFromAnchorSize } from './spatial-contracts.ts';
import { readWorldIdentity } from './world-scope.ts';
import { observedBlock } from './perception-sight.ts';
import { blockAtCell } from './cell-facts.ts';

/** Scoped to one manual build checkpoint. Count lost approaches, never hits
 * within a fight. A new confirmed cell (including a late reply), a smaller
 * remaining set, or closing four blocks resets the unarmed retreat history. */
export class ManualBuildApproach {
  private last?: { distance: number; todo: number; confirmed: number };
  private since?: number;
  private retreats = 0;
  private started = false;

  interruptedUnarmed(now: number): void {
    if (!this.started) return;
    this.started = false;
    if (this.since === undefined || now < this.since || now - this.since > 120_000) {
      this.since = now;
      this.retreats = 0;
    }
    this.retreats++;
  }

  /** No stop on the basis of an interruption count alone. Require three
   * separate retreats, time to make progress and a fresh equipment check. */
  begin(distance: number, todo: number, confirmed: number, now: number, stillUnarmed: () => boolean): number {
    const prior = this.last;
    if (!prior || distance <= 16 || distance <= prior.distance - 4 ||
        todo < prior.todo || confirmed > prior.confirmed ||
        (this.since !== undefined && (now < this.since || now - this.since > 120_000))) {
      this.last = { distance, todo, confirmed };
      this.retreats = 0;
      this.since = undefined;
    }
    this.started = Number.isFinite(distance) && distance > 16;
    if (this.retreats < 3 || this.since === undefined || now - this.since < 45_000) return 0;
    if (stillUnarmed()) return this.retreats;
    this.since = undefined;
    this.retreats = 0;
    return 0;
  }
}

/** Step-local facts only. The bounding box doesn't prove a design match, and
 * a net change doesn't attribute a placement to a particular builder. */
export interface BuildObservation {
  kind: 'build';
  mode: 'manual' | 'temporary' | 'blueprint';
  effect: 'trial' | 'already_matched' | 'placed' | 'readback' | 'blocked';
  placedCells?: number;
  alreadyCells?: number;
  /** Subset of alreadyCells rechecked after the same step confirmed their placement before suspension. */
  priorMatchedCells?: number;
  /** Distinct cells on this call, never a whole-project completion certificate. */
  requestedCells?: number;
  /** Includes occupied, unloaded, protected and unplaced cells. */
  unconfirmedCells?: number;
  project?: {
    key: string;
    versionId: string | null;
    anchor: PositionXYZ;
    world: string | null;
    insideCells?: number;
    outsideCells?: number;
    totalCells?: number;
    matchedBefore?: number;
    matchedAfter?: number;
    matchedDelta?: number | null;
    conflicts?: Array<{ at: PositionXYZ; actual: string; expected: string }>;
  };
}

export function recordBuild(ctx: SkillContext, reading: BuildObservation): void {
  try { ctx.recordObservation?.({ ...reading }); } catch { /* Evidence cannot change a native outcome. */ }
}

/** Use a small, visible, current sample. A historical survey cannot establish a current obstruction. */
function sampleConflicts(bot: Bot, cells: Iterable<{ at: PositionXYZ; expected: string; actual?: string }>) {
  const conflicts: NonNullable<NonNullable<BuildObservation['project']>['conflicts']> = [];
  let budget = 24;
  for (const {at, expected, actual} of cells) {
    if (--budget < 0 || conflicts.length >= 8) break;
    const [x,y,z] = at;
    const live = blockAtCell(bot,{x,y,z});
    if (!live || isAirState('minecraft:'+live.name) || !observedBlock(bot,{x,y,z})) continue;
    const want = blockIdOf(expected).replace(/^minecraft:/u,'');
    if (live.name === want || (actual && blockIdOf(actual).replace(/^minecraft:/u,'') !== live.name)) continue;
    conflicts.push({at:[x,y,z],actual:live.name,expected:want});
  }
  return conflicts.length ? {conflicts} : {};
}

/** A design state can require an intermediate item (e.g. dirt for farmland). */
function mismatch(bot: Bot, state: string, material: string): string | null {
  if (isStructureVoidState(state)) return '不计入主体';
  if (isAirState(state)) return '设计留空';
  const method = blueprintPlacementMethod(state);
  if (method.item !== null && matchMaterialName(bot.registry, material, method.item)) return null;
  if (method.item !== null && method.kind === 'use' && method.baseItem?.some(item=>matchMaterialName(bot.registry,material,item))) return null;
  return `设计为 ${blockIdOf(state)}`;
}

/** Four cells is the maximum grading margin. Only a goal-bound site can gate
 * placements. A nearby project or a single catalog entry is not enough. */
export function manualBuildContext(bot: Bot, ctx: SkillContext, cells: Cell[]) {
  const desk = ctx.blueprints?.();
  // The durable binding survives a reconnect. The last rendered/visited plan may be unrelated.
  const boundKey = desk?.projectBuildKey?.();
  const key = boundKey ?? desk?.recentBuildKey?.() ?? desk?.activeKey?.();
  const site = key && desk ? desk.get(key) : null;
  if (!site?.anchor || site.startedAt === null || site.cursor >= site.plan.steps.length) return;
  const { min, max } = bboxFromAnchorSize(site.anchor, site.blueprint.size_xyz);
  let insideCells = 0;
  let nearby = false;
  for (const {x,y,z} of cells) {
    const distance = Math.max(min[0]-x, x-max[0], min[1]-y, y-max[1], min[2]-z, z-max[2]);
    if (distance <= 0) insideCells++;
    if (distance <= 4) nearby = true;
  }
  if (!nearby) return;
  const outsideCells = cells.length - insideCells;
  const world = readWorldIdentity(bot);
  const project: BuildObservation['project'] = {
    key: site.key, versionId: site.versionId ?? null, anchor: [...site.anchor],
    world: world.key, insideCells, outsideCells,
  };
  const proximity = outsideCells
    ? `。蓝图「${site.key}」范围 [${min}]..[${max}]，本单 ${outsideCells}/${cells.length} 格目标在图外，不计入主体。续建主体请按蓝图试算`
    : `。位于蓝图「${site.key}」范围内，主体进度待按图复核`;
  const startedAt = site.startedAt;
  const selected = () => boundKey != null
    ? desk?.projectBuildKey?.() === key
    : desk?.projectBuildKey?.() == null && desk?.recentBuildKey?.() === key && desk?.activeKey?.() === key;
  const compare = insideCells > 0 && world.key && project.versionId && startedAt != null
    && site.key === key && site.blueprint.site_mode === 'new' && selected();
  const sameSite = () => {
    const current = readWorldIdentity(bot);
    const binding = desk?.get(project.key);
    return world.key === current.key && world.revision === current.revision && world.dimensionType === current.dimensionType
      && binding?.key === project.key && binding.versionId === project.versionId && binding.startedAt === startedAt
      && binding.anchor?.every((v,i) => v === project.anchor[i]) && selected();
  };
  const design = ({x,y,z}:Cell) => site.blueprint.layers[y-min[1]]?.[z-min[2]]?.[x-min[0]];
  const guard = compare && boundKey === key ? {
    current: sameSite,
    mismatch: (cell:Cell, material:string) => {
      const state = design(cell);
      return state ? mismatch(bot,state,material) : null;
    },
    occupied: (targets:Cell[]) => sampleConflicts(bot, targets.slice(0,24).flatMap(cell=>{
      const state = design(cell);
      return state ? [{at:[cell.x,cell.y,cell.z] as PositionXYZ, expected:state}] : [];
    })),
  } : undefined;
  const note = (material?: string): string => {
    if (!compare || !material || outsideCells) return proximity;
    if (!sameSite()) return '';
    const differences: string[] = [];
    for (const {x,y,z} of cells) {
      const state = design({x,y,z});
      if (!state) continue;
      const why = mismatch(bot,state,material);
      if (why) differences.push(`[${x},${y},${z}] ${why}`);
      if (differences.length === 2) break;
    }
    return differences.length ? `。对照蓝图「${project.key}」本单目标 ${differences.join('、')}，主体进度待复核` : proximity;
  };
  return { project, note, guard };
}

/** Reuse the two existing site surveys. Never subtract readings with
 * unknown coverage or across a changed binding, version or world. */
export function blueprintEvidence(bot: Bot, ctx: SkillContext, site: BlueprintSite,
  anchor: PositionXYZ, before: BlueprintDiff) {
  const world = readWorldIdentity(bot);
  const base = {
    key: site.key, versionId: site.versionId ?? null, anchor: [...anchor] as PositionXYZ,
    world: world.key, totalCells: site.plan.placeCells, matchedBefore: before.matched,
  };
  return (effect: 'trial' | 'readback' | 'already_matched' | 'blocked', after?: BlueprintDiff): string => {
    const current = readWorldIdentity(bot);
    const binding = after && ctx.blueprints?.()?.get(base.key);
    const comparable = after && !before.unknown && !after.unknown && base.versionId
      && binding?.key === base.key && binding.versionId === base.versionId
      && binding.anchor?.every((v,i) => v === base.anchor[i])
      && world.key && current.key === world.key && current.revision === world.revision
      && current.dimensionType === world.dimensionType;
    const matchedDelta = comparable && after ? after.matched - base.matchedBefore : null;
    let conflicts = {};
    if (comparable && after && effect !== 'trial') {
      try {
        conflicts = sampleConflicts(bot,after.conflicts.slice(0,24).map(c=>({at:c.pos,expected:c.expect,actual:c.actual})));
      } catch { /* An unavailable observation must not invalidate the measured delta. */ }
    }
    recordBuild(ctx, {kind:'build', mode:'blueprint', effect,
      project: { ...base, ...(comparable && after ? { matchedAfter: after.matched } : {}), matchedDelta, ...conflicts }});
    if (!after) return '';
    return matchedDelta === null ? '前后读数不可比，未计匹配变化。'
      : `本次匹配 ${base.matchedBefore}→${after.matched} 格（净变化 ${matchedDelta > 0 ? '+' : ''}${matchedDelta} 格）。`;
  };
}
