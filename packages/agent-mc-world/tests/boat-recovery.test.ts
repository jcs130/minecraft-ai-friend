import { it, expect, vi, afterEach } from 'vitest';
import { Vec3 } from 'vec3';
import { boatRecoveryHold, recoverBoat, selectBoatRecoveryTool } from '../core/boat-recovery.ts';
import { isAnyBoatEntityName, isChestBoatEntityName, isPlainBoatEntityName, matchesRideTarget, rideHelp, rideStepOf } from '../core/skills-interact.ts';
import { parseSteps } from '../core/skills.ts';
import { methodHarness } from './method-harness.ts';
afterEach(()=>vi.useRealTimers());

function landingFixture() {
  vi.useFakeTimers();
  const h = methodHarness('1.21.11'); h.close();
  const bot = h.bot;
  bot.entity.onGround = false;
  bot.entity.position.y += .33;
  const boat = { id: 9, name: 'oak_boat', position: new Vec3(1.5, 64, .5), isValid: true, passengers: [] as unknown[] };
  const attack = vi.fn(() => { boat.isValid = false; });
  Object.assign(bot.world, { raycast: () => null });
  Object.assign(bot, { entities: { 9: boat }, attack, lookAt: async () => {},
    blockAt: (p: Vec3) => p.y === 63 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' } });
  const ctx = { aborted: () => false };
  return { bot, boat, attack, ctx, run: () => recoverBoat(bot as never, 9, ctx as never) };
}

it('settles an exact-goto landing before explicit recovery without setting onGround itself', async () => {
  const { bot, attack, run } = landingFixture();
  const pending = run();
  await vi.advanceTimersByTimeAsync(120);
  expect(attack).not.toHaveBeenCalled();
  expect(bot.entity.onGround).toBe(false);
  bot.entity.position.y = 64;
  bot.entity.onGround = true;
  await vi.advanceTimersByTimeAsync(1500);
  expect(await pending).toContain('已从当前实体列表消失');
  expect(attack).toHaveBeenCalledTimes(1);
});

it.each(['water', 'sky', 'unloaded'] as const)('does not wait above %s', async mode => {
  const { bot, attack, run } = landingFixture();
  if (mode === 'water') Object.assign(bot.entity, { isInWater: true });
  if (mode === 'sky') bot.entity.position.y += 3;
  if (mode === 'unloaded') Object.assign(bot, { blockAt: () => null });
  await expect(run()).rejects.toThrow(/着地/);
  expect(attack).not.toHaveBeenCalled();
});

it.each(['boat', 'player', 'world', 'passenger', 'mounted', 'abort'] as const)('stops on changed %s during landing', async mode => {
  const { bot, boat, attack, ctx, run } = landingFixture();
  const result = expect(run()).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(50);
  bot.entity.onGround = true;
  if (mode === 'boat') bot.entities = { 9: { ...boat } };
  if (mode === 'player') bot.entity = { ...bot.entity };
  if (mode === 'world') bot.game.dimension = 'the_nether';
  if (mode === 'passenger') boat.passengers.push({ id: 11 });
  if (mode === 'mounted') Object.assign(bot, { vehicle: boat });
  if (mode === 'abort') ctx.aborted = () => true;
  await vi.advanceTimersByTimeAsync(100);
  await result;
  expect(attack).not.toHaveBeenCalled();
});

it.each([true, false])('shares the 500ms settling allowance across entry and approach (lands=%s)', async lands => {
  const { bot, boat, attack, run } = landingFixture();
  boat.position.x = 5.5;
  const walk = vi.fn(async () => {
    bot.entity.position = new Vec3(3.5, 64.2, .5);
    bot.entity.onGround = false;
    if (lands) setTimeout(() => { bot.entity.position.y = 64; bot.entity.onGround = true; }, 100);
  });
  Object.assign(bot.pathfinder, { movements: { canDig: true, scafoldingBlocks: [], exclusionAreasStep: [] }, goto: walk });
  const done = vi.fn();
  const result = run().then(text => done(text), error => done(error.message));
  await vi.advanceTimersByTimeAsync(349);
  bot.entity.position.y = 64;
  bot.entity.onGround = true;
  await vi.advanceTimersByTimeAsync(150);
  expect(walk).toHaveBeenCalledTimes(1);
  expect(done).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(lands ? 1500 : 1);
  await result;
  expect(done.mock.calls[0][0]).toMatch(lands ? /已从当前实体列表消失/ : /尚未确认着地/);
  expect(attack).toHaveBeenCalledTimes(lands ? 1 : 0);
});
it.each(['occupied','unknown','far','chest','mounted','airborne'])('does not strike an unsafe recovery target: %s',async mode=>{
 const h=methodHarness('1.21.1');h.close();
 const boat={id:9,name:mode==='chest'?'chest_boat':'boat',position:new Vec3(mode==='far'?9:1.5,64,.5),isValid:true,height:.6,width:1.4,
   passengers:mode==='unknown'?undefined:mode==='occupied'?[h.bot.entity]:[]};
 const attack=vi.fn();Object.assign(h.bot,{entities:{9:boat},attack,lookAt:vi.fn(async()=>{})});
 if(mode==='mounted')Object.assign(h.bot,{vehicle:boat});if(mode==='airborne')h.bot.entity.onGround=false;
 await expect(recoverBoat(h.bot as never,9,{aborted:()=>false} as never)).rejects.toThrow();expect(attack).not.toHaveBeenCalled();
});
it('does not confuse a disappeared boat with an inventory pickup, or repeat after disappearance',async()=>{
 vi.useFakeTimers();const h=methodHarness('1.21.1');h.close();Object.assign(h.bot.world,{raycast:()=>null});
 const boat={id:9,name:'boat',position:new Vec3(1.5,64,.5),isValid:true,height:.6,width:1.4,passengers:[]};
 const attack=vi.fn(()=>{boat.isValid=false;});Object.assign(h.bot,{entities:{9:boat},attack,lookAt:vi.fn(async()=>{})});
 const result=recoverBoat(h.bot as never,9,{aborted:()=>false} as never);await vi.advanceTimersByTimeAsync(1000);
 expect(await result).toContain('尚未确认收进背包');expect(attack).toHaveBeenCalledTimes(1);
});
it('rechecks passengers after turning toward the boat',async()=>{
 const h=methodHarness('1.21.1');h.close();Object.assign(h.bot.world,{raycast:()=>null});const passengers:any[]=[];
 const boat={id:9,name:'boat',position:new Vec3(1.5,64,.5),isValid:true,height:.6,width:1.4,passengers};
 const attack=vi.fn();Object.assign(h.bot,{entities:{9:boat},attack,lookAt:async()=>{passengers.push(h.bot.entity);}});
 await expect(recoverBoat(h.bot as never,9,{aborted:()=>false} as never)).rejects.toThrow('已有乘客');expect(attack).not.toHaveBeenCalled();
});
it('supports wood-variant boat and raft names and recovery', async () => {
 expect(isPlainBoatEntityName('spruce_boat')).toBe(true);
 expect(isPlainBoatEntityName('bamboo_raft')).toBe(true);
 expect(isPlainBoatEntityName('spruce_chest_boat')).toBe(false);
 expect(isChestBoatEntityName('spruce_chest_boat')).toBe(true);
 expect(isAnyBoatEntityName('cherry_chest_boat')).toBe(true);
 expect(rideStepOf('spruce_boat')).toBe(0.3);
 expect(rideStepOf('bamboo_chest_raft')).toBe(0.3);
 expect(rideHelp('spruce_boat')).toContain('"skill":"ride","to"');
 expect(matchesRideTarget('spruce_boat', 'boat')).toBe(true);
 expect(matchesRideTarget('spruce_boat', 'spruce_boat')).toBe(true);
 expect(matchesRideTarget('spruce_chest_boat', 'boat')).toBe(false);
 expect(matchesRideTarget('spruce_chest_boat', 'chest_boat')).toBe(true);

 vi.useFakeTimers();
 const h = methodHarness('1.21.1'); h.close(); Object.assign(h.bot.world, { raycast: () => null });
 const boat = { id: 12, name: 'spruce_boat', position: new Vec3(1.5, 64, .5), isValid: true, height: .6, width: 1.4, passengers: [] };
 const attack = vi.fn(() => { boat.isValid = false; });
 Object.assign(h.bot, { entities: { 12: boat }, attack, lookAt: vi.fn(async () => {}) });
 const rec = recoverBoat(h.bot as never, 12, { aborted: () => false } as never);
 await vi.advanceTimersByTimeAsync(1000);
 expect(await rec).toContain('尚未确认收进背包');
 expect(attack).toHaveBeenCalledTimes(1);

});
it('reports an ungrounded recovery without inventing a passenger, and rechecks after look',async()=>{
 const h=methodHarness('1.21.1');h.close();Object.assign(h.bot.world,{raycast:()=>null});
 const boat={id:9,name:'boat',position:new Vec3(1.5,64,.5),isValid:true,height:.6,width:1.4,passengers:[]};
 const attack=vi.fn();Object.assign(h.bot,{entities:{9:boat},attack,lookAt:async()=>{h.bot.entity.onGround=false;}});
 let failure='';try{await recoverBoat(h.bot as never,9,{aborted:()=>false} as never);}catch(e){failure=String(e);}
 expect(failure).toContain('自己尚未确认着地');expect(failure).not.toContain('已有乘客');expect(attack).not.toHaveBeenCalled();
});
it.each(['before','during-look'])('explains visible drift beyond reach and stops %s',async when=>{
 const h=methodHarness('1.21.11');h.close();Object.assign(h.bot.world,{raycast:()=>null});
 const boat={id:9,name:'oak_boat',position:new Vec3(1.5,64,.5),isValid:true,height:.6,width:1.4,passengers:[]};
 const drift=()=>{boat.position=h.bot.entity.position.offset(4,0,0);};
 const attack=vi.fn(),lookAt=vi.fn(async()=>drift());
 Object.assign(h.bot,{entities:{9:boat},attack,lookAt});
 if(when==='before')drift();
 await expect(recoverBoat(h.bot as never,9,{aborted:()=>false} as never)).rejects.toThrow(/#9.*眼到船体.*脚到船心 4\.00\/4\.5.*继续原路线/);
 expect(lookAt).toHaveBeenCalledTimes(when==='before'?0:1);expect(attack).not.toHaveBeenCalled();
});

it('allows recovering a shoreline boat within AABB reach (e.g. center 3.4 blocks away) and does not disclose distant boats', async () => {
  vi.useFakeTimers();
  const h = methodHarness('1.21.1'); h.close(); Object.assign(h.bot.world, { raycast: () => null });
  const nearShoreBoat = { id: 15, name: 'oak_boat', position: new Vec3(3.9, 64, 0.5), isValid: true, height: 0.5625, width: 1.375, passengers: [] };
  const attack = vi.fn(() => { nearShoreBoat.isValid = false; });
  Object.assign(h.bot, { entities: { 15: nearShoreBoat }, attack, lookAt: vi.fn(async () => {}) });
  const ok = recoverBoat(h.bot as never, 15, { aborted: () => false } as never);
  await vi.advanceTimersByTimeAsync(1000);
  expect(await ok).toContain('已从当前实体列表消失');
  expect(attack).toHaveBeenCalledTimes(1);

  const farBoat = { id: 16, name: 'oak_boat', position: new Vec3(9.0, 64, 0.5), isValid: true, height: 0.5625, width: 1.375, passengers: [] };
  const farAttack = vi.fn();
  Object.assign(h.bot, { entities: { 16: farBoat }, attack: farAttack });
  await expect(recoverBoat(h.bot as never, 16, { aborted: () => false } as never)).rejects.toThrow('未确认近处可见原船');
  expect(farAttack).not.toHaveBeenCalled();
});

it('defaults ride.target to boat when recover:true and entityId are passed without target', () => {
  const res = parseSteps([{ skill: 'ride', entityId: 54817, recover: true }]);
  expect('steps' in res).toBe(true);
  if ('steps' in res) {
    expect(res.steps[0]).toEqual({ skill: 'ride', target: 'boat', entityId: 54817, recover: true });
  }
  const bad = parseSteps([{ skill: 'ride', target: 'horse', entityId: 54817, recover: true }]);
  expect('error' in bad).toBe(true);
});

it.each(['arrive', 'boarded', 'lost', 'cancel'] as const)('bounds the dry approach and restores movement settings: %s', async mode => {
  const h = methodHarness('1.21.1'); h.close();
  const boat = {id: 8, name: 'oak_boat', position: new Vec3(5.5,64,.5), isValid: true, passengers: [] as unknown[]};
  const movement = {canDig:true, scafoldingBlocks:[4], exclusionAreasStep:[] as Array<(block:{name:string})=>number>};
  let cancelled = false;
  const walk = vi.fn(async (goal:Vec3 & {goals?:Vec3[]}) => {
    expect(movement.canDig).toBe(false);
    expect(movement.scafoldingBlocks).toEqual([]);
    expect(movement.exclusionAreasStep[0]({name:'water'})).toBe(100);
    const spot = goal.goals?.[0] ?? goal;
    h.bot.entity.position = new Vec3(spot.x+.5,spot.y,spot.z+.5);
    if (mode === 'boarded') boat.passengers.push({id:42});
    if (mode === 'lost') boat.isValid = false;
    if (mode === 'cancel') cancelled = true;
  });
  const attack = vi.fn(()=>{boat.isValid=false;});
  Object.assign(h.bot.world,{raycast:()=>null});
  Object.assign(h.bot,{entities:{8:boat}, attack, lookAt:async()=>{},pathfinder:{movements:movement,goto:walk},
    blockAt:(p:Vec3)=>p.y===63?{name:'stone',boundingBox:'block'}:{name:'air',boundingBox:'empty'}});
  const result = recoverBoat(h.bot as never,8,{aborted:()=>cancelled} as never);
  if(mode==='arrive') expect(await result).toContain('尚未确认收进背包');
  else await expect(result).rejects.toThrow();
  expect(walk).toHaveBeenCalledTimes(1);
  expect(attack).toHaveBeenCalledTimes(mode==='arrive'?1:0);
  expect(movement).toEqual({canDig:true,scafoldingBlocks:[4],exclusionAreasStep:[]});
});

it('defers drifting original boat before admitting another body task and reopens only at a reachable dry bank', async () => {
  const h = methodHarness('1.21.11');
  try {
    const boat = { id: 26, name: 'oak_boat', position: new Vec3(4.7, 63.4, .5), isValid: true, passengers: [] };
    const attack = vi.fn(), walk = vi.fn(async () => { boat.position.x += 1; });
    Object.assign(h.bot.world, { raycast: () => null });
    Object.assign(h.bot, { entities: { 26: boat }, attack });
    Object.assign(h.bot.pathfinder, { goto: walk, movements: { canDig: true, scafoldingBlocks: [], exclusionAreasStep: [] } });
    const ctx = { aborted: () => false } as never;
    await expect(recoverBoat(h.bot as never, 26, ctx)).rejects.toThrow(/一次沿岸接近.*继续原路线/);
    await expect(recoverBoat(h.bot as never, 26, ctx)).rejects.toThrow('本次不再追船');
    expect(h.exec.submitDetailed([{ skill:'ride', target:'boat', entityId:26, recover:true }], 'now'))
      .toMatchObject({ accepted:false, rejection:{ kind:'repeat', rule:'boat.recovery-deferred' } });
    expect(attack).not.toHaveBeenCalled();
    expect(walk).toHaveBeenCalledTimes(1);
    h.bot.entity.position = new Vec3(4.5, 64, .5);
    expect(boatRecoveryHold(h.bot as never, 26)).toBeNull();
  } finally { h.close(); }
});

it('requires an actual shore after dismount even if the boat top reports onGround', async () => {
  const h = methodHarness('1.21.11');
  h.close(); h.set(0, 63, 0, 'water');
  const boat = { id: 26, name: 'oak_boat', position: new Vec3(.5, 63.4375, .5), isValid: true, passengers: [] };
  const attack = vi.fn();
  Object.assign(h.bot.world, { raycast: () => null });
  Object.assign(h.bot, { entities: { 26: boat }, attack });
  await expect(recoverBoat(h.bot as never, 26, { aborted: () => false } as never)).rejects.toThrow('船顶也不算');
  expect(attack).not.toHaveBeenCalled();
});

it.each(['shore', 'water', 'unrelated', 'world-changed'])('checks an inventory delta without chasing a drop: %s', async (scene) => {
  vi.useFakeTimers();
  const h = methodHarness('1.21.11');
  h.close();
  if (scene === 'water') h.set(2, 63, 0, 'water');
  const boat = { id: 26, name: 'oak_boat', position: new Vec3(1.7, 64, .5), isValid: true, passengers: [] };
  const drop = { id: 27, name: 'item', position: new Vec3(2.2, 64, .5), isValid: true,
    getDroppedItem: () => ({ name: scene === 'unrelated' ? 'spruce_boat' : 'oak_boat' }) };
  const walk = vi.fn(async () => {
    h.bot.entity.position = new Vec3(2.5, 64, .5);
    h.bot.inventory.items = () => [{ name: 'oak_boat', count: 1 }] as never;
  });
  const attack = vi.fn(() => {
    boat.isValid = false;
    Object.assign(h.bot.entities, { 27: drop });
    h.bot.emit('entitySpawn', drop);
    if (scene === 'world-changed') h.bot.game.dimension = 'the_nether';
  });
  Object.assign(h.bot.world, { raycast: () => null });
  Object.assign(h.bot, { entities: { 26: boat }, attack, lookAt: async () => {} });
  Object.assign(h.bot.pathfinder, { goto: walk, movements: { canDig: true, scafoldingBlocks: [], exclusionAreasStep: [] } });
  const result = recoverBoat(h.bot as never, 26, { aborted: () => false } as never);
  const inspected = result.catch(error => error as Error);
  await vi.advanceTimersByTimeAsync(1600);
  const receipt = await inspected;
  expect(String(receipt)).toContain(scene === 'shore' ? '已核实对应船物品入包'
    : scene === 'world-changed' ? '世界已变化' : '尚未确认收进背包');
  expect(attack).toHaveBeenCalledTimes(1);
  expect(walk).toHaveBeenCalledTimes(scene === 'shore' ? 1 : 0);
});

it('prefers highest-tier usable axe over swords and skips broken axes when selecting boat recovery tool', () => {
  const h = methodHarness('1.21.1'); h.close();
  const brokenDiamondAxe = {
    name: 'diamond_axe',
    count: 1,
    componentMap: new Map([['damage', { data: 1561 }]]),
  };
  const ironAxe = {
    name: 'iron_axe',
    count: 1,
    componentMap: new Map([['damage', { data: 50 }]]),
  };
  const diamondSword = {
    name: 'diamond_sword',
    count: 1,
    componentMap: new Map([['damage', { data: 10 }]]),
  };
  const woodenAxe = {
    name: 'wooden_axe',
    count: 1,
    componentMap: new Map([['damage', { data: 0 }]]),
  };
  h.bot.inventory.items = () => [diamondSword, woodenAxe, brokenDiamondAxe, ironAxe] as never;
  expect(selectBoatRecoveryTool(h.bot as never)?.name).toBe('iron_axe');

  h.bot.inventory.items = () => [diamondSword, brokenDiamondAxe] as never;
  expect(selectBoatRecoveryTool(h.bot as never)?.name).toBe('diamond_sword');

  h.bot.inventory.items = () => [{ name: 'oak_planks', count: 16 }] as never;
  expect(selectBoatRecoveryTool(h.bot as never)).toBeNull();
});

it('automatically equips an axe before striking an empty boat and reports the tool used', async () => {
  vi.useFakeTimers();
  const h = methodHarness('1.21.1'); h.close();
  Object.assign(h.bot.world, { raycast: () => null });
  const ironAxe = { name: 'iron_axe', count: 1, slot: 36, maxDurability: 250, durabilityUsed: 10 };
  const diamondSword = { name: 'diamond_sword', count: 1, slot: 37, maxDurability: 1561, durabilityUsed: 0 };
  const order: string[] = [];
  const boat = { id: 21, name: 'oak_boat', position: new Vec3(1.5, 64, 0.5), isValid: true, height: 0.5625, width: 1.375, passengers: [] };
  const equip = vi.fn(async (item: { name: string }, dest: string) => {
    order.push(`equip:${item.name}:${dest}`);
    (h.bot as unknown as { heldItem: unknown }).heldItem = item;
  });
  const attack = vi.fn(() => {
    order.push(`attack:${(h.bot.heldItem as { name?: string } | null)?.name ?? 'hand'}`);
    boat.isValid = false;
  });
  h.bot.inventory.items = () => [diamondSword, ironAxe] as never;
  Object.assign(h.bot, {
    entities: { 21: boat },
    heldItem: null,
    equip,
    attack,
    lookAt: vi.fn(async () => {}),
  });
  const resPromise = recoverBoat(h.bot as never, 21, { aborted: () => false } as never);
  await vi.advanceTimersByTimeAsync(1250);
  const receipt = await resPromise;
  expect(equip).toHaveBeenCalledWith(ironAxe, 'hand');
  expect(order).toEqual(['equip:iron_axe:hand', 'attack:iron_axe']);
  expect(receipt).toContain('铁斧');
});
