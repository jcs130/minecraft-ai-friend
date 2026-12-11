import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { drawActivityInspiration } from '../core/activity-gacha.ts';
import { GameMemoryBook, type GameMemoryContext } from '../core/game-memory.ts';
import { PlayerMemoryRecall } from '../core/game-memory-player.ts';
import { compactOptionsForText, OPTIONS_TOOL } from '../core/options.ts';
import { describeIdleWork } from '../src/client/idle-work.ts';
import { MinecraftWorld } from '../core/world.ts';
import { MINECRAFT_CLIENT_DEFAULTS } from '../src/client/config.ts';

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
        onlinePlayers: ['LittleFish0510', 'CUTE'],
        socialProfiles: [
          {
            account: 'LittleFish0510',
            uuid: null,
            aliases: ['小鱼'],
            relation: '搭档',
            notes: '常来参观城堡',
            familiarity: 75,
            affinity: 80,
            tier: 'friend',
            stats: { publicChats: 5, whispers: 2, directMentions: 3, coPlaySessions: 2, firstSeenAt: '2026-12-01T00:00:00Z', lastSeenAt: '2026-12-10T00:00:00Z', lastInteractionAt: '2026-12-10T00:00:00Z' },
            pinned: true,
            updatedAt: '2026-12-10T00:00:00Z',
          },
        ],
        frontier: { shallowDirections: ['东', '北'], maxDistance: 120, pacingLoop: null },
        activeBuildGoal: { slot: 1, text: '建造白菊石堡', ageMinutes: 65, blueprint: 'castle-keep-v3' },
      },
      [],
      () => 0.1,
    );

    expect(res.schema).toBe('minecraft-activity-gacha/v1');
    expect(res.intent).toBe('inspire');
    expect(res.cards).toHaveLength(3);
    expect(new Set(res.cards.map(c => c.category)).size).toBe(3);
    expect(res.cards.map(c => c.category)).toEqual(['server_feature', 'social', 'explore_sandbox']);
    expect(res.cards[0].firstStep).toContain('mc_knowledge');
    expect(res.cards[1].title).toContain('小鱼');
    expect(res.moodHint).toContain('65 分钟');
    expect(res.moodHint).toContain('"pause":1');
    expect(compactOptionsForText(res)).toEqual(res);
  });

  it('downweights recently drawn card IDs so consecutive draws stay fresh, and works offline without a server guide', () => {
    const first = drawActivityInspiration(
      { version: '1.21.11', onlinePlayers: [], socialProfiles: [], frontier: null },
      [],
      () => 0.05,
    );
    expect(first.cards).toHaveLength(3);
    expect(first.cards.some(c => c.category === 'social')).toBe(true);
    expect(first.cards.some(c => c.category === 'explore_sandbox')).toBe(true);

    // Passing first draw IDs as recentIds with a mid roll avoids repeating the exact same cards.
    const second = drawActivityInspiration(
      { version: '1.21.11', onlinePlayers: [], socialProfiles: [], frontier: null },
      first.cards.map(c => c.id),
      () => 0.5,
    );
    expect(second.cards).toHaveLength(3);
    expect(second.cards.map(c => c.id)).not.toEqual(first.cards.map(c => c.id));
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

  it('adds gentle variety hint in describeIdleWork only after 90 minutes to prevent mid-build focus drift', () => {
    const earlyLines = describeIdleWork({
      sampledAtMs: 100_000,
      goal: { slot: 1, revision: 2, text: '建造白菊石堡', next: '补齐东墙', completed: 2, total: 5, isBuild: true, ageMinutes: 55 },
      onlinePlayers: ['LittleFish0510'],
    });
    expect(earlyLines[0]).not.toContain('mc_options {"intent":"inspire"}');

    const lines = describeIdleWork({
      sampledAtMs: 100_000,
      goal: { slot: 1, revision: 2, text: '建造白菊石堡', next: '补齐东墙', completed: 2, total: 5, isBuild: true, ageMinutes: 95 },
      onlinePlayers: ['LittleFish0510'],
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('95 分钟');
    expect(lines[0]).toContain('LittleFish0510');
    expect(lines[0]).toContain('mc_options {"intent":"inspire"}');
  });
});

describe('Stage 3 social memory recall & tag normalization', () => {
  const ctx: GameMemoryContext = { scope: { realm: 'tig-server', account: 'offline:cormy', agent: 'cormy' }, dimension: null };

  it('auto-adds canonical player:<account> tag on relationship memories and recalls legacy bare account tags', () => {
    const dir = makeDir();
    const book = new GameMemoryBook(dir);
    const recall = new PlayerMemoryRecall(book);

    // 1. Writing relationship memory with bare account tag auto-canonicalizes `player:erwt`
    const saved = book.execute({
      action: 'remember',
      kind: 'relationship',
      summary: 'erwt 送了木头并带路看营地',
      content: '热心的老朋友',
      tags: ['erwt', 'friend'],
      source: { kind: 'agent_note', speaker: 'cormy', reference: 'run:1' },
    }, ctx).entry as { tags: string[] };
    expect(saved.tags).toContain('player:erwt');
    expect(saved.tags).not.toContain('player:friend');

    // 2. PlayerMemoryRecall matches both canonical and legacy bare tags
    const recalled = recall.recall({ name: 'ERWT', direct: true }, ctx);
    expect(recalled?.text).toContain('erwt 送了木头');
  });
});
