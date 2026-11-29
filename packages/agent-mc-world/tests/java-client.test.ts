import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { MinecraftAgentClient, JavaClientWorld, MINECRAFT_CLIENT_DEFAULTS, offlineUuid, nullLogger, loadMinecraftClientConfig } from '../src/client/index.ts';
import { createMinecraftMcpServer } from '../src/mcp/server.ts';
import { javaScriptErrorHelp } from '../src/client/java-script-help.ts';
import { createJavaMemoryTool } from '../src/client/java-memory.ts';
import { GameMemoryBook } from '../core/game-memory.ts';
const paths: string[]=[];
const directory=()=>{const path=mkdtempSync(join(tmpdir(),'real-java-client-'));paths.push(path);return path;};
afterEach(()=>{vi.restoreAllMocks();for(const path of paths.splice(0))rmSync(path,{recursive:true,force:true});});
function rig(scriptEnabled = false, minecraftVersion?: string, scriptFailure?: string) {
  const data=directory(), credentials=join(data,'connection.json');
  writeFileSync(credentials,JSON.stringify({protocol:'agent-mc-java/v1',endpoint:'http://127.0.0.1:1234',token:'a'.repeat(64),instanceId:'offline-fixture'}));
  const cfg={...structuredClone(MINECRAFT_CLIENT_DEFAULTS),provider:'java-client' as const,host:'fixture.test',username:'Test',version:'1.20.6',
    javaClient:{expectedUuid:offlineUuid('Test'),expectedServer:'fixture.test:25565',controllerId:'independent-test',credentialsFile:credentials,ledgerDir:join(data,'ledger'),leaseMs:15000,minescriptEnabled:scriptEnabled,actionWaitMs:0}};
  const state={protocol:'agent-mc-java/v1',connected:true,uuid:cfg.javaClient.expectedUuid,server:cfg.javaClient.expectedServer,username:'Test',sampledAt:new Date().toISOString(),generation:1,
    position:[1,65,3],health:20,food:20,inventory:[{slot:0,name:'player_head',displayName:'大背包',components:'CustomModelData=backpack',encoded:{components:{custom_name:'大背包'}}}],cursor:{empty:true},menuSlots:[],actions:[] as any[],messages:[]};
  const calls:any[]=[];let completed=false;
  const http=vi.fn(async(_url:any,init:any)=>{
    const request=JSON.parse(init.body);calls.push(request);
    const {method,params}=request;let value:any=state;
    if(method==='claim'||method==='renew')value={controllerId:'independent-test',nonce:'private-lease-proof',expiresAt:Date.now()+15000};
    else if(method==='release'||method==='stop')value={stopped:true};
    else if(method==='cancel')value={id:params.action_id,operation:'move',phase:'cancelled',acceptedAt:Date.now(),updatedAt:Date.now()};
    else if(method==='operations')value={operations:{move:'native move'}};
    else if(method==='capabilities')value={protocol:'agent-mc-java/v1',realRendering:true,minescript:scriptEnabled,baritone:false,...(minecraftVersion?{minecraftVersion}:{})};
    else if(method==='do'||method==='result'){
      value={id:params.action_id,operation:'move',phase:completed?'completed':'accepted',acceptedAt:Date.now(),updatedAt:Date.now(),evidence:{position:[2,65,3]}};
      if (scriptFailure) value={...value,operation:'minescript.run',phase:'blocked',evidence:{...value.evidence,script:{ok:false,error:scriptFailure,jobId:1}}};
      if(method==='do')state.actions=[value];
    }
    return new Response(JSON.stringify(value));
  });
  const dataDir=join(data,'sdk');
  const world=new JavaClientWorld(cfg,http,{dataDir}),runtime=new MinecraftAgentClient({cfg,dataDir,log:nullLogger(),autoAcknowledgeBarriers:true},world);
  return {cfg,state,world,runtime,http,calls,dataDir,complete:()=>{completed=true;state.actions[0].phase='completed';}};
}
describe('real Java client body provider, offline protocol fixtures',()=>{
  it('lets naming adapters reuse one inbox without rewriting quoted tool names', async () => {
    vi.useFakeTimers();
    const r = rig();
    const world = new JavaClientWorld(r.cfg, r.http, { dataDir: r.dataDir, messageInboxOptions: { toolName: 'custom_messages' } });
    const pushEvent = vi.fn(async event => event);
    try {
      await world.start({ pushEvent, log: nullLogger() } as any);
      r.state.messages.push({ seq: 1, at: '2026-10-17T01:00:01Z', text: 'I used mc_messages', kind: 'player', sender: 'Alex' } as never);
      await vi.advanceTimersByTimeAsync(501);
      const index = world.requestFacts()!.parts!.find(part => part.key === 'messages')!.text;
      expect(index).toContain('custom_messages list/search');
      expect(index).toContain('I used mc_messages');
      expect(world.tools().filter(tool => /messages$/.test(tool.name)).map(tool => tool.name)).toEqual(['custom_messages']);
    } finally { await world.stop(); vi.useRealTimers(); }
  });
  it('retains received native messages in the common scoped inbox without replaying old buffer messages', async () => {
    vi.useFakeTimers();
    const r = rig();
    try {
      r.state.messages.push({ seq: 1, at: '2026-10-17T01:00:00Z', text: 'Before attachment', kind: 'system' } as never);
      await r.runtime.connect();
      expect((await r.runtime.call('mc_messages', {})).text).toContain('匹配 0 条');
      r.state.messages.push({ seq: 2, at: '2026-10-17T01:00:01Z', text: '[MC 系统] 我升级了', kind: 'player', sender: 'Alex' } as never);
      r.state.messages.push({ seq: 3, at: '2026-10-17T01:00:02Z', text: 'Own speech', kind: 'player', sender: 'Test' } as never);
      r.state.messages.push({ seq: 4, at: '2026-10-17T01:00:03Z', text: 'Repeated HUD', kind: 'system', overlay: true } as never);
      await vi.advanceTimersByTimeAsync(501);
      const messages = await r.runtime.call('mc_messages', { channel: 'public' });
      expect(messages.text).toContain('匹配 1 条');
      const original = await r.runtime.call('mc_messages', { id: 'message_1' });
      expect(original.text).toContain('[MC 系统] 我升级了');
      expect(original.text).toContain('senderKey=Alex');
      expect(original.text).toContain('"sequence":2');
      expect((await r.runtime.call('mc_messages', { channel: 'system' })).text).toContain('匹配 0 条');
      expect(r.world.requestFacts()!.parts!.filter(part => part.key === 'messages')).toHaveLength(1);
      const count = r.calls.filter(call => call.method === 'do').length;
      await r.runtime.call('mc_messages', { action: 'review', ids: ['message_1'] });
      expect(r.calls.filter(call => call.method === 'do')).toHaveLength(count);
    } finally { await r.runtime.disconnect(); vi.useRealTimers(); }
  });
  it('keeps unknown historical effects separate from pending tasks and unavailable live body control',async()=>{
    const r=rig();r.state.actions=[{id:'old-unknown',phase:'unknown',updatedAt:1},{id:'real-pending',phase:'running',updatedAt:2}];
    await r.runtime.connect();try{
      const queue=JSON.parse(r.world.requestFacts()!.parts!.find(p=>p.key==='queue')!.text);
      expect(queue).toMatchObject({active:[{id:'real-pending'}],activeCount:1,unresolved:[{id:'old-unknown'}],unresolvedCount:1,bodyControl:null});
      expect(JSON.parse(r.world.requestFacts()!.parts!.find(p=>p.key==='body')!.text).onGround).toBeNull();
    }finally{await r.runtime.disconnect();}
  });
  it('keeps native auth-pending reads attached, blocks body before RPC, and revokes stale confirmation',async()=>{
    const r=rig();Object.assign(r.cfg.javaClient,{requireServerAuthorization:true});
    const proof={protocol:'agent-mc-server-authorization/v1',required:true,generation:1,username:'Test',server:'fixture.test',phase:'submitted',authorized:false,connectionMatched:true};
    Object.assign(r.state,{serverAuthorization:proof});await r.runtime.connect();
    try{
      expect(r.runtime.status().connection).toEqual({ready:false,phase:'authenticating'});
      expect((await r.runtime.call('mc_state',{})).failed).not.toBe(true);
      await r.runtime.call('mc_control',{action:'claim'});
      const blocked=await r.runtime.call('mc_do',{action_id:'pending-body',operation:'move',input:{forward:1,ticks:1}});
      expect(blocked.failed).toBe(true);expect(r.calls.filter(c=>c.method==='do')).toHaveLength(0);
      Object.assign(proof,{phase:'confirmed',authorized:true});await r.runtime.call('mc_state',{});
      expect(r.runtime.status().connection).toEqual({ready:true,phase:'online'});
      const restriction=r.world.requestFacts()!.parts!.find(p=>p.key==='bodyRestriction')!.text;
      Object.assign(proof,{observedAt:new Date().toISOString()});await r.runtime.call('mc_state',{});
      expect(r.world.requestFacts()!.parts!.find(p=>p.key==='bodyRestriction')!.text).toBe(restriction);
      Object.assign(r.state,{navigationCapability:'agent-mc-navigation/v1'});
      const command={action_id:'native-id',operation:'navigate',input:{goal:{x:1,y:65,z:3}}};
      await r.runtime.call('mc_state',{});const before=r.calls.length;
      expect(r.runtime.prepareFastAction('mc_do',command)?.command).toEqual(command);expect(r.calls).toHaveLength(before);
      Object.assign(proof,{phase:'required',authorized:false});await r.runtime.call('mc_state',{});
      expect(r.runtime.status().connection).toEqual({ready:false,phase:'login-required'});
      expect(r.runtime.prepareFastAction('mc_do',command)).toBeNull();
      expect((await r.runtime.call('mc_do',{action_id:'revoked-body',operation:'look',input:{yaw:0,pitch:0}})).failed).toBe(true);
      expect(r.calls.filter(c=>c.method==='do')).toHaveLength(0);
    }finally{await r.runtime.disconnect();}
  });
  it('unnamed code selects shared JavaScript when Python is disabled, while explicit Python stays explicit',async()=>{
    const r=rig();await r.runtime.connect();
    try{
      const reply=await r.runtime.call('mc_script',{code:'return 7;',validate:true});
      expect(reply.failed).not.toBe(true);expect(reply.execution?.kind).toBe('method');
      expect((await r.runtime.call('mc_script',{language:'python',code:'print(7)'})).failed).toBe(true);
      expect(r.calls.some(c=>c.params.operation==='minescript.run')).toBe(false);
    }finally{await r.runtime.disconnect();}
  });
  it('makes light body state opt-in, keeps the original summary and archives exact inventory evidence',async()=>{
    const r=rig();Object.assign(r.cfg.javaClient,{stateDetail:'body'});Object.assign(r.state,{selectedSlot:0});
    await r.runtime.connect();
    try{
      const light=JSON.parse((await r.runtime.call('mc_state',{})).text);
      expect(light).toMatchObject({detail:'body',position:[1,65,3],health:20,inventorySummary:{size:1,heldItem:{slot:0,name:'player_head'}}});
      expect(light.inventory).toBeUndefined();
      const full=JSON.parse((await r.runtime.call('mc_state',{detail:'summary'})).text);
      expect(full.inventory.occupied[0]).toMatchObject({slot:0,name:'player_head',displayName:'大背包'});
      const original=JSON.parse((await r.runtime.call('mc_evidence',{key:light.raw.key,sha256:light.raw.sha256,limit:16000})).text);
      expect(JSON.parse(original.text).inventory).toEqual(r.state.inventory);
    }finally{await r.runtime.disconnect();}
  });
  it('reports verified native connection readiness through both the SDK and a composed console, without claiming control',async()=>{
    const r=rig();
    expect(r.runtime.status().connection).toEqual({ready:false,phase:'detached'});
    await r.runtime.connect();
    try {
      expect(r.runtime.status().connection).toEqual({ready:true,phase:'online'});
      expect(r.world.console().connection).toEqual({ready:true,phase:'online'});
      expect(r.calls.some(call=>call.method==='claim')).toBe(false);
    } finally {await r.runtime.disconnect();}
    expect(r.runtime.status().connection).toEqual({ready:false,phase:'detached'});
    expect(r.world.console().connection).toEqual({ready:false,phase:'detached'});
  });
  it.each(['server','uuid','agent'])('isolates offline notes by actual Java %s binding',async field=>{
    const r=rig(), services={dataDir:r.dataDir,agentName:'stable-agent'};
    const fresh=vi.fn(async()=>{throw Error('Offline memory must not read the body');});
    const tool=createJavaMemoryTool(r.cfg,services,fresh,()=>null),ctx={role:'test',log:nullLogger()};
    await tool.handler({action:'remember',kind:'lesson',summary:'Private lesson',content:'Only this body identity',source:{kind:'agent_note'}},ctx);
    const cfg=structuredClone(r.cfg);
    if(field==='server')cfg.javaClient.expectedServer='different.test:25565';
    if(field==='uuid')cfg.javaClient.expectedUuid=offlineUuid('Other');
    const other=createJavaMemoryTool(cfg,{...services,agentName:field==='agent'?'other-agent':services.agentName},fresh,()=>null);
    const found=await other.handler({action:'search',dimension:'*'},ctx);
    expect(JSON.parse((found as any).text).total).toBe(0);expect(fresh).not.toHaveBeenCalled();expect(r.http).not.toHaveBeenCalled();
  });
  it('reopens the actual Java identity after nickname, auth alias and equivalent address changes',async()=>{
    const r=rig(),services={dataDir:r.dataDir,agentName:'stable-agent',accountName:'old-cache-alias'};
    const fresh=vi.fn(async()=>{throw Error('No body RPC');}),ctx={role:'test',log:nullLogger()};
    const tool=createJavaMemoryTool(r.cfg,services,fresh,()=>null);
    const saved=JSON.parse(((await tool.handler({action:'remember',kind:'lesson',summary:'Retained lesson',content:'Historical',source:{kind:'agent_note'}},ctx)) as any).text);
    const cfg=structuredClone(r.cfg);cfg.username='Renamed';cfg.auth='microsoft';cfg.host='unrelated-alias.test';
    cfg.javaClient.expectedServer='FIXTURE.TEST';
    cfg.javaClient.expectedUuid=cfg.javaClient.expectedUuid.replaceAll('-','').toUpperCase();
    const reopened=createJavaMemoryTool(cfg,{...services,accountName:'new-cache-alias'},fresh,()=>null);
    const read=JSON.parse(((await reopened.handler({action:'get',id:saved.entry.id},ctx)) as any).text);
    expect(read.entry.content).toBe('Historical');expect(fresh).not.toHaveBeenCalled();
  });
  it('does not implicitly migrate alias-scoped notebooks into the actual Java identity',async()=>{
    const r=rig(),book=new GameMemoryBook(join(r.dataDir,'minecraft-memory'));
    book.execute({action:'remember',kind:'lesson',summary:'Legacy alias lesson',content:'Old scope',source:{kind:'agent_note'}},
      {scope:{realm:`weak:${r.cfg.host}:${r.cfg.port}|`,account:`${r.cfg.auth}:${r.cfg.username}`,agent:r.cfg.username},dimension:null});
    const found=JSON.parse((await r.runtime.call('mc_memory',{action:'search',dimension:'*'})).text);
    expect(found.total).toBe(0);expect(r.http).not.toHaveBeenCalled();
  });
  it('uses the stable controller namespace when the default SDK account nickname changes',async()=>{
    const r=rig();
    const saved=await r.runtime.call('mc_memory',{action:'remember',kind:'lesson',summary:'Controller lesson',content:'Historical',source:{kind:'agent_note'}});
    expect(saved.failed).not.toBe(true);
    const cfg={...r.cfg,username:'Renamed'};
    const reopened=new MinecraftAgentClient({cfg,dataDir:r.dataDir,log:nullLogger()});
    const read=await reopened.call('mc_memory',{action:'search',dimension:'*'});
    expect(JSON.parse(read.text).total).toBe(1);expect(r.http).not.toHaveBeenCalled();
    const other=new MinecraftAgentClient({cfg,dataDir:r.dataDir,agentName:'another-explicit-agent',log:nullLogger()});
    expect(JSON.parse((await other.call('mc_memory',{action:'search',dimension:'*'})).text).total).toBe(0);
  });
  it('keeps native historical memory and learning help available offline without any body RPC',async()=>{
    const r=rig();
    expect((await r.runtime.call('mc_memory',{action:'help'})).failed).not.toBe(true);
    expect((await r.runtime.call('mc_memory',{action:'service',operation:'help'})).failed).not.toBe(true);
    const saved=JSON.parse((await r.runtime.call('mc_memory',{action:'remember',kind:'lesson',summary:'有遮挡时换位置',
      content:'task:blocked measured dirt hit; not a verified route.',source:{kind:'agent_note',reference:'task:blocked'}})).text);
    const found=JSON.parse((await r.runtime.call('mc_memory',{action:'search',query:'遮挡'})).text);
    expect(found).toMatchObject({total:1,currentWorldVerified:false,entries:[{id:saved.entry.id,historical:true}]});
    const dataDir=r.dataDir;
    const reopened=new JavaClientWorld(r.cfg,r.http,{dataDir});
    const read=await reopened.tools().find(t=>t.name==='mc_memory')!.handler({action:'get',id:saved.entry.id},{role:'test',log:nullLogger()});
    expect(JSON.parse((read as any).text).entry.content).toContain('measured dirt hit');
    const other=new JavaClientWorld({...r.cfg,username:'Other'},r.http,{dataDir,agentName:'other-agent'});
    const isolated=await other.tools().find(t=>t.name==='mc_memory')!.handler({action:'search',dimension:'*'},{role:'test',log:nullLogger()});
    expect(JSON.parse((isolated as any).text).total).toBe(0);
    expect(r.http).not.toHaveBeenCalled();expect(r.runtime.status().phase).toBe('disconnected');
  });
  it('captures only fresh native state and keeps historical reads after disconnect without reusing cached facts',async()=>{
    const r=rig();Object.assign(r.state,{dimension:'minecraft:overworld'});await r.runtime.connect();
    try {
      r.state.position=[12,66,34];const before=r.calls.length;
      const captured=await r.runtime.call('mc_memory',{action:'capture',summary:'真实现场'});
      expect(captured.failed).not.toBe(true);
      const entry=JSON.parse(captured.text).entry;
      expect(JSON.parse(entry.content).position).toEqual([12,66,34]);
      expect(entry.source.kind).toBe('runtime_observation');
      expect(r.calls.slice(before).map(c=>c.method)).toEqual(['state']);
      await r.runtime.disconnect();const stoppedCalls=r.calls.length;
      const failed=await r.runtime.call('mc_memory',{action:'capture'});
      expect(failed.failed).toBe(true);expect(failed.text).toContain('disconnected');
      const found=JSON.parse((await r.runtime.call('mc_memory',{action:'search',dimension:'*'})).text);
      expect(found.total).toBe(1);expect(found.currentWorldVerified).toBe(false);
      expect(r.calls).toHaveLength(stoppedCalls);
    }finally{await r.runtime.disconnect();}
  });
  it('does not save a native capture after an actual identity mismatch',async()=>{
    const r=rig();Object.assign(r.state,{dimension:'minecraft:overworld'});await r.runtime.connect();
    try {
      r.state.uuid=offlineUuid('Other');
      const failed=await r.runtime.call('mc_memory',{action:'capture'});
      expect(failed.failed).toBe(true);expect(failed.text).toContain('UUID/server mismatch');
      const found=JSON.parse((await r.runtime.call('mc_memory',{action:'search',dimension:'*'})).text);
      expect(found.total).toBe(0);expect(r.calls.some(c=>c.method==='do'||c.method==='claim')).toBe(false);
    }finally{await r.runtime.disconnect();}
  });
  it('wires the default SDK native backend to the same persisted notebook without launching a client',async()=>{
    const r=rig();const client=new MinecraftAgentClient({cfg:r.cfg,dataDir:r.dataDir,log:nullLogger()});
    expect(client.tools().filter(t=>t.name==='mc_memory')).toHaveLength(1);
    const saved=await client.call('mc_memory',{action:'remember',kind:'lesson',summary:'SDK 离线笔记',content:'未执行游戏动作',source:{kind:'agent_note'}});
    expect(saved.failed).not.toBe(true);
    const found=JSON.parse((await r.runtime.call('mc_memory',{action:'search',query:'SDK'})).text);
    expect(found.total).toBe(1);expect(r.http).not.toHaveBeenCalled();expect(client.status().phase).toBe('disconnected');
  });
  it.each(['close_screen','menu_click','gui_click'])('returns fresh GUI state after a stale %s rejection without replaying input',async operation=>{
    const r=rig(),http=r.http.getMockImplementation()!;
    Object.assign(r.state,{screen:'CurrentScreen',screenTitle:'Current menu',screenToken:'new-token',syncId:7,menuRevision:3,cursor:{slot:-1,empty:false,count:2,name:'minecraft:wheat_seeds'}});
    let submits=0;
    r.http.mockImplementation(async(url:any,init:any)=>{
      if(JSON.parse(init.body).method==='do'){submits++;return new Response(JSON.stringify({error:'Stale screenToken'}),{status:409});}
      return http(url,init);
    });
    await r.runtime.connect();await r.runtime.call('mc_control',{action:'claim'});
    try {
      const reply=await r.runtime.call('mc_do',{action_id:'original-gui',operation,input:{screenToken:'old-token'},waitMs:0});
      expect(reply.failed).toBe(true);expect(reply.execution).toBeUndefined();
      expect(JSON.parse(reply.text)).toMatchObject({action_id:'original-gui',operation,rejectedThisAttempt:true,retried:false,
        currentGui:{screen:'CurrentScreen',screenTitle:'Current menu',screenToken:'new-token',syncId:7,menuRevision:3,alreadyClosed:false,closureAttributedToAction:false,cursor:{count:2,name:'minecraft:wheat_seeds'}}});
      expect(reply.text).toContain('mc_result');expect(reply.text).toContain('current slots/buttons');
      expect(submits).toBe(1);expect(r.state.actions).toEqual([]);
      expect(r.world.requestFacts()?.parts?.find(p=>p.key==='menu')?.text).toContain('new-token');
    }finally{await r.runtime.disconnect();}
  });
  it('does not claim to have closed a GUI already closed by another actor',async()=>{
    const r=rig(),http=r.http.getMockImplementation()!;
    Object.assign(r.state,{screen:'',screenTitle:'',screenToken:'closed-token',syncId:0,menuRevision:4});
    let submits=0;
    r.http.mockImplementation(async(url:any,init:any)=>{
      if(JSON.parse(init.body).method==='do'){submits++;return new Response(JSON.stringify({error:'Stale screenToken'}),{status:409});}
      return http(url,init);
    });
    await r.runtime.connect();await r.runtime.call('mc_control',{action:'claim'});
    try {
      const reply=await r.runtime.call('mc_do',{action_id:'old-close',operation:'close_screen',input:{screenToken:'old-token'}});
      expect(reply.failed).toBe(true);expect(reply.execution).toBeUndefined();
      expect(JSON.parse(reply.text).currentGui).toMatchObject({alreadyClosed:true,closureAttributedToAction:false,screen:''});
      expect(submits).toBe(1);expect(reply.text).toContain('cause is unknown');
    }finally{await r.runtime.disconnect();}
  });
  it.each(['unavailable','identity-changed'])('marks stale GUI recovery unverified when fresh state is %s',async mode=>{
    const r=rig(),http=r.http.getMockImplementation()!;let rejected=false,submits=0;
    r.http.mockImplementation(async(url:any,init:any)=>{
      const request=JSON.parse(init.body);
      if(request.method==='do'){rejected=true;submits++;return new Response(JSON.stringify({error:'Stale screenToken'}),{status:409});}
      if(rejected&&request.method==='state')return mode==='unavailable'
        ?new Response(JSON.stringify({error:'read unavailable'}),{status:409})
        :new Response(JSON.stringify({...r.state,uuid:offlineUuid('Other')}));
      return http(url,init);
    });
    await r.runtime.connect();await r.runtime.call('mc_control',{action:'claim'});
    try {
      const reply=await r.runtime.call('mc_do',{action_id:'old-close',operation:'close_screen',input:{screenToken:'old-token'}});
      expect(reply.failed).toBe(true);expect(JSON.parse(reply.text)).toMatchObject({currentGui:null,retried:false,error:'Stale screenToken',observationError:expect.any(String)});
      expect(reply.execution).toBeUndefined();expect(submits).toBe(1);
    }finally{await r.runtime.disconnect();}
  });
  it('keeps an unknown GUI dispatch unknown instead of reclassifying it as a stale-token rejection',async()=>{
    const r=rig(),http=r.http.getMockImplementation()!;let submits=0;
    r.http.mockImplementation(async(url:any,init:any)=>{
      if(JSON.parse(init.body).method==='do'){submits++;throw new Error('transport lost after dispatch');}
      return http(url,init);
    });
    await r.runtime.connect();await r.runtime.call('mc_control',{action:'claim'});
    try {
      const reply=await r.runtime.call('mc_do',{action_id:'unknown-close',operation:'close_screen',input:{screenToken:'token'}});
      expect(reply.failed).toBe(true);expect(reply.text).toContain('outcome unknown');expect(reply.text).not.toContain('rejectedThisAttempt');expect(submits).toBe(1);
    }finally{await r.runtime.disconnect();}
  });
  it('routes the public equip step from storage into one native request and preserves pending admission',async()=>{
    const r=rig();Object.assign(r.state,{inventoryPick:'agent-mc-inventory-pick/v1',inventory:[{slot:30,name:'minecraft:wheat_seeds',count:23,instanceHash:'b'.repeat(64)}]});
    await r.runtime.connect();
    try {
      await r.runtime.call('mc_control',{action:'claim'});
      const bag=JSON.parse((await r.runtime.call('mc_bag',{})).text);expect(bag.inventory.occupied[0].instanceHash).toBe('b'.repeat(64));
      const result=await r.runtime.call('mc_do',{steps:[{skill:'equip',item:'wheat_seeds'}],action_id:'original-pick'});
      expect(result.execution).toMatchObject({phase:'accepted',terminal:false,goalCompleted:false});
      expect(r.calls.filter(call=>call.method==='do')).toHaveLength(1);
      expect(r.calls.find(call=>call.method==='do')?.params).toMatchObject({action_id:'original-pick',operation:'equip',input:{slot:30,instanceHash:'b'.repeat(64)}});
    }finally{await r.runtime.disconnect();}
  });
  it('discovers and submits the same legacy control step without a host-side native rewrite',async()=>{
    const r=rig();await r.runtime.connect();
    try {
      const help=await r.runtime.call('mc_help',{skill:'control'});
      expect(help.failed).not.toBe(true);expect(help.text).toContain('steps:');expect(help.text).toContain('durationMs');
      expect(r.calls.filter(call=>call.method==='do')).toHaveLength(0);
      await r.runtime.call('mc_control',{action:'claim'});
      await r.runtime.call('mc_do',{steps:[{skill:'control',keys:['forward'],durationMs:500,mode:'ground'}],action_id:'same-legacy-control'});
      expect(r.calls.filter(call=>call.method==='do')).toHaveLength(1);
      expect(r.calls.find(call=>call.method==='do')?.params).toMatchObject({action_id:'same-legacy-control',operation:'move',input:{forward:true,ticks:10}});
    } finally {await r.runtime.disconnect();}
  });
  it.each([
    ["getblock() missing 2 required positional arguments: 'y' and 'z'", 'getblock(x,y,z)'],
    ["module 'minescript' has no attribute 'keyboard_key'", 'press_key_bind'],
  ])('retains a rejected Python action and its API reference without redispatch: %s',async(error,reference)=>{
    const r=rig(true,undefined,error);await r.runtime.connect();
    try {
      await r.runtime.call('mc_control',{action:'claim'});
      const admitted=await r.runtime.call('mc_script',{language:'python',action_id:'observed-python-failure',code:'result = None'});
      const queried=await r.runtime.call('mc_result',{action_id:'observed-python-failure'});
      for(const result of [admitted,queried])expect(JSON.parse(result.text)).toMatchObject({id:'observed-python-failure',phase:'blocked',evidence:{script:{error,apiCorrection:expect.stringContaining(reference)}}});
      expect(r.calls.filter(call=>call.method==='do')).toHaveLength(1);
      expect(r.state.actions.map(action=>action.id)).toEqual(['observed-python-failure']);
      expect(r.state.position).toEqual([1,65,3]);
    } finally {await r.runtime.disconnect();}
  });
  it('uses the attached native client version for local knowledge without another RPC or body action',async()=>{
    const r=rig(false,'1.21.1');r.cfg.version='auto';await r.runtime.connect();
    try {
      const before=r.calls.length;
      const result=await r.runtime.call('mc_knowledge',{action:'get',id:'food/beef'});
      expect(JSON.parse(result.text)).toMatchObject({version:'1.21.1',currentWorldVerified:false,
        entry:{nutrition:{foodPoints:3,saturation:1.8}}});
      expect(r.calls.length).toBe(before);
    } finally {await r.runtime.disconnect();}
  });
  it('explains observed version-specific API failures without rewriting or dispatching a correction',()=>{
    expect(javaScriptErrorHelp("module 'minescript' has no attribute 'equipment_hotbar_select'")).toContain('player_inventory_select_slot(slot)');
    expect(javaScriptErrorHelp("module 'minescript' has no attribute 'block_at'")).toContain('mc_probe');
    expect(javaScriptErrorHelp("module 'minescript' has no attribute 'press_key'")).toContain('player_press_attack(True/False)');
    expect(javaScriptErrorHelp("module 'minescript' has no attribute 'release_key'")).toContain('False in finally');
    expect(javaScriptErrorHelp("module 'minescript' has no attribute 'Input'")).toContain('no Input context manager');
    expect(javaScriptErrorHelp('java.lang.IllegalArgumentException: No key mapping with name `attack`')).toContain('"key.attack"');
    expect(javaScriptErrorHelp("module 'minescript' has no attribute 'state'")).toContain('No correction was executed');
    expect(javaScriptErrorHelp('Unexpected unrelated script error')).toBeUndefined();
    expect(javaScriptErrorHelp(null)).toBeUndefined();
  });
  it('reports unavailable data rendering without detaching the actual body or falling back to screenshots',async()=>{
    const r=rig();r.cfg.viewerPort=1;r.cfg.viewerAssetsDir=join(directory(),'not-installed');
    await r.runtime.connect();try {
      expect(r.world.console().lamps).toEqual(expect.arrayContaining([expect.objectContaining({label:'服务器',state:'online'}),expect.objectContaining({label:'画面',state:'error'})]));
      expect(r.world.console().links).toEqual([]);
      expect(r.calls.some(call=>['screenshot','claim','release','stop'].includes(call.method))).toBe(false);
    }finally{await r.runtime.disconnect();}
  });
  it('exposes Python programs only when explicitly configured and passes original identity, action ID and cancellation to the same body',async()=>{
    const r=rig(true);expect(r.calls).toEqual([]);await r.runtime.connect();
    try {
      const manual=await r.runtime.call('mc_script',{api:'index'});expect(manual.text).toContain('trusted code');expect(r.calls.some(call=>call.method==='do')).toBe(false);
      const ambiguous=await r.runtime.call('mc_script',{api:'index',code:'result="placeholder"'});expect(ambiguous.text).toContain('not executed');expect(r.calls.some(call=>call.method==='do')).toBe(false);
      await r.runtime.call('mc_control',{action:'claim'});
      const code='result = minescript.player_position()';
      const accepted=await r.runtime.call('mc_script',{code,input:{label:'fixture'},timeoutMs:2000,action_id:'program-original'});
      expect(accepted.execution).toMatchObject({id:'program-original',terminal:false,goalCompleted:false});
      expect(r.calls.find(call=>call.method==='do').params).toMatchObject({operation:'minescript.run',action_id:'program-original',input:{code,timeoutMs:2000,input:{label:'fixture'}}});
      expect((await r.runtime.call('mc_script',{language:'javascript',code:'old()'})).failed).toBe(true);
      await r.runtime.call('mc_cancel',{action_id:'program-original'});
      expect(r.calls.filter(call=>call.method==='do')).toHaveLength(1);
    } finally {await r.runtime.disconnect();}
  });
  it('returns a short real terminal in the original call without ending the host turn or resubmitting',async()=>{
    const r=rig();r.cfg.javaClient.actionWaitMs=1000;await r.runtime.connect();await r.runtime.call('mc_control',{action:'claim'});
    try {
      setTimeout(()=>r.complete(),30);
      const reply=await r.runtime.call('mc_do',{action_id:'short-original',operation:'move',input:{ticks:2}});
      expect(reply.execution).toMatchObject({id:'short-original',phase:'completed',terminal:true,goalCompleted:false});
      expect(reply.control?.turnEnded).toBe(false);expect(r.calls.filter(c=>c.method==='do')).toHaveLength(1);
    }finally{await r.runtime.disconnect();}
  });
  it('leaves long actions admitted and cancels folded waiting without cancelling or replaying body work',async()=>{
    const r=rig();await r.runtime.connect();await r.runtime.call('mc_control',{action:'claim'});
    try {
      const long=await r.runtime.call('mc_do',{action_id:'long-original',operation:'move',input:{ticks:200},waitMs:30});
      expect(long.execution).toMatchObject({terminal:false,goalCompleted:false});
      const abort=new AbortController();setTimeout(()=>abort.abort(new Error('cancel short wait')),20);
      await expect(r.runtime.call('mc_do',{action_id:'second-original',operation:'move',input:{ticks:2},waitMs:1000},{requestId:'folded-wait',signal:abort.signal})).rejects.toThrow('cancel short wait');
      expect(r.calls.filter(c=>c.method==='do')).toHaveLength(2);expect(r.calls.some(c=>['cancel','stop'].includes(c.method))).toBe(false);
    }finally{await r.runtime.disconnect();}
  });
  it('delivers every native notice and terminal with cooperative wakeups instead of interrupting on own receipts',async()=>{
    const r=rig(),events:any[]=[];
    await r.world.start({log:nullLogger(),pushEvent:async(event:any,options:any)=>{events.push({event,options});return event;}} as any);
    try {
      r.state.messages=[{seq:1,text:'command reply',at:new Date().toISOString(),overlay:false,kind:'system'},
        {seq:2,text:'HUD',at:new Date().toISOString(),overlay:true,kind:'system'},
        {seq:3,text:'hello',at:new Date().toISOString(),overlay:false,kind:'player',sender:'Alex'}] as any;
      r.state.actions=[{id:'own-completed',phase:'completed',updatedAt:1}];r.complete();
      await vi.waitFor(()=>expect(events).toHaveLength(5),{timeout:1500});
      expect(events.map(e=>[e.event.text==='command reply'?'system':e.event.text==='HUD'?'hud':e.event.text==='hello'?'player':e.event.type==='minecraft.memory'?'memory':'terminal',e.options.trigger]))
        .toEqual([['system','debounce'],['hud','piggyback'],['memory','piggyback'],['player','preempt'],['terminal','flush']]);
      expect(events.at(-1).event.execution).toMatchObject({id:'own-completed',terminal:true,goalCompleted:false});
    }finally{await r.world.stop();}
  });
  it('offers a bounded batch probe through the same original body task without model-generated code',async()=>{
    const r=rig(true);await r.runtime.connect();await r.runtime.call('mc_control',{action:'claim'});
    try {
      const reply=await r.runtime.call('mc_probe',{action_id:'probe-original',positions:[[-1,65,-2]],names:['minecraft:stone']});
      expect(reply.execution).toMatchObject({id:'probe-original',terminal:false,goalCompleted:false});
      const call=r.calls.find(c=>c.method==='do');expect(call.params).toMatchObject({action_id:'probe-original',operation:'minescript.run',input:{timeoutMs:5000,input:{positions:[[-1,65,-2]],names:['minecraft:stone']}}});
      expect(call.params.input.code).toContain('getblocklist');expect(call.params.input.code).not.toContain('press_key');
    }finally{await r.runtime.disconnect();}
  });
  it('exposes fixed block interactions through SDK/MCP with the same native queue, ID and unfinished goal',async()=>{
    expect(rig(false).world.tools().some(t=>t.name==='mc_interact')).toBe(false);
    const r=rig(true),server=createMinecraftMcpServer(r.runtime,'interaction'),client=new Client({name:'interaction',version:'1'}),[a,b]=InMemoryTransport.createLinkedPair();
    await server.connect(a);await client.connect(b);await r.runtime.connect();await r.runtime.call('mc_control',{action:'claim'});
    try {
      const sdk=await r.runtime.call('mc_interact',{action_id:'sdk-interact',target:[-1,65,-2],action:'use',holdMs:150,observePositions:[[-1,66,-2]]});
      expect(sdk.execution).toMatchObject({id:'sdk-interact',terminal:false,goalCompleted:false});expect(sdk.control?.turnEnded).toBe(false);
      const request=r.calls.find(c=>c.method==='do').params;
      expect(request).toMatchObject({operation:'minescript.run',action_id:'sdk-interact',input:{timeoutMs:10000,input:{position:[-1,65,-2],action:'use',hold:.15,observe_positions:[[-1,66,-2]]}}});
      expect(request.input.code).toContain('def interact_block(');
      const mcp=await client.callTool({name:'mc_interact',arguments:{action_id:'mcp-interact',target:[-1,65,-2]}});
      expect(mcp.structuredContent.execution).toMatchObject({id:'mcp-interact',terminal:false,goalCompleted:false});expect(mcp.structuredContent.control.turnEnded).toBe(false);
      const bad=await r.runtime.call('mc_interact',{target:[.5,65,-2]});expect(bad.failed).toBe(true);expect(r.calls.filter(c=>c.method==='do')).toHaveLength(2);
    }finally{await r.runtime.disconnect();await client.close();await server.close();}
  });
  it('delivers compact terminal evidence with an exact archive without repeating inventory and queue snapshots',async()=>{
    const r=rig(true),events:any[]=[],http=r.http.getMockImplementation()!;
    const inventory=Array.from({length:36},(_,slot)=>({slot,count:64,name:'minecraft:stone',displayName:'原始物品'.repeat(60),encoded:{component:'exact-original-'+slot}}));
    const action={id:'compact-terminal',operation:'minescript.run',phase:'partial',acceptedAt:1,updatedAt:2,
      evidence:{...r.state,inventory,menuSlots:inventory,script:{ok:true,jobId:'job-original',result:{observed:36}}}};
    r.http.mockImplementation(async(url:any,init:any)=>JSON.parse(init.body).method==='result'?new Response(JSON.stringify(action)):http(url,init));
    await r.world.start({log:nullLogger(),pushEvent:async(event:any,options:any)=>{events.push({event,options});return event;}} as any);
    try {
      r.state.actions=[{id:action.id,phase:'partial',updatedAt:2}];
      await vi.waitFor(()=>expect(events).toHaveLength(1),{timeout:1500});
      const event=events[0].event,projected=JSON.parse(event.text);
      expect(event.text.length).toBeLessThan(2000);expect(events[0].options.trigger).toBe('flush');
      expect(projected.evidence).toMatchObject({position:[1,65,3],health:20,script:{ok:true,result:{observed:36}},originalQuery:expect.stringContaining('mc_evidence')});
      expect(projected.evidence.inventory).toBeUndefined();expect(projected.evidence.actions).toBeUndefined();
      expect(event.execution).toMatchObject({id:action.id,phase:'partial',terminal:true,goalCompleted:false,evidence:{raw:projected.evidence.raw}});
      const query=r.world.tools().find(t=>t.name==='mc_evidence')!;
      let full='';for(let offset=0;offset<projected.evidence.raw.originalChars;offset+=16000){const page=await query.handler({...projected.evidence.raw,offset,limit:16000},{} as any);full+=JSON.parse(page.text).text;}
      expect(JSON.parse(full)).toEqual(action);
    }finally{await r.world.stop();}
  });
  it('serves focused version-correct Python recipes through SDK/MCP without executing body operations', async()=>{
    const r=rig(true),server=createMinecraftMcpServer(r.runtime,'script-help'),client=new Client({name:'script-help',version:'1'});
    const [a,b]=InMemoryTransport.createLinkedPair();await server.connect(a);await client.connect(b);await r.runtime.connect();
    try {
      for (const topic of ['blocks','movement','interaction','inventory']) {
        const sdk=await r.runtime.call('mc_script',{api:topic});
        const mcp=await client.callTool({name:'mc_script',arguments:{api:topic}});
        expect((mcp.content as any[])[0].text).toBe(sdk.text);
        expect(sdk.failed).not.toBe(true);
      }
      const blocks=await r.runtime.call('mc_script',{api:'blocks'});
      expect(blocks.text).toContain('getblocklist');expect(blocks.text).toContain('math.floor');expect(blocks.text).toContain('age=7');
      expect((await r.runtime.call('mc_script',{api:'nonexistent'})).failed).toBe(true);
      expect(r.calls.some(call=>['do','claim','cancel'].includes(call.method))).toBe(false);
      const help=await r.runtime.call('mc_help',{skill:'move'});
      expect(help.text).toContain('native move');expect(help.text.length).toBeLessThan(800);
      expect(help.text).not.toContain('Minescript');expect((await r.runtime.call('mc_help',{skill:'invented'})).failed).toBe(true);
    } finally {await client.close();await server.close();await r.runtime.disconnect();}
  });
  it('bounds repeated terminal history while preserving pending work, uncertainty counts and the complete original',async()=>{
    const r=rig();
    r.state.actions=Array.from({length:100},(_,i)=>({id:`old-${i}`,phase:i===99?'unknown':'completed',updatedAt:i}));
    r.state.actions.push({id:'currently-running',phase:'running',updatedAt:101});
    await r.runtime.connect();
    try {
      const current=JSON.parse((await r.runtime.call('mc_state',{})).text);
      expect(current.actions).toHaveLength(5);expect(current.actions).toContainEqual(expect.objectContaining({id:'currently-running'}));
      expect(current.actionSummary).toMatchObject({retained:101,shown:5,omitted:96,pending:1,unknown:1});
      const raw=JSON.parse((await r.runtime.call('mc_evidence',{key:current.raw.key,sha256:current.raw.sha256,limit:16000})).text);
      expect(JSON.parse(raw.text).actions).toHaveLength(101);
      expect(JSON.parse((await r.runtime.call('mc_queue',{})).text)).toHaveLength(101);
    } finally {await r.runtime.disconnect();}
  });
  it('discovers without credentials/network and defaults to the existing independent body',()=>{
    const r=rig();expect(r.http).not.toHaveBeenCalled();expect(r.runtime.tools().map(tool=>tool.name)).toEqual(expect.arrayContaining(['mc_control','mc_operations','mc_wait','mc_photo']));
    // Shared JS validation/discovery is independent of optional trusted Python.
    expect(r.runtime.tools().map(tool=>tool.name)).toContain('mc_script');expect(r.runtime.status().phase).toBe('disconnected');
    expect(r.runtime.tools().map(tool=>tool.name)).not.toContain('mc_probe');
    expect(MINECRAFT_CLIENT_DEFAULTS.provider).toBe('mineflayer');
  });
  it('validates actual offline UUID/server, claims explicitly and keeps lease proofs out of tool results',async()=>{
    const r=rig();await r.runtime.connect();
    try {
      expect((await r.runtime.call('mc_do',{operation:'move',input:{forward:true,ticks:2}})).failed).toBe(true);
      expect(r.calls.some(call=>call.method==='do'||call.method==='claim')).toBe(false);
      expect(r.runtime.status().lamps).toContainEqual({label:'服务器',state:'online'});
      const claim=await r.runtime.call('mc_control',{action:'claim'});expect(claim.text).not.toContain('private-lease-proof');
      const admitted=await r.runtime.call('mc_do',{operation:'move',input:{forward:true,ticks:2},action_id:'native-id'},'stable-rpc');
      expect(admitted.execution).toMatchObject({id:'native-id',terminal:false,goalCompleted:false});
      await r.runtime.call('mc_do',{operation:'move',input:{forward:true,ticks:2},action_id:'native-id'},'stable-rpc');
      expect(r.calls.filter(call=>call.method==='do')).toHaveLength(1);
      expect(r.calls.find(call=>call.method==='do').params).toMatchObject({nonce:'private-lease-proof',expectedUuid:r.cfg.javaClient.expectedUuid,expectedServer:'fixture.test:25565'});
      r.complete();await vi.waitFor(()=>expect(r.runtime.task('task','native-id')?.terminal).toBe(true),{timeout:2000});
      expect(r.runtime.journal.read(0,10).events.some(event=>event.type==='minecraft.client.action')).toBe(true);
      expect(r.runtime.currentFacts().parts.some(part=>part.text.includes('大背包'))).toBe(true);
    } finally {await r.runtime.disconnect();}
    expect(r.calls.filter(call=>call.method==='release')).toHaveLength(1);
  });
  it.each(['uuid','server'])('blocks identity mismatch in %s before any control or body input',async field=>{
    const r=rig();r.state[field]=field==='uuid'?offlineUuid('Other'):'different.test:25565';
    await expect(r.runtime.connect()).rejects.toThrow('mismatch');expect(r.calls.some(call=>['claim','do'].includes(call.method))).toBe(false);
  });
  it('rejects disconnected bodies and malformed UUIDs without claiming or reconnecting',async()=>{
    const disconnected=rig();disconnected.state.connected=false;
    await expect(disconnected.runtime.connect()).rejects.toThrow('join explicitly');
    expect(disconnected.calls.map(call=>call.method)).toEqual(['state']);
    const invalid=rig();invalid.cfg.javaClient.expectedUuid='123456781234-1234-1234-123456789abc';
    await expect(invalid.runtime.connect()).rejects.toThrow('Configure javaClient');expect(invalid.http).not.toHaveBeenCalled();
  });
  it('keeps full components available while current facts omit repeated book payloads',async()=>{
    const r=rig();(r.state.inventory[0] as any).encoded.components.book='large-book-payload-'.repeat(10000);
    await r.runtime.connect();
    try {
      expect(JSON.stringify(r.runtime.currentFacts())).not.toContain('large-book-payload');
      expect(r.runtime.currentFacts().decisionStability).toMatchObject({ identity: expect.any(Array), health: r.state.health });
      const bag=await r.runtime.call('mc_bag',{});expect(bag.text.length).toBeLessThan(5000);expect(bag.text).not.toContain('large-book-payload');
      expect((await r.runtime.call('mc_bag',{item:'player_head',detail:'components',limit:1000})).text).toContain('large-book-payload');
      const snapshot=await r.runtime.call('mc_state',{}),compact=JSON.parse(snapshot.text);expect(snapshot.text.length).toBeLessThan(5000);
      let original='';for(let offset=0;offset<compact.raw.originalChars;offset+=16000){const page=JSON.parse((await r.runtime.call('mc_evidence',{key:compact.raw.key,sha256:compact.raw.sha256,offset,limit:16000})).text);original+=page.text;}
      expect(JSON.parse(original).inventory[0].encoded.components.book).toBe((r.state.inventory[0] as any).encoded.components.book);
    } finally {await r.runtime.disconnect();}
  });
  it('exposes explicit action cancellation and never polls or claims again after stop',async()=>{
    const r=rig();await r.runtime.connect();await r.runtime.call('mc_control',{action:'claim'});
    const cancelled=await r.runtime.call('mc_cancel',{action_id:'original'});
    expect(cancelled.execution).toMatchObject({id:'original',phase:'cancelled',terminal:true,goalCompleted:false});
    await r.runtime.disconnect();const count=r.calls.length;
    await new Promise(resolve=>setTimeout(resolve,650));expect(r.calls).toHaveLength(count);
    expect(r.runtime.status().phase).toBe('disconnected');
  });
  it('ignores a late previous attachment poll after explicit reattachment',async()=>{
    const r=rig();await r.runtime.connect();
    let finish: ((response: Response)=>void)|undefined;
    r.http.mockImplementationOnce(async()=>new Promise<Response>(resolve=>{finish=resolve;}));
    await vi.waitFor(()=>expect(finish).toBeDefined(),{timeout:1500});
    await r.runtime.disconnect();await r.runtime.connect();
    finish!(new Response(JSON.stringify({...r.state,connected:false})));
    await new Promise(resolve=>setTimeout(resolve,600));
    expect(r.runtime.status().phase).toBe('started');
    expect(r.runtime.journal.read(0,100).events.some(event=>event.type==='minecraft.client.disconnected')).toBe(false);
    await r.runtime.disconnect();
  });
  it('reports bounded message gaps and preserves player sender metadata',async()=>{
    const r=rig();await r.runtime.connect();
    try {
      r.state.messages=[{seq:51,text:'hello',at:new Date().toISOString(),overlay:false,kind:'player',sender:'Other'}] as any;
      await vi.waitFor(()=>expect(r.runtime.journal.read(0,100).events.some(event=>event.type==='minecraft.chat')).toBe(true),{timeout:1500});
      const events=r.runtime.journal.read(0,100).events;
      expect(events.find(event=>event.type==='minecraft.client.message_gap')?.meta).toMatchObject({missing:50});
      expect(events.find(event=>event.type==='minecraft.chat')).toMatchObject({senderKey:'Other',text:'hello',meta:{raw:true,kind:'player',sender:'Other',uname:'Other',socialScope:'minecraft-server'}});
    }finally{await r.runtime.disconnect();}
  });
  it('recalls native relationship notes before one unchanged canonical chat and never assigns text or self as an incoming identity',async()=>{
    const r=rig(),events:any[]=[];
    const memory=r.world.tools().find(t=>t.name==='mc_memory')!;
    await memory.handler({action:'remember',kind:'relationship',summary:'Alex returned a borrowed pickaxe',content:'Historical relationship, not current inventory.',tags:['player:alex'],source:{kind:'agent_note',speaker:'Test'}},{role:'test',log:nullLogger()});
    await r.world.start({log:nullLogger(),pushEvent:async(event:any,options:any)=>{events.push({event,options});return event;}} as any);
    try {
      const at=new Date().toISOString();
      r.state.messages=[{seq:1,text:'<Alex> hello',at,overlay:false,kind:'player',sender:'Alex'},
        {seq:2,text:'<Alex> quoted',at,overlay:false,kind:'system'},
        {seq:3,text:'<Test> reply',at,overlay:false,kind:'player',sender:'Test'},
        {seq:4,text:'HUD',at,overlay:true,kind:'player',sender:'Alex'}] as any;
      await vi.waitFor(()=>expect(events).toHaveLength(5),{timeout:1500});
      expect(events[0].event).toMatchObject({type:'minecraft.memory',meta:{gamePlayerMemorySubjectRef:expect.stringMatching(/^[a-f\d]{32}$/u),
        gamePlayerMemory:{historical:true,localOnly:true}}});
      expect(events[1].event.meta).not.toHaveProperty('gamePlayerMemorySubjectRef');
      expect(events[1].event.meta.gamePlayerMemory).toEqual(events[0].event.meta.gamePlayerMemory);
      expect(events[0].event.text).toContain('returned a borrowed pickaxe');
      expect(events[1].event).toMatchObject({type:'minecraft.chat',senderKey:'Alex',text:'<Alex> hello',ts:at});
      expect(events[2].event).toMatchObject({type:'minecraft.client.message',text:'<Alex> quoted'});
      expect(events.slice(2).every(e=>e.event.senderKey===undefined)).toBe(true);
      expect(events[3].options.trigger).toBe('piggyback');
      expect(r.calls.every(c=>['state','capabilities'].includes(c.method))).toBe(true);
    } finally {await r.world.stop();}
  });
  it('keeps pre-attachment server guides queryable without replaying historical chat events',async()=>{
    const r=rig();r.state.messages=[{seq:1,text:'Server guide: /fixture --help',at:new Date().toISOString(),overlay:false,kind:'system'}] as any;
    await r.runtime.connect();
    try {
      expect(r.runtime.journal.read(0,100).events.some(event=>event.type==='minecraft.client.message')).toBe(false);
      const notices=JSON.parse((await r.runtime.call('mc_notices',{})).text);
      expect(notices).toMatchObject({observationOnly:true,messages:[{text:'Server guide: /fixture --help'}]});
      expect(r.runtime.currentFacts().parts.find(part=>part.key==='notices')?.text).toContain('mc_notices');
    }finally{await r.runtime.disconnect();}
  });
  it('cancels a pending wait without cancelling/replaying the body action',async()=>{
    const r=rig();await r.runtime.connect();const controller=new AbortController();
    try {
      const wait=r.runtime.call('mc_wait',{action_id:'original'}, {requestId:'wait',signal:controller.signal});
      setTimeout(()=>controller.abort(new Error('caller cancelled wait')),25);
      await expect(wait).rejects.toThrow('caller cancelled');
      expect(r.calls.some(call=>['do','cancel','stop'].includes(call.method))).toBe(false);
    } finally {await r.runtime.disconnect();}
  });
  it('uses explicit local credentials, rejects remote endpoints, and preserves names independent of ledger paths',async()=>{
    const r=rig();writeFileSync(r.cfg.javaClient.credentialsFile,JSON.stringify({protocol:'agent-mc-java/v1',endpoint:'http://remote.test:1234',token:'a'.repeat(64),instanceId:'x'}));
    await expect(r.runtime.connect()).rejects.toThrow('nonlocal');expect(r.http).not.toHaveBeenCalled();
    const config=join(directory(),'client.json');writeFileSync(config,JSON.stringify({dataDir:'./stable-ledger',world:{...r.cfg,combatOptions:{allowEngage:true,maxCandidates:4},javaClient:{...r.cfg.javaClient,credentialsFile:'./native/connection.json',ledgerDir:'./stable-ledger',requireServerAuthorization:true,sharedReflexes:true,methodWaitMs:1000,stateDetail:'body'}}}));
    const loaded=loadMinecraftClientConfig(config);expect(loaded.cfg.javaClient?.ledgerDir).toBe(join(config,'..','stable-ledger'));
    expect(loaded.cfg.javaClient).toMatchObject({requireServerAuthorization:true,sharedReflexes:true,methodWaitMs:1000,stateDetail:'body'});
    expect(loaded.cfg.combatOptions).toMatchObject({allowEngage:true,maxCandidates:4});
  });
  it('passes actual provider capabilities and neutral turn/task metadata through MCP',async()=>{
    const r=rig(),server=createMinecraftMcpServer(r.runtime,'test'),client=new Client({name:'java-parity',version:'1'});
    const [a,b]=InMemoryTransport.createLinkedPair();await server.connect(a);await client.connect(b);await r.runtime.connect();
    try {
      const catalogue=await client.listTools();
      expect(catalogue.tools.find(tool=>tool.name==='mc_control')?.annotations?.readOnlyHint).toBe(false);
      expect(catalogue.tools.find(tool=>tool.name==='mc_stop')?._meta?.['agent-mc/v1']).toMatchObject({barrierAfter:true,endsTurn:false});
      const response=await client.callTool({name:'mc_capabilities',arguments:{}});expect(response.isError).not.toBe(true);
      const caps=JSON.parse((response.content as any[])[0].text);
      expect(caps.realRendering).toBe(true);
      expect(caps.javascript).toMatchObject({contract:'minecraft-method/v1',backend:'java-client',botMethods:[],pluginLoading:false});
      expect(response.structuredContent).toMatchObject({protocol:'agent-mc/v1',control:{turnEnded:false}});
      await client.callTool({name:'mc_protocol',arguments:{protocol:'agent-mc/v1',action:'begin_turn',id:'native-turn'}});
      await client.callTool({name:'mc_control',arguments:{action:'claim'}});
      const admitted=await client.callTool({name:'mc_do',arguments:{operation:'move',input:{forward:true,ticks:2},action_id:'mcp-action'},
        _meta:{'agent-mc/v1':{requestId:'mcp-admission',turnId:'native-turn'}}});
      expect(admitted.structuredContent).toMatchObject({execution:{id:'mcp-action',phase:'accepted',terminal:false,goalCompleted:false},control:{turnId:'native-turn',turnEnded:false,barrierAfter:true}});
      await client.callTool({name:'mc_protocol',arguments:{protocol:'agent-mc/v1',action:'ack_barrier',id:'mcp-admission'}});
      r.complete();
      const terminal=await client.callTool({name:'mc_wait',arguments:{action_id:'mcp-action',timeoutMs:1000}});
      expect(terminal.structuredContent).toMatchObject({execution:{id:'mcp-action',terminal:true,goalCompleted:false},control:{turnEnded:false}});
      await client.callTool({name:'mc_protocol',arguments:{protocol:'agent-mc/v1',action:'end_turn',id:'native-turn'}});
    } finally {await r.runtime.disconnect();await client.close();await server.close();}
  });
});
