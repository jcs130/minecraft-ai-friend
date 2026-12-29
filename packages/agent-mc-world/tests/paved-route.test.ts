import type { Bot } from 'mineflayer';
import { afterEach, expect, it, vi } from 'vitest';
import { installWorldIdentity } from '../core/world-scope.ts';
import { PathSurvey, surfaceUnchanged, type PathProbe } from '../core/path-proof.ts';
import { loadedSurfaceReader } from '../core/path-sight.ts';
import { parseSteps } from '../core/skills.ts';
import { followRoute } from '../core/follow-route.ts';
import { deckRoute, walkingPlanHint } from '../core/paved-route.ts';
import type { PositionXYZ } from '../core/blueprint.ts';
import type { PavedWalk } from '../core/route-contract.ts';
import { methodHarness } from './method-harness.ts';

afterEach(()=>vi.useRealTimers());
const material='cobblestone', dimension='test:slope';
const slope:PositionXYZ[]=[[0,63,0],[1,64,0],[2,64,0],[2,65,1],[2,66,2],[3,66,2],[4,65,2]];
function hill(cells:PositionXYZ[]=slope) {
  vi.useFakeTimers();
  const h=methodHarness('1.21.11');
  const bot=h.bot as unknown as Bot, survey=new PathSurvey();
  const detach=installWorldIdentity(bot);
  h.bot._client.emit('login',{worldName:dimension});
  const anchor=cells.reduce<PositionXYZ>((a,p)=>a.map((v,i)=>Math.min(v,p[i]!)) as PositionXYZ,cells[0]!);
  const size=cells.reduce<PositionXYZ>((a,p)=>a.map((v,i)=>Math.max(v,p[i]!-anchor[i]!+1)) as PositionXYZ,[1,1,1]);
  const layers=Array.from({length:size[1]},()=>Array.from({length:size[2]},()=>Array<string>(size[0]).fill('structure_void')));
  for(const [x,y,z] of cells) {
    h.set(x,y,z,material);
    layers[y-anchor[1]]![z-anchor[2]]![x-anchor[0]]='minecraft:'+material;
  }
  const [x,y,z]=cells[0]!;
  h.bot.entity.position.set(x+.5,y+1,z+.5);
  const site:any={versionId:'v1',anchor,key:'trail',blueprint:{layers,size_xyz:size,site_mode:'retrofit'}};
  const read=loadedSurfaceReader(bot);
  const walkedTrail=vi.fn((p:PositionXYZ[],id:string)=>survey.recordWalk(dimension,p,id,read));
  const ctx:any={taskId:1,aborted:()=>false,blueprints:()=>({get:()=>site,walkedTrail})};
  const probe:PathProbe={source:'path',walk:true,at:cells[0]!,to:cells.at(-1)!,minCells:2,is:material,dimension};
  const check=()=>survey.verify(probe,dimension,probe.to,read,(p,m,j)=>surfaceUnchanged(read,p,m,j));
  const call:PavedWalk={blueprint:'trail',to:probe.to,dimension,timeoutMs:90_000};
  const run=async (extra:Partial<PavedWalk>={})=>{
    let done=false,res='',err:any;
    void followRoute(bot,{...call,...extra},ctx).then(s=>{res=s;done=true;},e=>{err=e;done=true;});
    for(let t=0;t<2000&&!done;t++) await vi.advanceTimersByTimeAsync(50);
    expect(done).toBe(true);
    if(err) throw err;
    return JSON.parse(res);
  };
  return {h,bot,probe,check,site,run,ctx,walkedTrail,close:()=>{detach();h.close();}};
}

it('requires a bound design with an integral destination, separate from a polyline',()=>{
  const step={skill:'follow_route',blueprint:'trail',to:slope.at(-1)};
  expect(parseSteps([step])).not.toHaveProperty('error');
  for(const invalid of [{to:[1,2.5,3]},{to:undefined},{avoid:[]},{waypoints:[]},{radius:.17},{timeoutMs:0}])
    expect(parseSteps([{...step,...invalid}])).toHaveProperty('error');
});
it('walks every cell around bends, up and down; just inspecting the endpoints cannot pass',async()=>{
  const t=hill();
  try{
    expect(t.check().verdict).toBe('unknown');
    expect(await t.run({dryRun:true})).toMatchObject({arrived:false,dryRun:true,cells:slope.length});
    expect(t.walkedTrail).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(await t.run()).toMatchObject({arrived:true,landed:slope.length});
    expect(t.walkedTrail).toHaveBeenCalledWith(slope,material);
    expect(t.check().verdict).toBe('ok');
    expect(Object.values(t.h.keys).some(Boolean)).toBe(false);
    t.h.set(2,64,0,'air');
    expect(t.check().verdict).not.toBe('ok');
    t.h.set(2,64,0,material);
    expect(t.check().verdict).not.toBe('ok');
  }finally{t.close();}
});
it('rejects gaps and unknown footholds; no diagonal shortcuts',()=>{
  const t=hill([[0,63,0],[0,62,0],[1,63,1]]);
  try{
    expect(()=>deckRoute(t.site,[0,63,0],[1,63,1])).toThrow(/连续/);
    expect(()=>deckRoute(t.site,[0,62,0],[1,63,1])).toThrow(/站/);
  }finally{t.close();}
});
it.each(['correction','obstruction','identity','cancel','rebind','off-track','timeout'])('releases inputs and withholds proof on %s',async kind=>{
  const t=hill();
  try{
    const before=t.bot.listenerCount('physicsTick');
    setTimeout(()=>{
      if(kind==='correction') t.h.bot.emit('forcedMove');
      if(kind==='obstruction') t.h.set(2,65,0,'lava');
      if(kind==='identity') t.h.bot._client.emit('respawn',{worldName:'test:other'});
      if(kind==='cancel') t.ctx.aborted=()=>true;
      if(kind==='rebind') t.site.anchor=[0,62,0];
      if(kind==='off-track') t.bot.entity.position.z=2.5;
    },150);
    await expect(t.run(kind==='timeout'?{timeoutMs:500}:{})).rejects.toBeTruthy();
    expect(t.walkedTrail).not.toHaveBeenCalled();
    expect(Object.values(t.h.keys).some(Boolean)).toBe(false);
    expect(t.bot.listenerCount('physicsTick')).toBe(before);
  }finally{t.close();}
});

it('offers the exact starting feet and binds the subsequent walk to the requested pavement',async()=>{
  const t=hill();
  try {
    const goal={slot:4,text:'inspect the trail',plan:{steps:[]}} as any;
    const desk={get:()=>t.site,keys:()=>['trail']};
    const hint=walkingPlanHint(goal,t.probe,desk);
    const { steps }=JSON.parse(hint.split('mc_do ')[1]!);
    expect(steps).toEqual([{skill:'goto',at:[0,64,0],exact:true,walkOnly:true},
      {skill:'follow_route',blueprint:'trail',at:slope[0],to:slope.at(-1)}]);
    expect(parseSteps(steps)).not.toHaveProperty('error');
    expect(parseSteps([{...steps[1],at:[0,63.5,0]}])).toHaveProperty('error');
    expect(walkingPlanHint(goal,t.probe,desk,[0,64,0])).not.toContain('"goto"');
    expect(walkingPlanHint(goal,{...t.probe,is:'gold_block'},desk)).not.toContain('mc_do ');
    t.bot.entity.position.set(1.5,65,.5);
    await expect(t.run({at:slope[0]})).rejects.toThrow('exact:true');
    expect(t.walkedTrail).not.toHaveBeenCalled();
    expect(t.check().verdict).not.toBe('ok');
    t.bot.entity.position.set(.5,64,.5);
    t.bot.entity.velocity.set(0,0,0);
    await vi.advanceTimersByTimeAsync(300);
    expect(t.bot.entity.onGround).toBe(true);
    expect(await t.run({at:slope[0]})).toMatchObject({arrived:true,landed:slope.length});
    expect(t.check().verdict).toBe('ok');
  } finally {t.close();}
});
