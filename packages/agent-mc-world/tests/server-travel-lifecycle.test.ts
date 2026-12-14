import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import type { TaskReport } from '../core/executor.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { parseSteps, readSkillHelp, SKILL_STEP_SCHEMA } from '../core/skills.ts';
import { methodHarness } from './method-harness.ts';
import { ChestBook } from '../core/chests.ts';
import { compactWorkExecutionEvidence } from '../src/contracts/continuation-evidence.ts';
import { renderLastTaskReadout } from '../core/readouts.ts';

const rigs: ReturnType<typeof methodHarness>[] = [];
beforeEach(() => vi.useFakeTimers());
afterEach(() => { for (const r of rigs.splice(0)) r.close(); vi.useRealTimers(); });
function rig() {
  const r = methodHarness('1.21.1'); rigs.push(r);
  const reports: TaskReport[] = [];
  (r.exec as any).opts.report = (report: TaskReport) => reports.push(report);
  return { ...r, reports };
}
const travel = { skill: 'server_travel' as const, command: '/home', at: [10, 64, 10] as [number, number, number], within: 3 };
const idleBody = { skill: 'control' as const, keys: ['sneak' as const], durationMs: 2000, mode: 'ground' as const };

describe('server travel task lifecycle', () => {
  it('forgets an idle lobby fall before the first destination action, even for two overworlds', async () => {
    const r = rig();
    const fall = r.exec.stopCurrent('lobby fall');
    expect(r.exec.status().hold).toBe('lobby fall');
    r.exec.cancelForDimensionChange('overworld', 'overworld', { from: 'test:lobby', to: 'test:town' });
    expect(r.exec.status().hold).toBeNull();
    const next = r.exec.submitDetailed([idleBody], 'append');
    await vi.advanceTimersByTimeAsync(3000);
    expect(r.reports.filter(row => row.taskId === next.taskId).map(row => row.kind)).toEqual(['done']);
    const newFall = r.exec.stopCurrent('new fall');
    expect(r.exec.resumeQueue(fall)).toBe(false);
    expect(r.exec.status().hold).toBe('new fall');
    expect(r.exec.resumeQueue(newFall)).toBe(true);
  });
  it('discards the old reflex leases without starting old work or releasing the external body owner', async () => {
    const r = rig();
    const external = r.exec.pauseForExternal('operator');
    const env = r.exec.pauseForEnvironment('old hazard');
    const fall = r.exec.stopCurrent('old fall');
    const old = r.exec.submitDetailed([travel], 'append');
    r.exec.cancelForDimensionChange('overworld', 'the_nether');
    expect(r.exec.status().hold).toBe('operator');
    expect(r.exec.resumeAfterEnvironment(env).released).toBe(false);
    expect(r.exec.resumeQueue(fall)).toBe(false);
    expect(r.exec.resumeAfterExternal(external).released).toBe(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(r.reports.filter(row => row.taskId === old.taskId).map(row => row.kind)).toEqual(['cancelled']);
    expect(r.said).toEqual([]);
  });
  it('records a container opened after same-type world travel in the destination world of the same task', async () => {
    const r = rig(), book = new ChestBook(null); let realm = 'world-A';
    (r.exec as any).opts.getChests = () => book.forRealm(realm);
    r.set(11, 64, 10, 'chest');
    const window: any = { id: 1, type: 'minecraft:generic_9x3', title: 'Chest', inventoryStart: 27,
      slots: Array.from({ length: 63 }, (_, index) => index === 0 ? { name: 'arrow', count: 16, type: 1, slot: 0 } : null) };
    Object.assign(r.bot, { activateBlock: async () => { r.bot.currentWindow = window; r.bot.emit('windowOpen', window); },
      closeWindow: () => { r.bot.currentWindow = null; r.bot.emit('windowClose', window); } });
    r.bot.chat = vi.fn(text => {
      r.said.push(text);
      if (text !== '/home') return;
      realm = 'world-B';
      r.exec.cancelForDimensionChange('overworld', 'overworld', { from: 'minecraft:overworld', to: 'minecraft:aincrad' });
      r.bot.entity.position = new Vec3(10.5, 64, 10.5);
    });
    const task = r.exec.submitDetailed([travel, { skill: 'use', at: [11, 64, 10] }], 'append');
    await vi.advanceTimersByTimeAsync(4000);
    expect(r.reports.find(report => report.taskId === task.taskId)?.kind, JSON.stringify(r.reports)).toBe('done');
    expect(book.forRealm('world-B').get('overworld', { x: 11, y: 64, z: 10 })?.items).toEqual([{ name: 'arrow', count: 16 }]);
    expect(book.forRealm('world-A').get('overworld', { x: 11, y: 64, z: 10 })).toBeUndefined();
  });
  it('cancels old coordinate work on a different native world even with the same dimension type', async () => {
    const r = rig();
    const active = r.exec.submitDetailed([idleBody], 'append');
    const queued = r.exec.submitDetailed([travel], 'append');
    await vi.advanceTimersByTimeAsync(20);
    r.exec.cancelForDimensionChange('overworld', 'overworld', { from: 'minecraft:overworld', to: 'minecraft:aincrad' });
    await vi.advanceTimersByTimeAsync(500);
    expect(r.reports.filter(report => [active.taskId, queued.taskId].includes(report.taskId)).map(report => report.kind))
      .toEqual(['cancelled', 'cancelled']);
    expect(r.reports.every(report => !report.text.includes('进入了主世界'))).toBe(true);
    expect(r.said).toEqual([]);
  });
  it.each([
    ['relative current cell', ['~', '~', '~']],
    ['absolute current cell', [0, 64, 0]],
  ])('reports an unsent command when arrival already holds: %s', async (_name, at) => {
    const r = rig();
    const parsed = parseSteps([{ skill: 'server_travel', command: '/example join', at, within: 5 }]);
    if (!('steps' in parsed)) throw new Error(JSON.stringify(parsed));
    const task = r.exec.submitDetailed(parsed.steps, 'append');
    await vi.advanceTimersByTimeAsync(100);
    expect(r.said).toEqual([]);
    const report = r.reports.find(report => report.taskId === task.taskId)!;
    expect(report.kind).toBe('done');
    expect(report.steps?.[0]).toMatchObject({skill:'server_travel',what:expect.any(String)});
    expect(report.text).toContain('命令未发送');
    expect(report.text).toContain('chat');
    const compact = compactWorkExecutionEvidence(report)!;
    expect(compact.steps).toMatchObject([{outcome:'ok',why:null,detail:{text:expect.stringContaining('命令未发送'),truncated:false}}]);
    expect(JSON.stringify(compact)).toContain('chat.text');
    expect(compact.goalCompleted).toBe(false);
    expect(renderLastTaskReadout({...report,at:'now'})).toContain('命令未发送');
  });

  it('preserves both unsent commands in a batch and does not replay either while reading evidence', async () => {
    const r = rig();
    const task=r.exec.submitDetailed(['/example stash putslot 33 14','/example dungeon list'].map(command=>({
      skill:'server_travel' as const,command,at:[0,64,0] as [number,number,number],within:16})), 'append');
    await vi.advanceTimersByTimeAsync(100);
    const report=r.reports.find(report=>report.taskId===task.taskId)!;
    const twice=compactWorkExecutionEvidence(compactWorkExecutionEvidence(report))!;
    expect((twice.steps as any[]).map(s=>s.detail.text)).toEqual([expect.stringContaining('命令未发送'),expect.stringContaining('命令未发送')]);
    expect(renderLastTaskReadout({...report,at:'now'})).toContain('chat.text');
    expect(r.said).toEqual([]);
  });

  it('exposes command dispatch versus arrival in default schema and on-demand help', () => {
    for (const text of [SKILL_STEP_SCHEMA.description, (readSkillHelp({ skill: 'server_travel' }) as { text: string }).text]) {
      expect(text).toContain('命令未发送');
      expect(text).toContain('chat');
    }
  });

  it.each([undefined, 'minecraft:the_nether'])('owns only its dispatched transition (%s) and continues its following steps', async dimension => {
    const r = rig();
    r.bot.chat = vi.fn(text => {
      r.said.push(text);
      if (text !== '/home') return;
      r.bot.game.dimension = 'the_nether';
      expect(r.exec.cancelForDimensionChange('overworld', 'the_nether')).toContain('正在核验落点');
      // A dimension event alone cannot finish the task before position arrives.
      expect(r.reports.some(report => report.kind === 'done')).toBe(false);
      setTimeout(() => { r.bot.entity.position = new Vec3(10.5, 64, 10.5); }, 100);
    });
    const first = r.exec.submitDetailed([{ ...travel, ...(dimension ? { dimension } : {}) },
      { skill: 'chat', text: 'arrival step' }], 'append');
    const oldWorld = r.exec.submitDetailed([idleBody], 'append');
    await vi.advanceTimersByTimeAsync(500);
    expect(r.reports.filter(report => report.taskId === first.taskId).map(report => report.kind), JSON.stringify(r.reports)).toEqual(['done']);
    expect(r.reports.filter(report => report.taskId === oldWorld.taskId).map(report => report.kind)).toEqual(['cancelled']);
    expect(r.said).toEqual(['/home', 'arrival step']);
    expect(r.exec.status().running).toBeNull();
  });

  it('does not count equal coordinates in a different dimension as an arrival', async () => {
    const r = rig(); r.bot.entity.position = new Vec3(10.5, 64, 10.5);
    r.bot.chat = vi.fn(() => {});
    const task = r.exec.submitDetailed([{ ...travel, dimension: 'the_nether' }], 'append');
    await vi.advanceTimersByTimeAsync(6100);
    expect(r.bot.chat).toHaveBeenCalledWith('/home');
    expect(r.reports.filter(report => report.taskId === task.taskId).map(report => report.kind)).toEqual(['blocked']);
    expect(r.reports[0].text).toContain('6 秒内没有抵达');
  });

  it.each(['minecraft:world_new', 'minecraft:other'])('verifies custom world identity at matching coordinates (%s)', async key => {
    const r = rig();
    const dispose = installWorldIdentity(r.bot as unknown as Bot);
    try {
      r.bot._client.emit('login', { worldState: { name: 'minecraft:overworld' } });
      r.bot.entity.position = new Vec3(10.5, 64, 10.5);
      r.bot.chat = vi.fn(text => {
        r.said.push(text);
        if (text !== '/home') return;
        r.bot._client.emit('respawn', { worldState: { name: key } });
        r.exec.cancelForDimensionChange('overworld', 'overworld', { from: 'minecraft:overworld', to: key });
      });
      const task = r.exec.submitDetailed([{ ...travel, dimension: 'minecraft:world_new' },
        { skill: 'chat', text: 'arrived' }], 'append');
      await vi.advanceTimersByTimeAsync(500);
      const report = r.reports.find(row => row.taskId === task.taskId);
      if (key === 'minecraft:world_new') {
        expect(report?.kind).toBe('done');
        expect(report?.text).toContain('来到minecraft:world_new');
        expect(r.said).toEqual(['/home', 'arrived']);
      } else {
        expect(report?.kind).toBe('cancelled');
        expect(r.said).toEqual(['/home']);
      }
      expect(r.bot.game.dimension).toBe('overworld');
    } finally { dispose(); }
  });

  it('never continues destination steps after a travel timeout and releases its transition scope', async () => {
    const r = rig(); r.bot.chat = vi.fn(text => r.said.push(text));
    const task = r.exec.submitDetailed([travel, { skill: 'chat', text: 'must not execute' }], 'append');
    await vi.advanceTimersByTimeAsync(6100);
    expect(r.said).toEqual(['/home']);
    const report = r.reports.find(report => report.taskId === task.taskId)!;
    expect(report.kind).toBe('blocked'); expect(report.steps?.[1].outcome).toBe('skip');
    const next = r.exec.submitDetailed([idleBody], 'append');
    await vi.advanceTimersByTimeAsync(100);
    r.exec.cancelForDimensionChange('overworld', 'the_nether');
    await vi.advanceTimersByTimeAsync(500);
    expect(r.reports.find(report => report.taskId === next.taskId)?.kind).toBe('cancelled');
  });

  it('reports the observed arrival outside a specified radius without retrying or running the next step', async () => {
    const r = rig();
    r.bot.chat = vi.fn(text => {
      r.said.push(text);
      if (text === '/home') r.bot.entity.position = new Vec3(20.5, 64, 10.5);
    });
    const task = r.exec.submitDetailed([travel, { skill: 'chat', text: 'must not execute' }], 'append');
    await vi.advanceTimersByTimeAsync(6100);
    const report = r.reports.find(result => result.taskId === task.taskId)!;
    expect(report.kind).toBe('blocked');
    expect(report.text).toContain('观察到位置变化');
    expect(report.text).toContain('距指定落点 10.5 格');
    expect(report.steps?.[1].outcome).toBe('skip');
    expect(r.said).toEqual(['/home']);
  });

  it('still cancels a transition to a dimension that the travel did not request', async () => {
    const r = rig();
    r.bot.chat = vi.fn(() => {
      r.bot.game.dimension = 'the_end';
      r.exec.cancelForDimensionChange('overworld', 'the_end');
      r.bot.entity.position = new Vec3(10.5, 64, 10.5);
    });
    const task = r.exec.submitDetailed([{ ...travel, dimension: 'the_nether' }], 'append');
    await vi.advanceTimersByTimeAsync(500);
    expect(r.reports.filter(report => report.taskId === task.taskId).map(report => report.kind)).toEqual(['cancelled']);
  });

  it('does not exempt a queued travel step or an unrelated active task', async () => {
    const r = rig();
    const active = r.exec.submitDetailed([idleBody], 'append');
    const queued = r.exec.submitDetailed([travel], 'append');
    await vi.advanceTimersByTimeAsync(20);
    r.exec.cancelForDimensionChange('overworld', 'the_nether');
    await vi.advanceTimersByTimeAsync(500);
    expect(r.reports.filter(report => [active.taskId, queued.taskId].includes(report.taskId)).map(report => report.kind)).toEqual(['cancelled', 'cancelled']);
    expect(r.said).toEqual([]);
  });

  it('revokes the transition scope before the following step', async () => {
    const r = rig();
    r.bot.chat = vi.fn(() => {
      r.bot.game.dimension = 'the_nether';
      r.exec.cancelForDimensionChange('overworld', 'the_nether');
      r.bot.entity.position = new Vec3(10.5, 64, 10.5);
    });
    const task = r.exec.submitDetailed([travel, idleBody], 'append');
    await vi.advanceTimersByTimeAsync(100);
    expect(r.exec.status().running?.stepIndex).toBe(1);
    r.exec.cancelForDimensionChange('the_nether', 'overworld');
    await vi.advanceTimersByTimeAsync(500);
    expect(r.reports.filter(report => report.taskId === task.taskId).map(report => report.kind)).toEqual(['cancelled']);
  });

  it('publishes the optional destination through the same parser and help contract', () => {
    expect(parseSteps([{ ...travel, dimension: 'the_nether' }])).toMatchObject({ steps: [{ ...travel, dimension: 'the_nether' }] });
    expect(readSkillHelp({ skill: 'server_travel' })).toHaveProperty('text', expect.stringContaining('落点维度'));
  });
});
