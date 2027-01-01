import { entitySpecies } from './entity-native-state.ts';
import { isNativeAggressor, suppressSpeciesThreat, potentialCreeperOnly } from './entity-threat.ts';
/** Connection-scoped battle facts from native entities and optional server party telemetry. */
import type { Bot } from 'mineflayer';
import { declareDecodedChannels } from './decoded-channels.ts';
import { metaOf } from './animal-state.ts';
import {entityCustomName, observedEntityIdentity, observedEntityLabel, type EntityIdentity} from './entity-identity.ts';
import { HOSTILE } from './melee.ts';
import { piglinIsHostile } from './piglin.ts';
import { canSeeEntity, positiveDimension } from './terrain.ts';
import { entityAwareness, type EntityAwareness } from './perception-sight.ts';
import { loadedSight } from './idle-actions.ts';
import { entityMaxHealth as maxHealth } from './entity-max-health.ts';
import { hearingOf } from './perception-hearing.ts';
import type { HearingHint } from '../src/contracts/perception.ts';
import { readWorldIdentity } from './world-scope.ts';
import type { WorldIdentityObservation } from '../src/contracts/world-scope.ts';

export const BATTLEFIELD_CHANNEL = 'mcagent:battlefield';
type Relation = 'ally' | 'hostile' | 'neutral' | 'unknown';
type Health = { current: number | null; max: number | null; source: 'native' | 'server' | 'unknown'; updatedAtMs: number | null };
export interface BattlefieldActor {
  entityId: number | null;
  uuid: string | null;
  type: string | null;
  name: string | null;
  /** Display-only; never an executable type, party relation or instruction. */
  label?: string;
  customName?: string | null;
  /** Exact reference supplied by this body's native tools, when available. */
  nativeReference?: string;
  identity?: EntityIdentity;
  relation: Relation;
  relationSource: 'server' | 'hostile-type' | 'unknown';
  /** A confirmed incoming hit is evidence, not a species or a team assignment. */
  recentDamageSource?: true;
  scoreboardTeam: string | null;
  health: Health;
  position: [number, number, number] | null;
  distance: number | null;
  lineOfSight: boolean | null;
  observation?: EntityAwareness;
  targetEntityId: number | null;
}
export interface Battlefield {
  /** Server-attested unfinished objective, not an enemy coordinate or attack permission. */
  searchObjective?: {key:string;remaining:number;observedAtMs:number;expiresAtMs:number};
  world?: WorldIdentityObservation;
  /** Expiring search clues, never hidden entities' current positions or attack permission. */
  clues?: Array<HearingHint | {source:'last-seen';key:string;position:[number,number,number];seenAt:number;expiresAt:number}>;
  sampledAtMs: number;
  connectionGeneration: number;
  dimension: string | null;
  self: { entityId: number; health: Health; food: number | null; position: [number, number, number]; scoreboardTeam: string | null;
    equipment?: { held: string | null; armor: Array<string | null> | null } };
  action: { fighting: boolean; emergency: boolean; taskId: number | null; step: string | null;
    targetEntityId?: number | null; sinceHitMs?: number | null; canStep?: boolean; followTarget?: string | null;
    tracking?: boolean };
  actors: BattlefieldActor[];
  omitted: number;
  server: { sequence: number; receivedAtMs: number; expiresAtMs: number } | null;
}
interface ServerActor {
  entityId: number | null; uuid: string; type: string | null; name: string | null;
  relation: Relation; health: { current: number | null; max: number | null }; targetEntityId: number | null;
}
interface ServerFrame {
  sequence: number; dimension: string; receivedAtMs: number; expiresAtMs: number; actors: ServerActor[];
}
const number = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const reading = (v: unknown): v is number | null => v === null || number(v);
const entityId = (v: unknown): v is number | null => v === null || (Number.isSafeInteger(v) && (v as number) >= 0);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function serverFrame(data: unknown, now: number): ServerFrame | null {
  if (!Buffer.isBuffer(data) || data.length > 32_768) return null;
  try {
    const v = JSON.parse(data.toString('utf8'));
    if (v?.schemaVersion !== 1 || !Number.isSafeInteger(v.sequence) || v.sequence < 0
      || typeof v.dimension !== 'string' || !v.dimension.length || v.dimension.length > 100
      || !Number.isInteger(v.validForMs) || v.validForMs < 1 || v.validForMs > 5_000
      || !Array.isArray(v.entities) || v.entities.length > 64) return null;
    const identities = new Set<string>();
    const ids = new Set<number>();
    for (const e of v.entities) {
      if (!e || typeof e.uuid !== 'string' || !uuid.test(e.uuid) || identities.has(e.uuid.toLowerCase())
        || !entityId(e.entityId) || (e.entityId !== null && ids.has(e.entityId))
        || !['ally', 'hostile', 'neutral', 'unknown'].includes(e.relation)
        || !(e.type === null || (typeof e.type === 'string' && /^[a-z][a-z0-9_:]{0,63}$/.test(e.type)))
        || !(e.name === null || (typeof e.name === 'string' && e.name.length <= 80))
        || !e.health || !reading(e.health.current) || !reading(e.health.max)
        || (e.health.max !== null && (e.health.max <= 0 || (e.health.current !== null && e.health.current > e.health.max)))
        || !entityId(e.targetEntityId)) return null;
      identities.add(e.uuid.toLowerCase());
      if (e.entityId !== null) ids.add(e.entityId);
    }
    return { sequence: v.sequence, dimension: v.dimension, receivedAtMs: now,
      expiresAtMs: now + v.validForMs, actors: v.entities.map((e: ServerActor) => ({
        entityId: e.entityId, uuid: e.uuid, type: e.type, name: e.name, relation: e.relation,
        health: { current: e.health.current, max: e.health.max }, targetEntityId: e.targetEntityId,
      })) };
  } catch { return null; }
}

/** No chat parsing, main-model output or proximity inference establishes party membership. */
export class BattlefieldObserver {
  private bot: Bot | null = null;
  private server: ServerFrame | null = null;
  private sequence = -1;
  private readonly healthTimes = new Map<number, number>();
  private ownHealthAtMs: number | null = null;
  private detach: (() => void) | null = null;
  private clueScope: string | null = null;
  private deadEntities = new WeakSet<object>();
  private readonly lastSeen = new Map<string,{source:'last-seen';key:string;position:[number,number,number];seenAt:number;expiresAt:number}>();

  reset(): void { this.server = null; this.sequence = -1; this.healthTimes.clear(); this.ownHealthAtMs = null; this.lastSeen.clear();this.clueScope=null; this.deadEntities = new WeakSet(); }

  bind(bot: Bot, serverChannel?: string): void {
    if (this.bot === bot) return;
    this.detach?.(); this.reset(); this.bot = bot;
    const metadata = (packet: { entityId: number; metadata?: Array<{ key: number }> }) => {
      const e = bot.entities[packet.entityId];
      const keys = e?.name ? bot.registry.entitiesByName[e.name]?.metadataKeys : undefined;
      if (packet.metadata?.some(m => keys?.[m.key] === 'health')) this.healthTimes.set(packet.entityId, Date.now());
    };
    const health = () => { this.ownHealthAtMs = Date.now(); };
    const gone = (e: Bot['entity']) => {
      this.healthTimes.delete(e.id);
      if (this.server) this.server.actors = this.server.actors.filter(a => a.entityId !== e.id);
    };
    const dead = (e: Bot['entity']) => {
      const current = bot.entities[e.id];
      // Native entity IDs may be reused. Never retire the new entity for an old death.
      if (current === e || (e.uuid && current?.uuid === e.uuid)) this.deadEntities.add(current);
      this.lastSeen.delete(JSON.stringify([e.id, e.uuid ?? (current === e ? current.uuid : null)]));
    };
    const payload = (packet: { channel?: unknown; data?: unknown }) => {
      if (serverChannel && packet.channel === serverChannel) this.noteServerPayload(packet.data);
    };
    const end = () => { this.reset(); this.detach?.(); this.bot = null; };
    const register = () => { this.lastSeen.clear();this.clueScope=null;declareDecodedChannels(bot._client,[serverChannel]); };
    const clearClues=()=>{this.lastSeen.clear();this.clueScope=null;this.deadEntities=new WeakSet();};
    bot.on('death',clearClues);bot.on('respawn',clearClues);
    bot.on('spawn',register);register();
    bot._client.on('entity_metadata', metadata);
    bot._client.on('custom_payload', payload);
    bot._client.on('end', end);
    bot.on('health', health); bot.on('entityGone', gone); bot.on('entityDead', dead);
    this.detach = () => {
      bot._client.removeListener('entity_metadata', metadata);
      bot._client.removeListener('custom_payload', payload);
      bot._client.removeListener('end', end);
      bot.removeListener('health', health); bot.removeListener('entityGone', gone); bot.removeListener('entityDead', dead);
      bot.removeListener('spawn',register);
      bot.removeListener('death',clearClues);bot.removeListener('respawn',clearClues);
      this.detach = null;
    };
  }

  close(): void { this.detach?.(); this.bot = null; this.reset(); }

  noteServerPayload(data: unknown, now = Date.now()): boolean {
    const frame = serverFrame(data, now);
    if (!frame || frame.sequence <= this.sequence) return false;
    this.sequence = frame.sequence; this.server = frame;
    return true;
  }

  sample(bot: Bot, generation: number, action: Battlefield['action'], maxEntities: number, now = Date.now()): Battlefield {
    const dim = bot.game?.dimension ?? null;
    const world=readWorldIdentity(bot),scope=JSON.stringify([generation,dim,world.key,world.revision]);
    if(scope!==this.clueScope){this.lastSeen.clear();this.clueScope=scope;}
    const dimensionKey = (v: string | null) => v === null ? null : v.includes(':') ? v : `minecraft:${v}`;
    const server = this.server && dimensionKey(this.server.dimension) === dimensionKey(dim)
      && this.server.expiresAtMs > now ? this.server : null;
    const rows = new Map((server?.actors ?? []).map(a => [a.uuid.toLowerCase(), a]));
    const p = bot.entity.position;
    const team = (name: string | undefined) => name ? bot.teamMap?.[name]?.team ?? null : null;
    const actors: BattlefieldActor[] = [];
    for (const e of Object.values(bot.entities ?? {})) {
      if (!e?.position || e === bot.entity || e.id === bot.entity.id || e.isValid === false || this.deadEntities.has(e)) continue;
      const observation = entityAwareness(bot, e);
      if (!observation) continue;
      const distance = Math.hypot(e.position.x - p.x, e.position.y - p.y, e.position.z - p.z);
      const rawRow = e.uuid ? rows.get(e.uuid.toLowerCase()) : undefined;
      const row = rawRow && (rawRow.entityId === null || rawRow.entityId === e.id) ? rawRow : undefined;
      const species = entitySpecies(bot, e);
      const recentHit = isNativeAggressor(bot, e);
      const potential = !suppressSpeciesThreat(bot,e) && potentialCreeperOnly(bot,e);
      const hostile = !potential && e.type !== 'player' && !suppressSpeciesThreat(bot, e) && (HOSTILE.has(species ?? '')
        || (species === 'piglin' && piglinIsHostile(bot, e)));
      if (!hostile && (!row || row.relation !== 'hostile')) this.lastSeen.delete(JSON.stringify([e.id, e.uuid ?? null]));
      if (!row && !hostile && !potential && !recentHit && e.type !== 'player') continue;
      if (row) rows.delete(row.uuid.toLowerCase());
      const native = metaOf(bot, e, 'health');
      let visible: boolean | null = observation.lineOfSight;
      if (observation.visibility === 'visible' && typeof bot.world?.raycast === 'function' && typeof bot.blockAt === 'function') {
        try {
          const to = { x: e.position.x, y: e.position.y + positiveDimension(e.height, 1) * 0.5, z: e.position.z };
          if (loadedSight(bot, to)) visible = canSeeEntity(bot, e);
        } catch { /* An unloaded ray is unknown. */ }
      }
      actors.push({ entityId: e.id, uuid: e.uuid ?? null, type: species ?? row?.type ?? null,
        ...(recentHit ? { recentDamageSource: true as const } : {}),
        label:!species && !row && recentHit ? '尚未辨明的受击来源'
          : observedEntityLabel(bot,e,observation.visibility==='visible',species ?? undefined),
        ...(observation.visibility==='visible'?{customName:entityCustomName(bot,e)}:{}),
        ...(observedEntityIdentity(bot,e)?{identity:observedEntityIdentity(bot,e)!}:{}),
        name: e.username ?? row?.name ?? null, relation: row?.relation ?? (hostile ? 'hostile' : 'unknown'),
        relationSource: row ? 'server' : hostile ? 'hostile-type' : 'unknown',
        // Vanilla identifies a non-player scoreboard holder by UUID.
        scoreboardTeam: team(e.type === 'player' ? e.username : e.uuid),
        health: row ? { ...row.health, source: 'server', updatedAtMs: server!.receivedAtMs }
          : { current: number(native) ? native : null, max: maxHealth(e), source: number(native) ? 'native' : 'unknown',
            updatedAtMs: this.healthTimes.get(e.id) ?? null },
        position: [e.position.x, e.position.y, e.position.z], distance: Math.round(distance * 10) / 10,
        lineOfSight: visible, observation, targetEntityId: row?.targetEntityId ?? null });
    }
    for (const row of rows.values()) {
      if (row.relation !== 'ally' || row.uuid.toLowerCase() === bot.entity.uuid?.toLowerCase()) continue;
      // Party members outside native entity tracking have no measured position or visibility.
      actors.push({ ...row, scoreboardTeam: null, relationSource: 'server',
        health: { ...row.health, source: 'server', updatedAtMs: server!.receivedAtMs },
        position: null, distance: null, lineOfSight: null });
    }
    const visibleKeys=new Set<string>();
    for(const a of actors){
      const key=JSON.stringify([a.entityId,a.uuid]);
      if(a.health.current===0){this.lastSeen.delete(key);continue;}
      if(a.relation==='hostile'&&a.lineOfSight===true&&a.position){
        visibleKeys.add(key);this.lastSeen.delete(key);
        // A hidden target is a bounded historical clue, not a current position.
        // Keep it through a normal decision round; eight seconds lost the clue
        // before an expired/queued selection could be resampled.
        this.lastSeen.set(key,{source:'last-seen',key,position:[...a.position],seenAt:now,expiresAt:now+30_000});
      }
    }
    for(const [key,clue]of this.lastSeen)if(clue.expiresAt<=now)this.lastSeen.delete(key);
    while(this.lastSeen.size>32)this.lastSeen.delete(this.lastSeen.keys().next().value!);
    const clues:NonNullable<Battlefield['clues']>=[...(hearingOf(bot)?.read(3,now)??[]),
      ...[...this.lastSeen.values()].filter(c=>!visibleKeys.has(c.key)).slice(-3).map(c=>({...c,position:[...c.position] as [number,number,number]}))];
    actors.sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity) || (a.entityId ?? 0) - (b.entityId ?? 0));
    return { sampledAtMs: now, connectionGeneration: generation, dimension: dim,world,
      self: { entityId: bot.entity.id, health: { current: number(bot.health) ? bot.health : null,
        max: maxHealth(bot.entity), source: number(bot.health) ? 'native' : 'unknown', updatedAtMs: this.ownHealthAtMs },
        food: number(bot.food) ? bot.food : null, position: [p.x, p.y, p.z], scoreboardTeam: team(bot.username),
        equipment: { held: bot.heldItem?.name ?? null,
          armor: bot.inventory?.slots ? [5, 6, 7, 8].map(i => bot.inventory.slots[i]?.name ?? null) : null } },
      action, clues, actors: actors.slice(0, maxEntities), omitted: Math.max(0, actors.length - maxEntities),
      server: server ? { sequence: server.sequence, receivedAtMs: server.receivedAtMs, expiresAtMs: server.expiresAtMs } : null };
  }
}
