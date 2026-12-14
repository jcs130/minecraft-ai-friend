/** Identity evidence is carried only on messages from the local validated bridge. */
export function dialogueMeta(event: Record<string, unknown>): Record<string, unknown> {
  const meta: Record<string, unknown> = {kind: event.kind, trusted: false};
  for (const key of [
    'source', 'eventId', 'speakerId', 'speakerKind', 'listenerId', 'world', 'worldId',
    'scope', 'deliveryScope', 'channel', 'medium', 'occurredAt', 'receivedAt',
    'utteranceId', 'asrSource', 'captureStartedAt', 'captureEndedAt',
  ]) {
    if (event[key] !== undefined) meta[key] = event[key];
  }
  if (event.kind === 'social_dialogue') meta.conversationId = event.eventId;
  return meta;
}
