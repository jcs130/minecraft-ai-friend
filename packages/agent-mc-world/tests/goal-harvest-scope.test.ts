import { expect, it } from 'vitest';
import { harvestReportHint } from '../core/goal-output.ts';
import { methodHarness } from './method-harness.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { observedEffect } from '../core/observed-effect.ts';
import { applyGoal, parseGoal, type GoalTable } from '../core/goal-board.ts';

const home='在 (-10,64,20) 附近三块耕地种下小麦并等成熟';
const remote='已收割3块成熟小麦，位置(24,65,-8)、(24,65,-9)、(25,65,-8)，小麦+3、种子+3，已合成面包。';
const local='已收割3块成熟小麦，位置(-10,65,20)、(-10,65,21)、(-10,65,22)，小麦+3。';
const make=(target=home,action='等小麦成熟后收割',judgment='核对收割事件与背包小麦增加')=>({
  text:'种植并收割',target,plan:[{do:action,judgment}],
});

function exercise(target=home,action?:string,criterion?:string) {
  const table:GoalTable={list:[]};
  const op=(args:Record<string,unknown>)=>{
    const q=parseGoal(args);
    if ('error' in q) throw Error(q.error);
    return applyGoal(table,q,{at:50,day:1,realTime:'test'});
  };
  expect(op({add:make(target,action,criterion)})).toContain('这次挂上');
  return {table,record:(judgment:string)=>op({milestone:{slot:1,step:1,judgment}}),done:()=>op({done:1})};
}

it('keeps an anchored field open after offsite harvest even if food was crafted',()=>{
  const t=exercise();
  expect(t.record(remote)).toContain('原田');
  expect(t.table.list[0]!.plan.steps[0]!.state).toBe('pending');
  expect(t.record(local)).toContain('这次登记');
  expect(t.done()).toContain('结案');
  expect(t.table.list).toHaveLength(0);
});

it('rejects the contradictory note again on close after an old checkpoint',()=>{
  const t=exercise();
  t.record(local);
  const e=t.table.list[0]!.plan.steps[0]!.evidence as {note:string};
  e.note=remote;
  expect(t.done()).toContain('reopen');
  expect(t.table.list).toHaveLength(1);
});

it.each([
  ['小麦',undefined],['在 (-10,64,20) 附近或其他农田任选小麦',undefined],
  ['农田 (-10,64,20) 和 (24,65,-8) 两处种小麦',undefined],
  ['在 (-10,64,20) 半径64格内种小麦',undefined],
  [home,'确认收割方式并整理材料'],[home,'收割或取箱均可'],
  [home,'在 (24,65,-8) 收割小麦'],
])('leaves unbound, optional and separately scoped steps alone: %s %s',(target,action)=>{
  expect(exercise(target,action).record(remote)).toContain('这次登记');
});

it('uses explicit plot radii and leaves mixed receipts to the owner',()=>{
  const t=exercise('在 (-10,64,20) 半径3格内种小麦');
  expect(t.record('已收割成熟小麦，位置(-14,65,20)。')).toContain('原田');
  expect(t.record('已收割成熟小麦，位置(-13,65,20)。')).toContain('这次登记');
  expect(exercise().record('已收割小麦，位置(-10,65,20)、(49,65,20)')).toContain('这次登记');
});

it('does not share a harvest between independent named fields',()=>{
  const english=exercise('plant a carrot field near (10,60,12)','harvest carrots','inspect carrots');
  expect(english.record('Harvested carrots at (-62,60,12)')).toContain('原田');
  expect(english.record('Harvested carrots at (10,61,10)')).toContain('这次登记');
});

it('does not treat a delivery point as the harvest site',()=>{
  expect(exercise().record('已收割小麦；送到 (24,65,-8) 的箱子，存入3份。')).toContain('这次登记');
});

it.each(['1.21.1','1.21.11'] as const)('checks the actual local crop receipt before accepting an unlocated claim (%s)',version=>{
  const h=methodHarness(version), w=h.world as any;
  const detach=installWorldIdentity(h.bot as never);
  const world='minecraft:field';
  h.bot._client.emit('login',{worldName:world});
  try {
    expect(w.setGoal({add:make()})).toContain('这次挂上');
    const goal=w.goalTable().list[0];
    const events=w.taskReadouts=new Map();
    function add(skill:string,x:number,dim=world,at=Date.now(),block='wheat',status='ok'){
      const sample=(count:number)=>({at:new Date(at).toISOString(),position:null,window:null,
        target:{name:block,stateId:count+1},inventory:{wheat:count,wheat_seeds:count+1}});
      events.set(events.size,{at,steps:[{skill,outcome:status,observedEffect:
        observedEffect(skill,dim,[x,65,20],sample(0),sample(3))}]});
    }
    const submit=()=>w.setGoal({milestone:{slot:1,step:1,judgment:'已收割3格成熟小麦并补种，包里新增3小麦。'}});
    add('harvest',-10,'minecraft:elsewhere');
    add('harvest',-10,world,goal.at-1);
    add('harvest',-10,world,Date.now(),'wheat','blocked');
    add('take',-10);
    add('harvest',-10,world,Date.now(),'potatoes');
    add('harvest',49);
    const remote=events.get(5);
    const active=structuredClone(goal);
    expect(harvestReportHint([goal],remote,world)).toContain('原田');
    expect(harvestReportHint([goal],remote,'minecraft:elsewhere')).toBeUndefined();
    expect(harvestReportHint([goal,{...goal,slot:2}],remote,world)).toBeUndefined();
    expect(harvestReportHint([{...goal,status:'paused'}],remote,world)).toBeUndefined();
    expect(harvestReportHint([{...goal,revisionStartedAt:remote.at+1}],remote,world)).toBeUndefined();
    expect(goal).toEqual(active);
    w.onTaskReport({...remote,kind:'done',taskId:60,text:'已采收'});
    expect(w.lastFinishedTask.text).toContain('原田');
    expect(submit()).toContain('原田');
    expect(goal.plan.steps[0].state).toBe('pending');
    add('harvest',-11);
    expect(submit()).toContain('这次登记');
    expect(w.setGoal({done:1})).toContain('结案');
  } finally { detach();h.close(); }
});

it('does not count extra seeds, a remote crop or chest contents as the named local wheat yield',()=>{
  const h=methodHarness('1.21.11'),w=h.world as any;
  const detach=installWorldIdentity(h.bot as never);
  const world='minecraft:second_farm';
  h.bot._client.emit('login',{worldName:world});
  try {
    expect(w.setGoal({add:make(home,undefined,'背包净增小麦')})).toContain('这次挂上');
    const reports=w.taskReadouts=new Map();
    const put=(id:number,x:number,n:number,skill='harvest')=>{
      const at=Date.now(),sample=(v:number)=>({at:new Date(at).toISOString(),position:null,window:null,
        target:{name:'wheat',stateId:v+2},inventory:{wheat:v,wheat_seeds:v*4}});
      reports.set(id,{at,steps:[{skill,outcome:'ok',observedEffect:
        observedEffect(skill,world,[x,65,20],sample(0),sample(n))}]});
    };
    const submit=()=>w.setGoal({milestone:{slot:1,step:1,judgment:'已收割，背包净增3小麦'}});
    put(1,-11,1);
    put(2,57,3);
    put(3,-12,3,'take');
    expect(submit()).toContain('实收');
    put(4,-12,2);
    expect(submit()).toContain('这次登记');
  } finally {detach();h.close();}
});
