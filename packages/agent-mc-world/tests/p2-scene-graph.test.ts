import { afterEach, describe, expect, it, vi } from 'vitest';
import { methodHarness } from './method-harness.ts';
import { BlueprintBook } from '../core/blueprint-book.ts';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { ChestBook } from '../core/chests.ts';
import { observeSceneGraph } from '../core/scene-graph.ts';
import { WorksBook } from '../core/works.ts';

const rigs: ReturnType<typeof methodHarness>[] = [];
afterEach(() => {
  for (const r of rigs.splice(0)) r.close();
});

describe('P2-B lightweight 3D camp scene graph', () => {
  it('fuses blueprints, works clusters, deduplicated double chests, lighting, facilities, and open buildable pads', async () => {
    const r = methodHarness('1.21.1');
    rigs.push(r);

    // Natural flat grass terrain around [-14..14]
    for (let x = -14; x <= 14; x++) {
      for (let z = -14; z <= 14; z++) {
        r.set(x, 63, z, 'grass_block');
      }
    }

    // Facilities: door, bed, crafting_table, lantern, sign, and a double chest inside [-6..0, 64..67, -6..0]
    r.set(-3, 64, -3, 'crafting_table');
    r.set(-2, 64, -3, 'chest');
    r.set(-1, 64, -3, 'chest');
    r.set(-4, 65, -2, 'lantern');
    r.set(-3, 64, -1, 'oak_door');
    r.set(-5, 64, -4, 'red_bed');

    const blueprints = new BlueprintBook(null);
    const accepted = acceptBlueprint({
      site_mode: 'new',
      size_xyz: [5, 5, 5],
      axis_order: 'YZX',
      palette: ['minecraft:air', 'minecraft:oak_planks'],
      layers: [
        Array.from({ length: 5 }, () => Array(5).fill(1)),
        Array.from({ length: 5 }, () => Array(5).fill(0)),
        Array.from({ length: 5 }, () => Array(5).fill(0)),
        Array.from({ length: 5 }, () => Array(5).fill(0)),
        Array.from({ length: 5 }, () => Array(5).fill(1)),
      ],
    });
    if (!accepted.ok || !accepted.blueprint || !accepted.plan || !accepted.metrics) {
      throw new Error('Failed to build test blueprint');
    }
    blueprints.save({ key: 'cottage', name: 'Wooden Cottage' }, {
      blueprint: accepted.blueprint,
      plan: accepted.plan,
      metrics: accepted.metrics,
    });
    blueprints.bind('cottage', [-5, 64, -5]);
    blueprints.progress('cottage', accepted.plan.steps.length);

    const works = new WorksBook(null);
    works.note('overworld', 4, 63, -8, { kind: 'farmland', block: 'farmland', site: 'wheat-patch' });
    works.note('overworld', 5, 63, -8, { kind: 'crop', block: 'wheat', site: 'wheat-patch' });

    const chests = new ChestBook(null);
    const sharedItems = [{ name: 'oak_planks', count: 64, slot: 0 }];
    chests.remember('overworld', { x: -2, y: 64, z: -3 }, sharedItems, 1, 54, 'chest');
    chests.remember('overworld', { x: -1, y: 64, z: -3 }, sharedItems, 1, 54, 'chest');

    const graph = observeSceneGraph(
      r.bot as never,
      { blueprints, works, chests, realm: 'test', worldKey: 'test-world' },
      { radius: 14, maxTextChars: 7000 },
    );

    expect(graph.protocol).toBe('agent-mc-scene-graph/v1');
    expect(graph.structures.some(s => s.key === 'cottage' && s.source === 'blueprint' && s.completed)).toBe(true);
    expect(graph.structures.some(s => s.key === 'wheat-patch' && s.source === 'works')).toBe(true);
    const cottage = graph.structures.find(s => s.key === 'cottage')!;
    expect(cottage.reviewViewpoints).toHaveLength(3);

    // Double chest deduplicated to 1 entry and linked inside cottage
    expect(graph.storage.total).toBe(1);
    expect(graph.storage.examples[0]).toMatchObject({
      relation: 'inside',
      structureKey: 'cottage',
      itemKinds: 1,
    });

    expect(graph.lighting.level).toBe('dim');
    expect(graph.facilities.workstations.total).toBeGreaterThanOrEqual(1);
    expect(graph.facilities.doors.total).toBeGreaterThanOrEqual(1);
    expect(graph.facilities.beds.total).toBeGreaterThanOrEqual(1);

    // Open buildable pads must exist on untouched flat grass and avoid cottage & farm
    expect(graph.buildablePads.length).toBeGreaterThanOrEqual(1);
    for (const pad of graph.buildablePads) {
      expect(pad.maxSlope).toBe(0);
      expect(pad.anchor[0] + pad.size[0] - 1 < -5 || pad.anchor[0] > -1
        || pad.anchor[2] + pad.size[2] - 1 < -5 || pad.anchor[2] > -1).toBe(true);
    }

    // Strict budget cap enforcement
    const capped = observeSceneGraph(
      r.bot as never,
      { blueprints, works, chests, realm: 'test', worldKey: 'test-world' },
      { radius: 14, maxTextChars: 2200 },
    );
    expect(JSON.stringify(capped).length).toBeLessThanOrEqual(2200);

    // Live World dispatch via mc_observe { mode: "scene_graph" }
    vi.spyOn(r.world, 'connectionReadiness').mockReturnValue({ ready: true, phase: 'ready' });
    const tool = r.world.tools().find(t => t.name === 'mc_observe')!;
    const out = await tool.handler({ mode: 'scene_graph', radius: 12 }, { role: 'test', log: r.host.log }) as { text: string; data?: any };
    expect(out.data?.protocol).toBe('agent-mc-scene-graph/v1');
    const query = async (args:Record<string,unknown>) => tool.handler(args,{role:'test',log:r.host.log}) as Promise<any>;
    for(const detail of ['summary','full']) {
      expect((await query({mode:'scene_graph',detail})).data?.protocol).toBe(out.data.protocol);
      expect((await query({mode:'camp',detail})).failed).not.toBe(true);
    }
    for (const [args,path] of [
      [{mode:'scene_graph',radius:'9'},'/radius'],
      [{mode:'scene_graph',format:'dense'},'/format'],
      [{mode:'camp',radius:12},'/radius'],
      [{mode:'camp',detail:['full']},'/detail'],
      [{mode:'summary',radius:8},'/radius'],
      [{mode:'full'},'/mode'],
      [{mode:'voxels',bounds:[0,70,0,0,71,0]},'/bounds'],
      [{mode:'voxels',bounds:[0,0,0,0,1,0],cursor:'a'.repeat(500)},'/bounds'],
    ] as const) {
      const rejected=await query(args);
      expect(rejected.failed).toBe(true);
      expect(rejected.data).toMatchObject({reason:'invalid_spatial_query',executed:false,errors:[{path}]});
      expect(rejected.text).not.toContain('a'.repeat(500));
      expect((await query(rejected.data.minimal_legal_example)).failed).not.toBe(true);
    }
    expect(out.text.length).toBeLessThanOrEqual(7500);
  });
});

it('collapses only the same layout view while preserving fresh SDK output, evidence changes and full reads', async()=>{
  const r=methodHarness('1.21.1');
  rigs.push(r);
  vi.spyOn(r.world,'connectionReadiness').mockReturnValue({ready:true,phase:'ready'});
  const tool=r.world.tools().find(t=>t.name==='mc_observe')!;
  const read=async (radius=10,detail='summary',role='test')=>await tool.handler(
    {mode:'scene_graph',radius,detail},{role,log:r.host.log}) as any;
  const first=await read();
  expect(first.data.world.realm).toBeDefined();
  expect(JSON.parse(first.text).world).not.toHaveProperty('realm');
  expect(JSON.parse(first.text).world.dimension).toBe(first.data.world.dimension);
  const repeat=await read();
  expect(repeat.data.facilities).toEqual(first.data.facilities);
  expect(repeat.text.length).toBeLessThan(320);
  expect(JSON.parse(repeat.text).status).toBe('unchanged');
  expect(repeat.feedback?.terminalNoRetry).not.toBe(true);
  expect((await read()).feedback).toMatchObject({outcomeKind:'ok_reused',terminalNoRetry:true,redundantPoll:true});
  r.set(1,64,1,'crafting_table');
  const changed=await read();
  expect(JSON.parse(changed.text).facilities.workstations.total).toBeGreaterThan(0);
  expect(changed.feedback?.terminalNoRetry).not.toBe(true);
  const full=await read(10,'full');
  const expected=JSON.parse(JSON.stringify(full.data));
  delete expected.world.realm;
  expect(JSON.parse(full.text)).toStrictEqual(expected);
  expect(JSON.parse((await read(10,'summary','different-reader')).text).facilities).toBeDefined();
  expect(JSON.parse((await read(11,'summary','different-reader')).text).facilities).toBeDefined();
});

it('compares interleaved radii against their own last fresh layout and retires only verified repeats', async () => {
  const r=methodHarness('1.21.1');
  rigs.push(r);
  vi.spyOn(r.world,'connectionReadiness').mockReturnValue({ready:true,phase:'ready'});
  const tool=r.world.tools().find(t=>t.name==='mc_observe')!;
  const read=async(radius:number,detail='summary',role='test')=>await tool.handler(
    {mode:'scene_graph',radius,detail},{role,log:r.host.log}) as any;
  const first=await read(10);
  const second=await read(14);
  expect(JSON.parse(second.text).facilities).toBeDefined();
  for (const radius of [10,14]) {
    const again=await read(radius);
    expect(JSON.parse(again.text)).toMatchObject({radius,status:'unchanged'});
    expect(again.feedback).toMatchObject({code:'same_layout',outcomeKind:'ok_reused',redundantPoll:true});
    expect(again.data.facilities).toEqual((radius===10 ? first : second).data.facilities);
    expect(again.data.radius).toBe(radius);
  }
  const fresh=await read(10,'full');
  expect(JSON.parse(fresh.text).facilities).toBeDefined();
  r.set(1,64,1,'crafting_table');
  expect(JSON.parse((await read(14)).text).facilities.workstations.total).toBeGreaterThan(0);
  // A changed scan invalidates the other prior radius, even if the block is removed again.
  r.set(1,64,1,'air');
  expect(JSON.parse((await read(10)).text).facilities).toBeDefined();
  expect(JSON.parse((await read(14,'summary','different-reader')).text).facilities).toBeDefined();
  expect(JSON.parse((await read(10)).text).facilities).toBeDefined();
});

it('bounds radius history by the last full read, clock and reader identity',async () => {
  const { LayoutReadWindow }=await import('../core/readout-projection.ts');
  const w=new LayoutReadWindow();
  expect(w.same('A',8,'x',1000,false)).toBe(false);
  expect(w.same('A',12,'x',1001,false)).toBe(false);
  expect(w.same('A',8,'x',9000,false)).toBe(true);
  expect(w.same('A',8,'x',11000,false)).toBe(false);
  expect(w.same('A',8,'x',10999,false)).toBe(false);
  expect(w.same('A',8,'x',11000,true)).toBe(false);
  expect(w.same('A',8,'x',11001,false)).toBe(true);
  expect(w.same('B',8,'x',11002,false)).toBe(false);
  expect(w.same('A',8,'x',11003,false)).toBe(false);
});
