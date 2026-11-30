// Source: mc-visual-console/packages/modern-viewer/renderer-src/host/viewer-mining.mjs
/** Connected viewer cue projection from the same player's wire, with no game writes. */
const air = new Set(['air', 'cave_air', 'void_air']);
const remainingFluid = new Set(['water', 'lava']);
const isBlockName = name => typeof name === 'string' && /^[a-z0-9_]+$/.test(name);
const isBlockPosition = point => point && ['x', 'y', 'z'].every(key => Number.isSafeInteger(point[key]));
const blockKey = ({x, y, z}) => `${x},${y},${z}`;

export function createViewerMining({ blockAt, blockNameForState, showDig, showBreak, now = Date.now }) {
  const pending = new Map();
  const emitted = new Map();
  let active = null;

  const clearCrack = key => {
    if (active !== key) return;
    active = null;
    showDig(null);
  };

  const confirmRemoval = (position, stateId) => {
    if (!isBlockPosition(position) || !Number.isSafeInteger(stateId)) return;
    const key = blockKey(position);
    const attempt = pending.get(key);
    if (!attempt) return;
    if (attempt.expiresAt < now()) {
      pending.delete(key);
      return;
    }
    const nextName = blockNameForState(stateId);
    // Same-state corrections, optimistic local updates and unknown registry states
    // cannot establish a removal. A removed waterlogged block leaves water.
    if (!air.has(nextName) && !(attempt.waterlogged && remainingFluid.has(nextName))) return;
    pending.delete(key);
    clearCrack(key);
    if (attempt.nativeBreak) return;
    emitted.set(key, { name: attempt.blockName, at: now() });
    if (emitted.size > 16) emitted.delete(emitted.keys().next().value);
    showBreak({
      kind: 'world_event', effectId: 2001, data: attempt.stateId,
      position: attempt.position, blockName: attempt.blockName,
    });
  };

  return {
    outgoing(name, packet) {
      if (name !== 'block_dig' || !isBlockPosition(packet?.location)) return;
      const { x, y, z } = packet.location;
      const position = { x, y, z };
      const key = blockKey(position);
      if (packet.status === 0) {
        const block = blockAt(position);
        if (!isBlockName(block?.name) || !Number.isSafeInteger(block.stateId)
          || air.has(block.name) || remainingFluid.has(block.name)) return;
        if (active !== null && active !== key) pending.delete(active);
        emitted.delete(key);
        pending.set(key, {
          position, blockName: block.name, stateId: block.stateId,
          waterlogged: block.getProperties?.()?.waterlogged === true,
          expiresAt: Infinity, nativeBreak: false,
        });
        if (pending.size > 8) pending.delete(pending.keys().next().value);
        active = key;
        showDig(position, block);
      } else if (packet.status === 1 || packet.status === 2) {
        const attempt = pending.get(key);
        if (packet.status === 1) pending.delete(key);
        else if (attempt) attempt.expiresAt = now() + 2_000;
        clearCrack(key);
      }
    },
    blockChange(packet) {
      if (pending.size) confirmRemoval(packet?.location, packet?.type);
    },
    sectionChange(packet) {
      if (!pending.size || !isBlockPosition(packet?.chunkCoordinates) || !Array.isArray(packet.records)) return;
      const { x, y, z } = packet.chunkCoordinates;
      for (const record of packet.records) {
        if (!Number.isSafeInteger(record) || record < 0) continue;
        const position = {
          x: x * 16 + ((record >>> 8) & 15),
          y: y * 16 + (record & 15),
          z: z * 16 + ((record >>> 4) & 15),
        };
        confirmRemoval(position, record >>> 12);
      }
    },
    acceptWorldEvent(event) {
      if (event.effectId !== 2001 || !isBlockPosition(event.position)) return true;
      const key = blockKey(event.position);
      const attempt = pending.get(key);
      if (attempt?.blockName === event.blockName) attempt.nativeBreak = true;
      const prior = emitted.get(key);
      return !prior || prior.name !== event.blockName || now() - prior.at > 400;
    },
    reset() {
      pending.clear();
      emitted.clear();
      if (active !== null) showDig(null);
      active = null;
    },
  };
}
