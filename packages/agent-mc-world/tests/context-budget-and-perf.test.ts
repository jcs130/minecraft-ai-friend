import { describe, expect, it } from 'vitest';
import { Vec3 } from 'vec3';
import { renderQueue } from '../core/executor.ts';
import { compactOptionsForText, minecraftOptionsFromSnapshot, readMinecraftOptions } from '../core/options.ts';
import { narrateWorldSegments, type WorldSnapshot } from '../core/terrain.ts';
import { methodHarness } from './method-harness.ts';

function baseSnapshot(entities: WorldSnapshot['entities']): WorldSnapshot {
  return {
    realTime: '2026-12-07T00:30:00+08:00',
    dimension: 'overworld',
    worldKey: 'minecraft:world_new',
    worldType: 'overworld',
    position: { x: -873.5, y: 62.5, z: 294.5 },
    yaw: 0,
    pitch: 0,
    facing: 'north',
    biome: 'lukewarm_ocean',
    standingOn: 'water',
    footing: { kind: 'fluid', block: 'water', grounded: false },
    motion: 'idle',
    onGround: false,
    inWater: false,
    oxygen: 20,
    health: 20,
    maxHealth: 20,
    food: 20,
    timeOfDay: 6000,
    isRaining: false,
    invSynced: true,
    inventory: [],
    equipment: [],
    heldItem: null,
    effects: [],
    entities,
    entitiesOmitted: 0,
    entityObservation: { view: 'omnidirectional', range: 64, nearbyOccludedRange: 8 },
    blocksScanned: true,
    nearbyBlocks: [],
    terrain: [],
    players: [],
  } as unknown as WorldSnapshot;
}

describe('context budget & runtime performance optimizations', () => {
  it('collapses >=3 unnamed schooling ambient fish into one nearest-entity group and suppresses snapshot churn when fish drift slightly', () => {
    const boat = {
      entityId: 18496, name: 'oak_boat', kind: 'other', visible: true,
      distance: 0.6, direction: 'west', dy: 0, note: 'entityId=18496',
    };
    const makeCod = (id: number, distance: number, direction: string) => ({
      entityId: id, name: 'cod', kind: 'passive', visible: true,
      distance, direction, dy: -2, note: `entityId=${id}`,
    });
    const namedCod = {
      entityId: 99999, name: 'cod', kind: 'passive', visible: true,
      distance: 4.2, direction: 'north', dy: 0, customName: '小金鱼', note: 'entityId=99999',
    };
    const snap1 = baseSnapshot([
      boat,
      namedCod,
      makeCod(17291, 6.3, 'west'),
      makeCod(17292, 6.9, 'west'),
      makeCod(17293, 9.8, 'south'),
      makeCod(17294, 12.9, 'southwest'),
      makeCod(17295, 16.4, 'south'),
      makeCod(17296, 20.9, 'west'),
    ] as unknown as WorldSnapshot['entities']);

    const seg1 = narrateWorldSegments(snap1).find(s => s.key === 'life')!;
    // Boat, named fish, and nearest unnamed cod remain explicitly visible with exact entityIds
    expect(seg1.text).toContain('entityId=18496');
    expect(seg1.text).toContain('小金鱼');
    expect(seg1.text).toContain('entityId=17291');
    expect(seg1.text).toContain('等共 6 只（6.3–20.9 格）');
    // Distant duplicate schooling cod entityIds are collapsed out of snapshot text
    expect(seg1.text).not.toContain('entityId=17294');
    expect(seg1.text).not.toContain('entityId=17296');

    // Slight fish school drift (same count band 5-7, same nearest distance bucket) produces identical life cmp (NO spurious delta!)
    const snap2 = baseSnapshot([
      boat,
      namedCod,
      makeCod(17291, 6.8, 'southwest'),
      makeCod(17292, 7.5, 'south'),
      makeCod(17293, 11.2, 'west'),
      makeCod(17294, 14.1, 'west'),
      makeCod(17295, 18.0, 'southwest'),
      makeCod(17296, 22.1, 'south'),
    ] as unknown as WorldSnapshot['entities']);
    const seg2 = narrateWorldSegments(snap2).find(s => s.key === 'life')!;
    expect(seg2.cmp).toBe(seg1.cmp);
  });

  it('breaks hungry repeat lookups without caching discovery or hiding changes', async () => {
    const r = methodHarness('1.21.11');
    try {
      const w = r.world as any;
      const bot = r.bot as any;
      const meal = { food: 4, candidates: 0, paused: 2 };
      const options = { schema: 'minecraft-options/v1', context: { sampledAt: 't1', food: 4, carriedFood: 0 },
        options: [{ id: 'core.food-production', intents: ['food'], title: '补给', evidence: ['original'] }] };
      w.requestFacts = () => ({ options, readiness: {meal} });
      const tool = r.world.tools().find(t=>t.name==='mc_options')!;
      const read = async(role='main') => {
        const res = await tool.handler({intent:'food'},{role,log:r.host.log} as any) as any;
        expect(res.failed).not.toBe(true);
        expect(res.meta.discovery.options).toEqual(options.options);
        return JSON.parse(res.text);
      };
      expect((await read()).options).toHaveLength(1);
      const first = w.foodLookup.at;
      options.context.sampledAt='t2';
      for(let i=0;i<14;i++) expect(await read()).toMatchObject({status:'unchanged',context:{sampledAt:'t2'}});
      expect(w.foodLookup.at).toBe(first);
      expect(w.recentlyReadFood(first+60_000,meal)).toBe(false);
      expect(w.recentlyReadFood(first-1,meal)).toBe(false);
      expect((await read('other')).options).toHaveLength(1);
      expect((await read()).options).toHaveLength(1);
      options.options[0]!.evidence=['new supply'];
      expect((await read()).options).toHaveLength(1);
      bot.entity.position.x += 2;
      expect((await read()).options).toHaveLength(1);
      w.connectionGeneration++;
      expect((await read()).options).toHaveLength(1);
      meal.candidates++;
      expect((await read()).options).toHaveLength(1);
      expect((await read()).options).toHaveLength(1);
    } finally { r.close(); }
  });

  it('compacts mc_options LLM JSON text by lifting shared core source and filtering irrelevant context while preserving full meta', async () => {
    const r = methodHarness('1.21.11');
    try {
      const snap = {
        realTime: '2026-12-07T00:30:00+08:00', invSynced: true,
        inventory: [{ name: 'bread', count: 6 }, { name: 'oak_log', count: 4 }],
        equipment: [],
        entities: [{ entityId: 42, name: 'turtle', kind: 'passive', visible: true, distance: 27.12628051451003 }],
        food: 20, inWater: false, oxygen: 20,
      } as unknown as WorldSnapshot;
      const opts = minecraftOptionsFromSnapshot(snap, { bread: { foodPoints: 5 } }, {
        freeSlots: 10, task: null, travelling: false, restriction: null,
      });
      // Entity distance rounded cleanly to 1 decimal
      expect(opts.context.nearbyAnimals?.[0]?.distance).toBe(27.1);

      const full = readMinecraftOptions(opts, { intent: 'explore' });
      const compact = compactOptionsForText(full) as any;
      const fullLen = JSON.stringify(full).length;
      const compactLen = JSON.stringify(compact).length;
      expect(compactLen).toBeLessThan(fullLen * 0.78);
      expect(compact.defaultSource?.kind).toBe('core');
      expect(compact.options.every((o: any) => !('source' in o) && !('intents' in o) && typeof o.support === 'string')).toBe(true);
      expect(compact.context.boatSupplies).toBeUndefined();
      expect(compact.context.meleeEquipment).toBeUndefined();

      // Live mc_options tool returns compact text AND retains complete raw discovery in meta
      const tool = r.world.tools().find(t => t.name === 'mc_options')!;
      const res = await tool.handler({ intent: 'explore' }, { role: 'test', log: r.host.log }) as { text: string; meta?: { discovery?: any } };
      const parsedText = JSON.parse(res.text);
      expect(parsedText.defaultSource?.kind).toBe('core');
      expect(res.meta?.discovery?.options?.[0]?.source?.kind).toBe('core');
    } finally {
      r.close();
    }
  });

  it('compacts mc_observe summary frame precision, deduplicates single-step renderQueue, and avoids repeating 5KB actionContract within 60s', async () => {
    // 1) renderQueue eliminates redundant step text on single-step tasks
    const qText = renderQueue({
      running: {
        id: 362, label: '去坐标 (-760,63,720)', step: '去坐标 (-760,63,720)',
        stepIndex: 0, stepCount: 1, elapsedMs: 0, taskElapsedMs: 0, pos: { x: -775, y: 63, z: 700 },
      },
      waiting: [], hold: null,
    } as never);
    expect(qText).toContain('正在做任务#362「去坐标 (-760,63,720)」(第 1/1 步)');
    expect(qText.match(/去坐标 \(-760,63,720\)/g)).toHaveLength(1);

    // 2) mc_observe summary rounds long float coordinates in text while preserving full data.frame
    const r = methodHarness('1.21.11');
    try {
      r.bot.entity.position = new Vec3(-872.5042873169645, 64.00123456789, 294.49959501587153);
      const observe = r.world.tools().find(t => t.name === 'mc_observe')!;
      const obsRes = await observe.handler({ mode: 'summary' }, { role: 'test', log: r.host.log }) as any;
      const obsText = JSON.parse(obsRes.text);
      expect(obsText.frame.position).toEqual([-872.5, 64, 294.5]);
      expect(obsText.frame.eye).toBeUndefined();
      expect(obsText.frame.feet).toBeUndefined();
      expect(obsText.readout.remainingCount).toBeUndefined();
      // Full data still retains raw coordinates
      expect(obsRes.data.frame.position[0]).toBeCloseTo(-872.504287, 5);
      const explicit = await observe.handler({ mode: 'summary', detail: 'full' }, { role: 'test', log: r.host.log });
      expect(JSON.parse(explicit.text).frame.position).toEqual(obsRes.data.frame.position);
      expect(JSON.parse(explicit.text).frame.eye).toBeDefined();

      // 3) mc_do parameter validation sends bounded guidance first and a compact reminder on immediate repeat
      const mcDo = r.world.tools().find(t => t.name === 'mc_do')!;
      const bad = { steps: [{ skill: 'use', item: '大背包', open: true }] };
      const context = { role: 'test', log: r.host.log, turnId: 'turn-first' };
      const firstErr = await mcDo.handler(bad, context);
      const secondErr = await mcDo.handler(bad, context);
      const newTurnErr = await mcDo.handler(bad, { ...context, turnId: 'turn-next' });
      expect(firstErr.failed).toBe(true);
      expect(secondErr.failed).toBe(true);
      expect(firstErr.text).toContain('actionContract');
      expect(firstErr.text.length).toBeGreaterThan(1000);
      expect(secondErr.text).toContain('本轮回执已提供 use 参数摘要');
      expect(secondErr.text).not.toContain('已内联');
      expect(secondErr.text.length).toBeLessThan(firstErr.text.length * 0.5);
      expect(newTurnErr.text).toBe(firstErr.text);
    } finally {
      r.close();
    }
  });
});
