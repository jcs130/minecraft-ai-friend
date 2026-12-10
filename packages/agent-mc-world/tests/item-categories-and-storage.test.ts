import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BlueprintBook } from '../core/blueprint-book.ts';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { dimensionOf } from '../core/cell-facts.ts';
import { ChestBook } from '../core/chests.ts';
import { safeEmptyHand } from '../core/hand-interaction.ts';
import { installInventoryClickSync } from '../core/inventory-click-sync.ts';
import { installInventoryWindowSyncGuard } from '../core/inventory-window-sync.ts';
import { classifyItem, meleeWeaponScore, parseItemCategory } from '../core/item-categories.ts';
import { renderStorageOverviewReadout, strongerStoredWeaponHint } from '../core/readouts.ts';
import type { SkillContext } from '../core/skill-context.ts';
import { skillExcavate } from '../core/skills-dig.ts';
import { skillOrganize } from '../core/skills-organize.ts';
import { skillStow, skillToss } from '../core/skills-container.ts';
import { parseSteps } from '../core/skills.ts';
import type { WorldSnapshot } from '../core/terrain.ts';
import { WorksBook, worksNote } from '../core/works.ts';
import { installWorldIdentity, readWorldIdentity } from '../core/world-scope.ts';
import { compileBlueprintOps } from '../src/extension.ts';
import { fixtureTerrain } from './fixture-terrain.ts';
import { methodHarness } from './method-harness.ts';

const mf = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const tempDirs: string[] = [];

function makeTempDir(prefix = 'mc-cat-works-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function baseSnapshot(overrides: Partial<WorldSnapshot> = {}): WorldSnapshot {
  return {
    tick: 1,
    timeOfDay: 6000,
    dimension: 'overworld',
    biome: 'forest',
    position: { x: 0, y: 64, z: 0 },
    yaw: 0,
    pitch: 0,
    health: 20,
    food: 20,
    saturation: 5,
    onGround: true,
    inWater: false,
    inLava: false,
    invSynced: true,
    inventory: [],
    equipment: [],
    blocks: [],
    entities: [],
    threats: [],
    ...overrides,
  };
}

describe('Workstream A: unified item categories, hand safety, organize/toss/stow guards & storage overview', () => {
  it('classifies items into 6 categories, parses EN/ZH aliases, and scores melee weapons', () => {
    expect(parseItemCategory('weapon_gear')).toBe('weapon_gear');
    expect(parseItemCategory('武器装备')).toBe('weapon_gear');
    expect(parseItemCategory('杂物')).toBe('misc');
    expect(parseItemCategory('耗材建材')).toBe('material');
    expect(parseItemCategory('unknown_cat')).toBeNull();

    expect(classifyItem({ name: 'diamond_sword' }).category).toBe('weapon_gear');
    expect(classifyItem({ name: 'netherite_chestplate' }).category).toBe('weapon_gear');
    expect(classifyItem({ name: 'stone_pickaxe' }).category).toBe('tool');
    expect(classifyItem({ name: 'cooked_beef' }).category).toBe('consumable');
    expect(classifyItem({ name: 'cobblestone' }).category).toBe('material');
    expect(classifyItem({ name: 'rotten_flesh' }).category).toBe('misc');
    expect(classifyItem({ name: 'writable_book' }).category).toBe('special');

    const enchantedSword = {
      name: 'netherite_sword',
      displayName: 'benzQF',
      enchantments: [{ name: 'sharpness', level: 5 }],
    };
    const cls = classifyItem(enchantedSword);
    expect(cls.category).toBe('weapon_gear');
    expect(cls.protected).toBe(true);
    expect(meleeWeaponScore(enchantedSword)).toBeGreaterThan(meleeWeaponScore({ name: 'diamond_sword' }));
    expect(meleeWeaponScore({ name: 'diamond_sword' })).toBeGreaterThan(meleeWeaponScore({ name: 'stone_sword' }));
  });

  it('safeEmptyHand switches to an empty hotbar slot first, uses unequip when bag has room, and blocks on 36/36 full bag', async () => {
    let quickBarSlot = 0;
    const slots: Array<{ name: string; displayName?: string } | null> = Array.from({ length: 45 }, (_, idx) => {
      if (idx < 9) return null;
      return { name: idx === 36 ? 'netherite_sword' : 'cobblestone', ...(idx === 36 ? { displayName: 'benzQF' } : {}) };
    });
    slots[40] = null; // empty hotbar slot 4 (index 36 + 4)
    const unequip = vi.fn(async () => {});
    const bot = {
      get heldItem() { return slots[36 + quickBarSlot]; },
      get quickBarSlot() { return quickBarSlot; },
      inventory: {
        slots,
        items: () => slots.slice(9, 45).filter(Boolean),
      },
      setQuickBarSlot: vi.fn((slot: number) => { quickBarSlot = slot; }),
      unequip,
    } as unknown as Bot;

    await safeEmptyHand(bot, '上马');
    expect(quickBarSlot).toBe(4);
    expect(unequip).not.toHaveBeenCalled();

    // Fill hotbar slot 40, leave main inventory slot 10 empty -> uses unequip
    quickBarSlot = 0;
    slots[40] = { name: 'dirt' };
    slots[10] = null;
    const botRoom = {
      get heldItem() { return slots[36 + quickBarSlot]; },
      get quickBarSlot() { return quickBarSlot; },
      inventory: { slots, items: () => slots.slice(9, 45).filter(Boolean) },
      setQuickBarSlot: vi.fn((slot: number) => { quickBarSlot = slot; }),
      unequip: vi.fn(async () => {
        slots[10] = slots[36];
        slots[36] = null;
      }),
    } as unknown as Bot;
    await safeEmptyHand(botRoom, '上马');
    expect(botRoom.unequip).toHaveBeenCalledWith('hand');
    expect(slots[10]?.name).toBe('netherite_sword');

    // Fill every slot 9..44 -> throws SkillBlocked and NEVER calls unequip
    slots[10] = { name: 'cobblestone' };
    slots[36] = { name: 'netherite_sword', displayName: 'benzQF' };
    quickBarSlot = 0;
    await expect(safeEmptyHand(bot, '上马')).rejects.toThrow(/主手拿着netherite_sword，背包已满（0 空格）/);
    expect(unequip).not.toHaveBeenCalled();
  });

  it('parseSteps validates organize category rules and blocks tossing weapon_gear or special', () => {
    const ok = parseSteps([
      {
        skill: 'organize',
        dryRun: true,
        rules: [
          { category: 'misc', keep: 0, action: 'toss' },
          { category: '武器装备', keep: 1, action: 'stow' },
        ],
      },
    ]);
    expect(ok).toMatchObject({
      steps: [{
        skill: 'organize',
        dryRun: true,
        rules: [
          { category: 'misc', keep: 0, action: 'toss' },
          { category: 'weapon_gear', keep: 1, action: 'stow' },
        ],
      }],
    });

    expect(parseSteps([{
      skill: 'organize',
      rules: [{ item: 'dirt', category: 'misc', keep: 0, action: 'toss' }],
    }])).toMatchObject({ error: expect.stringContaining('只能二选一') });

    expect(parseSteps([{
      skill: 'organize',
      rules: [{ category: 'weapon_gear', keep: 1, action: 'toss' }],
    }])).toMatchObject({ error: expect.stringContaining('禁止') });

    expect(parseSteps([{
      skill: 'organize',
      rules: [{ category: 'special', keep: 0, action: 'toss' }],
    }])).toMatchObject({ error: expect.stringContaining('禁止') });
  });

  it('skillOrganize dryRun summarizes category rules while keeping enchanted/custom items protected', async () => {
    vi.useFakeTimers();
    const registry = mf('prismarine-registry')('1.21.1');
    const Item = mf('prismarine-item')(registry);
    const client = Object.assign(new EventEmitter(), { write: vi.fn() });
    const bot: any = Object.assign(new EventEmitter(), {
      registry,
      version: '1.21.1',
      _client: client,
      QUICK_BAR_START: 36,
      supportFeature: (name: string) => registry.supportFeature(name),
      entity: { id: 1, position: new Vec3(0, 64, 0), yaw: 0, pitch: 0 },
      game: { dimension: 'overworld' },
      blockAt: fixtureTerrain(registry, []),
    });
    mf('mineflayer/lib/plugins/inventory.js')(bot, { hideErrors: true });
    installInventoryWindowSyncGuard(bot);
    installInventoryClickSync(bot);

    const notch = [
      ...Array.from({ length: 46 }, () => null),
    ];
    bot.inventory.updateSlot(9, new Item(registry.itemsByName.rotten_flesh.id, 12));
    bot.inventory.updateSlot(10, new Item(registry.itemsByName.stone_sword.id, 1));
    bot.inventory.updateSlot(11, new Item(registry.itemsByName.diamond_sword.id, 1));
    bot.inventory.updateSlot(12, Item.fromNotch({
      itemCount: 1,
      itemId: registry.itemsByName.netherite_sword.id,
      addedComponentCount: 1,
      removedComponentCount: 0,
      removeComponents: [],
      components: [{ type: 'custom_name', data: { type: 'compound', value: { text: { type: 'string', value: 'benzQF' } } } }],
    }));
    const fullItems = bot.inventory.slots.map((it: any) => Item.toNotch(it));
    expect(notch.length).toBe(46);
    client.emit('window_items', { windowId: 0, stateId: 1, items: fullItems, carriedItem: Item.toNotch(null) });

    const receipt = await skillOrganize(bot, {
      skill: 'organize',
      sort: false,
      dryRun: true,
      rules: [
        { category: 'misc', keep: 0, action: 'toss' },
        { category: 'weapon_gear', keep: 1, action: 'stow' },
      ],
    }, { aborted: () => false } as SkillContext);

    const parsed = JSON.parse(receipt);
    expect(parsed.dryRun).toBe(true);
    expect(parsed.rules).toMatchObject([
      { category: 'misc', action: 'toss', categoryLabel: '杂物', surplus: 12 },
      { category: 'weapon_gear', action: 'stow', categoryLabel: '武器装备', surplus: 2 },
    ]);

    // Ensure real prismarine Item instances without custom names do NOT misclassify as 'special'
    expect(classifyItem(new Item(registry.itemsByName.rotten_flesh.id, 12), registry)).toMatchObject({
      category: 'misc',
      protected: false,
    });
  });

  it('skillToss blocks untargeted discard of custom-named or enchanted gear unless explicitly targeted', async () => {
    const registry = mf('prismarine-registry')('1.21.1');
    const Item = mf('prismarine-item')(registry);
    const namedSword = Item.fromNotch({
      itemCount: 1,
      itemId: registry.itemsByName.netherite_sword.id,
      addedComponentCount: 1,
      removedComponentCount: 0,
      removeComponents: [],
      components: [{ type: 'custom_name', data: { type: 'compound', value: { text: { type: 'string', value: 'benzQF' } } } }],
    });
    const bot: any = Object.assign(new EventEmitter(), {
      registry,
      entities: {},
      entity: { id: 1, position: new Vec3(0.5, 64, 0.5), yaw: 0, pitch: 0, eyeHeight: 1.62 },
      inventory: { items: () => [{ ...namedSword, name: 'netherite_sword', count: 1 }] },
      blockAt: () => ({ name: 'air', boundingBox: 'empty', shapes: [] }),
      toss: vi.fn(),
    });

    await expect(skillToss(bot, { skill: 'toss', item: 'netherite_sword', count: 1 }, { aborted: () => false } as SkillContext))
      .rejects.toThrow(/benzQF.*带有附魔或自定义名称.*禁止直接原地丢弃/);
    expect(bot.toss).not.toHaveBeenCalled();
  });

  it('skillStow warns when stowing the strongest melee weapon leaves noticeably weaker carried weapons', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100000);
    const registry = mf('prismarine-registry')('1.21.1');
    const Item = mf('prismarine-item')(registry);
    const controller = new AbortController();
    let stateId = 0;
    const client = Object.assign(new EventEmitter(), {
      write(name: string, packet: any) {
        if (name !== 'window_click') return;
        queueMicrotask(() => {
          const win = bot.currentWindow;
          client.emit('window_items', {
            windowId: win.id,
            stateId: ++stateId,
            items: win.slots.map((item: any) => Item.toNotch(item)),
            carriedItem: packet.cursorItem,
          });
        });
      },
    });
    const bot: any = Object.assign(new EventEmitter(), {
      registry,
      version: '1.21.1',
      _client: client,
      QUICK_BAR_START: 36,
      supportFeature: (name: string) => registry.supportFeature(name),
      entity: { id: 1, position: new Vec3(0, 64, 0) },
      game: { dimension: 'overworld' },
      blockAt: fixtureTerrain(registry, [[new Vec3(1, 64, 0), 'chest']]),
    });
    mf('mineflayer/lib/plugins/inventory.js')(bot, { hideErrors: true });
    const raw = (name: string) => Item.toNotch(new Item(registry.itemsByName[name].id, 1));
    const syncWindow = (win: any, carriedItems = ['diamond_sword', 'stone_sword']) => client.emit('window_items', {
      windowId: win.id,
      stateId: ++stateId,
      items: Array.from({ length: win.slots.length }, (_, i) => {
        const name = carriedItems[i - win.inventoryStart];
        return name ? raw(name) : Item.toNotch(null);
      }),
      carriedItem: Item.toNotch(null),
    });
    syncWindow(bot.inventory);
    bot.openContainer = async () => {
      client.emit('open_window', { windowId: 1, inventoryType: 2, windowTitle: '{"text":"Chest"}' });
      const win = bot.currentWindow;
      syncWindow(win);
      return win;
    };
    const ctx: any = {
      chests: new ChestBook(null).forRealm('fixture'),
      aborted: () => controller.signal.aborted,
      abortedBy: () => 'test-stop',
      signal: controller.signal,
    };

    const run = skillStow(bot, { skill: 'stow', item: 'diamond_sword', count: 1, at: [1, 64, 0] }, ctx);
    await vi.runAllTimersAsync();
    const receipt = await run;
    expect(receipt).toContain('当前最强武器钻石剑存入仓库');
  });

  it('renderStorageOverviewReadout groups chests by category and strongerStoredWeaponHint flags better stored weapons', () => {
    const snap = baseSnapshot({
      inventory: [{ name: 'stone_sword', count: 1, stacks: 1 }],
    });
    const records = [
      {
        dimension: 'overworld',
        x: -677,
        y: 64,
        z: 432,
        kind: 'chest',
        slots: 27,
        usedSlots: 2,
        observedAt: 1000,
        items: [
          {
            name: 'diamond_sword',
            count: 1,
            displayName: '钻石剑',
            durability: { left: 1462, max: 1561 },
            enchantments: [{ name: 'sharpness', level: 3 }],
          },
          { name: 'cobblestone', count: 64 },
        ],
      },
    ];

    const allOverview = renderStorageOverviewReadout(snap, records);
    expect(allOverview.text).toContain('武器装备');
    expect(allOverview.text).toContain('钻石剑');
    expect(allOverview.text).toContain('-677,64,432');
    expect(allOverview.text).toContain('耗材建材');

    const weaponOnly = renderStorageOverviewReadout(snap, records, 'weapon_gear');
    expect(weaponOnly.data).toMatchObject({ category: 'weapon_gear', containerCount: 1 });
    expect(weaponOnly.text).not.toContain('耗材建材');

    const hint = strongerStoredWeaponHint(snap, records);
    expect(hint).toContain('仓库有更强武器');
    expect(hint).toContain('-677,64,432');
  });
});

describe('Workstream B: persistent world-scoped self-built ownership & BlueprintBook.siteAt', () => {
  it('WorksBook persists built cells atomically across reload and enforces same-world verification in isVerifiedOwn', () => {
    const file = join(makeTempDir(), 'minecraft-works.json');
    const book = new WorksBook(file);
    book.note('overworld', -512, 71, 361, {
      kind: 'built',
      block: 'oak_planks',
      site: null,
      world: 'minecraft:world_new',
    }, 123456);
    book.note('overworld', -513, 71, 361, {
      kind: 'blueprint',
      block: 'oak_log',
      site: 'chips-house',
      world: null, // legacy unscoped entry
    }, 123456);

    const reloaded = new WorksBook(file);
    expect(reloaded.isVerifiedOwn('overworld', -512, 71, 361, 'oak_planks', 'minecraft:world_new')).toBe(true);
    // Cross-world protection: same x,y,z & dimension, wrong native world -> false
    expect(reloaded.isVerifiedOwn('overworld', -512, 71, 361, 'oak_planks', 'minecraft:overworld')).toBe(false);
    // Block mismatch -> false
    expect(reloaded.isVerifiedOwn('overworld', -512, 71, 361, 'spruce_planks', 'minecraft:world_new')).toBe(false);
    // Legacy unscoped entry -> false for direct dig bypass
    expect(reloaded.isVerifiedOwn('overworld', -513, 71, 361, 'oak_log', 'minecraft:world_new')).toBe(false);

    const hitText = worksNote(reloaded.inCells('overworld', [{ x: -512, y: 71, z: 361 }]), () => '12:00:00');
    expect(hitText).toContain('自建方块');
  });

  it('skillExcavate allows modifying verified same-world self-built blocks while still protecting unrecorded, cross-world, and storage blocks', async () => {
    const h = methodHarness('1.21.1');
    const detach = installWorldIdentity(h.bot as unknown as Bot);
    try {
      const bot = h.bot as unknown as Bot;
      bot._client.emit('login', { worldState: { name: 'minecraft:world_new' } });
      expect(readWorldIdentity(bot).key).toBe('minecraft:world_new');

      const dig = vi.fn(async (block: NonNullable<ReturnType<Bot['blockAt']>>) => {
        h.set(block.position.x, block.position.y, block.position.z, 'air');
      });
      Object.assign(bot, {
        physicsEnabled: false,
        canDigBlock: () => true,
        canSeeBlock: () => true,
        digTime: () => 20,
        dig,
      });

      const works = new WorksBook(null);
      const ctx = { aborted: () => false, noLight: true, works } as SkillContext;

      // 1. Self-built oak_planks in same world -> allowed!
      h.set(1, 64, 0, 'oak_planks');
      works.note(dimensionOf(bot), 1, 64, 0, {
        kind: 'built',
        block: 'oak_planks',
        site: 'chips-house',
        world: 'minecraft:world_new',
      });
      await expect(skillExcavate(bot, { skill: 'excavate', shape: 'box', anchors: [[1, 64, 0], [1, 64, 0]] }, ctx))
        .resolves.toContain('挖开了 1/1 块');
      expect(dig).toHaveBeenCalledTimes(1);

      // 2. Unrecorded oak_planks -> still protected!
      h.set(2, 64, 0, 'oak_planks');
      await expect(skillExcavate(bot, { skill: 'excavate', shape: 'box', anchors: [[2, 64, 0], [2, 64, 0]] }, ctx))
        .rejects.toMatchObject({ code: 'protection-denied' });

      // 3. Self-built oak_planks recorded in a DIFFERENT world -> still protected!
      h.set(3, 64, 0, 'oak_planks');
      works.note(dimensionOf(bot), 3, 64, 0, {
        kind: 'built',
        block: 'oak_planks',
        site: null,
        world: 'minecraft:overworld',
      });
      await expect(skillExcavate(bot, { skill: 'excavate', shape: 'box', anchors: [[3, 64, 0], [3, 64, 0]] }, ctx))
        .rejects.toMatchObject({ code: 'protection-denied' });

      // Keep the chest on a clear line of sight, independent of the protected planks.
      h.set(0, 64, 4, 'chest');
      works.note(dimensionOf(bot), 0, 64, 4, {
        kind: 'built',
        block: 'chest',
        site: 'chips-house',
        world: 'minecraft:world_new',
      });
      await expect(skillExcavate(bot, { skill: 'excavate', shape: 'box', anchors: [[0, 64, 4], [0, 64, 4]] }, ctx))
        .rejects.toThrow(/保留的容器或工作站/);
      expect(dig).toHaveBeenCalledTimes(1);
    } finally {
      detach();
      h.close();
    }
  });

  it('BlueprintBook.siteAt identifies bound blueprint footprints in the current realm & dimension', () => {
    const file = join(makeTempDir(), 'minecraft-blueprints.json');
    const book = new BlueprintBook(file, () => ({}));
    book.useRealm('tig-new', 'overworld');
    const compiled = compileBlueprintOps({
      site_mode: 'new',
      size_xyz: [5, 4, 5],
      ops: [{ op: 'fill', from: [0, 0, 0], to: [4, 0, 4], block: 'oak_planks' }],
    });
    if ('error' in compiled) throw new Error(compiled.error);
    const accepted = acceptBlueprint(compiled.submission);
    book.save(
      { key: 'chips-house', name: '林间木屋' },
      { blueprint: accepted.blueprint!, plan: accepted.plan!, metrics: accepted.metrics! },
    );
    book.bind('chips-house', [-512, 71, 361]);

    expect(book.siteAt([-510, 72, 363])).toMatchObject({ key: 'chips-house', name: '林间木屋', anchor: [-512, 71, 361] });
    expect(book.siteAt([-507, 71, 361])).toBeNull(); // outside [ax, ax + 5)
  });
});

describe('Context redundancy guardrails: mc_queue cross-round cooldown & blind mc_observe short-circuit', () => {
  it('compacts repeated cross-round mc_queue polls within 15s and warns against polling loops', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    const h = methodHarness('1.21.11');
    try {
      const first = h.exec.submitDetailed([{ skill: 'control', keys: ['sneak'], durationMs: 4000, mode: 'ground' }], 'append');
      const queueTool = h.world.tools().find((t) => t.name === 'mc_queue')!;
      const r1 = await queueTool.handler({}, { role: 'test', log: h.host.log, round: 1 }) as { text: string; data?: any };
      expect(r1.text).toContain('[队列]');

      // Next round within 15s for the exact same running task -> compacts + warns
      vi.advanceTimersByTime(1000);
      const r2 = await queueTool.handler({}, { role: 'test', log: h.host.log, round: 2 }) as { text: string; data?: any };
      expect(r2.text).toContain('[队列现读]');
      expect(r2.text).toContain('已连续轮询 2 次');
      expect(r2.text).toContain('end_turn');
      expect(r2.data?.current?.running?.id).toBe(first.taskId);
    } finally {
      h.close();
    }
  });

  it('short-circuits mc_observe detail:full when all sampled voxels are unobservable (observedCells === 0)', async () => {
    const h = methodHarness('1.21.11');
    const detach = installWorldIdentity(h.bot as unknown as Bot);
    try {
      const bot = h.bot as unknown as Bot;
      bot._client.emit('login', { worldState: { name: 'minecraft:world_new' } });
      // Fill underground layers solidly so queries strictly below the sealed stone floor have zero line of sight.
      for (let y = 56; y <= 63; y++) {
        for (let x = -5; x <= 5; x++) {
          for (let z = -5; z <= 5; z++) h.set(x, y, z, 'stone');
        }
      }
      const observeTool = h.world.tools().find((t) => t.name === 'mc_observe')!;
      const res = await observeTool.handler({
        mode: 'voxels',
        bounds: [-4, -8, -4, 4, -2, 4],
        detail: 'full',
      }, { role: 'test', log: h.host.log, round: 1 }) as { text: string };
      expect(res.text).toContain('"observedCells":0');
      expect(res.text).toContain('已省略空体素明细');
      expect(res.text.length).toBeLessThan(600);
    } finally {
      detach();
      h.close();
    }
  });
});
