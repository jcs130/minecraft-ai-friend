/** Generic, same-connection presentation supplied by an authoritative adapter.
 * Health, elapsed time and movement failure never imply incapacitation. */
export type ViewerBodyState = Readonly<{ pose: 'standing' | 'downed'; canAct: boolean; source: 'server' }>;
const states = new WeakMap<object, ViewerBodyState>();
// Visual evidence for other actors only. Never grant control or suspend this bot.
// Keep absent/culled UUIDs in the snapshot, but never emit an entity from it.
const peers = new WeakMap<object, ReadonlyMap<string, number | undefined>>();
const listeners = new WeakMap<object, Set<() => void>>();
export function onViewerPeersChanged(bot: object, notify: () => void): () => void {
  let group = listeners.get(bot);
  if (!group) listeners.set(bot, group = new Set());
  group.add(notify);
  return () => { group.delete(notify); };
}
const downed: ViewerBodyState = Object.freeze({ pose: 'downed', canAct: false, source: 'server' });
export function setViewerPeersDowned(bot: object, uuids: readonly string[], entityIds?: ReadonlyMap<string, number>): void {
  const next = new Map<string, number | undefined>();
  for (const uuid of uuids) {
    if (typeof uuid !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(uuid) ||
      uuid === '00000000-0000-0000-0000-000000000000') continue;
    const key = uuid.toLowerCase();
    const id = entityIds?.get(key) ?? entityIds?.get(uuid);
    if (id !== undefined && (!Number.isSafeInteger(id) || id < 0)) continue;
    next.set(key, id);
  }
  const prior = peers.get(bot);
  if ((prior?.size ?? 0) === next.size && [...next].every(([uuid, id]) => prior?.has(uuid) && prior.get(uuid) === id)) return;
  if (next.size) peers.set(bot, next);
  else peers.delete(bot);
  // Display failures must never bubble back into authoritative game state.
  for (const notify of listeners.get(bot) ?? []) {
    try { notify(); } catch { /* Normal transport ticks retry any missed update. */ }
  }
}
export function viewerPeerDowned(bot: object, uuid: unknown, entityId?: number): boolean {
  const current = peers.get(bot);
  if (!current || typeof uuid !== 'string') return false;
  const key = uuid.toLowerCase();
  const pinned = current.get(key);
  return pinned === undefined ? current.has(key) : pinned === entityId;
}
export function viewerPeerBodyState(bot: object, uuid: unknown, previouslyDowned = false, entityId?: number): ViewerBodyState | undefined {
  return viewerPeerDowned(bot, uuid, entityId) ? downed : previouslyDowned ? recovered : undefined;
}

const recovered: ViewerBodyState = Object.freeze({ pose: 'standing', canAct: true, source: 'server' });
export function setViewerBodyState(bot: object, inhibited: boolean, pose: 'downed' | null = null): void {
  states.set(bot, inhibited ? Object.freeze({ pose: pose ?? 'standing', canAct: false, source: 'server' }) : recovered);
}
export function viewerBodyState(bot: object): ViewerBodyState | undefined { return states.get(bot); }
