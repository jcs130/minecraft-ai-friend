import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import { afterEach, expect, it, vi } from 'vitest';
import { Bridge } from '../core/bridge.ts';
import { MinecraftWorld } from '../core/world.ts';
import { Executor } from '../core/executor.ts';

afterEach(() => vi.useRealTimers());
function rig() {
  vi.useFakeTimers();
  let id = 0;
  const bot = Object.assign(new EventEmitter(), { entity: { position: new Vec3(0.5,64,0.5) },
    game: { dimension: 'overworld' }, inventory: { items: () => [], slots: [] },
    chat: vi.fn(), clearControlStates() {}, stopDigging() {}, blockAt: () => null });
  const exec = new Executor({ getBot: () => bot as never, nextId: () => ++id, report: vi.fn(),
    log: { child() { return this; }, info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {} } as never });
  return { exec, bot };
}

it('keeps task identity and queued work until an explicit external recovery, independently of environment recovery', async () => {
  const {exec,bot}=rig();
  const restriction=exec.pauseForExternal('server-confirmed inability to act');
  exec.submit([{skill:'chat',text:'/pending-after-recovery'}],'append');
  const taskId=exec.status().waiting[0].id;
  const environment=exec.pauseForEnvironment('old hazard');
  exec.resumeAfterEnvironment(environment);
  await vi.advanceTimersByTimeAsync(65_000);
  expect(bot.chat).not.toHaveBeenCalled();
  expect(exec.status().waiting[0].id).toBe(taskId);
  expect(exec.resumeAfterExternal(restriction).released).toBe(true);
  await vi.advanceTimersByTimeAsync(100);
  expect(bot.chat).toHaveBeenCalledTimes(1);
  expect(bot.chat).toHaveBeenCalledWith('/pending-after-recovery');
  expect(exec.resumeAfterExternal(restriction).released).toBe(false);
  exec.shutdown();
});

it('operator cancellation invalidates the external recovery token and does not resurrect cancelled work', async () => {
  const {exec,bot}=rig();
  const restriction=exec.pauseForExternal('incapacitated');
  exec.submit([{skill:'chat',text:'/cancelled'}],'append');
  exec.clear(true);
  expect(exec.resumeAfterExternal(restriction).released).toBe(false);
  await vi.advanceTimersByTimeAsync(100);
  expect(bot.chat).not.toHaveBeenCalled();
  expect(exec.status().waiting).toEqual([]);
  exec.shutdown();
});

function bodyWorld(exec:Executor,bridge:unknown) {
  return Object.assign(Object.create(MinecraftWorld.prototype),{
    executor:exec, bridge, connectionGeneration:5, bodyInhibitReason:null,
    cfg:{}, methods:{stop:vi.fn()}, interruptIdle:vi.fn(), diag:{write:vi.fn()}, emit:vi.fn(),
    reflexes:{inhibit:vi.fn(),start:vi.fn()}, proximityVoice:{sync:vi.fn()}, syncManagedServerLifecycle:vi.fn()
  });
}

function interruptedBody() {
  const {exec,bot}=rig();
  const bridge={connected:true,bot};
  const world=bodyWorld(exec,bridge);
  world.setBodyInhibited('waiting for rescue','downed');
  bridge.connected=false;
  world.setBodyInhibited(null);
  return {world,bridge,exec,bot};
}

it('releases the actual lease after a teleport when the recovery packet preceded the destination column',async()=>{
  const {world,bridge,exec,bot}=interruptedBody();
  exec.submit([{skill:'chat',text:'/after-landing'}],'append');
  const id=exec.status().waiting[0].id;
  world.worldTick();
  await vi.advanceTimersByTimeAsync(1000);
  expect(exec.status().waiting[0].id).toBe(id);
  expect(bot.chat).not.toHaveBeenCalled();
  expect(world.reflexes.start).not.toHaveBeenCalled();
  bridge.connected=true;
  world.worldTick();world.worldTick();
  await vi.advanceTimersByTimeAsync(100);
  expect(exec.status().hold).toBeNull();
  expect(bot.chat).toHaveBeenCalledTimes(1);
  expect(bot.chat).toHaveBeenCalledWith('/after-landing');
  expect(world.reflexes.start).toHaveBeenCalledTimes(1);
  expect(world.emit.mock.calls.filter((args:unknown[])=>String(args[1]).includes('[身体恢复]'))).toHaveLength(1);
  exec.shutdown();
});

it('does not release a new restriction, a different session or a cancelled action from a pending recovery',async()=>{
  for(const change of ['another restriction','new bot','new epoch','cancel','shutdown']){
    const {world,bridge,exec,bot}=interruptedBody();
    exec.submit([{skill:'chat',text:'/must-not-replay'}],'append');
    if(change==='another restriction')world.setBodyInhibited('waiting for rescue','downed');
    if(change==='new bot')bridge.bot=Object.assign(Object.create(null),bot);
    if(change==='new epoch')world.connectionGeneration++;
    if(change==='cancel')exec.clear(true);
    if(change==='shutdown')world.shuttingDown=true;
    bridge.connected=true;
    world.worldTick();
    await vi.advanceTimersByTimeAsync(300);
    expect(bot.chat,change).not.toHaveBeenCalled();
    if(change!=='cancel')expect(exec.status().hold).toBe('waiting for rescue');
    exec.shutdown();
  }
});

it('a valid recovery during loading does not bypass a separate environment hold',async()=>{
  const {world,bridge,exec,bot}=interruptedBody();
  const other=exec.pauseForEnvironment('another owner');
  exec.submit([{skill:'chat',text:'/only-after-both'}],'append');
  bridge.connected=true;
  world.worldTick();
  await vi.advanceTimersByTimeAsync(100);
  expect(bot.chat).not.toHaveBeenCalled();
  expect(exec.status().hold).toBe('another owner');
  exec.resumeAfterEnvironment(other);
  await vi.advanceTimersByTimeAsync(100);
  expect(bot.chat).toHaveBeenCalledTimes(1);
  expect(bot.chat).toHaveBeenCalledWith('/only-after-both');
  exec.shutdown();
});

it('uses the original body even when Bridge.bot is hidden while loading the destination column',async()=>{
  const {bot,exec}=rig();
  let loaded=true;
  Object.assign(bot,{_client:Object.assign(new EventEmitter(),{state:'play'}),world:{getColumnAt:()=>loaded?{}:null}});
  const bridge=Object.assign(Object.create(Bridge.prototype),{
    _bot:bot,spawnedBot:bot,protocolSpawned:true,loginConfirmation:'mc-auth-success',
    serverLogin:{ready:()=>true,detail:()=>({authSuccessReceived:true})}
  });
  const w=bodyWorld(exec,bridge);
  expect(bridge.bot).toBe(bot);
  w.setBodyInhibited('waiting for rescue','downed');
  loaded=false;
  bot.entity.position=new Vec3(216,79,301);
  expect(bridge.connected).toBe(false);
  expect(bridge.bot).toBeNull();
  w.setBodyInhibited(null);
  w.setBodyInhibited(null);
  expect(w.emit.mock.calls.filter((args:unknown[])=>String(args[1]).includes('[身体恢复]'))).toHaveLength(0);
  exec.submit([{skill:'chat',text:'/once'}],'append');
  w.worldTick();
  expect(exec.status().hold).toBe('waiting for rescue');
  loaded=true;
  expect(bridge.bot).toBe(bot);
  w.worldTick();
  await vi.advanceTimersByTimeAsync(100);
  expect(w.bodyInhibitReason).toBeNull();
  expect(exec.status().hold).toBeNull();
  expect(bot.chat).toHaveBeenCalledTimes(1);
  exec.shutdown();
});
