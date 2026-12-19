import type { Bot } from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import { afterEach, expect, it, vi } from 'vitest';
import { methodHarness } from './method-harness.ts';
import { installPathfinderPerf } from '../core/pathfinder-perf.ts';
import { installDoorWaypointRepair, repairJumpStart } from '../core/path-waypoints.ts';
import { Vec3 } from 'vec3';
import type { TaskReport } from '../core/executor.ts';

afterEach(() => vi.useRealTimers());

it('clears a low side lintel before a diagonal step up without mining or placing', async () => {
  vi.useFakeTimers();
  const h = methodHarness('1.21.1'), bot = h.bot as unknown as Bot, reports: TaskReport[] = [];
  const paths: unknown[] = [];
  try {
    Object.assign(h.bot, {supportFeature:(name:string)=>h.bot.registry.supportFeature(name),
      getControlState:(key:string)=>h.keys[key], isAlive:true,
      dig:vi.fn(() => { throw Error('Unexpected digging'); }), placeBlock:vi.fn(),
      lookAt:async(at:Vec3) => {const v = at.minus(bot.entity.position);await bot.look(Math.atan2(-v.x,-v.z),0,true)}});
    Object.assign(h.bot.game, {minY:-64, height:384});
    Object.assign(h.bot.world, {getBlockStateId:(at:Vec3)=>h.bot.blockAt(at).stateId,getColumn:()=>({})});
    bot.entity.position.set(.1428864,64,.69999);
    bot.entity.yaw = 141.2*Math.PI/180;
    h.set(0,63,0,'granite');h.set(0,64,0,'torch');
    h.set(-1,66,0,'diorite');h.set(-1,64,1,'stone');
    pathfinderPkg.pathfinder(bot);
    installPathfinderPerf();
    const movements = new pathfinderPkg.Movements(bot);
    movements.canDig = false; movements.allowParkour = false;
    movements.allow1by1towers = false;movements.scafoldingBlocks = [];
    bot.pathfinder.setMovements(movements);
    installDoorWaypointRepair(bot);
    bot.on('path_update',r=>paths.push([bot.entity.position.clone(),r.path.slice(0,3).map(p=>[p.x,p.y,p.z])]));
    Object.assign((h.exec as any).opts,{report:(r:TaskReport)=>reports.push(r),fleeHealth:()=>0});
    await vi.advanceTimersByTimeAsync(500);
    expect(h.exec.submitDetailed([{skill:'goto',at:[-1,65,1],exact:true}]).accepted).toBe(true);
    for(let i=0;i<125&&!reports.length;i++)await vi.advanceTimersByTimeAsync(50);
    expect(reports[0]?.kind, JSON.stringify([bot.entity.position,reports[0]?.text,paths.slice(-3)])).toBe('done');
    await vi.advanceTimersByTimeAsync(400);
    expect(bot.entity.position.y).toBe(65);
    expect(h.bot.dig).not.toHaveBeenCalled();expect(h.bot.placeBlock).not.toHaveBeenCalled();
  } finally {h.close();}
},30000);

it('only repairs an obstructed jump with known, dry, supported clearance and no block edits', () => {
  vi.useFakeTimers();
  const h = methodHarness('1.21.1'), bot = h.bot as unknown as Bot;
  try {
    bot.entity.position.set(.12,64,.65);
    const step = {x:-.5,y:65,z:1.5};
    const path = [step];
    expect(repairJumpStart(bot, path)).toBe(false);
    h.set(-1,66,0,'stone');
    expect(repairJumpStart(bot, [{...step,toBreak:[{}]}])).toBe(false);
    for (const [dy,block] of [[-1,'air'],[-1,'magma_block'],[0,'water'],[2,'stone']] as const) {
      h.set(0,64+dy,0,block);
      expect(repairJumpStart(bot,path)).toBe(false);
      h.set(0,64+dy,0,dy === -1 ? 'stone' : 'air');
    }
    bot.entity.onGround = false;
    expect(repairJumpStart(bot,path)).toBe(false);
    bot.entity.onGround = true;
    expect(repairJumpStart(bot,path)).toBe(true);
    expect(path).toHaveLength(2);
    expect(path[1]).toBe(step);
    expect(repairJumpStart(bot,path)).toBe(false);
  } finally { h.close(); }
});
