import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import { describe, expect, it } from 'vitest';
import { Executor } from '../core/executor.ts';
import { applyGoal, goalLine, goalSnapshotLine, parseGoal, type GoalTable } from '../core/goal-board.ts';
import type { SkillCall } from '../core/skills.ts';

const require = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const registry = require('minecraft-data')('1.21.1');

function rig() {
  const bot = Object.assign(new EventEmitter(), {
    registry,
    entity: { id: 1, position: new Vec3(0.5, 64, 0.5), yaw: 0, pitch: 0 },
    game: { dimension: 'overworld' },
    inventory: { items: () => [], slots: Array(46).fill(null) },
    blockAt: (position: Vec3) => ({
      name: position.y < 64 ? 'stone' : 'air',
      stateId: registry.blocksByName[position.y < 64 ? 'stone' : 'air'].defaultState,
      position,
      boundingBox: position.y < 64 ? 'block' : 'empty',
    }),
    entities: {},
    players: {},
    findBlocks: () => [],
    setControlState() {},
  });
  let id = 0;
  const exec = new Executor({
    getBot: () => bot as never,
    nextId: () => ++id,
    report() {},
    log: { child() { return this; }, info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {} } as never,
  });
  return { exec, bot };
}

describe('P2-A cross-turn blocked-target loop breaker & goal pivot', () => {
  it('ignores both forms of interrupted navigation without clearing actual terrain failures', () => {
    const { exec } = rig();
    try {
      const path = [{ skill: 'goto', at: [41, 62, 58] }] as const;
      const ledger = exec as any;
      const fail = () => ledger.recordSpatialOutcome(path, true, 'no passable exit');
      const check = () => ledger.repeatedBlockedTargetNote(path, Date.now());
      fail();
      fail();
      for (const change of ['navigation-location-changed', 'execution-context-changed']) {
        ledger.recordSpatialOutcome(path, true, 'correction', change);
        expect(check()).toBeNull();
      }
      fail();
      expect(check()).toContain('连续受阻 3 次');
      ledger.recordSpatialOutcome(path, false, '');
      expect(check()).toBeNull();
    } finally { exec.shutdown(); }
  });

  it('measures a horizontal destination in XZ and keeps real Y=0 routes independent', () => {
    const { exec, bot } = rig();
    try {
      const ledger = exec as unknown as {
        recordSpatialOutcome(steps: readonly SkillCall[], failed: boolean, why: string): void;
        repeatedBlockedTargetNote(steps: readonly SkillCall[], now: number): string | null;
      };
      const horizontal: SkillCall[] = [{skill:'goto', at:[40,0,60], groundY:true}];
      const exactHeight: SkillCall[] = [{skill:'goto', at:[40,0,60]}];
      bot.entity.position.set(41.5, 80, 60.5);
      for (let i=0;i<3;i++) ledger.recordSpatialOutcome(horizontal, true, '没有推进');
      expect(ledger.repeatedBlockedTargetNote(horizontal, Date.now())).toBeNull();
      bot.entity.position.set(41.5, 80, 85);
      expect(ledger.repeatedBlockedTargetNote(horizontal, Date.now())).toContain('[40,60]');
      expect(ledger.repeatedBlockedTargetNote(exactHeight, Date.now())).toBeNull();
      ledger.recordSpatialOutcome(horizontal, false, '');
      expect(ledger.repeatedBlockedTargetNote(horizontal, Date.now())).toBeNull();
    } finally { exec.shutdown(); }
  });

  it('allows a return to the entrance after one route failure and two solid exact cells', () => {
    const { exec, bot } = rig();
    try {
      const ledger = exec as unknown as {
        recordSpatialOutcome(steps: readonly SkillCall[], failed: boolean, why: string): void;
        repeatedBlockedTargetNote(steps: readonly SkillCall[], now: number): string | null;
      };
      const entrance: SkillCall[] = [{ skill: 'goto', at: [41, 64, 60] }];
      const route: SkillCall[] = [{ skill: 'goto', at: [43, 64, 62] }];
      bot.entity.position.set(41.5, 64, 60.5);
      ledger.recordSpatialOutcome(route, true, '走不过去: 找不到可行路线');
      for (const x of [42, 43]) {
        ledger.recordSpatialOutcome([{ skill: 'goto', exact: true, at: [x, 64, 61] }], true,
          '落点诊断: 精确落脚格的身体空间被 cobblestone (' + x + ', 64, 61) 的整格碰撞占用；邻格或高一格不满足本次精确目标。');
      }
      // After fetching supplies the previous cluster used the lower, far-away limit.
      bot.entity.position.set(40.5, 64, 110.5);
      expect(ledger.repeatedBlockedTargetNote(entrance, Date.now())).toBeNull();
      expect(exec.submitDetailed(entrance, 'append').accepted).toBe(true);
      for (let i=0;i<2;i++) ledger.recordSpatialOutcome([{skill:'goto',exact:true,at:[43,64,62]}],true,'没有接近目标');
      expect(ledger.repeatedBlockedTargetNote(entrance, Date.now())).toContain('已连续受阻 3 次');
    } finally {
      exec.shutdown();
    }
  });

  it.each([
    [65, '目标那一格站不进人:它和四周都被方块占着'],
    [0, '目标附近有能容身的空位 (40, 0, 60)，但脚下缺少支撑'],
  ] as const)('keeps failed landing Y=%i separate from corrected heights and horizontal travel', (y, why) => {
    const { exec } = rig();
    try {
      const ledger = exec as unknown as {
        recordSpatialOutcome(steps: readonly SkillCall[], failed: boolean, why: string): void;
      };
      const goto = (height: number): SkillCall[] => [{ skill: 'goto', at: [40, height, 60] }];
      for (let i = 0; i < 4; i++) ledger.recordSpatialOutcome(goto(y), true, why);
      const blocked = () => exec.submitDetailed(goto(y), 'append').rejection?.rule;
      expect(blocked()).toBe('navigation.repeated-blocked-target');
      expect(exec.submitDetailed(goto(y + 6), 'append').accepted).toBe(true);
      expect(exec.submitDetailed([{ skill: 'goto', at: [40, 0, 60], groundY: true }], 'append').accepted).toBe(true);
      ledger.recordSpatialOutcome(goto(y + 6), false, '');
      expect(blocked()).toBe('navigation.repeated-blocked-target');
      ledger.recordSpatialOutcome(goto(y), true, '走不过去: 找不到可行路线');
      expect(exec.submitDetailed(goto(y + 5), 'append').accepted).toBe(true);
      ledger.recordSpatialOutcome(goto(y), false, '');
      expect(exec.submitDetailed(goto(y), 'append').accepted).toBe(true);
    } finally {
      exec.shutdown();
    }
  });

  it('refuses repeated goto attempts to the same 8x8x8 target cluster after 3 failures across 25+ minute day/night cycles', () => {
    const r = rig();
    try {
      const execAny = r.exec as unknown as {
        recordSpatialOutcome: (steps: readonly SkillCall[], failed: boolean, why: string) => void;
        targetClusterFailures: Map<string, { firstAt: number; lastAt: number }>;
      };
      const blockedStep: SkillCall[] = [{ skill: 'goto', at: [-529, -50, 56] }];

      // Simulate 3 blocked arrivals from slightly shifted departure coordinates
      execAny.recordSpatialOutcome(blockedStep, true, '走不过去: 找不到可行路线');
      r.bot.entity.position.set(12.5, 64, 0.5);
      execAny.recordSpatialOutcome([{ skill: 'goto', at: [-527, -50, 58] }], true, '走不过去: 找不到可行路线');
      r.bot.entity.position.set(25.5, 64, -10.5);
      execAny.recordSpatialOutcome([{ skill: 'goto', at: [-530, -51, 55] }], true, '没有接近目标');

      // Age entries back 25 minutes to prove cross-day persistence (< 60 min window)
      for (const entry of execAny.targetClusterFailures.values()) {
        entry.firstAt -= 25 * 60_000;
        entry.lastAt -= 25 * 60_000;
      }

      // 4th attempt to same cluster is refused
      const refused = r.exec.submitDetailed(blockedStep, 'append');
      expect(refused.accepted).toBe(false);
      expect(refused.rejection).toMatchObject({ kind: 'repeat', rule: 'navigation.repeated-blocked-target' });
      expect(refused.receipt).toContain('过去 60 分钟内 goto 已连续受阻 3 次');
      expect(refused.receipt).toContain('换入口');
      expect(refused.receipt).not.toMatch(/清出背包空位|直接调用 mc_escape/);

      // Escape hatch 1: multi-step task starting with a non-goto recovery action is allowed
      const recovery = r.exec.submitDetailed([{ skill: 'use', at: [1, 64, 0] }, ...blockedStep], 'append');
      expect(recovery.accepted).toBe(true);

      // Escape hatch 2: dryRun scout is allowed
      const dryRun = r.exec.submitDetailed([{ skill: 'goto', at: [-529, -50, 56], dryRun: true }], 'append');
      expect(dryRun.accepted).toBe(true);

      // Escape hatch 3: a different target cluster (> 8 blocks) is allowed
      const newTarget = r.exec.submitDetailed([{ skill: 'goto', at: [-400, 64, 200] }], 'append');
      expect(newTarget.accepted).toBe(true);

      // Escape hatch 4: successful tunnel clears nearby goto cluster breaker
      const execInternal = r.exec as unknown as {
        recordTargetClusterOutcome: (
          skill: 'goto' | 'tunnel',
          target: { x: number; y: number; z: number },
          dim: string,
          failed: boolean,
          why: string,
        ) => void;
      };
      execInternal.recordTargetClusterOutcome('tunnel', { x: -528, y: -48, z: 56 }, 'overworld', false, '');
      const retryAfterTunnel = r.exec.submitDetailed(blockedStep, 'replace');
      expect(retryAfterTunnel.accepted).toBe(true);

      // Escape hatch 5: navigation policy or terrain change resets cluster breaker immediately
      const blockedStep2: SkillCall[] = [{ skill: 'goto', at: [-528, -50, 57] }];
      execAny.recordSpatialOutcome(blockedStep2, true, '钉在原地');
      execAny.recordSpatialOutcome(blockedStep2, true, '钉在原地');
      execAny.recordSpatialOutcome(blockedStep2, true, '钉在原地');
      const blockedAgain = r.exec.submitDetailed(blockedStep2, 'replace');
      expect(blockedAgain.accepted).toBe(false);
      expect(blockedAgain.rejection).toMatchObject({ kind: 'repeat', rule: 'navigation.repeated-blocked-target' });
      r.exec.clearNavigationFailures();
      expect(r.exec.submitDetailed(blockedStep2, 'replace').accepted).toBe(true);
    } finally {
      r.exec.shutdown();
    }
  });

  it('suppresses blocked next-step coordinates and appends pivot guidance only when all goals are stalled', () => {
    const table: GoalTable = { list: [] };
    const stamp = { at: 1000, realTime: '2026-12-08T22:00:00+08:00', day: 5 };
    const add1 = parseGoal({
      add: {
        text: '下矿找钻石',
        plan: [{ do: '走到 (-529,-50,56) 矿点', judgment: '到达矿点' }],
      },
    }, table);
    if ('error' in add1) throw new Error(add1.error);
    applyGoal(table, add1, stamp);

    // While active, snapshot shows 下一步
    expect(goalLine(table.list[0]!)).toContain('下一步:走到 (-529,-50,56) 矿点');
    expect(goalSnapshotLine(table.list)).not.toContain('当前无活跃目标');

    // Once blocked, blocked next-step is hidden and all-stalled pivot hint appears
    const blk = parseGoal({ block: { slot: 1, reason: '死路走不过去' } }, table);
    if ('error' in blk) throw new Error(blk.error);
    applyGoal(table, blk, stamp);

    expect(goalLine(table.list[0]!)).not.toContain('下一步:');
    expect(goalLine(table.list[0]!)).toContain('[阻塞:死路走不过去]');
    expect(goalSnapshotLine(table.list)).toContain('当前无活跃目标');
    expect(goalSnapshotLine(table.list)).toContain('scene_graph');
  });
});
