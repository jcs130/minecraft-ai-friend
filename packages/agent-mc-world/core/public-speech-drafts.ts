// A public draft has one short-lived owner. This is not a channel cooldown:
// different sentences, private messages and later conversations stay independent.
type Draft = { via: 'suppressed' | 'svc' | 'voice'; at: number; until: number; requestId?: string };
const keyOf = (text: string) => text.normalize('NFKC').toLowerCase().trim()
  .replace(/\s+/gu, ' ').replace(/[，,。!?！？…~～、]+$/u, '').trim();

// Outgoing whispers have a different audience. A new public input can
// reset public cooldowns, but cannot authorize quoting a recent whisper.
// No account, world, or original message goes into a diagnostic or journal.
const privateWindowMs = 60_000;
const compact = (text: string) => text.slice(0, 2048).normalize('NFKC').toLowerCase()
  .replace(/§[0-9a-fk-orx]/gu, '').replace(/[^\p{L}\p{N}]+/gu, '');

function repeatsPrivateLine(a: string, b: string): boolean {
  const shorter = Math.min(a.length, b.length);
  if (shorter < 12) return false; // Greetings, brief warnings and acknowledgements.
  if (a.includes(b) || b.includes(a)) return true;
  if (shorter < 18 || shorter < 0.6 * Math.max(a.length, b.length)) return false;
  // Small edits, greetings and particles shouldn't disguise a repeated reply.
  // Use multiset overlap, not the number of times one common phrase is repeated.
  const triples = new Map<string, number>();
  for (let i = 2; i < a.length; ++i) {
    const s = a.slice(i-2, i+1);
    triples.set(s, (triples.get(s) ?? 0) + 1);
  }
  let shared = 0;
  for (let i = 2; i < b.length; ++i) {
    const s = b.slice(i-2, i+1);
    const n = triples.get(s) ?? 0;
    if (!n) continue;
    triples.set(s, n-1);
    ++shared;
  }
  return shared >= 12 && shared >= (shorter - 2) * 0.68;
}

export const PRIVATE_REPEAT_NOTE = '未发送。刚才已在私聊回复过相同内容，勿在公屏或附近复述。新问候可单独回应，无需补发。';

export class PublicSpeechDrafts {
  private readonly drafts = new Map<string, Draft>();
  private lastInput = -Infinity;
  #whispers: { at: number; key: string }[] = [];

  private pruneWhispers(now: number): void {
    if (this.#whispers.length) this.#whispers = this.#whispers.filter(w => w.at <= now && now - w.at < privateWindowMs);
  }

  // Only after actual dispatch. Rejections and mere suggestions never own speech.
  privateSent(text: string, now = Date.now()): void {
    this.pruneWhispers(now);
    const key = compact(text);
    if (key.length < 12) return;
    if (this.#whispers.length >= 16) this.#whispers.shift();
    this.#whispers.push({ at: now, key });
  }

  privateRepeat(text: string, now = Date.now()): boolean {
    this.pruneWhispers(now);
    if (!this.#whispers.length) return false;
    const key = compact(text);
    return this.#whispers.some(w => repeatsPrivateLine(w.key, key));
  }
  private repeat?: { key: string; at: number; restUntil?: number };

  reset(): void {
    this.drafts.clear();
    this.#whispers = [];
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
