import type { Bot } from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { methodHarness } from './method-harness.ts';
import { installPathfinderPerf } from '../core/pathfinder-perf.ts';
import { installDoorWaypointRepair } from '../core/path-waypoints.ts';
import {
  GOTO_ZERO_CONTROL_STALL_MS, goals, gotoGoal, gotoGoalOnce, repeatedSilentStart, walkOnlyPath,
  localStallFailureCount, microStepSafe, recordLocalStall, tryAlternateEntryStaging,
  unwedgeBody, wallEdgeRecenterTarget, recordEffectiveMovementPosture, stallBlocked, withMovementPosture,
} from '../core/travel.ts';
import type { TaskReport } from '../core/executor.ts';
import type { SkillContext } from '../core/skill-context.ts';

const rigs: ReturnType<typeof methodHarness>[] = [];
afterEach(() => {
  for (const h of rigs.splice(0)) h.close();
  vi.useRealTimers();
});

const settled = (h: ReturnType<typeof methodHarness>) => new Promise<void>((resolve, reject) => {
  const timer = setTimeout(() => { h.bot.off('physicsTick', onTick); reject(new Error('physics did not settle')); }, 2000);
  const onTick = () => {
    if (h.bot.entity.onGround) { clearTimeout(timer); h.bot.off('physicsTick', onTick); resolve(); }
  };
  h.bot.on('physicsTick', onTick);
});

describe('zero-control corner stall detection, safe recentering, and alternate staging', () => {
  it('keeps a crouched start local to that stance, with a remedy in the short receipt', () => {
    const h = methodHarness('1.21.1'); rigs.push(h);
    const bot = h.bot as unknown as Bot;
    bot.physicsEnabled = false;
    bot.entity.onGround = true;
    bot.entity.position.set(.5,64,.5);
    recordEffectiveMovementPosture(bot, 'sneak');
    const target = {x:9, y:64, z:0};
    const step = {skill:'goto', at:[9,64,0]};
    const exec = h.exec as any;
    const stall = {ms:2100, gate:'idle' as const, metric:'水平' as const, best:8, now:8,
      at:{x:0,y:64,z:0}, leg:target, wedged:true};
    const receipt = stallBlocked(bot,stall).message;
    const short = receipt.slice(0,120);
    expect(short).toContain('posture:"walk"');
    expect(short).toContain('已有新单或已抵达');
    expect(short).not.toContain('mc_policy');
    expect(receipt).toContain('mc_policy {"posture":"auto"}');
    const stepOnly = withMovementPosture(bot,'sneak');
    try {
      expect(stallBlocked(bot,stall).message).not.toContain('mc_policy');
    } finally { stepOnly(); }
    expect(stallBlocked(bot,{...stall,activity:'planning'}).message).not.toContain('潜行');
    recordLocalStall(bot,target);
    recordLocalStall(bot,target);
    expect(exec.immediateDepartureNote([step], 'now')).toContain('posture:"walk"');
    expect(exec.immediateDepartureNote([{...step,posture:'walk'}], 'now')).toBeNull();
    const release = withMovementPosture(bot,'walk');
    try {
      expect(localStallFailureCount(bot,target)).toBe(0);
      expect(stallBlocked(bot,stall).message).not.toContain('潜行');
    } finally { release(); }
    expect(localStallFailureCount(bot,target)).toBe(2);
    expect(exec.repeatStationaryGotoNote([step],bot,100)).toBeNull();
    expect(exec.repeatStationaryGotoNote([step],bot,101)).not.toBeNull();
    recordEffectiveMovementPosture(bot,'auto');
    exec.queue.push({ id: 91, steps: [step] });
    try {
      expect(exec.repeatStationaryGotoNote([step],bot,102)).toContain('任务#91');
    } finally { exec.queue.pop(); }
    expect(exec.repeatStationaryGotoNote([step],bot,102)).toBeNull();
    recordEffectiveMovementPosture(bot,'sprint');
    expect(exec.repeatStationaryGotoNote([step],bot,103)).not.toBeNull();
    expect(exec.immediateDepartureNote([step],'now')).toBeNull();
  });

  it('does not blacklist a destination for a crouched start failure or erase hard terrain failures', () => {
    const h = methodHarness('1.21.1'); rigs.push(h);
    const bot = h.bot as unknown as Bot;
    bot.physicsEnabled = false;
    bot.entity.onGround = true;
    bot.entity.position.set(.5,64,.5);
    const step = {skill:'goto', at:[9,64,0], posture:'sneak'};
    const exec = h.exec as any;
    recordEffectiveMovementPosture(bot,'walk');
    for (let i=0; i<3; i++) exec.recordSpatialOutcome([step],true,'钉在原地','control-no-progress');
    expect(exec.spatialFailures).toHaveLength(0);
    expect(exec.targetClusterFailures.size).toBe(0);
    exec.recordSpatialOutcome([step],true,'目标那一格站不进人','noStand');
    expect(exec.spatialFailures).toHaveLength(1);
    exec.recordSpatialOutcome([step],true,'钉在原地','control-no-progress');
    expect(exec.spatialFailures[0].count).toBe(1);
    exec.recordSpatialOutcome([{...step,posture:'walk'}],true,'钉在原地','control-no-progress');
    expect(exec.spatialFailures[0].count).toBe(2);
  });

  it('remembers two silent exits across task IDs and removes temporary path costs even on abort', async()=>{
    vi.useFakeTimers();
    const h=methodHarness('1.21.1');rigs.push(h);
    const bot=h.bot as unknown as Bot;
    h.bot.physicsEnabled=false;
    const target={x:21,y:64,z:0};
    const fees:number[]=[], probes:any[]=[];
    const previous=()=>0;
    const costs:Array<(b:{position:Vec3})=>number>=[previous];
    let finish:()=>void=()=>{};
    const pf=h.bot.pathfinder;
    const ctx={taskId:1,aborted:()=>false,diag:{write:(x:any)=>{if(x.event==='goto-stall-probe')probes.push(x.data);}}} as unknown as SkillContext;
    Object.assign(pf,{movements:{exclusionAreasStep:costs,scafoldingBlocks:[],canDig:true},
      isMoving:()=>true,isBuilding:()=>false,isMining:()=>false,isUsingBlock:()=>false,
      goto:async(goal:unknown)=>{
        pf.goal=goal as never;
        fees.push(costs.reduce((v,f)=>v+f({position:new Vec3(1,64,0)}),0));
        const path=[{x:0.5,y:64,z:0.5},{x:1.5,y:64,z:bot.entity.position.z}];
        h.bot.emit('path_update' as never,{status:'success',path} as never);
        path.shift();
        await new Promise<void>(r=>{finish=r;});
      },setGoal:(g:unknown)=>{pf.goal=g as never;if(g===null)finish();}});
    for(const z of [0,1]){
      bot.entity.position.set(.5,64,z+.5);bot.entity.onGround=true;
      const release=walkOnlyPath(bot);
      try {
        const attempt=gotoGoalOnce(bot,new goals.GoalNear(21,64,0,1),{...ctx,taskId:z+1},undefined,true)
          .catch(e=>e);
        await vi.advanceTimersByTimeAsync(1800);
        expect(probes.at(-1)?.failedWaypoint).toEqual({x:1,y:64,z});
        expect(await attempt).toBeInstanceOf(Error);
      }finally{release();}
      expect(costs).toEqual([previous]);
    }
    expect(fees).toEqual([0,16]);
    expect(repeatedSilentStart(bot,target)).toBe(true);
    expect(repeatedSilentStart(bot,target,Date.now(),'sneak')).toBe(false);
    expect(repeatedSilentStart(bot,target,Date.now(),'walk')).toBe(true);
    expect(repeatedSilentStart(bot,{...target,x:4})).toBe(false);
    expect(repeatedSilentStart(bot,{...target,x:22})).toBe(false);
    h.set(0,63,1,'air');
    expect(repeatedSilentStart(bot,target)).toBe(false);
  });
  it('recenters from diagonal/corner/lintel edges like (-701.857,69,446.7) and (-669.627,67,441.849)', () => {
    const h = methodHarness('1.21.1');
    rigs.push(h);
    const bot = h.bot as unknown as Bot;
    // Open ground -> no recenter needed
    bot.entity.position.set(0.143, 64, 0.7);
    expect(wallEdgeRecenterTarget(bot)).toBeNull();
    // Diagonal corner blocks at (-1,64,-1) and (-1,64,1) with torch at (0,64,0) — no cardinal neighbor solid!
    h.set(0, 64, 0, 'torch');
    h.set(-1, 64, -1, 'granite');
    h.set(-1, 64, 1, 'granite');
    expect(wallEdgeRecenterTarget(bot)).toEqual(new Vec3(0.5, 64, 0.5));
    // #50 signature: fx=0.373, fz=0.849 with diagonal block (-1,64,1)
    bot.entity.position.set(0.373, 64, 0.849);
    expect(wallEdgeRecenterTarget(bot)).toEqual(new Vec3(0.5, 64, 0.5));
    // Overhang at (-1,66,0)
    h.set(-1, 64, -1, 'air'); h.set(-1, 64, 1, 'air'); h.set(-1, 66, 0, 'diorite');
    bot.entity.position.set(0.143, 64, 0.5);
    expect(wallEdgeRecenterTarget(bot)).toEqual(new Vec3(0.5, 64, 0.5));
    // Unsafe support below -> null
    h.set(0, 63, 0, 'magma_block');
    expect(wallEdgeRecenterTarget(bot)).toBeNull();
  });

  it('unwedges an off-center torch/corner position via safe same-cell recenter without breaking blocks', async () => {
    const h = methodHarness('1.21.1');
    rigs.push(h);
    const bot = h.bot as unknown as Bot;
    Object.assign(h.bot, {
      dig: vi.fn(() => { throw Error('Unexpected digging'); }),
      placeBlock: vi.fn(() => { throw Error('Unexpected placing'); }),
      lookAt: async (at: Vec3) => {
        const v = at.minus(bot.entity.position);
        await bot.look(Math.atan2(-v.x, -v.z), 0, true);
      },
    });
    // Reproduce (-702,69,446) shifted to (0,64,0): cardinal corridorSafe 0.5m+0.35m sweep blocked around corners
    h.set(0, 64, 0, 'torch');
    h.set(-1, 64, -1, 'granite'); h.set(-1, 64, 1, 'granite');
    h.set(1, 64, 1, 'stone'); h.set(1, 64, -1, 'stone');
    h.bot.physicsEnabled = false;
    bot.entity.position.set(0.143, 64, 0.7);
    bot.entity.yaw = 141.2 * Math.PI / 180;
    bot.entity.onGround = true;
    h.bot.physicsEnabled = true;
    await settled(h);
    const moved = await unwedgeBody(bot, { aborted: () => false } as SkillContext);
    expect(moved).toBeGreaterThanOrEqual(0.2);
    expect(Math.hypot(bot.entity.position.x - 0.5, bot.entity.position.z - 0.5)).toBeLessThan(0.25);
    expect(Object.values(h.keys).some(Boolean)).toBe(false);
    expect(h.bot.dig).not.toHaveBeenCalled();
    expect(h.bot.placeBlock).not.toHaveBeenCalled();
  });

  it('fast-fails isMoving=true with all movement keys false and logs y+2 overhang plus zeroControlMs', async () => {
    vi.useFakeTimers();
    const h = methodHarness('1.21.1');
    rigs.push(h);
    const bot = h.bot as unknown as Bot;
    h.set(-1, 66, 0, 'diorite');
    h.bot.physicsEnabled = false;
    let resolveGoto: (() => void) | undefined;
    Object.assign(h.bot.pathfinder, {
      isMoving: () => true,
      isMining: () => false,
      isBuilding: () => false,
      isUsingBlock: () => false,
      goto: async (next: unknown) => {
        h.bot.pathfinder.goal = next as never;
        await new Promise<void>(r => { resolveGoto = r; });
      },
      setGoal: (next: unknown) => {
        h.bot.pathfinder.goal = next as never;
        if (next === null) resolveGoto?.();
      },
    });
    Object.assign(h.bot.pathfinder, { movements: { allowParkour: false } });
    // Keep bot centered so unwedge returns 0 cleanly? Put on 1-block island so no unsafe step is attempted.
    for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) {
      if (x === 0 && z === 0) continue;
      for (let y = 35; y < 64; y++) h.set(x, y, z, 'air');
    }
    const probes: any[] = [];
    const ctx = {
      aborted: () => false,
      diag: { write: (entry: any) => { if (entry.event === 'goto-stall-probe') probes.push(entry.data); } },
    } as unknown as SkillContext;
    const t0 = Date.now();
    const pending = gotoGoal(bot, new goals.GoalBlock(0, 64, 5), ctx)
      .then(() => ({ err: null, elapsed: Date.now() - t0 }), err => ({ err, elapsed: Date.now() - t0 }));
    await vi.advanceTimersByTimeAsync(GOTO_ZERO_CONTROL_STALL_MS + 1_200);
    const out = await pending;
    expect(out.err).toMatchObject({ code: 'control-no-progress' });
    expect(out.err.message).toContain('寻路器虽保留路线但未发出移动按键');
    expect(out.elapsed).toBeLessThan(GOTO_ZERO_CONTROL_STALL_MS + 1_000);
    expect(probes.length).toBeGreaterThanOrEqual(1);
    expect(probes[0].zeroControlMs).toBeGreaterThanOrEqual(GOTO_ZERO_CONTROL_STALL_MS);
    expect(probes[0].nearbyBlocks.some((b: any) => b.x === -1 && b.y === 66 && b.z === 0 && b.name === 'diorite')).toBe(true);
  });

  it('tracks repeated stalls per cell/heading and uses verified safe lateral staging without breaking blocks', async () => {
    const h = methodHarness('1.21.1');
    rigs.push(h);
    const bot = h.bot as unknown as Bot;
    Object.assign(h.bot, {
      dig: vi.fn(() => { throw Error('Unexpected digging'); }),
      placeBlock: vi.fn(() => { throw Error('Unexpected placing'); }),
      lookAt: async (at: Vec3) => {
        const v = at.minus(bot.entity.position);
        await bot.look(Math.atan2(-v.x, -v.z), 0, true);
      },
    });
    const target = { x: 0, z: 10 };
    await settled(h);
    expect(localStallFailureCount(bot, target)).toBe(0);
    expect(recordLocalStall(bot, target)).toBe(1);
    expect(recordLocalStall(bot, target)).toBe(2);
    // Lateral staging prefers (±1, 0) perpendicular to (0, +10)
    const staged = await tryAlternateEntryStaging(bot, target, { aborted: () => false } as SkillContext);
    expect(staged).toBe(true);
    expect(Math.abs(bot.entity.position.x - 0.5)).toBeGreaterThanOrEqual(0.45);
    expect(Math.abs(bot.entity.position.z - 0.5)).toBeLessThan(0.25);
    expect(Object.values(h.keys).some(Boolean)).toBe(false);
    // Moved away -> stall counter resets when checking original target after full departure
    bot.entity.position.set(3.5, 64, 0.5);
    expect(localStallFailureCount(bot, target)).toBe(0);
  });

  it('completes a real-physics navigation from the shifted (-702,69,446) geometry without edits', async () => {
    vi.useFakeTimers();
    const h = methodHarness('1.21.1');
    rigs.push(h);
    const bot = h.bot as unknown as Bot;
    const reports: TaskReport[] = [];
    Object.assign(h.bot, {
      supportFeature: (name: string) => h.bot.registry.supportFeature(name),
      getControlState: (key: string) => h.keys[key],
      isAlive: true,
      dig: vi.fn(() => { throw Error('Unexpected digging'); }),
      placeBlock: vi.fn(() => { throw Error('Unexpected placing'); }),
      lookAt: async (at: Vec3) => {
        const v = at.minus(bot.entity.position);
        await bot.look(Math.atan2(-v.x, -v.z), 0, true);
      },
    });
    Object.assign(h.bot.game, { minY: -64, height: 384 });
    Object.assign(h.bot.world, {
      getBlockStateId: (at: Vec3) => h.bot.blockAt(at).stateId,
      getColumn: () => ({}),
    });
    for (let x = -4; x <= 4; x++) for (let z = -4; z <= 6; z++) h.set(x, 63, z, 'granite');
    h.set(0, 64, 0, 'torch');
    h.set(-2, 64, -2, 'granite'); h.set(-1, 64, -2, 'diorite');
    h.set(-2, 64, -1, 'granite'); h.set(-1, 64, -1, 'granite');
    h.set(-2, 64, 0, 'granite');
    h.set(-2, 64, 1, 'granite'); h.set(-1, 64, 1, 'granite');
    h.set(2, 64, 1, 'stone');
    h.set(-2, 64, 2, 'granite'); h.set(-1, 64, 2, 'granite');
    h.set(1, 64, 2, 'stone'); h.set(2, 64, 2, 'stone');
    h.set(-2, 65, -2, 'diorite'); h.set(-1, 65, -2, 'diorite'); h.set(0, 65, -2, 'diorite');
    h.set(-2, 65, -1, 'diorite'); h.set(-1, 65, -1, 'diorite');
    h.set(-2, 65, 0, 'granite');
    h.set(2, 65, 1, 'stone');
    h.set(1, 65, 2, 'stone'); h.set(2, 65, 2, 'stone');
    h.set(-1, 66, 0, 'diorite');
    h.set(-3, 64, 0, 'granite');
    h.set(-4, 64, 1, 'granite'); h.set(-4, 65, 1, 'granite');
    bot.entity.position.set(0.143, 64, 0.7);
    bot.entity.yaw = 141.2 * Math.PI / 180;
    pathfinderPkg.pathfinder(bot);
    installPathfinderPerf();
    const movements = new pathfinderPkg.Movements(bot);
    movements.canDig = false;
    movements.allowParkour = true;
    movements.allow1by1towers = false;
    movements.scafoldingBlocks = [];
    bot.pathfinder.setMovements(movements);
    installDoorWaypointRepair(bot);
    Object.assign((h.exec as any).opts, { report: (r: TaskReport) => reports.push(r), fleeHealth: () => 0 });
    await vi.advanceTimersByTimeAsync(500);
    expect(h.exec.submitDetailed([{ skill: 'goto', at: [-4, 64, 0], exact: true }]).accepted).toBe(true);
    for (let i = 0; i < 400 && !reports.length; i++) await vi.advanceTimersByTimeAsync(50);
    expect(reports[0]?.kind, JSON.stringify([bot.entity.position, reports[0]?.text])).toBe('done');
    expect(bot.entity.position.floored().x).toBe(-4);
    expect(bot.entity.position.floored().z).toBe(0);
    expect(h.bot.dig).not.toHaveBeenCalled();
    expect(h.bot.placeBlock).not.toHaveBeenCalled();
  }, 30000);

  it('does not bounce back to existing-route-refreshed after walk fails with control-no-progress and no signature', async () => {
    vi.useFakeTimers();
    const h = methodHarness('1.21.1');
    rigs.push(h);
    const bot = h.bot as unknown as Bot;
    const reports: TaskReport[] = [];
    const routeChoices: string[] = [];
    h.bot.physicsEnabled = false;
    let resolveGoto: (() => void) | undefined;
    let gotoCalls = 0;
    Object.assign(h.bot.pathfinder, {
      isMoving: () => true,
      isMining: () => false,
      isBuilding: () => false,
      isUsingBlock: () => false,
      movements: { canDig: true, allowParkour: false, scafoldingBlocks: [] },
      goto: async (next: unknown) => {
        gotoCalls += 1;
        h.bot.pathfinder.goal = next as never;
        await new Promise<void>(r => { resolveGoto = r; });
      },
      setGoal: (next: unknown) => {
        h.bot.pathfinder.goal = next as never;
        if (next === null) resolveGoto?.();
      },
      getPathFromTo: () => ({
        next: () => ({
          value: {
            result: { status: 'success', path: [{ x: 0.5, y: 64, z: 1.5, toBreak: [], toPlace: [] }] },
          },
          done: true,
        }),
      }),
    });
    // Make bot sit on a 1-block island so neither unwedge nor lateral staging moves off the cell.
    for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) {
      if (x === 0 && z === 0) continue;
      for (let y = 35; y < 64; y++) h.set(x, y, z, 'air');
    }
    Object.assign((h.exec as any).opts, {
      report: (r: TaskReport) => reports.push(r),
      fleeHealth: () => 0,
      diag: {
        write: (entry: any) => {
          if (entry.event === 'route-choice') routeChoices.push(`${entry.data?.strategy}:${entry.data?.evidence}`);
        },
      },
    });
    expect(h.exec.submitDetailed([{ skill: 'goto', at: [0, 64, 5], exact: true }]).accepted).toBe(true);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(reports[0]?.kind).toBe('blocked');
    // At most one walk goto attempt (no existing-route-refreshed loop), and fast failure!
    expect(gotoCalls).toBe(1);
    expect(routeChoices.filter(c => c.includes('existing-route-refreshed'))).toHaveLength(0);
  });

  it('stages from wall-edge off-center and diagonal-only open cells (>1.2m) and invalidates stall on terrain change or due-west jitter', async () => {
    const h = methodHarness('1.21.1');
    rigs.push(h);
    const bot = h.bot as unknown as Bot;
    Object.assign(h.bot, {
      dig: vi.fn(() => { throw Error('Unexpected digging'); }),
      placeBlock: vi.fn(() => { throw Error('Unexpected placing'); }),
      lookAt: async (at: Vec3) => {
        const v = at.minus(bot.entity.position);
        await bot.look(Math.atan2(-v.x, -v.z), 0, true);
      },
    });
    // Due-west headingOctant normalization (-4 vs +4 across dz = ±0.01)
    await settled(h);
    expect(recordLocalStall(bot, { x: -10, z: 0.49 })).toBe(1);
    expect(localStallFailureCount(bot, { x: -10, z: 0.51 })).toBe(1);
    // Terrain change invalidates cached stall count immediately
    h.set(-1, 64, 0, 'stone');
    expect(localStallFailureCount(bot, { x: -10, z: 0.51 })).toBe(0);
    h.set(-1, 64, 0, 'air');

    // Diagonal microStepSafe (√2 ≈ 1.414 > 1.2) is valid on open flat ground.
    expect(microStepSafe(bot, { x: 0.5, y: 64, z: 0.5 }, { x: 1.5, y: 64, z: 1.5 })).toBe(true);

    // Off-center staging from (0.143, 64, 0.5) to (1.5, 64, 0.5) (distance 1.357 > 1.2)
    // when (0,64,±1) are stone walls and target is west (-10, 0), so (1,0) ranks ahead of (-1,0).
    h.set(0, 64, -1, 'stone'); h.set(0, 64, 1, 'stone');
    h.bot.physicsEnabled = false;
    bot.entity.position.set(0.143, 64, 0.5);
    bot.entity.onGround = true;
    h.bot.physicsEnabled = true;
    await settled(h);
    const staged = await tryAlternateEntryStaging(bot, { x: -10, z: 0 }, { aborted: () => false } as SkillContext);
    expect(staged).toBe(true);
    expect(bot.entity.position.x).toBeGreaterThan(0.9);
    expect(h.bot.dig).not.toHaveBeenCalled();
  });

  it('triggers control-no-progress Wedged recovery even after wander >= 1.5 blocks and avoids flat 2-high ceiling false recenter and frozen-body 8-axis whips', async () => {
    // 1. Flat 2-high ceiling (overhead solid, walls open) does NOT trigger wallEdgeRecenterTarget
    const hFlat = methodHarness('1.21.1');
    rigs.push(hFlat);
    const botFlat = hFlat.bot as unknown as Bot;
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) hFlat.set(dx, 66, dz, 'oak_planks');
    botFlat.entity.position.set(0.143, 64, 0.5);
    expect(wallEdgeRecenterTarget(botFlat)).toBeNull();
    // Adding an actual wall at (-1, 64, 0) still triggers recenter
    hFlat.set(-1, 64, 0, 'stone');
    expect(wallEdgeRecenterTarget(botFlat)).toEqual(new Vec3(0.5, 64, 0.5));

    // 2. Frozen body with safe yaw corridors: unwedgeBody tries yaw moves, skips 8 world-axis lookAt whips
    const hFreeze = methodHarness('1.21.1');
    rigs.push(hFreeze);
    const botFreeze = hFreeze.bot as unknown as Bot;
    hFreeze.bot.physicsEnabled = false;
    botFreeze.entity.position.set(0.5, 64, 0.5);
    botFreeze.entity.onGround = true;
    botFreeze.entity.yaw = 0;
    const lookAtSpy = vi.fn(async () => {});
    Object.assign(hFreeze.bot, { lookAt: lookAtSpy });
    const moved = await unwedgeBody(botFreeze, { aborted: () => false } as SkillContext);
    expect(moved).toBe(0);
    expect(lookAtSpy).not.toHaveBeenCalled();

    // 3. Zero-control stall after wander >= 1.5 still classifies as wedged -> control-no-progress
    vi.useFakeTimers();
    const hWander = methodHarness('1.21.1');
    rigs.push(hWander);
    const botWander = hWander.bot as unknown as Bot;
    hWander.bot.physicsEnabled = false;
    let resolveGoto: (() => void) | undefined;
    Object.assign(hWander.bot.pathfinder, {
      isMoving: () => true,
      isMining: () => false,
      isBuilding: () => false,
      isUsingBlock: () => false,
      movements: { allowParkour: false },
      goto: async (next: unknown) => {
        hWander.bot.pathfinder.goal = next as never;
        await new Promise<void>(r => { resolveGoto = r; });
      },
      setGoal: (next: unknown) => {
        hWander.bot.pathfinder.goal = next as never;
        if (next === null) resolveGoto?.();
      },
    });
    // Island around (2,64,0) so unwedge fails cleanly after initial wander
    for (let x = -3; x <= 5; x++) for (let z = -3; z <= 3; z++) {
      if ((x === 0 && z === 0) || (x === 2 && z === 0)) continue;
      for (let y = 35; y < 64; y++) hWander.set(x, y, z, 'air');
    }
    const ctx = { aborted: () => false } as unknown as SkillContext;
    const pending = gotoGoal(botWander, new goals.GoalBlock(0, 64, 10), ctx)
      .then(() => null, err => err);
    // Simulate bot walking sideways 2 blocks (wander >= 1.5 without lowering dist to (0,64,10)) then stalling zero-control
    await vi.advanceTimersByTimeAsync(250);
    botWander.entity.position.set(2.5, 64, 0.5);
    await vi.advanceTimersByTimeAsync(GOTO_ZERO_CONTROL_STALL_MS + 1_200);
    const err = await pending;
    expect(err).toMatchObject({ code: 'control-no-progress' });
    expect(err.message).toContain('寻路器虽保留路线但未发出移动按键');
  });
});
