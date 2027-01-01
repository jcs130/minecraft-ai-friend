import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { afterEach, describe, expect, it } from 'vitest';
import { methodHarness } from './method-harness.ts';
import { assertExactCollectTarget } from '../core/skills-gather.ts';
import { summarizeSpatialObservation } from '../core/spatial-observation.ts';
import type { SkillCall } from '../core/skills.ts';
import { installWorldIdentity } from '../core/world-scope.ts';

const close: Array<() => void> = [];
afterEach(() => { for (const f of close.splice(0).reverse()) f(); });
function fixture(version: string) {
  const r = methodHarness(version);
  close.push(r.close);
  const b = r.bot as unknown as Bot;
  close.push(installWorldIdentity(b));
  const enter = (name: string) => r.bot._client.emit('respawn', { worldState: { name, dimension: 0 } });
  return { ...r, b, enter };
}

const current = 'minecraft:example_b';
const ground = (dimension?: string): SkillCall => ({
  skill:'goto', at:[24, 0, -16], groundY:true, ...(dimension ? {dimension} : {}),
});

describe.each(['1.21.1','1.21.11'])('material evidence and movement, %s', version => {
  it('keeps one actual visible coordinate per material distinct from the query anchor', async () => {
    const r = fixture(version);
    r.enter(current);
    r.set(1,64,0,'spruce_log');
    r.set(1,65,0,'spruce_log');
    const observe = r.world.tools().find(t => t.name === 'mc_observe')!;
    const ctx = { role:'test', log:r.host.log };
    const get = async () => await observe.handler({mode:'summary'}, ctx) as any;
    const first = await get();
    expect(first.failed).not.toBe(true);
    const row = (data: any) => data.summary.materials.find((m:any) => m.name === 'spruce_log');
    expect(row(first.data)).toMatchObject({ seenAt:[1,64,0] });
    const visible = JSON.parse(first.text.slice(first.text.indexOf('{')));
    expect(row(visible)).toEqual(row(first.data));
    expect(row(visible).seenAt).not.toEqual(visible.query_anchor);
    expect(r.bot.blockAt(new Vec3(...row(visible).seenAt)).name).toBe('spruce_log');
    expect(first.text.length).toBeLessThan(2000);
    expect(() => assertExactCollectTarget(r.b, {x:0,y:64,z:0}, 'spruce_log')).toThrow(/query_anchor.*seenAt/);
    expect(r.bot.blockAt(new Vec3(1,64,0)).name).toBe('spruce_log');
    expect((await get()).data.status).toBe('unchanged');
    r.set(1,64,0,'air');
    r.set(-1,64,0,'spruce_log');
    const moved = await get();
    expect(moved.data.changed).toBe(true);
    expect(row(moved.data).seenAt).toEqual([-1,64,0]);
    expect(row(first.data).seenAt).toEqual([1,64,0]);
  });

  const firstClick: SkillCall = {skill:'use', at:[7,65,8]};
  const lastClick: SkillCall = {skill:'use', at:[12,60,19]};
  it('reuses a future tail before an earlier leg has completed without claiming success', () => {
    const r = fixture(version); r.enter(current);
    const initial = r.exec.submitDetailed([firstClick, lastClick], 'replace');
    expect(initial.accepted).toBe(true);
    const again = r.exec.submitDetailed([lastClick], 'replace');
    expect(again.accepted).toBe(false);
    expect(again.rejection).toMatchObject({rule:'queue.pending',sameAction:true,existingTask:{id:initial.taskId,phase:'running'}});
    expect(r.exec.status().waiting).toHaveLength(0);
  });

  it('preserves a replacement that actually removes a different pending plan',()=>{
    const r=fixture(version);r.enter(current);
    const first=r.exec.submitDetailed([firstClick,lastClick],'replace');
    const pending=r.exec.submitDetailed([ground(current)],'append');
    expect(first.accepted&&pending.accepted).toBe(true);
    const change=r.exec.submitDetailed([lastClick],'replace');
    expect(change.accepted).toBe(true);
    expect(r.exec.status().waiting.map(row=>row.id)).toEqual([change.taskId]);
  });
  it.each(['append','now','changed','extra','preview'] as const)('respects intentional tail change: %s', kind => {
    const r=fixture(version);r.enter(current);
    const initial=r.exec.submitDetailed([ground(current),lastClick], 'replace');
    expect(initial.accepted).toBe(true);
    const next:SkillCall[]=kind==='changed'?[firstClick]:kind==='extra'?[lastClick,firstClick]
      :kind==='preview'?[{...lastClick,dryRun:true} as SkillCall]:[lastClick];
    const again=r.exec.submitDetailed(next,kind==='now'||kind==='append'?kind:'replace');
    expect(again.rejection?.rule).not.toBe('queue.pending');
    expect(again.rejection?.sameAction).not.toBe(true);
  });
  it('does not interrupt the active walk when the caller omits the known world', () => {
    const r = fixture(version);
    r.enter(current);
    const first = r.exec.submitDetailed([ground(current)], 'replace');
    expect(first.accepted).toBe(true);
    const next = r.exec.submitDetailed([ground()], 'now');
    expect(next.accepted).toBe(false);
    expect(next.rejection).toMatchObject({
      rule: 'queue.pending', sameAction: true, existingTask: {id:first.taskId, phase:'running'},
    });
    expect(r.exec.status().waiting).toHaveLength(0);
  });

  it.each([true,false])('reuses the same pending walk (explicit scope first = %s)', explicitFirst => {
    const r=fixture(version);
    r.enter(current);
    r.exec.pauseForExternal('test');
    const first=r.exec.submitDetailed([ground(explicitFirst ? current : undefined)], 'replace');
    expect(first.accepted).toBe(true);
    const id=r.exec.status().waiting[0]!.id;
    const next=r.exec.submitDetailed([ground(explicitFirst ? undefined : current)], 'append');
    expect(next.accepted).toBe(false);
    expect(next.rejection).toMatchObject({rule:'queue.pending',sameAction:true,existingTask:{id}});
    expect(r.exec.status().waiting.map(t=>t.id)).toEqual([id]);
  });

  function provisions(pinned:boolean,y=64,count=1):SkillCall[] {
    return [
      {skill:'goto',at:[8,y,-3],within:2,...(pinned ? {dimension:current} : {})},
      {skill:'take',item:'cooked_beef',count,at:[8,64,-3]},
      {skill:'eat',item:'cooked_beef'},
    ];
  }

  it.each([true,false])('retains the queued supply trip when only the leading world pin changes (%s)',pinned=>{
    const r=fixture(version);r.enter(current);
    r.set(8,64,-3,'chest');
    const journey=r.exec.submitDetailed([ground(current)],'replace');
    const order=r.exec.submitDetailed(provisions(pinned),'replace');
    expect([journey.accepted,order.accepted]).toEqual([true,true]);
    const duplicate=r.exec.submitDetailed(provisions(!pinned),'afterCheckpoint');
    expect(duplicate.accepted).toBe(false);
    expect(duplicate.rejection).toMatchObject({rule:'queue.pending',sameAction:true,existingTask:{id:order.taskId,phase:'waiting'}});
    const status=r.exec.status();
    expect(status.running?.id).toBe(journey.taskId);
    expect(status.waiting.map(t=>t.id)).toEqual([order.taskId]);
  });

  it('keeps precise height, quantity, route policy and world visit in a compound approach',()=>{
    const r=fixture(version); r.enter(current); r.set(8,64,-3,'chest');
    r.exec.pauseForExternal('test');
    const batch=provisions(true);
    expect(r.exec.submitDetailed(batch,'replace').accepted).toBe(true);
    const other=(steps:SkillCall[])=>expect(r.exec.submitDetailed(steps,'append').rejection?.sameAction).not.toBe(true);
    other(provisions(false,65));
    other(provisions(false,64,2));
    for(const changed of [{walkOnly:true},{groundY:true},{dimension:'test:unrelated'},{dryRun:true}]){
      const next=provisions(false);
      Object.assign(next[0]!,changed);
      other(next);
    }
    r.enter('test:unrelated');r.enter(current);
    other(provisions(false));
  });

  it('does not fold a walk across a native world epoch or a different movement constraint', () => {
    const r=fixture(version);
    r.enter(current);
    r.exec.pauseForExternal('test');
    expect(r.exec.submitDetailed([ground(current)], 'replace').accepted).toBe(true);
    const different = (c:SkillCall) => {
      const next=r.exec.submitDetailed([c], 'append');
      expect(next.rejection?.sameAction).not.toBe(true);
    };
    different({...ground(),walkOnly:true} as SkillCall);
    different({skill:'goto',at:[24,64,-16]});
    different(ground('minecraft:overworld'));
    r.enter('minecraft:example_a');
    r.enter(current);
    different(ground());
  });

  it('does not infer the native world from a dimension type alone', () => {
    const r=fixture(version);
    r.exec.pauseForExternal('test');
    expect(r.exec.submitDetailed([ground('minecraft:overworld')], 'replace').accepted).toBe(true);
    expect(r.exec.submitDetailed([ground()], 'append').rejection?.sameAction).not.toBe(true);
  });
});

it('uses only current visible rows, never a palette entry alone, and keeps summaries small', () => {
  const palette=Array.from({length:10},(_,i)=>({name:'material_'+i}));
  const blocks=palette.slice(0,9).map((_,i)=>[21-i,40,-18,i]);
  const data={kind:'voxels',format:'visible',blocks,palette};
  const rows=(d:object)=>summarizeSpatialObservation(d).materials as Array<{name:string;seenAt?:number[]}>;
  const a=rows(data);
  expect(a.filter(x=>x.seenAt)).toHaveLength(4);
  expect(a.some(x=>x.name==='material_9')).toBe(false);
  for (const row of a) if (row.seenAt)
    expect(blocks.some(([x,y,z,i])=>palette[i]!.name===row.name&&String(row.seenAt)===String([x,y,z]))).toBe(true);
  expect(rows({...data, format:'dense',summary:{materials:[{name:'material_9',cells:10}]}})[0]?.seenAt).toBeUndefined();
  expect(rows({...data,blocks:[[NaN,0,3,0]]})[0]?.seenAt).toBeUndefined();
});

it('dense XYZ uses only reported visible cells from the exact page (x fastest)',()=>{
  const data={kind:'voxels',format:'dense',order:'y,z,x; x fastest',frame:{feet:[-2,10,8]},
    bounds:[-4,9,7,-2,10,8],cells:[1,0,-1,0,0,0,0,0,0,0,1,-1],
    summary:{materials:[{name:'air',cells:8},{name:'cobblestone',cells:2}]},
    palette:[{name:'air'},{name:'cobblestone'}]};
  const read=(p:object)=>summarizeSpatialObservation(p).materials as Array<{seenAt?:number[]}>;
  expect(read(data)[0]?.seenAt).toBeUndefined();
  expect(read(data)[1]?.seenAt).toEqual([-3,10,8]);
  expect(read({...data,order:'other'})[1]?.seenAt).toBeUndefined();
  expect(read({...data,cells:[1]})[1]?.seenAt).toBeUndefined();
});
