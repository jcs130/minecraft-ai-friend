import { carriedJudgmentConflict } from '../core/goal-plan.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyGoal, goalLine, isTemporaryDeferralReason, parseGoal, type GoalTable } from '../core/goal-board.ts';
import { createGoalCheckpoint, restoreGoalCheckpoint } from '../core/goal-checkpoint.ts';
import { judgmentNeedsReview } from '../core/goal-plan.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { acceptedIdleWork, prerequisiteAdvice } from '../src/client/idle-work.ts';
import { methodHarness } from './method-harness.ts';

const dirs: string[] = [];
const scope = { realm: 'test', account: 'account', agent: 'fixture' };
const makeTempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'cormy-goal-shortage-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('temporary material shortage goal preservation', () => {
  it('rejects shortage-and-return drop reasons while keeping explicit cancellations allowed', () => {
    for (const reason of [
      '材料不够，得先去采丛林原木，这个目标先撤了，回头材料齐了再盖',
      '缺料，先去砍木头回头再继续',
      '木板不足，先撤了，等材料齐了再建',
      '暂时缺料先搁一边',
      'Not enough wood right now, going to gather logs and come back later',
    ]) {
      expect(isTemporaryDeferralReason(reason), reason).toBe('shortage');
      const parsed = parseGoal({ drop: { slot: 2, expectedRevision: 2, reason } });
      expect(parsed).toMatchObject({ code: 'MATERIAL_SHORTAGE_DROP', error: expect.stringContaining('block') });
    }
    for (const reason of [
      '材料不够，委托人已明确取消',
      '缺料且不再继续，永久撤销',
      '分类存旧物无实际意义，换更实际的目标',
      '重复目标，合并到 #1',
    ]) {
      expect(isTemporaryDeferralReason(reason), reason).toBeNull();
      expect(parseGoal({ drop: { slot: 2, expectedRevision: 2, reason } })).toMatchObject({ kind: 'drop', slot: 2 });
    }
  });

  it('rejects a shortage-admitting milestone on a sufficiency step but allows gap-recording steps', () => {
    const t: GoalTable = { list: [] };
    const add = parseGoal({
      add: {
        text: '在营地空地盖个小储物棚',
        plan: [
          { do: '去营地空地', judgment: '已到空地附近' },
          { do: '查看材料是否够', judgment: '确认有足够方块' },
          { do: '盖小棚子', judgment: '棚子完工' },
        ],
      },
    }, t);
    if ('error' in add) throw Error(add.error);
    applyGoal(t, add, { day: 1, realTime: '2026-12-19T12:39:48.000+08:00', at: 1000 });
    const step1 = parseGoal({ milestone: { slot: 1, step: 1, judgment: '已到附近' } }, t);
    if ('error' in step1) throw Error(step1.error);
    applyGoal(t, step1, { day: 1, realTime: '2026-12-19T12:40:03.000+08:00', at: 2000 });

    const badStep2 = parseGoal({
      milestone: { slot: 1, step: 2, judgment: '丛林原木剩4、丛林木板剩1，刚放了1块木板立柱，材料还缺，得再去采点木头' },
    }, t);
    if ('error' in badStep2) throw Error(badStep2.error);
    const receipt = applyGoal(t, badStep2, { day: 1, realTime: '2026-12-19T12:40:04.000+08:00', at: 3000 });
    expect(receipt).toContain('未满足「够用/足够」条件');
    expect(t.list[0].plan.steps[1].state).toBe('pending');

    // A later resolved clause is accepted.
    const okStep2 = parseGoal({
      milestone: { slot: 1, step: 2, judgment: '先前材料不够，但已补齐丛林木板16块，已经够用' },
    }, t);
    if ('error' in okStep2) throw Error(okStep2.error);
    applyGoal(t, okStep2, { day: 1, realTime: '2026-12-19T12:45:00.000+08:00', at: 4000 });
    expect(t.list[0].plan.steps[1].state).toBe('judged');

    // A step explicitly asking to record gaps still accepts an honest shortage note.
    const gapTable: GoalTable = { list: [] };
    const addGap = parseGoal({
      add: {
        text: '复核木棚状态',
        plan: [{ do: '复核营地可用材料', judgment: '记录实测位置、可用材料与半成品缺口' }],
      },
    }, gapTable);
    if ('error' in addGap) throw Error(addGap.error);
    applyGoal(gapTable, addGap, { day: 1, realTime: '2026-12-19T12:51:36.000+08:00', at: 5000 });
    const recordGap = parseGoal({
      milestone: { slot: 1, step: 1, judgment: '随身丛林木板0块，材料还缺，得再去采点木头' },
    }, gapTable);
    if ('error' in recordGap) throw Error(recordGap.error);
    applyGoal(gapTable, recordGap, { day: 1, realTime: '2026-12-19T12:51:37.000+08:00', at: 6000 });
    expect(gapTable.list[0].plan.steps[0].state).toBe('judged');
  });

  it('preserves blocked project across restart, handles slot reuse safely, and flags weakened criteria on revise/done', () => {
    const t: GoalTable = { list: [] };
    const add = parseGoal({
      add: {
        text: '搭临时木棚',
        plan: [
          { do: '备齐木板', verify: { source: 'inventory', item: 'jungle_planks', count: '>=8' } },
          { do: '盖棚子', judgment: '棚子完工' },
        ],
      },
    }, t);
    if ('error' in add) throw Error(add.error);
    applyGoal(t, add, { day: 1, realTime: '2026-12-19T12:40:50.000+08:00', at: 1000 });
    // Put into slot 2 manually to replay slot reuse.
    t.list[0].slot = 2;

    // Temporary shortage drop fails without deleting slot #2.
    expect(parseGoal({
      drop: { slot: 2, expectedRevision: 1, reason: '材料不够，得先去采丛林原木，这个目标先撤了，回头材料齐了再盖' },
    }, t)).toMatchObject({ code: 'MATERIAL_SHORTAGE_DROP' });
    expect(t.list).toHaveLength(1);

    // Block -> checkpoint restart -> resume preserves original plan & criteria.
    const blk = parseGoal({ block: { slot: 2, reason: '丛林木板缺料，等待补料后继续' } }, t);
    if ('error' in blk) throw Error(blk.error);
    applyGoal(t, blk, { day: 1, realTime: '2026-12-19T12:41:00.000+08:00', at: 2000 });
    const reloaded: GoalTable = { list: restoreGoalCheckpoint(createGoalCheckpoint(scope, t.list), scope) };
    expect(reloaded.list[0]).toMatchObject({ slot: 2, status: 'blocked', revision: 1 });
    expect(reloaded.list[0].plan.steps[0].verify).toMatchObject([{ source: 'inventory', item: 'jungle_planks', count: { op: '>=', n: 8 } }]);

    // Weakening mechanical verify -> judgment marks criteriaWeakened across restart & done.
    const rev = parseGoal({
      revise: {
        slot: 2,
        expectedRevision: 1,
        text: '搭临时木棚（仅记录当前缺口）',
        reason: '木板耗尽，改为记录半成品',
        plan: [
          { do: '记录当前木板与缺口', judgment: '记录实测位置与缺口' },
          { do: '收尾记录', judgment: '已记录' },
        ],
      },
    }, reloaded);
    if ('error' in rev) throw Error(rev.error);
    const revReceipt = JSON.parse(applyGoal(reloaded, rev, { day: 1, realTime: '2026-12-19T12:51:36.000+08:00', at: 3000 }));
    expect(revReceipt).toMatchObject({ kind: 'goal-revision', criteriaWeakened: true, goalCompleted: false });
    expect(revReceipt.verificationNote).toContain('不代表原计划已全部达成');

    // Resume after restart retains criteriaWeakened.
    const reloaded2: GoalTable = { list: restoreGoalCheckpoint(createGoalCheckpoint(scope, reloaded.list), scope) };
    expect(reloaded2.list[0].criteriaWeakened).toBe(true);
    const res = parseGoal({ resume: 2 }, reloaded2);
    if ('error' in res) throw Error(res.error);
    applyGoal(reloaded2, res, { day: 1, realTime: '2026-12-19T12:52:00.000+08:00', at: 4000 });
    for (const [step, judgment] of [[1, '实测0块木板，缺口已记录'], [2, '已记录完毕']] as const) {
      const m = parseGoal({ milestone: { slot: 2, step, judgment } }, reloaded2);
      if ('error' in m) throw Error(m.error);
      applyGoal(reloaded2, m, { day: 1, realTime: '2026-12-19T12:52:10.000+08:00', at: 4000 + step * 10 });
    }
    const done = parseGoal({ done: 2 }, reloaded2);
    if ('error' in done) throw Error(done.error);
    const doneText = applyGoal(reloaded2, done, { day: 1, realTime: '2026-12-19T12:52:20.000+08:00', at: 5000 });
    expect(doneText).toContain('仅代表修订后范围结案，不代表初始计划已全部达成');

    // Slot reuse: add new goal into slot 2; stale v2 cancellation must NOT drop it.
    const addNew = parseGoal({
      add: { text: '新任务', plan: [{ do: '核对现场', judgment: '现场确认' }] },
    }, reloaded2);
    if ('error' in addNew) throw Error(addNew.error);
    applyGoal(reloaded2, addNew, { day: 1, realTime: '2026-12-19T12:55:00.000+08:00', at: 6000 });
    reloaded2.list[0].slot = 2;
    const staleDrop = parseGoal({ drop: { slot: 2, expectedRevision: 2, reason: '旧目标已明确取消' } }, reloaded2);
    if ('error' in staleDrop) throw Error(staleDrop.error);
    expect(applyGoal(reloaded2, staleDrop, { day: 1, realTime: '2026-12-19T12:55:05.000+08:00', at: 6500 })).toContain('未撤销');
    expect(reloaded2.list[0]).toMatchObject({ slot: 2, text: '新任务', revision: 1 });
  });

  it('surfaces live carried and observed stock hint when rejecting a shortage drop in world boundary', () => {
    const dir = makeTempDir();
    const h = methodHarness('1.21.1');
    try {
      const w = h.world as any;
      installWorldIdentity(h.bot as never);
      (h.bot._client as any).emit('login', { worldName: 'minecraft:overworld' });
      w.goalLoadedRealm = w.realmKey();
      w.bridge.invSynced = true;
      h.bot.inventory.items = (() => [{ name: 'jungle_planks', count: 1 }]) as never;
      Object.assign(w, {
        recentMaterialStock: () => [
          { source: 'chest:(2,64,0)', item: 'jungle_planks', count: 6, checkedAt: Date.now() },
        ],
      });
      w.setGoal({
        add: {
          text: '营地储物棚',
          plan: [
            { do: '准备木板', verify: { source: 'inventory', item: 'jungle_planks', count: '>=8' } },
            { do: '完工', judgment: '完工' },
          ],
        },
      });
      const out = w.setGoal({
        drop: {
          slot: 1,
          expectedRevision: 1,
          reason: '材料不够，得先去采丛林原木，这个目标先撤了，回头材料齐了再盖',
        },
      });
      expect(out).toContain('[mc_goal 失败]');
      expect(out).toContain('未撤销 #1');
      expect(out).toContain('当前随身与已观察箱内线索');
      expect(out).toContain('jungle_planks');
      expect(out).toContain('归属');
      expect(w.goalTable().list).toHaveLength(1);
    } finally {
      h.close();
    }
    void dir;
  });

  it('surfaces stock hint through the real mc_goal tool handler without leaking goalAdmission metadata and emits criteriaWeakened on done', async () => {
    const h = methodHarness('1.21.1');
    try {
      const w = h.world as any;
      installWorldIdentity(h.bot as never);
      (h.bot._client as any).emit('login', { worldName: 'minecraft:overworld' });
      w.goalLoadedRealm = w.realmKey();
      w.bridge.invSynced = true;
      h.bot.inventory.items = (() => [{ name: 'jungle_planks', count: 1 }]) as never;
      Object.assign(w, {
        recentMaterialStock: () => [
          { source: 'chest:(2,64,0)', item: 'jungle_planks', count: 6, checkedAt: Date.now() },
        ],
      });
      const mcGoal = w.tools().find((t: any) => t.name === 'mc_goal');
      expect(mcGoal).toBeDefined();
      const callGoal = (args: Record<string, unknown>) => mcGoal.handler(args, {} as never);
      await callGoal({
        add: {
          text: '营地储物棚',
          plan: [
            { do: '准备木板', verify: { source: 'inventory', item: 'jungle_planks', count: '>=8' } },
            { do: '完工', judgment: '完工' },
          ],
        },
      });
      const rejected = await callGoal({
        drop: {
          slot: 1,
          expectedRevision: 1,
          reason: '材料不够，目标先暂缓，等木板齐了再继续',
        },
      });
      expect(rejected.failed).toBe(true);
      expect(rejected.feedback).toEqual({ outcomeKind: 'fail_precondition', code: 'MATERIAL_SHORTAGE_DROP' });
      expect(rejected.meta?.goalAdmission).toBeUndefined();
      expect(rejected.text).toContain('当前随身与已观察箱内线索');
      expect(rejected.text).toContain('jungle_planks');
      expect(w.goalTable().list).toHaveLength(1);

      // Revise to weaken criteria -> board shows 原核验已放宽, done emits structured criteriaWeakened metadata.
      await callGoal({
        revise: {
          slot: 1,
          expectedRevision: 1,
          text: '营地储物棚（降级版）',
          reason: '放宽核验测试',
          plan: [
            { do: '记录余料', judgment: '已记录' },
            { do: '完工', judgment: '完工' },
          ],
        },
      });
      expect(goalLine(w.goalTable().list[0])).toContain('原核验已放宽');
      await callGoal({ milestone: { slot: 1, step: 1, judgment: '已记录余料' } });
      await callGoal({ milestone: { slot: 1, step: 2, judgment: '已完工' } });
      const closed = await callGoal({ done: 1 });
      expect(closed.meta?.goalClosure?.criteriaWeakened).toBe(true);
      expect(closed.meta?.taskVerification?.criteriaWeakened).toBe(true);

      // Normal non-weakened done omits criteriaWeakened from closure metadata.
      await callGoal({ add: { text: '普通目标', plan: [{ do: '检查', judgment: '已检查' }] } });
      await callGoal({ milestone: { slot: 1, step: 1, judgment: '已核对完成' } });
      const normalDone = await callGoal({ done: 1 });
      expect(normalDone.meta?.goalClosure?.criteriaWeakened).toBeUndefined();
      expect(normalDone.meta?.taskVerification?.criteriaWeakened).toBeUndefined();
    } finally {
      h.close();
    }
  });

  it('handles didWeakenCriteria comparisons, prep-step insertion, broadened shortage clauses, and idle-work helpers accurately', () => {
    // 1. Broadened Chinese & English deferral/shortage classification
    expect(isTemporaryDeferralReason('材料不够，目标先暂缓，等木板齐了再继续')).toBe('shortage');
    expect(isTemporaryDeferralReason('木头不够，先撤了，回头再来盖')).toBe('shortage');
    expect(isTemporaryDeferralReason('羊毛用完了，先停一下，凑齐了再建')).toBe('shortage');
    expect(isTemporaryDeferralReason('还差10个圆石，先去挖了再继续')).toBe('shortage');
    expect(isTemporaryDeferralReason('Permanently cancelled by owner; will collect wood later for another build')).toBeNull();
    expect(isTemporaryDeferralReason('No longer needed, cancelling goal')).toBeNull();
    expect(isTemporaryDeferralReason('目标先暂缓')).toBe('defer');

    // 2. didWeakenCriteria: prep step insertion & tightening are NOT weakening; relaxing <= or = IS weakening
    const t: GoalTable = { list: [] };
    const add = parseGoal({
      add: {
        text: '收集与清理',
        plan: [
          { do: '备齐木板', verify: { source: 'inventory', item: 'oak_planks', count: '>=3' } },
          { do: '清空泥土', verify: { source: 'inventory', item: 'dirt', count: '<=5' } },
          { do: '刚好8块石砖', verify: { source: 'inventory', item: 'stone_bricks', count: '=8' } },
        ],
      },
    }, t);
    if ('error' in add) throw Error(add.error);
    applyGoal(t, add, { day: 1, realTime: '2026-12-19T14:00:00.000+08:00', at: 1000 });
    // Insert a prep step at index 0 + tighten >=3->=5 and <=5-><=2
    const tightenRev = parseGoal({
      revise: {
        slot: 1,
        expectedRevision: 1,
        text: '收集与清理',
        reason: '前面加一个准备步骤并收紧数量',
        plan: [
          { do: '先去仓库', judgment: '到达仓库' },
          { do: '备齐木板', verify: { source: 'inventory', item: 'oak_planks', count: '>=5' } },
          { do: '清空泥土', verify: { source: 'inventory', item: 'dirt', count: '<=2' } },
          { do: '刚好8块石砖', verify: { source: 'inventory', item: 'stone_bricks', count: '=8' } },
        ],
      },
    }, t);
    if ('error' in tightenRev) throw Error(tightenRev.error);
    const tightenOut = JSON.parse(applyGoal(t, tightenRev, { day: 1, realTime: '2026-12-19T14:01:00.000+08:00', at: 2000 }));
    expect(tightenOut.criteriaWeakened).toBeUndefined();

    // Relax <=2 to <=64 -> MUST flag criteriaWeakened
    const relaxMax = parseGoal({
      revise: {
        slot: 1,
        expectedRevision: 2,
        text: '收集与清理',
        reason: '放宽上限',
        plan: [
          { do: '先去仓库', judgment: '到达仓库' },
          { do: '备齐木板', verify: { source: 'inventory', item: 'oak_planks', count: '>=5' } },
          { do: '清空泥土', verify: { source: 'inventory', item: 'dirt', count: '<=64' } },
          { do: '刚好8块石砖', verify: { source: 'inventory', item: 'stone_bricks', count: '=8' } },
        ],
      },
    }, t);
    if ('error' in relaxMax) throw Error(relaxMax.error);
    const relaxMaxOut = JSON.parse(applyGoal(t, relaxMax, { day: 1, realTime: '2026-12-19T14:02:00.000+08:00', at: 3000 }));
    expect(relaxMaxOut.criteriaWeakened).toBe(true);

    // Relax =8 to >=8 on a fresh goal -> MUST flag criteriaWeakened
    const tEq: GoalTable = { list: [] };
    const addEq = parseGoal({
      add: { text: '精确数量', plan: [{ do: '刚好8块', verify: { source: 'inventory', item: 'stone_bricks', count: '=8' } }] },
    }, tEq);
    if ('error' in addEq) throw Error(addEq.error);
    applyGoal(tEq, addEq, { day: 1, realTime: '2026-12-19T14:02:00.000+08:00', at: 3100 });
    const relaxEq = parseGoal({
      revise: {
        slot: 1,
        expectedRevision: 1,
        text: '精确数量',
        reason: '改为>=8',
        plan: [{ do: '至少8块', verify: { source: 'inventory', item: 'stone_bricks', count: '>=8' } }],
      },
    }, tEq);
    if ('error' in relaxEq) throw Error(relaxEq.error);
    const relaxEqOut = JSON.parse(applyGoal(tEq, relaxEq, { day: 1, realTime: '2026-12-19T14:02:10.000+08:00', at: 3200 }));
    expect(relaxEqOut.criteriaWeakened).toBe(true);

    // 3. shortageContradictsStep: enumeration comma、, same-clause resolved+shortage, "确认没有缺口" not exempted, English resolved, and judgmentNeedsReview
    const tShort: GoalTable = { list: [] };
    const addShort = parseGoal({
      add: { text: '核料', plan: [{ do: '查看材料是否够', judgment: '确认没有缺口且足够开工' }] },
    }, tShort);
    if ('error' in addShort) throw Error(addShort.error);
    applyGoal(tShort, addShort, { day: 1, realTime: '2026-12-19T14:03:00.000+08:00', at: 4000 });
    for (const badNote of ['原木已补齐、木板还不够', '原木已补齐木板还不够', '材料还差10块']) {
      const m = parseGoal({ milestone: { slot: 1, step: 1, judgment: badNote } }, tShort);
      if ('error' in m) throw Error(m.error);
      expect(applyGoal(tShort, m, { day: 1, realTime: '2026-12-19T14:03:05.000+08:00', at: 4100 }), badNote).toContain('未满足「够用/足够」条件');
    }
    // Persisted shortage note triggers judgmentNeedsReview
    expect(judgmentNeedsReview({
      do: '查看材料是否够',
      verify: null,
      judgment: '确认有足够方块',
      state: 'judged',
      evidence: { judgedAt: 1000, note: '木板还不够，得再去采点木头' },
      completedAt: 1000,
    })).toBe(true);
    // English resolved clause accepted
    const enOk = parseGoal({ milestone: { slot: 1, step: 1, judgment: 'Was short on wood, restocked and sufficient now' } }, tShort);
    if ('error' in enOk) throw Error(enOk.error);
    applyGoal(tShort, enOk, { day: 1, realTime: '2026-12-19T14:03:10.000+08:00', at: 4200 });
    expect(tShort.list[0].plan.steps[0].state).toBe('judged');

    // 4. idle-work helpers: prerequisiteAdvice & acceptedIdleWork(mc_body)
    expect(prerequisiteAdvice('木板不够，无法继续')).toContain('随身库存和已知箱存');
    expect(prerequisiteAdvice('材料不够')).toContain('随身库存和已知箱存');
    const acceptedReceipt = { text: '{}', execution: { kind: 'task' as const, id: 'body:1', phase: 'accepted' as const, terminal: false, goalCompleted: false } };
    expect(acceptedIdleWork('mc_body', { op: 'act', verb: 'move' }, acceptedReceipt)).toBe(true);
    expect(acceptedIdleWork('mc_body', { op: 'act', verb: 'chat' }, acceptedReceipt)).toBe(false);
    expect(acceptedIdleWork('mc_body', { op: 'result', requestId: 'r1' }, acceptedReceipt)).toBe(false);
    expect(acceptedIdleWork('mc_body', { op: 'stop' }, acceptedReceipt)).toBe(false);
  });
});

it.each([['找3根甘蔗','找3根甘蔗'], ['沿北岸找3根甘蔗','沿河边找并采集3根甘蔗']])(
  'retains measured %s → %s across a route edit, duplicate submission and restore', (title,nextTitle) => {
  const t:GoalTable={list:[]}, items={sugar_cane:{}, wheat:{}};
  const apply=(input:Record<string,unknown>)=>{
    const op=parseGoal(input,t);
    if('error' in op) throw Error(op.error);
    return applyGoal(t,op,{day:1,at:1000,realTime:'2026-01-01T00:00:00Z'},
      undefined,undefined,undefined,undefined,undefined,undefined,undefined,items);
  };
  const text='补制图材料：'+title;
  const verify={source:'inventory',item:'sugar_cane',count:'>=3'};
  apply({add:{text,target:'补制图材料：找3根甘蔗',plan:[{do:'沿岸寻找',verify},{do:'核对收获',judgment:'已入包'}]}});
  const route={text:'补制图材料：'+nextTitle,reason:'改走另一条河岸',slot:1,expectedRevision:1,
    plan:[{do:'找到河岸',judgment:'河流可见'},{do:'沿岸寻找',judgment:'找到甘蔗'}]};
  const receipt=JSON.parse(apply({revise:route}));
  expect(receipt.retainedInventory).toEqual({item:'sugar_cane',required:3});
  expect(receipt.after.plan.steps[2].verify).toEqual([{...verify,count:{op:'>=',n:3}}]);
  expect(route.plan).toHaveLength(2);
  t.list=restoreGoalCheckpoint(createGoalCheckpoint(scope,t.list),scope);
  expect(t.list[0].plan.steps[2].state).toBe('pending');
  const duplicate=JSON.parse(apply({revise:{...route,expectedRevision:2}}));
  expect(duplicate.kind).toBe('goal-unchanged');
  expect(t.list[0].revision).toBe(2);
  for(const step of [1,2])apply({milestone:{slot:1,step,judgment:'现场已见'}});
  expect(apply({done:1})).toContain('还不能结案');
  expect(t.list).toHaveLength(1);
  const released=JSON.parse(apply({revise:{...route,expectedRevision:2,target:null,reason:'取消材料要求，只查分布'}}));
  expect(released.retainedInventory).toBeUndefined();
  expect(released.after.plan.steps).toHaveLength(2);
});

it.each(['制图路线','核对3根甘蔗','做3张纸','找4根甘蔗','找3根甘蔗后做纸','找3根未知甘蔗','沿路不用找3根甘蔗'])('does not invent an end stock check for %s', text=>{
  const t:GoalTable={list:[]};
  const apply=(input:Record<string,unknown>)=>{
    const op=parseGoal(input,t);
    if('error' in op) throw Error(op.error);
    return applyGoal(t,op,{day:1,at:1000,realTime:'2026-01-01T00:00:00Z'},
      undefined,undefined,undefined,undefined,undefined,undefined,undefined,{sugar_cane:{},paper:{}});
  };
  apply({add:{text,plan:[{do:'备料',verify:{source:'inventory',item:'sugar_cane',count:'>=3'}}]}});
  const receipt=JSON.parse(apply({revise:{text,slot:1,expectedRevision:1,reason:'改走其他路线',plan:[{do:'记录',judgment:'标注位置'}]}}));
  expect(receipt.retainedInventory).toBeUndefined();
  expect(receipt.after.plan.steps).toHaveLength(1);
});

describe('visible pending placement on an unsuccessful goal check', () => {
  async function withCell(
    version: string,
    run: (h: ReturnType<typeof methodHarness>, w: any, call: (args: Record<string,unknown>)=>Promise<any>)=>Promise<void>,
  ) {
    const h = methodHarness(version);
    try {
      const w = h.world as any;
      installWorldIdentity(h.bot as never);
      (h.bot._client as any).emit('login',{worldName:'minecraft:overworld'});
      w.goalLoadedRealm = w.realmKey();
      w.bridge.invSynced = true;
      h.bot.inventory.items = (()=>[{name:'oak_planks',count:1},{name:'oak_planks',count:2}]) as never;
      h.set(1,64,0,'oak_log');
      const mcGoal = w.tools().find((t:any)=>t.name==='mc_goal');
      const call=(args:Record<string,unknown>)=>mcGoal.handler(args,{} as never);
      const added=await call({add:{text:'补齐小路',plan:[
        {do:'铺木板',verify:{source:'block',at:[1,64,0],is:'oak_planks'}},
        {do:'核实通行',judgment:'确认通路可走'},
      ]}});
      expect(added.failed).not.toBe(true);
      await run(h,w,call);
    } finally { h.close(); }
  }

  const claim={milestone:{slot:1,step:1,judgment:'已经铺好木板'}};
  it.each(['1.21.1','1.21.11'])('pairs current visible cell with confirmed stock on %s without accepting a claim', async version=>{
    await withCell(version,async (h,w,call)=>{
      const result=await call(claim);
      expect(result.failed).toBe(true);
      expect(result.data).toMatchObject({goalCompleted:false,changed:false,placementReading:{
        at:[1,64,0],actual:'oak_log',expected:'oak_planks',carried:3,
      }});
      expect(result.text).toContain('当前格 (1,64,0) 是 oak_log');
      expect(result.text).toContain('随身 oak_planks 3');
      expect(result.text).not.toMatch(/挖掉|拆掉/);
      h.bot.inventory.items=(()=>[]) as never;
      h.set(1,64,0,'air');
      const check=await call({done:1});
      expect(check.data).toMatchObject({goalCompleted:false,placementReading:{actual:'air',carried:0}});
      expect(check.text).toContain('随身 oak_planks 0');
      expect(w.goalTable().list[0].plan.steps[0].state).toBe('pending');
    });
  });

  it.each(['1.21.1','1.21.11'])('checks a surplus _block suffix against the active registry on %s', async version => {
    await withCell(version,async (h,w,call)=>{
      const proposal=(is:string)=>({slot:1,expectedRevision:1,text:'补齐小路',plan:[
        {do:'核对路面',verify:{source:'block',at:[1,64,0],is}},
      ]});
      for (const id of ['dirt_block','minecraft:dirt_block','oak_planks_block']) {
        const refused=await call({revise:proposal(id)});
        expect(refused.failed).toBe(true);
        expect(refused.text).toContain('当前版本没有方块');
        expect(refused.text).toContain('可核对 '+id.replace(/^minecraft:/,'').replace(/_block$/,''));
        expect(w.goalTable().list[0].revision).toBe(1);
      }
      const {goalBlockTypeIssue}=await import('../core/goal-plan.ts');
      const issue=(is:string,registry:any=h.bot.registry)=>goalBlockTypeIssue({
        ...w.goalTable().list[0].plan,steps:[{verify:[{source:'block',is}]}],
      },registry);
      for (const valid of ['grass_block','gold_block','coal_block','dirt','custom:dirt_block','unknown_block'])
        expect(issue(valid)).toBeUndefined();
      expect(issue('dirt_block',{itemsByName:{dirt:{}},blocksByName:{dirt:{}}})).toBeUndefined();
      expect(issue('dirt_block',{itemsByName:{dirt:{}},blocksByName:{air:{},stone:{},dirt:{},dirt_block:{}}})).toBeUndefined();
      expect((await call({revise:proposal('dirt')})).failed).not.toBe(true);
    });
  });

  it.each(['1.21.1','1.21.11'])('diagnoses a held step without resuming it or treating its proposed name as a match on %s',async version=>{
    await withCell(version,async(h,w,call)=>{
      const goal=w.goalTable().list[0];
      goal.plan.steps[0].verify[0].is='oak_planks_block';
      h.set(1,64,0,'oak_planks');
      const hold=await call({block:{slot:1,step:1,reason:'现场和登记无法对上'}});
      expect(hold.failed).not.toBe(true);
      const held=structuredClone(goal.plan.steps[0].blocker);
      expect(held?.reason).toContain('现场');
      const second=await call({add:{text:'收集照明材料',plan:[
        {do:'找煤',verify:{source:'inventory',item:'coal',count:'>=2'}},
      ]}});
      expect(second.failed).not.toBe(true);
      const {isStepReady}=await import('../core/goal-plan.ts');
      const facts=()=>h.world.requestFacts()?.parts?.find(p=>p.key==='goalMaterials')?.text??'';
      for(const out of [await call({}),await call(claim),await call({done:1})]){
        expect(out.data?.blockCorrections).toEqual([
          {slot:1,revision:1,step:1,requested:'oak_planks_block',candidate:'oak_planks',carried:3}
        ]);
        expect(out.text).toMatch(/oak_planks_block.*oak_planks.*随身 3.*revise/u);
        expect(out.data?.placementReading).toBeUndefined();
      }
      expect(facts()).toMatch(/oak_planks_block.*oak_planks.*随身 3.*revise/u);
      expect(isStepReady(goal.plan,0)).toBe(false);
      expect(w.goalTable().list[0]).toMatchObject({status:'blocked',revision:1});
      expect(goal.plan.steps[0]).toMatchObject({state:'pending',blocker:held,verify:[{is:'oak_planks_block'}]});
      w.bridge.invSynced=false;
      expect((await call({})).data?.blockCorrections).toBeUndefined();
      expect(facts()).not.toContain('oak_planks_block');
      w.bridge.invSynced=true;
      const revise=(expectedRevision:number)=>call({revise:{slot:1,expectedRevision,text:'补齐小路',
        reason:'核对方块名，保持施工格及验收要求',plan:[
          {do:'铺木板',verify:{source:'block',at:[1,64,0],is:'oak_planks'}},
          {do:'核实通行',judgment:'确认通路可走'},
        ]}});
      expect((await revise(2)).failed).toBe(true);
      expect(goal.plan.steps[0].blocker).toEqual(held);
      expect((await revise(1)).failed).not.toBe(true);
      expect(w.goalTable().list[0].revision).toBe(2);
      expect(facts()).not.toContain('oak_planks_block');
    });
  });

  it('offers a verified spelling and stock for a saved plan without turning a suggestion into proof', async ()=>{
    await withCell('1.21.11',async(h,w,call)=>{
      const goal=w.goalTable().list[0];
      const probe=goal.plan.steps[0].verify[0];
      probe.is='oak_planks_block'; // Saved before block-ID admission checks.
      h.set(1,64,0,'oak_planks');
      const sample={slot:1,revision:1,step:1,requested:'oak_planks_block',candidate:'oak_planks',carried:3};
      const facts=()=>h.world.requestFacts()?.parts?.find(p=>p.key==='goalMaterials')?.text??'';
      expect(facts()).toMatch(/oak_planks_block.*oak_planks.*随身 3.*revise/u);
      for(const args of [{},claim,{done:1}]){
        const out=await call(args);
        expect(out.data?.blockCorrections).toEqual([sample]);
        expect(out.text).toMatch(/oak_planks_block.*oak_planks.*随身 3.*revise/u);
        expect(out.data?.placementReading).toBeUndefined();
        expect(probe.is).toBe('oak_planks_block');
        expect(goal.plan.steps[0].state).toBe('pending');
        expect(goal.revision).toBe(1);
      }
      h.bot.inventory.items=(()=>[]) as never;
      expect((await call({})).data.blockCorrections[0].carried).toBe(0);
      expect(facts()).toMatch(/oak_planks_block.*随身 0/u);
      w.bridge.invSynced=false;
      expect((await call({})).data?.blockCorrections).toBeUndefined();
      w.bridge.invSynced=true;
      const inv=h.bot.inventory as any;
      inv.selectedItem={name:'oak_planks',count:5};
      expect((await call(claim)).data?.blockCorrections).toBeUndefined();
      inv.selectedItem=null;
      probe.is='oak_planks';
      expect(facts()).not.toContain('oak_planks_block');
      expect((await call({})).data?.blockCorrections).toBeUndefined();
    });
  });

  it('withholds the paired reading across a blind cell, cursor, unsynced bag, and different realm', async ()=>{
    await withCell('1.21.11',async (h,w,call)=>{
      const read=async()=> (await call(claim)).data?.placementReading;
      expect(await read()).toMatchObject({carried:3});
      const pos=h.bot.entity.position;
      const originalX=pos.x;
      pos.x=-2.5;
      for (const y of [64,65,66]) h.set(0,y,0,'stone');
      expect(await read()).toBeUndefined();
      for (const y of [64,65,66]) h.set(0,y,0,'air');
      pos.x=originalX;
      expect(await read()).toMatchObject({actual:'oak_log',carried:3});
      const inv=h.bot.inventory as any;
      inv.selectedItem={name:'oak_planks',count:64};
      expect(await read()).toBeUndefined();
      inv.selectedItem=null;
      w.bridge.invSynced=false;
      expect(await read()).toBeUndefined();
      w.bridge.invSynced=true;
      expect(await read()).toMatchObject({carried:3});
      (h.bot._client as any).emit('respawn',{worldState:{name:'test:beta'}});
      expect(await read()).toBeUndefined();
      expect(w.goalTable().list).toHaveLength(0);
    });
  });
});

describe('search inventory and local cover', () => {
  it.each(['1.21.1','1.21.11'])('keeps movement separate from the next inventory predicate (%s)',async version=>{
    const h=methodHarness(version);
    const detach=installWorldIdentity(h.bot as never);
    try {
      const w=h.world as any;
      (h.bot._client as any).emit('login',{worldName:'minecraft:valley'});
      w.goalLoadedRealm=w.realmKey();
      h.set(0,67,0,'stone');
      let owned=1;
      h.bot.inventory.items=(()=>[{name:'oak_log',count:owned},{name:'dark_oak_log',count:8}]) as never;
      const tool=w.tools().find((t:any)=>t.name==='mc_goal');
      const call=(args:Record<string,unknown>)=>tool.handler(args,{} as never);
      expect((await call({add:{text:'找天然原木',plan:[
        {do:'找天然原木并收集',verify:{source:'inventory',item:'oak_log',count:'>=4'}},
        {do:'制作工具',judgment:'确认工具入包'},
      ]}})).failed).not.toBe(true);
      const id=w.goalTable().list[0].slot;
      const reading=(await call({})).data?.timberSearch;
      expect(reading).toEqual({slot:id,revision:1,item:'oak_log',carried:1,required:4,
        missing:3,feetY:64,ceilingY:67,find:{skill:'find',target:'oak_log'}});
      const facts=()=>w.requestFacts().parts.find((p:any)=>p.key==='goalMaterials')?.text??'';
      expect(facts()).toContain('水平赶路不保证出洞');
      expect(facts()).toContain('"target":"oak_log"');
      const step=w.goalTable().list[0].plan.steps[0];
      const current=()=>w.timberSearch(w.goalTable().list,w.goalInventoryContext());
      const leg=(taskId:number,drop:number,scope=w.localFooting().scope)=>{
        w.localLeg={id:taskId,scope,from:{x:25,y:64+drop,z:0}};
        w.onTaskReport({kind:'done',taskId,text:'到达水平坐标',steps:[{skill:'goto',outcome:'ok'}]});
        return w.taskReadouts.get(taskId)?.text;
      };
      expect(leg(101,12)).toContain('这段低了12格');
      expect(leg(102,3)).not.toContain('这段低了');
      expect(leg(103,12,'old')).not.toContain('这段低了');
      expect(step.state).toBe('pending');
      expect(w.executor.status().running).toBeNull();
      w.bridge.invSynced=false;
      expect(current()).toBeUndefined();
      w.bridge.invSynced=true;
      (h.bot.inventory as any).selectedItem={} as never;
      expect(current()).toBeUndefined();
      (h.bot.inventory as any).selectedItem=null as never;
      h.bot.entity.onGround=false;
      expect(current()).toBeUndefined();
      h.bot.entity.onGround=true;
      h.set(0,67,0,'air');
      expect(current().ceilingY).toBeUndefined();
      expect(facts()).not.toContain('出洞');
      owned=4;
      expect(current()).toBeUndefined();
      expect(facts()).not.toContain('找天然树');
      owned=0;
      expect(current().missing).toBe(4);
      expect((await call({block:{slot:id,step:1,reason:'先停工'}})).failed).not.toBe(true);
      expect(current()).toBeUndefined();
      expect((await call({})).data?.timberSearch).toBeUndefined();
    } finally { detach?.(); h.close(); }
  });

  it('never turns a delivery, a foreign world or an unreadable column into a forest route',async()=>{
    const {timberSearchReading}=await import('../core/goal-materials.ts');
    const h=methodHarness('1.21.11');
    const detach=installWorldIdentity(h.bot as never);
    try{
      const w=h.world as any;
      (h.bot._client as any).emit('login',{worldName:'minecraft:basin'});
      w.goalLoadedRealm=w.realmKey();
      const goal=w.tools().find((t:any)=>t.name==='mc_goal');
      await goal.handler({add:{text:'Chop a tree',plan:[{do:'Look for natural trees',verify:{
        source:'inventory',item:'birch_log',count:'>=2'}}]}},{});
      const ctx=w.goalInventoryContext();
      let probes=0;
      ctx.world.cell=()=>{probes++;return null;};
      const g=w.goalTable().list[0];
      const check=()=>timberSearchReading([g],ctx);
      expect(check()).toMatchObject({item:'birch_log',missing:2});
      expect(check()?.ceilingY).toBeUndefined();
      expect(probes).toBe(2);
      ctx.world.cell=()=>{throw Error('column unloaded');};
      const {timberSearchText}=await import('../core/goal-materials.ts');
      const reading=check()!;
      expect(reading.ceilingY).toBeUndefined();
      const deep=timberSearchText({...reading,feetY:-13});
      expect(deep).toContain('脚下Y=-13');
      expect(deep).toContain('若在地下');
      expect(deep).not.toContain('有遮挡');
      g.status='paused';
      expect(check()).toBeUndefined();
      g.status='active';
      g.delivery={};
      expect(check()).toBeUndefined();
      delete g.delivery;
      g.plan.steps[0].do='从仓库取天然木材';
      expect(check()).toBeUndefined();
      g.plan.steps[0].do='Look for natural trees';
      g.plan.steps[0].verify[0].item='crimson_stem';
      expect(check()).toBeUndefined();
      g.plan.steps[0].verify[0].item='birch_log';
      h.bot.game.dimension='the_nether';
      expect(w.timberSearch([g],ctx)).toBeUndefined();
      h.bot.game.dimension='overworld';
      (h.bot._client as any).emit('respawn',{worldName:'minecraft:other'});
      expect(w.goalInventoryContext()).toBeUndefined();
      expect(probes).toBe(2);
    }finally{detach?.();h.close();}
  });
});

describe('intermediate products are not carried stock',()=>{
  it.each(['1.21.1','1.21.11'])('only rejects explicit current stock contradicted by a confirmed read (%s)',async version=>{
    const h=methodHarness(version);
    const detach=installWorldIdentity(h.bot as never);
    try {
      const w=h.world as any;
      h.bot._client.emit('login',{worldName:'minecraft:forest'});
      w.goalLoadedRealm=w.realmKey();
      let planks=0;
      h.bot.inventory.items=(()=>[
        {name:'stick',count:3},{name:'oak_log',count:4},{name:'wooden_sword',count:1},
        ...(planks ? [{name:'oak_planks',count:1},{name:'birch_planks',count:planks-1}] : []),
      ]) as never;
      const tool=w.tools().find((t:any)=>t.name==='mc_goal');
      const call=(args:Record<string,unknown>)=>tool.handler(args,{} as never);
      await call({add:{text:'制作工具',plan:[{do:'做一把武器',judgment:'已制作且核对随身工具'}]}});
      const slot=w.goalTable().list[0].slot;
      const stock='制成木剑×1已拿在手上，木棍×3、木板×4、原木×4在包';
      const check=(judgment:string)=>call({milestone:{slot,step:1,judgment}});
      const result=await check(stock);
      expect(result.text).toContain('随身木板实测0');
      expect(w.goalTable().list[0].plan.steps[0].state).toBe('pending');
      const read=()=>w.goalInventoryContext();
      expect(carriedJudgmentConflict('背包里有oak_log×5',read())).toContain('实测4');
      for (const text of ['合成木板×4，后来全用掉了','箱中木板×4','当时木板×4在包','背包里有未知×3','木板×4在包吗？','minecraft:planks×4在包']) {
        expect(carriedJudgmentConflict(text,read())).toBeUndefined();
      }
      w.bridge.invSynced=false;
      expect(carriedJudgmentConflict(stock,read())).toBeUndefined();
      w.bridge.invSynced=true;
      Object.assign(h.bot.inventory,{selectedItem:{name:'oak_planks'}});
      expect(carriedJudgmentConflict(stock,read())).toBeUndefined();
      Object.assign(h.bot.inventory,{selectedItem:null});
      planks=4;
      expect(carriedJudgmentConflict(stock,read())).toBeUndefined();
      expect(w.goalTable().list[0].plan.steps[0].state).toBe('pending');
      planks=0;
      const ok=await check('做出木剑并拿在手上。合成木板×4，中间已用完。');
      expect(w.goalTable().list[0].plan.steps[0].state,ok.text).toBe('judged');
    } finally {detach();h.close();}
  });
});

describe('a cancellation must identify the record it removes', () => {
  const stamp = { day: 1, realTime:'2026-01-01T12:01:00Z', at:60_000 };
  function board(): GoalTable {
    return { list: [1,4,5].map(slot => ({
      ...stamp, slot, text:slot === 5 ? '练习骑马' : '收购所备货',
      revision:4, status:slot===5 ? 'paused' as const : 'blocked' as const,
      kind:null, target:null, progress:null, blueprint:null,
      plan:{steps:[{do:'实地核对',verify:null,judgment:'与目标一致',state:'pending' as const,evidence:null,completedAt:null}]},
    })) };
  }
  it('refuses a duplicate pair naming other slots even if the unrelated revision is correct', () => {
    const t=board(), before=JSON.stringify(t);
    for (const reason of ['与#1/#4重复：两单都在等物资，保留一条即可，槽位已满', '重复目标，合并＃１ 和 ＃４','merge duplicate goals #1 and #4']) {
      const drop={slot:5,expectedRevision:4,reason};
      expect(parseGoal({drop},t)).toMatchObject({error:expect.stringContaining('#5')});
      const typed=applyGoal(t,{kind:'drop',slot:5,confirmation:drop},stamp);
      expect(typed).toContain('未撤销');
      expect(JSON.stringify(t)).toBe(before);
    }
  });
  it('rechecks identity at mutation; a different bound project or attempt cannot be merged away', () => {
    const t=board(), drop={slot:4,expectedRevision:4,reason:'重复目标，合并到 #1'};
    const op=parseGoal({drop},t);
    if('error' in op) throw new Error(op.error);
    t.list[0]!.evidenceScope='assignment-a';
    t.list[1]!.evidenceScope='assignment-b';
    expect(applyGoal(t,op,stamp)).toContain('未撤销');
    delete t.list[1]!.evidenceScope;
    t.list[0]!.projectId='project-a';
    t.list[1]!.projectId='project-b';
    expect(parseGoal({drop},t)).toHaveProperty('error');
    expect(t.list.map(g=>g.slot)).toEqual([1,4,5]);
    t.list[1]!.projectId='project-a';
    expect(applyGoal(t,op,stamp)).not.toContain('未撤销');
    expect(t.list.map(g=>g.slot)).toEqual([1,5]);
  });
  it('preserves a valid duplicate merge and does not read unrelated item counts as goal ids', () => {
    for(const reason of ['#1 和 #4 重复，保留 #1', '合并到 #1，箱子 #41、#54 保留','委托人已明确取消，其他 #1 和 #5 继续']){
      const t=board();
      const op=parseGoal({drop:{slot:4,expectedRevision:4,reason}},t);
      if('error' in op) throw new Error(op.error);
      applyGoal(t,op,stamp);
      expect(t.list.map(g=>g.slot)).toEqual([1,5]);
    }
  });
});
