import {existsSync,mkdtempSync,rmSync,readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,posix} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {afterEach,it,expect,vi} from 'vitest';
import {open,rename} from 'node:fs/promises';
import {ExperienceEvidenceError,OperationExperienceBook,operationScopeKey,operationObservation,operationInventory} from '../core/operation-experience.ts';
import {GameMemoryBook,MemoryInputError} from '../core/game-memory.ts';
import {GameMemoryService} from '../core/game-memory-service.ts';
import {ClientOperationLearning} from '../src/client/operation-learning.ts';
import {MinecraftAgentClient,MINECRAFT_CLIENT_DEFAULTS,nullLogger} from '../src/client/index.ts';
import type {WorldHost,ToolDef} from '../src/contracts/host.ts';

const dirs:string[]=[];
const dir=()=>{const d=mkdtempSync(join(tmpdir(),'mc-experience-'));dirs.push(d);return d;};
afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
const scope={realm:'weak:example.test:25565|',account:'offline:Test',agent:'Test'},ctx={scope,dimension:'overworld'};
const sample=(x=0)=>({at:new Date().toISOString(),dimension:'overworld',position:{x,y:64,z:0},health:20,food:18,inventory:{ender_pearl:2}});
const accepted={kind:'task' as const,id:'epoch:1',phase:'accepted' as const,terminal:false,goalCompleted:false as const};
const completed={...accepted,phase:'completed' as const,terminal:true};

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open), rename: vi.fn(actual.rename) };
});

it('projects bounded failures into normal SDK replies without blocking or replaying the body',async()=>{
  const data=dir();let calls=0;
  const tool:ToolDef={name:'mc_do',tags:['act'],description:'',parameters:{},handler:async()=>{
    calls++;return {text:'blocked by observed obstacle',execution:{...completed,id:`task:${calls}`,phase:'blocked'}};}};
  const world={id:'minecraft',tools:()=>[tool],envPromptVars:()=>({}),start:async()=>{},stop:async()=>{},
    requestFacts:()=>({text:'',snapshotTypes:[],experience:{scope,observation:sample()}})};
  const client=new MinecraftAgentClient({dataDir:data,log:nullLogger(),cfg:{...structuredClone(MINECRAFT_CLIENT_DEFAULTS),host:'example.test',username:'Test'}},world);
  await client.connect();
  try{
    const args={steps:[{skill:'goto',at:[3,64,0]}]};
    const first=await client.call('mc_do',args,'failure-1');
    const memory=new GameMemoryBook(join(data,'minecraft-memory'));
    const entry=memory.execute({action:'remember',kind:'lesson',dimension:'minecraft:overworld',summary:'retry on new path',
      content:'check ground',source:{kind:'agent_note'}},ctx).entry as {id:string};
    const lessonRef=`mc-memory:${entry.id}:1`;
    const second=await client.call('mc_do',{...args,lessonRef},'failure-2');
    expect(second.meta?.experience).toMatchObject({lessonAttribution:'recorded'});
    expect(first.text).not.toContain('Comparable operation');
    expect(second.text).toContain('Comparable operation evidence');
    const recorded=second.meta!.experience as any;
    expect(recorded.counterexamples).toHaveLength(1);
    expect(recorded.counterexamples[0]).toMatchObject({id:(first.meta!.experience as any).id,execution:{phase:'blocked'},observedDelta:{distance:0},historical:true,goalVerified:false});
    expect(JSON.stringify(recorded).length).toBeLessThan(2400);
    expect(second.execution).toMatchObject({id:'task:2',phase:'blocked'});
    expect(await client.call('mc_do',{...args,lessonRef},'failure-2')).toEqual(second);
    expect(calls).toBe(2);
  }finally{await client.disconnect();}
});

it('does not recall unrelated scenes, cancelled work, pending work or duplicate physical executions',()=>{
  const book=new OperationExperienceBook(dir()),args={steps:[{skill:'goto',at:[3,64,0]}]};
  const add=(id:string,overrides:Record<string,any>={},phase:any='blocked',physical=id)=>{
    const row=book.begin(scope,'run',id,'mc_do',args,{...sample(),...overrides});
    book.finish(scope,row.id,{text:'',execution:{...completed,id:physical,phase,terminal:phase!=='accepted'}},sample(),1);return row;
  };
  const failed=add('failed');add('alias',{},'blocked','failed');
  add('cancelled',{},'cancelled');add('pending',{},'accepted');
  add('other-world',{dimension:'the_nether'});add('other-position',{position:{x:100,y:64,z:0}});
  add('supplied',{inventory:{ender_pearl:10}});add('unknown',{inventory:null});
  const current=book.begin(scope,'run','next','mc_do',args,sample());
  const found=book.counterexamples(scope,current);
  expect(found).toHaveLength(1);expect(found[0]!.execution.id).toBe(failed.execution?.id??'failed');
  expect(book.counterexamples({...scope,account:'other'},current)).toEqual([]);
  const changed=book.begin(scope,'run','changed','mc_do',{steps:[{skill:'goto',at:[9,64,0]}]},sample());
  expect(book.counterexamples(scope,changed)).toEqual([]);
  expect(book.counterexamples(scope,{...current,at:new Date(Date.now()+25*3600_000).toISOString()})).toEqual([]);
  add('recovered',{},'completed');
  expect(book.counterexamples(scope,{...current,at:new Date().toISOString()})).toEqual([]);
});

it('caps evidence reads and output and never manufactures missing effect observations',()=>{
  const book=new OperationExperienceBook(dir()),args={skill:'goto',at:[3,64,0]};
  for(let i=0;i<70;i++){
    const r=book.begin(scope,'run',`r${i}`,'mc_do',args,sample());
    book.finish(scope,r.id,{text:'',execution:{...completed,id:`t${i}`,phase:'blocked'}},null,1);
  }
  const row=book.begin(scope,'run','now','mc_do',args,sample());
  const spy=vi.spyOn(book,'get'),found=book.counterexamples(scope,row);
  expect(found).toHaveLength(3);expect(spy).not.toHaveBeenCalled();
  expect(found[0]!.observedDelta).toEqual({distance:null,health:null,food:null});
  spy.mockClear();book.counterexamples(scope,{...row,actionHash:'different'});
  expect(spy).not.toHaveBeenCalled();
});

it('honors observed top-level experience pagination and rejects conflicting or silently ignored arguments',async()=>{
  const directory=dir(),book=new OperationExperienceBook(directory),memory=new GameMemoryBook(directory);
  for(let i=0;i<12;i++)book.begin(scope,'run',`req-${i}`,'mc_do',{skill:'inspect'},sample());
  const reads=vi.spyOn(book,'get');
  const page=await book.query({action:'experience',operation:'list',limit:2,offset:3},ctx,memory);
  expect(page).toMatchObject({total:12,nextOffset:5,detail:'summary'});
  expect(page.entries).toHaveLength(2);
  expect((page.entries as {requestId:string}[]).map(x=>x.requestId)).toEqual(['req-8','req-7']);
  expect(reads).toHaveBeenCalledTimes(2);
  await expect(book.query({operation:'list',limit:2,input:{limit:3}},ctx,memory)).rejects.toThrow('Conflicting');
  await expect(book.query({operation:'list',input:{limt:2}},ctx,memory)).rejects.toThrow('Unknown');
  await expect(book.query({operation:'list',query:'ignored search'},ctx,memory)).rejects.toThrow('exact contract');
});

it('lists bounded evidence pages without erasing full observations, failed terminals or method provenance',async()=>{
  const directory=dir(),book=new OperationExperienceBook(directory),memory=new GameMemoryBook(directory);
  const inventory=Object.fromEntries(Array.from({length:128},(_,i)=>[`inventory_item_${i}`,i]));
  for(let i=0;i<20;i++){
    const row=book.begin(scope,'run',`req-${i}`,'mc_do',{skill:'attack',targetId:i},{...sample(),inventory},
      {controller:'system1',method:{id:'fixture-method',revision:'v1'}});
    book.finish(scope,row.id,{text:'accepted',execution:accepted},sample(),20);
    book.terminal(scope,row.id,{...completed,phase:'failed'},null);
  }
  const ids:string[]=[];let offset:number|null=0,firstId='';
  while(offset!==null){
    const page=await book.query({operation:'list',input:{limit:20,offset}},ctx,memory);
    expect(JSON.stringify(page).length).toBeLessThan(8000);
    const entries=page.entries as Record<string,any>[];
    expect(entries.length).toBeGreaterThan(0);
    for(const entry of entries){
      expect(entry).toMatchObject({execution:{phase:'failed',terminal:true},method:{id:'fixture-method',revision:'v1'},observations:{before:true,after:false},goalVerified:false});
      expect(entry).not.toHaveProperty('before');ids.push(entry.id);firstId||=entry.id;
    }
    offset=page.nextOffset as number|null;
  }
  expect(ids).toHaveLength(20);expect(new Set(ids).size).toBe(20);
  const expanded=await book.query({operation:'get',input:{id:firstId}},ctx,memory);
  expect(expanded).toMatchObject({entry:{before:{inventory},execution:{phase:'failed'},goalVerified:false}});
  const explicit=await book.query({operation:'list',input:{limit:1,detail:'full'}},ctx,memory);
  expect((explicit.entries as any[])[0]).toEqual(expanded.entry);
  expect(book.list(scope,{limit:1}).entries[0]).toEqual(expanded.entry);
});

it('retains step change evidence across restart without copying result prose or promoting a goal',()=>{
  const directory=dir(),book=new OperationExperienceBook(directory);
  const row=book.begin(scope,'run','effect-readback','mc_do',{steps:[{skill:'use',at:[1,63,1]}]},sample());
  book.finish(scope,row.id,{text:'Accepted.',execution:accepted},sample(),2);
  book.terminal(scope,row.id,{...completed,evidence:{steps:[{step:1,outcome:'ok',why:'PRIVATE_RESULT_PROSE',observedEffect:{
    schema:'agent-mc-observed-effect/v1',skill:'use',status:'unchanged',at:[1,63,1],coverage:'client-visible-only',goalVerified:false,
    changed:{target:false,inventory:false,position:false,window:false},prompt:'PRIVATE_PROMPT'}}]}},sample());
  const restored=new OperationExperienceBook(directory).get(scope,row.id);
  expect(restored.execution?.phase).toBe('completed');expect(restored.stepEffects?.[0].status).toBe('unchanged');
  expect(restored.goalVerified).toBe(false);expect(JSON.stringify(restored)).not.toContain('PRIVATE_');
});

it('records flight/blink/food choices and selected parameters without prompts, chat, code or credentials',()=>{
  const directory=dir(),book=new OperationExperienceBook(directory);
  const row=book.begin(scope,'run','req','mc_do',{steps:[{skill:'control',mode:'flight',durationMs:500,keys:['forward'],password:'secret'},
    {skill:'cast',spell:'blink',at:[1,64,2]},{skill:'eat',item:'cooked_beef'},{skill:'chat',text:'private words'}],code:'private code'},sample(),{controller:'system1',decisionId:'d1',memoryRefs:['mc-memory:1:1']});
  expect(row.operations).toEqual(['control','cast','blink','eat','chat']);
  expect(row.parameters[0]).toEqual({skill:'control',mode:'flight',durationMs:500,keys:['forward']});
  const text=readFileSync(join(directory,'operations',operationScopeKey(scope),row.id+'.json'),'utf8');
  for(const secret of ['secret','private words','private code','password'])expect(text).not.toContain(secret);
  expect(row.before?.health).toBe(20);expect(row.goalVerified).toBe(false);
});
it('deduplicates across restart with stable serialization and isolates realm/account/agent',()=>{
  const directory=dir(),a=new OperationExperienceBook(directory);
  const first=a.begin(scope,'run','same','mc_do',{skill:'flight',land:true},null);
  const b=new OperationExperienceBook(directory);
  expect(b.begin(scope,'run','same','mc_do',{land:true,skill:'flight'},null).id).toBe(first.id);
  expect(()=>b.begin(scope,'run','same','mc_do',{skill:'eat'},null)).toThrow('conflict');
  for(const changed of [{...scope,realm:'other'},{...scope,account:'other'},{...scope,agent:'other'}])expect(()=>b.get(changed,first.id)).toThrow('scope');
  expect(b.list(scope).total).toBe(1);
});
it('keeps missing/stale observations and unknown dispatches unknown; command completion is not goal success',async()=>{
  const directory=dir(),book=new OperationExperienceBook(directory),memory=new GameMemoryBook(directory);
  const row=book.begin(scope,'run','r','mc_do',{skill:'flight'},null);
  book.finish(scope,row.id,{text:'accepted',execution:accepted},sample(),4);
  expect(book.get(scope,row.id).execution?.terminal).toBe(false);
  const request={action:'experience',operation:'reflect',requestId:'review',input:{ids:[row.id],summary:'flight',lesson:'test',conditions:'known clearance',counterexample:'unknown permission',verdict:'helpful'}};
  await expect(book.query(request,ctx,memory)).rejects.toThrow('completed operation');
  book.terminal(scope,row.id,completed,null);
  await expect(book.query(request,ctx,memory)).rejects.toThrow('measured');
  expect(operationObservation({...sample(),at:new Date(Date.now()-10000).toISOString()})).toBeNull();
  const unknown=book.begin(scope,'run','u','mc_do',{},sample());book.finish(scope,unknown.id,null,null,10);
  expect(book.get(scope,unknown.id).dispatch).toBe('unknown');
  expect(await book.query({operation:'stats'},ctx,memory)).toMatchObject({sampleSize:2,goalSuccessRate:null,modelAccuracy:null});
});
it('reflects evidence into searchable memory once, recovers interrupted receipts and recalls bounded history without a network',async()=>{
  const data=dir(),directory=join(data,'minecraft-memory'),book=new OperationExperienceBook(directory),memory=new GameMemoryBook(directory),network=vi.fn();
  const service=new GameMemoryService(memory,directory,network);
  const row=book.begin(scope,'run','r','mc_do',{skill:'flight'},sample());book.finish(scope,row.id,{text:'accepted',execution:accepted},sample(),1);book.terminal(scope,row.id,completed,sample(3));
  const req={action:'experience',operation:'reflect',requestId:'flight-trial-1',input:{ids:[row.id],summary:'flight landing reserve',lesson:'Keep a landing allowance after the tested flight.',conditions:'Permission and path independently verified',counterexample:'No permission or unloaded landing area',verdict:'helpful'}};
  const saved=await service.execute(req,ctx);expect(saved).toMatchObject({saved:true,masteryVerified:false});
  const review=join(directory,'operations',operationScopeKey(scope),`review-${saved.reviewId}.json`),pending=JSON.parse(readFileSync(review,'utf8'));delete pending.receipt;writeFileSync(review,JSON.stringify(pending));
  expect(await service.execute(req,ctx)).toMatchObject({note:saved.note});
  expect(await service.execute(req,ctx)).toMatchObject({duplicate:true});
  await expect(service.execute({...req,input:{...req.input,lesson:'changed'}},ctx)).rejects.toThrow('conflict');
  expect(memory.execute({action:'search',query:'flight',kind:'lesson'},ctx).total).toBe(1);
  const collector=new ClientOperationLearning(data,'new-run',()=>({text:'',snapshotTypes:[],experience:{scope,observation:sample()}}),()=>scope);
  expect(collector.recall('flight')[0]).toMatchObject({trust:'historical-agent-interpretation',currentWorldVerified:false});
  expect(()=>collector.validateMemoryRefs([collector.recall('flight')[0].reference])).not.toThrow();
  expect(()=>collector.validateMemoryRefs(['mc-memory:aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa:1'])).toThrow();
  expect(network).not.toHaveBeenCalled();
});
it('documents the real reflection wrapper and rejects observed array conditions without writing or rewriting memory',async()=>{
  const directory=dir(),book=new OperationExperienceBook(directory),memory=new GameMemoryBook(directory);
  const row=book.begin(scope,'run','inspect','mc_do',{skill:'inspect'},sample());
  const help=await book.query({action:'experience',operation:'help'},ctx,memory);
  const contract=help.reflection as {text:string;fields:Record<string,unknown>;example:Record<string,any>};
  expect(contract.fields).toMatchObject({requestId:{location:'top-level',type:'string',maxLength:128},summary:{location:'input',type:'string',maxLength:180},
    lesson:{maxLength:1800},conditions:{location:'input',type:'string',maxLength:600},counterexample:{maxLength:600},ids:{minItems:1,maxItems:8,uniqueItems:true}});
  expect(contract.text).toContain('single-line');expect(contract.text).toContain('UTF-16');
  expect(contract.example).toMatchObject({action:'experience',operation:'reflect',requestId:'review-1',input:{verdict:'unclear'}});
  // The live error shape: the caller sent two conditions as an array after reading help.
  const conditions=['主背包占用36/36且需要捡掉落物','organize的rules里keep等于该物品现有数量'];
  const request={...contract.example,requestId:'array-conditions',input:{...contract.example.input,ids:[row.id],conditions}};
  const original=JSON.stringify(request);
  const snapshot=()=>readdirSync(directory,{recursive:true}).filter(file=>String(file).endsWith('.json')).sort().map(file=>[file,readFileSync(join(directory,String(file)),'utf8')]);
  const before=snapshot();
  for(let attempt=0;attempt<2;attempt++)await expect(book.query(request,ctx,memory)).rejects.toThrow(/Invalid conditions: expected a non-empty single-line string, at most 600.*received array/);
  expect(JSON.stringify(request)).toBe(original);expect(snapshot()).toEqual(before);
  expect(memory.execute({action:'search',kind:'lesson'},ctx).total).toBe(0);
  // Only an explicit caller correction follows the original evidence-linked save path.
  const corrected={...request,input:{...request.input,conditions:conditions.join('；')}};
  const receipt=await book.query(corrected,ctx,memory);
  expect(receipt).toMatchObject({saved:true,masteryVerified:false,goalVerified:false,verdict:'unclear'});
  expect(await book.query(corrected,ctx,memory)).toMatchObject({duplicate:true,note:receipt.note});
  expect(memory.execute({action:'search',kind:'lesson'},ctx).total).toBe(1);
  expect((memory.execute({action:'get',id:(receipt.note as {id:string}).id},ctx).entry as {content:string}).content).toContain(conditions.join('；'));
});
it.each([
  ['requestId',129,128],['summary',181,180],['lesson',1801,1800],['conditions',601,600],['counterexample',601,600],
] as const)('reports the %s limit without echoing private text and saves nothing on failure',async(field,length,limit)=>{
  const directory=dir(),book=new OperationExperienceBook(directory),memory=new GameMemoryBook(directory);
  const row=book.begin(scope,'run','inspect','mc_do',{skill:'inspect'},sample());
  const request:{requestId:string;operation:string;input:Record<string,unknown>}={requestId:'review',operation:'reflect',input:{ids:[row.id],summary:'summary',lesson:'lesson',conditions:'conditions',counterexample:'counterexample',verdict:'unclear'}};
  const privateText='PRIVATE_TEXT'.padEnd(length,'x');
  if(field==='requestId')request.requestId=privateText;else request.input[field]=privateText;
  const before=readdirSync(directory,{recursive:true}).sort();
  await expect(book.query(request,ctx,memory)).rejects.toThrow(new RegExp(`at most ${limit}.*received string \\(length ${length}\\)`));
  await book.query(request,ctx,memory).catch(error=>expect(String(error)).not.toContain('PRIVATE_TEXT'));
  expect(readdirSync(directory,{recursive:true}).sort()).toEqual(before);
  expect(memory.execute({action:'search',kind:'lesson'},ctx).total).toBe(0);
});
it.each([['line\nbreak','string'],['line\tbreak','string'],['   ','string'],[null,'null'],[{},'object']] as const)('preserves the single-line reflection contract for %j',async(value,type)=>{
  const directory=dir(),book=new OperationExperienceBook(directory),memory=new GameMemoryBook(directory);
  const row=book.begin(scope,'run','inspect','mc_do',{skill:'inspect'},sample());
  await expect(book.query({requestId:'review',operation:'reflect',input:{ids:[row.id],summary:'summary',lesson:'lesson',conditions:value,counterexample:'counterexample',verdict:'unclear'}},ctx,memory))
    .rejects.toThrow(new RegExp(`Invalid conditions:.*received ${type}`));
  expect(memory.execute({action:'search',kind:'lesson'},ctx).total).toBe(0);
});
it('records rejected decisions without treating their probability as execution accuracy',async()=>{
  const directory=dir(),book=new OperationExperienceBook(directory);
  const row=book.decision(scope,'run',{id:'d',category:'skill',selected:'blink',status:'stale',candidates:[{id:'blink',ready:true,probability:.95}],elapsedMs:2100},sample());
  expect(row).toMatchObject({kind:'decision',before:null,execution:null,goalVerified:false});
  expect(row.after).not.toBeNull();
  expect(book.decision(scope,'run',row.decision!,sample(9))).toEqual(row);
  await expect(book.query({operation:'reflect',requestId:'bad',input:{ids:[row.id],verdict:'helpful'}},ctx,new GameMemoryBook(directory))).rejects.toThrow('completed');
});
it('joins a fast terminal before RPC return and a later terminal after admission through the public SDK',async()=>{
  const data=dir();let host!:WorldHost,x=0,early=true;const tool:ToolDef={name:'mc_do',tags:['act'],description:'',parameters:{},handler:async()=>{
    if(early){x=3;await host.pushEvent({type:'minecraft.task',source:'minecraft',ts:new Date().toISOString(),text:'terminal',execution:completed});}
    return {text:'admitted',execution:accepted};}};
  const world={id:'minecraft',tools:()=>[tool],envPromptVars:()=>({}),start:async(h:WorldHost)=>{host=h;},stop:async()=>{},
    requestFacts:()=>({text:'',snapshotTypes:[],experience:{scope,observation:sample(x)}})};
  const runtime=new MinecraftAgentClient({dataDir:data,log:nullLogger(),cfg:{...structuredClone(MINECRAFT_CLIENT_DEFAULTS),host:'example.test',username:'Test'}},world);
  await runtime.connect();
  try{
    const outcome=await runtime.call('mc_do',{steps:[{skill:'flight',at:[3,64,0]}]},{requestId:'r',attribution:{controller:'system1',decisionId:'d'}});
    const id=(outcome.meta?.experience as {id:string}).id,book=new OperationExperienceBook(join(data,'minecraft-memory'));
    expect(book.get(scope,id)).toMatchObject({execution:{phase:'completed'},after:{position:{x:3}}});
    expect(await runtime.call('mc_do',{steps:[{skill:'flight',at:[3,64,0]}]},{requestId:'r',attribution:{controller:'system1',decisionId:'d'}})).toEqual(outcome);
    early=false;accepted.id='epoch:2';const next=await runtime.call('mc_do',{steps:[{skill:'eat'}]},'r2');
    x=4;await host.pushEvent({type:'minecraft.task',source:'minecraft',ts:new Date().toISOString(),text:'done',execution:{...completed,id:'epoch:2'}});
    expect(book.get(scope,(next.meta?.experience as {id:string}).id)).toMatchObject({execution:{phase:'completed'},after:{position:{x:4}}});
    expect(runtime.learning.status().recordingFailures).toBe(0);
  }finally{await runtime.disconnect();accepted.id='epoch:1';}
});
it('never changes a real tool outcome when experience persistence fails',async()=>{
  const data=dir();writeFileSync(join(data,'minecraft-memory'),'path conflict');
  const collect=new ClientOperationLearning(data,'run',()=>null,()=>scope);
  expect(collect.begin({name:'mc_do',tags:['act'],description:'',parameters:{},handler:async()=>''},{},'r')).toBeNull();
  expect(collect.status().recordingFailures).toBe(1);
});
it('does not attach another realm sample to a pending action',()=>{
  const data=dir();let current=scope;
  const c=new ClientOperationLearning(data,'run',()=>({text:'',snapshotTypes:[],experience:{scope:current,observation:sample()}}),()=>scope);
  const pending=c.begin({name:'mc_do',tags:['act'],description:'',parameters:{},handler:async()=>''},{skill:'flight'},'r')!;
  c.finish(pending,{text:'accepted',execution:accepted});current={...scope,realm:'new-world'};c.execution(completed);
  expect(new OperationExperienceBook(join(data,'minecraft-memory')).get(scope,pending.id).after).toBeNull();
});
it.each(['realm','account','agent'] as const)('keeps early terminal samples bound to their sampled %s',field=>{
  for(const ordering of ['same','changed','changed-back','changed-after'] as const){
    const data=dir();let current=scope;
    const other={...scope,[field]:'other'};
    const c=new ClientOperationLearning(data,'run',()=>({text:'',snapshotTypes:[],experience:{scope:current,observation:sample(7)}}),()=>scope);
    const pending=c.begin({name:'mc_do',tags:['act'],description:'',parameters:{},handler:async()=>''},{skill:'flight'},'r')!;
    if(ordering==='changed'||ordering==='changed-back')current=other;
    c.execution(completed);
    if(ordering==='changed-back')current=scope;
    if(ordering==='changed-after')current=other;
    c.finish(pending,{text:'accepted',execution:accepted});
    const row=new OperationExperienceBook(join(data,'minecraft-memory')).get(scope,pending.id);
    expect(row.execution).toMatchObject({kind:completed.kind,id:completed.id,phase:'completed',terminal:true});
    if(ordering==='changed'||ordering==='changed-back')expect(row.after).toBeNull();
    else expect(row.after?.position?.x).toBe(7);
    expect(c.status().recordingFailures).toBe(0);
  }
});
it('summarizes archived metadata in an explicit scope and never invents an accuracy',()=>{
  const directory=dir(),book=new OperationExperienceBook(directory),row=book.begin(scope,'run','r','mc_do',{skill:'flight'},sample());
  book.finish(scope,row.id,{text:'done',execution:completed},sample(3),2);
  const script=fileURLToPath(new URL('../skills/minecraft-learning/scripts/summarize-experiences.mjs',import.meta.url));
  const result=JSON.parse(execFileSync(process.execPath,[script,join(directory,'operations',operationScopeKey(scope))],{encoding:'utf8'}));
  expect(result).toMatchObject({sampleSize:1,operations:{flight:1},measuredPairs:1,modelAccuracy:null,goalSuccessRate:null,causalImprovementVerified:false});
  expect(()=>execFileSync(process.execPath,[script,directory],{stdio:'pipe'})).toThrow();
});
it('packages portable skills with hashes, validates paths and refuses overwriting reviewed artifacts',()=>{
  const directory=dir(),script=fileURLToPath(new URL('../scripts/package-skills.mjs',import.meta.url));
  const bundle=JSON.parse(execFileSync(process.execPath,[script,directory],{encoding:'utf8'}));
  const listing=execFileSync('tar',['-tzf',bundle.archive],{encoding:'utf8'});
  expect(listing).toContain('minecraft-agent/SKILL.md');expect(listing).toContain('minecraft-learning/SKILL.md');
  expect(listing).not.toMatch(/(?:runtime|data|\.env|node_modules)\//);
  const manifest=JSON.parse(execFileSync('tar',['-xOf',bundle.archive,'skill-bundle-manifest.json'],{encoding:'utf8'}));
  expect(manifest).toMatchObject({gameTarget:'Java 1.21.1',runtimeInstalled:false,marketplacePublished:false});
  expect(manifest.files.every((f:any)=>/^[a-f0-9]{64}$/.test(f.sha256))).toBe(true);
  const paths=new Set(manifest.files.map((file:any)=>file.file));
  for(const file of manifest.files.filter((file:any)=>file.file.endsWith('.md'))){
    const markdown=execFileSync('tar',['-xOf',bundle.archive,file.file],{encoding:'utf8'});
    for(const match of markdown.matchAll(/\]\(([^\s)]+)\)/g)){
      const link=match[1].split('#')[0];if(!link||/^[a-z][a-z0-9+.-]*:/i.test(link))continue;
      const target=posix.normalize(posix.join(posix.dirname(file.file),link));
      expect(target.startsWith(file.file.split('/')[0]+'/'),`${file.file}: local Skill link escapes its folder: ${link}`).toBe(true);
      expect(paths.has(target),`${file.file}: missing packaged reference ${link}`).toBe(true);
    }
  }
  expect(()=>execFileSync(process.execPath,[script,directory],{stdio:'pipe'})).toThrow();
});

it('aggregates duplicate physical stacks into truthful forward-only operation evidence',()=>{
  const stacks=Object.freeze([Object.freeze({name:'minecraft:cobblestone',count:64}),Object.freeze({name:'minecraft:cobblestone',count:10}),Object.freeze({name:'mod:cobblestone',count:3})]);
  const original=JSON.stringify(stacks),directory=dir(),book=new OperationExperienceBook(directory);
  const row=book.begin(scope,'run','stack-removal','mc_do',{skill:'craft'},{...sample(),inventory:operationInventory(stacks,true)});
  book.finish(scope,row.id,{text:'completed',execution:completed},{...sample(),inventory:operationInventory([stacks[0],stacks[2]],true)},1);
  const stored=book.get(scope,row.id);
  expect(stored.before?.inventory).toEqual({'minecraft:cobblestone':74,'mod:cobblestone':3});
  expect(stored.after?.inventory?.['minecraft:cobblestone']).toBe(64);
  expect(stored.after!.inventory!['minecraft:cobblestone']-stored.before!.inventory!['minecraft:cobblestone']).toBe(-10);
  expect(operationInventory([...stacks].reverse(),true)).toEqual(stored.before?.inventory);
  expect(JSON.stringify(stacks)).toBe(original);
  // Old persisted evidence remains exactly as recorded, including former producer errors.
  const historical=book.begin(scope,'old-run','old-stack-record','mc_do',{}, {...sample(),inventory:{'minecraft:cobblestone':10}});
  const path=join(directory,'operations',operationScopeKey(scope),historical.id+'.json'),bytes=readFileSync(path,'utf8');
  operationInventory(stacks,true);
  expect(readFileSync(path,'utf8')).toBe(bytes);
  expect(new OperationExperienceBook(directory).get(scope,historical.id).before?.inventory).toEqual({'minecraft:cobblestone':10});
});
it('retains unknown inventory separately from synchronized empty and preserves exact IDs',()=>{
  expect(operationInventory([{name:'minecraft:stone',count:1}],false)).toBeNull();
  expect(operationInventory([],false)).toBeNull();
  expect(operationObservation({...sample(),inventory:operationInventory([],true)})?.inventory).toEqual({});
  expect(operationObservation({...sample(),inventory:operationInventory([],false)})?.inventory).toBeNull();
  expect(operationInventory([{name:'__proto__',count:2},{name:'__proto__',count:3},{name:'constructor',count:1}],true)).toEqual(JSON.parse('{"__proto__":5,"constructor":1}'));
});
it('hydrates the separate comparison snapshot without synchronous reads on a cold receipt',async()=>{
  const directory=dir(),book=new OperationExperienceBook(directory),args={steps:[{skill:'goto',at:[3,64,0]}]};
  const row1=book.begin(scope,'run','r-1','mc_do',args,sample());
  book.finish(scope,row1.id,{text:'',execution:{...completed,id:'t-1',phase:'blocked'}},sample(),5);
  const row2=book.begin(scope,'run','r-2','mc_do',args,sample());
  book.finish(scope,row2.id,{text:'',execution:{...completed,id:'t-2',phase:'blocked'}},sample(),5);
  const current=book.begin(scope,'run','r-now','mc_do',args,sample());

  const scopeDir=join(directory,'operations',operationScopeKey(scope));
  const snapshot=join(scopeDir,'counterexamples.v1.json');
  await vi.waitFor(()=>expect(existsSync(snapshot)).toBe(true),{timeout:3000});
  const stored=JSON.parse(readFileSync(snapshot,'utf8'));
  expect(stored.rows.filter(([, row]: [string, unknown]) => row !== null)).toHaveLength(2);
  expect(stored.rows[0][1]).not.toHaveProperty('parameters');
  const restarted=new OperationExperienceBook(directory);
  const lookup=vi.spyOn(restarted,'get');
  expect(restarted.counterexamples(scope,current)).toEqual([]);
  await restarted.warmCounterexamples(scope);
  const found=restarted.counterexamples(scope,current);
  expect(found).toHaveLength(2);
  expect(found.map(f=>f.id)).toEqual([row2.id,row1.id]);
  expect(lookup).not.toHaveBeenCalled();
  writeFileSync(snapshot,JSON.stringify({...stored,scopeKey:operationScopeKey({...scope,agent:'other'})}));
  const wrongScope=new OperationExperienceBook(directory);
  await wrongScope.warmCounterexamples(scope);
  expect(wrongScope.counterexamples(scope,current)).toEqual([]);
});
it('does not hold the Windows journal open while a slow comparison snapshot is being read',async()=>{
  const directory=dir(),writer=new OperationExperienceBook(directory),args={skill:'goto',at:[3,64,0]};
  const pending=writer.begin(scope,'run','older','mc_do',args,sample());
  const file=join(directory,'operations',operationScopeKey(scope),'counterexamples.v1.json');
  await vi.waitFor(()=>expect(existsSync(file)).toBe(true),{timeout:3000});
  const actual=await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  let release!:()=>void, readOld!:()=>void;
  const slowRead=new Promise<void>(resolve=>{release=resolve;});
  const captured=new Promise<void>(resolve=>{readOld=resolve;});
  vi.mocked(open).mockImplementation(async (...args)=>{
    const handle=await actual.open(...args);
    if(args[0]===file){
      const read=handle.readFile.bind(handle);
      vi.spyOn(handle,'readFile').mockImplementation(async (...options)=>{
        const bytes=await read(...options);
        readOld();
        await slowRead;
        return bytes;
      });
    }
    return handle;
  });
  const book=new OperationExperienceBook(directory);
  const warm=book.warmCounterexamples(scope);
  try {
    await captured;
    const current=book.begin(scope,'run','now','mc_do',args,sample());
    expect(book.counterexamples(scope,current)).toEqual([]);
    book.finish(scope,pending.id,{text:'',execution:{...completed,id:'t',phase:'blocked'}},sample(),2);
    const comparable={...current,at:new Date().toISOString()};
    expect(book.counterexamples(scope,comparable).map(row=>row.id)).toEqual([pending.id]);
    release(); await warm;
    expect(book.counterexamples(scope,comparable).map(row=>row.id)).toEqual([pending.id]);
    await vi.waitFor(()=>expect(JSON.parse(readFileSync(file,'utf8')).rows).toEqual(expect.arrayContaining([
      [pending.id, expect.objectContaining({ execution:expect.objectContaining({ phase:'blocked' }) })],
    ])),{timeout:3000});
  } finally {
    release(); await warm;
    vi.mocked(open).mockImplementation(actual.open);
  }
});
it('uses disk authority for exact reads and ignores stale companion files',async()=>{
  const directory=dir(),bookA=new OperationExperienceBook(directory),bookB=new OperationExperienceBook(directory);
  const row=bookA.begin(scope,'run','shared-1','mc_do',{skill:'flight'},sample());
  expect(bookB.get(scope,row.id).dispatch).toBe('pending');
  bookA.finish(scope,row.id,{text:'done',execution:completed},sample(4),3);
  const updated=bookB.get(scope,row.id);
  expect(updated.dispatch).toBe('returned');
  expect(updated.execution?.phase).toBe('completed');
  const scopeDir=join(directory,'operations',operationScopeKey(scope));
  writeFileSync(join(scopeDir,'recent-index.json'),JSON.stringify([updated]));
  rmSync(join(scopeDir,row.id+'.json'));
  expect(()=>bookB.get(scope,row.id)).toThrow('Experience not found');
});
it('retries a held comparison snapshot without failing the authoritative write',async()=>{
  const directory=dir(),book=new OperationExperienceBook(directory),args={skill:'flight'};
  const file=join(directory,'operations',operationScopeKey(scope),'counterexamples.v1.json');
  const actual=await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  let attempts=0;
  vi.mocked(rename).mockImplementation(async (from,to)=>{
    if(to===file && ++attempts===1) throw Object.assign(new Error('fixture file is held'),{code:'EPERM'});
    return actual.rename(from,to);
  });
  try {
    const row=book.begin(scope,'run','held-snapshot','mc_do',args,sample());
    book.finish(scope,row.id,{text:'',execution:{...completed,id:'blocked',phase:'blocked'}},sample(),3);
    expect(book.get(scope,row.id).execution?.phase).toBe('blocked');
    await vi.waitFor(()=>expect(existsSync(file)).toBe(true),{timeout:3000});
    expect(attempts).toBe(2);
  } finally { vi.mocked(rename).mockImplementation(actual.rename); }
});

it('preserves only explicit numeric XZ goto coordinates and keeps Y=0 unambiguous',()=>{
  const book=new OperationExperienceBook(dir());
  const steps=[{skill:'goto',at:[-5,6]},{skill:'goto',at:[-5,0,6]},{skill:'goto',at:['~',6]},
    {skill:'dig',at:[-5,6]},{skill:'goto',at:[Infinity,6]},{skill:'goto',at:[-5,6],toward:[-1,4]}];
  const row=book.begin(scope,'run','xz-preservation','mc_do',{steps},sample());
  expect(book.get(scope,row.id).parameters).toEqual([
    {skill:'goto',at:[-5,6]},{skill:'goto',at:[-5,0,6]},{skill:'goto'},
    {skill:'dig'},{skill:'goto'},{skill:'goto',at:[-5,6]},
  ]);
});

it('rejects coercible review fields and keeps unsupported positive claims out of the notebook',async()=>{
  const directory=dir(),book=new OperationExperienceBook(directory),memory=new GameMemoryBook(directory);
  const row=book.begin(scope,'run','missing','mc_do',{skill:'flight'},null);
  book.finish(scope,row.id,{text:'accepted',execution:accepted},null,4);
  const input={ids:[row.id],summary:'test',lesson:'test',conditions:'test',counterexample:'test',verdict:'helpful'};
  const base={operation:'reflect',input};
  for (const args of [{...base,input:{...input,verdict:['helpful']}},{...base,input:{...input,ids:[[row.id]]}},
    {operation:['reflect'],input},{operation:'__proto__',input},{operation:'list',input:{query:'unknown'}},
    {operation:'get',input:{id:[row.id]}},{operation:'list',input:{detail:['full']}}]) {
    await expect(book.query(args,ctx,memory)).rejects.toBeInstanceOf(MemoryInputError);
  }
  await expect(book.query(base,ctx,memory)).rejects.toBeInstanceOf(ExperienceEvidenceError);
  expect(memory.execute({action:'search',kind:'lesson'},ctx).entries).toEqual([]);
});

it('publishes a decision once, so an independent reader cannot see a pending body action', () => {
  const root=dir(), writer=new OperationExperienceBook(root);
  const input={id:'choice',category:'skill',selected:'hold',status:'ready',sessionId:'run-scope',
    candidates:[{id:'hold',ready:true,probability:1}],elapsedMs:9};
  const writes=vi.spyOn(writer as unknown as {replace(path:string,bytes:string):void},'replace');
  const row=writer.decision(scope,'run',input,sample());
  const published=writes.mock.calls.filter(([path])=>path.endsWith(row.id+'.json')).map(([,bytes])=>JSON.parse(bytes).kind);
  writes.mockRestore();
  expect(published).toEqual(['decision']);
  const independent=new OperationExperienceBook(root);
  expect(independent.get(scope,row.id)).toEqual(row);
  expect(row).toMatchObject({kind:'decision',tool:'host-decision',operations:[],dispatch:'returned',
    before:null,execution:null,goalVerified:false,attribution:{decisionId:input.id},decision:{selected:'hold'}});
  expect(writer.decision(scope,'run',input,sample(7))).toEqual(row);
  expect(()=>writer.decision(scope,'run',{...input,selected:null},sample())).toThrow('Decision ID conflict');
  expect(()=>writer.terminal(scope,row.id,completed,sample())).toThrow();
  expect(independent.get(scope,row.id)).toEqual(row);
  const op=writer.begin(scope,'run','another','mc_do',{steps:[{skill:'look',at:[0,64,2]}]},sample());
  expect(independent.get(scope,op.id)).toMatchObject({kind:'operation',dispatch:'pending',execution:null});
});

it('resolves the exact historical pending decision without rebinding an operation or discarding its sample', async () => {
  const root=dir(), book=new OperationExperienceBook(root);
  const prev=book.begin(scope,'run','decision:d','host-decision',{},sample(3),{controller:'system1',decisionId:'d'});
  const next=book.decision(scope,'run',{id:'d',category:'skill',selected:null,status:'rejected',candidates:[]},sample(8));
  expect(next).toMatchObject({id:prev.id,at:prev.at,kind:'decision',after:prev.before,dispatch:'returned'});
  const occupied=book.begin(scope,'run','decision:t','host-decision',{},sample(),{controller:'system1',decisionId:'t'});
  expect(()=>book.finish(scope,occupied.id,{text:'done',execution:completed},sample(6),8)).toThrow(/decision/i);
  expect(book.get(scope,occupied.id)).toMatchObject({dispatch:'pending',execution:null});
  const collision=book.begin(scope,'run','decision:u','mc_do',{steps:[{skill:'look',at:[0,64,2]}]},sample());
  book.finish(scope,collision.id,{text:'done',execution:completed},sample(6),8);
  expect(()=>book.decision(scope,'run',{id:'u',category:'skill',selected:null,status:'ready',candidates:[]},sample())).toThrow(/conflict/i);
  await book.flushSnapshots();
  expect(book.get(scope,occupied.id).kind).toBe('operation');
  expect(book.get(scope,next.id)).toEqual(next);
});
