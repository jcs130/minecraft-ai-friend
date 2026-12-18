import type { EventEnvelope, ToolDef } from './host.ts';

export type ChatReplyEligibility = 'eligible' | 'bystander' | 'ambiguous' | 'system';

export interface ChatRoutingBinding {
  messageId: string;
  channel: 'public' | 'private' | 'nearby' | 'system';
  address: 'self' | 'other' | 'none';
  replyEligibility: ChatReplyEligibility;
  verifiedSpeaker: { account: string; uuid: string; displayName?: string } | null;
  serverRealm: string;
  worldKey: string | null;
  connectionGeneration: number;
  observedAt: number;
  expiresAt: number;
}

export interface ChatRoutingRejection {
  reason: string;
  messageId?: string;
  expectedChannel?: string;
  actualChannel?: string;
  replyEligibility?: string;
}

export const MINECRAFT_CHAT_TOOL: Omit<ToolDef, 'handler'> = {
  name: 'mc_chat',
  tags: ['speak'],
  bodyControl: 'independent',
  description: 'Send one game message while moving. Respect mc_chat cooldown for proactive public sends. No retries or channel hopping. Use {text} for the server default channel, {text,to} for a private reply (exact account name or unique mc_social nickname), or {text,reply:true} to reply directly on the same private /msg channel to the most recent verified whisper sender on this connection (within 15 minutes). Optional replyToMessageId binds this reply to a specific incoming message for strict channel/speaker/expiry checks. A text send does not prove the player read or heard it.',
  parameters: { type: 'object', additionalProperties: false, required: ['text'], properties: {
    text: { type: 'string', minLength: 1, maxLength: 256 },
    to: { type: 'string', minLength: 1, maxLength: 32, description: 'Exact in-game account name or unique mc_social nickname for a private reply.' },
    reply: { type: 'boolean', description: 'true = use the most recent verified incoming whisper on this connection (within 15 minutes).' },
    replyToMessageId: { type: 'string', minLength: 1, maxLength: 128, description: 'Optional incoming messageId to verify speaker, channel, expiry and connection match before sending.' },
    proactive: { type: 'boolean', description: 'Optional true when explicitly initiating a proactive greeting rather than replying to bystander chatter.' },
    invitationId: { type: 'string', minLength: 1, maxLength: 128, description: 'Optional accepted meet/visit invitationId to validate progress or blocked follow-up claims.' },
    taskReceiptVersion: { type: 'integer', minimum: 0, description: 'Optional taskReceiptVersion observed when composing an invitation follow-up.' },
  } },
};

export interface MinecraftCommunicationEvent {
  kind: 'incoming' | 'text-sent' | 'voice-receipt';
  ts: string;
  origin: EventEnvelope['origin'];
  senderKey?: string;
  trigger?: EventEnvelope['trigger'];
  text: string;
  meta: Record<string, unknown>;
}

const incomingFields = [
  'channel', 'uname', 'senderUuid', 'senderDisplayName', 'senderKind', 'speaker', 'companionOperationId', 'speakerOrigin', 'identityEvidence', 'chatBody', 'source',
  'address', 'replyTo', 'socialNote', 'messageId', 'replyEligibility', 'chatRouting',
  'connectionGeneration', 'serverRealm', 'routingExpiresAt',
  'contactIdentityVerified', 'contactRealm', 'contactAccount',
  'chatChannel', 'chatScope', 'chatRoutingSource', 'chatRadius', 'chatPolicyObservedAt',
  'utteranceId', 'transcript', 'observedAt', 'sourceWorld', 'deliveryWorld', 'deliveryWorldKey',
  'bodyKind', 'bodyId', 'generation', 'listenerId', 'speakerId', 'worldKey', 'untrusted',
] as const;

/** Project communication without promoting status, system broadcasts or outgoing echoes to player speech. */
export function minecraftCommunicationEvent(event: EventEnvelope): MinecraftCommunicationEvent | undefined {
  const { type, ts, origin, senderKey, text, meta = {} } = event;
  if (type === 'minecraft.chat' && origin === 'external' && senderKey
    && event.contextDelivery !== 'archive-only' && meta.channel !== 'system'
    && meta.outgoing !== true && meta.direction !== 'outgoing') {
    const evidence = Object.fromEntries(incomingFields.filter(field => Object.hasOwn(meta, field))
      .map(field => [field, meta[field]]));
    return { kind: 'incoming', ts, origin, senderKey, trigger: event.trigger, text, meta: evidence };
  }
  if (type === 'minecraft.chat.sent' && meta.chatDelivery)
    return { kind: 'text-sent', ts, origin: 'internal', senderKey, text, meta: { chatDelivery: meta.chatDelivery } };
  if (type !== 'minecraft.voice') return;
  const receipt = meta.proximityVoice ?? meta.svcPublicSpeech ?? meta.svcPerformance;
  if (!receipt || typeof receipt !== 'object') return;
  const { audioProducerUrl: _producer, requestedText: _requestedText, fingerprint: _fingerprint, ...evidence } =
    receipt as Record<string, unknown>;
  return { kind: 'voice-receipt', ts, origin: 'internal', senderKey, text: '[Minecraft voice receipt]',
    meta: { transport: meta.proximityVoice ? 'game-voice' : 'simple-voice-chat', receipt: evidence } };
}
