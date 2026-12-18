import { createHash } from 'node:crypto';
import type { OperationAttribution, OperationDecision } from '../../core/operation-experience.ts';

const digest = (v: string) => createHash('sha256').update(v).digest('hex');
function token(value: unknown, limit = 120): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= limit &&
    /^[\w:./@#-]+$/.test(value) && !['constructor','prototype','__proto__'].includes(value) ? value : null;
}

/** Token counts belong to the response, not each of its optional choices.
 * Keep zero distinct from an absent count. Never copy provider-specific metadata. */
function responseTokens(input: unknown) {
  const usage = input && typeof input === 'object' && !Array.isArray(input)
    ? input as Record<string, unknown> : undefined;
  const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
  return { inputTokens: count(usage?.input_tokens), outputTokens: count(usage?.output_tokens) };
}

/** Only call at an authenticated model dispatch boundary. A role name by itself is not attribution. */
export function plannerAttribution(input: { callId: string; sessionId: string; model: string; revision: string }): OperationAttribution {
  const policyId = token(input.model) ?? 'model-' + digest(input.model);
  const revision = token(input.revision) ?? digest(input.revision);
  return { controller:'system2', decisionId:token(input.callId) ?? digest(input.callId),
    sessionId:token(input.sessionId) ?? digest(input.sessionId),
    policy:{layer:'planner',mode:'active',source:'learned',selectedSource:'learned',policyId,revision} };
}

export interface DecisionRecorder {
  /** Returns null when there is no reliable body, connection or world scope. */
  scope(): string | null;
  record(decision: OperationDecision): void;
  model: string;
  revision: string;
}

type Pending = { scope: string; keys:string[]; contextHash:string; shadow:boolean; model:string; revision:string };
/** A delayed answer must not be attributed to a new body. Only stable IDs, scores,
 * hashes and usage counts leave the decision port. Prompts and target names remain private. */
export class FastDecisionTrace {
  private pending = new Map<string, Pending>();
  constructor(private readonly recorder?: DecisionRecorder) {}

  attribution(id: string): OperationAttribution | undefined {
    const request = this.pending.get(id.replace(/:ability$/, ''));
    if (!request || request.shadow || request.scope !== this.recorder?.scope()) return undefined;
    return { sessionId:request.scope, decisionId:id, controller:'system1',
      policy:{ layer:'skill', mode:'active', source:'learned', selectedSource:'learned', policyId:request.model,
        revision:request.revision, featureHash:request.contextHash } };
  }

  report(event: string, data: Record<string,unknown>) {
    const id = token(data.decisionId);
    if (!this.recorder || !id) return;
    if (event === 'requested') {
      const scope = token(this.recorder.scope());
      const compact = data.request as { questions?:{tactic?:{criteria?:object}} } | undefined;
      const keys = Object.keys(compact?.questions?.tactic?.criteria ?? {});
      if (!scope || !keys.length || keys.length > 32 || !keys.every(x => token(x))) return;
      this.pending.set(id, {scope,keys,contextHash:digest(JSON.stringify(compact)),shadow:data.mode!=='act',
        model:token(this.recorder.model) ?? 'model-' + digest(this.recorder.model),
        revision:token(this.recorder.revision) ?? digest(this.recorder.revision)});
      if (this.pending.size > 32) this.pending.delete(this.pending.keys().next().value!);
      return;
    }
    if (event !== 'result' && event !== 'error') return;
    const p = this.pending.get(id);
    this.pending.delete(id);
    if (!p || this.recorder.scope() !== p.scope) return;
    const parts = Array.isArray(data.selections) ? data.selections.slice(0,2) : [data];
    parts.forEach((part,index) => {
      const selected = p.keys.includes(part?.choice) ? part.choice : null;
      const status = token(part?.outcome) ?? 'error';
      const probabilities = part?.probabilities;
      const candidates = p.keys.map(key => {
        const score = probabilities?.[key] ?? (key === selected ? part?.probability ?? part?.ranking?.probability : null);
        return { id:key, ready:null, probability:typeof score === 'number' && score >= 0 && score <= 1 ? score : null };
      });
      const decisionId = index ? id + ':ability' : id;
      this.recorder!.record({ id:decisionId, sessionId:p.scope, category:'combat', selected, status,
        controller:'system1', contextHash:p.contextHash, model:p.model, candidates,
        ...(index === 0 && event === 'result' ? responseTokens(data.usage) : {}),
        elapsedMs:typeof data.elapsedMs === 'number' ? data.elapsedMs : null,
        policy:{ layer:'skill', mode:p.shadow ? 'shadow' : 'active', source:'learned',
          policyId:p.model,revision:p.revision,featureHash:p.contextHash,selectedSource:selected ? 'learned' : null,
          action:selected,candidateProbability:p.shadow ? 0 : null } });
    });
  }
}
