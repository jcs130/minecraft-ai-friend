import { it, expect } from 'vitest';
import { AutonomyRecoveryPolicy, type ProgressSignal } from '../src/client/autonomy.ts';

function session() {
  const p = new AutonomyRecoveryPolicy();
  let turn = 0;
  return (signal: ProgressSignal) => p.sample({turn:++turn, signal})?.stage ?? null;
}
const idle = {kind:'idle',fingerprint:'plan-a'} as const;
it.each(['idle','read','blocked'] as const)('bounds 66 identical %s turns', kind=>{
  const step=session();
  const cues=Array.from({length:66},()=>step({...idle,kind}));
  expect(cues.flatMap((v,i)=>v?[[i+1,v]]:[])).toEqual([[3,'inspect'],[6,'replan'],[9,'wait']]);
});
it('does not confuse changes of text, requests or deliberate waits with verified progress',()=>{
  const step=session();
  for(const kind of ['waiting','busy','interrupted'] as const) {
    expect([step(idle),step(idle),step({kind})]).toEqual([null,null,null]);
  }
  expect(step(idle)).toBeNull();
  expect(step({...idle,fingerprint:'plan-b'})).toBeNull();
  for(let i=0;i<9;i++) step(idle);
  expect(step({kind:'busy'})).toBeNull();
  expect([step(idle),step(idle),step(idle)]).toEqual([null,null,null]);
  const effect={kind:'progress',evidenceId:'objective-3'} as const;
  step(effect);
  expect([step(idle),step(idle),step(idle)]).toEqual([null,null,'inspect']);
  step(effect);
  expect([step(idle),step(idle),step(idle)]).toEqual([null,null,'replan']);
});
it('reconciles every unknown under its original ID and suppresses other suggestions',()=>{
  const step=session();
  for(const requestId of ['abc','def']){
    expect(step({kind:'uncertain',requestId})).toBe('reconcile');
    expect(step({kind:'uncertain',requestId})).toBeNull();
  }
  for(const requestId of ['wrong','abc','def']){
    expect(Array.from({length:12},()=>step(idle)).every(x=>x===null)).toBe(true);
    step({kind:'resolved',requestId});
  }
  expect([step(idle),step(idle),step(idle)]).toEqual([null,null,'inspect']);
});
it('separates bodies and ignores replayed and stale turn numbers',()=>{
  const one=new AutonomyRecoveryPolicy(),two=new AutonomyRecoveryPolicy();
  for (const turn of [1,1,2,1,2]) expect(one.sample({turn,signal:idle})).toBeNull();
  expect(one.sample({turn:3,signal:idle})?.stage).toBe('inspect');
  expect(two.sample({turn:3,signal:idle})).toBeNull();
});
it('does not retain prose or promote malformed evidence',()=>{
  const step=session();
  for(let i=0;i<12;i++) expect(step({...idle,fingerprint:'untrusted text'})).toBeNull();
  step({kind:'uncertain',requestId:''});
  for(let i=0;i<12;i++) expect(step(idle)).toBeNull();
});
