import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { describe, expect, it, vi } from 'vitest';
import { parseSteps } from '../core/skills.ts';
import { deriveExpect, Executor, type TaskReport } from '../core/executor.ts';
import { skillBuild } from '../core/skills-build.ts';
import { installMineflayerFixes } from '../core/mineflayer-fixes.ts';
import { summarizeSpatialObservation } from '../core/spatial-observation.ts';
import type { SkillContext } from '../core/skill-context.ts';

const at = [2, 64, 0];
function build(spec: Record<string,unknown>) {
  const parsed = parseSteps([{skill:'build', material:'sticky_piston', ...spec}]);
  if ('error' in parsed) throw Error(parsed.error);
  const step = parsed.steps[0]!;
  if (step.skill !== 'build' || !('material' in step)) throw Error('manual build expected');
  expect(parsed.notes?.some(n => n.field === 'face' && n.kind === 'dropped')).not.toBe(true);
  return step;
}

describe('visible piston stroke and placement', () => {
  it.each(['piston', 'sticky_piston'])('preserves %s facing independently of an attachment face', material => {
    const desired = 'minecraft:'+material+'[facing=east]';
    const on = [{at:[2,63,0],face:'up'}];
    const anchors = [at, [2,64,1]];
    expect(build({anchors, material, face:'east'})).toMatchObject({anchors,material,state:desired});
    expect(build({on,material:desired})).toMatchObject({on,material,state:desired});
    expect(build({on,material})).not.toHaveProperty('state');
    expect(build({at,material:material+'[facing=west]'}).state).toContain('facing=west');
    expect(build(build({anchors, material, face:'east'})).state).toBe(desired);
  });

  it.each([
    {material:'piston[facing=west]',face:'east'}, {face:'sideways'},
    {material:'sticky_piston[facing=east,extended=true]'},
    {material:'piston[powered=true]'}, {state:'minecraft:stone[facing=east]'},
    {state:'minecraft:sticky_piston[facing=up]',face:'down'},
  ])('does not ignore conflicting or impossible piston arguments %j', args => {
    expect(parseSteps([{skill:'build',material:'sticky_piston',anchors:[at],...args}])).toHaveProperty('error');
  });

  it('does not infer orientation for unrelated materials', () => {
    const result = parseSteps([{skill:'build',material:'stone',anchors:[at],face:'east'}]);
    expect(result).toMatchObject({steps:[{material:'stone'}],notes:[{field:'face',kind:'dropped'}]});
  });

  it('distinguishes a head from a base in the short view without revealing unobserved cells', () => {
    const data = {kind:'sites',sites:[
      {at,target:{block:'sticky_piston',properties:{facing:'north',extended:true,extra:999}}},
      {at:[2,64,-1],target:{block:'piston_head',properties:{facing:'north',type:'sticky'}}},
      {at:[2,64,-2],target:null}, {at:[3,64,0],target:{block:'stone',properties:{facing:'south'}}},
    ]};
    const before = JSON.stringify(data);
    const summary = summarizeSpatialObservation(data);
    expect(summary).toMatchObject({sites:[{target:'sticky_piston',facing:'north',extended:true},
      {target:'piston_head',facing:'north'},{target:null},{target:'stone'}]});
    expect(JSON.stringify(summary)).not.toMatch(/south|extra|999/);
    expect(summary.pistonHint).toContain('断电');
    expect(summarizeSpatialObservation({...data, sites:data.sites.slice(2)})).not.toHaveProperty('pistonHint');
    expect(JSON.stringify(data)).toBe(before);
  });
});

const req = createRequire(import.meta.url);
const mf = createRequire(req.resolve('mineflayer'));
function rig(version: string, actual: string, head = false) {
  const registry = mf('prismarine-registry')(version);
  const Blocks = mf('prismarine-block')(registry);
  const dest = new Vec3(2,64,0);
  const block = (name:string, p:Vec3) => {
    const b=Blocks.fromStateId(registry.blocksByName[name].defaultState,0);
    b.position=p;
    return b;
  };
  const wire: Array<{name:string; yaw?:number; pitch?:number}> = [];
  const stack={name:'sticky_piston',type:registry.itemsByName.sticky_piston.id,count:3};
  let placed = head ? block('piston_head',dest) : null;
  const client = Object.assign(new EventEmitter(),{
    serializer:{writable:true},write(name:string,packet:{yaw?:number;pitch?:number}){
      wire.push({name,yaw:packet.yaw,pitch:packet.pitch});
      if(name!=='block_place') return;
      const b=block('sticky_piston',dest);
      b.getProperties=()=>({facing:actual,extended:false});
      placed=b; stack.count--;
      bot.emit('blockUpdate',block('air',dest),b);
    },
  });
  const empty=async()=>{};
  const bot = Object.assign(new EventEmitter(),{
    _client:client,registry,version,game:{dimension:'overworld',gameMode:'survival'},player:{ping:20},
    entity:{position:new Vec3(.5,64,.5),height:1.8,eyeHeight:1.62,width:.6,yaw:0,pitch:0,onGround:true,effects:{},velocity:new Vec3(0,0,0)},
    entities:{},heldItem:stack,inventory:{items:()=>[stack],slots:Array(46).fill(null)},currentWindow:null,
    supportFeature:(f:string)=>registry.supportFeature(f),setControlState:vi.fn(),swingArm:vi.fn(),
    look:async(yaw:number,pitch:number)=>{bot.entity.yaw=yaw;bot.entity.pitch=pitch;},lookAt:empty,craft:empty,dig:vi.fn(empty),
    _updateBlockState:empty,openContainer:empty,clickWindow:empty,placeBlock:empty,
    blockAt(p:Vec3){p=p.floored();return p.equals(dest)&&placed?placed:block(p.y<64?'stone':'air',p);},
  }) as unknown as Bot;
  mf('mineflayer/lib/plugins/generic_place')(bot);
  const log={child(){return this;},info(){},warn(){},error(){},debug(){},trace(){},emit(){}};
  installMineflayerFixes(bot,log as never);
  vi.spyOn(bot,'dig');
  const record=vi.fn();
  const ctx={aborted:()=>false,recordObservation:record} as unknown as SkillContext;
  return {bot,ctx,record,wire,stack};
}

describe.each(['1.21.1','1.21.11'])('piston wire and receipt %s', version => {
  it('sends a westward look before placing the east-facing base',async()=>{
    const {bot,ctx,wire}=rig(version,'east');
    const result=await skillBuild(bot,build({anchors:[at],face:'east'}),ctx);
    const i=wire.findIndex(x=>x.name==='block_place');
    expect(i).toBeGreaterThan(0);
    expect(wire.slice(0,i).reverse().find(x=>x.name==='look')).toMatchObject({yaw:90,pitch:0});
    expect(result).toContain('east');
  });
  it('does not retry or grant placement credit after a wrong-facing physical placement',async()=>{
    const {bot,ctx,wire,record,stack}=rig(version,'north');
    await expect(skillBuild(bot,build({anchors:[at],face:'east'}),ctx)).rejects.toThrow(/north.*east/);
    expect(wire.filter(x=>x.name==='block_place')).toHaveLength(1);
    expect(stack.count).toBe(2);
    expect(bot.dig).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledWith(expect.objectContaining({kind:'build',effect:'blocked'}));
    expect(record).not.toHaveBeenCalledWith(expect.objectContaining({effect:'placed'}));
  });
  it('does not count an existing wrong-facing base or attempt to replace it',async()=>{
    const {bot,ctx,wire}=rig(version,'north');
    await skillBuild(bot,build({anchors:[at]}),ctx);
    await expect(skillBuild(bot,build({anchors:[at],face:'east'}),ctx)).rejects.toThrow(/north.*east/);
    expect(wire.filter(x=>x.name==='block_place')).toHaveLength(1);
    expect(bot.dig).not.toHaveBeenCalled();
  });

  it.each([
    ['up', false], ['up', true], ['east', false], ['east', true],
  ] as const)('keeps the geometry verdict through the executor, facing=%s explicit=%s',async(actual,explicit)=>{
    const {bot,ctx,wire}=rig(version,actual);
    await skillBuild(bot,build({anchors:[at]}),ctx);
    const step=build({anchors:[at],face:'east',...(explicit?{expect:{block:'sticky_piston',at}}:{})});
    expect(deriveExpect(bot,step)).toBeNull();
    const reports:TaskReport[]=[];
    const log={child(){return this;},info(){},warn(){},error(){},debug(){},trace(){},emit(){}};
    const executor=new Executor({getBot:()=>bot,log:log as never,nextId:()=>1,fleeHealth:()=>0,report:r=>reports.push(r)});
    try {
      expect(executor.submitDetailed([step],'now').accepted).toBe(true);
      const terminal=()=>reports.find(r=>r.kind==='done'||r.kind==='blocked');
      await vi.waitFor(()=>expect(terminal()).toBeDefined(),{timeout:3000});
      expect(terminal()?.kind).toBe(actual==='east'?'done':'blocked');
      expect(terminal()?.steps?.[0]?.outcome).toBe(actual==='east'?'ok':'fail');
      if(actual==='up') expect(JSON.stringify(terminal())).toMatch(/up.*east/);
      expect(wire.filter(x=>x.name==='block_place')).toHaveLength(1);
      expect(bot.dig).not.toHaveBeenCalled();
    }finally{executor.shutdown();}
  });

  it('never digs an extended head when a base was requested',async()=>{
    const {bot,ctx,wire}=rig(version,'north',true);
    await expect(skillBuild(bot,build({anchors:[at]}),ctx)).rejects.toThrow(/活塞头.*断电/);
    expect(bot.dig).not.toHaveBeenCalled();
    expect(wire.some(x=>x.name==='block_place')).toBe(false);
  });
});
