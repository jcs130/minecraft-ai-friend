import { mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { MinecraftWorld } from '../core/world.ts';
import { GoalCheckpointBook, createGoalCheckpoint, restoreGoalCheckpoint } from '../src/client/index.ts';
import { MINECRAFT_CLIENT_DEFAULTS } from '../src/client/config.ts';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { MinecraftAgentClient, nullLogger } from '../src/client/index.ts';
import { createMinecraftMcpServer } from '../src/mcp/server.ts';
import { applyGoal } from '../core/goal-board.ts';
import { goalAttention } from '../core/goal-attention.ts';

const dirs: string[] = [];
function directory() { const d = mkdtempSync(join(tmpdir(), 'mc-goals-')); dirs.push(d); return d; }
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
class World extends MinecraftWorld {
  map = 'map-a';
  private notices: string[] = [];
  protected override emit(_type: string, text: string) { this.notices.push(text); }
  connectionSummary() {
    this.syncRealm();
    this.notices = [this.pwsr.statusLine() ?? ''];
    this.noteWorldSwitch();
    return this.notices.join('\n');
  }
  goalsNow() { return this.goalTable().list; }
  protected realmKey() {return JSON.stringify([this.serverRealmKey(),this.map]);}
}
function world(dataDir?: string, fields: Record<string, unknown> = {}, botName = 'fixture') {
  return new World({ cfg: { ...structuredClone(MINECRAFT_CLIENT_DEFAULTS), ...fields }, dataDir, botName });
}
const call = (w: MinecraftWorld, args: Record<string, unknown>) => w.tools().find(t => t.name === 'mc_goal')!.handler(args, {} as never);
const plan = [{ do: 'Read the invitation', judgment: 'Original invitation receipt' },
  { do: 'Carry iron', verify: { source: 'inventory', item: 'iron_ingot', count: '>=3' } },
  { do: 'Arrive in the specified dimension', verify: { source: 'position', region: [[0, 50, 0], [4, 75, 4]], dimension: 'minecraft:the_nether' } }];

it.each([true,false])('keeps intentions in their native map while discarding spatial proof (disk=%s)',async disk=>{
  const dir=disk?directory():undefined,w=world(dir);await call(w,{add:{text:'Journey through the portal',plan}});
  const original=w.goalsNow()[0];original.plan.steps[1].state='verified';
  original.plan.steps[1].evidence={observedAt:42,connectionGeneration:1,realm:'old-map',dimension:'overworld',verdict:'ok',results:[]};
  w.map='map-b';expect(w.goalsNow()).toEqual([]);
  await call(w,{add:{text:'A different map',plan}});
  w.map='map-a';expect(w.goalsNow()[0]).toMatchObject({text:'Journey through the portal',at:original.at});
  expect(w.goalsNow()[0].plan.steps[1]).toMatchObject({state:'pending',evidence:null});
  await call(w,{drop:1});w.map='map-b';expect(w.goalsNow()[0].text).toBe('A different map');
  if(dir){const restored=world(dir);expect(restored.goalsNow()).toEqual([]);}
});

it('restores scoped goals with identity and host history, but without mechanical proof or body work', async () => {
  const dir = directory(), first = world(dir);
  await call(first, { add: { text: 'Prepare for a journey', current: 2, total: 3, plan } });
  await call(first, { milestone: { slot: 1, step: 1, judgment: 'Invite #123 observed at 12:00' } });
  const original = first.goalsNow()[0];
  // A real runtime may have verified current inventory. It must be re-read next session.
  original.plan.steps[1].state = 'verified';
  original.plan.steps[1].evidence = { observedAt: 42, connectionGeneration: 1, realm: 'old', dimension: 'overworld', verdict: 'ok', results: [] };
  const scope = { realm: 'fixture', account: 'offline:player', agent: 'fixture' };
  const checkpoint = createGoalCheckpoint(scope, [original]);
  const decoded = restoreGoalCheckpoint(checkpoint, scope)[0];
  expect(decoded.plan.steps[1]).toMatchObject({ state: 'pending', evidence: null, completedAt: null });
  expect(checkpoint.goals[0].plan.steps[1].state).toBe('verified'); // source evidence is not mutated
  const second = world(dir), restored = second.goalsNow()[0];
  expect(restored).toMatchObject({ slot: 1, revision: 1, text: original.text, at: original.at,
    realTime: original.realTime, progress: { current: 2, total: 3 }, recoveredAt: expect.any(Number) });
  expect(restored.plan.steps[0]).toMatchObject({ state: 'judged', evidence: { note: 'Invite #123 observed at 12:00' } });
  expect(restored.plan.steps[1].state).toBe('pending');
  expect(restored.plan.steps[2].verify?.[0]).toMatchObject({ region: { dimension: 'minecraft:the_nether' } });
  expect(JSON.stringify(await call(second, {}))).toContain('未重放动作');
  expect(String(JSON.stringify(await call(second, { done: 1 })))).toContain('还不能结案');
});

it('protects held work across restart, switches attention, then resumes or explicitly cancels the same revision', async () => {
  const dir = directory(), first = world(dir);
  await call(first, { add: { text: 'Prepare', plan } });
  await call(first, { milestone: { slot: 1, step: plan[0].do, judgment: 'Saw invitation' } });
  const original = first.goalsNow()[0];
  expect(await call(first, { block: { slot: 1, step: ' Carry iron ', reason: 'Missing iron' } })).toContain('第2步');
  expect(await call(first, { drop: 1 })).toMatchObject({ failed: true, text: expect.stringContaining('resume') });
  await call(first, { add: { text: 'Other work', plan } });
  await call(first, { pause: 1 });
  const second = world(dir);
  const goals = second.goalsNow();
  expect(goals[0]).toMatchObject({ at: original.at, status: 'paused', blockerReason: 'Missing iron' });
  expect(goals[0].plan.steps[0].evidence).toMatchObject({ note: 'Saw invitation' });
  expect(goals[0].plan.steps[1].blocker).toMatchObject({ reason: 'Missing iron' });
  expect(goalAttention(goals, Date.now()).first?.slot).toBe(2);
  expect(await call(second, { drop: 1 })).toMatchObject({ failed: true });
  await call(second, { resume: 1 });
  expect(goals[0].plan.steps[1].blocker).toBeUndefined();
  expect(goalAttention(goals, Date.now()).first?.slot).toBe(1);
  await call(second, { block: { slot: 1, reason: 'Delivery cancelled' } });
  for (const drop of [{slot:1,expectedRevision:2,reason:'Cancelled'}, {slot:1,expectedRevision:1,reason:'  '}, {slot:1,reason:'Cancelled'}]) {
    expect(await call(second, { drop })).toMatchObject({ failed: true });
    expect(second.goalsNow()).toHaveLength(2);
  }
  expect(await call(second, { drop: { slot: 1, expectedRevision: 1, reason: 'Request withdrawn' } })).toContain('Request withdrawn');
  expect(world(dir).goalsNow().map(g => g.slot)).toEqual([2]);
});

it('a rejected ambiguous block cannot silently convert the next bare drop into a permanent loss', async () => {
  const w = world();
  await call(w, { add: { text: 'Repeat', plan: [plan[0], { ...plan[0], id: 'next' }] } });
  const before = structuredClone(w.goalsNow());
  for (const step of [plan[0].do, 'Read the', 3]) {
    expect(await call(w, { block: { slot: 1, step, reason: 'Missing reply' } })).toMatchObject({ failed: true });
    expect(await call(w, { drop: 1 })).toMatchObject({ failed: true });
    expect(w.goalsNow()).toEqual(before);
  }
  expect(await call(w, { block: { slot: 1, step: '#next', reason: 'Await reply' } })).toContain('第2步');
  await call(w, { resume: 1 });
  await call(w, { drop: 1 });
  expect(w.goalsNow()).toHaveLength(0);
});

it('saves criteria-only revisions and removed goals rather than resurrecting old intentions', async () => {
  const dir = directory(), first = world(dir);
  await call(first, { add: { text: 'Prepare', plan } });
  await call(first, { revise: { slot: 1, expectedRevision: 1, text: 'Prepare', reason: 'New required amount',
    plan: [{ ...plan[1], verify: { source: 'inventory', item: 'iron_ingot', count: '>=7' } }] } });
  const second = world(dir);
  expect(second.goalsNow()[0]).toMatchObject({ revision: 2, plan: { steps: [{ verify: [{ count: { n: 7 } }] }] } });
  await call(second, { drop: 1 });
  expect(world(dir).goalsNow()).toEqual([]);
});

it.each([{ loaded: true }, { matched: '>=3' }, { loaded: false }])('round-trips the normalized optional blueprint predicate %j', async probe => {
  const dir = directory(), first = world(dir);
  const result = await call(first, { add: { text: 'Check the blueprint', plan: [
    { do: 'Inspect the current blueprint', verify: { source: 'blueprint', key: 'house', ...probe } },
  ] } });
  expect(JSON.stringify(result)).not.toContain('恢复记录未保存');
  expect(world(dir).goalsNow()[0].plan.steps[0].verify).toEqual(first.goalsNow()[0].plan.steps[0].verify);
});

it('isolates world, account and Agent while preserving five slots and no-dataDir behavior', async () => {
  const dir = directory(), first = world(dir);
  for (let i = 0; i < 5; i++) await call(first, { add: { text: `Project ${i}`, plan } });
  await call(first, { add: { text: 'Overflow', plan } });
  expect(world(dir).goalsNow()).toHaveLength(5);
  expect(world(dir, { host: 'another.example' }).goalsNow()).toEqual([]);
  expect(world(dir, { username: 'another' }).goalsNow()).toEqual([]);
  expect(world(dir, {}, 'another-agent').goalsNow()).toEqual([]);
  const transient = world(); await call(transient, { add: { text: 'Transient', plan } });
  expect(world().goalsNow()).toEqual([]);
});

it('retains a corrupt checkpoint and reports a failed save rather than overwriting recovery evidence', async () => {
  const dir = directory(), first = world(dir);
  await call(first, { add: { text: 'Kept original', plan } });
  const file = join(dir, 'minecraft-goals', readdirSync(join(dir, 'minecraft-goals'))[0]);
  writeFileSync(file, '{broken');
  const second = world(dir);
  expect(second.goalsNow()).toEqual([]);
  expect(JSON.stringify(await call(second, { add: { text: 'New intention', plan } }))).toContain('恢复记录未保存');
  expect(readFileSync(file, 'utf8')).toBe('{broken');
});

it('rejects a foreign or oversized checkpoint and explicit storage clear removes saved goals', async () => {
  const dir = directory(), w = world(dir);
  await call(w, { add: { text: 'Remember', plan } });
  const scope = { realm: 'a', account: 'b', agent: 'c' }, c = createGoalCheckpoint(scope, w.goalsNow());
  expect(() => restoreGoalCheckpoint(c, { ...scope, account: 'other' })).toThrow('scope mismatch');
  expect(() => restoreGoalCheckpoint({ ...c, goals: Array(6).fill(c.goals[0]) }, scope)).toThrow();
  new GoalCheckpointBook(join(dir, 'minecraft-goals')).clear();
  expect(world(dir).goalsNow()).toEqual([]);
});

it('the real SDK/MCP tool transport restores the goal without connecting Minecraft or scheduling an action', async () => {
  const dir = directory();
  for (const initial of [true, false]) {
    const w = world(dir), runtime = new MinecraftAgentClient({ cfg: { ...structuredClone(MINECRAFT_CLIENT_DEFAULTS), host: 'fixture.test', username: 'fixture' }, dataDir: directory(), log: nullLogger() },
      { id: 'minecraft', start: async () => {}, stop: async () => {}, tools: () => w.tools().filter(t => t.name === 'mc_goal'), envPromptVars: () => ({}) });
    const server = createMinecraftMcpServer(runtime, 'test'), client = new Client({ name: 'goal-reader', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    try {
      await runtime.connect(); await server.connect(a); await client.connect(b);
      const result = await client.callTool({ name: 'mc_goal', arguments: initial ? { add: { text: 'Transport goal', plan } } : {} });
      expect(result.isError).not.toBe(true);
      expect(JSON.stringify(result)).toContain('Transport goal');
      if (!initial) expect(JSON.stringify(result)).toContain('意图恢复自');
      expect(w.goalsNow()).toHaveLength(1);
      if (!initial) {
        const goal = (args: Record<string, unknown>) => client.callTool({ name: 'mc_goal', arguments: args });
        expect((await goal({ block: { slot: 1, step: plan[0].do, reason: 'No invitation' } })).isError).not.toBe(true);
        expect((await goal({ drop: 1 })).isError).toBe(true);
        expect(w.goalsNow()[0].status).toBe('blocked');
        expect((await goal({ drop: { slot: 1, expectedRevision: 1, reason: 'Request cancelled' } })).isError).not.toBe(true);
        expect(w.goalsNow()).toHaveLength(0);
      }
    } finally { await client.close(); await server.close(); await runtime.disconnect(); }
  }
});

it('reports the restored goal once when the provisional login map resolves on reconnect', async () => {
  const dir = directory(), first = world(dir);
  await call(first, { add: { text: 'Continue west', plan } });
  first.connectionSummary();
  const next = world(dir);
  next.map = 'login-placeholder';
  expect(next.goalsNow()).toHaveLength(0);
  next.map = 'map-a';
  const notice = next.connectionSummary();
  expect(notice.match(/Continue west/g)).toHaveLength(1);
  expect(notice).not.toMatch(/暂态已清|下桌|世界身份已改变/);
});

it('warns about coordinates on a real map change without claiming the restored goal was cleared', async () => {
  const w = world(directory());
  await call(w, { add: { text: 'Continue west', plan } });
  w.connectionSummary();
  w.map = 'map-b';
  const notice = w.connectionSummary();
  expect(notice).toContain('世界身份已改变');
  expect(notice).toContain('重新核实');
  expect(notice).not.toContain('Continue west');
  expect(notice).not.toMatch(/暂态已清|下桌/);
});

it('keeps proof scope, but never reuses a live queue read or a deferred blueprint anchor after a native switch', async () => {
  const w = world(directory());
  await call(w,{add:{text:'A single run',plan}});
  const scope = {realm:'here',agent:'actor',account:'account'};
  const goal = {...w.goalsNow()[0], evidenceScope:'example:run-001'};
  expect(restoreGoalCheckpoint(createGoalCheckpoint(scope,[goal]),scope)[0].evidenceScope).toBe('example:run-001');
  expect(() => createGoalCheckpoint(scope,[{...goal,evidenceScope:'a'.repeat(161)}])).toThrow('evidence scope');
  const state = w as any;
  state.plannedAnchors.set('hut',[1,2,3]);
  state.lastFinishedTask = {at: 1, kind:'done', taskId:7,text:'prior map'};
  state.taskReadouts.set(7,state.lastFinishedTask);
  const desk = state.blueprintDesk();
  w.map='map-b';
  expect(w.goalsNow()).toEqual([]);
  desk.bind('hut',[1,2,3]);
  expect(state.blueprints.binding('hut')).toBeUndefined();
  expect(state.plannedAnchors.size).toBe(0);
  expect(state.lastFinishedTask).toBeNull();
  expect(state.taskReadouts.size).toBe(0);
});

it('archives a delayed old-map terminal while settling its original task handle', () => {
  const w = world();
  const state = w as any;
  w.goalsNow();
  state.taskSeq = 8;
  let settled = false;
  state.methodTasks.set(8, () => { settled = true; });
  w.map = 'map-b';
  w.goalsNow();
  const events: any[] = [];
  state.emit = (...args: unknown[]) => events.push(args);
  state.onTaskReport({ taskId:8, kind:'cancelled', text:'prior-work' });
  expect(settled).toBe(true);
  expect(events).toHaveLength(1);
  expect(events[0][3]).toMatchObject({ deliver:false, meta:{priorMap:true,taskSpeechVisibility:'silent'},
    execution:{kind:'task',phase:'cancelled',terminal:true,goalCompleted:false} });
  expect(state.taskReadouts.size).toBe(0);
  expect(state.lastFinishedTask).toBeNull();
});

it('keeps a verified outstanding commitment even after an explicit local drop until the pack reports release',async()=>{
  const dir=directory(),w=world(dir);await call(w,{add:{text:'Shared project',plan}});
  const inspected:number[]=[];
  const deny=(goal:{slot:number})=>{inspected.push(goal.slot);return 'waiting for real receipt';};
  Object.assign(w,{extensionGoalDropRejection:deny});
  const drop={slot:1,expectedRevision:1,reason:'a partner is still away'};
  await call(w,{drop:{...drop,expectedRevision:2}});
  expect(inspected).toHaveLength(0);
  for(const mode of ['active','blocked','paused']){
    if(mode!=='active')await call(w,{[mode==='blocked'?'block':'pause']:{slot:1,reason:'waiting'}});
    for(const value of [1,drop]){
      expect(await call(w,{drop:value})).toMatchObject({failed:true,text:expect.stringContaining('waiting for real receipt')});
      expect(w.goalsNow()).toHaveLength(1);
      expect(world(dir).goalsNow()).toHaveLength(1);
    }
  }
  expect(inspected).toHaveLength(6);
  Object.assign(w,{extensionGoalDropRejection:()=>null});
  expect(await call(w,{drop:{...drop,reason:'project cancelled by owner'}})).toContain('project cancelled by owner');
  expect(world(dir).goalsNow()).toHaveLength(0);
});

it('does not let a stated success bypass completion checks using the cancellation field',async()=>{
  const w=world();await call(w,{add:{text:'Finish a journey',plan}});
  await call(w,{pause:{slot:1,reason:'No route'}});
  const attempt=(reason:string)=>call(w,{drop:{slot:1,expectedRevision:1,reason}});
  for(const text of ['路走完了，目标达成','任务已完成。','此目标已完成','该任务已经完成！','当前目标已达成','Goal completed.']){
    expect(await attempt(text)).toMatchObject({failed:true,text:expect.stringContaining('done')});
  }
  expect(w.goalsNow()).toHaveLength(1);
  expect(await attempt('目标未完成，委托人已明确取消')).toContain('委托人已明确取消');
  expect(w.goalsNow()).toHaveLength(0);
});

it('keeps the original slot and evidence when the reason explicitly asks to defer instead of cancelling',async()=>{
  const dir=directory(),w=world(dir);
  await call(w,{add:{text:'Deliver supplies',plan}});
  const before=structuredClone(w.goalsNow());
  const cancel=(reason:string)=>call(w,{drop:{slot:1,expectedRevision:1,reason}});
  for (const reason of ['领取地点未核实，暂缓','目标#1护送任务暂缓，等队友到场','先暂停','稍后继续','defer until tomorrow']){
    expect(await cancel(reason)).toMatchObject({failed:true,text:expect.stringContaining('{"pause":1}')});
    expect(w.goalsNow()).toEqual(before);
    expect(world(dir).goalsNow()).toEqual(before.map(goal=>({...goal,recoveredAt:expect.any(Number)})));
  }
  await call(w,{pause:1});
  expect(w.goalsNow()[0]?.status).toBe('paused');
  expect(await cancel('此前暂缓，现在已明确取消')).toContain('已明确取消');
  expect(w.goalsNow()).toHaveLength(0);
});

it('does not infer deferral from a cancelled task mentioning a pause or a temporary barrier',async()=>{
  for(const reason of ['重复目标，合并到其他槽位','撤销临时设施，原路线废弃','计划暂停站建设项目由委托人终止','任务不暂缓，永久撤销']){
    const w=world();await call(w,{add:{text:'Local plan',plan}});
    expect(await call(w,{drop:{slot:1,expectedRevision:1,reason}})).toContain(reason);
    expect(w.goalsNow()).toHaveLength(0);
  }
});

it('keeps a deferred objective and its revision across checkpoint reloads, regardless of the activity noun', async () => {
  const dir=directory(), w=world(dir);
  await call(w,{add:{text:'Gather supplies at the next stop',plan}});
  await call(w,{block:{slot:1,reason:'Bridge inaccessible',kind:'other'}});
  const before=structuredClone(w.goalsNow());
  expect(before[0]).toMatchObject({status:'blocked',blockedSince:expect.any(Number)});
  const scope={realm:'local', account:'test', agent:'a'};
  const checkpoint=createGoalCheckpoint(scope,before);
  const old=structuredClone(checkpoint);
  delete old.goals[0]!.blockedSince;
  expect(restoreGoalCheckpoint(old,scope)[0]?.blockedSince).toBeUndefined();
  checkpoint.goals[0]!.blockedSince=Number.NaN;
  expect(() => restoreGoalCheckpoint(checkpoint,scope)).toThrow('blockedSince');
  const expectedRevision=before[0]!.revision!;
  for (const reason of [
    '物资采集暂缓，夜间危险，先避险',
    '木桥修缮暂停。等队友到场',
    '路面受阻，先转做其他事',
    '天黑看不清，白天再探',
    '缺少安全入口，明天再回来继续。',
    '先不追了，以后经过附近再顺手采。',
    '现在先搁置，之后再继续',
    'Gathering deferred until morning.',
    'Pause this for now and resume tomorrow.',
  ]) {
    const result=await call(w,{drop:{slot:1,expectedRevision,reason}});
    expect(result,reason).toMatchObject({failed:true,text:expect.stringContaining('{"pause":1}')});
    expect(w.goalsNow()).toEqual(before);
  }
  const restored=world(dir);
  expect(restored.goalsNow()).toEqual(before.map(g=>({...g,recoveredAt:expect.any(Number)})));
  await call(restored,{pause:{slot:1,reason:'Until the bridge is clear'}});
  expect(restored.goalsNow()[0]?.status).toBe('paused');
  await call(restored,{resume:1});
  expect(restored.goalsNow()[0]?.status).not.toBe('paused');
});

it('checks the cancellation intent at mutation time even when a typed operation skips parsing', async () => {
  const w=world();
  await call(w,{add:{text:'Keep the crossing',plan}});
  const table={list:w.goalsNow()};
  const before=structuredClone(table.list);
  const rejected=applyGoal(table, {kind:'drop',slot:1,confirmation:{expectedRevision:1,reason:'过河暂缓，先做别的'}},
    {day:2,realTime:'2026-01-01T00:00:00Z',at:1});
  expect(rejected).toContain('未撤销');
  expect(table.list).toEqual(before);
  const op={kind:'drop',slot:1,confirmation:{expectedRevision:1,reason:'Change of plans'}} as const;
  table.list[0]!.status='blocked';
  table.list[0]!.blockerKind='material_shortage';
  const blocked=structuredClone(table.list);
  const result=applyGoal(table,op,{day:2,realTime:'2026-01-01T00:00:03Z',at:3001});
  expect(result).toContain('未撤销');
  expect(table.list).toEqual(blocked);
});

it('still permits permanent cancellation and merging a duplicate despite earlier interruption', async () => {
  for (const reason of ['先前采集暂停，委托人已明确取消','与 #2 重复，合并到 #2，明天再做','Previously deferred, now permanently cancelled']) {
    const w=world();
    await call(w,{add:{text:'A separate errand',plan}});
    await call(w,{pause:1});
    const expectedRevision=w.goalsNow()[0]!.revision!;
    expect(await call(w,{drop:{slot:1,expectedRevision,reason}})).toContain(reason);
    expect(w.goalsNow()).toHaveLength(0);
  }
});
