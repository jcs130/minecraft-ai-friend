import {describe,expect,it} from 'vitest';
import {applyGoal,type GoalOp,type GoalTable,parseGoal} from '../core/goal-board.ts';
import {goalRequirements} from '../core/goal-materials.ts';
import {createGoalCheckpoint,restoreGoalCheckpoint} from '../core/goal-checkpoint.ts';

const scope={realm:'demo',account:'a',agent:'actor'};
const registry={feather:{},stone:{}};
const stamp={realTime:'2026-07-01T00:00:00Z',day:1,at:100};
const target='凑足50根羽毛后与 旅人 确认交付';
const prep={do:'去村边',judgment:'到达村边'};
const give={do:'交付羽毛',judgment:'羽毛当面交接完成'};
function flow(start:string|null=target){
  const table:GoalTable={list:[]};
  const run=(op:GoalOp)=>applyGoal(table,op,stamp,undefined,undefined,undefined,undefined,undefined,undefined,undefined,registry);
  const edit=(op:Record<string,unknown>)=>{
    const parsed=parseGoal(op,table);
    if('error' in parsed)throw Error(parsed.error);
    return run(parsed);
  };
  const change=(fields:Record<string,unknown>)=>edit({revise:{slot:1,expectedRevision:table.list[0]!.revision,
    text:'整备后确认交付',plan:[prep],reason:'调整路线',...fields}});
  const needs=()=>goalRequirements(table.list,id=>Object.hasOwn(registry,id),()=>undefined,[],[],registry);
  edit({add:{text:'准备交货',...(start?{target:start}:{}),plan:[prep,give]}});
  return {table,run,edit,change,needs};
}
describe('an explicit delivery is independent of the current travel subplan',()=>{
  it('survives a route-only rewrite, checkpoint, reworded target and an intermediate milestone',()=>{
    const {table,needs,change,run}=flow();
    expect(needs()).toMatchObject([{item:'feather',required:50}]);
    change({target:'整备完毕并确认羽毛交付'});
    const cp=createGoalCheckpoint(scope,table.list,150);
    table.list=restoreGoalCheckpoint(cp,scope);
    expect(needs()).toMatchObject([{item:'feather',required:50}]);
    const s=table.list[0]!.plan.steps[0]!;
    Object.assign(s,{state:'judged',completedAt:130,evidence:{judgedAt:130,note:'到了，等对方上线'}});
    expect(needs()).toMatchObject([{item:'feather',required:50}]);
    expect(run({kind:'done',slot:1})).toContain('交付');
    expect(table.list).toHaveLength(1);
    change({target:null});
    expect(needs()).toEqual([]);
  });
  it('replaces explicit amounts, allows pausing and releases only on matching handoff evidence',()=>{
    const {table,needs,change}=flow();
    change({target:'备齐30根羽毛并交给旅人',plan:[give]});
    expect(needs()).toMatchObject([{item:'feather',required:30}]);
    const g=table.list[0]!;
    g.status='paused';
    expect(needs()).toEqual([]);
    delete g.status;
    const s=g.plan.steps[0]!;
    for(const note of ['旅人确认收到3根羽毛','旅人确认收到30块石头','旅人尚未收到30根羽毛','预计旅人确认收到30根羽毛']){
      Object.assign(s,{state:'judged',completedAt:130,evidence:{judgedAt:130,note}});
      expect(needs()).toMatchObject([{item:'feather',required:30}]);
    }
    for(const note of ['旅人确认收到30根羽毛','30根羽毛已签收','对方已收到30个minecraft:feather']){
      Object.assign(s,{evidence:{judgedAt:140,note}});
      expect(needs()).toEqual([]);
    }
  });
  it('rejects loose prose, questions, unknown items and corrupted checkpoint data',()=>{
    for(const text of ['上次交付50根羽毛','凑足50根羽毛后是否交付','凑足50根不存在物品后交付','收集50根羽毛后存箱','备齐50根羽毛后不交付','收集50根羽毛后交给对方吗？']){
      const {change,needs}=flow(text);
      expect(needs()).toEqual([]);
      change({target:'确认交货'});
      expect(needs()).toEqual([]);
    }
    const {table}=flow();
    const cp=createGoalCheckpoint(scope,table.list,150);
    Object.assign(cp.goals[0]!,{delivery:{item:'feather',required:-1}});
    expect(()=>restoreGoalCheckpoint(cp,scope)).toThrow();
  });
});
