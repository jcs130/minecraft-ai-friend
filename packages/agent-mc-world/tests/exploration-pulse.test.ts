import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { ExploreBook } from '../core/explored.ts';
import { buildExplorationPulse, renderExplorationPulse } from '../core/exploration-pulse.ts';
import { GameMemoryBook, type GameMemoryContext } from '../core/game-memory.ts';
import { experienceHash, OperationExperienceBook } from '../core/operation-experience.ts';
import { RsiDistiller } from '../core/rsi-loop.ts';
import type { WorldSnapshot } from '../core/terrain.ts';
import { MinecraftWorld } from '../core/world.ts';
import { methodHarness } from './method-harness.ts';

const dirs: string[] = [];
function fixtureDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mc-explore-pulse-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('reads aliased history within the requested world and dimension without dropping recorded directions', () => {
  const path = join(fixtureDir(), 'minecraft-explored.json');
  const history = (distance: number) => ({ distance, biome: 'forest', at: 1 });
  writeFileSync(path, JSON.stringify({ version: 2, currentRealm: 'other', realms: {
    current: { overworld: { north: history(230), east: history(90) },
      'minecraft:overworld': { north: history(50), west: history(120) },
      'minecraft:the_nether': { north: history(650) } },
    other: { overworld: { north: history(910) } },
  } }));
  const book = new ExploreBook(path);
  const readout = book.currentDimensionMap('overworld', 'current');
  expect(readout).toEqual({ north: history(230), east: history(90), west: history(120) });
  readout.north!.distance = 17;
  expect(book.currentDimensionMap('minecraft:overworld', 'current').north?.distance).toBe(230);
  expect(book.currentDimensionMap('overworld').north?.distance).toBe(910);
});

it('gives the live options handler the same new, read-only frontier as the current fact part', async () => {
  class FixtureWorld extends MinecraftWorld {
    record(distance: number) { this.explored.record('overworld', 'north', distance, 'forest'); }
  }
  const world = new FixtureWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS), dataDir: fixtureDir() });
  const r = methodHarness('1.21.1', () => world);
  const noteRead = vi.spyOn(GameMemoryBook.prototype, 'execute');
  try {
    world.requestFacts(); // Establish the current realm just as a regular native connection does.
    world.record(313);
    const before = r.exec.status();
    const pulse = world.requestFacts()?.parts?.find(p => p.key === 'explorationPulse');
    expect(pulse?.text).toContain('历史单向最远 313 格');
    const handler = world.tools().find(tool => tool.name === 'mc_options')!;
    const response = await handler.handler({ intent: 'explore' }, { role: 'test', log: r.host.log });
    const parsed = JSON.parse(typeof response === 'string' ? response : response.text);
    const frontier = parsed.options.find((option: { id: string }) => option.id === 'core.exploration-frontier');
    expect(frontier.evidence[0]).toContain('历史单向最远 313 格');
    expect(frontier.read).toContainEqual({ tool: 'mc_memory', args: { action: 'experience', operation: 'help' } });
    expect(parsed.options).toContainEqual(expect.objectContaining({ id: 'core.vertical-access' }));
    expect(r.exec.status()).toEqual(before);
    expect(r.said).toEqual([]);
    expect(noteRead).not.toHaveBeenCalled();
  } finally { r.close(); }
});

it('does not prescribe a new goal during current work or infer equipment from raw materials', () => {
  const snapshot = { inventory: [{ name: 'iron_ingot', count: 2 }, { name: 'bamboo_chest_raft', count: 1 }],
    equipment: [], invSynced: true } as unknown as WorldSnapshot;
  const pulse = buildExplorationPulse({ snapshot, activeGoalsCount: 1, working: true });
  expect(pulse.gearTier).toBe('basic');
  expect(pulse.missingMilestones).not.toContain('船或木筏');
  const rendered = renderExplorationPulse(pulse);
  expect(rendered).toContain('按现有任务和目标安排探索');
  expect(rendered).not.toContain('mc_goal');
  expect(rendered).not.toContain('继续推进当前探索目标');
});

function remember(book: GameMemoryBook, context: GameMemoryContext, summary: string, tags: string[]) {
  const result = book.execute({ action: 'remember', kind: 'lesson', summary, content: summary, dimension: context.dimension,
    tags, source: { kind: 'agent_note', reference: summary } }, context);
  return (result.entry as { id: string }).id;
}

it('filters dimension and unverified origin before the bounded hint page', () => {
  const directory = fixtureDir();
  const ctx = { scope: { realm: 'same-server', account: 'offline:agent', agent: 'agent' }, dimension: 'minecraft:overworld' };
  let clock = Date.parse('2026-12-01T00:00:00Z');
  const book = new GameMemoryBook(directory, () => ++clock);
  const tags = ['rsi-lesson', 'skill:tunnel'];
  const id = remember(book, { ...ctx, dimension: 'overworld' }, 'tunnel in overworld legacy format', tags);
  for (let i = 0; i < 21; i++)
    remember(book, { ...ctx, dimension: 'minecraft:the_nether' }, `tunnel in the nether ${i}`, tags);
  const distiller = new RsiDistiller(directory);
  expect(distiller.blockedHints(ctx, 'tunnel', { skills: ['tunnel'] }).lesson?.id).toBe(id);
  expect(distiller.blockedHints({ ...ctx, dimension: null }, 'tunnel', { skills: ['tunnel'] }).lesson).toBeNull();
});

it('clusters mixed historical dimension forms and keeps the old lesson ID', () => {
  const directory = fixtureDir();
  const ctx = { scope: { realm: 'same-server', account: 'offline:agent', agent: 'agent' }, dimension: 'overworld' };
  const book = new GameMemoryBook(directory);
  const oldTag = 'rsi:' + experienceHash(['task', 'mc_do', 'tunnel', 'blocked', 'overworld', 'unchanged']).slice(0, 24);
  const legacyId = remember(book, ctx, 'tunnel was blocked before upgrade', ['rsi-lesson', oldTag, 'skill:tunnel']);
  const operations = new OperationExperienceBook(directory);
  for (const [i, dimension] of ['overworld', 'minecraft:overworld'].entries()) {
    const observed = { dimension, at: new Date().toISOString(), position: { x: 0, y: 64, z: 0 }, health: 20, food: 20 };
    const row = operations.begin(ctx.scope, 'run', `request-${i}`, 'mc_do', { steps: [{ skill: 'tunnel' }] }, observed);
    operations.terminal(ctx.scope, row.id, { kind: 'task', id: `task:${i}`, phase: 'blocked', terminal: true, goalCompleted: false,
      evidence: { steps: [{ step: 1, observedEffect: {
        schema: 'agent-mc-observed-effect/v1', coverage: 'client-visible-only', goalVerified: false,
        skill: 'tunnel', status: 'unchanged', changed: { target: false },
      } }] } }, observed);
  }
  const result = new RsiDistiller(directory).distillOperations(ctx);
  expect(result).toMatchObject({ clusters: 1, created: 0, deduplicated: 1, lessons: [{ id: legacyId, count: 2 }] });
});

it('compacts mutating mc_memory receipts and returns a clear deduplicated stop-note without altering meta', async () => {
  const dir = fixtureDir();
  const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS), dataDir: dir });
  const r = methodHarness('1.21.1', () => world);
  try {
    const memTool = world.tools().find(t => t.name === 'mc_memory')!;
    const args = {
      action: 'remember',
      kind: 'lesson',
      summary: '不要重复记同一条笔记',
      content: 'x'.repeat(500),
      tags: ['test'],
      source: { kind: 'agent_note', speaker: 'tester', reference: 'run:dedup-test' },
    };
    const first = await memTool.handler(args, { role: 'main', log: r.host.log }) as { text: string; meta?: { gameMemory?: Record<string, unknown> } };
    expect(first.text.length).toBeLessThan(240);
    expect(JSON.parse(first.text)).toMatchObject({ saved: true, written: true, entry: { summary: '不要重复记同一条笔记' } });
    expect(first.meta?.gameMemory).toMatchObject({ saved: true, goalCompleted: false });

    const second = await memTool.handler(args, { role: 'main', log: r.host.log }) as { text: string; meta?: { gameMemory?: Record<string, unknown> } };
    expect(second.text.length).toBeLessThan(260);
    expect(JSON.parse(second.text)).toMatchObject({ saved: true, deduplicated: true, written: false, note: expect.stringContaining('无需重复调用') });
    expect(second.meta?.gameMemory).toMatchObject({ deduplicated: true, written: false, goalCompleted: false });
  } finally {
    r.close();
  }
});

it('throttles identical explorationPulse facts within 5 minutes and emits immediately on change', () => {
  class FixtureWorld extends MinecraftWorld {
    record(distance: number) { this.explored.record('overworld', 'north', distance, 'forest'); }
  }
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
  const world = new FixtureWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS), dataDir: fixtureDir() });
  const r = methodHarness('1.21.1', () => world);
  try {
    expect(world.requestFacts()?.parts?.some(p => p.key === 'explorationPulse')).toBe(true);
    expect(world.requestFacts()?.parts?.some(p => p.key === 'explorationPulse')).toBe(false);
    nowSpy.mockReturnValue(1_000_000 + 299_000);
    expect(world.requestFacts()?.parts?.some(p => p.key === 'explorationPulse')).toBe(false);
    world.record(420);
    expect(world.requestFacts()?.parts?.find(p => p.key === 'explorationPulse')?.text).toContain('420');
    nowSpy.mockReturnValue(1_000_000 + 299_000 + 300_000);
    expect(world.requestFacts()?.parts?.some(p => p.key === 'explorationPulse')).toBe(true);
  } finally {
    r.close();
  }
});
