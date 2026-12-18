import type { ChatRoutingBinding } from '../src/contracts/communication.ts';

// No dialogue transcripts here. Only packet-verified participants and the
// last client send are relevant to deciding who can take another turn.
type Speaker = { uuid: string; name: string; at: number };
const windowMs = 120_000;

/** Reply credit is narrower than the public channel. Unaddressed chatter
 * never triggers a wake, cancels a pending task or unlocks a private DM. */
export class PublicChatTurns {
  private latest?: Speaker;
  private answered?: Speaker;
  private mixedUntil = 0;

  reset(): void {
    this.latest = this.answered = undefined;
    this.mixedUntil = 0;
  }

  receive(binding: ChatRoutingBinding): void {
    if (binding.channel !== 'public') return;
    const { verifiedSpeaker: speaker, observedAt: at } = binding;
    if (!speaker || binding.address === 'other' || binding.replyEligibility === 'bystander'
      || binding.replyEligibility === 'system') {
      this.reset();
      this.mixedUntil = at + windowMs;
      return;
    }
    if (this.latest && this.latest.uuid !== speaker.uuid && at - this.latest.at < windowMs) {
      this.mixedUntil = at + windowMs;
      this.answered = undefined;
    }
    this.latest = { uuid: speaker.uuid, name: speaker.account, at };
  }

  /** Attribute only a timely reply in an unambiguous one-peer exchange.
   * A new announcement cannot create a dialogue by itself. */
  sent(at: number, proactive: boolean, addressedElsewhere: (name: string) => boolean): void {
    const peer = this.latest;
    this.answered = !proactive && peer && at >= this.mixedUntil && at >= peer.at
      && at - peer.at <= windowMs && !addressedElsewhere(peer.name)
      ? { ...peer, at } : undefined;
  }

  continuation(now: number): string | undefined {
    const peer = this.latest, sent = this.answered;
    if (!peer || !sent || sent.uuid !== peer.uuid || peer.at <= sent.at || now < this.mixedUntil
      || now < peer.at || now - sent.at > windowMs) return;
    return peer.name;
  }
}

function compact(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'').slice(0,256);
}

// A shorter retry often drops an introductory clause or moves a question
// to the end. Count shared adjacent pairs once, relative to the shorter
// draft. Keep changed coordinates/counts and genuinely short turns distinct.
export function sameDraft(a: string, b: string): boolean {
  const first = compact(a), second = compact(b);
  if (!first || !second) return false;
  if (first === second) return true;
  if (String(first.match(/\d+/g)) !== String(second.match(/\d+/g))) return false;
  const [short, long] = first.length < second.length ? [first,second] : [second,first];
  if (short.length < 6) return false;
  if (long.includes(short)) return true;
  const pairs = new Map<string, number>();
  for (let i=1; i<long.length; ++i) {
    const pair = long.slice(i-1,i+1);
    pairs.set(pair,(pairs.get(pair) ?? 0) + 1);
  }
  let common = 0;
  for (let i=1; i<short.length; ++i) {
    const pair = short.slice(i-1,i+1), count = pairs.get(pair) ?? 0;
    if (count) { ++common; pairs.set(pair,count-1); }
  }
  return common >= 6 && common >= (short.length-1)*(common >= 10 ? 0.45 : 0.55);
}

/** A denied public draft must not be laundered through an opt-in flag.
 * Never retain a private body as a public draft. No retries extend the TTL. */
export class RejectedChatDrafts {
  constructor(private readonly ttlMs = windowMs) {}
  private entries: Array<{ text: string; to?: string; at: number }> = [];
  clear(): void { this.entries = []; }
  matches(text: string, to: string | undefined, now: number): boolean {
    this.entries = this.entries.filter(e => now >= e.at && now-e.at < this.ttlMs);
    return this.entries.some(e => (!e.to || e.to === to?.toLowerCase()) && sameDraft(text,e.text));
  }
  reject(text: string, to: string | undefined, now: number): void {
    if (!text || this.matches(text,to,now)) return;
    this.entries.push({text: text.slice(0,256), to: to?.toLowerCase(), at: now});
    if (this.entries.length > 16) this.entries.shift();
  }
}
