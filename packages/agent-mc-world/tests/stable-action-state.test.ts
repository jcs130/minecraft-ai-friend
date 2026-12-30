import { expect, it } from 'vitest';
import { actionStateText, stableActionStateText, unavailableVoiceChoices, type ActionReadiness } from '../core/action-feedback.ts';
import { ObservationDisclosure } from '../src/client/turn-poll.ts';

const now = 87650;
const idle = { observedAt: now, running: null, hold: null, waiting: [] };
const talking: ActionReadiness = { at: now, gates: [{tool:'voice', busy:true}] };

it('projects short voice, observe and outreach restrictions without claiming a tool vanished', () => {
  for (const prefix of ['mc', 'mymc'] as const) {
    const options = {now, prefix, observationPaused:true, outreachQuietUntil:now+15_000};
    const text=stableActionStateText(idle, talking, options)!;
    expect(text).toContain(prefix+'_voice(播音中)');
    expect(text).toContain('勿重复查 '+prefix+'_observe');
    expect(text).toContain('暂缓主动搭话，仍可回应');
    expect(text).not.toMatch(/收起|移除|禁止回应/);
    expect(text.length).toBeLessThanOrEqual(148);
    expect(text.split('\n').length).toBeLessThanOrEqual(3);
    expect(unavailableVoiceChoices(talking,now)).toEqual({property:'action',values:['speak','upload']});
    expect(actionStateText(idle,talking,now,prefix,undefined,options)).toContain('暂收起');
    expect(stableActionStateText(idle,talking,{now,prefix})).not.toMatch(/搭话|勿重复查/);
  }
});

it('drops old or impossible hints and never infers that disconnected means idle',()=>{
  expect(stableActionStateText(undefined,undefined,{now,outreachQuietUntil:now+500})).toBeNull();
  expect(stableActionStateText(idle,talking,{now:now+1499})).toContain('播音中');
  expect(stableActionStateText(idle,talking,{now:now+1500})).not.toContain('voice');
  expect(stableActionStateText(idle,talking,{now:now+10000})).toBeNull();
  for(const outreachQuietUntil of [now,now-1,now+600_001,Infinity,NaN]){
    expect(stableActionStateText(idle,undefined,{now,outreachQuietUntil})).toBe(actionStateText(idle,undefined,now));
  }
  const cooldown={at:now,gates:[{tool:'chat',until:now+5000}]};
  const text=stableActionStateText(idle,cooldown,{now,outreachQuietUntil:now+25000})!;
  expect(text).toContain('mc_chat(5s)');
  expect(text).not.toContain('暂缓主动搭话');
});

it('preserves immediate survival cues, plan ownership and existing memory write gates',()=>{
  const menu={now,observationPaused:true,outreachQuietUntil:now+10_000};
  const air=stableActionStateText(idle,{...talking,submerged:{oxygen:0,rescue:'active'}},menu)!;
  expect(air).toContain('自救');
  expect(air).not.toContain('主动搭话');
  const meal=stableActionStateText(idle,{...talking,meal:{food:4,candidates:1,paused:0}},menu)!;
  expect(meal).toContain('饥饿4/20');
  expect(meal).not.toContain('主动搭话');
  const state={at:now,gates:[{tool:'memory:write',busy:true as const,repeated:true as const}]};
  expect(stableActionStateText(idle,state,{now})).toContain('暂停写笔记');
  expect(stableActionStateText(idle,undefined,{now,activePlan:{stepCount:3}})).toContain('动作计数3');
});

it('keeps repeat-read yielding and never blocks a new observation or a page continuation',()=>{
  const menu=new ObservationDisclosure();
  const anchor={mode:'summary',query_anchor:[1,2,3],changed:false,status:'unchanged'};
  const run=(sample:unknown,ts:number)=>menu.recordForTurn(menu.epoch,'scope',{},sample,undefined,ts);
  expect(run(anchor,now)).toBe('normal');
  expect(run(anchor,now+100)).toBe('yield');
  expect(stableActionStateText(idle,undefined,{now:now+200,observationPaused:!menu.available(now+200)})).toContain('勿重复查');
  expect(run(anchor,now+300)).toBe('yield');
  expect(run({...anchor,changed:true,status:'complete'},now+400)).toBe('normal');
  expect(menu.available(now+400)).toBe(true);
  expect(run({...anchor,next_safe_read:{cursor:'more'}},now+500)).toBe('normal');
  menu.reset();
  expect(menu.available(now+600)).toBe(true);
});
