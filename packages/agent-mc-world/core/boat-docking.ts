import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { isAnyBoatEntityName, isPlainBoatEntityName } from './boat-entities.ts';
import { recoverBoat } from './boat-recovery.ts';
import { nativeBodyBlockedReason } from './body-readiness.ts';
import { nearestHostileWithin, nearestRangedHostileWithin } from './melee.ts';
import { checkAbort, sleep, SkillBlocked, type SkillContext } from './skill-context.ts';
import { dryLanding } from './travel.ts';
import { readWorldIdentity, worldDimensionOf } from './world-scope.ts';

type Boat = Bot['entities'][number];
type Dock = { bank: Vec3; hull: Vec3; until: number };
type Proof = {
  player: Bot['entity']; id: number; uuid?: string; name: string;
  world: string; revision: number; dock?: Dock;
};
export interface ParkedBoatSummary {
  entityId: number;
  name: string;
  at: [number, number, number];
  distance: number;
  loaded: boolean;
}
type ParkedBoatBerth = {
  entityId: number;
  uuid?: string;
  name: string;
  at: [number, number, number];
  world: string;
  revision: number;
  dimension: string;
  atMs: number;
};
const PARKED_BOAT_TTL_MS = 20 * 60_000;
type Ledger = {
  placed: WeakMap<object, Proof>; shared: WeakSet<object>; hurtUntil: number;
  parked: ParkedBoatBerth | null;
};
const books = new WeakMap<Bot, Ledger>();

// No ownership inference from proximity, past rides, an entity number or a waypoint.
// Listen before placement if possible: another rider boarding even briefly invalidates custody.
export function trackBoatPassengers(bot: Bot): void {
  if (books.has(bot) || !bot._client?.on || !bot.on) return;
  const book: Ledger = { placed: new WeakMap(), shared: new WeakSet(), hurtUntil: 0, parked: null };
  books.set(bot, book);
  const passengers = (p: { entityId: number; passengers?: number[] }) => {
    const hull = bot.entities?.[p.entityId];
    if (!hull || !isPlainBoatEntityName(hull.name) || !bot.entity) return;
    if (!Array.isArray(p.passengers) || p.passengers.some(id => id !== bot.entity.id)) {
      book.shared.add(hull);
      book.placed.delete(hull);
      if (book.parked?.entityId === p.entityId) book.parked = null;
    }
  };
  const hurt = (entity: Boat | undefined) => { if (entity && entity === bot.entity) book.hurtUntil = Date.now() + 8_000; };
  const gone = (entity: Boat) => { book.placed.delete(entity); };
  const reset = () => { book.placed = new WeakMap(); book.parked = null; };
  bot._client.on('set_passengers', passengers);
  bot.on('entityHurt', hurt);
  bot.on('entityGone', gone);
  bot.on('death', reset);
  bot.on('respawn', reset);
  bot.once('end', () => {
    bot._client.removeListener('set_passengers', passengers);
    bot.removeListener('entityHurt', hurt);
    bot.removeListener('entityGone', gone);
    bot.removeListener('death', reset);
    bot.removeListener('respawn', reset);
    books.delete(bot);
  });
}

function shared(bot: Bot, hull: Boat): boolean {
  return !Array.isArray(hull.passengers) || hull.passengers.some(p => p !== bot.entity)
    || Object.values(bot.entities).some(e => e !== bot.entity && e?.vehicle === hull);
}

/** Caller must establish one matching new spawn and exactly one item consumed in this same placement. */
export function recordPlacedBoat(bot: Bot, boat: object): void {
  trackBoatPassengers(bot);
  const book = books.get(bot), hull = boat as Boat, world = readWorldIdentity(bot);
  if (!book || !world.key || !bot.entity || !hull.isValid || !Number.isSafeInteger(hull.id)
    || bot.entities[hull.id] !== hull || !isPlainBoatEntityName(hull.name)
    || book.shared.has(hull) || shared(bot, hull)) return;
  book.placed.set(hull, { player: bot.entity, id: hull.id, uuid: hull.uuid, name: hull.name!,
    world: world.key, revision: world.revision });
}

function custody(bot: Bot, hull: Boat, readOnly = false): Proof | undefined {
  const book = books.get(bot), proof = book?.placed.get(hull);
  if (!book || !proof) return;
  const world = readWorldIdentity(bot);
  if (proof.player !== bot.entity || proof.world !== world.key || proof.revision !== world.revision
    || !hull.isValid || bot.entities[proof.id] !== hull || hull.id !== proof.id
    || hull.uuid !== proof.uuid || hull.name !== proof.name || shared(bot, hull)) {
    if (!readOnly) book.placed.delete(hull);
    return;
  }
  return proof;
}

export function clearBoatDock(bot: Bot, boat: object): void {
  const proof = books.get(bot)?.placed.get(boat);
  if (proof) delete proof.dock;
}

/** Remember the last unrecovered boat we personally dismounted, scoped to world/dimension (not ownership). */
export function recordParkedBoat(bot: Bot, boat: object): void {
  trackBoatPassengers(bot);
  let book = books.get(bot);
  if (!book) {
    book = { placed: new WeakMap(), shared: new WeakSet(), hurtUntil: 0, parked: null };
    books.set(bot, book);
  }
  const hull = boat as Boat;
  if (!hull?.position || !Number.isSafeInteger(hull.id) || !isAnyBoatEntityName(hull.name)) return;
  const world = readWorldIdentity(bot);
  if (hull.isValid === false || book.shared.has(hull) || (bot.entities?.[hull.id] && bot.entities[hull.id] !== hull)) return;
  book.parked = {
    entityId: hull.id,
    uuid: hull.uuid,
    name: hull.name!,
    at: [Math.floor(hull.position.x), Math.floor(hull.position.y), Math.floor(hull.position.z)],
    world: world.key ?? '',
    revision: world.revision,
    dimension: worldDimensionOf(bot),
    atMs: Date.now(),
  };
}

export function clearParkedBoat(bot: Bot, entityId?: number): void {
  const book = books.get(bot);
  if (!book?.parked) return;
  if (entityId === undefined || book.parked.entityId === entityId) book.parked = null;
}

export function recentParkedBoat(bot: Bot, maxDistance = 160): ParkedBoatSummary | null {
  const book = books.get(bot);
  const parked = book?.parked;
  if (!parked || !bot.entity?.position) return null;
  if (Date.now() - parked.atMs > PARKED_BOAT_TTL_MS) {
    book.parked = null;
    return null;
  }
  const world = readWorldIdentity(bot);
  const dim = worldDimensionOf(bot);
  if ((parked.world && world.key && parked.world !== world.key)
    || parked.revision !== world.revision
    || parked.dimension !== dim) {
    return null;
  }
  const live = bot.entities?.[parked.entityId];
  let at = parked.at;
  let loaded = false;
  if (live && (live.name !== parked.name || (parked.uuid && live.uuid && parked.uuid !== live.uuid))) {
    // Network ids can be reassigned even within the same world.
    book.parked = null;
    return null;
  }
  if (live && live.isValid !== false && live.position && (!parked.uuid || live.uuid === parked.uuid)) {
    const occupied = (Array.isArray(live.passengers) && live.passengers.some(p => p !== bot.entity))
      || Object.values(bot.entities ?? {}).some(e => e && e !== bot.entity && e.vehicle === live);
    if (occupied) return null;
    at = [Math.floor(live.position.x), Math.floor(live.position.y), Math.floor(live.position.z)];
    parked.at = at;
    loaded = true;
  }
  const dist = Math.hypot(at[0] + 0.5 - bot.entity.position.x, at[2] + 0.5 - bot.entity.position.z);
  // A distant unloaded berth is a search clue. At boarding range the
  // actual entity must be present; a late spawn can still restore the clue.
  if (!Number.isFinite(dist) || dist > maxDistance || (!loaded && dist <= 6)) return null;
  return {
    entityId: parked.entityId,
    name: parked.name,
    at,
    distance: Math.round(dist * 10) / 10,
    loaded,
  };
}

export function verifiedBoatPlacement(bot: Bot, boat: object, readOnly = false): boolean {
  return custody(bot, boat as Boat, readOnly) !== undefined;
}

export function verifiedBoatDock(bot: Bot, boat: object): boolean {
  const hull = boat as Boat;
  const dock = custody(bot, hull)?.dock;
  return !!dock && Date.now() < dock.until && hull.position.distanceTo(dock.hull) <= 2 && dryLanding(bot, dock.bank);
}

/** Remember a confirmed adjacent exit only while aboard. A plain dismount elsewhere stays plain. */
export function noteBoatDock(bot: Bot, boat: object, cell: { x: number; y: number; z: number } | readonly number[]): void {
  const hull = boat as Boat, proof = custody(bot, hull);
  if (!proof) return;
  delete proof.dock;
  if ((bot as Bot & { vehicle?: object }).vehicle !== hull) return;
  const xyz = 'x' in cell ? [cell.x, cell.y, cell.z] : cell;
  if (xyz.length !== 3 || !xyz.every(Number.isSafeInteger)) return;
  const bank = new Vec3(xyz[0], xyz[1], xyz[2]);
  if (!hull.position || hull.position.distanceTo(bank.offset(.5, 0, .5)) > 5 || !dryLanding(bot, bank)) return;
  proof.dock = { bank, hull: hull.position.clone(), until: Date.now() + 45_000 };
}

/** In the caller's dismount action only. No new queue entry or later retry. */
export async function finishBoatDock(bot: Bot, boat: object, ctx: SkillContext): Promise<string | null> {
  const hull = boat as Boat, proof = custody(bot, hull), dock = proof?.dock;
  if (!proof || !dock) return null;
  delete proof.dock;
  checkAbort(ctx);
  const deadline = Math.min(dock.until, Date.now() + 4_500);
  const pickupGuard = () => {
    const book = books.get(bot), feet = bot.entity?.position?.floored();
    return !!book && Date.now() >= book.hurtUntil && !ctx.signal?.aborted && !nativeBodyBlockedReason(bot)
      && !bot.currentWindow && !bot.inventory?.selectedItem
      && !(bot as Bot & { vehicle?: object }).vehicle
      && bot.health > 6 && !(Number(bot.entity.metadata?.[0] ?? 0) & 1)
      && !!feet && dryLanding(bot, dock.bank)
      && !nearestHostileWithin(bot, 8) && !nearestRangedHostileWithin(bot, 16);
  };
  const safeScene = () => Date.now() < deadline && pickupGuard() && custody(bot, hull) === proof
    && (bot.inventory?.emptySlotCount?.() ?? 0) > 0
    && bot.entity.position.floored().distanceTo(dock.bank) <= 2 && hull.position.distanceTo(dock.hull) <= 2
    && dryLanding(bot, bot.entity.position.floored());
  for (let ticks = 0; ticks < 6 && !bot.entity.onGround && safeScene(); ticks++) {
    await sleep(50);
    checkAbort(ctx);
  }
  const safe = () => bot.entity.onGround === true && safeScene();
  if (!safe()) return '靠岸条件已变或尚未确认安全，未自动收船。';
  try {
    return await recoverBoat(bot, proof.id, ctx, { stationaryGuard: safe, pickupGuard });
  } catch (error) {
    checkAbort(ctx);
    if (!(error instanceof SkillBlocked)) throw error;
    return '下船已确认，收船未确认：' + error.message;
  }
}
