import { describe,it,expect } from 'vitest';
import { mkdtemp,readFile,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { selectPolicyProposal,normalizePolicyEvidence } from '../src/learning/rollout.ts';
import { summarizePolicyUsage,PolicyUsageWindow } from '../src/learning/policy-statistics.ts';
import { MotorPolicyShadow } from '../src/learning/motor-shadow.ts';
import { gameplayFromExperience,type GameplayRecord } from '../src/learning/assessment.ts';
import { encodeGameplay,decodeGameplay } from '../src/learning/archive.ts';
import { FEATURE_COUNT,MOTOR_ACTIONS,MOTOR_PROTOCOL } from '../src/motor/policy.ts';
import { FastDecisionTrace, plannerAttribution } from '../src/decisions/decision-evidence.ts';
import { approachWitness } from '../src/learning/decision-chain.ts';
import { OperationExperienceBook } from '../core/operation-experience.ts';

const scope='a'.repeat(64),now=Date.now(),at=new Date(now).toISOString();
const baseline={source:'rule' as const,policyId:'pathfinder',revision:'baseline-1',action:'walk'};
const candidate={source:'learned' as const,policyId:'motor',revision:'candidate-1',action:'jump'};
const policy={source:'learned' as const,layer:'motor' as const,policyId:'motor',revision:'candidate-1',mode:'canary' as const,
  selectedSource:'learned' as const,experimentId:'trial-1',episodeId:'episode-1',candidateProbability:.1};
const observation={at,dimension:'minecraft:overworld',position:{x:0,y:64,z:0},health:20,food:20,inventory:{}};
const raw=(patch:any={})=>({schema:'agent-mc-experience/v1',id:'b'.repeat(64),scopeKey:scope,run:'run-1',at,updatedAt:at,
  kind:'operation',tool:'mc_do',operations:['goto'],parameters:[{skill:'goto',at:[5,64,0]}],attribution:{controller:'system1',policy},
  dispatch:'returned',execution:{kind:'task',id:'execution-1',phase:'completed',terminal:true},before:observation,
  after:{...observation,position:{x:5,y:64,z:0}},elapsedMs:100,...patch});
const project=(r:any)=>gameplayFromExperience(r,scope,createHash('sha256').update(JSON.stringify(r)).digest('hex'));
const window={scopeKey:scope,from:new Date(now-10000).toISOString(),to:new Date(now+10000).toISOString()};

describe('incremental learned policy rollout and evidence',()=>{
  it('requires motion and fresh same-world proof, independently of a successful return',()=>{
    const label=plannerAttribution({model:'fast-planner',revision:'r1',sessionId:'session',callId:'dispatch-1'});
    const end=new Date(now+1000).toISOString();
    const row=project(raw({attribution:label,updatedAt:end,after:{...observation,position:{x:5.2,y:64,z:.7},at:end},
      stepEffects:[{step:1,status:'changed',skill:'goto',at:[5,64,0],coverage:'client-visible-only',changed:{position:true}}]}));
    const tracking=new PolicyUsageWindow(scope);
    tracking.observe(row);tracking.observe(row);
    expect(tracking.status(now+2000).decisionChains.byPolicy).toMatchObject([
      {policyId:'fast-planner',decisions:1,submitted:1,executed:1,measured:1,successes:1,goalSuccess:1}]);
    for(const patch of [{decisionId:null},{effects:[]},{executionId:null},{terminal:false},{phase:'cancelled'},
        {intents:[{skill:'goto'}]}, {after:{...row.after,at}}, {after:{...row.after,dimension:'another-level'}},
        {after:{...row.after,position:[-44,11,2]}},{policy:{...policy,mode:'shadow'}}]){
      expect(approachWitness({...row,...patch} as GameplayRecord)).toBeNull();
    }
  });
  it('persists scoped fast choices without turning shadow proposals into dispatches',()=>{
    const data:any[]=[];let current='body-a';
    const trace=new FastDecisionTrace({scope:()=>current,model:'small-v1',revision:'policy.r1',record:d=>data.push(d)});
    const request={state:{name:'never-persist'},questions:{tactic:{criteria:{leave:'private text',stay:'rule'}}}};
    const id='c:7', send=(mode:string)=>trace.report('requested',{decisionId:id,mode,request});
    const done=()=>trace.report('result',{decisionId:id,probabilities:{leave:.8,stay:.2},choice:'leave',outcome:'shadow',elapsedMs:27});
    send('shadow');expect(trace.attribution(id)).toBeUndefined();
    done();done();expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({selected:'leave',policy:{mode:'shadow',policyId:'small-v1'}});
    expect(JSON.stringify(data)).not.toMatch(/never-persist|private text/);
    const row=project(raw({kind:'decision',decision:data[0],execution:null,attribution:{decisionId:id,policy:data[0].policy}}));
    const result=summarizePolicyUsage([row],window);
    expect(result.decisionChains.byPolicy[0]).toMatchObject({selected:1,submitted:0,executed:0,measured:0,goalSuccess:null});
    expect(result.selectionEvents).toBe(0);
    send('act');expect(trace.attribution(id)?.policy?.policyId).toBe('small-v1');
    current='body-b';expect(trace.attribution(id)).toBeUndefined();done();
    expect(data).toHaveLength(1);
    send('act');trace.report('result',{decisionId:id,choice:'bogus',outcome:'invalid'});
    expect(data[1].selected).toBeNull();
  });
  it('attributes a combat response once across tactic and ability, including a real zero',()=>{
    const rows:any[]=[];
    const trace=new FastDecisionTrace({scope:()=>scope,model:'fast',revision:'v1',record:d=>rows.push(d)});
    const request={questions:{tactic:{criteria:{leave:'leave',cast:'cast'}}}};
    trace.report('requested',{decisionId:'pair',mode:'shadow',request});
    const result={decisionId:'pair',selections:[{choice:'leave',outcome:'shadow'},{choice:'cast',outcome:'shadow'}],
      usage:{input_tokens:123,output_tokens:0,cached_input_tokens:80,other:'private text'}};
    trace.report('result',result);
    trace.report('result',result);
    expect(rows).toHaveLength(2);
    const restored=rows.map(decision=>decodeGameplay(encodeGameplay(project(raw({
      kind:'decision',decision,execution:null,attribution:{decisionId:decision.id,policy:decision.policy},
    })))));
    expect(restored.map(r=>[r.decisionId,r.decision?.inputTokens,r.decision?.outputTokens])).toEqual([
      ['pair',123,0],['pair:ability',null,null],
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/cached_input_tokens|private text/);
    expect(restored.every(r=>r.policy?.mode==='shadow'&&!r.executionId)).toBe(true);
  });
  it('does not invent usage when absent, invalid or from an unrelated response',()=>{
    const rows:any[]=[];
    const trace=new FastDecisionTrace({scope:()=>scope,model:'fast',revision:'v1',record:d=>rows.push(d)});
    const request={questions:{tactic:{criteria:{leave:'leave'}}}};
    const samples=[
      {input_tokens:-1,output_tokens:1.5},{input_tokens:'43',output_tokens:Infinity},
      {input_tokens:Number.MAX_SAFE_INTEGER+1,output_tokens:NaN},null,undefined,
      {input_tokens:0},{output_tokens:4},
    ];
    samples.forEach((usage,i)=>{
      const decisionId='live-'+i;
      trace.report('requested',{decisionId,mode:'act',request});
      trace.report('result',{decisionId:'unknown',usage:{input_tokens:99,output_tokens:99}});
      trace.report('result',{decisionId,choice:'leave',outcome:'keep',usage});
    });
    expect(rows.map(d=>[d.inputTokens??null,d.outputTokens??null])).toEqual([
      [null,null],[null,null],[null,null],[null,null],[null,null],[0,null],[null,4],
    ]);
  });
  it('assigns one reproducible cohort per episode, and never dispatches a proposal',()=>{
    const req={scopeKey:scope,experimentId:'trial',episodeId:'ep',mode:'canary' as const,candidateFraction:.1,baseline,candidate,eligible:true};
    const chosen=selectPolicyProposal(req);
    for(let i=0;i<10;i++)expect(selectPolicyProposal(req)).toEqual(chosen);
    expect(chosen.requiresHostDispatch).toBe(true);
    expect(selectPolicyProposal({...req,mode:'active'}).selectedSource).toBe('learned');
    for(const patch of [{mode:'shadow'},{eligible:false},{stopRequested:true},{candidate:null},{candidateFraction:0}] as const)
      expect(selectPolicyProposal({...req,...patch})).toMatchObject({selectedSource:'rule'});
    const share=Array.from({length:1000},(_,i)=>selectPolicyProposal({...req,episodeId:`ep-${i}`}).selectedSource).filter(x=>x==='learned').length;
    expect(share).toBeGreaterThan(65);expect(share).toBeLessThan(135);
  });
  it('rejects invalid fractions/provenance and strips unrecognized metadata',()=>{
    expect(()=>selectPolicyProposal({scopeKey:scope,experimentId:'a',episodeId:'b',mode:'canary',candidateFraction:2,baseline,candidate,eligible:true})).toThrow();
    expect(normalizePolicyEvidence({...policy,credentials:'PRIVATE'} as any)).not.toHaveProperty('credentials');
    expect(()=>normalizePolicyEvidence({...policy,candidateProbability:NaN})).toThrow();
    expect(()=>normalizePolicyEvidence({...policy,action:'private prompt with whitespace'})).toThrow();
  });
  it('retains provenance and nullable fields through the actual operation book and FlatBuffers',async()=>{
    const dir=await mkdtemp(join(tmpdir(),'mc-policy-book-'));
    try{
      const book=new OperationExperienceBook(dir),gameScope={realm:'test',account:'test',agent:'test'};
      const entry=book.begin(gameScope,'run','req','mc_do',{skill:'goto'},null,{controller:'system2',policy:{...policy,private:'PRIVATE'} as any});
      expect(entry.attribution.policy).not.toHaveProperty('private');
      const decision=book.decision(gameScope,'run',{id:'decision-1',category:'motor',selected:'jump',status:'chosen',
        candidates:[{id:'jump',ready:true}],policy},null);
      expect(decision.attribution.policy).toMatchObject(policy);
      const restored=decodeGameplay(encodeGameplay(project(raw())));
      expect(restored.policy).toMatchObject(policy);expect(restored.policy!.featureHash).toBeNull();
      expect(Buffer.from(encodeGameplay(restored)).includes(Buffer.from('PRIVATE'))).toBe(false);
    }finally{await rm(dir,{recursive:true,force:true});}
  });
  it('separates shadow, selection, admission, start, completion and goal verification',()=>{
    const accepted=project(raw({execution:{kind:'task',id:'execution-1',phase:'accepted',terminal:false}}));
    const completed=project(raw({updatedAt:new Date(now+1).toISOString()}));completed.previousRevision=accepted.revision;
    const shadow={...completed,id:'c'.repeat(64),sourceId:'c'.repeat(64),kind:'policy-shadow'};
    const stats=summarizePolicyUsage([completed,accepted,completed,shadow],window);
    expect(stats).toMatchObject({operationCount:1,shadowRecommendations:1,started:{learned:1},completed:{learned:1}});
    expect(stats.goalSuccessRate.learned).toBeNull();
    const witnesses=[{scopeKey:scope,sourceId:completed.sourceId,executionId:'execution-1',success:true,evaluatorId:'reach',evaluatorRevision:'v1',evidenceRefs:['server-position:1']}];
    expect(summarizePolicyUsage([completed],window,witnesses).goalSuccessRate.learned).toBe(1);
    expect(summarizePolicyUsage([completed],window,[{...witnesses[0],executionId:'wrong'}]).goalSuccessRate.learned).toBeNull();
    expect(summarizePolicyUsage([completed],window,[...witnesses,{...witnesses[0],success:false}]).goalSuccessRate.learned).toBeNull();
  });
  it('does not infer learned/rule provenance from S1/S2 or count rejected/unknown/cancelled actions as successful',()=>{
    const rows=['system1','system2'].map((controller,i)=>project(raw({id:String(i+1).repeat(64),attribution:{controller}})));
    expect(summarizePolicyUsage(rows,window)).toMatchObject({submitted:{unknown:2},policyAttributionCoverage:0,submittedShare:{rule:null,learned:null,unknown:1}});
    for(const phase of ['cancelled','failed','blocked','unknown']) {
      const r=project(raw({execution:{kind:'task',id:'execution-1',phase,terminal:true}}));
      expect(summarizePolicyUsage([r],window).completed.learned).toBe(0);
    }
    const rejected=project(raw({dispatch:'rejected'}));
    expect(summarizePolicyUsage([rejected],window).started.learned).toBe(0);
    expect(()=>summarizePolicyUsage([{...rows[0],scopeKey:'c'.repeat(64)}],window)).toThrow(/scope/);
  });
  it('counts selections that never become an operation, independently of submitted choices',()=>{
    const make=(id:string)=>project(raw({id,kind:'decision',execution:null,decision:{category:'motor',selected:'jump',status:'chosen',candidates:[{id:'jump',ready:true}]},
      attribution:{controller:'system1',decisionId:id,policy}}));
    const one=make('c'.repeat(64)),two=make('d'.repeat(64)),op=project(raw({attribution:{controller:'system1',decisionId:one.decisionId,policy}}));
    const stats=summarizePolicyUsage([one,two,op],window);
    expect(stats).toMatchObject({selectionEvents:2,selected:{learned:2},selectedForSubmission:{learned:1},unadoptedSelections:1,operationCount:1});
    expect(stats.selectedShare.learned).toBe(1);
    const monitor=new PolicyUsageWindow(scope);monitor.observe(one);monitor.observe(two);monitor.observe(op);
    expect(monitor.status(now)).toMatchObject({selectionEvents:2,unadoptedSelections:1});
    const baselineOp={...op,policy:{...policy,mode:'shadow' as const,source:'rule' as const,selectedSource:'rule' as const}};
    expect(summarizePolicyUsage([baselineOp],window).submitted.rule).toBe(1);
  });
  it('quarantines conflicting revisions and reports bounded window truncation',()=>{
    const r=project(raw()),other={...r,revision:'d'.repeat(64),phase:'failed'};
    expect(summarizePolicyUsage([r,other],window)).toMatchObject({operationCount:0,conflictingOperations:1});
    const conflictStore=new PolicyUsageWindow(scope);conflictStore.observe(r);conflictStore.observe(other);
    expect(conflictStore.status(now)).toMatchObject({operationCount:0,conflictingOperations:1});
    const store=new PolicyUsageWindow(scope,1);store.observe(r);store.observe({...r,sourceId:'e'.repeat(64)});
    expect(store.status(now)).toMatchObject({capacityEvictions:1,coverage:'bounded-incomplete',operationCount:1});
    expect(summarizePolicyUsage([],window).submittedShare.learned).toBeNull();
  });
  it('runs a real local policy only against fresh live targets, without executed action or outcome labels',async()=>{
    const dir=await mkdtemp(join(tmpdir(),'mc-motor-shadow-'));
    try{
      const model={protocol:MOTOR_PROTOCOL,minecraftVersion:'1.21.1',featureCount:FEATURE_COUNT,actionNames:MOTOR_ACTIONS.map(a=>a.name),
        goalMode:'final-target',layers:[{weight:MOTOR_ACTIONS.map(()=>Array(FEATURE_COUNT).fill(0)),bias:MOTOR_ACTIONS.map((_,i)=>i===4?1:0)}],
        training:{method:'test-only',datasetSha256:'f'.repeat(64),deploymentApproved:false}};
      const file=join(dir,'model.json');await writeFile(file,JSON.stringify(model));
      const sha256=createHash('sha256').update(await readFile(file)).digest('hex'),frames:GameplayRecord[]=[];
      const opts={policyFile:file,sha256,experimentId:'test-shadow'};
      const shadow=await MotorPolicyShadow.load(opts,async row=>{frames.push(decodeGameplay(encodeGameplay(row)));});
      const target=project(raw({execution:{kind:'task',id:'execution-1',phase:'running',terminal:false}}));
      const sample={...target,kind:'observation',observation:{at,dimension:'overworld',position:[0,64,0],velocity:[0,0,0],yaw:0,onGround:true,
        health:20,food:20,inventory:null,voxels:Array(245).fill(1)}} as GameplayRecord;
      await shadow.observe(sample,now);expect(frames).toHaveLength(0);
      shadow.observeOperation(target);
      await shadow.observe({...sample,observation:{...sample.observation!,minecraftVersion:'1.21.11'}},now);
      expect(shadow.status()).toMatchObject({incompatibleFrames:1,evaluated:0,executedActions:0});
      expect(frames).toHaveLength(0);
      await shadow.observe(sample,now);expect(frames).toHaveLength(1);
      expect(frames[0]).toMatchObject({kind:'policy-shadow',executionId:null,policy:{mode:'shadow',action:MOTOR_ACTIONS[4].name,inputRef:sample.id,baselineAction:null},assessment:{label:'unknown'}});
      expect(shadow.status()).toMatchObject({evaluated:1,executedActions:0,goalSuccessRate:null,bodyControlCalls:0});
      await shadow.observe({...sample,observation:{...sample.observation!,dimension:'minecraft:the_nether'}},now);expect(frames).toHaveLength(1);
      await shadow.observe({...sample,observation:{...sample.observation!,dimension:null}},now);expect(frames).toHaveLength(1);
      await shadow.observe(sample,now+2000);expect(frames).toHaveLength(1);
      shadow.observeOperation(project(raw()));await shadow.observe(sample,now);expect(frames).toHaveLength(1);
      const flat={...target,sourceId:'9'.repeat(64),intents:[{skill:'goto',horizontalAt:[5,0] as [number,number]}]};
      shadow.observeOperation(flat);
      await shadow.observe(sample,now);
      expect(shadow.status()).toMatchObject({evaluated:1,horizontalTargetFrames:1,executedActions:0,bodyControlCalls:0});
      expect(frames).toHaveLength(1);
      await expect(MotorPolicyShadow.load({...opts,sha256:'0'.repeat(64)},async()=>{})).rejects.toThrow(/hash/);
    }finally{await rm(dir,{recursive:true,force:true});}
  });
});

describe('scoped horizontal goal assessment',()=>{
  const label=plannerAttribution({model:'fast-planner',revision:'r1',sessionId:'session',callId:'dispatch-xz'});
  const end=new Date(now+1000).toISOString();
  const capture=(patch:Record<string,unknown>={})=>project(raw({attribution:label,updatedAt:end,
    parameters:[{skill:'goto',at:[-5.2,6.7]}],after:{...observation,position:{x:-3.01,y:120,z:6.1},at:end},
    stepEffects:[{step:1,status:'changed',skill:'goto',at:[-6,0,6],coverage:'client-visible-only',changed:{position:true,target:false}}],
    ...patch}));
  it('uses the two-block XZ arrival radius, keeps a distinct evaluator, and round trips via MCL1',()=>{
    const row=decodeGameplay(encodeGameplay(capture()));
    expect(row.intents[0].horizontalAt).toEqual([-5.2,6.7]);
    expect(row.intents[0].at).toBeUndefined();
    expect(row.effects[0]).toMatchObject({at:null,target:null,position:true});
    expect(row.assessment).toMatchObject({goalVerified:false,reasons:expect.arrayContaining(['horizontal-target-progress'])});
    expect(row.assessment.signals).toContainEqual({name:'horizontalDistanceAfter',value:2});
    expect(approachWitness(row)).toMatchObject({evaluatorId:'goto-xz-within-2',success:true});
    const tally=new PolicyUsageWindow(scope);
    tally.observe(row);tally.observe(row);
    expect(tally.status(now+2000).decisionChains.byPolicy[0]).toMatchObject({submitted:1,executed:1,goalSuccess:1,measured:1,
      byEvaluator:[{evaluatorId:'goto-xz-within-2',measured:1,successes:1}]});
  });
  it('never counts no-op, wrong step, cross-world, shadow, conflicting or stale outcomes',()=>{
    const row=capture();
    const far={...row.after!,position:[-3,80,6]};
    for (const patch of [{before:row.after},{phase:'blocked',after:{...row.after,position:row.before!.position}},{effects:[]},{effects:[{...row.effects[0],step:2}]},
      {policy:{...row.policy,mode:'shadow'}},{intents:[{...row.intents[0],at:[-6,0,6]}]},
      {after:far},{after:{...row.after,dimension:'elsewhere'}},{after:{...row.after,at}},
      {phase:'partial'},{phase:'blocked'},{executionId:null},{operations:['goto','goto']}])
      expect(approachWitness({...row,...patch} as GameplayRecord)).toBeNull();
    expect(approachWitness({...row,after:far,phase:'blocked'} as GameplayRecord)).toMatchObject({success:false});
  });
  it('preserves real zero-altitude positions and rejects non-numeric or non-goto XZ',()=>{
    const stored=decodeGameplay(encodeGameplay(capture({parameters:[{skill:'goto',at:[-6,0,6]}]})));
    expect(stored.intents[0].at).toEqual([-6,0,6]);
    expect(stored.effects[0].at).toEqual([-6,0,6]);
    expect(approachWitness(stored)).toBeNull();
    for(const item of [{skill:'goto',at:['~',6]},{skill:'goto',at:[NaN,1]},{skill:'dig',at:[-6,6]},{skill:'goto'}]){
      const row=decodeGameplay(encodeGameplay(capture({parameters:[item]})));
      expect(row.intents[0].horizontalAt).toBeUndefined();
      expect(approachWitness(row)).toBeNull();
    }
  });
});

it('drops only the historical host decision pre-write, independent of archive order', () => {
  const prior=project(raw({tool:'host-decision',requestId:'decision:d',dispatch:'pending',
    operations:[],parameters:[{}],execution:null,before:observation,after:null,
    attribution:{decisionId:'d',sessionId:'session',controller:'system1',policy}}));
  const last={...prior,kind:'decision',dispatch:'returned',revision:'2'.repeat(64),previousRevision:prior.revision,
    decision:{selected:'wait',category:'skill',status:'ready',candidates:[]}} as unknown as GameplayRecord;
  const saved=decodeGameplay(encodeGameplay(prior));
  const standalone=summarizePolicyUsage([prior],window);
  expect(summarizePolicyUsage([saved],window).operationCount).toBe(0);
  expect(standalone).toMatchObject({operationCount:0,selectionEvents:0});
  expect(standalone.decisionChains.byPolicy).toEqual([]);
  for(const rows of [[prior,last],[last,prior],[prior,last,prior]]){
    const stats=summarizePolicyUsage(rows,window);
    expect(stats).toMatchObject({operationCount:0,selectionEvents:1});
    expect(stats.decisionChains.byPolicy).toMatchObject([{decisions:1,selected:1,submitted:0,executed:0,goalSuccess:null}]);
    const monitor=new PolicyUsageWindow(scope);
    for(const row of rows)monitor.observe(row);
    expect(monitor.status(now)).toMatchObject({operationCount:0,selectionEvents:1});
  }
  for(const diff of [{tool:'mc_do'},{requestId:'decision:other'},{executionId:'real'},{operations:['goto']},
      {dispatch:'returned' as const},{terminal:true},{intents:[{skill:'look'}]}]){
    expect(summarizePolicyUsage([{...prior,...diff}],window).operationCount).toBe(1);
    const monitor=new PolicyUsageWindow(scope);
    monitor.observe({...prior,...diff});
    expect(monitor.status(now).operationCount).toBe(1);
  }
});
