/** Distill bounded local failure evidence and recall it as unverified historical guidance. */
import { normalizeDimension } from './escape.ts';
import { GameMemoryBook, memoryDimension, type GameMemoryContext } from './game-memory.ts';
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
  lesson: { id: string; ref: string; summary: string; score: number } | null;
  method: { id: string; description: string; revision: string; winRate: number | null; score: number } | null;
}

function normalizeFailureCause(execution: { code?: string; reason?: string }): { key: string; label: string | null } {
  const reason = /^探路到\s*.*[:：]$/u.test(execution.reason?.trim() ?? '') ? undefined : execution.reason;
  const raw = (reason || execution.code || '').replace(/[\x00-\x1f\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!raw) return { key: 'generic', label: null };
  // Strip specific block coordinates and numeric counts so repeated blockers at different locations cluster together.
  const clusterText = raw
    .replace(/[([（［]\s*[+-]?\d+(?:\.\d+)?\s*[,，]\s*[+-]?\d+(?:\.\d+)?\s*[,，]\s*[+-]?\d+(?:\.\d+)?\s*[)\]）］]/g, '(XYZ)')
    .replace(/[+-]?\d+(?:\.\d+)?/g, 'N')
    .slice(0, 96);
  const label = raw.slice(0, 90);
  return { key: `${execution.code ?? ''}:${clusterText}`, label };
}

function causeTagFor(skill: string, cause: ReturnType<typeof normalizeFailureCause>): string | null {
  return cause.label ? 'cause:' + experienceHash([skill, cause.key]).slice(0, 24) : null;
}

function failureSignature(row: OperationExperience, context: GameMemoryContext) {
  const execution = row.execution;
  if (!execution?.terminal || !['blocked', 'partial', 'failed'].includes(execution.phase)) return null;
  const failedStep = execution.failedStep;
  const hesitant = failedStep ? row.stepEffects?.find(sample => sample.step === failedStep.index)
    : row.stepEffects?.slice().reverse().find(sample => sample.status !== 'changed');
  const skill = failedStep?.skill ?? hesitant?.skill ?? row.operations.at(-1);
  if (!skill || !/^[a-z_]{1,40}$/u.test(skill)) return null;
  const rawDim = row.before?.dimension?.trim() || row.after?.dimension?.trim();
  const dimension = rawDim ? memoryDimension(context,rawDim) : null;
  const phase = execution.phase;
  if (/^探路到\s*.*[:：]$/u.test(execution.reason?.trim() ?? '') && !execution.code) return null;
  const observed = hesitant?.status ?? 'unavailable';
  const cause = normalizeFailureCause(execution);
  const key = experienceHash([execution.kind, row.tool, skill, phase, dimension, cause.key]);
  const legacyKeys = cause.key === 'generic'
    ? (dimension?.startsWith('minecraft:') ? [dimension, dimension.slice('minecraft:'.length)] : [dimension])
        .flatMap(dim => ['unchanged', 'unknown', 'unavailable'].map(obs => experienceHash([execution.kind, row.tool, skill, phase, dim, obs])))
    : [];
  if (rawDim && normalizeDimension(rawDim) !== dimension)
    legacyKeys.push(experienceHash([execution.kind, row.tool, skill, phase, normalizeDimension(rawDim), cause.key]));
  const causeTag = causeTagFor(skill, cause);
  return { key, legacyKeys, skill, dimension, phase, observed, causeTag, causeLabel: cause.label, identity: `${row.run}:${execution.kind}:${execution.id}` };
}

function matchesPreviousCause(summary: string, skill: string, reason: string): boolean {
  // Legacy lessons lack a cause tag. Accept only the exact normalized diagnosis,
  // never a route heading, a generic blocked note or a shared skill alone.
  const previous = /^([a-z_]+) 多次因「(.+?)」/u.exec(summary);
  return previous?.[1] === skill
    && normalizeFailureCause({ reason: previous[2] }).key === normalizeFailureCause({ reason }).key;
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
      const sig = failureSignature(row,context);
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
      const { skill, dimension, phase, observed, legacyKeys, causeTag, causeLabel } = cluster.signature;
      const tag = `rsi:${key.slice(0, 24)}`;
      const tags = [...new Set([tag, ...legacyKeys.map(k => `rsi:${k.slice(0, 24)}`)])].slice(0, 12);
      const prior = this.book.execute({ action: 'search', kind: 'lesson', tags,
        dimension: '*', includeArchived: true, limit: 1 }, context).entries as Array<{ id: string; summary: string }>;
      if (prior.length) {
        deduplicated += 1;
        lessons.push({ ...prior[0]!, count: cluster.count, skill, created: false });
        continue;
      }
      const summary = causeLabel
        ? `${skill} 多次因「${causeLabel}」${phase}。复核原回执与参数后再调整做法。`.slice(0, 175)
        : `${skill} 多次出现 ${phase} 原生终态。复核原回执和当前位置后再选择做法。`;
      const content = [
        `首次整理观察到 ${cluster.count} 次独立终态，最近一次 ${cluster.latestAt}。`,
        ...(causeLabel ? [`代表原因：${causeLabel}`] : []),
        `维度 ${dimension ?? '未知'}，可见效果 ${observed}。相同终态不证明失败原因相同。`,
        `用 mc_memory experience/get 按原经验 ID 查询：${cluster.ids.join(', ')}`,
      ].join('\n');
      const res = this.book.execute({
        action: 'remember',
        kind: 'lesson',
        summary,
        content,
        tags: ['rsi-lesson', tag, `skill:${skill}`, ...(causeTag ? [causeTag] : [])],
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
    options: { minScore?: number; methodLibrary?: MethodLibrary; guide?: MinecraftServerGuide; skills?: readonly string[]; failure?: { skill: string; code?: string; reason?: string } } = {},
  ): BlockedHint {
    const clean = query.trim().slice(0, 200);
    const minScore = options.minScore ?? 0.016;
    if (!clean) return { lesson: null, method: null };

    let lesson: BlockedHint['lesson'] = null;
    if (this.directory) {
      try {
        const skills = options.skills?.slice(0, 12);
        // Passive injection needs matching evidence, not just a shared verb.
        // Explicit searches may still recall broader or older historical notes.
        const failure = options.failure;
        const cause = failure && normalizeFailureCause(failure);
        const required = failure && cause && causeTagFor(failure.skill, cause);
        const matchesFailure = (item: { tags: string[]; summary: string }) => {
          if (!failure) return true;
          if (!required || !cause?.label) return false;
          if (item.tags.includes(required)) return true;
          return item.tags.includes('rsi-lesson') && !item.tags.some(t => t.startsWith('cause:'))
            && matchesPreviousCause(item.summary, failure.skill, cause.label);
        };
        const now = Date.now();
        const matches = this.book.execute({ action: 'search', kind: 'lesson', limit: 20,
          ...(skills?.length ? { tags: skills.map(skill => `skill:${skill}`) } : { query: clean }) }, context, {
          include: item => matchesFailure(item)
            && (!item.expiresAt || Date.parse(item.expiresAt) > now)
            && (item.dimension !== null || !item.tags.includes('rsi-lesson')),
        });
        const candidates = matches.entries as Array<{ id: string; revision: number; summary: string; tags: string[] }>;
        if (candidates.length > 0) {
          const ranked = rankHybridDocuments(
            candidates.map(c => ({ id: c.id, title: c.summary, text: c.summary, tags: c.tags, raw: c })),
            clean,
            { limit: 1 },
          );
          if (ranked[0] && ranked[0].score >= minScore && ranked[0].lexicalScore > 0) {
            lesson = {
              id: ranked[0].doc.id,
              ref: `mc-memory:${ranked[0].doc.id}:${ranked[0].doc.raw.revision}`,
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
