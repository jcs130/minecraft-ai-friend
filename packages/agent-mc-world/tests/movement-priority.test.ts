import { describe, expect, it } from 'vitest';
import { Vec3 } from 'vec3';
import { landFlight } from '../core/flight.ts';
import { IdleBehaviorController, type IdleBehaviorScene } from '../core/idle-behavior.ts';
import { JourneyObserver, journeyOpportunityText, type JourneySample } from '../core/journey.ts';
import { snapshotFromBot } from '../core/terrain.ts';
import { diagText } from '../core/travel.ts';

function botAt(position: Vec3, velocity: Vec3, read: (p: Vec3) => any, onGround = false) {
  return {
    entity: { position, onGround, width: 0.6, height: 1.8, velocity },
    entities: {},
    registry: {},
    game: { dimension: 'overworld' },
    time: {},
    players: {},
    inventory: { items: () => [], slots: [] },
    blockAt: (p: Vec3) => read(p.floored()),
  };
}

const air = { name: 'air', shapes: [] };
const solid = { name: 'grass_block', shapes: [[0, 0, 0, 1, 1, 1]] };

describe('priority-driven travel and smooth movement guards', () => {
  it('announces high-value village/landmark discoveries on 60-block exploration legs with P1/P2 priority guidance', () => {
    const observer = new JourneyObserver();
    const input: JourneySample = {
      scope: 'realm:account',
      generation: '1',
      atMs: 1_000,
      dimension: 'overworld',
      position: [0, 64, 0],
      safeToConsider: true,
      intent: { taskId: 7, stepIndex: 0, destination: [60, 64, 0], dimension: 'overworld' },
      cues: [{ kind: 'landmark', key: 'bell:12,64,4', label: 'bell', position: [12, 64, 4], source: 'visible-block', observedAtMs: 1_000 }],
    };
    const cueReport = observer.observe(input)!;
    expect(cueReport).not.toBeNull();
    expect(cueReport.reason).toBe('cue');
    expect(journeyOpportunityText(cueReport)).toContain('P1 高价值发现');
    expect(journeyOpportunityText(cueReport)).toContain('afterCheckpoint');

    input.cues = [];
    input.atMs = 62_000;
    input.position = [30, 64, 0];
    const progressReport = observer.observe(input)!;
    expect(progressReport.reason).toBe('progress');
    expect(journeyOpportunityText(progressReport)).toContain('P2 常规推进');
    expect(journeyOpportunityText(progressReport)).toContain('mc_stop');
  });

  it('guides 3D noStand failures clearly toward 2D [x, z] surface navigation', () => {
    const text = diagText({ kind: 'noStand' });
    expect(text).toContain('目标那一格站不进人');
    expect(text).toContain('二维 [x, z]');
    expect(text).toContain('at:[x, z]');
  });

  it('defers movement idle actions (stroll/wander) until minMovementIdleMs while keeping look actions responsive', async () => {
    let nowMs = 1_000;
    const executed: string[] = [];
    const scene: IdleBehaviorScene = {
      generation: 'g1',
      candidates: [
        { id: 'stroll', label: 'stroll', category: 'move' },
        { id: 'look_left', label: 'look_left', category: 'look' },
      ],
      state: {},
    };
    const controller = new IdleBehaviorController({
      now: () => nowMs,
      random: () => 0.0, // would always pick 'move' family if eligible
      config: () => ({
        enabled: true,
        selector: 'random',
        minIdleMs: 6_000,
        minMovementIdleMs: 20_000,
        minIntervalMs: 5_000,
        maxIntervalMs: 5_000,
      }),
      host: {
        scene: () => scene,
        execute: async (id) => { executed.push(id); },
        record: () => {},
      },
    });

    // Establish idle baseline at t=1000
    controller.tick();
    expect(executed).toEqual([]);

    // At 7s idle (>= minIdleMs 6s, < minMovementIdleMs 20s): look action runs, NOT stroll
    nowMs = 8_000;
    controller.tick();
    await new Promise((r) => setTimeout(r, 0));
    expect(executed).toEqual(['look_left']);

    // Once truly idle >= 20s and past interval: movement family becomes eligible
    nowMs = 22_000;
    controller.tick();
    await new Promise((r) => setTimeout(r, 0));
    expect(executed).toEqual(['look_left', 'stroll']);
  });

  it('does not classify a routine 1-block step-down as falling, while still reporting true drops', () => {
    // Routine 1-block step-down: feet at y=63.9, solid ground at y=63.0 (0.9 blocks below), vy = -3.6 b/s
    const stepDown = botAt(
      new Vec3(0.5, 63.9, 0.5),
      new Vec3(0.12, -0.18, 0),
      p => p.equals(new Vec3(0, 62, 0)) ? solid : air,
      false,
    );
    const stepSnap = snapshotFromBot(stepDown, { scanBlocks: false });
    expect(stepSnap.motion).not.toBe('falling');

    // Genuine drop off a ledge: no ground within 1.5 blocks below, vy = -3.6 b/s
    const cliffDrop = botAt(
      new Vec3(0.5, 66.0, 0.5),
      new Vec3(0.05, -0.18, 0),
      p => p.equals(new Vec3(0, 60, 0)) ? solid : air,
      false,
    );
    const cliffSnap = snapshotFromBot(cliffDrop, { scanBlocks: false });
    expect(cliffSnap.motion).toBe('falling');
  });

  it('notes that land is unnecessary when already grounded and not flying', async () => {
    const groundedBot: any = {
      _client: { state: 'play' },
      entity: { position: new Vec3(0.5, 64, 0.5), onGround: true, width: 0.6, height: 1.8, velocity: new Vec3(0, 0, 0) },
      entities: {},
      registry: {},
      game: { dimension: 'overworld', gameMode: 'survival' },
      blockAt: (p: Vec3) => p.floored().equals(new Vec3(0, 63, 0)) ? solid : air,
      setControlState: () => {},
    };
    const msg = await landFlight(groundedBot, () => false);
    expect(msg).toContain('已在安全地面');
    expect(msg).toContain('无需调用 land');
  });
});
