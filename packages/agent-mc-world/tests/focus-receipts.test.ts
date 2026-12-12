import { afterEach, expect, it, vi } from 'vitest';
import { JourneyObserver, type JourneyCue, type JourneySample } from '../core/journey.ts';
import { isGoalBoardStale } from '../core/goal-board.ts';
import { methodHarness } from './method-harness.ts';

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

it('separates rolling churn, ordinary stale goals and an empty board', () => {
  const minute = 60_000;
  expect(isGoalBoardStale(25 * minute, 50, Infinity, 19)).toBe(false);
  expect(isGoalBoardStale(25 * minute, 50, Infinity, 20, false)).toBe(true);
  expect(isGoalBoardStale(46 * minute, 3, Infinity, 0, false)).toBe(false);
  expect(isGoalBoardStale(46 * minute, 3, Infinity, 0)).toBe(true);
});

it('piggybacks on an empty board only for recent distinct action receipts, resetting on writes and transitions', () => {
  vi.useFakeTimers();
  const h = methodHarness();
  try {
    const w = h.world as any;
    const emit = vi.spyOn(w, 'emit');
    const start = Date.now(), minute = 60_000;
    const report = (taskId: number, skill = 'goto', outcome = 'ok') => w.onTaskReport({
      taskId, kind:outcome === 'partial' ? 'partial' : 'done', text:'fixture', steps:[{step:1,skill,outcome,why:null}],
    });
    w.staleGoalTick(start);
    report(1);
    vi.setSystemTime(start + 16 * minute);
    for (let i = 2; i <= 20; i++) report(i);
    report(20); report(21,'observe'); report(22,'goto','noop');
    w.staleGoalTick(Date.now());
    expect(w.lastStaleNoticeAt).toBe(0);
    report(23,'goto','partial');
    w.staleGoalTick(Date.now());
    expect(emit).toHaveBeenCalledWith('minecraft.event',expect.stringMatching(/目标表已空.*21 条行动回执.*部分完成/),
      false,{trigger:'piggyback'});
    w.staleGoalTick(Date.now());
    expect(w.noticeTimes).toHaveLength(1);
    w.markGoalWrite();
    expect(w.recentGoalActions).toHaveLength(0);
    report(24);
    w.voluntaryTravelCutTimes.push(Date.now());
    w.lastDimension = 'minecraft:the_nether';
    w.observeNativeWorldChange(h.bot);
    expect(w.recentGoalActions).toHaveLength(0);
    expect(w.voluntaryTravelCutTimes).toHaveLength(0);
    expect(w.noticeTimes).toHaveLength(1);
  } finally { h.close(); }
});

it('counts actual preemption once, excludes queued escape requests, and expires the rolling cut window', async () => {
  vi.useFakeTimers();
  const h = methodHarness('1.21.11');
  try {
    const w = h.world as any;
    const mc = h.world.tools().find(t => t.name === 'mc_do')!;
    const send = (x:number) => mc.handler({queue:'now',steps:[{skill:'goto',at:[x,64,0]}]},
      {role:'test',log:h.host.log,round:1}) as Promise<{text:string;failed?:boolean}>;
    await send(100);
    const escaping = vi.spyOn(h.exec,'escaping','get').mockReturnValue(true);
    const queued = await send(120);
    expect(queued.text).toContain('不抢它');
    expect(w.voluntaryTravelCutTimes).toHaveLength(0);
    escaping.mockRestore();
    await send(140);
    expect(w.voluntaryTravelCutTimes).toHaveLength(1);
    vi.setSystemTime(Date.now() + 180_001);
    await send(160);
    expect(w.voluntaryTravelCutTimes).toHaveLength(1);
    expect((await send(180)).text).toContain('累计主动打断进行中任务 2 次');
  } finally { h.close(); }
});

it('prunes only verified deep submerged cues from cached facts even during cooldown', () => {
  const observer = new JourneyObserver();
  const deep: JourneyCue = {kind:'landmark',key:'a',label:'chest',position:[1,54,0],source:'visible-block',observedAtMs:1000,submerged:true};
  const dry: JourneyCue = {...deep,key:'b',kind:'sign',label:'oak_sign',submerged:false};
  const npc: JourneyCue = {...deep,key:'c',kind:'npc',label:'villager',source:'visible-entity'};
  const sample: JourneySample = {scope:'a',generation:'1',dimension:'overworld',atMs:1000,position:[0,63,0],
    intent:{taskId:1,stepIndex:0,destination:[120,0],dimension:'overworld'},safeToConsider:true,cues:[deep,dry,npc]};
  expect(observer.observe(sample)?.observations).toHaveLength(3);
  const wet = {...sample,atMs:1050,surfaceWater:true};
  expect(observer.observe(wet)).toBeNull();
  expect(observer.reading('a','1',1050)?.observations).toEqual([dry,npc]);
  expect(new JourneyObserver().observe(wet)?.observations).toEqual([dry,npc]);
  const only = new JourneyObserver();
  only.observe({...sample,cues:[deep]});
  only.observe({...wet,cues:[]});
  expect(only.reading('a','1',1050)).toBeNull();
});
