import { afterEach, expect, it, vi } from 'vitest';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { causalNeeds, type TaskReport } from '../core/executor.ts';
import { describeSkill } from '../core/receipt.ts';
import type { SkillContext } from '../core/skill-context.ts';
import { parseSteps, type SkillCall } from '../core/skills.ts';
import { skillTunnel, spiralCells, spiralFoot, SPIRAL_CORNERS } from '../core/skills-dig.ts';
import { collectVisible } from '../core/skills-gather.ts';
import { methodHarness } from './method-harness.ts';
import { summarizeUntilHits } from '../core/until.ts';
import { gotoGoalOnce } from '../core/travel.ts';

vi.mock('../core/travel.ts', async (original) => ({
  ...await original<typeof import('../core/travel.ts')>(),
  gotoGoal: async (bot: Bot, goal: { x: number; y: number; z: number }) => {
    bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5);
  },
  gotoGoalOnce: vi.fn(async (bot: Bot, goal: { x: number; y: number; z: number }) => {
    expect(bot.pathfinder.movements.canDig).toBe(false);
    expect(bot.pathfinder.movements.scafoldingBlocks).toEqual([]);
    bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5);
  }),
}));

afterEach(() => vi.restoreAllMocks());

function tunnelOreRig(items: Array<{ name: string; count: number }> = [{ name: 'stone_pickaxe', count: 1 }], version = '1.21.1') {
  const h = methodHarness(version);
  h.bot.physicsEnabled = false;
  const bot = h.bot as unknown as Bot;
  const dug: string[] = [];
  const invItems = items.map((entry) => ({
    name: entry.name,
    count: entry.count,
    type: h.bot.registry.itemsByName[entry.name].id,
    maxDurability: h.bot.registry.itemsByName[entry.name]?.maxDurability,
  }));

  Object.assign(bot.inventory, {
    items: () => invItems as never,
  });

  Object.assign(bot, {
    canDigBlock: () => true,
    digTime: () => 40,
    canSeeBlock: () => false,
    equip: vi.fn(async (item: (typeof invItems)[number]) => {
      bot.heldItem = item as never;
    }),
    dig: vi.fn(async (block: NonNullable<ReturnType<Bot['blockAt']>>) => {
      const p = block.position;
      dug.push(`${p.x},${p.y},${p.z}:${block.name}`);
      h.set(p.x, p.y, p.z, 'air');
    }),
    findBlocks: ({ matching, maxDistance }: { matching: number[] | number; maxDistance: number }) => {
      const ids = new Set(Array.isArray(matching) ? matching : [matching]);
      const pos = bot.entity.position;
      const cx = Math.floor(pos.x);
      const cy = Math.floor(pos.y);
      const cz = Math.floor(pos.z);
      const r = Math.ceil(maxDistance);
      const r2 = maxDistance * maxDistance;
      const found: Array<{ p: Vec3; d2: number }> = [];
      for (let dx = -r; dx <= r; dx++) {
        for (let dy = -r; dy <= r; dy++) {
          for (let dz = -r; dz <= r; dz++) {
            const p = new Vec3(cx + dx, cy + dy, cz + dz);
            const d2 = pos.distanceSquared(p.offset(0.5, 0.5, 0.5));
            if (d2 > r2) continue;
            const b = bot.blockAt(p);
            if (b && ids.has(b.type)) found.push({ p, d2 });
          }
        }
      }
      found.sort((a, b) => a.d2 - b.d2);
      return found.map((entry) => entry.p);
    },
  });

  Object.assign(bot.world, { raycast: () => null });
  const ctx: SkillContext = { aborted: () => false, escape: { active: false }, noLight: true };
  return { ...h, bot, dug, ctx };
}

it.each(['1.21.1', '1.21.11'])('ascends a two-high spiral entry without cutting the terminal roof in %s', async version => {
  const r = tunnelOreRig(undefined, version);
  try {
    // The starting cell has exactly two free blocks. A one-block jump needs
    // clearance above it, not a third block above the final landing.
    r.set(0, 66, 0, 'deepslate');
    r.set(1, 64, 0, 'stone');
    r.set(1, 65, 0, 'deepslate');
    r.set(1, 66, 0, 'deepslate');
    r.set(1, 67, 0, 'stone');
    const call = { skill: 'tunnel' as const, at: [0, 65, 0] as [number, number, number], spiral: true };
    expect(await skillTunnel(r.bot, { ...call, dryRun: true }, r.ctx)).toContain('要挖 3 格');
    expect(r.dug).toEqual([]);
    const report = await skillTunnel(r.bot, call, r.ctx);
    expect(r.dug.slice().sort()).toEqual(['0,66,0:deepslate', '1,65,0:deepslate', '1,66,0:deepslate']);
    expect(r.bot.entity.position).toEqual(new Vec3(1.5, 65, 0.5));
    expect(report).toContain('螺旋楼梯挖了 1/1 格');
  } finally { r.close(); }
});

it.each(['water', 'bedrock', 'chest'])('refuses a protected or unsafe %s above the launch before cutting the stair', async name => {
  const r = tunnelOreRig();
  try {
    r.set(0, 66, 0, name);
    for (const [x,z] of [[1,0],[0,1],[-1,0],[0,-1]]) {
      r.set(x, 64, z, 'stone');
      r.set(x, 65, z, 'stone');
    }
    await expect(skillTunnel(r.bot, { skill: 'tunnel', at: [0, 65, 0], spiral: true }, r.ctx)).rejects.toThrow(/0, 66, 0/);
    expect(r.dug).toEqual([]);
    expect(r.bot.entity.position).toEqual(new Vec3(0.5, 64, 0.5));
  } finally { r.close(); }
});

it('accounts for the complete head sweep once per step in all four spiral orientations', () => {
  const from = { x: 0, y: -5, z: 0 };
  for (const corner of SPIRAL_CORNERS) {
    for (const up of [false, true]) {
      const path = spiralCells(from, 9, up, corner);
      const key = (cell: typeof from) => [cell.x, cell.y, cell.z].join(',');
      const all = new Set(path.map(key));
      expect(all.size).toBe(27);
      for (let i = 1; i <= 9; i++) {
        const to = spiralFoot(from, i, up, corner);
        const lower = up ? spiralFoot(from, i - 1, up, corner) : to;
        expect(path.slice(3*i-3,3*i).map(key).sort()).toEqual(
          [to, {...to,y:to.y+1}, {...lower,y:lower.y+2}].map(key).sort());
        expect(all.has(key({...to,y:to.y-1}))).toBe(false);
      }
    }
  }
});

it('uses one walk-only lateral step to expose a spiral face and finishes at the original height', async () => {
  const r = tunnelOreRig();
  try {
    r.set(-1, 64, 0, 'stone');
    r.set(0, 64, -1, 'stone');
    const moves = { canDig: true, scafoldingBlocks: [1] };
    Object.assign(r.bot.pathfinder, { movements: moves, goto: vi.fn() });
    r.bot.canDigBlock = () => r.bot.entity.position.z >= 1;
    const before = vi.mocked(gotoGoalOnce).mock.calls.length;
    const result = await skillTunnel(r.bot, { skill: 'tunnel', at: [0, 63, 0], spiral: true, until: [] }, r.ctx);
    expect(vi.mocked(gotoGoalOnce).mock.calls).toHaveLength(before + 1);
    expect(r.dug).toEqual(['1,63,0:stone']);
    expect(r.bot.entity.position).toEqual(new Vec3(1.5, 63, 0.5));
    expect(result).toContain('螺旋楼梯挖了 1/1 格');
    expect(moves).toEqual({ canDig: true, scafoldingBlocks: [1] });
  } finally { r.close(); }
});

it('keeps an unchanged spiral face blocked without re-digging a wall or moving into an unknown route', async () => {
  const r = tunnelOreRig();
  try {
    r.bot.canDigBlock = () => false;
    const before = vi.mocked(gotoGoalOnce).mock.calls.length;
    await expect(skillTunnel(r.bot, { skill: 'tunnel', at: [0, 62, 0], spiral: true, until: [] }, r.ctx))
      .rejects.toMatchObject({
        code: 'target-not-visible',
        decision: { completed: 0, remaining: 2, unit: 'cells', continue_when: expect.stringContaining('落脚') },
      });
    expect(vi.mocked(gotoGoalOnce).mock.calls).toHaveLength(before);
    expect(r.dug).toEqual([]);
  } finally { r.close(); }
});

it('returns original spiral progress and a concrete bag check when the exact pickaxe is absent', async () => {
  const r = tunnelOreRig();
  try {
    await expect(skillTunnel(r.bot, { skill: 'tunnel', at: [0, 60, 0], spiral: true, tool: 'iron_pickaxe' }, r.ctx))
      .rejects.toMatchObject({
        code: 'resource-unavailable',
        decision: {
          completed: 0, remaining: 4, unit: 'cells',
          continue_when: expect.stringContaining('iron_pickaxe'),
          next_safe_read: { tool: 'mc_bag', arguments: { detail: 'slots' } },
        },
      });
    expect(r.dug).toEqual([]);
  } finally { r.close(); }
});

it('binds a performed spiral to preceding exact-tool crafting but keeps independent previews', () => {
  const craft: SkillCall = { skill: 'craft', item: 'stone_pickaxe', count: 1 };
  const tunnel: SkillCall = { skill: 'tunnel', at: ['~', 30, '~'], spiral: true, tool: 'stone_pickaxe' };
  expect(causalNeeds([craft, tunnel], 1, null)).toEqual([{ step: 1, items: ['stone_pickaxe'] }]);
  expect(causalNeeds([craft, { ...tunnel, dryRun: true }], 1, null)).toEqual([]);
  expect(causalNeeds([craft, { ...tunnel, tool: 'fastest' }], 1, null)).toEqual([]);
});

it('auto-stops a descending spiral on an exposed foot-level lapis vein even without until and when single center-ray fails', async () => {
  const r = tunnelOreRig();
  try {
    // 站位 (0, 64, 0) 下螺旋第 2 步落脚 (1, 62, 1)，紧邻脚边双侧墙面 (2, 62, 1) 与 (1, 62, 2) 均为青金石矿，
    // 矿上方 (2, 63, 1)/(1, 63, 2) 为石头会挡住从眼睛发往方块中心的单条射线，但坑壁内侧面直接露在空气里。
    r.set(2, 62, 1, 'lapis_ore');
    r.set(1, 62, 2, 'lapis_ore');
    const receipt = await skillTunnel(r.bot, { skill: 'tunnel', at: [0, 56, 0], spiral: true }, r.ctx);

    expect(receipt).toContain('螺旋楼梯挖了 2/8 格');
    expect(receipt).toMatch(/在 \((?:2, 62, 1|1, 62, 2)\) 碰到了青金石矿石/);
    expect(receipt).toContain('壁面露出:青金石矿石(lapis_ore)×2');
    expect(receipt).toContain('collect');
    expect(receipt).toContain('until:[]');
    // 同一脚边墙面矿格对 collectVisible 也必须立即可见，避免提示完 collect 后抓不到矿
    expect(collectVisible(r.bot, { x: 2, y: 62, z: 1 })).toBe(true);
    expect(collectVisible(r.bot, { x: 1, y: 62, z: 2 })).toBe(true);
  } finally {
    r.close();
  }
});

it('never auto-stops or leaks buried ores behind solid walls', async () => {
  const r = tunnelOreRig();
  try {
    // (3, 62, 1) 隔着 (2, 62, 1)/(2, 63, 1) 两格实心石头，视野完全未露出
    r.set(3, 62, 1, 'diamond_ore');
    const receipt = await skillTunnel(r.bot, { skill: 'tunnel', at: [0, 61, 0], spiral: true }, r.ctx);
    expect(receipt).toContain('螺旋楼梯挖了 3/3 格');
    expect(receipt).toContain('到底了');
    expect(receipt).not.toContain('diamond_ore');
    expect(receipt).not.toContain('钻石矿石');
  } finally {
    r.close();
  }
});

it('auto-stops and reports when descending spiral directly breaks a single copper ore block inside carve', async () => {
  const r = tunnelOreRig();
  try {
    // 只有这一格铜矿石长在螺旋步正中 (1, 63, 0)，挖掉后周围壁面不再有更多铜矿
    r.set(1, 63, 0, 'copper_ore');
    const receipt = await skillTunnel(r.bot, { skill: 'tunnel', at: [0, 58, 0], spiral: true }, r.ctx);
    expect(receipt).toContain('螺旋楼梯挖了 1/6 格');
    expect(receipt).toContain('在 (1, 63, 0) 碰到了铜矿石');
    expect(receipt).toContain('本步通道内已挖到:铜矿石(copper_ore)×1');
    expect(receipt).toContain('周围壁面暂未露出更多同类矿石');
  } finally {
    r.close();
  }
});

it('ignores ore cells already visible at tunnel start so resuming spiral does not immediately stall-loop', async () => {
  const r = tunnelOreRig();
  try {
    // 起步时在 (-1, 64, 0) 眼皮底下就露着一块铁矿；且第 3 步 (0, 61, 1) 旁 (-1, 61, 1) 另有新青金石脉
    r.set(-1, 64, 0, 'iron_ore');
    r.set(-1, 61, 1, 'lapis_ore');
    const receipt = await skillTunnel(r.bot, { skill: 'tunnel', at: [0, 58, 0], spiral: true }, r.ctx);
    expect(receipt).toContain('螺旋楼梯挖了 3/6 格');
    expect(receipt).toContain('在 (-1, 61, 1) 碰到了青金石矿石');
    expect(receipt).not.toContain('(-1, 64, 0) 碰到了');
  } finally {
    r.close();
  }
});

it('retains explicit until:[] opt-out across parser, description and execution while still summarizing dug/exposed ores', async () => {
  const parsed = parseSteps([{ skill: 'tunnel', at: [0, 61, 0], spiral: true, until: [] }]);
  expect('error' in parsed).toBe(false);
  if ('error' in parsed) return;
  expect(parsed.steps[0]).toMatchObject({ skill: 'tunnel', spiral: true, until: [] });
  expect(describeSkill(parsed.steps[0] as SkillCall)).toContain('(遇矿不停)');

  const r = tunnelOreRig();
  try {
    r.set(1, 63, 0, 'copper_ore');
    r.set(2, 62, 1, 'lapis_ore');
    const receipt = await skillTunnel(r.bot, parsed.steps[0] as Extract<SkillCall, { skill: 'tunnel' }>, r.ctx);
    expect(receipt).toContain('螺旋楼梯挖了 3/3 格');
    expect(receipt).toContain('到底了');
    expect(receipt).toContain('沿途挖过矿石:铜矿石(copper_ore)×1');
    expect(receipt).toContain('当前壁面露出矿石:青金石矿石(lapis_ore)×1');
  } finally {
    r.close();
  }
});

it('reports the nearest stone in each vein even if the carve finds a farther one first', () => {
  const r = tunnelOreRig();
  try {
    const what = '铁矿石', name = 'iron_ore';
    expect(summarizeUntilHits(r.bot, [{ x: 3, y: 64, z: 0, name, what }, { x: 1, y: 64, z: 0, name, what }]))
      .toMatchObject([{ name, count: 2, nearest: { x: 1, y: 64, z: 0 } }]);
  } finally { r.close(); }
});

it('warns on exposed diamond_ore when bag only has stone_pickaxe', async () => {
  const r = tunnelOreRig([{ name: 'stone_pickaxe', count: 1 }]);
  try {
    r.set(2, 62, 1, 'diamond_ore');
    const receipt = await skillTunnel(r.bot, { skill: 'tunnel', at: [0, 58, 0], spiral: true }, r.ctx);
    expect(receipt).toContain('钻石矿石(diamond_ore)×1');
    expect(receipt).toContain('包里缺铁镐及以上');
    expect(receipt).toContain('当前随身镐等级不够采集所露矿石');
  } finally {
    r.close();
  }
});

it('lands executor-driven descending spiral ore early-stop as done instead of failing expected near distance', async () => {
  vi.useFakeTimers();
  const r = tunnelOreRig();
  const reports: TaskReport[] = [];
  try {
    r.set(2, 62, 1, 'lapis_ore');
    Object.assign((r.exec as unknown as { opts: { report: (rep: TaskReport) => void; fleeHealth: () => number } }).opts, {
      report: (rep: TaskReport) => reports.push(rep),
      fleeHealth: () => 0,
    });
    expect(r.exec.submitDetailed([{ skill: 'tunnel', at: [0, 50, 0], spiral: true }]).accepted).toBe(true);
    for (let i = 0; i < 200 && reports.length === 0; i++) {
      await vi.advanceTimersByTimeAsync(50);
    }
    expect(reports).toHaveLength(1);
    expect(reports[0]?.kind).toBe('done');
    expect(reports[0]?.steps?.[0]?.outcome).toBe('ok');
    expect(reports[0]?.text).toContain('碰到了青金石矿石');
  } finally {
    vi.useRealTimers();
    r.close();
  }
});

it('ignores ore cells already visible at tunnel start even when until:["#ores"] is passed explicitly', async () => {
  const r = tunnelOreRig([{ name: 'stone_pickaxe', count: 1 }]);
  try {
    // 起步时在 (-1, 64, 0) 眼皮底下就露着难以立即开采的青金石矿石；显式传入 until:['#ores'] 续挖时不应第 1 步原地死循环，直到第 3 步旁 (-1, 61, 1) 露出新铁矿才停
    r.set(-1, 64, 0, 'lapis_ore');
    r.set(-1, 61, 1, 'iron_ore');
    const receipt = await skillTunnel(r.bot, { skill: 'tunnel', at: [0, 58, 0], spiral: true, until: ['#ores'] }, r.ctx);
    expect(receipt).toContain('螺旋楼梯挖了 3/6 格');
    expect(receipt).toContain('在 (-1, 61, 1) 碰到了铁矿石');
    expect(receipt).not.toContain('(-1, 64, 0) 碰到了');
  } finally {
    r.close();
  }
});
