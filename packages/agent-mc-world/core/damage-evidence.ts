import { noteNativeAggressor } from './entity-threat.ts';
import { onConnectionEnd } from './connection-end.ts';
/** Preserve server damage provenance before Mineflayer reduces it to entityHurt. */
import type { Bot } from 'mineflayer';
import type { HurtSource } from './melee.ts';
import { damageAttribution, type DamagePacket } from './damage-attribution.ts';
import { entitySpecies } from './entity-native-state.ts';

type Point = { x: number; y: number; z: number };

export interface DamageEvidence {
  origin: 'packet' | 'event';
  sequence: number;
  sourceType: string | null;
  causeId: number | null;
  directId: number | null;
  actor: { id: number; name: string; entity?: HurtSource } | null;
  projectile: boolean;
  sourcePosition: Point | null;
}

interface DamageState {
  listeners: Set<(evidence: DamageEvidence) => void>;
  sequence: number;
  life: number;
  loss: number;
  health: number | null;
  absorption: number | null;
  pending: Map<string, DamageEvidence>;
  legacy: Array<{ source?: HurtSource }>;
  rawTimer: ReturnType<typeof setTimeout> | null;
  legacyTimer: ReturnType<typeof setTimeout> | null;
  lastRawAt: number;
  rawSeen: Map<string, number>;
}

const states = new WeakMap<Bot, DamageState>();
const LEGACY_PAIR_MS = 25;
const HEALTH_PAIR_MS = 50;
const point = (value: unknown): Point | null => {
  if (!value || typeof value !== 'object') return null;
  const p = value as Point;
  return [p.x, p.y, p.z].every(Number.isFinite) ? { x: p.x, y: p.y, z: p.z } : null;
};

/** Install during plugin injection so the live server's registry order is retained. */
export function installDamageEvidence(bot: Bot): void {
  if (states.has(bot)) return;
  const state: DamageState = {
    listeners: new Set(), sequence: 0, life: 0, loss: 0,
    health: Number.isFinite(bot.health) ? bot.health : null, absorption: null, pending: new Map(), legacy: [],
    rawTimer: null, legacyTimer: null, lastRawAt: -Infinity, rawSeen: new Map(),
  };
  states.set(bot, state);
  const dispatch = (evidence: DamageEvidence): void => {
    const actor = evidence.actor;
    if (actor) {
      const current = bot.entities?.[actor.id];
      // During the health pairing interval an ID may be reused. Never bind an
      // unresolved hit to a newly spawned body with the same number.
      if (current && current !== actor.entity) evidence = { ...evidence, actor: null };
      else if (current?.isValid && current === actor.entity) {
        if (actor.name === 'unknown') actor.name = entitySpecies(bot, current) ?? actor.name;
        noteNativeAggressor(bot, current);
      }
    }
    for (const listener of state.listeners) listener(evidence);
  };
  const flush = (): void => {
    state.rawTimer = null;
    const batch = new Map(state.pending);
    state.pending.clear();
    for (const [key, evidence] of batch) {
      if (state.rawSeen.get(key) === state.loss) continue;
      state.rawSeen.set(key, state.loss);
      if (state.rawSeen.size > 128) state.rawSeen.delete(state.rawSeen.keys().next().value!);
      dispatch(evidence);
    }
  };
  const clearLife = (): void => {
    state.life += 1;
    state.pending.clear();
    state.legacy.length = 0;
    if (state.rawTimer) clearTimeout(state.rawTimer);
    state.rawTimer = null;
    if (state.legacyTimer) clearTimeout(state.legacyTimer);
    state.legacyTimer = null;
    state.rawSeen.clear();
    state.health = null;
    state.absorption = null;
    state.lastRawAt = -Infinity;
  };
  bot.on('death', clearLife);
  bot.on('respawn', clearLife);
  onConnectionEnd(bot, () => { clearLife(); state.listeners.clear(); });

  bot._client?.on('update_health', (packet: { health: number }) => {
    if (!Number.isFinite(packet.health)) return;
    if (state.health !== null && packet.health < state.health) state.loss += 1;
    state.health = packet.health;
  });
  bot._client?.on('entity_metadata', (packet: { entityId: number; metadata: Array<{ key: number; value: unknown }> }) => {
    if (packet.entityId !== bot.entity?.id) return;
    const key = bot.registry?.entitiesByName?.player?.metadataKeys?.indexOf('player_absorption');
    if (key === undefined || key < 0) return;
    const value = packet.metadata.find((entry) => entry.key === key)?.value;
    if (typeof value !== 'number' || !Number.isFinite(value)) return;
    if (state.absorption !== null && value < state.absorption) state.loss += 1;
    state.absorption = value;
  });
  // This listener runs before the native plugin emits entityHurt for the same packet.
  const onDamageEvent = (packet: DamagePacket) => {
    if (typeof packet.entityId !== 'number' || packet.entityId !== bot.entity?.id) return;
    const { actorId, actorName, actorEntity, direct, causeId, directId, projectile, sourceType } = damageAttribution(bot, packet);
    const actor = actorId === null ? null : { id: actorId, name: actorName ?? 'unknown',
      ...(actorEntity?.isValid && actorEntity.position ? { entity: actorEntity } : {}) };
    const sourcePosition = point(packet.sourcePosition) ?? (direct?.position ? point(direct.position) : null);
    const evidence: DamageEvidence = {
      origin: 'packet', sequence: ++state.sequence, sourceType, causeId, directId, actor, projectile, sourcePosition,
    };
    state.lastRawAt = Date.now();
    state.legacy.length = 0;
    if (state.legacyTimer) clearTimeout(state.legacyTimer);
    state.legacyTimer = null;
    // Identical packets without any additional authoritative health loss are echoes,
    // not fresh hits. Keep the bound small even when a server supplies changing IDs.
    const key = JSON.stringify([evidence.sourceType ?? packet.sourceTypeId, causeId, directId, sourcePosition]);
    state.pending.set(key, evidence);
    if (state.pending.size > 128) state.pending.delete(state.pending.keys().next().value!);
    if (!state.rawTimer) {
      const life = state.life;
      // update_health can follow the damage packet in a separate network callback.
      state.rawTimer = setTimeout(() => { if (life === state.life) flush(); }, HEALTH_PAIR_MS);
    }
  };
  if (typeof bot._client?.prependListener === 'function') bot._client.prependListener('damage_event', onDamageEvent);
  else bot._client?.on?.('damage_event', onDamageEvent);
  bot.on('entityHurt', ((entity: { id: number } | undefined, source?: HurtSource) => {
    if (typeof entity?.id !== 'number' || entity.id !== bot.entity?.id || Date.now() - state.lastRawAt <= LEGACY_PAIR_MS) return;
    state.legacy.push({ source });
    if (state.legacyTimer) return;
    const life = state.life;
    state.legacyTimer = setTimeout(() => {
      state.legacyTimer = null;
      if (life !== state.life) return;
      const batch = state.legacy.splice(0);
      const ids = new Set<number | null>();
      for (const { source: legacySource } of batch) {
        const source = legacySource?.isValid && legacySource.id !== bot.entity?.id
          && bot.entities[legacySource.id] === legacySource ? legacySource : undefined;
        const id = source?.id ?? null;
        if (ids.has(id)) continue;
        ids.add(id);
        dispatch({ origin: 'event', sequence: ++state.sequence, sourceType: null,
          causeId: id, directId: id,
          actor: source ? { id: source.id, name: entitySpecies(bot, source) ?? 'unknown', entity: source } : null,
          projectile: false, sourcePosition: source?.position ? point(source.position) : null });
      }
    }, LEGACY_PAIR_MS);
  }) as never);
}

export function observeDamage(bot: Bot, listener: (evidence: DamageEvidence) => void): () => void {
  installDamageEvidence(bot);
  const state = states.get(bot)!;
  state.listeners.add(listener);
  return () => { state.listeners.delete(listener); };
}
