import { afterEach, describe, expect, it } from 'vitest';
import { methodHarness } from './method-harness.ts';

const rigs: ReturnType<typeof methodHarness>[] = [];

afterEach(() => {
  for (const r of rigs.splice(0)) r.close();
});

describe('minecraft.task speech visibility metadata', () => {
  it('distinguishes temporary access work from completion of the structure',()=>{
    const r=methodHarness('1.21.1');
    rigs.push(r);
    const w=r.world as any;
    const site={version:'v1',anchor:[4,70,9],size:[8,7,8]};
    w.routeContext=()=>({site:()=>site,goals:[
      {slot:1,blueprint:'hut',status:'paused'},
      {slot:2,plan:{steps:[{state:'pending',do:'寻找工地 [4,70,9] 的入口'}]}}
    ]});
    w.billSurvey=()=>({counts:{matched:8,total:9,conflicts:0},
      units:[{access:'here',step:{item:'stone'},at:[5,70,9]}]});
    const temp={step:1,skill:'build',temporaryBuild:true,outcome:'ok'};
    w.onTaskReport({kind:'done',taskId:1,text:'access',steps:[temp]});
    const event=r.host.events.find(e=>e.type==='minecraft.task');
    expect(event?.meta).toMatchObject({taskSpeechVisibility:'silent',internalActionReceipt:true});
    expect(event?.text).toContain('临时搭路');
    expect(event?.text).toContain('8/9');
    expect(event?.text).toContain('[5,70,9]');
    expect(event?.text).not.toContain('mc_do');
    w.onTaskReport({kind:'done',taskId:2,text:'mixed',steps:[temp,{step:2,skill:'build',outcome:'ok'}]});
    expect(r.host.events.filter(e=>e.type==='minecraft.task').at(-1)?.meta?.taskSpeechVisibility).toBe('ambient');
  });

  it('marks cancelled tasks and pure sensor/housekeeping micro-actions as silent internal receipts', () => {
    const r = methodHarness('1.21.1');
    rigs.push(r);
    const world = r.world as any;

    world.onTaskReport({
      kind: 'cancelled',
      taskId: 18,
      text: '任务#18没做完:被mc_stop 撤单',
      steps: [{ step: 1, skill: 'find', outcome: 'cut' }],
    });
    const cancelledEvent = r.host.events.find((e: any) => e.type === 'minecraft.task');
    expect(cancelledEvent?.meta).toMatchObject({
      taskPhase: 'cancelled',
      taskSkills: ['find'],
      taskSpeechVisibility: 'silent',
      internalActionReceipt: true,
    });

    world.onTaskReport({
      kind: 'done',
      taskId: 19,
      text: '任务#19完成: 读取空间射线',
      steps: [
        { step: 1, skill: 'observe', outcome: 'ok' },
        { step: 2, skill: 'menu_close', outcome: 'ok' },
      ],
    });
    const microEvent = r.host.events.filter((e: any) => e.type === 'minecraft.task').at(-1);
    expect(microEvent?.meta).toMatchObject({
      taskPhase: 'completed',
      taskSkills: ['observe', 'menu_close'],
      taskSpeechVisibility: 'silent',
      internalActionReceipt: true,
    });

    world.onTaskReport({
      kind: 'done',
      taskId: 20,
      text: '任务#20完成: 已采集 4 个白桦原木',
      steps: [{ step: 1, skill: 'collect', outcome: 'ok' }],
    });
    const substantiveEvent = r.host.events.filter((e: any) => e.type === 'minecraft.task').at(-1);
    expect(substantiveEvent?.meta).toMatchObject({
      taskPhase: 'completed',
      taskSkills: ['collect'],
      taskSpeechVisibility: 'ambient',
    });
    expect(substantiveEvent?.meta?.internalActionReceipt).toBeUndefined();
  });

  it.each(['collect', undefined] as const)('keeps a completion ambient when an observe step is paired with %s', (skill) => {
    const r = methodHarness('1.21.1');
    rigs.push(r);
    const world = r.world as any;
    world.onTaskReport({
      kind: 'done',
      taskId: 21,
      text: 'Task finished',
      steps: [
        { step: 1, skill: 'observe', outcome: 'ok', why: null },
        { step: 2, skill, outcome: 'ok', why: null },
      ],
    });
    const completion = r.host.events.find((event: any) => event.type === 'minecraft.task');
    expect(completion?.meta).toMatchObject({ taskPhase: 'completed', taskSpeechVisibility: 'ambient' });
    expect(completion?.execution).toMatchObject({ phase: 'completed', terminal: true, goalCompleted: false });
  });
});
