import { describe, expect, it } from 'vitest';
import { renderBagReadout, renderQueueReadout } from '../core/readouts.ts';
import type { QueueStatus } from '../core/executor.ts';
import type { WorldSnapshot } from '../core/terrain.ts';
import { narrateWorldSegments } from '../core/terrain.ts';

function sampleSnapshot(): WorldSnapshot {
  return {
    position: { x: 0, y: 64, z: 0 },
    dimension: 'overworld',
    world: null,
    health: 20,
    maxHealth: 20,
    food: 20,
    oxygen: 20,
    inWater: false,
    invSynced: true,
    inventorySync: { phase: 'ready' },
    timeOfDay: 1000,
    realTime: '2026-12-02T03:00:00+08:00',
    light: 15,
    raining: false,
    biome: 'plains',
    gameMode: 'survival',
    flight: { allowed: false, flying: false, canFly: false, source: 'none' },
    heldItem: 'torch',
    heldItemDisplayName: null,
    inventory: [{ name: 'torch', count: 8 }],
    cursorItem: null,
    xpLevel: 10,
    equipment: [
      {
        slot: 'head',
        name: 'netherite_helmet',
        displayName: '银月清歌',
        durability: { left: 407, max: 407 },
        enchantments: [
          { name: 'protection', level: 255 },
          { name: 'fire_protection', level: 255 },
          { name: 'blast_protection', level: 255 },
          { name: 'projectile_protection', level: 255 },
          { name: 'respiration', level: 255 },
          { name: 'aqua_affinity', level: 1 },
          { name: 'thorns', level: 255 },
          { name: 'mending', level: 1 },
          { name: 'unbreaking', level: 255 },
        ],
      },
      {
        slot: 'chest',
        name: 'diamond_chestplate',
        displayName: '护胸',
        durability: { left: 500, max: 528 },
        enchantments: [{ name: 'protection', level: 4 }, { name: 'unbreaking', level: 3 }],
      },
    ],
    effects: [],
    entities: [],
    entitiesOmitted: 0,
    entityObservation: { radius: 32, entityCount: 0, hostileCount: 0, playerCount: 0, dropCount: 0 },
    standingOn: 'grass_block',
    footing: { block: 'grass_block', safe: true, note: '' },
    nearbyBlocks: [],
    blocksScanned: false,
    players: [],
    terrain: [],
    vehicle: null,
  } as unknown as WorldSnapshot;
}

describe('readout context budgets', () => {
  it('compacts equipment enchantment lists with more than 2 entries while preserving short lists verbatim', () => {
    const bag = renderBagReadout(sampleSnapshot());
    expect(bag).toContain('头银月清歌（下界合金头盔）（9项附魔） 407/407');
    expect(bag).not.toContain('水下速掘');
    expect(bag).toContain('胸护胸（钻石胸甲）（保护IV·耐久III） 500/528');
    expect(bag.indexOf('穿着:')).toBeLessThan(bag.indexOf('包里:'));
    expect(narrateWorldSegments(sampleSnapshot()).find(segment => segment.key === 'equip')?.text)
      .toContain('头银月清歌（下界合金头盔）（9项附魔） 407/407');
  });

  it('bounds default summary queue readout while preserving taskId pointer and full mode', () => {
    const queue: QueueStatus = { running: null, waiting: [], hold: null };
    const huge = '详细过程记录 '.repeat(800);
    const last = {
      at: '03:10:00',
      kind: 'task',
      taskId: 42,
      text: huge,
      steps: [{ step: 1, why: 'blocked', detail: { text: huge, chars: huge.length, truncated: false } }],
    };
    const summary = renderQueueReadout(queue, last, 'summary');
    expect(summary.length).toBeLessThanOrEqual(2200);
    expect(summary).toContain('mc_queue {"taskId":42}');

    const summaryNoId = renderQueueReadout(queue, { at: '03:10:00', kind: 'task', text: huge }, 'summary');
    expect(summaryNoId.length).toBeLessThanOrEqual(2200);

    const full = renderQueueReadout(queue, last, 'full');
    expect(full.length).toBeGreaterThan(2200);
    expect(full).toContain(huge);
  });
});
