import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import { supportsViewerContentVersion, viewerParticlePacket } from '../core/viewer-content.mjs';
import { loadViewerSoundRegistry } from '../core/viewer-sound-registry.ts';
import { applyServerProfile } from '../core/server-profiles.ts';
import { SimpleVoiceChatLane } from '../core/simple-voice-chat-lane.ts';
import { ProximityVoiceLane } from '../core/proximity-voice-lane.ts';
import { MinecraftWorld } from '../core/world.ts';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { loadMinecraftClientConfig } from '../src/client/config-file.ts';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

describe('adaptive multi-server, 26.2/26.3 generalization, and mc_observe stall protection', () => {
  it('supports 26.2 and 26.3 in viewer content and dust RGB unpacking', () => {
    expect(supportsViewerContentVersion('1.20.4')).toBe(false);
    expect(supportsViewerContentVersion('1.20.6')).toBe(true);
    expect(supportsViewerContentVersion('1.21.1')).toBe(true);
    expect(supportsViewerContentVersion('26.1')).toBe(true);
    expect(supportsViewerContentVersion('26.2')).toBe(true);
    expect(supportsViewerContentVersion('26.3')).toBe(true);

    const dust263 = viewerParticlePacket({
      x: 1, y: 64, z: 2, offsetX: 0, offsetY: 0, offsetZ: 0, velocityOffset: 0, amount: 1,
      particle: { type: 'dust', data: { color: 0xff8040, scale: 1 } },
    }, { version: '26.3' });
    expect(dust263).not.toBeNull();
    expect(dust263?.color?.[0]).toBeCloseTo(1, 2);
    expect(dust263?.color?.[1]).toBeCloseTo(128 / 255, 2);
    expect(dust263?.color?.[2]).toBeCloseTo(64 / 255, 2);
  });

  it('dynamically shifts 1-based sound holder registries for 26.2 and 26.3', async () => {
    const res = await loadViewerSoundRegistry('/nonexistent', '26.3', {
      sounds: { 1: { name: 'entity.player.hurt' }, 2: { name: 'block.stone.break' } },
    });
    expect(res.source).toBe('minecraft-data');
    expect(res.registry.sounds?.[0]?.name).toBe('entity.player.hurt');
    expect(res.registry.sounds?.[1]?.name).toBe('block.stone.break');
  });

  it('inherits top-level simpleVoiceChat in mode:auto without leaking server-specific udpPort', () => {
    const base = {
      ...structuredClone(MINECRAFT_DEFAULTS),
      server: 'qdj',
      simpleVoiceChat: {
        enabled: true,
        mode: 'auto' as const,
        officialJar: '/mods/svc.jar',
        javaPath: '/bin/java',
        compatibilityVersion: 20,
        udpPort: 35527,
        viewerAudio: true,
      },
      servers: {
        qdj: { host: '192.168.3.163', port: 25565 },
        tig: { host: 'play.example.test', port: 42539, simpleVoiceChat: { enabled: true, mode: 'auto' as const, officialJar: '', javaPath: '', compatibilityVersion: 20, udpPort: 35527 } },
        muted: { host: 'silent.example.test', port: 25565, simpleVoiceChat: { enabled: false, officialJar: '', javaPath: '', compatibilityVersion: 20 } },
      },
    };
    const qdj = applyServerProfile(base, { AGENT_MC_SERVER: 'qdj' });
    expect(qdj.simpleVoiceChat?.mode).toBe('auto');
    expect(qdj.simpleVoiceChat?.officialJar).toBe('/mods/svc.jar');
    expect(qdj.simpleVoiceChat?.udpPort).toBeUndefined();

    const tig = applyServerProfile(base, { AGENT_MC_SERVER: 'tig' });
    expect(tig.simpleVoiceChat?.udpPort).toBe(35527);
    expect(tig.simpleVoiceChat?.officialJar).toBe('/mods/svc.jar');
    expect(tig.simpleVoiceChat?.viewerAudio).toBe(true);

    const muted = applyServerProfile(base, { AGENT_MC_SERVER: 'muted' });
    expect(muted.simpleVoiceChat?.enabled).toBe(false);
  });

  it('keeps SimpleVoiceChatLane dormant with zero opus/worker startup in mode:auto when server lacks SVC', () => {
    const opusFactory = vi.fn(() => ({ encode: vi.fn() }));
    const lane = new SimpleVoiceChatLane({
      config: () => ({ enabled: true, mode: 'auto', officialJar: '', javaPath: '', compatibilityVersion: 20 }),
      blob: () => null,
      opus: opusFactory as never,
    });
    const fakeBot = Object.assign(new EventEmitter(), {
      _client: Object.assign(new EventEmitter(), { state: 'play', write: vi.fn() }),
    });
    lane.sync({
      bot: fakeBot as never,
      stillCurrent: () => true,
      serverSvcProbe: () => ({ supported: false, channelPrefix: 'voicechat' }),
    });
    expect(lane.attached).toBe(false);
    expect(opusFactory).not.toHaveBeenCalled();
    expect(lane.status().handshakePhase).toBe('standby-no-server-svc');
  });

  it('skips /voice auto off in ProximityVoiceLane mode:auto when server does not advertise mcagent:voice', () => {
    const disableAutoSpeech = vi.fn();
    const fakeBot = Object.assign(new EventEmitter(), {
      _client: Object.assign(new EventEmitter(), { state: 'play', write: vi.fn() }),
    });
    const lane = new ProximityVoiceLane({
      config: () => ({ enabled: true, mode: 'auto', audioProducerUrl: '', outputMode: 'game-only' }),
      context: () => ({
        bot: fakeBot as never,
        generation: '1',
        world: { key: 'minecraft:overworld', revision: 1 },
        stillCurrent: () => true,
        disableAutoSpeech,
        serverSupportsPluginVoice: false,
      }),
      blob: () => null,
      hearing: () => {},
      changed: () => {},
    });
    lane.sync();
    expect(disableAutoSpeech).not.toHaveBeenCalled();
    expect(lane.canSpeak()).toBe(false);
  });

  it('decays mc_observe throttle counters across >=8s pauses and circuit-breaks repeated burst throttles', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-11T17:00:00Z'));
      const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS) });
      const observe = world.tools().find((t) => t.name === 'mc_observe')!;
      const mockBot = {
        version: '1.21.1',
        username: 'ag_CorMy',
        entity: {
          id: 1,
          position: new Vec3(10.5, 64, 10.5),
          velocity: new Vec3(0, 0, 0),
          yaw: 0,
          pitch: 0,
          eyeHeight: 1.62,
          onGround: true,
        },
        game: { dimension: 'overworld', gameMode: 'survival' },
        entities: {},
        players: {},
        time: { timeOfDay: 6000 },
        blockAt: (p: Vec3) => ({
          name: Math.floor(p.y) < 64 ? 'grass_block' : 'air',
          position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
          boundingBox: Math.floor(p.y) < 64 ? 'block' : 'empty',
          shapes: Math.floor(p.y) < 64 ? [[0, 0, 0, 1, 1, 1]] : [],
          getProperties: () => ({}),
        }),
        findBlocks: () => [],
      };
      (world as unknown as { bridge: { bot: unknown; connected: boolean } }).bridge = { bot: mockBot, connected: true };
      const call = () => observe.handler({ mode: 'summary' }, { role: 'main' }) as Promise<{ failed?: boolean; data?: Record<string, unknown> }>;

      // Calls 1..3 return full summary; call 4 triggers first throttle (non-failed); call 5 circuit-breaks (failed: true)
      await call();
      await call();
      await call();
      const firstThrottle = await call();
      expect(firstThrottle.data?.status).toBe('throttled');
      expect(firstThrottle.failed).not.toBe(true);

      const secondThrottle = await call();
      expect(secondThrottle.data?.status).toBe('throttled');
      expect(secondThrottle.failed).toBe(true);

      // Advance >= 8s (simulating a new wake): counters MUST decay so fresh observation succeeds!
      vi.advanceTimersByTime(8500);
      const afterDecay = await call();
      expect(afterDecay.data?.status).not.toBe('throttled');
      expect(afterDecay.failed).not.toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('loads private client config with top-level simpleVoiceChat.mode:auto and speechFloor cleanly', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mc-cfg-auto-'));
    try {
      const cfgFile = join(dir, 'servers.json');
      writeFileSync(cfgFile, JSON.stringify({
        dataDir: dir,
        world: {
          enabled: true,
          host: '192.168.3.163',
          port: 25565,
          username: 'ag_CorMy',
          server: 'qdj',
          simpleVoiceChat: {
            enabled: true,
            mode: 'auto',
            officialJar: '/mods/svc.jar',
            speechFloor: { url: 'http://127.0.0.1:18580', agent: 'cormy' },
          },
          servers: {
            qdj: { host: '192.168.3.163', port: 25565, version: '1.21.1' },
          },
        },
      }));
      const loaded = loadMinecraftClientConfig(cfgFile);
      expect(loaded.cfg.simpleVoiceChat?.mode).toBe('auto');
      expect(loaded.cfg.simpleVoiceChat?.speechFloor?.agent).toBe('cormy');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
