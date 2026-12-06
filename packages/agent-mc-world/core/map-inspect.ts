import type { Bot } from 'mineflayer';
import { readWorldIdentity, worldDimensionOf } from './world-scope.ts';
import { inventoryReadConfirmed } from './inventory-window-sync.ts';
import { readMapId } from './item-facts.ts';
import { MAP_SIZE, exploredShare, mapStateOf, renderMapPng, type MapIcon, type MapState } from './map-view.ts';

type Pixel = readonly [x: number, z: number];

export interface MapMetadata {
  xCenter: number;
  zCenter: number;
  dimension?: string | null;
  scale?: number | null;
}

export interface MapReadOptions {
  inventorySynced?: boolean;
  /** Must resolve metadata for the current connection and map ID, never another server's save. */
  metadata?: (id: number) => MapMetadata | null;
}

interface CarriedMap {
  id: number;
  location: 'main_hand' | 'off_hand' | 'inventory';
  knownPixels: number;
}

interface MapTarget {
  pixel: Pixel;
  sample: 'charted' | 'uncharted' | 'unreceived';
  worldXZ?: Pixel;
  offset?: { x: number; z: number; distance: number; bearing: string; source: 'map_metadata' | 'possible_player_marker' };
}

export interface MapSectorCoverage {
  direction: typeof COMPASS[number];
  chartedRatio: number;
  unchartedRatio: number;
  unreceivedRatio: number;
  unexploredRatio: number;
}

export type MapReadout = {
  status: 'invalid' | 'inventory_syncing' | 'no_maps' | 'not_carried' | 'waiting' | 'listed' | 'ready';
  maps: CarriedMap[];
  emptyMaps: number;
  unresolvedMaps: number;
  selected?: {
    id: number;
    location: CarriedMap['location'];
    scale: number;
    blocksPerPixel: number;
    locked: boolean;
    knownPixels: number;
    totalPixels: number;
    exploredRatio: number;
    updatedAtMs: number;
    dimension: string | null;
    centerXZ: Pixel | null;
    sectorOrigin: 'map_metadata' | 'possible_player_marker' | 'map_center';
    sectors: MapSectorCoverage[];
    icons: Array<MapIcon & { worldXZ?: Pixel }>;
    target?: MapTarget;
  };
};

export interface HeldMapRead {
  text: string;
  data: MapReadout;
  blobs?: Array<{ bytes: Buffer; mime: 'image/png'; name: string; fallbackText: string }>;
}

const MAP_AREA = MAP_SIZE ** 2;
const MARKER_FRESH_MS = 10_000;
const ICON_LABEL: Record<string, string> = {
  player: '玩家标记', player_off_map: '图外玩家', player_off_limits: '远在图外的玩家', frame: '物品展示框',
  red_marker: '红色标记', blue_marker: '蓝色标记', target_x: '目标 X', target_point: '目标点', red_x: '宝藏红叉',
  mansion: '林地府邸', monument: '海底神殿', village_desert: '沙漠村庄', village_plains: '平原村庄',
  village_savanna: '热带草原村庄', village_snowy: '雪原村庄', village_taiga: '针叶林村庄',
  jungle_temple: '丛林神庙', swamp_hut: '女巫小屋', trial_chambers: '试炼密室',
};
const LOCATION = { main_hand: '主手', off_hand: '副手', inventory: '背包' } as const;
const COMPASS = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'] as const;

function mapId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0x7fffffff;
}

function pixel(value: unknown): value is Pixel {
  return Array.isArray(value) && value.length === 2 && [value[0], value[1]].every(coordinate =>
    typeof coordinate === 'number' && Number.isFinite(coordinate) && coordinate >= 0 && coordinate <= MAP_SIZE - 0.5);
}

function percent(value: number): string {
  return `${Number((value * 100).toFixed(1))}%`;
}

function dimensionName(value: string | null | undefined): string | null {
  return value ? value.replace(/^minecraft:/u, '') : null;
}

function possiblePlayerMarker(bot: Bot, state: MapState): MapIcon | undefined {
  const position = bot.entity?.position;
  const sample = state.iconSample;
  if (!sample || !position || sample.dimension !== worldDimensionOf(bot)
    || sample.revision !== readWorldIdentity(bot).revision
    || Date.now() - sample.atMs > MARKER_FRESH_MS
    || Math.hypot(position.x - sample.x, position.z - sample.z) > 1) return;
  const players = state.icons.filter(icon => icon.type === 'player' || icon.type === 'player_off_map' || icon.type === 'player_off_limits');
  return players.length === 1 && players[0].type === 'player' ? players[0] : undefined;
}

function offset(x: number, z: number, source: NonNullable<MapTarget['offset']>['source']): NonNullable<MapTarget['offset']> {
  const distance = Math.round(Math.hypot(x, z));
  const octant = Math.round(Math.atan2(x, -z) * 4 / Math.PI);
  return { x: Math.round(x), z: Math.round(z), distance, bearing: distance === 0 ? '所在格附近' : COMPASS[(octant + 8) % 8], source };
}

function computeMapSectorCoverage(state: MapState, originPx: number, originPz: number): MapSectorCoverage[] {
  const buckets = Array.from({ length: 8 }, () => ({ total: 0, charted: 0, uncharted: 0, unreceived: 0 }));
  for (let z = 0; z < MAP_SIZE; z++) {
    for (let x = 0; x < MAP_SIZE; x++) {
      const dx = x + 0.5 - originPx;
      const dz = z + 0.5 - originPz;
      if (dx * dx + dz * dz < 16) continue;
      const octant = ((Math.round(Math.atan2(dx, -dz) * 4 / Math.PI) % 8) + 8) % 8;
      const b = buckets[octant]!;
      b.total++;
      const idx = z * MAP_SIZE + x;
      if (!state.known[idx]) b.unreceived++;
      else if (state.colors[idx] >> 2) b.charted++;
      else b.uncharted++;
    }
  }
  return COMPASS.map((direction, i) => {
    const b = buckets[i]!;
    const denom = Math.max(1, b.total);
    const chartedRatio = Number((b.charted / denom).toFixed(3));
    const unchartedRatio = Number((b.uncharted / denom).toFixed(3));
    const unreceivedRatio = Number((b.unreceived / denom).toFixed(3));
    return {
      direction,
      chartedRatio,
      unchartedRatio,
      unreceivedRatio,
      unexploredRatio: Number(((b.uncharted + b.unreceived) / denom).toFixed(3)),
    };
  });
}

function renderSectorCoverageLine(
  sectors: readonly MapSectorCoverage[],
  origin: 'map_metadata' | 'possible_player_marker' | 'map_center',
): string | null {
  const unexplored = [...sectors]
    .filter(s => s.unexploredRatio >= 0.35)
    .sort((a, b) => b.unexploredRatio - a.unexploredRatio)
    .slice(0, 3);
  const charted = [...sectors]
    .filter(s => s.chartedRatio >= 0.5)
    .sort((a, b) => b.chartedRatio - a.chartedRatio)
    .slice(0, 2);
  if (!unexplored.length && !charted.length) return null;
  const ref = origin === 'map_metadata'
    ? '以当前所在位置为参考'
    : origin === 'possible_player_marker'
      ? '若唯一的图内玩家标记确实是你，以其为参考'
      : '以图面中心为参考';
  const parts: string[] = [];
  if (unexplored.length) {
    const hasUnreceived = unexplored.some(s => s.unreceivedRatio > 0);
    const label = hasUnreceived ? '未绘/未收到较多' : '未绘较多';
    parts.push(`${label}：${unexplored.map(s => `${s.direction}(${percent(s.unexploredRatio)})`).join('、')}`);
  }
  if (charted.length) {
    parts.push(`已绘较多：${charted.map(s => `${s.direction}(${percent(s.chartedRatio)})`).join('、')}`);
  }
  return `图面覆盖（${ref}）：${parts.join('；')}。`;
}

/** The original Java map in the player's inventory. No inventory or world mutations. */
export function readHeldMap(bot: Bot, args: Record<string, unknown>, options: MapReadOptions = {}): HeldMapRead {
  const data: MapReadout = { status: 'invalid', maps: [], emptyMaps: 0, unresolvedMaps: 0 };
  const reply = (status: MapReadout['status'], text: string): HeldMapRead => {
    data.status = status;
    return { text, data };
  };
  const { id, list, image, target } = args;
  if ((id !== undefined && !mapId(id)) || (list !== undefined && typeof list !== 'boolean')
    || (image !== undefined && typeof image !== 'boolean') || (target !== undefined && !pixel(target))
    || (list === true && (id !== undefined || target !== undefined))) {
    return reply('invalid', 'id 填地图编号，target 填图上 [x,z]，数值从 0 到 127.5。list:true 单独列地图。');
  }
  if (options.inventorySynced === false || !bot.inventory || !inventoryReadConfirmed(bot)) {
    return reply('inventory_syncing', '背包还没同步，暂时无法确认身上有哪些地图。');
  }
  const carried = new Map<number, CarriedMap>();
  const off = bot.inventory.slots[bot.getEquipmentDestSlot('off-hand')];
  const handItems = [bot.heldItem, off];
  for (const [item, location] of [
    [bot.heldItem, 'main_hand'], [off, 'off_hand'],
    ...bot.inventory.items().filter(item => !handItems.includes(item)).map(item => [item, 'inventory'] as const),
  ] as const) {
    if (!item) continue;
    if (item.name === 'map') { data.emptyMaps += item.count; continue; }
    if (item.name !== 'filled_map') continue;
    const currentId = readMapId(item as Parameters<typeof readMapId>[0]);
    if (!mapId(currentId)) { data.unresolvedMaps += item.count; continue; }
    if (!carried.has(currentId)) {
      carried.set(currentId, { id: currentId, location, knownPixels: mapStateOf(bot, currentId)?.knownPixels ?? 0 });
    }
  }
  data.maps = [...carried.values()];
  const listText = [
    ...data.maps.map(row => `#${row.id}(${LOCATION[row.location]}，${row.knownPixels === 0 ? '未收到画面' : `收到 ${percent(row.knownPixels / MAP_AREA)} 画面`})`),
    ...(data.emptyMaps ? [`空白地图×${data.emptyMaps}`] : []),
    ...(data.unresolvedMaps ? [`成品地图×${data.unresolvedMaps} 未读到编号`] : []),
  ].join('、');
  if (list === true) return reply('listed', listText ? `身上地图有 ${listText}。` : '身上没有地图。');
  const choice = id ?? data.maps[0]?.id;
  if (choice === undefined) {
    return reply('no_maps', [
      listText
        ? `身上没有可读编号的成品地图。目前有 ${listText}。`
        : '身上没有地图。原版通常用 8 张纸 + 1 个指南针合成空白地图（map，实际以当前服配方为准），再用 use {item:"map"} 开成成品地图（filled_map）放副手边走边绘；配方和用法见 mc_knowledge {id:"guide/map_exploration"}。',
      ...(data.emptyMaps ? ['需要开新图时，在希望记录的地点拿着空白地图执行 use {item:"map"} 开图，得到 filled_map 后可放到副手边走边绘。读地图本身不会开新图。'] : []),
    ].join('\n'));
  }
  if (!carried.has(choice)) {
    return reply('not_carried', `身上没有编号 #${choice} 的地图。${listText ? `当前有 ${listText}。` : ''}`);
  }
  const state = mapStateOf(bot, choice);
  if (!state?.painted) {
    return reply('waiting', `地图 #${choice} 还没收到画面。若刚拿到，可先在安全位置把该图拿在手上，等服务端发送后再查看。`);
  }
  const per = 2 ** state.scale;
  const candidate = options.metadata?.(choice);
  const metadata = candidate && Number.isFinite(candidate.xCenter) && Number.isFinite(candidate.zCenter)
    && (candidate.scale == null || candidate.scale === state.scale) ? candidate : null;
  const worldXZ = (x: number, z: number): Pixel | undefined => metadata
    ? [Math.round(metadata.xCenter + (x - MAP_SIZE / 2) * per), Math.round(metadata.zCenter + (z - MAP_SIZE / 2) * per)]
    : undefined;
  const icons: NonNullable<MapReadout['selected']>['icons'] = state.icons.slice(0, 32).map(icon => {
    const world = icon.type === 'player_off_map' || icon.type === 'player_off_limits' ? undefined : worldXZ(icon.px, icon.pz);
    return world ? { ...icon, worldXZ: world } : { ...icon };
  });
  const carriedChoice = carried.get(choice)!;
  const position = bot.entity?.position;
  const metaDimension = dimensionName(metadata?.dimension);
  const world = readWorldIdentity(bot);
  const currentDimension = world.key || world.dimensionType ? dimensionName(worldDimensionOf(bot)) : null;
  const foreignMap = Boolean(candidate?.dimension && currentDimension && dimensionName(candidate.dimension) !== currentDimension);
  let sectorOrigin: 'map_metadata' | 'possible_player_marker' | 'map_center' = 'map_center';
  let originPx = MAP_SIZE / 2;
  let originPz = MAP_SIZE / 2;
  if (metadata && position && Number.isFinite(position.x) && Number.isFinite(position.z)
    && metaDimension && metaDimension === currentDimension) {
    const px = MAP_SIZE / 2 + (position.x - metadata.xCenter) / per;
    const pz = MAP_SIZE / 2 + (position.z - metadata.zCenter) / per;
    if (px >= 0 && px <= MAP_SIZE && pz >= 0 && pz <= MAP_SIZE) {
      sectorOrigin = 'map_metadata';
      originPx = px;
      originPz = pz;
    }
  }
  if (sectorOrigin === 'map_center' && !metadata && !foreignMap) {
    const markerForSectors = possiblePlayerMarker(bot, state);
    if (markerForSectors) {
      sectorOrigin = 'possible_player_marker';
      originPx = markerForSectors.px;
      originPz = markerForSectors.pz;
    }
  }
  const sectors = computeMapSectorCoverage(state, originPx, originPz);
  const selected: NonNullable<MapReadout['selected']> = {
    id: choice, location: carriedChoice.location, scale: state.scale, blocksPerPixel: per, locked: state.locked,
    knownPixels: state.knownPixels, totalPixels: MAP_AREA, exploredRatio: exploredShare(state),
    updatedAtMs: state.updatedAtMs, dimension: metadata?.dimension ?? null,
    centerXZ: metadata ? [metadata.xCenter, metadata.zCenter] : null, sectorOrigin, sectors, icons,
  };
  data.selected = selected;
  const targetPixel = target as Pixel | undefined;
  if (targetPixel) {
    const index = Math.floor(targetPixel[1]) * MAP_SIZE + Math.floor(targetPixel[0]);
    const sample = !state.known[index] ? 'unreceived' : state.colors[index] >> 2 ? 'charted' : 'uncharted';
    const world = worldXZ(...targetPixel);
    selected.target = { pixel: targetPixel, sample, ...(world ? { worldXZ: world } : {}) };
    const position = bot.entity?.position;
    const dimension = dimensionName(metadata?.dimension);
    if (world && position && Number.isFinite(position.x) && Number.isFinite(position.z)
      && dimension && dimension === currentDimension) {
      selected.target.offset = offset(world[0] - position.x, world[1] - position.z, 'map_metadata');
    } else if (!metadata && !foreignMap) {
      const marker = possiblePlayerMarker(bot, state);
      if (marker) selected.target.offset = offset((targetPixel[0] - marker.px) * per,
        (targetPixel[1] - marker.pz) * per, 'possible_player_marker');
    }
  }
  const sectorLine = renderSectorCoverageLine(sectors, sectorOrigin);
  const lines = [
    `地图 #${choice}（${LOCATION[carriedChoice.location]}），比例 1:${per}，每像素约 ${per} 格${state.locked ? '，已锁定' : ''}。收到画面 ${percent(state.knownPixels / MAP_AREA)}，已读到的着色区域占全图 ${percent(selected.exploredRatio)}。`,
    ...(foreignMap ? [`地图属于 ${candidate!.dimension}，与当前世界 ${currentDimension} 坐标不通用，不推算相对方向。`] : []),
    ...(sectorLine ? [sectorLine] : []),
    ...(carriedChoice.location === 'inventory' ? [`地图 #${choice} 当前在背包中不会自动绘制，可 equip {item:"filled_map", hand:"off"} 放到副手边走边绘。`] : []),
    ...(selected.exploredRatio >= 0.85 && !state.locked ? ['该图大部分已绘完，可换新空白地图或在制图台加纸扩展比例继续探索。'] : []),
    '图上为北(-Z)、右为东(+X)。地图左上为 [0,0]；米色是服务端已发送的未着色区，灰色格纹是未收到的数据。',
    metadata
      ? `地图中心世界 XZ 为 [${metadata.xCenter},${metadata.zCenter}]${metadata.dimension ? `，维度 ${metadata.dimension}` : ''}。`
      : '服务端地图包未提供世界中心或维度。可按地形和标记选方向，绝对坐标需现场核对。',
    ...(icons.length ? icons.map(icon =>
      `${ICON_LABEL[icon.type] ?? icon.type}${icon.label ? `「${icon.label}」` : ''} 在图上 [${icon.px},${icon.pz}]${icon.worldXZ ? `，世界约 [${icon.worldXZ.join(',')}]` : ''}。`)
      : ['图上没有标记。']),
    ...(state.icons.length > icons.length ? [`另有 ${state.icons.length - icons.length} 个标记，仅绘于图中。`] : []),
  ];
  if (selected.target) {
    const { pixel: at, sample, worldXZ: world, offset: delta } = selected.target;
    const terrain = { charted: '该格已有地图颜色', uncharted: '该格尚未着色', unreceived: '该格画面尚未收到' }[sample];
    lines.push(`目标图格 [${at.join(',')}]，${terrain}${world ? `，世界约 [${world.join(',')}]` : ''}。`);
    if (delta) {
      const origin = delta.source === 'possible_player_marker' ? '若唯一的图内玩家标记确实是你' : '从当前所在位置';
      lines.push(`${origin}，目标大致在${delta.bearing}，直线约 ${delta.distance} 格。出发前用现场观察核对可通行方向。`);
    }
  }
  const result = reply('ready', lines.join('\n'));
  if (image !== false) result.blobs = [{
    bytes: renderMapPng(state, targetPixel), mime: 'image/png', name: `map_${choice}.png`,
    fallbackText: '本轮图片不可用。使用上面的地图方位、像素和标记文字读数。',
  }];
  return result;
}
