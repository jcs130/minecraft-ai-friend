import { Vec3 } from 'vec3';
import { WATER_BLOCKS } from './fluid-blocks.ts';
import type { Bot } from 'mineflayer';
import { isAnyBoatEntityName } from './boat-entities.ts';
import { observeSentPackets } from './viewer-agent.mjs';

type Entity = Bot['entity'] & { vehicle?: Entity | null; passengers?: Entity[] };
type Heading = { hull: Entity; nativeYaw: number; yaw: number; until: number };
const poses = new WeakMap<Bot, Heading>();
type RiderLook = { hull: Entity; rider: Entity; nativeYaw: number; nativePitch: number; yaw: number; pitch: number };
const looks = new WeakMap<Bot, RiderLook>();
const valid = (e?: Entity | null) => e && e.isValid !== false && Number.isSafeInteger(e.id) && e.id >= 0 ? e : null;
export const viewerMount = (bot: Bot) => valid((bot as Bot & { vehicle?: Entity | null }).vehicle);
const nameOf = (e: Entity | null) => e?.name?.replace(/^minecraft:/, '') || null;

const wireYaw = (degrees: number) => {
  const angle = Math.PI - degrees * Math.PI / 180, turn = 2 * Math.PI;
  return ((angle % turn) + turn) % turn;
};

export function viewerDrivenBoat(bot: Bot) {
  const hull = viewerMount(bot);
  return hull && isAnyBoatEntityName(nameOf(hull))
    && (!hull.passengers?.length || hull.passengers[0]?.id === bot.entity?.id) ? hull : null;
}

// rideDrive sends look directly without mutating Mineflayer's player angles.
// Keep independent rider look (including looking sideways) distinct from hull yaw.
export function viewerRiderLook(bot: Bot) {
  const look = looks.get(bot), rider = bot.entity;
  if (look && look.rider === rider && look.hull === viewerDrivenBoat(bot)
      && Object.is(rider.yaw, look.nativeYaw) && Object.is(rider.pitch, look.nativePitch))
    return { yaw: look.yaw, pitch: look.pitch };
  if (look) looks.delete(bot);
  return { yaw: rider?.yaw, pitch: rider?.pitch };
}

/** Read the packets already sent by the driver. Never write to the server or
 * change Mineflayer's simulation. A server correction supersedes local yaw. */
export function observeViewerVehicles(bot: Bot) {
  const clearLook = () => { looks.delete(bot); };
  const reset = () => { poses.delete(bot); clearLook(); };
  const seats = (p: { entityId: number; passengers?: number[] }) => {
    const look = looks.get(bot);
    if (look && (look.hull !== viewerDrivenBoat(bot)
      || (p.entityId === look.hull.id && p.passengers?.[0] !== look.rider.id))) clearLook();
  };
  const observe = (p: { yaw?: number; x?: number; z?: number }, outgoing: boolean) => {
    const hull = viewerDrivenBoat(bot);
    if (!hull || !Number.isFinite(p?.yaw)) return;
    const moving = outgoing && Math.hypot(p.x! - hull.position.x, p.z! - hull.position.z) > 0.0001;
    poses.set(bot, { hull, nativeYaw: hull.yaw, yaw: wireYaw(p.yaw!),
      until: moving ? Date.now() + 350 : 0 });
  };
  const corrected = (p: { yaw: number }) => observe(p, false);
  const stop = observeSentPackets(bot._client, (name: string, data: unknown) => {
    if (name === 'vehicle_move') observe(data as {yaw?: number}, true);
    if (name !== 'look' && name !== 'position_look') return;
    const hull = viewerDrivenBoat(bot), rider = bot.entity;
    const p = data as { yaw: number; pitch: number };
    if (!hull || !rider || !Number.isFinite(p?.yaw) || !Number.isFinite(p?.pitch)) return;
    looks.set(bot, { hull, rider, nativeYaw: rider.yaw, nativePitch: rider.pitch,
      yaw: wireYaw(p.yaw), pitch: -p.pitch * Math.PI / 180 });
  });
  bot._client.on('vehicle_move', corrected);
  bot._client.on('player_rotation', clearLook);
  bot._client.on('position', clearLook);
  bot._client.on('set_passengers', seats);
  bot.on('dismount', clearLook);
  bot.on('respawn', reset);
  return () => {
    bot.off('respawn', reset);
    bot.off('dismount', clearLook);
    bot._client.off('set_passengers', seats);
    bot._client.off('position', clearLook);
    bot._client.off('player_rotation', clearLook);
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
  const riderLook = entity === bot.entity ? viewerRiderLook(bot) : null;
  return {
    ...(riderLook ?? { yaw: local?.yaw ?? entity.yaw, pitch: entity.pitch }),
    // Send the current head angle on detach too, so delta consumers cannot retain a stale seated turn.
    ...(riderLook ? { headYaw: riderLook.yaw } : {}),
    boatWaterPatchVisible: !!(boat && !name?.endsWith('raft') && waterPatch(bot, entity)),
    riding: !!mount, vehicleId: mount?.id ?? null, vehicleType: nameOf(mount),
    seatIndex: index >= 0 ? index : null, passengerIds,
    paddleLeft: rowing || paddle('paddle_left'), paddleRight: rowing || paddle('paddle_right'),
  };
}
