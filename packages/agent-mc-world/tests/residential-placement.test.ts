import type { Bot } from 'mineflayer';
import { describe, expect, it, vi } from 'vitest';
import { MinecraftWorld } from '../core/world.ts';
import { buriedBlueprintNote, residentialAnchor } from '../core/blueprint-ground.ts';
import type { NormalizedBlueprint, PositionXYZ } from '../core/blueprint.ts';

const plot = { min: [0, 50, 0], max: [14, 96, 14], groundBlockY: 55, standingY: 56, margin: 2 };
const house: NormalizedBlueprint = {
  site_mode: 'new', size_xyz: [9, 8, 7],
  layers: Array.from({ length: 8 }, (_, y) => Array.from({ length: 7 }, (_, z) =>
    Array.from({ length: 9 }, (_, x) => !y && x && z && x < 8 && z < 6 ? 'minecraft:oak_planks' : 'minecraft:structure_void'))),
};
const ground: PositionXYZ = [3, 55, 4];
const low: PositionXYZ = [1, 51, 1];
const fixture = (anchor?: PositionXYZ) => {
  const book = {
    keys: () => ['hut'], bind: vi.fn(),
    get: (key: string) => key === 'hut' ? { key, blueprint: house } : null,
    binding: () => anchor ? { anchor } : undefined,
  };
  const bot = { entity: { position: { x: 4, y: 56, z: 5 } }, game: { dimension: 'overworld' },
    blockAt: () => null } as unknown as Bot;
  const show = vi.fn();
  const world = Object.assign(Object.create(MinecraftWorld.prototype), {
    blueprints: book, plannedAnchors: new Map(), extensionResidentialGrade: () => plot,
    bridge: { bot, showcaseViewerBuilding: show }, viewerBuildingCatalog: vi.fn(() => []),
  });
  return { book, world, bot, show };
};

describe('new-build preview and execution share one ground datum', () => {
  it('uses the surface block with yard clearance, not the lower bound or feet', () => {
    expect(residentialAnchor(house, plot)).toEqual(ground);
    expect(residentialAnchor(house, plot, low)).toEqual(ground);
    expect(residentialAnchor(house, plot, [2, 50, 2])).toEqual([2, 55, 2]);
    expect(residentialAnchor(house, { ...plot, standingY: 55 })).toBeNull();
    expect(residentialAnchor(house, { ...plot, max: [11, 96, 14] })).toBeNull();
    expect(residentialAnchor(house, plot, [30, 51, 30])).toBeNull();
    expect(residentialAnchor({ ...house, site_mode: 'retrofit' }, plot)).toBeNull();
    expect(residentialAnchor({ ...house, layers: [house.layers[1]!] }, plot)).toBeNull();
  });
  it('corrects only the projection, even when submitted in the same batch as a dry run', () => {
    const {world, bot, book} = fixture();
    const result = world.buildGodViewOptions(bot, '', 'quad', { blueprint: 'hut', anchor: low });
    expect(result.options.blueprintPreview.anchor).toEqual(ground);
    expect(result.options.bounds).toEqual([3,55,4,11,62,10]);
    expect(result.showcase.bounds).toEqual(result.options.bounds);
    expect(result.blueprintSummary).toContain('原点[1,51,1]低于地表');
    expect(result.blueprintSummary).toContain('尚未绑定');
    expect(world.plannedAnchors.size).toBe(0);
    expect(book.bind).not.toHaveBeenCalled();
    const site = world.blueprintDesk().get('hut');
    expect(buriedBlueprintNote(bot, site, low)).toContain('at:[3,55,4]');
    expect(buriedBlueprintNote(bot, site, ground)).toBeNull();
  });
  it('previews a named design on the plot without silently binding or choosing a neighbour', () => {
    const {world, bot} = fixture();
    expect(world.buildGodViewOptions(bot, 'hut').options.blueprintPreview.anchor).toEqual(ground);
    world.extensionResidentialGrade = () => undefined;
    expect(() => world.buildGodViewOptions(bot, 'hut')).toThrow(/锚点/);
    expect(world.viewerBuildingCatalog).not.toHaveBeenCalled();
    bot.blockAt = (() => ({ name: 'stone', boundingBox: 'block' })) as unknown as Bot['blockAt'];
    expect(() => world.buildGodViewOptions(bot, '', 'quad', { blueprint: 'hut', anchor: low })).toThrow(/低于地表/);
  });
  it('leaves the real bound location and explicit higher platforms alone', () => {
    const {world, bot} = fixture(low);
    expect(world.buildGodViewOptions(bot, 'hut').options.blueprintPreview.anchor).toEqual(low);
    const raised = [3, 59, 3];
    expect(world.buildGodViewOptions(bot, '', 'quad', { blueprint: 'hut', anchor: raised }).options.blueprintPreview.anchor).toEqual(raised);
  });
  it('rehearses on the same grade, without writing the project', () => {
    const {world, book, show} = fixture();
    world.rehearseBlueprintOnBot = vi.fn((_bot, _key, anchor) => ({
      anchor, size: house.size_xyz, visualPayload: {}, summary: 'dry', ok: true,
    }));
    const result = world.blueprintRehearse({key: 'hut', at: low});
    expect(result.text).toContain('齐地候选[3,55,4]');
    expect(show.mock.calls[0][0].bounds).toEqual([3,55,4,11,62,10]);
    expect(book.bind).not.toHaveBeenCalled();
  });
});
