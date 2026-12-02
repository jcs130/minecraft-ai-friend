/** Streamlined online RSI distiller: clusters repeated operation failures into deduplicated lessons & surfaces <5ms blocker hints. */
import { GameMemoryBook, type GameMemoryContext, type MemoryCandidate } from './game-memory.ts';
import type { MethodLibrary } from './method-library.ts';
import { OperationExperienceBook, type OperationExperience } from './operation-experience.ts';
import type { MinecraftServerGuide } from './server-guide.ts';
import { rankHybridDocuments } from './unified-retrieval.ts';

export interface DistillResult {
  scanned: number;
  clusters: number;
  created: number;
  deduplicated: number;
  lessons: Array<{ id: string; summary: string; count: number; skill: string; created: boolean }>;
}

export interface BlockedHint {
  lesson: { id: string; summary: string; score: number } | null;
  method: { id: string; description: string; revision: string; winRate: number | null; score: number } | null;
}

function failureSignature(row: OperationExperience): { key: string; skill: string; detail: string } | null {
  const isFailure = row.dispatch === 'rejected'
    || row.execution?.phase === 'blocked'
    || row.execution?.phase === 'rejected';
  if (!isFailure) return null;
  const skill = row.operations[0] ?? row.tool;
  const stepFail = row.stepEffects?.find(s => s.status !== 'ok' && s.status !== 'changed');
  const reasonTag = row.execution?.phase ?? row.dispatch;
  const key = `${row.tool}:${skill}:${reasonTag}:${stepFail?.status ?? 'none'}`;
  const detail = [
    `工具=${row.tool}`,
    `技能=${skill}`,
    `阶段=${reasonTag}`,
    ...(row.before?.dimension ? [`维度=${row.before.dimension}`] : []),
    ...(row.parameters.length ? [`参数示例=${JSON.stringify(row.parameters[0]).slice(0, 140)}`] : []),
  ].join('，');
  return { key, skill, detail };
}

export class RsiDistiller {
  private readonly book: GameMemoryBook;
  private readonly experiences: OperationExperienceBook;

  constructor(private readonly directory: string | null) {
    this.book = new GameMemoryBook(directory);
    this.experiences = new OperationExperienceBook(directory ?? '');
  }

  /** Scan recent recorded operations, cluster repeated failures, and persist deduplicated `lesson` notes. */
  distillOperations(
    context: GameMemoryContext,
    options: { minRepeats?: number; maxLessons?: number; scanLimit?: number } = {},
  ): DistillResult {
    if (!this.directory) throw new Error('Persistent dataDir is required for experience distillation');
    const minRepeats = Math.max(2, Math.min(options.minRepeats ?? 2, 10));
    const maxLessons = Math.max(1, Math.min(options.maxLessons ?? 5, 12));
    const scanLimit = Math.max(10, Math.min(options.scanLimit ?? 120, 400));

    const recentRows: OperationExperience[] = [];
    for (let offset = 0; offset < scanLimit; offset += 20) {
      const page = this.experiences.list(context.scope, { limit: Math.min(20, scanLimit - offset), offset });
      const entries = (page.entries as OperationExperience[]) ?? [];
      recentRows.push(...entries);
      if (page.nextOffset === null || entries.length === 0) break;
    }

    const clusters = new Map<string, { skill: string; count: number; ids: string[]; sample: string; latestAt: string }>();
    for (const row of recentRows) {
      if (row.kind !== 'operation') continue;
      const sig = failureSignature(row);
      if (!sig) continue;
      const prev = clusters.get(sig.key);
      if (prev) {
        prev.count += 1;
        if (prev.ids.length < 5) prev.ids.push(row.id.slice(0, 12));
        if (row.updatedAt > prev.latestAt) prev.latestAt = row.updatedAt;
      } else {
        clusters.set(sig.key, {
          skill: sig.skill,
          count: 1,
          ids: [row.id.slice(0, 12)],
          sample: sig.detail,
          latestAt: row.updatedAt,
        });
      }
    }

    const repeated = [...clusters.entries()]
      .filter(([, c]) => c.count >= minRepeats)
      .sort((a, b) => b[1].count - a[1].count || b[1].latestAt.localeCompare(a[1].latestAt))
      .slice(0, maxLessons);

    let created = 0;
    let deduplicated = 0;
    const lessons: DistillResult['lessons'] = [];

    for (const [key, cluster] of repeated) {
      const summary = `${cluster.skill} 多次受阻（近期 ${cluster.count} 次），需先核对前置条件再重试`.slice(0, 180);
      const content = [
        `失败聚类标识：${key}`,
        `近期出现次数：${cluster.count} 次（样本经验：${cluster.ids.join(', ')}）`,
        `现场样本：${cluster.sample}`,
        '建议做法：执行前先用 mc_knowledge / mc_bag / mc_observe 核实材料、脚边净空或冷却条件，避免同形重试。',
      ].join('\n');
      const res = this.book.execute({
        action: 'remember',
        kind: 'lesson',
        summary,
        content,
        tags: ['rsi-lesson', `skill:${cluster.skill}`],
        source: {
          kind: 'agent_note',
          speaker: 'rsi-distiller',
          reference: `experience:${cluster.ids.join(',')}`,
        },
      }, context);
      const entry = res.entry as { id: string };
      const wasDup = res.deduplicated === true;
      if (wasDup) deduplicated += 1;
      else created += 1;
      lessons.push({ id: entry.id, summary, count: cluster.count, skill: cluster.skill, created: !wasDup });
    }

    return {
      scanned: recentRows.length,
      clusters: repeated.length,
      created,
      deduplicated,
      lessons,
    };
  }

  /** Fast <5ms offline lookup of high-confidence lessons & verified methods for a blocked task or scene. */
  blockedHints(
    context: GameMemoryContext,
    query: string,
    options: { minScore?: number; methodLibrary?: MethodLibrary; guide?: MinecraftServerGuide } = {},
  ): BlockedHint {
    const clean = query.trim();
    const minScore = options.minScore ?? 0.016;
    if (!clean) return { lesson: null, method: null };

    let lesson: BlockedHint['lesson'] = null;
    if (this.directory) {
      try {
        const candidates: MemoryCandidate[] = [];
        this.book.execute(
          { action: 'search', kind: 'lesson', dimension: '*', limit: 20, query: '' },
          context,
          { candidates: entries => candidates.push(...entries) },
        );
        if (candidates.length > 0) {
          const ranked = rankHybridDocuments(
            candidates.map(c => ({
              id: c.id,
              title: c.summary,
              text: c.content,
              tags: c.tags,
              raw: c,
            })),
            clean,
            { limit: 1 },
          );
          if (ranked[0] && ranked[0].score >= minScore) {
            lesson = {
              id: ranked[0].doc.id,
              summary: ranked[0].doc.title,
              score: Number(ranked[0].score.toFixed(4)),
            };
          }
        }
      } catch {
        lesson = null;
      }
    }

    let method: BlockedHint['method'] = null;
    if (options.methodLibrary) {
      try {
        const hits = options.methodLibrary.system1Candidates(clean, { limit: 1, guide: options.guide });
        if (hits[0] && hits[0].score >= minScore) {
          method = {
            id: hits[0].id,
            description: hits[0].description,
            revision: hits[0].revision,
            winRate: hits[0].stats?.winRate ?? null,
            score: hits[0].score,
          };
        }
      } catch {
        method = null;
      }
    }

    return { lesson, method };
  }
}
