import { expect, it } from 'vitest';
import { applyGoal, parseGoal, type GoalTable } from '../core/goal-board.ts';
import { currentExploration, recordExploration, wantsExploration } from '../core/goal-exploration.ts';
import { goalPlanSummary, judgmentNeedsReview } from '../core/goal-plan.ts';
import { MinecraftWorld } from '../core/world.ts';
import { observedEffect } from '../core/observed-effect.ts';
import { stepDecision } from '../core/step-decision.ts';

const map = 'minecraft:overworld';
const mine = '找到红石矿并采集，或合成指南针';
const bad = '已采到铜矿入库粗铜，符合“找到红石矿并采集，或合成指南针”的放宽核验条件。';
const item = (name:string, id:number) => ({name,id});
const items = [item('redstone',0), item('raw_copper',1), item('compass',2), item('redstone_ore',3),
  item('deepslate_redstone_ore',4), item('copper_ore',5), item('clock',6),item('raw_iron',7),item('iron_ore',8)];
const blocks = [{id:0,name:'redstone_ore', drops:[0]}, {id:1,name:'deepslate_redstone_ore', drops:[0]},
  {id:2,name:'copper_ore',drops:[1]},{id:3,name:'iron_ore',drops:[{drop:7}]}];
const registry = {itemsByName:Object.fromEntries(items.map(x=>[x.name,x])),items,blocks,
  blocksByName:Object.fromEntries(blocks.map(x=>[x.name,x]))};
function setup(judgment=mine) {
  const table:GoalTable={list:[]};
  const plan=[{do:'记录沿途地标',judgment:'到访一个新群系并记录'}, {do:'去下一个采集点',judgment}];
  const run=(input:Record<string,unknown>)=>{
    const command=parseGoal(input,table,map);
    if ('error' in command) throw Error(command.error);
    return applyGoal(table,command,{at:10,realTime:'test',day:null},undefined,undefined,map);
  };
  run({add:{text:'探索新地形并备料',plan}});
  const goal=table.list[0]!;
  const mark=(label:string)=>recordExploration(goal,[{world:map,label,source:'native-biome',at:[1,60,4],observer:[1,60,4],seenAt:11}]);
  const first=mark('forest')[0]!;
  run({milestone:{slot:1,step:1,judgment:'已在图中记录森林',evidenceId:first.id}});
  expect(goalPlanSummary(goal.plan).completed).toBe(1);
  return {goal,mark,run};
}
function row(skill='harvest',gain='redstone',ore='redstone_ore',dimension=map,n=5,recipe='compass') {
  const at=(ms:number)=>new Date(ms).toISOString();
  const start={at:at(20),position:null,inventory:{[gain]:3},target:ore?{name:ore,stateId:1}:null};
  const end={at:at(25),position:null,inventory:{[gain]:3+n},target:ore?{name:'air',stateId:0}:null};
  const effect=observedEffect(skill,dimension,ore?[1,30,1]:null,start,end);
  const decision=stepDecision('ok',undefined,undefined,{unit:'items',completed:n,producedItem:recipe});
  return {at:26,steps:[{skill,outcome:'ok',observedEffect:effect,decision}]};
}
function attempt(reports:ReturnType<typeof row>[], note='已采出红石粉 5 个', criterion=mine, since=12) {
  const {goal}=setup(criterion);
  goal.revisionStartedAt=since;
  const bot={game:{dimension:'overworld'},registry,inventory:{items:()=>items.map(i=>({...i,count:12}))}};
  const world=Object.assign(Object.create(MinecraftWorld.prototype),{
    bridge:{bot,invSynced:true},blueprints:{list:()=>[]},goalTable:()=>({list:[goal]}),
    taskReadouts:new Map(reports.map((x,i)=>[i+1,x])),extensionGoalRejection:()=> 'verified-path',
  });
  const answer=world.setGoal({milestone:{slot:1,step:2,judgment:note}});
  return answer.endsWith('verified-path') ? 'verified-path' : answer;
}

it('keeps a genuine sighting on its own step, never on the production step of a mixed itinerary',()=>{
  const {goal,mark,run}=setup();
  expect(wantsExploration(goal)).toBe(false);
  expect(mark('river')).toEqual([]);
  expect(currentExploration(goal,map)).toEqual([]);
  expect(run({milestone:{slot:1,step:2,judgment:bad}})).toContain('没登记');
  expect(goalPlanSummary(goal.plan).completed).toBe(1);
  expect(goal.exploration).toHaveLength(1);
});
it('does not silently certify a historical waiver with a biome observation',()=>{
  const {goal}=setup();
  const old={...goal.plan.steps[1]!,state:'judged' as const,completedAt:25,
    evidence:{judgedAt:25,note:bad,observation:goal.exploration![0]!}};
  expect(judgmentNeedsReview(old)).toBe(true);
  expect(old.evidence.note).toBe(bad);
});
it('accepts actual mined drops (including deep ores), silk touch, or the alternative recipe',()=>{
  expect(attempt([row()])).toBe('verified-path');
  expect(attempt([row('harvest','redstone','deepslate_redstone_ore')])).toBe('verified-path');
  expect(attempt([row('harvest','redstone_ore')],'采到红石矿石 1 块')).toBe('verified-path');
  expect(attempt([row('craft','compass','')],'已合成指南针 1 个')).toBe('verified-path');
  expect(attempt([row('dig','raw_iron','iron_ore')],'已挖到粗铁','开采铁矿石或制作钟表')).toBe('verified-path');
});
it('ignores a quoted criterion, unrelated gains, chest transfers, stale inventory and mismatched recipes',()=>{
  for(const reports of [[],[row('harvest','raw_copper','copper_ore')],[row('take')],[row('harvest','redstone','copper_ore')],
    [row('craft','compass','',map,1,'clock')],[row('harvest','redstone','redstone_ore',map,0)],
    [row('harvest','redstone','redstone_ore','minecraft:another')]]) {
    expect(attempt(reports)).toMatch(/验收未通过.*开采入包/);
  }
  expect(attempt([row()],bad)).toMatch(/验收未通过/);
  expect(attempt([row('harvest','raw_copper','copper_ore')],bad)).toMatch(/验收未通过/);
  expect(attempt([row()],'已取得红石',mine,24)).toMatch(/验收未通过/);
});
it('rejects future or failed receipts and lit state changes without an ore break',()=>{
  const future=row(), failed=row(), lit=row();
  future.at=Date.now()+86400000;
  failed.steps[0]!.outcome='fail';
  lit.steps[0]!.observedEffect.after.target={name:'redstone_ore',stateId:2};
  expect(attempt([future,failed,lit])).toMatch(/验收未通过.*开采入包/);
});
it('matches either order in an explicit item-ID criterion and preserves independent local judgments',()=>{
  const criterion='craft compass or mine redstone_ore';
  expect(attempt([row('harvest','raw_copper','copper_ore')],'Mined copper',criterion)).toMatch(/验收未通过/);
  expect(attempt([row()],'Mined redstone',criterion)).toBe('verified-path');
  const other=setup('到访另一处群系并记录');
  expect(other.mark('river')).toHaveLength(1);
  expect(currentExploration(other.goal,map)).toHaveLength(1);
});
it('keeps surveys, optional attempts and unknown recipes open for human judgment',()=>{
  for(const s of ['确认是否找到红石矿并采集','找到红石矿并采集或记录缺口','找到铜矿并采集，或合成神秘物品','找到铁矿石或铜矿石的位置']) {
    expect(attempt([],'记录了沿途所见',s)).toBe('verified-path');
  }
});