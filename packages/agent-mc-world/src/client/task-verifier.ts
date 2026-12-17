import { validateMinecraftDoneChecks } from './done-checks.ts';
import { taskDimensionChanged, taskLevel } from './task-store.ts';
import { randomUUID } from 'node:crypto';
import type {
  MinecraftTaskBodyPort,
  MinecraftTaskDoneCheck,
  MinecraftTaskOptions,
  MinecraftTaskVerification,
  MinecraftTaskVerificationInput,
} from './task-agent.ts';

function readInventoryCounts(facts: MinecraftTaskVerificationInput['after']): Record<string, number> {
  const inv = (facts?.observation as { inventory?: unknown } | null | undefined)?.inventory;
  const out: Record<string, number> = Object.create(null);
  if (!inv || typeof inv !== 'object') return out;
  if (Array.isArray(inv)) {
    for (const item of inv) {
      if (item && typeof item === 'object'
        && typeof (item as { name?: unknown }).name === 'string'
        && typeof (item as { count?: unknown }).count === 'number'
        && Number.isSafeInteger((item as { count: number }).count) && (item as { count: number }).count > 0) {
        const name = (item as { name: string }).name.replace(/^minecraft:/u, '');
        out[name] = (out[name] ?? 0) + (item as { count: number }).count;
      }
    }
    return out;
  }
  for (const [key, value] of Object.entries(inv as Record<string, unknown>)) {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
      out[key.replace(/^minecraft:/u, '')] = value;
    }
  }
  return out;
}

function readPosition(facts: MinecraftTaskVerificationInput['after']): [number, number, number] | null {
  const pos = (facts?.observation as { position?: { x?: unknown; y?: unknown; z?: unknown } } | null | undefined)?.position;
  if (!pos || typeof pos.x !== 'number' || typeof pos.y !== 'number' || typeof pos.z !== 'number') return null;
  return [pos.x, pos.y, pos.z].every(Number.isFinite) ? [pos.x, pos.y, pos.z] : null;
}

/** Use the bound site record, never a rounded percentage or a name in another row's prose. */
function blueprintStatus(rows: unknown, key: string) {
  if (!Array.isArray(rows)) return null;
  const matches = rows.filter(row => row?.key === key);
  if (matches.length !== 1) return null;
  const { cursor, total, completed, percent } = matches[0];
  if (!Number.isSafeInteger(cursor) || !Number.isSafeInteger(total) || total < 1 || cursor < 0 || cursor > total) return null;
  return { completed: completed === true && percent === 100, cursor, total };
}

/**
 * Grounded mechanical verifier for Focused Ticket Workers:
 * - Evaluates structured `doneChecks` (`inventory_at_least`, `reach_position`, `blueprint_complete`, `blueprint_progress`)
 *   against live refreshed facts & read-only blueprint queries.
 * - Without `doneChecks`, a finish is a report only. A successful step or a fresh
 *   snapshot cannot establish an arbitrary goal, including during reconciliation.
 */
export function createMinecraftTaskVerifier(body: MinecraftTaskBodyPort): NonNullable<MinecraftTaskOptions['verify']> {
  return async (input, signal): Promise<MinecraftTaskVerification> => {
    const checks: readonly MinecraftTaskDoneCheck[] = validateMinecraftDoneChecks(input.doneChecks);
    const trigger = input.trigger ?? 'finish';
    if (checks.length === 0) {
      if (trigger !== 'finish') return false;
      const last = input.steps.at(-1);
      const lastFailed = last && (last.failed === true || last.execution?.phase === 'blocked' || last.execution?.phase === 'rejected');
      if (lastFailed) {
        return {
          verified: false,
          feedback: `最后一步 ${last.tool} 执行失败/受阻（${(last.text ?? last.execution?.phase ?? 'failed').slice(0, 140)}），尚未恢复成功；请先解决或通过观察确认目标确实已达成后再调用 worker_finish，否则调用 worker_blocked。`,
        };
      }
      return {
        verified: false,
        reportOnly: true,
        feedback: 'No independent completion checks were supplied.',
      };
    }

    const inv = readInventoryCounts(input.after);
    const pos = readPosition(input.after);
    // Compare to the original checkpoint, not the first sample after a resume.
    // A true state predicate alone says nothing about progress made by this ticket.
    const initialPos = readPosition(input.before);
    const initialItems = readInventoryCounts(input.before);
    const scopedBody = body.tools().some(t => t.name === body.toolPrefix + '_body');
    const nativeWorld = input.before?.world;
    const sameWorld = !!nativeWorld?.key?.trim() && !!input.after?.world?.key?.trim()
      && !!input.before?.observation?.dimension?.trim() && !!input.after?.observation?.dimension?.trim()
      && taskLevel(nativeWorld) === taskLevel(input.after.world)
      && !taskDimensionChanged(input.before, input.after);
    // Some legacy local bodies have no identity capability at all. Keep their
    // same-session checks, but never use a coordinate match to claim new work.
    const legacyLocal = !scopedBody && taskLevel(nativeWorld) === taskLevel(input.after?.world)
      && !taskDimensionChanged(input.before, input.after);
    let blueprintRows: unknown;
    const ensureBlueprintQuery = async () => {
      if (blueprintRows !== undefined) return blueprintRows;
      const bpTool = body.toolPrefix + '_blueprint';
      if (!body.tools().some(t => t.name === bpTool)) return [];
      const res = await body.call(bpTool, {}, { requestId: 'task-verify:' + randomUUID(), signal, workerCall: true });
      return blueprintRows = res.failed ? [] : res.data?.blueprintProgress ?? [];
    };

    const liveSites = new Map<string, boolean>();
    const checkSite = async (key: string): Promise<boolean> => {
      if (liveSites.has(key)) return liveSites.get(key)!;
      const tool = body.toolPrefix + '_check';
      // Legacy bodies need not implement a dedicated read-back. A body which
      // advertises it must not pass on a stale cursor or an unloaded site.
      if (!body.tools().some(t => t.name === tool)) return true;
      const result = await body.call(tool, { checks: [{ blueprint: key }] },
        { requestId: 'task-verify:' + randomUUID(), signal, workerCall: true });
      const verdicts = result.data?.verdicts;
      const ok = !result.failed && result.data?.verified === true && Array.isArray(verdicts)
        && verdicts.length === 1 && verdicts[0] === 'ok';
      liveSites.set(key, ok);
      return ok;
    };

    const failures: string[] = [];
    const passed: Record<string, unknown>[] = [];
    for (const check of checks) {
      if (check.kind !== 'inventory_at_least' && !sameWorld && !legacyLocal) {
        failures.push('无法核实原始世界与当前世界一致。请查询原任务的世界标识，不能只按维度类型或坐标验收。');
        continue;
      }
      if (check.kind === 'inventory_at_least') {
        const key = check.item.replace(/^minecraft:/u, '');
        const have = inv[key] ?? 0;
        if (!Number.isSafeInteger(have) || have < check.count) {
          failures.push(`背包 ${key} 当前仅 ${have}/${check.count}（还差 ${check.count - have}）`);
        } else {
          const prior = initialItems[key];
          passed.push({ kind: check.kind, item: key, have, required: check.count,
            ...(Number.isSafeInteger(prior) && prior! >= check.count ? { initiallyMet: true } : {}) });
        }
      } else if (check.kind === 'reach_position') {
        const radius = check.radius ?? 4;
        if (!pos) {
          failures.push(`未能读取当前位置以核验到达 (${check.at.join(',')})`);
        } else {
          const dist = Math.hypot(pos[0] - check.at[0], pos[1] - check.at[1], pos[2] - check.at[2]);
          if (dist > radius) {
            failures.push(`当前位置 (${pos.map(v => Math.round(v)).join(',')}) 距目标 (${check.at.join(',')}) 仍有 ${dist.toFixed(1)} 格（要求 ≤${radius} 格）`);
          } else {
            const initiallyMet = initialPos && Math.hypot(initialPos[0] - check.at[0],
              initialPos[1] - check.at[1], initialPos[2] - check.at[2]) <= radius;
            passed.push({ kind: check.kind, at: check.at, dist: Math.round(dist * 10) / 10, radius,
              ...(initiallyMet ? { initiallyMet: true } : {}) });
          }
        }
      } else if (check.kind === 'blueprint_complete' || check.kind === 'blueprint_progress') {
        const status = blueprintStatus(await ensureBlueprintQuery(), check.key);
        if (!status) {
          failures.push(`未在当前蓝图列表找到「${check.key}」`);
        } else if (check.kind === 'blueprint_complete') {
          const canReadBack = body.tools().some(t => t.name === body.toolPrefix + '_check');
          if (!status.completed && (!canReadBack || (trigger === 'step' && status.cursor < status.total))) {
            const detail = status.cursor + '/' + status.total;
            failures.push(`蓝图「${check.key}」尚未完工（当前进度 ${detail}）`);
          } else if (!await checkSite(check.key)) {
            failures.push(`蓝图「${check.key}」现场未确认全部匹配，先核对缺格、占格和区块加载。`);
          } else {
            passed.push({ kind: check.kind, key: check.key, completed: true });
          }
        } else {
          const minCursor = check.minCursor ?? 1;
          const cur = status.cursor;
          if (cur < minCursor) {
            failures.push(`蓝图「${check.key}」游标当前 ${cur}，未达到目标游标 ${minCursor}`);
          } else {
            passed.push({ kind: check.kind, key: check.key, cursor: cur, minCursor, completed: status.completed });
          }
        }
      }
    }

    if (failures.length > 0) {
      return {
        verified: false,
        feedback: `机械验收未通过（${failures.length}/${checks.length} 项未达标）：${failures.join('；')}。请继续补齐后再调用 worker_finish。`,
      };
    }
    const initiallyMet = passed.length === checks.length && passed.every(row => row.initiallyMet === true);
    return { verified: true, evidence: { verifiedBy: 'done_checks', checks: passed,
      ...(initiallyMet ? { initiallyMet: true } : {}) } };
  };
}
