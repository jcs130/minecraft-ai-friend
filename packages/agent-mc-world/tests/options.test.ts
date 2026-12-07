import { describe, expect, it } from 'vitest';
import {
  minecraftOptionsFromSnapshot, extendMinecraftOptions, readMinecraftOptions, renderMinecraftOptionIndex,
  renderMinecraftTravelOptions, renderMinecraftMountOptions, renderMinecraftAnimalOptions,
} from '../core/options.ts';
import { readSkillHelp } from '../core/skills.ts';
import type { WorldSnapshot } from '../core/terrain.ts';
import type { MinecraftOption } from '../src/contracts/options.ts';

const state = { freeSlots: 4, task: null, travelling: false, restriction: null };
function snapshot(overrides: Partial<WorldSnapshot> = {}): WorldSnapshot {
  return { realTime: '2026-10-18T03:00:00+08:00', invSynced: true, inventory: [], equipment: [],
    entities: [], food: 12, inWater: false, oxygen: 20, ...overrides } as WorldSnapshot;
}
const foods = { bread: { foodPoints: 5 }, rotten_flesh: { foodPoints: 4 } };
const server = (id: string, intents: MinecraftOption['intents']): MinecraftOption => ({ id, intents,
  title: id, purpose: '固定配方 bread×4；当前资格未核验', support: 'unknown',
  evidence: ['历史说明'], checks: ['当前魔力和冷却未知'], read: [],
  source: { kind: 'server-observation', reference: 'test', observedAt: '2026-10-17T00:00:00Z' } });

describe('outcome-oriented capability discovery', () => {
  it('offers a field cache guide before the last inventory slot is used', () => {
    const ready = minecraftOptionsFromSnapshot(snapshot(), foods, { ...state, freeSlots: 2, version: '1.21.11' });
    const view = readMinecraftOptions(ready, { intent: 'inventory' }) as { options: MinecraftOption[] };
    expect(view.options.find(option => option.id === 'core.inventory')?.read).toContainEqual({
      tool: 'mc_knowledge', args: { id: 'guide/storage' },
    });
    expect(renderMinecraftOptionIndex(ready)).toContain('比较途中周转箱');
    expect(renderMinecraftOptionIndex(minecraftOptionsFromSnapshot(snapshot(), foods, state))).not.toContain('比较途中周转箱');
    expect(renderMinecraftOptionIndex(minecraftOptionsFromSnapshot(snapshot({ invSynced: false }), foods, state)))
      .not.toContain('比较途中周转箱');
  });

  it('offers contextual signposts only on demand with readback and separate map and camp records', () => {
    const s = minecraftOptionsFromSnapshot(snapshot(), foods, { ...state, version: '1.21.11',
      frontier: { shallowDirections: [], maxDistance: 0,
        pacingLoop: { minutes: 2, spanBlocks: 9, pathBlocks: 64, netBlocks: 1, distinctChunks: 2 } } });
    const result = readMinecraftOptions(s, { intent: 'explore' }) as { options: MinecraftOption[] };
    const signposts = result.options.find(o => o.id === 'core.signposts')!;
    expect(signposts.checks).toEqual(expect.arrayContaining([
      expect.stringContaining('服务端回读文字相符'), expect.stringContaining('当前实际世界键'), expect.stringContaining('路标表是暂态'),
    ]));
    expect(signposts.read).toContainEqual({ tool: 'mc_bag', args: { detail: 'camp' } });
    expect(renderMinecraftOptionIndex(s)).toBe(renderMinecraftOptionIndex({
      ...s, options: s.options.filter(o => o.id !== 'core.signposts'),
    }));
  });

  it('keeps a placed boat and current mount in the focused travel facts when carried boats are zero', () => {
    const entities = [{entityId:493494,name:'boat',visible:true,distance:3},
      {entityId:2,name:'oak_boat',visible:false,distance:2},
      {entityId:3,name:'horse',visible:true,distance:1}] as WorldSnapshot['entities'];
    const s=minecraftOptionsFromSnapshot(snapshot({inWater:true,entities,vehicle:null}),foods,state);
    expect(s.context.nearbyBoats).toEqual([{entityId:493494,name:'boat',distance:3}]);
    const fact=renderMinecraftTravelOptions(s)!;
    expect(fact).toContain('随身船 0');expect(fact).toContain('boat#493494 3格');
    expect(fact).toContain('"entityId":493494');
    expect(fact).toContain('"recover":true');
    expect(renderMinecraftTravelOptions(minecraftOptionsFromSnapshot(snapshot({entities}),foods,state))).toContain('附近有船');
    expect(renderMinecraftTravelOptions(minecraftOptionsFromSnapshot(snapshot(),foods,{...state,travelling:true}))).toBeNull();
    const chest=minecraftOptionsFromSnapshot(snapshot({entities:[{...entities[0],name:'oak_chest_boat'}]}),foods,state);
    expect(renderMinecraftTravelOptions(chest)).toContain('"target":"chest_boat"');
    expect(renderMinecraftTravelOptions(chest)).not.toContain('"recover":true');
    expect(fact).toContain('当前未乘坐');expect(fact).toContain('归属/空座待核');
    expect(fact).not.toContain('oak_boat');expect(fact).not.toContain('horse');
    const mounted=minecraftOptionsFromSnapshot(snapshot({vehicle:{entityId:493494,name:'boat',position:null,velocity:null}}),foods,state);
    expect(renderMinecraftTravelOptions(mounted)).toContain('正在乘坐 boat#493494');
    expect(renderMinecraftTravelOptions(mounted)).toContain('无需重复放船');
    const unobserved=minecraftOptionsFromSnapshot(snapshot({inWater:true,invSynced:false}),foods,state);
    expect(renderMinecraftTravelOptions(unobserved)).toContain('乘坐未核验');
    expect(renderMinecraftTravelOptions(unobserved)).toContain('非全域搜索');
    expect(unobserved.context.carriedBoats).toBeNull();
  });
  it('delivers current construction inputs without treating no boat or an omitted bag as no materials', () => {
    const s=minecraftOptionsFromSnapshot(snapshot({ inventory:[{name:'oak_log',count:3},{name:'oak_planks',count:4},
      {name:'birch_planks',count:2},{name:'crafting_table',count:1}], equipment:[{slot:'offhand',name:'oak_planks',count:2}] as WorldSnapshot['equipment'] }),foods,state);
    expect(s.context.carriedBoats).toBe(0);
    expect(s.context.boatSupplies).toEqual({ stacks:[{name:'birch_planks',count:2},{name:'oak_log',count:3},{name:'oak_planks',count:6}], omitted:0, craftingTables:1 });
    const boat=s.options.find(o=>o.id==='core.boat')!;
    expect(boat.evidence.join('')).toContain('oak_log×3');
    expect(boat.evidence.join('')).toContain('原料≠可合成');
    expect(boat.read).toContainEqual({tool:'mc_bag',args:{}});
    expect(boat.read).toContainEqual({tool:'mc_script',args:{routine:{op:'read',id:'boat_trip'}}});
    const unknown=minecraftOptionsFromSnapshot(snapshot({invSynced:false,inventory:[{name:'oak_log',count:3}]}),foods,state);
    expect(unknown.context.boatSupplies).toBeNull();
    expect(unknown.options.find(o=>o.id==='core.boat')!.evidence.join('')).toContain('不能推定没有木材');
    const empty=minecraftOptionsFromSnapshot(snapshot(),foods,state);
    expect(empty.context.boatSupplies).toEqual({stacks:[],omitted:0,craftingTables:0});
    expect(empty.options.find(o=>o.id==='core.boat')!.evidence.join('')).toContain('附近/存放处的材料与工作台未查询');
  });
  it('keeps water choices available while the feet remain in water and the head is breathing', () => {
    const s=minecraftOptionsFromSnapshot(snapshot({inWater:false,oxygen:20,standingOn:'water',
      footing:{kind:'fluid',block:'water',grounded:false}}),foods,state);
    expect(s.context).toMatchObject({inWater:true,headInWater:false,oxygen:null});
    expect(renderMinecraftOptionIndex(s)).toContain('水路与潜水→core.swim');
    const swim=s.options.find(o=>o.id==='core.swim')!;
    expect(swim.read.some(r=>r.tool==='mc_help'&&(r.args.skills as string[]|undefined)?.includes('swim'))).toBe(true);
    expect(swim.evidence.join('')).toContain('头部浸水=false');
    const dry=minecraftOptionsFromSnapshot(snapshot({standingOn:'stone',footing:{kind:'support',block:'stone',grounded:true}}),foods,state);
    expect(renderMinecraftOptionIndex(dry)).not.toContain('水路与潜水→');
  });
  it('keeps the body-owner material clue bounded while retaining exact types on demand', () => {
    const names=['oak','birch','spruce','jungle','acacia','dark_oak','mangrove','cherry','crimson','warped'];
    const s=minecraftOptionsFromSnapshot(snapshot({inWater:true,inventory:names.map(name=>({name:name+'_planks',count:3}))}),foods,state);
    expect(s.context.boatSupplies?.stacks).toHaveLength(8);
    expect(s.context.boatSupplies?.omitted).toBe(2);
    const fact=renderMinecraftTravelOptions(s)!;
    expect(fact).toContain('另7种未展开');expect(fact.length).toBeLessThan(500);
    expect(fact).toContain('goto 只步行/游泳');expect(fact).not.toContain('可以合成');
  });
  it('reports carried weapon gaps and focused storage, memory and recipe paths without declaring remote stock empty', () => {
    const s=minecraftOptionsFromSnapshot(snapshot({inventory:[{name:'bow',count:3},{name:'iron_ingot',count:4},{name:'stick',count:4}]}),foods,state);
    expect(s.context).toMatchObject({meleeEquipment:[],arrows:0});
    const read=JSON.stringify(readMinecraftOptions(s,{intent:'equipment'}));
    expect(read).toContain('未见'); expect(read).toContain('mc_bag');expect(read).toContain('mc_memory');
    expect(read).toContain('当前版本配方');expect(read).toContain('内容未知');
    expect(renderMinecraftOptionIndex(s)).toContain('武器与装备→');
    const armed=minecraftOptionsFromSnapshot(snapshot({inventory:[{name:'iron_sword',count:1}]}),foods,state);
    expect(renderMinecraftOptionIndex(armed)).not.toContain('武器与装备→');
    expect(minecraftOptionsFromSnapshot(snapshot({invSynced:false}),foods,state).context.meleeEquipment).toBeNull();
  });
  it('keeps unsynchronized stock and unclassified custom food unknown instead of declaring supplies absent', () => {
    const unready = minecraftOptionsFromSnapshot(snapshot({ invSynced: false }), foods, state);
    expect(unready.context.carriedFood).toBeNull();
    expect(unready.context.carriedBoats).toBeNull();
    expect(unready.context.freeSlots).toBeNull();
    const noRegistry = minecraftOptionsFromSnapshot(snapshot(), {}, state);
    expect(noRegistry.context.carriedFood).toBeNull();
    expect(noRegistry.options.find(o => o.id === 'core.carried-food')?.evidence.join('')).toContain('可食性未知');
    expect(readMinecraftOptions(null, {})).toMatchObject({ status: 'unverified', options: [] });
  });

  it('distinguishes hunger from portable supplies, preserves existing work and counts offhand stock', () => {
    const s = minecraftOptionsFromSnapshot(snapshot({ food: 20, inventory: [{ name: 'rotten_flesh', count: 9 }],
      equipment: [{ slot: 'offhand', name: 'bread', count: 2 } as WorldSnapshot['equipment'][number]] }), foods,
      { ...state, task: '沿道路到河岸', travelling: true });
    expect(s.context.carriedFood).toBe(2);
    const index = renderMinecraftOptionIndex(s);
    expect(index).not.toContain('补给与随身口粮→');
    expect(index).toContain('赶路与交通→core.boat');
    const result = readMinecraftOptions(s, { intent: 'food' }) as { options: MinecraftOption[] };
    expect(result.options.find(o => o.id === 'core.carried-food')?.evidence.join('')).toContain('bread×2');
    expect(result.options.some(o => o.id === 'core.food-production')).toBe(true);
    expect(s.context.bodyTask).toBe('沿道路到河岸');
  });

  it('surfaces actual boat stock, mounts, and animal husbandry capabilities cleanly', () => {
    const s = minecraftOptionsFromSnapshot(snapshot({ inventory: [{ name: 'oak_boat', count: 1 }, { name: 'saddle', count: 1 }], inWater: true, oxygen: 11,
      entities: [{ name: 'horse', visible: true, distance: 3 }, { name: 'wolf', visible: true, distance: 4 }, { name: 'boat', visible: false, distance: 2 }] as WorldSnapshot['entities'] }), foods, state);
    expect(s.context.carriedBoats).toBe(1);
    const boats = s.options.find(o => o.id === 'core.boat')!;
    expect(boats.evidence.join('')).toContain('horse 3格');
    expect(boats.evidence.join('')).not.toContain('boat 2格');
    expect(s.options.find(o => o.id === 'core.horse-travel')?.support).toBe('supported');
    const husbandry = s.options.find(o => o.id === 'core.animal-husbandry');
    expect(husbandry?.support).toBe('supported');
    expect(husbandry?.evidence.join('')).toContain('wolf#? 4格');
    expect(renderMinecraftOptionIndex(s)).toContain('水路与潜水');
    expect(s.options.find(o => o.id === 'core.swim')?.checks.join('')).toContain('不因碰水自动选上浮');
  });

  it('keeps a food option visible after a long unrelated catalogue and never lets a pack replace core support facts', () => {
    const s = minecraftOptionsFromSnapshot(snapshot(), foods, { ...state, travelling: true, freeSlots: 0 });
    const extras = [...Array.from({ length: 20 }, (_, i) => server(`server.scan${i}`, ['explore'])), server('server.give', ['food', 'inventory']),
      { ...server('core.horse-travel', ['travel']), support: 'unsupported' as const }];
    const merged = extendMinecraftOptions(s, extras);
    expect(merged.options.find(o => o.id === 'core.horse-travel')?.support).toBe('supported');
    expect(merged.options.filter(o => o.id === 'server.give')).toHaveLength(1);
    const index = renderMinecraftOptionIndex(merged);
    expect(index).toContain('server.give');
    expect(index).toContain('bread×4');
    expect(index.length).toBeLessThanOrEqual(1400);
    expect(JSON.stringify(readMinecraftOptions(merged, { intent: 'food' }))).toContain('当前魔力和冷却未知');
  });

  it('points to real registered action help, returns only the requested family and rejects malformed intents', () => {
    const s = minecraftOptionsFromSnapshot(snapshot(), foods, state);
    for (const o of s.options) for (const entry of o.read) if (entry.tool === 'mc_help') expect(readSkillHelp(entry.args)).not.toHaveProperty('error');
    const result = readMinecraftOptions(s, { intent: 'water' }) as { options: MinecraftOption[] };
    expect(result.options.every(o => o.intents.includes('water'))).toBe(true);
    expect(result.options.some(o => o.id === 'core.horse-travel')).toBe(false);
    expect(() => readMinecraftOptions(s, { intent: 'cast' })).toThrow('intent=');
    expect(() => readMinecraftOptions(s, { intent: 'food', execute: true })).toThrow();
  });

  it('dynamically loads mount/animal clues only in matching scenes while keeping explicit lookup always available', () => {
    // Routine mining/travel or carrying ordinary food/crops with NO animals or mounts incurs 0 context overhead
    const underground = minecraftOptionsFromSnapshot(snapshot({
      food: 14,
      inventory: [{ name: 'wheat', count: 8 }, { name: 'cod', count: 3 }, { name: 'iron_pickaxe', count: 1 }],
      entities: [{ name: 'zombie', visible: true, distance: 8 }] as WorldSnapshot['entities'],
    }), foods, { ...state, travelling: true });
    expect(renderMinecraftMountOptions(underground)).toBeNull();
    expect(renderMinecraftAnimalOptions(underground)).toBeNull();
    const undergroundIdx = renderMinecraftOptionIndex(underground);
    expect(undergroundIdx).not.toContain('core.horse-travel');
    expect(undergroundIdx).not.toContain('core.animal-husbandry');

    // Explicit mc_options intent still surfaces mounts & animals on demand before any entity is seen
    const explicitTravel = readMinecraftOptions(underground, { intent: 'travel' }) as { options: MinecraftOption[] };
    expect(explicitTravel.options.some(o => o.id === 'core.horse-travel')).toBe(true);
    const explicitFood = readMinecraftOptions(underground, { intent: 'food' }) as { options: MinecraftOption[] };
    expect(explicitFood.options.some(o => o.id === 'core.animal-husbandry')).toBe(true);

    // Visible horse/minecart triggers focused mount clue even when stationary & full hunger, without spamming unrelated walk/explore
    const horseSeen = minecraftOptionsFromSnapshot(snapshot({
      food: 20,
      inventory: [{ name: 'saddle', count: 1 }],
      entities: [{ entityId: 12, name: 'horse', visible: true, distance: 5 }] as WorldSnapshot['entities'],
    }), foods, state);
    const mountNote = renderMinecraftMountOptions(horseSeen)!;
    expect(mountNote).toContain('horse#12 5格');
    expect(mountNote).toContain('saddle×1');
    expect(mountNote.length).toBeLessThanOrEqual(420);
    const horseIdx = renderMinecraftOptionIndex(horseSeen);
    expect(horseIdx).toContain('core.horse-travel');
    expect(horseIdx).toContain('core.animal-husbandry');
    expect(horseIdx).not.toContain('core.walk-route');
    expect(horseIdx).not.toContain('core.explore');

    // Dedicated husbandry gear (lead/bone/shears) or visible pet/livestock triggers compact animal clue without unrelated exploration lines
    const wolfSeen = minecraftOptionsFromSnapshot(snapshot({
      food: 20,
      inventory: [{ name: 'bone', count: 4 }],
      entities: [{ entityId: 88, name: 'wolf', visible: true, distance: 3 }] as WorldSnapshot['entities'],
    }), foods, state);
    expect(renderMinecraftMountOptions(wolfSeen)).toBeNull();
    const animalNote = renderMinecraftAnimalOptions(wolfSeen)!;
    expect(animalNote).toContain('wolf#88 3格');
    expect(animalNote).toContain('bone×4');
    expect(animalNote.length).toBeLessThanOrEqual(420);
    expect(renderMinecraftOptionIndex(wolfSeen)).toContain('core.animal-husbandry');
    expect(renderMinecraftOptionIndex(wolfSeen)).not.toContain('core.horse-travel');
    expect(renderMinecraftOptionIndex(wolfSeen)).not.toContain('core.explore');
  });

  it('preserves dedicated animal gear at the stack cap and exposes native fishing help', () => {
    const food = ['bowl', 'carrot', 'cod', 'hay_block', 'salmon', 'wheat', 'wheat_seeds'];
    const carrying = minecraftOptionsFromSnapshot(snapshot({ inventory: [...food, 'wolf_armor', 'fishing_rod']
      .map(name => ({ name, count: 1 })) }), foods, { ...state, travelling: true });
    expect(carrying.context.animalSupplies).toHaveLength(6);
    expect(renderMinecraftAnimalOptions(carrying)).toContain('wolf_armor×1');
    expect(renderMinecraftAnimalOptions(carrying)).toContain('fishing_rod×1');
    expect(renderMinecraftAnimalOptions(carrying)).toContain('"fish"');
    expect(renderMinecraftMountOptions(carrying)).toBeNull();
    expect(renderMinecraftOptionIndex(carrying).match(/→core\.animal-husbandry/g)).toHaveLength(1);
    const ordinaryFood = minecraftOptionsFromSnapshot(snapshot({ inventory: food.map(name => ({ name, count: 1 })) }), foods, state);
    expect(renderMinecraftAnimalOptions(ordinaryFood)).toBeNull();
    expect(renderMinecraftOptionIndex(ordinaryFood)).not.toContain('core.animal-husbandry');
  });

  it('requires current visible entity evidence for trust and bucket interactions', () => {
    const s = minecraftOptionsFromSnapshot(snapshot({ entities: [
      { entityId: 21, name: 'ocelot', visible: true, distance: 5 },
      { entityId: 22, name: 'salmon', visible: false, distance: 2 },
      { entityId: 23, name: 'tadpole', visible: true, distance: 3 },
    ] as WorldSnapshot['entities'] }), foods, state);
    expect(renderMinecraftAnimalOptions(s)).toContain('ocelot#21');
    expect(renderMinecraftAnimalOptions(s)).toContain('tadpole#23');
    expect(renderMinecraftAnimalOptions(s)).not.toContain('salmon#22');
  });

  it('does not treat a visible player with a vanilla entity name as a mount or animal', () => {
    const s = minecraftOptionsFromSnapshot(snapshot({ entities: [
      { entityId: 31, name: 'horse', kind: 'player', visible: true, distance: 2 },
      { entityId: 32, name: 'wolf', kind: 'player', visible: true, distance: 3 },
      { entityId: 33, name: 'oak_boat', kind: 'player', visible: true, distance: 4 },
    ] as WorldSnapshot['entities'] }), foods, state);
    expect(renderMinecraftMountOptions(s)).toBeNull();
    expect(renderMinecraftAnimalOptions(s)).toBeNull();
    expect(s.context.nearbyBoats).toEqual([]);
    expect(s.options.find(option => option.id === 'core.horse-travel')?.evidence.join('')).not.toContain('horse');
  });

  it('surfaces vanilla map exploration supplies and pacing loop guidance without cluttering unrelated scenes', () => {
    const plain = minecraftOptionsFromSnapshot(snapshot({ food: 20, inventory: [{ name: 'iron_sword', count: 1 }] }), foods, state);
    expect(renderMinecraftOptionIndex(plain)).not.toContain('core.map-exploration');

    const explicitExplore = readMinecraftOptions(plain, { intent: 'explore' }) as { options: MinecraftOption[] };
    const mapOpt = explicitExplore.options.find((o) => o.id === 'core.map-exploration');
    expect(mapOpt).toBeDefined();
    expect(mapOpt!.read).toContainEqual({ tool: 'mc_view_map', args: { list: true } });
    expect(mapOpt!.read).toContainEqual({ tool: 'mc_knowledge', args: { id: 'guide/map_exploration' } });

    const pacing = minecraftOptionsFromSnapshot(
      snapshot({ food: 20, inventory: [{ name: 'paper', count: 12 }, { name: 'compass', count: 1 }, { name: 'iron_sword', count: 1 }] }),
      foods,
      { ...state, frontier: { shallowDirections: ['西'], maxDistance: 120, pacingLoop: { minutes: 6, pathBlocks: 320, spanBlocks: 95, netBlocks: 25, distinctChunks: 6 } } },
    );
    expect(pacing.context.carriedMaps).toEqual({ filled: 0, empty: 0 });
    expect(pacing.context.mapSupplies).toEqual([{ name: 'compass', count: 1 }, { name: 'paper', count: 12 }]);
    expect(renderMinecraftOptionIndex(pacing)).toContain('core.map-exploration');
  });
});
