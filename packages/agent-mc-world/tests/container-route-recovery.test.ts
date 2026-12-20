import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import type { Block } from 'prismarine-block';
import { openNearbyContainer, reachStorageCell } from '../core/containers.ts';
import { SkillBlocked, type SkillContext } from '../core/skill-context.ts';
import { blocksPlannedEntry } from '../core/blueprint-entry.ts';
import { skillBuild } from '../core/skills-build.ts';
import { levelTravelGoal, reachCell, withRouteScene } from '../core/travel.ts';

vi.mock('../core/travel.ts', async original => ({
  ...await original<typeof import('../core/travel.ts')>(), reachCell: vi.fn(),
}));
const require = createRequire(import.meta.url);
const registry = require('minecraft-data')('1.21.1') as Bot['registry'];
const Blocks = createRequire(require.resolve('mineflayer'))('prismarine-block')('1.21.1') as typeof Block;

function fixture(room: boolean, move = true, hidden = false, obstruction = 'stone_bricks') {
  const target = room ? {x:-16,y:71,z:-31,name:'chest'} : {x:0,y:71,z:2,name:'chest'};
  const entity = {id:1,position: room ? new Vec3(-14.5,71,-35.3) : new Vec3(.5,71,.5),
    onGround:true, height:1.8, eyeHeight:1.62};
  let facing: Vec3;
  const bot = {
    registry, version:'1.21.1', entity, entities:{}, game:{dimension:'overworld'},
    openContainer:vi.fn(), dig:vi.fn(), clearControlStates(){}, controlState:{},
    lookAt: vi.fn(async (pos:Vec3) => {facing=pos;}),
    setControlState(k:string,on:boolean) {
      if (move && k === 'forward' && on) entity.position = new Vec3(facing.x,71,facing.z);
    },
    blockAt(p:Vec3) {
      const {x,y,z} = p.floored();
      const wall = room ? z===-34 || (z===-38 && x!==-13) || (hidden && z===-37) : x===0 && z===1;
      const name = y===70 || (wall && (y===71 || y===72)) ? 'stone'
        : room && x===-13 && y===71 && (z===-38 || z===-37) ? obstruction
        : x===target.x && z===target.z && y===71 ? 'chest' : 'air';
      const b = Blocks.fromStateId(registry.blocksByName[name].minStateId,0);
      b.position = p.floored();
      return b;
    },
  } as unknown as Bot;
  const layers = Array.from({length:4}, (_,y)=>Array.from({length:7},(_,z)=>
    Array.from({length:9},(_,x)=>y===0 || z===1 && (x!==4 || y===3) ? 'minecraft:stone' : 'minecraft:structure_void')));
  const ctx = {
    aborted:()=>false, blueprints:()=>({keys:()=>['home'],get:()=>({
      anchor:[-17,70,-39],blueprint:{size_xyz:[9,4,7],layers},
    })}),
  } as unknown as SkillContext;
  vi.mocked(reachCell).mockRejectedValue(new SkillBlocked('无路径',[],'local','pathfinder-no-path'));
  return {bot,target,ctx};
}

describe('leaving a building by goto or directional exploration', () => {
  function failed(r:ReturnType<typeof fixture>, target = r.target, horizontal = false) {
    const error = new SkillBlocked('无路径', ['原始现场'], 'local', 'pathfinder-no-path');
    return withRouteScene(r.bot, r.ctx, error, target, [],
      horizontal ? levelTravelGoal(target.x,target.z) : undefined, {}) as SkillBlocked;
  }
  it.each([[64,0],[0,48],[0,0]])('includes a visible doorway obstruction after route failure (%i,%i)',(x,z)=>{
    const r=fixture(true);
    const error=failed(r,x||z ? {...r.target,x:-15+x,z:-36+z} : r.target, !!(x||z));
    expect(error.message).toMatch(/-13.*71.*-38.*stone_bricks.*室外传送点.*无路径/);
    expect(error.code).toBe('pathfinder-no-path');
    expect(error.scene).toContain('原始现场');
    expect(r.bot.dig).not.toHaveBeenCalled();
  });
  it.each(['oak_door','oak_fence_gate','air'])('does not treat %s as a plugged doorway', name=>{
    expect(failed(fixture(true,true,false,name)).message).not.toContain('预留开口');
  });
  it('does not diagnose other routes or unseen blocks',()=>{
    const r=fixture(true);
    expect(failed(r,{...r.target,z:-36}).message).not.toContain('预留开口');
    expect(failed(fixture(true,true,true)).message).not.toContain('stone_bricks');
  });
});

describe('blocked storage access', () => {
  it('protects the finished doorway before ad-hoc infill even from the outside',async()=>{
    const {bot,ctx}=fixture(true);
    const site=ctx.blueprints!().get('home')!;
    for (const z of [-39,-38,-37]) {
      for(const y of [71,72]) expect(blocksPlannedEntry(site,{x:-13,y,z})).toBe(true);
      expect(blocksPlannedEntry(site,{x:-13,y:70,z})).toBe(false);
    }
    expect(blocksPlannedEntry(site,{x:-13,y:71,z:-36})).toBe(false);
    expect(blocksPlannedEntry({...site,anchor:null},{x:-13,y:71,z:-38})).toBe(false);
    await expect(skillBuild(bot,{skill:'build',material:'stone_bricks',anchors:[[-13,71,-38],[-13,71,-37]]},ctx))
      .rejects.toThrow(/门洞/);
    expect(bot.dig).not.toHaveBeenCalled();
  });
  it('finds a dry neighbouring face when the planner returns no path', async () => {
    const {bot,target,ctx}=fixture(false);
    await reachStorageCell(bot,target,ctx);
    expect(bot.lookAt).toHaveBeenCalledTimes(1);
    expect(bot.dig).not.toHaveBeenCalled();
  });
  it('cannot open through a wall if the sidestep did not move', async () => {
    const {bot,target,ctx}=fixture(false,false);
    await expect(openNearbyContainer(bot,target,ctx)).rejects.toMatchObject({code:'pathfinder-no-path'});
    expect(bot.openContainer).not.toHaveBeenCalled();
  });
  it('locates the observed plugged doorway when the chest is outside the bound site', async () => {
    const {bot,target,ctx}=fixture(true);
    await expect(openNearbyContainer(bot,target,ctx)).rejects.toMatchObject({
      code:'pathfinder-no-path',decision:{retryable:false},message:expect.stringMatching(/-13.*71.*-38.*stone_bricks/),
    });
    expect(bot.lookAt).not.toHaveBeenCalled();
    expect(bot.dig).not.toHaveBeenCalled();
    expect(bot.openContainer).not.toHaveBeenCalled();
  });
  it('does not expose the material of a doorway hidden by an intervening wall', async () => {
    const {bot,target,ctx}=fixture(true,true,true);
    await expect(reachStorageCell(bot,target,ctx)).rejects.toMatchObject({
      code:'pathfinder-no-path', message:expect.not.stringMatching(/stone_bricks/),
    });
  });
});
