import {describe,expect,it} from 'vitest';
import {Vec3} from 'vec3';
import type {Bot} from 'mineflayer';
import {acceptBlueprint} from '../core/blueprint-plan.ts';
import {planLandscapeBlueprint, type LandscapeTerrainSampler} from '../core/blueprint-landscape.ts';
import {parseBlueprintArgs} from '../core/blueprint-submission.ts';
import {routePavedTrail} from '../core/blueprint-trail.ts';
import type {PositionXYZ} from '../core/blueprint.ts';
import {methodHarness} from './method-harness.ts';
import {installWorldIdentity} from '../core/world-scope.ts';
import {inspectGoalPath} from '../core/path-sight.ts';
import {PathSurvey, type PathProbe} from '../core/path-proof.ts';

const from:PositionXYZ=[0,64,0], to:PositionXYZ=[8,64,0];
const req={kind:'road' as const,key:'trail',width:1,from,to};
const material='cobblestone';
function ground(height=(x:number,z:number)=>63){
  const cells=new Map<string,string|null>();
  const sampler:LandscapeTerrainSampler={
    surfaceAt:()=>{throw new Error('unexpected top-of-column snap')},
    blockNameAt:(x,y,z)=>{
      const k=[x,y,z].join(',');
      return cells.has(k)?cells.get(k)!:y<=height(x,z)?'stone':'air';
    }
  };
  return {cells,sampler};
}

describe('narrow connected road planning and acceptance',()=>{
  it('routes around a chest, a claimed box and unknown cells without cutting or filling them',()=>{
    const {cells,sampler}=ground();
    cells.set('2,64,0','chest'); cells.set('5,64,0',null);
    sampler.boundSites=[{key:'porch',min:[3,63,-1],max:[4,67,0]}];
    const plan=routePavedTrail(from,to,material,sampler);
    expect('error' in plan).toBe(false);
    if ('error' in plan) return;
    expect(plan.path[0]).toEqual(from); expect(plan.path.at(-1)).toEqual(to);
    expect(plan.path.some(([x,y,z])=>z===0&&x>=2&&x<=5)).toBe(false);
    const out=planLandscapeBlueprint(req,[20,87,3],sampler);
    expect(out).toMatchObject({stats:{kind:'road',primaryMetric:plan.path.length}});
    if ('error' in out) return;
    expect(out.submission.palette).toEqual(['minecraft:structure_void','minecraft:cobblestone']);
    expect(out.submission.site_mode).toBe('retrofit');
    expect(acceptBlueprint(out.submission).ok).toBe(true);
    expect(parseBlueprintArgs({plan:req})).not.toHaveProperty('error');
    expect(parseBlueprintArgs({plan:{...req,kind:'paddy'}})).toHaveProperty('error');
  });
  it('follows an exposed side slope, does not join two disconnected levels or shift the destination',()=>{
    const {cells,sampler}=ground((x,z)=>63+(x>=4?Math.max(0,5-Math.abs(z)):0));
    const end:PositionXYZ=[8,69,0];
    cells.set('0,64,0',material);
    const out=routePavedTrail(from,end,material,sampler);
    expect(out).not.toHaveProperty('error');
    if ('error'in out) return;
    expect(out.path[0]).toEqual(from); expect(out.path.at(-1)).toEqual(end);
    expect(out.missing).not.toContainEqual(from);
    expect(out.path.some(([,,z])=>Math.abs(z)>=2)).toBe(true);
    for(let i=1;i<out.path.length;i++){
      const [x,y,z]=out.path[i]!, p=out.path[i-1]!;
      expect(Math.abs(x-p[0])+Math.abs(z-p[2])).toBe(1);
      expect(Math.abs(y-p[1])).toBeLessThanOrEqual(1);
    }
    const inspect=()=>new PathSurvey().verify({source:'path',dimension:'w',at:from,to:end,is:material,minCells:5},
      'w',from,(x,y,z)=>{const state=sampler.blockNameAt!(x,y,z)!;return {state,solid:state!=='air'};});
    expect(inspect().verdict).not.toBe('ok');
    for (const p of out.missing) cells.set(p.join(','),material);
    expect(inspect().verdict).toBe('ok');
    cells.delete(out.path[1]!.join(','));
    expect(inspect().verdict).not.toBe('ok');
  });
  it('never suggests a floating strip, implicit digging or roof access',()=>{
    for(const v of ['water','barrel','lava','oak_planks','chest',null]){
      const {cells,sampler}=ground();
      for(let z=-8;z<=8;z++)cells.set('3,63,'+z,v);
      expect(routePavedTrail(from,to,material,sampler)).toHaveProperty('error');
    }
    const {sampler}=ground((x,z)=>x>4?88:63);
    expect(routePavedTrail(from,[8,89,0],material,sampler)).toHaveProperty('error');
    for (const to of [[8,63,0],[8,0],[8,91,0]] as const)
      expect(planLandscapeBlueprint({...req,to:[...to] as PositionXYZ},from,sampler)).toHaveProperty('error');
  });
  it.each(['1.21.1','1.21.11'])('requires line of sight and rechecks a removed middle block in %s',version=>{
    const r=methodHarness(version),bot=r.bot as unknown as Bot;
    const detach=installWorldIdentity(bot);
    try {
      const dimension='minecraft:test_trail';
      r.bot._client.emit('respawn',{worldState:{name:dimension,dimension:0}});
      const probe:PathProbe={source:'path',dimension,at:from,to,is:material,minCells:5};
      const survey=new PathSurvey();
      const inspect=()=>inspectGoalPath(survey,'w',bot,probe);
      const move=(x:number)=>{bot.entity.position=new Vec3(x+.5,65,.5);return inspect().verdict;};
      for(let i=0;i<=8;i++)r.set(i,64,0,material);
      for (let i=65;i<=67;i++)r.set(4,i,0,'stone');
      expect(move(0)).not.toBe('ok');
      for (let i=65;i<=67;i++)r.set(4,i,0,'air');
      for(let x=0;x<=8;x++) move(x);
      expect(inspect().verdict).toBe('ok');
      r.set(3,64,0,'air');
      expect(inspect().verdict).not.toBe('ok');
    } finally {detach();r.close();}
  });
});

it('keeps passable lighting above paving, without treating lamps as replaceable terrain',()=>{
  const {cells,sampler}=ground();
  cells.set('0,64,0',material); cells.set('0,65,0','torch');
  cells.set('4,65,0','wall_torch'); cells.set('8,65,0','fern');
  const route=routePavedTrail(from,to,material,sampler);
  if ('error' in route) throw Error(route.error);
  expect(route.path).toHaveLength(9);
  expect(route.missing).not.toContainEqual(from);
  expect(route.cells).not.toContainEqual([0,65,0]);
  cells.set('0,64,0','torch');
  expect(routePavedTrail(from,to,material,sampler)).toHaveProperty('error');
  cells.set('0,64,0',material);
  for (const state of ['water','lava','fire','tripwire','chest',null]) {
    cells.set('0,65,0',state);
    expect(routePavedTrail(from,to,material,sampler)).toHaveProperty('error');
  }
});
