import { afterEach, expect, it } from 'vitest';
import type { Bot } from 'mineflayer';
import { methodHarness } from './method-harness.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { goalContinuityLine } from '../core/goal-attention.ts';
import { goalSnapshotLine, parseGoal } from '../core/goal-board.ts';
import { parseGoalPlan } from '../core/goal-plan.ts';
import { loadPolicy, renderPolicyEnv } from '../core/policy.ts';

const rigs: ReturnType<typeof methodHarness>[] = [];
const here = 'board:highland';
const elsewhere = 'minecraft:overworld';
const region = [[12, 68, 20], [14, 72, 24]];
function enter(version: '1.21.1' | '1.21.11') {
  const r = methodHarness(version);
  rigs.push(r);
  const bot = r.bot as unknown as Bot;
  installWorldIdentity(bot);
  const set = (name: string, event = 'respawn') => {
    bot._client.emit(event, { worldState: { name, dimension: 0, gamemode: 0 } });
  };
  set(here, 'login');
  const w = r.world as any;
  expect(w.goalWorld()).toBe(here);
  return { w, set, said:r.said };
}
afterEach(() => { for (const rig of rigs.splice(0)) rig.close(); });
const step = (dimension?:string) => ({ do:'reach the trail',verify:{source:'position',region,dimension} });

for (const version of ['1.21.1','1.21.11'] as const) {
  it(version+' scopes corrections to the observed native key, not the biome type', () => {
    const {w,set}=enter(version);
    for(const verify of [{source:'position',region},{source:'entity',region,type:'cow',count:'>=1'},
                          {source:'item',region,item:'arrow',count:'>=1'}]) {
      const add={text:'trail',plan:[{do:'inspect',verify}]};
      const miss=w.parseGoalRequest({add}, {list:[]});
      expect(miss.error).toContain('"dimension":"board:highland"');
      expect(miss.error).not.toContain(elsewhere);
      const other={...add,plan:[{do:'inspect',verify:{...verify,dimension:elsewhere}}]};
      expect(w.parseGoalRequest({add:other},{list:[]}).error).toContain(here);
    }
    const add={text:'trail',plan:[step(here)]};
    expect(w.parseGoalRequest({add},{list:[]}).kind).toBe('add');
    set('board:lake');
    expect(w.parseGoalRequest({add},{list:[]}).error).toContain('board:lake');
    expect(w.parseGoalRequest({add:{text:'trail',plan:[step()]}},{list:[]}).error).toContain('"dimension":"board:lake"');
  });

  it(version+' refuses an entire mismatched revision and preserves the existing board', () => {
    const {w,said}=enter(version);
    w.setGoal({add:{text:'trail',plan:[step(here)]}});
    const old=structuredClone(w.goalTable().list);
    expect(old).toHaveLength(1);
    const revise={slot:1,expectedRevision:1,text:'via lake',plan:[step(here),step(elsewhere)],reason:'detour'};
    expect(w.setGoal({revise})).toContain(here);
    expect(w.goalTable().list).toEqual(old);
    expect(said).toEqual([]);
  });
}
it('surfaces an old wrong-key probe before navigation and never silently changes coordinates', () => {
  const {w}=enter('1.21.11');
  const legacy=parseGoalPlan([step(elsewhere)]);
  const goal={at:100, day:1, realTime:new Date(100).toISOString(),slot:2,revision:7,text:'trail',plan:legacy};
  const old=structuredClone(goal);
  const view=w.sceneGoals(null,101,[goal]);
  expect(view.first).toBeFalsy();
  expect(view.deferred).toContain(here);
  expect(view.deferred).toContain('revise');
  expect(goalContinuityLine(view)).toContain('revise');
  expect(goalContinuityLine(view)).not.toContain('resume');
  const blocked = w.sceneGoals(null,101,[{ ...goal, status:'blocked', blockerReason:'missing tool' }]);
  expect(goalContinuityLine(blocked)).toContain('resume');
  const summary=goalSnapshotLine([goal] as any,undefined,here);
  expect(summary).toContain(here);
  expect(summary).not.toContain('下一步:reach the trail');
  const table=w.goalTable();
  table.list.push(goal);
  expect(goal).toEqual(old);
  expect(w.setGoal({})).toContain('revise');
  // A live query records the failed verification, never a pass or a rewritten region.
  expect(goal).toEqual({...old, plan: {...old.plan, steps: [
    {...old.plan.steps[0], evidence: expect.objectContaining({verdict:'unknown',dimension:here})},
  ]}});
  expect(w.parseGoalRequest({revise:{slot:2,expectedRevision:7,text:'trail',plan:[step(here)]}},table).kind).toBe('revise');
});

it('does not guess a world in offline checkpoint parsing or interfere with stock probes', () => {
  expect(parseGoal({add:{text:'trail',plan:[step(elsewhere)]}})).toMatchObject({kind:'add'});
  const {w}=enter('1.21.1');
  const add={text:'supply',plan:[{do:'gather',verify:{source:'inventory',item:'feather',count:'>=1'}}]};
  expect(w.parseGoalRequest({add},{list:[]}).kind).toBe('add');
});

it('does not advertise en-route auto light when there is no active lighting material', () => {
  const lightWhen = 'anywhere' as const;
  const p={...loadPolicy(null),lightWhen,light:[]};
  expect(renderPolicyEnv(p,true)).toContain('不插火把');
  expect(renderPolicyEnv(p,true)).not.toContain('途中也插');
  expect(renderPolicyEnv({...p,light:['torch']},true)).toContain('途中也插');
});
