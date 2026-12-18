/**
 * Embedded in each bounded script. A server may have multiple levels using
 * the same dimension type. Only legacy snapshots lacking level identity can
 * use their dimension as a fallback. Never downgrade after seeing a key.
 */
export const ROUTINE_WORLD_SCOPE = String.raw`
const dim = value => String(value).replace(/^minecraft:/, '');
let observedKey = false;
const levelOf = sample => {
  const snap = sample && sample.snapshot;
  if (!snap) return null;
  const level = snap.world && snap.world.key;
  if (typeof level === 'string' && level) {
    observedKey = true;
    return level;
  }
  return observedKey ? null : snap.dimension;
};
const inLevel = expected => {
  const level = levelOf(state);
  return typeof level === 'string' && level.length > 0 && dim(level) === dim(expected);
};
`;
