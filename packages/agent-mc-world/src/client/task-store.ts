import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MinecraftTaskSnapshot } from './task-worker.ts';
import type { MinecraftTaskStep, MinecraftTaskVerificationInput } from './task-agent.ts';

export interface StoredGoal {
  goal: string;
  context?: string;
  doneCriteria?: string;
  snapshot: MinecraftTaskSnapshot;
  before?: MinecraftTaskVerificationInput['before'];
  steps: MinecraftTaskStep[];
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
      if (name.endsWith('.json')) yield JSON.parse(readFileSync(join(this.directory, name), 'utf8')) as StoredGoal;
    }
  }

  save(entry: StoredGoal): void {
    if (!this.directory) {
      this.memory.set(entry.snapshot.id, entry);
      return;
    }
    const path = this.path(entry.snapshot.id);
    const temporary = `${path}.${randomUUID()}.tmp`;
    writeFileSync(temporary, JSON.stringify(entry), { flush: true });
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
