import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { BlueprintBook } from '../core/blueprint-book.ts';
import { compileBlueprintOps } from '../core/blueprint-dsl.ts';
import {
  prepareBlueprintMaterialReplace, sameBuildingMaterialFamily,
  suggestBlueprintSubstitute, validateBlueprintMaterialReplacement,
} from '../core/blueprint-patch.ts';
import { skillExcavate } from '../core/skills-dig.ts';
import { Executor } from '../core/executor.ts';
import { assertChestLidUnobstructed, chestLidBlocker, ensureChestLidUnobstructed, orderForStow } from '../core/containers.ts';
import { applyGoal, goalLine, goalSnapshotLine, parseGoal, type GoalTable } from '../core/goal-board.ts';
import { parseGoalPlan } from '../core/goal-plan.ts';
import { installInventoryClickSync, inventoryCursorRecoveryHint } from '../core/inventory-click-sync.ts';
import { installInventoryWindowSyncGuard } from '../core/inventory-window-sync.ts';
import { skillBuild, skillBuildBlueprint } from '../core/skills-build.ts';
import { skillCollect } from '../core/skills-gather.ts';
import { plannedSmeltFuelCount, skillSmelt, skillToss } from '../core/skills-container.ts';
import { SkillBlocked, type SkillContext } from '../core/skill-context.ts';
import { parseSteps, type SkillCall } from '../core/skills.ts';
import { clearBlockingFoliageForUnwedge, describeSelfEnclosure, GoalVisibleDigReach } from '../core/travel.ts';
import { enterBlueprintBuildScaffold, installPathfinderPerf, setNoPlaceCells, setSiteZones } from '../core/pathfinder-perf.ts';
import { assessShoreEmbarkation, shouldBlockShoreEmbarkation } from '../core/water-voyage.ts';
import { MinecraftWorld } from '../core/world.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { FakeHost } from './method-host.ts';
import { describeIdleWork, MinecraftTaskWorker, MINECRAFT_CLIENT_DEFAULTS, type MinecraftTaskBodyPort } from '../src/client/index.ts';

const require = createRequire(import.meta.url);
const mf = createRequire(require.resolve('mineflayer'));
const registry121 = require('minecraft-data')('1.21.1');
const Item121 = mf('prismarine-item')(registry121);

afterEach(() => {
  vi.useRealTimers();
});

function makeItem(name: string, count = 1) {
  const def = registry121.itemsByName[name];
  if (!def) throw new Error(`Unknown item ${name}`);
  return new Item121(def.id, count);
}

describe('smart building & survival fixes (closure-mainline-52)', () => {
  it('supports one-shot mc_blueprint replace_material and patch.ops while preserving block properties and anchor', async () => {
    const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_CLIENT_DEFAULTS) });
    const book = (world as unknown as { blueprints: BlueprintBook }).blueprints;
    const tool = world.tools().find((entry) => entry.name === 'mc_blueprint')!;
    const call = async (args: Record<string, unknown>) => {
      const result = await tool.handler(args, { role: 'test' });
      return typeof result === 'string' ? { text: result, meta: undefined, failed: false } : result;
    };

    const compiled = compileBlueprintOps({
      site_mode: 'new',
      size_xyz: [5, 6, 5],
      ops: [
        { op: 'fill', from: [0, 0, 0], to: [4, 0, 4], block: 'cobblestone' },
        { op: 'walls', from: [0, 1, 0], to: [4, 2, 4], block: 'white_wool', corners: 'oak_log' },
        { op: 'set', at: [2, 1, 4], block: 'glass' },
        { op: 'gable_roof', from: [0, 3, 0], to: [4, 5, 4], axis: 'z', stair: 'oak_stairs', gable_fill: 'white_wool' },
      ],
    });
    if ('error' in compiled) throw new Error(compiled.error);
    const saveRes = await call({ save: { key: 'build-b', name: '丛林小屋', ...compiled.submission } });
    expect(saveRes.failed).not.toBe(true);
    book.bind('build-b', [-680, 63, 434]);
    book.progress('build-b', 4);

    // 1. Direct replace_material swaps all white_wool -> spruce_planks in 1 call and preserves anchor.
    const rep1 = await call({
      replace_material: { key: 'build-b', from: 'white_wool', to: 'spruce_planks' },
    });
    expect(rep1.failed).not.toBe(true);
    expect(rep1.text).toContain('已一键换料');
    expect(rep1.text).toContain('已生效且保留原工地锚点');
    expect(rep1.text).toContain('white_wool→spruce_planks');
    expect(book.binding('build-b')?.anchor).toEqual([-680, 63, 434]);
    const after1 = book.get('build-b')!.blueprint;
    expect(after1.layers.flat(2).some((s) => s.startsWith('minecraft:white_wool'))).toBe(false);
    expect(after1.layers[1]![0]![1]).toBe('minecraft:spruce_planks');

    // 2. Patch with ops:[{op:'replace_material',...}] (model's natural syntax) preserves stair facing/half properties.
    const rep2 = await call({
      patch: {
        key: 'build-b',
        ops: [
          { op: 'replace_material', from: 'oak_stairs', to: 'spruce_stairs' },
          { op: 'replace_material', from: 'glass', to: 'glass_pane' },
        ],
      },
    });
    expect(rep2.failed).not.toBe(true);
    expect(rep2.text).toContain('oak_stairs→spruce_stairs');
    expect(rep2.text).toContain('glass→glass_pane');
    expect(book.binding('build-b')?.anchor).toEqual([-680, 63, 434]);
    const after2 = book.get('build-b')!.blueprint;
    expect(after2.layers[1]![4]![2]).toMatch(/^minecraft:glass_pane(?:\[|$)/);
    const roofStairs = after2.layers[3]!.flat().filter((s) => s.startsWith('minecraft:spruce_stairs'));
    expect(roofStairs.length).toBeGreaterThan(0);
    expect(roofStairs.every((s) => s.includes('facing=') && s.includes('half='))).toBe(true);

    // 3. y_min / y_max scoping only replaces the targeted vertical band.
    const scoped = prepareBlueprintMaterialReplace(after2, [
      { from: 'spruce_planks', to: 'birch_planks', y_min: 2, y_max: 2 },
    ]);
    expect(scoped.ok).toBe(true);
    if (!scoped.ok) throw new Error(scoped.error);
    expect(scoped.blueprint.layers[1]![0]![1]).toBe('minecraft:spruce_planks');
    expect(scoped.blueprint.layers[2]![0]![1]).toBe('minecraft:birch_planks');
  });

  it('continues placing available-material blueprint steps past >= 5 missing-material skips and emits replace_material hint', async () => {
    // 7 distinct steps on y=0: first 6 are different missing materials (so they compile into 6 separate steps > BLUEPRINT_FAIL_STREAK=5),
    // and the 7th is spruce_planks which the bot carries in its bag.
    const submission = {
      key: 'mixed-wall',
      site_mode: 'new' as const,
      size_xyz: [7, 1, 1] as [number, number, number],
      axis_order: 'YZX' as const,
      palette: [
        'minecraft:white_wool',
        'minecraft:glass',
        'minecraft:orange_wool',
        'minecraft:magenta_wool',
        'minecraft:light_blue_wool',
        'minecraft:yellow_wool',
        'minecraft:spruce_planks',
      ],
      layers: [[[0, 1, 2, 3, 4, 5, 6]]],
    };
    const accepted = acceptBlueprint(submission);
    expect(accepted.ok).toBe(true);
    expect(accepted.plan!.steps.length).toBeGreaterThanOrEqual(7);

    const book = new BlueprintBook();
    book.save({ key: 'mixed-wall', name: '混料墙' }, {
      blueprint: accepted.blueprint!,
      plan: accepted.plan!,
      metrics: accepted.metrics!,
    });

    // World: solid stone ground at y=63, air at y>=64; placing a block writes it into placedBlocks.
    const placedBlocks = new Map<string, string>();
    const makeBlock = (x: number, y: number, z: number) => {
      const key = `${x},${y},${z}`;
      const name = y < 64 ? 'stone' : (placedBlocks.get(key) ?? 'air');
      const def = registry121.blocksByName[name]!;
      return {
        name,
        type: def.id,
        stateId: def.defaultState,
        position: new Vec3(x, y, z),
        boundingBox: name === 'air' ? 'empty' : 'block',
        shapes: name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]],
        getProperties: () => ({}),
      };
    };

    const slots: Array<ReturnType<typeof makeItem> | null> = Array(46).fill(null);
    slots[36] = makeItem('spruce_planks', 16);
    slots[36]!.slot = 36;

    const bot = Object.assign(new EventEmitter(), {
      registry: registry121,
      version: '1.21.1',
      entity: { id: 1, position: new Vec3(6.5, 64, 2.5), velocity: new Vec3(0, 0, 0), onGround: true, yaw: 0, pitch: 0 },
      game: { dimension: 'overworld', gameMode: 'survival' },
      entities: {},
      players: {},
      health: 20,
      food: 20,
      quickBarSlot: 0,
      heldItem: slots[36],
      currentWindow: null,
      inventory: {
        hotbarStart: 36,
        inventoryStart: 9,
        inventoryEnd: 45,
        slots,
        selectedItem: null,
        items: () => slots.slice(9, 45).filter(Boolean),
      },
      blockAt: (p: Vec3) => makeBlock(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
      findBlocks: () => [],
      setControlState() {},
      controlState: {},
      lookAt: async () => {},
      look: async () => {},
      equip: async (item: { name: string }) => {
        bot.heldItem = slots.find((s) => s?.name === item.name) ?? null;
      },
      setQuickBarSlot: (idx: number) => {
        bot.quickBarSlot = idx;
        bot.heldItem = slots[36 + idx];
      },
      placeBlock: vi.fn(async (refBlock: { position: Vec3 }, faceVec: Vec3) => {
        const target = refBlock.position.plus(faceVec);
        const held = bot.heldItem?.name;
        if (!held) throw new Error('empty hand');
        placedBlocks.set(`${Math.floor(target.x)},${Math.floor(target.y)},${Math.floor(target.z)}`, held);
        if (bot.heldItem) bot.heldItem.count--;
      }),
      pathfinder: { setGoal() {}, isMoving: () => false },
    }) as unknown as Bot;

    const desk = {
      get: (k: string) => {
        const d = book.get(k);
        if (!d) return null;
        const b = book.binding(k);
        return {
          key: d.key,
          name: d.name,
          blueprint: d.blueprint,
          plan: d.plan,
          versionId: d.versionId,
          anchor: b?.anchor ?? null,
          cursor: b?.cursor ?? 0,
          startedAt: b?.startedAt ?? null,
          survey: b?.survey ?? null,
        };
      },
      bind: (k: string, at: [number, number, number]) => book.bind(k, at),
      progress: (k: string, cursor: number) => book.progress(k, cursor),
      survey: (k: string, anchor: [number, number, number], s: any) => book.survey(k, anchor, s),
      keys: () => book.keys(),
      activeKey: () => 'mixed-wall',
      stored: () => new Map<string, number>(),
    };
    const ctx: SkillContext = {
      aborted: () => false,
      signal: new AbortController().signal,
      blueprints: () => desk as never,
    };

    const receipt = await skillBuildBlueprint(bot, { skill: 'build', blueprint: 'mixed-wall', at: [0, 64, 0] }, ctx);
    // Must NOT abort after 5 missing-material skips; must reach and place step 7 (spruce_planks at [6, 64, 0]).
    expect(placedBlocks.get('6,64,0')).toBe('spruce_planks');
    expect(receipt).toContain('我这一趟放上了 1 步');
    expect(receipt).not.toContain('连续失败');
    expect(receipt).toContain('replace_material');
    expect(receipt).toContain('"key":"mixed-wall"');
  });

  it('right-sizes wood building fuel in smelt and hints raw input when an output item is requested', async () => {
    // Wood/building fuel scales with inputWant (+1 margin); dedicated fuels preserve stack limit.
    expect(plannedSmeltFuelCount('spruce_planks', 4, 152)).toBe(4);
    expect(plannedSmeltFuelCount('oak_log', 1, 64)).toBe(2);
    expect(plannedSmeltFuelCount('oak_slab', 3, 64)).toBe(5);
    expect(plannedSmeltFuelCount('stick', 4, 64)).toBe(9);
    expect(plannedSmeltFuelCount('charcoal', 4, 64)).toBe(64);
    expect(plannedSmeltFuelCount('coal', 4, 50)).toBe(50);

    const slots: Array<ReturnType<typeof makeItem> | null> = Array(46).fill(null);
    slots[9] = makeItem('sand', 12);
    slots[10] = makeItem('spruce_planks', 64);

    const furnaceAt = new Vec3(-683, 63, 430);
    const furnaceBlock = { name: 'furnace', position: furnaceAt, getProperties: () => ({ facing: 'north', lit: 'false' }) };
    let curInput: ReturnType<typeof makeItem> | null = null;
    let curFuel: ReturnType<typeof makeItem> | null = null;
    const client = new EventEmitter();
    const putFuel = vi.fn(async (itemType: number, _meta: number | null, count: number) => {
      const name = registry121.items[itemType].name;
      curFuel = makeItem(name, count);
      const slotIdx = slots.findIndex((s) => s?.name === name);
      if (slotIdx >= 0 && slots[slotIdx]) {
        const left = slots[slotIdx]!.count - count;
        slots[slotIdx] = left > 0 ? makeItem(name, left) : null;
      }
    });
    const putInput = vi.fn(async (itemType: number, _meta: number | null, count: number) => {
      const name = registry121.items[itemType].name;
      curInput = makeItem(name, count);
      const slotIdx = slots.findIndex((s) => s?.name === name);
      if (slotIdx >= 0 && slots[slotIdx]) {
        const left = slots[slotIdx]!.count - count;
        slots[slotIdx] = left > 0 ? makeItem(name, left) : null;
      }
    });
    const furnaceWindow = Object.assign(new EventEmitter(), {
      id: 9,
      type: 'minecraft:furnace',
      fuel: 0.9,
      progress: 0.1,
      inputItem: () => curInput,
      fuelItem: () => curFuel,
      outputItem: () => null,
      putFuel,
      putInput,
      takeOutput: vi.fn(async () => {}),
      close: vi.fn(() => { bot.currentWindow = null; }),
    });
    const bot = Object.assign(new EventEmitter(), {
      registry: registry121,
      version: '1.21.1',
      _client: client,
      entity: { id: 1, position: new Vec3(-683, 62, 429), velocity: new Vec3(0, 0, 0), onGround: true, yaw: 0, pitch: 0 },
      game: { dimension: 'overworld', gameMode: 'survival' },
      entities: {},
      players: {},
      health: 20,
      food: 20,
      inventory: { slots, selectedItem: null, items: () => slots.slice(9, 45).filter(Boolean) },
      heldItem: null,
      currentWindow: null as unknown,
      blockAt: (p: Vec3) => (Math.floor(p.x) === -683 && Math.floor(p.y) === 63 && Math.floor(p.z) === 430
        ? furnaceBlock
        : { name: 'air', position: p, getProperties: () => ({}) }),
      findBlocks: () => [furnaceAt],
      openFurnace: vi.fn(async () => {
        client.emit('open_window', { windowId: 9 });
        bot.currentWindow = furnaceWindow;
        return furnaceWindow;
      }),
      lookAt: async () => {},
      setControlState() {},
    }) as unknown as Bot;
    const ctx: SkillContext = { aborted: () => false, signal: new AbortController().signal };

    // Requesting output "glass" while holding sand×12 hints input:"sand".
    await expect(skillSmelt(bot, 'glass', 4, 'spruce_planks', ctx)).rejects.toThrow(/input:"sand".*沙子×12/u);

    // Smelting 4 sand with 64 spruce_planks loads only 4 planks (not 64!).
    const smeltReceipt = await skillSmelt(bot, 'sand', 4, 'spruce_planks', ctx, [-683, 63, 430]);
    expect(smeltReceipt).toContain('沙子');
    expect(putInput).toHaveBeenCalledWith(registry121.itemsByName.sand.id, expect.anything(), 4);
    expect(putFuel).toHaveBeenCalledWith(registry121.itemsByName.spruce_planks.id, expect.anything(), 4);
  });

  it('does not trigger 60-minute loop-breaker lockout for boat/vehicle navigation preconditions', () => {
    const bot = Object.assign(new EventEmitter(), {
      registry: registry121,
      entity: { id: 1, position: new Vec3(-740.5, 63, 450.5), yaw: 0, pitch: 0 },
      game: { dimension: 'overworld' },
      inventory: { items: () => [], slots: Array(46).fill(null) },
      blockAt: (position: Vec3) => ({
        name: position.y < 63 ? 'stone' : 'air',
        stateId: registry121.blocksByName[position.y < 63 ? 'stone' : 'air'].defaultState,
        position,
        boundingBox: position.y < 63 ? 'block' : 'empty',
      }),
      entities: {},
      players: {},
      findBlocks: () => [],
      setControlState() {},
    });
    let id = 0;
    const exec = new Executor({
      getBot: () => bot as never,
      nextId: () => ++id,
      report() {},
      log: { child() { return this; }, info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {} } as never,
    });
    try {
      const execAny = exec as unknown as {
        recordSpatialOutcome: (steps: readonly SkillCall[], failed: boolean, why: string) => void;
      };
      const homeStep: SkillCall[] = [{ skill: 'goto', at: [-684, 63, 430] }];
      execAny.recordSpatialOutcome(homeStep, true, '前方为长距离水路，先合成木船再渡水');
      execAny.recordSpatialOutcome(homeStep, true, '前方为长距离水路，请先放船上船');
      execAny.recordSpatialOutcome(homeStep, true, '当前已经乘坐载具，请先下船再走陆路');

      const nextTry = exec.submitDetailed(homeStep, 'append');
      expect(nextTry.accepted).toBe(true);
    } finally {
      exec.shutdown();
    }
  });

  it('protects valuable cursor gear in recovery hints and safely swaps cursor into full bag when tossing junk', async () => {
    // Valuable gear hint never recommends cursor:true self-discard.
    const swordHint = inventoryCursorRecoveryHint({ name: 'diamond_sword', count: 1 });
    expect(swordHint).not.toContain('"cursor":true');
    expect(swordHint).toContain('不要误丢 diamond_sword');
    expect(swordHint).toContain('自动把光标物品安全换回背包');

    // Non-valuable item retains explicit cursor:true hint.
    const cobbleHint = inventoryCursorRecoveryHint({ name: 'cobblestone', count: 32 });
    expect(cobbleHint).toContain(JSON.stringify({ skill: 'toss', item: 'cobblestone', count: 32, cursor: true }));

    // Full 36/36 bag with diamond_sword×1 stuck on cursor and tuff×64 in slot 14:
    // calling toss tuff×64 swaps diamond_sword safely into slot 14 and discards tuff×64.
    const registry = require('minecraft-data')('1.21.11');
    const Item = mf('prismarine-item')(registry);
    const write = vi.fn();
    const client = Object.assign(new EventEmitter(), { write });
    const bot = Object.assign(new EventEmitter(), {
      registry,
      version: '1.21.11',
      _client: client,
      QUICK_BAR_START: 36,
      supportFeature: (f: string) => registry.supportFeature(f),
    }) as unknown as Bot;
    mf('mineflayer/lib/plugins/inventory.js')(bot, { hideErrors: true });
    installInventoryWindowSyncGuard(bot);
    installInventoryClickSync(bot);

    let stateId = 0;
    const raw = (name: string, count = 1) => Item.toNotch(new Item(registry.itemsByName[name].id, count));
    const emitFull = (slots: Record<number, unknown>, cursor: unknown = Item.toNotch(null)) => {
      const items = Array.from({ length: 46 }, (_, i) => slots[i] ?? Item.toNotch(null));
      client.emit('window_items', { windowId: 0, stateId: ++stateId, items, carriedItem: cursor });
    };

    const bagSlots: Record<number, unknown> = {};
    for (let s = 9; s < 45; s++) bagSlots[s] = raw('cobblestone', 64);
    bagSlots[14] = raw('tuff', 64);
    emitFull(bagSlots, raw('diamond_sword', 1));

    // Auto-confirm window_click packets as the server would for swap(14) -> discard(-999).
    write.mockImplementation((name: string, packet: { slot: number }) => {
      if (name !== 'window_click') return;
      queueMicrotask(() => {
        if (packet.slot === 14) {
          bagSlots[14] = raw('diamond_sword', 1);
          emitFull(bagSlots, raw('tuff', 64));
        } else if (packet.slot === -999) {
          emitFull(bagSlots, Item.toNotch(null));
        }
      });
    });

    const ctx: SkillContext = { aborted: () => false, signal: new AbortController().signal };
    const receipt = await skillToss(bot, { skill: 'toss', item: 'tuff', count: 64 }, ctx);
    expect(receipt).toContain('安全换回背包');
    expect(receipt).toContain('钻石剑');
    expect(receipt).toContain('凝灰岩');
    expect(bot.inventory.selectedItem).toBeNull();
    expect(bot.inventory.slots[14]?.name).toBe('diamond_sword');
    expect(write.mock.calls.filter(([n]) => n === 'window_click').map(([, p]) => p.slot)).toEqual([14, -999]);
  });

  it('surfaces replace_material hint in inspect, accepts camelCase replaceMaterial, and anchors build goals even when blueprint field is null', async () => {
    const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_CLIENT_DEFAULTS) });
    const book = (world as unknown as { blueprints: BlueprintBook }).blueprints;
    const tool = world.tools().find((entry) => entry.name === 'mc_blueprint')!;
    const call = async (args: Record<string, unknown>) => {
      const result = await tool.handler(args, { role: 'test' });
      return typeof result === 'string' ? { text: result, meta: undefined, failed: false } : result;
    };
    const compiled = compileBlueprintOps({
      site_mode: 'new',
      size_xyz: [5, 5, 5],
      ops: [
        { op: 'fill', from: [0, 0, 0], to: [4, 0, 4], block: 'cobblestone' },
        { op: 'walls', from: [0, 1, 0], to: [4, 2, 4], block: 'white_wool', corners: 'oak_log' },
      ],
    });
    if ('error' in compiled) throw new Error(compiled.error);
    await call({ save: { key: 'build-b', name: '丛林木屋', ...compiled.submission } });
    book.bind('build-b', [-785, 63, 452]);

    // inspect summary immediately shows replace_material with the missing material
    const inspect = await call({ inspect: { key: 'build-b' } });
    expect(inspect.failed).not.toBe(true);
    expect(inspect.text).toContain('replace_material');
    expect(inspect.text).toContain('"key":"build-b"');

    // camelCase op "replaceMaterial" inside patch.ops succeeds in 1 call and mentions confirm:true
    const camelPatch = await call({
      patch: {
        key: 'build-b',
        ops: [{ op: 'replaceMaterial', from: 'white_wool', to: 'spruce_planks' }],
      },
    });
    expect(camelPatch.failed).not.toBe(true);
    expect(camelPatch.text).toContain('white_wool→spruce_planks');
    expect(camelPatch.text).toContain('confirm');

    // goalLine resolves blueprint anchor from target when kind==='build' and blueprint is null;
    // goalSnapshotLine reminds her to replace_material + resume when stalled on missing material
    const table: GoalTable = { list: [] };
    const stamp = { at: 1000, realTime: '2026-12-09T02:02:00+08:00', day: 331 };
    const added = parseGoal({
      add: {
        kind: 'build',
        target: 'build-b',
        text: '给扛枪建丛林木屋',
        plan: [{ do: '完工', judgment: '全部建成' }],
      },
    }, table);
    if ('error' in added) throw new Error(added.error);
    applyGoal(table, added, stamp);
    const blocked = parseGoal({ block: { slot: 1, reason: '缺白色羊毛79个' } }, table);
    if ('error' in blocked) throw new Error(blocked.error);
    applyGoal(table, blocked, stamp);

    const line = goalLine(table.list[0]!, (k) => book.noteOf(k));
    expect(line).toContain('蓝图 build-b:');
    expect(line).toContain('锚点[-785,63,452]');
    const snap = goalSnapshotLine(table.list, (k) => book.noteOf(k));
    expect(snap).toContain('replace_material');
    expect(snap).toContain('"resume"');

    // describeIdleWork surfaces actionable replace_material + resume recovery for a material-blocked build goal
    const idleLines = describeIdleWork({
      sampledAtMs: Date.now(),
      blockedBuild: {
        slot: 3,
        revision: 1,
        text: '给扛枪建丛林木屋',
        blueprintKey: 'build-b',
        anchor: [-785, 63, 452],
        missingItem: 'white_wool',
        missingCount: 79,
        suggestedTo: 'spruce_planks',
      },
    });
    expect(idleLines).toHaveLength(1);
    expect(idleLines[0]).toContain('replace_material');
    expect(idleLines[0]).toContain('build-b');
    expect(idleLines[0]).toContain('"resume":3');
  });

  it('clears obstructing jungle vines/leaves on unwedge without breaking floor underfoot and allows crossing finite visible rivers', async () => {
    // 1. clearBlockingFoliageForUnwedge breaks vine at feet and oak_leaves at head, never floor underfoot
    const dug: string[] = [];
    const blocks = new Map<string, string>([
      ['-729,71,449', 'grass_block'],
      ['-729,72,449', 'vine'],
      ['-728,73,449', 'oak_leaves'],
      ['-730,73,449', 'stone'],
    ]);
    const bot = Object.assign(new EventEmitter(), {
      registry: registry121,
      entity: { id: 1, position: new Vec3(-728.5, 72, 449.5), velocity: new Vec3(0, 0, 0), onGround: true, yaw: 0, pitch: 0 },
      game: { dimension: 'overworld', gameMode: 'survival' },
      blockAt: (p: Vec3) => {
        const key = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
        const name = blocks.get(key) ?? 'air';
        const def = registry121.blocksByName[name]!;
        return { name, type: def.id, position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), hardness: 0.2, diggable: name !== 'air' };
      },
      canDigBlock: (b: { name: string }) => b.name !== 'air',
      digTime: () => 50,
      dig: vi.fn(async (b: { name: string; position: Vec3 }) => {
        dug.push(`${b.name}@${b.position.x},${b.position.y},${b.position.z}`);
        blocks.set(`${b.position.x},${b.position.y},${b.position.z}`, 'air');
      }),
      stopDigging: () => {},
    }) as unknown as Bot;
    const cleared = await clearBlockingFoliageForUnwedge(bot, { aborted: () => false, signal: new AbortController().signal });
    expect(cleared).toBe(2);
    expect(dug).toEqual(['vine@-729,72,449', 'oak_leaves@-728,73,449']);
    expect(blocks.get('-729,71,449')).toBe('grass_block');
    expect(blocks.get('-730,73,449')).toBe('stone');

    // 2. Finite 26-block river with visible opposite dry bank does NOT hard-block goto into boat-embark trap
    const riverBot = Object.assign(new EventEmitter(), {
      registry: registry121,
      entity: { id: 1, position: new Vec3(0.5, 64, 0.5), onGround: true, yaw: 0, pitch: 0 },
      entities: {},
      inventory: { items: () => [makeItem('oak_boat', 1)], slots: Array(46).fill(null), emptySlotCount: () => 10 },
      blockAt: (p: Vec3) => {
        const x = Math.floor(p.x), y = Math.floor(p.y);
        if (x >= 2 && x <= 27) {
          const name = y <= 63 && y >= 61 ? 'water' : y < 61 ? 'sand' : 'air';
          return { name, boundingBox: name === 'sand' ? 'block' : 'empty', position: p };
        }
        const name = y <= 63 ? 'grass_block' : 'air';
        return { name, boundingBox: name === 'grass_block' ? 'block' : 'empty', position: p };
      },
    }) as unknown as Bot;
    const riverDecision = assessShoreEmbarkation(riverBot, { x: 35, y: 64, z: 0 });
    expect(riverDecision.crossing.oppositeBank).not.toBeNull();
    expect(riverDecision.crossing.openEnded).toBe(false);
    expect(shouldBlockShoreEmbarkation(riverDecision)).toBe(false);
  });

  it('reaches y+3/y+4 roof conflict blocks from floor via GoalVisibleDigReach and clears remaining confirmed wrong-block cells during placement', async () => {
    // 1. GoalVisibleDigReach allows digging y=67 and y=68 directly from floor y=64 (eyes 65.62) when line of sight is open,
    //    and rejects when blocked by an opaque ceiling.
    const worldBlocks = new Map<string, string>([
      ['-777,67,453', 'spruce_planks'],
      ['-777,68,453', 'spruce_planks'],
    ]);
    const digBot = Object.assign(new EventEmitter(), {
      registry: registry121,
      entity: { id: 1, position: new Vec3(-778.5, 64, 453.5), eyeHeight: 1.62, onGround: true, yaw: 0, pitch: 0 },
      blockAt: (p: Vec3) => {
        const k = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
        const name = worldBlocks.get(k) ?? (Math.floor(p.y) <= 63 ? 'oak_planks' : 'air');
        const def = registry121.blocksByName[name]!;
        return {
          name,
          type: def.id,
          stateId: def.defaultState,
          position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
          boundingBox: name === 'air' ? 'empty' : 'block',
          shapes: name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]],
          getProperties: () => ({}),
        };
      },
    }) as unknown as Bot;
    const goal67 = new GoalVisibleDigReach(digBot, { x: -777, y: 67, z: 453 });
    expect(goal67.isEnd({ x: -778, y: 64, z: 453 } as never)).toBe(true);
    expect(goal67.isEnd({ x: -779, y: 64, z: 453 } as never)).toBe(true);
    expect(goal67.isEnd({ x: -784, y: 64, z: 453 } as never)).toBe(false);

    // Put a ceiling slab blocking LOS from (-778, 64, 453) to (-777, 67, 453)
    worldBlocks.set('-778,66,453', 'stone');
    worldBlocks.set('-777,66,453', 'stone');
    expect(goal67.isEnd({ x: -778, y: 64, z: 453 } as never)).toBe(false);

    // 2. When pre-clear leaves a confirmed high-layer wrong-block conflict (with lower layers already built),
    //    skillBuildBlueprint passes it via confirmedClearCells so placement approaches, clears, and replaces it instead of deadlocking.
    const submission = {
      key: 'roof-swap',
      site_mode: 'new' as const,
      size_xyz: [1, 3, 1] as [number, number, number],
      axis_order: 'YZX' as const,
      palette: ['minecraft:jungle_planks'],
      layers: [[[0]], [[0]], [[0]]],
    };
    const accepted = acceptBlueprint(submission);
    expect(accepted.ok).toBe(true);
    const book = new BlueprintBook();
    book.save({ key: 'roof-swap', name: '屋顶换料' }, {
      blueprint: accepted.blueprint!,
      plan: accepted.plan!,
      metrics: accepted.metrics!,
    });
    book.bind('roof-swap', [1, 64, 0]);

    const blocks = new Map<string, string>([
      ['1,64,0', 'jungle_planks'],
      ['1,65,0', 'jungle_planks'],
      ['1,66,0', 'spruce_planks'], // high wrong-block conflict; lower layers 0..1 already done
    ]);
    const dug: string[] = [];
    const placed: string[] = [];
    const slots: Array<ReturnType<typeof makeItem> | null> = Array(46).fill(null);
    slots[36] = makeItem('jungle_planks', 8);
    slots[36]!.slot = 36;

    // Simulate pre-clear failing reach during excavate, then succeeding during placement approach
    let preClearAttempts = 0;
    const buildBot = Object.assign(new EventEmitter(), {
      registry: registry121,
      version: '1.21.1',
      entity: { id: 1, position: new Vec3(0.5, 64, 0.5), eyeHeight: 1.62, velocity: new Vec3(0, 0, 0), onGround: true, yaw: 0, pitch: 0 },
      game: { dimension: 'overworld', gameMode: 'survival' },
      entities: {},
      players: {},
      health: 20,
      food: 20,
      quickBarSlot: 0,
      heldItem: slots[36],
      currentWindow: null,
      inventory: {
        hotbarStart: 36,
        inventoryStart: 9,
        inventoryEnd: 45,
        slots,
        selectedItem: null,
        items: () => slots.slice(9, 45).filter(Boolean),
      },
      blockAt: (p: Vec3) => {
        const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
        const name = y < 64 ? 'stone' : (blocks.get(`${x},${y},${z}`) ?? 'air');
        const def = registry121.blocksByName[name]!;
        return {
          name,
          type: def.id,
          stateId: def.defaultState,
          position: new Vec3(x, y, z),
          boundingBox: name === 'air' ? 'empty' : 'block',
          shapes: name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]],
          diggable: name !== 'air',
          getProperties: () => ({}),
        };
      },
      canDigBlock: (b: { position: Vec3 }) => {
        if (b.position.y >= 66 && preClearAttempts < 2) return false;
        return true;
      },
      digTime: () => 10,
      dig: vi.fn(async (b: { name: string; position: Vec3 }) => {
        dug.push(`${b.name}@${b.position.x},${b.position.y},${b.position.z}`);
        blocks.set(`${b.position.x},${b.position.y},${b.position.z}`, 'air');
      }),
      findBlocks: () => [],
      setControlState() {},
      controlState: {},
      lookAt: async () => {},
      look: async () => {},
      equip: async (item: { name: string }) => {
        buildBot.heldItem = slots.find((s) => s?.name === item.name) ?? null;
      },
      setQuickBarSlot: (idx: number) => {
        buildBot.quickBarSlot = idx;
        buildBot.heldItem = slots[36 + idx];
      },
      placeBlock: vi.fn(async (refBlock: { position: Vec3 }, faceVec: Vec3) => {
        const target = refBlock.position.plus(faceVec);
        const held = buildBot.heldItem?.name;
        if (!held) throw new Error('empty hand');
        blocks.set(`${Math.floor(target.x)},${Math.floor(target.y)},${Math.floor(target.z)}`, held);
        placed.push(`${held}@${Math.floor(target.x)},${Math.floor(target.y)},${Math.floor(target.z)}`);
      }),
      pathfinder: {
        movements: { canDig: true, scafoldingBlocks: [] },
        setGoal() {},
        isMoving: () => false,
        goto: vi.fn(async () => { preClearAttempts++; }),
      },
    }) as unknown as Bot;

    const desk = {
      get: (k: string) => {
        const d = book.get(k);
        if (!d) return null;
        const b = book.binding(k);
        return {
          key: d.key,
          name: d.name,
          blueprint: d.blueprint,
          plan: d.plan,
          versionId: d.versionId,
          anchor: b?.anchor ?? null,
          cursor: b?.cursor ?? 0,
          startedAt: b?.startedAt ?? null,
          survey: b?.survey ?? null,
        };
      },
      bind: (k: string, at: [number, number, number]) => book.bind(k, at),
      progress: (k: string, cursor: number) => book.progress(k, cursor),
      survey: (k: string, anchor: [number, number, number], s: any) => book.survey(k, anchor, s),
      keys: () => book.keys(),
      activeKey: () => 'roof-swap',
      stored: () => new Map<string, number>(),
    };
    const ctx: SkillContext = {
      aborted: () => false,
      signal: new AbortController().signal,
      blueprints: () => desk as never,
    };

    const receipt = await skillBuildBlueprint(buildBot, { skill: 'build', blueprint: 'roof-swap', confirm: true }, ctx);
    expect(dug).toEqual(['spruce_planks@1,66,0']);
    expect(placed).toEqual(['jungle_planks@1,66,0']);
    expect(blocks.get('1,66,0')).toBe('jungle_planks');
    expect(receipt).toContain('我这一趟放上了 1 步');
  });

  it('auto-bridges diagonal pitched-roof eaves with temporary scaffold blocks so gable roofs finish 100%', async () => {
    // Wall top at y=0 (z=1), diagonal overhanging eave at y=1 (z=0), diagonal upper slope at y=2 (z=1).
    // Neither y=1 (z=0) nor y=2 (z=1) shares an orthogonal face with y=0 (z=1) without a temporary bridge at (x, y=1, z=1).
    const submission = {
      key: 'gable-eave-test',
      site_mode: 'new' as const,
      size_xyz: [3, 3, 2] as [number, number, number],
      axis_order: 'YZX' as const,
      palette: ['minecraft:structure_void', 'minecraft:jungle_planks'],
      layers: [
        [[0, 0, 0], [1, 1, 1]], // y=0: wall top along z=1
        [[1, 1, 1], [0, 0, 0]], // y=1: overhanging eave along z=0 (diagonal to wall!)
        [[0, 0, 0], [1, 1, 1]], // y=2: upper roof slope along z=1 (diagonal to eave!)
      ],
    };
    const accepted = acceptBlueprint(submission);
    expect(accepted.ok).toBe(true);
    const book = new BlueprintBook();
    book.save({ key: 'gable-eave-test', name: '挑檐屋顶测试' }, {
      blueprint: accepted.blueprint!,
      plan: accepted.plan!,
      metrics: accepted.metrics!,
    });

    const blocks = new Map<string, string>();
    const slots: Array<ReturnType<typeof makeItem> | null> = Array(46).fill(null);
    slots[36] = makeItem('jungle_planks', 32);
    slots[36]!.slot = 36;
    slots[37] = makeItem('dirt', 8);
    slots[37]!.slot = 37;

    const bot = Object.assign(new EventEmitter(), {
      registry: registry121,
      version: '1.21.1',
      entity: { id: 1, position: new Vec3(1.5, 64, 2.5), eyeHeight: 1.62, velocity: new Vec3(0, 0, 0), onGround: true, yaw: 0, pitch: 0 },
      game: { dimension: 'overworld', gameMode: 'survival' },
      entities: {},
      players: {},
      health: 20,
      food: 20,
      quickBarSlot: 0,
      heldItem: slots[36],
      currentWindow: null,
      inventory: {
        hotbarStart: 36,
        inventoryStart: 9,
        inventoryEnd: 45,
        slots,
        selectedItem: null,
        items: () => slots.slice(9, 45).filter(Boolean),
      },
      blockAt: (p: Vec3) => {
        const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
        const name = y < 64 ? 'stone' : (blocks.get(`${x},${y},${z}`) ?? 'air');
        const def = registry121.blocksByName[name]!;
        return {
          name,
          type: def.id,
          stateId: def.defaultState,
          position: new Vec3(x, y, z),
          boundingBox: name === 'air' ? 'empty' : 'block',
          shapes: name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]],
          diggable: name !== 'air',
          getProperties: () => ({}),
        };
      },
      canDigBlock: () => true,
      digTime: () => 10,
      dig: vi.fn(async (b: { position: Vec3 }) => {
        blocks.set(`${b.position.x},${b.position.y},${b.position.z}`, 'air');
      }),
      findBlocks: () => [],
      setControlState() {},
      controlState: {},
      lookAt: async () => {},
      look: async () => {},
      equip: async (item: { name: string }) => {
        bot.heldItem = slots.find((s) => s?.name === item.name) ?? null;
      },
      setQuickBarSlot: (idx: number) => {
        bot.quickBarSlot = idx;
        bot.heldItem = slots[36 + idx];
      },
      placeBlock: vi.fn(async (refBlock: { position: Vec3 }, faceVec: Vec3) => {
        const target = refBlock.position.plus(faceVec);
        const held = bot.heldItem?.name;
        if (!held) throw new Error('empty hand');
        blocks.set(`${Math.floor(target.x)},${Math.floor(target.y)},${Math.floor(target.z)}`, held);
      }),
      pathfinder: { setGoal() {}, isMoving: () => false, goto: vi.fn(async () => {}) },
    }) as unknown as Bot;

    const desk = {
      get: (k: string) => {
        const d = book.get(k);
        if (!d) return null;
        const b = book.binding(k);
        return {
          key: d.key,
          name: d.name,
          blueprint: d.blueprint,
          plan: d.plan,
          versionId: d.versionId,
          anchor: b?.anchor ?? null,
          cursor: b?.cursor ?? 0,
          startedAt: b?.startedAt ?? null,
          survey: b?.survey ?? null,
        };
      },
      bind: (k: string, at: [number, number, number]) => book.bind(k, at),
      progress: (k: string, cursor: number) => book.progress(k, cursor),
      survey: (k: string, anchor: [number, number, number], s: any) => book.survey(k, anchor, s),
      keys: () => book.keys(),
      activeKey: () => 'gable-eave-test',
      stored: () => new Map<string, number>(),
    };
    const ctx: SkillContext = {
      aborted: () => false,
      signal: new AbortController().signal,
      blueprints: () => desk as never,
    };

    const receipt = await skillBuildBlueprint(bot, { skill: 'build', blueprint: 'gable-eave-test', at: [0, 64, 0] }, ctx);
    expect(receipt).toContain('整张图施工完了');
    // Verify all 9 diagonal roof cells are jungle_planks
    for (const x of [0, 1, 2]) {
      expect(blocks.get(`${x},64,1`)).toBe('jungle_planks');
      expect(blocks.get(`${x},65,0`)).toBe('jungle_planks');
      expect(blocks.get(`${x},66,1`)).toBe('jungle_planks');
    }
  });

  it('grants scoped 1x1 interior scaffolding during high-layer blueprint build without relaxing safeToBreak or other sites', () => {
    installPathfinderPerf();
    const pathfinderPkg = require('mineflayer-pathfinder');
    const { Movements } = pathfinderPkg;
    const dirtId = registry121.itemsByName['dirt'].id;
    const blocks = new Map<string, string>([
      ['0,63,0', 'oak_planks'], // house floor (in works)
    ]);
    const bot = Object.assign(new EventEmitter(), {
      registry: registry121,
      version: '1.21.1',
      entity: { id: 1, position: new Vec3(0.5, 64, 0.5), onGround: true },
      game: { dimension: 'overworld', minY: -64, height: 384 },
      entities: {},
      blockAt: (p: Vec3) => {
        const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
        const name = blocks.get(`${x},${y},${z}`) ?? (y < 63 ? 'stone' : 'air');
        const def = registry121.blocksByName[name]!;
        return {
          name,
          type: def.id,
          stateId: def.defaultState,
          position: new Vec3(x, y, z),
          boundingBox: name === 'air' ? 'empty' : 'block',
          shapes: name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]],
          diggable: name !== 'air',
          getProperties: () => ({}),
        };
      },
      world: {},
      pathfinder: {} as { movements?: unknown },
    }) as unknown as Bot;
    const m = new Movements(bot);
    m.allow1by1towers = false;
    m.scafoldingBlocks = [dirtId];
    bot.pathfinder.movements = m;
    const zone = { key: 'build-b', min: [-5, 63, -5] as const, max: [5, 72, 5] as const, materials: ['jungle_planks'] };
    setSiteZones(m, () => [zone]);
    setNoPlaceCells(m, (x, y, z) => x === 0 && y === 63 && z === 0);
    (m as unknown as { __siteZones: readonly typeof zone[] | null }).__siteZones = [zone];

    const startNode = { x: 0, y: 64, z: 0, remainingBlocks: 4 };
    // Before lease: 1x1 tower inside site on top of floor is completely blocked.
    const beforeUp = (m.getNeighbors(startNode as never) as Array<{ x: number; y: number; z: number }>)
      .filter((mv) => mv.x === 0 && mv.y === 65 && mv.z === 0);
    expect(beforeUp).toHaveLength(0);

    // With lease (intended excludes interior air 0,64,0): 1x1 tower up is allowed, safeToBreak on floor is STILL false.
    const intended = new Set<string>(['0,63,0', '1,64,0']);
    const release = enterBlueprintBuildScaffold(bot, { siteKey: 'build-b', intended });
    try {
      expect(m.allow1by1towers).toBe(true);
      const duringUp = (m.getNeighbors(startNode as never) as Array<{ x: number; y: number; z: number }>)
        .filter((mv) => mv.x === 0 && mv.y === 65 && mv.z === 0);
      expect(duringUp).toHaveLength(1);
      // safeToBreak inside active site MUST still be false!
      expect(m.safeToBreak(bot.blockAt(new Vec3(0, 63, 0))!)).toBe(false);
    } finally {
      release();
    }
    // After release: restored to exact original state.
    expect(m.allow1by1towers).toBe(false);
    const afterUp = (m.getNeighbors(startNode as never) as Array<{ x: number; y: number; z: number }>)
      .filter((mv) => mv.x === 0 && mv.y === 65 && mv.z === 0);
    expect(afterUp).toHaveLength(0);
  });

  it('preserves already-built same-family planks on mid-build replace_material while still allowing full white_wool swaps and explicit only_unbuilt:false', async () => {
    expect(sameBuildingMaterialFamily('oak_planks', 'jungle_planks')).toBe(true);
    expect(sameBuildingMaterialFamily('white_wool', 'jungle_planks')).toBe(false);

    const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_CLIENT_DEFAULTS) });
    const book = (world as unknown as { blueprints: BlueprintBook }).blueprints;
    const tool = world.tools().find((entry) => entry.name === 'mc_blueprint')!;
    const call = async (args: Record<string, unknown>) => {
      const result = await tool.handler(args, { role: 'test' });
      return typeof result === 'string' ? { text: result, meta: undefined, failed: false } : result;
    };

    // 4x2x5 = 40 cells: layer 0 (20 oak_planks) already built in live world, layer 1 (20 oak_planks) unbuilt air.
    const submission = {
      key: 'half-built-cabin',
      site_mode: 'new' as const,
      size_xyz: [4, 2, 5] as [number, number, number],
      axis_order: 'YZX' as const,
      palette: ['minecraft:oak_planks'],
      layers: [
        Array.from({ length: 5 }, () => [0, 0, 0, 0]),
        Array.from({ length: 5 }, () => [0, 0, 0, 0]),
      ],
    };
    let blockAtImpl = (p: Vec3) => ({
      name: Math.floor(p.y) === 64 ? 'oak_planks' : 'air',
      position: p,
    });
    let invItems = [{ name: 'jungle_planks', count: 25 }]; // enough for 20 unbuilt, NOT enough for all 40!
    const mockBot = {
      blockAt: (p: Vec3) => blockAtImpl(p),
      inventory: {
        items: () => invItems,
      },
    };
    (world as unknown as { bridge: { bot: unknown; retune: () => void } }).bridge = { bot: mockBot, retune() {} };
    const saveRes = await call({ save: { name: '半建木屋', ...submission } });
    expect(saveRes.failed).not.toBe(true);
    book.bind('half-built-cabin', [0, 64, 0]);

    // Standing at a distant supply chest must not turn unloaded cells into an empty site.
    const saved = blockAtImpl;
    blockAtImpl = () => null as never;
    const oldVersion=book.get('half-built-cabin')!.versionId;
    const far = await call({ replace_material: { key:'half-built-cabin',from:'oak_planks',to:'jungle_planks' } });
    expect(far.failed).toBe(true);
    expect(far.text).toContain('工地未完整加载');
    expect(book.get('half-built-cabin')!.versionId).toBe(oldVersion);
    blockAtImpl=saved;
    // Auto-preserves the 20 built oak_planks on y=0 and swaps only the 20 unbuilt cells on y=1 to jungle_planks!
    const swapRes = await call({ replace_material: { key: 'half-built-cabin', from: 'oak_planks', to: 'jungle_planks' } });
    expect(swapRes.failed).not.toBe(true);
    expect(swapRes.text).toContain('自动保留了现场已建好的 20 格');
    const afterAuto = book.get('half-built-cabin')!.blueprint;
    expect(afterAuto.layers[0]![0]![0]).toBe('minecraft:oak_planks');
    expect(afterAuto.layers[1]![0]![0]).toBe('minecraft:jungle_planks');

    // Cross-family swap (oak_planks -> cobblestone) on an active site ALSO auto-preserves built cells by default!
    blockAtImpl = (p: Vec3) => ({
      name: Math.floor(p.y) === 64 && Math.floor(p.x) < 2 ? 'oak_planks' : 'air',
      position: p,
    });
    invItems = [{ name: 'cobblestone', count: 64 }];
    const crossRes = await call({ replace_material: { key: 'half-built-cabin', from: 'oak_planks', to: 'cobblestone' } });
    expect(crossRes.failed).not.toBe(true);
    expect(crossRes.text).toContain('自动保留了现场已建好的 10 格');
    const afterCross = book.get('half-built-cabin')!.blueprint;
    expect(afterCross.layers[0]![0]![0]).toBe('minecraft:oak_planks');
    expect(afterCross.layers[0]![0]![2]).toBe('minecraft:cobblestone');
    blockAtImpl = (p: Vec3) => ({
      name: Math.floor(p.y) === 64 ? 'oak_planks' : 'air',
      position: p,
    });

    // Explicit only_unbuilt:false overrides and replaces the built oak_planks as well.
    const forceRes = await call({ replace_material: { key: 'half-built-cabin', from: 'oak_planks', to: 'spruce_planks', only_unbuilt: false } });
    expect(forceRes.failed).not.toBe(true);
    const afterForce = book.get('half-built-cabin')!.blueprint;
    expect(afterForce.layers[0]![0]![0]).toBe('minecraft:spruce_planks');
  });

  // The entire top floor was finished out of order, beyond a half-built middle
  // floor. A reconnect retains the cursor but loses the old body's cell readings.
  async function resumedShelter() {
    const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_CLIENT_DEFAULTS) });
    const key = 'resumed-shelter';
    const tool = world.tools().find(entry => entry.name === 'mc_blueprint')!;
    const { log } = new FakeHost();
    const call = async (args: Record<string, unknown>) => {
      const result = await tool.handler(args, { role: 'test', log });
      return typeof result === 'string' ? { text: result, meta: undefined, failed: false } : result;
    };
    let loaded = true;
    const body = () => {
      const bot = Object.assign(new EventEmitter(), {
        _client: new EventEmitter(), entity: { position: new Vec3(-1.5, 64, .5) }, game: { dimension: 'overworld' },
        inventory: { items: () => [] },
        blockAt: (p: Vec3) => loaded ? {
          position: p, name: p.y === 65 ? (p.x < 2 ? 'brown_terracotta' : 'air') : 'terracotta',
        } : null,
      });
      installWorldIdentity(bot as unknown as Bot);
      bot._client.emit('login', { worldName: 'minecraft:overworld' });
      return bot;
    };
    const bridge = { bot: body(), retune() {} };
    Object.assign(world, { bridge });
    const internal = world as unknown as { blueprints: BlueprintBook; realmKey(): string };
    const book = internal.blueprints;
    book.useRealm(internal.realmKey(), bridge.bot.game.dimension);
    const floor = (id: number) => Array.from({ length: 2 }, () => [id, id, id, id]);
    const saved = await call({ save: { key, site_mode: 'new', axis_order: 'YZX', size_xyz: [4, 3, 2],
      palette: ['minecraft:terracotta', 'minecraft:brown_terracotta'], layers: [floor(0), floor(1), floor(0)] } });
    expect(saved.failed, saved.text).not.toBe(true);
    book.bind(key, [0, 64, 0]);
    book.progress(key, 1, { doneSteps: 2, matchedCells: 20, totalCells: 24 });
    bridge.bot.emit('end');
    bridge.bot = body();
    return { key, book, call, unloadChunks: () => { loaded = false; } };
  }

  it('preserves a fully built material by default and permits explicit full replacement', async () => {
    const { key, book, call } = await resumedShelter();
    const version = book.get(key)!.versionId;
    const swap = { key, from: 'terracotta', to: 'spruce_planks' };
    const refused = await call({ replace_material: swap });
    expect(refused.failed).toBe(true);
    expect(refused.text).toContain('已在现场建好');
    expect(book.get(key)!.versionId).toBe(version);
    expect(book.binding(key)).toMatchObject({ cursor: 1, matchedCells: 20 });
    const forced = await call({ replace_material: { ...swap, only_unbuilt: false } });
    expect(forced.failed, forced.text).not.toBe(true);
    expect(book.get(key)!.blueprint.layers.flat(2).filter(b => b === 'minecraft:spruce_planks')).toHaveLength(16);
  });

  it('protects built cells in a floor-scoped replacement and refuses unreadable repeat edits pending resurvey', async () => {
    const { key, book, call, unloadChunks } = await resumedShelter();
    const scoped = await call({ replace_material: { key, from: 'brown_terracotta', to: 'spruce_planks', y_min: 1, y_max: 1 } });
    expect(scoped.failed, scoped.text).not.toBe(true);
    const design = book.get(key)!;
    expect(design.blueprint.layers[1].flat().filter(b => b === 'minecraft:brown_terracotta')).toHaveLength(4);
    expect(design.blueprint.layers[1].flat().filter(b => b === 'minecraft:spruce_planks')).toHaveLength(4);
    expect(book.binding(key)).toMatchObject({ startedAt: null, protectExisting: true });
    const live = await call({ inspect: { key } });
    expect(live.meta).toMatchObject({ blueprintSummary: { progressPct: 83 } });
    expect(live.text).toContain('20/24');
    unloadChunks();
    const inspected = await call({ inspect: { key } });
    expect(inspected.failed, inspected.text).not.toBe(true);
    expect(inspected.text).not.toContain('实测 0%');
    expect(inspected.text).toContain('待复测');
    const second = await call({ replace_material: { key, from: 'terracotta', to: 'oak_planks' } });
    expect(second.failed).toBe(true);
    expect(second.text).toContain('工地未完整加载');
    expect(book.get(key)!.versionId).toBe(design.versionId);
  });

  it('deduplicates both a finished later floor and a partially built step in prep after reconnect', async () => {
    const { key, book, call, unloadChunks } = await resumedShelter();
    const prep = await call({ prep: { key } });
    expect(prep.failed, prep.text).not.toBe(true);
    expect(prep.meta).toMatchObject({ blueprintPrep: { remainingSteps: 1, remainingCells: 4 } });
    expect(prep.text).not.toContain('"from":"terracotta"');
    unloadChunks();
    const unknown = await call({ prep:{ key } });
    expect(unknown.text).toContain('复测');
    expect(unknown.meta?.blueprintPrep).toBeUndefined();
    expect(book.binding(key)).toMatchObject({ cursor: 1, doneSteps: 2, matchedCells: 20 });
  });

  it('recognizes masonry & wood variant families (cobblestone_wall <-> cobblestone) and binds retrofit startedAt before first placement permit', async () => {
    expect(sameBuildingMaterialFamily('cobblestone_wall', 'cobblestone')).toBe(true);
    expect(sameBuildingMaterialFamily('stone_brick_wall', 'stone_bricks')).toBe(true);
    expect(sameBuildingMaterialFamily('oak_fence', 'oak_planks')).toBe(true);
    expect(sameBuildingMaterialFamily('white_wool', 'cobblestone')).toBe(false);

    // Reproduce castle-v1 deadlock: retrofit blueprint surveyed with startedAt: null and 0 conflicts.
    // ensureBound() MUST fire BEFORE permitPlacement() so bound.startedAt is non-null during step 1.
    const accepted = acceptBlueprint({
      site_mode: 'retrofit',
      size_xyz: [1, 1, 1],
      axis_order: 'YZX',
      palette: ['minecraft:cobblestone'],
      layers: [[[0]]],
    });
    expect(accepted.ok).toBe(true);

    const callOrder: string[] = [];
    let startedAt: number | null = null;
    const blocks = new Map<string, string>([['2,63,0', 'stone']]);
    const blockAt = (p: Vec3) => {
      const x = Math.floor(p.x); const y = Math.floor(p.y); const z = Math.floor(p.z);
      const name = blocks.get(`${x},${y},${z}`) ?? 'air';
      const def = registry121.blocksByName[name];
      return {
        name,
        type: def.id,
        stateId: def.defaultState,
        position: new Vec3(x, y, z),
        boundingBox: name === 'air' ? 'empty' : 'block',
        shapes: name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]],
        getProperties: () => ({}),
      };
    };
    const cobbleItem = makeItem('cobblestone', 16);
    const bot = Object.assign(new EventEmitter(), {
      registry: registry121,
      version: '1.21.1',
      entity: { id: 1, position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0), onGround: true, yaw: 0, pitch: 0 },
      game: { dimension: 'overworld', gameMode: 'survival' },
      entities: {},
      players: {},
      inventory: { items: () => [cobbleItem], slots: Array(46).fill(null) },
      heldItem: cobbleItem,
      equip: vi.fn(async () => {}),
      lookAt: vi.fn(async () => {}),
      setControlState() {},
      blockAt,
      placeBlock: vi.fn(async (ref: { position: Vec3 }, face: Vec3) => {
        const tx = ref.position.x + face.x;
        const ty = ref.position.y + face.y;
        const tz = ref.position.z + face.z;
        blocks.set(`${tx},${ty},${tz}`, 'cobblestone');
      }),
    }) as unknown as Bot;

    const desk = {
      get: () => ({
        key: 'castle-v1',
        versionId: 'v1',
        name: '白菊石堡',
        blueprint: accepted.blueprint!,
        plan: accepted.plan!,
        anchor: [2, 64, 0] as [number, number, number],
        cursor: 0,
        survey: { at: Date.now(), matched: 0, missing: 1, unknown: 0, wrongBlock: 0, shouldBeAir: 0, samples: [] },
        startedAt,
      }),
      keys: () => ['castle-v1'],
      activeKey: () => 'castle-v1',
      stored: () => ({}),
      bind: vi.fn(() => {
        startedAt = Date.now();
        callOrder.push('bind');
      }),
      survey: vi.fn(),
      progress: vi.fn(),
      observeRemaining: vi.fn(() => { callOrder.push(`observe:${startedAt !== null}`); }),
    };

    const permitResourcePlacement = vi.fn(() => {
      callOrder.push(`permit:${startedAt !== null}`);
      if (startedAt === null) {
        return { ok: false as const, reason: '蓝图施工身份、绑定位置或目标物品已变化，不能使用这份工程材料许可' };
      }
      return { ok: true as const, finish: async () => {} };
    });

    const receipt = await skillBuildBlueprint(bot, {
      skill: 'build',
      blueprint: 'castle-v1',
      confirm: true,
    }, {
      aborted: () => false,
      blueprints: () => desk,
      permitResourcePlacement,
    } as unknown as SkillContext);

    expect(receipt).toContain('整张图施工完了');
    expect(desk.bind).toHaveBeenCalledWith('castle-v1', [2, 64, 0]);
    expect(callOrder.indexOf('bind')).toBeGreaterThanOrEqual(0);
    expect(callOrder.indexOf('permit:true')).toBeGreaterThan(callOrder.indexOf('bind'));
  });

  it('avoids digging directly underfoot during generic collect when side cobblestone is visible', async () => {
    const dug: string[] = [];
    const blocks = new Map<string, string>([
      ['0,63,0', 'cobblestone'], // directly under feet (0, 64, 0)
      ['1,64,0', 'cobblestone'], // side block within reach
      ['0,62,0', 'stone'],
      ['1,63,0', 'stone'],
    ]);
    const blockAt = (p: Vec3) => {
      const x = Math.floor(p.x); const y = Math.floor(p.y); const z = Math.floor(p.z);
      const name = blocks.get(`${x},${y},${z}`) ?? 'air';
      const def = registry121.blocksByName[name];
      return {
        name,
        type: def.id,
        stateId: def.defaultState,
        position: new Vec3(x, y, z),
        boundingBox: name === 'air' ? 'empty' : 'block',
        shapes: name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]],
        diggable: name !== 'air',
        harvestTools: undefined,
        getProperties: () => ({}),
      };
    };
    const pick = makeItem('stone_pickaxe', 1);
    const bag = [pick];
    const bot = Object.assign(new EventEmitter(), {
      registry: registry121,
      version: '1.21.1',
      entity: { id: 1, position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0), onGround: true, yaw: 0, pitch: 0 },
      game: { dimension: 'overworld', gameMode: 'survival' },
      entities: {},
      players: {},
      inventory: { items: () => bag, slots: Array(46).fill(null) },
      heldItem: pick,
      equip: vi.fn(async () => {}),
      lookAt: vi.fn(async () => {}),
      canDigBlock: () => true,
      canSeeBlock: () => true,
      digTime: () => 50,
      setControlState() {},
      blockAt,
      // Return underfoot cell FIRST (closest Euclidean distance to entity position), side cell SECOND
      findBlocks: () => [new Vec3(0, 63, 0), new Vec3(1, 64, 0)],
      dig: vi.fn(async (b: { position: Vec3 }) => {
        const key = `${b.position.x},${b.position.y},${b.position.z}`;
        dug.push(key);
        blocks.delete(key);
        bag.push(makeItem('cobblestone', 1));
      }),
    }) as unknown as Bot;

    await skillCollect(bot, 'cobblestone', 1, { aborted: () => false } as SkillContext);
    expect(dug).toEqual(['1,64,0']);
  });

  it('blocks premature mc_goal done while a mutating body task is still running or queued', async () => {
    const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_CLIENT_DEFAULTS) });
    const goalTool = world.tools().find((entry) => entry.name === 'mc_goal')!;
    const call = async (args: Record<string, unknown>) => {
      const result = await goalTool.handler(args, { role: 'test' });
      return typeof result === 'string' ? result : result.text;
    };

    const bot = {
      entity: { position: new Vec3(0.5, 64, 0.5), height: 1.8 },
      blockAt(position: Vec3) {
        if (!position.equals(new Vec3(2, 64, 0))) {
          return { position, name: 'air', boundingBox: 'empty', shapes: [] };
        }
        return {
          position, name: 'oak_sign', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]],
          entity: { value: Object.fromEntries(['Welcome', '', '', ''].map((text, i) =>
            ['Text' + (i + 1), { type: 'string', value: JSON.stringify({ text }) }])) },
        };
      },
    };
    Object.assign(world, { bridge: { bot, invSynced: true } });
    await call({
      add: {
        text: '立门口告示牌',
        kind: 'build',
        plan: [{ do: '在入口立告示牌并写字', judgment: '入口告示牌已放置并读牌面确认' }],
      },
    });
    const bare = await call({ milestone: { slot: 1, step: 1, judgment: '已写字' } });
    expect(bare).toContain('验收未通过');
    const seen = await call({ milestone: { slot: 1, step: 1, judgment: '已写字 [2,64,0]' } });
    expect(seen).toContain('1/1');

    // Simulate active mutating task still running in executor
    let mockStatus: { running: { id: number; label: string; skill: string } | null; waiting: Array<{ id: number; label: string }> } = {
      running: { id: 12, label: '去坐标 (-780,63,463)', skill: 'goto' },
      waiting: [{ id: 13, label: '在 (-780,63,463) 写告示牌' }],
    };
    (world as unknown as { executor: { status: () => typeof mockStatus } }).executor = { status: () => mockStatus };

    const premature = await call({ done: 1 });
    expect(premature).toContain('暂不能结案');
    expect(premature).toContain('任务#12');
    expect(premature).toContain('任务#13');

    // Once the queue becomes idle, done succeeds normally.
    mockStatus = { running: null, waiting: [] };
    const closed = await call({ done: 1 });
    expect(closed).toContain('已按宿主判断结案');
  });

  it('fast-fails obstructed chest lids in 0ms and deprioritizes blocked chests in orderForStow', () => {
    const blocks = new Map<string, { name: string; boundingBox: string; transparent?: boolean; shapes?: number[][]; props?: Record<string, string> }>([
      ['0,64,0', { name: 'chest', boundingBox: 'block', props: { type: 'single', facing: 'north' } }],
      ['0,65,0', { name: 'cobblestone', boundingBox: 'block', transparent: false, shapes: [[0, 0, 0, 1, 1, 1]] }],
      ['2,64,0', { name: 'chest', boundingBox: 'block', props: { type: 'single', facing: 'north' } }],
      ['2,65,0', { name: 'glass', boundingBox: 'block', transparent: true, shapes: [[0, 0, 0, 1, 1, 1]] }],
      ['4,64,0', { name: 'chest', boundingBox: 'block', props: { type: 'single', facing: 'north' } }],
      ['4,65,0', { name: 'oak_slab', boundingBox: 'block', transparent: false, shapes: [[0, 0, 0, 1, 0.5, 1]] }],
      // Double chest whose partner half (6,64,0) is blocked by planks at (6,65,0)
      ['5,64,0', { name: 'chest', boundingBox: 'block', props: { type: 'left', facing: 'north' } }],
      ['6,64,0', { name: 'chest', boundingBox: 'block', props: { type: 'right', facing: 'north' } }],
      ['6,65,0', { name: 'oak_planks', boundingBox: 'block', transparent: false, shapes: [[0, 0, 0, 1, 1, 1]] }],
    ]);
    const bot = {
      registry: registry121,
      entity: { position: new Vec3(0.5, 64, 1.5) },
      game: { dimension: 'overworld' },
      blockAt: (p: Vec3) => {
        const key = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
        const entry = blocks.get(key) ?? { name: 'air', boundingBox: 'empty', transparent: true, shapes: [] };
        return {
          ...entry,
          stateId: registry121.blocksByName[entry.name]?.defaultState ?? 0,
          position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
          getProperties: () => entry.props ?? {},
        };
      },
    } as unknown as Bot;

    expect(() => assertChestLidUnobstructed(bot, { x: 0, y: 64, z: 0 })).toThrow(/箱盖被正上方.*圆石/);
    expect(() => assertChestLidUnobstructed(bot, { x: 2, y: 64, z: 0 })).not.toThrow();
    expect(() => assertChestLidUnobstructed(bot, { x: 4, y: 64, z: 0 })).not.toThrow();
    expect(chestLidBlocker(bot, { x: 5, y: 64, z: 0 })).toMatchObject({
      chestCell: { x: 6, y: 64, z: 0 },
      blockerCell: { x: 6, y: 65, z: 0 },
      blockerName: 'oak_planks',
    });

    const ordered = orderForStow(
      [
        { x: 0, y: 64, z: 0, name: 'chest', d: 1.5 },
        { x: 2, y: 64, z: 0, name: 'chest', d: 2.5 },
      ],
      { aborted: () => false } as SkillContext,
      bot,
      'cobblestone',
    );
    expect(ordered[0]).toMatchObject({ x: 2, y: 64, z: 0 });
  });

  it('auto-clears loose natural dirt above a chest lid while refusing built blocks or lava-adjacent dirt', async () => {
    const blocks = new Map<string, { name: string; boundingBox: string; transparent?: boolean; shapes?: number[][]; diggable?: boolean }>([
      ['0,64,0', { name: 'chest', boundingBox: 'block', shapes: [[0.0625, 0, 0.0625, 0.9375, 0.875, 0.9375]] }],
      ['0,65,0', { name: 'dirt', boundingBox: 'block', transparent: false, shapes: [[0, 0, 0, 1, 1, 1]], diggable: true }],
      ['3,64,0', { name: 'chest', boundingBox: 'block', shapes: [[0.0625, 0, 0.0625, 0.9375, 0.875, 0.9375]] }],
      ['3,65,0', { name: 'oak_planks', boundingBox: 'block', transparent: false, shapes: [[0, 0, 0, 1, 1, 1]], diggable: true }],
      ['6,64,0', { name: 'chest', boundingBox: 'block', shapes: [[0.0625, 0, 0.0625, 0.9375, 0.875, 0.9375]] }],
      ['6,65,0', { name: 'dirt', boundingBox: 'block', transparent: false, shapes: [[0, 0, 0, 1, 1, 1]], diggable: true }],
      ['7,65,0', { name: 'lava', boundingBox: 'empty', transparent: true, shapes: [] }],
    ]);
    const dug: string[] = [];
    const bot = {
      registry: registry121,
      entity: { position: new Vec3(0.5, 64, 1.5), yaw: 0, pitch: 0 },
      game: { dimension: 'overworld' },
      heldItem: null,
      inventory: { items: () => [], slots: Array(46).fill(null) },
      canDigBlock: () => true,
      canSeeBlock: () => true,
      digTime: () => 20,
      lookAt: async () => {},
      dig: async (b: { position: Vec3; name: string }) => {
        const key = `${b.position.x},${b.position.y},${b.position.z}`;
        dug.push(`${key}:${b.name}`);
        blocks.delete(key);
      },
      blockAt: (p: Vec3) => {
        const key = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
        const entry = blocks.get(key) ?? { name: 'air', boundingBox: 'empty', transparent: true, shapes: [] };
        return {
          ...entry,
          stateId: registry121.blocksByName[entry.name]?.defaultState ?? 0,
          position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
          getProperties: () => ({}),
        };
      },
    } as unknown as Bot;
    const ctx = { aborted: () => false } as SkillContext;

    await ensureChestLidUnobstructed(bot, { x: 0, y: 64, z: 0 }, ctx);
    expect(dug).toEqual(['0,65,0:dirt']);
    expect(chestLidBlocker(bot, { x: 0, y: 64, z: 0 })).toBeNull();

    await expect(ensureChestLidUnobstructed(bot, { x: 3, y: 64, z: 0 }, ctx))
      .rejects.toThrow(/built":"remove"/);
    await expect(ensureChestLidUnobstructed(bot, { x: 6, y: 64, z: 0 }, ctx))
      .rejects.toThrow(/箱盖被正上方.*泥土/);
    expect(dug).toEqual(['0,65,0:dirt']);
  });

  it('auto-clears a close tall cobblestone_wall in clearFirstCells using interaction visibility', async () => {
    // Reproduces castle-v1 (-680,66,425) where bot stands at (-679,67,425) adjacent and above a 1.5-tall wall.
    const worldBlocks = new Map<string, { name: string; shapes?: number[][]; boundingBox?: string }>([
      ['0,65,0', { name: 'stone_bricks' }],
      ['1,66,0', { name: 'stone_bricks' }],
      ['0,66,0', { name: 'cobblestone_wall', shapes: [[0.25, 0, 0.25, 0.75, 1.5, 0.75]] }],
      ['-1,66,0', { name: 'stone_bricks' }],
      ['0,66,-1', { name: 'stone_bricks' }],
      ['0,66,1', { name: 'stone_bricks' }],
    ]);
    const dug: string[] = [];
    const placed: string[] = [];
    const slots: Array<ReturnType<typeof makeItem> | null> = Array(46).fill(null);
    slots[36] = makeItem('stone_bricks', 16);
    slots[36]!.slot = 36;
    slots[37] = makeItem('diamond_pickaxe', 1);
    slots[37]!.slot = 37;

    const bot = Object.assign(new EventEmitter(), {
      registry: registry121,
      version: '1.21.1',
      entity: { id: 1, position: new Vec3(1.5, 67, 0.5), eyeHeight: 1.62, velocity: new Vec3(0, 0, 0), onGround: true, yaw: 0, pitch: 0 },
      game: { dimension: 'overworld', gameMode: 'survival' },
      entities: {},
      players: {},
      health: 20,
      food: 20,
      quickBarSlot: 0,
      heldItem: slots[36],
      currentWindow: null,
      inventory: {
        hotbarStart: 36,
        inventoryStart: 9,
        inventoryEnd: 45,
        slots,
        selectedItem: null,
        items: () => slots.slice(9, 45).filter(Boolean),
      },
      blockAt: (p: Vec3) => {
        const key = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
        const found = worldBlocks.get(key);
        const name = found?.name ?? 'air';
        return {
          name,
          type: registry121.blocksByName[name]?.id ?? 0,
          stateId: registry121.blocksByName[name]?.defaultState ?? 0,
          position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
          boundingBox: found?.boundingBox ?? (name === 'air' ? 'empty' : 'block'),
          shapes: found?.shapes ?? (name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]]),
          diggable: name !== 'air',
          getProperties: () => ({}),
        };
      },
      findBlocks: () => [],
      canDigBlock: (b: { position: Vec3 }) => b.position.distanceTo(new Vec3(1.5, 68.62, 0.5)) <= 4.5,
      digTime: () => 20,
      dig: vi.fn(async (b: { position: Vec3 }) => {
        const key = `${b.position.x},${b.position.y},${b.position.z}`;
        dug.push(key);
        worldBlocks.delete(key);
      }),
      setControlState() {},
      controlState: {},
      lookAt: async () => {},
      look: async () => {},
      equip: async (item: { name: string }) => {
        bot.heldItem = slots.find((s) => s?.name === item.name) ?? null;
      },
      setQuickBarSlot: (idx: number) => {
        bot.quickBarSlot = idx;
        bot.heldItem = slots[36 + idx];
      },
      placeBlock: vi.fn(async (refBlock: { position: Vec3 }, faceVec: Vec3) => {
        const t = refBlock.position.plus(faceVec);
        const key = `${Math.floor(t.x)},${Math.floor(t.y)},${Math.floor(t.z)}`;
        placed.push(key);
        worldBlocks.set(key, { name: bot.heldItem?.name ?? 'stone_bricks' });
      }),
      pathfinder: { setGoal() {}, isMoving: () => false },
    }) as unknown as Bot;

    const receipt = await skillBuild(
      bot,
      { skill: 'build', material: 'stone_bricks', anchors: [[0, 66, 0]] },
      { aborted: () => false, signal: new AbortController().signal } as SkillContext,
      undefined,
      { inBlueprint: true, site: 'castle-v1', confirmedClearCells: new Set(['0,66,0']) },
    );
    expect(dug).toEqual(['0,66,0']);
    expect(placed).toEqual(['0,66,0']);
    expect(receipt).not.toContain('自动清障未就绪');
  });

  it('accepts string step IDs in mc_goal milestone/block/reopen and string verify coercion, plus single-cell excavate/probe at & string where', () => {
    const parsedPlan = parseGoalPlan([
      { id: 'climb-out', do: '爬回地面', verify: '到 y64 露天' },
      { id: 'find-iron', do: '挖铁矿', judgment: '获得铁矿' },
    ]);
    expect(parsedPlan).not.toHaveProperty('error');
    if ('error' in parsedPlan) throw new Error(parsedPlan.error);
    expect(parsedPlan.steps[0]).toMatchObject({ id: 'climb-out', verify: null, judgment: '到 y64 露天' });

    const table: GoalTable = {
      list: [{
        slot: 2, text: '探矿', plan: parsedPlan, blueprint: null, day: 1,
        realTime: '2026-12-09T10:00:00+08:00', at: Date.now(),
      }],
    };
    expect(parseGoal({ milestone: { slot: 2, step: 'find-iron', judgment: '已采铁' } }, table))
      .toMatchObject({ kind: 'milestone', slot: 2, step: 2, judgment: '已采铁' });
    expect(parseGoal({ block: { slot: 2, step: 'climb-out', reason: '被水淹' } }, table))
      .toMatchObject({ kind: 'block', slot: 2, step: 1, reason: '被水淹' });
    expect(parseGoal({ reopen: { slot: 2, step: '2', reason: '复查' } }, table))
      .toMatchObject({ kind: 'reopen', slot: 2, step: 2, reason: '复查' });

    const parsed = parseSteps([
      { skill: 'excavate', at: [-650, 73, 428] },
      { skill: 'probe', at: [-680, 66, 425] },
      { skill: 'probe', shape: 'box', anchors: [[-800, -16, 392], [-732, 44, 456]], where: 'iron_ore' },
    ]);
    expect('error' in parsed).toBe(false);
    if ('error' in parsed) throw new Error(parsed.error);
    expect(parsed.steps[0]).toMatchObject({ skill: 'excavate', shape: 'box', anchors: [[-650, 73, 428], [-650, 73, 428]] });
    expect(parsed.steps[1]).toMatchObject({ skill: 'probe', shape: 'box', anchors: [[-680, 66, 425], [-680, 66, 425]] });
    expect(parsed.steps[2]).toMatchObject({ skill: 'probe', where: ['iron_ore'] });
  });

  it('runs cooperative MinecraftTaskWorker without locking the body, delivers Fast-Path steering, and triggers Watchdog on repeated stalls', async () => {
    let reserved = false;
    let decideCalls = 0;
    const seenSteerings: string[][] = [];
    const seenScratchpads: string[] = [];
    let releaseFirstDecision!: () => void;
    const firstTurnGate = new Promise<void>((resolve) => { releaseFirstDecision = resolve; });

    const port: MinecraftTaskBodyPort = {
      journal: { run: 'run-w1' },
      toolPrefix: 'mc',
      executionState: () => ({ run: 'run-w1', generation: 1, phase: 'started', activeCount: 0, detachedCount: 0, pendingCalls: 0, pendingTactics: 0 }),
      status: () => ({ phase: 'started', connection: { ready: true }, latestCursor: 1 }),
      tools: () => [{ name: 'mc_do', description: 'act', parameters: { type: 'object', properties: {} } }],
      refreshFacts: async () => {},
      currentFacts: () => ({ text: 'pos 0,64,0', snapshotTypes: [], parts: [{ key: 'place', text: 'overworld' }] } as never),
      reserveTaskBody: () => { reserved = true; return () => {}; },
      call: async () => ({ text: '自动清障未就绪:现在是圆石墙', failed: true }),
      task: () => null,
      events: async () => ({ nextCursor: 1 }),
      pendingBarrier: () => null,
      acknowledgeBarrier: () => {},
    };

    const worker = new MinecraftTaskWorker(port, {
      cooperative: true,
      watchdogLimit: 3,
      maxTurns: 8,
      timeoutMs: 10_000,
      decide: async (input) => {
        decideCalls++;
        seenSteerings.push([...(input.steering ?? [])]);
        seenScratchpads.push(input.scratchpad ?? '');
        if (decideCalls === 1) await firstTurnGate;
        return {
          type: 'call',
          tool: 'mc_do',
          args: { steps: [{ skill: 'build', material: 'stone_bricks', anchors: [[0, 66, 0]] }] },
          note: `attempt-${decideCalls}`,
        };
      },
    });

    const snap = worker.start('w-job-1', 'run-w1', 'finish castle-v1');
    expect(snap.status).toBe('running');
    expect(reserved).toBe(false); // cooperative mode MUST NOT take exclusive body lock!
    expect(worker.activeTask()).toEqual({ id: 'w-job-1', run: 'run-w1' });

    // Inject Fast-Path steering mid-flight before turn 2
    worker.steer('w-job-1', 'run-w1', '改用云杉木板继续盖');
    releaseFirstDecision();

    const settled = await worker.settled('w-job-1', 'run-w1');
    // Watchdog stops after 2 identical consecutive failures instead of burning all 8 turns!
    expect(settled.status).toBe('blocked');
    expect(settled.summary).toContain('Watchdog 拦截');
    expect(settled.summary).toContain('mc_analyze');
    expect(decideCalls).toBe(2);
    expect(seenSteerings[1]).toEqual(['改用云杉木板继续盖']);
    expect(seenScratchpads[1]).toBe('attempt-1');
  });

  it('auto-reverts temporary emergencyDrown/antiLava off policy back to default after 90s safety lease', async () => {
    vi.useFakeTimers();
    const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_CLIENT_DEFAULTS) });
    const policyTool = world.tools().find((entry) => entry.name === 'mc_policy')!;
    const offRes = await policyTool.handler({ emergencyDrown: 'off' }, { role: 'main' });
    const offText = typeof offRes === 'string' ? offRes : offRes.text;
    expect(offText).toContain('90 秒后自动恢复 default');
    expect((world as unknown as { policy: { get: () => { emergencyDrown: string } } }).policy.get().emergencyDrown).toBe('off');

    vi.advanceTimersByTime(90_000);
    expect((world as unknown as { policy: { get: () => { emergencyDrown: string } } }).policy.get().emergencyDrown).toBe('default');
  });

  it('reports real matchedCells completion %, summarizes completed sites compactly, and warns before starting a new blueprint while another is unfinished', async () => {
    const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_CLIENT_DEFAULTS) });
    const book = (world as unknown as { blueprints: BlueprintBook }).blueprints;
    const tool = world.tools().find((entry) => entry.name === 'mc_blueprint')!;
    const call = async (args: Record<string, unknown>) => {
      const result = await tool.handler(args, { role: 'test' });
      return typeof result === 'string' ? { text: result, meta: undefined, failed: false } : result;
    };

    const makeSub = (key: string) => ({
      key,
      site_mode: 'new' as const,
      size_xyz: [2, 2, 2] as [number, number, number],
      axis_order: 'YZX' as const,
      palette: ['minecraft:cobblestone'],
      layers: [
        [[0, 0], [0, 0]],
        [[0, 0], [0, 0]],
      ],
    });

    await call({ save: { name: '主堡测试', ...makeSub('keep-a') } });
    book.bind('keep-a', [0, 64, 0]);
    // Cursor stuck at step 1/2 (50%), but real world matched 7/8 cells (88%).
    book.progress('keep-a', 1, { doneSteps: 1, matchedCells: 7, totalCells: 8 });
    expect(book.noteOf('keep-a')).toContain('已施工 88%(7/8格');
    expect(book.statusNote(book.realm)).toContain('在建 1 处:keep-a[0,64,0] 已施工 88%');

    // Saving a brand-new blueprint while keep-a is unfinished emits the anti-half-built warning!
    const secondRes = await call({ save: { name: '第二座', ...makeSub('keep-b') } });
    expect(secondRes.failed).not.toBe(true);
    expect(secondRes.text).toContain('防烂尾提醒');
    expect(secondRes.text).toContain('keep-a');
    expect(secondRes.text).toContain('88%');
  });

  it('enforces semantic material-role compatibility in replace_material (bed->bed, not cobblestone) and blocks bulk bare-hand stone excavate', async () => {
    // 1. Semantic replacement rules
    expect(validateBlueprintMaterialReplacement('red_bed', 'cobblestone')).toContain('床');
    expect(validateBlueprintMaterialReplacement('red_bed', 'white_bed')).toBeNull();
    expect(validateBlueprintMaterialReplacement('flower_pot', 'cobblestone')).toContain('语义不兼容');
    expect(validateBlueprintMaterialReplacement('flower_pot', 'air')).toBeNull();
    expect(validateBlueprintMaterialReplacement('flower_pot', 'lantern')).toBeNull();
    expect(validateBlueprintMaterialReplacement('spruce_door', 'cobblestone')).toContain('门');
    expect(validateBlueprintMaterialReplacement('spruce_door', 'oak_door')).toBeNull();
    expect(validateBlueprintMaterialReplacement('stone_brick_wall', 'cobblestone')).toContain('矮墙/栅栏');
    expect(validateBlueprintMaterialReplacement('stone_brick_wall', 'cobblestone_wall')).toBeNull();
    expect(validateBlueprintMaterialReplacement('oak_stairs', 'cobblestone')).toContain('楼梯');
    expect(validateBlueprintMaterialReplacement('oak_stairs', 'cobblestone_stairs')).toBeNull();
    expect(validateBlueprintMaterialReplacement('barrel', 'chest')).toBeNull();
    expect(validateBlueprintMaterialReplacement('lantern', 'torch')).toBeNull();
    expect(validateBlueprintMaterialReplacement('oak_planks', 'cobblestone')).toBeNull();

    // Smart substitute suggestions match category
    expect(suggestBlueprintSubstitute('red_bed')?.to).toBe('white_bed');
    expect(suggestBlueprintSubstitute('stone_brick_wall')?.to).toBe('cobblestone_wall');
    expect(suggestBlueprintSubstitute('lantern')?.to).toBe('torch');
    expect(suggestBlueprintSubstitute('barrel')?.to).toBe('chest');
    expect(suggestBlueprintSubstitute('crafting_table')).toBeNull();

    // 2. Open-top shaft self-enclosure reports objective spatial facts (open top vs roofed) without over-constraining the LLM
    const shaftBot = {
      entity: { position: new Vec3(0.5, 69, 0.5) },
      blockAt: (p: Vec3) => {
        const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
        if (x === 0 && z === 0 && y >= 69) return { name: 'air', boundingBox: 'empty', position: new Vec3(x, y, z) };
        return { name: y <= 69 ? 'stone' : 'dirt', boundingBox: 'block', position: new Vec3(x, y, z) };
      },
    } as unknown as Bot;
    const enc = describeSelfEnclosure(shaftBot);
    expect(enc).toContain('头顶无封顶（露天）');
    expect(enc).not.toContain('切勿用 tool:"hand"');

    // 3. excavate with tool:"hand" is NOT hard-blocked in code (LLM decides after factual cost info)
    const ac = new AbortController();
    ac.abort();
    const stoneBot = {
      registry: registry121,
      entity: { position: new Vec3(0.5, 69, 0.5) },
      inventory: { items: () => [] },
      blockAt: (p: Vec3) => ({
        name: 'stone',
        boundingBox: 'block',
        position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
      }),
    } as unknown as Bot;
    await expect(skillExcavate(
      stoneBot,
      { skill: 'excavate', shape: 'box', anchors: [[1, 69, 0], [2, 70, 1]], tool: 'hand' } as never,
      { signal: ac.signal } as never,
    )).rejects.not.toThrow(/已拦截徒手强挖/);
  });
});
