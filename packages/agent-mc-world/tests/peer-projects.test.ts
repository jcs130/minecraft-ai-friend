import {expect,it,vi} from 'vitest';
import {Vec3} from 'vec3';
import type { Bot } from 'mineflayer';
import {CooperationFocus} from '../core/cooperation-focus.ts';
import {MinecraftWorld} from '../core/world.ts';
import {MINECRAFT_CLIENT_DEFAULTS} from '../src/client/config.ts';
import {stalledPathBudget} from '../core/travel.ts';
import {randomUUID} from 'node:crypto';
import {methodHarness} from './method-harness.ts';
import {installWorldIdentity} from '../core/world-scope.ts';

it('checks the current entity as well as the roster before showing or servicing a cooperation plan',()=>{
  const h=methodHarness('1.21.1');
  try {
    const w=h.world as any, id=randomUUID(),name='Peer';
    const entity={id:7,type:'player',username:name,uuid:id,isValid:true,position:new Vec3(4.5,64,0.5)};
    const bot=Object.assign(h.bot,{username:'Self',players:{[name]:{username:name,uuid:id,entity}}});
    w.bridge.connectionState={ready:true,phase:'ready',protocolState:'play'};
    installWorldIdentity(h.bot as unknown as Bot);
    h.bot._client.emit('login',{worldName:'minecraft:overworld'});
    const hint=()=>w.requestFacts().parts.find((p:{key:string})=>p.key==='commitments')?.text??'';
    const t=Date.now();
    expect(w.notePeerPlan(name,'public','我缺面包，过来帮我',t)).toBe(true);
    expect(hint()).toContain(name);
    entity.uuid=id.replaceAll('-','').toUpperCase();
    expect(hint()).toContain(name);
    entity.uuid=randomUUID();
    expect(hint()).not.toContain(name);
    expect(w.notePeerPlan(name,'public','需要盔甲，来帮我',t+1)).toBe(false);
    w.servicePeerWork(bot,t+2);
    expect(w.cooperationFocus.pending).toBe(false);
    entity.uuid=id;
    expect(hint()).not.toContain(name);
  } finally {h.close();}
});

const t=1000000,online=(name:string)=>name==='Peer'?'account':undefined;
function queue(channel:'public'|'party'|'private'='party',text='我缺面包，过来帮我'){
  const q=new CooperationFocus();
  const publish=vi.fn(),join=vi.fn((name:string)=>q.link('one',name,'account',37,t+5));
  const ports={online,distance:()=>8,canJoin:()=>true,join,publish,
    inventory:()=>({stacks:[{name:'bread',count:19}],reserved:[{item:'bread',reserved:9}]}),
    terrain:()=>({biome:'jagged_peaks',at:[1,64,0] as [number,number,number]})};
  q.observe('one','Peer','account',channel,text,t);
  return {q,publish,join,ports};
}
it('prepares real surplus without touching reserved supplies and dispatches once after a mutual agreement',()=>{
  const {q,ports,publish,join}=queue();
  q.service('one',t+1,ports);
  expect(publish.mock.calls[0][1]).toContain('bread×2');
  expect(join).not.toHaveBeenCalled();
  q.sent('one','Peer','account','我这就过去帮你',t+2);
  q.service('one',t+3,{...ports,canJoin:()=>false});
  expect(join).not.toHaveBeenCalled();
  q.service('one',t+5,ports);
  q.service('one',t+6,ports);
  expect(join.mock.calls).toEqual([['Peer']]);
  expect(q.settle('one',36,t+8,()=>true)).toBeUndefined();
  expect(q.settle('one',37,t+9,()=>false)).toBe('blocked');
  expect(q.settle('one',37,t+10,()=>true)).toBeUndefined();
  q.service('one',t+11,ports);
  expect(join).toHaveBeenCalledTimes(1);
});
it('uses the physical world, visible identity and a fresh invitation and never repeats a rejected queue operation',()=>{
  for(const variant of ['new-id','wrong-world','distant','busy','refused','stale','not-asked','hypothetical','cancelled','unseen','rejected']){
    const {q,ports,join}=queue('private',variant==='not-asked'?'我没有面包':variant==='refused'?'我缺面包，别来':'我缺面包，来找我');
    q.sent('one','Peer','account',variant==='hypothetical'?'如果我来找你呢？':'我来找你',t+1);
    if(variant==='cancelled')q.observe('one','Peer','account','private','不用过来了',t+2);
    if(variant==='rejected')join.mockImplementation(()=>undefined);
    for(let i=0;i<2;i++)q.service(variant==='wrong-world'?'two':'one',t+3+i+(variant==='stale'?120000:0),{
      ...ports,online:()=>variant==='new-id'?'other':'account',canJoin:()=>variant!=='busy',
      distance:()=>variant==='distant'?50:variant==='unseen'?undefined:7});
    expect(join.mock.calls.length,variant).toBe(variant==='rejected'?1:0);
  }
});
it('finds terrain in the course of another task, without revealing private plans',()=>{
  for(const channel of ['party','private'] as const){
    const {q,ports,publish,join}=queue(channel,'我在找山地做任务');
    q.service('one',t+1,{...ports,terrain:()=>({biome:'plains',at:[3,63,8]})});
    q.service('one',t+2,ports);q.service('one',t+3,ports);
    expect(join).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledTimes(2);
    if(channel==='party')expect(publish.mock.calls[1][1]).toContain('jagged_peaks');
    else expect(JSON.stringify(publish.mock.calls)).not.toMatch(/Peer|山地|jagged_peaks|1,64/);
  }
});
it('does not turn a nudge into a new retry allowance but resets after a real exit or task switch',()=>{
  const bot={game:{dimension:'overworld'},entity:{position:new Vec3(0,65,0)}} as Bot;
  expect(stalledPathBudget(bot,5,true,t)).toBe(1);
  bot.entity.position.x+=0.32;
  expect(stalledPathBudget(bot,5,true,t+2400)).toBe(2);
  expect(stalledPathBudget(bot,6,false,t+2401)).toBe(0);
  expect(stalledPathBudget(bot,5,false,t+19000)).toBe(0);
  bot.entity.position.x+=3;
  expect(stalledPathBudget(bot,5,false,t+2500)).toBe(0);
});
it('recognizes an exact duplicate goal write without changing evidence or consuming a future step',async()=>{
  const w=new MinecraftWorld({cfg:structuredClone(MINECRAFT_CLIENT_DEFAULTS)});
  const tool=w.tools().find(x=>x.name==='mc_goal')!;
  const call=(args:Record<string,unknown>)=>tool.handler(args,{} as never);
  await call({add:{text:'Walk',plan:[{do:'meet',judgment:'sight'},{do:'report',judgment:'message'}]}});
  const exact={milestone:{slot:1,step:1,judgment:'I saw the path'}};
  await call(exact);
  expect(await call(exact)).toMatchObject({data:{status:'unchanged',changed:false,step:1,goalCompleted:false}});
  expect(await call({milestone:{slot:1,step:1,judgment:'another account'}})).toMatchObject({failed:true});
});

it('only a fresh directed invitation from the same unique account can lift a private deferral',()=>{
  const w=new MinecraftWorld({cfg:structuredClone(MINECRAFT_CLIENT_DEFAULTS),botName:'测试员'}) as any;
  const players:Record<string,{uuid:string;username:string}>={Peer:{uuid:'account',username:'Peer'},Other:{uuid:'other',username:'Other'}};
  const q=new CooperationFocus();
  Object.assign(w,{bridge:{bot:{username:'Tester',players}},cooperationFocus:q,helpScope:()=> 'one',chatName:()=> 'Tester'});
  const invite='测试员！我恢复了，现在一起去探险吗？';
  expect(w.notePeerPlan('Peer','private','我卡住了，等我恢复就去。',t)).toBe(true);
  expect(q.hint('one',online,t+1)).toBeUndefined();
  expect(w.noteDirectedPeerPlan('account','Other，一起去探险吗？',t+2)).toBe(false);
  expect(w.noteDirectedPeerPlan('unrelated',invite,t+2)).toBe(false);
  expect(w.noteDirectedPeerPlan('account',invite,t-1)).toBe(false);
  players.Clone={uuid:'account',username:'Clone'};
  expect(w.noteDirectedPeerPlan('account',invite,t+3)).toBe(false);
  delete players.Clone;
  expect(q.availableAt('one','Peer','account',t+4)).toBeGreaterThan(t+4);
  expect(w.noteDirectedPeerPlan('account',invite,t+5)).toBe(true);
  expect(q.availableAt('one','Peer','account',t+6)).toBe(0);
  expect(w.noteDirectedPeerPlan('account',invite,t+7)).toBe(false);
});

it('binds an autonomous meeting to normal walk-only admission without replacing another task',()=>{
  const {q}=queue('public');
  const w=new MinecraftWorld({cfg:structuredClone(MINECRAFT_CLIENT_DEFAULTS)}) as any;
  const bot={blockAt:()=>({name:'air'}),_client:{state:'play'},health:20,food:15,entity:{onGround:true,position:new Vec3(0,65,0)},
    players:{Peer:{uuid:'account',entity:{isValid:true,onGround:true,position:new Vec3(5,65,3)}}},inventory:{}};
  q.sent('one','Peer','account','我过去帮你',t+1);
  const send=vi.fn((_tool,args,_parse,receipt)=>receipt({accepted:true,taskId:9}));
  Object.assign(w,{bridge:{bot,connectionState:{ready:true}},cooperationFocus:q,helpScope:()=> 'one',
    restrictedWorld:()=>false,peerDistance:()=>6,canIdle:()=>true,connectionReadiness:()=>({ready:true}),
    commandBlock:()=>false,enqueueTool:send,emit:vi.fn(),reservedGoalMaterials:()=>[],
    snapshot:()=>({invSynced:true,inventory:[{name:'bread',count:12}]})});
  w.servicePeerWork(bot,t+2);
  w.servicePeerWork(bot,t+5);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][1]).toEqual({steps:[{skill:'goto',at:[5,65,3],walkOnly:true}],queue:'append'});
  expect(q.settle('one',9,t+6,()=>true)).toBe('nearby');
});
it('prepares a route while an invitation is deferred without sending an invitation or following',()=>{
  const {q,ports,publish,join}=queue('party','我在找山地，先缓缓');
  q.sent('one','Peer','account','我过去帮你',t+1);
  q.service('one',t+2,ports);
  expect(publish.mock.calls.at(-1)?.[1]).toContain('jagged_peaks');
  expect(join).not.toHaveBeenCalled();
});

it('shares a simultaneous summary only within the original dispatch context',async()=>{
  const w=new MinecraftWorld({cfg:structuredClone(MINECRAFT_CLIENT_DEFAULTS)}) as any;
  const handler=vi.fn(async()=>({data:{mode:'summary'},text:'read'}));
  const read=w.guardedTool({name:'mc_observe',handler}).handler;
  const args={mode:'summary'}, ctx={role:'main'};
  await Promise.all([read(args,ctx),read(args,ctx),read(args,{...ctx})]);
  expect(handler).toHaveBeenCalledTimes(2);
  await Promise.all([read(args,ctx),read({...args,detail:'full'},ctx),read({...args,detail:'full'},ctx)]);
  expect(handler).toHaveBeenCalledTimes(5);
});

it('checks a requested profession locally, rate limits misses and only publishes one actual sighting',()=>{
  const {q,ports,publish}=queue('party','我在找制图师，有位置线索吗？');
  const villager=vi.fn((job:string):number[]|undefined=>undefined);
  q.service('one',t+1,{...ports,villager});
  q.service('one',t+150,{...ports,villager});
  expect(villager.mock.calls).toEqual([['制图师']]);
  expect(publish.mock.calls.some(c=>String(c[1]).includes('亲眼'))).toBe(false);
  villager.mockReturnValue([9,72,3]);
  q.service('one',t+2600,{...ports,villager});
  q.service('one',t+5500,{...ports,villager});
  expect(villager).toHaveBeenCalledTimes(2);
  expect(publish.mock.calls.filter(c=>String(c[1]).includes('制图师，位置 [9,72,3]'))).toHaveLength(1);
});
it('yields at the first busy milestone and only accepts a fresh decision after its original task clears',async()=>{
  const w=new MinecraftWorld({cfg:structuredClone(MINECRAFT_CLIENT_DEFAULTS)}) as any;
  const tool=w.tools().find((x:any)=>x.name==='mc_goal');
  await tool.handler({add:{text:'survey',plan:[{do:'check',judgment:'receipt'}]}},{});
  let task:any={id:13,label:'in transit',skill:'goto'};
  w.executor={status:()=>({running:task,waiting:[]})};
  const attempt={milestone:{slot:1,step:1,judgment:'seen'}};
  expect(await tool.handler(attempt,{})).toMatchObject({failed:true,data:{waitingTaskId:13,executed:false},feedback:{terminalNoRetry:true}});
  task=null;
  expect((await tool.handler(attempt,{})).failed).not.toBe(true);
});
