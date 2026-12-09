import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { Executor, type TaskReport } from '../core/executor.ts';
import { methodHarness } from './method-harness.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function fixture(distance = 2) {
  const r = methodHarness('1.21.1');
  const reports: TaskReport[] = [];
  const enemy = { id: 7, uuid: 'original-target', name: 'skeleton', type: 'mob', isValid: true,
    position: new Vec3(distance, 64, .5), height: 1.95, width: .6, velocity: new Vec3(0, 0, 0) };
  const sword = { name: 'iron_sword', type: r.bot.registry.itemsByName.iron_sword.id, count: 1 };
  const bow = { name: 'bow', type: r.bot.registry.itemsByName.bow.id, count: 1 };
  const arrow = { name: 'arrow', type: r.bot.registry.itemsByName.arrow.id, count: 4 };
  Object.assign(r.bot, { physicsEnabled: false, heldItem: sword,
    inventory: { items: () => [sword, bow, arrow], slots: [] }, equip: vi.fn(async () => {}),
    lookAt: vi.fn(async () => {}), attack: vi.fn() });
  Object.assign(r.bot.world, { raycast: () => null });
  r.bot.entities[7] = enemy as never;
  const ranged = { ready: vi.fn(() => true), shoot: vi.fn(), abort: vi.fn() };
  let id = 0;
  const exec = new Executor({ getBot: () => r.bot as never, nextId: () => ++id, report: value => reports.push(value), log: r.host.log, ranged });
  const died = () => { exec.noteCombatTargetDead(7); enemy.isValid = false; };
  Object.assign(r.bot.pathfinder, { goto: vi.fn(async () => { r.bot.entity.position.x += 1; died(); }) });
  return { r, exec, enemy, reports, ranged, died, close: () => { exec.shutdown(); r.close(); } };
}

it('passes a native direct projectile ID before entityHurt and retains legacy bow correlation', () => {
  const f = methodHarness('1.21.1');
  try {
    const targetId = 7, arrowId = 9, tridentId = 12, ownId = f.bot.entity.id;
    Object.assign(f.bot.entities, { [arrowId]: { name: 'arrow' }, [tridentId]: { name: 'trident' } });
    const legacyRanged = vi.fn(() => false);
    const noteMelee = vi.fn();
    const noteHit = vi.fn((_targetId: number, _at: number, directId?: number) => directId === tridentId ? { kind: 'hit' } : null);
    Object.assign(f.exec, { claimsCombat: (id: number) => id === targetId, acceptsRangedHit: legacyRanged, noteCombatTargetHurt: noteMelee });
    Object.assign(f.world, { rangedBot: f.bot, ranged: { noteHit } });
    f.bot._client.on('damage_event', ({ entityId, sourceCauseId }) =>
      f.bot.emit('entityHurt', { id: entityId }, { id: sourceCauseId - 1 }));
    (f.world as unknown as { hookBotEvents(bot: unknown): void }).hookBotEvents(f.bot);
    const damage = (direct: number, cause = ownId) => f.bot._client.emit('damage_event', {
      entityId: targetId, sourceCauseId: cause + 1, sourceDirectId: direct + 1,
    });
    damage(tridentId);
    expect(noteHit.mock.calls).toEqual([[targetId, expect.any(Number), tridentId]]);
    expect(legacyRanged).not.toHaveBeenCalled();
    expect(noteMelee).not.toHaveBeenCalled();
    noteHit.mockClear();
    legacyRanged.mockReturnValue(true);
    damage(arrowId, 33);
    expect(noteHit).not.toHaveBeenCalled();
    damage(arrowId);
    expect(noteHit.mock.calls).toEqual([[targetId, expect.any(Number), arrowId], [targetId, expect.any(Number)]]);
    expect(noteMelee).not.toHaveBeenCalled();
    damage(ownId);
    expect(noteMelee.mock.calls).toEqual([[targetId]]);
  } finally { f.close(); }
});

describe('native target death versus own combat credit', () => {
  it.each([true, false])('retains the server-identified shooter when the death status comes first (own=%s)', async own => {
    const f = fixture();
    try {
      const victim = { entityId: 7, uuid: f.enemy.uuid, name: null, type: 'minecraft:skeleton' };
      const source = { entityId: 8, uuid: 'attacker-uuid', name: 'Archer', type: 'minecraft:player' };
      const arrow = { entityId: 9, uuid: 'arrow-uuid', name: null, type: 'minecraft:arrow' };
      const receipt = { schemaVersion: 1 as const, eventId: 'event-1', world: 'minecraft:overworld', occurredAt: Date.now(),
        victim, causingEntity: source, directEntity: arrow, damageType: 'minecraft:arrow', indirect: true };
      Object.assign(f.r.bot.entity, { uuid: own ? source.uuid : 'observer-uuid' });
      f.r.bot.lookAt.mockImplementation(async () => {
        f.died();
        f.exec.noteCombatTargetDead(f.enemy, receipt);
      });
      f.exec.submit([{ skill: 'attack', target: 'skeleton', entityId: 7, mode: 'melee' }]);
      await vi.advanceTimersByTimeAsync(1000);
      const result=f.reports.find(x=>x.kind==='done')!;
      expect(result.text).toContain('Archer');
      expect(result.steps?.[0].observation).toMatchObject({ ownKillCredit: own, fatalDamage: receipt, goalVerified: false });
    } finally { f.close(); }
  });
  it('keeps a zero-attempt target death successful without claiming our kill, with structured step evidence', async () => {
    const f = fixture();
    try {
      f.r.bot.lookAt.mockImplementation(async () => { f.died(); });
      f.exec.submit([{ skill: 'attack', target: 'skeleton', entityId: 7, mode: 'melee' }]);
      await vi.advanceTimersByTimeAsync(1000);
      const result = f.reports.find(r => r.kind === 'done')!;
      expect(result).toBeDefined();
      expect(f.r.bot.attack).not.toHaveBeenCalled();
      expect(result.text).not.toContain('打死了');
      expect(result.steps?.[0].observation).toMatchObject({ schema: 'agent-mc-attack-evidence/v1',
        target: { entityId: 7, uuid: 'original-target' }, targetState: 'death-observed',
        ownKillCredit: null, attempts: { meleeSwings: 0, arrowsReleased: 0 } });
      expect(result.steps?.[0].decision?.status).toBe('completed');
    } finally { f.close(); }
  });
  it('a disappearance without a death event stays unconfirmed rather than becoming a kill', async () => {
    const f = fixture();
    try {
      f.r.bot.lookAt.mockImplementation(async () => { f.enemy.isValid = false; });
      f.exec.submit([{ skill: 'attack', target: 'skeleton', entityId: 7, mode: 'melee' }]);
      await vi.advanceTimersByTimeAsync(1000);
      const result = f.reports.find(r => r.kind === 'blocked')!;
      expect(result).toBeDefined(); expect(result.text).not.toContain('打死了');
      expect(result.steps?.[0].observation).toMatchObject({ targetState: 'untracked', ownKillCredit: null, deathObservedAt: null });
      expect(result.steps?.[0].decision).toMatchObject({ status: 'unknown', reason: 'attack-target-unconfirmed', retryable: false });
    } finally { f.close(); }
  });
  it.each(['replacement', 'mutated-uuid', 'id-only-after-reuse'] as const)('does not accept a %s death for the selected entity', async mode => {
    const f = fixture();
    try {
      f.r.bot.lookAt.mockImplementation(async () => {
        if (mode === 'mutated-uuid') f.enemy.uuid = 'replacement-target';
        else f.r.bot.entities[7] = { ...f.enemy, uuid: 'replacement-target' } as never;
        f.exec.noteCombatTargetDead(mode === 'id-only-after-reuse' ? 7 : f.r.bot.entities[7]);
      });
      f.exec.submit([{ skill: 'attack', target: 'skeleton', entityId: 7, mode: 'melee' }]);
      await vi.advanceTimersByTimeAsync(1000);
      const result = f.reports.find(r => r.kind === 'blocked')!;
      expect(result).toBeDefined(); expect(f.r.bot.attack).not.toHaveBeenCalled();
      expect(result.steps?.[0].observation).toMatchObject({ target: { uuid: 'original-target' }, targetState: 'untracked',
        ownKillCredit: null, deathObservedAt: null });
    } finally { f.close(); }
  });
  it('keeps the exact target death when its entity-table entry was removed before delivery', async () => {
    const f = fixture();
    try {
      f.r.bot.lookAt.mockImplementation(async () => {
        delete f.r.bot.entities[7]; f.enemy.isValid = false; f.exec.noteCombatTargetDead(f.enemy);
      });
      f.exec.submit([{ skill: 'attack', target: 'skeleton', entityId: 7, mode: 'melee' }]);
      await vi.advanceTimersByTimeAsync(1000);
      const result = f.reports.find(r => r.kind === 'done')!;
      expect(result.steps?.[0].observation).toMatchObject({ targetState: 'death-observed', ownKillCredit: null });
      expect(f.r.bot.attack).not.toHaveBeenCalled();
    } finally { f.close(); }
  });
  it('even a confirmed own hit plus target death does not prove the final kill belongs to us', async () => {
    const f = fixture(2);
    try {
      f.r.bot.entity.velocity.y = -.1;
      f.r.bot.attack.mockImplementation(() => { f.exec.noteCombatTargetHurt(7); f.died(); });
      f.exec.submit([{ skill: 'attack', target: 'skeleton', entityId: 7, mode: 'melee' }]);
      await vi.advanceTimersByTimeAsync(1000);
      const result = f.reports.find(r => r.kind === 'done')!;
      expect(result.text).not.toContain('打死了');
      expect(result.steps?.[0].observation).toMatchObject({ targetState: 'death-observed', ownKillCredit: null,
        attempts: { meleeSwings: 1 }, observedHits: { melee: 1 } });
    } finally { f.close(); }
  });
  it('supplies an exact ranged preference to the controller and records trident throws separately', async () => {
    const f = fixture();
    try {
      const trident = { name: 'trident', type: f.r.bot.registry.itemsByName.trident.id, count: 1 };
      const items = f.r.bot.inventory.items();
      Object.assign(f.r.bot.inventory, { items: () => [...items, trident] });
      f.ranged.shoot.mockImplementation(async () => {
        const at = Date.now();
        f.ranged.ready.mockReturnValue(false);
        setTimeout(f.died, 350);
        return { kind: 'released', shotId: 1, weapon: 'trident', hitWindow: { from: at, until: at + 1500 } };
      });
      f.exec.submit([{ skill: 'attack', target: 'skeleton', entityId: 7, mode: 'ranged', weapon: 'trident' }]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(f.ranged.shoot).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }), expect.anything(), 'trident');
      const result = f.reports.find(r => r.kind === 'done');
      expect(result?.steps?.[0].observation).toMatchObject({ ownKillCredit: null,
        attempts: { meleeSwings: 0, arrowsReleased: 0, tridentsThrown: 1 } });
      expect(f.r.bot.attack).not.toHaveBeenCalled();
    } finally { f.close(); }
  });
  it.each(['released', 'blocked'] as const)('preserves actual bow dispatch when death races a %s result', async kind => {
    const f = fixture();
    try {
      f.ranged.shoot.mockImplementation(async () => {
        f.died(); return kind === 'released' ? { kind, shotId: 1 } : { kind, reason: 'aborted', cause: 'target_lost' };
      });
      f.exec.submit([{ skill: 'attack', target: 'skeleton', entityId: 7, mode: 'ranged' }]);
      await vi.advanceTimersByTimeAsync(1000);
      const result = f.reports.find(r => r.kind === 'done')!;
      expect(result).toBeDefined(); expect(result.text).not.toContain('打死了');
      expect(result.steps?.[0].observation).toMatchObject({ targetState: 'death-observed', ownKillCredit: null,
        attempts: { meleeSwings: 0, arrowsReleased: kind === 'released' ? 1 : 0 } });
    } finally { f.close(); }
  });

  it('attributes own kill from native MC 1.21 damage_event on vanilla/Paper servers and refuses credit when another attacker lands the lethal hit', () => {
    const f = methodHarness('1.21.1');
    try {
      const ownId = f.bot.entity.id;
      const ownUuid = '11111111-1111-1111-1111-111111111111';
      Object.assign(f.bot.entity, { uuid: ownUuid });
      Object.assign(f.bot, { username: 'Cormy' });
      const creeper = {
        id: 42, uuid: '22222222-2222-2222-2222-222222222222', name: 'creeper', type: 'mob',
        isValid: true, position: new Vec3(2, 64, 0.5), height: 1.7, width: 0.6, velocity: new Vec3(0, 0, 0),
      };
      const zombie = {
        id: 43, uuid: '33333333-3333-3333-3333-333333333333', name: 'zombie', type: 'mob',
        isValid: true, position: new Vec3(3, 64, 0.5), height: 1.95, width: 0.6, velocity: new Vec3(0, 0, 0),
      };
      f.bot.entities[42] = creeper as never;
      f.bot.entities[43] = zombie as never;
      const emitted: Array<{ text: string; meta?: Record<string, unknown> }> = [];
      Object.assign(f.world, {
        rangedBot: f.bot,
        emit: (_type: string, text: string, _wake: boolean, opts?: { meta?: Record<string, unknown> }) => {
          emitted.push({ text, meta: opts?.meta });
        },
      });
      (f.world as unknown as { hookBotEvents(bot: unknown): void }).hookBotEvents(f.bot);

      // 1) Cormy lands lethal melee hit (native damage_event sourceCauseId = ownId + 1) -> entityDead
      f.bot._client.emit('damage_event', { entityId: 42, sourceCauseId: ownId + 1, sourceDirectId: ownId + 1 });
      f.bot.emit('entityDead', creeper);
      expect(emitted.some(e => e.text.includes('我亲手击杀了苦力怕') && (e.meta?.entityLifecycle as { ownKillCredit?: boolean })?.ownKillCredit === true)).toBe(true);

      // 2) Cormy hits zombie, then another attacker (entityId 99) lands lethal hit -> MUST NOT credit Cormy
      emitted.length = 0;
      f.bot._client.emit('damage_event', { entityId: 43, sourceCauseId: ownId + 1, sourceDirectId: ownId + 1 });
      f.bot._client.emit('damage_event', { entityId: 43, sourceCauseId: 100, sourceDirectId: 100 });
      f.bot.emit('entityDead', zombie);
      expect(emitted.some(e => e.text.includes('亲手击杀'))).toBe(false);
      expect(emitted.some(e => e.text.includes('僵尸死了'))).toBe(true);
    } finally { f.close(); }
  });

  it('recognizes a creeper self-explosion during attack instead of reporting target disappeared', async () => {
    const f = fixture(2);
    try {
      f.enemy.name = 'creeper';
      f.r.bot.lookAt.mockImplementation(async () => {
        f.r.bot._client.emit('explosion', { x: f.enemy.position.x, y: f.enemy.position.y, z: f.enemy.position.z, radius: 3 });
        f.enemy.isValid = false;
      });
      f.exec.submit([{ skill: 'attack', target: 'creeper', entityId: 7, mode: 'melee' }]);
      await vi.advanceTimersByTimeAsync(1000);
      const result = f.reports.find(r => r.kind === 'done')!;
      expect(result).toBeDefined();
      expect(result.text).toContain('苦力怕在原位自爆了');
      expect(result.steps?.[0].observation).toMatchObject({ targetState: 'explosion-observed', ownKillCredit: null });
    } finally { f.close(); }
  });
});
