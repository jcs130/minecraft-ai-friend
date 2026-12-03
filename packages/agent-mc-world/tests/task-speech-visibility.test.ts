import { afterEach, describe, expect, it } from 'vitest';
import { methodHarness } from './method-harness.ts';

const rigs: ReturnType<typeof methodHarness>[] = [];

afterEach(() => {
  for (const r of rigs.splice(0)) r.close();
});

describe('minecraft.task speech visibility metadata', () => {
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
