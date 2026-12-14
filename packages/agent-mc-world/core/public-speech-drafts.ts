// A public draft has one short-lived owner. This is not a channel cooldown:
// different sentences, private messages and later conversations stay independent.
type Draft = { via: 'suppressed' | 'svc' | 'voice'; at: number; until: number; requestId?: string };
const keyOf = (text: string) => text.normalize('NFKC').toLowerCase().trim()
  .replace(/\s+/gu, ' ').replace(/[，,。!?！？…~～、]+$/u, '').trim();

export class PublicSpeechDrafts {
  private readonly drafts = new Map<string, Draft>();
  private lastInput = -Infinity;

  reset(): void {
    this.drafts.clear();
    this.lastInput = -Infinity;
  }

  // A delayed transcript from before the draft is not a fresh invitation.
  input(at: number): void {
    this.lastInput = Math.max(this.lastInput, at);
    for (const [key, draft] of this.drafts) if (draft.at <= at) this.drafts.delete(key);
  }

  currentReceipt(sentAt: string): boolean {
    return Date.parse(sentAt) > this.lastInput;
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
