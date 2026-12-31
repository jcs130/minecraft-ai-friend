import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installOwnedFishing, ownedFishingBobber, lastFishingReel, FISH_LOOT_WAIT_MS } from '../core/fishing.ts';
import { confirmFishingLoot } from '../core/fishing-loot.ts';
import { skillFish, findFishingSpot } from '../core/skills-gather.ts';
import { installWorldIdentity, readWorldIdentity } from '../core/world-scope.ts';
import { recentMissedCasts, noteCastResult } from '../core/fishing.ts';
import { leisureItem } from '../core/idle-preparation.ts';

const require = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const registry = require('prismarine-registry')('1.20.6');
const ctx = { aborted: () => false } as any;
const clocks: ReturnType<typeof setInterval>[] = [];
afterEach(() => { for (const clock of clocks.splice(0)) clearInterval(clock); vi.useRealTimers(); });

function rig(acknowledgeReel = true) {
  const bag = new Map<string, number>([['fishing_rod', 1]]);
  const client = new EventEmitter();
  let uses = 0, onReel = () => {};
  const bot: any = Object.assign(new EventEmitter(), {
    registry, _client: client, entities: {}, heldItem: { name: 'fishing_rod' },
    entity: { id: 1, position: new Vec3(.5, 64, .5), eyeHeight: 1.62, onGround: true, yaw: 0, pitch: 0 },
    inventory: { items: () => [...bag].filter(([, count]) => count > 0).map(([name, count]) => ({
      name, count, type: registry.itemsByName[name]?.id ?? 0, metadata: 0,
    })) },
    equip: vi.fn(async () => {}), look: vi.fn(async (yaw, pitch) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch; }),
    blockAt(p: Vec3) {
      const x = Math.floor(p.x), y = Math.floor(p.y);
      const name = y <= 63 ? (x >= 2 && y >= 62 ? 'water' : 'stone') : 'air';
      return { name, boundingBox: name === 'stone' ? 'block' : 'empty', position: p.floored(),
        getProperties: () => ({ level: 0 }) };
    },
    activateItem() {
      uses++;
      bot.sentPitchAtUse = bot.sentPitch;
      if (uses === 1) spawnHook(10, 1);
      else {
        onReel();
        if (acknowledgeReel) { delete bot.entities[10]; client.emit('entity_destroy', { entityIds: [10] }); }
      }
    },
  });
  function spawnHook(id: number, owner: number, x = 3.5) {
    bot.entities[id] = { id, name: 'fishing_bobber', position: new Vec3(x, 63.8, .5) };
    client.emit('spawn_entity', { entityId: id,
      type: registry.entitiesByName.fishing_bobber.internalId ?? registry.entitiesByName.fishing_bobber.id, objectData: owner });
    bot.emit('entitySpawn', bot.entities[id]);
  }
  function bite(x = 3.5) {
    client.emit('world_particles', { particle: { type: 'fishing' }, amount: 6, x, y: 63.8, z: .5 });
  }
  function drop(id = 20, name: string | null = 'cod') {
    const entity: any = { id, name: 'item', position: new Vec3(3.5, 63.8, .5),
      stack: name ? { name, count: 1 } : null, getDroppedItem() { return this.stack; } };
    bot.entities[id] = entity; bot.emit('entitySpawn', entity); return entity;
  }
  function collect(entity: any, who = bot.entity) {
    bot.emit('playerCollect', who, entity); delete bot.entities[entity.id];
  }
  installOwnedFishing(bot);
  const clock = setInterval(() => { bot.emit('physicsTick'); bot.sentPitch = bot.entity.pitch; }, 50);
  clocks.push(clock);
  return { bot, bag, client, bite, drop, collect, spawnHook, clock, uses: () => uses, onReel: (fn: () => void) => { onReel = fn; } };
}

describe('owned fishing and observable harvest', () => {
  it('ignores other players hooks and particles, and releases connection listeners on end', async () => {
    const r = rig(); const cast = r.bot.fish();
    r.spawnHook(11, 2, 8); r.bite(8);
    expect(ownedFishingBobber(r.bot)?.id).toBe(10); expect(r.uses()).toBe(1);
    r.bite(); await cast; expect(r.uses()).toBe(2);
    r.bot.emit('end');
    for (const event of ['entitySpawn', 'entityUpdate', 'playerCollect', 'end']) expect(r.bot.listenerCount(event)).toBe(0);
    for (const event of ['spawn_entity', 'world_particles', 'entity_destroy']) expect(r.client.listenerCount(event)).toBe(0);
  });

  it('waits for delayed pickup and uses the inventory at reel time, excluding gifts during the cast', async () => {
    vi.useFakeTimers(); const r = rig();
    const task = skillFish(r.bot, { skill: 'fish', at: [3, 63, 0] }, ctx);
    await vi.advanceTimersByTimeAsync(100);
    expect(r.bot.sentPitchAtUse).toBe(r.bot.entity.pitch);
    r.bag.set('cod', 2); // Unrelated items received during a long cast.
    r.onReel(() => { const item = r.drop(); setTimeout(() => { r.collect(item); r.bag.set('cod', 3); }, 2_400); });
    r.bite(); let done = false; void task.then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(1_500); expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await task).toContain('生鳕鱼×1'); expect(await task).not.toContain('生鳕鱼×3');
  });

  it.each([true, false])('keeps the server display variant when matching pickups (same variant = %s)', async same => {
    vi.useFakeTimers(); const r = rig();
    const original = r.bot.inventory.items;
    const cod = (customName: string) => ({ name: 'cod', count: 1, customName });
    let gained = false;
    r.bot.inventory.items = () => [...original(), cod('Silver'), ...(gained ? [cod(same ? 'River' : 'Silver')] : [])];
    const task = skillFish(r.bot, { skill: 'fish', at: [3, 63, 0] }, ctx);
    const checked = same ? expect(task).resolves.toContain('「River」（基材 cod，按实物核验）×1')
      : expect(task).rejects.toMatchObject({ code: 'fishing-loot-unconfirmed', message: expect.stringContaining('「Silver」') });
    await vi.advanceTimersByTimeAsync(100);
    r.onReel(() => {
      const item = r.drop();
      item.stack = cod('River');
      r.collect(item); gained = true;
    });
    r.bite();
    await vi.advanceTimersByTimeAsync(FISH_LOOT_WAIT_MS + 700); await checked;
  });

  it('does not count an unrelated gain before reel as a catch', async () => {
    vi.useFakeTimers(); const r = rig(); const cast = r.bot.fish(); r.bag.set('cod', 1); r.bite(); await cast;
    const checked = expect(confirmFishingLoot(r.bot, ctx)).rejects.toMatchObject({ code: 'fishing-loot-unconfirmed' });
    await vi.advanceTimersByTimeAsync(FISH_LOOT_WAIT_MS); await checked;
  });

  it('does not count another collector even if the player gains the same item independently', async () => {
    vi.useFakeTimers(); const r = rig(); const cast = r.bot.fish();
    r.onReel(() => { const item = r.drop(); r.collect(item, { id: 2 }); r.bag.set('cod', 1); });
    r.bite(); await cast;
    const checked = expect(confirmFishingLoot(r.bot, ctx)).rejects.toMatchObject({ scene: expect.arrayContaining([expect.stringContaining('实体#2拾取')]) });
    await vi.advanceTimersByTimeAsync(FISH_LOOT_WAIT_MS); await checked;
  });

  it('does not associate a pre-existing drop with this reel', async () => {
    vi.useFakeTimers(); const r = rig(); const cast = r.bot.fish(); const existing = r.drop();
    r.onReel(() => { r.collect(existing); r.bag.set('cod', 1); }); r.bite(); await cast;
    expect(lastFishingReel(r.bot)?.drops.size).toBe(0);
    const checked = expect(confirmFishingLoot(r.bot, ctx)).rejects.toMatchObject({ code: 'fishing-loot-unconfirmed' });
    await vi.advanceTimersByTimeAsync(FISH_LOOT_WAIT_MS); await checked;
  });

  it('requires inventory gain to remain stable, even after an observed pickup', async () => {
    vi.useFakeTimers(); const r = rig(); const cast = r.bot.fish();
    r.onReel(() => { const item = r.drop(); r.collect(item); r.bag.set('cod', 1); setTimeout(() => r.bag.delete('cod'), 200); });
    r.bite(); await cast;
    const checked = expect(confirmFishingLoot(r.bot, ctx)).rejects.toMatchObject({ code: 'fishing-loot-unconfirmed' });
    await vi.advanceTimersByTimeAsync(FISH_LOOT_WAIT_MS); await checked;
  });

  it('accepts late item metadata without guessing unknown drops or requiring a fixed 1.5 second delay', async () => {
    vi.useFakeTimers(); const r = rig(); const cast = r.bot.fish();
    r.onReel(() => { const item = r.drop(20, null); setTimeout(() => {
      item.stack = { name: 'salmon', count: 1 }; r.bot.emit('entityUpdate', item); r.collect(item); r.bag.set('salmon', 1);
    }, 2_000); });
    r.bite(); await cast; const task = confirmFishingLoot(r.bot, ctx);
    await vi.advanceTimersByTimeAsync(2_400); expect(await task).toContain('生鲑鱼×1');
  });

  it('reports a stranded drop, hook position and high bank instead of an unknown generic failure', async () => {
    vi.useFakeTimers(); const r = rig(); r.bot.entity.position.y = 69;
    const cast = r.bot.fish(); r.onReel(() => r.drop()); r.bite(); await cast;
    const task = confirmFishingLoot(r.bot, ctx).catch((e: any) => e);
    await vi.advanceTimersByTimeAsync(FISH_LOOT_WAIT_MS); const error = await task;
    expect(error.code).toBe('fishing-loot-unconfirmed');
    expect(error.scene.join('\n')).toContain('本人脚下比收线点高5.2格');
    expect(error.scene.join('\n')).toContain('新掉落物#20'); expect(error.scene.join('\n')).toContain('仍可见');
  });

  it('cancels during loot observation without activating the rod again', async () => {
    vi.useFakeTimers(); const r = rig(); const cast = r.bot.fish(); r.bite(); await cast; let aborted = false;
    const checked = expect(confirmFishingLoot(r.bot, { aborted: () => aborted } as any)).rejects.toThrow();
    aborted = true; await vi.advanceTimersByTimeAsync(100); await checked; expect(r.uses()).toBe(2);
  });

  it('ends an unacknowledged manual reel within a bounded time and never recasts', async () => {
    vi.useFakeTimers(); const r = rig(false);
    const checked = expect(skillFish(r.bot, { skill: 'fish', at: [3, 63, 0] }, ctx)).rejects.toMatchObject({ code: 'fishing-reel-unconfirmed' });
    await vi.advanceTimersByTimeAsync(47_000); await checked;
    expect(r.uses()).toBe(2); expect(ownedFishingBobber(r.bot)).toBeNull();
  });

  it('does not use a different held item when a bite arrives after a hand change', async () => {
    const r = rig(); const checked = expect(r.bot.fish()).rejects.toThrow('hand changed');
    r.bot.heldItem = { name: 'cooked_beef' }; r.bite(); await checked; expect(r.uses()).toBe(1);
  });

  it('does not cast before a rotation tick and leaves no listener behind when physics stops', async () => {
    vi.useFakeTimers(); const r = rig(); clearInterval(r.clock);
    const checked = expect(skillFish(r.bot, { skill: 'fish', at: [3, 63, 0] }, ctx)).rejects.toThrow('尚未抛竿');
    await vi.advanceTimersByTimeAsync(1_100); await checked;
    expect(r.uses()).toBe(0); expect(r.bot.listenerCount('physicsTick')).toBe(0);
  });

  function shorePath(r: ReturnType<typeof rig>, item: any, mode: 'pickup' | 'water' | 'stuck' = 'pickup') {
    r.bot.blockAt = (p: Vec3) => {
      const q = p.floored(); const name = q.y > 63 ? 'air' : q.x === 3 && q.z === 0 ? 'water' : 'stone';
      return { name, position: q, boundingBox: name === 'stone' ? 'block' : 'empty' };
    };
    const moves = { canDig: true, scafoldingBlocks: [2] };
    let reject: ((e: Error) => void) | undefined;
    const pf: any = { movements: moves, goal: null,
      getPathTo: vi.fn((_moves, goal) => ({ status: 'success', path: [
        { x: mode === 'water' ? 3 : 1, y: 64, z: 0, toBreak: [], toPlace: [] },
        { x: goal.x, y: goal.y, z: goal.z, toBreak: [], toPlace: [] },
      ] })),
      goto: vi.fn(async goal => {
        expect(moves.canDig).toBe(false); expect(moves.scafoldingBlocks).toEqual([]);
        pf.goal = goal;
        if (mode === 'stuck') return new Promise<void>((_resolve, rej) => { reject = rej; });
        r.bot.entity.position = new Vec3(goal.x + .5, goal.y, goal.z + .5);
        r.collect(item); r.bag.set('cod', 1); pf.goal = null;
      }),
      setGoal: vi.fn(goal => { pf.goal = goal; reject?.(new Error('Stopped')); }),
    };
    r.bot.pathfinder = pf; return { pf, moves };
  }

  it('collects a stranded nearby catch through the real bounded travel wrapper without digging or recasting', async () => {
    vi.useFakeTimers(); const r = rig(); const cast = r.bot.fish(); let item: any;
    r.onReel(() => { item = r.drop(); }); r.bite(); await cast; const path = shorePath(r, item);
    const task = confirmFishingLoot(r.bot, ctx); await vi.advanceTimersByTimeAsync(2_000);
    expect(await task).toContain('生鳕鱼×1'); expect(path.pf.goto).toHaveBeenCalledTimes(1);
    expect(path.moves.canDig).toBe(true); expect(path.moves.scafoldingBlocks).toEqual([2]); expect(r.uses()).toBe(2);
  });

  it('does not follow a supposedly complete recovery path through water', async () => {
    vi.useFakeTimers(); const r = rig(); const cast = r.bot.fish(); let item: any;
    r.onReel(() => { item = r.drop(); }); r.bite(); await cast; const path = shorePath(r, item, 'water');
    const checked = expect(confirmFishingLoot(r.bot, ctx)).rejects.toMatchObject({ code: 'fishing-loot-unconfirmed' });
    await vi.advanceTimersByTimeAsync(FISH_LOOT_WAIT_MS); await checked; expect(path.pf.goto).not.toHaveBeenCalled();
    expect(path.moves.canDig).toBe(true);
  });

  it('stops its exact stalled recovery goal within budget and restores movement settings', async () => {
    vi.useFakeTimers(); const r = rig(); const cast = r.bot.fish(); let item: any;
    r.onReel(() => { item = r.drop(); }); r.bite(); await cast; const path = shorePath(r, item, 'stuck');
    const checked = expect(confirmFishingLoot(r.bot, ctx)).rejects.toMatchObject({ code: 'fishing-loot-unconfirmed' });
    await vi.advanceTimersByTimeAsync(FISH_LOOT_WAIT_MS); await checked;
    expect(path.pf.setGoal).toHaveBeenCalledWith(null); expect(path.moves.canDig).toBe(true); expect(r.uses()).toBe(2);
  });

  it('cancels close recovery promptly when its parent action is cancelled', async () => {
    vi.useFakeTimers(); const r = rig(); const cast = r.bot.fish(); let item: any, aborted = false;
    r.onReel(() => { item = r.drop(); }); r.bite(); await cast; const path = shorePath(r, item, 'stuck');
    const checked = expect(confirmFishingLoot(r.bot, { aborted: () => aborted } as any)).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1_400); aborted = true; await vi.advanceTimersByTimeAsync(100); await checked;
    expect(path.pf.goal).toBeNull(); expect(path.moves.canDig).toBe(true);
  });

  it('does not cancel a reflex goal that replaces the short recovery route', async () => {
    vi.useFakeTimers(); const r = rig(); const cast = r.bot.fish(); let item: any;
    r.onReel(() => { item = r.drop(); }); r.bite(); await cast; const path = shorePath(r, item, 'stuck');
    const checked = expect(confirmFishingLoot(r.bot, ctx)).rejects.toMatchObject({ code: 'fishing-loot-unconfirmed' });
    await vi.advanceTimersByTimeAsync(1_400); const reflex = { name: 'reflex-goal' }; path.pf.setGoal(reflex);
    await vi.advanceTimersByTimeAsync(FISH_LOOT_WAIT_MS); await checked;
    expect(path.pf.goal).toBe(reflex); expect(path.pf.setGoal).not.toHaveBeenCalledWith(null);
    expect(path.moves.canDig).toBe(true);
  });
});

describe('nearby fishing decisions follow actual water contact',()=>{
  it('distinguishes an aimed cell from a covered landing and rotates the next automatic pick',async()=>{
    vi.useFakeTimers();
    const r=rig(), bot=r.bot;
    const detach=installWorldIdentity(bot);
    try {
      r.client.emit('login',{worldState:{name:'minecraft:overworld'}});
      bot.findBlocks=()=>[new Vec3(2,63,0),new Vec3(2,63,3)];
      const read=bot.blockAt;
      bot.blockAt=(p:Vec3)=>p.x===3 && p.z===0 && p.y===67
        ? {name:'stone',boundingBox:'block',position:p} : read(p);
      const snap:any={invSynced:true,inventory:[{name:'fishing_rod',count:1},{name:'filled_map',count:1}]};
      const item=()=>leisureItem(bot,snap,Date.now());
      expect(item()).toBe('fishing_rod');
      expect(findFishingSpot(bot,12)?.cell.z).toBe(0);
      const failed=expect(skillFish(bot,{skill:'fish',at:[2,63,0]},ctx)).rejects.toMatchObject({
        code:'fishing-no-bite',message:expect.stringMatching(/瞄准 \(2, 63, 0\).*实测浮标入水 \(3, 63, 0\).*看不到天/u),
      });
      await vi.advanceTimersByTimeAsync(62_000); await failed;
      expect(r.uses()).toBe(2);
      expect(findFishingSpot(bot,12)?.cell.z).toBe(3);
      expect(item()).toBe('filled_map');
      expect(leisureItem(bot,{...snap,invSynced:false},Date.now())).toBeUndefined();
      bot.entity.position.z+=25;
      expect(item()).toBe('fishing_rod');
      bot.entity.position.z-=25;
      expect(recentMissedCasts(bot,Date.now()+600_000)).toHaveLength(0);
      const old=readWorldIdentity(bot);
      r.client.emit('respawn',{worldState:{name:'minecraft:river'}});
      expect(item()).toBe('fishing_rod');
      const a={x:2,y:63,z:0},b={...a,x:3};
      noteCastResult(bot,old,a,b,'timeout',Date.now());
      expect(recentMissedCasts(bot,Date.now())).toHaveLength(0);
      const current=readWorldIdentity(bot);
      noteCastResult(bot,current,a,b,'timeout',Date.now());
      expect(item()).toBe('filled_map');
      noteCastResult(bot,current,a,b,'loot-unconfirmed',Date.now());
      expect(item()).toBe('filled_map');
      noteCastResult(bot,current,a,b,'landed-loot',Date.now());
      expect(item()).toBe('fishing_rod');
    } finally { detach(); }
  });

  it('does not invent a landing or blacklist a pond when the owned hook never entered view',async()=>{
    vi.useFakeTimers();
    const r=rig(), bot=r.bot;
    const detach=installWorldIdentity(bot);
    try {
      r.client.emit('login',{worldState:{name:'minecraft:overworld'}});
      const activate=bot.activateItem;
      bot.activateItem=()=>{activate();delete bot.entities[10];};
      const failed=expect(skillFish(bot,{skill:'fish',at:[3,63,0]},ctx)).rejects.toMatchObject({
        code:'fishing-no-bite',message:expect.stringContaining('浮标落点未核实'),
      });
      await vi.advanceTimersByTimeAsync(48_000); await failed;
      expect(recentMissedCasts(bot,Date.now())).toHaveLength(0);
    } finally { detach(); }
  });
});
