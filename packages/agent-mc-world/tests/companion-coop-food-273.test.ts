import { describe, expect, it } from 'vitest';
import { Vec3 } from 'vec3';
import minecraftData from 'minecraft-data';
import {
  bindEntityIdentityResolver,
  observedEntityIdentity,
  observedEntityLabel,
  type EntityIdentity,
} from '../core/entity-identity.ts';
import { narrateWorldSegments, snapshotFromBot } from '../core/terrain.ts';
import { precheckStep, type PrecheckDeps } from '../core/precheck.ts';
import { describeIdleWork, IdleReadinessWakePolicy } from '../src/client/index.ts';
import { methodHarness } from './method-harness.ts';

describe('273 Core Fix A: player-projected self-owned companion layered out of commentary and stabilized', () => {
  it('resolves attested display-only player projections as self-owned companions while never overriding real player accounts', () => {
    const r = methodHarness('1.21.1');
    const selfUuid = '822d173a-7181-3b9b-be60-804f29b24ecc';
    const projectedUuid = '40000000-0000-2000-8000-000000000042';
    Object.assign(r.bot, { player: { uuid: selfUuid } });

    const attested: EntityIdentity = {
      uuid: projectedUuid,
      kind: 'companion',
      name: '肥鱼',
      label: '[伙伴] 肥鱼',
      ownerUuid: selfUuid,
      source: 'test-companions/v1',
      observedAt: '2026-12-19T13:20:00.000Z',
    };
    const release = bindEntityIdentityResolver(r.bot, entity =>
      entity.uuid?.toLowerCase() === projectedUuid ? attested : null,
    );

    try {
      // Real player account (v4 Mojang / v3 offline UUID) is NEVER overridden:
      const realPlayerUuid = '550e8400-e29b-41d4-a716-446655440000';
      expect(observedEntityIdentity(r.bot, {
        type: 'player',
        name: 'player',
        username: 'Kirito',
        uuid: realPlayerUuid,
      })).toBeNull();
      expect(observedEntityLabel(r.bot, {
        type: 'player',
        name: 'player',
        username: 'Kirito',
        uuid: realPlayerUuid,
      })).toBe('Kirito');

      // Display-only player-projected companion resolves cleanly:
      const feiyuRaw = {
        id: 73440405,
        uuid: projectedUuid,
        type: 'player',
        name: 'player',
        username: '§b[伙伴] §f肥鱼',
        height: 1.8,
        position: new Vec3(0, 64, -2),
        velocity: new Vec3(0, 0, 0),
        metadata: [],
      };
      const pigRaw = {
        id: 73440158,
        uuid: '50000000-0000-4000-8000-000000000158',
        type: 'animal',
        name: 'pig',
        height: 0.9,
        position: new Vec3(4, 64, -6),
        velocity: new Vec3(0, 0, 0),
        metadata: [],
      };
      r.bot.entities[73440405] = feiyuRaw;
      r.bot.entities[73440158] = pigRaw;

      const snap1 = snapshotFromBot(r.bot, { scanBlocks: false });
      const life1 = narrateWorldSegments(snap1).find(s => s.key === 'life')!;
      // Omitted from auto-commentary projection:
      expect(life1.commentaryText).not.toContain('肥鱼');
      expect(life1.commentaryText).toContain('猪');
      // Truthfully labeled in main snapshot (not "外观显示名，不能据此私聊或认定队友") and placed after world entities:
      expect(life1.text).toContain('常态随行伙伴');
      expect(life1.text).toContain('归属本人');
      expect(life1.text).not.toContain('外观显示名');
      expect(life1.text.indexOf('猪')).toBeLessThan(life1.text.indexOf('肥鱼'));

      // Moving companion around the player does not dirty lifeCmp when other entities stay put:
      r.bot.entities[73440405] = { ...feiyuRaw, position: new Vec3(3, 64, 3) };
      const snap2 = snapshotFromBot(r.bot, { scanBlocks: false });
      const life2 = narrateWorldSegments(snap2).find(s => s.key === 'life')!;
      expect(life2.cmp).toBe(life1.cmp);
    } finally {
      release();
      r.close();
    }
  });
});

describe('273 Core Fix B: co-op partner wait surfaces anti-camping solo guidance', () => {
  it('populates collaborationWait when sole active goal is held on an absent partner and nudges away from indefinite platform camping', () => {
    const r = methodHarness('1.21.1');
    try {
      const w = r.world as any;
      const plan = [{ do: '等待ag_Naruto实际到达试炼集合平台围墙内并确认参与', judgment: '队友到场' }];
      w.setGoal({ add: { text: '千灯花礼', plan } });
      w.setGoal({ add: { text: '结伴完成试炼塔第2层', plan } });
      const now = Date.now();
      const live = w.goalTable().list;
      const board = [
        { ...live[0], status: 'paused', pausedReason: '花源待查' },
        { ...live[1], status: 'active' },
      ];
      w.extensionGoalRequirement = () => ({
        slots: [2],
        expiresAt: now + 60_000,
        players: 2,
      });
      w.goalAdjustment = () => ({ phase: 'waiting' });

      const focus = w.sceneGoals(null, now, board);
      expect(focus.collaboration).toMatchObject({ slot: 2, phase: 'waiting' });
      const work = w.idleWorkFacts({ dimension: 'overworld', position: r.bot.entity.position }, board, now, focus);
      expect(work?.collaborationWait).toMatchObject({ slot: 2, phase: 'waiting', paused: [1] });
      const text = describeIdleWork(work).join('\n');
      expect(text).toContain('协作目标 #2');
      expect(text).toContain('不要一直蹲在集合点空等');

      // Also verify followThrough anti-camping note when active goal next step is waiting for partner:
      const policy = new IdleReadinessWakePolicy();
      const makeFacts = (at: number) => ({
        world: { key: 'minecraft:overworld' },
        performanceActivity: { mode: 'idle' as const, scopeId: 's1', observedAt: at },
        liveQueue: { observedAt: at, running: null, waiting: [], hold: null },
        readiness: { at, gates: [] },
        idleWork: {
          sampledAtMs: at,
          goal: {
            slot: 2,
            revision: 61,
            text: '结伴完成试炼塔第2层',
            next: '等待ag_Naruto实际到达试炼集合平台围墙内并确认参与',
            completed: 1,
            total: 4,
          },
        },
      }) as any;
      expect(policy.followThrough(makeFacts(10_000), 10_000)).toBeUndefined();
      const second = policy.followThrough(makeFacts(40_000), 40_000);
      expect(second?.note).toContain('不要继续蹲在集合点空等');
    } finally {
      r.close();
    }
  });
});

describe('273 Core Fix C: explicit self-poisoning warning at non-starving hunger', () => {
  it('warns clearly against eating pufferfish at 16/20 hunger while keeping soft risky contract intact', () => {
    const registry = minecraftData('1.21.1');
    const deps = { learned: { list: [] }, blueprints: { list: [] } } as unknown as PrecheckDeps;
    const bot = {
      registry,
      food: 16,
      inventory: { items: () => [{ name: 'pufferfish', count: 2 }], slots: [] },
    } as never;
    const note = precheckStep(bot, { skill: 'eat', item: 'pufferfish' }, deps);
    expect(note).toMatchObject({ level: 'soft', rule: 'eat.risky' });
    expect(note?.text).toContain('中毒 II 60 秒');
    expect(note?.text).toContain('当前饥饿 16/20 尚不危急');
    expect(note?.text).toContain('只会扣血无法回血');
  });
});
