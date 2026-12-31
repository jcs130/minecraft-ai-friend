import { standingLightCandidates } from '../core/placement.ts';
import { EventEmitter } from 'node:events';
import { blueprintCheckText } from '../core/check.ts';
import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { describe, expect, it, vi } from 'vitest';
import { blueprintEvidence, manualBuildContext, ManualBuildApproach } from '../core/build-evidence.ts';
import { compileBlueprint, diffBlueprint } from '../core/blueprint-plan.ts';
import type { NormalizedBlueprint, PositionXYZ } from '../core/blueprint.ts';
import type { BlueprintSite, SkillContext } from '../core/skill-context.ts';
import { skillBuild, skillBuildBlueprint } from '../core/skills-build.ts';
import { installWorldIdentity } from '../core/world-scope.ts';

function rig(material = 'cobblestone') {
  const anchor: PositionXYZ = [-683,64,0];
  const blueprint: NormalizedBlueprint = {
    size_xyz:[13,1,9], site_mode:'new',
    layers:[Array.from({length:9}, () => Array(13).fill('minecraft:cobblestone'))],
  };
  const site: BlueprintSite = {
    key:'tower', name:null, versionId:'v1', anchor, startedAt:1, cursor:0,
    blueprint, plan:compileBlueprint(blueprint),
  };
  const record = vi.fn();
  const desk = { get: () => site, activeKey: () => site.key, keys: () => [site.key], stored: () => ({}), progress:vi.fn() };
  const ctx = { blueprints: () => desk, recordObservation:record, aborted:() => false } as unknown as SkillContext;
  const client = new EventEmitter();
  const bot = Object.assign(new EventEmitter(), {
    _client: client, game:{ dimension:'overworld' }, entity:{ position:new Vec3(-670,65,0) },
    registry: {itemsByName:{cobblestone:{id:1}},blocksByName:{cobblestone:{id:1}}},
    inventory: {items:() => []}, placeBlock:vi.fn(), dig:vi.fn(),
    blockAt: (position: Vec3) => ({name:material, position, boundingBox:'block', getProperties:() => ({})}),
  }) as unknown as Bot;
  installWorldIdentity(bot);
  client.emit('login', {worldName:'test:map'});
  return {bot, site, ctx, desk, record, client, anchor};
}

it.each([-670,-669,-667])('distinguishes already present lines at x=%i outside the active design', async x => {
  const {bot,ctx,record,desk} = rig();
  const result = await skillBuild(bot, {skill:'build', material:'cobblestone',
    shape:'line', anchors:[[x,64,0],[x,64,8]]},ctx);
  expect(result).toContain('新增 0 格');
  expect(result).toContain('[-683,64,0]..[-671,64,8]');
  expect(result).toContain('9/9 格目标在图外');
  expect(record).toHaveBeenCalledWith({kind:'build', mode:'manual', effect:'already_matched',
    placedCells:0, alreadyCells:9, project:{key:'tower',versionId:'v1',anchor:[-683,64,0],
      world:'test:map',insideCells:0,outsideCells:9}});
  expect(bot.placeBlock).not.toHaveBeenCalled();
  expect(desk.progress).not.toHaveBeenCalled();
});

it('measures the expanded line and skips dormant or remote sites without denying temporary builds', async () => {
  const {bot,ctx,site,record} = rig();
  const result = await skillBuild(bot, {skill:'build',material:'cobblestone',dryRun:true,
    shape:'line', anchors:[[-672,64,2],[-665,64,2]]},ctx);
  expect(result).toContain('6/8 格目标在图外');
  expect(record).toHaveBeenCalledWith(expect.objectContaining({effect:'trial', placedCells:0}));
  await skillBuild(bot, {skill:'build',material:'cobblestone',temporary:true,anchors:[[1,64,0]]},ctx);
  expect(record.mock.lastCall?.[0]).toMatchObject({mode:'temporary'});
  expect(record.mock.lastCall?.[0]).not.toHaveProperty('project');
  site.startedAt = null;
  await skillBuild(bot, {skill:'build',material:'cobblestone',anchors:[[-670,64,0]]},ctx);
  expect(record.mock.lastCall?.[0]).not.toHaveProperty('project');
});

it('reconciles a resumed placement as a subset of matching cells without crediting unrelated blocks', async () => {
  const {bot,ctx,record} = rig();
  const call = {skill:'build' as const,material:'cobblestone',anchors:[[-670,64,0],[-669,64,0]] as PositionXYZ[]};
  const resumed = {...ctx,manualBuildCells:new Set(['-670,64,0','-668,64,0'])};
  const result = await skillBuild(bot, call, resumed);
  expect(result).toContain('其余已有1格，前段确认1格，本段新增0格，本步确认1格，未确认0格');
  expect(record.mock.lastCall?.[0]).toMatchObject({alreadyCells:2,priorMatchedCells:1,placedCells:0});
  expect(bot.placeBlock).not.toHaveBeenCalled();
  const fresh = await skillBuild(bot,call,ctx);
  expect(fresh).not.toContain('前段确认');
  expect(record.mock.lastCall?.[0]).not.toHaveProperty('priorMatchedCells');
});

it('does not carry credit past a changed cell or into a dry run or temporary placement', async () => {
  const {bot,ctx,record} = rig('stone');
  const resumed = {...ctx,manualBuildCells:new Set(['-670,64,0'])};
  const call = {skill:'build' as const, material:'cobblestone',anchors:[[-670,64,0]] as PositionXYZ[]};
  await expect(skillBuild(bot,call,resumed)).rejects.toThrow(/占格|一块都没放/);
  expect(record.mock.lastCall?.[0]).toMatchObject({alreadyCells:0});
  expect(record.mock.lastCall?.[0]).not.toHaveProperty('priorMatchedCells');
  const next = rig();
  for (const extra of [{dryRun:true},{temporary:true}]) {
    await skillBuild(next.bot,{...call,...extra},{...next.ctx,manualBuildCells:new Set(['-670,64,0'])});
    expect(next.record.mock.lastCall?.[0]).not.toHaveProperty('priorMatchedCells');
  }
});


describe('manual approach after retreat', () => {
  const prepare = (now: number, todo=3) => {
    const progress = new ManualBuildApproach();
    const noGear = () => true;
    for (const [distance, age] of [[24,81_000],[47,47_000],[28,13_000]]) {
      expect(progress.begin(distance, todo, 1, now-age, noGear)).toBe(0);
      progress.interruptedUnarmed(now-age+1);
      progress.interruptedUnarmed(now-age+2); // More packets in the same fight.
    }
    return progress;
  };

  it('asks for another approach only after distinct missed runs without current gear',()=>{
    const t=Date.now();
    const progress=prepare(t);
    expect(progress.begin(33,3,1,t,()=>true)).toBe(3);
    expect(prepare(t).begin(33,3,1,t,()=>false)).toBe(0);
    expect(prepare(t).begin(33,3,1,t+120_000,()=>true)).toBe(0);
    const flicker = new ManualBuildApproach();
    for (let i=0;i<6;i++){
      expect(flicker.begin(32+i,3,1,t+i*1000,()=>true)).toBe(0);
      flicker.interruptedUnarmed(t+i*1000+50);
    }
  });

  it.each([[7,3,1],[19,3,1],[32,2,1],[32,3,2]])('preserves progress at distance=%d, todo=%d, confirmed=%d',(d,n,p)=>{
    const t=Date.now(),progress=prepare(t);
    const read=vi.fn(()=>true);
    expect(progress.begin(d,n,p,t,read)).toBe(0);
    expect(read).not.toHaveBeenCalled();
  });

  it('rechecks the server inventory and the unfinished frontier before walking back',async()=>{
    const {bot,ctx,record}=rig();
    const require=createRequire(createRequire(import.meta.url).resolve('mineflayer'));
    const registry=require('prismarine-registry')('1.21.11');
    const Block=require('prismarine-block')(registry);
    const item={name:'cobblestone',type:registry.itemsByName.cobblestone.id,count:4,slot:9};
    let finished=false;
    const blockAt=(p:Vec3)=>{
      const name=p.y<64 || finished?'cobblestone':'air';
      const b=Block.fromProperties(registry.blocksByName[name].id,{});
      b.position=p;
      return b;
    };
    const slots=Array(46).fill(null);
    slots[9]=item;
    Object.assign(bot,{registry,blockAt,inventory:{items:()=>[item],slots},
      entity:{id:9,position:new Vec3(-635.5,64,0.5),onGround:true,height:1.8,eyeHeight:1.62},
      entities:{},world:{getBlock:blockAt}});
    const ready=vi.fn(()=>false);
    const start=()=>skillBuild(bot,{skill:'build',material:'cobblestone',anchors:[[-670,64,0]]},
      {...ctx,attack:{ranged:{ready}} as unknown as SkillContext['attack'],
       inventorySynced:()=>true,manualBuildCells:new Set(['-669,64,0']),manualApproach:prepare(Date.now(),1)});
    await expect(start()).rejects.toMatchObject({source:'local',code:'route-obstructed',message:expect.stringContaining('撤退 3 次')});
    expect(ready).toHaveBeenCalledTimes(1);
    expect(record.mock.lastCall?.[0]).toMatchObject({effect:'blocked',placedCells:0});
    finished=true;
    expect(await start()).toContain('新增 0 格');
    expect(ready).toHaveBeenCalledTimes(1);
    expect(bot.placeBlock).not.toHaveBeenCalled();
    expect(bot.dig).not.toHaveBeenCalled();
  });
});

it('identifies grass after a material edit, preserving review and clearance barriers', async () => {
  const {bot,ctx,record} = rig('grass_block');
  await expect(skillBuildBlueprint(bot,{skill:'build',blueprint:'tower'},ctx)).rejects.toThrow(/版本 v1.*先核实原地改造权限/);
  expect(record.mock.lastCall?.[0]).toMatchObject({effect:'blocked',mode:'blueprint',project:{matchedBefore:0, matchedDelta:null}});
  expect(bot.dig).not.toHaveBeenCalled();
  expect(bot.placeBlock).not.toHaveBeenCalled();
});

it.each(['adjacent','different design','unavailable readback','mixed project','suspended in flight','world changed'])('allows manual placement and reports only the new cell (%s)', async scenario => {
  const {bot,ctx,record,desk,site,client} = rig();
  let suspended = false;
  if (scenario !== 'adjacent') {
    Object.assign(desk, {recentBuildKey: () => site.key});
    site.anchor = [-682,64,0];
    site.blueprint.layers[0][0][scenario === 'mixed project' ? 11 : 12] = 'minecraft:torch';
    if (scenario === 'mixed project') Object.assign(desk, {projectBuildKey: () => site.key});
    site.plan = compileBlueprint(site.blueprint);
  }
  const require = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
  const registry = require('prismarine-registry')('1.21.1');
  const Block = require('prismarine-block')(registry);
  const item = { name:'cobblestone', type:registry.itemsByName.cobblestone.id, count:4 };
  const target = new Vec3(-670,64,0);
  const blockAt = (p:Vec3) => {
    const name = p.y < 64 || (p.y === 64 && p.z === 0 && (p.x === -671 || p.equals(target) && item.count < 4))
      ? 'cobblestone' : 'air';
    const block = Block.fromProperties(registry.blocksByName[name].id, {});
    block.position = p;
    return block;
  };
  Object.assign(bot, {
    registry, entity: {id:1, position:new Vec3(-669.5,64,2.5), height:1.8, width:.6, onGround:true},
    heldItem:item, inventory:{items:()=>[item]}, world:{getBlock:blockAt}, blockAt,
    setControlState:vi.fn(), lookAt:vi.fn(), placeBlock:vi.fn(async (ref:{position:Vec3},face:Vec3) => {
      expect(ref.position.plus(face)).toEqual(target);
      item.count--;
      if (scenario === 'unavailable readback') desk.get = () => { throw new Error('desk unavailable'); };
      if (scenario === 'world changed') client.emit('respawn', {worldName:'test:next'});
      suspended = scenario === 'suspended in flight' || scenario === 'world changed';
    }),
  });
  const manualBuildCells = new Set<string>();
  const perform = () => skillBuild(bot, {skill:'build',material:'cobblestone',shape:'line',anchors:[[-671,64,0],[-670,64,0]]},
    {...ctx,manualBuildCells,aborted:() => suspended});
  if (scenario === 'suspended in flight' || scenario === 'world changed') {
    await expect(perform()).rejects.toThrow('aborted');
    expect([...manualBuildCells]).toEqual(scenario === 'world changed' ? [] : ['-670,64,0']);
    expect(record).not.toHaveBeenCalled();
    if (scenario === 'suspended in flight') {
      suspended = false;
      expect(await perform()).toContain('前段确认1格，本段新增0格');
      expect(record.mock.lastCall?.[0]).toMatchObject({alreadyCells:2,priorMatchedCells:1,placedCells:0});
    }
    expect(bot.placeBlock).toHaveBeenCalledTimes(1);
    return;
  }
  const text = await perform();
  expect([...manualBuildCells]).toEqual(['-670,64,0']);
  expect(text.includes('[-670,64,0] 设计为 minecraft:torch')).toBe(scenario === 'different design');
  if (scenario === 'mixed project') expect(text).toContain('跳过不符主体的 1 格');
  expect(bot.placeBlock).toHaveBeenCalledTimes(1);
  expect(record.mock.lastCall?.[0]).toMatchObject({mode:'manual',effect:'placed',placedCells:1,alreadyCells:scenario === 'mixed project' ? 0 : 1,
    project:scenario === 'adjacent' ? {insideCells:1,outsideCells:1} : {insideCells:2,outsideCells:0}});
  expect(desk.progress).not.toHaveBeenCalled();
});

it('only compares loaded readbacks of the same world, binding and version', () => {
  const {bot,ctx,site,record,client,anchor} = rig();
  const before = diffBlueprint(site.blueprint,site.plan,anchor,()=>'cobblestone');
  const after = diffBlueprint(site.blueprint,site.plan,anchor,x=>x===-683 ? 'air' : 'cobblestone');
  const report = blueprintEvidence(bot,ctx,site,anchor,before);
  const delta = () => record.mock.lastCall?.[0].project.matchedDelta;
  report('trial');
  expect(delta()).toBeNull();
  report('already_matched',before);
  expect(delta()).toBe(0);
  report('readback',after);
  expect(delta()).toBe(-9);
  report('readback',{...after,unknown:1});
  expect(delta()).toBeNull();
  site.versionId='v2';
  report('readback',after);
  expect(delta()).toBeNull();
  site.versionId='v1';
  site.anchor=[1,64,0];
  report('readback',after);
  expect(delta()).toBeNull();
  site.anchor=anchor;
  client.emit('respawn',{worldName:'test:other'});
  report('readback',after);
  expect(delta()).toBeNull();
});

it('retains only the recent site for presentation when multiple projects prevent implicit selection',async()=>{
  const {bot,ctx,desk,record}=rig();
  Object.assign(desk,{activeKey:()=>null,recentBuildKey:()=> 'tower',keys:()=>['tower','other']});
  await skillBuild(bot,{skill:'build',material:'cobblestone',shape:'line',anchors:[[-670,64,0],[-670,64,8]]},ctx);
  expect(record.mock.lastCall?.[0].project).toMatchObject({key:'tower',outsideCells:9});
  expect(desk.progress).not.toHaveBeenCalled();
});

it('compares expanded manual targets with the bound YZX design without claiming a placement', async () => {
  const {bot,ctx,desk,site,record} = rig();
  Object.assign(desk, {recentBuildKey: () => site.key});
  site.blueprint.layers[0][3][2] = 'minecraft:torch';
  site.blueprint.layers[0][3][3] = 'minecraft:structure_void';
  site.plan = compileBlueprint(site.blueprint);
  const text = await skillBuild(bot, {skill:'build', material:'cobblestone', dryRun:true,
    shape:'line', anchors:[[-682,64,3],[-680,64,3]]}, ctx);
  expect(text).toContain('[-681,64,3] 设计为 minecraft:torch');
  expect(text).toContain('[-680,64,3] 不计入主体');
  expect(record.mock.lastCall?.[0]).toMatchObject({effect:'trial',placedCells:0});
  expect(bot.placeBlock).not.toHaveBeenCalled();
  expect(desk.progress).not.toHaveBeenCalled();
});

it('filters non-design and wrong-material cells before any manual project action, including existing supports', async () => {
  const {bot,ctx,desk,site,record} = rig();
  Object.assign(desk,{recentBuildKey:()=>site.key,projectBuildKey:()=>site.key});
  const intended = new Set<string>();
  const partial = vi.fn();
  Object.assign(ctx,{intended,partial});
  site.blueprint.layers[0][3][2]='minecraft:torch';
  site.blueprint.layers[0][3][3]='minecraft:structure_void';
  site.blueprint.layers[0][3][4]='minecraft:air';
  const call = {skill:'build' as const,material:'cobblestone',shape:'line' as const,
    anchors:[[-681,64,3],[-679,64,3]] as PositionXYZ[]};
  await expect(skillBuild(bot,call,ctx)).rejects.toThrow(/跳过.*3 格.*torch.*不计入主体.*留空/);
  expect(intended.size).toBe(0);
  expect(record.mock.lastCall?.[0]).toMatchObject({effect:'blocked',placedCells:0,alreadyCells:0});
  await expect(skillBuild(bot,{...call,anchors:[[-682,64,3],[-679,64,3]]},ctx)).resolves.toContain('符合设计的 1 格');
  expect(intended.size).toBe(1);
  expect(partial).toHaveBeenCalledWith(expect.stringContaining('跳过'));
  expect(bot.placeBlock).not.toHaveBeenCalled();
  expect(bot.dig).not.toHaveBeenCalled();
  await expect(skillBuild(bot,{...call,temporary:true},ctx)).resolves.toContain('新增 0 格');
  site.blueprint.site_mode='retrofit';
  await expect(skillBuild(bot,call,ctx)).resolves.toContain('新增 0 格');
  site.blueprint.site_mode='new';
  Object.assign(desk,{projectBuildKey:()=>null});
  await expect(skillBuild(bot,call,ctx)).resolves.toContain('新增 0 格');
});

it.each([null,'unrelated'])('protects the live binding on first use with recent key %s', async recent => {
  const {bot,ctx,desk,site}=rig();
  Object.assign(desk,{activeKey:()=>recent,recentBuildKey:()=>recent,projectBuildKey:()=>site.key});
  site.blueprint.layers[0][3][2]='minecraft:torch';
  await expect(skillBuild(bot,{skill:'build',material:'cobblestone',shape:'line',
    anchors:[[-681,64,3],[-681,64,3]]},ctx)).rejects.toThrow(/跳过.*torch/);
  expect(bot.placeBlock).not.toHaveBeenCalled();
  expect(bot.dig).not.toHaveBeenCalled();
});

it('attaches only actually occupied, visible cells with the live material and design coordinates', async () => {
  const {bot,ctx,desk,site,record} = rig('grass_block');
  Object.assign(desk,{recentBuildKey:()=>site.key,projectBuildKey:()=>site.key});
  const nameAt=(p:Vec3)=>p.z === 1 && p.y === 64 ? (p.x === -680 ? 'dirt':'grass_block'):'air';
  Object.assign(bot,{entity:{position:new Vec3(-681.5,64,3.5),height:1.8},blockAt:(p:Vec3)=>({
    name:nameAt(p),position:p,boundingBox:nameAt(p)==='air'?'empty':'block',getProperties:()=>({})})});
  site.blueprint.layers[0][1].fill('minecraft:dirt');
  await expect(skillBuild(bot,{skill:'build',material:'dirt',anchors:[[-682,64,1],[-681,64,1],[-680,64,1]]},ctx)).rejects.toThrow(/占格/);
  expect(record.mock.lastCall?.[0].project.conflicts).toEqual([
    {at:[-682,64,1],actual:'grass_block',expected:'dirt'},
    {at:[-681,64,1],actual:'grass_block',expected:'dirt'},
  ]);
});

it('keeps manual design comparisons advisory and excludes temporary, automatic and retrofit work', async () => {
  const {bot,ctx,desk,site} = rig('dirt');
  Object.assign(desk, {recentBuildKey: () => site.key});
  const order = {skill:'build' as const, material:'dirt', anchors:[[-682,64,2] as PositionXYZ]};
  expect(await skillBuild(bot, order, ctx)).toContain('[-682,64,2] 设计为 minecraft:cobblestone');
  expect(await skillBuild(bot, {...order,temporary:true}, ctx)).not.toContain('设计为');
  expect(await skillBuild(bot, order, ctx, undefined, {inBlueprint:true})).not.toContain('设计为');
  site.blueprint.site_mode = 'retrofit';
  expect(await skillBuild(bot, order, ctx)).not.toContain('设计为');
  expect(desk.progress).not.toHaveBeenCalled();
});

it('does not flag an equivalent wall placement or an intermediate cultivation item', async () => {
  const {bot,ctx,desk,site} = rig();
  Object.assign(desk, {recentBuildKey: () => site.key});
  site.blueprint.layers[0][3][2] = 'minecraft:wall_torch[facing=north]';
  site.blueprint.layers[0][3][3] = 'minecraft:farmland[moisture=0]';
  site.plan = compileBlueprint(site.blueprint);
  expect(await skillBuild(bot, {skill:'build', material:'torch', dryRun:true,
    anchors:[[-681,64,3]]}, ctx)).not.toContain('设计为');
  expect(await skillBuild(bot, {skill:'build', material:'dirt', dryRun:true,
    anchors:[[-680,64,3]]}, ctx)).not.toContain('设计为');
});

it('drops cell comparisons on ambiguity, rebinding, revision or a world transition', () => {
  const {bot,ctx,desk,site,client,anchor} = rig();
  Object.assign(desk, {recentBuildKey: () => site.key});
  const read = () => manualBuildContext(bot, ctx, [{x:-682,y:64,z:1}])!;
  const before = read();
  expect(before.note('dirt')).toContain('设计为');
  Object.assign(desk, {activeKey: () => null});
  expect(read().note('dirt')).not.toContain('设计为');
  Object.assign(desk, {activeKey: () => site.key});
  site.versionId = 'v2';
  expect(before.note('dirt')).not.toContain('设计为');
  site.versionId = 'v1';
  site.anchor = [-682,64,0];
  expect(before.note('dirt')).not.toContain('设计为');
  site.anchor = anchor;
  client.emit('respawn',{worldName:'test:other'});
  client.emit('respawn',{worldName:'test:map'});
  expect(before.note('dirt')).not.toContain('设计为');
});

it('distinguishes a partial view from a full site measurement without inferring a rollback', () => {
  const { desk, anchor } = rig();
  const site = desk.get();
  const world = { inventory: () => new Map(), site: () => site, mark: () => null,
    cell: (x:number) => x === anchor[0] ? {state:'cobblestone',solid:true} : null };
  const result = blueprintCheckText(site,site.key,world);
  expect(result.verdict).toBe('unknown');
  expect(result.text).toContain('匹配 9 格');
  expect(result.text).toContain('108 格未观察');
  expect(result.text).not.toContain('9/117');
  const full = blueprintCheckText(site,site.key,{...world,cell:()=>({state:'cobblestone',solid:true})});
  expect(full.verdict).toBe('ok');
  expect(full.text).toContain('117/117');
});

function lampSite(){
  const r=rig();
  const {bot}=r;
  const map=new Map<string,string>();
  bot.entity.position=new Vec3(0.5,65,0.5);
  const set=(x:number,y:number,z:number,name:string)=>map.set([x,y,z].join(','),name);
  set(1,65,0,'white_bed');
  set(1,64,1,'dirt');
  set(1,64,-1,'farmland');
  set(0,64,0,'stone');
  set(2,64,0,'chest');
  set(1,64,2,'crafting_table');
  set(0,64,2,'stone');
  set(0,65,2,'torch');
  const read=vi.fn((position:Vec3)=>{
    const name=map.get([position.x,position.y,position.z].join(','))??'air';
    const solid=name!=='air'&&name!=='torch';
    return {name,position,boundingBox:solid?'block':'empty',shapes:solid?[[0,0,0,1,1,1]]:[],getProperties:()=>({})};
  });
  Object.assign(bot,{blockAt:read});
  return {...r,set,read};
}
it('names an empty visible standing torch site in the short blocker without placing or changing the design',async()=>{
  const {bot,ctx,record,read}=lampSite();
  const task={skill:'build' as const,material:'torch',anchors:[[1,65,0] as PositionXYZ]};
  const error=await skillBuild(bot,task,ctx).catch(e=>e);
  expect(error.message).toContain('(1, 65, 1)');
  expect(error.message).toContain('权限');
  expect(error.message).not.toContain('(0, 65, 0)');
  expect(error.message).not.toContain('(1, 65, -1)');
  expect(error.message).not.toContain('(2, 65, 0)');
  expect(error.message).not.toContain('(1, 65, 2)');
  expect(error.message).not.toContain('(0, 65, 2)');
  expect(read.mock.calls.length).toBeLessThan(400);
  expect(task.anchors).toEqual([[1,65,0]]);
  expect(bot.placeBlock).not.toHaveBeenCalled();
  expect(record).toHaveBeenCalledWith(expect.objectContaining({effect:'blocked',placedCells:0}));
});
it('omits screened, denied, unloaded and out-of-range alternatives for a light',()=>{
  const {bot,set}=lampSite();
  const at={x:1,y:65,z:0};
  expect(standingLightCandidates(bot,at,'torch')).toEqual([{x:1,y:65,z:1}]);
  expect(standingLightCandidates(bot,at,'torch',()=>false)).toEqual([]);
  expect(standingLightCandidates(bot,at,'redstone_torch')).toEqual([]);
  expect(standingLightCandidates(bot,at,'chest')).toEqual([]);
  bot.entity.position=new Vec3(1.5,65,5.5);
  set(1,65,3,'stone');set(1,66,3,'stone');set(1,67,3,'stone');
  expect(standingLightCandidates(bot,at,'torch')).not.toContainEqual({x:1,y:65,z:1});
  bot.entity.position=new Vec3(1.5,65,8);
  expect(standingLightCandidates(bot,at,'torch')).toEqual([]);
  Object.assign(bot,{blockAt:()=>null});
  bot.entity.position=new Vec3(0.5,65,0.5);
  expect(standingLightCandidates(bot,at,'torch')).toEqual([]);
});
it('keeps no-op counts factual and never redirects a fixed design or a gated spot',async()=>{
  const {bot,ctx,set}=lampSite();
  set(1,65,0,'torch');
  const task={skill:'build' as const,material:'torch',anchors:[[1,65,0] as PositionXYZ]};
  const msg=await skillBuild(bot,task,ctx);
  expect(msg).toContain('新增 0 格');
  expect(msg).toContain('(1, 65, 1)');
  expect(await skillBuild(bot,task,{...ctx,allowPlacementHint:()=>false})).not.toContain('(1, 65, 1)');
  expect(await skillBuild(bot,task,ctx,undefined,{inBlueprint:true})).not.toContain('(1, 65, 1)');
  expect(bot.placeBlock).not.toHaveBeenCalled();
});
