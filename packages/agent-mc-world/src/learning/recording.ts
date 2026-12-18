import { writeFile, rename, mkdir, realpath } from 'node:fs/promises';
import { dirname, resolve, relative, isAbsolute, basename, join, sep } from 'node:path';
import { GameplayArchive, type ArchiveOptions } from './archive.ts';
import { OperationFollower } from './follower.ts';
import { ViewerGameplayObserver, type ViewerObserverOptions } from './viewer-observer.ts';
import { MotorPolicyShadow, type MotorShadowOptions } from './motor-shadow.ts';
import { PolicyUsageWindow } from './policy-statistics.ts';
export type GameplayRecordingConfig=ArchiveOptions & { sourceDirectory:string;statusFile:string;recentIndexOnly?:boolean;viewer?:ViewerObserverOptions;sealEveryMs?:number;motorShadow?:MotorShadowOptions };
async function canonicalTarget(path:string):Promise<string>{
  const target=resolve(path);try{return await realpath(target);}catch(error){
    if((error as NodeJS.ErrnoException).code!=='ENOENT'||dirname(target)===target)throw error;
    return join(await canonicalTarget(dirname(target)),basename(target));
  }
}
function inside(source:string,target:string){const path=relative(source,target);return !path||(!isAbsolute(path)&&path!=='..'&&!path.startsWith('..'+sep));}
/** Explicit background recorder lifecycle; safe to run beside an existing host without a reload. */
export async function startGameplayRecording(config:GameplayRecordingConfig) {
  const {status,stop,flush}=await openRecording(config,true);
  return {status,stop,flush};
}
async function openRecording(config:GameplayRecordingConfig,connected:boolean){
  // Check resolved targets before even an archive marker/status file can touch the source.
  const source=await realpath(config.sourceDirectory);
  if(basename(source)!==config.scopeKey||inside(source,await canonicalTarget(config.directory))||inside(source,await canonicalTarget(config.statusFile)))
    throw Error('Archive/status must be separate from the read-only scoped operation journal');
  if(config.motorShadow&&!config.viewer)throw Error('Motor shadow requires the explicit passive viewer');
  const archive=new GameplayArchive(config),usage=new PolicyUsageWindow(config.scopeKey);
  const shadow=config.motorShadow?await MotorPolicyShadow.load(config.motorShadow,async row=>{await archive.append(row);usage.observe(row);}):undefined;
  const makeObserver=()=>config.viewer?new ViewerGameplayObserver(config.viewer,config.scopeKey,archive,row=>shadow?.observe(row)??Promise.resolve()):undefined;
  let observer=connected?makeObserver():undefined;
  const attach=async(wanted:boolean)=>{
    if(stopped||!!observer===wanted)return;
    if(!wanted){await observer?.stop();observer=undefined;}
    else {observer=makeObserver();observer?.start();}
  };
  const follower=new OperationFollower(config.sourceDirectory,config.scopeKey,archive,config.directory,row=>{
    observer?.confirmScope(row);usage.observe(row);shadow?.observeOperation(row);
  },config.recentIndexOnly===true);
  let stopped=false,errors=0,sealing=false,reconciling=false;
  const timers:ReturnType<typeof setInterval>[]=[];
  const statusFile=resolve(config.statusFile);
  const status=()=>({protocol:'agent-mc-gameplay-recorder/v1',pid:process.pid,at:new Date().toISOString(),state:stopped?'stopped':archive.status().storageFailed?'storage-stopped':'recording',
    errors,archive:archive.status(),source:follower.status(),viewer:observer?.status()??null,policyUsage:usage.status(),motorShadow:shadow?.status()??null,
    llmCalls:0,bodyControlCalls:0,personalMemoryWrites:0,automaticTraining:false,automaticSkillAdoption:false});
  let statusChain:Promise<void>=Promise.resolve();
  const save=()=>{statusChain=statusChain.then(async()=>{await mkdir(dirname(statusFile),{recursive:true});const temporary=statusFile+'.partial';await writeFile(temporary,JSON.stringify(status(),null,2));await rename(temporary,statusFile);}).catch(()=>{errors++;});return statusChain;};
  const stop=async()=>{if(stopped)return;stopped=true;for(const timer of timers)clearInterval(timer);
    await observer?.stop();await follower.stop();await archive.close();await save();};
  try{
    await archive.start();observer?.start();await follower.start();
    timers.push(setInterval(()=>{void follower.drain().catch(()=>{errors++;});},250));
    timers.push(setInterval(()=>{if(reconciling)return;reconciling=true;void follower.reconcile().catch(()=>{errors++;}).finally(()=>{reconciling=false;});},60000));
    const sealEvery=config.sealEveryMs??60000;if(!Number.isInteger(sealEvery)||sealEvery<1000||sealEvery>3600000)throw Error('sealEveryMs must be 1000..3600000');
    timers.push(setInterval(()=>{if(sealing)return;sealing=true;void archive.flush().catch(()=>{errors++;}).finally(()=>{sealing=false;});},sealEvery));
    timers.push(setInterval(()=>{void save();},5000));await archive.flush();await save();
    return {status,stop,attach,flush:()=>archive.flush()};
  }catch(error){await stop();throw error;}
}

/** One local Viewer, independent preconfigured journals. Selection is routing only:
 * the observer still authenticates each self frame and rechecks the join badge.
 * Keep the per-realm writers open for late operation receipts without reopening
 * and rescanning an entire sealed archive on every reconnect. */
export type ProfiledRecordingConfig={statusFile:string; profiles:GameplayRecordingConfig[]};
export async function startProfiledGameplayRecording(input:ProfiledRecordingConfig) {
  const {profiles,statusFile}=structuredClone(input);
  if(!Array.isArray(profiles)||!profiles.length||profiles.length>16)throw Error('Expected 1..16 explicit recording profiles');
  const routes=new Map<string,number>(),scopes=new Set<string>();
  const sources:string[]=[],archives:string[]=[],outputs:string[]=[];
  let endpoint='';
  for(const [index,p] of profiles.entries()){
    const v=p.viewer;
    if(!v?.connectionRead||!v.expectedVersion||v.connectionRead.url!==new URL('/healthz',v.url).href ||
        (endpoint && endpoint!==v.connectionRead.url))throw Error('Expected one pinned local Viewer with explicit versions');
    // Validate the loopback address and identities before any I/O to this URL.
    new ViewerGameplayObserver(v,p.scopeKey,null);
    endpoint=v.connectionRead.url;
    const route=JSON.stringify([v.expectedVersion,v.connectionRead.expectedAddress]);
    if(routes.has(route)||scopes.has(p.scopeKey)||!/^[a-f0-9]{64}$/.test(p.scopeKey))throw Error('Ambiguous recorder profile');
    scopes.add(p.scopeKey);routes.set(route,index);
    const source=await realpath(p.sourceDirectory);
    if(basename(source)!==p.scopeKey)throw Error('Mismatched recording source');
    sources.push(source);
    archives.push(await canonicalTarget(p.directory));
  }
  for(const f of [statusFile,...profiles.map(p=>p.statusFile)]){
    outputs.push(await canonicalTarget(f),await canonicalTarget(f+'.partial'));
  }
  const roots=[...sources,...archives,...outputs];
  if(roots.some((x,i)=>roots.some((y,j)=>i!==j&&inside(x,y))))throw Error('Recording profiles must use separate journals, archives and status files');
  const services:Awaited<ReturnType<typeof openRecording>>[]=[];
  let index=-1,changes=0,errors=0,stopped=false;
  let timer:ReturnType<typeof setInterval>|undefined;
  let active:Promise<void>|undefined;
  const status=()=>{
    const s=services[index]?.status();
    return {protocol:'agent-mc-gameplay-recorder/v1',pid:process.pid,at:new Date().toISOString(),
      state:stopped?'stopped':s?.state??'waiting-for-profile',activeScopeKey:profiles[index]?.scopeKey??null,changes,
      profiles:services.map((entry,i)=>{
        const a=entry.status();
        return {scopeKey:profiles[i]!.scopeKey,selected:i===index,state:a.state,errors:a.errors,sourceErrors:a.source.sourceErrors};
      }),
      errors:errors+services.reduce((n,x)=>n+x.status().errors,0),archive:s?.archive??null,source:s?.source??null,
      viewer:s?.viewer??null,policyUsage:s?.policyUsage??null,motorShadow:s?.motorShadow??null,
      llmCalls:0,bodyControlCalls:0,personalMemoryWrites:0,automaticTraining:false,automaticSkillAdoption:false};
  };
  const save=async()=>{
    await mkdir(dirname(statusFile),{recursive:true});
    await writeFile(statusFile+'.partial',JSON.stringify(status(),null,2));
    await rename(statusFile+'.partial',statusFile);
  };
  const refresh=async()=>{
    if(stopped)return;
    let next=-1;
    try{
      const r=await fetch(endpoint,{redirect:'error',signal:AbortSignal.timeout(2400)});
      const body=await r.json() as any,join=body?.serverJoin;
      if(r.ok&&body?.ok===true&&typeof join?.address==='string'&&Number.isInteger(join.port))
        next=routes.get(JSON.stringify([body.version,join.address+':'+join.port]))??-1;
    }catch{/* A disconnected viewer has no eligible profile. Never fall back. */}
    if(stopped)return;
    if(index!==next){
      await services[index]?.attach(false);
      index=-1;
      if(stopped)return;
      await services[next]?.attach(true);
      index=next;
      changes++;
    }
    await save();
  };
  const stop=async()=>{
    if(stopped)return;
    stopped=true;
    if(timer)clearInterval(timer);
    await active;
    const results=await Promise.allSettled(services.map(x=>x.stop()));
    if(results.some(x=>x.status==='rejected'))errors++;
    await save();
    if(results.some(x=>x.status==='rejected'))throw Error('One or more realm archives could not seal');
  };
  try{
    for(const p of profiles)services.push(await openRecording(p,false));
    await refresh();
    timer=setInterval(()=>{
      if(stopped||active)return;
      active=refresh().catch(()=>{errors++}).finally(()=>{active=undefined});
    },2500);
    return {status,stop,flush:async()=>{for(const s of services)await s.flush()}};
  }catch(error){
    await Promise.allSettled(services.map(x=>x.stop()));
    throw error;
  }
}
