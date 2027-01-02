import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';
import { expect, it } from 'vitest';
import { namedProbeCourse, type MinecraftMark } from '../core/landmarks.ts';

const mark:MinecraftMark={kind:'地标',name:'East Camp',pos:[80,64,0],radius:null,note:'sensitive-note',at:10,dimension:'test:a'};
const origin={x:0,y:64,z:0};
const probe=(at:number[],marks=[mark],name=mark.name,world:string|null='test:a')=>
  namedProbeCourse(marks,name,world,origin,at);

it('detects increasing range, advises a long tangent and keeps approaches and local probes free',()=>{
  const turn=probe([-48,0])!;
  expect(turn.decline).toBe(true);
  expect(turn.text).toContain('goto.at=[80,0]');
  expect(turn.text).toContain('80变成128');
  expect(turn.text).not.toMatch(/East Camp|sensitive-note/);
  expect(probe([20,48])?.decline).toBe(false);
  for (const at of [[60,0],[40,40],[80,0],[-18,0],[-48,70,0],[Number.NaN,12]]) expect(probe(at)).toBeUndefined();
});

it('ignores ambiguous, personal, dangerous and other-world marks as well as qualified intent',()=>{
  const at=[-60,0];
  for(const marks of [[],[mark,mark],[{...mark,dimension:''}],[{...mark,kind:'危险区' as const}],
      [{...mark,kind:'家' as const}],[{...mark,pos:[8,64,0] as [number,number,number]}]]) {
    expect(probe(at,marks)).toBeUndefined();
  }
  for(const name of ['Camp','detour via East Camp','East Camp side trip','east camp','']) expect(probe(at,[mark],name)).toBeUndefined();
  for(const world of [null,'test:b','minecraft:overworld']) expect(probe(at,[mark],mark.name,world)).toBeUndefined();
  expect(probe(at,[{...mark,dimension:'overworld'}],mark.name,'minecraft:overworld')?.decline).toBe(true);
  expect(probe(at,[{...mark,dimension:'overworld'}],mark.name,'minecraft:world_new')).toBeUndefined();
});

it('checks the parsed flat leg in the scoped engine and never replaces it with another action',async()=>{
  const r=methodHarness();
  const detach=installWorldIdentity(r.bot as never);
  try {
    const w=r.world as any;
    r.bot._client.emit('login',{worldState:{name:'minecraft:overworld',dimension:0,gamemode:0}});
    w.markTable().list.push({...mark,dimension:'minecraft:overworld'});
    const origin={directional:true,landmarkName:mark.name,
      generation:w.connectionGeneration,epoch:w.routePositionEpoch,dimension:'minecraft:overworld',position:[0.5,64,0.5]};
    const tool=r.world.tools().find(t=>t.name==='mc_do')!;
    const run=(extra:Record<string,unknown>)=>tool.handler({
      queue:'append',steps:[{skill:'goto',at:[-80,0],dimension:'minecraft:overworld'}],...extra,
    },{role:'test',log:r.host.log});
    const res=await run({explorationOrigin:origin});
    expect(res).toMatchObject({failed:true,data:{code:'navigation.opposite-probe',executed:false,retryable:false}});
    expect(r.exec.status().waiting).toHaveLength(0);
    expect(r.exec.status().running).toBeFalsy();
    expect(await run({})).not.toHaveProperty('failed',true);
  } finally { detach(); r.close(); }
});
