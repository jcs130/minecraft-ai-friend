import {expect, it} from 'vitest';
import {goalAttention, goalContinuityLine} from '../core/goal-attention.ts';
import {applyGoal, parseGoal, type GoalTable} from '../core/goal-board.ts';
import {createGoalCheckpoint,restoreGoalCheckpoint} from '../core/goal-checkpoint.ts';
import {methodHarness} from './method-harness.ts';

const plan = [{do:'先盘点',judgment:'现场记录'}, {do:'送到工地',judgment:'对方确认'}];
const text = '备料 hut-v3 蓝图材料（木板62、原木53、圆石88）';
const other = '小屋备料：hut-v3 蓝图所需材料（原木53、木板62、圆石88），另带工具';
const scope = {realm:'test',account:'account',agent:'fixture'};
it('checks fresh conditions on query without advancing or selecting held work', () => {
  const h = methodHarness('1.21.1');
  try {
    const w = h.world as any;
    const step = {do:'Recover',verify:{source:'status',field:'health',equals:'>=15'}};
    h.bot.health = 8;
    w.setGoal({add:{text:'Recover',plan:[step]}});
    w.setGoal({block:{slot:1,step:'Recover',reason:'Await recovery'}});
    const held = structuredClone(w.goalTable().list[0]);
    expect(held).toMatchObject({status:'blocked',plan:{steps:[{state:'pending',evidence:{verdict:'bad'}}]}});
    expect(w.setGoal({})).not.toContain('所列条件当前符合');
    h.bot.health = 20;
    expect(w.setGoal({})).toContain('所列条件当前符合');
    expect(w.coordinateGoalPlans(true).join('')).toContain('核实原阻碍');
    expect(w.coordinateGoalPlans(true)).toEqual([]);
    h.bot.health = 8;
    expect(w.coordinateGoalPlans(true)).toEqual([]);
    h.bot.health = 20;
    expect(w.coordinateGoalPlans(true)).toHaveLength(1);
    expect(w.goalTable().list[0]).toEqual(held);
    expect(w.sceneGoals(null,Date.now()).first).toBeUndefined();
    w.setGoal({resume:1});
    expect(w.goalTable().list[0].plan.steps[0].state).toBe('verified');
    expect(h.exec.status().running).toBeNull();
  } finally { h.close(); }
});
function send(table:GoalTable, args:Record<string,unknown>, at:number) {
  const op = parseGoal(args,table);
  if ('error' in op) throw Error(op.error);
  return applyGoal(table,op,{day:null,realTime:new Date(at).toISOString(),at});
}
it('catches the same unbound supply list after reordering; location, projects and quantities are significant',()=>{
  const t:GoalTable={list:[]};
  send(t,{add:{text,plan}},1000);
  expect(parseGoal({add:{text:other,kind:'quest',plan}},t)).toMatchObject({error:expect.stringContaining('#1 v1')});
  for (const entry of [{siteId:'two'}, {projectId:'hut-2'}, {text:other.replace('62','63')},
    {text:other.replace('hut-v3','hut-v4')}, {text:other+' (-28, 16, 34)'}])
    expect(parseGoal({add:{text:other,plan,...entry}},t)).toMatchObject({kind:'add'});
  expect(t.list).toHaveLength(1);
});
it('keeps recent progress before new or rewritten goals and fits all five slots into a handoff',()=>{
  const t:GoalTable={list:[]};
  for(let i=1;i<=5;i++) send(t,{add:{text:'长标题'.repeat(45)+i,plan}},1000+i);
  send(t,{block:{slot:1,reason:'等候材料'}},1100);
  send(t,{pause:2},1101);
  send(t,{milestone:{slot:3,step:1,judgment:'盘点有32个原木'}},1102);
  send(t,{revise:{slot:5,expectedRevision:1,text:'新说明',plan,reason:'更新材料表'}},1103);
  expect(t.list[4].lastProgressAt).toBe(1005);
  const line=goalContinuityLine(goalAttention(t.list,1104)).slice(0,265);
  expect(line).toContain('目标:#3');expect(line).toContain('下一步:送到工地');
  for (let i=1;i<=5;i++) expect(line).toContain('#'+i+' v');
  expect(line).toContain('等候材料');
  send(t,{resume:2},1105);
  expect(goalAttention(t.list,1106).first?.slot).toBe(2);
});
it('revision of a blocked plan does not unlock it or inherit a completion; preserve the hold through checkpoint',()=>{
  const t:GoalTable={list:[]};
  send(t,{add:{text,plan}},1000);
  send(t,{block:{slot:1,reason:'上次已结束'}},1010);
  const result=send(t,{revise:{slot:1,expectedRevision:1,text:'再试一次',plan,reason:'新的场次'}},1020);
  expect(JSON.parse(result)).toMatchObject({status:'blocked',previousBlocker:'上次已结束',goalCompleted:false});
  const restored={list:restoreGoalCheckpoint(createGoalCheckpoint(scope,t.list),scope)};
  const focus=goalAttention(restored.list,1030);
  expect(focus.first).toBeUndefined();
  expect(goalContinuityLine(focus)).toContain('旧阻塞待核实');
  send(restored,{resume:1},1040);
  expect(restored.list[0].recheckHold).toBeUndefined();
  expect(restoreGoalCheckpoint(createGoalCheckpoint(scope,restored.list),scope)[0].resumedAt).toBe(1040);
});
it('marks a stale revision as failed on the real goal tool boundary',()=>{
  const h=methodHarness('1.21.1');
  try {
    const w=h.world as any;
    w.setGoal({add:{text,plan}});
    const result=w.goalClosure({revise:{slot:1,expectedRevision:5,text,plan,reason:'update'}});
    expect(result).toMatchObject({failed:true,text:expect.stringContaining('未修订')});
    expect(w.goalTable().list[0].revision).toBe(1);
  }finally {h.close();}
});

it('announces retained pause at the front of a revision without changing focus until resume',()=>{
  const t:GoalTable={list:[]};
  send(t,{add:{text,plan}},1000);
  send(t,{pause:1},1010);
  send(t,{add:{text:'检查河边小屋',plan}},1020);
  const change=send(t,{revise:{slot:1,expectedRevision:1,text:'沿原路线送到仓库',plan,reason:'收到位置'}},1030);
  expect(JSON.parse(change)).toMatchObject({slot:1,revision:2,status:'paused',goalCompleted:false});
  expect(JSON.parse(change).next).toContain('{"resume":1}');
  expect(change.slice(0,250)).toContain('仍暂停');
  expect(goalAttention(t.list,1031).first?.slot).toBe(2);
  send(t,{resume:1},1040);
  expect(goalAttention(t.list,1041).first?.slot).toBe(1);
});

it('does not call an unchanged hold a newly registered, temporary goal',()=>{
  const table:GoalTable={list:[]};
  send(table,{add:{text,plan}},1000);
  for(const [op,reason] of [['block','原料未找到'],['pause','暂缓']] as const) {
    const args={[op]:{slot:1,reason}};
    send(table,args,1050);
    const previous=structuredClone(table.list);
    const again=send(table,args,3100);
    expect(again).toContain('未更改');
    expect(again).not.toContain('临时登记');
    expect(table.list).toEqual(previous);
  }
});
