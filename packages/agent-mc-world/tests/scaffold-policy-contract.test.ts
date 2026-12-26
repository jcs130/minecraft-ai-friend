import { createRequire } from 'node:module';
import { expect, it, vi } from 'vitest';
import type { Bot } from 'mineflayer';
import type { SkillContext } from '../core/skill-context.ts';
import { assessScaffoldMaterials } from '../core/scaffold-material.ts';
import { scaffoldNames, permittedStockFor } from '../core/placement.ts';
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
