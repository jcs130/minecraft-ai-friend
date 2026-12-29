import { afterEach, expect, it, vi } from 'vitest';
import { methodHarness } from './method-harness.ts';
import { installServerChatPolicy, needsCommandPacingWait, withCommandPacing } from '../core/server-profiles.ts';
import { actionFeedback } from '../core/action-feedback.ts';
import { classifyMinecraftTrace } from '../src/learning/training-scope.ts';
import type { ToolOutcome } from '../src/contracts/host.ts';

const rigs: ReturnType<typeof methodHarness>[] = [];
afterEach(() => { rigs.splice(0).forEach(r => r.close()); vi.restoreAllMocks(); vi.useRealTimers(); });

function setup(ms = 1000, version = '1.21.11') {
  vi.useFakeTimers({ now: 10000 });
  const r = methodHarness(version);
  rigs.push(r);
  const w = r.world as any;
  w.cfg.escapeCommand = '/escape';
  w.interruptIdle = vi.fn();
  w.markTable = () => ({ list: [] });
  w.chatName = () => 'Tester';
  const clear = vi.spyOn(r.exec,'clear');
  installServerChatPolicy(r.bot, { commands: { mode:'all', minIntervalMs:ms } });
  const op = r.world.tools().find(t => t.name === 'mc_escape')!;
  const run = (signal?: AbortSignal) => op.handler({}, { signal, role:'test', log:r.host.log }) as Promise<ToolOutcome>;
  return { ...r, w, clear, run };
}

it('paces before stopping work, then releases the send slot before waiting for arrival', async () => {
  const r = setup();
  r.bot.chat('/read');
  const result = r.run();
  expect(r.clear).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(999);
  expect(r.said).toEqual(['/read']);
  await vi.advanceTimersByTimeAsync(1);
  expect(r.said).toEqual(['/read','/escape']);
  expect(r.clear).toHaveBeenCalledOnce();
  const next = withCommandPacing(r.bot, undefined, () => r.bot.chat('/read-again'));
  await vi.advanceTimersByTimeAsync(1000);
  await next;
  r.bot.entity.position.x += 10;
  r.bot.emit('forcedMove');
  expect(await result).toMatchObject({data:{status:'arrived',sent:true}});
  expect(r.said).toEqual(['/read','/escape','/read-again']);
});

it.each(['world','task','connection','generation','restriction','movement','abort'] as const)(
  'rejects an obsolete escape before it clears state (%s)', async changed => {
    const r = setup(), ctl = new AbortController();
    r.bot.chat('/read');
    const result = r.run(ctl.signal);
    if (changed === 'world') r.bot.game.dimension = 'the_nether';
    if (changed === 'task') r.w.lastFinishedTask = { at: Date.now() };
    if (changed === 'connection') r.w.bridge.connected = false;
    if (changed === 'generation') r.w.connectionGeneration = 36;
    if (changed === 'restriction') r.w.restrictedWorld = () => 'restricted';
    if (changed === 'movement') r.bot.entity.position.x += 15;
    if (changed === 'abort') {
      const cancelled = expect(result).rejects.toMatchObject({ name:'AbortError' });
      ctl.abort();
      await cancelled;
    }
    await vi.advanceTimersByTimeAsync(3000);
    if (changed !== 'abort') expect(await result).toMatchObject({failed:true,data:{sent:false}});
    expect(r.clear).not.toHaveBeenCalled();
    expect(r.w.interruptIdle).not.toHaveBeenCalled();
    expect(r.said).toEqual(['/read']);
    expect(needsCommandPacingWait(r.bot)).toBe(false);
  });

it('reports a local deadline as runtime evidence without claiming an engine crash', async () => {
  const r = setup(4000);
  r.bot.chat('/read');
  const outcome = await r.run();
  expect(outcome).toMatchObject({failed:true,data:{reason:'LOCAL_COMMAND_TIMEOUT',sent:false}});
  expect(actionFeedback(outcome)).toMatchObject({outcomeKind:'fail_cooldown',terminalNoRetry:true});
  expect(classifyMinecraftTrace({tool:'mc_escape',failed:true,outcomeKind:'fail_cooldown',code:'LOCAL_COMMAND_TIMEOUT'}).bucket).toBe('runtime');
  expect(r.clear).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(4100);
  expect(r.said).toEqual(['/read']);
  expect(needsCommandPacingWait(r.bot)).toBe(false);
});

it('allows only one pending escape across reflex and tool paths and never calls an unconfirmed movement a success',async () => {
  const r = setup();
  r.bot.chat('/read');
  const a = r.run();
  const other = r.w.doEscape();
  const c = r.run();
  await vi.advanceTimersByTimeAsync(1000);
  r.bot.emit('forcedMove');
  expect(await a).toMatchObject({failed:true,data:{reason:'completion_unconfirmed',sent:true}});
  expect(await other).toContain('未重复');
  expect(await c).toMatchObject({failed:true,data:{sent:false}});
  await vi.advanceTimersByTimeAsync(2500);
  expect(r.said).toEqual(['/read','/escape']);
});

it('does not count the next body position as evidence for a previous connection', async () => {
  const r = setup();
  const a = r.run();
  expect(r.said).toEqual(['/escape']);
  r.w.bridge.bot = { ...r.bot, entity:{ ...r.bot.entity, position:r.bot.entity.position.offset(20,0,0) } };
  r.bot.emit('forcedMove');
  expect(await a).toMatchObject({failed:true,data:{reason:'completion_unconfirmed',sent:true}});
});

it('rechecks local policy without replaying a blocked player command', async () => {
  const r = setup();
  installServerChatPolicy(r.bot, { commands: { mode:'all', block:['escape'] } });
  const result = await r.run();
  expect(result).toMatchObject({failed:true,data:{reason:'policy_denied',sent:false}});
  expect(actionFeedback(result).outcomeKind).toBe('fail_auth_guard');
  expect(r.said).toEqual([]);
});

it('leaves an urgent player command synchronous when there is no competing slash command', async () => {
  const r = setup();
  const pending = r.run();
  expect(r.said).toEqual(['/escape']);
  r.bot.entity.position.x += 10;
  r.bot.emit('forcedMove');
  const result = await pending;
  expect(result).toMatchObject({data:{status:'arrived',sent:true}});
  expect(result.failed).toBeUndefined();
});

it('reports an observed short correction separately from a verified command arrival', async () => {
  const r = setup();
  const pending = r.run();
  expect(r.said).toEqual(['/escape']);
  r.bot.entity.position.z += 6;
  r.bot.emit('forcedMove');
  const out = await pending;
  expect(out).toMatchObject({failed:true,data:{status:'unconfirmed',reason:'completion_unconfirmed',sent:true,
    movement:{forced:true,distance:6,changedWorld:false}}});
  expect(out.text).toContain('6.0 格');
  expect(out.text).not.toContain('位置未确认改变');
  expect(out.text).not.toContain('已通过玩家指令脱困');
  expect(r.said).toHaveLength(1);
});

it('does not report unforced drift as an acknowledged short command movement', async () => {
  const r = setup();
  const pending = r.run();
  r.bot.entity.position.x += 3;
  await vi.advanceTimersByTimeAsync(60_000);
  const out = await pending;
  expect(out).toMatchObject({failed:true,data:{status:'unconfirmed',movement:{forced:false,distance:3}}});
  expect(out.text).not.toContain('服务器调整');
});

it.each(['1.21.1','1.21.11'])('reserves a confirmed exit, safely discounts repeat sends and reopens after a real change (%s)', async version=>{
  const r=setup(0,version);
  const { installWorldIdentity } = await import('../core/world-scope.ts');
  const { recentLanding } = await import('../core/escape-landing.ts');
  const { placementExitRisk } = await import('../core/travel.ts');
  installWorldIdentity(r.bot as any);
  r.bot._client.emit('login',{worldName:'minecraft:one'});
  (r.bot as any).health=20;
  r.bot.entity.position.set(0.5,64,0.5);
  const escape=async (dx=0)=>{
    const reply=r.run();
    r.bot.entity.position.x+=dx;
    r.bot.emit('forcedMove');
    return await reply;
  };
  expect((await escape(15)).data).toMatchObject({sent:true,status:'arrived'});
  expect(recentLanding(r.bot as any)).toEqual({x:15,y:64,z:0});
  expect((await escape()).data).toMatchObject({sent:true,status:'unconfirmed'});
  expect((await escape()).data).toMatchObject({sent:true,status:'unconfirmed'});
  const before=r.clear.mock.calls.length;
  expect((await r.run()).data).toMatchObject({sent:false,reason:'escape-no-displacement'});
  expect(r.clear).toHaveBeenCalledTimes(before);
  expect(r.said).toHaveLength(3);
  (r.bot as any).health=5;
  expect((await escape()).data).toMatchObject({sent:true});
  (r.bot as any).health=20;
  r.bot.entity.position.x+=6;
  expect(placementExitRisk(r.bot as any,{x:15,y:65,z:0})).toContain('落点');
  expect((await escape()).data).toMatchObject({sent:true});
  r.bot._client.emit('respawn',{worldName:'minecraft:two'});
  expect(recentLanding(r.bot as any)).toBeNull();
  expect((await escape()).data).toMatchObject({sent:true});
});
