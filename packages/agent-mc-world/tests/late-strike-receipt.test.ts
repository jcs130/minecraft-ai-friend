import { it,expect,vi } from 'vitest';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import type { SkillCall } from '../core/skills.ts';
import { absentMobTarget } from '../core/precheck.ts';
import { TaskReceiptWindow } from '../core/task-receipt-window.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

const steps=[{skill:'attack',target:'zombie',mode:'melee'}] satisfies SkillCall[];
const request={session:'decision',through:2_000};
function replay(phase='done') {
  const book=new TaskReceiptWindow();
  const k=book.identify('here',request,'replace',steps);
  book.admittedTask(18,k.key,k.interaction,k.strike);
  book.settle(18,phase,'attack: ok',4_320);
  return {book,key:k.strike};
}

it('returns the late strike receipt only when there is no current target or live owner',()=>{
  const {book,key}=replay();
  expect(key).toBeTruthy();
  expect(book.key('here',request,'replace',steps)).toBeUndefined();
  expect(book.readDrainedStrike(key,request,4_491,()=>false)).toBeUndefined();
  const res=book.readDrainedStrike(key,request,4_491,()=>true);
  expect(res).toMatchObject({data:{status:'reused',original:{id:18,phase:'completed'},goal_completed:false,dispatched:false}});
  expect(res?.text).not.toContain('击杀');
});

it('refuses to infer an absent enemy from a different decision, stale timer, or incomplete task',()=>{
  const {book,key}=replay();
  const inspect=vi.fn(()=>true);
  const other=(scope:string,frame:typeof request,order:SkillCall[])=>book.identify(scope,frame,'replace',order).strike;
  for(const k of [other('other',request,steps),other('here',{...request,session:'elsewhere'},steps),
    other('here',request,[{...steps[0],target:'skeleton'}]),other('here',request,[{...steps[0],entityId:5}])])
    expect(book.readDrainedStrike(k,request,4_491,inspect)).toBeUndefined();
  for(const at of [4_319,7_321])expect(book.readDrainedStrike(key,request,at,inspect)).toBeUndefined();
  expect(book.readDrainedStrike(key,{...request,through:4_320},4_491,inspect)).toBeUndefined();
  for(const phase of ['blocked','partial','cancelled','suspended','reflex']){
    const r=replay(phase);
    expect(r.book.readDrainedStrike(r.key,request,4_491,inspect)).toBeUndefined();
  }
  book.admittedTask(19,'other');
  expect(book.readDrainedStrike(key,request,4_491,inspect)).toBeUndefined();
  expect(inspect).not.toHaveBeenCalled();
});

it('does not collapse chained, immediate, planned, sustained or explicit weapon attacks',()=>{
  const {book}=replay();
  for(const mode of ['append','now','afterCheckpoint']) expect(book.identify('here',request,mode,steps)).toEqual({});
  for(const order of [[...steps,...steps],[{...steps[0],times:3}],[{...steps[0],mode:'kite'}],
    [{...steps[0],weapon:'unarmed'}],[{...steps[0],noRetreat:true}]] as SkillCall[][])
    expect(book.identify('here',request,'replace',order)).toEqual({});
});

it('keeps player names, unsupported targets and incomplete entity feeds outside this check',()=>{
  const bot={entity:{position:new Vec3(0,64,0)},registry:{entitiesByName:{zombie:{},player:{}}}} as unknown as Bot;
  const empty=(target:string,entityId?:number)=>absentMobTarget(bot,{skill:'attack',target,entityId});
  expect(empty('zombie')).toBe(false);
  Object.assign(bot,{entities:{},players:{Zombie:{}}});
  expect(empty('zombie')).toBe(false);
  expect(empty('player')).toBe(false);
  expect(empty('example_name')).toBe(false);
  expect(empty('mod:zombie')).toBe(false);
  expect(empty('minecraft:zombie')).toBe(true);
  Object.assign(bot,{players:{},entities:{4:{id:4,type:'mob',name:'zombie',position:new Vec3(2,64,0)}}});
  expect(empty('zombie')).toBe(false);
  expect(empty('zombie',4)).toBe(false);
  expect(empty('zombie',5)).toBe(true);
});

it('checks the live entity list on the real mc_do path before skipping a stale no-target swing',async()=>{
  const h=methodHarness('1.21.1');
  const detach=installWorldIdentity(h.bot as unknown as Bot);
  try{
    h.bot._client.emit('respawn',{worldState:{name:'minecraft:overworld',dimension:0}});
    Object.assign((h.world as any).bridge,{connectionState:{ready:true,phase:'ready'}});
    const push=vi.spyOn(h.host,'pushEvent');
    const sent=vi.spyOn(h.exec,'submit');
    const ctx={role:'main',log:h.host.log,receiptFrame:request};
    const call=h.world.tools().find(t=>t.name==='mc_do')!;
    const r=await call.handler({steps},ctx);
    expect(r).not.toHaveProperty('failed',true);
    await vi.waitFor(()=>expect(push.mock.calls.some(([e])=>e.type==='minecraft.task')).toBe(true),{timeout:1800});
    const repeat=await call.handler({steps},ctx);
    expect(repeat).toMatchObject({feedback:{code:'queue.terminal-in-transit'},data:{original:{id:1},dispatched:false}});
    expect(sent).toHaveBeenCalledOnce();
    expect(push.mock.calls.filter(([e])=>e.type==='minecraft.task')).toHaveLength(1);
    Object.assign(h.bot.entities,{22:{id:22,type:'mob',name:'zombie',position:new Vec3(2,64,0),height:1.8,width:0.6}});
    sent.mockImplementationOnce(()=>false);
    await call.handler({steps},ctx);
    expect(sent).toHaveBeenCalledTimes(2);
  } finally {detach();h.close()}
});
