import { describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { buildSpots } from '../core/placement.ts';
import { acceptBlueprint, diffBlueprint } from '../core/blueprint-plan.ts';
import { findOverhangingVoidMounds, reclaimSiteScaffold } from '../core/skills-build.ts';
import {
  armTemporaryScaffoldPlacement,
  attachTemporaryScaffoldBook,
  beginTemporaryScaffold,
  closeTemporaryScaffold,
  prepareTemporaryScaffoldPlacement,
  reclaimPendingTemporaryScaffold,
  recordTemporaryScaffold,
} from '../core/temporary-scaffold.ts';
import { ScaffoldBook } from '../core/scaffold-book.ts';
import type { BlueprintSite, SkillContext } from '../core/skill-context.ts';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const STATE_IDS: Record<string, number> = {
  air: 0,
  stone: 1,
  dirt: 10,
  grass_block: 11,
  cobblestone: 14,
  short_grass: 120,
  snow: 121,
};

function makeBlock(name: string, pos: Vec3): ReturnType<Bot['blockAt']> {
  const isAirOrClutter = name === 'air' || name === 'short_grass' || name === 'snow';
  return {
    name,
    type: STATE_IDS[name] ?? 99,
    stateId: STATE_IDS[name] ?? 99,
    position: pos.clone(),
    boundingBox: isAirOrClutter ? 'empty' : 'block',
    diggable: name !== 'air',
    getProperties: () => ({}),
  } as unknown as ReturnType<Bot['blockAt']>;
}

function makeBot(blocks: Map<string, ReturnType<Bot['blockAt']>>, playerPos = new Vec3(0.5, 64, 0.5)) {
  const events = new EventEmitter();
  const dug: string[] = [];
  const key = (p: Vec3) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
  const getBlock = (p: Vec3) => blocks.get(key(p)) ?? makeBlock('air', new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)));
  const bot = Object.assign(events, {
    registry: { blocksByName: {}, itemsByName: {} },
    game: { dimension: 'minecraft:overworld' },
    entity: { position: playerPos.clone(), height: 1.8, eyeHeight: 1.62, width: 0.6, onGround: true, effects: {} },
    entities: {},
    inventory: { items: () => [], slots: [] },
    heldItem: null,
    blockAt: getBlock,
    canDigBlock: (b: NonNullable<ReturnType<Bot['blockAt']>>) =>
      Math.hypot(b.position.x + 0.5 - bot.entity.position.x, b.position.y + 0.5 - (bot.entity.position.y + 1.6), b.position.z + 0.5 - bot.entity.position.z) <= 4.5,
    digTime: () => 50,
    canSeeBlock: () => true,
    world: { raycast: () => null },
    unequip: async () => undefined,
    lookAt: async () => undefined,
    dig: async (b: NonNullable<ReturnType<Bot['blockAt']>>) => {
      dug.push(key(b.position));
      const air = makeBlock('air', b.position);
      blocks.set(key(b.position), air);
      events.emit('blockUpdate', b, air);
    },
    equip: async () => undefined,
    _client: { write: () => undefined },
  }) as unknown as Bot & { events: EventEmitter };
  return {
    bot,
    events,
    dug,
    setBlock: (name: string, x: number, y: number, z: number) => {
      const pos = new Vec3(x, y, z);
      const prev = getBlock(pos);
      const next = makeBlock(name, pos);
      blocks.set(key(pos), next);
      return { prev, next };
    },
  };
}

describe('Phase 0 critical build & scaffold fixes', () => {
  it('buildSpots populates targetState from call.state for both anchors and on-face calls', () => {
    const { bot } = makeBot(new Map());
    const spotsA = buildSpots(bot, {
      skill: 'build',
      material: 'oak_stairs',
      anchors: [[10, 64, 10]],
      state: 'minecraft:oak_stairs[facing=north,half=bottom]',
    });
    expect(spotsA).toHaveLength(1);
    expect(spotsA[0].targetState).toBe('minecraft:oak_stairs[facing=north,half=bottom]');

    const spotsB = buildSpots(bot, {
      skill: 'build',
      material: 'lantern',
      on: [{ at: [10, 66, 10], face: 'down' }],
      state: 'minecraft:lantern[hanging=true]',
    });
    expect(spotsB).toHaveLength(1);
    expect(spotsB[0].targetState).toBe('minecraft:lantern[hanging=true]');
  });

  it('tracks scaffolds placed onto replaceable vegetation and survives natural dirt->grass_block spread', async () => {
    const blocks = new Map<string, ReturnType<Bot['blockAt']>>();
    const { bot, events, dug, setBlock } = makeBot(blocks, new Vec3(0.5, 64, 0.5));
    setBlock('stone', 2, 63, 0);
    const { next: grassBefore } = setBlock('short_grass', 2, 64, 0);

    const dir = mkdtempSync(path.join(tmpdir(), 'scaf-p0-'));
    const book = new ScaffoldBook(path.join(dir, 'scaffolds.json'));
    attachTemporaryScaffoldBook(bot, book, { server: 'test', account: 'cormy' });
    const ctx = { aborted: () => false, scaffolds: book } as unknown as SkillContext;

    const scope = beginTemporaryScaffold(bot);
    const proof = prepareTemporaryScaffoldPlacement(bot, grassBefore);
    expect(proof).not.toBeNull();
    expect(armTemporaryScaffoldPlacement(bot, { x: 2, y: 64, z: 0 }, 'dirt')).toBe(1);
    const { next: placedDirt } = setBlock('dirt', 2, 64, 0);
    events.emit('blockUpdate', grassBefore, placedDirt);
    recordTemporaryScaffold(bot, proof, placedDirt);
    closeTemporaryScaffold(scope);

    // Natural grass spread turns dirt -> grass_block; authority must survive!
    const { next: spreadGrass } = setBlock('grass_block', 2, 64, 0);
    events.emit('blockUpdate', placedDirt, spreadGrass);

    const text = await reclaimPendingTemporaryScaffold(bot, ctx, {
      move: false,
      stepOff: false,
      includePersisted: true,
    });
    expect(dug).toEqual(['2,64,0']);
    expect(text).toContain('拆除 1 块');
  });

  it('reclaimSiteScaffold removes temporary dirt bridge below finished solid blueprint eave block', async () => {
    const blocks = new Map<string, ReturnType<Bot['blockAt']>>();
    const { bot, events, dug, setBlock } = makeBot(blocks, new Vec3(0.5, 64, 0.5));
    setBlock('stone', 2, 63, 0);
    const airBefore = bot.blockAt(new Vec3(2, 64, 0));

    const acc = acceptBlueprint({
      site_mode: 'new',
      size_xyz: [1, 2, 1],
      palette: ['minecraft:structure_void', 'minecraft:cobblestone'],
      layers: [[[0]], [[1]]],
    });
    expect(acc.ok).toBe(true);
    if (!acc.ok) return;
    const site: BlueprintSite = {
      key: 'eave-test',
      name: 'eave-test',
      blueprint: acc.blueprint,
      plan: acc.plan,
      anchor: [2, 64, 0],
      cursor: 0,
      survey: null,
    };
    const ctx = {
      aborted: () => false,
      blueprints: () => ({ keys: () => ['eave-test'], get: () => site }),
    } as unknown as SkillContext;

    const scope = beginTemporaryScaffold(bot);
    const proof = prepareTemporaryScaffoldPlacement(bot, airBefore);
    expect(armTemporaryScaffoldPlacement(bot, { x: 2, y: 64, z: 0 }, 'dirt')).toBe(1);
    const { next: placedDirt } = setBlock('dirt', 2, 64, 0);
    events.emit('blockUpdate', airBefore, placedDirt);
    recordTemporaryScaffold(bot, proof, placedDirt);
    closeTemporaryScaffold(scope);

    // Finished blueprint roof block lands directly on top of the temporary dirt bridge
    setBlock('cobblestone', 2, 65, 0);

    const text = await reclaimSiteScaffold(bot, ctx, 'eave-test');
    expect(dug).toEqual(['2,64,0']);
    expect(text).toContain('拆除 1 块');
  });

  it('findOverhangingVoidMounds catches dirt mounds inside structure_void directly above unbuilt lower floor cells', () => {
    const acc = acceptBlueprint({
      site_mode: 'new',
      size_xyz: [3, 3, 3],
      palette: ['minecraft:cobblestone', 'minecraft:structure_void'],
      layers: [
        [[0, 0, 0], [0, 0, 0], [0, 0, 0]],
        [[0, 0, 0], [0, 1, 0], [0, 0, 0]],
        [[1, 1, 1], [1, 1, 1], [1, 1, 1]],
      ],
    });
    expect(acc.ok).toBe(true);
    if (!acc.ok) return;
    const blocks = new Map<string, ReturnType<Bot['blockAt']>>();
    const { bot, setBlock } = makeBot(blocks, new Vec3(0.5, 74, 0.5));
    setBlock('dirt', 11, 74, 11);

    const anchor: [number, number, number] = [10, 73, 10];
    const diff = diffBlueprint(
      acc.blueprint,
      acc.plan,
      anchor,
      (x, y, z) => bot.blockAt(new Vec3(x, y, z))?.name ?? null,
    );
    expect(diff.conflicts).toHaveLength(0);

    const site: BlueprintSite = {
      key: 'castle-keep-v5',
      name: 'castle-keep-v5',
      blueprint: acc.blueprint,
      plan: acc.plan,
      anchor,
      cursor: 0,
      survey: null,
    };
    const mounds = findOverhangingVoidMounds(bot, site, anchor, diff, 10, new Set());
    expect(mounds).toHaveLength(1);
    expect(mounds[0].pos).toEqual([11, 74, 11]);
    expect(mounds[0].kind).toBe('should-be-air');
  });
});
