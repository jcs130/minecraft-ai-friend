/**
 * System 1 Fast Router bridging Unified Hybrid Retrieval + Promoted RSI Scripts + Blocked-Recovery Hints + DecisionPort.
 * Never bypasses game prechecks/tool validation, invents open-ended code, or loops unboundedly on failures.
 */
import type { DecisionPort } from '../contracts/decision.ts';
import type { GameMemoryContext } from '../../core/game-memory.ts';
import type { MethodLibrary } from '../../core/method-library.ts';
import type { BlockedHint, RsiDistiller } from '../../core/rsi-loop.ts';
import type { MinecraftServerGuide } from '../../core/server-guide.ts';
import { parseTypedChoice } from '../../core/support/typed-decision.ts';
import { rankHybridDocuments, type RetrievalDocument } from '../../core/unified-retrieval.ts';

export interface System1Candidate {
  id: string;
  label: string;
  kind: 'tactic' | 'method' | 'recovery';
  procedure?: { handle: string; revision: string };
  winRate?: number | null;
}

export interface System1SelectionResult {
  accepted: boolean;
  source: 'system1' | 'fallback';
  selected: System1Candidate | null;
  confidence: number | null;
  reason: 'selected' | 'low-confidence' | 'no-decision-port' | 'no-candidates' | 'invalid-choice' | 'error';
  candidates: System1Candidate[];
}

export interface System1RouterDeps {
  decisions?: DecisionPort;
  methodLibrary?: MethodLibrary;
  distiller?: RsiDistiller;
}

export class System1Router {
  constructor(private readonly deps: System1RouterDeps = {}) {}

  /**
   * Closed-set tactical / promoted-method selection.
   * Pulls healthy verified methods from MethodLibrary (`system1Candidates`) and asks DecisionPort to choose within bounds.
   */
  async selectTacticOrMethod(input: {
    scene: Record<string, unknown>;
    query: string;
    baseCandidates: readonly System1Candidate[];
    guide?: MinecraftServerGuide;
    minConfidence?: number;
    methodLimit?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<System1SelectionResult> {
    const minConfidence = input.minConfidence ?? 0.72;
    const promoted = this.deps.methodLibrary
      ? this.deps.methodLibrary.system1Candidates(input.query, { limit: input.methodLimit ?? 3, guide: input.guide })
      : [];

    const candidates: System1Candidate[] = [...input.baseCandidates];
    const seen = new Set(candidates.map(c => c.id));
    for (const m of promoted) {
      const id = `method:${m.id}`;
      if (seen.has(id)) continue;
      seen.add(id);
      candidates.push({
        id,
        label: `脚本 ${m.id}: ${m.description.slice(0, 80)}${m.stats ? ` (胜率 ${(m.stats.winRate * 100).toFixed(0)}%)` : ''}`,
        kind: 'method',
        procedure: m.reference,
        winRate: m.stats?.winRate ?? null,
      });
    }

    if (!candidates.length) {
      return { accepted: false, source: 'fallback', selected: null, confidence: null, reason: 'no-candidates', candidates: [] };
    }
    if (!this.deps.decisions) {
      return { accepted: false, source: 'fallback', selected: null, confidence: null, reason: 'no-decision-port', candidates };
    }

    const criteria = Object.fromEntries(candidates.map(c => [c.id, c.label]));
    try {
      const response = await this.deps.decisions.request(
        {
          state: { query: input.query, scene: input.scene },
          questions: {
            select: {
              type: 'choice',
              instructions: 'Pick the single safest and most immediately applicable tactic or verified method ID from options.',
              criteria,
            },
          },
        },
        { signal: input.signal, timeoutMs: input.timeoutMs ?? 1200 },
      );
      const parsed = parseTypedChoice(response.answers.select, Object.keys(criteria));
      if (!parsed) {
        return { accepted: false, source: 'fallback', selected: null, confidence: null, reason: 'invalid-choice', candidates };
      }
      if (parsed.confidence < minConfidence) {
        return {
          accepted: false,
          source: 'fallback',
          selected: null,
          confidence: parsed.confidence,
          reason: 'low-confidence',
          candidates,
        };
      }
      const chosen = candidates.find(c => c.id === parsed.choice) ?? null;
      if (!chosen) {
        return { accepted: false, source: 'fallback', selected: null, confidence: parsed.confidence, reason: 'invalid-choice', candidates };
      }
      return {
        accepted: true,
        source: 'system1',
        selected: chosen,
        confidence: parsed.confidence,
        reason: 'selected',
        candidates,
      };
    } catch (error) {
      if (input.signal?.aborted) throw error;
      return { accepted: false, source: 'fallback', selected: null, confidence: null, reason: 'error', candidates };
    }
  }

  /**
   * Two-stage recall: hybrid local RRF narrows to Top-6, then System 1 optionally picks the most actionable item for the live scene.
   */
  async rerankRecall<T extends RetrievalDocument>(input: {
    scene: Record<string, unknown>;
    query: string;
    items: readonly T[];
    limit?: number;
    minConfidence?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<{ mode: 'system1-reranked' | 'hybrid-fallback'; items: T[]; confidence: number | null }> {
    const limit = Math.max(1, Math.min(input.limit ?? 2, 6));
    const minConfidence = input.minConfidence ?? 0.65;
    const pool = rankHybridDocuments(input.items, input.query, { limit: 6 }).map(r => r.doc);
    if (pool.length <= limit || !this.deps.decisions) {
      return { mode: 'hybrid-fallback', items: pool.slice(0, limit), confidence: null };
    }

    const criteria = Object.fromEntries(pool.map(item => [item.id, `${item.title}: ${item.text.slice(0, 100)}`]));
    try {
      const response = await this.deps.decisions.request(
        {
          state: { query: input.query, scene: input.scene },
          questions: {
            best: {
              type: 'choice',
              instructions: 'Choose the single item ID most relevant and actionable for the current scene.',
              criteria,
            },
          },
        },
        { signal: input.signal, timeoutMs: input.timeoutMs ?? 800 },
      );
      const parsed = parseTypedChoice(response.answers.best, Object.keys(criteria));
      if (!parsed || parsed.confidence < minConfidence) {
        return { mode: 'hybrid-fallback', items: pool.slice(0, limit), confidence: parsed?.confidence ?? null };
      }
      const primary = pool.find(i => i.id === parsed.choice);
      if (!primary) return { mode: 'hybrid-fallback', items: pool.slice(0, limit), confidence: parsed.confidence };
      const reordered = [primary, ...pool.filter(i => i.id !== primary.id)].slice(0, limit);
      return { mode: 'system1-reranked', items: reordered, confidence: parsed.confidence };
    } catch (error) {
      if (input.signal?.aborted) throw error;
      return { mode: 'hybrid-fallback', items: pool.slice(0, limit), confidence: null };
    }
  }

  /**
   * 1-shot blocked task adjustment gated by confidence, RSI hint retrieval, and hard attempt cap.
   */
  async selectBlockedRecovery(input: {
    scene: Record<string, unknown>;
    memoryContext: GameMemoryContext;
    query: string;
    recoveryCandidates: readonly System1Candidate[];
    guide?: MinecraftServerGuide;
    minConfidence?: number;
    maxAutoRecoveries?: number;
    attemptCount?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<{
    action: 'recover' | 'defer_to_system2';
    candidate: System1Candidate | null;
    confidence: number | null;
    hints: BlockedHint;
    reason: string;
  }> {
    const hints: BlockedHint = this.deps.distiller
      ? this.deps.distiller.blockedHints(input.memoryContext, input.query, {
          methodLibrary: this.deps.methodLibrary,
          guide: input.guide,
        })
      : { lesson: null, method: null };

    const maxAutoRecoveries = input.maxAutoRecoveries ?? 1;
    const attemptCount = input.attemptCount ?? 0;
    if (attemptCount >= maxAutoRecoveries) {
      return { action: 'defer_to_system2', candidate: null, confidence: null, hints, reason: 'attempt-cap-reached' };
    }
    if (!this.deps.decisions) {
      return { action: 'defer_to_system2', candidate: null, confidence: null, hints, reason: 'no-decision-port' };
    }

    const candidates: System1Candidate[] = [...input.recoveryCandidates];
    if (!candidates.some(c => c.id === 'defer_to_system2')) {
      candidates.push({ id: 'defer_to_system2', label: '停下并交给系统二重新规划', kind: 'recovery' });
    }
    const criteria = Object.fromEntries(candidates.map(c => [c.id, c.label]));
    const minConfidence = input.minConfidence ?? 0.80;

    try {
      const response = await this.deps.decisions.request(
        {
          state: { blocker: input.query, scene: input.scene, hints },
          questions: {
            recover: {
              type: 'choice',
              instructions: 'Choose one concrete safe recovery option ONLY if confidence is very high, else choose defer_to_system2.',
              criteria,
            },
          },
        },
        { signal: input.signal, timeoutMs: input.timeoutMs ?? 1000 },
      );
      const parsed = parseTypedChoice(response.answers.recover, Object.keys(criteria));
      if (!parsed || parsed.choice === 'defer_to_system2' || parsed.confidence < minConfidence) {
        return {
          action: 'defer_to_system2',
          candidate: null,
          confidence: parsed?.confidence ?? null,
          hints,
          reason: parsed?.choice === 'defer_to_system2' ? 'model-deferred' : 'low-confidence',
        };
      }
      const chosen = candidates.find(c => c.id === parsed.choice) ?? null;
      if (!chosen) {
        return { action: 'defer_to_system2', candidate: null, confidence: parsed.confidence, hints, reason: 'invalid-choice' };
      }
      return {
        action: 'recover',
        candidate: chosen,
        confidence: parsed.confidence,
        hints,
        reason: 'selected-recovery',
      };
    } catch (error) {
      if (input.signal?.aborted) throw error;
      return { action: 'defer_to_system2', candidate: null, confidence: null, hints, reason: 'error' };
    }
  }
}
