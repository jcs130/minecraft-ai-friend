import type { Bot } from 'mineflayer';
import { afterEach, expect, it } from 'vitest';
import { pauseAutomaticMeal, routineMeal } from '../core/auto-meal.ts';
import { edibleInBag, notFoodText, precheckStep, type PrecheckDeps } from '../core/precheck.ts';
import { ChestBook } from '../core/chests.ts';
import { methodHarness } from './method-harness.ts';

const close: Array<() => void> = [];
afterEach(() => { for (const fn of close.splice(0)) fn(); });

function rig(names: string[], off?: string) {
  const h = methodHarness('1.21.1');
  close.push(h.close);
  const bot = h.bot as unknown as Bot;
  bot.food = 15;
  const stack = (name: string) => ({ name, count: 1, type: bot.registry.itemsByName[name].id });
  const bag = names.map(stack);
  h.bot.inventory.items = () => bag as never;
  if (off) h.bot.inventory.slots[45] = stack(off);
  const check = (item: string) => precheckStep(bot, { skill: 'eat', item }, {} as PrecheckDeps);
  h.exec.pauseForEnvironment('inspect queue without using any item');
  return { ...h, bot, bag, check };
}

it.each(['milk_bucket', 'minecraft:milk_bucket'])('admits %s as a drink at full hunger without reporting a meal', item => {
  const r = rig(['milk_bucket']);
  r.bot.food = 20;
  expect(r.check(item)).toBeNull();
  const submitted = r.exec.submitDetailed([{ skill: 'eat', item }], 'append');
  expect(submitted.receipt).not.toContain('不是可进食物品');
  expect(submitted.accepted).toBe(true);
  expect(r.exec.status().waiting).toHaveLength(1);
  expect(edibleInBag(r.bot)).toBeNull();
});

it('distinguishes missing milk from missing rations or an inedible item', () => {
  expect(rig([]).check('milk_bucket')).toMatchObject({ rule: 'eat.noStock', text: expect.stringContaining('牛奶桶') });
});

it('separates actual alternatives from risky, special and unconfirmed stacks in both hands', () => {
  const r = rig(['pufferfish', 'cod', 'bread', 'bread', 'golden_apple'], 'cod');
  pauseAutomaticMeal(r.bot, 'cod');
  const receipt = notFoodText(r.bot, 'wheat');
  const [routine, others] = receipt.split('不建议作常规口粮：');
  expect(routine).toContain('面包(bread)×2');
  expect(routine).not.toMatch(/pufferfish|cod|golden_apple/);
  expect(others).toContain('河豚(pufferfish)×1（有风险）');
  expect(others).toContain('金苹果(golden_apple)×1（特殊补给）');
  expect(others).toContain('副手生鳕鱼(cod)×1（进食未确认');
  expect(r.check('pufferfish')).toMatchObject({ rule: 'eat.riskyWithSafe', text: expect.stringContaining('面包') });
});

it('does not claim an empty bag or suggest repeating unconfirmed food, and leaves explicit choices available', () => {
  const r = rig(['pufferfish', 'golden_apple'], 'cod');
  pauseAutomaticMeal(r.bot, 'cod');
  expect(r.check('bread')).toMatchObject({ rule: 'eat.noStock', text: expect.stringContaining('进食未确认') });
  expect(edibleInBag(r.bot)).not.toContain('能吃的有');
  expect(r.check('pufferfish')).toMatchObject({ rule: 'eat.risky', text: expect.stringContaining('中毒') });
  expect(r.check('cod')).toMatchObject({ level: 'soft', rule: 'eat.unconfirmed' });
  expect(r.exec.submitDetailed([{ skill: 'eat', item: 'cod' }], 'append').accepted).toBe(true);
  expect(routineMeal(r.bot)).toBeNull();
});

it('previews fresh evidence without clearing a previous pause or recommending an unconfirmed cooked option', () => {
  const r = rig(['cooked_cod', 'cod']);
  pauseAutomaticMeal(r.bot, 'cooked_cod');
  expect(r.check('cod')).toBeNull();
  r.bag[0].count++;
  expect(r.check('cod')?.rule).toBe('eat.cookedAvailable');
  expect(edibleInBag(r.bot)).not.toContain('进食未确认');
  r.bag[0].count--;
  expect(routineMeal(r.bot)).toBe('cod');
});

it('does not count named variants as proven routine meals, including in the offhand', () => {
  const r = rig(['cod', 'cod', 'bread'], 'cod');
  Object.assign(r.bag[1]!, {customName:'River catch'});
  Object.assign(r.bot.inventory.slots[45]!, {customName:'Another catch'});
  const [routine, special] = notFoodText(r.bot,'River catch').split('不建议作常规口粮：');
  expect(routine).toContain('对应 cod');
  expect(routine).toContain('生鳕鱼(cod)×1');
  expect(routine).not.toContain('生鳕鱼(cod)×2');
  expect(special).toContain('包里生鳕鱼(cod)×1（命名变体');
  expect(special).toContain('副手生鳕鱼(cod)×1（命名变体');
  // Presentation must not disable an explicitly selected item.
  expect(r.exec.submitDetailed([{ skill: 'eat', item: 'cod' }], 'append').accepted).toBe(true);
});

it.each(['wheat','minecraft:wheat','unknown_ingredient'])('does not suggest a second meal after rejecting %s at full hunger', item => {
  const r=rig(['wheat','carrot','beef','spider_eye','rotten_flesh']);
  r.bot.food=20;
  const note=r.check(item);
  expect(note?.rule).toBe('eat.notFood');
  expect(note?.text).toContain('饱食度已满 20/20');
  expect(note?.text).not.toMatch(/能吃的有|carrot|beef|spider_eye|rotten_flesh|take\+eat/);
  expect(edibleInBag(r.bot)).toContain('胡萝卜(carrot)');
  if(item!=='unknown_ingredient'){
    const refused=r.exec.submitDetailed([{skill:'eat',item}],'replace');
    expect(refused.accepted).toBe(false);
    expect(refused.receipt).toContain('不是可进食物品');
    expect(refused.receipt).toContain('饱食度已满 20/20');
    expect(refused.receipt).not.toMatch(/carrot|beef/);
  }
  r.bot.food=16;
  expect(r.check(item)?.text).toContain('胡萝卜(carrot)');
});

it('does not route invalid meals to recorded chest supplies when full',()=>{
  const r=rig([]);
  const book=new ChestBook(null);
  const {x,y,z}=r.bot.entity.position;
  book.remember('overworld',{x:Math.floor(x)+1,y:Math.floor(y),z:Math.floor(z)},[{name:'bread',count:2}],1,27,'chest',{owner:'self'});
  const deps={chests:book} as unknown as PrecheckDeps;
  const check=(item:string)=>precheckStep(r.bot,{skill:'eat',item},deps);
  r.bot.food=20;
  for(const name of ['wheat','bread']){
    expect(check(name)?.text).toContain('饱食度已满 20/20');
    expect(check(name)?.text).not.toMatch(/take\+eat|附近容器|能吃的有/);
  }
  expect(check('milk_bucket')?.text).not.toContain('饱食度已满');
  expect(check('golden_apple')?.text).not.toContain('饱食度已满');
  r.bot.food=15;
  expect(check('wheat')?.text).toContain('take+eat');
});

it('preserves ID corrections and creative mode semantics when explaining invalid food',()=>{
  const r=rig(['carrot']);
  r.bot.food=20;
  expect(notFoodText(r.bot,'胡萝卜')).toContain('对应 carrot');
  r.bot.game.gameMode='creative';
  expect(notFoodText(r.bot,'wheat')).toContain('胡萝卜(carrot)');
});
