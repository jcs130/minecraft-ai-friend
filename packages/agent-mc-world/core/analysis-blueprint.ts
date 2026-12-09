import { setImmediate } from 'node:timers/promises';
import { isStructureVoidState, type NormalizedBlueprint, type PositionXYZ } from './blueprint.ts';
import { billForSteps, diffBlueprint, type BlueprintPlan, type ItemTally } from './blueprint-plan.ts';

export const MAX_BLUEPRINT_PREVIEW_VOLUME = 4096;
const MAX_CELL_READS = 768;
const CELL_READS_PER_BATCH = 24;

export interface BlueprintPreviewOptions {
  key: string;
  versionId: string;
  anchor: PositionXYZ;
  blueprint: NormalizedBlueprint;
  plan: BlueprintPlan;
  carried: ItemTally;
  stored: ItemTally;
  current(): boolean;
  readVisible(x: number, y: number, z: number): string | null;
}

function cellKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

/** The diff consumes captured states. The live reader is scoped and yields between batches. */
export async function previewBlueprint(options: BlueprintPreviewOptions, signal: AbortSignal): Promise<string> {
  const { key, versionId, blueprint, plan, anchor, carried, stored } = options;
  const [sizeX, sizeY, sizeZ] = blueprint.size_xyz;
  const volume = sizeX * sizeY * sizeZ;
  if (volume > MAX_BLUEPRINT_PREVIEW_VOLUME) throw new Error(`预演范围超过 ${MAX_BLUEPRINT_PREVIEW_VOLUME} 格，请先拆分蓝图`);

  const startedAt = new Date().toISOString();
  const observations = new Map<string, string>();
  let attempted = 0;
  for (let index = 0; index < volume && attempted < MAX_CELL_READS; index++) {
    const x = index % sizeX;
    const y = Math.floor(index / (sizeX * sizeZ));
    const z = Math.floor(index / sizeX) % sizeZ;
    if (isStructureVoidState(blueprint.layers[y][z][x])) continue;
    if (attempted % CELL_READS_PER_BATCH === 0) {
      await setImmediate(undefined, { signal });
      if (!options.current()) throw new Error('世界或蓝图版本已变化，请重新提交预演');
    }
    attempted++;
    const at: PositionXYZ = [anchor[0] + x, anchor[1] + y, anchor[2] + z];
    const state = options.readVisible(...at);
    if (state !== null) observations.set(cellKey(...at), state);
  }
  signal.throwIfAborted();
  if (!options.current()) throw new Error('世界或蓝图版本已变化，请重新提交预演');
  const finishedAt = new Date().toISOString();
  const diff = diffBlueprint(blueprint, plan, anchor, (x, y, z) => observations.get(cellKey(x, y, z)) ?? null,
    { sampleLimit: 3 });
  const bill = billForSteps(diff.remaining, { carried, stored });
  const conflictCount = diff.conflictCounts['wrong-block'] + diff.conflictCounts['should-be-air'];
  const exactMatch = diff.missing === 0 && conflictCount === 0 && diff.unknown === 0;
  const lines = [
    `蓝图「${key}」${versionId} @(${anchor.join(',')})，可见采样 ${startedAt} 至 ${finishedAt}。`,
    `读到 ${observations.size}/${attempted} 格；对上 ${diff.matched}，可见待改(少) ${diff.missing}，错块 ${diff.conflictCounts['wrong-block']}，多余(该空) ${diff.conflictCounts['should-be-air']}，未知 ${diff.unknown}。`,
    `逐格完全匹配判定：${exactMatch ? '已完全匹配（0 少、0 错、0 多）' : '未完全匹配（多一格少一格都不算完工）'}。`,
  ];
  for (const conflict of diff.conflicts) {
    lines.push(`(${conflict.pos.join(',')}) 当前 ${conflict.actual}，设计 ${conflict.expect}。`);
  }
  if (bill.lines.length > 0) {
    const materials = bill.lines.slice(0, 4).map(line =>
      `${line.item}×${line.need}（随身 ${line.carried}，箱账 ${line.stored}，差 ${line.missing}）`);
    lines.push(`剩余步骤按需料估算 ${materials.join('、')}${bill.lines.length > 4 ? `，另 ${bill.lines.length - 4} 种` : ''}。`);
  }
  lines.push('未采样、遮挡和未加载都算未知；箱账是上次记录，动工前须复核。');
  return lines.join('\n');
}
