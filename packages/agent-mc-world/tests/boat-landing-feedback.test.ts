import { afterEach, it, expect, vi } from 'vitest';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { installWorldIdentity } from '../core/world-scope.ts';
import { recordPlacedBoat } from '../core/boat-docking.ts';
import { rideDrive, skillRide } from '../core/skills-interact.ts';
import { summarizeSpatialObservation } from '../core/spatial-observation.ts';
import { describeIdleWork } from '../src/client/idle-work.ts';
import { methodHarness } from './method-harness.ts';
import type { SkillContext } from '../core/skill-context.ts';

afterEach(() => vi.useRealTimers());
const ctx = { aborted: () => false } as SkillContext;
function afloat(version: string, own = true) {
  vi.useFakeTimers();
  const h = methodHarness(version);
  h.bot.physicsEnabled = false;
  const b = h.bot as unknown as Bot;
  installWorldIdentity(b);
  b._client.emit('login', { worldName: 'minecraft:test_lake' } as never);
  const hull = { id: 61, uuid: 'boat', isValid: true, name: 'oak_boat',
    passengers: [b.entity], width: 1.375, height: .5625, position: new Vec3(.5, 63.52, .5) };
  Object.assign(b, { vehicle: hull });
  Object.assign(b.entities, { [hull.id]: hull });
  for (let x=-12; x<=12; x++) for (let z=-12; z<=12; z++) h.set(x,63,z,'water');
  b.entity.position.set(.5,64.12,.5);
  b.world.raycast = () => null;
  if (own) recordPlacedBoat(b,hull);
  return {h, b, hull};
}

it.each(['1.21.1', '1.21.11'])('moves to a close low-bank approach and reports the bank before clipped voyage prose (%s)', async version => {
  const {h, b, hull} = afloat(version);
  try {
    h.set(3,63,0,'stone');
    const refused = await skillRide(b, {skill:'ride', off:true}, ctx).catch(e=>e);
    expect(refused.message.slice(0,119)).toMatch(/\[2,63,0\].*within.*0\.6/);
    const ride = rideDrive(b,ctx,{x:2,y:63,z:0});
    await vi.advanceTimersByTimeAsync(5000);
    const reply = await ride;
    expect(hull.position.x).toBeGreaterThan(1.85);
    expect(hull.position.x + hull.width/2).toBeLessThanOrEqual(3);
    expect(reply.slice(0,119)).toMatch(/干岸候选.*3, 64, 0.*"off":true/);
    expect(reply).not.toContain('60–120');
    expect(b.vehicle).toBe(hull);
  } finally { h.close(); }
});

it('respects an explicit coarse ride radius without presenting a zero move as a completed landing', async () => {
  const {h,b,hull} = afloat('1.21.11');
  try {
    h.set(3,63,0,'stone');
    const result=rideDrive(b,ctx,{x:2,y:63,z:0},{within:2.5});
    await vi.advanceTimersByTimeAsync(5000);
    expect((await result).slice(0,119)).toMatch(/未移动.*未确认靠岸.*within/);
    expect(hull.position.x).toBe(.5);
  } finally {h.close();}
});

it('reports a return approach ahead of the rider-height obstacle, never auto-dismounts', async () => {
  const {h,b,hull} = afloat('1.21.11');
  try {
    h.set(-4,63,0,'stone');
    for (let z=-12;z<=12;z++) h.set(1,65,z,'stone');
    const pending=rideDrive(b,ctx,{x:10,y:63,z:0}).catch(e=>e);
    await vi.advanceTimersByTimeAsync(18_000);
    const result=await pending;
    expect(result).toBeInstanceOf(Error);
    expect(result.message.slice(0,119)).toMatch(/头.*\[-3,63,0\].*within.*0\.6/);
    expect(hull.position.x).toBeLessThan(1);
    expect(b.vehicle).toBe(hull);
  } finally {h.close();}
});

it.each(['own','shared','unverified','corner','changed-world','missing-head'] as const)(
 'uses a fresh and private dock candidate at an idle boundary, no blind corner or ownership inference (%s)', mode => {
  const {h,b,hull}=afloat('1.21.11', mode!=='unverified');
  try {
    h.set(1,63,mode==='corner'?1:0,'stone');
    if(mode==='shared') hull.passengers.push({id:72} as Bot['entity']);
    if(mode==='corner') h.set(1,64,0,'stone');
    if(mode==='changed-world') b._client.emit('respawn',{worldName:'minecraft:other'} as never);
    if(mode==='missing-head') h.set(1,65,0,'stone');
    const status=h.exec.status();
    const facts=()=>h.world.requestFacts()?.idleWork;
    const advice=describeIdleWork(facts()).join(' ');
    expect(advice.includes('干岸候选')).toBe(mode==='own');
    if(mode==='own') {
      expect(advice).toMatch(/干岸候选.*1,64,0.*"off":true/);
      h.set(1,63,0,'water');
      expect(describeIdleWork(facts()).join(' ')).not.toContain('干岸候选');
    }
    expect(b.vehicle).toBe(hull);
    expect(h.exec.status()).toEqual(status);
    expect(h.said).toEqual([]);
  } finally {h.close();}
});

it('retains survival priority when a berth and a critical meal are visible together',()=>{
  const lines=describeIdleWork({sampledAtMs:1,boatLanding:{id:56,bank:[2,64,0]},
    meal:{food:4,candidates:1,paused:0}} as Parameters<typeof describeIdleWork>[0]);
  expect(lines.join('')).toContain('饥饿 4/20');
  expect(lines.join('')).not.toContain('干岸候选');
});

it('distinguishes unverified bank clearance, actual head obstruction and traversable water in compact sites', () => {
  const raw = { kind: 'sites', status: 'partial', sites: [
    { at: [3, 64, 0], target: { block: 'air' }, below: { block: 'gravel' }, body: { clear: null, unknown: 1, hits: [] } },
    { at: [3, 65, 0], target: { block: 'air' }, body: { clear: false, unknown: 2, hits: [{ block: 'gravel' }] } },
    { at: [2, 63, 0], target: { block: 'water' }, body: { clear: true, unknown: 0, hits: [], fluidHits: [{ block: 'water' }] } },
    { at: [4, 64, 0], target: null, below: { block: null } },
  ] };
  const copy = structuredClone(raw);
  const result = summarizeSpatialObservation(raw);
  expect(result).toMatchObject({
    bodyClearCount: 1, unknownTargets: 1,
    sites: [
      { clear: null, below: 'gravel' }, { clear: false, blocker: 'gravel' },
      { clear: true, fluid: 'water' }, { clear: null, target: null },
    ],
  });
  expect((result.sites as any[])[3]).not.toHaveProperty('below');
  expect(raw).toEqual(copy);
});
