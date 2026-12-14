import { nearbySpeakerFromDecoration } from '../core/nearby-speaker.mjs';

/** Identity evidence for Mineflayer's text-pattern chat events. */
interface ChatMessage {
  translate?: string;
  with?: Array<string | { toString(): string }>;
  json?: { translate?: string; with?: Array<string | { toString(): string }> };
  unsigned?: { toString(): string };
  toString?(): string;
}

interface Player {
  username?: string;
  uuid?: string;
}

interface MessageSource {
  position: string;
  sender: string | null;
}

export interface ChatIdentityEvidence {
  chatTransport: string;
  identityEvidence: 'packet-sender' | 'player-list-format' | 'explicit-chat-event';
  senderUuid?: string;
}

const PLAYER_NAME_RE = /^[\p{L}\p{N}_.-]{1,16}$/u;

function stripFormatting(text: string): string {
  return text.replace(/§[0-9A-FK-ORX]/gi, '');
}

function isLegacyRankPrefix(prefix: string): boolean {
  return /^(?:\s*(?:\[[^\]<>:\r\n]{1,64}\]|[\p{S}][\p{L}\p{N}_-]{1,24}))*\s*$/u.test(prefix);
}

function isSelfWhisperMarker(label: string, self?: string): boolean {
  const clean = stripFormatting(label).trim().toLowerCase();
  if (!clean) return false;
  if (clean === '我' || clean === 'me' || clean === 'you') return true;
  if (self && clean === self.trim().toLowerCase()) return true;
  return false;
}

/** Match the protocol's incoming type, never a rendered player's quoted text.
 * prismarine-registry resolves translation keys to format strings before
 * prismarine-chat constructs the component on modern Java connections. */
function privateParts(message: ChatMessage, registry: unknown, direction: 'incoming' | 'outgoing'): { username: string; message: string } | null {
  const key = message.translate ?? message.json?.translate ?? '';
  const parts = message.with ?? message.json?.with;
  if (!parts) return null;
  let sender = 0, content = 1;
  if (key !== `commands.message.display.${direction}`) {
    const format = (registry as { chatFormattingByName?: Record<string, { formatString?: string; parameters?: string[] }> } | undefined)
      ?.chatFormattingByName?.[`minecraft:msg_command_${direction}`];
    if (!format || !key || format.formatString !== key || !Array.isArray(format.parameters)) return null;
    sender = format.parameters.indexOf(direction === 'incoming' ? 'sender' : 'target');
    if (sender < 0 && direction === 'outgoing') sender = format.parameters.indexOf('sender');
    content = format.parameters.indexOf('content');
    if (sender < 0 || content < 0 || sender === content) return null;
  }
  const username = parts[sender]?.toString() ?? '';
  const body = parts[content]?.toString();
  return PLAYER_NAME_RE.test(username) && body !== undefined ? { username, message: body } : null;
}

export const incomingPrivateParts = (message: ChatMessage, registry?: unknown) => privateParts(message, registry, 'incoming');
export const outgoingPrivateParts = (message: ChatMessage, registry?: unknown) => privateParts(message, registry, 'outgoing');

const NIL_UUID = '00000000-0000-0000-0000-000000000000';

/** A warning may pause the body only on a native system notice. Player chat,
 * whispers, overlays and events without provenance are observations, not control. */
export function isServerNotice(message: unknown, position: unknown, sender?: unknown): message is object {
  if (position !== 'system' || !message || typeof message !== 'object'
    || (sender != null && sender !== NIL_UUID)) return false;
  const component = message as ChatMessage;
  if (component.unsigned) return false;
  const key = component.translate ?? component.json?.translate ?? '';
  return !key.startsWith('chat.type.') && !key.startsWith('commands.message.display.');
}

/** Optional, opaque root component identifier. Presence alone attests
 * neither a speaker nor message provenance. Ignore quoted child fields. */
export function serverRelayMetadata(component: object): [] | [string] {
  const root = component as { json?: { insertion?: unknown }; insertion?: unknown };
  const value = root.json ? root.json.insertion : root.insertion;
  return typeof value === 'string' && /^[\w.:/-]{1,160}$/.test(value) ? [value] : [];
}

export class MinecraftChatProvenance {
  private readonly sources = new WeakMap<object, MessageSource>();

  observe(message: unknown, position: string, sender?: string | null): void {
    if (message && typeof message === 'object')
      this.sources.set(message, { position, sender: sender && sender !== NIL_UUID ? sender : null });
  }

  /** Modern raw chat types may contain only content. The packet UUID, rather
   * than a formatted display name, supplies the speaker. Unsigned decoration
   * is server presentation evidence, never identity or private authority. */
  publicChat(message: ChatMessage, players: Record<string, Player> = {}, registry?: unknown) {
    const source = this.sources.get(message);
    if (source?.position !== 'chat' || !source.sender
      || incomingPrivateParts(message, registry) || outgoingPrivateParts(message, registry)) return null;
    const listed = Object.entries(players).find(([, player]) => player.uuid === source.sender);
    const username = listed && (listed[1].username ?? listed[0]);
    if (!username || !PLAYER_NAME_RE.test(username)) return null;
    const key = message.translate ?? message.json?.translate;
    const parts = message.with ?? message.json?.with;
    const formats = Object.values((registry as { chatFormattingByName?: Record<string,
      { formatString?: string; parameters?: string[] }> } | undefined)?.chatFormattingByName ?? {})
      .filter(format => format.formatString === key && Array.isArray(format.parameters));
    const indexes = new Set(formats.map(format => format.parameters!.indexOf('content')));
    const contentIndex = key === 'chat.type.text' ? 1
      : indexes.size === 1 && !indexes.has(-1) ? [...indexes][0] : undefined;
    const body = contentIndex === undefined ? message.toString?.() : parts?.[contentIndex]?.toString();
    if (!body?.trim()) return null;
    const serverRenderedText = message.unsigned?.toString().slice(0, 32_768);
    const speakerOrigin = nearbySpeakerFromDecoration(message.unsigned, source.sender);
    return { username, message: body,
      identity: { chatTransport: source.position, identityEvidence: 'packet-sender' as const, senderUuid: source.sender },
      ...(speakerOrigin ? { speakerOrigin } : {}),
      ...(serverRenderedText ? { serverRenderedText } : {}) };
  }

  /** Never promote public quotes to whispers; a packet UUID mismatch wins
   * over a claimed name. Rank/tag text is not identity evidence. */
  incomingWhisper(message: ChatMessage, players: Record<string, Player> = {}, registry?: unknown, self?: string) {
    const source = this.sources.get(message);
    const key = message.translate ?? message.json?.translate ?? '';
    const incoming = incomingPrivateParts(message, registry);
    if (!source || (source.position !== 'chat' && source.position !== 'system')
      || key === 'commands.message.display.outgoing' || outgoingPrivateParts(message, registry)) return null;
    // Translation arguments carry the sender/body independently of the client's
    // language. Parsing only the English rendered sentence lost private identity
    // on localized 1.21.1 messages delivered through system_chat.
    if (incoming) {
      const identity = this.identify(incoming.username, message, players);
      if (!identity) return null;
      const canonicalPlayer = Object.entries(players).find(([k, value]) =>
        (value.username ?? k).toLowerCase() === incoming.username.toLowerCase());
      return { username: canonicalPlayer?.[1].username ?? canonicalPlayer?.[0] ?? incoming.username, message: incoming.message, identity };
    }
    // Legacy plugin wrappers are server envelopes. A player chat packet may
    // have the same text with or without unsigned decoration.
    const native = key === 'commands.message.display.incoming';
    if (message.unsigned || (!native && (source.position !== 'system' || source.sender))) return null;
    const text = stripFormatting(message.toString?.() ?? '');
    if (/^\s*</.test(text)) return null;
    let rawSender: string | undefined;
    let rawBody: string | undefined;
    const enMatch = /(?<!\w)(\w{1,16}) whispers to you: ?([^\r\n]*)$/i.exec(text)
      ?? /(?<![\p{L}\p{N}_])([\p{L}\p{N}_.-]{1,16}) whispers to you: ?([^\r\n]*)$/iu.exec(text);
    if (enMatch && isLegacyRankPrefix(text.slice(0, enMatch.index))) {
      rawSender = enMatch[1];
      rawBody = enMatch[2];
    }
    if (rawSender === undefined) {
      const zhMatch = /(?<!\w)(\w{1,16})\s*悄悄地对你说[:：]\s*([^\r\n]*)$/u.exec(text)
        ?? /(?<![\p{L}\p{N}_])([\p{L}\p{N}_.-]{1,16})\s*悄悄地对你说[:：]\s*([^\r\n]*)$/u.exec(text);
      if (zhMatch && isLegacyRankPrefix(text.slice(0, zhMatch.index))) {
        rawSender = zhMatch[1];
        rawBody = zhMatch[2];
      }
    }
    if (rawSender === undefined) {
      const bracketMatch = /^(?:\s*\[[^\]<>:\r\n]+\]\s*)*\[(?:[^\]]*?\s)?([\p{L}\p{N}_.-]{1,16})\s*(?:->|→)\s*([^\]]+?)\]\s*([^\r\n]*)$/u.exec(text);
      if (bracketMatch && isSelfWhisperMarker(bracketMatch[2]!, self)) {
        rawSender = bracketMatch[1];
        rawBody = bracketMatch[3];
      }
    }
    if (rawSender === undefined || rawBody === undefined) return null;
    const identity = this.identify(rawSender, message, players);
    if (!identity) return null;
    const player = Object.entries(players).find(([keyName, value]) =>
      (value.username ?? keyName).toLowerCase() === rawSender!.toLowerCase());
    return { username: player?.[1].username ?? player?.[0] ?? rawSender, message: rawBody, identity };
  }

  outgoingWhisper(message: ChatMessage, players: Record<string, Player>, self: string, selfUuid?: string, registry?: unknown) {
    const source = this.sources.get(message);
    if (!source || (source.position !== 'chat' && source.position !== 'system')) return null;
    const canonical = outgoingPrivateParts(message, registry);
    if (!canonical && (source.position !== 'system' || source.sender || message.unsigned
      || incomingPrivateParts(message, registry))) return null;
    const text = stripFormatting(message.toString?.() ?? '');
    let rawRecipient: string | undefined;
    let rawBody: string | undefined;
    if (!canonical) {
      const enMatch = /(?<!\w)You whisper to (\w{1,16}): ?([^\r\n]*)$/i.exec(text)
        ?? /(?<![\p{L}\p{N}_])You whisper to ([\p{L}\p{N}_.-]{1,16}): ?([^\r\n]*)$/iu.exec(text);
      if (enMatch && isLegacyRankPrefix(text.slice(0, enMatch.index))) {
        rawRecipient = enMatch[1];
        rawBody = enMatch[2];
      }
      if (rawRecipient === undefined) {
        const zhMatch = /你悄悄地对\s*(\w{1,16})\s*说[:：]\s*([^\r\n]*)$/u.exec(text)
          ?? /(?<![\p{L}\p{N}_])你悄悄地对\s*([\p{L}\p{N}_.-]{1,16})\s*说[:：]\s*([^\r\n]*)$/u.exec(text);
        if (zhMatch && isLegacyRankPrefix(text.slice(0, zhMatch.index))) {
          rawRecipient = zhMatch[1];
          rawBody = zhMatch[2];
        }
      }
      if (rawRecipient === undefined) {
        const bracketMatch = /^(?:\s*\[[^\]<>:\r\n]+\]\s*)*\[([^\]]+?)\s*(?:->|→)\s*([\p{L}\p{N}_.-]{1,16})\]\s*([^\r\n]*)$/u.exec(text);
        if (bracketMatch && isSelfWhisperMarker(bracketMatch[1]!, self)) {
          rawRecipient = bracketMatch[2];
          rawBody = bracketMatch[3];
        }
      }
      if (rawRecipient === undefined || rawBody === undefined) return null;
    }
    const recipient = canonical?.username ?? rawRecipient!;
    const known = Object.entries(players).find(([key, p]) => (p.username ?? key).toLowerCase() === recipient.toLowerCase());
    const ownUuid = selfUuid ?? Object.entries(players).find(([key,p]) => (p.username ?? key).toLowerCase() === self.toLowerCase())?.[1].uuid;
    if ((!canonical && !known) || (source.sender && source.sender !== ownUuid)) return null;
    return { username: self, recipient: known?.[1].username ?? known?.[0] ?? recipient,
      message: canonical?.message ?? rawBody!, identity: { chatTransport: source.position,
        identityEvidence: source.sender && source.sender === ownUuid ? 'packet-sender' : 'player-list-format',
        ...(source.sender && source.sender === ownUuid ? { senderUuid: source.sender } : {}) } };
  }

  identify(username: string, message: unknown, players: Record<string, Player> = {}): ChatIdentityEvidence | null {
    if ((message as ChatMessage | undefined)?.translate === 'commands.message.display.outgoing') return null;
    const source = message && typeof message === 'object' ? this.sources.get(message) : undefined;
    // Custom plugins may emit chat directly, without a preceding message packet.
    if (!source) return { chatTransport: 'unknown', identityEvidence: 'explicit-chat-event' };
    if (source.position === 'game_info') return null;
    const listed = Object.entries(players);
    if (source.sender) {
      const sender = listed.find(([, player]) => player.uuid === source.sender);
      if (!sender || (sender[1].username ?? sender[0]).toLowerCase() !== username.toLowerCase()) return null;
      return { chatTransport: source.position, identityEvidence: 'packet-sender', senderUuid: source.sender };
    }
    const player = listed.find(([key, value]) => (value.username ?? key).toLowerCase() === username.toLowerCase());
    return player ? { chatTransport: source.position, identityEvidence: 'player-list-format',
      // Preserve the actual online-list identity for downstream companion routing.
      // This is still format/list evidence, never upgraded to a signed packet.
      ...(player[1].uuid ? { senderUuid: player[1].uuid } : {}) } : null;
  }
}
