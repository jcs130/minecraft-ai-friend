import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync, renameSync } from 'node:fs';
import { readdir, readFile, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { ToolOutcome } from './contracts.ts';
import type { AgentJournal } from './journal.ts';
type RecordEntry = { requestId: string; signature: string; phase: 'pending' | 'returned' | 'failed'; outcome?: ToolOutcome; error?: string; cancelled?: true; bodyScope?: string; executionScope?: string; journalScope?: string; evidenceScope?: string };
export class RequestOutcomeUnknownError extends Error {
  constructor(readonly requestId: string, message = 'Request outcome unknown after interruption; query the original request id without replaying it') { super(message); }
}
/** Pending records survive crashes: an uncertain operation must never be silently submitted again. */
export class RequestLedger {
  private readonly directory: string;
  constructor(private readonly journal: AgentJournal) {
    this.directory = join(journal.dataDir, 'requests'); mkdirSync(this.directory, { recursive: true });
  }
  private file(id: string) { return join(this.directory, createHash('sha256').update(id).digest('hex') + '.json'); }
  private owns(record: RecordEntry) { return record.journalScope === undefined || record.journalScope === this.journal.scope; }
  private terminalFile(scope: string, execution: NonNullable<ToolOutcome['execution']>) {
    return join(this.directory, 'settled-' + createHash('sha256').update(JSON.stringify([scope,execution.kind,execution.id])).digest('hex'));
  }
  recordBodyTerminal(scope: string, execution: NonNullable<ToolOutcome['execution']>) {
    if (execution.terminal) writeFileSync(this.terminalFile(scope,execution), '');
  }
  /** Only during release of an explicitly managed body. Scope includes the immutable controller generation. */
  unresolvedBodyAction(scope: string): string | null {
    for (const name of readdirSync(this.directory)) {
      if (!name.endsWith('.json')) continue;
      const record: RecordEntry = JSON.parse(readFileSync(join(this.directory,name),'utf8'));
      if (!this.owns(record) || record.bodyScope !== scope) continue;
      const execution=record.outcome?.execution;
      if (record.phase !== 'returned' || (execution?.terminal === false &&
          !(record.executionScope && existsSync(this.terminalFile(record.executionScope,execution))))) return record.requestId;
    }
    return null;
  }
  read(requestId: string, signature: string): ToolOutcome | null {
    const file = this.file(requestId);
    if (!existsSync(file)) return null;
    const record: RecordEntry = JSON.parse(readFileSync(file, 'utf8'));
    if (!this.owns(record)) throw new Error('Request id unavailable in this body scope');
    if (record.requestId !== requestId || record.signature !== signature) throw new Error('Request id reused with different arguments');
    if (record.phase === 'pending') throw new RequestOutcomeUnknownError(requestId);
    if (record.phase === 'failed') throw new RequestOutcomeUnknownError(requestId, record.error);
    return record.outcome!;
  }
  /** Reconcile only. Never calls a handler, acquires a body, or changes a pending record. */
  inspect(requestId: string, evidenceScope?: string | null) {
    if (typeof requestId !== 'string' || !requestId || requestId.length > 256) throw new Error('Invalid request id');
    const file = this.file(requestId);
    const base = { request_id: requestId, retryable: false, retry_after: null,
      completed: null, remaining: null, replayed: false, goal_completed: false };
    if (!existsSync(file)) return { ...base, status: 'unknown', reason: 'request_not_found', outcome: null };
    const record: RecordEntry = JSON.parse(readFileSync(file, 'utf8'));
    if (!this.owns(record) || (record.evidenceScope && record.evidenceScope !== evidenceScope))
      return { ...base, status: 'unknown', reason: 'request_not_found', outcome: null };
    if (record.requestId !== requestId) throw new Error('Request ledger identity mismatch');
    return { ...base, status: record.phase === 'returned' ? 'returned' : 'unknown',
      reason: record.phase === 'returned' ? null : record.phase === 'pending' ? 'interrupted_or_pending' : record.cancelled ? 'request_cancelled' : 'execution_error',
      outcome: record.outcome ?? null, error: record.error ?? null };
  }
  /** Prune old settled records/markers while strictly preserving any pending record or recent entries. */
  prune(options: { maxFiles?: number; maxAgeMs?: number; maxDelete?: number } = {}): { scanned: number; deleted: number } {
    const maxFiles = options.maxFiles ?? 4000;
    const maxAgeMs = options.maxAgeMs ?? 48 * 3600_000;
    const maxDelete = options.maxDelete ?? 25_000;
    if (!existsSync(this.directory)) return { scanned: 0, deleted: 0 };
    const names = readdirSync(this.directory);
    if (names.length <= maxFiles) return { scanned: names.length, deleted: 0 };
    const cutoff = Date.now() - maxAgeMs;
    let deleted = 0;
    for (const name of names) {
      if (deleted >= maxDelete) break;
      const full = join(this.directory, name);
      try {
        const st = statSync(full);
        if (st.mtimeMs > cutoff) continue;
        if (name.endsWith('.tmp') || name.startsWith('settled-')) {
          unlinkSync(full);
          deleted++;
          continue;
        }
        if (!name.endsWith('.json')) continue;
        const record = JSON.parse(readFileSync(full, 'utf8')) as Partial<RecordEntry>;
        if (record.phase === 'pending') continue;
        unlinkSync(full);
        deleted++;
      } catch { /* ignore transient or unreadable file */ }
    }
    return { scanned: names.length, deleted };
  }
  /** Async non-blocking prune for startup/idle maintenance (never stalls the event loop on slow disks). */
  async pruneAsync(options: { maxFiles?: number; maxAgeMs?: number; maxDelete?: number } = {}): Promise<{ scanned: number; deleted: number }> {
    const maxFiles = options.maxFiles ?? 4000;
    const maxAgeMs = options.maxAgeMs ?? 48 * 3600_000;
    const maxDelete = options.maxDelete ?? 500;
    if (!existsSync(this.directory)) return { scanned: 0, deleted: 0 };
    const names = await readdir(this.directory);
    if (names.length <= maxFiles) return { scanned: names.length, deleted: 0 };
    const cutoff = Date.now() - maxAgeMs;
    let deleted = 0;
    for (let i = 0; i < names.length && deleted < maxDelete; i++) {
      const name = names[i];
      const full = join(this.directory, name);
      try {
        const st = await stat(full);
        if (st.mtimeMs > cutoff) continue;
        if (name.endsWith('.tmp') || name.startsWith('settled-')) {
          await unlink(full);
          deleted++;
          continue;
        }
        if (!name.endsWith('.json')) continue;
        const record = JSON.parse(await readFile(full, 'utf8')) as Partial<RecordEntry>;
        if (record.phase === 'pending') continue;
        await unlink(full);
        deleted++;
      } catch { /* ignore transient or unreadable file */ }
    }
    return { scanned: names.length, deleted };
  }
  write(record: RecordEntry) {
    const body = { ...record, journalScope: this.journal.scope, ...(record.outcome && { outcome: { ...record.outcome,
      blobs: this.journal.saveBlobs(record.outcome.blobs).map(({ handle, fallbackText }) => ({ handle, fallbackText })) } }) };
    const file = this.file(record.requestId), temporary = file + '.tmp';
    writeFileSync(temporary, JSON.stringify(body));
    // Windows scanners/readers may briefly deny an atomic replacement. Retry
    // only the same prepared file, never the tool or a destructive unlink.
    const delays=[5,20,50];
    for(let attempt=0;;attempt++){
      try{renameSync(temporary,file);break;}
      catch(error){
        if(attempt>=delays.length||!['EPERM','EACCES','EBUSY'].includes((error as NodeJS.ErrnoException).code??''))throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,delays[attempt]);
      }
    }
  }
}
