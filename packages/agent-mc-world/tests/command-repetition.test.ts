import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CommandRepetitionGuard } from '../src/client/command-repetition.ts';
import { MinecraftAgentClient, MINECRAFT_CLIENT_DEFAULTS, nullLogger } from '../src/client/index.ts';
import { createMinecraftMcpServer } from '../src/mcp/server.ts';
import { playerCommandTool } from '../core/player-command.ts';

const directories: string[] = [];
const directory = () => { const d = mkdtempSync(join(tmpdir(), 'mc-command-guard-')); directories.push(d); return d; };
afterEach(() => { for (const d of directories.splice(0)) {
  if (!resolve(d).startsWith(resolve(tmpdir()) + sep)) throw Error('Unexpected fixture directory');
  rmSync(d, { recursive: true, force: true });
} });
const command = (text = '/opaque travel') => ({ steps: [{ skill: 'chat', text }] });
const direct = (text = '/opaque travel') => ({ action: 'run', command: text });

describe('opaque command repetition', () => {
  it('shares a command budget across direct and queued requests without retaining command text', () => {
    const guard = new CommandRepetitionGuard(2);
    const first = guard.admit('mc_command', direct('/opaque travel '), 'a', 12);
    expect(first).toMatchObject({ admitted: true, submissions: 1 });
    expect(guard.admit('mc_command', direct('/opaque travel '), 'a', 13)).toEqual(first);
    expect(guard.admit('mc_do', command(), 'b', 14)).toMatchObject({ admitted: true, submissions: 2 });
    expect(guard.admit('mc_command', direct(), 'c', 15)).toMatchObject({
      admitted: false, submissions: 2, firstRequestId: 'a', latestRequestId: 'b', after: 12,
    });
    expect(guard.admit('mc_command', direct('/opaque travel home'), 'd', 16)?.admitted).toBe(true);
    expect(JSON.stringify(guard.snapshot())).not.toContain('opaque');
    expect(new CommandRepetitionGuard(0).admit('mc_command', direct(), 'off', 0)).toBeNull();
  });
  it('ignores completions, windows, malformed direct calls and sensitive aliases', () => {
    const guard = new CommandRepetitionGuard(1);
    for (const args of [{}, { action: 'suggest', command: '/opaque travel' }, { action: 'window' },
      { action: 'run', command: null }, { ...direct(), extra: true }, ...['hello', '/', '/bad root\nmore',
        '/bad!', '/' + 'x'.repeat(256), '/authme:login secret', '/minecraft:TeLL A hello', '/pm A hi',
        '/essentials:reply hello'].map(direct)]) expect(guard.admit('mymc_command', args, 'skip', 0)).toBeNull();
    expect(guard.snapshot().current).toBeNull();
  });
  it('releases only the unsent reservation even when replies arrive out of order', () => {
    const guard = new CommandRepetitionGuard(2);
    const first = guard.admit('mc_command', direct(), 'busy', 7)!;
    guard.admit('mc_command', direct(), 'sent', 9);
    guard.releaseUnsent(first.commandHash, 'busy');
    expect(guard.admit('mc_command', direct(), 'retry', 12)).toMatchObject({
      admitted: true, firstRequestId: 'sent', latestRequestId: 'retry', submissions: 2, after: 9,
    });
    guard.releaseUnsent(first.commandHash, 'busy');
    expect(guard.admit('mc_command', direct(), 'again', 15)?.admitted).toBe(false);
  });
  it('keeps routed reads and pre-dispatch refusals outside the direct send budget', async () => {
    let busy = true;
    const sent: string[] = [];
    const bot = { _client: { state: 'login' }, chat: (line: string) => {
      sent.push(line);
      if (line === '/uncertain') throw Error('transport interrupted');
    } };
    const tool = playerCommandTool({
      currentBot: () => bot as never, rules: () => ({ commands: { mode: 'all', minIntervalMs: 0 } }),
      routeRead: line => line === '/info' ? Promise.resolve({ text: 'registered read' }) : null,
      busy: () => busy, policyInstalled: true,
    });
    const runtime = new MinecraftAgentClient({ cfg: { ...structuredClone(MINECRAFT_CLIENT_DEFAULTS),
      host: 'fixture.invalid', username: 'RouteQA' }, dataDir: directory(), log: nullLogger(), commandRepetitionLimit: 1 }, {
      id: 'fixture', start: async () => {}, stop: async () => {}, envPromptVars: () => ({}), tools: () => [tool],
    }, { profile: 'fixture', toolPrefix: 'mc' });
    try {
      await runtime.connect();
      expect((await runtime.call('mc_command', direct())).data).toMatchObject({ code: 'login_required', sent: false });
      bot._client.state = 'play';
      expect((await runtime.call('mc_command', direct())).data?.reason).toBe('body_busy');
      busy = false;
      expect((await runtime.call('mc_command', direct())).data?.status).toBe('client_submitted');
      for (let i = 0; i < 3; i++) {
        const read = await runtime.call('mc_command', direct('/info'));
        expect(read.meta?.serverCommandRead).toBe(true);
        expect(read.meta?.commandRepetition).toBeUndefined();
      }
      expect((await runtime.call('mc_command', direct())).data?.reason).toBe('command_repetition_requires_inspection');
      const uncertain = await runtime.call('mc_command', direct('/uncertain'));
      expect(uncertain.failed).toBe(true);
      expect(uncertain.data?.sent).toBeUndefined();
      expect((await runtime.call('mc_command', direct('/uncertain'))).data?.reason).toBe('command_repetition_requires_inspection');
      expect(sent).toEqual(['/opaque travel', '/uncertain']);
    } finally { await runtime.disconnect(); }
  });
  it.each(['mc', 'mymc'] as const)('guards concurrent %s_command requests before dispatch and preserves the original receipt', async prefix => {
    let sent = 0;
    const runtime = new MinecraftAgentClient({ cfg: { ...structuredClone(MINECRAFT_CLIENT_DEFAULTS),
      host: 'fixture.invalid', username: 'DirectQA' }, dataDir: directory(), log: nullLogger(), commandRepetitionLimit: 1 }, {
      id: 'fixture', start: async () => {}, stop: async () => {}, envPromptVars: () => ({}),
      tools: () => [{ name: `${prefix}_command`, tags: ['act'], description: 'inert direct command',
        parameters: { type: 'object' }, handler: async () => {
          sent++;
          return { text: 'submitted', data: { status: 'client_submitted', effect: 'unverified' } };
        } }],
    }, { profile: 'fixture', toolPrefix: prefix });
    const submit = (requestId: string) => runtime.call(`${prefix}_command`, direct(), { requestId });
    const server = createMinecraftMcpServer(runtime, 'fixture'), client = new Client({ name: 'direct-fixture', version: '1' });
    const [left, right] = InMemoryTransport.createLinkedPair();
    try {
      await runtime.connect();
      await server.connect(left);
      await client.connect(right);
      const [first, blocked] = await Promise.all([submit('original'), submit('other')]);
      expect(first.meta?.commandRepetition).toMatchObject({ admitted: true, submissions: 1 });
      expect(blocked.data).toMatchObject({ reason: 'command_repetition_requires_inspection', sent: false, retryable: false });
      expect(blocked.meta?.admission).toMatchObject({ accepted: false, dispatched: false });
      expect(await submit('original')).toEqual(first);
      const mcp = await client.callTool({ name: `${prefix}_command`, arguments: direct(),
        _meta: { 'agent-mc/v1': { requestId: 'new-transport' } } });
      expect(mcp.structuredContent).toMatchObject({ failed: true, data: {
        reason: 'command_repetition_requires_inspection', sent: false,
      } });
      expect(sent).toBe(1);
      runtime.noteCommandInspection();
      expect(await submit('other')).toEqual(blocked);
      expect((await submit('fresh')).failed).not.toBe(true);
      expect(sent).toBe(2);
    } finally { await client.close(); await server.close(); await runtime.disconnect(); }
  });
  it('retains original request decisions and requires inspection after three consecutive submissions', () => {
    const book = new CommandRepetitionGuard();
    for (let n = 1; n <= 3; n++) expect(book.admit('mymc_do', command(), 'r' + n, n)?.admitted).toBe(true);
    const denied = book.admit('mymc_do', command(), 'r4', 99)!;
    expect(denied).toMatchObject({ admitted: false, submissions: 3, firstRequestId: 'r1', latestRequestId: 'r3', after: 1, serverEffect: 'unverified' });
    expect(book.admit('mymc_do', command(), 'r1', 100)?.submissions).toBe(1);
    expect(() => book.admit('mymc_do', command('/different'), 'r1', 0)).toThrow(/reused/);
    expect(JSON.stringify(book.snapshot())).not.toContain('/opaque');
    book.inspected();expect(book.admit('mymc_do', command(), 'r5', 101)).toMatchObject({ admitted: true, submissions: 1, serverEffect: 'unverified' });
  });
  it('keeps new command choices available and excludes public conversation, private messages and authentication', () => {
    const book = new CommandRepetitionGuard(1);
    expect(book.admit('mc_do', command(), 'one', 1)?.admitted).toBe(true);
    expect(book.admit('mc_do', command('/different'), 'two', 2)?.admitted).toBe(true);
    for (const text of ['hello', '/login private-fixture', '/authme:login private-fixture', '/minecraft:tell Alice hello'])
      for (let n = 0; n < 5; n++) expect(book.admit('mc_do', command(text), text + n, 3)).toBeNull();
    expect(book.admit('mc_observe', {}, 'observe', 4)).toBeNull();
    expect(JSON.stringify(book.snapshot())).not.toContain('private-fixture');
    expect(new CommandRepetitionGuard(0).admit('mc_do', command(), 'off', 0)).toBeNull();
    for (const limit of [-1, 1.5, 101, Infinity]) expect(() => new CommandRepetitionGuard(limit)).toThrow();
  });
  it('does not interpret invalid or mixed action plans as opaque command submissions', () => {
    const book = new CommandRepetitionGuard();
    for (const args of [{}, { steps: [] }, { steps: [null] }, { steps: [{ skill: 'chat', text: 1 }] },
      { steps: [{ skill: 'chat', text: '/test' }, { skill: 'look' }] }]) expect(book.admit('mc_do', args, 'invalid', 0)).toBeNull();
  });
  it('bounds a long repeated-command trace without issuing reads, cancellations or alternative actions', () => {
    const book = new CommandRepetitionGuard();
    const receipts = Array.from({ length: 93 }, (_, n) => book.admit('mymc_do', command(), 'trace-' + n, n));
    expect(receipts.filter(r => r?.admitted)).toHaveLength(3);
    expect(receipts.filter(r => r?.admitted === false)).toHaveLength(90);
    expect(new Set(receipts.map(r => r?.commandHash)).size).toBe(1);
    expect(receipts.every(r => r?.serverEffect === 'unverified')).toBe(true);
  });
  it('does not forget an uninspected command just because another command was interleaved',()=>{
    const book=new CommandRepetitionGuard(2);
    expect(book.admit('mc_do',command('/opaque travel'),'t1',0)?.admitted).toBe(true);
    expect(book.admit('mc_do',command('/opaque info'),'i1',1)?.admitted).toBe(true);
    expect(book.admit('mc_do',command('/opaque travel'),'t2',2)?.admitted).toBe(true);
    expect(book.admit('mc_do',command('/opaque info'),'i2',3)?.admitted).toBe(true);
    expect(book.admit('mc_do',command('/opaque travel'),'t3',4)?.admitted).toBe(false);
    book.inspected();expect(book.admit('mc_do',command('/opaque travel'),'t4',5)?.admitted).toBe(true);
  });
  for (const prefix of ['mc', 'mymc'] as const) it(`guards ${prefix} SDK/MCP dispatch while retaining pending work and idempotent receipts`, async () => {
    let dispatched = 0;
    const epoch = '11111111-1111-4111-8111-111111111111';
    const runtime = new MinecraftAgentClient({ cfg: { ...structuredClone(MINECRAFT_CLIENT_DEFAULTS), host: 'fixture.invalid', username: 'GuardQA' }, dataDir: directory(), log: nullLogger() }, {
      id: 'fixture', start: async () => {}, stop: async () => {}, envPromptVars: () => ({}),
      tools: () => [{ name: `${prefix}_do`, tags: ['act', 'speak'], description: 'inert command dispatch', parameters: { type: 'object' }, handler: async () => {
        dispatched++;return { text: 'Chat submission accepted; server effect unknown', execution: { kind: 'task', id: `${epoch}:${dispatched}`, phase: 'accepted', terminal: false, goalCompleted: false } };
      } }],
    }, { profile: 'fixture', toolPrefix: prefix });
    const server = createMinecraftMcpServer(runtime, 'fixture'), client = new Client({ name: 'guard-fixture', version: '1' });
    const [left, right] = InMemoryTransport.createLinkedPair();
    try {
      await runtime.connect();await server.connect(left);await client.connect(right);
      for (let n = 1; n <= 3; n++) await runtime.call(`${prefix}_do`, command(), { requestId: 'same-' + n });
      const before = runtime.executionState();
      const blocked = await runtime.call(`${prefix}_do`, command(), { requestId: 'fourth' });
      expect(blocked.failed).toBe(true);expect(blocked.meta?.admission).toEqual({ accepted: false, dispatched: false, kind: 'repeat', rule: 'command_feedback_inspection' });
      expect(blocked.data?.reason).toBe('command_repetition_requires_inspection');expect(dispatched).toBe(3);
      expect(runtime.executionState()).toEqual(before);
      const replay = await runtime.call(`${prefix}_do`, command(), { requestId: 'same-1' });
      expect(replay.execution?.id).toBe(`${epoch}:1`);expect(dispatched).toBe(3);
      runtime.journal.pushEvent({ type: `${prefix}.chat`, ts: new Date().toISOString(), text: 'Synthetic server refusal', meta: { channel: 'system' } });
      await runtime.events({}); // An automatic host poll cannot unlock the command.
      expect((await runtime.call(`${prefix}_do`, command(), { requestId: 'still-blocked' })).failed).toBe(true);
      const next = blocked.data?.next_safe_read as { tool: string; arguments: Record<string, unknown> };
      const inspected = await client.callTool({ name: next.tool, arguments: next.arguments });
      expect(inspected.isError).not.toBe(true);
      const admitted = await runtime.call(`${prefix}_do`, command(), { requestId: 'after-inspection' });
      expect(admitted.failed).not.toBe(true);expect(admitted.meta?.commandRepetition).toMatchObject({ submissions: 1, serverEffect: 'unverified' });
      expect(dispatched).toBe(4);
    } finally { await client.close();await server.close();await runtime.disconnect(); }
  });
});
