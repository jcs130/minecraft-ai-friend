import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bodyAdapterPort, createHarnessTools, HarnessRuntime, MineflayerBodyAdapter,
  type BodyOutcome, type MineflayerClientLike } from '../../src/index.ts';
import { doStep, terminal, tick, until } from '../helpers.ts';

const request = { goal: 'fish', constraints: { steps: [doStep('fish')] } };
const accepted = { text: 'accepted', execution: { kind: 'task', id: 'exec-1', phase: 'accepted', terminal: false } };
const client = (call: MineflayerClientLike['call']): MineflayerClientLike => ({
  call, connect: async () => {}, disconnect: async () => {},
  status: () => ({ phase: 'started', connection: { phase: 'online', ready: true }, facts: null }),
});
const adapter = (c: MineflayerClientLike, serverId = 'test') => new MineflayerBodyAdapter({ username: 'Komi', serverId }).attach(c);
const harness = (dataDir?: string) => new HarnessRuntime({ self: 'Komi', dataDir, executor: { stepTimeoutMs: 120, stopTimeoutMs: 40 } });

describe('single-body receipt safety', () => {
  it('uses separate receipt namespaces for task, method and observation with the same numeric ID', async () => {
    const kinds = ['task', 'method', 'observation'];
    const queries: string[] = [];
    const c = client(async () => ({ text: 'started', execution: { ...accepted.execution, kind: kinds.shift()!, id: '1' } }));
    c.task = (kind, id) => { queries.push(`${kind}:${id}`); return null; };
    const body = adapter(c);
    const port = bodyAdapterPort(body);
    const signal = new AbortController().signal;
    for (const kind of ['task', 'method', 'observation']) {
      const receipt = await port.call('mc_do', {}, signal, 'request-' + kind);
      expect(receipt.execution).toMatchObject({ kind, id: '1', terminal: false });
      await port.result!('request-' + kind, signal);
    }
    expect(queries).toEqual(['task:1', 'method:1', 'observation:1']);
    const finish = (kind: string) => body.observer({ ...terminal('1'), execution: { ...terminal('1').execution, kind } }, null);
    finish('method');
    expect((await body.result('request-method')).status).toBe('completed');
    expect((await body.result('request-task')).status).toBe('accepted');
    expect((await body.result('request-observation')).status).toBe('accepted');
    finish('observation');
    expect((await body.result('request-task')).status).toBe('accepted');
    finish('task');
    expect((await body.result('request-task')).status).toBe('completed');
  });

  it('a completed method cannot advance an intent still moving under the same task number', async () => {
    const h = harness();
    h.bindBody({ call: async () => accepted });
    const { intentId } = await h.submitIntent(request);
    await until(() => h.getIntent(intentId)?.pending?.phase === 'accepted');
    const event = terminal('exec-1');
    h.observer({ ...event, execution: { ...event.execution, kind: 'method' } }, null);
    h.observer({ ...event, execution: { ...event.execution, kind: 'observation' } }, null);
    await tick();
    expect(h.getIntent(intentId)).toMatchObject({ state: 'active', stepIndex: 0 });
    h.observer(event, null);
    await until(() => h.getIntent(intentId)?.state === 'done');
    await h.close();
  });

  it('keeps original request ID, execution ID and uncertainty distinct on actions and stop', async () => {
    const c = client(async () => ({ text: 'lost response', failed: true, execution: { ...accepted.execution, phase: 'unknown', terminal: true } }));
    const port = bodyAdapterPort(adapter(c));
    const signal = new AbortController().signal;
    const out = await port.call('mc_do', {}, signal, 'original-1');
    expect(out).toMatchObject({ requestId: 'original-1', executionId: 'exec-1', uncertain: true, status: 'unknown', retryAllowed: false });
    expect(out.failed).not.toBe(true);
    expect(await port.call('mc_stop', {}, signal)).toMatchObject({ status: 'unknown', executionId: 'exec-1', uncertain: true });
    c.call = async () => accepted;
    expect(await port.call('mc_stop', {}, signal)).toMatchObject({ status: 'accepted', execution: { terminal: false } });
  });

  it('holds the lane through an asynchronous stop and shares a single stop across concurrent controls', async () => {
    const h = harness();
    const calls: string[] = [];
    let confirm!: (out: BodyOutcome) => void;
    h.bindBody({ call: async tool => {
      calls.push(tool);
      if (tool === 'mc_stop') return new Promise(resolve => { confirm = resolve; });
      return calls.length === 1 ? accepted : { text: 'ok' };
    } });
    const { intentId } = await h.submitIntent(request);
    await until(() => h.getIntent(intentId)?.pending?.phase === 'accepted');
    const first = h.cancel(intentId), second = h.cancel(intentId);
    const queued = await h.submitIntent({ ...request, priority: 'urgent' });
    await until(() => calls.length === 2);
    expect(h.getIntent(intentId)?.state).toBe('active');
    expect(h.getIntent(queued.intentId)?.state).toBe('queued');
    expect(() => h.bindBody(null)).toThrow(/switching bodies/);
    expect(calls).toEqual(['mc_do', 'mc_stop']);
    confirm({ text: 'stopped' });
    expect((await Promise.all([first, second])).map(i => i.state)).toEqual(['cancelled', 'cancelled']);
    await until(() => h.getIntent(queued.intentId)?.state === 'done');
    expect(calls).toEqual(['mc_do', 'mc_stop', 'mc_do']);
    await h.close();
  });

  it.each(['failed', 'unsupported', 'unknown', 'accepted', 'timeout', 'throws'] as const)(
    'a %s stop never acknowledges cancellation or releases the body', async status => {
      const h = harness();
      const calls: string[] = [];
      h.bindBody({ call: async tool => {
        calls.push(tool);
        if (tool !== 'mc_stop') return accepted;
        if (status === 'throws') throw new Error('connection lost');
        if (status === 'timeout') return new Promise(() => {});
        return { text: status, status, requestId: 'stop-req', executionId: 'stop-task' };
      } });
      const { intentId } = await h.submitIntent(request);
      await until(() => h.getIntent(intentId)?.pending?.phase === 'accepted');
      const control = createHarnessTools(h).find(tool => tool.name === 'harness_control')!;
      const cancelled = await control.handler({ action: 'cancel', intent_id: intentId });
      expect(cancelled.failed).toBe(true);
      expect(JSON.parse(cancelled.text)).toMatchObject({ ok: false, intent: { state: 'paused',
        pending: { phase: 'unknown', executionId: 'exec-1', retryAllowed: false } } });
      if (!['throws', 'timeout'].includes(status)) expect(h.getIntent(intentId)?.pending).toMatchObject({
        stopRequestId: 'stop-req', stopExecutionId: 'stop-task',
      });
      expect(h.pullEvents({ minSeverity: 3 }).events.at(-1)?.data?.needsHost).toBe(true);
      await h.submitIntent({ ...request, priority: 'urgent' });
      await expect(h.resume()).rejects.toThrow(/Unresolved/);
      await expect(h.cancel(intentId)).rejects.toThrow(/Unresolved/);
      await expect(h.resume(intentId)).rejects.toThrow(/unresolved/);
      await tick();
      expect(calls).toEqual(['mc_do', 'mc_stop']);
      await h.close();
    });

  it('a timed-out stop cannot interrupt the next intent after the original task finishes', async () => {
    const h = harness();
    let finish!: (out: BodyOutcome) => void;
    const calls: string[] = [];
    h.bindBody({ call: async tool => {
      calls.push(tool);
      if (tool === 'mc_stop') return new Promise(resolve => { finish = resolve; });
      return calls.length === 1 ? accepted : { text: 'second action' };
    } });
    const { intentId } = await h.submitIntent(request);
    await until(() => h.getIntent(intentId)?.pending?.phase === 'accepted');
    expect((await h.cancel(intentId)).state).toBe('paused');
    h.observer(terminal('exec-1'), null);
    const next = await h.submitIntent(request);
    await expect(h.resume(intentId)).rejects.toThrow(/Stop unresolved/);
    expect(calls).toEqual(['mc_do', 'mc_stop']);
    finish({ text: 'stopped' });
    await tick();
    expect((await h.resume(intentId))?.state).toBe('done');
    await until(() => h.getIntent(next.intentId)?.state === 'done');
    await h.close();
  });

  it('does not treat an ack as cancellation when dispatch itself is still pending', async () => {
    const h = harness();
    let finish!: (out: BodyOutcome) => void;
    h.bindBody({ call: async tool => tool === 'mc_stop' ? { text: 'stopped' } : new Promise(resolve => { finish = resolve; }) });
    const { intentId } = await h.submitIntent(request);
    await until(() => typeof finish === 'function');
    expect(await h.cancel(intentId)).toMatchObject({ state: 'paused', pending: { phase: 'unknown' } });
    finish({ text: 'late success' });
    await tick();
    expect(h.getIntent(intentId)?.state).toBe('paused');
    await h.close();
  });

  it('checks late terminal evidence only on explicit resume, without repeating the step', async () => {
    const h = harness();
    let calls = 0;
    h.bindBody({ call: async () => { calls++; return accepted; } });
    const { intentId } = await h.submitIntent(request);
    await until(() => h.getIntent(intentId)?.state === 'paused');
    expect(h.getIntent(intentId)).toMatchObject({ reason: expect.stringMatching(/timed out/), pending: { executionId: 'exec-1' } });
    h.observer(terminal('other'), null);
    await expect(h.resume(intentId)).rejects.toThrow(/unresolved/);
    h.observer(terminal('exec-1'), null);
    await tick();
    expect(h.getIntent(intentId)?.state).toBe('paused');
    expect(await h.resume(intentId)).toMatchObject({ state: 'done', goalCompleted: false, stepIndex: 1, pending: null });
    expect(h.pullEvents().events.at(-1)?.data).toMatchObject({ state: 'done', goalCompleted: false });
    expect(calls).toBe(1);
    await h.close();
  });

  it('holds on an unknown event without training a task failure or dispatching another step', async () => {
    const h = harness();
    let calls = 0;
    h.bindBody({ call: async () => { calls++; return accepted; } });
    const { intentId } = await h.submitIntent({ goal: 'two steps', constraints: { steps: [doStep('fish'), doStep('chat')] } });
    await until(() => h.getIntent(intentId)?.pending?.phase === 'accepted');
    h.observer(terminal('exec-1', 'unknown'), null);
    await until(() => h.getIntent(intentId)?.state === 'paused');
    expect(h.pullEvents().events.map(e => e.kind)).not.toContain('task_failed');
    await expect(h.updateIntent(intentId, { goal: 'different goal' })).rejects.toThrow(/Unresolved/);
    h.observer(terminal('exec-1'), null);
    expect(await h.resume(intentId)).toMatchObject({ state: 'paused', stepIndex: 1, pending: null });
    expect(calls).toBe(1);
    await h.close();
  });

  it('persists the original ID before a hung dispatch, queries the same server after restart and never replays', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-reconcile-'));
    const h = harness(dir);
    let restored: HarnessRuntime | undefined;
    try {
      const sends: Array<string | undefined> = [], queries: string[] = [];
      const c = client(async (_tool, _args, options) => {
        sends.push(options?.requestId);
        return new Promise(() => {});
      });
      h.attachBody(adapter(c));
      const { intentId } = await h.submitIntent(request);
      await until(() => sends.length === 1);
      restored = harness(dir);
      expect(restored.getIntent(intentId)).toMatchObject({ state: 'paused', pending: { phase: 'unknown', requestId: sends[0] } });
      await until(() => h.getIntent(intentId)?.state === 'paused');
      expect(h.getIntent(intentId)?.pending?.requestId).toBe(sends[0]);
      const second = client(async () => { throw new Error('unexpected replay'); });
      second.request = id => {
        queries.push(id);
        return { request_id: id, status: 'returned', outcome: accepted };
      };
      second.task = (_, id) => id === 'exec-1' ? { phase: 'completed', terminal: true } : null;
      restored.attachBody(adapter(second, 'wrong-realm'));
      await expect(restored.resume(intentId)).rejects.toThrow(/Original body/);
      restored.attachBody(adapter(second));
      expect(await restored.resume(intentId)).toMatchObject({ state: 'done', goalCompleted: false, attempts: 1 });
      expect(queries).toEqual(sends);
      expect(sends).toHaveLength(1);
    } finally {
      await h.close(); await restored?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
