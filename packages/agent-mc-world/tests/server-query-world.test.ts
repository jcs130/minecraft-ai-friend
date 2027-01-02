import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import pathfinderPkg from 'mineflayer-pathfinder';
import type { Bot } from 'mineflayer';
import { MinecraftWorld } from '../core/world.ts';
import { installServerChatPolicy } from '../core/server-profiles.ts';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import type { ServerQueryDefinition } from '../core/server-query.ts';
import type { ToolCallContext, ToolOutcome } from '../core/support/host-contract.ts';
import { methodHarness } from './method-harness.ts';
import { installOrphanWindowClose, serverWindows } from '../core/orphan-windows.ts';
import { installServerScreens, serverScreen } from '../core/server-screens.ts';
import {readWorkerEventView,readSupervisorEventView} from '../src/context.ts';

const accessDenied = 'MC_LAND_ACCESS {"status":"deny","allowed":false,"reason":"land_permission_denied","action":"place","dimension":"minecraft:overworld","x":4,"y":64,"z":0}';
const accessDeniedText = 'CHECK 你不能破坏这里的方块';
const ChatMessage = createRequire(createRequire(import.meta.url).resolve('mineflayer'))('prismarine-chat')('1.21.1');
const report = (subject = 'Fixture') => 'REPORT ' + JSON.stringify({body:'测'.repeat(4500), subject});

class QueryWorld extends MinecraftWorld {
  protected override serverQueryDefinitions(): readonly ServerQueryDefinition[] {
    return [{ id:'self',description:'Fixture personal query',command:args=>args.length===0?'/fixture state':null,
      matchReply:(text,_args,username)=>text===`STATE ${username}` || text===`STATE ${username} 还需 9 秒`
        ?{data:{owner:username},ok:true}:null },
      { id:'access',description:'Read-only fixture permission query',command:args=>args.length===0?'/fixture query-access':null,
        matchReply:text=>text===accessDenied || text===accessDeniedText ? {ok:false}:null },
      {id:'report',description:'Structured report',command:()=>'/fixture report',
        matchReply:(text,_args,username)=>text === report(username) ? {ok:true,data:{owner:username}} : null},
      {id:'page',description:'Multipart fixture',command:()=>'/fixture page',maxReplyParts:54,
        matchReply:(text,_args,_user,parts=[])=>text.startsWith('ROW ')?{partial:true,data:{item:text.slice(4)}}:
          text===`END ${parts.length}`?{ok:true,data:{items:parts,pendingRewards:null,scope:'requested_page_only'}}:null}];
  }
  clearQueries() { this.serverQueries.reset('fixture connection lost'); }
}
const rigs: ReturnType<typeof methodHarness>[]=[];
afterEach(()=>{rigs.splice(0).forEach(r=>{(r.world as QueryWorld).clearQueries();r.close();});vi.useRealTimers();});
function rig(withBodyEvents = false) {
  const r=methodHarness('1.21.1',()=>new QueryWorld({cfg:structuredClone(MINECRAFT_DEFAULTS)}));rigs.push(r);
  Object.assign(r.bot,{username:'Fixture',supportFeature:(name:string)=>r.bot.registry.supportFeature(name),swingArm(){}});
  if (withBodyEvents) (r.world as any).hookBotEvents(r.bot);
  else { (r.world as any).hookedBots.add(r.bot); (r.world as any).hookMessageEvents(r.bot); }
  return r;
}
async function call(r:ReturnType<typeof rig>,args:Record<string,unknown>) {
  return await r.world.tools().find(t=>t.name==='mc_query')!.handler(args,{} as ToolCallContext) as ToolOutcome;
}
async function until(test:()=>boolean) {
  const end=Date.now()+4000;
  while(!test()){if(Date.now()>end)throw new Error('fixture timed out');await new Promise(r=>setTimeout(r,10));}
}
describe('independent server query through the public World tool',()=>{
  const refusal = '打开界面时无法执行指令';
  it('recovers formatted visible system text through the subject after the real chat cutoff',async()=>{
    const r=rig();
    Object.assign((r.world as any).bridge,{connectionState:{ready:true}});
    const feedback=vi.spyOn(r.world as any,'extensionServerFeedback');
    const read=call(r,{query:'report'});
    const body=report();
    const message=new ChatMessage({text:'REPORT ',extra:[{text:body.slice(7),color:'green'}]});
    expect(message.toString()).toBe(body.slice(0,4096));
    r.bot.emit('message',message,'system');
    const receipt=await read;
    expect(receipt.meta?.serverCommandRead).toBe(true);
    expect(receipt.data).toMatchObject({phase:'replied',reply:{data:{owner:'Fixture'}}});
    expect(feedback).toHaveBeenCalledWith(body);
  });
  it('accepts a native network string with MessageBuilder empty arguments, never hidden arguments',async()=>{
    const r=rig();
    Object.assign((r.world as any).bridge,{connectionState:{ready:true}});
    const feedback=vi.spyOn(r.world as any,'extensionServerFeedback');
    const read=call(r,{query:'report'});
    const body=report();
    const message=ChatMessage.fromNotch({type:'string',value:body});
    expect(message.toString()).toBe(body.slice(0,4096));
    for(const invalid of [[{text:'hidden'}],{},null,0]){
      const bad=ChatMessage.fromNotch({type:'string',value:body});
      bad.json.with=invalid;
      r.bot.emit('message',bad,'system');
    }
    await Promise.resolve();
    expect(feedback).not.toHaveBeenCalled();
    r.bot.emit('message',message,'system');
    expect((await read).data).toMatchObject({phase:'replied',reply:{data:{owner:'Fixture'}}});
    expect(feedback).toHaveBeenCalledWith(body);
  });
  it('never recovers player, mismatched, non-body, oversized or unready replies',async()=>{
    const r=rig();
    const bridge=(r.world as any).bridge;
    bridge.connectionState={ready:true};
    const feedback=vi.spyOn(r.world as any,'extensionServerFeedback');
    const read=call(r,{query:'report'});
    const body=report();
    const plain=()=>new ChatMessage({text:body});
    r.bot.emit('message',plain(),'system','player-uuid');
    r.bot.emit('message',Object.assign(plain(),{unsigned:{text:body}}),'system');
    r.bot.emit('message',Object.assign(plain(),{toString:()=>body.slice(0,4095)+'x'}),'system');
    r.bot.emit('message',new ChatMessage({text:body,extra:[{selector:'@a'}]}),'system');
    r.bot.emit('message',new ChatMessage({text:body,extra:[{translate:'key'}]}),'system');
    r.bot.emit('message',new ChatMessage({text:body,hoverEvent:{action:'show_text',contents:{text:body}}}),'system');
    r.bot.emit('message',new ChatMessage({text:body.padEnd(65537)}),'system');
    await Promise.resolve();
    bridge.connectionState.ready=false;
    r.bot.emit('message',plain(),'system');
    await Promise.resolve();
    expect(feedback).not.toHaveBeenCalled();
    bridge.connectionState.ready=true;
    r.bot.emit('message',new ChatMessage({text:report('Other')}),'system');
    await Promise.resolve();
    expect(feedback).toHaveBeenCalledWith(report('Other'));
    r.bot.emit('message',plain(),'system');
    expect((await read).data).toMatchObject({phase:'replied',reply:{data:{owner:'Fixture'}}});
  });
  it.each(['container', 'pending window', 'dialog', 'book'] as const)('keeps the active %s when the server refuses a parallel query',async kind=>{
    const r = rig(true);
    const closeWindow = vi.fn();
    Object.assign(r.bot, { closeWindow });
    const write = vi.spyOn(r.bot._client, 'write');
    const detachWindows = installOrphanWindowClose(r.bot);
    const detachScreens = installServerScreens(r.bot);
    try {
      // The menu may become visible *after* the query was sent.
      const pending = call(r, {query:'self'});
      expect(r.said).toContain('/fixture state');
      if (kind === 'container') Object.assign(r.bot, {currentWindow:{id:7}});
      if (kind === 'pending window') r.bot._client.emit('open_window', {windowId:7, inventoryType:0});
      if (kind === 'dialog') r.bot._client.emit('show_dialog', {dialog:{title:'Exchange'}});
      if (kind === 'book') r.bot._client.emit('open_book', {});
      r.bot.emit('messagestr', refusal, 'system', {text:refusal});
      expect(closeWindow).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalledWith('close_window', expect.anything());
      if (kind === 'container' || kind === 'pending window') expect(serverWindows(r.bot)?.current()?.id).toBe(7);
      else expect(serverScreen(r.bot)?.kind).toBe(kind);
      // A generic refusal carries no query identity and must not settle this read.
      expect((await pending).data).toMatchObject({phase:'sent', outcomeUnknown:true});
    } finally { detachScreens(); detachWindows(); }
  });

  it('sends one Escape for a server-confirmed untracked window, and ignores player text',()=>{
    const r = rig(true);
    const write = vi.spyOn(r.bot._client, 'write');
    const detach = installOrphanWindowClose(r.bot);
    try {
      r.bot.emit('messagestr', refusal, 'chat', {text:refusal}, 'player-uuid');
      r.bot.emit('messagestr', '<Fixture> '+refusal, 'system', {text:refusal});
      expect(write).not.toHaveBeenCalled();
      r.bot.emit('messagestr', refusal, 'system', {text:refusal});
      r.bot.emit('messagestr', refusal, 'system', {text:refusal});
      expect(write.mock.calls).toEqual([['close_window', {windowId:0}]]);
      expect(r.said).toEqual([]);
    } finally { detach(); }
  });
  it('returns a fast native reply in the original invocation while real navigation keeps progressing',async()=>{
    const r=rig();pathfinderPkg.pathfinder(r.bot as unknown as Bot);
    const run=r.runner.start({name:'fast-query-while-walking',code:'await bot.pathfinder.goto(new goals.GoalBlock(30,64,0));'});
    await until(()=>r.bot.pathfinder.goal!==null);
    const task=r.exec.currentTask!.id,goal=r.bot.pathfinder.goal,x=r.bot.entity.position.x;
    const reply=setTimeout(()=>r.bot.emit('message',{toString:()=> 'STATE Fixture'},'system'),120);
    try {
      const result=await call(r,{query:'self'});
      expect(result.data).toMatchObject({phase:'replied',goal_completed:false,reply:{data:{owner:'Fixture'}}});
      expect(r.said).toEqual(['/fixture state']);
      expect(r.exec.currentTask?.id).toBe(task);expect(r.bot.pathfinder.goal).toBe(goal);
      expect(r.runner.read(run.id)[0]?.status).toBe('running');
      await until(()=>r.bot.entity.position.x>x+.2);
    } finally {clearTimeout(reply);}
  });
  it('keeps correlated query rows in the receipt without broadcasting them as ordinary chat',async()=>{
    const r=rig();
    const read=call(r,{query:'self'});
    r.bot.emit('message',{toString:()=> 'STATE Fixture'},'system');
    const result=await read;
    expect(result.data).toMatchObject({phase:'replied',reply:{data:{owner:'Fixture'}}});
    expect(r.host.events.filter(e=>e.type==='minecraft.chat'&&e.text.includes('STATE Fixture'))).toEqual([]);
    r.bot.emit('message',{toString:()=> 'Unrelated server notice'},'system');await Promise.resolve();
    expect(r.host.events.some(e=>e.type==='minecraft.chat'&&e.text.includes('Unrelated server notice'))).toBe(true);
  });
  it('pages oversized model results and broadcasts a compact view while archiving all rows',async()=>{
    const r=rig(),read=call(r,{query:'page'});
    for(let i=0;i<54;i++)r.bot.emit('message',{toString:()=>`ROW item-${i} ${'x'.repeat(190)}`},'system');
    r.bot.emit('message',{toString:()=> 'END 54'},'system');
    const result=await read;
    expect((result.data!.reply as any).data).toMatchObject({pendingRewards:null,scope:'requested_page_only',items:expect.any(Array)});
    expect((result.data!.reply as any).data.items).toHaveLength(54);
    expect(r.host.events.filter(e=>e.type==='minecraft.chat')).toEqual([]);
    const terminal=r.host.events.find(e=>e.meta?.serverQuery)!;
    expect(terminal.text.length).toBeGreaterThan(7000);
    expect(result.text.length).toBeLessThanOrEqual(7000);
    const view=readWorkerEventView(terminal.text,terminal.meta?.requestContext)!;
    expect(view).toBe(readSupervisorEventView(terminal.text,terminal.meta?.requestContext));
    expect(view.length).toBeLessThan(800);expect(view).not.toContain('item-53');
    expect(JSON.parse(view)).toMatchObject({requestId:result.data!.requestId,query:'page',phase:'replied',goal_completed:false,requestNonce:false});
    const page=JSON.parse(result.text.slice(result.text.indexOf('\n')+1));
    const next=r.world.tools().find(t=>t.name==='mc_query_receipt')!;
    const continuation=await next.handler(page.next_safe_read.arguments,{} as ToolCallContext) as ToolOutcome;
    expect(continuation.data).toEqual(result.data);
    expect(continuation.text.length).toBeLessThanOrEqual(7000);
    expect(continuation.text).not.toEqual(result.text);
    expect((await call(r,{requestId:result.data!.requestId})).data).toEqual(result.data);
    expect((terminal.meta!.serverQuery as any).reply.data.items).toHaveLength(54);
  });
  it('uses the configured query IDs in the mounted tool schema without adding an execution barrier', () => {
    const r = rig();
    const tool = r.world.tools().find(tool => tool.name === 'mc_query')!;
    expect(tool.parameters.properties).toMatchObject({ query: { enum: ['self', 'access','report','page'] } });
    expect(tool.barrierAfter).not.toBe(true);
    expect(tool.endsTurn).not.toBe(true);
    expect(r.said).toEqual([]);
  });
  it('sends during real pathfinder movement, preserving navigation and queued commands',async()=>{
    const r=rig();pathfinderPkg.pathfinder(r.bot as unknown as Bot);
    const run=r.runner.start({name:'query-while-walking',code:'await bot.pathfinder.goto(new goals.GoalBlock(30,64,0));'});
    await until(()=>r.bot.pathfinder.goal!==null);
    r.exec.submit([{skill:'chat',text:'/fixture mutate'}],'append');
    const task=r.exec.currentTask!.id,goal=r.bot.pathfinder.goal,x=r.bot.entity.position.x;
    const sent=await call(r,{query:'self'});
    expect(sent.data).toMatchObject({phase:'sent',goal_completed:false});
    expect(r.said).toEqual(['/fixture state']);
    expect(r.exec.currentTask?.id).toBe(task);expect(r.bot.pathfinder.goal).toBe(goal);
    expect(r.runner.read(run.id)[0]?.status).toBe('running');
    await until(()=>r.bot.entity.position.x>x+.2);
    const same=await call(r,{query:'self'});expect(same.data).toMatchObject({requestId:(sent.data as any).requestId});
    expect(r.said).toHaveLength(1);
    r.bot.emit('message',{toString:()=> 'STATE Fixture'},'system');await Promise.resolve();
    expect((await call(r,{requestId:(sent.data as any).requestId})).data).toMatchObject({phase:'replied',goal_completed:false});
    expect(r.exec.currentTask?.id).toBe(task);expect(r.said).not.toContain('/fixture mutate');
  },7000);
  it('rejects player quotes and wrong sender packets even with matching reply text',async()=>{
    const r=rig(),sent=await call(r,{query:'self'}),requestId=(sent.data as any).requestId;
    const inventoryFeedback = vi.spyOn((r.world as any).commandInventoryArrival, 'observe');
    r.bot.players={Jojo:{username:'Jojo',uuid:'uuid-player'}} as never;
    const quote={toString:()=> 'STATE Fixture'};
    r.bot.emit('message',quote,'system');r.bot.emit('chat','Jojo','STATE Fixture','',quote);
    r.bot.emit('message',{toString:()=> 'STATE Fixture'},'system','uuid-player');
    await Promise.resolve();expect((await call(r,{requestId})).data).toMatchObject({phase:'sent'});
    expect(inventoryFeedback).not.toHaveBeenCalled();
    r.bot.emit('message',{toString:()=> 'STATE Fixture'},'system');await Promise.resolve();
    expect(inventoryFeedback).toHaveBeenCalledWith(r.bot, expect.any(Number), 'STATE Fixture');
    expect((await call(r,{requestId})).data).toMatchObject({phase:'replied'});
  });
  it('does not send unsupported or mutating commands; disconnected calls keep current tasks',async()=>{
    const r=rig();
    expect((await call(r,{query:'leave'})).failed).toBe(true);
    expect((await call(r,{query:'self',arguments:[';start']})).failed).toBe(true);
    (r.world as any).bridge.connected=false;
    expect((await call(r,{query:'self'})).failed).toBe(true);
    expect(r.said).toHaveLength(0);
  });
  it('does not associate an earlier received message whose attribution runs after dispatch',async()=>{
    const r=rig();
    r.bot.emit('message',{toString:()=> 'STATE Fixture'},'system');
    const pending=call(r,{query:'self'});
    const sent=await pending,requestId=(sent.data as any).requestId;
    await Promise.resolve();expect((await call(r,{requestId})).data).toMatchObject({phase:'sent'});
    r.bot.emit('message',{toString:()=> 'STATE Fixture'},'system');await Promise.resolve();
    expect((await call(r,{requestId})).data).toMatchObject({phase:'replied'});
  });
  it('preserves the body command wait association while an independent read is sent',async()=>{
    const r=rig(),guard=(r.world as any).serverActionWait;
    guard.noteChat('/fixture start');
    await call(r,{query:'self'});
    guard.noteFeedback('还需 7 秒');
    expect(guard.blockChat('/fixture start')).toContain('7 秒');
    expect(guard.blockChat('/fixture state')).toBeNull();
  });
  it('does not mistake a query cooldown description for a body-action wait',async()=>{
    const r=rig(),guard=(r.world as any).serverActionWait;
    guard.noteChat('/fixture start');
    const sent=await call(r,{query:'self'});
    r.bot.emit('message',{toString:()=> 'STATE Fixture 还需 9 秒'},'system');await Promise.resolve();
    expect((await call(r,{requestId:(sent.data as any).requestId})).data).toMatchObject({phase:'replied'});
    expect(guard.blockChat('/fixture start')).toBeNull();
  });
  it.each([accessDenied,accessDeniedText])('isolates a correlated permission query reply from body denial and task feedback: %s',async reply=>{
    const r=rig();pathfinderPkg.pathfinder(r.bot as unknown as Bot);
    const run=r.runner.start({name:'query-denial-while-walking',code:'await bot.pathfinder.goto(new goals.GoalBlock(30,64,0));'});
    await until(()=>r.bot.pathfinder.goal!==null);
    const task=r.exec.currentTask!.id,goal=r.bot.pathfinder.goal;
    const deny=vi.fn(()=>true),breakDenied=vi.fn();
    Object.assign((r.world as any).bridge,{noteServerActionDenied:deny,noteServerBreakDenied:breakDenied});
    const block=vi.spyOn(r.exec,'blockCurrentFromServer');
    const sent=await call(r,{query:'access'});
    r.bot.emit('message',{toString:()=>reply},'system');await Promise.resolve();
    expect((await call(r,{requestId:sent.data!.requestId}))).toMatchObject({failed:true,data:{phase:'replied',reply:{ok:false}}});
    expect(deny).not.toHaveBeenCalled();expect(breakDenied).not.toHaveBeenCalled();expect(block).not.toHaveBeenCalled();
    expect((r.world as any).serverFeedback.forTask(task)).toBe('');
    expect(r.exec.currentTask?.id).toBe(task);expect(r.bot.pathfinder.goal).toBe(goal);
    expect(r.runner.read(run.id)[0]?.status).toBe('running');
    // A subsequent genuine body-action denial still goes through the original lifecycle.
    r.bot.emit('message',{toString:()=>accessDenied},'system');await Promise.resolve();
    expect(deny).toHaveBeenCalledOnce();expect(block).toHaveBeenCalledOnce();
    expect((r.world as any).serverFeedback.forTask(task)).toContain('land_permission_denied');
  },7000);
  it('correlates a transport-synchronous reply after the World provenance microtask',async()=>{
    const r=rig();
    r.bot.chat=()=>{r.bot.emit('message',{toString:()=> 'STATE Fixture'},'system');};
    const sent=await call(r,{query:'self'});
    await Promise.resolve();
    expect((await call(r,{requestId:sent.data!.requestId})).data).toMatchObject({phase:'replied',goal_completed:false});
  });
  it.each(['replied','timeout','send_failed','cancelled'] as const)('publishes one %s query terminal with an appropriate recovery trigger',async phase=>{
    vi.useFakeTimers();
    const r=rig();
    const read=async(args:Record<string,unknown>)=>{const result=call(r,args);await vi.advanceTimersByTimeAsync(900);return result;};
    if(phase==='send_failed')r.bot.chat=()=>{throw new Error('fixture transport unavailable');};
    const sent=await read({query:'self'}),requestId=sent.data!.requestId;
    if(phase==='replied') {r.bot.emit('message',{toString:()=> 'STATE Fixture'},'system');await Promise.resolve();}
    if(phase==='timeout')vi.advanceTimersByTime(5000);
    if(phase==='cancelled')(r.world as QueryWorld).clearQueries();
    const index=r.host.events.findIndex(e=>(e.meta?.serverQuery as Record<string,unknown> | undefined)?.requestId===requestId);
    expect(index).toBeGreaterThanOrEqual(0);
    expect(r.host.events[index].meta?.serverQuery).toMatchObject({phase,goal_completed:false});
    if(phase!=='replied')expect(r.host.events[index].meta?.requestContext).toBeUndefined();
    expect(r.host.pushOpts[index]?.trigger).toBe(phase==='cancelled'?'piggyback':'debounce');
    await read({requestId});
    if(phase!=='cancelled')await read({query:'self'});
    expect(r.host.events.filter(e=>(e.meta?.serverQuery as Record<string,unknown> | undefined)?.requestId===requestId)).toHaveLength(1);
  });
});

it('queues a requested background read behind the spawn burst and rechecks the original need before any send',async()=>{
  vi.useFakeTimers();
  const r=rig(), sent:string[]=[];
  const bot=r.bot as any;
  bot.chat=(text:string)=>sent.push(text);
  installServerChatPolicy(bot,{commands:{minIntervalMs:3200}});
  const world=r.world as any;
  for(const stale of [true,false]){
    bot.chat('/fixture initial');
    let needed=true;
    const work=world.queryServer({query:'self'},undefined,{maxWaitMs:6000,stillNeeded:()=>needed});
    await vi.advanceTimersByTimeAsync(2900);
    expect(sent).toEqual(['/fixture initial']);
    needed=!stale;
    await vi.advanceTimersByTimeAsync(310);
    if(stale){
      expect(await work).toMatchObject({failed:true,data:{sent:false,reason:'stale_read_plan'}});
      expect(sent).toEqual(['/fixture initial']);
      sent.length=0;
    }else{
      expect(sent).toEqual(['/fixture initial','/fixture state']);
      await vi.advanceTimersByTimeAsync(910);
      await work;
    }
  }
});
