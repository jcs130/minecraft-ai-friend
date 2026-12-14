import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CombatSession, type CombatTuning } from '../core/combat.ts';
import type { Logger } from '../src/client/contracts.ts';

const log = { child() { return this; }, info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {} } as unknown as Logger;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});

afterEach(() => {
  vi.useRealTimers();
});

interface FakeFoe {
  id: number;
  name: string;
  isValid: boolean;
  position: Vec3;
  height: number;
  width: number;
  velocity: { x: number; y: number; z: number };
  metadata?: unknown[];
}

function foe(id: number, name: string, x: number, z = 0.5): FakeFoe {
  return { id, name, isValid: true, position: new Vec3(x, 64, z), height: 1.95, width: 0.6, velocity: { x: 0, y: 0, z: 0 } };
}

/** 平地上的战斗假 bot:实体表、方向键、可控血量;physicsTick 由测试手动发 */
function combatRigBot(foes: FakeFoe[] = []) {
  const bot = new EventEmitter() as unknown as Record<string, unknown> & EventEmitter;
  const attacks: number[] = [];
  const controls: Record<string, boolean> = {};
  bot.entity = {
    id: 1, position: new Vec3(0.5, 64, 0.5), yaw: 0,
    velocity: new Vec3(0, 0, 0), onGround: true,
  };
  bot.health = 20;
  bot.entities = Object.fromEntries(foes.map((f) => [f.id, f]));
  bot.heldItem = { name: 'iron_sword' };
  bot.inventory = { items: () => [{ name: 'iron_sword', type: 1, count: 1 }], slots: [] as unknown[] };
  bot.registry = { entitiesByName: { piglin: { metadataKeys: ['flags', 'baby'] } } };
  bot.equip = async () => {};
  bot.lookAt = async () => {};
  bot.attack = (e: { id: number }) => { attacks.push(e.id); };
  bot.setControlState = (k: string, v: boolean) => { controls[k] = v; };
  bot.controlState = controls;
  bot.blockAt = (p: { y: number }) => ({ name: p.y < 64 ? 'stone' : 'air', boundingBox: p.y < 64 ? 'block' : 'empty',
    getProperties: () => ({}), shapes: p.y < 64 ? [[0, 0, 0, 1, 1, 1]] : [] });
  bot.world = { raycast: () => null };
  bot.pathfinder = { setGoal: () => {} };
  return { bot: bot as never, attacks, controls };
}


function scenario(action = 'eat', name = 'pillager', type = 'mob') {
  const enemy = { ...foe(71, name, 8), uuid: 'original', type, metadata: [15] };
  const { bot } = combatRigBot([enemy]);
  const b = bot as any;
  b.registry.entitiesByName[name] = { metadataKeys: ['health'] };
  const state = { held: true, env: false, escape: false, attack: false };
  const tuning: CombatTuning = {
    enabled: true, engageRadius: 3, chaseMax: 6, maxSec: 15, space: 2.6,
    busyRatio: 60, cooldownSec: 60, fleeHealth: 10, fight: 'armed', onHurt: 'fight',
  };
  const suspended = vi.fn();
  const session = new CombatSession({
    getBot: () => bot, tuning: () => tuning, envBusy: () => state.env,
    taskEating: () => state.held && action === 'eat',
    taskEquipping: () => state.held && action === 'equip',
    taskEscaping: () => state.escape, taskFighting: () => state.attack,
    suspendTasks: suspended, resumeTasks: () => null, emit: () => {}, log,
  });
  session.start();
  expect(session.onHurtBy(enemy.id, name, true)).toBe(true);
  return { session, state, b, enemy, tuning, suspended };
}

describe('handoff of a witnessed hit while the main hand is held', () => {
  it.each(['eat', 'equip'])('rechecks once after %s without waiting for a second arrow', action => {
    const { session, state, suspended } = scenario(action);
    try {
      vi.advanceTimersByTime(1250);
      expect(session.active).toBe(false);
      state.held = false;
      vi.advanceTimersByTime(250);
      expect(session.fighting).toBe(true);
      expect(suspended).toHaveBeenCalledTimes(1);
      session.requestStop();
      vi.advanceTimersByTime(750);
      expect(suspended).toHaveBeenCalledTimes(1);
    } finally { session.stop(); }
  });

  it.each(['expired', 'occluded', 'unloaded', 'dead', 'unknown-hp', 'replaced', 'changed-uuid', 'stopped',
    'disconnected', 'policy', 'no-fight', 'report-only', 'escape', 'attack', 'env', 'cooldown', 'cap', 'water',
    'neutral', 'player', 'unknown', 'out-of-range'])('drops %s evidence permanently', why => {
    const name = why === 'neutral' ? 'enderman' : why === 'unknown' ? 'cow' : 'pillager';
    const { session, b, state, tuning, enemy, suspended } = scenario('eat', name, why === 'player' ? 'player' : 'mob');
    try {
      if (why === 'expired') vi.advanceTimersByTime(3250);
      if (why === 'occluded') b.world.raycast = () => ({});
      if (why === 'unloaded') b.blockAt = () => null;
      if (why === 'dead') enemy.metadata = [0];
      if (why === 'unknown-hp') enemy.metadata = [];
      if (why === 'replaced') b.entities[enemy.id] = { ...enemy };
      if (why === 'changed-uuid') enemy.uuid = 'replacement';
      if (why === 'stopped') session.requestStop();
      if (why === 'disconnected') session.onConnectionLost();
      if (why === 'policy') tuning.onHurt = 'ignore';
      if (why === 'no-fight') tuning.noFight = new Set([name]);
      if (why === 'report-only') tuning.reportOnly = new Set([name]);
      if (why === 'escape') state.escape = true;
      if (why === 'attack') state.attack = true;
      if (why === 'env') state.env = true;
      if (why === 'cooldown') (session as any).cooldownUntil = Date.now() + 300;
      if (why === 'cap') (session as any).capCooldownUntil = Date.now() + 300;
      if (why === 'water') b.blockAt = () => ({ name: 'water', boundingBox: 'empty' });
      if (why === 'out-of-range') enemy.position.x = 40;
      state.held = false;
      vi.advanceTimersByTime(250);
      state.env = state.attack = state.escape = false;
      tuning.onHurt = 'fight';
      b.world.raycast = () => null;
      vi.advanceTimersByTime(1250);
      expect(session.active).toBe(false);
      expect(suspended).not.toHaveBeenCalled();
    } finally { session.stop(); }
  });
});
