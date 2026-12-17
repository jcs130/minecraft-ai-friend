import { describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { parseSteps } from '../core/skills.ts';
import type { BlueprintSite, SkillContext } from '../core/skill-context.ts';
import type { NormalizedBlueprint } from '../core/blueprint.ts';
import { billForSteps, blueprintStepStateMatches, compileBlueprint, diffBlueprint, remainingPlacementBillSteps } from '../core/blueprint-plan.ts';
import { parseBlueprintArgs } from '../core/blueprint-submission.ts';
import { prepareBlueprintMaterialReplace, suggestBlueprintSubstitute } from '../core/blueprint-patch.ts';
import { clearBlueprintConflicts, groundMaterialHint, runBlueprintStep } from '../core/skills-build.ts';
import { irrigationUseSite, irrigationRim, treadIrrigationRim, canPourFrom, checkChannel, sameObstruction, sourceAt, waterDisplacement } from '../core/blueprint-irrigation.ts';

const bed: NormalizedBlueprint = {
  size_xyz:[5,2,1], site_mode:'new',
  layers:[
    [Array(5).fill('minecraft:dirt')],
    [['minecraft:farmland', ...Array(3).fill('minecraft:water[level=0]'), 'minecraft:oak_fence']],
  ],
};
const plan = compileBlueprint(bed);
const site = { blueprint:bed, plan, key:'test-bed', anchor:[0,0,0] } as BlueprintSite;
const water = plan.steps.find(s => s.item === 'water_bucket')!;
const wet = { kind:'wrong-block' as const, pos:[1,0,0] as [number,number,number],
  local:[1,0,0] as [number,number,number], actual:'minecraft:water',expect:'minecraft:dirt' };
const target = {x:1,y:1,z:0};
function body(extra:Record<string,string> = {}) {
  const blockAt = (p: Vec3) => {
    const [name,level] = (extra[[p.x,p.y,p.z].join(',')] ?? (p.y === 0 ? 'dirt' : 'air')).split('#');
    const solid = !['air','water'].includes(name);
    return { name, boundingBox: solid ? 'block' : 'empty', shapes: solid ? [[0,0,0,1,1,1]] : [], position:p,
      getProperties:()=>({level}) };
  };
  return {blockAt, entity:{ position:new Vec3(1.5,1,2.5),height:1.8 }, inventory:{items:()=>[]}} as unknown as Bot;
}
describe('irrigated site repair',()=>{
  it('does not silently turn filtered excavations into whole-volume removal',()=>{
    expect(parseSteps([{skill:'look',at:[1,1,0]}, {skill:'excavate',shape:'box',anchors:[[0,0,0],[8,4,8]],built:'remove',material:'water'}])).toMatchObject({error:expect.stringContaining('material')});
    expect(parseSteps([{skill:'excavate',at:[1,1,0],built:'remove'}])).not.toHaveProperty('error');
  });
  it('keeps spreading grass under a cultivated bed, never on decorative or missing dirt',()=>{
    const read = (x:number,y:number,z:number) => y === 0 && x===4 ? 'grass_block[snowy=false]' : bed.layers[y][z][x];
    const d=diffBlueprint(bed,plan,[0,0,0],read);
    expect(d).toMatchObject({matched:10,grassSupports:1,missing:0});
    expect(blueprintStepStateMatches(plan.steps[0],'grass_block')).toBe(true);
    const other:NormalizedBlueprint={...bed,size_xyz:[5,1,1],layers:[bed.layers[0]]};
    expect(diffBlueprint(other,compileBlueprint(other),[0,0,0],read).matched).toBe(4);
    expect(blueprintStepStateMatches(plan.steps[0],'air')).toBe(false);
    expect(blueprintStepStateMatches(plan.steps[0],'sand')).toBe(false);
  });
  it('counts missing pours, not the span of the channel or inventory slots',()=>{
    const inspect = (a:string,b:string)=>diffBlueprint(bed,plan,[0,0,0],(x,y,z)=>
      y===1 && x===1 ? a : y===1 && x===2 ? b : bed.layers[y][z][x]);
    const d=inspect('water[level=1]','dirt');
    expect(d.matched).toBe(8);
    expect(d.conflicts).toHaveLength(1);
    const bill=billForSteps(remainingPlacementBillSteps(d.remaining,d.placements),{carried:{water_bucket:1}});
    expect(bill.lines).toMatchObject([{item:'water_bucket',need:2,missing:1}]);
    const after=inspect('water[level=0]','dirt');
    expect(after.placements[water.index]).toEqual([[2,1,0]]);
    expect(suggestBlueprintSubstitute('water_bucket',new Map([['oak_planks',50]]))).toBeNull();
  });
  it('does not bill convertible soil twice or lose the hoe',()=>{
    const d=diffBlueprint(bed,plan,[0,0,0],(x,y,z)=>x===0&&y===1?'grass_block':bed.layers[y][z][x]);
    const bill=billForSteps(remainingPlacementBillSteps(d.remaining,d.placements));
    expect(bill.lines.find(l=>l.item==='hoe')?.need).toBe(1);
    expect(bill.lines.find(l=>l.item==='dirt')?.need??0).toBe(0);
  });
  it('allows confirmed fill of water with a full block, never digs it or treats lava, fences or air the same',async()=>{
    expect(waterDisplacement(wet)).toBe(true);
    expect(waterDisplacement({...wet,actual:'lava'})).toBe(false);
    expect(waterDisplacement({...wet,expect:'oak_fence'})).toBe(false);
    expect(waterDisplacement({...wet,kind:'should-be-air'})).toBe(false);
    const bot=body();bot.dig=vi.fn();
    await expect(clearBlueprintConflicts(bot,[wet],{} as SkillContext,[])).rejects.toThrow(/液体/);
    await clearBlueprintConflicts(bot,[wet],{} as SkillContext,[],{confirmed:true,siteKey:site.key});
    expect(bot.dig).not.toHaveBeenCalled();
  });
  it('never digs a repaired cell, different occupant or water after moving',()=>{
    const plug = {...wet,expect:'minecraft:water',actual:'minecraft:dirt'};
    expect(sameObstruction(plug,'dirt')).toBe(true);
    for (const now of ['water[level=0]','water[level=1]','chest','air','oak_planks',null]) expect(sameObstruction(plug,now)).toBe(false);
  });
  it('requires an open channel, sealed floor, bank, clear click ray and source readback',()=>{
    expect(()=>checkChannel(body({'1,0,0':'air'}),target,site,[0,0,0])).toThrow(/底部/);
    expect(()=>checkChannel(body({'1,1,0':'oak_planks'}),target,site,[0,0,0])).toThrow(/占用/);
    expect(()=>checkChannel(body(),target,site,[0,0,0])).toThrow(/渠边/);
    const flowing = body({'1,1,0':'water#1','0,1,0':'farmland'});
    checkChannel(flowing,target,site,[0,0,0]);
    expect(sourceAt(flowing,target)).toBe(false);
    expect(canPourFrom(flowing,{...target,y:0})).toBe(true);
    expect(canPourFrom(body({'1,1,1':'stone'}),{...target,y:0})).toBe(false);
    expect(sourceAt(body({'1,1,0':'water#0'}),target)).toBe(true);
  });
  it('a row already refilled by the world consumes nothing',async()=>{
    const bot=body({'1,1,0':'water#0','2,1,0':'water#0','3,1,0':'water#0'});
    bot.activateItem=vi.fn();
    await expect(runBlueprintStep(bot,water,[0,0,0],{} as SkillContext,site)).resolves.toBeNull();
    expect(bot.activateItem).not.toHaveBeenCalled();
  });
});

it('keeps manual water off the plants, open air and tops of plugged channels in a bound farm only',()=>{
  const ctx={blueprints:()=>({keys:()=>[site.key],get:()=>site})} as unknown as SkillContext;
  const floor={x:1,y:0,z:0};
  expect(irrigationUseSite(ctx,floor,target)).toBe(site);
  expect(()=>irrigationUseSite(ctx,target,{...target,y:2})).toThrow('不是蓝图水渠');
  expect(()=>irrigationUseSite(ctx,{x:0,y:2,z:0},{x:0,y:3,z:0})).toThrow('冲掉作物');
  expect(()=>irrigationUseSite(ctx,{x:0,y:1,z:0},target)).toThrow('不是蓝图水渠');
  expect(irrigationUseSite(ctx,{...floor,z:5},{...target,z:5})).toBeUndefined();
  expect(irrigationUseSite({} as SkillContext,floor,target)).toBeUndefined();
});

describe('fenced channel access', () => {
  const fence = {x:4,y:1,z:0};
  const channel = {x:3,y:1,z:0};
  function fenced(extra:Record<string,string>={}) {
    const bot=body({'4,1,0':'oak_fence','3,1,0':'water#1',...extra});
    const read=bot.blockAt;
    bot.blockAt=p=>{
      const b=read(p);
      if(b?.name==='oak_fence') b.shapes=[[0.375,0,0,0.625,1.5,1]];
      return b;
    };
    bot.entity.position=new Vec3(5.5,1,0.5);
    bot.entity.onGround=true;
    return bot;
  }
  it('can only see the channel floor from the actual half-height rim',()=>{
    const bot=fenced(), floor={...channel,y:0};
    expect(canPourFrom(bot,floor)).toBe(false);
    expect(irrigationRim(bot,site,[0,0,0],channel)[0].path).toEqual([fence]);
    bot.entity.position=new Vec3(4.5,2.5,.5);
    expect(irrigationRim(bot,site,[0,0,0],channel)[0].start).toBeUndefined();
    expect(canPourFrom(bot,floor)).toBe(true);
  });
  it('does not route through absent rails, overhead obstructions or an unplanned fence',()=>{
    expect(irrigationRim(fenced({'4,1,0':'air'}),site,[0,0,0],channel)).toEqual([]);
    expect(irrigationRim(fenced({'4,3,0':'stone'}),site,[0,0,0],channel)).toEqual([]);
    expect(irrigationRim(fenced(),site,[0,1,0],channel)).toEqual([]);
    expect(irrigationRim(fenced({'4,1,0':'oak_fence_gate'}),site,[0,0,0],channel)).toEqual([]);
  });
  it('always releases movement on cancellation before the next rim cell',async()=>{
    const bot=fenced();
    bot.setControlState=vi.fn();
    await expect(treadIrrigationRim(bot,{aborted:()=>true} as SkillContext,fence,true)).rejects.toThrow();
    for(const k of ['jump','forward','sneak'])expect(bot.setControlState).toHaveBeenCalledWith(k,false);
  });
});

it('keeps ordinary grass as a conflict and offers a valid ground-only alternative without touching built dirt or walls', () => {
  const base: NormalizedBlueprint = { size_xyz:[3,2,1], site_mode:'new',
    layers:[[['minecraft:dirt','minecraft:dirt','minecraft:dirt']],[['minecraft:structure_void','minecraft:structure_void','minecraft:dirt']]] };
  const plan = compileBlueprint(base);
  const diff = diffBlueprint(base,plan,[10,40,20],(x,y) =>
    y === 40 && x === 10 ? 'minecraft:grass_block[snowy=false]' : base.layers[y-40][0][x-10]);
  expect(diff.conflictCounts['wrong-block']).toBe(1);
  expect(diff.grassSupports).toBeFalsy();
  const key='front-wall';
  const hint=groundMaterialHint(key, diff.conflicts);
  expect(hint).toContain('自然长草');
  const args = JSON.parse(hint.slice(hint.indexOf('{'),hint.lastIndexOf('}')+1));
  const op = parseBlueprintArgs(args);
  if ('error' in op || op.kind !== 'replaceMaterial') throw new Error('invalid suggestion');
  expect(op).toMatchObject({key,onlyUnbuilt:true});
  const change = prepareBlueprintMaterialReplace(base,op.replacements,{skipCell:(x,y)=>y===0 && x>0});
  if (!change.ok) throw new Error(change.error);
  expect(change.changedCells).toBe(1);
  expect(change.blueprint.layers[0][0]).toEqual(['minecraft:cobblestone','minecraft:dirt','minecraft:dirt']);
  expect(change.blueprint.layers[1][0][2]).toBe('minecraft:dirt');
  expect(groundMaterialHint(key,[])).toBe('');
  expect(groundMaterialHint(key,[{...diff.conflicts[0],local:[0,1,0]}])).toBe('');
  expect(groundMaterialHint(key,[{...diff.conflicts[0],expect:'minecraft:farmland'}])).toBe('');
});
