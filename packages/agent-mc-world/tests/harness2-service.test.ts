import {mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {afterEach,describe,expect,it} from 'vitest';
import {Harness2PracticeService,harness2CognitionBrief,parseHarness2ModelReply} from '../src/learning/harness2-service.ts';
import {physicsPractice,STEP_CODE} from './harness2-fixture.ts';
import {procedureHash,PROCEDURE_SCHEMA} from '../core/support/procedure.ts';
import {GameMemoryBook} from '../core/game-memory.ts';
import {createPracticeGameMemory} from '../src/learning/practice-memory.ts';
import {PracticeStagingError} from '../src/learning/practice-staging.ts';
import {createResourceMethodPractice,resourcePracticeCapability} from '../src/learning/resource-practice.ts';
const directories:string[]=[];
afterEach(()=>{for(const d of directories.splice(0))rmSync(d,{recursive:true,force:true});});
function rig(reflect=false) {
  const directory=mkdtempSync(join(tmpdir(),'mc-practice-service-'));directories.push(directory);
  const p=physicsPractice(join(directory,'methods'));
  const body={schema:PROCEDURE_SCHEMA,id:'walk-method',adapter:'minecraft-method/v1',description:'Walk on supported flat ground',
    conditions:['Flat isolated fixture only'],code:'return (await mc.state()).snapshot.position;',dependencies:{},parent:null,
    author:{kind:'agent' as const,role:'model-fixture'},createdAt:new Date().toISOString()};
  const base={...body,sourceHash:createHash('sha256').update(body.code).digest('hex')},source={...base,revision:procedureHash(base)};
  const script=join(directory,'worker.mjs');
  writeFileSync(script,`import{createInterface}from'node:readline';const rl=createInterface({input:process.stdin});let init,id=0;const pending=new Map();
const send=v=>process.stdout.write(JSON.stringify(v)+'\\n');const rpc=(op,v)=>new Promise(r=>{pending.set(++id,r);send({type:'rpc',id,op,...v});});
rl.on('line',async line=>{const v=JSON.parse(line);if(init){pending.get(v.id)?.(v.value);pending.delete(v.id);return;}init=v;
await rpc('trial',{runId:'lab/base1',candidate:v.job.baseline});const patch=await rpc('model',{label:'inv1.a1',mission:'game task',files:{'task.md':v.job.task}});
const candidate={...v.job.baseline,code:patch.files['skills/minecraft-method/scripts/run.js']};await rpc('trial',{runId:'lab/agg1',candidate});
if(${reflect})await rpc('model',{label:'experience.agg1',mission:'Reflect measured trials',files:{}});
send({type:'done',result:{upstreamRevision:v.revision,candidate,selectedRunId:'lab/agg1'}});rl.close();});`);
  let scope={realm:'live-fixture',account:'test-player',agent:'test-agent'},calls=0;
  let done!:()=>void;const settled=new Promise<void>(resolve=>{done=resolve;});
  const options={directory:join(directory,'jobs'),worker:{command:process.execPath,script,workspace:directory},practice:p.executor,fixtures:p.fixtures,
    capability:'isolated flat collision physics only',budget:{modelCalls:8,trials:6,wallMs:30000,trialMs:5000,contextBytes:300000},
    model:{id:'scripted-fixture',generate:async()=>{calls++;return {files:{'skills/minecraft-method/scripts/run.js':STEP_CODE}};}},
    source:()=>({instanceId:'live-test-body',scope}),readMethod:async()=>source,settled:async()=>done()};
  const args={op:'start',id:'experiment-one',methodId:source.id,revision:source.revision,task:'Reach the public fixture target'};
  return {directory,p,options,args,source,settled,changeScope:()=>scope={...scope,account:'another-player'},calls:()=>calls};
}
describe('explicit host method practice service',()=>{
  it('provides the same stage-specific RPC contract for independent host model integrations',()=>{
    const mission='Inspect the previous action.', files={'trajectory.json':'{"gained":0}'};
    const brief=(stage:string)=>harness2CognitionBrief({id:'request',stage,mission,files});
    expect(brief('inv1.a1')).toContain('"files":{"skills/minecraft-method/scripts/run.js"');
    expect(brief('agg1')).toContain('omit unchanged files');
    expect(brief('select.final')).toContain('"choice"');
    expect(brief('experience.agg1')).toContain('"experience"');
    expect(brief('inv1.a1')).toContain(JSON.stringify(files));
  });
  it('describes stack arrays and async block reads to the resource patcher',()=>{
    const capability=resourcePracticeCapability();
    expect(capability).toContain('inventory is Array<{name:string,count:number}>');
    expect(capability).toContain('entities is Array<{item?:{name:string,count:number}}>');
    expect(capability).toContain('await bot.blockAt');
    expect(capability).toContain('pickup.item and collect.block take the name string');
  });
  it('probes a corrected script on a drop and a held-out block through the named resource environment',async()=>{
    const r=rig();
    const acquisition=createResourceMethodPractice({directory:join(r.directory,'resources'),binding:{
      instanceId:'stock',realm:'stock',account:'isolated',agent:'isolated',isolated:true,
    }});
    const script=`const s=(await mc.state()).snapshot;
      if(s.entities.some(e=>e.visible && e.item?.name==='oak_log'))
        return mc.do([{skill:'pickup',item:'oak_log'}]);
      const block=await bot.blockAt({x:1,y:64,z:0});
      if(block?.name==='oak_log')return mc.do([{skill:'collect',block:block.name,count:1}]);`;
    let prepared=0;
    const {sourceHash:_previousHash,revision:_previousRevision,...original}=r.source;
    const code="return mc.do([{skill:'collect',radius:0.12,timeoutMs:5000}]);";
    const payload={...original,code,sourceHash:createHash('sha256').update(code).digest('hex')};
    const source={...payload,revision:procedureHash(payload)};
    const service=new Harness2PracticeService({...r.options,
      readMethod:async()=>source,
      environments:{'resource-acquisition':{capability:resourcePracticeCapability(),prepare:()=>{prepared++;return acquisition;}}},
      model:{id:'fixture-proposal',generate:async()=>({files:{'skills/minecraft-method/scripts/run.js':script}})}});
    try {
      expect(await service.call({op:'help'})).toMatchObject({environments:[{id:'resource-acquisition'}]});
      expect(prepared).toBe(0);
      await expect(service.call({...r.args,environment:'missing'})).rejects.toThrow('Unknown practice environment');
      await expect(service.call({...r.args,environment:'resource-acquisition',caseIds:['a','b']})).rejects.toThrow();
      const admission=await service.tool().handler({...r.args,revision:source.revision,environment:'resource-acquisition'},{} as any);
      expect(admission).toMatchObject({execution:{phase:'accepted',terminal:false,goalCompleted:false}});
      await r.settled;
      const expanded=await service.call({op:'result',id:r.args.id}) as any;
      expect(expanded.result).toMatchObject({train:{baseline:{achieved:false,measurements:{gained:0}},candidate:{achieved:true,measurements:{gained:1}}},
        holdout:[{caseId:'acquire-block',baseline:{achieved:false},candidate:{achieved:true,measurements:{gained:1}}}],
        gate:{eligible:true,adopted:false}});
      expect(expanded.applicability).toContain('Only local pickup');
      const journal=JSON.parse(readFileSync(join(r.options.directory,r.args.id,'journal.json'),'utf8'));
      const originalTrial=(Object.values(journal.rpc) as any[]).find(rpc=>rpc.group==='train'&&rpc.role==='baseline').value.trial;
      expect(originalTrial.feedback).toMatchObject({failedActions:1,failures:[{outcome:'rejected',why:expect.stringContaining('block')}]});
      expect(await service.call({op:'compare',ids:[r.args.id]})).toHaveProperty('frontier');
      expect(r.p.stats().resets).toBe(0);
    } finally {await service.close();}
  },20000);
  it('routes explicit recorded cases to their executor and keeps the selected capability with the durable result',async()=>{
    const r=rig(),chosen=physicsPractice(join(r.directory,'selected-methods'));
    const fixtures=chosen.fixtures.map(f=>({...f,id:'recorded-'+f.id,snapshotId:'recorded-'+f.snapshotId}));
    // The port owns reconstruction; the service must not fall back to its default executor.
    let selected=0;
    const service=new Harness2PracticeService({...r.options,cases:async()=>fixtures.map(f=>({id:f.id})),
      prepareCases:async(ids)=>{expect(ids).toEqual(['scene-one','scene-two']);return {fixtures,capability:'selected recorded geometry',practice:{...chosen.executor,binding:chosen.executor.binding,
        execute:async(request,signal)=>{selected++;const original=chosen.fixtures[fixtures.findIndex(f=>f.id===request.fixture.id)];
          const outcome=await chosen.executor.execute({...request,fixture:original},signal);
          return {...outcome,caseId:request.fixture.id,before:outcome.before?{...outcome.before,snapshotId:request.fixture.snapshotId}:undefined,
            after:outcome.after?{...outcome.after,snapshotId:request.fixture.snapshotId}:undefined};}}};}});
    expect(await service.call({op:'cases'})).toHaveLength(2);
    await service.call({...r.args,caseIds:['scene-one','scene-two']});await r.settled;
    const result=await service.call({op:'result',id:r.args.id}) as any;
    expect(result.status).toBe('completed');expect(result.applicability).toBe('selected recorded geometry');
    expect(selected).toBeGreaterThan(0);expect(r.p.stats().resets).toBe(0);await service.close();
  },20000);
  it('continues independent evaluation after an invalid optional reflection without retrying the model or inventing a lesson',async()=>{
    const r=rig(true);let requests=0;
    const service=new Harness2PracticeService({...r.options,model:{id:'reflection-format',generate:async(request:any)=>{
      requests++;if(request.stage.startsWith('experience.'))throw new SyntaxError('bad prose');return r.options.model.generate();}}});
    await service.call(r.args);await r.settled;
    const expanded=await service.call({op:'result',id:r.args.id}) as any;
    expect(expanded.status).toBe('completed');expect(expanded.result.gate.eligible).toBe(true);expect(expanded.result.experience).toBeNull();
    expect(requests).toBe(2);expect(expanded.result.trials).toBe(4);expect(expanded.result.optimizationUsage.inputTokens).toBeNull();
    expect((await service.call({op:'status'}) as any).jobs[0].failure).toMatchObject({stage:'experience.agg1',category:'invalid-model-json'});await service.close();
  },20000);
  it('compares a completed cohort and stages its exact source once across restart without another trial or model call',async()=>{
    const r=rig();let staged=0;
    const options={...r.options,stageCandidate:async(request:any)=>{staged++;expect(request.source.revision).toBe(r.source.revision);expect(request.candidate.code).toBe(STEP_CODE);
      return {staged:true,reference:{handle:'mem:fixture/candidate',revision:'f'.repeat(64)},adopted:false};}};
    const service=new Harness2PracticeService(options);await service.call(r.args);await r.settled;
    const comparison=await service.call({op:'compare',ids:[r.args.id]}) as any;
    expect(comparison.adopted).toBe(false);expect(comparison.frontier).toContain(r.args.id);
    const stats=r.p.stats(),first=await service.call({op:'stage',id:r.args.id});await service.close();
    const restored=new Harness2PracticeService(options);expect(await restored.call({op:'stage',id:r.args.id})).toEqual(first);
    expect(staged).toBe(1);expect(r.calls()).toBe(1);expect(r.p.stats()).toEqual(stats);expect(restored.context().jobs[0]?.staged).toBe(true);await restored.close();
  },20000);
  it('distinguishes a known pre-write staging rejection from an unknown acknowledgement',async()=>{
    const r=rig();let attempts=0;
    const service=new Harness2PracticeService({...r.options,stageCandidate:async()=>{attempts++;throw new PracticeStagingError('Parent changed',false);}});
    await service.call(r.args);await r.settled;
    await expect(service.call({op:'stage',id:r.args.id})).rejects.toThrow('Parent changed');
    await expect(service.call({op:'stage',id:r.args.id})).rejects.toThrow('Parent changed');expect(attempts).toBe(2);await service.close();
    const restored=new Harness2PracticeService({...r.options,stageCandidate:async()=>{throw Error('acknowledgement lost');}});
    await expect(restored.call({op:'stage',id:r.args.id})).rejects.toThrow('acknowledgement lost');
    await expect(restored.call({op:'stage',id:r.args.id})).rejects.toThrow('result is unknown');await restored.close();
  },20000);
  it('recalls an attributed cue index for paraphrased tasks with the original confidence boundary and evidence',async()=>{
    const r=rig(),book=new GameMemoryBook(join(r.directory,'memory')),scope={realm:'lab',account:'fixture',agent:'fixture'};
    const memory=createPracticeGameMemory({call:async args=>book.execute(args,{scope,dimension:null})});
    const signal=new AbortController().signal;
    await memory.remember({jobHash:'a'.repeat(64),jobId:'walk-comparison',upstreamRevision:'fixture',evidenceRefs:['trial:original'],selectedReference:null,
      gate:{eligible:false,reason:'not-improved',adopted:false},experience:{cue:'Supported flat walk',lesson:'The candidate did not improve the measured target outcome.',evidence:'trial:original',confidence:'Only two flat fixtures; no water or combat.'}},signal);
    const recalled=await memory.recall('TraverseUnknownPlatformVariant987',signal);
    expect(recalled).toHaveLength(1);expect(recalled[0].evidenceRefs).toEqual(['trial:original']);
    expect(recalled[0].lesson).toContain('cue index, relevance unverified');expect(recalled[0].lesson).toContain('no water or combat');
    expect(recalled[0].lesson).toContain('eligible=false');
  });
  it('returns acceptance, measures real physics, exposes complete candidate on demand, and restart never replays effects',async()=>{
    const r=rig(),service=new Harness2PracticeService(r.options);
    const admission=await service.tool().handler(r.args,{} as any);
    expect(typeof admission!=='string'&&admission.execution).toMatchObject({id:'harness2:experiment-one',terminal:false,goalCompleted:false,evidence:{isolated:true}});
    expect(JSON.parse(typeof admission==='string'?admission:admission.text)).toMatchObject({accepted:true,terminal:false,adopted:false});
    await expect(service.call(r.args)).rejects.toThrow(/already pending|already exists/);
    await r.settled;
    const snapshot=await service.call({op:'status'}) as any;
    expect(snapshot.jobs[0]).toMatchObject({status:'completed',trials:4,result:{eligible:true,adopted:false}});
    expect(JSON.stringify(snapshot)).not.toContain(STEP_CODE);
    const expanded=await service.call({op:'result',id:r.args.id}) as any;
    expect(expanded.result.selected.code).toBe(STEP_CODE);expect(expanded.source.revision).toBe(r.source.revision);
    expect(r.p.stats().heldKeys).toBe(0);expect(r.p.library.list()).toMatchObject({methods:[{selected:null}]});
    const stats=r.p.stats();await service.close();
    const restored=new Harness2PracticeService(r.options);
    expect((await restored.call({op:'status'}) as any).jobs).toEqual(snapshot.jobs);
    await expect(restored.call(r.args)).rejects.toThrow('already exists');expect(r.p.stats()).toEqual(stats);expect(r.calls()).toBe(1);
    r.changeScope();await expect(restored.call({op:'result',id:r.args.id})).rejects.toThrow('scope');
    expect((await restored.call({op:'status'}) as any).jobs).toEqual([]);await restored.close();
  },20000);
  it('rejects mismatched source, unsupported parameters and shutdown during method resolution before accepting a job',async()=>{
    const r=rig(),service=new Harness2PracticeService(r.options);
    await expect(service.call({...r.args,unexpected:true})).rejects.toThrow('Invalid practice parameters');
    await expect(service.call({...r.args,revision:'0'.repeat(64)})).rejects.toThrow('identity mismatch');
    let release!:(v:typeof r.source)=>void;
    const delayed=new Harness2PracticeService({...r.options,directory:join(r.directory,'delayed'),readMethod:()=>new Promise(r=>release=r)});
    const operation=delayed.call(r.args);await delayed.close();release(r.source);
    await expect(operation).rejects.toThrow('stopped');expect(r.calls()).toBe(0);expect(r.p.stats().resets).toBe(0);await service.close();
  });
  it('aborts the original model operation and preserves its failed journal without a fresh execution id retry',async()=>{
    const r=rig();let entered!:()=>void;const ready=new Promise<void>(resolve=>entered=resolve);
    const service=new Harness2PracticeService({...r.options,model:{id:'cancel-fixture',generate:async(_request,signal)=>{
      entered();return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}));}}});
    await service.call(r.args);await ready;
    expect(await service.call({op:'cancel',id:r.args.id})).toMatchObject({cancelRequested:true,settled:false});await r.settled;await service.close();
    const journal=JSON.parse(readFileSync(join(r.options.directory,r.args.id,'journal.json'),'utf8'));
    expect(journal.status).toBe('failed');expect(journal.modelCalls).toBe(1);expect(r.p.stats().heldKeys).toBe(0);
    await expect(service.call(r.args)).rejects.toThrow('stopped');
  },15000);
  it('parses complete JSON artifacts and rejects truncation, provider prose and unknown contract fields',()=>{
    expect(parseHarness2ModelReply('```json\n{"choice":"A"}\n```')).toEqual({choice:'A'});
    for(const text of ['{"files":','candidate A','[]','{"shell":"rm"}'])expect(()=>parseHarness2ModelReply(text)).toThrow();
  });
  it('retains the failed model stage and safe error category without storing the provider response',async()=>{
    const r=rig(),service=new Harness2PracticeService({...r.options,model:{id:'invalid-json',generate:async()=>{throw new SyntaxError('private response body');}}});
    await service.call(r.args);await r.settled;await service.close();
    const raw=readFileSync(join(r.options.directory,r.args.id,'journal.json'),'utf8'),journal=JSON.parse(raw);
    expect(journal.failure).toEqual({kind:'model',stage:'inv1.a1',category:'invalid-model-json'});
    const restored=new Harness2PracticeService(r.options);
    expect(await restored.call({op:'result',id:r.args.id})).toMatchObject({failure:journal.failure});await restored.close();
    expect(raw).not.toContain('private response body');expect(journal.modelCalls).toBe(1);
  },15000);
});
