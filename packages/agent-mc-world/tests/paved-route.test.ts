import { roadNoteConflict } from '../core/path-claims.ts';
import { reserveCarriedPathMaterials } from '../core/goal-materials.ts';
import { goalSurplusIssue } from '../core/skills-container.ts';
import { boundTrailHint, measuredPavingGaps, reviewPavementPatch, trailHistory } from '../core/paved-route.ts';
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

it.each([
  {rise:-1,burst:3,offset:0}, {rise:-1,burst:5,offset:0},
  {rise:0,burst:4,offset:1}, {rise:0,burst:4,offset:2},
  {rise:1,burst:5,offset:1}, {rise:1,burst:5,offset:2},
])('brakes on rise=$rise during $burst catch-up ticks, offset=$offset',async ({rise,burst,offset})=>{
  const y=63+rise;
  const route:PositionXYZ[]=rise<0
    ? [[0,67,0],[0,66,1],[0,65,2],[0,64,3],[1,64,3]]
    : [[0,63,0],[0,y,1],[1,y,1],[2,y,1]];
  const t=hill(route);
  let injected=false,frame=0;
  const inject=()=>{
    const pos=t.bot.entity.position;
    if (injected || pos.z<1 || frame++!==offset) return;
    injected=true;
    for(let n=1;n<burst;n++) t.h.physicsFrame();
  };
  try {
    t.bot.on('physicsTick',inject);
    expect(await t.run()).toMatchObject({arrived:true,landed:route.length});
    expect(injected).toBe(true);
    expect(t.check().verdict).toBe('ok');
    expect(Object.values(t.h.keys).some(Boolean)).toBe(false);
  } finally {t.bot.off('physicsTick',inject);t.close();}
});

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

it('holds only witnessed holes on a blocked path and releases the stock after repair, pause, world or plan change',async()=>{
  const t=hill([[0,63,0],[1,64,0],[2,64,0]]);
  try {
    const desk={get:()=>t.site,keys:()=>['trail']};
    t.site.startedAt=10;
    const step={state:'pending',verify:[t.probe],blocker:{reason:'uncertain'}};
    const g={slot:1,status:'blocked',plan:{steps:[step]}} as any;
    const stacks=[{name:material,count:27}];
    const measure=(probe:PathProbe)=>measuredPavingGaps(t.bot,()=>desk,probe);
    const rows=(reserve=true)=>{
      const list:Parameters<typeof reserveCarriedPathMaterials>[0]=[];
      reserveCarriedPathMaterials(list,[g,{...g,slot:2}],dimension,{[material]:{stackSize:64}},reserve?stacks:[],measure,reserve);
      return list;
    };
    t.h.set(1,64,0,'air');
    expect(rows()).toEqual([]); // no clairvoyant holds
    await expect(t.run()).rejects.toThrow(/路面/);
    t.bot.entity.position.set(50,65,0);
    expect(boundTrailHint(t.bot,desk,t.probe,false,true)).toContain('上次见路面 [1,64,0]');
    expect(rows()).toEqual([{item:material,required:1,slots:[1,2]}]);
    expect(rows(false)).toEqual(rows()); // also when there's nothing in the bag
    const floor={materialFloor:()=>rows()[0]?.required??0};
    expect(goalSurplusIssue(stacks,27,floor)).toBeTruthy();
    expect(goalSurplusIssue(stacks,26,floor)).toBeNull();
    g.status='paused';expect(rows()).toEqual([]);g.status='blocked';
    step.state='verified';expect(rows()).toEqual([]);step.state='pending';
    expect(measure({...t.probe,dimension:'test:other'})).toEqual([]);
    t.site.versionId='v2';expect(rows()).toEqual([]);t.site.versionId='v1';
    const read=t.bot.blockAt;
    t.bot.blockAt=()=>null as never;
    expect(rows()[0]?.required).toBe(1); // moving too far to see it is not evidence of a fix
    t.bot.blockAt=read;
    t.h.set(1,64,0,material);
    expect(rows()).toEqual([]);
    expect(trailHistory(t.bot,desk,t.probe)).toContain('[1,64,0] air');
    expect(trailHistory(t.bot,desk,{...t.probe,dimension:'test:other'})).toBe('');
    t.site.versionId='v2';
    expect(trailHistory(t.bot,desk,t.probe)).toBe('');
    t.site.versionId='v1';
    t.bot.entity.position.set(.5,64,.5);
    t.h.set(1,64,0,'air');
    expect(rows()).toEqual([]);
    expect(boundTrailHint(t.bot,desk,t.probe)).toContain('应为');
    expect(rows()).toHaveLength(1);
    vi.setSystemTime(Date.now()+1_800_000);
    expect(rows()).toEqual([]);
    expect(boundTrailHint(t.bot,desk,t.probe)).toContain('应为');
    expect(rows()).toHaveLength(1);
    t.h.bot._client.emit('respawn',{worldName:'test:other'});
    t.h.bot._client.emit('respawn',{worldName:dimension});
    expect(rows()).toEqual([]);
  } finally {t.close();}
});

it('points at missing paving above a lower block without calling it a repair or a completed walk',async()=>{
  const t=hill([[0,63,0],[1,64,0],[2,64,0]]);
  try {
    t.site.startedAt=10;
    const desk={get:()=>t.site,keys:()=>['trail']};
    const g={slot:3,text:'repair walkway',plan:{steps:[]}} as any;
    expect(walkingPlanHint(g,t.probe,desk)).toContain('follow_route');
    expect(boundTrailHint(t.bot,desk,t.probe)).toContain('goto exact:true');
    await expect(t.run({at:[0,64,0]})).rejects.toThrow(/路面 \[0,63,0\].*脚位/);
    await vi.advanceTimersByTimeAsync(200);
    t.h.set(1,63,0,material);
    t.h.set(1,64,0,'air');
    expect(boundTrailHint(t.bot,desk,t.probe)).toMatch(/第2格.*1,64,0.*支撑/);
    const review=(content:string,writing=true)=>{
      const note={summary:'石路缺口已补，另行核对',content,source:{kind:'observation'}};
      return roadNoteConflict(note,writing,[{plan:{steps:[{verify:[t.probe]}]}}] as any,dimension,
        ()=>{throw Error('unexpected inspection')},undefined,(p,coords,w)=>reviewPavementPatch(t.bot,desk,p,coords,w));
    };
    expect(review('补回 (1,63,0)')).toContain('未写入');
    expect(review('材料放在 (0,64,0)，位于 (0,63,0) 上方')).toContain('脚位');
    expect(review('放在 (0,63,0)，脚位 (0,64,0)')).toBeUndefined();
    expect(review('补回 (1,65,0)',false)).toContain('待复核');
    expect(review('补回 (1,64,0)')).toContain('支撑');
    expect(review('补回 (8,64,0)')).toBeUndefined();
    expect(boundTrailHint(t.bot,desk,t.probe,true)).toContain('路面');
    await expect(t.run()).rejects.toThrow(/路面 \[1,64,0\].*支撑/);
    await vi.advanceTimersByTimeAsync(200);
    t.h.set(1,64,0,material);
    t.h.set(1,65,0,'crafting_table');
    await expect(t.run()).rejects.toThrow(/净空.*crafting_table/);
    expect(t.walkedTrail).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    t.h.set(1,65,0,'air');
    expect(review('补回 (1,64,0)')).toBeUndefined();
    expect(boundTrailHint(t.bot,desk,t.probe,true)).toBeUndefined();
    expect(await t.run()).toMatchObject({arrived:true,landed:3});
  } finally {t.close();}
});
