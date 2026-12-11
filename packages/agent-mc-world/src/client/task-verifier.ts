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
  const out: Record<string, number> = {};
  if (!inv || typeof inv !== 'object') return out;
  if (Array.isArray(inv)) {
    for (const item of inv) {
      if (item && typeof item === 'object'
        && typeof (item as { name?: unknown }).name === 'string'
        && typeof (item as { count?: unknown }).count === 'number'
        && (item as { count: number }).count > 0) {
        const name = (item as { name: string }).name.replace(/^minecraft:/u, '');
        out[name] = (out[name] ?? 0) + (item as { count: number }).count;
      }
    }
    return out;
  }
  for (const [key, value] of Object.entries(inv as Record<string, unknown>)) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      out[key.replace(/^minecraft:/u, '')] = value;
    }
  }
  return out;
}

function readPosition(facts: MinecraftTaskVerificationInput['after']): [number, number, number] | null {
  const pos = (facts?.observation as { position?: { x?: unknown; y?: unknown; z?: unknown } } | null | undefined)?.position;
  if (!pos || typeof pos.x !== 'number' || typeof pos.y !== 'number' || typeof pos.z !== 'number') return null;
  return [pos.x, pos.y, pos.z];
}

function parseBlueprintStatusFromQuery(text: string, key: string): {
  found: boolean;
  completed: boolean;
  cursor?: number;
  total?: number;
  percent?: number;
} {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const line = text.split(/\r?\n/u).find(l => new RegExp(`(?:「${escaped}」|\\b${escaped}\\b)`, 'u').test(l));
  if (!line) return { found: false, completed: false };
  const completed = /已施工完|100%/u.test(line);
  const ratio = line.match(/进度\s*(\d+)\s*\/\s*(\d+)/u);
  const pct = line.match(/(\d+)\s*%/u);
  return {
    found: true,
    completed,
    ...(ratio ? { cursor: Number(ratio[1]), total: Number(ratio[2]) } : {}),
    ...(pct ? { percent: Number(pct[1]) } : {}),
  };
}

/**
 * Grounded mechanical verifier for Focused Ticket Workers:
 * - Evaluates structured `doneChecks` (`inventory_at_least`, `reach_position`, `blueprint_complete`, `blueprint_progress`)
 *   against live refreshed facts & read-only blueprint queries.
 * - When `doneChecks` is absent, refuses premature completion on intermediate steps (`trigger === 'step'`)
 *   and guards `worker_finish` against unrecovered failed/blocked final steps.
 */
export function createMinecraftTaskVerifier(body: MinecraftTaskBodyPort): NonNullable<MinecraftTaskOptions['verify']> {
  return async (input, signal): Promise<MinecraftTaskVerification> => {
    const checks: readonly MinecraftTaskDoneCheck[] = input.doneChecks ?? [];
    const trigger = input.trigger ?? 'finish';
    if (checks.length === 0) {
      if (trigger === 'step') return false;
      const last = input.steps.at(-1);
      const lastFailed = last && (last.failed === true || last.execution?.phase === 'blocked' || last.execution?.phase === 'rejected');
      if (lastFailed) {
        return {
          verified: false,
          feedback: `最后一步 ${last.tool} 执行失败/受阻（${(last.text ?? last.execution?.phase ?? 'failed').slice(0, 140)}），尚未恢复成功；请先解决或通过观察确认目标确实已达成后再调用 worker_finish，否则调用 worker_blocked。`,
        };
      }
      const pos = readPosition(input.after);
      return {
        verified: true,
        evidence: {
          verifiedBy: 'grounded_steps_and_facts',
          stepsTotal: input.steps.length,
          ...(pos ? { endPos: pos.map(v => Math.round(v * 10) / 10) } : {}),
        },
      };
    }

    const inv = readInventoryCounts(input.after);
    const pos = readPosition(input.after);
    let bpQueryText: string | null = null;
    const ensureBlueprintQuery = async (): Promise<string> => {
      if (bpQueryText !== null) return bpQueryText;
      const bpTool = `${body.toolPrefix}_blueprint`;
      if (!body.tools().some(t => t.name === bpTool)) {
        bpQueryText = '';
        return bpQueryText;
      }
      const res = await body.call(bpTool, {}, { requestId: `task-verify:${randomUUID()}`, signal, workerCall: true });
      bpQueryText = res.text ?? '';
      return bpQueryText;
    };

    const failures: string[] = [];
    const passed: Record<string, unknown>[] = [];
    for (const check of checks) {
      if (check.kind === 'inventory_at_least') {
        const key = check.item.replace(/^minecraft:/u, '');
        const have = inv[key] ?? 0;
        if (have < check.count) {
          failures.push(`背包 ${key} 当前仅 ${have}/${check.count}（还差 ${check.count - have}）`);
        } else {
          passed.push({ kind: check.kind, item: key, have, required: check.count });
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
            passed.push({ kind: check.kind, at: check.at, dist: Math.round(dist * 10) / 10, radius });
          }
        }
      } else if (check.kind === 'blueprint_complete' || check.kind === 'blueprint_progress') {
        const queryText = await ensureBlueprintQuery();
        const status = parseBlueprintStatusFromQuery(queryText, check.key);
        if (!status.found) {
          failures.push(`未在当前蓝图列表找到「${check.key}」`);
        } else if (check.kind === 'blueprint_complete') {
          if (!status.completed) {
            const detail = status.cursor !== undefined && status.total !== undefined
              ? `${status.cursor}/${status.total}` : `${status.percent ?? 0}%`;
            failures.push(`蓝图「${check.key}」尚未完工（当前进度 ${detail}）`);
          } else {
            passed.push({ kind: check.kind, key: check.key, completed: true });
          }
        } else {
          const minCursor = check.minCursor ?? 1;
          const cur = status.cursor ?? (status.completed ? minCursor : 0);
          if (!status.completed && cur < minCursor) {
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
    return { verified: true, evidence: { verifiedBy: 'done_checks', checks: passed } };
  };
}
