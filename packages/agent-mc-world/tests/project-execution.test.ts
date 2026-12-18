import { describe, expect, it } from 'vitest';
import { checkedBlockerReason, executionReference, ProjectExecutions, remainingCandidates, selectConstruction } from '../core/project-execution.ts';
import { parseGoal, type MinecraftGoal } from '../core/goal-board.ts';
import type { BlueprintDiff } from '../core/blueprint-plan.ts';
import { sameProjectAttempt } from '../src/contracts/project-execution.ts';

const g={slot:1,at:100,revision:2,blueprint:'home',plan:{steps:[{state:'pending'}]}} as MinecraftGoal;
const ref=executionReference(g,'home',{realm:'server',agent:'player',account:'a'},'world',1,
  {versionId:'v1'},{anchor:[2,4,1],startedAt:3})!;
const p={key:'home',versionId:'v1',anchor:[2,4,1],world:'world',matchedBefore:23,matchedAfter:26,matchedDelta:3,totalCells:30};
const obs={kind:'build',mode:'blueprint',effect:'placed',project:p};
describe('one construction reference through dispatch and receipt',()=>{
  it('never picks oldest design or guesses between two live projects',()=>{
    const prior={...g,slot:2,blueprint:'old'};
    expect(selectConstruction([g],['old','home'])?.key).toBe('home');
    expect(selectConstruction([prior,g],['old','home'])).toBeNull();
    expect(selectConstruction([{...prior,status:'blocked'},g],['old','home'])?.key).toBe('home');
    expect(selectConstruction([{...g,status:'paused'}],['home'],true)).toBeNull();
    expect(selectConstruction([g],['old'])).toBeNull();
  });
  it('rejects old versions, task IDs, scopes and site moves and consumes once',()=>{
    for(const change of [{world:'other'},{siteStartedAt:10},{generation:2},{version:'v2'},{instance:'1:200'},
      {revision:3},{step:3},{anchor:[2,5,1] as [number,number,number]},{scope:{...ref.scope,account:'b'}}]){
      expect(sameProjectAttempt(ref,{...ref,...change})).toBe(false);
      const j=new ProjectExecutions(); j.submit('a',ref);
      expect(j.settle('b',ref,[obs],1)).toBeUndefined();
      expect(j.settle('a',{...ref,...change},[obs],2)).toBeUndefined();
      expect(j.settle('a',ref,[obs],3)).toBeUndefined();
    }
  });
  it('does not turn placed counts into verified progress',()=>{
    const j=new ProjectExecutions();j.submit('a',ref);
    expect(j.settle('a',ref,[obs],10)?.measurement).toEqual({matched:26,total:30,delta:3});
    j.submit('b',ref);
    expect(j.settle('b',ref,[{...obs,mode:'manual',placedCells:2}],11)?.measurement).toBeUndefined();
    j.submit('c',ref);
    expect(j.settle('c',ref,[{...obs,project:{...p,world:'other'}}],12)).toBeUndefined();
  });
  it('attaches observed positions, rejecting a shifted pair, and expires blockers',()=>{
    const j=new ProjectExecutions();j.submit('a',ref);
    const conflicts=[3,4].map(x=>({at:[x,4,1],expected:'dirt',actual:'grass_block'}));
    j.settle('a',ref,[{...obs,mode:'manual',project:{...p,conflicts}}],2);
    const r=j.current(ref,3);
    expect(checkedBlockerReason('blocked',r).reason).toContain('[3,4,1]grass_block');
    expect(checkedBlockerReason('（4,4,1） (5,4,1)',r).error).toContain('坐标');
    expect(j.current(ref,91_000)).toBeUndefined();
    expect(j.current({...ref,revision:5},4)).toBeUndefined();
  });
  it('converts local targets exactly once and leaves unknown coverage undecided',()=>{
    const d={remaining:[{item:'stone',index:4,method:{kind:'place'}}],placements:{4:[[1,1,1]]},
      conflictCounts:{'should-be-air':1},conflicts:[{pos:[3,5,2]}]} as unknown as BlueprintDiff;
    expect(remainingCandidates(d,[2,4,1])).toContain('[3,5,2]stone(冲突)');
    expect(remainingCandidates({...d,unknown:1},[2,4,1])).toBe('');
  });
  it('distinguishes an explicit project cancellation from a pause',()=>{
    const drop={slot:1,expectedRevision:2,reason:'owner cancelled',cancelProject:'home'};
    expect(parseGoal({drop})).toMatchObject({kind:'drop',confirmation:{cancelProject:'home'}});
    expect(parseGoal({drop:{...drop,cancelProject:true}})).toHaveProperty('error');
  });
});
