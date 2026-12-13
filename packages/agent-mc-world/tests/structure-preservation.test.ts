import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { expect, it, vi } from 'vitest';
import { dimensionOf } from '../core/cell-facts.ts';
import { connectedNaturalTreeCells, structureProtectionEvidence } from '../core/navigation-stewardship.ts';
import { configureObservationPolicy } from '../core/perception-sight.ts';
import type { SkillContext } from '../core/skill-context.ts';
import { skillExcavate, skillTunnel } from '../core/skills-dig.ts';
import { describeSelfEnclosure } from '../core/travel.ts';
import { skillCollect } from '../core/skills-gather.ts';
import { WorksBook } from '../core/works.ts';
import { methodHarness } from './method-harness.ts';

const req = createRequire(createRequire(import.meta.url).resolve('mineflayer'));

function fixture() {
  const world = methodHarness('1.21.1');
  const bot = world.bot as unknown as Bot;
  const Blocks = req('prismarine-block')(bot.registry);
  const bag: Array<{ name: string; count: number; type: number; slot: number }> = [];
  const stateId = (name: string, props: Record<string, unknown> = {}) =>
    Blocks.fromProperties(bot.registry.blocksByName[name].id, props).stateId as number;
  const dig = vi.fn(async (block: NonNullable<ReturnType<Bot['blockAt']>>) => {
    const { x, y, z } = block.position;
    world.set(x, y, z, 'air');
    const item = bot.registry.itemsByName[block.name];
    if (item) {
      const existing = bag.find(i => i.name === block.name);
      if (existing) existing.count++;
      else bag.push({ name: block.name, count: 1, type: item.id, slot: 9 + bag.length });
    }
  });
  Object.assign(bot, {
    physicsEnabled: false,
    canDigBlock: () => true,
    canSeeBlock: () => true,
    digTime: () => 20,
    dig,
    inventory: { ...bot.inventory, items: () => bag },
    findBlocks: ({ matching, maxDistance = 48, count = Infinity }: {
      matching: number | number[] | ((b: NonNullable<ReturnType<Bot['blockAt']>>) => boolean);
      maxDistance?: number;
      count?: number;
    }) => {
      const ids = typeof matching === 'function' ? null : new Set(Array.isArray(matching) ? matching : [matching]);
      const p = bot.entity.position.floored();
      const hits: Vec3[] = [];
      const r = Math.min(12, maxDistance);
      for (let y = Math.max(60, p.y - 6); y <= p.y + 10; y++) {
        for (let x = p.x - r; x <= p.x + r; x++) {
          for (let z = p.z - r; z <= p.z + r; z++) {
            const b = bot.blockAt(new Vec3(x, y, z));
            if (!b) continue;
            const ok = ids ? ids.has(b.type) : (matching as (b: NonNullable<ReturnType<Bot['blockAt']>>) => boolean)(b);
            if (ok) hits.push(new Vec3(x, y, z));
          }
        }
      }
      hits.sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position));
      return Number.isFinite(count) ? hits.slice(0, count) : hits;
    },
  });
  const ctx = { aborted: () => false, noLight: true, works: new WorksBook(null) } as SkillContext;
  return { ...world, bot, ctx, dig, stateId };
}

it('shows only visible structural evidence, even with mineral vision deliberately enabled', () => {
  const h = fixture();
  try {
    configureObservationPolicy(h.bot, () => ({ mineralVision: true }));
    for (let y = 63; y <= 67; y++) for (let z = -1; z <= 1; z++) h.set(1, y, z, 'stone');
    h.set(2, 64, 0, 'oak_planks');
    expect(structureProtectionEvidence(h.bot, h.bot.blockAt(new Vec3(2, 64, 0))!)).toBeNull();
  } finally { h.close(); }
});

it('preserves unverified construction during a tight excavation and does not treat a matching plan ledger as permission', async () => {
  const h = fixture();
  try {
    h.set(1, 64, 0, 'oak_planks');
    h.ctx.works?.note(dimensionOf(h.bot), 1, 64, 0, { kind: 'blueprint', block: 'oak_planks', site: 'fixture' });
    const call: Parameters<typeof skillExcavate>[1] = { skill: 'excavate', shape: 'box', anchors: [[1, 64, 0], [1, 64, 0]] };
    await expect(skillExcavate(h.bot, { ...call, dryRun: true }, h.ctx))
      .resolves.toContain('来源未核实');
    await expect(skillExcavate(h.bot, call, h.ctx)).rejects.toMatchObject({ code: 'protection-denied' });
    expect(h.dig).not.toHaveBeenCalled();
  } finally { h.close(); }
});

it('keeps stone under a visible rail and still allows regular exposed mining next to it', async () => {
  const h = fixture();
  try {
    h.set(1, 64, 0, 'stone');
    h.set(1, 65, 0, 'rail');
    await expect(skillTunnel(h.bot, { skill: 'tunnel', at: [1, 64, 0] }, h.ctx))
      .rejects.toMatchObject({ code: 'protection-denied' });
    expect(h.dig).not.toHaveBeenCalled();
    h.set(1, 64, 1, 'dirt');
    await expect(skillExcavate(h.bot, { skill: 'excavate', shape: 'box', anchors: [[1, 64, 1], [1, 64, 1]] }, h.ctx))
      .resolves.toContain('挖开了 1/1 块');
    expect(h.dig).toHaveBeenCalledOnce();
    expect(h.bot.blockAt(new Vec3(1, 64, 0))?.name).toBe('stone');
  } finally { h.close(); }
});

it('refuses collecting logs from a house pillar/beam with planks and an attached stone_button', async () => {
  const h = fixture();
  try {
    for (let y = 64; y <= 67; y++) h.set(2, y, 0, 'spruce_log');
    h.set(3, 68, 0, h.stateId('spruce_log', { axis: 'x' }));
    h.set(2, 65, 1, 'spruce_planks');
    h.set(2, 65, -1, h.stateId('stone_button', { face: 'wall', facing: 'north' }));
    await expect(skillCollect(h.bot, 'log', 10, h.ctx)).rejects.toMatchObject({ code: 'protection-denied' });
    await expect(skillCollect(h.bot, 'spruce_log', 4, h.ctx)).rejects.toMatchObject({ code: 'protection-denied' });
    expect(h.dig).not.toHaveBeenCalled();
  } finally { h.close(); }
});

it('refuses collecting leafless vertical logs or logs with only persistent hedge leaves', async () => {
  const h = fixture();
  try {
    h.set(2, 63, 0, 'dirt');
    for (let y = 64; y <= 67; y++) h.set(2, y, 0, 'spruce_log');
    await expect(skillCollect(h.bot, 'log', 4, h.ctx)).rejects.toMatchObject({ code: 'protection-denied' });
    h.set(2, 68, 0, h.stateId('spruce_leaves', { persistent: true }));
    await expect(skillCollect(h.bot, 'log', 4, h.ctx)).rejects.toMatchObject({ code: 'protection-denied' });
    expect(h.dig).not.toHaveBeenCalled();
  } finally { h.close(); }
});

it('allows collecting a genuine natural tree with non-persistent leaves on soil', async () => {
  const h = fixture();
  try {
    h.set(2, 63, 0, 'dirt');
    for (let y = 64; y <= 66; y++) h.set(2, y, 0, 'spruce_log');
    h.set(2, 67, 0, h.stateId('spruce_leaves', { persistent: false }));
    h.set(1, 66, 0, h.stateId('spruce_leaves', { persistent: false }));
    const receipt = await skillCollect(h.bot, 'log', 3, h.ctx);
    expect(receipt).toContain('实际入包 3 个');
    expect(h.dig).toHaveBeenCalledTimes(3);
  } finally { h.close(); }
});

it('refuses direct collection of built architectural materials like oak_planks', async () => {
  const h = fixture();
  try {
    h.set(1, 64, 0, 'oak_planks');
    await expect(skillCollect(h.bot, 'oak_planks', 1, h.ctx)).rejects.toMatchObject({ code: 'protection-denied' });
    expect(h.dig).not.toHaveBeenCalled();
  } finally { h.close(); }
});

it('preserves blocks supporting wall-mounted buttons and wall torches in tunnel/excavate', async () => {
  const h = fixture();
  try {
    h.set(1, 64, 0, 'stone');
    h.set(1, 64, -1, h.stateId('stone_button', { face: 'wall', facing: 'north' }));
    await expect(skillTunnel(h.bot, { skill: 'tunnel', at: [1, 64, 0] }, h.ctx))
      .rejects.toMatchObject({ code: 'protection-denied' });
    h.set(1, 64, 2, 'stone');
    h.set(1, 64, 1, h.stateId('wall_torch', { facing: 'north' }));
    await expect(skillExcavate(h.bot, { skill: 'excavate', shape: 'box', anchors: [[1, 64, 2], [1, 64, 2]] }, h.ctx))
      .rejects.toMatchObject({ code: 'protection-denied' });
    expect(h.dig).not.toHaveBeenCalled();
  } finally { h.close(); }
});

it('allows excavate built:"remove" to dismantle unverified crafting_table and planks while still guarding chests, beds, and server claims', async () => {
  const h = fixture();
  try {
    h.set(1, 64, 0, 'crafting_table');
    // Default excavate & tunnel still guard unverified crafting_table, with actionable built:"remove" hint
    await expect(skillTunnel(h.bot, { skill: 'tunnel', at: [1, 64, 0] }, h.ctx))
      .rejects.toMatchObject({ code: 'protection-denied', message: expect.stringContaining('built":"remove"') });
    await expect(skillExcavate(h.bot, { skill: 'excavate', shape: 'box', anchors: [[1, 64, 0], [1, 64, 0]] }, h.ctx))
      .rejects.toMatchObject({ code: 'protection-denied', message: expect.stringContaining('built":"remove"') });
    expect(h.dig).not.toHaveBeenCalled();

    // Explicit built:"remove" dismantles crafting_table and oak_planks cleanly
    const res = await skillExcavate(h.bot, { skill: 'excavate', shape: 'box', anchors: [[1, 64, 0], [1, 64, 0]], built: 'remove' }, h.ctx);
    expect(res).toContain('挖开了 1/1 块');
    expect(h.bot.blockAt(new Vec3(1, 64, 0))?.name).toBe('air');

    h.set(1, 64, 1, 'oak_planks');
    const res2 = await skillExcavate(h.bot, { skill: 'excavate', shape: 'box', anchors: [[1, 64, 1], [1, 64, 1]], built: 'remove' }, h.ctx);
    expect(res2).toContain('挖开了 1/1 块');

    // built:"remove" must NOT bypass storage containers, beds, or server claim protection
    h.set(1, 64, 2, 'chest');
    await expect(skillExcavate(h.bot, { skill: 'excavate', shape: 'box', anchors: [[1, 64, 2], [1, 64, 2]], built: 'remove' }, h.ctx))
      .rejects.toThrow(/保留的容器/);
    h.set(1, 64, -1, 'white_bed');
    await expect(skillExcavate(h.bot, { skill: 'excavate', shape: 'box', anchors: [[1, 64, -1], [1, 64, -1]], built: 'remove' }, h.ctx))
      .rejects.toMatchObject({ code: 'protection-denied' });
    h.set(2, 64, 0, 'crafting_table');
    (h.bot as unknown as { cortiBreakVerdict?: (b: unknown) => string }).cortiBreakVerdict = () => 'protected';
    await expect(skillExcavate(h.bot, { skill: 'excavate', shape: 'box', anchors: [[2, 64, 0], [2, 64, 0]], built: 'remove' }, h.ctx))
      .rejects.toThrow(/服务端标记.*受保护/);
  } finally { h.close(); }
});

it('detects sealed self-enclosure (1x1 and 2x2 rooms) while ignoring rooms with doors, jumpable pits, and open pillars', () => {
  const h = fixture();
  try {
    // Open ground: not enclosed
    expect(describeSelfEnclosure(h.bot)).toBeNull();

    // Build a 3x3 cobblestone shell around (0, 64, 0) with roof at y=66
    for (let x = -1; x <= 1; x++) {
      for (let z = -1; z <= 1; z++) {
        for (let y = 64; y <= 66; y++) {
          if (x === 0 && z === 0 && y < 66) continue;
          h.set(x, y, z, 'cobblestone');
        }
      }
    }
    const enclosed = describeSelfEnclosure(h.bot);
    expect(enclosed).toContain('被四面实心方块围困');
    expect(enclosed).toContain('圆石');
    expect(enclosed).toContain('built:"remove"');
    expect(enclosed).toContain('tool:"hand"');

    // Add an oak door on east side -> no longer sealed
    h.set(1, 64, 0, 'oak_door');
    h.set(1, 65, 0, 'oak_door');
    expect(describeSelfEnclosure(h.bot)).toBeNull();

    // Open doorway (air) -> no longer sealed
    h.set(1, 64, 0, 'air');
    h.set(1, 65, 0, 'air');
    expect(describeSelfEnclosure(h.bot)).toBeNull();
  } finally { h.close(); }
});

it('allows excavate tool:"hand" to break cobblestone bare-handed for emergency escape when no pickaxe is carried', async () => {
  const h = fixture();
  try {
    h.set(1, 64, 0, 'cobblestone');
    // Default economy mode refuses without a pickaxe and hints tool:"hand"
    await expect(skillExcavate(h.bot, { skill: 'excavate', shape: 'box', anchors: [[1, 64, 0], [1, 64, 0]] }, h.ctx))
      .rejects.toThrow(/tool:"hand"/);
    expect(h.dig).not.toHaveBeenCalled();

    // Explicit tool:"hand" punches through bare-handed
    const res = await skillExcavate(h.bot, { skill: 'excavate', shape: 'box', anchors: [[1, 64, 0], [1, 64, 0]], tool: 'hand' }, h.ctx);
    expect(res).toContain('挖开了 1/1 块');
    expect(h.bot.blockAt(new Vec3(1, 64, 0))?.name).toBe('air');
  } finally { h.close(); }
});

it('checks the crown beyond a wide trunk scan without treating an attached beam or a hedge as a tree', () => {
  const h = fixture();
  try {
    for (const x of [2,3]) for (const z of [0,1]) {
      h.set(x,63,z,'dirt');
      for (let y=64;y<=90;y++) h.set(x,y,z,h.stateId('spruce_log',{axis:'y'}));
    }
    const base = h.bot.blockAt(new Vec3(2,64,0))!;
    const scan = () => connectedNaturalTreeCells(h.bot,base);
    expect(scan()).toBeNull();
    for (let y=86;y<=89;y++) h.set(1,y,0,h.stateId('spruce_leaves',{persistent:true}));
    expect(scan()).toBeNull();
    for (let y=86;y<=89;y++) h.set(1,y,0,h.stateId('spruce_leaves',{persistent:false}));
    expect(scan()?.size).toBe(27);
    h.set(1,84,0,'oak_planks');
    expect(scan()).toBeNull();
    h.set(1,84,0,h.stateId('spruce_log',{axis:'x'}));
    expect(scan()).toBeNull();
  } finally { h.close(); }
});
