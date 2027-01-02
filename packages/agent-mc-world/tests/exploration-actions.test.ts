import { describe, expect, it, vi } from 'vitest';
import { explorationActions, EXPLORATION_ACTION_OUTLINE } from '../src/client/exploration.ts';
import { compactToolSchema } from '../src/client/context-budget.ts';
import { MINECRAFT_TOOL_DECLS } from '../core/world-declarations.ts';
import type { ToolDef, WorldHost, WorldRequestFacts } from '../src/client/contracts.ts';
import { MinecraftWorld } from '../core/world.ts';

function setup() {
  const scene={decision:{state:{action:{task:null,queued:0}}},parts:[{key:'terrain',text:'东侧草地'}],
    decisionStability:{sampledAtMs:Date.now(),position:[-10.5,65,20.5],dimension:'overworld',identity:['server','account'],
      route:{generation:2,positionEpoch:5,risks:[],task:null,waiting:[],fighting:false,windowOpen:false}}};
  let pick='east';
  const request=vi.fn(async(input:any)=>{
    const ids=Object.keys(input.questions.action.criteria);
    return {model:'fast',answers:{action:{choice:pick,confidence:1,probabilities:Object.fromEntries(ids.map(id=>[id,id===pick?1:0]))}}};
  });
  const host={decisions:{request}} as unknown as WorldHost;
  const native=vi.fn(async(_args:any,_ctx:any)=>({text:'queued #2',execution:{taskId:2}}));
  const base={name:'mc_do',parameters:{properties:{steps:{}},required:['steps']},handler:native} as unknown as ToolDef;
  const factory=explorationActions(()=>host,()=>scene as unknown as WorldRequestFacts,()=> 'fast-provider');
  const body=factory(base);
  const call=(args:any,signal?:AbortSignal)=>body.handler(args,{role:'agent',log:{} as any,callId:'test-call',signal});
  return {scene,request,native,call,setPick:(p:string)=>{pick=p;}};
}
describe('fast exploration through the existing body tool',()=>{
  it('selects from actual directional coordinates once and preserves the original body admission',async()=>{
    const {call,request,native}=setup();
    const out=await call({explore:{goal:'探路',distance:64}});
    expect(out).toMatchObject({execution:{taskId:2},data:{exploration:{skill:'goto',at:[53,20],choice:'east'}}});
    expect(request).toHaveBeenCalledTimes(1);
    expect(native).toHaveBeenCalledWith(expect.objectContaining({queue:'append',steps:[{skill:'goto',at:[53,20],dimension:'overworld'}]}),
      expect.objectContaining({callId:'test-call',attribution:{controller:'system1'}}));
  });
  it('passes an explicit probe name to the body for lookup but never changes the chosen endpoint',async()=>{
    const f=setup();
    await f.call({explore:{goal:'nearby camp',direction:'east',distance:64}});
    const sent=f.native.mock.calls[0]![0];
    expect(sent.explorationOrigin).toMatchObject({directional:true,landmarkName:'nearby camp'});
    expect(sent.steps[0].at).toEqual([53,20]);
    f.setPick('destination');
    await f.call({explore:{goal:'nearby camp',at:[260,70]}});
    expect(f.native.mock.calls[1]![0].explorationOrigin).not.toHaveProperty('landmarkName');
    f.setPick('east');
    await f.call({explore:{direction:'east'}});
    expect(f.native.mock.calls[2]![0].explorationOrigin).not.toHaveProperty('landmarkName');
  });

  it('passes a lesson citation through exploration without relaxing steps or queue exclusivity',async()=>{
    const {call,request,native}=setup();
    const explore={direction:'east'},lessonRef='mc-memory:12345678-1234-1234-1234-123456789abc:2';
    expect(await call({explore,lessonRef})).toMatchObject({execution:{taskId:2}});
    expect(native.mock.calls[0]![0]).toMatchObject({lessonRef,queue:'append',steps:[{skill:'goto'}]});
    for (const extra of [{steps:[]},{queue:'now'},{unknown:true}])
      expect(await call({explore,lessonRef,...extra})).toMatchObject({failed:true});
    expect(request).toHaveBeenCalledTimes(1);
    expect(native).toHaveBeenCalledTimes(1);
  });
  it('yields immediately to the active route, then processes a fresh trip once the route clears', async () => {
    for (const busy of ['running', 'waiting', 'ledger-running', 'ledger-queued']) {
      const f=setup(), s=f.scene.decisionStability, action=f.scene.decision.state.action;
      if (busy==='running') Object.assign(s.route, {task:{id:7}});
      if (busy==='waiting') Object.assign(s.route, {waiting:[{id:7}]});
      if (busy==='ledger-running') Object.assign(action, {task:{id:7}});
      if (busy==='ledger-queued') action.queued=1;
      const request=()=>f.call({explore:{direction:'east',distance:40}});
      expect(await request()).toMatchObject({
        failed:true,
        data:{status:'not_dispatched',terminal:true,sent:false,executed:false,retryable:false},
        feedback:{outcomeKind:'fail_busy',terminalNoRetry:true},
      });
      expect(f.request).not.toHaveBeenCalled();
      expect(f.native).not.toHaveBeenCalled();
      Object.assign(s.route,{task:null,waiting:[]});
      Object.assign(action,{task:null,queued:0});
      expect(await request()).toMatchObject({execution:{taskId:2}});
      expect(f.request).toHaveBeenCalledTimes(1);
      expect(f.native).toHaveBeenCalledTimes(1);
    }
  });

  it('leaves immediate recovery open if a window or reflex blocks an existing route', async () => {
    for (const key of ['windowOpen','cursorOccupied','environment','hold','fighting']) {
      const f=setup();
      Object.assign(f.scene.decisionStability.route,{task:{id:7},[key]:true});
      const out=await f.call({explore:{direction:'east'}});
      expect(out).toMatchObject({failed:true,feedback:{outcomeKind:'fail_busy'}});
      expect(out.feedback?.terminalNoRetry).toBeUndefined();
      expect(f.request).not.toHaveBeenCalled();
      expect(f.native).not.toHaveBeenCalled();
    }
  });
  it('reports a fresh admitted-body conflict without charging the chooser or inventing a task',async()=>{
    const f=setup(),s=f.scene.decisionStability;
    s.route.fighting=true;
    const request=()=>f.call({explore:{direction:'east'}});
    expect(await request()).toMatchObject({failed:true,data:{code:'body_busy',executed:false,sent:false},
      feedback:{outcomeKind:'fail_busy'}});
    expect(await request()).toMatchObject({failed:true,feedback:{terminalNoRetry:true}});
    expect(await request()).toMatchObject({failed:true,feedback:{throttled:true,terminalNoRetry:true}});
    s.route.generation++;
    expect((await request() as any).feedback.terminalNoRetry).toBeUndefined();
    s.sampledAtMs-=20_000;
    const stale=await request() as any;
    expect(stale.failed).toBe(true);
    expect(stale.data.code).toBeUndefined();
    expect(stale.feedback).toBeUndefined();
    expect(f.request).not.toHaveBeenCalled();
    expect(f.native).not.toHaveBeenCalled();
    s.sampledAtMs=Date.now();
    s.route.fighting=false;
    expect(await request()).toMatchObject({execution:{taskId:2}});
    expect(f.request).toHaveBeenCalledOnce();
  });
  it('respects exact feet coordinates and a diagonal heading',async()=>{
    const {call,native,setPick}=setup();setPick('destination');
    await call({explore:{at:[10,65,23]}});
    expect(native.mock.calls[0]![0].steps[0]).toMatchObject({at:[10,65,23],exact:true});
    setPick('southwest');await call({explore:{direction:'southwest',distance:10}});
    expect(native.mock.calls[1]![0].steps[0].at).toEqual([-18,27]);
  });
  it('never dispatches an invalid, held, stale, or concurrently selected route',async()=>{
    const {call,request,native,setPick,scene}=setup();
    await call({explore:{at:[1,2],direction:'east'}});expect(request).not.toHaveBeenCalled();
    setPick('hold');expect(await call({explore:{}})).toMatchObject({data:{executed:false}});
    let resolve!: (v:any)=>void;
    request.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
    const old=call({explore:{direction:'east'}});
    expect(await call({explore:{}})).toMatchObject({failed:true});
    scene.decisionStability.route.generation++;
    resolve({answers:{action:{choice:'east',confidence:1,probabilities:{east:1,hold:0}}}});
    expect(await old).toMatchObject({data:{executed:false}});expect(native).not.toHaveBeenCalled();
  });
  it('drops a late provider answer after caller cancellation and releases the selector',async()=>{
    const {call,request,native}=setup();
    const cancel=new AbortController();
    request.mockImplementationOnce(()=>new Promise(()=>{}));
    const pending=call({explore:{direction:'east'}},cancel.signal);
    cancel.abort();
    expect(await pending).toMatchObject({data:{executed:false}});
    expect(native).not.toHaveBeenCalled();
    expect(await call({explore:{direction:'east'}})).toMatchObject({execution:{taskId:2}});
  });
  it('preserves ordinary actions and distinguishes loss of the admission reply from no execution',async()=>{
    const {call,request,native}=setup();const original={steps:[{skill:'chat',text:'你好'}]};
    await call(original);expect(native.mock.calls[0]![0]).toBe(original);expect(request).not.toHaveBeenCalled();
    native.mockRejectedValueOnce(Error('IPC disconnected'));
    expect(await call({explore:{direction:'east'}})).toMatchObject({data:{status:'admission_unknown',executed:null}});
  });
  it('rejects stale body admissions inside the game process before they enter the native queue',()=>{
    const engine=Object.create(MinecraftWorld.prototype);
    engine.bridge={bot:{entity:{position:{x:0,y:64,z:0}}}};
    const outcome=engine.enqueueTool('mc_do',{explorationOrigin:{position:[100,64,0]}},()=>{throw Error('unexpected queue admission');});
    expect(outcome).toMatchObject({failed:true,data:{status:'stale',executed:false}});
  });
});

it('returns a validated top-level exploration example without scheduling it or silently dropping other steps',async()=>{
  const f=setup();
  for(const v of [{direction:'north',distance:20},{at:[9,62,12]},{at:[8,-2]}]){
    const res=await f.call({steps:[{skill:'explore',...v}]}) as any;
    expect(res).toMatchObject({failed:true,data:{status:'invalid_arguments',executed:false,minimal_legal_example:{explore:v}}});
    expect(res.text).toContain(JSON.stringify({explore:v}));
  }
  for(const v of [{direction:'up'},{distance:257},{extra:true},{at:[1,2],direction:'north'}]){
    const res=await f.call({steps:[{skill:'explore',...v}]}) as any;
    expect(res.data?.minimal_legal_example).toBeUndefined();
  }
  expect(f.native).not.toHaveBeenCalled();
  expect(f.request).not.toHaveBeenCalled();
  const mixed=await f.call({steps:[{skill:'explore'},{skill:'observe'}]}) as any;
  expect(mixed).toMatchObject({failed:true,data:{reason:'arguments.explore',executed:false,errors:[{path:'/steps/0/skill'}]}});
  expect(mixed.data.minimal_legal_example).toBeUndefined();
  expect(f.native).not.toHaveBeenCalled();
});

it('explains valid directions in the correct envelope and never strips queue intent or echoes objectives',async()=>{
  const f=setup(), geometry={direction:'east',distance:32};
  for(const args of [geometry,{steps:[{skill:'goto',...geometry}]},{steps:[{skill:'explore',explore:{...geometry,goal:'private'}}]}]){
    const res=await f.call(args) as any;
    expect(res).toMatchObject({failed:true,data:{status:'invalid_arguments',reason:'arguments.explore',
      executed:false,minimal_legal_example:{explore:geometry}}});
    expect(JSON.stringify(res)).not.toContain('private');
  }
  for (const args of [{explore:geometry,queue:'now'},{explore:{distance:null}},{explore:{constructor:'private'}}]){
    const res=await f.call(args) as any;
    expect(res).toMatchObject({failed:true,data:{status:'invalid_arguments',executed:false}});
    expect(res.data.minimal_legal_example).toBeUndefined();
  }
  expect(f.native).not.toHaveBeenCalled();
  expect(f.request).not.toHaveBeenCalled();
});

it('diagnoses incompatible queued explore syntax without stripping caller priority or scheduling work', async () => {
  const f=setup(), point={direction:'east',distance:32,goal:'private'};
  for(const step of [{skill:'explore',...point},{skill:'explore',explore:point},{skill:'goto',direction:'east'}]){
    for(const queue of ['now','afterCheckpoint','append']){
      const result=await f.call({steps:[step],queue}) as any;
      expect(result).toMatchObject({failed:true,data:{reason:'arguments.explore',executed:false,errors:[{path:'/steps/0/skill'}]}});
      expect(result.text).toContain('顶层 explore');
      expect(result.text).toContain('queue');
      expect(result.data.minimal_legal_example).toBeUndefined();
      expect(JSON.stringify(result)).not.toContain('private');
    }
  }
  expect(f.native).not.toHaveBeenCalled();
  expect(f.request).not.toHaveBeenCalled();
  const ordinary={steps:[{skill:'goto',at:[31,12]}],queue:'afterCheckpoint'};
  await f.call(ordinary);
  expect(f.native.mock.calls[0]?.[0]).toEqual(ordinary);
});

it('locates a misplaced exploration in a compound route without suggesting a replacement batch',async()=>{
  const f=setup();
  for (const middle of [{skill:'explore',direction:'east',distance:16,goal:'private'},
                         {skill:'explore',explore:{at:[12,30]}},
                         {skill:'goto',direction:'north',distance:12}]){
    const args={steps:[{skill:'look',at:[1,63,2]},middle,{skill:'observe',needs:[2]}],queue:'afterCheckpoint'};
    const before=JSON.stringify(args);
    const result=await f.call(args) as any;
    expect(result).toMatchObject({failed:true,data:{reason:'arguments.explore',executed:false,errors:[{path:'/steps/1/skill'}]}});
    expect(result.text).toMatch(/顶层 explore.*queue.*goto/);
    expect(result.data.minimal_legal_example).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('private');
    expect(JSON.stringify(args)).toBe(before);
  }
  expect(f.native).not.toHaveBeenCalled();
  expect(f.request).not.toHaveBeenCalled();
  const valid={steps:[{skill:'goto',at:[3,5]},{skill:'look',at:[2,3,4]}]};
  await f.call(valid);
  expect(f.native.mock.calls[0]?.[0]).toEqual(valid);
});

it('returns both validated geometries for a conflicting explore intent without deciding for the caller',async()=>{
 const f=setup(),point={at:[15,73,-9],direction:'west',distance:12,goal:'private'};
 for(const call of [{explore:point},{steps:[{skill:'explore',...point}]},point]){
   const input=JSON.stringify(call),x=await f.call(call) as any;
   expect(x).toMatchObject({failed:true,data:{executed:false,reason:'arguments.explore',
    correction_choices:[{explore:{at:point.at}},{explore:{direction:'west',distance:12}}]}});
   expect(x.data.minimal_legal_example).toBeUndefined();
   for(const c of x.data.correction_choices)expect(x.text).toContain(JSON.stringify(c));
   expect(JSON.stringify(x)).not.toContain('private');
   expect(JSON.stringify(call)).toBe(input);
 }
 for(const call of [{explore:point,queue:'now'},{explore:{...point,extra:'private'}},{explore:{...point,at:[3]}},
       {explore:{...point,direction:'up'}},{explore:{...point,distance:400}},{steps:[{skill:'explore',...point},{skill:'look'}]}]){
   const x=await f.call(call) as any;
   expect(x.failed).toBe(true);expect(x.data.correction_choices).toBeUndefined();
   expect(JSON.stringify(x)).not.toContain('private');
 }
 expect(f.native).not.toHaveBeenCalled();expect(f.request).not.toHaveBeenCalled();
});

it('never offers the current feet as a destination or pays for a fast decision to stay put',async()=>{
  const f=setup();
  for(const at of [[-11,65,20],[-11,20]]){
    const bad=await f.call({explore:{at,direction:'east',distance:64,goal:'private'}}) as any;
    expect(bad.failed).toBe(true);
    expect(bad.data.correction_choices).toEqual([{explore:{direction:'east',distance:64}}]);
    expect(bad.text).toContain('起点');
    expect(bad.text).not.toContain('private');
    const noop=await f.call({explore:{at}}) as any;
    expect(noop).toMatchObject({failed:true,data:{executed:false,reason:'at_current_position',code:'navigation.already-satisfied'}});
  }
  expect(f.request).not.toHaveBeenCalled();expect(f.native).not.toHaveBeenCalled();
  f.setPick('destination');
  await f.call({explore:{at:[-11,66,20]}});
  expect(f.native).toHaveBeenCalledOnce();
});

it('invalidates the same level after a return trip even when the coordinates did not change',async()=>{
 const f=setup(),route=f.scene.decisionStability.route as any;
 route.worldRevision=7;
 const pick=f.request.getMockImplementation()!;
 f.request.mockImplementationOnce(async(input:any)=>{route.worldRevision=9;return pick(input);});
 const result=await f.call({explore:{direction:'east'}});
 expect(result).toMatchObject({failed:true});expect(f.native).not.toHaveBeenCalled();
});

it('derives both standalone travel examples from the same SDK decorator, never as step skills', () => {
  const base = { name:'mc_do', parameters:{properties:{steps:{}},required:['steps']},
    description:'native body', handler:vi.fn() } as unknown as ToolDef;
  const decorated = explorationActions(() => null, () => null, () => undefined)(base);
  expect(decorated.description).toMatch(/steps.*skill.*standalone explore.*顶层.*只传 at/u);
  expect(decorated.description).toContain('{"explore":{"direction":"east","distance":32}}');
  expect(decorated.description).toContain('{"explore":{"at":[12,34]}}');
  expect(decorated.description).toBe(base.description + ' ' + EXPLORATION_ACTION_OUTLINE);
  expect(base.description).not.toContain('explore');
});

it('keeps the MCP skill signature prefix intact when the optional chooser is installed', () => {
  const native = MINECRAFT_TOOL_DECLS.find(t => t.name === 'mc_do')!;
  const decorated = explorationActions(() => null, () => null, () => undefined)({ ...native, handler:vi.fn() });
  const {description} = compactToolSchema(decorated, decorated.parameters);
  expect(description).toContain('take:item+count（at、from互斥）或at+all:true');
  expect(description).toContain('harvest:block+at');
});

it('keeps the stricter per-skill bounds visible when the shared count field allows multi-stack takes',()=>{
  const native=MINECRAFT_TOOL_DECLS.find(t=>t.name==='mc_do')!;
  const decorated=explorationActions(()=>null,()=>null,()=>undefined)({...native,handler:vi.fn()});
  const wire=compactToolSchema({...native,description:EXPLORATION_ACTION_OUTLINE+native.description},
    decorated.parameters,{descriptionChars:620,parameterChars:0,collapseProperties:Infinity,nestedCollapseProperties:Infinity});
  expect(wire.schema).toMatchObject({properties:{steps:{minItems:1,items:{properties:{count:{minimum:1,maximum:1728}}}}}});
  for(const term of ['stow/toss:item+count≤64','craft:item','line锚点2个','steps非空','查箱use只填at，禁open','关箱用at勿from','never UUID','anvil combine/repair:item+with'])
    expect(wire.description).toContain(term);
});

it('offers fresh elevated ground only to open surveys and verifies it again before admission',async()=>{
  const rise={minimumY:94,at:[-9,68,23]};
  const f=setup();
  Object.assign(f.scene,{higherGround:rise}); f.setPick('uphill');
  await f.call({explore:{}});
  expect(f.native.mock.calls[0]![0]).toMatchObject({steps:[{skill:'goto',at:rise.at,exact:true}]});
  for(const explore of [{at:[8,13]},{direction:'east'},{distance:30},{goal:'回到河岸'}]){
    const g=setup();Object.assign(g.scene,{higherGround:rise});g.setPick('uphill');
    await g.call({explore});
    expect(g.native).not.toHaveBeenCalled();
    expect(g.request.mock.calls[0]?.[0].questions.action.criteria).not.toHaveProperty('uphill');
  }
  const z=setup();Object.assign(z.scene,{higherGround:rise});z.setPick('uphill');
  const pending=z.call({explore:{}});
  Object.assign(z.scene,{higherGround:undefined});
  await pending;expect(z.native).not.toHaveBeenCalled();
});

it('catches a distant Z that looks like the nearby requested Y before any decision or dispatch',async()=>{
  for(const goal of ['找 Y≥95 的开阔坡顶','land at Y >= 95','目标海拔 95 格']){
    const f=setup();f.scene.decisionStability.position=[-40,90,-559];f.setPick('destination');
    const result=await f.call({explore:{at:[-45,100],goal}});
    expect(result).toMatchObject({failed:true,data:{status:'invalid_arguments',executed:false,reason:'arguments.explore'},
      meta:{admission:{accepted:false,dispatched:false}}});
    expect(result.text).toContain('Z=100');expect(result.text).toContain('659');
    expect(f.request).not.toHaveBeenCalled();expect(f.native).not.toHaveBeenCalled();
  }
});

it('honours explicit horizontal travel, an actual 3D landing and ordinary destinations',async()=>{
  for(const [at,goal] of [
    [[-45,100],'找 Y≥95 的高处，去 Z=100 的山头'],[[-45,100],'向南到村庄'],[[-45,95,-550],'Y≥95'],
    [[-45,-550],'Y≥95'],[[-45,180],'Y≥95'],[[500,95],'Y≥95'],[[-45,100],'Y≥95，按 [x,z] 长途探路']
  ] as const){
    const f=setup();f.scene.decisionStability.position=[-40,90,-559];f.setPick('destination');
    await f.call({explore:{at,goal}});
    expect(f.native.mock.calls[0]?.[0]).toMatchObject({steps:[{at}]});
  }
});

it('keeps the original elevation intent, supplies a verified rise and shortens only implicit directionless legs near the ridge',async()=>{
  const f=setup(),goal='找 Y≥70 的山脊';f.setPick('uphill');
  const rise={minimumY:70,at:[-9,68,23]};Object.assign(f.scene,{higherGround:rise});
  await f.call({explore:{goal}});
  expect(f.native.mock.calls[0]?.[0]).toMatchObject({steps:[{at:[-9,68,23],exact:true}]});
  const {state}=f.request.mock.calls[0]![0];expect(state.goal).toBe(goal);
  expect(state.destinations.find((x:any)=>x.id==='east')?.at).toEqual([-3,20]);
  for(const explicit of [{distance:32},{direction:'east' as const}]){
    const g=setup();Object.assign(g.scene,{higherGround:rise});
    await g.call({explore:{...explicit,goal}});
    expect(g.native.mock.calls[0]?.[0]).toMatchObject({steps:[{at:[21,20]}]});
  }
});

it('catches a reversed leg before choosing or submitting and leaves the decision with the caller',async()=>{
  for(const [direction,goal,at] of [
    ['north','沿已知路线前往 (-23,67,98) 货栈附近，核实货源',[-23,98]],
    ['east','前往（-100，20）找路',[-100,20]],
    ['southwest','head to [59, -50]',[59,-50]],
  ] as const) {
    const f=setup();f.setPick(direction);
    const result=await f.call({explore:{direction,distance:80,goal}});
    expect(result).toMatchObject({failed:true,meta:{admission:{dispatched:false}},data:{
      executed:false,errors:[{problem:'opposite_heading'}],correction_choices:[{explore:{at}}]}});
    expect(JSON.stringify(result)).not.toContain('核实货源');
    expect(f.request).not.toHaveBeenCalled();
    expect(f.native).not.toHaveBeenCalled();
    f.setPick('destination');
    await f.call({explore:{at}});
    expect(f.native.mock.calls[0]?.[0]).toMatchObject({steps:[{skill:'goto',at}]});
  }
});

it('keeps intentional detours, observations, short maneuvers, multi-point routes and exact orders',async()=>{
  for(const goal of [
    '向北探查通往 (0,100) 的河岸', '前往 (0,100)，需要绕行', '回到 (0,100)，经过 (5,-32)',
    '从 (-10,100) 出发', '前往 (-10,-100)', '前往 (-10,22)', '前往 (-10,65,100]', '前往 (200,100)',
    'do not head to [-10,100]', '前往 [-10,32000000]',
  ]) {
    const f=setup();f.setPick('north');
    await f.call({explore:{direction:'north',distance:80,goal}});
    expect(f.native.mock.calls[0]?.[0]).toMatchObject({steps:[{at:[-11,-60]}]});
  }
  const near=setup();near.setPick('north');
  await near.call({explore:{direction:'north',distance:8,goal:'前往 (-10,100)'}});
  expect(near.native.mock.calls[0]?.[0]).toMatchObject({steps:[{at:[-11,12]}]});
  const manual=setup();manual.setPick('destination');
  await manual.call({explore:{at:[-12,66,-90],goal:'前往 (-10,100)'}});
  expect(manual.native.mock.calls[0]?.[0]).toMatchObject({steps:[{at:[-12,66,-90],exact:true}]});
});
