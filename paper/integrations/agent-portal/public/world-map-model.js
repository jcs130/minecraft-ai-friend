export const dimensionIds = Object.freeze({ 'minecraft:overworld': 'overworld', 'minecraft:the_nether': 'nether', 'minecraft:the_end': 'end', 'minecraft:aincrad': 'aincrad', 'qiandengji:folkways_settlement': 'folkways' });
export const worldNames = Object.freeze({ overworld: '主世界', nether: '下界', end: '末地', aincrad: '艾恩葛朗特', folkways: '青穗里' });
export const folkwaysDimension = 'qiandengji:folkways_settlement';
export const folkwaysSites = Object.freeze([
  { name: '集结落点', x: 0, y: 64, z: 10 },
  { name: '生产仓', x: 0, y: 64, z: 4 },
  { name: '工作台', x: 7, y: 64, z: 2 },
  { name: '熔炉', x: 8, y: 64, z: 2 },
  { name: '农地', x: 6, y: 63, z: 7 },
  { name: '林地', x: -6, y: 64, z: 7 },
]);
export function folkwaysExtent(rows) {
  const residents = rows.filter(row => row.dimension === folkwaysDimension && row.kind === 'npc');
  const limit = Math.max(8, ...residents.map(row => Math.max(Math.abs(row.x), Math.abs(row.z))));
  return Math.min(512, Math.max(12, Math.ceil((limit + 3) / 8) * 8));
}
export function folkwaysPoint(row, extent = 12) {
  if (!Number.isFinite(row.x) || !Number.isFinite(row.z) || Math.abs(row.x) > extent || Math.abs(row.z) > extent) return null;
  return { x: (row.x + extent) / (2 * extent) * 100, z: (row.z + extent) / (2 * extent) * 100 };
}

export function positionText(row) { return `X ${Math.floor(row.x)} · Y ${Math.floor(row.y)} · Z ${Math.floor(row.z)}`; }
export function visiblePlayers(state, search = '', now = Date.now()) {
  const observed = Date.parse(state?.observedAt || '');
  if (state?.available !== true || !Number.isFinite(observed) || observed > now + 5000 || now - observed > 20000) return [];
  return [...(state.players || []),...(state.npcs || [])].filter(row => dimensionIds[row.dimension] && row.name.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}
export function covered(row, maps) {
  const world = maps?.find(map => map.dimension === row.dimension);
  return !!world && row.x >= world.bounds.minX && row.x <= world.bounds.maxX && row.z >= world.bounds.minZ && row.z <= world.bounds.maxZ;
}

export const addressKinds = Object.freeze({
  home: '住宅', building: '建筑', room: '房间', garden: '花圃', market: '集市',
  fishing: '钓点', 'dungeon-room': '地下城房间', landmark: '地标'
});

export function directoryIndex(directory) {
  const index = rows => new Map(rows.map(row => [row.id, row]));
  return { districts: index(directory.districts), streets: index(directory.streets), places: index(directory.places) };
}

export function placeStreetId(place, index) {
  return place.streetId ?? index.places.get(place.parentId)?.streetId;
}

export function placeAddress(place, index) {
  const street = index.streets.get(placeStreetId(place, index));
  return [index.districts.get(place.districtId)?.name, street?.name, place.number].filter(Boolean).join(' · ');
}

export function matchingPlaces(directory, { districtId = '', streetId = '', search = '' } = {}, index = directoryIndex(directory)) {
  const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return directory.places.filter(place => {
    if ((districtId && place.districtId !== districtId) || (streetId && placeStreetId(place, index) !== streetId)) return false;
    if (!terms.length) return true;
    const words = [
      place.id, place.name, addressKinds[place.kind], placeAddress(place, index), index.places.get(place.parentId)?.name,
      ...(place.residents || []).flatMap(row => [row.name, row.profession]), ...(place.activities || [])
    ].join(' ').toLowerCase();
    return terms.every(term => words.includes(term));
  });
}
