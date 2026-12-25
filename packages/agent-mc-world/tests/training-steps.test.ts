import { describe, it, expect } from 'vitest';
import { reviewMinecraftTaskSteps as review } from '../src/learning/training-scope.ts';

function receipt() {
  const ids = { source:'world', run:'r', scope:'server', bodyRun:'b', bodyScope:'scope-hash', world:'minecraft:side',
    callId:'call', taskId:'1', operationId:'op', decisionId:'d' };
  const steps = [{skill:'use'}, {skill:'take',item:'stone',count:5}, {skill:'take',item:'sand',count:3}];
  const submitted = {...ids,submitted:true,tool:'mc_do',nativeTool:'mc_do',args:{steps},outcomeKind:'ok'};
  const terminal = {...ids,bodyCursor:14,nativeType:'minecraft.task',finishedAt:'2026-01-02T03:04:05Z',terminalStatus:'blocked' as const,
    code:'container-selector-unmatched'};
  const observedEffect = { schema:'agent-mc-observed-effect/v1', dimension:ids.world, skill:'take',
    status:'changed',coverage:'client-visible-only', goalVerified:false,changed:{inventory:true,position:false},
    before:{inventory:{stone:2}},after:{inventory:{stone:7}} };
  const transfer = {step:2,skill:'take',outcome:'ok',why:'private words',observedEffect,
    decision:{unit:'items',completed:5,remaining:0,status:'completed'}};
  const event = {source:'minecraft',type:'minecraft.task',run:ids.bodyRun,cursor:14,ts:terminal.finishedAt,
    scope:ids.bodyScope,execution:{id:'1',kind:'task',terminal:true,phase:'blocked',
      evidence:{steps:[{step:1,skill:'use',outcome:'ok'},transfer,{step:3,skill:'take',outcome:'fail'}]}}};
  return { submitted,terminal,event,transfer };
}
describe('offline task and step attribution', () => {
  it('retains verified net progress in a blocked task without making it a training label',()=>{
    const {submitted,terminal,event} = receipt();
    const result = review(submitted,terminal,event);
    expect(result).toMatchObject({status:'matched',goalVerified:false,trainingApproved:false,
      terminal:{status:'blocked',failure:{bucket:'common'}},steps:[
        {index:1,outcome:'ok',changed:[]},
        {index:2,outcome:'ok',changed:['inventory'],corroboratedItems:5},
        {index:3,outcome:'fail',changed:[]},
      ]});
    expect(JSON.stringify(result)).not.toMatch(/private words|stone|sand|scope-hash/);
  });
  it('does not count a cursor, window, unconfirmed inventory, another item or a requested quantity as a transfer',()=>{
    for (const change of [
      {after:{inventory:{sand:5}}}, {after:{inventory:{stone:8}}}, {before:{inventory:null}}, {changed:{window:true}},
    ]) {
      const {submitted,terminal,event,transfer} = receipt();
      Object.assign(transfer.observedEffect,change);
      const result=review(submitted,terminal,event);
      expect(result.status).toBe('matched');
      expect(JSON.stringify(result)).not.toContain('corroboratedItems');
    }
    const {submitted,terminal,event,transfer}=receipt();
    transfer.decision.completed=4;
    expect(JSON.stringify(review(submitted,terminal,event))).not.toContain('corroboratedItems');
  });
  it('keeps missing measurements separate from common resource and traversal constraints',()=>{
    const {submitted,terminal,event}=receipt();
    for (const [code, bucket] of [['swim-water-unknown','runtime'],['swim-oxygen-unknown','runtime'],
      ['swim-no-loaded-route','common'],['swim-low-oxygen','common'],['craft-ingredients-short','common'],['inventory-discard-loop','common'],
      ['unrecognized-water-error','unknown']] as const) {
      const skill=code.startsWith('craft-')?'craft':code.startsWith('inventory-')?'toss':'swim';
      submitted.args.steps[2].skill=event.execution.evidence.steps[2].skill=skill;
      Object.assign(event.execution.evidence.steps[2],{decision:{reason:code,status:'blocked'}});
      const row=review(submitted,{...terminal,code},event);
      expect(row).toMatchObject({terminal:{failure:{bucket}},trainingApproved:false});
    }
  });
  it('checks transfer direction and partial counts for stow',()=>{
    const {submitted,terminal,event,transfer}=receipt();
    submitted.args.steps[1] = {skill:'stow',item:'stone',count:9};
    transfer.skill=transfer.observedEffect.skill='stow';
    transfer.outcome=transfer.decision.status='partial';
    transfer.decision.remaining=4;
    expect(JSON.stringify(review(submitted,terminal,event))).not.toContain('corroboratedItems');
    const e=transfer.observedEffect;
    [e.before,e.after]=[e.after,e.before];
    const result = review(submitted,terminal,event);
    expect(result.status==='matched' && result.steps[1]?.corroboratedItems).toBe(5);
    transfer.outcome='ok';
    const partial = review(submitted,terminal,event);
    expect(partial.status==='matched' && partial.steps[1]).toMatchObject({
      outcome:'ok',executionStatus:'partial',corroboratedItems:5,
    });
    transfer.decision.status='completed';
    expect(JSON.stringify(review(submitted,terminal,event))).not.toContain('corroboratedItems');
  });
  it('requires an independent body link in the same world, receipt and operation',()=>{
    const {submitted,terminal,event,transfer}=receipt();
    for (const change of [{bodyRun:'b2'}, {bodyScope:'other'}, {world:'minecraft:other'}, {bodyCursor:13},
      {taskId:'2'}, {decisionId:'wrong'}, {operationId:undefined}, {submittedCallId:'mismatch',callId:'other'}]) {
      expect(review(submitted,{...terminal,...change},event).status).toBe('unverified');
    }
    for(const change of [{run:'b2'}, {source:'untrusted'}, {scope:'other'}, {cursor:11}, {ts:'wrong'},
      {execution:{...event.execution,phase:'completed'}},{execution:{...event.execution,id:'2'}}]) {
      expect(review(submitted,terminal,{...event,...change}).status).toBe('unverified');
    }
    transfer.observedEffect.dimension='minecraft:other';
    expect(review(submitted,terminal,event).status).toBe('unverified');
  });
  it('will not join adjusted, projected, truncated or reordered steps by skill name alone',()=>{
    const {submitted,terminal,event,transfer}=receipt();
    expect(review({...submitted,code:'arguments.adjusted'},terminal,event).status).toBe('unverified');
    expect(review({...submitted,tool:'mc_script'},terminal,event).status).toBe('unverified');
    transfer.step=3;
    expect(review(submitted,terminal,event).status).toBe('unverified');
    transfer.step=2;
    event.execution.evidence.steps.pop();
    expect(review(submitted,terminal,event).status).toBe('unverified');
  });
  it('requires the exact native command and event pair from the verified pack without reclassifying the action',()=>{
    const {submitted,terminal,event}=receipt();
    const req={...submitted,nativeTool:'example_do'};
    const end={...terminal,nativeType:'example.task'};
    const raw={...event,source:'example',type:'example.task'};
    const pack={scope:terminal.scope,rules:{tools:[],commandRoots:[],taskTransport:{tool:'example_do',source:'example'}}};
    expect(review(req,end,raw,pack)).toMatchObject({status:'matched',terminal:{failure:{bucket:'common'}}});
    expect(review(req,end,raw).status).toBe('unverified');
    expect(review(submitted,end,raw,pack).status).toBe('unverified');
    expect(review(req,terminal,raw,pack).status).toBe('unverified');
    expect(review(req,end,event,pack).status).toBe('unverified');
    expect(review(req,end,raw,{...pack,scope:'another'}).status).toBe('unverified');
    expect(review({...req,tool:'example_do'},end,raw,pack).status).toBe('unverified');
  });
  it('can keep a generic step distinct from a pack command within one submission',()=>{
    const {submitted,terminal,event}=receipt();
    Object.assign(submitted.args.steps[2],{skill:'command',command:'/town list'});
    event.execution.evidence.steps[2].skill='command';
    const reviewRow=review(submitted,terminal,event,{scope:terminal.scope,rules:{commandRoots:['town'],tools:[]}});
    expect(reviewRow.status==='matched' && reviewRow.steps.map(row=>row.decision.bucket))
      .toEqual(['common','common','mixed']);
  });
});

describe('typed failure evidence belongs to its own step', () => {
  it.each([
    ['inventory-click-sync','unknown','runtime'], ['pathfinder-no-path','blocked','common'],
    ['arena.capped','blocked','pack'], ['new_failure_code','blocked','unknown'],
  ] as const)('isolates %s from any other steps and their admission', (code,status,bucket)=>{
    const {submitted,terminal,event}=receipt();
    const binding={scope:submitted.scope,rules:{tools:[],commandRoots:[],failureCodes:['arena.capped']}};
    Object.assign(event.execution.evidence.steps[2], {code,decision:{status,reason:code}});
    const result=review(submitted,{...terminal,code},event,binding);
    expect(result.status).toBe('matched');
    if(result.status!=='matched')throw new Error('invalid fixture');
    expect(result.steps[2]).toMatchObject({decision:{bucket:'common'},failure:{bucket}});
    expect(result.steps[1]).not.toHaveProperty('failure');
    expect(result.steps[1].corroboratedItems).toBe(5);
    expect(result.trainingApproved).toBe(false);
    expect(JSON.stringify(result.steps[2])).not.toContain(code);
  });
  it('never infers failure scope from task status, reason text, a reused ID, or a conflicting status', ()=>{
    const {submitted,terminal,event}=receipt();
    const step=event.execution.evidence.steps[2];
    const code='pathfinder-no-path';
    for(const [typed,status,reason] of [[undefined,'blocked',code],[code,'completed',code],[code,'blocked','inventory-click-sync']]){
      Object.assign(step,{code:typed,decision:{status,reason}});
      const r=review(submitted,terminal,event);
      expect(r.status==='matched'&&r.steps[2].failure?.bucket).toBe('unknown');
    }
    Object.assign(step,{code,decision:{status:'blocked',reason:code}});
    expect(review(submitted,terminal,event,{scope:'different',rules:{tools:[],commandRoots:[]}}).status).toBe('unverified');
    const clash=review(submitted,{...terminal,code},event,{scope:submitted.scope,rules:{tools:[],commandRoots:[],failureCodes:[code]}});
    expect(clash.status==='matched'&&clash.steps[2].failure?.reason).toBe('invalid-evidence');
  });
});
