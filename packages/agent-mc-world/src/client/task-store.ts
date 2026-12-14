import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MinecraftTaskSnapshot } from './task-worker.ts';
import type {
  MinecraftTaskDoneCheck,
  MinecraftTaskRole,
  MinecraftTaskStep,
  MinecraftTaskVerificationInput,
  WorkerConversationItem,
} from './task-agent.ts';

/** Stable level identity for persistence. Revision is only a live dispatch fence. */
export function taskLevel(world: import('../contracts/world-scope.ts').WorldIdentityObservation | undefined): string | undefined {
  if (!world) return undefined; // legacy body port with no native identity capability
  if (!world.key) return world.source === 'unknown' && world.revision === 0 ? undefined : '';
  return JSON.stringify([world.key, world.uuid ?? null, world.instanceId ?? null]);
}

/** A known dimension change can invalidate a task even for a port that has
 * no exact level key. Equal dimensions never establish equal level keys. */
export function taskDimensionChanged(
  before: MinecraftTaskVerificationInput['before'] | undefined,
  live: MinecraftTaskVerificationInput['after'],
): boolean {
  const initial = before?.world?.dimensionType ?? before?.observation?.dimension;
  if (!initial) return false;
  if (before?.world?.dimensionType && live?.world?.dimensionType !== initial) return true;
  const current = live?.world?.dimensionType ?? live?.observation?.dimension;
  return !!current && current !== initial;
}

export interface StoredGoal {
  level?: string;
  goal: string;
  role?: MinecraftTaskRole;
  context?: string;
  doneCriteria?: string;
  doneChecks?: MinecraftTaskDoneCheck[];
  snapshot: MinecraftTaskSnapshot;
  before?: MinecraftTaskVerificationInput['before'];
  steps: MinecraftTaskStep[];
  scratchpad?: string;
  conversation?: WorkerConversationItem[];
  steering?: string[];
  pausedReason?: string;
  windowCount?: number;
  updatedAt?: string;
}

/** One private checkpoint per goal. It is written before dispatch, independently of the native request ledger. */
export class MinecraftTaskStore {
  private readonly directory?: string;
  private readonly memory = new Map<string, StoredGoal>();

  constructor(dataDir?: string, scope?: string) {
    if (dataDir && scope) {
      this.directory = join(dataDir, 'managed-tasks', createHash('sha256').update(scope).digest('hex'));
      mkdirSync(this.directory, { recursive: true });
    }
  }

  private path(id: string) {
    return join(this.directory!, createHash('sha256').update(id).digest('hex') + '.json');
  }

  read(id: string): StoredGoal | undefined {
    if (!this.directory) return this.memory.get(id);
    const path = this.path(id);
    if (!existsSync(path)) return undefined;
    const entry = JSON.parse(readFileSync(path, 'utf8')) as StoredGoal;
    if (entry.snapshot.id !== id) throw new Error('Minecraft task checkpoint ID mismatch');
    return entry;
  }

  *entries(): Iterable<StoredGoal> {
    if (!this.directory) {
      yield* this.memory.values();
      return;
    }
    for (const name of readdirSync(this.directory)) {
      if (!name.endsWith('.json')) continue;
      try {
        yield JSON.parse(readFileSync(join(this.directory, name), 'utf8')) as StoredGoal;
      } catch { /* skip corrupt or partial file */ }
    }
  }

  save(entry: StoredGoal): void {
    const stamped: StoredGoal = { ...entry, updatedAt: new Date().toISOString() };
    if (!this.directory) {
      this.memory.set(stamped.snapshot.id, structuredClone(stamped));
      return;
    }
    const path = this.path(stamped.snapshot.id);
    const temporary = `${path}.${randomUUID()}.tmp`;
    writeFileSync(temporary, JSON.stringify(stamped), { flush: true });
    const delays = [5, 20, 50];
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(temporary, path);
        return;
      } catch (error) {
        if (attempt >= delays.length || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delays[attempt]);
      }
    }
  }
}
