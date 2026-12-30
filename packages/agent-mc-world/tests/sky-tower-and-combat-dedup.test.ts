import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Bot } from 'mineflayer';
import { CombatSession } from '../core/combat.ts';
import { Executor } from '../core/executor.ts';
import { precheckStep } from '../core/precheck.ts';
import { skillTunnel } from '../core/skills-dig.ts';
import type { SkillContext } from '../core/skill-context.ts';
import { isOnIsolatedPillar, openSkyTowerIssue } from '../core/tunnel-alignment.ts';
import { MinecraftWorld } from '../core/world.ts';
import { methodHarness } from './method-harness.ts';

const require = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const registry = require('minecraft-data')('1.21.1');

afterEach(() => vi.restoreAllMocks());

function makeBlock(name: string, x: number, y: number, z: number) {
  const def = registry.blocksByName[name];
  return {
    name,
    type: def?.id ?? 0,
    stateId: def?.defaultState ?? 0,
    boundingBox: name === 'air' ? 'empty' : 'block',
    position: new Vec3(x, y, z),
    diggable: true,
    canHarvest: () => true,
  };
}

function makeBotAt(
  pos: [number, number, number],
  blockFn: (x: number, y: number, z: number) => string,
  extra: Record<string, unknown> = {},
): Bot {
  return Object.assign(new EventEmitter(), {
    registry,
    entity: {
      id: 1,
      position: new Vec3(pos[0] + 0.5, pos[1], pos[2] + 0.5),
      yaw: 0,
      pitch: 0,
      onGround: true,
      height: 1.8,
    },
    game: { dimension: 'overworld' },
    health: 20,
    food: 20,
    inventory: {
      items: () => [{ name: 'dirt', type: registry.itemsByName.dirt.id, count: 64 }],
      slots: Array(46).fill(null),
    },
    entities: {},
    players: {},
    world: { raycast: () => null },
    blockAt: (v: Vec3) => {
      const x = Math.floor(v.x), y = Math.floor(v.y), z = Math.floor(v.z);
      return makeBlock(blockFn(x, y, z), x, y, z);
    },
    findBlocks: () => [],
    canDigBlock: () => true,
    setControlState() {},
    ...extra,
  }) as unknown as Bot;
}

describe('open-sky vertical tunnel tower guard', () => {
  it('blocks tall pure open-sky 1x1 tower (>12 blocks) from ground while allowing <=12 blocks', async () => {
    const flatBot = makeBotAt([0, 64, 0], (_x, y) => (y <= 63 ? 'stone' : 'air'));
    expect(isOnIsolatedPillar(flatBot, { x: 0, y: 64, z: 0 })).toBe(false);
    expect(openSkyTowerIssue(flatBot, { x: 0, y: 64, z: 0 }, { x: 0, y: 76, z: 0 }, false)).toBeNull();

    const issue20 = openSkyTowerIssue(flatBot, { x: 0, y: 64, z: 0 }, { x: 0, y: 84, z: 0 }, false);
    expect(issue20).toContain('纯开放天空直塔');
    expect(issue20).toContain('写负数 Y');

    const ctx = { aborted: () => false, escape: { active: false } } as SkillContext;
    await expect(skillTunnel(flatBot, { skill: 'tunnel', at: [0, 84, 0] }, ctx)).rejects.toThrow('纯开放天空直塔');

    const note = precheckStep(flatBot, { skill: 'tunnel', at: [0, 84, 0] }, {
      resolve: () => ({ x: 0, y: 84, z: 0 }),
      cellsOf: () => [],
    });
    expect(note).toMatchObject({ level: 'hard', rule: 'tunnel.openSkyTower' });
  });

  it('rejects chaining upward towers from the top of an isolated 1x1 pillar even for small rise', async () => {
    // 1x1 pillar from y=64..83 at (0, z=0), ground at y<=63
    const pillarBot = makeBotAt([0, 84, 0], (x, y, z) => {
      if (y <= 63) return 'stone';
      if (x === 0 && z === 0 && y >= 64 && y <= 83) return 'dirt';
      return 'air';
    });
    expect(isOnIsolatedPillar(pillarBot, { x: 0, y: 84, z: 0 })).toBe(true);
    const issue = openSkyTowerIssue(pillarBot, { x: 0, y: 84, z: 0 }, { x: 0, y: 92, z: 0 }, false);
    expect(issue).toContain('孤立高柱顶');
    expect(issue).toContain('mc_escape');

    const ctx = { aborted: () => false, escape: { active: false } } as SkillContext;
    await expect(skillTunnel(pillarBot, { skill: 'tunnel', at: [0, 92, 0] }, ctx)).rejects.toThrow('孤立高柱顶');
  });

  it('allows climbing 20+ blocks underground (solid ceiling) or alongside a cliff/building wall', () => {
    const caveBot = makeBotAt([0, 30, 0], (_x, y) => (y >= 34 && y <= 55 ? 'stone' : y <= 29 ? 'stone' : 'air'));
    expect(openSkyTowerIssue(caveBot, { x: 0, y: 30, z: 0 }, { x: 0, y: 55, z: 0 }, false)).toBeNull();

    const cliffBot = makeBotAt([0, 64, 0], (x, y) => {
      if (y <= 63) return 'stone';
      if (x === 2 && y <= 90) return 'cobblestone';
      return 'air';
    });
    expect(openSkyTowerIssue(cliffBot, { x: 0, y: 64, z: 0 }, { x: 0, y: 86, z: 0 }, false)).toBeNull();
  });

  it('refuses open-sky ~20 tower at admission in Executor before interrupting current queue', () => {
    const r = methodHarness('1.21.1');
    try {
      r.bot.entity.position.set(0.5, 64, 0.5);
      const admit = vi.fn();
      const decision = r.exec.submitDetailed([{ skill: 'tunnel', at: ['~', '~20', '~'] }], 'now', undefined, admit);
      expect(decision.accepted).toBe(false);
      expect(decision.rejection).toMatchObject({ kind: 'correction', rule: 'tunnel.openSkyTower' });
      expect(decision.receipt).toContain('纯开放天空直塔');
      expect(admit).not.toHaveBeenCalled();
    } finally {
      r.close();
    }
  });
});

describe('combat duplicate-attack deduplication & proximity exit wording', () => {
  it('deduplicates single-step attack on the same mob already engaged by reflexive combat without preempting', () => {
    const zombie = {
      id: 77,
      name: 'zombie',
      type: 'mob',
      position: new Vec3(2.2, 64, 0.5),
      height: 1.95,
      isValid: true,
    };
    const bot = makeBotAt([0, 64, 0], (_x, y) => (y <= 63 ? 'stone' : 'air'), {
      heldItem: { name: 'stone_axe', type: registry.itemsByName.stone_axe.id, count: 1 },
      inventory: {
        items: () => [{ name: 'stone_axe', type: registry.itemsByName.stone_axe.id, count: 1 }],
        slots: Array(46).fill(null),
      },
      entities: { 77: zombie },
      lookAt: async () => {},
      attack: () => {},
      equip: async () => {},
      pathfinder: { setGoal() {}, isMoving: () => false },
    });
    const log = { child() { return this; }, info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {} } as never;
    const standDownSpy = vi.fn();
    let id = 0;
    let exec!: Executor;
    const session = new CombatSession({
      getBot: () => bot,
      tuning: () => ({
        enabled: true, engageRadius: 4, chaseMax: 8, maxSec: 30, space: 2.6,
        busyRatio: 60, cooldownSec: 60, fleeHealth: 6, fight: 'auto', arena: true,
      }),
      envBusy: () => false,
      suspendTasks: (reason) => exec.suspend(reason),
      resumeTasks: () => exec.resume(),
      emit: () => {},
      log,
    });
    exec = new Executor({
      getBot: () => bot,
      nextId: () => ++id,
      report() {},
      log,
      busyWith: () => (session.active ? '正在跟怪打' : null),
      stopCombat: (first) => {
        standDownSpy(first);
        return session.standDown(first);
      },
      activeCombatMatch: (first) => session.activeAttackDuplicate(first),
    });
    try {
      session.onHurtBy(77, 'zombie');
      expect(session.fighting).toBe(true);

      // Redundant single-step attack on same zombie species is cleanly deduplicated
      const dup = exec.submitDetailed([{ skill: 'attack', target: 'zombie' }], 'now');
      expect(dup.accepted).toBe(false);
      expect(dup.rejection).toMatchObject({ kind: 'wait', rule: 'combat.already-engaging' });
      expect(dup.receipt).toContain('自主战斗已在与僵尸(#77)交战中');
      expect(standDownSpy).not.toHaveBeenCalled();
      expect(session.fighting).toBe(true);

      // The registered type and the explicit live id must agree for a qualified strike.
      const same = { skill: 'attack', target: 'minecraft:zombie', entityId: 77 } as const;
      expect(exec.submitDetailed([same], 'now').rejection?.rule).toBe('combat.already-engaging');
      expect(session.activeAttackDuplicate({ ...same, entityId: 78 })).toBeNull();
      expect(session.activeAttackDuplicate({ ...same, target: 'minecraft:skeleton' })).toBeNull();
      expect(session.activeAttackDuplicate({ ...same, target: 'custom:zombie' })).toBeNull();
      expect(standDownSpy).not.toHaveBeenCalled();

      // Repeating the current mode is not a change of plan.
      for (const mode of ['melee', 'auto'] as const) {
        const again = exec.submitDetailed([{ skill: 'attack', target: 'zombie', mode, noRetreat: false }], 'now');
        expect(again.rejection).toMatchObject({ kind: 'wait', rule: 'combat.already-engaging' });
      }
      expect(standDownSpy).not.toHaveBeenCalled();
      expect(session.fighting).toBe(true);
      expect(session.activeAttackDuplicate({ skill: 'attack', target: 'zombie', mode: 'ranged' })).toBeNull();
      expect(session.activeAttackDuplicate({ skill: 'attack', target: 'zombie', mode: 'kite' })).toBeNull();
      expect(session.activeAttackDuplicate({ skill: 'attack', target: 'zombie', mode: 'melee', times: 1 })).toBeNull();
      expect(session.activeAttackDuplicate({ skill: 'attack', target: 'zombie', mode: 'melee', entityId: 78 })).toBeNull();
      // Explicit override (weapon or different target) is NOT blocked by activeAttackDuplicate
      expect(session.activeAttackDuplicate({ skill: 'attack', target: 'zombie', weapon: 'bow' })).toBeNull();
      expect(session.activeAttackDuplicate({ skill: 'attack', target: 'zombie', noRetreat: true })).toBeNull();
      expect(session.activeAttackDuplicate({ skill: 'attack', target: 'skeleton' })).toBeNull();
    } finally {
      session.stop();
      exec.shutdown();
    }
  });

  it('distinguishes self-retreat ("已与僵尸拉开距离") from mob leaving ("僵尸走远了") on proximity exit', () => {
    const emitted: string[] = [];
    const zombie = {
      id: 88,
      name: 'zombie',
      type: 'mob',
      position: new Vec3(8.5, 64, 0.5),
      height: 1.95,
      isValid: true,
    };
    const bot = makeBotAt([0, 64, 0], (_x, y) => (y <= 63 ? 'stone' : 'air'), {
      entities: { 88: zombie },
    });

    const world = Object.create(MinecraftWorld.prototype) as any;
    world.proximity = new Map();
    world.companions = new Map();
    world.flocks = new Map();
    world.proximityBot = bot;
    world.playerProximityTick = () => {};
    world.journeyTick = () => {};
    world.executor = null;
    world.combat = null;
    world.emit = (_type: string, text: string) => { emitted.push(text); };

    // Enter proximity at distance 8
    world.proximityTick(bot);
    expect(world.proximity.has(88)).toBe(true);

    // Case 1: Cormy herself walks 30 blocks away while zombie stays at x=8.5
    bot.entity.position.set(-30.5, 64, 0.5);
    world.proximityTick(bot);
    expect(emitted.some((t) => t.includes('已与僵尸拉开距离'))).toBe(true);
    expect(emitted.some((t) => t.includes('僵尸走远了'))).toBe(false);

    // Case 2: Re-enter near zombie, then zombie walks 30 blocks away while Cormy stays still
    emitted.length = 0;
    bot.entity.position.set(0.5, 64, 0.5);
    zombie.position.set(8.5, 64, 0.5);
    world.proximityTick(bot);
    expect(world.proximity.has(88)).toBe(true);

    zombie.position.set(35.5, 64, 0.5);
    world.proximityTick(bot);
    expect(emitted.some((t) => t.includes('僵尸走远了'))).toBe(true);
    expect(emitted.some((t) => t.includes('已与僵尸拉开距离'))).toBe(false);
  });
});

describe('pending combat batch admission', () => {
  it('keeps the original waiting order and accepts changed orders', () => {
    const bot = makeBotAt([0, 64, 0], (_x,y)=> y<=63?'stone':'air');
    const log = { child() { return this; }, info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {} } as never;
    let id=0;
    const reports=vi.fn();
    const exec=new Executor({ getBot:()=>bot, nextId:()=>++id, report:reports, log,
      busyWith:()=> 'busy', bodyState:()=>({combatActive:true,environmentOwnerKind:null}) });
    const a={skill:'attack',mode:'melee',target:'zombie'} as const;
    const b={...a,target:'spider'} as const;
    try {
      const original=exec.submitDetailed([a,b]);
      expect(original.accepted).toBe(true);
      const next=exec.submitDetailed([b,a]);
      expect(next).toMatchObject({accepted:false,rejection:{rule:'queue.pending',existingTask:{id:1,phase:'waiting'}}});
      expect(reports).not.toHaveBeenCalled();
      expect(exec.submitDetailed([b,{...a,times:1}]).accepted).toBe(true);
      expect(exec.submitDetailed([b,{...a,target:'skeleton'}]).accepted).toBe(true);
      expect(exec.submitDetailed([a]).accepted).toBe(true);
    } finally {exec.shutdown();}
  });
  it('requires a named item for armor requests without interfering with an explicit free hand', async()=>{
    const {parseSteps}=await import('../core/skills.ts');
    for(const c of [{slot:0,target:'chest'},{target:'legs'},{windowSlot:35}]){
      expect(parseSteps([{skill:'equip',...c}])).toMatchObject({error:expect.stringContaining('item')});
    }
    expect(parseSteps([{skill:'equip'}])).toMatchObject({steps:[{skill:'equip'}]});
  });
});
