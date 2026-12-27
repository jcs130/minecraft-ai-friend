import { createRequire } from 'node:module';
import { expect, it, vi } from 'vitest';
import type { Bot } from 'mineflayer';
import type { SkillContext } from '../core/skill-context.ts';
import { assessScaffoldMaterials } from '../core/scaffold-material.ts';
import { Vec3 } from 'vec3';
import { skillTunnel } from '../core/skills-dig.ts';
import { scaffoldNames, permittedStockFor, towerStockGap } from '../core/placement.ts';
import { defaultPolicy, FALLBACK_DEFAULTS, renderPolicy, renderPolicyEnv } from '../core/policy.ts';

const require = createRequire(import.meta.url);
const registry = createRequire(require.resolve('mineflayer'))('prismarine-registry')('1.21.1') as Bot['registry'];
function rig(scaffold: string[]) {
  const settings = { ...defaultPolicy(), scaffold };
  const ctx = { policy: { get: () => settings, defaults: () => FALLBACK_DEFAULTS } } as unknown as SkillContext;
  const bot = { registry, inventory: { items: () => [{ name: 'dirt', count: 12 }] } } as unknown as Bot;
  return { settings, ctx, bot };
}
it('reports unsupported configured scaffold distinctly from disabled placement, with actual inventory candidates', () => {
  const { settings, ctx, bot } = rig(['scaffolding']);
  expect(scaffoldNames(ctx, bot)).toBeNull();
  for (const text of [renderPolicy(settings, FALLBACK_DEFAULTS, false, [], registry), renderPolicyEnv(settings, false, [], registry)]) {
    expect(text).toContain('已配置但无可执行材料');
    expect(text).toContain('scaffolding');
    expect(text).not.toContain('仍走');
  }
  const result = permittedStockFor(bot, scaffoldNames(ctx, bot), '垫脚', ctx);
  expect(result.why).toContain('不是地形不可达或设置关闭');
  expect(result.why).toContain('dirt');
  expect(bot.inventory.items()[0].count).toBe(12);
  expect(settings.scaffold).toEqual(['scaffolding']);
});
it('keeps explicit disable and unverified offline configuration separate', () => {
  const { settings, ctx, bot } = rig([]);
  expect(permittedStockFor(bot, scaffoldNames(ctx, bot), '垫脚', ctx).why).toContain('设置里关了');
  expect(renderPolicyEnv(settings)).toContain('不垫脚');
  expect(renderPolicyEnv(rig(['scaffolding']).settings)).toContain('尚未核验');
});
it('offers actual stable carried alternatives without changing policy or reserving a block', () => {
  const { ctx, bot, settings } = rig(['netherrack', 'cobblestone']);
  const permit = vi.fn();
  const stock = permittedStockFor(bot, scaffoldNames(ctx, bot), '垫脚', { ...ctx, permitResourcePlacement: permit });
  expect(stock).toHaveProperty('why', expect.stringContaining('随身另有可垫候选 dirt'));
  expect(stock).toHaveProperty('why', expect.stringContaining('区域放置权限未由此核实'));
  expect(permit).not.toHaveBeenCalled();
  expect(settings.scaffold).toEqual(['netherrack', 'cobblestone']);
});
it('keeps portable facilities out of the carried scaffold suggestions and shows a legal policy shape', () => {
  const { ctx, bot, settings } = rig(['netherrack']);
  const stock = ['crafting_table','barrel','furnace','smithing_table','cobbled_deepslate'].map(name=>({name,count:1}));
  vi.spyOn(bot.inventory,'items').mockReturnValue(stock as never);
  const answer = permittedStockFor(bot, scaffoldNames(ctx, bot), '垫脚', ctx);
  expect(answer.why).toContain('随身另有可垫候选 cobbled_deepslate');
  expect(answer.why).toContain('{"scaffold":["cobbled_deepslate"]}');
  expect(answer.why).not.toMatch(/crafting_table|barrel|furnace|smithing_table/);
  expect(settings.scaffold).toEqual(['netherrack']);
  expect(stock.every(item => item.count === 1)).toBe(true);
});
it('does not spend a station from old scaffold policies after the expendable stack runs out', () => {
  const configured = ['cobbled_deepslate', 'minecraft:crafting_table'];
  const { ctx, bot, settings } = rig(configured);
  vi.spyOn(bot.inventory, 'items').mockReturnValue([{name:'crafting_table', count:1}] as never);
  const names = scaffoldNames(ctx, bot);
  expect(names).toEqual(['cobbled_deepslate']);
  const stock = permittedStockFor(bot, names, '垫脚', ctx);
  expect(stock.why).toContain('名单里的方块包里都没有');
  expect(stock.why).not.toContain('crafting_table');
  expect(settings.scaffold).toEqual(configured);
  expect(assessScaffoldMaterials(
    ['crafting_table', 'crafter', 'white_shulker_box', 'respawn_anchor', 'chest', 'barrel', 'furnace', 'stone'], registry,
  ).accepted).toEqual(['stone']);
});
it('keeps an unsynced inventory and a resource denial distinct from missing stock', () => {
  const { ctx, bot } = rig(['dirt']);
  const permit = vi.fn(() => ({ok:false as const, reason:'已为在建蓝图保留'}));
  const items = vi.spyOn(bot.inventory,'items');
  const selection = (synced:boolean) => permittedStockFor(bot,['dirt'],'垫脚',{
    ...ctx, inventorySynced:() => synced, permitResourcePlacement:permit,
  });
  expect(selection(false)).toHaveProperty('why', expect.stringContaining('数量未知'));
  expect(items).not.toHaveBeenCalled();
  expect(permit).not.toHaveBeenCalled();
  expect(selection(true)).toEqual({why:'已为在建蓝图保留'});
});
it('shares normalized material assessment without adding unauthorized fallback', () => {
  expect(assessScaffoldMaterials(['minecraft:dirt', 'dirt', 'sand', 'scaffolding', 'missing'], registry).accepted).toEqual(['dirt']);
  expect(assessScaffoldMaterials(['missing'], registry).accepted).toEqual([]);
  const { ctx, bot } = rig(['minecraft:dirt', 'scaffolding']);
  expect(scaffoldNames(ctx, bot)).toEqual(['dirt']);
});
it('links the take guide only when carried scaffold materials are actually missing', () => {
  const { bot, ctx } = rig(['cobblestone']);
  vi.spyOn(bot.inventory, 'items').mockReturnValue([]);
  expect(permittedStockFor(bot, ['cobblestone'], '垫脚', ctx).why).toContain('mc_help {skill:"take"}');
  expect(permittedStockFor(bot, ['cobblestone'], '垫脚', { ...ctx, inventorySynced: () => false }).why)
    .not.toContain('mc_help');
});

function ascent(version: string, allowed: string[], items: Array<[string, number]>) {
  const r = createRequire(require.resolve('mineflayer'))('prismarine-registry')(version);
  const { bot, ctx, settings } = rig(allowed);
  const stock = items.map(([name,count])=>({name,count,type:r.itemsByName[name].id}));
  const at = vi.fn((p: Vec3) => {
    const name = p.y < 64 || p.y === 75 ? 'stone' : 'air';
    return {...r.blocksByName[name], type:r.blocksByName[name].id, position:p, getProperties:()=>({})};
  });
  const effect = vi.fn(()=>{throw new Error('unexpected side effect');});
  Object.assign(bot,{registry:r,entity:{position:new Vec3(.5,64,.5),onGround:true,height:1.8},
    game:{dimension:'overworld', gameMode:'survival'}, health:20, food:20, entities:{}, players:{},
    inventory:{items:()=>stock,slots:Array(46).fill(null)},blockAt:at,equip:effect,dig:effect,placeBlock:effect,setControlState:effect});
  Object.assign(ctx,{aborted:()=>false,escape:{active:false},permitResourcePlacement:effect});
  return {bot,ctx,settings,stock,at,effect};
}

it.each(['1.21.1','1.21.11'])('a short stack must not replace the entire list or strand a tower climb (%s)', async version=>{
  const r=ascent(version,['dirt','cobblestone','oak_planks'],[['white_wool',3]]);
  const call={skill:'tunnel' as const,at:[0,78,0] as [number,number,number]};
  const pre=await skillTunnel(r.bot,{...call,dryRun:true},r.ctx);
  expect(pre).toContain('还需垫 14 格');
  expect(pre).toContain('white_wool×3');
  expect(pre).toContain('仍差 11');
  expect(pre).not.toContain('示例 mc_policy');
  await expect(skillTunnel(r.bot,call,r.ctx)).rejects.toMatchObject({code:'resource-unavailable',
    message:expect.stringContaining('仍差 11')});
  expect(r.settings.scaffold).toEqual(['dirt','cobblestone','oak_planks']);
  r.settings.scaffold=['white_wool'];
  await expect(skillTunnel(r.bot,call,r.ctx)).rejects.toMatchObject({code:'resource-unavailable',
    message:expect.stringContaining('名单内随身 3，至少差 11')});
  expect(r.effect).not.toHaveBeenCalled();
  expect(r.stock[0].count).toBe(3);
});

it('counts mixed types across stacks once, permits a shorter explicit climb, and rechecks stock',()=>{
  const r=ascent('1.21.11',['dirt','minecraft:dirt','cobblestone'],[['dirt',1],['dirt',2],['cobblestone',2]]);
  const from={x:0,y:64,z:0};
  expect(towerStockGap(r.bot,r.ctx,from,7)).toContain('名单内随身 5，至少差 2');
  expect(towerStockGap(r.bot,r.ctx,from,5)).toBeUndefined();
  r.stock[0].count=3;
  expect(towerStockGap(r.bot,r.ctx,from,7)).toBeUndefined();
  expect(r.effect).not.toHaveBeenCalled();
});

it('does not invent supplies, suppress salvage, or override emergency and unknown states',()=>{
  const r=ascent('1.21.1',['dirt'],[['dirt',3],['sand',25],['chest',14]]);
  const from={x:0,y:64,z:0};
  const gap=(patch={})=>towerStockGap(r.bot,{...r.ctx,...patch},from,14);
  expect(gap()).toContain('至少差 11');
  expect(gap()).not.toMatch(/sand|chest|示例 mc_policy/);
  expect(gap({inventorySynced:()=>false})).toBeUndefined();
  expect(gap({escape:{active:true}})).toBeUndefined();
  Object.assign(r.bot.entity,{isInWater:true});
  expect(gap()).toBeUndefined();
  Object.assign(r.bot.entity,{isInWater:false});
  r.bot.health=6;
  expect(gap()).toBeUndefined();
  r.bot.health=20;
  expect(gap({previewResourcePlacement:()=>({ok:false})})).toBeUndefined();
  Object.assign(r.bot.game,{gameMode:'creative'});
  expect(gap()).toBeUndefined();
  Object.assign(r.bot.game,{gameMode:'survival'});
  Object.assign(r.bot.entity,{onGround:false});
  expect(gap()).toBeUndefined();
  Object.assign(r.bot.entity,{onGround:true});
  const original=r.bot.blockAt.bind(r.bot);
  r.bot.blockAt=p=>p.y===69?null:original(p);
  expect(gap()).toBeUndefined();
  r.bot.blockAt=p=>p.y===69?original(new Vec3(0,75,0)):original(p);
  expect(gap()).toBeUndefined();
  expect(r.effect).not.toHaveBeenCalled();
});

it('a different material is evidence for a decision, not permission to use it',()=>{
  const r=ascent('1.21.1',['dirt'],[['cobblestone',16],['white_wool',1]]);
  const gap=(patch={})=>towerStockGap(r.bot,{...r.ctx,...patch},{x:0,y:64,z:0},14);
  expect(gap()).toContain('cobblestone×16');
  expect(gap()).not.toContain('仍差');
  expect(gap({previewResourcePlacement:()=>({ok:false})})).not.toMatch(/cobblestone|white_wool/);
  Object.assign(r.stock[0],{componentMap:new Map([['custom_name','example']])});
  expect(gap()).not.toContain('cobblestone');
  expect(r.effect).not.toHaveBeenCalled();
  expect(r.settings.scaffold).toEqual(['dirt']);
});
