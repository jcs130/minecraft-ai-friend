import {describe, it, expect} from 'vitest';
import {parseGoal, applyGoal, type GoalTable} from '../core/goal-board.ts';
import {createGoalCheckpoint, restoreGoalCheckpoint} from '../core/goal-checkpoint.ts';
import {goalStockReadings, stockTitleView} from '../core/goal-materials.ts';

const dimension='sandbox:hill';
const path={source:'path',at:[0,60,0],to:[4,62,0],is:'cobblestone',dimension,minCells:5};
const survey={do:'核验圆石路连通',verify:path};
const hunt={do:'寻找鸡群，核对羽毛掉落',judgment:'记录坐标与掉落物'};
const arrow={do:'补齐箭矢来源：实测合成',judgment:'确认箭矢数量变化'};
const text='补齐箭矢和食物。已获得羽毛×3、鸡蛋×1。另核验旧路连通。';
function call(t:GoalTable, op:Record<string,unknown>, world=dimension) {
  const parsed=parseGoal(op,t,world);
  if('error' in parsed) return parsed.error;
  return applyGoal(t,parsed,{at:100,day:null,realTime:'2026-01-01T00:00:00Z'},undefined,undefined,world);
}
function mixed(steps:unknown[]=[survey,hunt,arrow]) {
  const t:GoalTable={list:[]};
  const answer=call(t,{add:{text,target:dimension,plan:steps}});
  expect(t.list,answer).toHaveLength(1);
  return t;
}
const edit={slot:1,expectedRevision:1,text:'白天补箭和食物',plan:[hunt,arrow],reason:'离旧路很远，先补给'};

describe('separate pending inspections from independent work without waiving proof',()=>{
  it('defers only an omitted survey, clears evidence and remains idempotent after a checkpoint',()=>{
    const t=mixed();
    const first=t.list[0]!.plan.steps[0]!;
    first.evidence={observedAt:0,realm:'sandbox',connectionGeneration:1,dimension,verdict:'unknown',results:[]};
    const result=call(t,{revise:edit});
    expect(JSON.parse(result)).toMatchObject({kind:'goal-revision',retainedSurveyStep:3,goalCompleted:false});
    expect(t.list[0]?.criteriaWeakened).not.toBe(true);
    expect(t.list[0]!.plan.steps.map(s=>s.do)).toEqual([hunt.do,arrow.do,survey.do]);
    const scope={realm:'lab',account:'offline:test',agent:'fixture'};
    t.list=restoreGoalCheckpoint(createGoalCheckpoint(scope,t.list),scope);
    expect(t.list[0]!.plan.steps[2]).toMatchObject({verify:[path],state:'pending',evidence:null,completedAt:null});
    expect(call(t,{revise:{...edit,expectedRevision:2}})).toContain('goal-unchanged');
    expect(t.list[0]!.revision).toBe(2);
    call(t,{done:1});
    expect(t.list).toHaveLength(1);
  });
  it('keeps a survey pending when an independent supply step describes a viable route, not a built road',()=>{
    const t=mixed(), old=t.list[0]!;
    old.status='blocked';
    const next={...edit,text:'白天沿可达路线收集物资',plan:[{...hunt,do:'沿安全路线寻找食物'},arrow]};
    for(const doIt of ['沿原路寻找食物','沿可达路线铺设小路','沿可达路线复核石桥','检查后沿可达路线继续']){
      const failed=call(t,{revise:{...next,plan:[{...hunt,do:doIt},arrow]}});
      expect(failed).not.toContain('goal-revision');
      expect(t.list[0]?.revision).toBe(1);
    }
    const reply=call(t,{revise:next});
    expect(JSON.parse(reply)).toMatchObject({kind:'goal-revision',retainedSurveyStep:3,goalCompleted:false});
    expect(old.plan.steps[2]).toMatchObject({verify:[path],state:'pending',evidence:null,completedAt:null});
    expect(old.status).toBe('blocked');
  });
  it('keeps a paused goal paused and never rewrites a plan on a read',()=>{
    const t=mixed();
    t.list[0]!.status='paused';
    expect(JSON.parse(call(t,{revise:edit}))).toMatchObject({status:'paused',retainedSurveyStep:3});
    expect(t.list[0]!.status).toBe('paused');
  });
  it('rejects changes to the check, context or scope, unrelated replacements, and overflowing plans',()=>{
    const t=mixed();
    const original=structuredClone(t);
    for(const e of [{target:null},{target:'elsewhere'},{projectId:'site'},{text:'修建一条路'},
        {plan:[{do:'先去别处',judgment:'确认位置'}]},
        {plan:[hunt,{...survey,verify:{...path,minCells:2}}]},
        {plan:[hunt,{...survey,verify:{...path,is:'dirt'}}]},
        {plan:[hunt,{...survey,verify:{...path,to:[8,61,0]}}]},
        {plan:[hunt,{...survey,verify:undefined,judgment:'自查通过'}]},
        {plan:[hunt,...Array.from({length:11},(_,i)=>({do:'查看地形'+i,judgment:'据实记录'}))]}]) {
      expect(call(t,{revise:{...edit,...e}})).not.toContain('goal-revision');
      expect(t).toEqual(original);
    }
    expect(call(t,{revise:edit},'sandbox:foreign')).toContain('须保留原世界');
    expect(t).toEqual(original);
  });
  it('never moves a walk, construction, bound, dependent, or compound survey step',()=>{
    for(const steps of [[{...survey,verify:{...path,walk:true}},hunt],
      [{...survey,do:'铺设圆石路并核验连通'},hunt],
      [{...survey,id:'route'}, {...hunt,dependsOn:['route']}],
      [{...survey,verify:[path,{source:'block',at:[0,60,0],is:'cobblestone'}]},hunt]]) {
      const t=mixed(steps);
      expect(call(t,{revise:edit})).toContain('须保留原世界');
      expect(t.list[0]?.revision).toBe(1);
    }
  });
});

describe('stock labels select live quantities only for display',()=>{
  const items={arrow:{},feather:{},egg:{}};
  it('projects current output and spent ingredients without reserving them or changing history',()=>{
    const {list}=mixed();
    const before=structuredClone(list);
    expect(goalStockReadings(list,items,undefined,'display')).toEqual([]);
    const bag=new Map([['arrow',4],['egg',1]]);
    const view=goalStockReadings(list,items,bag,'display');
    expect(view).toEqual(expect.arrayContaining([expect.objectContaining({item:'arrow',carried:4}),
      expect.objectContaining({item:'feather',carried:0})]));
    expect(stockTitleView(list,view)(list[0]!).text).toMatch(/^随身.*箭×4.*羽毛×0.*登记时：/u);
    expect(goalStockReadings(list,items,bag).map(r=>r.item)).not.toContain('arrow');
    expect(goalStockReadings(list,items,bag).map(r=>r.item)).not.toContain('feather');
    expect(list).toEqual(before);
  });
  it('avoids credit for an alternative, missing registry entry, stale turn or invalid count',()=>{
    const {list}=mixed();
    for (const [reg,count] of [[{egg:{}},4],[items,-1],[items,0.5]] as const)
      expect(goalStockReadings(list,reg,new Map([['arrow',count]]),'display').map(r=>r.item)).not.toContain('arrow');
    list[0]!.plan.steps.at(-1)!.do='补齐弓或箭矢来源';
    expect(goalStockReadings(list,items,new Map(),'display').map(r=>r.item)).not.toContain('arrow');
    list[0]!.status='paused';
    expect(goalStockReadings(list,items,new Map(),'display')).toEqual([]);
  });
});
