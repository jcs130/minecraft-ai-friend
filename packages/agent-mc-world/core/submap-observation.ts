import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { RISKY_FOODS } from './nutrition.ts';
import { isAnyBoatEntityName } from './boat-entities.ts';
import { entityObservationScope, observedBlock, observedEntity } from './perception-sight.ts';
import { bodyInWater, classifyEntity, headInWater, isRaining, WATER_BLOCKS } from './terrain.ts';
import { zhName } from './names.ts';
import type { SubmapObservedEntityMarker } from './visual-capture.ts';

export function submapOxygen(bot: Bot): number | null {
  const level = bot.oxygenLevel;
  return Number.isFinite(level) && level >= 0 && level <= 20 ? Math.round(level) : null;
}

export function submapMedium(bot: Bot): string {
  const vehicle = (bot as Bot & { vehicle?: { name?: string } }).vehicle ?? (bot.entity as { vehicle?: { name?: string } } | undefined)?.vehicle;
  if (isAnyBoatEntityName(vehicle?.name)) return '乘船';
  if (headInWater(bot)) return '水下';
  if (bodyInWater(bot)) return '水面';
  return '陆地';
}

const SUBMAP_PASSABLE_RE = /(?:grass|fern|flower|tulip|orchid|poppy|dandelion|rose|daisy|vine|kelp|seagrass|lily_pad|snow|torch|sapling|sugar_cane|reed|mushroom|carpet)$/i;

function isSubmapPassable(name: string): boolean {
  return name === 'air' || name === 'cave_air' || name === 'void_air' || WATER_BLOCKS.has(name)
    || SUBMAP_PASSABLE_RE.test(name);
}

export function cardinalClearanceText(bot: Bot, dx: number, dz: number, eyeY: number, inWater: boolean): string {
  const pos = bot.entity.position;
  const ox = Math.floor(pos.x);
  const oy = Math.floor(pos.y);
  const oz = Math.floor(pos.z);
  const maxRange = Math.min(48, Math.floor(entityObservationScope(bot).range));
  for (let d = 1; d <= maxRange; d++) {
    const bx = ox + dx * d;
    const bz = oz + dz * d;
    const eyeBlock = bot.blockAt(new Vec3(bx, eyeY, bz));
    if (!eyeBlock) return `通${d - 1}m(未载)`;
    if (!isSubmapPassable(eyeBlock.name)) {
      if (!observedBlock(bot, { x: bx, y: eyeY, z: bz })) return '未核实';
      const label = zhName(eyeBlock.name).replace(/\s+/g, '').slice(0, 4);
      return `${label || '障'}${d}m`;
    }
    if (inWater) {
      const feet = bot.blockAt(new Vec3(bx, oy, bz));
      const below = bot.blockAt(new Vec3(bx, oy - 1, bz));
      if (feet && below && !WATER_BLOCKS.has(feet.name) && !below.name.includes('lava')
        && isSubmapPassable(feet.name) && !isSubmapPassable(below.name)
        && observedBlock(bot, { x: bx, y: oy - 1, z: bz }) && observedBlock(bot, { x: bx, y: oy, z: bz })) {
        return `疑岸${d}m`;
      }
    }
  }
  return `视线开阔${maxRange}m+`;
}

export function upClearanceText(bot: Bot, eyeY: number, inWater: boolean): string {
  const pos = bot.entity.position;
  const ox = Math.floor(pos.x);
  const oz = Math.floor(pos.z);
  const maxRange = Math.min(48, Math.floor(entityObservationScope(bot).range));
  let firstSurface: number | null = null;
  for (let d = 1; d <= maxRange; d++) {
    const blk = bot.blockAt(new Vec3(ox, eyeY + d, oz));
    if (!blk) return `通${d - 1}m(未载)`;
    if (!isSubmapPassable(blk.name)) {
      if (!observedBlock(bot, { x: ox, y: eyeY + d, z: oz })) return '未核实';
      const label = zhName(blk.name).replace(/\s+/g, '').slice(0, 4);
      return `${label || '顶'}${d}m`;
    }
    if (inWater && firstSurface === null && !WATER_BLOCKS.has(blk.name)) {
      firstSurface = d;
    }
  }
  if (firstSurface !== null) return `出水${firstSurface}m`;
  return inWater ? `深水${maxRange}m+` : `上方开阔${maxRange}m+`;
}

export function downClearanceText(bot: Bot, feetY: number): string {
  const pos = bot.entity.position;
  const ox = Math.floor(pos.x);
  const oz = Math.floor(pos.z);
  const maxRange = Math.min(48, Math.floor(entityObservationScope(bot).range));
  let waterDepth = 0;
  for (let d = 1; d <= maxRange; d++) {
    const blk = bot.blockAt(new Vec3(ox, feetY - d, oz));
    if (!blk) return `通${d - 1}m(未载)`;
    if (!observedBlock(bot, { x: ox, y: feetY - d, z: oz })) return '未核实';
    if (blk.name === 'lava' || blk.name === 'flowing_lava') return `岩浆${d}m`;
    if (WATER_BLOCKS.has(blk.name)) {
      waterDepth++;
      continue;
    }
    if (!isSubmapPassable(blk.name)) {
      if (waterDepth > 0) return `水深${d}m`;
      if (d === 1) {
        const label = zhName(blk.name).replace(/\s+/g, '').slice(0, 4);
        return `${label || '地'}1m`;
      }
      return `悬空${d - 1}m`;
    }
  }
  return waterDepth > 0 ? `水深${maxRange}m+` : `悬空${maxRange}m+`;
}

/** Compact time-of-day, weather and local light readout for submap HUD. */
export function submapTimeLightText(bot: Bot): string {
  const tod = bot.time?.timeOfDay;
  let phase = '';
  if (typeof tod === 'number' && Number.isFinite(tod)) {
    const t = ((tod % 24_000) + 24_000) % 24_000;
    if (t < 1_000) phase = '清晨';
    else if (t < 11_500) phase = '白天';
    else if (t < 13_200) phase = '黄昏';
    else if (t < 22_800) phase = '夜晚';
    else phase = '黎明';
  }
  const weather = (bot.thunderState ?? 0) > 0 ? '雷雨' : isRaining(bot) ? '雨' : '晴';
  const pos = bot.entity?.position;
  const eyeBlk = pos ? bot.blockAt?.(new Vec3(Math.floor(pos.x), Math.floor(pos.y + 1), Math.floor(pos.z))) : null;
  const light = typeof eyeBlk?.light === 'number' && Number.isFinite(eyeBlk.light) ? eyeBlk.light : null;
  const base = phase ? `${phase}·${weather}` : weather;
  return light !== null && light <= 7 ? `${base}·方块光${light}` : base;
}

const TOOL_TIER_ORDER = ['netherite', 'diamond', 'iron', 'golden', 'stone', 'wooden'];

function bestToolLabel(items: ReadonlyArray<{ name?: string }>, kind: 'pickaxe' | 'sword' | 'axe'): string | null {
  const zhTier: Record<string, string> = { netherite: '下界', diamond: '钻', iron: '铁', golden: '金', stone: '石', wooden: '木' };
  const zhKind: Record<string, string> = { pickaxe: '镐', sword: '剑', axe: '斧' };
  for (const tier of TOOL_TIER_ORDER) {
    const target = `${tier}_${kind}`;
    if (items.some((i) => i.name === target)) return `${zhTier[tier]}${zhKind[kind]}`;
  }
  return null;
}

/** Concise inventory readiness summary (boats, best tool, food count, bed/torches, empty slots). */
export function submapGearSummary(bot: Bot): string {
  const items = bot.inventory?.items?.() ?? [];
  const bits: string[] = [];
  let boats = 0;
  let food = 0;
  let beds = 0;
  let torches = 0;
  for (const item of items) {
    const n = String(item.name ?? '');
    const count = Number.isFinite(item.count) ? item.count : 1;
    if (/(?:_boat|_chest_boat|_raft|_chest_raft|^boat)$/i.test(n)) boats += count;
    // Some minecraft-data versions classify fish buckets as the fish inside.
    if ((bot.registry?.foodsByName?.[n]?.foodPoints ?? 0) > 0 && !n.endsWith('_bucket') && !RISKY_FOODS.has(n)) food += count;
    if (n.endsWith('_bed')) beds += count;
    if (n === 'torch' || n === 'soul_torch') torches += count;
  }
  if (boats > 0) bits.push(`船×${boats}`);
  const pick = bestToolLabel(items, 'pickaxe');
  const sword = bestToolLabel(items, 'sword');
  if (pick) bits.push(pick);
  else if (sword) bits.push(sword);
  if (food > 0) bits.push(`食${food}`);
  if (beds > 0) bits.push('床');
  else if (torches > 0) bits.push(`火把${torches}`);
  const empty = typeof bot.inventory?.emptySlotCount === 'function' ? bot.inventory.emptySlotCount() : null;
  if (typeof empty === 'number' && Number.isFinite(empty)) bits.push(`空${empty}格`);
  return bits.join(' ').slice(0, 42);
}

const ENTITY_PRIORITY: Record<SubmapObservedEntityMarker['kind'], number> = {
  hostile: 0,
  boat: 1,
  player: 2,
  poi: 3,
  npc: 4,
  animal: 5,
};

/** Strictly eye-visible entities (via canSeeEntity) within range, classified for BEV & sector badges. */
export function submapObservedEntities(bot: Bot, maxRange = 32, maxItems = 12): SubmapObservedEntityMarker[] {
  const me = bot.entity?.position;
  if (!me || !bot.entities || !Number.isFinite(maxItems) || maxItems < 1 || !Number.isFinite(maxRange)) return [];
  maxItems = Math.min(12, Math.floor(maxItems));
  maxRange = Math.min(32, maxRange);
  const selfVehicleId = (bot as Bot & { vehicle?: { id?: number } }).vehicle?.id;
  const rows: Array<SubmapObservedEntityMarker & { priority: number; rawDist: number; entity: Bot['entity'] }> = [];

  for (const entity of Object.values(bot.entities)) {
    if (!entity || entity === bot.entity || !entity.position) continue;
    if (selfVehicleId !== undefined && entity.id === selfVehicleId) continue;
    const rawDist = entity.position.distanceTo(me);
    if (!Number.isFinite(rawDist) || rawDist > maxRange) continue;
    const rawName = String(entity.name || entity.type || '').toLowerCase();
    if (!rawName || rawName === 'item' || rawName === 'experience_orb' || rawName === 'arrow'
      || rawName === 'falling_block' || rawName === 'fishing_bobber') continue;

    let kind: SubmapObservedEntityMarker['kind'] | null = null;
    let label = '';
    if (isAnyBoatEntityName(rawName)) {
      kind = 'boat';
      label = '船';
    } else if (entity.type === 'player' || rawName === 'player') {
      kind = 'player';
      label = String((entity as { username?: string }).username ?? '玩家').replace(/[\p{C}\s]/gu, '').slice(0, 8) || '玩家';
    } else {
      const cls = classifyEntity(entity.type ?? '', rawName);
      if (cls === 'hostile') {
        kind = 'hostile';
        label = zhName(rawName).replace(/\s+/g, '').slice(0, 5) || rawName.slice(0, 6);
      } else if (rawName === 'villager' || rawName === 'wandering_trader' || rawName === 'iron_golem') {
        kind = 'npc';
        label = zhName(rawName).replace(/\s+/g, '').slice(0, 5) || '居民';
      } else if (cls === 'animal') {
        kind = 'animal';
        label = zhName(rawName).replace(/\s+/g, '').slice(0, 4) || rawName.slice(0, 5);
      }
    }
    if (!kind) continue;
    rows.push({
      entity,
      at: [entity.position.x, entity.position.y, entity.position.z],
      kind,
      label,
      dist: Math.max(1, Math.round(rawDist)),
      priority: ENTITY_PRIORITY[kind],
      rawDist,
    });
  }

  rows.sort((a, b) => a.priority - b.priority || a.rawDist - b.rawDist);
  const kept: SubmapObservedEntityMarker[] = [];
  let animalCount = 0;
  // Limit expensive line-of-sight rays even in crowded scenes. No unseen candidate reaches the HUD.
  for (const r of rows.slice(0, 96)) {
    if (!observedEntity(bot, r.entity, false)) continue;
    if (r.kind === 'animal') {
      if (animalCount >= 4) continue;
      animalCount++;
    }
    kept.push({ at: r.at, kind: r.kind, label: r.label, dist: r.dist });
    if (kept.length >= maxItems) break;
  }
  return kept;
}

const SECTOR_SYMBOLS: Record<SubmapObservedEntityMarker['kind'], string> = {
  hostile: '◆',
  boat: '▲',
  player: '●',
  poi: '■',
  npc: '■',
  animal: '●',
};

function horizontalSlopeSummary(bot: Bot, dx: number, dz: number, inWater: boolean): string {
  const pos = bot.entity.position;
  const ox = Math.floor(pos.x);
  const oy = Math.floor(pos.y);
  const oz = Math.floor(pos.z);
  let waterHits = 0;
  let iceHits = 0;
  let maxDelta = -Infinity;
  let minDelta = Infinity;
  let samples = 0;

  for (const d of [3, 6, 10]) {
    const bx = ox + dx * d;
    const bz = oz + dz * d;
    let foundY: number | null = null;
    for (let y = oy + 5; y >= oy - 6; y--) {
      const blk = bot.blockAt(new Vec3(bx, y, bz));
      if (!blk) break;
      const water = WATER_BLOCKS.has(blk.name);
      if ((!water && isSubmapPassable(blk.name)) || !observedBlock(bot, { x: bx, y, z: bz })) continue;
      if (water) { waterHits++; foundY = y; break; }
      // A visible underside can be a cave ceiling, not a walkable surface.
      const above = bot.blockAt(new Vec3(bx, y + 1, bz));
      if (!above || !isSubmapPassable(above.name) || !observedBlock(bot, { x: bx, y: y + 1, z: bz })) continue;
      if (blk.name.includes('lava')) return '见岩浆';
      if (/(?:^|_)ice$/.test(blk.name)) iceHits++;
      foundY = y + 1;
      break;
    }
    if (foundY !== null) {
      const dy = foundY - oy;
      maxDelta = Math.max(maxDelta, dy);
      minDelta = Math.min(minDelta, dy);
      samples++;
    }
  }
  if (iceHits >= 2) return '冰面';
  if (waterHits >= 2) return inWater ? '水域' : '前有水';
  if (samples === 0) return '';
  if (maxDelta >= 3) return `高差+${Math.round(maxDelta)}m`;
  if (minDelta <= -3) return `高差${Math.round(minDelta)}m`;
  if (waterHits >= 1 && !inWater) return '临水';
  return samples >= 2 && maxDelta - minDelta <= 1 ? '采样近齐' : '';
}

function sectorEntitiesTag(
  me: { x: number; z: number },
  dx: number,
  dz: number,
  entities: ReadonlyArray<SubmapObservedEntityMarker>,
): string {
  const matching = entities.filter((e) => {
    const ex = e.at[0] - me.x;
    const ez = e.at[2] - me.z;
    const dist = Math.hypot(ex, ez);
    if (dist < 0.5) return false;
    // Within 90° cardinal quadrant (dot / dist >= cos(45°) ≈ 0.707)
    return (ex * dx + ez * dz) / dist >= 0.7;
  });
  return matching
    .slice(0, 2)
    .map((e) => `${SECTOR_SYMBOLS[e.kind]}${e.label}${e.dist ?? ''}m`)
    .join(' ');
}

/** Build compact bottom-strip telemetry for all 6 submap panels (N/E/S/W/U/D). */
export function submapSectorSummaries(
  bot: Bot,
  eyeY: number,
  inWater: boolean,
  entities: ReadonlyArray<SubmapObservedEntityMarker>,
): { north: string; east: string; south: string; west: string; up: string; down: string } {
  const me = bot.entity.position;
  const horizontal = (dx: number, dz: number) => {
    const slope = horizontalSlopeSummary(bot, dx, dz, inWater);
    const ent = sectorEntitiesTag(me, dx, dz, entities);
    return [slope, ent].filter(Boolean).join(' · ');
  };

  const feetY = Math.floor(me.y);
  const underfoot = bot.blockAt(new Vec3(Math.floor(me.x), feetY - 1, Math.floor(me.z)));
  const downNote = underfoot && observedBlock(bot, { x: me.x, y: feetY - 1, z: me.z })
    ? `脚下${zhName(underfoot.name).replace(/\s+/g, '').slice(0, 5)}`
    : '脚下未知';

  const upNote = submapTimeLightText(bot);
  const overhead = bot.blockAt(new Vec3(Math.floor(me.x), eyeY + 1, Math.floor(me.z)));
  const upExtra = overhead && !isSubmapPassable(overhead.name) && observedBlock(bot, { x: me.x, y: eyeY + 1, z: me.z })
    ? `头顶${zhName(overhead.name).replace(/\s+/g, '').slice(0, 4)}`
    : '';

  return {
    north: horizontal(0, -1),
    east: horizontal(1, 0),
    south: horizontal(0, 1),
    west: horizontal(-1, 0),
    up: [upNote, upExtra].filter(Boolean).join(' · '),
    down: downNote,
  };
}
