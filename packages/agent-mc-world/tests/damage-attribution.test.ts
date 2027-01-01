import { afterEach, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { damageAttribution, damageIds, unresolvedImpact } from '../core/damage-attribution.ts';
import { entitySpecies } from '../core/entity-native-state.ts';
import { observeDamage, type DamageEvidence } from '../core/damage-evidence.ts';
import { takeSelfDamage, trackDamageSources } from '../core/damage-source.ts';
import { healthSources, installHealthSources } from '../core/health-sources.ts';
import { installEntityNativeState, nativeEntityTrace } from '../core/entity-native-state.ts';
import { isNativeAggressor } from '../core/entity-threat.ts';
import { installRuntimeRegistry } from '../core/runtime-registry.ts';
import { viewerEntity } from '../core/modern-viewer.ts';
import { viewerBot } from './fixtures/viewer-bot.ts';

afterEach(() => vi.useRealTimers());

function harness() {
  const { bot: b, protocol } = viewerBot();
  const bot = b as unknown as Bot;
  const hits: DamageEvidence[] = [];
  const stop = observeDamage(bot, e => hits.push(e));
  installHealthSources(bot);
  installEntityNativeState(bot);
  trackDamageSources(bot);
  const create = (id: number, properties: Record<string, unknown> = {}) => {
    const entity = { id, position: new Vec3(3, 64, 1), width: 0, height: 0,
      isValid: true, metadata: new Array(16).fill(0), ...properties } as unknown as Bot['entity'];
    bot.entities[id] = entity;
    return entity;
  };
  return { bot, protocol, hits, create, close: () => { stop(); bot.emit('end', 'done'); } };
}

it('decodes optional IDs exactly once, including entity zero and missing sources', () => {
  expect(damageIds({ entityId: 1, sourceCauseId: 1, sourceDirectId: 0 })).toEqual({ causeId: 0, directId: null });
  expect(damageIds({ entityId: 1, sourceCauseId: 0, sourceDirectId: -1, nativeDecodedIds: true }))
    .toEqual({ causeId: 0, directId: null });
  expect(damageIds({ entityId: 1, sourceCauseId: 3.5 })).toEqual({ causeId: null, directId: null });
});

it.each([true, false])('health, self damage and combat agree for nativeDecodedIds=%s without a tracked arrow', async decoded => {
  const { bot, protocol, hits, create, close } = harness();
  const off = installRuntimeRegistry(bot);
  try {
    protocol.emit('registry_data', { id: 'minecraft:damage_type', entries: [{key:'minecraft:arrow'}] });
    await Promise.resolve();
    vi.useFakeTimers();
    create(6, {name:'zombie'});
    const attacker = create(7, {entityType:bot.registry.entitiesByName.pillager.id});
    protocol.emit('damage_event', {entityId:1,sourceTypeId:0,sourceCauseId:decoded ? 7 : 8,
      sourceDirectId:decoded ? 15 : 16, nativeDecodedIds:decoded, nativeSourceType:decoded ? 'minecraft:arrow' : 'minecraft:fall'});
    vi.advanceTimersByTime(55);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({causeId:7, directId:15, projectile:true, actor:{id:7, name:'pillager'}});
    expect(takeSelfDamage(bot)).toEqual([{cause:'pillager',direct:null,type:'arrow'}]);
    expect(healthSources(bot)?.events.at(-1)).toMatchObject({source:'damage_event',causeId:7,directId:15});
    expect(viewerEntity(bot, attacker).name).toBe('pillager');
    expect(attacker.name).toBeUndefined();
  } finally { off(); close(); }
});

it('does not bind a reused ID to the previous hit during the health-pair window', () => {
  vi.useFakeTimers();
  const { bot, protocol, hits, create, close } = harness();
  try {
    create(8);
    protocol.emit('damage_event', {entityId:1,sourceCauseId:9,sourceDirectId:9});
    const replacement = create(8, {name:'player',type:'player'});
    vi.advanceTimersByTime(60);
    expect(hits[0]).toMatchObject({causeId:8, actor:null});
    expect(isNativeAggressor(bot,replacement)).toBe(false);
  } finally { close(); }
});

it('keeps a real unidentified attack, resolving only a later same-body spawn', () => {
  vi.useFakeTimers();
  const { bot, protocol, hits, create, close } = harness();
  try {
    const mob = create(8, {uuid:'a'});
    protocol.emit('entity_metadata',{entityId:8,metadata:[{key:15,value:16}]});
    protocol.emit('damage_event',{entityId:1,sourceCauseId:9,sourceDirectId:9});
    expect(entitySpecies(bot,mob)).toBeNull();
    const spawn = {entityId:8,objectUUID:'a',type:bot.registry.entitiesByName.zombie.id};
    protocol.emit('spawn_entity',spawn);
    vi.advanceTimersByTime(55);
    expect(hits[0].actor?.name).toBe('zombie');
    expect(viewerEntity(bot,mob).name).toBe('zombie');
    expect(nativeEntityTrace(bot,8)).toMatchObject({firstRetainedMetaSeq:1,spawnSeq:2});
    const reused = create(8,{uuid:'b'});
    expect(entitySpecies(bot,reused)).toBeNull();
    expect(entitySpecies(bot,mob)).toBeNull();
    protocol.emit('entity_destroy',{entityIds:[8]});
    protocol.emit('entity_metadata',{entityId:8,metadata:[{key:15,value:16}]});
    expect(nativeEntityTrace(bot,8)).toMatchObject({spawnSeq:null,removedSpawn:true,lastRemovalSeq:3,lastMetaSeq:4});
    expect(JSON.stringify(nativeEntityTrace(bot,8))).not.toContain('objectUUID');
    protocol.emit('respawn',{});
    expect(nativeEntityTrace(bot,8)).toMatchObject({spawnSeq:null,lastRemovalSeq:null,lastMetaSeq:null});
    expect(takeSelfDamage(bot)).toEqual([]);
  } finally {close();}
});

it('never promotes the projectile, a nearby mob or a real armor stand to a missing shooter', () => {
  const {bot,create,close} = harness();
  try {
    create(5,{name:'skeleton'});
    create(6,{name:'arrow',type:'projectile'});
    const stand=create(7,{name:'armor_stand',type:'living'});
    for(const cause of [0,7,8]){
      expect(damageAttribution(bot,{entityId:1,sourceCauseId:cause,sourceDirectId:7})).toMatchObject({actorId:null,projectile:true});
    }
    const unknown=damageAttribution(bot,{entityId:1,sourceCauseId:99,sourceDirectId:7});
    expect(unknown).toMatchObject({actorId:98,actorName:null,projectile:true});
    expect(viewerEntity(bot,stand).name).toBe('armor_stand');
    expect(unresolvedImpact('minecraft:arrow',true)).toContain('中箭');
    expect(unresolvedImpact('minecraft:mob_attack',false)).toContain('近战');
    expect(unresolvedImpact('minecraft:player_explosion',false)).toContain('爆炸');
    expect(unresolvedImpact(null,true)).not.toMatch(/骷髅|掠夺者|玩家/);
  } finally {close();}
});
