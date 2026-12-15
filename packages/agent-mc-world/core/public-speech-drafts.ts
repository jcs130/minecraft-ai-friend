// A public draft has one short-lived owner. This is not a channel cooldown:
// different sentences, private messages and later conversations stay independent.
type Draft = { via: 'suppressed' | 'svc' | 'voice'; at: number; until: number; requestId?: string };
const keyOf = (text: string) => text.normalize('NFKC').toLowerCase().trim()
  .replace(/\s+/gu, ' ').replace(/[，,。!?！？…~～、]+$/u, '').trim();

export class PublicSpeechDrafts {
  private readonly drafts = new Map<string, Draft>();
  private lastInput = -Infinity;
  private repeat?: { key: string; at: number; restUntil?: number };

  reset(): void {
    this.drafts.clear();
    this.repeat = undefined;
    this.lastInput = -Infinity;
  }

  // A delayed transcript from before the draft is not a fresh invitation.
  input(at: number): void {
    this.lastInput = Math.max(this.lastInput, at);
    if (this.repeat && this.repeat.at <= at) this.repeat = undefined;
    for (const [key, draft] of this.drafts) if (draft.at <= at) this.drafts.delete(key);
  }

  currentReceipt(sentAt: string): boolean {
    return Date.parse(sentAt) > this.lastInput;
  }

  // A terminal receipt only ends a single turn. Repeated unsolicited retries
  // after unrelated wakeups may briefly retire the tool from discovery.
  // Never schedule a resend, extend a mute on each call or reject a new input.
  duplicateRestUntil(text: string, now: number, remainingMs: number): number | undefined {
    const key = keyOf(text);
    if (!key || remainingMs <= 0) return undefined;
    const prior = this.repeat;
    if (!prior || prior.key !== key || now < prior.at || (prior.restUntil === undefined
      ? now - prior.at >= 90_000 : prior.restUntil <= now)) {
      this.repeat = { key, at: now };
      return undefined;
    }
    // A heartbeat can repeat a draft once a minute. Cover its next tick,
    // without extending the break on every retry or silencing new input.
    prior.restUntil ??= now + Math.min(now - prior.at >= 30_000 ? 70_000 : 15_000, remainingMs);
    return prior.restUntil;
  }

  find(text: string, now = Date.now()): Draft | undefined {
    const draft = this.drafts.get(keyOf(text));
    return draft && draft.at <= now && now < draft.until ? draft : undefined;
  }

  private remember(text: string, draft: Draft): void {
    const key = keyOf(text);
    if (!key) return;
    this.drafts.delete(key);
    this.drafts.set(key, draft);
    if (this.drafts.size > 64) this.drafts.delete(this.drafts.keys().next().value!);
  }

  suppressed(text: string, now: number, remainingMs: number): void {
    if (!this.find(text, now)) this.remember(text, {
      via: 'suppressed', at: now, until: now + Math.min(remainingMs, 90_000),
    });
  }

  speech(text: string, via: 'svc' | 'voice', requestId?: string): Draft {
    const at = Date.now();
    const draft = { via, at, until: at + 30_000, requestId };
    this.remember(text, draft);
    return draft;
  }

  // Admission is asynchronous. A late completion must never restore a stale
  // reservation after a new turn, reconnect or world change.
  settle(text: string, draft: Draft, id: unknown): void {
    const key = keyOf(text);
    if (this.drafts.get(key) !== draft) return;
    if (typeof id === 'string' && id) draft.requestId = id;
    else this.drafts.delete(key);
  }

  failed(via: 'svc' | 'voice', id: string): void {
    for (const [key, draft] of this.drafts) {
      if (draft.via === via && draft.requestId === id) this.drafts.delete(key);
    }
  }
}
