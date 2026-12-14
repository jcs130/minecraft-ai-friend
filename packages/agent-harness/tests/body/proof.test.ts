import { expect, it } from 'vitest';
import { fakeMcbotServer } from './drivers.ts';
import { McbotNumenPort } from '../../src/body/mcbot-port.ts';
import { stateOf } from '../../src/body/numen.ts';

it('requires original, explicit and non-failed completion from hosted bodies', () => {
  for (const meta of [{}, { state: 'completed' }, { requestId: 'req' }, { requestId: 'other', state: 'completed' }]) {
    expect(stateOf({ text: 'ok', meta }, 'req')).toBe('unknown');
  }
  const meta = { requestId: 'req', state: 'completed' };
  expect(stateOf({ text: 'ok', failed: true, meta }, 'req')).toBe('unknown');
  expect(stateOf({ text: 'ok', meta }, 'req')).toBe('completed');
});

it('does not settle a mcbot job on a reused job id with a different sequence or tool', async () => {
  const server = fakeMcbotServer();
  const port = new McbotNumenPort({ connection: server.conn, name: 'Asuna', serverId: 'fixture', timeoutMs: 2000 });
  await port.connect();
  try {
    const request = { id: 'walk', tool: 'move_to', args: { x: 1, y: 70, z: 1 } };
    await port.call(request);
    const seq = Number(server.sent.find(m => m.kind === 'tool_call' && m.tool === 'move_to')!.seq);
    const done = { kind: 'job_event', job_id: 'job-1', seq, tool: 'move_to', phase: 'done' };
    for (const mismatch of [{ seq: seq + 1 }, { tool: 'other' }, { job_id: 'another' }]) {
      server.reply({ ...done, ...mismatch });
      await Promise.resolve();
      expect(await port.result('walk')).toMatchObject({ meta: { state: 'partial' } });
    }
    server.finishJobs();
    await Promise.resolve();
    expect(await port.result('walk')).toMatchObject({ meta: { state: 'completed', requestId: 'walk' } });
  } finally { await port.disconnect(); }
});
