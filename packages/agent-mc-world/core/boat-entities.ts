import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { WATER_BLOCKS } from './fluid-blocks.ts';

export function isChestBoatEntityName(name?: string | null): boolean {
  return Boolean(name && /(?:^|_)chest_(?:boat|raft)$/.test(name));
}

export function isPlainBoatEntityName(name?: string | null): boolean {
  return Boolean(name && !isChestBoatEntityName(name) && /(?:^|_)(?:boat|raft)$/.test(name));
}

export function isAnyBoatEntityName(name?: string | null): boolean {
  return isPlainBoatEntityName(name) || isChestBoatEntityName(name);
}

/** Describe a live boat, never infer ownership or treat a dismount as recovery. */
export function boatContinuation(name: string, id: number, mounted: boolean): string {
  const chest = isChestBoatEntityName(name);
  const ride = JSON.stringify({ skill: 'ride', target: chest ? 'chest_boat' : 'boat', entityId: id });
  if (mounted) return `正在乘船 #${id}，续航用 ${ride} 加 to 水面航点，无需重复放船；到安全岸点再下船。`;
  return `整船 #${id} 不能用 pickup 收。核对使用权、空座并靠近后可 ${ride}，续航加 to。`
    + (chest ? '箱船保留，先核对内容。' : `收自己的空船先靠岸站稳、留包位，3格内单独 {"skill":"ride","target":"boat","entityId":${id},"recover":true}，核对入包。`);
}

type BoatEntity = NonNullable<Bot['entities'][string]>;
type Point = Pick<Vec3, 'x' | 'y' | 'z'>;
const PLAYER_HALF_WIDTH = 0.3;

export interface GroundedBoatHull {
  entity: BoatEntity;
  position: Vec3;
  halfWidth: number;
  height: number;
  floorY: number;
}

/** Keels near a loaded dry collision face can obstruct a walking route. */
export function groundedBoatHulls(bot: Bot, origin: Vec3, range: number): GroundedBoatHull[] {
  if (typeof bot.blockAt !== 'function') return [];
  const vehicle = (bot as Bot & { vehicle?: { id?: number } | null }).vehicle;
  const candidates: GroundedBoatHull[] = [];
  for (const entity of Object.values(bot.entities ?? {})) {
    if (!entity?.position || entity === bot.entity || entity === vehicle || entity.id === vehicle?.id
      || entity.isValid === false || !isAnyBoatEntityName(entity.name)) continue;
    const { x, y, z } = entity.position;
    if (!Number.isFinite(x + y + z) || origin.distanceSquared(entity.position) > range * range) continue;

    const halfWidth = Number.isFinite(entity.width) && entity.width > 0 ? entity.width / 2 : 0.6875;
    const height = Number.isFinite(entity.height) && entity.height > 0 ? entity.height : 0.5625;
    const below = bot.blockAt(new Vec3(x, y - 0.06, z), false);
    if (!below || submergedSupport(below)) continue;

    let floorY: number | undefined;
    const bottomCell = Math.floor(y - 0.08);
    for (let bx = Math.floor(x - halfWidth); bx <= Math.floor(x + halfWidth); bx++) {
      for (let bz = Math.floor(z - halfWidth); bz <= Math.floor(z + halfWidth); bz++) {
        for (let by = bottomCell - 1; by <= bottomCell + 1; by++) {
          const block = bot.blockAt(new Vec3(bx, by, bz), false);
          if (!block || submergedSupport(block)) continue;
          for (const shape of block.shapes ?? []) {
            const [minX, , minZ, maxX, top, maxZ] = shape;
            const topY = by + top!;
            if (Math.abs(topY - y) > 0.08 || bx + minX! >= x + halfWidth || bx + maxX! <= x - halfWidth
              || bz + minZ! >= z + halfWidth || bz + maxZ! <= z - halfWidth) continue;
            if (floorY === undefined || Math.abs(y - topY) < Math.abs(y - floorY)) floorY = topY;
          }
        }
      }
    }
    if (floorY !== undefined) candidates.push({ entity, position: new Vec3(x, y, z), halfWidth, height, floorY });
  }
  return candidates;
}

function submergedSupport(block: NonNullable<ReturnType<Bot['blockAt']>>): boolean {
  return WATER_BLOCKS.has(block.name) || block.name === 'flowing_water' || block.isWaterlogged === true;
}

export function overlapsBoatHull(boat: GroundedBoatHull, feet: Point, margin = 0): boolean {
  const radius = boat.halfWidth + PLAYER_HALF_WIDTH + margin;
  const position = boat.position;
  return Math.abs(feet.x - position.x) < radius && Math.abs(feet.z - position.z) < radius
    && feet.y < position.y + boat.height + 0.08 && feet.y + 1.8 > position.y;
}
