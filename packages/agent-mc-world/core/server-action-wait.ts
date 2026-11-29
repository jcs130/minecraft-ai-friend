/** Only a correlated server wait blocks resubmission. */
export class ServerActionWait {
  private recent: { key: string; at: number } | null = null;
  private waiting: { key: string; until: number; reason: string } | null = null;
  private recentQueries = new Map<string, number>();
  private queryFeedback = new Map<string, {
    count: number; lines: string[]; previousLines: string[]; stableCycles: number;
  }>();
  private dispatchIdentity: object | null = null;

  private key(at: readonly number[]): string {
    return `use:${at.join(',')}`;
  }

  private chatKey(command: string): string {
    return `chat:${command.trim().replace(/\s+/g, ' ').toLowerCase()}`;
  }

  isReadOnlyQuery(command: string): boolean {
    return /^\/\S+(?:\s+\S+)*\s+(?:status|help|board|list|info|rewards)(?:\s|$)/i.test(command.trim());
  }

  /** Only a writable transport's actual block-use packet starts the wait. */
  observeUses(
    protocol: { write(name: string, params?: Record<string, unknown>): unknown; serializer?: { writable: boolean } },
    observation: (at: readonly number[]) => string | undefined,
    onSent?: (at: readonly number[]) => void,
  ): () => void {
    const originalWrite = protocol.write;
    const guard = this;
    const observedWrite: typeof protocol.write = function (this: typeof protocol, name, params) {
      const location = params?.location as { x?: unknown; y?: unknown; z?: unknown } | undefined;
      const blockUse = name === 'block_place' && protocol.serializer?.writable !== false
        && Number.isInteger(params?.direction) && Number(params?.direction) >= 0 && Number(params?.direction) <= 5
        && location && [location.x, location.y, location.z].every(Number.isSafeInteger);
      const at = blockUse ? [Number(location.x), Number(location.y), Number(location.z)] : null;
      const before = at ? observation(at) : undefined;
      const result = originalWrite.call(this, name, params);
      if (at && before !== undefined) {
        guard.noteUse(at, Date.now(), before);
        onSent?.(at);
      }
      return result;
    };
    protocol.write = observedWrite;
    return () => { if (protocol.write === observedWrite) protocol.write = originalWrite; };
  }

  noteUse(at: readonly number[], now = Date.now(), observation?: string): void {
    const key = this.key(at);
    this.recent = { key, at: now };
  }

  /** Surround actual synchronous transport dispatch, not queue admission.
   * Arm first so a synchronous reply is correlated; a thrown send rolls back
   * only this attempt, never a newer nested dispatch. No timer/listener survives.
   */
  dispatchChat(command: string, send: () => void, now = Date.now()): void {
    if (!command.trim().startsWith('/')) { send(); return; }
    const identity = {};
    const before = { recent: this.recent, waiting: this.waiting,
      recentQueries: this.recentQueries, queryFeedback: this.queryFeedback,
      dispatchIdentity: this.dispatchIdentity };
    this.dispatchIdentity = identity;
    // Copy-on-write keeps earlier feedback intact if the transport rejects.
    // noteChat creates a new feedback record for the current command.
    this.recentQueries = new Map(this.recentQueries);
    this.queryFeedback = new Map(this.queryFeedback);
    this.noteChat(command, now);
    try { send(); }
    catch (error) {
      if (this.dispatchIdentity === identity) {
        this.recent = before.recent; this.waiting = before.waiting;
        this.recentQueries = before.recentQueries; this.queryFeedback = before.queryFeedback;
        this.dispatchIdentity = before.dispatchIdentity;
      }
      throw error;
    }
  }

  noteChat(command: string, now = Date.now()): void {
    if (!command.trim().startsWith('/')) return;
    const key = this.chatKey(command);
    this.recent = { key, at: now };
    if (this.isReadOnlyQuery(command)) {
      for (const [oldKey, at] of this.recentQueries) {
        if (now - at > 60 * 60_000) {
          this.recentQueries.delete(oldKey);
          this.queryFeedback.delete(oldKey);
        }
      }
      const previous = this.queryFeedback.get(key);
      this.recentQueries.set(key, now);
      this.queryFeedback.set(key, {
        count: 0, lines: [], previousLines: previous?.lines ?? [],
        stableCycles: previous?.stableCycles ?? 0,
      });
    } else {
      // A mutating command may change the very state the query describes.
      this.recentQueries.clear();
      this.queryFeedback.clear();
    }
  }

  /** Returns true only for an unchanged line of the same read-only query. */
  noteFeedback(text: string, now = Date.now()): boolean {
    const use = this.recent;
    if (!use || now - use.at > 3_000 || now < use.at) return false;
    const feedback = this.queryFeedback.get(use.key);
    let unchanged = false;
    if (feedback) {
      unchanged = feedback.previousLines[feedback.count] === text.slice(0, 240);
      feedback.count++;
      if (feedback.lines.length < 3) feedback.lines.push(text.slice(0, 240));
      if (feedback.previousLines.length > 0 && feedback.count === feedback.previousLines.length) {
        feedback.stableCycles = feedback.lines.every((line, i) => line === feedback.previousLines[i])
          ? feedback.stableCycles + 1 : 0;
      }
    }
    const match = /(?:还需|仍需|剩余|还剩|请等待|再等)\s*(\d{1,3})\s*(秒|分钟)/.exec(text);
    if (!match) return unchanged;
    const amount = Number(match[1]);
    if (amount <= 0) return unchanged;
    const duration = amount * (match[2] === '分钟' ? 60_000 : 1_000);
    this.waiting = { key: use.key, until: now + duration, reason: text };
    this.recent = null;
    return unchanged;
  }

  blockReason(at: readonly number[], now = Date.now(), observation?: string): string | null {
    return this.blockKey(this.key(at), now);
  }

  blockChat(command: string, now = Date.now()): string | null {
    if (!command.trim().startsWith('/')) return null;
    const key = this.chatKey(command);
    const wait = this.blockKey(key, now);
    if (wait) return wait;
    return null;
  }

  private blockKey(key: string, now: number): string | null {
    const wait = this.waiting;
    if (!wait) return null;
    if (now >= wait.until) {
      this.waiting = null;
      return null;
    }
    if (wait.key !== key) return null;
    return `服务端刚提示「${wait.reason}」；同一目标还需等 ${Math.ceil((wait.until - now) / 1_000)} 秒，先做其他事或等到时间再试`;
  }
}
