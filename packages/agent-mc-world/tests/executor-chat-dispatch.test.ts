import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { Executor, sendChat, type TaskReport, type ChatDispatchContext } from '../core/executor.ts';
import { createServerCommandStep, describeSkill } from '../core/receipt.ts';
import { configureChatDedup } from '../core/chat-dedup.ts';
import { ServerActionWait } from '../core/server-action-wait.ts';
import type { InventoryCommandDispatch } from '../core/command-inventory-arrival.ts';

const require = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const registry = require('minecraft-data')('1.21.1');
const executors: Executor[] = [];

afterEach(() => { for (const executor of executors.splice(0)) executor.shutdown(); vi.useRealTimers(); });

function harness(inventoryCommand?: InventoryCommandDispatch) {
  const wait = new ServerActionWait();
  const reports: TaskReport[] = [];
  const chat = vi.fn((_text: string) => { wait.noteFeedback('请等待 10 秒'); });
  const bot = Object.assign(new EventEmitter(), {
    registry, version: '1.21.1', entity: { id: 1, position: new Vec3(.5, 64, .5), onGround: true },
    game: { dimension: 'overworld' }, health: 20, food: 20, entities: {}, players: {},
    inventory: { items: () => [], slots: Array(46).fill(null) }, currentWindow: null,
    blockAt: (position: Vec3) => ({ name: position.y < 64 ? 'stone' : 'air', position,
      boundingBox: position.y < 64 ? 'block' : 'empty', getProperties: () => ({}) }),
    chat, setControlState: vi.fn(), clearControlStates: vi.fn(),
    pathfinder: { stop: vi.fn(), setGoal: vi.fn() },
  }) as unknown as Bot;
  const log = { child() { return this; }, info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {} };
  const dispatch = vi.fn((text: string, send: () => void, _context?: ChatDispatchContext) => wait.dispatchChat(text, send));
  let id = 0;
  const exec = new Executor({ getBot: () => bot, report: r => reports.push(r), log: log as never,
    nextId: () => ++id, fleeHealth: () => 0, chatDispatch: dispatch, inventoryCommand });
  executors.push(exec);
  return { wait, reports, chat, bot, dispatch, exec };
}

it('holds a dependent body step at a recognized transfer and dispatches the command only once', async () => {
  vi.useFakeTimers();
  let finish!: (text: string) => void;
  const r = harness((_bot, command, send) => {
    if (command !== '/example take 1') return;
    send();
    return new Promise(resolve => { finish = resolve; });
  });
  const admitted = r.exec.submitDetailed([{ skill: 'chat', text: '/example take 1' },
    { skill: 'chat', text: 'Inventory received', needs: [1] }], 'append');
  await vi.advanceTimersByTimeAsync(177);
  expect(r.chat.mock.calls.map(call => call[0])).toEqual(['/example take 1']);
  finish('inventory confirmed');
  await vi.advanceTimersByTimeAsync(100);
  expect(r.chat.mock.calls.map(call => call[0])).toEqual(['/example take 1', 'Inventory received']);
  expect(r.reports.find(report => report.taskId === admitted.taskId && report.kind === 'done')?.text).toContain('inventory confirmed');
});

it('starts reply correlation only when a chat queued for over three seconds is sent', async () => {
  vi.useFakeTimers(); vi.setSystemTime(1_000);
  const r = harness();
  const hold = r.exec.pauseForExternal('another body owner');
  const admitted = r.exec.submitDetailed([{ skill: 'chat', text: '/example enter' }], 'append');
  expect(admitted.accepted).toBe(true);
  await vi.advanceTimersByTimeAsync(5_000);
  r.wait.noteFeedback('请等待 20 秒');
  expect(r.wait.blockChat('/example enter')).toBeNull();
  expect(r.chat).not.toHaveBeenCalled(); expect(r.dispatch).not.toHaveBeenCalled();
  expect(r.exec.resumeAfterExternal(hold).released).toBe(true);
  await vi.advanceTimersByTimeAsync(100);
  expect(r.chat).toHaveBeenCalledTimes(1);
  expect(r.chat).toHaveBeenCalledWith('/example enter');
  expect(r.dispatch).toHaveBeenCalledTimes(1);
  expect(r.dispatch.mock.calls[0][2]).toEqual({ taskId: admitted.taskId, stepIndex: 0 });
  expect(r.wait.blockChat('/example enter')).toContain('10 秒');
  expect(r.reports.find(report => report.taskId === admitted.taskId && report.kind === 'done')).toBeDefined();
});

it('never arms or sends a queued command cancelled before dispatch', async () => {
  vi.useFakeTimers(); vi.setSystemTime(1_000);
  const r = harness();
  const hold = r.exec.pauseForExternal('another body owner');
  const admitted = r.exec.submitDetailed([{ skill: 'chat', text: '/example enter' }], 'append');
  await vi.advanceTimersByTimeAsync(5_000);
  expect(r.exec.cancelTask(admitted.taskId!, 'caller cancelled')).toBe(true);
  expect(r.exec.resumeAfterExternal(hold).released).toBe(true);
  await vi.advanceTimersByTimeAsync(100);
  r.wait.noteFeedback('请等待 20 秒');
  expect(r.chat).not.toHaveBeenCalled(); expect(r.dispatch).not.toHaveBeenCalled();
  expect(r.wait.blockChat('/example enter')).toBeNull();
  expect(r.reports.find(report => report.taskId === admitted.taskId && report.kind === 'cancelled')).toBeDefined();
});

it('reports a rejected transport as failure without retaining a wait or reporting successful send', async () => {
  vi.useFakeTimers(); vi.setSystemTime(1_000);
  const r = harness();
  r.chat.mockImplementation(() => { r.wait.noteFeedback('请等待 20 秒'); throw new Error('socket closed'); });
  const admitted = r.exec.submitDetailed([{ skill: 'chat', text: '/example enter' }], 'append');
  await vi.advanceTimersByTimeAsync(100);
  r.wait.noteFeedback('请等待 20 秒');
  expect(r.wait.blockChat('/example enter')).toBeNull();
  expect(r.reports.some(report => report.taskId === admitted.taskId && report.kind === 'done')).toBe(false);
  const terminal = r.reports.find(report => report.taskId === admitted.taskId && report.kind === 'blocked');
  expect(terminal?.steps?.[0].outcome).toBe('fail');
  expect(terminal?.text).toContain('socket closed');
});

it('does not notify dispatch for input rejected by validation or duplicate speech', () => {
  const r = harness();
  configureChatDedup(r.bot, () => 30_000);
  expect(() => sendChat(r.bot, '/example enter\n/example leave', r.dispatch)).toThrow();
  expect(r.dispatch).not.toHaveBeenCalled(); expect(r.chat).not.toHaveBeenCalled();
  sendChat(r.bot, 'hello there', r.dispatch);
  expect(() => sendChat(r.bot, 'hello there', r.dispatch)).toThrow('本次未重复发送');
  expect(r.dispatch).toHaveBeenCalledTimes(1); expect(r.chat).toHaveBeenCalledTimes(1);
});

it('separates extension dispatch from chat and from proof that the requested change happened',async()=>{
  vi.useFakeTimers();
  const r=harness(), wire='/example transfer 14 take 3';
  const op={tool:'mc_exchange',action:'transfer',operationId:'op-07'};
  const step=createServerCommandStep(wire,op);
  expect(Object.keys(step)).toEqual(['skill','text']);
  expect(JSON.parse(JSON.stringify(step))).toEqual({skill:'chat',text:wire});
  expect(describeSkill({...step})).toContain(wire);
  expect(describeSkill({skill:'chat',text:'请看 '+wire})).toBe('说: 请看 '+wire);
  const hold=r.exec.pauseForExternal('another body owner');
  const a=r.exec.submitDetailed([step],'append');
  expect(a.accepted).toBe(true);
  expect(a.receipt).toContain('mc_exchange transfer');
  expect(a.receipt).not.toContain(wire);
  expect(r.exec.status().waiting[0]?.label).toContain('operationId=op-07');
  expect(r.chat).not.toHaveBeenCalled();
  r.exec.resumeAfterExternal(hold);
  await vi.advanceTimersByTimeAsync(200);
  expect(r.chat.mock.calls).toEqual([[wire]]);
  const done=r.reports.find(v=>v.kind==='done'&&v.taskId===a.taskId);
  expect(done?.text).toContain('mc_exchange transfer');
  expect(done?.text).toContain('仅确认指令已发出');
  expect(done?.text).not.toContain(wire);
  expect(done?.text).not.toContain('已向游戏聊天发送');
});
it('does not borrow a command label after a mutation or let an extension label authorize a chat line',()=>{
  const op={tool:'mc_exchange',action:'transfer',operationId:'op-08'};
  const step=createServerCommandStep('/example val',op);
  step.text='unrelated';
  expect(describeSkill(step)).toBe('说: unrelated');
  for (const s of ['hello','/','//hello','/do\n/again','/'+ 'a'.repeat(256)])
    expect(()=>createServerCommandStep(s,op)).toThrow();
  expect(()=>createServerCommandStep('/example x',{...op,action:'action assumed done'})).toThrow();
});
