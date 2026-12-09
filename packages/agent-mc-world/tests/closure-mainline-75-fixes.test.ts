import { describe, expect, it, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { Vec3 } from 'vec3';
import {
  canClickBlockFace,
  interactionBlockVisible,
  visibleInteractionFace,
} from '../core/perception-sight.ts';
import { installMineflayerFixes } from '../core/mineflayer-fixes.ts';
import { WorksBook, matchesWorkBlock, normalizeWorksDimension } from '../core/works.ts';
import { SvcViewerAudio } from '../core/svc-viewer-audio.ts';
import { SvcPublicSpeech } from '../core/svc-public-speech.ts';
import { createOfficialOpusCodec } from '../src/simple-voice-chat.ts';
import { skillExcavate } from '../core/skills-dig.ts';
import { ChestBook } from '../core/chests.ts';

function makeVoxelBot(blocks: Map<string, { name: string; shapes?: number[][]; diggable?: boolean }>, pos = new Vec3(0.5, 64, 0.5)) {
  const key = (p: Vec3) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
  const blockAt = (p: Vec3) => {
    const cell = new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
    const entry = blocks.get(key(cell));
    const name = entry?.name ?? 'air';
    const shapes = entry?.shapes ?? (name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]]);
    return {
      name,
      position: cell,
      shapes,
      boundingBox: shapes.length ? 'block' : 'empty',
      diggable: entry?.diggable ?? name !== 'air',
      type: name === 'air' ? 0 : 1,
      metadata: 0,
      getProperties: () => ({}),
    };
  };
  const bot: any = Object.assign(new EventEmitter(), {
    entity: { position: pos, eyeHeight: 1.62, yaw: 0, pitch: 0 },
    entities: {},
    game: { dimension: 'overworld', gameMode: 'survival' },
    registry: {
      version: { minecraftVersion: '1.21.1' },
      blocksByName: {
        chest: { name: 'chest', diggable: true, material: 'wood', hardness: 2.5 },
        crafting_table: { name: 'crafting_table', diggable: true, material: 'wood', hardness: 2.5 },
      },
    },
    blockAt,
    world: { getBlock: blockAt },
    canSeeBlock: () => true,
    canDigBlock: () => true,
    lookAt: vi.fn(async () => {}),
    dig: vi.fn(async (block: any) => {
      blocks.delete(key(block.position));
    }),
    digTime: () => 50,
    _updateBlockState: vi.fn(),
    placeBlock: vi.fn(async (ref: any, face: Vec3) => {
      const dest = ref.position.plus(face);
      blocks.set(key(dest), { name: 'cobblestone' });
    }),
    heldItem: { name: 'cobblestone', count: 16 },
    inventory: { items: () => [{ name: 'cobblestone', count: 16, type: 4 }] },
    _client: Object.assign(new EventEmitter(), { write: vi.fn(), state: 'play' }),
  });
  return bot;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('closure-mainline-75 Pillar 1: through-block placement & digging LOS', () => {
  it('rejects clicking the far face of a wall or placing behind a solid ceiling/wall', () => {
    const blocks = new Map<string, { name: string; shapes?: number[][] }>([
      ['2,64,0', { name: 'stone' }],
      ['2,65,0', { name: 'stone' }],
      ['2,66,0', { name: 'stone' }],
    ]);
    const bot = makeVoxelBot(blocks, new Vec3(0.5, 64, 0.5));
    // Clicking the WEST (-x) face of [2,65,0] faces the player at x=0.5 -> allowed.
    expect(canClickBlockFace(bot, new Vec3(2, 65, 0), new Vec3(-1, 0, 0))).toBe(true);
    // Clicking the EAST (+x) far face of [2,65,0] to place at [3,65,0] through the stone wall -> rejected!
    expect(canClickBlockFace(bot, new Vec3(2, 65, 0), new Vec3(1, 0, 0))).toBe(false);
    // Clicking the TOP (+y) face of [2,66,0] when eye is at y=65.62 (below y=67) -> rejected!
    expect(canClickBlockFace(bot, new Vec3(2, 66, 0), new Vec3(0, 1, 0))).toBe(false);
  });

  it('rejects digging a block behind glass or a solid wall (interactionBlockVisible)', () => {
    const blocks = new Map<string, { name: string; shapes?: number[][] }>([
      ['1,65,0', { name: 'glass' }],
      ['2,65,0', { name: 'oak_planks' }],
      ['2,64,0', { name: 'stone_slab', shapes: [[0, 0, 0, 1, 0.5, 1]] }],
      ['1,64,0', { name: 'stone' }],
    ]);
    const bot = makeVoxelBot(blocks, new Vec3(0.5, 64, 0.5));
    // Glass is visually transparent, so sight might see through it, but interaction ray MUST be blocked!
    expect(interactionBlockVisible(bot, new Vec3(2, 65, 0))).toBe(false);
    // Glass itself is directly visible for interaction.
    expect(interactionBlockVisible(bot, new Vec3(1, 65, 0))).toBe(true);
    expect(visibleInteractionFace(bot, new Vec3(1, 65, 0))).toEqual(new Vec3(-1, 0, 0));
  });

  it('installMineflayerFixes blocks through-wall bot.placeBlock and through-glass bot.dig', async () => {
    const blocks = new Map<string, { name: string; shapes?: number[][] }>([
      ['1,65,0', { name: 'glass' }],
      ['2,65,0', { name: 'stone' }],
    ]);
    const bot = makeVoxelBot(blocks, new Vec3(0.5, 64, 0.5));
    installMineflayerFixes(bot, { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } as any);

    await expect(bot.placeBlock(bot.blockAt(new Vec3(2, 65, 0)), new Vec3(1, 0, 0))).rejects.toThrow(/隔着.*放置|背面/);
    await expect(bot.dig(bot.blockAt(new Vec3(2, 65, 0)))).rejects.toThrow(/遮挡|被.*挡住|无可见交互面/);
  });
});

describe('closure-mainline-75 Pillar 2: WorksBook normalization, legacy claim & chest/workstation removal', () => {
  it('normalizes dimension prefixes, matches evolved blocks, and claims legacy cells in box', () => {
    expect(normalizeWorksDimension('minecraft:overworld')).toBe('overworld');
    expect(normalizeWorksDimension('overworld')).toBe('overworld');
    expect(matchesWorkBlock('dirt', 'grass_block')).toBe(true);
    expect(matchesWorkBlock('oak_log', 'stripped_oak_log')).toBe(true);
    expect(matchesWorkBlock('copper_block', 'weathered_copper_block')).toBe(true);
    expect(matchesWorkBlock('oak_planks', 'cobblestone')).toBe(false);

    const works = new WorksBook(null);
    works.note('minecraft:overworld', 10, 64, 20, { kind: 'built', block: 'oak_planks', site: 'castle', world: null });
    expect(works.at('overworld', 10, 64, 20)?.world).toBeNull();

    const claimed = works.claimLegacyInBox('overworld', 'minecraft:world_new', [8, 63, 18], [12, 66, 22]);
    expect(claimed).toBe(1);
    expect(works.at('overworld', 10, 64, 20)?.world).toBe('minecraft:world_new');
  });

  it('gives an actionable built:remove hint when storage:remove targets a crafting_table', async () => {
    const blocks = new Map<string, { name: string }>([['2,64,0', { name: 'crafting_table' }]]);
    const bot = makeVoxelBot(blocks, new Vec3(0.5, 64, 0.5));
    const ctx: any = {
      works: new WorksBook(null),
      chests: new ChestBook(null),
      log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
      aborted: () => false,
      signal: new AbortController().signal,
    };
    await expect(
      skillExcavate(bot, { skill: 'excavate', anchors: [[2, 64, 0]], storage: 'remove' } as any, ctx),
    ).rejects.toThrow(/built.*remove/);
  });

  it('allows single-cell storage:remove + built:remove on an own chest with an attached oak_wall_sign', async () => {
    const blocks = new Map<string, { name: string; shapes?: number[][] }>([
      ['2,64,0', { name: 'chest' }],
      ['2,64,1', { name: 'oak_wall_sign', shapes: [[0, 0.25, 0, 1, 0.75, 0.125]] }],
    ]);
    const bot = makeVoxelBot(blocks, new Vec3(0.5, 64, 0.5));
    const works = new WorksBook(null);
    works.note('overworld', 2, 64, 1, { kind: 'built', block: 'oak_wall_sign', site: null, world: null });
    const ctx: any = {
      works,
      chests: new ChestBook(null),
      log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
      aborted: () => false,
      signal: new AbortController().signal,
    };
    const res = await skillExcavate(bot, { skill: 'excavate', anchors: [[2, 64, 0]], storage: 'remove', built: 'remove' } as any, ctx);
    expect(res).toContain('挖开了 1/1 块');
    expect(blocks.has('2,64,0')).toBe(false);
  });
});

describe('closure-mainline-75 Pillar 5: SVC monotonic viewer pacing, HTTP 503 diagnostics & audio codec mode', () => {
  it('paces SvcViewerAudio frames monotonically at ~20 ms/frame without Windows 31.25 ms stretch', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: URL, init?: RequestInit) => {
      const { id } = JSON.parse(String(init?.body ?? '{}'));
      if (url.pathname === '/v1/release') return Response.json({ ok: true });
      return Response.json({ id, state: 'granted' });
    }));
    const audio = new SvcViewerAudio({ speechFloor: () => ({ url: 'http://127.0.0.1:25280', agent: 'test' }) });
    const arrivalTimes: number[] = [];
    audio.subscribe(
      (frame) => {
        if (frame && !frame.ended) arrivalTimes.push(performance.now());
      },
      async () => {},
    );
    const frameCount = 25; // 25 * 20 ms = 500 ms nominal (old delay(20) on Windows took ~780 ms!)
    const reqId = '11111111-1111-4111-8111-111111111111';
    const finish = audio.beginNativeSend(reqId);
    for (let i = 0; i < frameCount; i++) {
      audio.publish({ kind: 'outgoing', requestId: reqId, sequence: String(i), ended: false, opus: Buffer.of(1, 2, 3) });
    }
    audio.publish({ kind: 'outgoing', requestId: reqId, sequence: String(frameCount), ended: true, opus: Buffer.alloc(0) });
    finish({ requestId: reqId, frames: frameCount, state: 'sent', transport: 'simple-voice-chat', recipientHeard: 'unknown' });
    await audio.settled();

    expect(arrivalTimes).toHaveLength(frameCount);
    const spanMs = arrivalTimes.at(-1)! - arrivalTimes[0]!;
    // 24 intervals * 20 ms = 480 ms nominal; monotonic pacing stays well under 620 ms (vs ~750 ms unpaced on Windows).
    expect(spanMs).toBeGreaterThanOrEqual(420);
    expect(spanMs).toBeLessThan(640);
  });

  it('surfaces upstream JSON error details in SvcPublicSpeech instead of bare HTTP status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ error: 'drama-rs is unavailable: connection refused' }),
      { status: 503, headers: { 'content-type': 'application/json' } },
    )));
    const receipts: Array<Record<string, unknown>> = [];
    const speech = new SvcPublicSpeech((r) => receipts.push(r));
    speech.enqueue(
      { id: 'c1', text: '测试语音离线报错', channel: 'public', status: 'sent', sentAt: new Date().toISOString() } as any,
      'http://127.0.0.1:18431',
      {
        current: () => true,
        send: async () => ({ requestId: 'x', state: 'sent', transport: 'simple-voice-chat', frames: 1, recipientHeard: 'unknown' }),
      },
    );
    await vi.waitFor(() => expect(receipts.some((r) => r.state === 'failed')).toBe(true));
    const failed = receipts.find((r) => r.state === 'failed');
    expect(String(failed?.reason)).toContain('SVC_ARTIFACT_HTTP_503');
    expect(String(failed?.reason)).toContain('drama-rs is unavailable');
  });

  const officialJar = process.env.SVC_OFFICIAL_JAR;
  it.skipIf(!officialJar || !existsSync(officialJar))('encodes program audio with OPUS_APPLICATION_AUDIO (cmd 4) in OfficialSvcOpusOracle', async () => {
    const codec = createOfficialOpusCodec({ jar: officialJar!, javaPath: process.env.SVC_JAVA });
    try {
      const pcm = new Int16Array(960);
      for (let i = 0; i < 960; i++) pcm[i] = Math.round(12000 * Math.sin((2 * Math.PI * 440 * i) / 48000));
      const voip = await codec.encode(pcm);
      const audio = await codec.encode(pcm, { program: true });
      expect(voip.length).toBeGreaterThan(2);
      expect(audio.length).toBeGreaterThan(2);
      const decoded = await codec.decode!(audio);
      expect(decoded.length).toBe(960);
    } finally {
      codec.close?.();
    }
  }, 15_000);
});
