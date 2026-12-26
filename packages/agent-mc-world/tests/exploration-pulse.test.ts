import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { TaskReport } from '../core/executor.ts';
import { worldDimensionOf } from '../core/world-scope.ts';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { ExploreBook } from '../core/explored.ts';
import { buildExplorationPulse, ExplorationLoopTracker, renderExplorationPulse } from '../core/exploration-pulse.ts';
import { GameMemoryBook, type GameMemoryContext } from '../core/game-memory.ts';
import { experienceHash, OperationExperienceBook } from '../core/operation-experience.ts';
import { RsiDistiller } from '../core/rsi-loop.ts';
import type { WorldSnapshot } from '../core/terrain.ts';
import { MinecraftWorld } from '../core/world.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import type { Bot } from 'mineflayer';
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

it('exposes every guide topic over stable sample windows without injecting the book or advancing on reads', () => {
  const entries = Array.from({ length: 40 }, (_, i) => ({
    id: 'topic-' + i, title: '主题' + i, summary: '示例\n' + '摘要'.repeat(95), text: 'private full guide text',
  }));
  const sample = (seconds: number) => buildExplorationPulse({
    snapshot: { realTime: new Date(seconds * 1000).toISOString(), invSynced: false } as WorldSnapshot,
    activeGoalsCount: 1, working: true, serverGuideEntries: entries,
  });
  expect(sample(0)).toEqual(sample(899));
  expect(sample(0)).toEqual(sample(40 * 900));
  expect(entries.map((_, i) => sample(i * 900).guideTopic?.id)).toEqual(entries.map(e => e.id));
  const pulse = sample(7 * 900);
  expect(pulse.guideTopic?.index.length).toBeLessThanOrEqual(190);
  const line = renderExplorationPulse(pulse);
  expect(line).toContain('主题7');
  expect(line).toContain('mc_options');
  expect(line).toContain('按现有任务');
  expect(line).not.toContain('private full');
  expect(line).not.toContain('\n');
  expect(line.length).toBeLessThanOrEqual(380);
});

it('routes real explore suggestions to read-only active guide calls and removes them on profile mismatch', async () => {
  const guide = { profile: 'island', title: 'Guide', revision: '8',
    entries: Array.from({ length: 7 }, (_, i) => ({ id: 'entry-' + i, title: '主题' + i,
      summary: '核对交易菜单', text: 'Only when requested', reference: 'p.' + i })) };
  const r = methodHarness('1.21.11', () => new MinecraftWorld({
    cfg: { ...structuredClone(MINECRAFT_DEFAULTS), activeServer: 'island', knowledge: { server: guide } },
    dataDir: fixtureDir(),
  }));
  try {
    const run = async (tool: string, args: Record<string, unknown>) => {
      const out = await r.world.tools().find(t => t.name === tool)!.handler(args, { role: 'test', log: r.host.log });
      return JSON.parse(typeof out === 'string' ? out : out.text);
    };
    const before = r.exec.status();
    const parts = r.world.requestFacts()!.parts!;
    expect(parts.find(p => p.key === 'explorationPulse')?.text).toContain('核对交易菜单');
    expect(parts.find(p => p.key === 'options')?.text).not.toContain('核对交易菜单');
    const result = await run('mc_options', { intent: 'explore' });
    const candidate = result.options[0];
    expect(candidate).toMatchObject({ id: 'core.server-guide', support: 'unknown' });
    expect(candidate.evidence[0]).toContain('entry-6 主题6');
    expect(JSON.stringify(result)).not.toContain('Only when requested');
    expect(JSON.stringify(await run('mc_options', { intent: 'travel' }))).not.toContain('entry-6');
    const [detail, list] = candidate.read;
    expect(await run(detail.tool, detail.args)).toMatchObject({ currentWorldVerified: false,
      entry: { id: detail.args.id, text: 'Only when requested' } });
    expect(await run(list.tool, list.args)).toMatchObject({ profile: 'island', total: 7 });
    expect(r.exec.status()).toEqual(before);
    expect(r.said).toEqual([]);
    Reflect.get(r.world, 'cfg').activeServer = 'other';
    expect(JSON.stringify(await run('mc_options', { intent: 'explore' }))).not.toContain('core.server-guide');
    expect(r.world.requestFacts()!.text).not.toContain('核对交易菜单');
    expect(await run(detail.tool, detail.args)).toMatchObject({ status: 'unavailable' });
  } finally { r.close(); }
});

it('records live movement only on sampling and keeps both prompt and fact projections in the actual world', () => {
  const r = methodHarness('1.21.1');
  const bot = r.bot as unknown as Bot;
  const dispose = installWorldIdentity(bot);
  const sample = () => (r.world as unknown as { sampleExploration(bot: Bot): void }).sampleExploration(bot);
  const facts = () => r.world.requestFacts()?.parts?.find(p => p.key === 'explorationPulse')?.text;
  const prompt = () => r.world.envPromptVars()['minecraft.explored'];
  try {
    r.bot._client.emit('login', { worldName: 'minecraft:world_new' });
    sample();
    const write = vi.spyOn(ExploreBook.prototype, 'record');
    r.bot.entity.position.x += 48;
    facts(); facts();
    expect(write).not.toHaveBeenCalled();
    sample();
    expect(write).toHaveBeenCalledWith('minecraft:world_new', 'east', 48, expect.any(String));
    expect(facts()).toContain('历史单向最远 48 格');
    expect(prompt()).toContain('东48');
    r.bot._client.emit('respawn', { worldName: 'minecraft:overworld' });
    expect(facts()).not.toContain('历史单向最远 48 格');
    expect(prompt()).not.toContain('东48');
    sample();
    expect(write).toHaveBeenCalledTimes(1);
  } finally { dispose(); r.close(); }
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

it('detects prolonged circling in place without false-triggering on straight-line travel and surfaces map hints', () => {
  const tracker = new ExplorationLoopTracker();
  const t0 = Date.parse('2026-12-06T18:22:00+08:00');
  // Straight-line travel west for 300 blocks -> never triggers loop
  for (let i = 0; i <= 15; i++) {
    tracker.observe('s1', -1700 - i * 20, -700, t0 + i * 15_000);
  }
  expect(tracker.assess(t0 + 15 * 15_000)).toBeNull();

  // Back-and-forth circling inside a ~120x80 block peninsula over 6 minutes -> triggers loop
  const waypoints: Array<[number, number]> = [
    [-1710, -780], [-1660, -730], [-1740, -700], [-1650, -720],
    [-1720, -770], [-1670, -740], [-1730, -710], [-1690, -750],
  ];
  for (let i = 0; i < waypoints.length; i++) {
    tracker.observe('s2', waypoints[i]![0], waypoints[i]![1], t0 + i * 45_000);
  }
  const loop = tracker.assess(t0 + (waypoints.length - 1) * 45_000);
  expect(loop).not.toBeNull();
  expect(tracker.assess(t0 + 6 * 60_000, 'another world')).toBeNull();
  expect(tracker.assess(t0 + 24 * 60_000)).toBeNull();
  expect(tracker.assess(t0 + (waypoints.length - 1) * 45_000)).toEqual(loop);
  expect(loop!.pathBlocks).toBeGreaterThanOrEqual(160);
  expect(loop!.spanBlocks).toBeLessThanOrEqual(220);

  const noMapSnap = { inventory: [{ name: 'iron_sword', count: 1 }], equipment: [], invSynced: true } as unknown as WorldSnapshot;
  const pulseNoMap = buildExplorationPulse({ snapshot: noMapSnap, activeGoalsCount: 1, working: false, pacingLoop: loop });
  expect(pulseNoMap.missingMilestones).toContain('探索地图');
  expect(renderExplorationPulse(pulseNoMap)).toContain('反复绕行');
  expect(renderExplorationPulse(pulseNoMap)).toContain('核对配方做地图');

  const withMapSnap = { inventory: [{ name: 'filled_map', count: 1 }], equipment: [], invSynced: true } as unknown as WorldSnapshot;
  const pulseWithMap = buildExplorationPulse({ snapshot: withMapSnap, activeGoalsCount: 1, working: false, pacingLoop: loop });
  expect(pulseWithMap.missingMilestones).not.toContain('探索地图');
  expect(renderExplorationPulse(pulseWithMap)).toContain('mc_view_map');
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
  expect(distiller.blockedHints(ctx, 'tunnel', { skills: ['tunnel'] }).lesson).toMatchObject({id,ref:`mc-memory:${id}:1`});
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
    expect(second.text.length).toBeLessThan(340);
    expect(JSON.parse(second.text)).toMatchObject({ saved: true, deduplicated: true, written: false, note: expect.stringContaining('无需重复调用') });
    expect(JSON.parse(second.text)).not.toHaveProperty('loopHint');
    expect(second.meta?.gameMemory).toMatchObject({ deduplicated: true, written: false, goalCompleted: false });
    const third = await memTool.handler(args, { role: 'main', log: r.host.log });
    if (typeof third === 'string') throw Error('Expected structured memory receipt');
    expect(JSON.parse(third.text)).toMatchObject({ written: false, loopHint: expect.stringContaining('已写入 3 次笔记') });
    expect(third.meta?.gameMemory).not.toHaveProperty('loopHint');
  } finally {
    r.close();
  }
});

it('keeps memory-write throttle across observe, admission, scout and blocked tasks, reopening only after actual terminal progress', async () => {
  const dir = fixtureDir();
  const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS), dataDir: dir });
  const r = methodHarness('1.21.1', () => world);
  try {
    const memTool = world.tools().find(t => t.name === 'mc_memory')!;
    const obsTool = world.tools().find(t => t.name === 'mc_observe')!;
    const doTool = world.tools().find(t => t.name === 'mc_do')!;
    const scoutTool = world.tools().find(t => t.name === 'mc_scout')!;

    const mkArgs = (n: number) => ({
      action: 'remember',
      kind: 'note',
      summary: `独立笔记 #${n}`,
      content: `内容 ${n}`,
      tags: ['test'],
      source: { kind: 'agent_note', speaker: 'tester', reference: `run:note-${n}` },
    });

    const w1 = await memTool.handler(mkArgs(1), { role: 'main', log: r.host.log }) as { text: string };
    expect(JSON.parse(w1.text)).not.toHaveProperty('loopHint');

    // Interleaved observation and a rejected mc_do must NOT reset the body-action progress counter
    await obsTool.handler({ mode: 'summary' }, { role: 'main', log: r.host.log });
    const rejected = await doTool.handler({ steps: [{ skill: 'observe', mode: 'sites', radius: 24 }] }, { role: 'main', log: r.host.log }) as { failed?: boolean };
    expect(rejected.failed).toBe(true);

    const w2 = await memTool.handler(mkArgs(2), { role: 'main', log: r.host.log }) as { text: string };
    expect(JSON.parse(w2.text)).toMatchObject({ saved: true, written: true });
    expect(JSON.parse(w2.text)).not.toHaveProperty('loopHint');

    // A 3rd write succeeds with warning, and a 4th write without real body terminal is hard-throttled
    const w3 = await memTool.handler(mkArgs(3), { role: 'main', log: r.host.log }) as { text: string; failed?: boolean };
    expect(w3.failed).not.toBe(true);
    expect(JSON.parse(w3.text)).toMatchObject({ written: true, loopHint: expect.stringContaining('已写入 3 次笔记') });
    const w4 = await memTool.handler(mkArgs(4), { role: 'main', log: r.host.log }) as { text: string; failed?: boolean };
    expect(w4.failed).toBe(true);
    expect(JSON.parse(w4.text)).toMatchObject({ saved: false, written: false, throttled: true });

    // A no-op goto to current feet, a scout probe, and mere task admission must NOT reset the throttle
    const feet = r.bot.entity.position.floored();
    await doTool.handler({ steps: [{ skill: 'goto', at: [feet.x, feet.y, feet.z] }] }, { role: 'main', log: r.host.log });
    await scoutTool.handler({ steps: [{ skill: 'observe', mode: 'summary' }] }, { role: 'main', log: r.host.log });
    const w4b = await memTool.handler(mkArgs(5), { role: 'main', log: r.host.log }) as { text: string; failed?: boolean };
    expect(w4b.failed).toBe(true);

    const admitted = await doTool.handler({ steps: [{ skill: 'goto', at: [feet.x + 12, feet.y, feet.z] }] }, { role: 'main', log: r.host.log }) as { failed?: boolean };
    expect(admitted.failed).not.toBe(true);
    const whileRunning = await memTool.handler(mkArgs(51), { role: 'main', log: r.host.log }) as { text: string; failed?: boolean };
    expect(whileRunning.failed).toBe(true);
    expect(JSON.parse(whileRunning.text)).toMatchObject({ throttled: true, written: false });

    // Once the movement task actually completes with real displacement, 1 fresh write is unlocked without loopHint
    const onTaskReport = (world as any).onTaskReport.bind(world);
    r.bot.entity.position = r.bot.entity.position.offset(12, 0, 0);
    onTaskReport({
      kind: 'done',
      taskId: 9001,
      text: '任务#9001完成',
      steps: [{ step: 1, skill: 'goto', outcome: 'ok', why: null, observedEffect: { schema: 'agent-mc-observed-effect/v1', status: 'changed', changed: { position: true } } }],
      progress: { protocol: 'agent-mc-task-effect-progress/v1', observation: 'changed', workObservation: 'unknown', workSteps: 0, workNoopSteps: 0, measuredSteps: 1, unknownSteps: 0, noopSteps: 0, goalVerified: false },
    });

    const w5 = await memTool.handler(mkArgs(6), { role: 'main', log: r.host.log }) as { text: string; failed?: boolean };
    expect(w5.failed).not.toBe(true);
    expect(JSON.parse(w5.text)).not.toHaveProperty('loopHint');

    // A 2nd write after a single pure movement terminal is throttled until another real action finishes
    const w6 = await memTool.handler(mkArgs(7), { role: 'main', log: r.host.log }) as { text: string; failed?: boolean };
    expect(w6.failed).toBe(true);
    expect(JSON.parse(w6.text)).toMatchObject({ throttled: true, written: false });
  } finally {
    r.close();
  }
});

it('bounds parallel note submissions, releases invalid reservations, and isolates world and connection changes', async () => {
  const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS), dataDir: fixtureDir() });
  const r = methodHarness('1.21.1', () => world);
  const ctx = { role: 'main', log: r.host.log };
  const call = async (name: string, args: Record<string, unknown>) => {
    const out = await world.tools().find(t => t.name === name)!.handler(args, ctx);
    if (typeof out === 'string') throw Error('Expected structured result');
    return out;
  };
  const note = (n: number) => call('mc_memory', { action: 'remember', kind: 'note',
    summary: 'test', content: String(n), source: { kind: 'agent_note' } });
  try {
    expect((await call('mc_memory', { action: 'revise' })).failed).toBe(true);
    const batch = await Promise.all([1, 2, 3, 4].map(note));
    expect(batch.slice(0, 3).map(x => JSON.parse(x.text).saved)).toEqual([true, true, true]);
    expect(JSON.parse(batch[3].text)).toMatchObject({ throttled: true, written: false });
    Object.assign(Reflect.get(world, 'bridge'), { connectionState: { ready: true, phase: 'play' } });
    Object.assign(r.bot, { tabComplete: async () => [] });
    expect((await call('mc_command', { action: 'suggest', command: '/help' })).failed).not.toBe(true);
    expect((await call('mc_memory', { action: 'search', query: 'test' })).failed).not.toBe(true);
    expect(JSON.parse((await note(5)).text).throttled).toBe(true);
    r.bot.game.dimension = 'the_nether';
    expect(JSON.parse((await note(6)).text).saved).toBe(true);
    await note(7);
    await note(8);
    expect(JSON.parse((await note(9)).text).throttled).toBe(true);
    Reflect.set(world, 'connectionGeneration', 2);
    expect(JSON.parse((await note(10)).text).saved).toBe(true);
  } finally { r.close(); }
});

it('keeps disconnected notebook edits usable without forcing a game login', async () => {
  const r = methodHarness('1.21.1', () => new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS), dataDir: fixtureDir() }));
  try {
    Reflect.set(r.world, 'bridge', undefined);
    const memory = r.world.tools().find(t => t.name === 'mc_memory')!;
    for (let i = 0; i < 5; i++) {
      const out = await memory.handler({ action: 'remember', kind: 'note', summary: 'offline', content: String(i),
        source: { kind: 'agent_note' } }, { role: 'main', log: r.host.log });
      if (typeof out === 'string') throw Error('Expected structured result');
      expect(JSON.parse(out.text).saved).toBe(true);
    }
  } finally { r.close(); }
});

// These are sampled feet at dispatch/settlement, never requested destinations.
function routeFixture(xs = [0, 23, 38, 1]) {
  const now = 1_800_000_000_000;
  const world = 'minecraft:custom';
  const reports = new Map(xs.slice(1).map((x, i) => [i, {
    at: now - (xs.length - 2 - i) * 20_000, kind: 'blocked',
    steps: [{ skill: 'goto', outcome: 'fail', code: i === 0 ? 'pathfinder-planning-stalled' : 'pathfinder-no-path',
      observedEffect: { dimension: world, skill: 'goto', before: { position: [xs[i], 64, 0] }, after: { position: [x, 64, 0] } } }],
  }]));
  const snapshot = { invSynced: true, inventory: [{ name: 'diamond_sword', count: 1 }], equipment: [],
    inWater: false, health: 20, position: { x: xs.at(-1)!, y: 64, z: 0 }, realTime: new Date(now).toISOString() };
  return { route: { world, now, reports, canEscape: true }, snapshot, activeGoalsCount: 1, working: false,
    pacingLoop: { pathBlocks: 170, spanBlocks: 60, minutes: 4, netBlocks: 1 } };
}
type Example = ReturnType<typeof routeFixture>;
function routeText(f: Example) {
  return renderExplorationPulse(buildExplorationPulse(f as unknown as Parameters<typeof buildExplorationPulse>[0]));
}

it('prioritizes grounded recovery over a map or more headings after repeated failed walks that return', () => {
  const f = routeFixture(), before = structuredClone(f);
  const hint = routeText(f);
  expect(hint).toMatch(/3 次步行寻路受阻.*随身未见镐.*保留目标.*mc_escape/);
  expect(hint).not.toMatch(/开图|换方向突破|diamond\+/);
  expect(routeText(f)).toBe(hint);
  expect(f).toEqual(before);
  f.snapshot.inventory.push({ name: 'stone_pickaxe', count: 1 });
  f.route.canEscape = false;
  expect(routeText(f)).not.toMatch(/未见镐|mc_escape/);
  f.snapshot.inventory.length = 0;
  f.snapshot.invSynced = false;
  expect(routeText(f)).not.toContain('未见镐');
});

it('catches stationary failures but does not penalize forward progress, climbing, or a broken chain', () => {
  expect(routeText(routeFixture([0, .1, .2, 0]))).toContain('寻路受阻');
  expect(routeText(routeFixture([0, 9, 19, 32]))).not.toContain('寻路受阻');
  expect(routeText(routeFixture([0, 100, 110, 0]))).not.toContain('寻路受阻');
  const up = routeFixture([0, 0, 0, 0]);
  for (const [i, r] of up.route.reports) {
    r.steps[0]!.observedEffect.before.position[1] = 64 + i * 5;
    r.steps[0]!.observedEffect.after.position[1] = 69 + i * 5;
  }
  up.snapshot.position.y = 79;
  expect(routeText(up)).not.toContain('寻路受阻');
  for (const change of [
    (f: Example) => { f.route.reports.get(1)!.kind = 'done'; },
    (f: Example) => { f.route.reports.get(1)!.steps[0]!.observedEffect.dimension = 'minecraft:overworld'; },
    (f: Example) => { f.route.reports.get(1)!.steps[0]!.observedEffect.before.position[0] = 17; },
    (f: Example) => { f.route.reports.get(1)!.steps[0]!.code = 'resource-unavailable'; },
    (f: Example) => { f.route.reports.get(1)!.steps[0]!.observedEffect.after.position = []; },
    (f: Example) => { f.route.now += 80_000; },
    (f: Example) => { f.snapshot.position.x += 8; },
    (f: Example) => { f.snapshot.health = 2; },
    (f: Example) => { f.snapshot.inWater = true; },
    (f: Example) => { f.working = true; },
  ]) {
    const f = routeFixture();
    change(f);
    expect(routeText(f)).not.toContain('寻路受阻');
  }
});

it('exposes recovery only on idle dry ground in the current world, with no movement or forced command', () => {
  class FixtureWorld extends MinecraftWorld {
    supply(reports: Example['route']['reports'], dim: string) {
      for (const [id, row] of reports) {
        row.steps[0]!.observedEffect.dimension = dim;
        this.taskReadouts.set(id, { ...row, at: Date.now() - (2 - id) * 15_000, text: '', taskId:id,
          steps: row.steps as unknown as TaskReport['steps'] });
      }
    }
    recover() { this.taskReadouts.set(4, { kind: 'done', text: '', at: Date.now() }); }
  }
  const world = new FixtureWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS), dataDir: fixtureDir() });
  const r = methodHarness('1.21.1', () => world);
  const read = () => world.requestFacts()?.parts?.find(p => p.key === 'explorationPulse')?.text;
  try {
    read();
    const before = r.exec.status();
    world.supply(routeFixture().route.reports, worldDimensionOf(r.bot));
    expect(read()).toContain('寻路受阻');
    expect(read()).not.toContain('mc_escape');
    r.bot.entity.onGround = false;
    expect(read()).not.toContain('寻路受阻');
    r.bot.entity.onGround = true;
    world.recover();
    expect(read()).not.toContain('寻路受阻');
    expect(r.said).toEqual([]);
    expect(r.exec.status()).toEqual(before);
  } finally { r.close(); }
});
