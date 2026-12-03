import { PROTOCOL } from '../contracts/protocol.ts';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, createReadStream, readdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import type { ArchiveQuery, BlobInput, BlobRef, EventEnvelope, EventStoreReader, WorldHost } from './contracts.ts';

/** A cursor belongs to exactly one run. Recovery is an explicit read, never a hidden reset. */
export class EventCursorError extends Error {
  readonly recovery: { after: 0; run: string; waitMs: 0 };
  constructor(readonly code: 'EVENT_RUN_REQUIRED' | 'EVENT_RUN_CHANGED' | 'EVENT_CURSOR_AHEAD',
    readonly currentRun: string, readonly after: number, readonly suppliedRun: string | undefined,
    readonly latestCursor: number) {
    super(code === 'EVENT_RUN_REQUIRED'
      ? 'Reading after >0 requires the run returned with that cursor. Include that exact run, or use the explicit recovery read after:0.'
      : code === 'EVENT_RUN_CHANGED' ? 'Event run changed; read after:0 to obtain the new run and cursor.'
      : 'Event cursor is ahead of this runtime; use the explicit recovery read after:0.');
    this.name = 'EventCursorError';
    this.recovery = { after: 0, run: currentRun, waitMs: 0 };
  }
}

/** An adapter-owned execution journal. Agent memory and interpretation remain with the caller. */
export class AgentJournal {
  readonly run = randomUUID();
  private cursor = 0;
  private readonly events: EventEnvelope[] = [];
  private readonly recentIdentities = new Map<string, EventEnvelope>();
  private readonly waiters = new Set<() => void>();
  private pending = new Set<number>();
  private readonly deferred = new Map<string, { event: Parameters<WorldHost['pushDeferred']>[0]; options?: Parameters<WorldHost['pushDeferred']>[1] }>();
  private readonly blobDirectory: string;
  private readonly eventFile: string;

  constructor(readonly dataDir: string, private readonly maxRecentEvents = 1024, private readonly source = 'minecraft',
    readonly scope?: string) {
    this.blobDirectory = join(dataDir, 'artifacts');
    mkdirSync(this.blobDirectory, { recursive: true });
    this.eventFile = join(dataDir, `events-${this.run}.jsonl`);
    if (scope) writeFileSync(this.scopeFile(this.run), scope, { flag: 'wx' });
  }

  saveBlobs(inputs: readonly BlobInput[] = []): BlobRef[] {
    return inputs.map(input => {
      if ('handle' in input) {
        const got = this.blob(input.handle);
        if (!got) throw new Error(`Artifact unavailable: ${input.handle}`);
        return { handle: input.handle, mime: got.mime, fallbackText: input.fallbackText };
      }
      const digest = createHash('sha256').update(input.mime).update('\0').update(input.bytes).digest('hex');
      const handle = `log:${digest}`;
      const path = join(this.blobDirectory, digest);
      if (!existsSync(path)) {
        writeFileSync(path, input.bytes);
        writeFileSync(`${path}.json`, JSON.stringify({ mime: input.mime }));
      }
      return { handle, mime: input.mime, name: input.name, fallbackText: input.fallbackText };
    });
  }

  blob(handle: string): { bytes: Uint8Array; mime: string } | null {
    const match = /^log:([a-f0-9]{64})$/.exec(handle);
    if (!match) return null;
    const path = join(this.blobDirectory, match[1]);
    if (!existsSync(path) || !existsSync(`${path}.json`)) return null;
    return { bytes: readFileSync(path), mime: JSON.parse(readFileSync(`${path}.json`, 'utf8')).mime };
  }

  async pushEvent(input: Parameters<WorldHost['pushEvent']>[0], options?: Parameters<WorldHost['pushEvent']>[1]): Promise<EventEnvelope> {
    return this.appendEvent(input, options).event;
  }

  appendEvent(input: Parameters<WorldHost['pushEvent']>[0], options?: Parameters<WorldHost['pushEvent']>[1]) {
    const { blobs, id: producerId, nativeId = producerId, ...plain } = input;
    const cursor = this.cursor + 1;
    const id = nativeId ? createHash('sha256').update(JSON.stringify([this.scope ?? this.run, input.source, input.type, nativeId])).digest('hex')
      : `${this.run}:${cursor}`;
    const contextDelivery = options?.deliver === false ? 'archive-only' : 'deliver';
    const identity = `${contextDelivery}:${id}`;
    const prior = this.recentIdentities.get(identity);
    if (prior) return { event: structuredClone(prior), appended: false };
    const event: EventEnvelope = { ...plain, protocol: PROTOCOL, cursor, run: this.run, id, nativeId, scope: this.scope,
      origin: input.origin ?? 'external', contextDelivery,
      ...(options?.trigger ? { trigger: options.trigger } : {}),
      ...(blobs?.length ? { blobs: this.saveBlobs(blobs) } : {}) };
    appendFileSync(this.eventFile, JSON.stringify(event) + '\n');
    this.cursor = cursor;
    this.events.push(event);
    if (nativeId) this.recentIdentities.set(identity, event);
    if (event.contextDelivery === 'deliver') this.pending.add(event.cursor);
    while (this.events.length > this.maxRecentEvents) {
      const removed = this.events.shift()!;
      this.pending.delete(removed.cursor);
      if (removed.nativeId) this.recentIdentities.delete(`${removed.contextDelivery}:${removed.id}`);
    }
    for (const wake of this.waiters) wake();
    return { event: structuredClone(event), appended: true };
  }

  pushDeferred(event: Parameters<WorldHost['pushDeferred']>[0], options?: Parameters<WorldHost['pushDeferred']>[1]): void {
    this.deferred.set(`${event.type}\0${event.senderKey ?? ''}`, { event, options });
    for (const wake of this.waiters) wake();
  }

  clearDeferred(): void { this.deferred.clear(); }

  async waitAfter(after: number, waitMs: number, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (this.cursor > after || this.deferred.size || waitMs <= 0) return;
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        this.waiters.delete(wake);
        signal.removeEventListener('abort', abort);
      };
      const wake = () => { cleanup(); resolve(); };
      const abort = () => { cleanup(); reject(signal.reason); };
      const timer = setTimeout(wake, waitMs);
      this.waiters.add(wake);
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  async renderDeferred(signal?: AbortSignal): Promise<void> {
    const batch = [...this.deferred.values()];
    this.deferred.clear();
    await Promise.all(batch.map(async ({ event, options }) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const controller=new AbortController(), combined=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
      let onAbort=()=>{};
      try {
        const rendered = await Promise.race([Promise.resolve().then(() => {if(combined.aborted)return null;return event.render(combined);}),
          new Promise<null>(resolve => {onAbort=()=>resolve(null);combined.addEventListener('abort',onAbort,{once:true});
            if(combined.aborted)onAbort();timer=setTimeout(()=>controller.abort(),3000);})]);
        if (rendered === null || signal?.aborted) return;
        const { render: _render, ...plain } = event;
        await this.pushEvent({ ...plain, source: this.source, ts: new Date().toISOString(),
          ...(typeof rendered === 'string' ? { text: rendered } : rendered) }, options);
      } catch { /* A deferred sample can expire before it is rendered. */ }
      finally { clearTimeout(timer);combined.removeEventListener('abort',onAbort); }
    }));
  }

  drainPendingEvents(filter: (event: EventEnvelope) => boolean): Promise<EventEnvelope[]> {
    const selected = this.events.filter(event => this.pending.has(event.cursor) && filter(event));
    for (const event of selected) this.pending.delete(event.cursor);
    return Promise.resolve(structuredClone(selected));
  }

  read(after: number, limit: number, run?: string, includeArchived = false) {
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isInteger(limit) || limit < 1 || limit > 256)
      throw new Error('Invalid event page');
    if ((run !== undefined || after > 0) && run !== this.run)
      throw new EventCursorError(run === undefined ? 'EVENT_RUN_REQUIRED' : 'EVENT_RUN_CHANGED', this.run, after, run, this.cursor);
    if (after > this.cursor) throw new EventCursorError('EVENT_CURSOR_AHEAD', this.run, after, run, this.cursor);
    const oldestCursor = this.events[0]?.cursor ?? this.cursor + 1;
    const selected = this.events.filter(event => event.cursor > after);
    const scanned = selected.slice(0, limit);
    return { protocol: PROTOCOL, run: this.run, oldestCursor, latestCursor: this.cursor,
      nextCursor: scanned.at(-1)?.cursor ?? after, gap: after < oldestCursor - 1,
      hasMore: selected.length > scanned.length,
      events: structuredClone(scanned.filter(event => includeArchived || event.contextDelivery !== 'archive-only')) };
  }

  archiveRuns(): string[] {
    return readdirSync(this.dataDir).flatMap(file => /^events-([a-f0-9-]{36})\.jsonl$/.exec(file)?.slice(1) ?? [])
      .filter(run => this.ownsRun(run));
  }

  private scopeFile(run: string): string { return join(this.dataDir, `events-${run}.scope`); }

  private ownsRun(run: string): boolean {
    if (run === this.run) return true;
    const file = this.scopeFile(run);
    return existsSync(file) ? readFileSync(file, 'utf8') === this.scope : this.scope === undefined;
  }

  /** Read persisted receipts after the recent ring or the owning body run has been replaced. */
  async replay(run: string, after: number, limit: number, includeArchived: boolean, signal?: AbortSignal) {
    if (!this.scope || !/^[a-f0-9-]{36}$/.test(run) || !this.ownsRun(run)) return null;
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isInteger(limit) || limit < 1 || limit > 256)
      throw new Error('Invalid event page');
    const liveCursor = run === this.run ? this.cursor : null;
    const events: EventEnvelope[] = [];
    const file = join(this.dataDir, `events-${run}.jsonl`);
    let oldestCursor: number | undefined;
    let latestCursor = 0, nextCursor = after, scanned = 0, gap = false;
    if (existsSync(file)) {
      const input = createReadStream(file, { encoding: 'utf8', signal });
      const lines = createInterface({ input, crlfDelay: Infinity });
      try {
        for await (const line of lines) {
          signal?.throwIfAborted();
          if (!line.trim()) continue;
          let event: EventEnvelope;
          try { event = JSON.parse(line); }
          catch { gap = true; continue; } // A crash can leave an incomplete final append.
          if (event.run !== run || event.scope !== this.scope || !Number.isSafeInteger(event.cursor)
            || event.cursor <= latestCursor) throw new Error('Invalid scoped event archive');
          if (liveCursor !== null && event.cursor > liveCursor) break;
          if (event.cursor !== latestCursor + 1) gap = true;
          oldestCursor ??= event.cursor;
          latestCursor = event.cursor;
          if (event.cursor <= after || scanned === limit) continue;
          ++scanned;
          nextCursor = event.cursor;
          if (includeArchived || event.contextDelivery !== 'archive-only') events.push(event);
          if (liveCursor !== null && scanned === limit) break;
        }
      } finally { lines.close(); input.destroy(); }
    }
    if (liveCursor !== null && after < liveCursor && !scanned) return null;
    latestCursor = liveCursor ?? latestCursor;
    if (after > latestCursor) throw new EventCursorError('EVENT_CURSOR_AHEAD', this.run, after, run, this.cursor);
    const hasMore = nextCursor < latestCursor;
    return { protocol: PROTOCOL, run, oldestCursor: oldestCursor ?? latestCursor + 1, latestCursor, nextCursor, gap, hasMore, events,
      historical: liveCursor === null, ...(!hasMore && liveCursor === null ? { resume: { run: this.run, after: 0 as const } } : {}) };
  }

  /** Includes original delivered and archive-only bodies, including events evicted from the recent ring. */
  async archive(query: ArchiveQuery = {}) {
    const run = query.run ?? this.run, after = query.after ?? 0, limit = query.limit ?? 64;
    if (!/^[a-f0-9-]{36}$/.test(run) || !Number.isSafeInteger(after) || after < 0 || !Number.isInteger(limit) || limit < 1 || limit > 256)
      throw new Error('Invalid archive query');
    const file = join(this.dataDir, `events-${run}.jsonl`);
    if (!this.ownsRun(run) || !existsSync(file)) return { protocol: PROTOCOL, run, events: [], nextCursor: after, hasMore: false };
    const input = createReadStream(file, { encoding: 'utf8' });
    const lines = createInterface({ input, crlfDelay: Infinity });
    const events: EventEnvelope[] = [];
    let nextCursor = after, hasMore = false;
    try {
      for await (const line of lines) {
        if (!line.trim()) continue;
        const event: EventEnvelope = JSON.parse(line);
        if (event.cursor <= after) continue;
        if (events.length === limit) { hasMore = true; break; }
        nextCursor = event.cursor;
        if (query.type && query.type !== event.type || query.keyword && !event.text.includes(query.keyword)) continue;
        events.push(event);
      }
    } finally { lines.close(); input.destroy(); }
    return { protocol: PROTOCOL, run, events, nextCursor, hasMore };
  }

  readonly store: EventStoreReader = {
    get: cursor => structuredClone(this.events.find(event => event.cursor === cursor)),
    latestCursor: () => this.cursor,
    range: query => {
      const selected = this.events.filter(event => (query.fromCursor === undefined || event.cursor >= query.fromCursor)
        && (query.toCursor === undefined || event.cursor <= query.toCursor)
        && (!query.fromTs || event.ts >= query.fromTs) && (!query.toTs || event.ts <= query.toTs)
        && (!query.senderKey || event.senderKey === query.senderKey) && (!query.source || event.source === query.source)
        && (!query.origin || event.origin === query.origin));
      return structuredClone(query.limit === undefined ? selected : selected.slice(-query.limit));
    },
    around: (cursor, before, after) => structuredClone(this.events.filter(event => event.cursor >= cursor - before && event.cursor <= cursor + after)),
    grep: query => this.store.range(query).filter(event => event.text.toLowerCase().includes(query.keyword.toLowerCase()))
      .slice(-(query.limit ?? this.maxRecentEvents)).map(event => ({ hitCursor: event.cursor,
        events: this.store.around(event.cursor, query.context, query.context) })),
  };
}
