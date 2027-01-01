import type { Bot } from 'mineflayer';
import { afterEach, expect, it, vi } from 'vitest';
import { CombatSession } from '../core/combat.ts';
import { registerMealExclusion, usableMealStacks, automaticMealStep, pauseAutomaticMeal, routineMeal } from '../core/auto-meal.ts';
import { mealReadiness, mealReserveStock, mealSnapshot, namedMealRetryMs, pausedMeals } from '../core/auto-meal.ts';
import { precheckStep, type PrecheckDeps } from '../core/precheck.ts';
import { renderFoodReserveReadout } from '../core/nutrition.ts';
import { consumeHeldFood, skillEat } from '../core/skills-craft.ts';
import { methodHarness } from './method-harness.ts';

const close: Array<() => void> = [];
afterEach(() => {
  for (const fn of close.splice(0)) fn();
  vi.useRealTimers();
});

function rig(food = 15) {
  vi.useFakeTimers();
  const h = methodHarness('1.21.1');
  close.push(h.close);
  const bot = h.bot as unknown as Bot;
  const world = h.world as unknown as { autoEatTick(b: Bot): void; nutritionTick(b: Bot): void };
  const stack = (name: string, count = 1) => ({ name, count, type: bot.registry.itemsByName[name].id });
  const cod = stack('cod', 2), unrelated = stack('stone');
  const bag = [cod, unrelated];
  const consume = vi.fn(async () => {});
  Object.assign(bot, { food, consume, equip: async (item: unknown) => { h.bot.heldItem = item as never; } });
  h.bot.inventory.items = () => bag.filter(s => s.count > 0) as never;
  const tick = () => world.autoEatTick(bot);
  return { ...h, bot, cod, unrelated, bag, stack, consume, tick, observe: () => world.nutritionTick(bot) };
}

it('does not replay unchanged cod across 348 checkpoints, inventory noise, stack splitting and travel', async () => {
  const r = rig();
  r.tick();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(r.consume).toHaveBeenCalledTimes(1);
  r.cod.count = 1;
  r.bag.push(r.stack('cod'));
  for (let i = 0; i < 348; i++) {
    vi.setSystemTime(Date.now() + 30_180);
    r.unrelated.count = 1 + i % 64;
    r.bot.entity.position.x++;
    r.tick();
    r.observe();
  }
  await vi.advanceTimersByTimeAsync(100);
  expect(r.consume).toHaveBeenCalledTimes(1);
  expect(r.exec.status()).toMatchObject({ running: null, waiting: [] });
  const needs = r.host.events.filter(e => e.meta?.nutritionNeed);
  expect(needs).toHaveLength(1);
  expect(needs[0].meta?.nutritionNeed).toMatchObject({ urgency: 'low', routineUnits: 2, pausedRoutineUnits: 2 });
  expect(routineMeal(rig().bot)).toBe('cod');
});

it.each(['quantity', 'hunger'])('resumes on fresh %s evidence and keeps original manual requests usable', async change => {
  const r = rig();
  r.tick();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(routineMeal(r.bot)).toBeNull();
  r.consume.mockImplementationOnce(async () => { r.cod.count--; r.bot.food += 2; });
  const manual = r.exec.submitDetailed([{ skill: 'eat', item: 'cod' }], 'append');
  expect(manual.accepted).toBe(true);
  await vi.advanceTimersByTimeAsync(500);
  expect(r.bot.food).toBe(17);
  r.cod.count = 2;
  r.bot.food = 15;
  expect(routineMeal(r.bot)).toBe('cod');
  vi.setSystemTime(Date.now() + 31_000);
  r.tick();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(routineMeal(r.bot)).toBeNull();
  if (change === 'quantity') r.cod.count++;
  else r.bot.food--;
  vi.setSystemTime(Date.now() + 31_000);
  r.tick();
  await vi.advanceTimersByTimeAsync(100);
  expect(r.consume).toHaveBeenCalledTimes(4);
});

it('changes food promptly in an emergency and shares native rejection evidence with combat', async () => {
  const r = rig(0);
  r.consume.mockRejectedValueOnce(new Error('native timeout'));
  r.tick();
  await vi.advanceTimersByTimeAsync(500);
  const combat = Object.create(CombatSession.prototype) as { combatFood(bot: Bot): { name: string } | null };
  expect(combat.combatFood(r.bot)).toBeNull();
  r.bag.push(r.stack('bread'));
  expect(combat.combatFood(r.bot)?.name).toBe('bread');
  await vi.advanceTimersByTimeAsync(4_500);
  r.tick();
  await vi.advanceTimersByTimeAsync(100);
  expect(r.consume).toHaveBeenCalledTimes(2);
  expect(r.bot.heldItem?.name).toBe('bread');
});

it('keeps the same unconfirmed cod behind fresh food after another meal and later hunger loss', async () => {
  const r = rig(16);
  r.cod.count = 1;
  Object.assign(r.cod, { customName: 'Eel' });
  // A named catch remains a possible probe when nothing else is available.
  expect(routineMeal(r.bot)).toBe('cod');
  r.tick();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(r.consume).toHaveBeenCalledTimes(1);
  r.bag.push(r.stack('cooked_beef', 2));
  expect(routineMeal(r.bot)).toBe('cooked_beef');
  r.bot.food = 20;
  r.observe();
  for (const hunger of [16, 15]) {
    r.bot.food = hunger;
    r.observe();
    expect(routineMeal(r.bot)).toBe('cooked_beef');
  }
  vi.setSystemTime(Date.now() + 31_000);
  r.tick();
  await vi.advanceTimersByTimeAsync(100);
  expect(r.bot.heldItem?.name).toBe('cooked_beef');
  expect(r.consume).toHaveBeenCalledTimes(2);
});

it('shares fallback priority with combat and preserves an emergency when no fresh safe meal remains', () => {
  const r = rig(16);
  const combat = Object.create(CombatSession.prototype) as { combatFood(bot: Bot): { name: string } | null };
  const steak = r.stack('cooked_beef');
  r.bag.push(steak, r.stack('pufferfish'), r.stack('rotten_flesh'));
  pauseAutomaticMeal(r.bot, steak.name);
  r.bot.food = 6;
  expect(combat.combatFood(r.bot)?.name).toBe('cod');
  expect(routineMeal(r.bot)).toBe('cod');
  r.cod.count = 0;
  expect(combat.combatFood(r.bot)?.name).toBe('cooked_beef');
  expect(routineMeal(r.bot)).toBe('cooked_beef');
  pauseAutomaticMeal(r.bot, steak.name);
  expect(routineMeal(r.bot)).toBe('rotten_flesh');
});

it('does not treat ordinary food as a substitute for low-health combat supplies', () => {
  const r = rig(16);
  const combat = Object.create(CombatSession.prototype) as { combatFood(bot: Bot): { name: string } | null };
  r.bot.health = 5;
  r.bag.push(r.stack('golden_apple'));
  pauseAutomaticMeal(r.bot, 'golden_apple');
  expect(combat.combatFood(r.bot)?.name).toBe('cod');
  r.bot.food = 20;
  expect(combat.combatFood(r.bot)?.name).toBe('golden_apple');
});

it('distinguishes a replacement variant from splitting or moving an unchanged stack into the offhand', () => {
  const r = rig(15);
  const custom = { components: [{ type: 'custom_name', data: 'Eel' }] };
  Object.assign(r.cod, custom);
  r.bag.push(r.stack('cooked_beef'));
  pauseAutomaticMeal(r.bot, 'cod');
  r.cod.count = 1;
  r.bot.inventory.slots[45] = { ...r.stack('cod'), ...custom } as never;
  r.bot.food = 16;
  expect(routineMeal(r.bot)).toBe('cooked_beef');
  r.bot.inventory.slots[45] = null;
  r.bag[0] = r.stack('cod', 2);
  expect(routineMeal(r.bot)).toBe('cod');
});

it('restores ordinary priority after a confirmed explicit meal even if the stock is replenished', async () => {
  const r = rig(16);
  r.bag.push(r.stack('cooked_beef'));
  pauseAutomaticMeal(r.bot, 'cod');
  r.bot.food = 15;
  expect(routineMeal(r.bot)).toBe('cooked_beef');
  r.consume.mockImplementationOnce(async () => { r.cod.count--; r.bot.food += 2; });
  expect(r.exec.submitDetailed([{ skill: 'eat', item: 'cod' }], 'append').accepted).toBe(true);
  await vi.advanceTimersByTimeAsync(500);
  expect(r.bot.food).toBe(17);
  r.cod.count++;
  r.bot.food = 15;
  expect(routineMeal(r.bot)).toBe('cod');
});

it('does not turn an uncorroborated lost item into permission to consume the remainder', async () => {
  const r = rig();
  r.consume.mockImplementationOnce(async () => { r.cod.count--; });
  r.tick();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(r.cod.count).toBe(1);
  expect(routineMeal(r.bot)).toBeNull();
  r.bag.push(r.stack('pufferfish'));
  expect(routineMeal(r.bot)).toBeNull();
});

it('waits for a stable post-window read before comparing later inventory evidence', async () => {
  const r = rig();
  Object.assign(r.bot, { heldItem: r.cod });
  r.consume.mockImplementationOnce(async () => {
    Object.assign(r.bot, { currentWindow: {} });
    r.cod.count = 0;
  });
  await expect(consumeHeldFood(r.bot, 'cod')).rejects.toMatchObject({ code: 'food-consumption-unconfirmed' });
  r.cod.count = 1;
  Object.assign(r.bot, { currentWindow: null });
  expect(routineMeal(r.bot)).toBeNull();
  r.cod.count++;
  expect(routineMeal(r.bot)).toBe('cod');
});

it('finds a meal behind another checkpoint and rechecks its eligibility before dispatch', async () => {
  const r = rig();
  const hold = r.exec.pauseForEnvironment('test');
  r.exec.submit([{ skill: 'chat', text: '/test' }], 'afterCheckpoint');
  let current = true;
  r.exec.submit([automaticMealStep('cod', () => current)], 'afterCheckpoint');
  expect(r.exec.hasPendingEat()).toBe(true);
  current = false;
  r.exec.resumeAfterEnvironment(hold);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(r.consume).not.toHaveBeenCalled();
  expect(r.exec.status().waiting).toHaveLength(0);
  expect(routineMeal(r.bot)).toBe('cod');
});

it('does not retry an unchanged named stack after passive hunger updates, yet new supply reopens immediately', async () => {
  const r = rig(7);
  Object.assign(r.cod, { customName:'Sample catch', count:1 });
  r.bag.push(Object.assign(r.stack('cod'),{customName:'Other catch'}));
  r.tick();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(r.consume).toHaveBeenCalledTimes(1);
  for(const hunger of [6,5,10,8,0]) {
    vi.setSystemTime(Date.now()+31_000);
    r.bot.food = hunger;
    r.observe();
    r.tick();
    expect(routineMeal(r.bot)).toBeNull();
    const combat = Object.create(CombatSession.prototype) as { combatFood(bot: Bot): { name: string } | null };
    expect(combat.combatFood(r.bot)).toBeNull();
  }
  await vi.advanceTimersByTimeAsync(3_000);
  expect(r.consume).toHaveBeenCalledTimes(1);
  const held = pausedMeals(r.bot,r.bag,{readOnly:true});
  const view = renderFoodReserveReadout(r.bag,r.bot.registry.foodsByName,true,n=>n,{},held);
  expect(view).toContain('已识别可直接进食 0');
  expect(view).toContain('未确认');
  r.bag.push(r.stack('cod'));
  expect(routineMeal(r.bot)).toBe('cod');
  r.tick();
  await vi.advanceTimersByTimeAsync(50);
  expect(r.bot.heldItem).toBe(r.bag.at(-1));
});

it('backs off only a repeated explicit no-debit of custom variants and never treats passive hunger gain as success', async () => {
  const r = rig(6);
  Object.assign(r.cod,{ customName:'Sample catch' });
  const check = () => precheckStep(r.bot,{skill:'eat',item:'cod'},{} as PrecheckDeps);
  for(let i=0;i<2;i++){
    r.consume.mockImplementationOnce(async () => { r.bot.food += 2; });
    const observed = expect(skillEat(r.bot,'cod')).rejects.toMatchObject({code:'food-consumption-unconfirmed'});
    await vi.advanceTimersByTimeAsync(3000);
    await observed;
    if(i===0) expect(check()?.level).toBe('soft');
  }
  expect(checkedMs()).toBeGreaterThan(0);
  function checkedMs(){return namedMealRetryMs(r.bot,'cod',r.bag);}
  expect(check()).toMatchObject({level:'hard',rule:'eat.namedUnconfirmed'});
  await expect(skillEat(r.bot,'minecraft:cod')).rejects.toMatchObject({code:'food-consumption-unconfirmed'});
  expect(r.consume).toHaveBeenCalledTimes(2);
  vi.setSystemTime(Date.now()+61_000);
  expect(checkedMs()).toBe(0);
  expect(check()?.level).toBe('soft');
  expect(routineMeal(r.bot)).toBeNull();
  r.cod.count++;
  expect(check()).toBeNull();
});

it('keeps uncertain meals distinct from usable candidates in an urgent, read-only hint', () => {
  const r = rig(0);
  r.bag.push(r.stack('rotten_flesh'), r.stack('golden_apple'));
  expect(mealReadiness(r.bot, false)).toBeUndefined();
  expect(mealReadiness(r.bot, true)).toEqual({food:0,candidates:2,paused:0});
  pauseAutomaticMeal(r.bot, 'cod');
  const stalled = {food:0,candidates:0,paused:2};
  expect(mealReadiness(r.bot, true)).toEqual(stalled);
  r.bag.push(r.stack('bread',3));
  expect(mealReadiness(r.bot, true)).toEqual({...stalled,candidates:3});
  r.bag.pop();
  r.cod.count = 1;
  expect(mealReadiness(r.bot, true)).toEqual({food:0,candidates:1,paused:0});
  r.cod.count = 2;
  expect(mealReadiness(r.bot, true)).toEqual(stalled);
  r.bot.food = 10;
  expect(mealReadiness(r.bot,true)).toBeUndefined();
  expect(r.consume).not.toHaveBeenCalled();
});

it('exposes a real routine item before starvation, without promoting a pause, custom name or a risky fallback', () => {
  const named = rig(17);
  Object.assign(named.cod, {customName:'Special catch'});
  expect(mealSnapshot(named.bot,true)?.item).toBeUndefined();
  const r = rig(17);
  expect(mealSnapshot(r.bot,false)).toBeUndefined();
  expect(mealSnapshot(r.bot,true)?.item).toBe('cod');
  expect(mealReadiness(r.bot,true)).toBeUndefined();
  pauseAutomaticMeal(r.bot,'cod');
  r.bag.push(r.stack('spider_eye'), r.stack('rotten_flesh'), r.stack('golden_apple'));
  expect(mealSnapshot(r.bot,true)?.item).toBeUndefined();
  r.bag.push(r.stack('bread'));
  expect(mealSnapshot(r.bot,true)?.item).toBe('bread');
  r.bot.food=20;
  expect(mealSnapshot(r.bot,true)).toBeUndefined();
  const empty = rig(0);
  empty.bag.splice(0, empty.bag.length, empty.stack('rotten_flesh'), empty.stack('golden_apple'));
  expect(mealSnapshot(empty.bot,true)?.item).toBeUndefined();
  expect(r.consume).not.toHaveBeenCalled();
});

it.each(['confirmed', 'no debit', 'no nutrition'] as const)('uses offhand food without swapping a protected hotbar item: %s', async mode => {
  const r = rig(12);
  const beef = r.stack('cooked_beef', 3);
  const equip = vi.fn(), deactivateItem = vi.fn();
  r.bot.inventory.slots[45] = beef as never;
  const activateItem = vi.fn((off: boolean) => {
    if (!off) throw Error('wrong hand');
    r.bot.usingHeldItem = true;
    setTimeout(() => {
      if (mode !== 'no debit') beef.count--;
      if (mode !== 'no nutrition') r.bot.food += 8;
    }, 1600);
  });
  Object.assign(r.bot, { heldItem: r.unrelated, activateItem, deactivateItem, equip,
    supportFeature: (feature: string) => feature === 'useItemWithOwnPacket' });
  const meal = skillEat(r.bot, beef.name);
  const result = mode === 'confirmed' ? expect(meal).resolves.toContain('12 → 20')
    : expect(meal).rejects.toMatchObject({ code: 'food-consumption-unconfirmed' });
  await vi.advanceTimersByTimeAsync(3050);
  await result;
  expect(activateItem).toHaveBeenCalledTimes(1);
  expect(activateItem).toHaveBeenCalledWith(true);
  expect(r.bot.heldItem).toBe(r.unrelated);
  expect(equip).not.toHaveBeenCalled();
  expect(r.consume).not.toHaveBeenCalled();
  if (mode !== 'confirmed') expect(pausedMeals(r.bot, [beef])).toContain(beef.name);
});

it('keeps a zero-effect component variant on hold across quantity changes, including in combat',async()=>{
  const r=rig(8);
  Object.assign(r.cod,{customName:'Prize catch'});
  const p=expect(skillEat(r.bot,'cod')).rejects.toMatchObject({code:'food-consumption-unconfirmed'});
  await vi.advanceTimersByTimeAsync(3500);
  await p;
  r.cod.count=4;
  vi.setSystemTime(Date.now()+900_000);
  r.bot.food=5;
  expect(routineMeal(r.bot)).toBeNull();
  const combat=Object.create(CombatSession.prototype) as {combatFood(bot:Bot):{name:string}|null};
  expect(combat.combatFood(r.bot)).toBeNull();
  expect(precheckStep(r.bot,{skill:'eat',item:'cod'},{} as PrecheckDeps)).toMatchObject({level:'hard'});
  await expect(skillEat(r.bot,'cod')).rejects.toThrow('未重试');
  expect(r.consume).toHaveBeenCalledTimes(1);
  const ordinary=r.stack('cod');
  r.bag.push(ordinary);
  expect(routineMeal(r.bot)).toBe('cod');
  expect(combat.combatFood(r.bot)).toBe(ordinary);
  r.consume.mockImplementationOnce(async()=>{ordinary.count--;r.bot.food+=2});
  const next=skillEat(r.bot,'cod');
  await vi.advanceTimersByTimeAsync(3500);
  expect(await next).toContain('5 → 7');
  expect(routineMeal(r.bot)).toBeNull();
  Object.assign(r.cod,{customName:'Other recipe'});
  expect(routineMeal(r.bot)).toBe('cod');
});

it('prefers ordinary rations and accepts a separately confirmed renamed recipe', async()=>{
  const r=rig(13);
  const stew=Object.assign(r.stack('cooked_beef',2),{customName:'Special meal'});
  r.bag.push(stew);
  expect(routineMeal(r.bot)).toBe('cod');
  const combat=Object.create(CombatSession.prototype) as {combatFood(bot:Bot):{name:string}|null};
  expect(combat.combatFood(r.bot)).toBe(r.cod);
  r.consume.mockImplementationOnce(async()=>{stew.count--;r.bot.food=20});
  const next=skillEat(r.bot,'cooked_beef');
  await vi.advanceTimersByTimeAsync(3500);
  expect(await next).toContain('13 → 20');
  r.bot.food=10;
  expect(routineMeal(r.bot)).toBe('cooked_beef');
});

it('reports a mixed supply by actual stack and never carries a rejection into another world', async () => {
  const r = rig(16);
  Object.assign(r.cod, { customName: 'Eel', count: 4 });
  const steak = r.stack('cooked_beef', 2);
  r.bag.push(steak);
  expect(routineMeal(r.bot)).toBe('cooked_beef');
  const failed = expect(skillEat(r.bot, 'cod')).rejects.toMatchObject({code:'food-consumption-unconfirmed'});
  await vi.advanceTimersByTimeAsync(5_000);
  await failed;
  r.bag.pop();
  r.bag.push(r.stack('cod', 2));
  const view = renderFoodReserveReadout(mealReserveStock(r.bot, r.bag), r.bot.registry.foodsByName, true);
  expect(view).toContain('常规 2 个');
  expect(view).toContain('未确认');
  r.bag.pop();
  expect(routineMeal(r.bot)).toBeNull();
  Object.assign(r.bot, { game: { dimension: 'the_nether' } });
  expect(routineMeal(r.bot)).toBe('cod');
});

it('ignores a zero-debit observation when the world changed before the receipt', async () => {
  const r = rig(9);
  Object.assign(r.cod, { customName: 'Eel' });
  r.consume.mockImplementationOnce(async () => { Object.assign(r.bot, { game: { dimension: 'another' } }); });
  const failed = expect(skillEat(r.bot, 'cod')).rejects.toThrow('切换世界');
  await vi.advanceTimersByTimeAsync(5_000);
  await failed;
  expect(routineMeal(r.bot)).toBe('cod');
});

it('isolates pack-declared collectibles from food on every path, including mixed stacks with the same id', async()=>{
  const {bot,cod,stack,bag,consume}=rig(4);
  registerMealExclusion(bot,x=>x===cod);
  expect(routineMeal(bot)).toBeNull();
  expect(mealSnapshot(bot,true)?.candidates).toBe(0);
  expect(mealReserveStock(bot,bag)[0]?.unconfirmedFood).toBe(true);
  expect(usableMealStacks(bot,[cod],true)).toEqual([]);
  await expect(skillEat(bot,'cod')).rejects.toThrow(/特殊变体.*本服不能.*只限这批/);
  expect(consume).not.toHaveBeenCalled();
  const other=stack('cod',3);
  bag.push(other);
  expect(usableMealStacks(bot,bag.filter(x=>x.name==='cod'))).toEqual([other]);
  expect(pausedMeals(bot,bag).has('cod')).toBe(false);
  expect(mealSnapshot(bot,true)?.candidates).toBe(3);
  expect(routineMeal(bot)).toBe('cod');
  const plain=rig(5);expect(routineMeal(plain.bot)).toBe('cod');
});
