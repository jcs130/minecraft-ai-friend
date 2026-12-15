/** Data-only recovery programs. The optimizer can order trusted probes but never introduce an action. */
import { procedureHash } from '../../core/support/procedure.ts';
import { Harness2Runner, type Harness2Job, type Harness2Options } from '../decisions/harness2.ts';
import type { PracticeBinding, PracticeCandidate, PracticeCase, PracticeExecutionPort } from './practice.ts';

export const probes = ['last-footing','horizontal','storage','fuel','inventory','vantage','site-history','inspect','repeat'] as const;
export type Probe = typeof probes[number];
export type FailureKind = 'height' | 'no-path' | 'horizontal-path' | 'tunnel-gap' | 'stock' | 'fuel' | 'support' | 'soil-drift' | 'ingredients';
export interface ReplayFrame {
  /** Hash of an actual scoped terminal receipt. No player, coordinates, or messages in the model job. */
  ref:string;
  kind:FailureKind;
  options:Probe[];
}
export const preferred:Record<FailureKind,Probe[]> = {
  height:['last-footing','horizontal','inspect'],
  'no-path':['last-footing','inspect'],
  'horizontal-path':['last-footing','inspect'],
  'tunnel-gap':['vantage','inspect'],
  stock:['storage','inventory'],
  fuel:['fuel','storage','inventory'],
  support:['vantage','inspect'],
  'soil-drift':['site-history','inspect'],
  ingredients:['storage','inventory'],
};
const code='return params.order;';
export function parseProbeOrder(candidate:PracticeCandidate):Probe[]|undefined {
  if (candidate.code.trim()!==code || Object.keys(candidate.params).length!==1) return;
  const order=candidate.params.order;
  if (!Array.isArray(order)||!order.length||order.length>5||new Set(order).size!==order.length
    || order.some(p=>!probes.includes(p)||p==='repeat')) return;
  return [...order];
}
export function selectProbe(order:readonly Probe[], frame:ReplayFrame):Probe|undefined {
  return order.find(p=>frame.options.includes(p)&&preferred[frame.kind].includes(p));
}

/** Score information retrieval only. We have not acquired items, travelled, or proved an in-game fix. */
export function makeRecoveryReplay(binding:PracticeBinding, train:ReplayFrame, holdout:ReplayFrame,
    excluded:Probe[]=[]){
  if (train.ref===holdout.ref||train.kind!==holdout.kind) throw Error('Two distinct same-cause terminal observations required');
  const choices=preferred[train.kind].filter(p=>!excluded.includes(p));
  const frames=[train,holdout].map(f=>({...f,options:f.options.filter(p=>choices.includes(p))}));
  if (frames.some(f=>!f.options.length)) throw Error('No measurable alternative');
  const fixtures:PracticeCase[]=frames.map((f,i)=>({id:i?'unseen':'blocked',snapshotId:procedureHash(f),
    environmentVersion:'recovery-replay/v1',goal:{kind:'recovery-replay',maxHealthLoss:0}}));
  const baseline:PracticeCandidate={code,params:{order:['repeat']},guidance:'Pick the most useful grounded recovery probe, not an action or a success claim.'};
  const practice:PracticeExecutionPort={binding,async execute({trialId,candidate,fixture},signal) {
    signal.throwIfAborted();
    const frame=frames[fixtures.findIndex(f=>f.snapshotId===fixture.snapshotId)];
    if (!frame) throw Error('Unknown observation');
    const startedAt=Date.now(),order=parseProbeOrder(candidate);
    // Remove each strongest remaining signal in turn. For three-probe scenes
    // the last fallback used to be untested. Empty input must still abstain.
    const present=choices.filter(p=>frame.options.includes(p));
    const subsets=Array.from({length:present.length+1},(_,i)=>present.slice(i));
    const passed=order && order.every(p=>choices.includes(p)) ? subsets.filter(options=>
      selectProbe(order,{...frame,options})===choices.find(c=>options.includes(c))).length:0;
    const candidateHash=procedureHash(candidate);
    return {trialId,caseId:fixture.id,candidateHash,binding,executionId:trialId,reviewId:null,
      reference:{handle:'log:recovery/'+trialId,revision:candidateHash},startedAt,endedAt:Date.now(),
      before:null,after:null,completed:true,cleanup:'settled',replay:{checks:subsets.length,passed}};
  }};
  const task='Improve the ordered recovery method for '+train.kind+'. Edit ONLY skills/minecraft-method/scripts/params.json, a JSON file with a single key order (array of distinct probe IDs). Keep run.js byte-identical. '
    +'Use the strongest available evidence first, include backups for missing evidence. Evidence in the training incident: '+frames[0].options.join(', ')+'. Do not repeat the rejected action. Allowed probes (unordered): '+[...choices].sort().join(', ')+'. '
    +'last-footing and vantage use a previously reached position, horizontal relaxes only a nonexact horizontal search, inspect reads geometry. site-history cross-checks actual changes against a matching construction ledger. fuel checks compatible carried fuel, storage resolves a recorded source, inventory lists supplies and gaps. Prefer specific grounded alternatives over general inspection, and already carried fuel over storage.';
  return {practice,fixtures,baseline,task};
}
export interface RecoveryTraining {
  id:string; scopeKey:string; samples:[ReplayFrame,ReplayFrame]; excluded:Probe[];
}
export type RecoveryTrainer=(job:RecoveryTraining,signal:AbortSignal)=>Promise<{order:Probe[];revision:string;calls:number;trials:number}>;
export function harnessRecoveryTrainer(options:Pick<Harness2Options,'model'|'worker'|'directory'>):RecoveryTrainer {
  return async ({id,scopeKey,samples,excluded},signal)=>{
    const binding:PracticeBinding={instanceId:'replay-'+id,realm:'replay-'+scopeKey,account:'isolated',agent:'isolated',isolated:true};
    const {practice,fixtures,baseline,task}=makeRecoveryReplay(binding,...samples,excluded);
    const job:Harness2Job={id,methodId:'recover-'+samples[0].kind,sourceInstanceId:scopeKey,scope:{realm:scopeKey,account:'scoped',agent:'scoped'},
      task,baseline,train:fixtures[0],holdout:fixtures.slice(1),mode:'sequential',k:1,objective:'success',
      budget:{modelCalls:6,trials:8,wallMs:150000,trialMs:5000,contextBytes:250000}};
    const result=await new Harness2Runner({...options,practice}).run(job,signal);
    const order=result.selected && parseProbeOrder(result.selected);
    if (!result.gate.eligible || !order || !result.train.candidate?.achieved || !result.holdout.every(v=>v.candidate.achieved))
      throw Error('recovery-replay-declined');
    return {order,revision:procedureHash(result.selected),calls:result.modelCalls,trials:result.trials};
  };
}
