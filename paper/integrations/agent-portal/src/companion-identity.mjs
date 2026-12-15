// A single body identity across current and released transports. Never choose a
// preferred field on conflict, including a present-but-empty second identity.
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export function companionIdOf(row, legacy = 'maidId') {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  let id;
  for (const key of ['companionId', legacy]) {
    if (!Object.hasOwn(row, key)) continue;
    const value = row[key];
    if (typeof value !== 'string' || !uuid.test(value) || (id !== undefined && value !== id)) return null;
    id = value;
  }
  return id ?? null;
}
