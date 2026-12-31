import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import { expect, it, vi } from 'vitest';
import { Executor } from '../core/executor.ts';
import type { SkillCall } from '../core/skills.ts';

const scan = { skill: 'find', target: 'zombie', distance: 48 } as const;
const attack = { skill: 'attack', target: 'minecraft:zombie', weapon: 'diamond_sword' } as const;

function withQueue(run: (exec: Executor) => void, threat:number|null=2) {
  const mob = { id: 7, type: 'mob', name: 'zombie', position: new Vec3(threat??2, 64, 0), isValid: true };
  const bot = Object.assign(new EventEmitter(), {
    entity: { id: 1, position: new Vec3(0, 64, 0), yaw: 0, pitch: 0, onGround: true },
    entities: threat===null?{}:{ 7: mob }, game: { dimension: 'overworld' },
    registry: { entitiesByName: { zombie: { name: 'zombie', type: 'hostile' } }, blocksByName: {}, itemsByName: {} },
    inventory: { items: () => [], slots: Array(46).fill(null) },
    world: { raycast: () => null }, blockAt: () => ({ name: 'air', boundingBox: 'empty', shapes: [] }),
    pathfinder: { setGoal() {}, stop() {} }, setControlState() {}, clearControlStates() {},
  });
  let seq = 0;
  const exec = new Executor({ getBot: () => bot, nextId: () => ++seq, report: vi.fn(),
    log: { debug() {}, info() {}, warn() {}, error() {} }, precheck: () => false } as never);
  const token = exec.pauseForExternal('test');
  try { run(exec); } finally { if (token) exec.resumeAfterExternal(token); exec.shutdown(); }
}


it.each([null,19] as const)('does not cut earlier work for an obsolete flee at %s', d=>{
  withQueue(exec=>{
    const first=exec.submitDetailed([{skill:'goto',at:[12,64,2]}],'replace');
    expect(first.accepted).toBe(true);
    const prior=exec.status().waiting;
    const decision=exec.submitDetailed([{skill:'flee',distance:6}],'now');
    expect(decision).toMatchObject({accepted:false,rejection:{kind:'correction',rule:'combat.expired-flee'}});
    expect(exec.status().waiting).toEqual(prior);
  },d);
});
it('admits a real close escape and does not preflight a later one',()=>{
  withQueue(exec=>{
    exec.submitDetailed([{skill:'goto',at:[12,64,2]}],'replace');
    expect(exec.submitDetailed([{skill:'flee',distance:6}],'now').accepted).toBe(true);
  },18);
  withQueue(exec=>{
    exec.submitDetailed([{skill:'goto',at:[12,64,2]}],'replace');
    expect(exec.submitDetailed([{skill:'flee',distance:6}],'append').accepted).toBe(true);
  },null);
});

it('retains the original queued id when the next decision drops only the stationary scan of the same mob', () => {
  withQueue(exec => {
    const first = exec.submitDetailed([scan, attack], 'replace');
    expect(first.accepted).toBe(true);
    const retry = exec.submitDetailed([attack], 'replace');
    expect(retry.rejection).toMatchObject({ rule: 'queue.pending', existingTask: { id: first.taskId, phase: 'waiting' } });
    expect(exec.status().waiting).toHaveLength(1);
  });
});

const distinct: [string, SkillCall, SkillCall][] = [
  ['scan link', { ...scan, needs: [] }, attack],
  ['march', { ...scan, direction: 'north' }, attack],
  ['other scan', { ...scan, target: 'skeleton' }, attack],
  ['other id', scan, { ...attack, entityId: 7 }],
  ['other weapon', scan, { ...attack, weapon: 'unarmed' }],
  ['other tactics', scan, { ...attack, times: 1 }],
  ['new target', scan, { ...attack, target: 'minecraft:spider' }],
];
it.each(distinct)('preserves intentional replacements for %s', (_, find, next) => {
  withQueue(exec => {
    expect(exec.submitDetailed([find, attack], 'replace').accepted).toBe(true);
    expect(exec.submitDetailed([next], 'replace').accepted).toBe(true);
  });
});
it('also keeps the original for identical bare mob attacks and protects explicit dependencies', () => {
  withQueue(exec => {
    const hit = { ...attack, target: 'zombie' };
    const original = exec.submitDetailed([scan, hit], 'replace');
    expect(exec.submitDetailed([hit], 'replace').rejection?.existingTask?.id).toBe(original.taskId);
    expect(exec.submitDetailed([scan, { ...hit, needs: [1] }], 'replace').accepted).toBe(true);
    expect(exec.submitDetailed([hit], 'replace').accepted).toBe(true);
  });
});
it('checks both the namespace and the current entity id before an immediate attack can preempt', () => {
  withQueue(exec => {
    expect(exec.submitDetailed([{ ...attack, entityId: 99 }], 'now').rejection?.rule).toBe('attack.noTarget');
    expect(exec.submitDetailed([{ ...attack, entityId: 7 }], 'now').accepted).toBe(true);
  });
});
