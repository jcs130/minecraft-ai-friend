import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { expect, it, vi } from 'vitest';
import { blueprintEvidence } from '../core/build-evidence.ts';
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

it('identifies grass after a material edit, preserving review and clearance barriers', async () => {
  const {bot,ctx,record} = rig('grass_block');
  await expect(skillBuildBlueprint(bot,{skill:'build',blueprint:'tower'},ctx)).rejects.toThrow(/版本 v1.*先核实原地改造权限/);
  expect(record.mock.lastCall?.[0]).toMatchObject({effect:'blocked',mode:'blueprint',project:{matchedBefore:0, matchedDelta:null}});
  expect(bot.dig).not.toHaveBeenCalled();
  expect(bot.placeBlock).not.toHaveBeenCalled();
});

it('allows a mixed adjacent structure and reports only the newly placed cell', async () => {
  const {bot,ctx,record,desk} = rig();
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
    }),
  });
  await skillBuild(bot, {skill:'build',material:'cobblestone',shape:'line',anchors:[[-671,64,0],[-670,64,0]]},ctx);
  expect(bot.placeBlock).toHaveBeenCalledTimes(1);
  expect(record.mock.lastCall?.[0]).toMatchObject({mode:'manual',effect:'placed',placedCells:1,alreadyCells:1,
    project:{insideCells:1,outsideCells:1}});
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
