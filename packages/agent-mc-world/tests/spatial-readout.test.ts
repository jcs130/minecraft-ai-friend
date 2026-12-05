import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { describe, expect, it, vi } from 'vitest';
import { observeSpatial } from '../core/spatial-observation.ts';
import { spatialReadout } from '../src/client/index.ts';
import { SPATIAL_READOUT_TEXT_RESERVE } from '../core/spatial-readout.ts';
import { methodHarness } from './method-harness.ts';
import { installWorldIdentity } from '../core/world-scope.ts';

vi.mock('../core/perception-sight.ts', async load => ({ ...await load<typeof import('../core/perception-sight.ts')>(), observedBlock: () => true, observedEntity: () => true }));

const receipt = () => ({source:'client-visible-world',kind:'voxels',format:'dense',observedAt:'2026-10-29T00:00:00Z',
  observed_at:'2026-10-29T00:00:00Z',dimension:'overworld',frame:{position:[1.5,64,1.5],feet:[1,64,1]},
  coverage:{origin:[1,64,1],requestedBounds:[1,64,1,17,66,1],requestedCount:51,returnedCount:51,remainingCount:0,
    coverageComplete:true,unknownCount:39},complete:false,retryable:false,next_safe_read:null,next:null,
  bounds:[1,64,1,17,66,1],cells:[0,1,-1],palette:[{name:'chest',stateId:203,properties:{waterlogged:false}}]});

describe('shared current spatial read feedback',()=>{
  it.each([
    {mode:'sites' as const,sites:[[1,64,1]] as [number,number,number][]},
    {mode:'rays' as const,rays:[[0,0,2]] as [number,number,number][]},
    {mode:'voxels' as const,format:'visible' as const,bounds:[0,0,0,1,1,1] as [number,number,number,number,number,number]},
    {mode:'voxels' as const,format:'dense' as const,bounds:[0,0,0,1,1,1] as [number,number,number,number,number,number]},
  ])('retains actual map identity for $mode/$format even when both maps have overworld physics',input=>{
    const r=methodHarness('1.21.1'),b=r.bot as unknown as Bot,dispose=installWorldIdentity(b);
    try{
      b._client.emit('login',{worldState:{name:'minecraft:overworld'}});
      const first=observeSpatial(b,input);
      b._client.emit('respawn',{worldState:{name:'minecraft:aincrad'}});
      const second=observeSpatial(b,input);
      expect(first).toMatchObject({dimension:'overworld',world:{key:'minecraft:overworld'},readout:{worldKey:'minecraft:overworld',dimensionType:'overworld'}});
      expect(second).toMatchObject({dimension:'overworld',world:{key:'minecraft:aincrad',source:'vanilla-respawn'},readout:{worldKey:'minecraft:aincrad',dimensionType:'overworld'}});
      expect(second.readout!.selection).not.toBe(first.readout!.selection);
      expect(second.readout!.revision).not.toBe(first.readout!.revision);
      b._client.emit('respawn',{worldState:{name:'minecraft:aincrad'}});
      expect(observeSpatial(b,input).readout!.revision).toBe(second.readout!.revision);
      expect(r.said).toEqual([]);
      expect(JSON.stringify(second.readout).length).toBeLessThan(SPATIAL_READOUT_TEXT_RESERVE);
    }finally{dispose();r.close();}
  });
  it('does not replace an unknown map with its known dimension type or fabricate one for older receipts',()=>{
    const r=methodHarness('1.21.1');
    try{
      const data=observeSpatial(r.bot as unknown as Bot,{mode:'sites',sites:[[1,64,1]]});
      expect(data).toMatchObject({dimension:'overworld',world:{key:null,source:'unknown'},readout:{worldKey:null,dimensionType:'overworld'}});
      expect(spatialReadout(receipt())).toMatchObject({worldKey:null,dimensionType:'overworld'});
    }finally{r.close();}
  });
  it('distinguishes an exhausted partial scan from a pending action or missing next page',()=>{
    const data=receipt(),before=structuredClone(data),r=spatialReadout(data)!;
    expect(r).toMatchObject({protocol:'agent-mc-spatial-read/v1',historical:false,kind:'voxels',
      scanComplete:true,knownComplete:false,remainingCount:0,unknownCount:39,unknownUnit:'cells',retryable:false,continuationAvailable:false});
    expect(r.interpretation).toContain('扫描已读完');expect(r.interpretation).toContain('不是排队结果');
    expect(JSON.stringify(r).length).toBeLessThan(SPATIAL_READOUT_TEXT_RESERVE);
    expect(data).toEqual(before);
  });
  it('ignores only sample time and opaque continuation identity, preserving numeric scene changes',()=>{
    const data=receipt(),first=spatialReadout(data)!;
    const repeated={...data,observedAt:'2026-10-29T01:00:00Z',observed_at:'2026-10-29T01:00:00Z',next:{cursor:'another-handle'}};
    expect(spatialReadout(repeated)!.revision).toBe(first.revision);
    for(const changed of [{...data,cells:[1,1,-1]},{...data,frame:{...data.frame,position:[2.5,64,1.5]}},
      {...data,palette:[{name:'chest',stateId:204,properties:{waterlogged:false}}]}]){
      expect(spatialReadout(changed)!.revision).not.toBe(first.revision);
    }
    expect(spatialReadout({...data,bounds:[2,64,1,18,66,1]})!.selection).not.toBe(first.selection);
  });
  it('keeps omitted counts unknown and does not infer read evidence from prose or another source',()=>{
    expect(spatialReadout({text:'unknown 39; complete'})).toBeNull();
    expect(spatialReadout({...receipt(),source:'historical-note'})).toBeNull();
    expect(spatialReadout({...receipt(),coverage:{},retryable:undefined})!).toMatchObject({scanComplete:null,unknownCount:null,remainingCount:null,retryable:null});
  });
  it('puts actual read coverage before a capped dense body and exposes it through the native read-only tool',async()=>{
    const r=methodHarness('1.21.1');
    const dispose=installWorldIdentity(r.bot as unknown as Bot);
    r.bot._client.emit('login',{worldState:{name:'minecraft:aincrad'}});
    try{
      const submit=vi.spyOn(r.exec,'submit'),position=r.bot.entity.position.clone();
      const feet=r.bot.entity.position.floored();
      r.bot.blockAt=((p:Vec3)=>p.x>r.bot.entity.position.x+3?null:p.x===feet.x+2&&p.y===feet.y&&p.z===feet.z
        ?{name:'chest',stateId:203,shapes:[[0,0,0,1,1,1]],getProperties:()=>({})}
        :{name:'air',stateId:0,shapes:[],getProperties:()=>({})}) as never;
      const tool=r.world.tools().find(x=>x.name==='mc_observe')!;
      const result=await tool.handler({mode:'voxels',bounds:[0,0,0,16,2,0]},{role:'test',log:r.host.log});
      if(typeof result==='string')throw Error('Expected native structured read');
      expect(result.meta?.observation).toMatchObject({protocol:'agent-mc-spatial-read/v1',historical:false,scanComplete:true,unknownCount:39});
      expect(result.text.slice(0,1200)).toContain('扫描已读完');
      expect(result.text.slice(0,1500)).toContain('"name":"chest"');
      expect(result.data?.readout).toEqual(result.meta?.observation);
      expect(result.meta?.observation).toMatchObject({worldKey:'minecraft:aincrad',dimensionType:'overworld'});
      expect(result.text.slice(0,1200)).toContain('"worldKey":"minecraft:aincrad"');
      expect(submit).not.toHaveBeenCalled();expect(r.bot.entity.position.equals(position)).toBe(true);
    }finally{dispose();r.close();}
  });
  it('keeps real dense numeric cells and complete original data alongside the prefix',()=>{
    const bot={entity:{id:1,position:new Vec3(0.5,64,0.5),yaw:0,pitch:0},entities:{},game:{dimension:'overworld'},
      blockAt:()=>({name:'stone',stateId:1,shapes:[[0,0,0,1,1,1]],getProperties:()=>({})})} as unknown as Bot;
    const data=observeSpatial(bot,{mode:'voxels',format:'dense',bounds:[0,0,0,0,0,0]});
    expect(data).toMatchObject({readout:{scanComplete:true,knownComplete:true,unknownCount:0},cells:[0],palette:[{stateId:1}]});
    expect(Object.keys(data)[0]).toBe('readout');
  });

  it('compacts mc_observe text readout without mutating structured data/meta and nudges after 3 consecutive observes', async () => {
    const r = methodHarness('1.21.1'), dispose = installWorldIdentity(r.bot);
    r.bot._client.emit('login', { worldState: { name: 'minecraft:aincrad' } });
    try {
      const tool = r.world.tools().find(x => x.name === 'mc_observe')!;
      const first = await tool.handler({ mode: 'summary' }, { role: 'main', log: r.host.log });
      if (typeof first === 'string') throw Error('Expected structured observe result');
      expect(first.text).not.toContain('"selection":');
      expect(first.text).not.toContain('"revision":');
      expect((first.meta?.observation as { selection?: string })?.selection).toMatch(/^[0-9a-f]{64}$/);
      expect((first.data?.readout as { selection?: string })?.selection).toMatch(/^[0-9a-f]{64}$/);
      const second = await tool.handler({ mode: 'summary' }, { role: 'main', log: r.host.log });
      if (typeof second === 'string') throw Error('Expected structured observe result');
      expect(second.text).toContain('"status":"unchanged"');
      expect(second.text).not.toContain('"summary":');
      expect(second.text).not.toContain('"readout":');
      expect(second.text.length).toBeLessThan(first.text.length);
      expect(second.data?.summary).toBeDefined();
      expect((second.meta?.observation as { selection?: string })?.selection).toMatch(/^[0-9a-f]{64}$/);
      const third = await tool.handler({ mode: 'summary' }, { role: 'main', log: r.host.log });
      if (typeof third === 'string') throw Error('Expected structured observe result');
      expect(third.text).toContain('已连续观察多次');
    } finally {
      dispose();
      r.close();
    }
  });

  it('reports factual openExits for observed corridor voxels and clearBearings/furthestHit for rays summaries', async () => {
    const r = methodHarness('1.21.1'), dispose = installWorldIdentity(r.bot);
    r.bot._client.emit('login', { worldState: { name: 'minecraft:aincrad' } });
    try {
      const feet = r.bot.entity.position.floored();
      // 1-wide north-south stone corridor: floor stone at y-1, walls east/west at x±1, open air along z (north/south)
      r.bot.blockAt = ((p: Vec3) => {
        if (p.y < feet.y) return { name: 'stone', stateId: 1, shapes: [[0, 0, 0, 1, 1, 1]], getProperties: () => ({}) };
        if (p.y >= feet.y + 2) return { name: 'stone', stateId: 1, shapes: [[0, 0, 0, 1, 1, 1]], getProperties: () => ({}) };
        if (p.x === feet.x) return { name: 'air', stateId: 0, shapes: [], getProperties: () => ({}) };
        return { name: 'stone', stateId: 1, shapes: [[0, 0, 0, 1, 1, 1]], getProperties: () => ({}) };
      }) as never;
      const tool = r.world.tools().find(x => x.name === 'mc_observe')!;
      const voxelsRes = await tool.handler({ mode: 'summary' }, { role: 'main', log: r.host.log });
      if (typeof voxelsRes === 'string') throw Error('Expected structured voxels observe result');
      expect((voxelsRes.data?.summary as { openExits?: string[] })?.openExits).toEqual(['north', 'south']);
      expect(voxelsRes.text).toContain('"openExits":["north","south"]');

      const raysRes = await tool.handler({ mode: 'rays', rays: [[0, 0, 12], [0, 90, 12], [0, -90, 12], [0, 180, 12]] }, { role: 'main', log: r.host.log });
      if (typeof raysRes === 'string') throw Error('Expected structured rays observe result');
      const raySummary = raysRes.data?.summary as { clearRays?: number; clearBearings?: string[]; furthestClear?: { worldBearing: string | null; range: number } };
      expect(raySummary.clearRays).toBeGreaterThanOrEqual(2);
      expect(raySummary.clearBearings).toEqual(expect.arrayContaining(['north', 'south']));
      expect(raySummary.furthestClear?.range).toBeGreaterThanOrEqual(12);
    } finally {
      dispose();
      r.close();
    }
  });
});
