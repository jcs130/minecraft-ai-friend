import { Vec3 } from 'vec3';
import { WATER_BLOCKS } from './fluid-blocks.ts';
import type { Bot } from 'mineflayer';
import { isAnyBoatEntityName } from './boat-entities.ts';
import { observeSentPackets } from './viewer-agent.mjs';

type Entity = Bot['entity'] & { vehicle?: Entity | null; passengers?: Entity[] };
type Heading = { hull: Entity; nativeYaw: number; yaw: number; until: number };
const poses = new WeakMap<Bot, Heading>();
const valid = (e?: Entity | null) => e && e.isValid !== false && Number.isSafeInteger(e.id) && e.id >= 0 ? e : null;
export const viewerMount = (bot: Bot) => valid((bot as Bot & { vehicle?: Entity | null }).vehicle);
const nameOf = (e: Entity | null) => e?.name?.replace(/^minecraft:/, '') || null;

/** Read the packets already sent by the driver. Never write to the server or
 * change Mineflayer's simulation. A server correction supersedes local yaw. */
export function observeViewerVehicles(bot: Bot) {
  const reset = () => { poses.delete(bot); };
  const observe = (p: { yaw?: number; x?: number; z?: number }, outgoing: boolean) => {
    const hull = viewerMount(bot);
    if (!hull || !isAnyBoatEntityName(nameOf(hull)) || !Number.isFinite(p?.yaw)) return;
    if (hull.passengers?.length && hull.passengers[0]?.id !== bot.entity?.id) return;
    const angle = Math.PI - p.yaw! * Math.PI / 180;
    const turn = 2 * Math.PI;
    const moving = outgoing && Math.hypot(p.x! - hull.position.x, p.z! - hull.position.z) > 0.0001;
    poses.set(bot, { hull, nativeYaw: hull.yaw, yaw: ((angle % turn) + turn) % turn,
      until: moving ? Date.now() + 350 : 0 });
  };
  const corrected = (p: { yaw: number }) => observe(p, false);
  const stop = observeSentPackets(bot._client, (name: string, data: unknown) => {
    if (name === 'vehicle_move') observe(data as {yaw?: number}, true);
  });
  bot._client.on('vehicle_move', corrected);
  bot.on('respawn', reset);
  return () => {
    bot.off('respawn', reset);
    bot._client.off('vehicle_move', corrected);
    stop();
    reset();
  };
}

// Only cut the water plane where a conventional hull actually crosses a
// known surface. Unknown chunks, submerged decks and bamboo rafts stay intact.
function waterPatch(bot: Bot, hull: Entity): boolean {
  if (!hull.position || typeof bot.blockAt !== 'function') return false;
  const { x, y, z } = hull.position;
  if (![x, y, z].every(Number.isFinite)) return false;
  const p = new Vec3(Math.floor(x), Math.floor(y - 0.001), Math.floor(z));
  const water = bot.blockAt(p, false);
  if (!water || !WATER_BLOCKS.has(water.name)) return false;
  const air = bot.blockAt(p.offset(0, 1, 0), false);
  if (!air || !['air', 'cave_air', 'void_air'].includes(air.name)) return false;
  const level = water.name === 'water' ? Number(water.getProperties?.().level ?? water.metadata ?? 0) : 0;
  const surface = p.y + (8 - (level & 7)) / 9;
  return y <= surface + 0.125 && y + (hull.height || 0.5625) > surface;
}

export function viewerVehicleState(bot: Bot, entity: Entity) {
  // On modern Java, attach_entity also represents leads. Only a passenger
  // list proves that another entity is seated.
  const attached = valid(entity.vehicle);
  const mount = entity === bot.entity ? viewerMount(bot)
    : attached?.passengers?.some(p => p.id === entity.id) ? attached : null;
  const index = mount?.passengers?.findIndex(p => p.id === entity.id) ?? -1;
  const passengerIds = (entity.passengers ?? []).filter(p => valid(p)).map(p => p.id);
  const name = nameOf(entity);
  const boat = isAnyBoatEntityName(name);
  const keys = boat ? (bot.registry?.entitiesByName?.[name!] as {metadataKeys?: string[]} | undefined)?.metadataKeys : undefined;
  const paddle = (key: string) => {
    const i = keys?.indexOf(key) ?? -1;
    const value: unknown = i >= 0 ? entity.metadata?.[i] : undefined;
    return typeof value === 'boolean' ? value : value === 0 || value === 1 ? !!value : null;
  };
  const pose = boat ? poses.get(bot) : undefined;
  const local = pose && pose.hull === entity
    && Object.is(entity.yaw, pose.nativeYaw) && (!passengerIds.length || passengerIds[0] === bot.entity?.id) ? pose : null;
  const rowing = local !== null && viewerMount(bot) === entity && Date.now() < local.until;
  return {
    yaw: local?.yaw ?? entity.yaw,
    boatWaterPatchVisible: !!(boat && !name?.endsWith('raft') && waterPatch(bot, entity)),
    riding: !!mount, vehicleId: mount?.id ?? null, vehicleType: nameOf(mount),
    seatIndex: index >= 0 ? index : null, passengerIds,
    paddleLeft: rowing || paddle('paddle_left'), paddleRight: rowing || paddle('paddle_right'),
  };
}
