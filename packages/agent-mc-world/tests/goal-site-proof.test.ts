import { expect, it } from 'vitest';
import {
  goalPlanDoneIssue, goalPlanSummary, recordGoalJudgment, reopenGoalJudgment, type GoalPlan,
} from '../core/goal-plan.ts';
import { createGoalCheckpoint, restoreGoalCheckpoint } from '../core/goal-checkpoint.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { netYieldAction, observedNetYield } from '../core/goal-output.ts';
import { observedEffect } from '../core/observed-effect.ts';
import { methodHarness } from './method-harness.ts';

const move = '将灯笼送到南岸码头并放置';
const check = '在码头看到自己放置的灯笼';
const staged = '山路受阻，灯笼已留在山坡平台 (10,70,20)。码头在 (40,65,130)，直线114格，需另找干路。';
const installed = '已送达码头，在码头放置了灯笼 (40,65,130)，现场已核对。';

function plan(instruction = move, judgment = check): GoalPlan {
  return { readyAnnounced: false, steps: [
    {do: instruction, judgment, state:'pending', verify:null, evidence:null, completedAt:null},
  ] };
}

it.each([
  [move, staged],
  [move, '码头位于 [4,20,200]，灯笼暂存在驿站 [18,20,16]，仍需绕路。'],
  ['运至北岸并安装照明', '灯具暂放在中途站 [1,2,3]，目的地是 [90,5,8]，仍需绕路前往。'],
  ['将工作台搬到基地再摆放', '工作台已放在临时站，还没有送到基地。'],
  ['Carry the lantern to the dock and install it', 'Left at camp (0,62,0). Dock (0,62,80) still needs another route.'],
])('keeps an unfinished delivery and placement open: %s', (instruction, note) => {
  const p = plan(instruction);
  expect(recordGoalJudgment(p,1,note,5)).toMatchObject({ok:false, incomplete:true});
  expect(goalPlanSummary(p).completed).toBe(0);
  expect(p.steps[0]?.evidence).toBeNull();
  expect(recordGoalJudgment(p,1,installed,6)).toMatchObject({ok:true,completed:1});
});

it.each([
  [move, check, installed],
  [move, check, '灯笼已送到码头并安装，另一批木料还没送到。'],
  [move, check, '灯笼留在码头 (0,90,0)，目的地坐标是 (0,90,0)。回程需绕路。'],
  [move, check, staged + '后来已绕路送达码头并安装。'],
  [move, check, '从 (0,62,0) 运到 (0,62,80)，已在码头放置。回程还要绕路。'],
  [move, check, '码头顶层在 (10,66,20)，已放在 (10,66,20)，仍需绕路回营。'],
  ['调查哪条路能送到码头并放置灯笼', '确认是否能施工', staged],
  ['做一盏灯笼', '核对产出', staged],
  [move, '抵达码头或在中途暂存', staged],
  [move, check, '有灯笼留在中途 (3,2,1)，另一个已送达，安装在码头 (4,5,6)。'],
  [move, check, '灯笼放在码头 [5,30,9]，前往另一个营地 [100,30,9] 需另找干路。'],
])('does not mistake a survey, fallback or resolved route for missing work: %s / %s / %s',
  (instruction, criterion, note) => {
    const p = plan(instruction,criterion);
    expect(recordGoalJudgment(p,1,note,5)).toMatchObject({ok:true});
    expect(goalPlanDoneIssue(p)).toBeNull();
  });

it('rechecks a historical entry without mutating it or unlocking its dependent step', () => {
  const p = plan();
  Object.assign(p.steps[0]!, {id:'a',state:'judged',evidence:{judgedAt:12,note:staged},completedAt:12});
  p.steps.push({...plan('挂路牌', '确认方向').steps[0]!, id:'b',dependsOn:['a']});
  const before = structuredClone(p);
  expect(goalPlanSummary(p).completed).toBe(0);
  expect(goalPlanDoneIssue(p)).toContain('reopen');
  expect(recordGoalJudgment(p,2,'路牌朝东',13)).toMatchObject({ok:false});
  expect(p).toEqual(before);
  expect(reopenGoalJudgment(p,1)).toMatchObject({ok:true});
  expect(recordGoalJudgment(p,1,installed,14)).toMatchObject({ok:true,completed:1});
  expect(recordGoalJudgment(p,2,'路牌朝东',15)).toMatchObject({ok:true,completed:2});
});

it.each(['1.21.1','1.21.11'] as const)('does not accept the staging site on the live or restored path (%s)', version => {
  const h = methodHarness(version);
  const w = h.world as any;
  try {
    w.setGoal({add:{text:'码头照明',plan:[{do:move,judgment:check}]}});
    expect(w.setGoal({milestone:{slot:1,step:1,judgment:staged}})).toContain('目的地');
    expect(w.setGoal({done:1})).toContain('还不能结案');
    const goal = w.goalTable().list[0];
    Object.assign(goal.plan.steps[0],{state:'judged',completedAt:12,evidence:{note:staged,judgedAt:12}});
    const scope = {realm:'demo',account:'sample',agent:'fixture'};
    const saved = createGoalCheckpoint(scope,w.goalTable().list);
    const resumed = restoreGoalCheckpoint(saved,scope);
    expect(goalPlanDoneIssue(resumed[0]!.plan)).toContain('reopen');
    expect(w.setGoal({done:1})).toContain('reopen');
    expect(w.setGoal({reopen:{slot:1,step:1,reason:'先前只存到中途'}})).toContain('重开');
    expect(w.setGoal({milestone:{slot:1,step:1,judgment:installed}})).toContain('这次登记');
    expect(w.setGoal({done:1})).toContain('结案');
    expect(w.goalTable().list).toHaveLength(0);
  } finally { h.close(); }
});

const field = '收割成熟农作物并补种';
const fieldCheck = '必须有收割实收回执及背包净增';
const pond = '到池边钓鱼';
const pondCheck = '须核对本人浮标及鱼获净增';
const yielded = '背包净增 2 份，确认已收获';
it.each([
  [field, fieldCheck, '作物未成熟，留根等长高再收'],
  [field, fieldCheck, '走到水边 (15,64,50)，补种后随身减少 1'],
  [field, fieldCheck, '背包净增 0，有 6 份以前的收成'],
  [field, fieldCheck, '入箱种子×2，下一步要收割'],
  [pond, pondCheck, '试了 30 秒未咬钩，换个岸边'],
  [pond, pondCheck, '鱼竿耐久降低 1，鱼获净增 0'],
  [pond, pondCheck, '取出两条熟鱼，背包有食物了'],
  ['Fish at the pond', 'Require a net gain in catch', 'No bites, will try a different shore'],
])('explicit yield is required on both paths: %s / %s / %s', (instruction, criterion, note) => {
  const p = plan(instruction, criterion);
  expect(recordGoalJudgment(p,1,note,5)).toMatchObject({ok:false, incomplete:true});
  Object.assign(p.steps[0]!, {state:'judged',completedAt:12,evidence:{note,judgedAt:12}});
  expect(goalPlanSummary(p).completed).toBe(0);
  expect(goalPlanDoneIssue(p)).toContain('reopen');
  expect(reopenGoalJudgment(p,1)).toMatchObject({ok:true});
  expect(recordGoalJudgment(p,1,yielded,14)).toMatchObject({ok:true});
});

it.each([
  [field, fieldCheck, '收成后背包 0 → 2，留种一份'],
  [field, fieldCheck, '收割实收甜菜×3'],
  [pond, pondCheck, '换位置后钓上来鳕鱼×1，确认入包'],
  [pond, pondCheck, '上一次无咬钩，换处下竿后鱼获净增 1'],
  [pond, '核对是否有鱼获净增', '一竿没钓到东西'],
  [field, '只看长势，不要求背包净增', '尚未成熟，等长高再收'],
  ['Check fishing conditions','Check whether there is a net inventory gain','No bites'],
  ['Fish at the pond','Require a net gain in catch','Net gain: 2 cod'],
])('preserves measured results and absence surveys: %s / %s / %s', (instruction, criterion, note) => {
  expect(recordGoalJudgment(plan(instruction,criterion),1,note,5)).toMatchObject({ok:true});
});

it.each(['1.21.1','1.21.11'] as const)('binds requested net yield to a matching current-world action (%s)', async version => {
  const h = methodHarness(version);
  const w = h.world as any;
  const detach = installWorldIdentity(h.bot as never);
  const key = 'minecraft:pond';
  h.bot._client.emit('login',{worldName:key});
  try {
    w.setGoal({add:{text:'收获自己的鱼', plan:[{do:pond,judgment:pondCheck},{do:pond,judgment:pondCheck}]}});
    const g = w.goalTable().list[0];
    const attempt = (step: number) => w.setGoal({milestone:{slot:1,step,judgment:'钓上鳕鱼，背包净增1'}});
    const reports = new Map(); w.taskReadouts = reports;
    const add = (id:number, skill:string, n:number, world=key, at=Date.now()) => {
      const sample = (count:number) => ({ at:new Date(at).toISOString(), target:null, position:null, window:null, inventory:{cod:count} });
      reports.set(id,{taskId:id,at,kind:'done',steps:[{skill,outcome:'ok',observedEffect:
        observedEffect(skill,world,null,sample(0),sample(n))}]});
    };
    add(1,'fish',1,key,g.at-1);
    add(2,'fish',1,'minecraft:lake');
    add(3,'take',1);
    add(4,'fish',0);
    expect(attempt(1)).toContain('实收');
    add(5,'fish',1);
    expect(w.setGoal({milestone:{slot:1,step:1,judgment:'没咬钩，试了 25 秒'}})).toContain('净增');
    expect(attempt(1)).toContain('这次登记');
    expect(attempt(2)).toContain('实收');
    await new Promise(resolve => setTimeout(resolve, 5));
    add(6,'fish',1);
    expect(attempt(2)).toContain('这次登记');
  } finally { detach(); h.close(); }
});

it.each([
  '制作钓鱼竿', '修理钓竿', '核对是否能收割', '钓鱼或者收割', 'Make a fishing rod',
])('does not assume a required yield action from an ambiguous step: %s', action => {
  expect(netYieldAction({do:action, judgment:'背包净增'})).toBeUndefined();
});

it('counts only same-item measured harvests across steps, without counting a failed or foreign pickup', () => {
  const sample = (name:string, n:number) => ({at:new Date(4).toISOString(), target:null, position:null, window:null, inventory:{[name]:n}});
  const row = (item:string, n:number, skill='harvest', outcome='ok', dimension='camp') => ({
    at:5,steps:[{skill,outcome,observedEffect:observedEffect(skill,dimension,null,sample(item,0),sample(item,n))}],
  });
  const r = [row('wheat',1), row('seeds',1), row('wheat',1,'stow'), row('wheat',1,'harvest','blocked'),
    row('wheat',1,'harvest','ok','other')];
  expect(observedNetYield(r,3,5,'camp','harvest',2)).toBe(false);
  r.push(row('wheat',1,'harvest','partial'));
  expect(observedNetYield(r,3,5,'camp','harvest',2)).toBe(true);
  expect(observedNetYield(r,3,4,'camp','harvest',2)).toBe(false);
  expect(observedNetYield(r,3,5,'camp','fish',1)).toBe(false);
});
