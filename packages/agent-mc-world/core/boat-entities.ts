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
    + (chest ? '箱船保留，先核对内容。' : `收自己的空船先靠岸站稳、留包位，眼到船体≤3格且脚到船心≤4.5格，单独 {"skill":"ride","target":"boat","entityId":${id},"recover":true}，核对入包。最多尝试一次沿岸近身，仍受阻就记下泊位继续行程。`);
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

export type FloatingSupport = Omit<GroundedBoatHull, 'floorY'>;

/** A floating hull can support recently dismounted feet. It is not dry ground,
 * and should never become a general obstacle in the walking cost map. */
export function floatingBoatUnderfoot(bot: Bot): FloatingSupport | undefined {
  const feet = bot.entity?.position;
  if (!feet || (bot as Bot & { vehicle?: unknown }).vehicle || bot.entity.vehicle || typeof bot.blockAt !== 'function') return;
  // Mineflayer normally ignores entity collisions. Between server corrections a
  // dismounted rider may be one gravity tick below the deck and report airborne.
  if (!bot.entity.onGround && ((bot.entity as BoatEntity & { isInWater?: boolean }).isInWater || !Number.isFinite(bot.entity.velocity?.y)
    || bot.entity.velocity.y < -.18 || bot.entity.velocity.y > .01)) return;
  for (const entity of Object.values(bot.entities ?? {})) {
    if (!entity?.position || entity.isValid === false || !isAnyBoatEntityName(entity.name)) continue;
    const height = Number.isFinite(entity.height) && entity.height > 0 ? entity.height : 0.5625;
    const halfWidth = Number.isFinite(entity.width) && entity.width > 0 ? entity.width / 2 : 0.6875;
    const pos = entity.position;
    if (Math.abs(feet.y - pos.y - height) > 0.1 || Math.abs(feet.x - pos.x) >= halfWidth + PLAYER_HALF_WIDTH
      || Math.abs(feet.z - pos.z) >= halfWidth + PLAYER_HALF_WIDTH) continue;
    const below = bot.blockAt(pos.offset(0, -0.06, 0), false);
    if (below && (WATER_BLOCKS.has(below.name) || below.name === 'flowing_water'))
      return { entity, position: pos.clone(), halfWidth, height };
  }
}

/** Prismarine physics asks only for block shapes. During one shore transfer,
 * include the observed hull in that simulation, leaving actual blocks, packets
 * and the player's onGround flag untouched. Forward all other simulations. */
export function withFloatingHullCollision(bot: Bot, hull: FloatingSupport, active: () => boolean): () => void {
  type Block = NonNullable<ReturnType<Bot['blockAt']>>;
  type SimWorld = { getBlock(p: Vec3): Block | null };
  type Simulator = { simulatePlayer(state: {pos: Vec3}, world: SimWorld): unknown };
  const physics = (bot as unknown as { physics?: Simulator }).physics;
  if (!physics?.simulatePlayer) return () => {};
  const original = physics.simulatePlayer;
  let attached = true;
  const simulate: Simulator['simulatePlayer'] = function (state, world) {
    const boat = hull.entity, p = boat.position, w = hull.halfWidth;
    if (!attached || !active() || bot.entities[boat.id] !== boat || boat.isValid === false || p.distanceTo(hull.position) > .12
      || !state.pos?.equals(bot.entity.position)) return original.call(physics, state, world);
    const top = p.y + hull.height;
    return original.call(physics, state, {
      getBlock(at) {
        const block = world.getBlock(at);
        if (!block || at.y !== Math.floor(top) - 1) return block;
        const x0 = Math.max(0,p.x-w-at.x), x1 = Math.min(1,p.x+w-at.x);
        const z0 = Math.max(0,p.z-w-at.z), z1 = Math.min(1,p.z+w-at.z);
        if (x0 >= x1 || z0 >= z1) return block;
        const copy = Object.create(block);
        copy.shapes = [...block.shapes, [x0,p.y-at.y,z0,x1,top-at.y,z1]];
        return copy;
      },
    });
  };
  physics.simulatePlayer = simulate;
  return () => { attached = false; if (physics.simulatePlayer === simulate) physics.simulatePlayer = original; };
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
