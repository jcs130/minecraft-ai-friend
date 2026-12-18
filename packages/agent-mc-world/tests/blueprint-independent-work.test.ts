import { constructionUnits, orderUnits, unitGuidance, unitInspection } from '../core/blueprint-units.ts';
import { readBlueprintWorld } from '../core/skills-build.ts';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { describe, expect, it, vi } from 'vitest';
import { compileBlueprint } from '../core/blueprint-plan.ts';
import { Aborted, type BlueprintDesk, type BlueprintSite, type SkillContext } from '../core/skill-context.ts';
import { skillBuildBlueprint } from '../core/skills-build.ts';
import { methodHarness } from './method-harness.ts';

// A started site in a real block grid. Only equipment and server placement are simulated.
const wood = 'minecraft:oak_planks';
const rock = 'minecraft:stone';
const skip = 'minecraft:structure_void';

function siteRig(rows: string[][]) {
  const r = methodHarness('1.21.1');
  const bot = r.bot as unknown as Bot;
  r.bot.physicsEnabled = false;
  const width = rows[0]!.length;
  r.bot.entity.position.set(width - 1.5, 64, 2.5);
  const blueprint: BlueprintSite['blueprint'] = {
    size_xyz: [width, rows.length, 1], site_mode: 'new', layers: rows.map(row => [row]),
  };
  const site: BlueprintSite = {
    key: 'wall', name: null, versionId: 'v1', anchor: [0, 64, 0], cursor: 0, startedAt: 1,
    blueprint, plan: compileBlueprint(blueprint),
  };
  const progress = vi.fn();
  const desk: BlueprintDesk = {
    get: () => site, keys: () => [site.key], activeKey: () => site.key, stored: () => ({}),
    bind: vi.fn(), survey: vi.fn(), progress, observeRemaining: vi.fn(),
  };
  const ctx = {
    aborted: () => false, blueprints: () => desk, partial: vi.fn(), recordObservation: vi.fn(), noLight: true,
  } as unknown as SkillContext;
  const item = { name: 'oak_planks', type: bot.registry.itemsByName.oak_planks!.id, count: 24, slot: 36 };
  const placed: number[][] = [];
  const dig = vi.fn();
  Object.assign(bot.inventory, { items: () => [item] });
  Object.assign(bot, {
    heldItem: item, dig, lookAt: vi.fn(),
    placeBlock: async (ref: { position: Vec3 }, face: Vec3) => {
      const target = ref.position.plus(face);
      placed.push([target.x, target.y, target.z]);
      r.set(target.x, target.y, target.z, item.name);
      item.count--;
    },
  });
  const build = () => skillBuildBlueprint(bot, { skill: 'build', blueprint: site.key, skipConflicts: true }, ctx);
  return { ...r, site, build, placed, dig, progress, ctx, bot };
}

describe('independent work on a partially built site', () => {
  it.each(['water', 'bricks', 'revised'])('keeps %s in a merged row but completes the other open cell', async blocker => {
    const r = siteRig([[wood, wood, wood]]);
    try {
      r.set(0, 64, 0, 'oak_planks');
      if (blocker === 'revised') {
        r.site.startedAt = null;
        r.site.protectExisting = true;
        blocker = 'water';
      }
      r.set(1, 64, 0, blocker);
      expect(r.site.plan.steps).toHaveLength(1);
      const receipt = await r.build();
      expect(r.placed).toEqual([[2, 64, 0]]);
      expect(r.dig).not.toHaveBeenCalled();
      expect(r.bot.blockAt(new Vec3(1, 64, 0))?.name).toBe(blocker);
      expect(r.progress.mock.lastCall?.[2]).toMatchObject({ matchedCells: 2, totalCells: 3 });
      expect(receipt).not.toContain('整张图施工完了');
      expect(r.ctx.partial).toHaveBeenCalled();
    } finally { r.close(); }
  });

  it('leaves a cap open above missing stock but completes its supported neighbour in the same merged step', async () => {
    const r = siteRig([[rock, rock, rock], [wood, wood, wood]]);
    try {
      r.set(0, 64, 0, 'stone');
      r.set(2, 64, 0, 'stone');
      r.set(0, 65, 0, 'oak_planks');
      // The existing plank also offers a side face for the forbidden cap.
      const receipt = await r.build();
      expect(r.placed).toEqual([[2, 65, 0]]);
      expect(r.bot.blockAt(new Vec3(1, 65, 0))?.name).toBe('air');
      expect(r.progress.mock.lastCall?.[2]).toMatchObject({ matchedCells: 4, totalCells: 6 });
      expect(receipt).not.toContain('整张图施工完了');
    } finally { r.close(); }
  });

  it('unlocks a dependent cap when its support arrives and verifies the full wall', async () => {
    const r = siteRig([[rock, rock, rock], [wood, wood, wood]]);
    try {
      for (const x of [0, 1, 2]) r.set(x, 64, 0, 'stone');
      r.set(0, 65, 0, 'oak_planks');
      r.set(2, 65, 0, 'oak_planks');
      const receipt = await r.build();
      expect(r.placed).toEqual([[1, 65, 0]]);
      expect(r.progress.mock.lastCall?.[2]).toMatchObject({ matchedCells: 6, totalCells: 6 });
      expect(receipt).toContain('整张图施工完了');
    } finally { r.close(); }
  });

  it('does not claim completion when a previously matched cell disappears during placement', async () => {
    const r = siteRig([[rock, wood, wood]]);
    try {
      r.set(0, 64, 0, 'stone');
      r.set(1, 64, 0, 'oak_planks');
      const place = r.bot.placeBlock;
      r.bot.placeBlock = async (ref, face) => {
        await place(ref, face);
        r.set(0, 64, 0, 'air');
      };
      const receipt = await r.build();
      expect(r.placed).toEqual([[2, 64, 0]]);
      expect(r.progress.mock.lastCall?.[2]).toMatchObject({ matchedCells: 2, totalCells: 3 });
      expect(receipt).not.toContain('整张图施工完了');
      expect(r.ctx.partial).toHaveBeenCalled();
    } finally { r.close(); }
  });

  it('honours cancellation between two open cells of the same compiled step', async () => {
    const r = siteRig([[wood, wood, wood]]);
    try {
      r.set(0, 64, 0, 'oak_planks');
      r.ctx.aborted = () => r.placed.length > 0;
      await expect(r.build()).rejects.toBeInstanceOf(Aborted);
      expect(r.placed).toHaveLength(1);
    } finally { r.close(); }
  });

  it.each([4, 5])('still places an independent upper cell with %i unsupported lower islands', async count => {
    const r = siteRig([
      [skip, skip, skip, skip, skip, skip, skip, skip, skip, skip, rock],
      [wood, skip, wood, skip, wood, skip, wood, skip, count === 5 ? wood : skip, skip, rock],
      [skip, skip, skip, skip, skip, skip, skip, skip, skip, skip, wood],
    ]);
    try {
      r.set(10, 64, 0, 'stone');
      r.set(10, 65, 0, 'stone');
      // A visible face at head height. No scaffolding or support is available near the other cells.
      r.set(10, 66, -1, 'stone');
      const receipt = await r.build();
      expect(r.placed).toEqual([[10, 66, 0]]);
      expect(r.progress.mock.lastCall?.[2]).toMatchObject({ matchedCells: 3, totalCells: count + 3 });
      expect(receipt).not.toContain('整张图施工完了');
    } finally { r.close(); }
  });
});

it('pairs inspection with an executable repair, retaining the original layout and the protected conflict', () => {
  const r = siteRig([[rock,rock,rock],[wood,wood,wood]]);
  try {
    for (const x of [0,1,2]) r.set(x,64,0,'stone');
    r.set(1,65,0,'bricks');
    const live = readBlueprintWorld(r.bot as unknown as Bot,r.site,r.site.anchor!);
    const before = JSON.stringify(live);
    const units = constructionUnits(r.bot as unknown as Bot,live,r.site.anchor!,live.remaining,[])!;
    const ordered = orderUnits(units,{oak_planks:2});
    expect(ordered).toHaveLength(3);
    expect(ordered.at(-1)).toMatchObject({access:'conflict',at:[1,65,0]});
    expect(ordered[0].access).toBe('here');
    const held = unitInspection('wall',units);
    expect(held).toContain('mc_blueprint');
    expect(held).not.toMatch(/mc_do|confirm/);
    const sealed = [{...ordered[0]!, access:'enclosed' as const}];
    expect(unitGuidance('wall',sealed,0,{oak_planks:1})).not.toContain('mc_do');
    expect(unitGuidance('wall',sealed,0,{oak_planks:2})).toContain('mc_do');
    const decision = unitGuidance('wall',units,1,{oak_planks:2});
    expect(decision).toContain('"blueprint":"wall","skipConflicts":true');
    expect(decision).not.toContain('"confirm"');
    expect(unitGuidance('wall',units,1,{})).not.toContain('mc_do');
    expect(JSON.stringify(live)).toEqual(before);
    expect(r.placed).toHaveLength(0);
    expect(constructionUnits(r.bot as unknown as Bot,{...live,unknown:1},r.site.anchor!,live.remaining,[])).toBeUndefined();
    expect(constructionUnits(r.bot as unknown as Bot,live,r.site.anchor!,live.remaining,[{mainStep:live.remaining[0].index}])).toBeUndefined();
  } finally {r.close();}
});
