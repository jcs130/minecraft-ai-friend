/** Distill bounded local failure evidence and recall it as unverified historical guidance. */
import { normalizeDimension } from './escape.ts';
import { GameMemoryBook, type GameMemoryContext } from './game-memory.ts';
import type { MethodLibrary } from './method-library.ts';
import { experienceHash, OperationExperienceBook, type OperationExperience } from './operation-experience.ts';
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

function failureSignature(row: OperationExperience) {
  const execution = row.execution;
  if (!execution?.terminal || !['blocked', 'partial', 'failed'].includes(execution.phase)) return null;
  const hesitant = row.stepEffects?.slice().reverse().find(sample => sample.status !== 'changed');
  const skill = hesitant?.skill ?? row.operations.at(-1);
  if (!skill || !/^[a-z_]{1,40}$/u.test(skill)) return null;
  const rawDim = row.before?.dimension?.trim() || row.after?.dimension?.trim();
  const dimension = rawDim ? normalizeDimension(rawDim) : null;
  const phase = execution.phase;
  const observed = hesitant?.status ?? 'unavailable';
  const keyForDimension = (dim: string | null) => experienceHash([execution.kind, row.tool, skill, phase, dim, observed]);
  const key = keyForDimension(dimension);
  const legacyKey = dimension?.startsWith('minecraft:') ? keyForDimension(dimension.slice('minecraft:'.length)) : null;
  return { key, legacyKey, skill, dimension, phase, observed, identity: `${row.run}:${execution.kind}:${execution.id}` };
}

const bounded = (value: number | undefined, fallback: number, min: number, max: number) => {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`Expected integer ${min}..${max}`);
  return value;
};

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
    const minRepeats = bounded(options.minRepeats, 2, 2, 10);
    const maxLessons = bounded(options.maxLessons, 5, 1, 12);
    const scanLimit = bounded(options.scanLimit, 120, 10, 400);

    const recentRows: OperationExperience[] = [];
    for (let offset = 0; offset < scanLimit; offset += 20) {
      const page = this.experiences.list(context.scope, { limit: Math.min(20, scanLimit - offset), offset });
      const entries = (page.entries as OperationExperience[]) ?? [];
      recentRows.push(...entries);
      if (page.nextOffset === null || entries.length === 0) break;
    }

    const clusters = new Map<string, { signature: NonNullable<ReturnType<typeof failureSignature>>;
      count: number; ids: string[]; latestAt: string }>();
    const seen = new Set<string>();
    for (const row of recentRows) {
      if (row.kind !== 'operation') continue;
      const sig = failureSignature(row);
      if (!sig || seen.has(sig.identity)) continue;
      seen.add(sig.identity);
      const prev = clusters.get(sig.key);
      if (prev) {
        prev.count += 1;
        if (prev.ids.length < 3) prev.ids.push(row.id);
        if (row.updatedAt > prev.latestAt) prev.latestAt = row.updatedAt;
      } else {
        clusters.set(sig.key, {
          signature: sig,
          count: 1,
          ids: [row.id],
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
      const { skill, dimension, phase, observed, legacyKey } = cluster.signature;
      const tag = `rsi:${key.slice(0, 24)}`;
      const tags = legacyKey ? [tag, `rsi:${legacyKey.slice(0, 24)}`] : [tag];
      const prior = this.book.execute({ action: 'search', kind: 'lesson', tags,
        dimension: '*', includeArchived: true, limit: 1 }, context).entries as Array<{ id: string; summary: string }>;
      if (prior.length) {
        deduplicated += 1;
        lessons.push({ ...prior[0]!, count: cluster.count, skill, created: false });
        continue;
      }
      const summary = `${skill} 多次出现 ${phase} 原生终态。复核原回执和当前位置后再选择做法。`;
      const content = [
        `首次整理观察到 ${cluster.count} 次独立终态，最近一次 ${cluster.latestAt}。`,
        `维度 ${dimension ?? '未知'}，可见效果 ${observed}。相同终态不证明失败原因相同。`,
        `用 mc_memory experience/get 按原经验 ID 查询：${cluster.ids.join(', ')}`,
      ].join('\n');
      const res = this.book.execute({
        action: 'remember',
        kind: 'lesson',
        summary,
        content,
        tags: ['rsi-lesson', tag, `skill:${skill}`],
        ...(dimension ? { dimension } : {}),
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
      lessons.push({ id: entry.id, summary, count: cluster.count, skill, created: !wasDup });
    }

    return {
      scanned: recentRows.length,
      clusters: repeated.length,
      created,
      deduplicated,
      lessons,
    };
  }

  /** Only same-scope, current-dimension historical candidates; never starts an action. */
  blockedHints(
    context: GameMemoryContext,
    query: string,
    options: { minScore?: number; methodLibrary?: MethodLibrary; guide?: MinecraftServerGuide; skills?: readonly string[] } = {},
  ): BlockedHint {
    const clean = query.trim().slice(0, 200);
    const minScore = options.minScore ?? 0.016;
    if (!clean) return { lesson: null, method: null };

    let lesson: BlockedHint['lesson'] = null;
    if (this.directory) {
      try {
        const skills = options.skills?.slice(0, 12);
        const now = Date.now();
        const matches = this.book.execute({ action: 'search', kind: 'lesson', limit: 20,
          ...(skills?.length ? { tags: skills.map(skill => `skill:${skill}`) } : { query: clean }) }, context, {
          include: item => (!item.expiresAt || Date.parse(item.expiresAt) > now)
            && (item.dimension !== null || !item.tags.includes('rsi-lesson')),
        });
        const candidates = matches.entries as Array<{ id: string; summary: string; tags: string[] }>;
        if (candidates.length > 0) {
          const ranked = rankHybridDocuments(
            candidates.map(c => ({
              id: c.id,
              title: c.summary,
              text: c.summary,
              tags: c.tags,
              raw: c,
            })),
            clean,
            { limit: 1 },
          );
          if (ranked[0] && ranked[0].score >= minScore && ranked[0].lexicalScore > 0) {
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
