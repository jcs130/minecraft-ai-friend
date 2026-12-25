import {describe,expect,it} from 'vitest';
import {applyGoal,type GoalOp,type GoalTable,parseGoal} from '../core/goal-board.ts';
import {pendingRecipientHold} from '../core/goal-delivery.ts';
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

describe('checked stock while waiting for a handoff',()=>{
  function reserve(action:string, item='feather') {
    const {table}=flow(null);
    const g=table.list[0]!;
    g.status='blocked';
    const checked=(id:string,n:number)=>({do:'核对库存',state:'verified',verify:[{source:'inventory',item:id,count:{op:'>=',n}}],
      evidence:{verdict:'ok'},completedAt:100,judgment:null});
    g.plan.steps=[checked(item,40),checked('stone',30),{...give,do:action,state:'pending',verify:null,evidence:null,completedAt:null}] as typeof g.plan.steps;
    const floor=(view:'supply'|'reserve'='reserve')=>goalRequirements([g],id=>Object.hasOwn(registry,id),()=>undefined,[],[],registry,view);
    return {floor,g};
  }
  it('protects only the named item during an offline wait, without soliciting another harvest',()=>{
    const {floor,g}=reserve('与 旅人 确认羽毛交接');
    expect(floor()).toEqual([{item:'feather',required:40,slots:[1]}]);
    expect(floor('supply')).toEqual([]);
    g.status='paused';
    expect(floor()).toEqual([]);
    g.status='active';
    Object.assign(g.plan.steps[2]!,{state:'judged',evidence:{note:'旅人已当面签收40根羽毛，交付完成'}});
    expect(floor()).toEqual([]);
  });
  it.each(['交付羽毛','deliver minecraft:feather','hand over feather'])('matches an exact item in %s',action=>{
    expect(reserve(action).floor()).toMatchObject([{item:'feather',required:40}]);
  });
  it.each(['不交付羽毛','取消羽毛交接','是否交付羽毛','羽毛箱交接','让旅人确认铁羽毛交接','交付羽毛笔','交付地图','deliver feather_book','等旅人上线'])('does not infer a binding from %s',action=>{
    expect(reserve(action).floor()).toEqual([]);
  });
  it('waits for a specific absent recipient only with the final measured stock in the bag',()=>{
    const {g}=reserve('与 Example_2 上线确认并当面交付羽毛');
    g.status='active';
    const hold=(count=40,online={},seen: {kind:string;name:string;visible:boolean}[]=[]) =>
      pendingRecipientHold(g,registry,[{name:'feather',count}],online,seen);
    const before=JSON.stringify(g);
    expect(hold()).toContain('保留物资');
    expect(hold(40,{Example_21:{}})).toBeTruthy();
    expect(hold(40,{example_2:{}})).toBeUndefined();
    expect(hold(40,{},[{kind:'player',visible:true,name:'Example_2'}])).toBeUndefined();
    expect(hold(39)).toBeUndefined();
    expect(JSON.stringify(g)).toBe(before);
    g.text='留在这里原地等';
    expect(hold()).toBeUndefined();
    g.text='保留原单';
    g.plan.steps[2]!.do='与 Example_2 商量交付羽毛';
    expect(hold()).toBeUndefined();
    g.plan.steps[2]!.do='与 Example_2 上线确认并当面交付羽毛';
    g.plan.steps[1]!.state='pending';
    expect(hold()).toBeUndefined();
  });
  it('keeps a pending measured delivery through a block and recheck, without claiming any quantity',()=>{
    const {floor,g}=reserve('与旅人上线确认并当面交付羽毛');
    Object.assign(g.plan.steps[0]!,{state:'pending',evidence:{verdict:'bad'},completedAt:null});
    const hold=()=>goalRequirements([g],id=>Object.hasOwn(registry,id),()=>[],['hut'],
      [{item:'stone',need:8}],registry,'handoff');
    expect(floor()).toEqual([{item:'feather',required:40,slots:[1]}]);
    expect(hold()).toEqual(floor());
    expect(floor('supply')).toEqual([]);
    g.status='active';
    g.plan.steps[0]!.evidence=null;
    expect(hold()).toMatchObject([{item:'feather',required:40}]);
    g.status='paused';
    expect(hold()).toEqual([]);
    g.status='active';
    g.blueprint='hut';
    expect(hold()).toEqual([]);
  });
  it('requires evidence for a verified check; a title, an upper bound and a future check do not count',()=>{
    const {floor,g}=reserve('交付羽毛');
    const t=g.plan.steps[0]!;
    t.evidence=null;
    expect(floor()).toEqual([]);
    const prior=reserve('交付羽毛');
    Object.assign(prior.g.plan.steps[0]!.verify![0]!,{count:{op:'<=',n:25}});
    expect(prior.floor()).toEqual([]);
    const future=reserve('交付羽毛');
    future.g.plan.steps.reverse();
    expect(future.floor()).toEqual([]);
  });
});
