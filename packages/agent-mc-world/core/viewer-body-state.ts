/** Generic, same-connection presentation supplied by an authoritative adapter.
 * Health, elapsed time and movement failure never imply incapacitation. */
export type ViewerBodyState = Readonly<{ pose: 'standing' | 'downed'; canAct: boolean; source: 'server' }>;
const states = new WeakMap<object, ViewerBodyState>();
// Visual evidence for other actors only. Never grant control or suspend this bot.
// Keep absent/culled UUIDs in the snapshot, but never emit an entity from it.
const peers = new WeakMap<object, ReadonlySet<string>>();
const downed: ViewerBodyState = Object.freeze({ pose: 'downed', canAct: false, source: 'server' });
export function setViewerPeersDowned(bot: object, uuids: readonly string[]): void {
  const next = new Set<string>();
  for (const uuid of uuids) {
    if (typeof uuid !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(uuid) ||
      uuid === '00000000-0000-0000-0000-000000000000') continue;
    next.add(uuid.toLowerCase());
  }
  if (next.size) peers.set(bot, next);
  else peers.delete(bot);
}
export function viewerPeerDowned(bot: object, uuid: unknown): boolean {
  const current = peers.get(bot);
  return !!current && typeof uuid === 'string' && current.has(uuid.toLowerCase());
}
export function viewerPeerBodyState(bot: object, uuid: unknown, previouslyDowned = false): ViewerBodyState | undefined {
  return viewerPeerDowned(bot, uuid) ? downed : previouslyDowned ? recovered : undefined;
}

const recovered: ViewerBodyState = Object.freeze({ pose: 'standing', canAct: true, source: 'server' });
export function setViewerBodyState(bot: object, inhibited: boolean, pose: 'downed' | null = null): void {
  states.set(bot, inhibited ? Object.freeze({ pose: pose ?? 'standing', canAct: false, source: 'server' }) : recovered);
}
export function viewerBodyState(bot: object): ViewerBodyState | undefined { return states.get(bot); }
