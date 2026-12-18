import { statSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

// Windows may deny atomic replacement while a read-only follower is sampling a
// receipt. Never truncate the old file, resample the actor or re-run a tool.
// Each key owns at most one delayed write. A newer terminal supersedes admission.
type Revision = { stamp: string; bytes: string; committed: () => void; done: Promise<void> };
const backoff = [8, 24, 64, 160];
const limit = 32;
function stamp(file: string) {
  const s = statSync(file, { bigint: true });
  if (!s.isFile()) throw new Error('Not a journal file');
  return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join('/');
}
function sharing(error: unknown, file: string) {
  const e = error as NodeJS.ErrnoException & { dest?: string };
  return e?.syscall === 'rename' && e.dest === file &&
    (e.code === 'EPERM' || e.code === 'EACCES' || e.code === 'EBUSY');
}

/** Only for existing operation records and their recent-ID index. First writes,
 * validation errors, memory mutations and review transactions still fail closed. */
export class JournalPublisher {
  private readonly pending = new Map<string, Revision>();
  private recovered = 0;
  private failed = 0;
  constructor(private readonly replace: (file: string, bytes: string) => void) {}
  status() {
    return { pendingWrites: this.pending.size, recoveredWrites: this.recovered, failedWrites: this.failed };
  }
  async flush() {
    while (this.pending.size) await Promise.all([...this.pending.values()].map(r => r.done));
  }
  /** Only update paths may compose with a not-yet-published receipt. */
  staged(file: string): string | undefined {
    const row = this.pending.get(file);
    if (row && row.stamp !== stamp(file)) throw new Error('Journal revision changed during publication');
    return row?.bytes;
  }
  write(file: string, bytes: string, committed: () => void = () => {}) {
    const prior = this.pending.get(file);
    if (prior) {
      if (prior.stamp !== stamp(file)) throw new Error('Journal revision changed during publication');
      prior.bytes = bytes;
      prior.committed = committed;
      return;
    }
    try { this.replace(file, bytes); }
    catch (error) {
      if (!sharing(error, file) || this.pending.size >= limit) throw error;
      let current: string;
      try { current = stamp(file); } catch { throw error; }
      const row = { stamp: current, bytes, committed, done: Promise.resolve() };
      this.pending.set(file, row);
      row.done = this.publish(file, row);
      return;
    }
    committed();
  }
  private async publish(file: string, row: Revision) {
    try {
      for (const ms of backoff) {
        await delay(ms);
        if (row.stamp !== stamp(file)) break;
        try { this.replace(file, row.bytes); }
        catch (error) { if (sharing(error,file)) continue; break; }
        this.recovered++;
        this.pending.delete(file);
        row.committed();
        return;
      }
    } catch { /* Use counts only. File names and payloads never belong in diagnostics. */ }
    if (this.pending.delete(file)) this.failed++;
  }
}
