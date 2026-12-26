import {expect, it} from 'vitest';
import type {Bot} from 'mineflayer';
import {installWorldIdentity} from '../core/world-scope.ts';
import {methodHarness} from './method-harness.ts';
import {carriedSpaceCriterion, confirmedFreeSlots, goalSpaceGaps, type GoalProbeContext} from '../core/goal-plan.ts';
import {MinecraftWorld} from '../core/world.ts';
import {MINECRAFT_CLIENT_DEFAULTS} from '../src/client/config.ts';

function scene(version:string) {
  const cfg={...structuredClone(MINECRAFT_CLIENT_DEFAULTS), username:'fixture'};
  const run=methodHarness(version,()=>new MinecraftWorld({cfg}));
  const bot=run.bot;
  const detach=installWorldIdentity(bot as unknown as Bot);
  bot._client.emit('login',{worldState:{name:'test:alpha'}});
  const slots=bot.inventory.slots;
  const put=(slot:number,name:string|null)=>{slots[slot]=name?{name,type:bot.registry.itemsByName[name]!.id,count:1,slot}:null;};
  // All stacks except one tool could still merge. Armor and off-hand are empty.
  for(let id=9;id<=44;id++)put(id,id===9?'stone_hoe':'dirt');
  bot.inventory.items=()=>slots.slice(9,45).filter(Boolean) as never;
  const goal=(args:Record<string,unknown>={})=>run.world.tools().find(t=>t.name==='mc_goal')!
    .handler(args,{role:'test',log:run.host.log});
  const add=(judgment:string)=>goal({add:{text:'整理个人行囊',plan:[
    {do:'取回石锄并核对随身补给与空位',judgment},
    {do:'实地复查',judgment:'亲自确认现场'}]}});
  const report=()=>goal({milestone:{slot:1,step:1,judgment:'背包实测石锄×1，箭×1，空位充足'}});
  const facts=()=>run.world.requestFacts()?.parts?.find(p=>p.key==='goalMaterials')?.text??'';
  return {goal,bot,put,add,report,facts,missing:()=>run.world['missingGoalStock'](),close(){detach();run.close();}};
}

for (const version of ['1.21.1','1.21.11']) {
  it('derives take-all priorities from a confirmed live bag, never from the last goal read '+version,async()=>{
    const r=scene(version);
    try {
      r.put(44,null);
      expect(await r.goal({add:{text:'储备箭矢',target:'arrow',plan:[
        {do:'取一组箭',judgment:'核对随身箭数'},{do:'检查装备',judgment:'确认能使用弓箭'},
      ]}})).not.toMatchObject({failed:true});
      expect(r.missing()).toContain('arrow');
      r.put(44,'arrow');
      expect(r.missing()).not.toContain('arrow');
      r.put(44,null);
      const handle=r.bot as unknown as {currentWindow:unknown};
      handle.currentWindow={};
      expect(r.missing()).toEqual([]);
      handle.currentWindow=null;
      expect(r.missing()).toContain('arrow');
    } finally { r.close(); }
  });

  it('checks the actual last slot at milestone time, not a cached bag or stack headroom '+version,async()=>{
    const r=scene(version);
    try {
      r.put(44,null);
      expect(await r.add('背包实测石锄≥1，空位充足')).not.toMatchObject({failed:true});
      await r.goal();
      r.put(44,'arrow');
      expect(await r.report()).toMatchObject({failed:true,text:expect.stringContaining('空格实测 0/1')});
      expect(r.facts()).toContain('空格实测 0/1');
      expect(await r.goal()).toMatchObject({text:expect.stringContaining('空格实测 0/1'),
        data:{goalSpaceGaps:[{slot:1,free:0,required:1}]}});
      r.put(44,null);r.put(9,'dirt');
      expect(await r.report()).toMatchObject({failed:true,text:expect.stringContaining('stone_hoe 随身实收 0/1')});
      r.put(9,'stone_hoe');
      expect(r.facts()).not.toContain('空格实测 0/1');
      expect(await r.report()).not.toMatchObject({failed:true});
      // A later legitimate pickup cannot invalidate the previous checkpoint.
      r.put(44,'arrow');
      expect(await r.report()).toMatchObject({data:{status:'unchanged',changed:false}});
    } finally {r.close();}
  });
}

it('requires the registered number of empty slots and cannot pass while a container or cursor is in use',async()=>{
  const r=scene('1.21.11');
  try {
    expect(await r.add('背包空位至少2格')).not.toMatchObject({failed:true});
    r.put(12,null);
    expect(await r.report()).toMatchObject({failed:true,text:expect.stringContaining('空格实测 1/2')});
    r.put(13,null);
    const handle=r.bot as unknown as {currentWindow:unknown;inventory:{selectedItem:unknown}};
    handle.currentWindow={};
    expect(await r.report()).toMatchObject({failed:true,text:expect.stringContaining('未同步')});
    handle.currentWindow=null;
    handle.inventory.selectedItem={name:'dirt',count:1};
    expect(await r.report()).toMatchObject({failed:true,text:expect.stringContaining('未同步')});
    handle.inventory.selectedItem=null;
    const full=r.bot.inventory.slots;
    r.bot.inventory.slots=full.slice(0,44);
    expect(await r.report()).toMatchObject({failed:true,text:expect.stringContaining('未同步')});
    r.bot.inventory.slots=full;
    expect(await r.report()).not.toMatchObject({failed:true});
  } finally {r.close();}
});

it('ignores history, another inventory, storage, counts in reports, alternatives and non-minimum conditions',()=>{
  for (const judgment of ['箱内空位充足','背包里的空位是否足够','同伴背包空位≥3','上次背包空位≥3',
    '背包空位不足','背包空位≥2或先交付','背包空位≥1，除非不用','背包里有至少3组材料','空位充足',
    '背包留了2个空位，箱内空位充足','背包空位充足时再检查','背包东西不多，空位足够','背包空位 0'])
    expect(carriedSpaceCriterion({judgment})).toBeUndefined();
  expect(carriedSpaceCriterion({judgment:'背包至少2个空位'})).toMatchObject({minimum:2});
  expect(carriedSpaceCriterion({judgment:'背包空位充足',verify:[{source:'inventory',item:'arrow',count:{op:'>=',n:1}}]})).toBeUndefined();
});

it('does not guess space from missing data, container slots, or partial reads',()=>{
  const context = (slots:number|null) => ({
    inventoryReady:()=>true,world:{inventoryReady:()=>true},freeInventorySlots:()=>slots,
  }) as unknown as GoalProbeContext;
  for (const slots of [37,-1,1.5,NaN,null]) expect(confirmedFreeSlots(context(slots))).toBeNull();
  expect(confirmedFreeSlots({...context(2),inventoryReady:()=>false})).toBeNull();
  expect(confirmedFreeSlots()).toBeNull();
  const step={do:'整理行囊',judgment:'背包空格≥2',verify:null,state:'pending',evidence:null,completedAt:null} as const;
  const g={slot:1,plan:{steps:[step],readyAnnounced:false}};
  expect(goalSpaceGaps([g],context(0))).toEqual([{slot:1,free:0,required:2}]);
  expect(goalSpaceGaps([{...g,status:'paused'}],context(0))).toEqual([]);
  expect(goalSpaceGaps([{...g,status:'blocked'}],context(0))).toEqual([]);
  expect(goalSpaceGaps([g],context(36))).toEqual([]);
  const invalid={...step,judgment:'背包空格≥37'};
  expect(goalSpaceGaps([{...g,plan:{...g.plan,steps:[invalid]}}],context(36)))
    .toEqual([{slot:1,free:36,required:37}]);
  expect(goalSpaceGaps([g],context(null))).toEqual([{slot:1,free:null,required:2}]);
});
