/** Bound consecutive opaque server-command submissions between explicit inspections. */
import { createHash } from 'node:crypto';
import { COMMAND_ROOT, playerCommandLine } from '../contracts/player-command.ts';

export interface CommandSubmission {
  tracked: true;
  admitted: boolean;
  commandHash: string;
  submissions: number;
  limit: number;
  firstRequestId: string;
  latestRequestId: string;
  after: number;
  serverEffect: 'unverified';
}

/** No command text is retained. Inspection permits reconsideration, not proof of success. */
export class CommandRepetitionGuard {
  private currentHash: string | null = null;
  // At most 16 plans, each with at most limit admitted request IDs and journal cursors.
  private readonly plans = new Map<string, Map<string, number>>();
  private readonly requests = new Map<string, { hash: string; result: CommandSubmission }>();
  constructor(readonly limit = 3) {
    if (!Number.isSafeInteger(limit) || limit < 0 || limit > 100) throw new TypeError('Invalid command repetition limit');
  }
  /** Check a new request; transport retries keep their original decision.
   * @param name - exact game tool name.
   * @param args - original model arguments.
   * @param requestId - stable request identity.
   * @param after - journal cursor before this submission.
   * @returns metadata-only admission, or null for other actions and authentication.
   */
  admit(name: string, args: Record<string, unknown>, requestId: string, after: number): CommandSubmission | null {
    if (!this.limit) return null;
    let steps: unknown;
    if (name.endsWith('_command')) {
      if (args.action !== 'run' || Object.keys(args).some(k => k !== 'action' && k !== 'command')
        || !playerCommandLine(args.command) || !COMMAND_ROOT.test(args.command.slice(1).split(' ', 1)[0])) return null;
      // The transport and request ID must not split a single command's budget.
      steps = [{ skill: 'chat', text: args.command }];
    } else if (name.endsWith('_do')) steps = args.steps;
    if (!Array.isArray(steps) || !steps.length || steps.length > 64) return null;
    const commands: string[] = [];
    for (const step of steps) {
      if (!step || typeof step !== 'object' || step.skill !== 'chat' || typeof step.text !== 'string') return null;
      const text = step.text.trim();
      if (!text.startsWith('/') || text.length > 2048 || /^\/(?:[a-z0-9_.-]+:)?(?:login|register|l|reg|auth|captcha|msg|tell|w|whisper|pm|reply|r|m|t)(?:\s|$)/i.test(text)) return null;
      commands.push(text);
    }
    const hash = createHash('sha256').update(JSON.stringify(commands)).digest('hex'), previous = this.requests.get(requestId);
    if (previous) {
      if (previous.hash !== hash) throw Error('Command request id reused with different arguments');
      return structuredClone(previous.result);
    }
    const entries = this.plans.get(hash) ?? new Map<string, number>();
    const admitted = entries.size < this.limit;
    if (admitted) entries.set(requestId, after);
    this.currentHash = hash;
    this.plans.delete(hash);
    this.plans.set(hash, entries);
    while (this.plans.size > 16) this.plans.delete(this.plans.keys().next().value!);
    const result: CommandSubmission = { ...this.summary(hash, entries), tracked: true, admitted, serverEffect: 'unverified' };
    this.requests.set(requestId, { hash, result });
    while (this.requests.size > 256) this.requests.delete(this.requests.keys().next().value!);
    return structuredClone(result);
  }
  private summary(commandHash: string, entries: Map<string, number>) {
    const ids = [...entries.keys()];
    return { commandHash, submissions: entries.size, limit: this.limit, firstRequestId: ids[0],
      latestRequestId: ids[ids.length - 1], after: entries.get(ids[0])! };
  }
  /** Release only this reservation on positive evidence of a read route or no send.
   * Unknown outcomes retain the reservation. Never alter historical request decisions. */
  releaseUnsent(commandHash: string, requestId: string): void {
    const entries = this.plans.get(commandHash);
    if (entries?.delete(requestId) && !entries.size) this.plans.delete(commandHash);
  }
  /** An explicit inspection returned. Background fact/event polling must not call this. */
  inspected(): void { this.currentHash = null; this.plans.clear(); }
  /** Return only bounded hashes and request identities. */
  snapshot() {
    const entries = this.currentHash && this.plans.get(this.currentHash);
    return { protocol: 'agent-mc-command-repetition/v1', current: entries ? this.summary(this.currentHash!, entries) : null };
  }
}
