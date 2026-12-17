import type { Bot } from 'mineflayer';
import type { PositionXYZ } from './blueprint.ts';
import type { BlueprintDiff } from './blueprint-plan.ts';
import type { Cell } from './geometry.ts';
import type { BlueprintSite, SkillContext } from './skill-context.ts';
import { bboxFromAnchorSize } from './spatial-contracts.ts';
import { readWorldIdentity } from './world-scope.ts';

/** Step-local facts only. The bounding box doesn't prove a design match, and
 * a net change doesn't attribute a placement to a particular builder. */
export interface BuildObservation {
  kind: 'build';
  mode: 'manual' | 'temporary' | 'blueprint';
  effect: 'trial' | 'already_matched' | 'placed' | 'readback' | 'blocked';
  placedCells?: number;
  alreadyCells?: number;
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
  };
}

export function recordBuild(ctx: SkillContext, reading: BuildObservation): void {
  try { ctx.recordObservation?.({ ...reading }); } catch { /* Evidence cannot change a native outcome. */ }
}

/** Four cells is the maximum grading margin. Only show nearby context, with
 * no inference that a separate structure or temporary support is a mistake. */
export function manualBuildContext(bot: Bot, ctx: SkillContext, cells: Cell[]) {
  const desk = ctx.blueprints?.();
  const key = desk?.recentBuildKey?.() ?? desk?.activeKey?.();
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
  const project: BuildObservation['project'] = {
    key: site.key, versionId: site.versionId ?? null, anchor: [...site.anchor],
    world: readWorldIdentity(bot).key, insideCells, outsideCells,
  };
  const note = outsideCells
    ? `。蓝图「${site.key}」范围 [${min}]..[${max}]，本单 ${outsideCells}/${cells.length} 格目标在图外，不计入主体。续建主体请按蓝图试算`
    : `。位于蓝图「${site.key}」范围内，主体进度待按图复核`;
  return { project, note };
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
    recordBuild(ctx, {kind:'build', mode:'blueprint', effect,
      project: { ...base, ...(comparable && after ? { matchedAfter: after.matched } : {}), matchedDelta }});
    if (!after) return '';
    return matchedDelta === null ? '前后读数不可比，未计匹配变化。'
      : `本次匹配 ${base.matchedBefore}→${after.matched} 格（净变化 ${matchedDelta > 0 ? '+' : ''}${matchedDelta} 格）。`;
  };
}
