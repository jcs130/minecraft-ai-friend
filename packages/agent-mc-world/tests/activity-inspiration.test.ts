import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { drawActivityInspiration } from '../core/activity-gacha.ts';
import { compactOptionsForText, OPTIONS_TOOL } from '../core/options.ts';
import { describeIdleWork } from '../src/client/idle-work.ts';
import { MinecraftWorld } from '../core/world.ts';
import { MINECRAFT_CLIENT_DEFAULTS } from '../src/client/config.ts';
import { queryMinecraftKnowledge } from '../core/knowledge.ts';

const dirs: string[] = [];
const makeDir = () => { const dir = mkdtempSync(join(tmpdir(), 'mc-gacha-social-')); dirs.push(dir); return dir; };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('activity gacha (mc_options intent=inspire)', () => {
  it('draws 3 distinct-category cards dynamically from server guide, online social roster, and exploration/sandbox', () => {
    const res = drawActivityInspiration(
      {
        version: '1.21.11',
        serverGuideEntries: [
          { id: 'dungeons', title: '副本挑战 /cd', summary: '进入每日副本挑战领奖励', text: '输入 /cd 打开副本列表', reference: 'guide:dungeons' },
          { id: 'market', title: '玩家市场 /market', summary: '查询市场行情或上架余料', text: '使用 /market 浏览', reference: 'guide:market' },
        ],
        onlinePlayers: ['TestExplorer', 'TestBuilder'],
        frontier: { shallowDirections: ['东', '北'], maxDistance: 120, pacingLoop: null },
        activeBuildGoal: { slot: 1, text: '建造街角石屋', ageMinutes: 65, blueprint: 'castle-keep-v3' },
      },
      [],
      () => 0.1,
    );

    expect(res.schema).toBe('minecraft-activity-gacha/v1');
    expect(res.intent).toBe('inspire');
    expect(res.cards).toHaveLength(3);
    expect(new Set(res.cards.map(c => c.category)).size).toBe(3);
    expect(res.cards.map(c => c.category)).toEqual(['server_feature', 'social', 'explore_sandbox']);
    expect(res.cards[0].firstStep).not.toContain('mc_command');
    expect(res.cards[0].read).toEqual({ tool: 'mc_knowledge', args: { source: 'server', id: 'dungeons' } });
    expect(res.cards[1].title).toContain('TestExplorer');
    expect(res.moodHint).toContain('65 分钟');
    expect(res.moodHint).toContain('"pause":1');
    expect(compactOptionsForText(res)).toEqual(res);
  });

  it('downweights recently drawn card IDs so consecutive draws stay fresh, and works offline without a server guide', () => {
    const first = drawActivityInspiration(
      { version: '1.21.11', onlinePlayers: [], frontier: null },
      [],
      () => 0.05,
    );
    expect(first.cards).toHaveLength(3);
    expect(first.cards.some(c => c.category === 'social')).toBe(true);
    expect(first.cards.some(c => c.category === 'explore_sandbox')).toBe(true);

    // Passing first draw IDs as recentIds with a mid roll avoids repeating the exact same cards.
    const second = drawActivityInspiration(
      { version: '1.21.11', onlinePlayers: [], frontier: null },
      first.cards.map(c => c.id),
      () => 0.5,
    );
    expect(second.cards).toHaveLength(3);
    expect(second.cards.map(c => c.id)).not.toEqual(first.cards.map(c => c.id));
  });

  it('includes all four eligible categories on successive draws and returns executable read arguments', async () => {
    const entry = { id: 'dungeons', title: 'Dungeon guide', summary: 'Learn the entry conditions', text: 'Visit the dungeon steward.', reference: 'guide:dungeons' };
    const guide = { profile: 'fixture', title: 'Fixture guide', revision: '1', entries: [entry] };
    const input = { version: '1.21.11', serverGuideEntries: guide.entries, onlinePlayers: ['TestExplorer'] };
    const first = drawActivityInspiration(input, [], () => 0.01);
    const second = drawActivityInspiration(input, first.cards.map(card => card.id), () => 0.01);
    for (const result of [first, second]) expect(new Set(result.cards.map(card => card.category)).size).toBe(3);
    expect(new Set([...first.cards, ...second.cards].map(card => card.category))).toEqual(
      new Set(['server_feature', 'social', 'explore_sandbox', 'camp_craft']),
    );
    const serverRead = first.cards.find(card => card.category === 'server_feature')?.read;
    expect(serverRead?.tool).toBe('mc_knowledge');
    expect(await queryMinecraftKnowledge(serverRead!.args, input.version, { server: guide }, undefined, guide.profile))
      .toMatchObject({ entry: { id: entry.id } });
    const gearRead = second.cards.find(card => card.id === 'camp:gear_enchant')?.read;
    expect(gearRead).toEqual({ tool: 'mc_options', args: { intent: 'equipment' } });
  });

  it('exposes inspire in OPTIONS_TOOL enum and returns live gacha cards through MinecraftWorld mc_options tool', async () => {
    expect((OPTIONS_TOOL.parameters as { properties: { intent: { enum: string[] } } }).properties.intent.enum).toContain('inspire');
    const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_CLIENT_DEFAULTS), dataDir: makeDir() });
    const tool = world.tools().find(t => t.name === 'mc_options')!;
    const out1 = await tool.handler({ intent: 'inspire' }, { role: 'main' });
    const parsed1 = JSON.parse(typeof out1 === 'string' ? out1 : out1.text);
    expect(parsed1.schema).toBe('minecraft-activity-gacha/v1');
    expect(parsed1.cards).toHaveLength(3);
  });
});

describe('anti-build-hyperfocus & paused goal scene hint', () => {
  it('excludes paused build goals from disclosureSceneHint', () => {
    const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_CLIENT_DEFAULTS), dataDir: makeDir() });
    // Hydrate goal table directly via public helper pattern used in goal-usability tests
    (world as unknown as { goalLoadedRealm: string }).goalLoadedRealm = (world as unknown as { realmKey(): string }).realmKey();
    (world as unknown as { goalWorld(): string | null }).goalWorld = () => 'overworld';
    const table = (world as unknown as { goals(): { list: Array<Record<string, unknown>> } }).goals();
    table.list.push({
      slot: 1, text: '建石堡', kind: 'build', target: 'castle', blueprint: 'castle-v1',
      status: 'active', plan: [], day: 1, realTime: '2026-12-10T10:00:00Z', at: Date.now() - 60 * 60_000,
    });
    expect(world.disclosureSceneHint()).toBe('mc-building');
    table.list[0].status = 'paused';
    expect(world.disclosureSceneHint()).toBeNull();
  });

  it('adds gentle variety hint in describeIdleWork when a build goal exceeds 90 minutes', () => {
    const lines = describeIdleWork({
      sampledAtMs: 100_000,
      goal: { slot: 1, revision: 2, text: '建造街角石屋', next: '补齐东墙', completed: 2, total: 5, isBuild: true, ageMinutes: 95 },
      onlinePlayers: ['TestExplorer'],
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('95 分钟');
    expect(lines[0]).toContain('TestExplorer');
    expect(lines[0]).toContain('mc_options {"intent":"inspire"}');
  });
});
