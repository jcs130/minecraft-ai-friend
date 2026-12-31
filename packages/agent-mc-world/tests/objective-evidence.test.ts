import { describe, expect, it } from 'vitest';
import { applyGoal, goalLine, parseGoal, recordedMilestone, type GoalTable } from '../core/goal-board.ts';
import { goalPlanDoneIssue, goalPlanSummary, judgmentNeedsReview, parseGoalPlan,
  recordGoalJudgment, reopenGoalJudgment } from '../core/goal-plan.ts';
import { goalAttention, goalContinuityLine } from '../core/goal-attention.ts';
import { roadPlanIssue } from '../core/goal-path.ts';

const survey={do:'从山脚出发寻找村庄',judgment:'记录已实地探查的位置与附近情况'};
const source={do:'获取羊毛或找到可用羊毛来源',judgment:'核对实际拾取记录或观察到羊毛来源'};
const note='已查看四个山坡，羊毛来源仍缺，第2步待找其他来源';
const text='探访村庄，解决织布的原材料供应。';
function board() {
  const table:GoalTable={list:[]};
  const op=parseGoal({add:{text,plan:[survey,source]}},table);
  if ('error' in op) throw Error(op.error);
  applyGoal(table,op,{day:null,at:0,realTime:'2026-01-01T00:00:00Z'});
  const goal=table.list[0]!;
  expect(recordGoalJudgment(goal.plan,1,'已在 (1,60,1) 向北探查，未见村庄',1).ok).toBe(true);
  return goal;
}
describe('a search with alternatives is different from an absence survey',()=>{
  const find={do:'沿北边找到南瓜或村庄来源',judgment:'以实际看到的作物或村庄位置核验'};
  const plan=(first=find)=>{
    const p=parseGoalPlan([first,{do:'带回南瓜',judgment:'观察随身物资'}]);
    if('error' in p)throw Error(p.error);
    return p;
  };
  const missed='探查百余格，未发现村庄或南瓜田；附近箱子无南瓜。下一步继续探查。';
  it.each([missed,'没能找到南瓜，村庄也没找到。','没看见村庄，后来也未见南瓜',
    '没发现南瓜或村庄，打算继续走到找到南瓜为止','先发现了村庄，但核对后实际未发现村庄或南瓜',
  ])('keeps an expressly unfulfilled search pending: %s',note=>{
    const p=plan();
    expect(recordGoalJudgment(p,1,note,2)).toMatchObject({ok:false,incomplete:true});
    expect(goalPlanSummary(p)).toMatchObject({completed:0,next:{do:find.do}});
  });
  it.each(['没发现南瓜，但注意到村庄了','未发现村庄或南瓜，后来看到村庄里有南瓜田。',
    '没发现村庄，南瓜就在 (1,2,3)','在 (1,2,3) 找到村庄，没看到南瓜',
    '先前没看到，最后在河边找到南瓜，未找见铁矿',
  ])('retains positive alternatives and unrelated negatives: %s',note=>{
    expect(recordGoalJudgment(plan(),1,note,2).ok).toBe(true);
  });
  it('does not treat a request to investigate a possibility as a request for a positive result',()=>{
    for(const step of [survey,{...find, judgment:'调查是否找到南瓜或村庄并记录位置'}]){
      expect(recordGoalJudgment(plan(step),1,missed,2).ok).toBe(true);
    }
  });
  it('revalidates a historical negative checkpoint without deleting later independent evidence',()=>{
    const p=plan();
    Object.assign(p.steps[0]!,{state:'judged',completedAt:2,evidence:{judgedAt:2,note:missed}});
    Object.assign(p.steps[1]!,{state:'judged',completedAt:3,evidence:{judgedAt:3,note:'后来在商店收到了南瓜'}});
    const loaded=structuredClone(p);
    expect(judgmentNeedsReview(loaded.steps[0]!)).toBe(true);
    expect(goalPlanSummary(loaded)).toMatchObject({completed:0,next:{do:find.do}});
    expect(goalPlanDoneIssue(loaded)).toContain('reopen');
    expect(loaded).toEqual(p);
  });
  it('handles an explicit English objective',()=>{
    const p=plan({do:'Find a village or pumpkin',judgment:'Record the observed location'});
    expect(recordGoalJudgment(p,1,'Did not find a pumpkin or village. Continuing east.',1).ok).toBe(false);
    expect(recordGoalJudgment(p,1,'No pumpkin, but found a village near (2, 70, 4).',2).ok).toBe(true);
  });
});

describe('goal evidence survives saving and restoring',()=>{
  it('credits a completed inspection but not its missing output',()=>{
    const goal=board(), plan=goal.plan;
    expect(recordGoalJudgment(plan,2,note,2)).toMatchObject({ok:false,incomplete:true});
    expect(goalPlanSummary(plan)).toMatchObject({completed:1,total:2});
    expect(plan.steps[1]!.state).toBe('pending');
    expect(goalLine(goal)).toContain('1/2（含自评1）');
    // An older writer already accepted the same negative evidence.
    Object.assign(plan.steps[1]!,{state:'judged',completedAt:2,evidence:{judgedAt:2,note}});
    plan.readyAnnounced=true;
    const copy=structuredClone(goal);
    const read=copy.plan;
    expect(judgmentNeedsReview(read.steps[1]!)).toBe(true);
    expect(goalPlanSummary(read)).toMatchObject({completed:1,next:{do:source.do}});
    expect(goalPlanDoneIssue(read)).toContain('reopen');
    expect(recordedMilestone(copy,{kind:'milestone',slot:copy.slot,step:2,judgment:note})).toBeUndefined();
    expect(goalLine(copy)).not.toContain('2/2');
    expect(read.steps[1]!.evidence).toMatchObject({note});
    expect(reopenGoalJudgment(read,2).ok).toBe(true);
    expect(recordGoalJudgment(read,2,'羊毛来源仍缺，后来已找到羊毛来源，圈里有两只羊',3).ok).toBe(true);
    expect(goalLine(copy)).toContain('实测0 自评2 共2');
    expect(goalLine(copy)).not.toContain('2/2');
  });
  it.each(['羊毛来源未知','未找到羊毛来源','山脚没有发现羊毛来源','已找到羊毛来源，但核对后羊毛来源仍未确认'])(
    'checks the final result for the requested subject: %s', evidence=>{
      expect(recordGoalJudgment(board().plan,2,evidence,2).ok).toBe(false);
    });
  it.each(['羊毛来源已确认，铁矿来源仍缺','羊毛来源仍缺，随后已拾取羊毛×1','已找到羊毛来源，下一步需查燃料来源'])(
    'respects explicit alternatives and unrelated shortages: %s', evidence=>{
      expect(recordGoalJudgment(board().plan,2,evidence,2).ok).toBe(true);
    });
  it('permits a stated absence for a presence/absence survey',()=>{
    const plan=parseGoalPlan([{do:'踏勘',judgment:'确认是否找到羊毛来源'}]);
    if ('error' in plan) throw Error(plan.error);
    expect(recordGoalJudgment(plan,1,'羊毛来源仍缺',2).ok).toBe(true);
  });
});

it('does not import a closed project from a historical aside into a separate objective',()=>{
  const plan=parseGoalPlan([survey,source]);
  if ('error' in plan) throw Error(plan.error);
  expect(roadPlanIssue(text+'修路已完成。继续向北寻找村庄。',plan)).toBeUndefined();
  expect(roadPlanIssue(text+'原圆石路已验收结案；另找食物。',plan)).toBeUndefined();
  expect(roadPlanIssue('修路已完成。',plan)).toBeTruthy();
  expect(roadPlanIssue(text+'修路已完成。继续铺设到河岸的小径。',plan)).toBeTruthy();
  expect(roadPlanIssue(text+'修路已完成但还要铺新路',plan)).toBeTruthy();
  const real=parseGoalPlan([{do:'从山脚铺设连通村庄的道路',judgment:'检查是否连通'}]);
  if ('error' in real) throw Error(real.error);
  expect(roadPlanIssue(text+'修路已完成。',real)).toBeTruthy();
});

it('keeps a dedicated walk independent from an inherited mixed prerequisite through handoffs',()=>{
  const dimension='test:foothill';
  const table:GoalTable={list:[]};
  const road={source:'path',at:[1,70,9],to:[6,72,9],dimension,is:'stone',minCells:6};
  let at=0;
  const command=(value:Record<string,unknown>)=>{
    const op=parseGoal(value,table,dimension);
    if ('error' in op) throw Error(op.error);
    return applyGoal(table,op,{at:++at,day:null,realTime:'2026-01-01T00:00:00Z'},undefined,undefined,dimension);
  };
  const previous={add:{text:'采集食物',plan:[{do:'复核来路',verify:road},survey]}};
  const audit={add:{text:'从山下验走到码头',plan:[{do:'沿已登记的步道逐格走完全程',verify:{...road,walk:true}}]}};
  expect(command(previous)).not.toContain('失败');
  const older=structuredClone(table.list[0]!);
  expect(command(previous)).toContain('勿重复建项');
  expect(command({add:{...audit.add,text:'修建通往码头的小径'}})).toContain('勿重复建项');
  for (const change of [{minCells:5},{is:'dirt'},{walk:false}]) {
    const step={...audit.add.plan[0]!,verify:{...road,walk:true,...change}};
    expect(command({add:{...audit.add,plan:[step]}})).toContain('勿重复建项');
  }
  expect(command(audit)).not.toContain('失败');
  expect(command(audit)).toContain('勿重复建项');
  expect(table.list).toHaveLength(2);
  expect(table.list[0]).toEqual(older);
  for (let i=0;i<3;i++) {
    const sample=structuredClone(table.list);
    const card=goalContinuityLine(goalAttention(sample,at+i));
    expect(card).toContain('[1,70,9]→[6,72,9]');
    expect(card).toContain('脚位 [1,71,9]');
    expect(card).toContain('follow_route');
    expect(card).not.toContain('mc_blueprint plan');
  }
  const read=command({});
  expect(read).toContain('已绑定的 blueprint');
  expect(goalPlanDoneIssue(table.list[1]!.plan)).toBeTruthy();
  expect(command({add:{text:'到海边看日落',plan:[survey]}})).not.toContain('失败');
  expect(command({revise:{slot:3,expectedRevision:1,text:'到海边看日落',plan:previous.add.plan}})).toContain('两端已在 #1');
  expect(table.list[2]!.revision).toBe(1);
  expect(table.list[0]).toEqual(older);
});

it.each(['done','drop'])('never mixes a %s receipt with a pending closure cue', kind=>{
  const g=board(), table:GoalTable={list:[g]};
  expect(recordGoalJudgment(g.plan,2,'羊毛来源已确认，圈里有两只羊',3).ok).toBe(true);
  const op=parseGoal({[kind]:g.slot},table);
  if ('error' in op) throw Error(op.error);
  const receipt=applyGoal(table,op,{at:10000,day:null,realTime:'2026-01-01T00:00:00Z'});
  expect(table.list).toHaveLength(0);
  expect(receipt).toContain('实测0 自评2 共2');
  expect(receipt).not.toMatch(/待结案核验|2\/2/);
});
