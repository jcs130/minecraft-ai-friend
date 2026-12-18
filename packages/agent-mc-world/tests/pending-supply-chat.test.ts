import type { Bot } from 'mineflayer';
import { expect, it } from 'vitest';
import { prematureSupplyClaim } from '../core/material-conversation.ts';
import { methodHarness } from './method-harness.ts';

const claim = '砍树去啦～东边橡木树林的橡木原木到手了，回去补木板。';
const steps = [{skill:'goto',at:[6,64,7]}, {skill:'harvest',block:'oak_log',at:[6,65,7]}];

it('refuses a claim of a later harvest at the player chat boundary without touching ongoing travel',async()=>{
  const r = methodHarness('1.21.1');
  const task = {steps,stepIndex:0,flag:{aborted:false,epoch:0}};
  try {
    Reflect.get(r.world,'bridge').connectionState = {ready:true};
    Reflect.set(r.exec,'task',task);
    const tool=r.world.tools().find(t=>t.name==='mc_chat')!;
    const ctx={role:'test',log:r.host.log,callId:'travelling'};
    const refused=await tool.handler({text:claim},ctx);
    expect(refused.data).toMatchObject({code:'SUPPLY_NOT_YET_ACQUIRED',sent:false,terminal:true,retryable:false});
    expect(r.said).toEqual([]);
    expect(r.exec.pendingSupply()).toBe('oak_log');
    expect(task.flag.aborted).toBe(false);
    r.bot.inventory.slots[45]={name:'oak_log',count:1};
    await tool.handler({text:claim},{...ctx,callId:'carried'});
    expect(r.said).toEqual([claim]);
  } finally {Reflect.set(r.exec,'task',null);r.close();}
});

it('never uses a cancelled task, previous world, completed step, dry run, or queued chat step',()=>{
  const r = methodHarness('1.21.1');
  try {
    for(const patch of [
      {flag:{aborted:true,epoch:0}}, {flag:{aborted:false,epoch:2}}, {stepIndex:1},
      {steps:[{...steps[0],dryRun:true},steps[1]]}, {steps:[{skill:'chat',text:claim},steps[1]]},
    ]){
      Reflect.set(r.exec,'task',{steps,stepIndex:0,flag:{aborted:false,epoch:0},...patch});
      expect(r.exec.pendingSupply()).toBeUndefined();
    }
  } finally {Reflect.set(r.exec,'task',null);r.close();}
});

it('checks exact names and only direct possession claims with a settled empty count',()=>{
  const r=methodHarness('1.21.1');
  try {
    const bot = r.bot as unknown as Bot;
    const test=(text:string)=>prematureSupplyClaim(text,bot,true,'minecraft:oak_log');
    for(const text of [claim,'我拿到了橡木原木','我刚砍到橡木原木了！'])
      expect(test(text)?.data.code).toBe('SUPPLY_NOT_YET_ACQUIRED');
    for(const text of ['你拿到橡木原木了吗','我需要橡木原木，能帮忙吗','我去拿橡木原木了','橡木原木到手了吗',
      '还没，橡木原木到手了再说','要是橡木原木到手了，我就回来','昨天我拿到了橡木原木','橡木原木到手了，已经用掉了',
      '听说，橡木原木到手了','我拿到了深色橡木原木','材料都带齐了','小伙伴的橡木原木到手了'])
      expect(test(text)).toBeUndefined();
    expect(prematureSupplyClaim(claim,bot,false,'oak_log')).toBeUndefined();
    expect(prematureSupplyClaim(claim,bot,true)).toBeUndefined();
    expect(prematureSupplyClaim(claim,bot,true,'spruce_log')).toBeUndefined();
    Object.assign(bot.inventory,{selectedItem:{name:'oak_log',count:1}});
    expect(test(claim)).toBeUndefined();
    Object.assign(bot.inventory,{selectedItem:null});
    Object.assign(bot,{currentWindow:{}});
    expect(test(claim)).toBeUndefined();
  } finally {r.close();}
});
