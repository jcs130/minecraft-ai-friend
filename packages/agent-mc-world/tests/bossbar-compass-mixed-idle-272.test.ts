import { describe, expect, it, vi } from 'vitest';
import {
  bossBarChange,
  describeIdleWork,
  IdleReadinessWakePolicy,
  readBossBarHud,
  type BossBarReading,
} from '../src/client/index.ts';
import { actionStateText } from '../core/action-feedback.ts';
import { methodHarness } from './method-harness.ts';

describe('272 Fix 4: compass/tracker BossBar jitter suppression', () => {
  it('keeps a full tracking bar out of progress and suppresses boundary jitter until a real crossing', () => {
    const r = methodHarness('1.21.1');
    try {
      const emit = vi.spyOn(r.world as never as { emit(...args: unknown[]): unknown }, 'emit').mockImplementation(() => undefined);
      (r.world as never as { hookBotEvents(bot: unknown): void }).hookBotEvents(r.bot);
      const marker = (distance: number, name = '客商') => `${name} ↑ ${distance}格 维度(world) -30, 44, -135`;
      const raw = { entityUUID: 'compass', title: { text: marker(80) }, health: 1 };
      Object.assign(r.bot, { bossBars: { tracker: raw } });
      r.bot.emit('bossBarCreated', raw);
      for (const distance of [49, 48, 47, 50, 47]) {
        raw.title.text = marker(distance);
        r.bot.emit('bossBarUpdated', raw);
      }
      expect(emit).toHaveBeenCalledTimes(1);
      const hud = r.world.requestFacts()!.parts?.find(p => p.key === 'hud')?.text ?? '';
      expect(hud).toContain(marker(47));
      expect(hud).not.toContain('100%');
      expect(readBossBarHud({ tracker: raw })[0].progress).toBe(1);
      for (const title of [marker(43), marker(49, '铁匠'), marker(12,'铁匠')]) {
        raw.title.text = title;
        r.bot.emit('bossBarUpdated', raw);
      }
      expect(emit).toHaveBeenCalledTimes(4);
      for (const [,text] of emit.mock.calls) {
        expect(text).toContain('导航');
        expect(text).not.toContain('100%');
      }
    } finally { r.close(); }
  });

  const bar = (title: string, id = 'tracker-1', progress = 1): BossBarReading => ({
    id,
    title,
    kind: 'status',
    progress,
  });

  it('ignores only near arrival jitter, never stages, new anchors, progress or deadlines', () => {
    const title = '客商 ● 1格 地表(world) -52, 64, 111 · 查看商品';
    const head = '客商 ● 3格 地表(world) -52, 66, 111 · 查看商品';
    for (const [from, to] of [[title, head], [head, title]] as const) {
      expect(bossBarChange(bar(from), bar(to))).toBeNull();
      expect(bossBarChange(bar(from), bar(to), 10, false)).toBeNull();
    }
    for (const changed of [head.replace('客商', '铁匠'), head.replace('world', 'other'),
      head.replace('-52', '-53'), head.replace('111', '110'), head.replace('66', '70'),
      head.replace('3格', '13格'), head.replace('查看', '卖出')]) {
      expect(bossBarChange(bar(title), bar(changed))).toBe('stage');
    }
    expect(bossBarChange(bar(title), bar(head,'new-id'))).toBe('stage');
    expect(bossBarChange(bar(title), bar(head,'tracker-1',0.45))).toBe('progress');
    expect(bossBarChange(bar(title + ' 12s left'), bar(head + ' 9s left'))).toBe('deadline');
    expect(bossBarChange(bar('● 1格 要求'), bar('● 3格 要求'))).toBe('stage');
    expect(bossBarChange(bar('● 1格 12, 64, -30'), bar('● 2格 12, 64, -30'))).toBe('stage');
    expect(bossBarChange(bar('Scout ● 3m overworld (12, 64, -30)'),
      bar('Scout ● 4m overworld (12, 65, -30)'))).toBeNull();
  });

  it('keeps the latest near marker available without waking for a stationary head/feet cycle', () => {
    const r = methodHarness('1.21.1');
    try {
      const emit = vi.spyOn(r.world as never as { emit(...args: unknown[]): unknown }, 'emit').mockImplementation(() => undefined);
      (r.world as never as { hookBotEvents(bot: unknown): void }).hookBotEvents(r.bot);
      const raw = { entityUUID:'tracker', title:{text:'Scout ● 1 block overworld (5, 65, -8)'}, health:1 };
      Object.assign(r.bot, {bossBars:{tracker:raw}});
      r.bot.emit('bossBarCreated',raw);
      expect(emit).toHaveBeenCalledTimes(1);
      emit.mockClear();
      for (let i=0;i<31;i++) {
        raw.title={text:i%2 ? 'Scout ● 1 block overworld (5, 65, -8)' : 'Scout ● 3 blocks overworld (5, 67, -8)'};
        r.bot.emit('bossBarUpdated',raw);
      }
      expect(emit).not.toHaveBeenCalled();
      expect(r.world.requestFacts()!.parts?.find(p=>p.key==='hud')?.text).toContain('5, 67, -8');
      raw.title={text:raw.title.text.replace('Scout','Guide')};
      r.bot.emit('bossBarUpdated',raw);
      expect(emit).toHaveBeenCalledTimes(1);
    } finally { r.close(); }
  });

  it('suppresses per-second direction arrow, distance and moving-target coordinate jitter while preserving target/world/proximity transitions', () => {
    const a = bar('农民·46ba ↓ 343格 主世界(world) -341, 69, -324');
    const b = bar('农民·46ba ↘ 342格 主世界(world) -342, 70, -323');
    const c = bar('农民·46ba ↗ 247格 主世界(world) -331, 68, -323');
    expect(bossBarChange(a, b)).toBeNull();
    expect(bossBarChange(a, b, 10, false)).toBeNull();
    expect(bossBarChange(b, c)).toBeNull();

    // Meaningful transitions still emit 'stage':
    expect(bossBarChange(c, bar('农民·46ba → 35格 主世界(world) -331, 68, -323'))).toBe('stage');
    expect(bossBarChange(
      bar('农民·46ba → 35格 主世界(world) -331, 68, -323'),
      bar('农民·46ba ↑ 8格 主世界(world) -331, 68, -323'),
    )).toBe('stage');
    expect(bossBarChange(c, bar('铁匠·12ab ↗ 247格 主世界(world) -331, 68, -323'))).toBe('stage');
    expect(bossBarChange(c, bar('农民·46ba ↗ 247格 下界(world_nether) -331, 68, -323'))).toBe('stage');

    // English compass/tracker bar works identically:
    expect(bossBarChange(
      bar('Scout ↗ 120m overworld (12, 64, -30)'),
      bar('Scout ← 118m overworld (13, 64, -31)'),
    )).toBeNull();

    // Static coordinates WITHOUT compass arrow are untouched:
    expect(bossBarChange(bar('落点 X=12:34'), bar('落点 X=12:33'))).toBe('stage');
    expect(bossBarChange(bar('目标坐标 -341, 69, -324'), bar('目标坐标 -340, 69, -324'))).toBe('stage');
  });

  it('emits only appeared (not 100+ wakes) on packet ingress while keeping live exact coords in HUD', () => {
    const r = methodHarness('1.21.1');
    try {
      const emit = vi.spyOn(r.world as never as { emit(...args: unknown[]): unknown }, 'emit').mockImplementation(() => undefined);
      (r.world as never as { hookBotEvents(bot: unknown): void }).hookBotEvents(r.bot);
      const raw = {
        entityUUID: 'npc-tracker',
        title: { text: '农民·46ba ↓ 343格 主世界(world) -341, 69, -324' },
        health: 1,
      };
      Object.assign(r.bot, { bossBars: { tracker: raw } });
      r.bot.emit('bossBarCreated', raw);
      expect(emit).toHaveBeenCalledTimes(1);
      emit.mockClear();

      for (const title of [
        '农民·46ba ↘ 342格 主世界(world) -341, 69, -323',
        '农民·46ba ← 340格 主世界(world) -342, 68, -322',
        '农民·46ba ↑ 260格 主世界(world) -331, 68, -324',
        '农民·46ba ↖ 243格 主世界(world) -330, 68, -325',
      ]) {
        raw.title = { text: title };
        r.bot.emit('bossBarUpdated', raw);
      }
      expect(emit).not.toHaveBeenCalled();
      const hud = r.world.requestFacts()!.parts?.find(p => p.key === 'hud')?.text ?? '';
      expect(hud).toContain('农民·46ba ↖ 243格 主世界(world) -330, 68, -325');
      expect(readBossBarHud({ tracker: raw })[0].title).toContain('-330, 68, -325');
    } finally {
      r.close();
    }
  });
});

describe('272 Fix 5: mixed paused + blocked goal board exits silent idle dead zone', () => {
  it('preserves pausedGoalsOnly/blockedGoalsOnly contracts while exposing inactiveMix and actionable parkedOpportunity', () => {
    const r = methodHarness('1.21.1');
    try {
      const w = r.world as any;
      const plan = [
        { do: '完成阶段一', judgment: '实测完成阶段一' },
        { do: '完成阶段二', judgment: '实测完成阶段二' },
      ];
      w.setGoal({ add: { text: '收集8朵虞美人', plan } });
      w.setGoal({ add: { text: '结伴通关试炼塔第2层', plan } });
      w.setGoal({ add: { text: '公会晋升考试', plan } });
      const now = Date.now();
      const live = w.goalTable().list;
      expect(live).toHaveLength(3);
      const mixedBoard = [
        { ...live[0], status: 'paused', pausedReason: '花源待查' },
        { ...live[1], status: 'blocked', blockerReason: '仅一人在集结点，缺队友', blockedSince: now - 10_000 },
        { ...live[2], status: 'blocked', blockerReason: '晋升考试审核中', blockedSince: now - 5_000 },
      ];

      const focus = w.sceneGoals(null, now, mixedBoard);
      // Existing strict contracts remain untouched:
      expect(focus.pausedGoalsOnly).toBe(false);
      expect(focus.blockedGoalsOnly).toBeUndefined();
      // New mixed inactive readout is populated:
      expect(focus.inactiveMixGoals).toEqual({ paused: [1], blocked: [2, 3] });

      const work = w.idleWorkFacts({ dimension: 'overworld', position: r.bot.entity.position }, mixedBoard, now, focus);
      expect(work?.inactiveMix).toMatchObject({
        paused: [1],
        blocked: [2, 3],
        obstacle: { slot: 3, reason: '晋升考试审核中' },
      });
      const lines = describeIdleWork(work).join('\n');
      expect(lines).toContain('#1 暂停、#2/#3 受阻');
      expect(lines).toContain('当前无进行中目标');
      expect(lines).toContain('独立可验收的小事');

      const stateText = actionStateText(
        { observedAt: now, running: null, waiting: [], hold: null } as any,
        { at: now, gates: [], inactiveMixGoals: { paused: [1], blocked: [2, 3] } },
        now,
      );
      expect(stateText).toContain('#1 暂停、#2/#3 受阻');

      // IdleReadinessWakePolicy offers concrete guidance on retry and fires one due recheck at 120s:
      const policy = new IdleReadinessWakePolicy({
        initialIdleMs: 12_000,
        retryAfterCueMs: 20_000,
        recheckAfterRetryMs: 60_000,
        maxRechecks: 1,
      });
      const makeFacts = (at: number) => ({
        world: { key: 'minecraft:overworld' },
        performanceActivity: { mode: 'idle' as const, scopeId: 's1', observedAt: at },
        liveQueue: { observedAt: at, running: null, waiting: [], hold: null },
        readiness: { at, gates: [], inactiveMixGoals: { paused: [1], blocked: [2, 3] } },
        idleWork: { ...work!, sampledAtMs: at },
      }) as any;

      expect(policy.sample({ nowMs: 1_000, ready: true, busy: false })).toBeNull();
      expect(policy.sample({ nowMs: 13_000, ready: true, busy: false })).toBe('initial');
      const atRetry = policy.parkedOpportunity(makeFacts(33_000), 33_000, true);
      expect(atRetry?.advice).toContain('#1 暂停、#2/#3 受阻');
      expect(atRetry?.due).toBe(false);
      expect(policy.sample({ nowMs: 33_000, ready: true, busy: false, recheck: atRetry?.due })).toBe('retry');

      const atRecheck = policy.parkedOpportunity(makeFacts(125_000), 125_000, true);
      expect(atRecheck?.due).toBe(true);
      expect(policy.sample({ nowMs: 125_000, ready: true, busy: false, recheck: atRecheck?.due })).toBe('recheck');
    } finally {
      r.close();
    }
  });
});
