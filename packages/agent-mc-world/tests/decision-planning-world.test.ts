import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { parseSteps } from '../core/skills.ts';
import { describeSkill } from '../core/receipt.ts';
import { skillUse } from '../core/skills-interact.ts';
import { compactWorkExecutionEvidence } from '../src/contracts/continuation-evidence.ts';
import { expect,it,vi } from 'vitest';
import { methodHarness } from './method-harness.ts';
import { storageWindow, isEntityMenu } from '../core/window-semantics.ts';
import { installWorldIdentity } from '../core/world-scope.ts';

function fixture() {
  const f=methodHarness('1.21.1');
  const detach=installWorldIdentity(f.bot as unknown as Bot);
  f.bot._client.emit('respawn',{worldState:{name:'minecraft:overworld',dimension:0}});
  Object.assign((f.world as any).bridge,{connectionState:{ready:true,phase:'ready'}});
  const planning=vi.fn(async()=>({next:'检查用地',verify:'确认通行',alternative:'换地点'}));
  Object.assign(f.host,{planMinecraft:planning});
  const push=vi.spyOn(f.host,'pushEvent');
  const ctx={role:'main',log:f.host.log,receiptFrame:{session:'s',through:0}};
  return {...f,push,ctx,planning,close:()=>{detach();f.close();}};
}

it('rejects an unsupported offer index before queueing any clicks, including direct skill calls',async()=>{
  const h=fixture();
  try {
    const order=h.world.tools().find(t=>t.name==='mc_do')!;
    const sent=vi.spyOn(h.exec,'submit');
    const useOn=vi.fn();
    Object.assign(h.bot,{useOn});
    const wrong={skill:'use' as const,target:'player',entityId:7,index:1};
    for(const target of ['player','cow','CustomTrader']){
      const steps=[{skill:'use',target:'player',entityId:7},{...wrong,target}];
      const result=await order.handler({steps},h.ctx);
      expect(result).toMatchObject({failed:true,text:expect.stringMatching(/index.*villager.*服务器交易入口/)});
    }
    expect(sent).not.toHaveBeenCalled();
    await expect(skillUse(h.bot as unknown as Bot,wrong,{aborted:()=>false} as never)).rejects.toThrow(/index.*villager/);
    expect(useOn).not.toHaveBeenCalled();
  } finally { h.close(); }
});

it('keeps native trades and plain entity inspection distinct in the contract and task label',()=>{
  for(const target of ['villager','wandering_trader']){
    const action={skill:'use' as const,target,index:3,times:2};
    expect(parseSteps([action])).toMatchObject({steps:[expect.objectContaining(action)]});
    expect(describeSkill(action)).toContain('尝试');
    expect(describeSkill(action)).not.toContain('成交');
  }
  expect(parseSteps([{skill:'use',target:'player',entityId:7}])).toHaveProperty('steps');
});

it.each([1,3])('retains merchant inspection evidence after a real executor landing with times %i',async times=>{
  const h=fixture();
  try {
    const order=h.world.tools().find(t=>t.name==='mc_do')!;
    const bot=h.bot as unknown as Bot;
    bot.physicsEnabled=false;
    bot.world.raycast=()=>null;
    bot.lookAt=vi.fn(async()=>{});
    bot.entities[7]={id:7,type:'player',name:'player',username:'Fixture',position:new Vec3(1.5,64,0.5),
      isValid:true,height:1.8,metadata:[]} as unknown as Bot['entity'];
    const useOn=vi.fn(()=>{Object.assign(bot,{currentWindow:{id:42,type:'minecraft:merchant',title:'Private label'}});});
    const closeWindow=vi.fn(()=>{Object.assign(bot,{currentWindow:null});});
    Object.assign(bot,{useOn,closeWindow});
    const first=await order.handler({steps:[{skill:'use',target:'player',entityId:7,times}]},h.ctx);
    expect(first).not.toHaveProperty('failed',true);
    await vi.waitFor(()=>expect((h.world as any).lastFinishedTask?.steps?.[0]).toBeDefined(),{timeout:3000});
    const terminal=(h.world as any).lastFinishedTask;
    const step=terminal.steps[0];
    expect(step.observation).toMatchObject({kind:'merchant-window',action:'inspect',tradeSubmitted:false});
    expect(step.outcome).toBe(times===1?'ok':'partial');
    expect(step.detail.text).toContain('未提交交易');
    expect(step.detail.text).not.toContain('Private label');
    expect(compactWorkExecutionEvidence({steps:[step]})).toMatchObject({
      steps:[{detail:{text:expect.stringContaining('未提交交易')}}],
    });
    expect(useOn).toHaveBeenCalledTimes(1);
    expect(closeWindow).toHaveBeenCalledTimes(1);
  } finally { h.close(); }
});

it.each([
  { target: 'player', next: {skill:'menu_click',slot:0}, outcome: 'fail' },
  { target: 'player', next: {skill:'take',item:'wheat',count:2,from:'open'}, outcome: 'fail' },
  { target: 'villager', next: {skill:'menu_click',name:'bread'}, outcome: 'fail' },
  { target: 'villager', next: {skill:'menu_close'}, outcome: 'noop' },
  { target: 'villager', next: {skill:'menu_close'}, outcome: 'fail', replaces: true },
  { target: 'player', next: {skill:'menu_close'}, outcome: 'noop' },
])('keeps a deliberate $target inspection before $next.skill without a second window action', async ({target,next,outcome,replaces}) => {
  const h = fixture();
  try {
    const order = h.world.tools().find(t=>t.name==='mc_do')!;
    const bot = h.bot as unknown as Bot;
    bot.physicsEnabled = false;
    bot.world.raycast = () => null;
    bot.lookAt = vi.fn(async()=>{});
    bot.entities[7] = {id:7, type:target==='player'?'player':'mob', name:target, username:'Fixture',
      position:new Vec3(1.5,64,0.5),isValid:true,height:1.8,metadata:[]} as unknown as Bot['entity'];
    const win = {id:42,type:'minecraft:merchant',title:'Private label',slots:Array(39).fill(null),
      inventoryStart:3,inventoryEnd:39,trade:vi.fn(),trades:[{inputItem1:{name:'emerald',count:2},
      outputItem:{name:'bread',count:6},nbTradeUses:0,maximumNbTradeUses:10}]};
    const open = vi.fn(()=>{
      Object.assign(bot,{currentWindow:win});
      bot.emit('windowOpen',win as never);
      return win;
    });
    const replacement={id:42, type:'minecraft:generic_9x3', title:'New view',slots:Array(63).fill(null),inventoryStart:27,inventoryEnd:63};
    const closeWindow = vi.fn(()=>{
      Object.assign(bot,{currentWindow:null});
      bot.emit('windowClose',win as never);
      if(replaces) {
        Object.assign(bot,{currentWindow:replacement});
        bot.emit('windowOpen',replacement as never);
      }
    });
    const clickWindow = vi.fn();
    Object.assign(bot,{useOn:open,openVillager:async()=>open(),closeWindow,clickWindow});
    const first = await order.handler({steps:[{skill:'use',target,entityId:7},next]},h.ctx);
    expect(first).not.toHaveProperty('failed',true);
    await vi.waitFor(()=>expect((h.world as any).lastFinishedTask?.steps?.[1]).toBeDefined(),{timeout:3200});
    const terminal = (h.world as any).lastFinishedTask;
    const [peek, tail] = terminal.steps;
    expect(peek).toMatchObject({outcome:'ok',observation:{kind:'merchant-window',action:'inspect',tradeSubmitted:false,entityId:7}});
    expect(peek.detail.text).toContain('未提交交易');
    if(target==='villager') expect(peek.detail.text).toMatch(/1号:2绿宝石→6面包/);
    expect(tail.outcome).toBe(outcome);
    expect(terminal.kind).toBe(outcome==='fail'?'blocked':'done');
    expect(tail.detail.text).toMatch(/交易窗.*已关/);
    expect(terminal.text).not.toMatch(/没有打开容器窗口/);
    if(outcome==='fail') {
      expect(tail.decision).toMatchObject({retryable:false,status:'blocked',reason:'merchant-window-closed'});
      expect(tail.detail.text).toContain(target==='player'?'服务器交易入口':'index');
    }
    expect(JSON.stringify(compactWorkExecutionEvidence({steps:terminal.steps}))).not.toContain('Private label');
    expect(open).toHaveBeenCalledTimes(1);
    expect(closeWindow).toHaveBeenCalledTimes(1);
    expect(clickWindow).not.toHaveBeenCalled();
    expect(win.trade).not.toHaveBeenCalled();
    expect(bot.currentWindow).toBe(replaces?replacement:null);
  } finally { h.close(); }
});

it('keeps a targeted player menu readable and never treats its icons as transferable stock',async()=>{
  const h=fixture();
  try {
    const bot=h.bot as unknown as Bot;
    bot.physicsEnabled=false;
    bot.world.raycast=()=>null;
    bot.lookAt=vi.fn(async()=>{});
    bot.entities[7]={id:7,type:'player',name:'player',username:'Fixture',position:new Vec3(1.5,64,0.5),
      isValid:true,height:1.8,metadata:[]} as unknown as Bot['entity'];
    // methodHarness constructs its executor independently of World.start.
    (h.exec as any).opts.onDrain = (info?:{lastSkill?:string})=>(h.world as any).onWindowDrain(info?.lastSkill);
    const menu={id:12,type:'minecraft:generic_9x3',title:'Town counter',slots:Array(63).fill(null),
      inventoryStart:27,inventoryEnd:63};
    menu.slots[4]={type:1,name:'wheat',count:9};
    const clickWindow=vi.fn();
    const useOn=vi.fn(()=>{Object.assign(bot,{currentWindow:menu});bot.emit('windowOpen',menu as never);});
    const closeWindow=vi.fn(()=>{Object.assign(bot,{currentWindow:null});});
    Object.assign(bot,{useOn,closeWindow,clickWindow});
    const run=(args:unknown)=>h.world.tools().find(t=>t.name==='mc_do')!.handler(args as never,h.ctx);
    await run({steps:[{skill:'use',target:'player',entityId:7}]});
    await vi.waitFor(()=>expect((h.world as any).lastFinishedTask?.steps?.[0]?.outcome).toBe('ok'),{timeout:3200});
    await vi.waitFor(()=>expect((h.world as any).interactiveMenuGrace?.window).toBe(menu),{timeout:2000});
    expect(closeWindow).not.toHaveBeenCalled();
    expect(isEntityMenu(menu)).toBe(true);
    expect(storageWindow(menu)).toBe(false);
    expect(storageWindow({...menu})).toBe(true);
    const read=await h.world.tools().find(t=>t.name==='mc_window')!.handler({},h.ctx);
    expect(read.text).toContain('wheat');
    const inspection=(h.world as any).lastFinishedTask;
    const attempt=await run({steps:[{skill:'take',item:'wheat',count:1,from:'open'}]});
    if(!attempt.failed){
      await vi.waitFor(()=>expect((h.world as any).lastFinishedTask).not.toBe(inspection),{timeout:3000});
      expect((h.world as any).lastFinishedTask.steps[0].outcome).toBe('fail');
    }
    expect(clickWindow).not.toHaveBeenCalled();
    expect(useOn).toHaveBeenCalledTimes(1);
  }finally{h.close();}
});

it('refuses an indexed trade with a dependent GUI action before any spend or queue change',()=>{
  const h=fixture();
  try {
    for(const target of ['villager','wandering_trader']) {
      const use={skill:'use' as const,target,index:1};
      for (const next of [{skill:'menu_click' as const,slot:0},{skill:'menu_close' as const},{skill:'stow' as const,item:'stone',count:1,into:'open' as const}]) {
        const pair=[use,next];
        expect(parseSteps(pair)).toMatchObject({error:expect.stringMatching(/index.*自动关窗.*未发送/)});
        expect(h.exec.submitDetailed(pair,'now')).toMatchObject({accepted:false,rejection:{rule:'trade.closed-window'}});
      }
      expect(parseSteps([use,{skill:'look',at:[0,65,2]}])).toHaveProperty('steps');
    }
  } finally { h.close(); }
});

it.each([true,false])('reconciles an immediate reissue of a failed entity batch only on stable ground (%s)',async grounded=>{
  const h=fixture();
  try {
    const order=h.world.tools().find(t=>t.name==='mc_do')!;
    const sent=vi.spyOn(h.exec,'submit');
    const steps=[{skill:'use',target:'villager',entityId:333},{skill:'use',target:'villager',entityId:333,index:1,times:1}];
    const first=await order.handler({steps,queue:'afterCheckpoint'},h.ctx);
    expect(first).not.toHaveProperty('failed',true);
    await vi.waitFor(()=>expect(h.push.mock.calls.some(([e])=>e.type==='minecraft.task')).toBe(true),{timeout:1800});
    // No server physics ticks run inside this harness. Sample support at
    // the point of the next admission, after the first terminal.
    h.bot.entity.onGround=grounded;
    const retry=await order.handler({steps,queue:'now'},h.ctx);
    if(!grounded) {
      expect(sent).toHaveBeenCalledTimes(2);
      expect(retry).not.toMatchObject({feedback:{code:'queue.terminal-in-transit'}});
      return;
    }
    expect(retry).toMatchObject({feedback:{code:'queue.terminal-in-transit'},
      data:{original:{id:1,phase:'blocked'},dispatched:false,goal_completed:false}});
    expect(sent).toHaveBeenCalledOnce();
    expect(h.push.mock.calls.filter(([e])=>e.type==='minecraft.task')).toHaveLength(1);
    await order.handler({steps,queue:'now'},{...h.ctx,receiptFrame:{session:'s',through:Date.now()}});
    expect(sent).toHaveBeenCalledTimes(2);
  } finally {h.close();}
});

it('connects the real goal board to the planning lane and accepts no autonomous completion',async()=>{
  const h=fixture();
  try {
    const goal=h.world.tools().find(t=>t.name==='mc_goal')!;
    const reply=await goal.handler({add:{text:'修建道路',plan:[
      {do:'核对用地',judgment:'允许施工'},{do:'检查地基',judgment:'下方有支撑'},{do:'铺路',verify:{source:'path',dimension:'minecraft:overworld',at:[1,63,1],to:[5,63,1],is:'cobblestone',minCells:5}}
    ]}},h.ctx);
    expect(reply, JSON.stringify(reply)).not.toHaveProperty('failed',true);
    await vi.waitFor(()=>expect(h.planning).toHaveBeenCalledOnce(),{timeout:1400});
    expect(h.push.mock.calls.some(([e])=>e.type==='minecraft.analysis'&&e.text?.includes('未执行、未验收'))).toBe(true);
    expect(h.exec.status().running).toBeFalsy();
    expect(h.exec.status().waiting).toHaveLength(0);
  } finally {h.close();}
});

it('reuses the exact terminal even when the executor drained during the next inference',async()=>{
  const h=fixture();
  try {
    const order=h.world.tools().find(t=>t.name==='mc_do')!;
    const sent=vi.spyOn(h.exec,'submit');
    const first=await order.handler({steps:[{skill:'find',target:'oak_log',direction:'west',distance:16}]},h.ctx);
    expect(first).not.toHaveProperty('failed',true);
    await vi.waitFor(()=>expect(h.push.mock.calls.some(([e])=>e.type==='minecraft.task')).toBe(true),{timeout:1800});
    const repeat=await order.handler({steps:[{distance:16,skill:'find',direction:'west',target:'oak_log'}]},h.ctx);
    expect(repeat).toMatchObject({feedback:{code:'queue.terminal-in-transit'},data:{original:{id:1},dispatched:false}});
    expect(sent).toHaveBeenCalledOnce();
    expect(h.planning).not.toHaveBeenCalled();
  } finally {h.close();}
});
