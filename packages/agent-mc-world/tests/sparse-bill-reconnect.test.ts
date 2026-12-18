import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import { afterEach, expect, it, vi } from 'vitest';
import { MinecraftWorld } from '../core/world.ts';
import { compileBlueprint } from '../core/blueprint-plan.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { assertGoalSurplus } from '../core/skills-container.ts';
import type { NormalizedBlueprint } from '../core/blueprint.ts';

function scene() {
  const blueprint: NormalizedBlueprint = { size_xyz: [5,1,1], site_mode:'new',
    layers: [[Array(5).fill('minecraft:cobblestone')]] };
  const design = { key:'arch', versionId:'v1', blueprint, plan:compileBlueprint(blueprint) };
  const binding = { anchor:[0,64,0], cursor:0, startedAt:1 as number|null, at:1, matchedCells:4, protectExisting:false };
  const blockAt = vi.fn((p:Vec3) => ({name:p.x===0?'air':'cobblestone', position:p}));
  const bot=Object.assign(new EventEmitter(),{_client:new EventEmitter(),inventory:{items:()=>[{name:'cobblestone',count:2}]},
    registry:{itemsByName:{cobblestone:{}}},game:{dimension:'overworld'},entity:{position:new Vec3(0,65,1)},blockAt});
  installWorldIdentity(bot as never);
  bot._client.emit('login',{worldName:'minecraft:overworld'});
  const w:any=Object.assign(Object.create(MinecraftWorld.prototype),{bridge:{invSynced:true,bot},goals:()=>({list:[]}),
    realmKey:()=> 'a',goalLoadedRealm:'a',blueprintResourceReadings:new Map(),blueprintPlacementLives:new WeakMap(),
    blueprints:{get:()=>design,binding:()=>binding,realm:'a',dimension:'minecraft:overworld',
      noteOf:(_k:string,steps:unknown[])=>steps.length?'有剩余步骤':'待核'},
    extensionMaterialProjects:()=>['arch'],recentMaterialStock:()=>[],extensionMaterialAlternatives:()=>[]});
  const current=()=>w.currentGoalMaterials(true);
  return {w,bot,binding,blockAt,design,current};
}
afterEach(()=>vi.useRealTimers());

it('uses historical requirements for protection only and replaces them with loaded evidence',()=>{
  vi.useFakeTimers();
  const {w,bot,current}=scene();
  w.blueprints.reserveBill=()=>[{item:'cobblestone',need:2}];
  bot.entity.position.x=201;
  expect(current()).toEqual([]);
  expect(w.reservedGoalMaterials()[0]).toMatchObject({required:2,reserved:2});
  expect(w.blueprintRemainingBill('arch','confirmed')).toBeNull();
  bot.entity.position.x=0;
  vi.advanceTimersByTime(1100);
  expect(w.reservedGoalMaterials()[0].required).toBe(1);
});

it('never overwrites a full survey with unloaded cells or reads them as a confirmed bill',()=>{
  const {w,bot,design}=scene();
  w.syncBlueprintResources=vi.fn();
  w.blueprints.rememberReserveBill=vi.fn();
  bot.entity.position.x=205;
  const record=(complete:boolean)=>w.observeBlueprintRemaining('arch','v1',[0,64,0],
    design.plan.steps.map(s=>s.index),{},complete);
  record(true);
  record(false);
  expect(w.blueprints.rememberReserveBill).toHaveBeenCalledTimes(1);
  expect(w.blueprintRemainingBill('arch','confirmed')).toBeNull();
});

it('never turns the fallback protection ceiling into a shopping list',()=>{
  const items=[{name:'cobblestone',count:2},{name:'cobblestone',count:14},{name:'cobblestone',count:64}];
  const move=(n:number,floor:number)=>assertGoalSurplus(items,n,{materialFloor:()=>floor});
  expect(()=>move(64,381)).toThrow(/这批 80 个全部保留/);
  expect(()=>move(64,77)).toThrow(/最多移出 3 个/);
  expect(()=>move(3,77)).not.toThrow();
});

it('restores a sparse bill without issuing work or treating the cursor as the count of built cells',()=>{
  vi.useFakeTimers();
  const {w,blockAt,current,bot}=scene();
  expect(current()).toMatchObject([{item:'cobblestone',required:1,reserved:1,missing:0}]);
  const reads=blockAt.mock.calls.length;
  expect(reads).toBeGreaterThanOrEqual(5);
  for(let i=0;i<40;i++) expect(w.reservedGoalMaterials()[0].required).toBe(1);
  expect(blockAt).toHaveBeenCalledTimes(reads);
  expect(w.blueprintResourceReadings.size).toBe(0);
  expect(w.activeBuildingBlueprintKey).toBeUndefined();
  blockAt.mockImplementation(p=>({name:'air',position:p}));
  vi.advanceTimersByTime(15_001);
  expect(current()[0].required).toBe(5);
  // A direct construction reading takes precedence, even inside the memo window.
  w.blueprintResourceReadings.set('arch',{bot,scope:w.blueprintResourceScope('arch','v1',[0,64,0]),
    remainingSteps:new Set(),placements:{}});
  expect(current()).toEqual([]);
});

it('keeps supplies but makes no procurement claim until all cells are loaded',()=>{
  vi.useFakeTimers();
  const {w,blockAt,current}=scene();
  const pending = new Set();
  blockAt.mockReturnValueOnce(null as never);
  expect(w.currentGoalMaterials(true,undefined,pending)).toEqual([]);
  expect([...pending]).toEqual(['arch']);
  expect(w.reservedGoalMaterials()[0].reserved).toBe(2);
  expect(w.blueprintNoteOf('arch')).toContain('复测');
  vi.advanceTimersByTime(1_001);
  blockAt.mockImplementationOnce(()=>{throw Error('chunk unloaded');});
  expect(current()).toEqual([]);
  vi.advanceTimersByTime(1_001);
  expect(current()[0].required).toBe(1);
});

it('isolates passive readings across actual worlds, versions, anchors, lives and reconnects',()=>{
  const {w,bot,binding,blockAt,design,current}=scene();
  expect(current()[0].required).toBe(1);
  blockAt.mockImplementation(p=>({name:'air',position:p}));
  w.blueprints.realm = 'custom';
  w.realmKey=()=> 'custom';
  w.goalLoadedRealm='custom';
  expect(current()[0].required).toBe(5);
  blockAt.mockClear();
  design.versionId='v2';
  current();
  expect(blockAt).toHaveBeenCalled();
  binding.anchor=[200,64,1];
  expect(current()).toEqual([]);
  binding.anchor=[0,64,0];
  expect(current()[0].required).toBe(5);
  w.blueprintPlacementLives.set(bot,1);
  blockAt.mockReturnValueOnce(null as never);
  expect(current()).toEqual([]);
  const next=scene().bot;
  w.bridge.bot=next;
  expect(current()[0].required).toBe(1);
});

it('keeps the design bill for a new site and checks existing cells on a protected revision',()=>{
  const {binding,current,blockAt}=scene();
  binding.startedAt=null;
  expect(current()[0].required).toBe(5);
  expect(blockAt).not.toHaveBeenCalled();
  binding.protectExisting=true;
  expect(current()[0].required).toBe(1);
});
