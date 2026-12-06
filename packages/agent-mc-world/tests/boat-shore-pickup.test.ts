import { afterEach, it, expect, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { tryBoatShorePickup } from '../core/boat-shore-pickup.ts';
import { cancelControlInput } from '../core/skills-control.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

afterEach(() => vi.useRealTimers());

function setup() {
  vi.useFakeTimers();
  const h = methodHarness('1.21.1');
  h.close();
  const b = h.bot as any;
  installWorldIdentity(b);
  b._client.emit('login', {worldName:'minecraft:shore'});
  const bank = b.entity.position.clone();
  for (const x of [1,2,3]) for (const y of [62,63]) h.set(x,y,0,'water');
  const drop = {id:9,uuid:'unique',name:'item',isValid:true,position:new Vec3(2.1,63.2,.5),
    getDroppedItem:()=>({name:'oak_boat'})};
  b.entities[9] = drop;
  b.lookAt = vi.fn(async () => {});
  const input = vi.spyOn(b,'setControlState');
  const state = {active:true,abort:false,gained:false};
  const run = () => tryBoatShorePickup(b,bank,drop,{aborted:()=>state.abort} as never,()=>state.active,()=>state.gained);
  return {h,b,bank,drop,state,run,input};
}

it.each(['gained','despawn','replaced','timeout'])('attempts one shallow pickup and returns to the original dry bank (%s)', async reason => {
  const {b,bank,drop,state,run,input} = setup();
  const result = run();
  await vi.advanceTimersByTimeAsync(65);
  expect(b.controlState.forward).toBe(true);
  b.entity.position = new Vec3(1.55,63.4,.5);
  b.entity.onGround = false;
  if (reason === 'gained') state.gained = true;
  if (reason === 'despawn') drop.isValid = false;
  if (reason === 'replaced') b.entities[9] = {...drop};
  await vi.advanceTimersByTimeAsync(reason==='timeout'?880:70);
  expect(b.controlState.back).toBe(true);
  expect(b.controlState.jump).toBe(true);
  b.entity.position = bank.clone();
  b.entity.onGround = true;
  await vi.advanceTimersByTimeAsync(120);
  expect(await result).toContain('原岸站稳');
  expect(input.mock.calls.some(([k,v])=>k==='sprint'&&v)).toBe(false);
  expect(Object.values(b.controlState).some(Boolean)).toBe(false);
});

it.each(['deep','magma','head','far','fullCurrent','rider','busy','unsafe','unknown','wrongDrop','otherEntity'])
('never leaves the bank on %s', async reason => {
  const {h,b,drop,run,input,state} = setup();
  if (reason==='deep') h.set(1,61,0,'water');
  if (reason==='magma') h.set(1,61,0,'magma_block');
  if (reason==='head') h.set(1,65,0,'stone');
  if (reason==='far') drop.position.x = 4.5;
  if (reason==='fullCurrent') h.set(1,63,0,'lava');
  if (reason==='rider') b.vehicle = {};
  if (reason==='busy') b.controlState.left = true;
  if (reason==='unsafe') state.active = false;
  if (reason==='unknown') {
    const original = b.blockAt;
    b.blockAt = (p: Vec3) => p.x===1 ? null : original(p);
  }
  if (reason==='wrongDrop') drop.getDroppedItem = () => ({name:'stick'});
  if (reason==='otherEntity') b.entities[9] = {...drop};
  expect(await run()).toBe('');
  expect(input).not.toHaveBeenCalled();
});

it('rechecks native identity after aiming and avoids advancing after a map transition', async () => {
  const {b,run,input} = setup();
  b.lookAt = async () => b._client.emit('respawn',{worldName:'minecraft:other'});
  expect(await run()).toBe('');
  expect(input.mock.calls.some(([,pressed])=>pressed)).toBe(false);
});

it('does not clear successor input after native control takeover', async () => {
  const {b,run} = setup();
  const result = expect(run()).rejects.toThrow('taken');
  await vi.advanceTimersByTimeAsync(60);
  cancelControlInput(b,'taken');
  b.setControlState('forward',true);
  await vi.advanceTimersByTimeAsync(100);
  await result;
  expect(b.controlState.forward).toBe(true);
});

it('does not claim a return when the real body fails to climb out within the budget', async () => {
  const {b,run} = setup();
  const result = run();
  await vi.advanceTimersByTimeAsync(60);
  b.entity.position = new Vec3(1.55,63.4,.5);
  b.entity.onGround = false;
  await vi.advanceTimersByTimeAsync(2350);
  expect(await result).toContain('未确认回到原岸');
  expect(Object.values(b.controlState).some(Boolean)).toBe(false);
});

it('bounds a missing look acknowledgement and never starts walking on a late resolve', async () => {
  const {b,run,input} = setup();
  let ack!: () => void;
  b.lookAt = () => new Promise<void>(resolve => { ack = resolve; });
  const result = run();
  await vi.advanceTimersByTimeAsync(350);
  expect(await result).toBe('');
  ack();
  await vi.advanceTimersByTimeAsync(50);
  expect(input.mock.calls.some(([,pressed])=>pressed)).toBe(false);
});

it('coasts to rest over the original bank instead of repeatedly jumping', async () => {
  const {b,bank,state,run} = setup();
  const result = run();
  await vi.advanceTimersByTimeAsync(65);
  b.entity.position = new Vec3(1.55,63.4,.5);
  b.entity.onGround = false;
  state.gained = true;
  await vi.advanceTimersByTimeAsync(60);
  b.entity.position = bank.offset(.03,.5,0);
  await vi.advanceTimersByTimeAsync(60);
  expect(b.controlState.jump).toBe(false);
  expect(b.controlState.back).toBe(false);
  b.entity.position = bank.clone();
  b.entity.onGround = true;
  await vi.advanceTimersByTimeAsync(60);
  expect(await result).toContain('原岸站稳');
});
