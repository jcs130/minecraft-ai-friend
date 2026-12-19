import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bot } from 'mineflayer';
import pathfinderPkg, { Movements } from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Bridge, installMovementPostureDriver } from '../core/bridge.ts';
import { CombatSession, type CombatTuning } from '../core/combat.ts';
import { installWallGap } from '../core/mineflayer-fixes.ts';
import { attackDeadlineMs, skillAttack } from '../core/melee.ts';
import { installPathfinderPerf } from '../core/pathfinder-perf.ts';
import { installPartialBlockStartRepair } from '../core/pathfinder-start.ts';
import { installDoorWaypointRepair } from '../core/path-waypoints.ts';
import {
  defaultPolicy,
  FALLBACK_DEFAULTS,
  parsePolicy,
  PolicyBook,
  POLICY_SCHEMA,
  renderPolicy,
  renderPolicyEnv,
} from '../core/policy.ts';
import { parseSteps } from '../core/skills.ts';
import { activeMovementPosture, dropOwnedGoal, registerMovementPostureSync, setOwnedGoal, stallBlocked, withMovementPosture } from '../core/travel.ts';
import { Reflexes, runSkill, type TaskReport } from '../core/executor.ts';
import { methodHarness } from './method-harness.ts';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});

afterEach(() => {
  vi.useRealTimers();
});

const quietLog = {
  child() { return this; },
  info() {},
  warn() {},
  error() {},
  debug() {},
  trace() {},
  emit() {},
} as never;

interface FakeFoe {
  id: number;
  name: string;
  isValid: boolean;
  position: Vec3;
  height: number;
  width: number;
  velocity: { x: number; y: number; z: number };
}

function makeFoe(id: number, name: string, x: number, z = 0.5): FakeFoe {
  return {
    id,
    name,
    isValid: true,
    position: new Vec3(x, 64, z),
    height: 1.95,
    width: 0.6,
    velocity: { x: 0, y: 0, z: 0 },
  };
}

function makeCombatBot(foes: FakeFoe[] = [], health = 20, extraItems: Array<{ name: string; type: number; count: number }> = []) {
  const bot = new EventEmitter() as unknown as Record<string, unknown> & EventEmitter;
  const attacks: number[] = [];
  const controls: Record<string, boolean> = {};
  const sword = { name: 'iron_sword', type: 1, count: 1 };
  const items = [sword, ...extraItems];
  bot.entity = {
    id: 1,
    position: new Vec3(0.5, 64, 0.5),
    yaw: 0,
    velocity: new Vec3(0, 0, 0),
    onGround: true,
  };
  bot.health = health;
  bot.food = 10;
  bot.entities = Object.fromEntries(foes.map((f) => [f.id, f]));
  bot.heldItem = sword;
  bot.inventory = { items: () => items, slots: [] as unknown[] };
  bot.registry = {
    entitiesByName: { piglin: { metadataKeys: ['flags', 'baby'] } },
    foodsByName: { cooked_beef: { foodPoints: 8 }, bread: { foodPoints: 5 } },
  };
  bot.equip = vi.fn(async () => {});
  bot.lookAt = vi.fn(async () => {});
  bot.consume = vi.fn(async () => {});
  bot.attack = (e: { id: number }) => { attacks.push(e.id); };
  bot.setControlState = (k: string, v: boolean) => { controls[k] = v; };
  bot.getControlState = (k: string) => Boolean(controls[k]);
  bot.clearControlStates = () => { for (const k of Object.keys(controls)) controls[k] = false; };
  bot.controlState = controls;
  bot.blockAt = (p: { y: number }) => ({
    name: p.y < 64 ? 'stone' : 'air',
    boundingBox: p.y < 64 ? 'block' : 'empty',
    getProperties: () => ({}),
    shapes: p.y < 64 ? [[0, 0, 0, 1, 1, 1]] : [],
  });
  bot.world = { raycast: () => null };
  bot.pathfinder = { setGoal: () => {} };
  return { bot: bot as never, attacks, controls };
}

function makeCombatSession(bot: unknown, over: Partial<CombatTuning> = {}) {
  const events: Array<{ text: string; urgent: boolean }> = [];
  const calls = { suspended: 0, resumed: 0, suspendedBy: [] as string[] };
  const session = new CombatSession({
    getBot: () => bot as Bot,
    tuning: () => ({
      enabled: true,
      engageRadius: 3,
      chaseMax: 6,
      maxSec: 30,
      space: 2.6,
      busyRatio: 60,
      cooldownSec: 60,
      fleeHealth: 10,
      fight: 'armed',
      ...over,
    }),
    envBusy: () => false,
    suspendTasks: (by) => {
      calls.suspended += 1;
      calls.suspendedBy.push(by);
    },
    resumeTasks: () => {
      calls.resumed += 1;
      return null;
    },
    emit: (text, urgent) => {
      events.push({ text, urgent });
    },
    log: quietLog,
  });
  return { session, events, calls };
}

describe('mc_policy expanded agent autonomy contract', () => {
  it('parses, validates, renders, and classifies persistence vs volatile resets', () => {
    expect(POLICY_SCHEMA).toHaveProperty('properties.onHurt.enum', ['default', 'fight', 'flee', 'report', 'ignore']);
    expect(POLICY_SCHEMA).toHaveProperty('properties.stopMode.enum', ['retreat', 'halt']);
    expect(POLICY_SCHEMA).toHaveProperty('properties.posture.enum', ['auto', 'walk', 'sneak', 'sprint']);

    const parsed = parsePolicy({
      noFight: [],
      reportOnly: ['warden', 'ender_dragon'],
      fleeHealth: 0,
      onHurt: 'report',
      stopMode: 'halt',
      posture: 'sneak',
      avoidBlocks: ['sculk_sensor', 'sculk_shrieker'],
      avoidMobs: ['warden'],
      avoidMobRadius: 10,
      autoEat: 'off',
      waterTrapEscape: 'off',
      fallStop: 'off',
    });
    expect(parsed.notes).toEqual([]);
    expect(parsed.patch).toEqual({
      noFight: [],
      reportOnly: ['warden', 'ender_dragon'],
      fleeHealth: 0,
      onHurt: 'report',
      stopMode: 'halt',
      posture: 'sneak',
      avoidBlocks: ['sculk_sensor', 'sculk_shrieker'],
      avoidMobs: ['warden'],
      avoidMobRadius: 10,
      autoEat: 'off',
      waterTrapEscape: 'off',
      fallStop: 'off',
    });

    const reset = parsePolicy({ noFight: 'default', reportOnly: 'default', fleeHealth: 'default' });
    expect(reset.notes).toEqual([]);
    expect(reset.patch).toEqual({ noFight: null, reportOnly: null, fleeHealth: null });

    const invalid = parsePolicy({ fleeHealth: -1, avoidMobRadius: 25, onHurt: 'cry', stopMode: 'jump', posture: 'crawl' });
    expect(invalid.notes).toHaveLength(5);

    const state = { ...defaultPolicy(), ...parsed.patch };
    const full = renderPolicy(state, FALLBACK_DEFAULTS);
    expect(full).toContain('自动禁战名单已清空');
    expect(full).toContain('低血自动撤退关闭');
    expect(full).toContain('受击只报告不打断任务');
    expect(full).toContain('mc_stop 停战时原地收手');
    expect(full).toContain('移动姿态潜行');
    expect(full).toContain('寻路避开方块');
    expect(full).toContain('寻路避让实体');
    expect(full).toContain('自动进食关闭');
    expect(full).toContain('水中受困自动传送关闭');
    expect(full).toContain('高处坠落自动停手冻队列关闭');

    expect(renderPolicyEnv(defaultPolicy())).toBe('');
    expect(renderPolicyEnv(state)).toContain('自动禁战名单已清空');

    const dir = mkdtempSync(join(tmpdir(), 'mc-autonomy-policy-'));
    try {
      const file = join(dir, 'policy.json');
      const book = new PolicyBook(file);
      // Volatile-only patch must not create policy.json
      book.set({ fleeHealth: 0, autoEat: 'off', waterTrapEscape: 'off', fallStop: 'off' });
      expect(existsSync(file)).toBe(false);

      // Persistent fields trigger save, volatile fields are excluded from disk and reset on reload
      book.set(parsed.patch);
      expect(existsSync(file)).toBe(true);
      const disk = JSON.parse(readFileSync(file, 'utf8'));
      expect(disk).toHaveProperty('noFight', []);
      expect(disk).toHaveProperty('onHurt', 'report');
      expect(disk).toHaveProperty('stopMode', 'halt');
      expect(disk).toHaveProperty('posture', 'sneak');
      expect(disk).toHaveProperty('avoidMobRadius', 10);
      expect(disk).not.toHaveProperty('fleeHealth');
      expect(disk).not.toHaveProperty('autoEat');
      expect(disk).not.toHaveProperty('waterTrapEscape');
      expect(disk).not.toHaveProperty('fallStop');

      const reloaded = new PolicyBook(file);
      expect(reloaded.get()).toMatchObject({
        noFight: [],
        reportOnly: ['warden', 'ender_dragon'],
        onHurt: 'report',
        stopMode: 'halt',
        posture: 'sneak',
        avoidBlocks: ['sculk_sensor', 'sculk_shrieker'],
        avoidMobs: ['warden'],
        avoidMobRadius: 10,
        fleeHealth: null,
        autoEat: 'default',
        waterTrapEscape: 'default',
        fallStop: 'default',
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('CombatSession de-hardcoded engagement, retreat, and stop behaviors', () => {
  it('engages warden when noFight is empty on both watchTick and onHurtBy', async () => {
    const { bot, attacks } = makeCombatBot([makeFoe(9, 'warden', 2.4)]);
    const { session, events } = makeCombatSession(bot, { noFight: new Set() });
    session.start();
    try {
      await vi.advanceTimersByTimeAsync(300);
      expect(session.fighting).toBe(true);
      for (let i = 0; i < 20; i++) {
        (bot as EventEmitter).emit('physicsTick');
        await vi.advanceTimersByTimeAsync(50);
      }
      expect(attacks.length).toBeGreaterThan(0);
      expect(events.map(e => e.text).join('\n')).not.toContain('打不过');
    } finally {
      session.stop();
    }

    const r2 = makeCombatBot([makeFoe(9, 'warden', 2.4)]);
    const c2 = makeCombatSession(r2.bot, { noFight: new Set() });
    expect(c2.session.onHurtBy(9, 'warden')).toBe(true);
    expect(c2.session.fighting).toBe(true);
    c2.session.stop();
  });

  it('reportOnly reports warden hit without suspending tasks or retreating', () => {
    const { bot } = makeCombatBot([makeFoe(9, 'warden', 2.5)]);
    const { session, events, calls } = makeCombatSession(bot, {
      reportOnly: new Set(['warden']),
    });
    expect(session.onHurtBy(9, 'warden')).toBe(false);
    expect(calls.suspended).toBe(0);
    expect(session.active).toBe(false);
    expect(events[0]?.text).toContain('不在自动撤退之列');
    session.stop();
  });

  it('fleeHealth: 0 disables low-HP retreat gate during engagement and ticks', async () => {
    const { bot, attacks } = makeCombatBot([makeFoe(5, 'zombie', 2.2)], 2);
    const { session } = makeCombatSession(bot, { fleeHealth: 0 });
    session.start();
    try {
      await vi.advanceTimersByTimeAsync(300);
      expect(session.fighting).toBe(true);
      expect(session.reactionState().retreating).toBe(false);
      for (let i = 0; i < 20; i++) {
        (bot as EventEmitter).emit('physicsTick');
        await vi.advanceTimersByTimeAsync(50);
      }
      expect(attacks.length).toBeGreaterThan(0);
    } finally {
      session.stop();
    }
  });

  it('supports onHurt modes: report, ignore, and flee at full HP', () => {
    const rReport = makeCombatBot([makeFoe(4, 'zombie', 2.5)]);
    const cReport = makeCombatSession(rReport.bot, { onHurt: 'report' });
    expect(cReport.session.onHurtBy(4, 'zombie')).toBe(true);
    expect(cReport.calls.suspended).toBe(0);
    expect(cReport.session.active).toBe(false);
    expect(cReport.events[0]?.text).toContain('只报不接管');
    cReport.session.stop();

    const rIgnore = makeCombatBot([makeFoe(4, 'zombie', 2.5)]);
    const cIgnore = makeCombatSession(rIgnore.bot, { onHurt: 'ignore' });
    expect(cIgnore.session.onHurtBy(4, 'zombie')).toBe(true);
    expect(cIgnore.calls.suspended).toBe(0);
    expect(cIgnore.session.active).toBe(false);
    expect(cIgnore.events).toHaveLength(0);
    cIgnore.session.stop();

    const rFlee = makeCombatBot([makeFoe(4, 'zombie', 2.5)], 20);
    const cFlee = makeCombatSession(rFlee.bot, { onHurt: 'flee' });
    expect(cFlee.session.onHurtBy(4, 'zombie')).toBe(true);
    expect(cFlee.calls.suspended).toBe(1);
    expect(cFlee.session.reactionState().retreating).toBe(true);
    cFlee.session.stop();
  });

  it('stopMode: halt stops combat in place without entering retreat', () => {
    const { bot } = makeCombatBot([makeFoe(4, 'zombie', 2.4)]);
    const { session } = makeCombatSession(bot, { stopMode: 'halt' });
    expect(session.onHurtBy(4, 'zombie')).toBe(true);
    expect(session.fighting).toBe(true);
    expect(session.requestStop()).toBe('已原地收手');
    expect(session.active).toBe(false);
    expect(session.reactionState().retreating).toBe(false);
    session.stop();
  });

  it('standDown yields to explicit attack with noRetreat or during no-fight retreat', () => {
    const { bot } = makeCombatBot([makeFoe(9, 'warden', 2.5)], 4);
    const { session } = makeCombatSession(bot, { fleeHealth: 10 });
    expect(session.onHurtBy(9, 'warden')).toBe(true);
    expect(session.reactionState().retreating).toBe(true);
    const res = session.standDown({ skill: 'attack', target: 'warden', noRetreat: true });
    expect(res).toBe('正在跟怪打');
    expect(session.active).toBe(false);
    session.stop();
  });

  it('autoEat: false skips in-combat food consumption', async () => {
    const { bot } = makeCombatBot([makeFoe(4, 'zombie', 10)], 14, [{ name: 'cooked_beef', type: 2, count: 4 }]);
    const { session } = makeCombatSession(bot, { autoEat: false });
    expect(session.onHurtBy(4, 'zombie')).toBe(true);
    await vi.advanceTimersByTimeAsync(3_000);
    expect((bot as { consume: ReturnType<typeof vi.fn> }).consume).not.toHaveBeenCalled();
    session.stop();
  });
});

describe('Reflexes de-hardcoded hurt, water-trap, and fall-stop controls', () => {
  it('onHurtMode report/ignore and fleeHealth 0 skip low-HP destructive queue preemption', async () => {
    for (const mode of ['report', 'ignore'] as const) {
      const h = methodHarness('1.21.1');
      try {
        const reports: TaskReport[] = [];
        const preempt = vi.fn();
        h.bot.health = 4;
        const attacker = { id: 9, name: 'zombie', isValid: true, position: new Vec3(2, 64, 0.5) };
        h.bot.entities[9] = attacker;
        const reflexes = new Reflexes({
          getBot: () => h.bot as unknown as Bot,
          report: r => reports.push(r),
          log: h.host.log,
          preempt,
          pauseEnvironment: () => null,
          resumeEnvironment: () => ({ released: false, note: null }),
          stopFallTask: () => null,
          resumeAfterFall: () => false,
          fightBack: () => true,
          fleeHealth: () => 10,
          onHurtMode: () => mode,
          reactCooldownSec: () => 8,
          antiDrown: () => true,
          antiLava: () => true,
        });
        reflexes.start();
        h.bot.emit('entityHurt', h.bot.entity, attacker);
        await vi.advanceTimersByTimeAsync(50);
        expect(preempt).not.toHaveBeenCalled();
        if (mode === 'report') {
          expect(reports.map(r => r.text).join('\n')).toContain('只报不接管');
        } else {
          expect(reports).toHaveLength(0);
        }
        reflexes.stop();
      } finally {
        h.close();
      }
    }

    const hZero = methodHarness('1.21.1');
    try {
      const preempt = vi.fn();
      hZero.bot.health = 4;
      const attacker = { id: 9, name: 'zombie', isValid: true, position: new Vec3(2, 64, 0.5) };
      hZero.bot.entities[9] = attacker;
      const reflexes = new Reflexes({
        getBot: () => hZero.bot as unknown as Bot,
        report: () => {},
        log: hZero.host.log,
        preempt,
        pauseEnvironment: () => null,
        resumeEnvironment: () => ({ released: false, note: null }),
        stopFallTask: () => null,
        resumeAfterFall: () => false,
        fightBack: () => false,
        fleeHealth: () => 0,
        reactCooldownSec: () => 8,
        antiDrown: () => true,
        antiLava: () => true,
      });
      reflexes.start();
      hZero.bot.emit('entityHurt', hZero.bot.entity, attacker);
      await vi.advanceTimersByTimeAsync(50);
      expect(preempt).not.toHaveBeenCalled();
      reflexes.stop();
    } finally {
      hZero.close();
    }
  });

  it.each(['disabled','repeated','unrelated','air','hold','dry'] as const)(
    'water trap requires fresh, repeated drowning evidence before early escape (%s)', async scenario => {
    const h = methodHarness('1.21.1');
    try {
      for (let x = -14; x <= 14; x++) {
        for (let z = -14; z <= 14; z++) {
          for (let y = 64; y <= 67; y++) h.set(x, y, z, 'water');
          h.set(x, 68, z, 'stone');
        }
      }
      h.bot.entity.position = new Vec3(0.5, 65.2, 0.5);
      h.bot.entity.onGround = false;
      h.bot.oxygenLevel = 3;
      h.bot.physicsEnabled = false;
      Object.assign(h.bot.pathfinder, { isMoving: () => false });

      const onWaterTrap = vi.fn();
      const reports: TaskReport[] = [];
      const reflexes = new Reflexes({
        getBot: () => h.bot as unknown as Bot,
        report: r => reports.push(r),
        log: h.host.log,
        preempt: () => {},
        pauseEnvironment: why => h.exec.pauseForEnvironment(why),
        resumeEnvironment: token => h.exec.resumeAfterEnvironment(token),
        stopFallTask: () => null,
        resumeAfterFall: () => false,
        fightBack: () => false,
        fleeHealth: () => 6,
        onWaterTrap,
        waterTrapEscape: () => scenario !== 'disabled' && scenario !== 'hold',
        reactCooldownSec: () => 8,
        antiDrown: () => true,
        emergencyDrown: () => true,
        antiLava: () => false,
      });
      reflexes.start();
      if (scenario === 'disabled') {
        await vi.advanceTimersByTimeAsync(95_000);
        expect(onWaterTrap).not.toHaveBeenCalled();
        expect(reports.map(r => r.text).join('\n')).toContain('已关闭自动传送脱困');
      } else {
        const hit = (source = 'minecraft:drown', echo = false) => {
          if (!echo) {
            h.bot.health -= 2;
            h.bot._client.emit('update_health',{health:h.bot.health});
          }
          h.bot._client.emit('damage_event',{entityId:h.bot.entity.id, nativeDecodedIds:true,
            nativeSourceType:source, sourceCauseId:-1, sourceDirectId:-1});
        };
        await vi.advanceTimersByTimeAsync(5_000);
        hit(); hit('minecraft:drown', true);
        await vi.advanceTimersByTimeAsync(6_000);
        expect(onWaterTrap).not.toHaveBeenCalled();
        if (scenario === 'air') {
          // An opening appeared during backoff. A fresh scan must take it.
          h.set(1,66,0,'air'); h.set(1,67,0,'air'); h.set(1,68,0,'air');
        }
        if (scenario === 'dry') {
          h.set(0,66,0,'air'); h.set(0,67,0,'air');
          await vi.advanceTimersByTimeAsync(700);
          h.set(0,66,0,'water'); h.set(0,67,0,'water');
        }
        hit(scenario === 'unrelated' ? 'minecraft:fall' : 'minecraft:drown');
        await vi.advanceTimersByTimeAsync(1_000);
        expect(onWaterTrap).toHaveBeenCalledTimes(scenario === 'repeated' ? 1 : 0);
        if (scenario === 'hold') expect(reports.map(r => r.text).join('\n')).toContain('已关闭自动传送脱困');
        if (scenario === 'repeated') {
          hit();
          await vi.advanceTimersByTimeAsync(4_000);
          expect(onWaterTrap).toHaveBeenCalledTimes(1);
        }
      }
      reflexes.stop();
    } finally {
      h.close();
    }
  });

  it('fallStop: false prevents task cancellation and syncPolicy releases an active fall hold', async () => {
    const h = methodHarness('1.21.1');
    try {
      let allowFallStop = false;
      h.bot.physicsEnabled = false;
      const stopFallTask = vi.fn(() => h.exec.stopCurrent('test fall'));
      const resumeAfterFall = vi.fn((token) => h.exec.resumeQueue(token));
      const reflexes = new Reflexes({
        getBot: () => h.bot as unknown as Bot,
        report: () => {},
        log: h.host.log,
        preempt: () => {},
        pauseEnvironment: () => null,
        resumeEnvironment: () => ({ released: false, note: null }),
        stopFallTask,
        resumeAfterFall,
        fallStop: () => allowFallStop,
        fightBack: () => false,
        fleeHealth: () => 6,
        reactCooldownSec: () => 8,
        antiDrown: () => false,
        emergencyDrown: () => false,
        antiLava: () => false,
      });
      reflexes.start();
      h.bot.entity.onGround = false;
      h.bot.entity.velocity = new Vec3(0, -0.5, 0);
      h.bot.entity.position = new Vec3(0.5, 80, 0.5);
      await vi.advanceTimersByTimeAsync(200);
      h.bot.entity.position = new Vec3(0.5, 70, 0.5);
      await vi.advanceTimersByTimeAsync(200);
      expect(stopFallTask).not.toHaveBeenCalled();

      allowFallStop = true;
      h.bot.entity.position = new Vec3(0.5, 80, 0.5);
      await vi.advanceTimersByTimeAsync(200);
      h.bot.entity.position = new Vec3(0.5, 70, 0.5);
      await vi.advanceTimersByTimeAsync(200);
      expect(stopFallTask).toHaveBeenCalledTimes(1);

      allowFallStop = false;
      reflexes.syncPolicy();
      expect(resumeAfterFall).toHaveBeenCalledTimes(1);
      reflexes.stop();
    } finally {
      h.close();
    }
  });
});

describe('skillAttack noRetreat, skill parsing, sneak posture & pathfinder avoidance', () => {
  it('skillAttack honors noRetreat: true at low HP against warden', async () => {
    const warden = {
      id: 9,
      uuid: 'warden-9',
      name: 'warden',
      type: 'mob',
      isValid: true,
      position: new Vec3(1.8, 64, 0.5),
      height: 2.9,
      width: 0.9,
      velocity: new Vec3(0, 0, 0),
    };
    const stats = {
      token: {},
      targetId: 9,
      swings: 0,
      meleeHits: 0,
      arrows: 0,
      rangedHits: 0,
      hurts: 0,
      lastHurtAt: 0,
      lastSwingAt: 0,
      lastSwingTargetId: -1,
      dead: false,
      disconnected: false,
    };
    const controls: Record<string, boolean> = {};
    const sword = { name: 'netherite_sword', type: 1, count: 1 };
    const bot = Object.assign(new EventEmitter(), {
      entity: { id: 1, position: new Vec3(0.5, 64, 0.5), yaw: 0, velocity: new Vec3(0, 0, 0), onGround: true },
      entities: { 9: warden } as Record<number, unknown>,
      players: {} as Record<string, unknown>,
      registry: { entitiesByName: { warden: { name: 'warden' } } },
      health: 3,
      heldItem: sword,
      inventory: { items: () => [sword], slots: [] },
      equip: vi.fn(async () => {}),
      lookAt: vi.fn(async () => {}),
      attack: vi.fn(() => { stats.swings += 1; stats.dead = true; }),
      setControlState: (k: string, v: boolean) => { controls[k] = v; },
      controlState: controls,
      world: { raycast: () => null },
      pathfinder: { setGoal: vi.fn() },
      blockAt: (p: Vec3) => ({
        name: p.y < 64 ? 'stone' : 'air',
        boundingBox: p.y < 64 ? 'block' : 'empty',
        getProperties: () => ({}),
      }),
    });
    const ctx = {
      aborted: () => false,
      fleeHealth: () => 10,
      escape: { active: false },
      attack: { acquire: vi.fn(() => stats), release: vi.fn() },
    };

    const p = skillAttack(bot as never, 'warden', 'melee', ctx as never, 9, undefined, 1, true);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(p).resolves.toContain('监守者');
    expect(bot.attack).toHaveBeenCalledTimes(1);
    expect(bot.pathfinder.setGoal.mock.calls.filter(([goal]) => goal !== null)).toHaveLength(0);
  });

  it('validates per-step posture and attack.noRetreat in parseSteps', () => {
    expect(parseSteps([{ skill: 'goto', at: [5, 64, 0], posture: 'sneak' }])).toEqual({
      steps: [{ skill: 'goto', at: [5, 64, 0], posture: 'sneak' }],
    });
    expect(parseSteps([{ skill: 'follow', name: 'Alice', posture: 'walk' }])).toEqual({
      steps: [{ skill: 'follow', name: 'Alice', posture: 'walk' }],
    });
    expect(parseSteps([{ skill: 'flee', distance: 16, posture: 'sprint' }])).toEqual({
      steps: [{ skill: 'flee', distance: 16, posture: 'sprint' }],
    });
    expect(parseSteps([{ skill: 'attack', target: 'warden', noRetreat: true }])).toEqual({
      steps: [{ skill: 'attack', target: 'warden', noRetreat: true }],
    });
    expect(parseSteps([{ skill: 'goto', at: [5, 64, 0], posture: 'crawl' }])).toHaveProperty('error');
    expect(parseSteps([{ skill: 'attack', target: 'warden', noRetreat: 'yes' }])).toHaveProperty('error');
  });

  it('withMovementPosture holds sneak on dry ground, disables sprint/parkour, and restores on release', () => {
    const h = methodHarness('1.21.1');
    try {
      h.bot.pathfinder = Object.assign(h.bot.pathfinder, {
        movements: { allowSprinting: true, allowParkour: true },
      });
      const release = withMovementPosture(h.bot as unknown as Bot, 'sneak');
      expect(activeMovementPosture(h.bot as unknown as Bot)).toBe('sneak');
      expect(h.bot.pathfinder.movements.allowSprinting).toBe(false);
      expect(h.bot.pathfinder.movements.allowParkour).toBe(false);
      expect(h.keys.sneak).toBe(true);

      h.keys.sneak = false;
      h.keys.sprint = true;
      h.bot.emit('physicsTick');
      expect(h.keys.sneak).toBe(true);
      expect(h.keys.sprint).toBe(false);

      release();
      expect(activeMovementPosture(h.bot as unknown as Bot)).toBeNull();
      expect(h.keys.sneak).toBe(false);
      expect(h.bot.pathfinder.movements.allowSprinting).toBe(true);
      expect(h.bot.pathfinder.movements.allowParkour).toBe(true);
    } finally {
      h.close();
    }
  });

  it('keeps dry-run and rejected cross-world goto out of live posture controls', async () => {
    const h = methodHarness('1.21.1');
    try {
      const setControlState = vi.spyOn(h.bot, 'setControlState');
      const bot = h.bot as unknown as Bot;
      const ctx: Parameters<typeof runSkill>[2] = {
        aborted: () => false,
        probeRoutes: () => [{ profile: 'walk', status: 'complete', steps: 5, place: 0, breaks: 0,
          endDist: 0 }],
      };
      const target = { skill: 'goto', at: [5, 64, 0], posture: 'sneak' } as const;
      await expect(runSkill(bot, { ...target, at: [...target.at], dryRun: true }, ctx))
        .resolves.toContain('仅为路径试算');
      await expect(runSkill(bot, { ...target, at: [...target.at], dimension: 'minecraft:the_nether' }, ctx))
        .rejects.toThrow('不同世界/维度坐标不通用');
      expect(setControlState).not.toHaveBeenCalled();
      expect(activeMovementPosture(bot)).toBeNull();
    } finally {
      h.close();
    }
  });

  it('lets a connected posture driver suppress per-step sneak during body handoff', () => {
    const h = methodHarness('1.21.1');
    const bot = h.bot as unknown as Bot;
    let escapeActive = false;
    const sync = () => h.bot.setControlState('sneak', activeMovementPosture(bot) === 'sneak' && !escapeActive);
    const detach = registerMovementPostureSync(bot, sync);
    h.bot.on('physicsTick', sync);
    try {
      const release = withMovementPosture(bot, 'sneak');
      expect(h.keys.sneak).toBe(true);
      escapeActive = true;
      h.bot.emit('physicsTick');
      expect(h.keys.sneak).toBe(false);
      escapeActive = false;
      h.bot.emit('physicsTick');
      expect(h.keys.sneak).toBe(true);
      release();
      expect(h.keys.sneak).toBe(false);
    } finally {
      h.bot.off('physicsTick', sync);
      detach();
      h.close();
    }
  });

  it('Bridge applyTuning routes A* around policy avoidBlocks and avoidMobs radius', () => {
    installWallGap();
    const h = methodHarness('1.21.1');
    try {
      const bot = h.bot as unknown as Bot & { world: Record<string, unknown>; game: { minY?: number; height?: number } };
      bot.entity.position = new Vec3(0.5, 64, 0.5);
      Object.assign(bot, {
        isAlive: true,
        supportFeature: (name: string) => h.bot.registry.supportFeature(name),
      });
      Object.assign(bot.game, { minY: -64, height: 384 });
      const raycast = vi.fn<Bot['world']['raycast']>(() => null);
      Object.assign(bot.world, {
        getBlockStateId: (at: Vec3) => h.bot.blockAt(at).stateId,
        getColumn: () => ({}),
        raycast,
      });
      pathfinderPkg.pathfinder(bot);
      installPathfinderPerf();
      installPartialBlockStartRepair(bot);
      installDoorWaypointRepair(bot);

      let avoidBlocks: string[] = ['sculk_sensor'];
      let avoidMobs: string[] = [];
      const avoidMobRadius = 4;
      class TestBridge extends Bridge {
        attach() { (this as unknown as { _bot: Bot })._bot = bot; }
        tune() { this.applyTuning(bot, bot.pathfinder.movements); }
      }
      const bridge = new TestBridge({
        host: 'fixture.test',
        port: 25565,
        username: 'Tester',
        version: '1.21.1',
        viewerPort: 0,
        log: quietLog,
        avoidBlocks: () => avoidBlocks,
        avoidMobs: () => avoidMobs,
        avoidMobRadius: () => avoidMobRadius,
        onSpawn() {},
        onDisconnect() {},
      });
      bridge.attach();
      // Place sculk_sensor directly on z=0 straight line at x=3
      h.set(3, 64, 0, 'sculk_sensor');
      const m = new Movements(bot);
      m.canDig = false;
      (bridge as unknown as { applyTuning: (b: Bot, mv: Movements) => void }).applyTuning(bot, m);

      const goal = new pathfinderPkg.goals.GoalBlock(6, 64, 0);
      let sensorPath: Array<{ x: number; y: number; z: number }> = [];
      for (const step of bot.pathfinder.getPathFromTo(m, bot.entity.position, goal, { timeout: 250, tickTimeout: 50 })) {
        if (step?.result?.status === 'success') {
          sensorPath = step.result.path;
          break;
        }
      }
      expect(sensorPath.length).toBeGreaterThan(0);
      expect(sensorPath.some(p => Math.floor(p.x) === 3 && Math.floor(p.z) === 0)).toBe(false);

      // Now add a Warden at (4, 64, 0) with avoidMobs: ['warden'] and clear sensor
      h.set(3, 64, 0, 'air');
      avoidBlocks = [];
      avoidMobs = ['warden'];
      bot.entities[77] = {
        id: 77,
        name: 'warden',
        isValid: true,
        position: new Vec3(4.5, 64, 0.5),
        height: 2.9,
        width: 0.9,
      } as never;
      const m2 = new Movements(bot);
      m2.canDig = false;
      (bridge as unknown as { applyTuning: (b: Bot, mv: Movements) => void }).applyTuning(bot, m2);

      const goal2 = new pathfinderPkg.goals.GoalBlock(10, 64, 0);
      let wardenPath: Array<{ x: number; y: number; z: number }> = [];
      for (const step of bot.pathfinder.getPathFromTo(m2, bot.entity.position, goal2, { timeout: 400, tickTimeout: 80 })) {
        if (step?.result?.status === 'success') {
          wardenPath = step.result.path;
          break;
        }
      }
      expect(wardenPath.length).toBeGreaterThan(0);
      const minWardenDist = Math.min(...wardenPath.map(p => Math.hypot(p.x - 4.5, p.z - 0.5)));
      expect(minWardenDist).toBeGreaterThanOrEqual(3.5);

      const wardenCell = h.bot.blockAt(new Vec3(4, 64, 0));
      const exclusionCost = m2.exclusionAreasStep.at(-1)!;
      expect(exclusionCost(wardenCell)).toBeGreaterThan(0);
      h.set(2, 65, 0, 'stone');
      raycast.mockReturnValue(h.bot.blockAt(new Vec3(2, 65, 0)));
      vi.setSystemTime(Date.now() + 51);
      expect(exclusionCost(wardenCell)).toBe(0);

      h.set(2, 65, 0, 'air');
      raycast.mockReturnValue(null);
      bot.entities[77]!.position = new Vec3(4.5, 64, 0.5);
      vi.setSystemTime(Date.now() + 51);
      expect(exclusionCost(wardenCell)).toBeGreaterThan(0);

      // Combat and escape pathfinding must not be penalized away from their own target/escape goal
      setOwnedGoal(bot, new pathfinderPkg.goals.GoalBlock(4, 64, 0), 'combat', '接近目标');
      expect(exclusionCost(wardenCell)).toBe(0);
      setOwnedGoal(bot, new pathfinderPkg.goals.GoalBlock(10, 64, 0), 'escape', '脱险');
      expect(exclusionCost(wardenCell)).toBe(0);
      dropOwnedGoal(bot, 'escape', 'test done');
      expect(exclusionCost(wardenCell)).toBeGreaterThan(0);

      bot.entities[77]!.position = new Vec3(45.5, 64, 0.5);
      raycast.mockClear();
      vi.setSystemTime(Date.now() + 51);
      expect(exclusionCost(h.bot.blockAt(new Vec3(45, 64, 0)))).toBe(0);
      expect(raycast).not.toHaveBeenCalled();
    } finally {
      h.close();
    }
  });

  it('extends attackDeadlineMs for high-HP bosses while keeping 45s default', () => {
    expect(attackDeadlineMs('warden')).toBe(180_000);
    expect(attackDeadlineMs('wither')).toBe(180_000);
    expect(attackDeadlineMs('ender_dragon')).toBe(180_000);
    expect(attackDeadlineMs('zombie')).toBe(45_000);
    expect(attackDeadlineMs('skeleton')).toBe(45_000);
  });

  it('does not sprint during no-fight retreat when posture is sneak and surfaces mc_policy hints', async () => {
    const { bot, controls } = makeCombatBot([makeFoe(9, 'warden', 4.5)]);
    const { session, events } = makeCombatSession(bot, { posture: 'sneak' });
    session.start();
    try {
      expect(session.onHurtBy(9, 'warden')).toBe(true);
      expect(session.active).toBe(true);
      expect(session.reactionState().retreating).toBe(true);
      expect(events[0]?.text).toContain('noFight');
      expect(events[0]?.text).toContain('posture');

      (bot as unknown as Bot).setControlState('sneak', true);
      (bot as EventEmitter).emit('physicsTick');
      await vi.advanceTimersByTimeAsync(150);
      expect(controls.sprint).toBeFalsy();
      expect(controls.sneak).toBe(true);
    } finally {
      session.stop();
    }
  });

  it('installMovementPostureDriver disables parkour and keeps sneak during flee, clearing only when blocked', () => {
    const h = methodHarness('1.21.1');
    try {
      const bot = h.bot as unknown as Bot & EventEmitter;
      bot.entity.position = new Vec3(0.5, 64, 0.5);
      h.set(0, 64, 0, 'air');
      const movements = new Movements(bot);
      let policyPosture: 'auto' | 'sneak' = 'auto';
      let envActive = false;
      let combatFighting = false;
      let combatActive = false;
      const detach = installMovementPostureDriver(bot, movements, {
        posture: () => policyPosture,
        jumpMode: () => 'gap',
        sneakBlocked: () => envActive || combatFighting || (combatActive && policyPosture !== 'sneak'),
      });
      try {
        // Per-step sneak (e.g. flee with posture: "sneak") keeps crouch and disables parkour.
        const relStep = withMovementPosture(bot, 'sneak');
        bot.emit('physicsTick');
        expect(h.keys.sneak).toBe(true);
        expect(movements.allowSprinting).toBe(false);
        expect(movements.allowParkour).toBe(false);
        relStep();

        // Policy sneak stays crouched during passive combat retreat, stands up only when fighting or env-busy.
        policyPosture = 'sneak';
        combatActive = true;
        bot.emit('physicsTick');
        expect(h.keys.sneak).toBe(true);

        combatFighting = true;
        bot.emit('physicsTick');
        expect(h.keys.sneak).toBe(false);

        combatFighting = false;
        bot.emit('physicsTick');
        expect(h.keys.sneak).toBe(true);

        const sneakStall = stallBlocked(bot, {
          ms: 6_000, gate: 'idle', best: 5, now: 5, metric: '直线',
          at: { x: 0, y: 65, z: 0 }, leg: { x: 4, y: 64, z: 0 }, wedged: true,
        }, 0);
        expect(sneakStall.message).toContain('posture:"sneak"');
        expect(sneakStall.message).toContain('mc_policy {"posture":"auto"}');

        envActive = true;
        bot.emit('physicsTick');
        expect(h.keys.sneak).toBe(false);
      } finally {
        detach();
      }
    } finally {
      h.close();
    }
  });
});
