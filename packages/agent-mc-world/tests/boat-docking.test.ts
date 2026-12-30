import { afterEach, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { clearBoatDock, finishBoatDock, noteBoatDock, recordPlacedBoat, recordParkedBoat, recentParkedBoat, trackBoatPassengers } from '../core/boat-docking.ts';
import { boatRecoveryHold } from '../core/boat-recovery.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { skillRide } from '../core/skills-interact.ts';
import { lastBoatReturn } from '../core/goal-boat-return.ts';
import { methodHarness } from './method-harness.ts';

afterEach(() => vi.useRealTimers());

function setup() {
  const h = methodHarness('1.21.1');
  h.close();
  const b = h.bot as any;
  installWorldIdentity(b);
  b._client.emit('login', { worldName: 'minecraft:island' });
  const hull = { id: 9, uuid: 'original', name: 'birch_boat', isValid: true,
    position: new Vec3(1.5, 63.75, .5), passengers: [] as any[] };
  b.entities[9] = hull;
  b.inventory.emptySlotCount = () => 8;
  b.world.raycast = () => null;
  b.pathfinder.goto = vi.fn();
  b.equip = vi.fn();
  b.lookAt = vi.fn(async () => {});
  b.attack = vi.fn(() => {
    hull.isValid = false;
    b.inventory.items = () => [{ name: 'birch_boat', count: 1 }];
  });
  const dock = () => {
    b.vehicle = hull;
    noteBoatDock(b, hull, [0, 64, 0]);
    b.vehicle = null;
  };
  let cancel = false;
  const finish = () => finishBoatDock(b, hull, { aborted: () => cancel } as never);
  return { h, b, hull, dock, finish, abort: () => { cancel = true; } };
}

it.each(['gone', 'invalid', 'replaced', 'credited', 'kept', 'unsafe'] as const)(
  'records berth availability independently of pickup when the hull is %s', async mode => {
    vi.useFakeTimers();
    const { b, hull } = setup();
    recordPlacedBoat(b, hull);
    b.vehicle = hull;
    b.dismount = () => { b.vehicle = null; };
    if (mode === 'unsafe') b.inventory.emptySlotCount = () => 0;
    if (mode !== 'credited') b.attack = vi.fn(() => {
      if (mode === 'gone') delete b.entities[hull.id];
      else if (mode === 'replaced') b.entities[hull.id] = { ...hull, uuid: 'new-boat' };
      else hull.isValid = false;
    });
    const result = skillRide(b, { skill: 'ride', off: true, ...(mode === 'kept' ? { keepBoat: true } : {}) },
      { aborted: () => false } as never);
    await vi.advanceTimersByTimeAsync(5_000);
    const receipt = await result;
    expect(lastBoatReturn(b)).toEqual(mode === 'credited'
      ? expect.objectContaining({entityId:9,boat:'birch_boat',before:0,after:1}) : undefined);
    const intact = mode === 'kept' || mode === 'unsafe';
    expect(b.attack).toHaveBeenCalledTimes(intact ? 0 : 1);
    if (intact) {
      expect(recentParkedBoat(b)).toMatchObject({ loaded: true, entityId: hull.id });
      return;
    }
    expect(receipt).toContain(mode === 'credited' ? '已核实对应船物品入包' : '尚未确认收进背包');
    expect(recentParkedBoat(b)).toBeNull();
    expect(b.pathfinder.goto).not.toHaveBeenCalled();
  },
);

it('does not restore a removed boat when cancellation wins the pickup race', async () => {
  const { b, hull, dock, finish, abort } = setup();
  recordPlacedBoat(b, hull);
  dock();
  recordParkedBoat(b, hull);
  b.attack = vi.fn(() => { delete b.entities[hull.id]; abort(); });
  await expect(finish()).rejects.toThrow();
  expect(b.attack).toHaveBeenCalledTimes(1);
  b.entity.position.x += 50;
  expect(recentParkedBoat(b)).toBeNull();
});

it('does not create a berth when the world changes during dismount', async () => {
  vi.useFakeTimers();
  const { b, hull } = setup();
  recordPlacedBoat(b, hull);
  b.vehicle = hull;
  b.dismount = () => {
    b.vehicle = null;
    b._client.emit('respawn', { worldName: 'minecraft:other' });
  };
  const result = skillRide(b, { skill: 'ride', off: true }, { aborted: () => false } as never);
  await vi.advanceTimersByTimeAsync(500);
  expect(await result).toContain('未登记泊位');
  expect(recentParkedBoat(b)).toBeNull();
  expect(b.attack).not.toHaveBeenCalled();
});

it('does not transfer a berth to another hull reusing its network id', () => {
  const { b, hull } = setup();
  recordParkedBoat(b, hull);
  b.entities[hull.id] = { ...hull, uuid: 'different' };
  expect(recentParkedBoat(b)).toBeNull();
  delete b.entities[hull.id];
  expect(recentParkedBoat(b)).toBeNull();
});

it('keeps a berth as a distant clue but stops recommending a missing boat on arrival', () => {
  const { b, hull } = setup();
  recordParkedBoat(b, hull);
  delete b.entities[hull.id];
  b.entity.position.x += 50;
  expect(recentParkedBoat(b)).toMatchObject({ loaded: false });
  b.entity.position.x -= 50;
  expect(recentParkedBoat(b)).toBeNull();
  b.entities[hull.id] = hull;
  expect(recentParkedBoat(b)).toMatchObject({ loaded: true });
});

it('recovers a proven plain boat at the marked bank once, without walking or changing slots', async () => {
  vi.useFakeTimers();
  const { b, hull, dock, finish } = setup();
  recordPlacedBoat(b, hull);
  dock();
  const result = finish();
  await vi.advanceTimersByTimeAsync(500);
  expect(await result).toContain('已核实对应船物品入包');
  expect(b.attack).toHaveBeenCalledWith(hull);
  expect(b.equip).not.toHaveBeenCalled();
  expect(b.pathfinder.goto).not.toHaveBeenCalled();
  expect(await finish()).toBeNull();
  expect(b.attack).toHaveBeenCalledTimes(1);
});

it.each(['fresh-bank', 'fractional-bank', 'open-water', 'open-water-keep', 'explicit-dive', 'keep', 'unknown-source'] as const)(
  'qualifies the actual shoreline directly before dismount (%s)', async mode => {
    vi.useFakeTimers();
    const { b, h, hull } = setup();
    if (mode.startsWith('open-water') || mode === 'explicit-dive') {
      for (const [x, z] of [[0, 0], [1, 0], [2, 0], [1, -1], [1, 1]]) h.set(x, 63, z, 'water');
    }
    if (mode === 'fractional-bank') {
      hull.position.set(11.905, 63.75, .62);
      b.entity.position.set(13.5, 64, .5);
      for (const [x, z] of [[11, 0], [10, 0], [12, 0], [11, 1], [11, -1]]) h.set(x, 63, z, 'water');
    }
    if (mode !== 'unknown-source') recordPlacedBoat(b, hull);
    b.vehicle = hull;
    b.dismount = () => { b.vehicle = null; };
    const result = skillRide(b, { skill: 'ride', off: true,
      ...(mode === 'keep' || mode === 'open-water-keep' ? { keepBoat: true } : {}),
      ...(mode === 'explicit-dive' ? { leaveInWater: true } : {}) },
      { aborted: () => false } as never);
    if (mode.startsWith('open-water')) {
      await expect(result).rejects.toThrow('仍在开阔水面');
      expect(b.vehicle).toBe(hull);
      expect(b.attack).not.toHaveBeenCalled();
      return;
    }
    await vi.advanceTimersByTimeAsync(2000);
    const receipt = await result;
    const atBank = mode === 'fresh-bank' || mode === 'fractional-bank';
    expect(b.attack).toHaveBeenCalledTimes(atBank ? 1 : 0);
    if (atBank) expect(receipt).toContain('已核实对应船物品入包');
    if (mode === 'explicit-dive') expect(receipt).toContain('保留原船');
    if (mode === 'unknown-source') expect(receipt).toContain('来源未核实');
  },
);

it.each(['unproven','noBank','keep','expired','differentWorld','replacement','changedUuid','death',
  'shared','temporaryPassenger','water','airborne','moved','full','hurt','hostile','window','unknownPassengers','storage'])
('leaves the boat alone for %s, with no deferred retry', async reason => {
  vi.useFakeTimers();
  const { h, b, hull, dock, finish } = setup();
  if (reason === 'storage') hull.name = 'birch_chest_boat';
  if (reason !== 'unproven') recordPlacedBoat(b, hull);
  if (reason !== 'noBank') dock();
  switch (reason) {
    case 'keep': clearBoatDock(b,hull); break;
    case 'expired': vi.advanceTimersByTime(46_000); break;
    case 'differentWorld':
      b._client.emit('respawn', { worldName: 'minecraft:other' });
      b._client.emit('respawn', { worldName: 'minecraft:island' });
      break;
    case 'replacement': b.entities[9] = { ...hull }; break;
    case 'changedUuid': hull.uuid = 'replacement'; break;
    case 'death': b.emit('death'); break;
    case 'shared': hull.passengers.push({id: 3}); break;
    case 'temporaryPassenger':
      b._client.emit('set_passengers', { entityId: 9, passengers: [3] });
      b._client.emit('set_passengers', { entityId: 9, passengers: [] });
      break;
    case 'water': h.set(0,63,0,'water'); break;
    case 'airborne': b.entity.onGround = false; break;
    case 'moved': hull.position.x = 6; break;
    case 'full': b.inventory.emptySlotCount = () => 0; break;
    case 'hurt': b.emit('entityHurt',b.entity); break;
    case 'hostile': b.entities[99] = {name:'zombie',position:new Vec3(1,64,0),isValid:true}; break;
    case 'window': b.currentWindow = {}; break;
    case 'unknownPassengers': delete b.entities[9].passengers; break;
  }
  const result = finish();
  await vi.advanceTimersByTimeAsync(3500);
  await result;
  expect(b.attack).not.toHaveBeenCalled();
  expect(b.pathfinder.goto).not.toHaveBeenCalled();
  expect(await finish()).toBeNull();
});

it('revokes even a transient passenger during placement, and releases its single listener on disconnect', async () => {
  const { b, hull, dock, finish } = setup();
  const original = b._client.listenerCount('set_passengers');
  trackBoatPassengers(b);
  b._client.emit('set_passengers', { entityId: 9, passengers: [3] });
  recordPlacedBoat(b,hull);
  dock();
  expect(await finish()).toBeNull();
  expect(b._client.listenerCount('set_passengers')).toBe(original+1);
  b.emit('end');
  expect(b._client.listenerCount('set_passengers')).toBe(original);
});

it.each(['other','hurt','abort'])('revalidates after awaiting the turn toward the original hull (%s)', async cause => {
  const { b, hull, dock, finish, abort } = setup();
  recordPlacedBoat(b,hull);
  dock();
  b.lookAt = async () => {
    if (cause === 'other') b._client.emit('set_passengers', { entityId: 9, passengers: [3] });
    if (cause === 'hurt') b.emit('entityHurt',b.entity);
    if (cause === 'abort') abort();
  };
  if (cause === 'abort') await expect(finish()).rejects.toThrow(/aborted/);
  else expect(await finish()).toContain('未确认');
  expect(b.attack).not.toHaveBeenCalled();
});

it('never calls disappearance a successful pickup', async () => {
  vi.useFakeTimers();
  const { b, hull, dock, finish } = setup();
  recordPlacedBoat(b,hull);
  dock();
  b.attack = () => { hull.isValid = false; };
  const result = finish();
  await vi.advanceTimersByTimeAsync(1500);
  expect(await result).toContain('尚未确认收进背包');
});

it('bounds unconfirmed attempts without poisoning later deliberate recovery', async () => {
  vi.useFakeTimers();
  const { b, hull, dock, finish } = setup();
  recordPlacedBoat(b,hull);
  dock();
  b.attack = vi.fn();
  const result = finish();
  await vi.advanceTimersByTimeAsync(4500);
  expect(await result).toContain('未确认');
  expect(b.attack.mock.calls.length).toBeGreaterThan(0);
  expect(b.attack.mock.calls.length).toBeLessThanOrEqual(12);
  expect(boatRecoveryHold(b,hull.id)).toBeNull();
  expect(await finish()).toBeNull();
});
