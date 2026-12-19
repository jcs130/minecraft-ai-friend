import { describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeLegacyMcZhText, zhLegacyItemId } from '../core/names.ts';
import { applyGoal, goalSnapshotLine, parseGoal, type GoalTable } from '../core/goal-board.ts';
import { restoreGoalCheckpoint } from '../core/goal-checkpoint.ts';
import { GameMemoryBook } from '../core/game-memory.ts';
import {
  detectNestedContainerMenu,
  formatNestedContainerMenuHint,
  stowToNestedContainerMenu,
  takeFromNestedContainerMenu,
} from '../core/nested-container-menu.ts';
import { contentsText } from '../core/receipt.ts';
import { IdleBehaviorController } from '../core/idle-behavior.ts';
import { sampleIdleRoam } from '../core/idle-roam.ts';

function namedItem(name: string, count: number, customName?: string, slot = 0): any {
  return {
    name,
    type: name === 'cooked_beef' ? 364 : name === 'chest' ? 54 : 1,
    metadata: 0,
    count,
    slot,
    ...(customName ? { customName: JSON.stringify({ text: customName }) } : {}),
    displayName: customName ?? name,
  };
}

function makeWindow(id: number, title: string, containerSlots: number, items: Record<number, any>, playerBag: any[]): any {
  const total = containerSlots + 36;
  const slots: any[] = Array.from({ length: total }, () => null);
  for (const [k, v] of Object.entries(items)) {
    const idx = Number(k);
    slots[idx] = { ...v, slot: idx };
  }
  for (let i = 0; i < Math.min(36, playerBag.length); i++) {
    if (playerBag[i]) {
      slots[containerSlots + i] = { ...playerBag[i], slot: containerSlots + i };
    }
  }
  return {
    id,
    type: containerSlots === 54 ? 'minecraft:generic_9x6' : 'minecraft:generic_9x3',
    title: JSON.stringify({ text: title }),
    inventoryStart: containerSlots,
    inventoryEnd: total,
    hotbarStart: containerSlots + 27,
    slots,
    selectedItem: null,
    items() {
      return slots.slice(containerSlots, total).filter(Boolean);
    },
  };
}

describe('closure-mainline-274: 罂粟->虞美人 normalization, nested sub-container menus & anti-freeze idle', () => {
  it('normalizes legacy 罂粟/罂粟花/罂粟盆栽 terminology across item aliases, goals, checkpoints and memory', () => {
    expect(normalizeLegacyMcZhText('去东边草地采集8朵罂粟花和1个罂粟盆栽，不要再说罂粟')).toBe(
      '去东边草地采集8朵虞美人和1个虞美人盆栽，不要再说虞美人',
    );
    expect(zhLegacyItemId('罂粟')).toBe('poppy');
    expect(zhLegacyItemId('罂粟花')).toBe('poppy');
    expect(zhLegacyItemId('虞美人')).toBe('poppy');
    expect(zhLegacyItemId('罂粟盆栽')).toBe('potted_poppy');
    expect(zhLegacyItemId('虞美人盆栽')).toBe('potted_poppy');

    const table: GoalTable = { list: [] };
    const op = parseGoal({
      add: {
        text: '收集8朵罂粟花交付委托',
        target: '罂粟花',
        plan: [{ do: '在平原采摘罂粟花', judgment: '背包有8朵罂粟' }],
      },
    });
    applyGoal(table, op, { at: 1_000, realTime: '2026-12-19T22:00:00.000Z', day: 1 });
    expect(table.list[0]?.text).toBe('收集8朵虞美人交付委托');
    expect(table.list[0]?.target).toBe('虞美人');
    expect(table.list[0]?.plan?.steps[0]?.do).toBe('在平原采摘虞美人');
    expect(table.list[0]?.plan?.steps[0]?.judgment).toBe('背包有8朵虞美人');

    const scope = { realm: 'qdj', account: 'Cormy', agent: 'cormy' };
    const restored = restoreGoalCheckpoint({
      schema: 'agent-mc-goals/v1',
      scope,
      savedAt: 1_000,
      goals: [{
        ...table.list[0]!,
        realTime: '2026-12-19T22:00:00.000Z',
        text: '旧存档里的罂粟花目标',
        blockerReason: '附近没找到罂粟',
      }],
    }, scope);
    expect(restored[0]?.text).toBe('旧存档里的虞美人目标');
    expect(restored[0]?.blockerReason).toBe('附近没找到虞美人');

    const dir = mkdtempSync(join(tmpdir(), 'mc-mem-274-'));
    try {
      const book = new GameMemoryBook(dir);
      const memCtx = { scope, dimension: 'overworld' };
      const saved = book.execute({
        action: 'remember',
        kind: 'resource',
        summary: '村庄东边有很多罂粟花',
        content: '采到了12朵罂粟和1个罂粟盆栽',
        source: { kind: 'agent_note' },
        tags: ['罂粟', '罂粟花', '虞美人', '花朵'],
      }, memCtx) as any;
      expect(saved.entry.summary).toBe('村庄东边有很多虞美人');
      expect(saved.entry.content).toBe('采到了12朵虞美人和1个虞美人盆栽');
      expect(saved.entry.tags).toEqual(['虞美人', '花朵']);

      const searchRes = book.execute({ action: 'search', query: '罂粟花' }, memCtx) as any;
      expect(searchRes.entries.map((h: any) => h.id)).toContain(saved.entry.id);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('detects 10-page nested personal trial chest, preserves displayName in contentsText, and withdraws or locates items across pages', async () => {
    const outerItems: Record<number, any> = {};
    for (let p = 0; p < 10; p++) {
      const used = p === 1 ? 0 : p === 9 ? 5 : 54;
      outerItems[p] = namedItem('chest', 1, `第${p + 1}页 · ${used}/54格`, p);
    }
    outerItems[26] = namedItem('writable_book', 1, '个人仓库 ≠ 大背包 ≠ 共享箱', 26);

    const playerBag: any[] = Array.from({ length: 36 }, () => null);
    const makeOuter = () => makeWindow(10, '个人试炼箱', 27, outerItems, playerBag);
    const outer = makeOuter();

    expect(contentsText(outer.slots.slice(0, 3).filter(Boolean))).toContain('第1页 · 54/54格');

    const menu = detectNestedContainerMenu(outer);
    expect(menu).not.toBeNull();
    expect(menu!.entries).toHaveLength(10);
    expect(menu!.entries[0]).toMatchObject({ slot: 0, pageIndex: 1, used: 54, capacity: 54, full: true, empty: false });
    expect(menu!.entries[1]).toMatchObject({ slot: 1, pageIndex: 2, used: 0, capacity: 54, empty: true });
    expect(menu!.entries[9]).toMatchObject({ slot: 9, pageIndex: 10, used: 5, capacity: 54, full: false, empty: false });
    expect(formatNestedContainerMenuHint(menu!, { x: -594, y: 91, z: -313 })).toContain('检测到嵌套子箱菜单');

    // Non-menu ordinary storage chest holding unnamed chests must NOT trigger nested menu detection:
    const ordinary = makeWindow(11, 'Chest', 27, {
      0: { name: 'chest', count: 16, slot: 0 },
      1: { name: 'cobblestone', count: 64, slot: 1 },
    }, playerBag);
    expect(detectNestedContainerMenu(ordinary)).toBeNull();

    // Case A: transferable nested sub-containers (Page 1 has stone, Page 2 is 0/54 skipped, Page 3 slot #10 has cooked_beef×8)
    const pages: Record<number, Record<number, any>> = {
      0: { 0: namedItem('cobblestone', 64, undefined, 0) },
      1: {},
      2: { 10: namedItem('cooked_beef', 8, undefined, 10) },
      9: { 0: namedItem('torch', 12, undefined, 0) },
    };

    const bot: any = {
      currentWindow: outer,
      inventory: {
        slots: Array.from({ length: 46 }, () => null),
        items() {
          return this.slots.slice(9, 45).filter(Boolean);
        },
      },
      closeWindow: vi.fn((w: any) => {
        if (bot.currentWindow === w) bot.currentWindow = null;
      }),
      clickWindow: vi.fn(async (slot: number) => {
        if (bot.currentWindow?.title?.includes('个人试炼箱') && slot >= 0 && slot < 10) {
          bot.currentWindow = makeWindow(20 + slot, `第${slot + 1}页`, 54, pages[slot] ?? {}, playerBag);
        }
      }),
      transfer: vi.fn(async (opts: any) => {
        const win = opts.window;
        if (opts.sourceStart < win.inventoryStart) {
          const src = win.slots[opts.sourceStart];
          const takeN = Math.min(src.count, opts.count);
          src.count -= takeN;
          if (src.count <= 0) win.slots[opts.sourceStart] = null;
          playerBag[0] = namedItem(src.name, (playerBag[0]?.count ?? 0) + takeN);
          win.slots[win.inventoryStart] = { ...playerBag[0], slot: win.inventoryStart };
          bot.inventory.slots[9] = { ...playerBag[0], slot: 9 };
        } else {
          const src = win.slots[opts.sourceStart];
          const putN = Math.min(src.count, opts.count);
          src.count -= putN;
          if (src.count <= 0) {
            win.slots[opts.sourceStart] = null;
            playerBag[opts.sourceStart - win.inventoryStart] = null;
            bot.inventory.slots[9 + (opts.sourceStart - win.inventoryStart)] = null;
          }
          win.slots[5] = namedItem(src.name, putN, undefined, 5);
        }
      }),
    };

    const ctx: any = { aborted: () => false, signal: new AbortController().signal };
    const withdraw = await takeFromNestedContainerMenu({
      bot,
      initialOuter: outer,
      reopenOuter: async () => {
        const nextOuter = makeOuter();
        bot.currentWindow = nextOuter;
        return nextOuter;
      },
      menu: menu!,
      requestedItem: 'cooked_beef',
      pred: (name) => name === 'cooked_beef',
      want: 4,
      ctx,
    });
    expect(withdraw.notMenu).toBe(false);
    expect(withdraw.took).toBe(4);
    expect(withdraw.visitedLabels).toEqual(['第1页 · 54/54格', '第3页 · 54/54格']); // Page 2 (0/54格) skipped!
    expect(bot.inventory.items()[0]).toMatchObject({ name: 'cooked_beef', count: 4 });

    // Stow skips full 54/54 pages and deposits into Page 2 (0/54格, first non-full page):
    const reopenFirst = makeOuter();
    bot.currentWindow = reopenFirst;
    const stowed = await stowToNestedContainerMenu({
      bot,
      initialOuter: reopenFirst,
      reopenOuter: async () => {
        const nextOuter = makeOuter();
        bot.currentWindow = nextOuter;
        return nextOuter;
      },
      menu: menu!,
      pred: (name) => name === 'cooked_beef',
      want: 4,
      ctx,
    });
    expect(stowed.deposited).toBe(4);
    expect(stowed.visitedLabels).toEqual(['第2页 · 0/54格']);

    // Case B: read-only paged inspection GUI reports exact page, slot #10, and global slot 119 (2*54 + 10 + 1)
    pages[2] = { 10: namedItem('cooked_beef', 8, undefined, 10) };
    bot.transfer = vi.fn(async () => { /* server cancels withdrawal */ });
    const roOuter = makeOuter();
    bot.currentWindow = roOuter;
    const ro = await takeFromNestedContainerMenu({
      bot,
      initialOuter: roOuter,
      reopenOuter: async () => {
        const nextOuter = makeOuter();
        bot.currentWindow = nextOuter;
        return nextOuter;
      },
      menu: menu!,
      requestedItem: 'cooked_beef',
      pred: (name) => name === 'cooked_beef',
      want: 2,
      ctx,
    });
    expect(ro.took).toBe(0);
    expect(ro.readOnlyChild).toBe(true);
    expect(ro.sightedMatches[0]).toMatchObject({
      slot: 10,
      id: 'cooked_beef',
      count: 8,
      globalSlot: 119,
    });
    expect(ro.sightedMatches[0]?.entry.name).toBe('第3页 · 54/54格');
  });

  it('prevents idle standing-still freezes via nonMoveStreak movement guarantee, multi-radius platform roam, and anti-freeze stalled goal hints', async () => {
    let nowMs = 1_000;
    const executed: string[] = [];
    const scene = {
      generation: 'g1',
      state: {},
      candidates: [
        { id: 'stroll', label: 'stroll', category: 'move' as const },
        { id: 'look_1', label: 'look 1', category: 'look' as const },
        { id: 'look_2', label: 'look 2', category: 'look' as const },
        { id: 'look_3', label: 'look 3', category: 'look' as const },
        { id: 'look_4', label: 'look 4', category: 'look' as const },
      ],
    };
    const controller = new IdleBehaviorController({
      now: () => nowMs,
      random: () => 0.95, // previously never picked movement (< 0.2) when random >= 0.4!
      config: () => ({
        enabled: true,
        selector: 'random',
        minIdleMs: 1_000,
        minMovementIdleMs: 5_000,
        minIntervalMs: 1_000,
        maxIntervalMs: 1_000,
      }),
      host: {
        scene: () => scene,
        execute: async (id) => { executed.push(id); },
        record: () => {},
      },
    });

    controller.tick(); // establish baseline at 1_000
    for (const stepMs of [7_000, 9_000, 11_000]) {
      nowMs = stepMs;
      controller.tick();
      await new Promise((r) => setTimeout(r, 0));
    }
    // After 2 non-move actions while movement is eligible, the 3rd action MUST be 'stroll'
    expect(executed).toHaveLength(3);
    expect(executed[2]).toBe('stroll');
    controller.stop();

    // Multi-radius sampleIdleRoam: enclosed 7x7 platform (|x| <= 3, |z| <= 3) where radius 5 is empty air!
    const platformBot: any = {
      entity: { position: new Vec3(0.5, 64, 0.5), yaw: 0, pitch: 0, onGround: true },
      registry: { blocksByName: { stone: { id: 1 } } },
      blockAt: (p: Vec3) => {
        const onPlat = Math.abs(p.x) <= 3 && Math.abs(p.z) <= 3;
        if (p.y === 63 && onPlat) {
          return { name: 'stone', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]], diggable: false };
        }
        return { name: 'air', boundingBox: 'empty', shapes: [], diggable: false };
      },
      pathfinder: {
        movements: { exclusionAreasStep: [] },
        getPathTo: (_moves: any, goal: any) => ({
          status: 'success',
          path: [{ x: goal.x, y: goal.y, z: goal.z, toBreak: [], toPlace: [], parkour: false }],
        }),
      },
    };
    const roam = sampleIdleRoam(platformBot, { x: 0.5, y: 64, z: 0.5 }, () => 0);
    expect(roam).not.toBeNull();
    expect(Math.hypot(roam!.destination.x, roam!.destination.z)).toBeLessThanOrEqual(4.5);

    // Stalled goal snapshot explicitly warns against standing still / repeated end_turn:
    const table: GoalTable = { list: [] };
    applyGoal(table, parseGoal({
      add: { text: '与 ag_Naruto 组队挑战试炼之塔', plan: [{ do: '集合进塔', judgment: '进塔' }] },
    }), { now: 1_000, day: 1, world: 'qdj' });
    applyGoal(table, parseGoal({
      block: { slot: 1, reason: '等待搭档到场' },
    }), { now: 2_000, day: 1, world: 'qdj' });
    expect(goalSnapshotLine(table.list)).toContain('勿原地站着发呆或连调 end_turn');
  });
});
