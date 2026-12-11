import { onConnectionEnd } from './connection-end.ts';
/** Confirmed temporary support proofs survive action scopes until safe cleanup or explicit promotion. */
import type { Bot } from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { dimensionOf, cellKeyOf, nearLavaAt, solidAt, AIR_NAMES, isReplaceableClutter } from './cell-facts.ts';
import { Aborted, SkillBlocked, checkAbort, sleep, type SkillContext } from './skill-context.ts';
import { breakPermissionNote, digBlock, gotoGoalOnce, walkOnlyPath } from './travel.ts';
import { equipToolFor } from './tools.ts';
import { invSnapshot, PICKUP_SETTLE_MS } from './inventory.ts';
import { zhName } from './names.ts';
import { canSeeBlockAt } from './terrain.ts';
import { interactionBlockVisible } from './perception-sight.ts';
import { isAirState, isStructureVoidState } from './blueprint.ts';
import { isStorageBlock } from './storage-removal.ts';
import { isSpawnAnchorBlock } from './policy.ts';
import type { SiteZone } from './pathfinder-perf.ts';
import { matchingSiteZoneKey, scaffoldBookScope, type ScaffoldBook, type ScaffoldHit, type ScaffoldOwner } from './scaffold-book.ts';
import { readWorldIdentity, worldDimensionOf } from './world-scope.ts';

const { goals } = pathfinderPkg;

interface SupportRecord {
  seq: number;
  generation: number;
  worldRevision: number;
  dimension: string;
  x: number; y: number; z: number;
  name: string;
  stateId: number;
  invalid: string | null;
  reclaimed: boolean;
  promoted: boolean;
}
interface Tracker {
  seq: number; generation: number; scopes: Set<TemporaryScaffoldScope>;
  pending: Map<string, SupportRecord>; reclaiming: boolean; prepared: Set<TemporaryScaffoldProof>;
  lastNotice: string | null;
}
const trackers = new WeakMap<Bot, Tracker>();
const attachedBooks = new WeakMap<Bot, { book: ScaffoldBook; zonesFn?: () => readonly SiteZone[]; owner?: ScaffoldOwner }>();
type ScaffoldPosition = { x: number; y: number; z: number };
const digGuards = new WeakMap<Bot, { record: ScaffoldPosition; ctx: SkillContext; reason: () => string | null }>();
const SCAFFOLD_PACKET_SCOPE = Symbol.for('agent-mc-world.scaffold-packet-scope');
interface ProofState {
  phase: 'prepared' | 'armed' | 'invalid' | 'closed';
  beforeStateId: number; observedStateId?: number; want: string | null; expiresAt: number;
  stillInScope: () => boolean;
}
const proofStates = new WeakMap<TemporaryScaffoldProof, ProofState>();
const AIR = new Set(['air', 'cave_air', 'void_air']);
const LIQUIDS = new Set(['water', 'lava', 'bubble_column']);
const NATURAL_DIRT_ORIGINS = new Set(['dirt', 'coarse_dirt', 'rooted_dirt']);
const NATURAL_GRASS_SPREAD = new Set(['grass_block', 'mycelium', 'podzol']);
const GRAVITY_OR_UNSTABLE_ABOVE = new Set([
  'sand', 'red_sand', 'gravel', 'anvil', 'chipped_anvil', 'damaged_anvil',
  'dragon_egg', 'pointed_dripstone', 'scaffolding', 'suspicious_sand', 'suspicious_gravel',
]);
function isReplaceableScaffoldBefore(name: string): boolean {
  return AIR.has(name) || isReplaceableClutter(name);
}
function isNaturalDirtSpread(prevName: string, nextName: string): boolean {
  return NATURAL_DIRT_ORIGINS.has(prevName) && NATURAL_GRASS_SPREAD.has(nextName);
}
// These are work bounds for a cleanup pass, not a licence to revisit an older coarse ledger.
const PENDING_LIMIT = 2_048;
const PREPARED_LIMIT = 256;
const PROOF_TTL_MS = 30_000;
const RECLAIM_LIMIT = 16;
const RECLAIM_BUDGET_MS = 5_000;
const RECLAIM_MOVE_LIMIT = 64;
const RECLAIM_MOVE_MAX_TARGETS = 24;
const RECLAIM_MOVE_BUDGET_MS = 35_000;
const PERSISTED_CLEANUP_RADIUS = 24;
const PERSISTED_SITE_CLEANUP_RADIUS = 48;
const FACES = [
  [1, 0, 0, 'east', 'west'], [-1, 0, 0, 'west', 'east'],
  [0, 1, 0, 'up', 'down'], [0, -1, 0, 'down', 'up'],
  [0, 0, 1, 'south', 'north'], [0, 0, -1, 'north', 'south'],
] as const;
type ReadBlock = NonNullable<ReturnType<Bot['blockAt']>>;

function scaffoldWorld(bot: Bot): string {
  return readWorldIdentity(bot).key === null ? dimensionOf(bot) : worldDimensionOf(bot);
}

function persistedScope(bot: Bot): string | null {
  const owner = attachedBooks.get(bot)?.owner;
  const nativeWorld = readWorldIdentity(bot).key;
  return owner?.server && owner.account && nativeWorld ? scaffoldBookScope(owner, nativeWorld) : null;
}

/** Recheck after asynchronous movement or equipment changes before altering a support. */
export function captureTemporaryScaffoldScope(bot: Bot): () => boolean {
  const generation = trackers.get(bot)?.generation ?? 0;
  const revision = readWorldIdentity(bot).revision;
  const world = scaffoldWorld(bot);
  const scope = persistedScope(bot);
  return () => generation === (trackers.get(bot)?.generation ?? 0) && revision === readWorldIdentity(bot).revision
    && world === scaffoldWorld(bot) && scope === persistedScope(bot);
}

export function forgetPersistedTemporaryScaffolds(bot: Bot, cells: Iterable<ScaffoldPosition | string>, book?: ScaffoldBook): void {
  const scope = persistedScope(bot);
  if (scope) (book ?? attachedBooks.get(bot)?.book)?.forgetMany(scope, cells);
}

function trackerOf(bot: Bot): Tracker {
  let tracker = trackers.get(bot);
  if (tracker) return tracker;
  tracker = { seq: 0, generation: 0, scopes: new Set(), pending: new Map(), reclaiming: false,
    prepared: new Set(), lastNotice: null };
  trackers.set(bot, tracker);
  const records = (): Set<SupportRecord> => new Set([
    ...tracker!.pending.values(), ...[...tracker!.scopes].flatMap((scope) => scope.records),
  ]);
  const invalidate = (reason: string): void => {
    tracker!.generation++;
    for (const record of records()) record.invalid ??= reason;
    for (const proof of tracker!.prepared) invalidateProof(proof);
  };
  bot.on('respawn', () => invalidate('维度或出生位置已重置'));
  bot.on('spawn', () => invalidate('连接状态已重置'));
  onConnectionEnd(bot, () => invalidate('连接已结束'));
  bot.on('blockUpdate', (_old, next) => {
    if (!next?.position) return;
    const key = cellKeyOf(next.position);
    for (const proof of tracker!.prepared) {
      const state = proofStates.get(proof)!;
      if (Date.now() >= state.expiresAt) { invalidateProof(proof); continue; }
      if (cellKeyOf(proof) !== key) continue;
      if (state.phase === 'prepared' && (next.stateId !== state.beforeStateId
        || (_old && _old.stateId !== next.stateId))) invalidateProof(proof);
      else if (state.phase === 'armed' && state.observedStateId !== undefined && next.stateId !== state.observedStateId) {
        invalidateProof(proof);
      } else if (state.phase === 'armed' && next.stateId !== state.beforeStateId) {
        // The first post-send update can be this placement. Any later replacement
        // before confirmation, even when the original material returns, loses authority.
        if ((state.observedStateId !== undefined && next.stateId !== state.observedStateId)
          || (state.want !== null && next.name !== state.want)) invalidateProof(proof);
        else state.observedStateId = next.stateId;
      }
    }
    for (const record of records()) {
      if (cellKeyOf(record) !== key || next.stateId === record.stateId) continue;
      if (isNaturalDirtSpread(record.name, next.name)) {
        // Natural grass spread onto a temporary dirt scaffold preserves cleanup authority.
        record.name = next.name;
        record.stateId = next.stateId;
      } else {
        record.invalid ??= '方块在放置后发生变化';
      }
    }
    const attached = attachedBooks.get(bot)?.book;
    const scope = persistedScope(bot);
    if (attached && scope) {
      const entry = attached.at(scope, next.position.x, next.position.y, next.position.z);
      if (entry && (next.stateId !== entry.stateId || next.name !== entry.name)) {
        if (isNaturalDirtSpread(entry.name, next.name)) {
          attached.note(scope, next.position.x, next.position.y, next.position.z, next.name, next.stateId, entry.site);
        } else {
          attached.forget(scope, next.position.x, next.position.y, next.position.z);
        }
      }
    }
  });
  bot.on('chunkColumnUnload', (corner) => {
    for (const proof of tracker!.prepared) {
      if (Math.floor(proof.x / 16) === Math.floor(corner.x / 16)
        && Math.floor(proof.z / 16) === Math.floor(corner.z / 16)) invalidateProof(proof);
    }
    for (const record of records()) {
      if (Math.floor(record.x / 16) === Math.floor(corner.x / 16)
        && Math.floor(record.z / 16) === Math.floor(corner.z / 16)) record.invalid ??= '区块已卸载，无法确认方块连续性';
    }
  });
  return tracker;
}

/** The proof is created before an asynchronous temporary placement and belongs to this bot instance. */
export interface TemporaryScaffoldProof {
  readonly bot: Bot;
  readonly generation: number;
  readonly dimension: string;
  readonly scopes: readonly TemporaryScaffoldScope[];
  readonly x: number; readonly y: number; readonly z: number;
}
export function prepareTemporaryScaffoldPlacement(bot: Bot, before: ReadBlock | null): TemporaryScaffoldProof | null {
  if (!before || !isReplaceableScaffoldBefore(before.name) || !Number.isInteger(before.stateId)) return null;
  const tracker = trackerOf(bot);
  for (const prior of tracker.prepared) if (Date.now() >= proofStates.get(prior)!.expiresAt) invalidateProof(prior);
  if (tracker.prepared.size >= PREPARED_LIMIT) invalidateProof(tracker.prepared.values().next().value!);
  const proof = { bot, generation: tracker.generation, dimension: scaffoldWorld(bot), scopes: [...tracker.scopes],
    x: before.position.x, y: before.position.y, z: before.position.z };
  proofStates.set(proof, { phase: 'prepared', beforeStateId: before.stateId, want: null,
    expiresAt: Date.now() + PROOF_TTL_MS, stillInScope: captureTemporaryScaffoldScope(bot) });
  tracker.prepared.add(proof);
  return proof;
}

function invalidateProof(proof: TemporaryScaffoldProof): void {
  const state = proofStates.get(proof);
  if (state) state.phase = 'invalid';
  trackers.get(proof.bot)?.prepared.delete(proof);
}

export function closeTemporaryScaffoldPlacement(proof: TemporaryScaffoldProof | null): void {
  if (!proof) return;
  const state = proofStates.get(proof);
  if (state) state.phase = 'closed';
  trackers.get(proof.bot)?.prepared.delete(proof);
}

export function hasPreparedTemporaryScaffoldPlacement(bot: Bot, at: { x: number; y: number; z: number }): boolean {
  for (const proof of trackers.get(bot)?.prepared ?? []) {
    const state = proofStates.get(proof)!;
    if (Date.now() >= state.expiresAt || !state.stillInScope()) { invalidateProof(proof); continue; }
    if (state.phase === 'prepared' && cellKeyOf(proof) === cellKeyOf(at)) return true;
  }
  return false;
}

/** Call after all awaited preflight/look work, immediately before native placement sends its packet. */
export function armTemporaryScaffoldPlacement(bot: Bot, at: { x: number; y: number; z: number }, want: string | null = null): number {
  const tracker = trackers.get(bot);
  if (!tracker) return 0;
  const now = bot.blockAt(new Vec3(at.x, at.y, at.z));
  let armed = 0;
  for (const proof of tracker.prepared) {
    if (cellKeyOf(proof) !== cellKeyOf(at)) continue;
    const state = proofStates.get(proof)!;
    if (state.phase !== 'prepared') continue;
    if (Date.now() >= state.expiresAt || !state.stillInScope()
      || !now || !isReplaceableScaffoldBefore(now.name) || now.stateId !== state.beforeStateId) { invalidateProof(proof); continue; }
    state.phase = 'armed'; state.want = want; armed++;
  }
  return armed;
}

/** Only confirmed air-to-support placements explicitly marked temporary acquire cleanup authority. */
export function recordTemporaryScaffold(bot: Bot, proof: TemporaryScaffoldProof | null, placed: ReadBlock): void {
  if (!proof || proof.bot !== bot) return;
  const state = proofStates.get(proof);
  const authorised = state?.phase === 'armed' && Date.now() < state.expiresAt && state.stillInScope();
  closeTemporaryScaffoldPlacement(proof);
  if (!authorised || (state!.want !== null && state!.want !== placed.name)
    || AIR.has(placed.name) || placed.name === 'ladder'
    || placed.boundingBox !== 'block'
    || !Number.isInteger(placed.stateId)) return;
  if (proof.x !== placed.position.x || proof.y !== placed.position.y || proof.z !== placed.position.z) return;
  const tracker = trackerOf(bot);
  if (proof.generation !== tracker.generation || proof.dimension !== scaffoldWorld(bot)) return;
  const record: SupportRecord = {
    seq: ++tracker.seq, generation: tracker.generation, worldRevision: readWorldIdentity(bot).revision, dimension: proof.dimension,
    x: placed.position.x, y: placed.position.y, z: placed.position.z,
    name: placed.name, stateId: placed.stateId, invalid: null, reclaimed: false, promoted: false,
  };
  const key = `${record.dimension}:${cellKeyOf(record)}`;
  const previous = tracker.pending.get(key);
  if (previous && !previous.invalid && previous.generation === record.generation && previous.worldRevision === record.worldRevision
    && previous.stateId === record.stateId && previous.name === record.name) {
    for (const scope of proof.scopes) if (!scope.finished && tracker.scopes.has(scope)
      && !scope.records.includes(previous)) scope.records.push(previous);
    return;
  }
  tracker.pending.set(key, record);
  if (tracker.pending.size > PENDING_LIMIT) {
    const oldest = tracker.pending.values().next().value as SupportRecord;
    oldest.invalid ??= '临时台账容量已满，无法继续确认连续性';
    tracker.pending.delete(`${oldest.dimension}:${cellKeyOf(oldest)}`);
  }
  for (const scope of proof.scopes) if (!scope.finished && tracker.scopes.has(scope)) scope.records.push(record);
  const attached = attachedBooks.get(bot);
  const scope = persistedScope(bot);
  if (attached && scope) {
    const zones = attached.zonesFn?.() ?? [];
    const siteKey = zones.length > 0
      ? matchingSiteZoneKey(zones, record.x, record.y, record.z, 3)
      : null;
    attached.book.note(scope, record.x, record.y, record.z, record.name, record.stateId, siteKey);
  }
}

/** 将持久化临时垫脚账本挂载到当前 bot，确认放置/改建/拆除时同步落盘。 */
export function attachTemporaryScaffoldBook(
  bot: Bot,
  book: ScaffoldBook,
  zonesFn?: () => readonly SiteZone[],
  owner?: ScaffoldOwner,
): void {
  attachedBooks.set(bot, { book, zonesFn, owner });
  trackerOf(bot);
}

/** Only strict proofs from this bot instance are exposed; unknown historical placements are absent. */
export function pendingTemporaryScaffolds(bot: Bot): ReadonlyArray<{
  x: number; y: number; z: number; dimension: string; name: string; invalid: string | null;
}> {
  return [...(trackers.get(bot)?.pending.values() ?? [])].map(({ x, y, z, dimension, name, invalid }) =>
    ({ x, y, z, dimension, name, invalid }));
}

function currentSupport(bot: Bot, at: { x: number; y: number; z: number }): SupportRecord | null {
  const tracker = trackers.get(bot);
  if (!tracker?.pending.size) return null;
  const record = tracker.pending.get(`${scaffoldWorld(bot)}:${cellKeyOf(at)}`);
  return record && !record.invalid && !record.reclaimed && !record.promoted
    && record.generation === tracker.generation && record.worldRevision === readWorldIdentity(bot).revision ? record : null;
}

/** Movement planning may consult the proven cell without loading the block again. */
export function isTemporaryScaffoldCell(bot: Bot, at: { x: number; y: number; z: number }): boolean {
  return currentSupport(bot, at) !== null;
}

/** Match confirmed temporary work by current cell and block state, never by material name alone. */
export function isTemporaryScaffoldBlock(bot: Bot, block: ReadBlock): boolean {
  const record = currentSupport(bot, block.position);
  return !!record && record.stateId === block.stateId && record.name === block.name;
}

export function isPersistedTemporaryScaffoldBlock(bot: Bot, block: ReadBlock, book?: ScaffoldBook): boolean {
  const scope = persistedScope(bot);
  if (!scope) return false;
  const { x, y, z } = block.position;
  const entry = (book ?? attachedBooks.get(bot)?.book)?.at(scope, x, y, z);
  return entry?.name === block.name && entry.stateId === block.stateId;
}

/** Reuse the native placement proof on an already connected host-owned Mineflayer bot. */
export function borrowTemporaryScaffoldTracker(bot: Bot) {
  return {
    prepare(before: ReadBlock | null) {
      const proof = prepareTemporaryScaffoldPlacement(bot, before);
      if (!proof) return null;
      return {
        confirm(placed: ReadBlock) { recordTemporaryScaffold(bot, proof, placed); },
        close() { closeTemporaryScaffoldPlacement(proof); },
      };
    },
    hasPrepared(at: { x: number; y: number; z: number }) { return hasPreparedTemporaryScaffoldPlacement(bot, at); },
    arm(at: { x: number; y: number; z: number }, want: string) { armTemporaryScaffoldPlacement(bot, at, want); },
    isSupportCell(at: { x: number; y: number; z: number }) { return isTemporaryScaffoldCell(bot, at); },
    isSupport(block: ReadBlock) { return isTemporaryScaffoldBlock(bot, block); },
  };
}

/** Bounded, freshly checked housekeeping facts. Read-only: no digging, navigation or promotion. */
export function temporaryScaffoldReadout(bot: Bot, limit = 6, book?: ScaffoldBook | null): string {
  const tracker = trackers.get(bot);
  const dim = scaffoldWorld(bot);
  const revision = readWorldIdentity(bot).revision;
  const pending = [...(tracker?.pending.values() ?? [])].filter(record =>
    record.dimension === dim && record.worldRevision === revision && record.generation === tracker?.generation);
  const scope = persistedScope(bot);
  const pos = bot.entity?.position;
  const distance = (r: { x: number; y: number; z: number; dimension?: string }): number =>
    (r.dimension && r.dimension !== dim) ? Infinity
      : pos ? Math.hypot(r.x + .5 - pos.x, r.y + .5 - pos.y, r.z + .5 - pos.z) : Infinity;
  const liveKeys = new Set(pending.map((r) => `${r.dimension}:${cellKeyOf(r)}`));
  const persistedExtra = (scope ? book?.list(scope) ?? [] : [])
    .filter((entry) => !liveKeys.has(`${dim}:${cellKeyOf(entry)}`))
    .sort((a, b) => distance(a) - distance(b));
  if (!pending.length && persistedExtra.length === 0) {
    return '临时垫脚：本连接没有待清理记录；不代表历史工地已清理。';
  }
  if (!pending.length && persistedExtra.length > 0) {
    const sample = persistedExtra.slice(0, 4).map((e) => `(${e.x},${e.y},${e.z}) ${e.name}`).join('；');
    return `临时垫脚：本连接无新增记录，另有持久化待核验垫脚 ${persistedExtra.length} 块（如 ${sample}）。用 cleanup 可安全走过去逐一核验清理。`;
  }
  pending.sort((a, b) => distance(a) - distance(b) || b.seq - a.seq);
  const ctx = { aborted: () => false } as SkillContext;
  const shown = pending.slice(0, Math.max(1, Math.min(12, limit))).map(record => {
    const reason = retainedReason(bot, record, ctx);
    return `${record.dimension}(${record.x},${record.y},${record.z}) ${record.name}：${reason ?? '当前可尝试清理，动手前仍会复核'}`;
  });
  const persistedNote = persistedExtra.length > 0
    ? `；另有历史待核验垫脚 ${persistedExtra.length} 块` : '';
  return `临时垫脚待处理 ${pending.length} 块：${shown.join('；')}`
    + (pending.length > shown.length ? `；另 ${pending.length - shown.length} 块` : '')
    + persistedNote
    + '。安全收尾时用 cleanup；够不到会尝试安全走近，不能拆脚下、承重或无权破坏的方块。';
}

/** A trailing report or observation must not suppress cleanup after the final construction/travel step. */
export function scaffoldCleanupCheckpoint(steps: readonly { skill: string; walkOnly?: boolean; dryRun?: boolean; temporary?: boolean; text?: string }[], index: number): boolean {
  const step = steps[index];
  return !!step && ['goto', 'find', 'surface', 'build', 'collect', 'land'].includes(step.skill)
    && !(step.skill === 'build' && step.temporary)
    && !(step.skill === 'goto' && step.walkOnly) && !steps.some(s => s.dryRun)
    && steps.slice(index + 1).every(s => ['look', 'probe', 'observe', 'gesture'].includes(s.skill)
      || (s.skill === 'chat' && !s.text?.startsWith('/')));
}

/** An explicit building or reusable-route intention permanently removes cleanup authority. */
export function promoteTemporaryScaffold(bot: Bot, cells: Iterable<{ x: number; y: number; z: number } | string>): number {
  const tracker = trackers.get(bot);
  const dim = scaffoldWorld(bot);
  const cellList = [...cells];
  forgetPersistedTemporaryScaffolds(bot, cellList);
  if (!tracker) return 0;
  let promoted = 0;
  for (const cell of cellList) {
    const key = `${dim}:${typeof cell === 'string' ? cell : cellKeyOf(cell)}`;
    const record = tracker.pending.get(key);
    if (!record) continue;
    record.promoted = true;
    tracker.pending.delete(key);
    promoted++;
  }
  return promoted;
}

export interface TemporaryScaffoldScope {
  readonly bot: Bot;
  readonly records: SupportRecord[];
  finished: boolean;
}
export function beginTemporaryScaffold(bot: Bot): TemporaryScaffoldScope {
  const scope: TemporaryScaffoldScope = { bot, records: [], finished: false };
  trackerOf(bot).scopes.add(scope);
  return scope;
}
export function temporaryScaffoldScopeCount(bot: Bot): number {
  return trackers.get(bot)?.scopes.size ?? 0;
}
export function closeTemporaryScaffold(scope: TemporaryScaffoldScope): void {
  scope.finished = true;
  trackers.get(scope.bot)?.scopes.delete(scope);
}

/** Any confirmed in-memory or persisted temporary scaffold cell at `at`. */
export function isAnyTemporaryScaffoldCell(
  bot: Bot,
  at: { x: number; y: number; z: number },
  ctx?: Pick<SkillContext, 'scaffolds'>,
): boolean {
  if (isTemporaryScaffoldCell(bot, at)) return true;
  const scope = persistedScope(bot);
  return Boolean(scope && ctx?.scaffolds?.at(scope, at.x, at.y, at.z));
}

const FACILITY_SUPPORT_BLOCKS = new Set([
  'crafting_table', 'furnace', 'blast_furnace', 'smoker', 'anvil', 'chipped_anvil', 'damaged_anvil',
  'brewing_stand', 'enchanting_table', 'smithing_table', 'stonecutter', 'grindstone', 'loom',
  'cartography_table', 'lectern', 'campfire', 'soul_campfire', 'composter', 'cauldron', 'beacon',
  'jukebox', 'note_block',
]);

function isSupportedFacility(name: string): boolean {
  return isStorageBlock(name) || isSpawnAnchorBlock(name) || FACILITY_SUPPORT_BLOCKS.has(name)
    || name.endsWith('_bed') || name.endsWith('_shulker_box');
}

function blockAboveNeedsSupport(neighbour: ReadBlock): boolean {
  const n = neighbour.name;
  if (GRAVITY_OR_UNSTABLE_ABOVE.has(n) || n.endsWith('_concrete_powder')) return true;
  if (isSupportedFacility(n)) return true;
  if (neighbour.boundingBox !== 'block') return true;
  return n.endsWith('_door') || n.endsWith('_bed') || n.endsWith('_banner') || n.endsWith('_sign')
    || n.endsWith('_carpet') || n.endsWith('_pressure_plate') || n === 'cake' || n === 'flower_pot';
}

function structuralSafetyReason(
  bot: Bot,
  at: { x: number; y: number; z: number },
  ctx: SkillContext,
  block: ReadBlock,
  isBlueprintSolid?: (x: number, y: number, z: number) => boolean,
  options?: { allowUnderBlueprintSolid?: boolean; ignoreSelfFooting?: boolean; allowBambooScaffolding?: boolean },
): string | null {
  if (block.name === 'scaffolding') {
    const above = options?.allowBambooScaffolding ? bot.blockAt(new Vec3(at.x, at.y + 1, at.z)) : null;
    if (!options?.allowBambooScaffolding || !above || !AIR.has(above.name)) {
      return '竹脚手架可能整柱坍塌，请显式指定本连接自建的整柱';
    }
  }
  if (isBlueprintSolid?.(at.x, at.y, at.z)) return '位于已绑定蓝图结构格内，保留';
  for (const [dx, dy, dz, direction, back] of FACES) {
    const neighbour = bot.blockAt(new Vec3(at.x + dx, at.y + dy, at.z + dz));
    if (!neighbour) return '相邻方块未加载，无法确认支撑关系';
    if (LIQUIDS.has(neighbour.name) || neighbour.getProperties().waterlogged === true) {
      return '相邻仍有液体，清理可能放出水或岩浆';
    }
    if (dy === 1 && !AIR.has(neighbour.name)) {
      if (isSupportedFacility(neighbour.name)) {
        return `上方承托着${zhName(neighbour.name)}，不能拆底造成悬空，请先移走或回收该设施`;
      }
      // In blueprint cleanup mode, a temporary dirt bridge directly under a finished non-gravity
      // solid blueprint block (e.g. overhanging roof eave / stairs / wall) is safe to dismantle!
      if (options?.allowUnderBlueprintSolid && isBlueprintSolid?.(at.x, at.y + 1, at.z)
        && !isTemporaryScaffoldCell(bot, { x: at.x, y: at.y + 1, z: at.z })
        && !blockAboveNeedsSupport(neighbour)) {
        continue;
      }
      return '上方仍有承重方块或依附物';
    }
    if (dy === 0 && sideAttached(neighbour, direction, back)) return '侧面仍有梯子或其他依附结构';
    if (dy === -1 && ceilingAttached(neighbour)) return '下方仍有悬挂依附结构';
  }
  for (const entity of [bot.entity, ...Object.values(bot.entities ?? {})]) {
    if (!entity?.position) continue;
    const p = entity.position;
    const halfWidth = (entity.width ?? 0.6) / 2;
    if (['item_frame', 'glow_item_frame', 'painting', 'leash_knot'].includes(entity.name ?? '')
      && Math.abs(p.x - (at.x + .5)) < 1.5 + halfWidth
      && Math.abs(p.z - (at.z + .5)) < 1.5 + halfWidth
      && Math.abs(p.y - (at.y + .5)) < 1.5 + (entity.height ?? 1) / 2) return '附近仍有物品展示框或其他悬挂实体';
    if (entity !== bot.entity && entity.type !== 'player' && entity.type !== 'mob') continue;
    if (options?.ignoreSelfFooting && entity === bot.entity) continue;
    if (p.x + halfWidth > at.x && p.x - halfWidth < at.x + 1
      && p.z + halfWidth > at.z && p.z - halfWidth < at.z + 1
      && p.y >= at.y && p.y <= at.y + 1.6) return '仍在实体脚下或身位内';
  }
  return null;
}

function retainedReason(
  bot: Bot,
  record: SupportRecord,
  ctx: SkillContext,
  isBlueprintSolid?: (x: number, y: number, z: number) => boolean,
  safetyOptions?: { allowUnderBlueprintSolid?: boolean; ignoreSelfFooting?: boolean; allowBambooScaffolding?: boolean },
): string | null {
  const tracker = trackerOf(bot);
  if (record.invalid) return record.invalid;
  if (record.generation !== tracker.generation || record.worldRevision !== readWorldIdentity(bot).revision
    || record.dimension !== scaffoldWorld(bot)) return '维度或连接已变化';
  if (record.promoted) return '明确保留为建筑或可复用通路';
  if (ctx.intended?.has(cellKeyOf(record))) {
    promoteTemporaryScaffold(bot, [record]);
    return '任务有意保留的落点';
  }
  const block = bot.blockAt(new Vec3(record.x, record.y, record.z));
  if (!block || ((block.stateId !== record.stateId || block.name !== record.name)
    && !isNaturalDirtSpread(record.name, block.name))) return '当前方块身份未确认';
  const unsafe = structuralSafetyReason(bot, record, ctx, block, isBlueprintSolid, safetyOptions);
  if (unsafe) return unsafe;
  if (!bot.canDigBlock(block)) return '当前安全站位够不到';
  if (!canSeeBlockAt(bot, record) || !interactionBlockVisible(bot, record)) return '当前安全站位看不见';
  return null;
}

function persistedRetainedReason(
  bot: Bot,
  entry: ScaffoldHit,
  ctx: SkillContext,
  isBlueprintSolid: (x: number, y: number, z: number) => boolean,
  safetyOptions?: { allowUnderBlueprintSolid?: boolean; ignoreSelfFooting?: boolean; allowBambooScaffolding?: boolean },
): string | null {
  const dim = dimensionOf(bot);
  const scope = persistedScope(bot);
  const active = scope ? ctx.scaffolds?.at(scope, entry.x, entry.y, entry.z) : null;
  if (!active || active.at !== entry.at || active.stateId !== entry.stateId || active.name !== entry.name) {
    return '持久垫脚记录已变化或失效';
  }
  if (ctx.intended?.has(cellKeyOf(entry))) {
    forgetPersistedTemporaryScaffolds(bot, [entry], ctx.scaffolds);
    return '任务有意保留的落点';
  }
  if (ctx.works?.has(dim, entry.x, entry.y, entry.z)) {
    forgetPersistedTemporaryScaffolds(bot, [entry], ctx.scaffolds);
    return '属于已登记成果';
  }
  if (isBlueprintSolid(entry.x, entry.y, entry.z)) return '位于已绑定蓝图结构格内，保留';
  const block = bot.blockAt(new Vec3(entry.x, entry.y, entry.z));
  if (!block) return '区块未加载';
  if ((block.stateId !== entry.stateId || block.name !== entry.name) && !isNaturalDirtSpread(entry.name, block.name)) {
    forgetPersistedTemporaryScaffolds(bot, [entry], ctx.scaffolds);
    return '当前方块已变化或已空';
  }
  if (block.boundingBox !== 'block' || LIQUIDS.has(block.name) || block.name === 'ladder') return '非实心临时支撑';
  if (isStorageBlock(block.name) || isSpawnAnchorBlock(block.name)
    || block.name.endsWith('_bed') || block.name.endsWith('_door') || block.name.endsWith('_fence_gate')) {
    return '保留功能设施或建筑构件';
  }
  const perm = breakPermissionNote(bot, block);
  if (perm) return perm;
  const unsafe = structuralSafetyReason(bot, entry, ctx, block, isBlueprintSolid, safetyOptions);
  if (unsafe) return unsafe;
  if (!bot.canDigBlock(block)) return '当前安全站位够不到';
  if (!canSeeBlockAt(bot, entry) || !interactionBlockVisible(bot, entry)) return '当前安全站位看不见';
  return null;
}

function sideAttached(block: ReadBlock, direction: string, back: string): boolean {
  const properties = block.getProperties() as Record<string, unknown>;
  if (['vine', 'glow_lichen', 'sculk_vein'].includes(block.name)) return properties[back] === true;
  if (block.name.endsWith('_wall_hanging_sign')) return true;
  const facingSupport = block.name === 'ladder' || block.name === 'tripwire_hook'
    || /wall_(?:torch|sign|banner)$|wall_fan$/.test(block.name);
  const wallMount = (block.name === 'lever' || block.name.endsWith('_button'))
    && (properties.face === 'wall' || properties.face === undefined);
  return (facingSupport || wallMount) && (properties.facing === undefined || properties.facing === direction);
}

function ceilingAttached(block: ReadBlock): boolean {
  const properties = block.getProperties() as Record<string, unknown>;
  return block.name.endsWith('_hanging_sign') || block.name === 'hanging_roots'
    || block.name === 'spore_blossom' || (block.name.endsWith('lantern') && properties.hanging === true)
    || (block.name === 'chain' && properties.axis === 'y')
    || (block.name === 'pointed_dripstone' && properties.vertical_direction === 'down')
    || ((block.name === 'lever' || block.name.endsWith('_button')) && properties.face === 'ceiling');
}

/** Called by the confirmed-dig wrapper after its awaited preflight, before starting native digging. */
export function assertTemporaryScaffoldDigSafe(bot: Bot, block: ReadBlock): void {
  const guard = digGuards.get(bot);
  if (!guard || cellKeyOf(block.position) !== cellKeyOf(guard.record)) return;
  checkAbort(guard.ctx);
  const reason = guard.reason();
  if (reason) throw new SkillBlocked(`临时垫脚清理前再次核验未通过：${reason}`);
}

export async function digWithTemporaryScaffoldGuard(bot: Bot, block: ReadBlock, ctx: SkillContext,
  reason: () => string | null): Promise<void> {
  const blocked = reason();
  if (blocked) throw new SkillBlocked(`临时垫脚清理前再次核验未通过：${blocked}`);
  const stillInScope = captureTemporaryScaffoldScope(bot);
  const client = bot._client;
  const write = client?.write;
  const target = cellKeyOf(block.position);
  const defersPackets = Array.isArray((bot as Bot & { _deferredWrites?: unknown[] })._deferredWrites);
  let armed = true;
  let interceptedStart = false;
  let startSent = false;
  // Mineflayer aims and may wait for a client tick after its own preflights.
  // Guard the last synchronous dispatch without changing its dig face or timing.
  const guardedWrite: typeof client.write = function (this: typeof client, name, packet) {
    if (armed && name === 'block_dig' && packet?.location && cellKeyOf(packet.location) === target) {
      const isStart = packet.status === 0;
      if (isStart) {
        interceptedStart = true;
        assertTemporaryScaffoldDigSafe(bot, block);
      }
      else if (!stillInScope()) return;
      const guard = {
        canSend: () => stillInScope() && (isStart ? !ctx.aborted() && !reason() : startSent),
        sent: () => { if (isStart) startSent = true; },
      };
      if (defersPackets) Object.defineProperty(packet, SCAFFOLD_PACKET_SCOPE, { value: guard });
      else {
        if (!guard.canSend()) return;
        write.call(this, name, packet);
        guard.sent();
        return;
      }
    }
    return write.call(this, name, packet);
  };
  digGuards.set(bot, { record: block.position, ctx, reason });
  if (typeof write === 'function') client.write = guardedWrite;
  try {
    await digBlock(bot, block, ctx);
    if (!stillInScope()) throw new SkillBlocked('清理期间世界或连接已变化');
    if (interceptedStart && !startSent) throw new SkillBlocked('临时垫脚的原生开挖包未发出，保留记录');
  } finally {
    armed = false;
    if (client?.write === guardedWrite) client.write = write;
    digGuards.delete(bot);
  }
}

/** Collapse only a proven, isolated bamboo tower from outside its footprint. */
export async function reclaimBambooTower(bot: Bot, ctx: SkillContext,
  tower: { base: [number, number, number]; height: number }, dryRun = false): Promise<string> {
  const [x, y, z] = tower.base;
  const top = y + tower.height;
  const cells = Array.from({ length: tower.height }, (_, i) => new Vec3(x, y + i, z));
  const at = new Vec3(x, y, z);
  const base = currentSupport(bot, at);
  const dryGrounded = () => {
    const self = bot.entity as Bot['entity'] & { isInWater?: boolean; isInLava?: boolean };
    return self?.onGround === true && !self.isInWater && !self.isInLava;
  };
  const reason = (): string | null => {
    if (!base || base.name !== 'scaffolding' || currentSupport(bot, at) !== base) return '柱脚缺少本连接的临时放置证据';
    if (!dryGrounded()) return '请先在柱外稳定落地';
    const boundary = bot.blockAt(new Vec3(x, top, z));
    const floor = bot.blockAt(new Vec3(x, y - 1, z));
    if (!boundary || !AIR.has(boundary.name)) return '柱顶上方未确认留空';
    if (!floor || floor.name === 'scaffolding' || floor.boundingBox !== 'block'
      || LIQUIDS.has(floor.name) || floor.getProperties().waterlogged === true) return '无法确认这是独立柱脚';
    for (const cell of cells) {
      const block = bot.blockAt(cell);
      if (!block || block.name !== 'scaffolding' || !isTemporaryScaffoldBlock(bot, block)
        || block.getProperties().waterlogged === true) return '整柱缺少连续的自建证据，或脚手架已经变化';
      for (const [dx, dy, dz, direction, back] of FACES) {
        if (dy !== 0) continue;
        const side = bot.blockAt(cell.offset(dx, dy, dz));
        if (!side || side.name === 'scaffolding' || LIQUIDS.has(side.name)
          || side.getProperties().waterlogged === true || sideAttached(side, direction, back)) return '柱侧未加载、接液体或与其他结构相连';
      }
    }
    for (const entity of [bot.entity, ...Object.values(bot.entities ?? {})]) {
      if (!entity?.position) continue;
      const p = entity.position;
      const half = (entity.width ?? 0.6) / 2;
      if (p.x + half >= x && p.x - half <= x + 1 && p.z + half >= z && p.z - half <= z + 1
        && p.y + (entity.height ?? 1.8) >= y && p.y <= top + 1) return '柱内或柱顶仍有实体';
    }
    const block = bot.blockAt(at);
    return block && bot.canDigBlock(block) && canSeeBlockAt(bot, at) && interactionBlockVisible(bot, at) ? null : '当前站位够不到或看不见柱脚';
  };
  checkAbort(ctx);
  const blocked = reason();
  if (dryRun) return blocked ? `未动工，不能拆除脚手架：${blocked}` : `未动工，已核验独立自建脚手架 ${tower.height} 格`;
  if (blocked || !base) throw new SkillBlocked(`未拆脚手架：${blocked ?? '柱脚身份未确认'}`);
  digGuards.set(bot, { record: base, ctx, reason });
  try { await digBlock(bot, bot.blockAt(at)!, ctx); }
  finally { digGuards.delete(bot); }
  const clear = () => cells.every(cell => {
    const block = bot.blockAt(cell);
    return block !== null && AIR.has(block.name);
  });
  const deadline = Date.now() + 1_500;
  while (!clear() && Date.now() < deadline) {
    checkAbort(ctx);
    await sleep(100);
  }
  checkAbort(ctx);
  if (!clear()) throw new SkillBlocked('底座已操作，整柱消失尚未确认；先检查原址，勿重复拆或推断已回收');
  const tracker = trackerOf(bot);
  for (const cell of cells) tracker.pending.delete(`${base.dimension}:${cellKeyOf(cell)}`);
  return `从柱外只挖了底座，已复读确认 ${tower.height} 格竹脚手架拆除；掉落回收需单独核对`;
}

export interface ReclaimScaffoldOptions {
  /** 允许用只走路模式（禁挖/禁垫新块）接近较远或遮挡的待清理垫脚。 */
  move?: boolean;
  /** 若当前直接站在待清理垫脚柱顶，先安全挪到旁边地面再从上往下拆。 */
  stepOff?: boolean;
  /** 同时核验并清理持久化账本中跨重连/卸载留存的同维度自建垫脚。 */
  includePersisted?: boolean;
  /** 允许拆除已成型蓝图非重力实块正下方的临时参照桥（如屋檐底泥土桥）。 */
  allowUnderBlueprintSolid?: boolean;
  /** 仅在显式 cleanup 时允许从顶向下拆除上方为空的竹脚手架单格。 */
  allowBambooScaffolding?: boolean;
  siteKey?: string;
  maxRadius?: number;
  maxMoveTargets?: number;
}

function makeBlueprintSolidChecker(ctx: SkillContext): (x: number, y: number, z: number) => boolean {
  const desk = ctx.blueprints?.();
  if (!desk) return () => false;
  const bound: Array<{
    minX: number; minY: number; minZ: number;
    maxX: number; maxY: number; maxZ: number;
    layers: string[][][];
  }> = [];
  for (const key of desk.keys()) {
    const site = desk.get(key);
    if (!site?.anchor) continue;
    const [ax, ay, az] = site.anchor;
    const [sx, sy, sz] = site.blueprint.size_xyz;
    bound.push({
      minX: ax, minY: ay, minZ: az,
      maxX: ax + sx - 1, maxY: ay + sy - 1, maxZ: az + sz - 1,
      layers: site.blueprint.layers,
    });
  }
  if (bound.length === 0) return () => false;
  return (x, y, z) => {
    for (const b of bound) {
      if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) continue;
      if (y === b.minY - 1) {
        const baseState = b.layers[0]?.[z - b.minZ]?.[x - b.minX];
        if (baseState && !isAirState(baseState) && !isStructureVoidState(baseState)) return true;
        continue;
      }
      if (y < b.minY || y > b.maxY) continue;
      const state = b.layers[y - b.minY]?.[z - b.minZ]?.[x - b.minX];
      if (state && !isAirState(state) && !isStructureVoidState(state)) return true;
    }
    return false;
  };
}

/** 若角色当前站在待拆垫脚柱顶，先在只走路模式下横向挪到旁边实心落脚，打破顶部承重死锁。 */
async function stepOffScaffoldColumn(
  bot: Bot,
  ctx: SkillContext,
  candidateKeys: ReadonlySet<string>,
): Promise<boolean> {
  const p = bot.entity?.position;
  if (!p || !(bot as { pathfinder?: unknown }).pathfinder) return false;
  const feet = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
  const standingOnCandidate = candidateKeys.has(cellKeyOf({ x: feet.x, y: feet.y - 1, z: feet.z }))
    || candidateKeys.has(cellKeyOf(feet));
  if (!standingOnCandidate) return false;
  for (let radius = 1; radius <= 3; radius++) {
    for (const dy of [0, -1, 1, -2, -3]) {
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== radius) continue;
          const spot = { x: feet.x + dx, y: feet.y + dy, z: feet.z + dz };
          const below = { x: spot.x, y: spot.y - 1, z: spot.z };
          if (candidateKeys.has(cellKeyOf(spot)) || candidateKeys.has(cellKeyOf(below))) continue;
          const feetBlk = bot.blockAt(new Vec3(spot.x, spot.y, spot.z));
          const headBlk = bot.blockAt(new Vec3(spot.x, spot.y + 1, spot.z));
          if (!feetBlk || !headBlk || !AIR_NAMES.has(feetBlk.name) || !AIR_NAMES.has(headBlk.name)) continue;
          if (!solidAt(bot, below)) continue;
          const belowBlk = bot.blockAt(new Vec3(below.x, below.y, below.z));
          if (!belowBlk || LIQUIDS.has(belowBlk.name)) continue;
          if (nearLavaAt(bot, spot)) continue;
          try {
            await gotoGoalOnce(bot, new goals.GoalBlock(spot.x, spot.y, spot.z), ctx, 4_000);
            const nowFeet = bot.entity.position.floored();
            if (!candidateKeys.has(cellKeyOf({ x: nowFeet.x, y: nowFeet.y - 1, z: nowFeet.z }))) {
              return true;
            }
          } catch (err) {
            if (err instanceof Aborted || ctx.aborted()) throw err;
          }
        }
      }
    }
  }
  return false;
}

interface ActiveCandidate {
  key: string;
  dimension: string;
  x: number;
  y: number;
  z: number;
  name: string;
  seq: number;
  live: SupportRecord | null;
  persisted: ScaffoldHit | null;
}

const UNLOAD_OR_RESET_INVALID = new Set([
  '区块已卸载，无法确认方块连续性',
  '维度或出生位置已重置',
  '连接状态已重置',
]);

async function reclaimActiveTemporaryScaffolds(
  bot: Bot,
  ctx: SkillContext,
  options: ReclaimScaffoldOptions,
): Promise<string> {
  checkAbort(ctx);
  const tracker = trackerOf(bot);
  if (tracker.reclaiming) return ';临时垫脚清理已在进行，没有重复开挖';
  const dim = scaffoldWorld(bot);
  const scope = persistedScope(bot);
  const stillInScope = captureTemporaryScaffoldScope(bot);
  const book = ctx.scaffolds ?? attachedBooks.get(bot)?.book ?? null;
  const ctxWithBook = !ctx.scaffolds && book ? { ...ctx, scaffolds: book } : ctx;
  const pos = bot.entity?.position;
  const maxRadius = options.maxRadius ?? PERSISTED_CLEANUP_RADIUS;

  const byKey = new Map<string, ActiveCandidate>();
  for (const record of tracker.pending.values()) {
    if (record.reclaimed || record.promoted || record.dimension !== dim) continue;
    const key = cellKeyOf(record);
    byKey.set(key, {
      key, dimension: record.dimension, x: record.x, y: record.y, z: record.z,
      name: record.name, seq: record.seq, live: record, persisted: null,
    });
  }
  if (options.includePersisted && book && scope) {
    const persistedList: ScaffoldHit[] = [];
    if (pos) persistedList.push(...book.near(scope, pos, maxRadius));
    if (options.siteKey) {
      const zones = attachedBooks.get(bot)?.zonesFn?.() ?? [];
      for (const hit of book.forSite(scope, options.siteKey, zones, 3)) {
        if (!pos || Math.hypot(hit.x + .5 - pos.x, hit.y + .5 - pos.y, hit.z + .5 - pos.z) <= PERSISTED_SITE_CLEANUP_RADIUS) {
          persistedList.push(hit);
        }
      }
    }
    for (const hit of persistedList) {
      const key = cellKeyOf(hit);
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, {
          key, dimension: dim, x: hit.x, y: hit.y, z: hit.z,
          name: hit.name, seq: 0, live: null, persisted: hit,
        });
      } else if (!existing.persisted) {
        existing.persisted = hit;
      }
    }
  }
  if (byKey.size === 0) return '';

  const isBlueprintSolid = makeBlueprintSolidChecker(ctxWithBook);
  const retained = new Map<string, { candidate: ActiveCandidate; reason: string }>();
  const doneKeys = new Set<string>();
  const before = invSnapshot(bot);
  const removed: Array<{ x: number; y: number; z: number; name: string }> = [];
  const removedCounts = new Map<string, number>();
  const inventoryIncrease = (): Array<{ name: string; removed: number; increase: number }> => {
    const after = invSnapshot(bot);
    return [...removedCounts].map(([name, count]) => ({
      name, removed: count,
      increase: Math.min(count, Math.max(0, (after.get(name) ?? 0) - (before.get(name) ?? 0))),
    }));
  };

  tracker.reclaiming = true;
  const releaseWalkOnly = options.move ? walkOnlyPath(bot) : () => undefined;
  let reclaimed = 0;
  let moves = 0;
  const maxMoveTargets = options.maxMoveTargets ?? RECLAIM_MOVE_MAX_TARGETS;
  const limit = options.move ? RECLAIM_MOVE_LIMIT : RECLAIM_LIMIT;
  const deadline = Date.now() + (options.move ? RECLAIM_MOVE_BUDGET_MS : RECLAIM_BUDGET_MS);

  const baseSafetyOptions = (options.allowUnderBlueprintSolid || options.allowBambooScaffolding)
    ? {
      ...(options.allowUnderBlueprintSolid ? { allowUnderBlueprintSolid: true } : {}),
      ...(options.allowBambooScaffolding ? { allowBambooScaffolding: true } : {}),
    }
    : undefined;
  const checkCandidate = (cand: ActiveCandidate, ignoreSelfFooting = false): string | null => {
    if (!stillInScope()) return '当前世界或连接已变化';
    const safety = ignoreSelfFooting ? { ...baseSafetyOptions, ignoreSelfFooting: true } : baseSafetyOptions;
    if (cand.live && !cand.live.invalid && cand.live.generation === tracker.generation
      && cand.live.worldRevision === readWorldIdentity(bot).revision && cand.live.dimension === dim) {
      return retainedReason(bot, cand.live, ctxWithBook, isBlueprintSolid, safety);
    }
    if (cand.persisted && (!cand.live?.invalid || UNLOAD_OR_RESET_INVALID.has(cand.live.invalid))) {
      return persistedRetainedReason(bot, cand.persisted, ctxWithBook, isBlueprintSolid, safety);
    }
    if (cand.live) return retainedReason(bot, cand.live, ctxWithBook, isBlueprintSolid, safety);
    return '当前方块身份未确认';
  };

  try {
    if (options.move && options.stepOff !== false) {
      const candidateKeys = new Set(byKey.keys());
      const steppedOff = await stepOffScaffoldColumn(bot, ctxWithBook, candidateKeys);
      // If stranded atop a freestanding >3-block scaffold pillar with solid support directly below,
      // safely dig straight down one tracked block at a time until stepping off onto ground succeeds.
      if (!steppedOff) {
        for (let stepDown = 0; stepDown < 12 && reclaimed < limit && Date.now() < deadline; stepDown++) {
          checkAbort(ctxWithBook);
          const curP = bot.entity?.position;
          if (!curP) break;
          const feet = { x: Math.floor(curP.x), y: Math.floor(curP.y), z: Math.floor(curP.z) };
          const underKey = cellKeyOf({ x: feet.x, y: feet.y - 1, z: feet.z });
          const cand = byKey.get(underKey);
          if (!cand || doneKeys.has(cand.key)) break;
          // Require solid dry landing directly beneath the pillar block (y-2) with no lava nearby.
          const landCell = { x: feet.x, y: feet.y - 2, z: feet.z };
          const landBlock = bot.blockAt(new Vec3(landCell.x, landCell.y, landCell.z));
          if (!landBlock || !solidAt(bot, landCell) || LIQUIDS.has(landBlock.name) || nearLavaAt(bot, feet)) break;
          if (checkCandidate(cand, true) !== null) break;
          const targetBlock = bot.blockAt(new Vec3(cand.x, cand.y, cand.z));
          if (!targetBlock) break;
          try {
            await equipToolFor(bot, targetBlock, ctxWithBook);
            checkAbort(ctxWithBook);
            if (checkCandidate(cand, true) !== null) break;
            await digWithTemporaryScaffoldGuard(bot, targetBlock, ctxWithBook, () => checkCandidate(cand, true));
            if (!stillInScope()) break;
            const after = bot.blockAt(new Vec3(cand.x, cand.y, cand.z));
            if (!after || !AIR.has(after.name)) break;
            doneKeys.add(cand.key);
            retained.delete(cand.key);
            if (cand.live) {
              cand.live.reclaimed = true;
              const liveMapKey = `${cand.live.dimension}:${cand.key}`;
              if (tracker.pending.get(liveMapKey) === cand.live) tracker.pending.delete(liveMapKey);
            }
            forgetPersistedTemporaryScaffolds(bot, [cand], book ?? undefined);
            reclaimed++;
            removed.push({ x: cand.x, y: cand.y, z: cand.z, name: cand.name });
            removedCounts.set(cand.name, (removedCounts.get(cand.name) ?? 0) + 1);
            await sleep(160);
            if (await stepOffScaffoldColumn(bot, ctxWithBook, candidateKeys)) break;
          } catch (err) {
            if (err instanceof Aborted || ctxWithBook.aborted()) throw err;
            break;
          }
        }
      }
    }

    for (let pass = 0; pass < 6; pass++) {
      const todo = [...byKey.values()]
        .filter((cand) => !doneKeys.has(cand.key))
        .sort((a, b) => {
          if (b.y !== a.y) return b.y - a.y;
          const p = bot.entity?.position;
          const da = p ? Math.hypot(a.x + .5 - p.x, a.z + .5 - p.z) : 0;
          const db = p ? Math.hypot(b.x + .5 - p.x, b.z + .5 - p.z) : 0;
          return da - db || b.seq - a.seq;
        });
      if (todo.length === 0) break;
      let reclaimedInPass = 0;

      for (const cand of todo) {
        checkAbort(ctxWithBook);
        let reason = checkCandidate(cand);
        if (!reason && (reclaimed >= limit || Date.now() >= deadline)) {
          reason = '本轮清理预算已到，留待下次';
        }
        if ((reason === '当前安全站位够不到' || reason === '当前安全站位看不见')
          && options.move && (bot as { pathfinder?: unknown }).pathfinder
          && moves < maxMoveTargets && reclaimed < limit && Date.now() < deadline) {
          moves++;
          try {
            await gotoGoalOnce(bot, new goals.GoalNear(cand.x, cand.y, cand.z, 3), ctxWithBook, 4_000);
          } catch (err) {
            if (err instanceof Aborted || ctxWithBook.aborted()) throw err;
          }
          reason = checkCandidate(cand);
        }
        if (reason) {
          retained.set(cand.key, { candidate: cand, reason });
          continue;
        }
        try {
          const targetBlock = bot.blockAt(new Vec3(cand.x, cand.y, cand.z));
          if (!targetBlock) { retained.set(cand.key, { candidate: cand, reason: '区块未加载' }); continue; }
          await equipToolFor(bot, targetBlock, ctxWithBook);
          checkAbort(ctxWithBook);
          reason = checkCandidate(cand);
          if (reason) { retained.set(cand.key, { candidate: cand, reason }); continue; }
          const reRead = bot.blockAt(new Vec3(cand.x, cand.y, cand.z));
          if (!reRead || AIR.has(reRead.name)) {
            doneKeys.add(cand.key);
            forgetPersistedTemporaryScaffolds(bot, [cand], book ?? undefined);
            retained.delete(cand.key);
            continue;
          }
          await digWithTemporaryScaffoldGuard(bot, reRead, ctxWithBook, () => checkCandidate(cand));
          if (!stillInScope()) throw new SkillBlocked('清理期间世界或连接已变化');
          const after = bot.blockAt(new Vec3(cand.x, cand.y, cand.z));
          if (!after || !AIR.has(after.name)) throw new SkillBlocked('挖掘后没有确认目标变为空气，保留记录');
          doneKeys.add(cand.key);
          retained.delete(cand.key);
          if (cand.live) {
            cand.live.reclaimed = true;
            const liveMapKey = `${cand.live.dimension}:${cand.key}`;
            if (tracker.pending.get(liveMapKey) === cand.live) tracker.pending.delete(liveMapKey);
          }
          forgetPersistedTemporaryScaffolds(bot, [cand], book ?? undefined);
          reclaimed++;
          reclaimedInPass++;
          removed.push({ x: cand.x, y: cand.y, z: cand.z, name: cand.name });
          removedCounts.set(cand.name, (removedCounts.get(cand.name) ?? 0) + 1);
        } catch (err) {
          if (err instanceof Aborted || ctxWithBook.aborted()) throw err;
          retained.set(cand.key, { candidate: cand, reason: err instanceof Error ? err.message : String(err) });
        }
      }
      if (reclaimedInPass === 0) break;
    }

    if (reclaimed > 0) {
      for (let elapsed = 0; elapsed < PICKUP_SETTLE_MS; elapsed += 100) {
        checkAbort(ctxWithBook);
        if (inventoryIncrease().every((item) => item.increase >= item.removed)) break;
        await sleep(100);
      }
    }
  } finally {
    releaseWalkOnly();
    tracker.reclaiming = false;
  }

  const remainingList = [...retained.values()];
  const increase = inventoryIncrease();
  const pendingPickup = increase.some((item) => item.increase < item.removed)
    ? removed.map(({ x, y, z }) => ({ x, y, z })) : [];
  ctxWithBook.diag?.write({
    lane: 'skill', event: 'temporary-scaffold-reclaimed',
    msg: `本步临时垫脚拆除 ${reclaimed} 块，保留 ${remainingList.length} 块`,
    data: {
      reclaimed, inventoryIncrease: increase, pendingPickup,
      retained: remainingList.map(({ candidate, reason }) => ({
        at: { x: candidate.x, y: candidate.y, z: candidate.z }, dimension: candidate.dimension, reason,
      })),
    },
  });
  const notice = JSON.stringify({
    retained: remainingList.map(({ candidate, reason }) => ({
      seq: candidate.seq, dimension: candidate.dimension, x: candidate.x, y: candidate.y, z: candidate.z, reason,
    })),
  });
  const unchanged = reclaimed === 0 && tracker.lastNotice === notice;
  tracker.lastNotice = notice;
  if (unchanged) return '';
  const kept = remainingList.slice(0, 3)
    .map(({ candidate, reason }) => `(${candidate.x},${candidate.y},${candidate.z}) ${reason}`).join('；')
    + (remainingList.length > 3 ? `；另有 ${remainingList.length - 3} 块留在临时台账` : '');
  const stock = increase.length ? `；背包同名物品净增:${increase.map((item) => `${zhName(item.name)}×${item.increase}`).join('、')}(未单独确认掉落来源)` : '';
  const pending = pendingPickup.length ? `；掉落入包尚未全部确认，拆除处:${pendingPickup.map((p) => `(${p.x},${p.y},${p.z})`).join('、')}` : '';
  return `;本步临时垫脚拆除 ${reclaimed} 块${stock}${pending}${remainingList.length ? `；保留 ${remainingList.length} 块:${kept}` : ''}`;
}

/** Retry known retained supports; supports optional walkOnly approach, pillar step-off and persisted history. */
export async function reclaimPendingTemporaryScaffold(
  bot: Bot,
  ctx: SkillContext,
  options?: ReclaimScaffoldOptions,
): Promise<string> {
  if (options?.move || options?.includePersisted) {
    return reclaimActiveTemporaryScaffolds(bot, ctx, options);
  }
  const tracker = trackers.get(bot);
  if (!tracker || tracker.pending.size === 0) return '';
  const scope: TemporaryScaffoldScope = { bot, records: [...tracker.pending.values()], finished: false };
  return reclaimTemporaryScaffold(bot, ctx, scope);
}

/** Reclaim only reachable supports; retained coordinates remain observable without moving or building. */
export async function reclaimTemporaryScaffold(bot: Bot, ctx: SkillContext, scope: TemporaryScaffoldScope): Promise<string> {
  if (scope.bot !== bot || scope.finished) return '';
  checkAbort(ctx);
  const tracker = trackerOf(bot);
  if (tracker.reclaiming) return ';临时垫脚清理已在进行，没有重复开挖';
  const stillInScope = captureTemporaryScaffoldScope(bot);
  const isBlueprintSolid = makeBlueprintSolidChecker(ctx);
  const check = (record: SupportRecord) => stillInScope()
    ? retainedReason(bot, record, ctx, isBlueprintSolid)
    : '当前世界或连接已变化';
  const records = scope.records.filter((record) => !record.reclaimed)
    .sort((a, b) => b.y - a.y || b.seq - a.seq);
  if (records.length === 0) { closeTemporaryScaffold(scope); return ''; }
  tracker.reclaiming = true;
  const retained: Array<{ record: SupportRecord; reason: string }> = [];
  const before = invSnapshot(bot);
  const removed: SupportRecord[] = [];
  const removedCounts = new Map<string, number>();
  const inventoryIncrease = (): Array<{ name: string; removed: number; increase: number }> => {
    const after = invSnapshot(bot);
    return [...removedCounts].map(([name, count]) => ({ name, removed: count,
      increase: Math.min(count, Math.max(0, (after.get(name) ?? 0) - (before.get(name) ?? 0))),
    }));
  };
  let reclaimed = 0;
  const deadline = Date.now() + RECLAIM_BUDGET_MS;
  try { for (const record of records) {
    checkAbort(ctx);
    let reason = check(record);
    if (!reason && (reclaimed >= RECLAIM_LIMIT || Date.now() >= deadline)) reason = '本轮清理预算已到，留待下次';
    if (!reason) {
      try {
        await equipToolFor(bot, bot.blockAt(new Vec3(record.x, record.y, record.z))!, ctx);
        checkAbort(ctx);
        reason = check(record);
        if (!reason) {
          await digWithTemporaryScaffoldGuard(bot, bot.blockAt(new Vec3(record.x, record.y, record.z))!, ctx,
            () => check(record));
          if (!stillInScope()) throw new SkillBlocked('清理期间世界或连接已变化');
          const after = bot.blockAt(new Vec3(record.x, record.y, record.z));
          if (!after || !AIR.has(after.name)) throw new SkillBlocked('挖掘后没有确认目标变为空气，保留记录');
          record.reclaimed = true;
          const key = `${record.dimension}:${cellKeyOf(record)}`;
          if (tracker.pending.get(key) === record) tracker.pending.delete(key);
          forgetPersistedTemporaryScaffolds(bot, [record], ctx.scaffolds);
          reclaimed++;
          removed.push(record);
          removedCounts.set(record.name, (removedCounts.get(record.name) ?? 0) + 1);
        }
      } catch (err) {
        if (err instanceof Aborted || ctx.aborted()) throw err;
        reason = err instanceof Error ? err.message : String(err);
      }
    }
    if (reason) retained.push({ record, reason });
  }
    if (reclaimed > 0) {
      for (let elapsed = 0; elapsed < PICKUP_SETTLE_MS; elapsed += 100) {
        checkAbort(ctx);
        if (inventoryIncrease().every((item) => item.increase >= item.removed)) break;
        await sleep(100);
      }
    }
  } finally { tracker.reclaiming = false; closeTemporaryScaffold(scope); }
  const increase = inventoryIncrease();
  const pendingPickup = increase.some((item) => item.increase < item.removed)
    ? removed.map(({ x, y, z }) => ({ x, y, z })) : [];
  ctx.diag?.write({ lane: 'skill', event: 'temporary-scaffold-reclaimed',
    msg: `本步临时垫脚拆除 ${reclaimed} 块，保留 ${retained.length} 块`,
    data: { reclaimed, inventoryIncrease: increase, pendingPickup, retained: retained.map(({ record, reason }) => ({
      at: { x: record.x, y: record.y, z: record.z }, dimension: record.dimension, reason,
    })) },
  });
  // Keep every audit entry, but do not repeatedly inject an unchanged retained
  // scene into the model's context on each later cleanup-eligible completion.
  const notice = JSON.stringify({ retained: retained.map(({ record, reason }) => ({
    seq: record.seq, dimension: record.dimension, x: record.x, y: record.y, z: record.z, reason,
  })) });
  const unchanged = reclaimed === 0 && tracker.lastNotice === notice;
  tracker.lastNotice = notice;
  if (unchanged) return '';
  const kept = retained.slice(0, 3).map(({ record, reason }) => `(${record.x},${record.y},${record.z}) ${reason}`).join('；')
    + (retained.length > 3 ? `；另有 ${retained.length - 3} 块留在临时台账` : '');
  const stock = increase.length ? `；背包同名物品净增:${increase.map((item) => `${zhName(item.name)}×${item.increase}`).join('、')}(未单独确认掉落来源)` : '';
  const pending = pendingPickup.length ? `；掉落入包尚未全部确认，拆除处:${pendingPickup.map((p) => `(${p.x},${p.y},${p.z})`).join('、')}` : '';
  return `;本步临时垫脚拆除 ${reclaimed} 块${stock}${pending}${retained.length ? `；保留 ${retained.length} 块:${kept}` : ''}`;
}
