import type { MinecraftGoal } from '../core/goal-board.ts';
import { createGoalCheckpoint, restoreGoalCheckpoint } from '../core/goal-checkpoint.ts';
import { goalRequirements, goalMaterialRows } from '../core/goal-materials.ts';
import { expect, it } from 'vitest';
import { recordGoalJudgment, judgmentNeedsReview, type GoalPlan } from '../core/goal-plan.ts';
import { MinecraftWorld } from '../core/world.ts';
import { observedEffect } from '../core/observed-effect.ts';
import type { EffectSample } from '../src/contracts/observed-effect.ts';
import { stepDecision } from '../core/step-decision.ts';

const collect = {do:'沿路寻找鸡群并取得羽毛', judgment:'实际取得羽毛并核对库存'};
const make = {do:'核对燧石和木棍并合成箭矢', judgment:'合成箭矢并核对库存'};
const missed='已经备齐照明，但东边和北边均未发现鸡群，需换方向再探。';
const planned='合成箭矢还需羽毛×3，当前背包无羽毛。需先取得羽毛。';
function plan(spec=collect):GoalPlan {
  return {readyAnnounced:false,steps:[{...spec,verify:null,evidence:null,completedAt:null,state:'pending'}]};
}
it.each([[collect,missed],[make,planned],[make,'合成箭矢并核对库存。仍需合成。'],
  [{do:'Craft paper',judgment:'craft paper and verify inventory'},'Materials found, but did not craft the paper.']] as const)
('a production shortfall cannot certify a declared output, including after rehydration', (spec,note)=>{
  const p=plan(spec), step=p.steps[0]!;
  expect(recordGoalJudgment(p,1,note,11)).toMatchObject({ok:false,incomplete:true});
  expect(step.state).toBe('pending');
  const old={...step,state:'judged' as const,evidence:{note,judgedAt:10},completedAt:10};
  expect(judgmentNeedsReview(old)).toBe(true);
  expect(old.evidence.note).toBe(note);
});
it('later production supersedes an earlier shortage, not vice versa',()=>{
  const gain='后来已合成箭矢 4 支，实际库存 7 支';
  expect(recordGoalJudgment(plan(make),1,planned+gain,43).ok).toBe(true);
  expect(recordGoalJudgment(plan(make),1,gain+'，下一步还需木板×4',43).ok).toBe(true);
  expect(recordGoalJudgment(plan(make),1,gain+'。核对后发现仍需合成。',43).ok).toBe(false);
  expect(recordGoalJudgment(plan(),1,missed+'实际取得羽毛 2 根，仍缺木棍。',43).ok).toBe(true);
  expect(recordGoalJudgment(plan({do:'清点材料',judgment:'确认合成配方与缺口'}),1,planned,43).ok).toBe(true);
  expect(recordGoalJudgment(plan({do:'询问队友是否合成',judgment:make.judgment}),1,planned,43).ok).toBe(true);
});

function sample(at:number, amount:number):EffectSample {
  return {at:new Date(at).toISOString(),target:null,position:null,inventory:{arrow:amount},window:null};
}
function report(skill='craft',target='arrow',before=7,after=11,dimension='minecraft:overworld'){
  const observed=observedEffect(skill,dimension,null,sample(30,before),sample(35,after));
  const decision=stepDecision('ok',undefined,undefined,{unit:'items',completed:4,producedItem:target});
  return {at:36,steps:[{skill,outcome:'ok',observedEffect:observed,decision}]};
}
function running(items:{name:string;count:number}[], synced=true, spec=make, rows=[report()]){
  const goal={slot:1,at:10,revision:2,revisionStartedAt:20,text:'材料',blueprint:null,plan:plan(spec)};
  const bot={game:{dimension:'overworld'}, inventory:{items:()=>items},registry:{itemsByName:{arrow:{},feather:{},stick:{}}}};
  const world=Object.assign(Object.create(MinecraftWorld.prototype),{
    bridge:{bot,invSynced:synced},blueprints:{list:()=>[]},goalTable:()=>({list:[goal]}),
    taskReadouts:new Map(rows.map((x,i)=>[i+1,x])),
    extensionGoalRejection:()=> 'verified-path',
  });
  return {check:(judgment:string)=>world.setGoal({milestone:{slot:1,step:1,judgment}}),goal};
}
it('does not accept empty, stale or unknown inventory even if the note claims a gain',()=>{
  const ok='已取得羽毛，库存 1';
  expect(running([{name:'stick',count:10}],true,collect).check(ok)).toMatch(/验收未通过.*feather.*0/);
  expect(running([{name:'feather',count:10}],false,collect).check(ok)).toMatch(/验收未通过.*未同步/);
});
it('matches the exact fresh product and before/after gain, not existing stock or bystanders',()=>{
  const bag=[{name:'arrow',count:11}], ok='已合成箭矢 4，现有 11';
  const earlier=running(bag);
  earlier.goal.revisionStartedAt=31;
  expect(earlier.check(ok)).toMatch(/验收未通过.*arrow/);
  for (const rows of [[], [report('pickup')],[report('craft','stick')],[report('craft','arrow',11,11)],
    [report('craft','arrow',7,11,'minecraft:other')]]) {
    const current=running(bag,true,make,rows);
    expect(current.check(ok)).toMatch(/验收未通过.*arrow/);
    expect(current.goal.plan.steps[0]!.state).toBe('pending');
  }
  expect(running(bag).check(planned)).toMatch(/验收未通过/);
  const failed=report('craft','arrow',11,11);
  failed.steps[0]!.outcome='fail';
  expect(running(bag,true,make,[report(),failed]).check(ok)).toContain('verified-path');
});

it('reserves one actually acquired item until judgment and avoids a second procurement after production',()=>{
  const registry={feather:{},arrow:{}};
  const g={slot:2,at:9,text:'补给',plan:plan()} as MinecraftGoal;
  const needs=()=>goalRequirements([g],id=>Object.hasOwn(registry,id),()=>undefined,[],[],registry);
  expect(goalMaterialRows(needs(),[{name:'feather',count:2}],[])).toMatchObject([{item:'feather',reserved:1}]);
  expect(recordGoalJudgment(g.plan,1,'刚取得羽毛×2，核实入包',50).ok).toBe(true);
  expect(needs()).toEqual([]);
  g.plan=plan(make);
  expect(needs()).toEqual([]);
});

it('does not spend a fresh gain twice and leaves unrelated outputs independent',()=>{
  const world=running([{name:'arrow',count:11}]);
  const copy={...world.goal.plan.steps[0]!,state:'judged' as const, completedAt:42,
    evidence:{note:'已合成箭矢 4 支，现有 11',judgedAt:42}};
  world.goal.plan.steps.push(copy);
  expect(world.check('已合成箭矢 4 支，现有 11')).toMatch(/验收未通过.*arrow/);
  world.goal.plan.steps[1]={...copy,...collect};
  expect(world.check('已合成箭矢 4 支，现有 11')).toContain('verified-path');
});

it('retains revision time and contradictory historical evidence across save/load without mutating the goal',()=>{
  const scope={realm:'example:test',account:'test',agent:'agent'};
  const g={slot:1,at:9,realTime:new Date(9).toISOString(),day:1,blueprint:null,text:'采集',
    plan:plan(),revision:2,revisionStartedAt:11} as MinecraftGoal;
  Object.assign(g.plan.steps[0]!,{state:'judged',completedAt:13,evidence:{judgedAt:13,note:missed}});
  const doc=createGoalCheckpoint(scope,[g],15);
  const [result]=restoreGoalCheckpoint(doc,scope);
  expect(result?.revisionStartedAt).toBe(11);
  expect(judgmentNeedsReview(result!.plan.steps[0]!)).toBe(true);
  expect(doc.goals[0]!.plan.steps[0]!.state).toBe('judged');
});

it('requires actual receipt and current stock for a short text inventory acquisition',()=>{
  const claim={do:'拾取箭',judgment:'背包获得 arrow'};
  const check=(count:number, rows:ReturnType<typeof report>[])=>running(
    [{name:'arrow',count}],true,claim,rows).check('确认背包已得到 arrow');
  expect(check(0,[report('take')])).toContain('随身实收 0');
  expect(check(1,[])).toContain('增量回执');
  expect(check(1,[report('take','arrow',0,1)])).toContain('verified-path');
});
