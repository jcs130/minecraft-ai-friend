import { expect, it } from 'vitest';
import { applyGoal, parseGoal, type GoalTable } from '../core/goal-board.ts';
import { recordExploration } from '../core/goal-exploration.ts';
import { goalPlanSummary } from '../core/goal-plan.ts';

const approach = { id: 'meet', do: '走到玩家身边', judgment: '在玩家附近' };
const talk = { id: 'talk', do: '确认看到他后说话，听他想去哪儿', judgment: '对话记录显示已交流' };
const invite = { id: 'invite', do: '发出邀请', judgment: '邀约已发出' };
const reply = { id: 'reply', do: '等待收到回复', judgment: '听到对方回复' };
const travel = { id: 'depart', do: '商量好一起走到附近有意思的地方', judgment: '观察到两人一起移动' };
const level = 'test:level';

function write(table: GoalTable, args: Record<string, unknown>, at = 300) {
  const op = parseGoal(args, table);
  if ('error' in op) throw Error(op.error);
  return applyGoal(table, op, { day: null, at, realTime: new Date(at).toISOString() }, undefined, undefined, level);
}
function fixture(...steps: unknown[]) {
  const table: GoalTable = { list: [] };
  write(table, { add: { text: '一起去走走', kind: 'social', target: 'ExamplePlayer', plan: steps } }, 100);
  return table;
}
const mark = (step: string, judgment: string) => ({ milestone: { slot: 1, step, judgment } });

it('distinguishes reaching a player, sending an invite, receiving a reply and departing', () => {
  const table = fixture(approach, talk, travel);
  const near = '已贴近目标玩家';
  expect(write(table, mark('meet', near), 150)).toContain('现场判断');
  const before = structuredClone(table);
  expect(write(table, mark('talk', near))).toContain('判断没登记');
  expect(write(table, mark('talk', '已当面邀约，等待对方回复并商量目的地'))).toContain('判断没登记');
  expect(table).toEqual(before);
  expect(write(table, mark('talk', '对方答应了，想到河边走走'))).toContain('现场判断');
  expect(write(table, mark('depart', '两人已约好一起出发'))).toContain('判断没登记');
  expect(write(table, mark('depart', '同伴已在身边，两人一起走了12格'))).toContain('现场判断');
  expect(goalPlanSummary(table.list[0].plan).completed).toBe(3);
});

it('a valid landmark observation does not prove a conversation', () => {
  const table = fixture({ ...talk, do: '在地标前和同伴说话' });
  const [seen] = recordExploration(table.list[0], [{ world: level, source: 'visible-block',
    label: 'oak_sign', observer: [0, 64, 0], at: [2, 64, 0], seenAt: 200 }]);
  const op = mark('talk', '已靠近同伴');
  expect(write(table, { milestone: { ...op.milestone, evidenceId: seen.id } })).toContain('判断没登记');
  expect(table.list[0].plan.steps[0]).toMatchObject({ state: 'pending', evidence: null });
});

it.each([
  [invite, '已走到玩家身边'],
  [reply, '已发出邀约'],
  [reply, '还没收到对方回复'],
  [reply, '未收到回复'],
  [reply, '还没答应'],
  [reply, '已当面邀约，等待对方答应'],
  [talk, '对方还在附近，尚未回应'],
  [travel, '已同意一起出发，仍在等同伴回复'],
  [travel, '已贴近目标玩家，但还没出发'],
  [travel, '已走近同伴，仍在等回复'],
  [travel, '已到达他身边'],
  [{ ...talk, judgment: 'A conversation with the player' }, 'Player nearby'],
] as const)('does not advance on a weaker result: %s, %s', (step, note) => {
  const table = fixture(step);
  expect(write(table, mark(step.id, note))).toContain('判断没登记');
  expect(write(table, { done: 1 })).toContain('还不能结案');
});

it.each([
  [approach, '已靠近同伴，对方还没回话'],
  [invite, '已当面邀约，等待对方回复'],
  [reply, '起先没收到回复，后来对方明确拒绝了'],
  [reply, '走到对方身边后终于等到回复'],
  [talk, '走近后已收到答复，决定留在村里'],
  [travel, '之前约好结伴出发，随后已经一起出发'],
  [{ ...talk, do: '调查同伴是否回复', judgment: '记录有无回复' }, '在附近找到了，尚未回复'],
  [{ ...talk, do: '检查附近地形', judgment: '已发现可用水源' }, '看到附近有一口井'],
] as const)('preserves a fulfilled narrower or corrected result: %s, %s', (step, note) => {
  expect(write(fixture(step), mark(step.id, note))).toContain('现场判断');
});

it('refuses to attach a different blocker to a completed step until reopened', () => {
  const table = fixture(talk, travel);
  write(table, mark('talk', '已和对方交流过目的地'));
  const before = structuredClone(table);
  const hold = { block: { slot: 1, step: 'talk', reason: '另一位同伴尚未到场' } };
  expect(write(table, hold)).toContain('reopen');
  expect(table).toEqual(before);
  write(table, { reopen: { slot: 1, step: 'talk', reason: '前次确认对象有误' } });
  expect(write(table, hold)).toContain('标记为阻塞');
});

it('does not suggest reopening a mechanically verified step', () => {
  const table = fixture({ id: 'check', do: '核对食物', verify: { source: 'inventory', item: 'bread', count: '>=1' } });
  table.list[0].plan.steps[0].state = 'verified';
  const before = structuredClone(table);
  const receipt = write(table, { block: { slot: 1, step: 'check', reason: '缺少路标' } });
  expect(receipt).toContain('未标记阻塞');
  expect(receipt).not.toContain('reopen');
  expect(table).toEqual(before);
});
