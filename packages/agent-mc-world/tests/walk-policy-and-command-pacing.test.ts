import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { PolicyBook, POLICY_SCHEMA, parsePolicy, loadPolicy, renderPolicyEnv } from '../core/policy.ts';
import { ActionWindow, actionFeedback } from '../core/action-feedback.ts';
import { playerCommandTool } from '../core/player-command.ts';
import { installMovementPostureDriver } from '../core/bridge.ts';
import { withMovementPosture } from '../core/travel.ts';
import { methodHarness } from './method-harness.ts';

const temp:string[]=[];
function file(){
  const root=mkdtempSync(join(tmpdir(),'movement-policy-'));temp.push(root);
  return join(root,'policy.json');
}
afterEach(()=>{
  vi.useRealTimers();
  for(const root of temp.splice(0))rmSync(root,{recursive:true,force:true,maxRetries:4,retryDelay:50});
});

it('allows an opt-in walk limit without changing persistent preferences by default',()=>{
  vi.useFakeTimers();vi.setSystemTime(1000);
  const path=file(),p=new PolicyBook(path);
  expect(POLICY_SCHEMA).toHaveProperty('properties.walkLimitSec.maximum',3600);
  for(const bad of [-1,3601,0.2,'12'])expect(parsePolicy({walkLimitSec:bad}).notes).toHaveLength(1);
  expect(parsePolicy({walkLimitSec:180}).patch).toEqual({walkLimitSec:180});
  p.set({posture:'walk'});
  vi.advanceTimersByTime(3600_001);
  expect(p.get().posture).toBe('walk');
  expect(loadPolicy(path).posture).toBe('walk');
  p.set({walkLimitSec:180});
  expect(p.get().posture).toBe('walk');
  expect(renderPolicyEnv(p.get())).toContain('180');
  expect(new PolicyBook(path).get()).toMatchObject({posture:'auto',walkLimitSec:180});
  vi.advanceTimersByTime(179_999);
  p.set({jump:'off'});
  expect(p.get().posture).toBe('walk');
  vi.advanceTimersByTime(1);
  expect(p.get()).toMatchObject({posture:'auto',jump:'off'});
  expect(JSON.parse(readFileSync(path,'utf8'))).toMatchObject({posture:'auto',walkLimitSec:180});
});

it('keeps a timed walk local, permits explicit renewal, and never cancels a later crouch',()=>{
  vi.useFakeTimers();vi.setSystemTime(0);
  const p=new PolicyBook(file());
  p.set({posture:'sneak'});
  p.set({walkLimitSec:60,posture:'walk'});
  vi.advanceTimersByTime(59_000);p.set({posture:'walk'});
  vi.advanceTimersByTime(59_000);expect(p.get().posture).toBe('walk');
  vi.advanceTimersByTime(1_000);expect(p.get().posture).toBe('auto');
  for(const posture of ['sneak','sprint','auto'] as const){
    p.set({posture:'walk'});p.set({posture});expect(p.get().posture).toBe(posture);
    vi.advanceTimersByTime(61_000);expect(p.get().posture).toBe(posture);
  }
  p.set({posture:'walk'});p.clearTemporaryWalk();expect(p.get().posture).toBe('auto');
  p.set({posture:'walk'});p.clear();expect(p.get().posture).toBe('auto');
  p.set({walkLimitSec:0,posture:'walk'});p.clearTemporaryWalk();
  vi.advanceTimersByTime(4000_000);expect(p.get().posture).toBe('walk');
});

it('does not rearm an expired temporary walk on spawn or while updating unrelated settings',()=>{
  const path=file();
  writeFileSync(path,JSON.stringify({posture:'walk',walkLimitSec:180,jump:'off'}));
  const p=new PolicyBook(path);
  expect(p.get()).toMatchObject({posture:'auto',walkLimitSec:180,jump:'off'});
  p.set({travel:'safe'});expect(p.get().posture).toBe('auto');
  writeFileSync(path,JSON.stringify({posture:'sneak',walkLimitSec:180}));
  expect(loadPolicy(path).posture).toBe('sneak');
});

it('propagates a definite unsent busy command on the first refusal, without caching a future denial',async()=>{
  let held=true;
  const bot={_client:{state:'play'},chat:vi.fn()};
  const tool=playerCommandTool({currentBot:()=>bot as never,busy:()=>held,rules:()=>({commands:true}) as never,policyInstalled:true});
  const args={action:'run',command:'/fixture trade'};
  const refused=await tool.handler(args,{} as never);
  expect(refused).toMatchObject({failed:true,data:{sent:false,terminal:true,retryable:false,reason:'body_busy'}});
  const ledger=new ActionWindow();
  const receipt=ledger.note('scope','command',refused as never,100);
  expect(receipt).toEqual({outcomeKind:'fail_busy',code:'body_busy',terminalNoRetry:true});
  expect(ledger.check('scope','command',false,101)).toBeNull();
  expect(bot.chat).not.toHaveBeenCalled();
  held=false;
  await tool.handler(args,{} as never);
  expect(bot.chat).toHaveBeenCalledTimes(1);
});
it('does not impose terminal status on ambiguous busy signals or an already-sent request',()=>{
  const data={reason:'body_busy',status:'not_dispatched',sent:false,retryable:false,terminal:true};
  for(const change of [{sent:true},{sent:undefined},{terminal:false},{retryable:true},{status:'unknown'},{reason:'VOICE_BUSY'}]){
    expect(actionFeedback({text:'',failed:true,data:{...data,...change}}).terminalNoRetry).toBeUndefined();
  }
});

it('releases walk on the active physics driver without bypassing step posture or the dry interval', () => {
  const h = methodHarness('1.21.1');
  vi.useFakeTimers();
  const policy = new PolicyBook(file());
  const bot = h.bot as unknown as Parameters<typeof installMovementPostureDriver>[0];
  const movements = {allowSprinting: true, allowParkour: true} as Parameters<typeof installMovementPostureDriver>[1];
  const detach = installMovementPostureDriver(bot, movements, {posture: () => policy.get().posture});
  const tick = () => bot.emit('physicsTick');
  try {
    policy.set({walkLimitSec: 2, posture: 'walk'});
    tick();
    expect(movements.allowSprinting).toBe(false);
    const release = withMovementPosture(bot, 'walk');
    vi.advanceTimersByTime(2000);
    tick();
    expect(policy.get().posture).toBe('auto');
    expect(movements.allowSprinting).toBe(false);
    release();
    tick();
    expect(movements.allowSprinting).toBe(true);
    policy.set({posture: 'walk'});
    Object.assign(bot.entity, {isInWater: true});
    tick();
    vi.advanceTimersByTime(2000);
    Object.assign(bot.entity, {isInWater: false});
    for (let i = 0; i < 39; i++) tick();
    expect(movements.allowSprinting).toBe(false);
    tick();
    expect(movements.allowSprinting).toBe(true);
  } finally {
    detach();
    h.close();
  }
});
