/** Keep the shared wake classifier's direction fields alongside adapter-local player/self fields. */
export function chatIdentity(data: Record<string, unknown>, self: string | null) {
  const player = [data.uname, data.player, data.speaker].find((name): name is string => typeof name === 'string' && !!name.trim());
  const outgoing = data.outgoing === true || data.direction === 'outgoing' || data.self === true
    || !!(self && player?.toLowerCase() === self.toLowerCase());
  const uname = player ?? (outgoing ? self : null);
  return { player: uname, uname, self: outgoing, outgoing,
    ...(typeof data.channel === 'string' ? { channel: data.channel } : {}),
    ...(typeof data.direction === 'string' ? { direction: data.direction } : {}),
    ...(typeof data.address === 'string' ? { address: data.address } : {}),
    ...(typeof data.chatBody === 'string' ? { chatBody: data.chatBody } : {}) };
}
