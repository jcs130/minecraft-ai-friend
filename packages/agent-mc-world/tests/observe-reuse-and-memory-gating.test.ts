import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { MinecraftWorld } from '../core/world.ts';
import { actionStateText, unavailableNoteChoices } from '../core/action-feedback.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

const dirs: string[] = [];
const rigs: ReturnType<typeof methodHarness>[] = [];

afterEach(() => {
  for (const r of rigs.splice(0)) r.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

import {CombatSummaryCadence, TravelSummaryCadence, terrainFan, completeTerrainFan} from '../core/observe-reuse.ts';

it('rotates only rapid combat summaries, with immediate damage, hazard and time resets',()=>{
  const c=new CombatSummaryCadence();
  for(const [i,h] of [20,20,20,14,14,14,14].entries())expect(c.record(i*900,h,true)).toBe(false);
  expect(c.record(6400,14,true)).toBe(true);
  for(const [i,h] of [14,14,14,14,14,14,14,10].entries())expect(c.record(8000+i*500,h,i!==3)).toBe(false);
  for(let i=0;i<10;i++)expect(c.record(14000+i*3000,20,true)).toBe(false);
});

it('keeps changed summaries and explicit reads available when combat shifts the anchor',async()=>{
  const {r,world}=fixture(), tool=world.tools().find(t=>t.name==='mc_observe')!;
  const ctx={role:'main',log:r.host.log};
  (world as any).combat={active:true};
  r.bot.health=20;
  const sample=async(i:number,args:Record<string,string>={})=>{
    r.bot.entity.position=new Vec3(i*3,64,0);
    return await tool.handler({mode:'summary',...args},ctx) as any;
  };
  for(let i=0;i<3;i++)expect((await sample(i)).data.summaryPoll).toBeUndefined();
  const fourth=await sample(3);
  expect(fourth.data).toMatchObject({summaryPoll:'active_combat',changed:true,query_anchor:[9,64,0]});
  expect(fourth.feedback).toMatchObject({outcomeKind:'ok',code:'combat_scan_delivered',terminalNoRetry:true});
  expect(fourth.text.slice(0,100)).toContain('end_turn');
  expect(fourth.data.note??'').not.toContain('end_turn');
  expect(fourth.data.readout).toEqual(fourth.meta.observation);
  expect(JSON.parse(fourth.text).note).toContain('自动战斗');
  for(let i=4;i<7;i++)expect((await sample(i)).data.summaryPoll).toBeUndefined();
  expect((await sample(7,{detail:'full'})).data.summaryPoll).toBeUndefined();
  expect((await sample(8)).data.summaryPoll).toBeUndefined();
  (world as any).combat=undefined;
  for(let i=9;i<14;i++)expect((await sample(i)).data.summaryPoll).toBeUndefined();
});

it('yields an informational fourth combat repeat without dropping the read or reporting a failure',async()=>{
  const {r,world}=fixture(), tool=world.tools().find(t=>t.name==='mc_observe')!;
  r.bot.health=20;
  (world as any).combat={active:true};
  const sample=async()=>await tool.handler({mode:'summary'},{role:'main',log:r.host.log}) as any;
  for(let i=0;i<3;i++){
    r.bot.entity.position=new Vec3(i*3,64,0);
    expect((await sample()).feedback?.terminalNoRetry).toBeUndefined();
  }
  const repeat=await sample();
  expect(repeat.failed).toBeFalsy();
  expect(repeat.feedback).toMatchObject({outcomeKind:'ok_reused',code:'combat_scan_delivered',terminalNoRetry:true});
  expect(repeat.data.changed).toBe(false);
  expect(repeat.data.readout.scanComplete).toBe(true);
  expect(repeat.data.readout).toEqual(repeat.meta.observation);
  expect(repeat.data.status).toBe('unchanged');
});

it('separates callers and targets and keeps retreat or low-health scans actionable',async()=>{
  const {r,world}=fixture(), tool=world.tools().find(t=>t.name==='mc_observe')!;
  const reaction={targetId:3,retreating:false};
  (world as any).combat={active:true,reactionState:()=>reaction};
  (world as any).resolveFleeHealth=()=>14;
  r.bot.health=20;
  let x=0;
  const sample=async(role='main')=>{
    r.bot.entity.position=new Vec3(++x*3,64,0);
    return await tool.handler({mode:'summary'},{role,log:r.host.log}) as any;
  };
  const free=async(count:number,role='main')=>{
    for(let i=0;i<count;i++){
      const x=await sample(role);
      expect(x.failed).toBeFalsy();
      expect(x.feedback?.terminalNoRetry).toBeUndefined();
    }
  };
  await free(3,'worker');
  await free(3);
  reaction.targetId=9;
  await free(3);
  reaction.retreating=true;
  await free(5);
  reaction.retreating=false;
  r.bot.health=14;
  await free(5);
  r.bot.health=20;
  await free(3);
  expect((await sample()).feedback?.code).toBe('combat_scan_delivered');
});

it('paces interleaved broad terrain scans only after bringing back each real reading',async()=>{
  const {r,world}=fixture(), tool=world.tools().find(t=>t.name==='mc_observe')!;
  (world as any).combat={active:true};
  r.bot.health=20;
  let x=0;
  const sample=async(args:Record<string,unknown>)=>{
    r.bot.entity.position=new Vec3(++x*3,64,0);
    return await tool.handler({mode:'summary',...args},{role:'main',log:r.host.log}) as any;
  };
  const fan={mode:'rays',rays:[[0,0,12],[0,90,12],[0,-90,12],[0,180,12]]};
  for(const args of [fan,{},fan])expect((await sample(args)).data.summaryPoll).toBeUndefined();
  const fresh=await sample(fan);
  expect(fresh.data).toMatchObject({summaryPoll:'active_combat',mode:'rays',changed:true,query_anchor:[12,64,0],
    summary:{checked:4,entityHits:0,unknownRays:0}});
  expect(fresh.data.readout).toEqual(fresh.meta.observation);
  expect(JSON.parse(fresh.text)).toMatchObject({note:expect.stringContaining('自动战斗'),summary:{checked:4}});
  const aimed={mode:'rays',rays:[[0,0,10]]};
  for(const args of [fan,fan,{},aimed,fan,{},fan,{...fan,detail:'full'},fan]) {
    expect((await sample(args)).data.summaryPoll).toBeUndefined();
  }
});

it('does not retain a previous fan across a pause or a completed window',()=>{
  const c=new CombatSummaryCadence();
  const read=(at:number,fan?:string)=>c.record(at,20,true,undefined,fan);
  expect(read(0,'a')).toBe(false);
  for(const t of [6900,7000,7100])expect(read(t)).toBe(false);
  expect(read(7200,'a')).toBe(false);
  for(const t of [7300,7400])expect(read(t)).toBe(false);
  expect(read(7500,'a')).toBe(true);
  for(const t of [7600,7700,7800])expect(read(t)).toBe(false);
  expect(read(7900,'a')).toBe(false);
});

it('excludes targeted, unread, unsafe and changed fan scans from rotation',()=>{
  const c=new CombatSummaryCadence();
  const fan={mode:'rays',rays:[[0,0,24],[0,90,24],[0,-90,24]]};
  const pattern=terrainFan(fan);
  expect(pattern).toBeTruthy();
  expect(terrainFan({mode:'rays',rays:[[0,0,24],[90,0,24],[-90,0,24]]})).toBeUndefined();
  expect(terrainFan({mode:'rays',rays:[[0,0,24],[0,90,24],[0,-90,2]]})).toBeUndefined();
  for(const args of [{...fan,cursor:'page'},{...fan,detail:'full'},{...fan,rays:[[0,0,4],[5,0,4],[0,90,4]]}])expect(terrainFan(args)).toBeUndefined();
  const clear={first:'clear'}, data={kind:'rays',complete:true,status:'complete',unreadEntityIds:[],rays:[clear,clear,clear]};
  expect(completeTerrainFan(data)).toBe(true);
  for(const patch of [{complete:false},{status:'partial'},{unreadEntityIds:[3]},
    {rays:[clear,{first:'entity'},clear]},{rays:[clear,{...clear,entity:{}},clear]},{rays:[clear,{first:'unknown'},clear]}])
    expect(completeTerrainFan({...data,...patch})).toBe(false);
  for(let i=0;i<3;i++)expect(c.record(500*i,20,true,3)).toBe(false);
  expect(c.record(1500,20,true,3,pattern)).toBe(false);
  expect(c.record(2000,20,true,3,pattern)).toBe(false);
  expect(c.record(2500,20,true,3)).toBe(false);
  expect(c.record(3000,20,true,3,'other')).toBe(false);
  expect(c.record(3500,20,true,3,'other')).toBe(false);
  expect(c.record(4000,20,true,3)).toBe(false);
  expect(c.record(4500,17,true,3,'other')).toBe(false);
});

function fixture(version='1.21.1') {
  const dir = mkdtempSync(join(tmpdir(), 'mc-obs-mem-gate-'));
  dirs.push(dir);
  const world = new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS), dataDir: dir });
  const r = methodHarness(version, () => world);
  rigs.push(r);
  installWorldIdentity(r.bot);
  r.bot._client.emit('login', { worldName: 'minecraft:overworld' });
  return { r, world };
}

describe('mc_observe spatial reuse and mc_memory terminal/new-evidence gating', () => {
  it('reuses nearby overlapping voxel/summary reads with compact text while breaking reuse on new structures, water, entities, or detail:full', async () => {
    const { r, world } = fixture();
    const observe = world.tools().find(t => t.name === 'mc_observe')!;
    const ctx = { role: 'test', log: r.host.log };

    // 1) Initial voxel summary scan at (0, 64, 0)
    const first = await observe.handler({ mode: 'voxels', bounds: [-8, -1, -8, 8, 4, 8], format: 'visible' }, ctx) as any;
    expect(first.data).toMatchObject({ mode: 'voxels', changed: true });
    // Compact readout trims redundant kind and verbose boilerplate interpretation
    const firstText = JSON.parse(first.text);
    expect(firstText.readout.kind).toBeUndefined();
    expect(String(firstText.readout.interpretation).length).toBeLessThanOrEqual(6);

    // 2) Move 2 blocks and query slightly smaller overlapping box on unchanged terrain -> reused!
    r.bot.entity.position = new Vec3(2.5, 64, 1.5);
    const reused = await observe.handler({ mode: 'voxels', bounds: [-7, -1, -7, 7, 4, 7], format: 'visible' }, ctx) as any;
    expect(reused.data).toMatchObject({
      status: 'reused',
      reused: true,
      changed: false,
      reused_from: { query_anchor: [0, 64, 0], mode: 'voxels' },
    });
    expect(reused.text.length).toBeLessThan(first.text.length * 0.65);
    expect(JSON.parse(reused.text)).not.toHaveProperty('summary');
    expect(JSON.parse(reused.text)).not.toHaveProperty('next_safe_read');
    // Structured data still carries complete verified summary & readout
    expect(reused.data.summary).toBeDefined();
    expect(reused.data.readout.revision).toMatch(/^[a-f0-9]{64}$/);

    // 3) Explicit detail:"full" AND explicit format:"dense" bypass reuse,
    // while consecutive default mode:"voxels" scans (no explicit format) reuse nearby overlapping scans!
    const denseAfterVisible = await observe.handler({ mode: 'voxels', bounds: [-4, -1, -4, 4, 2, 4], format: 'dense' }, ctx) as any;
    expect(denseAfterVisible.data.status).not.toBe('reused');
    r.bot.entity.position = new Vec3(5.5, 64, 1.5);
    const defaultVoxels1 = await observe.handler({ mode: 'voxels', bounds: [-4, -1, -4, 4, 2, 4] }, ctx) as any;
    expect(defaultVoxels1.data.status).not.toBe('reused');
    r.bot.entity.position = new Vec3(6.5, 64, 1.5);
    const denseReused = await observe.handler({ mode: 'voxels', bounds: [-4, -1, -4, 4, 2, 4] }, ctx) as any;
    expect(denseReused.data).toMatchObject({ status: 'reused', reused: true, changed: false });
    r.bot.entity.position = new Vec3(2.5, 64, 1.5);
    const full = await observe.handler({ mode: 'voxels', bounds: [-4, -1, -4, 4, 2, 4], detail: 'full' }, ctx) as any;
    expect(full.data.status).not.toBe('reused');
    expect(Array.isArray(full.data.cells)).toBe(true);
    const fullTextObj = JSON.parse(full.text);
    expect(fullTextObj.readout.selection).toBeUndefined();
    expect(fullTextObj.geometry).toBe(full.data.geometry);
    expect(fullTextObj.coverage).not.toHaveProperty('coordinateFrame');
    expect(full.data.readout.selection).toMatch(/^[a-f0-9]{64}$/);

    // 4) New non-ambient structural block (oak_planks) breaks reuse immediately!
    r.set(4, 64, 2, 'oak_planks');
    const withStructure = await observe.handler({ mode: 'voxels', bounds: [-8, -1, -8, 8, 4, 8], format: 'visible' }, ctx) as any;
    expect(withStructure.data.status).not.toBe('reused');
    expect(withStructure.data.changed).toBe(true);

    // 5) New nearby hostile entity breaks reuse immediately!
    r.bot.entities[77] = {
      id: 77, type: 'mob', name: 'zombie', isValid: true,
      position: new Vec3(5.5, 64, 1.5), height: 1.95, width: 0.6,
    } as any;
    const withHostile = await observe.handler({ mode: 'voxels', bounds: [-8, -1, -8, 8, 4, 8], format: 'visible' }, ctx) as any;
    expect(withHostile.data.status).not.toBe('reused');
    expect(withHostile.data.changed).toBe(true);
    // Entity distances in text are rounded to 1 decimal
    const hostileText = JSON.parse(withHostile.text);
    const zEnt = hostileText.summary.entities.find((e: any) => e.name === 'zombie');
    expect(zEnt).toBeDefined();
    expect(String(zEnt.distance)).toMatch(/^\d+(?:\.\d)?$/);
  });

  it('reuses rapid summary polling during an active movement task across mid-jump air flicker, but breaks on water footing', async () => {
    const { r, world } = fixture();
    const observe = world.tools().find(t => t.name === 'mc_observe')!;
    const ctx = { role: 'test', log: r.host.log };

    // Start a real running movement task in the executor
    r.exec.submitDetailed([{ skill: 'control', keys: ['forward'], durationMs: 3000, mode: 'ground' }], 'append');
    expect(r.exec.status().running).not.toBeNull();

    const a = await observe.handler({ mode: 'voxels', bounds: [-8, -1, -8, 8, 4, 8], format: 'visible' }, ctx) as any;
    expect(a.data.changed).toBe(true);

    // Move 6 blocks forward across flat terrain while jumping (y=64.5 mid-jump air footing) -> reused!
    r.bot.entity.position = new Vec3(6.5, 64.5, 0.5);
    r.bot.entity.onGround = false;
    const midJump = await observe.handler({ mode: 'voxels', bounds: [-8, -1, -8, 8, 4, 8], format: 'visible' }, ctx) as any;
    expect(midJump.data).toMatchObject({ status: 'reused', reused: true, changed: false });
    expect(midJump.text).toContain('终态');

    // Step into water (fluid footing change) -> MUST break reuse immediately!
    r.set(8, 63, 0, 'water');
    r.set(8, 64, 0, 'water');
    r.bot.entity.position = new Vec3(8.5, 64, 0.5);
    const inWater = await observe.handler({ mode: 'voxels', bounds: [-8, -1, -8, 8, 4, 8], format: 'visible' }, ctx) as any;
    expect(inWater.data.status).not.toBe('reused');
    expect(inWater.data.changed).toBe(true);
  });

  it('reads air and effective rescue policy live even when the underwater scene repeats', async () => {
    const {r,world}=fixture();
    const tool=world.tools().find(t=>t.name==='mc_observe')!;
    const read=async()=>tool.handler({mode:'summary'},{role:'test',log:r.host.log}) as any;
    const ready=()=>(world as any).actionReadiness(Date.now());
    (world as any).policy.set({emergencyDrown:'off'});
    for (let y=64;y<=66;y++) r.set(0,y,0,'water');
    Object.assign(r.bot,{health:17,oxygenLevel:18});
    expect(ready().submerged).toBeUndefined();
    await read();
    for (const value of [-1,8,5,3,2,0,0,0,0,0,0,0]) {
      Object.assign(r.bot,{health:value===0?14:17,oxygenLevel:value});
      const oxygen=value===-1?null:value;
      const result=await read();
      expect(result.failed).not.toBe(true);
      expect(ready().submerged).toEqual({oxygen,rescue:'off'});
      expect(JSON.parse(result.text)).toMatchObject({headWet:true,oxygen,rescue:'off',health:r.bot.health});
      expect(result.data).toMatchObject({headWet:true,oxygen,rescue:'off'});
      expect(result.data.frame).toBeDefined();
      expect(result.data.summary).toBeDefined();
      expect(result.data.readout).toEqual(result.meta.observation);
      expect(result.data.waterPolls).toBeUndefined();
      expect(result.text).not.toMatch(/end_turn|无变化|场景未变/);
    }
    (world as any).policy.set({emergencyDrown:'on'});
    expect(ready().submerged).toEqual({oxygen:0,rescue:'enabled'});
    expect(JSON.parse((await read()).text).rescue).toBe('enabled');
    r.set(0,65,0,'air');
    r.set(0,66,0,'air');
    expect(ready().submerged).toBeUndefined();
    expect((await read()).data.rescue).toBeUndefined();
  });

  it('compresses a water polling burst, preserves live data and breaks on new risk, exits or fresh detail', async () => {
    const {r,world}=fixture();
    const obs=world.tools().find(t=>t.name==='mc_observe')!;
    const query = async (extra={})=>await obs.handler({mode:'summary',...extra},{role:'test',log:r.host.log}) as any;
    for(let x=0;x<3;x++) r.set(x,64,0,'water');
    Object.assign(r.bot,{health:20, oxygenLevel:20});
    const first=await query();
    expect(first.data.waterPolls).toBeUndefined();
    const again=await query();
    expect(again.data.waterPolls).toBe(1);
    expect(again.data.summary).toBeDefined();
    expect(JSON.parse(again.text).oxygen).toBe(20);
    Object.assign(r.bot,{health:16});
    expect((await query()).data.waterPolls).toBeUndefined();
    expect((await query({detail:'full'})).data.waterPolls).toBeUndefined();
    expect((await query()).data.waterPolls).toBeUndefined();
    r.set(0,65,0,'water');
    Object.assign(r.bot,{oxygenLevel:5});
    await query();
    expect((await query()).data.waterPolls).toBeUndefined();
  });

  it('does not reopen mc_memory on mc_chat, dryRun, scout, or unchanged blocked tasks, and reopens full 3-write budget on real work terminal or new evidence', async () => {
    const { r, world } = fixture();
    const mem = world.tools().find(t => t.name === 'mc_memory')!;
    const chat = world.tools().find(t => t.name === 'mc_chat')!;
    const doTool = world.tools().find(t => t.name === 'mc_do')!;
    const ctx = { role: 'main', log: r.host.log };
    (world as any).bridge.connectionState = { ready: true, phase: 'ready', protocolState: 'play' };
    r.bot.chat = () => {};

    const writeNote = (n: number) => mem.handler({
      action: 'remember', kind: 'note', summary: `note-${n}`, content: `body-${n}`,
      source: { kind: 'agent_note', speaker: 'tester', reference: `ref:${n}` },
    }, ctx) as Promise<{ text: string; failed?: boolean }>;

    // Exhaust initial 3-write budget
    for (let i = 1; i <= 3; i++) expect((await writeNote(i)).failed).not.toBe(true);
    expect((await writeNote(4)).failed).toBe(true);
    const sample = (at:number) => (world as any).actionReadiness(at);
    expect(unavailableNoteChoices(sample(1000),1000)).toBeUndefined();
    expect(actionStateText(undefined,sample(1000),1000)).toContain('换轮不恢复');
    expect((await writeNote(4)).failed).toBe(true);
    expect(unavailableNoteChoices(sample(61_000),61_001)).toEqual({property:'action',values:['remember','revise']});
    expect(unavailableNoteChoices(sample(61_000),71_000)).toBeUndefined();
    expect(unavailableNoteChoices(sample(61_000),60_999)).toBeUndefined();
    expect(await mem.handler({action:'search',query:'note-1'},ctx)).not.toMatchObject({failed:true});

    // 1) Sending mc_chat must NOT reopen memory write budget
    const chatted = await chat.handler({ text: '测试发言', proactive: true }, ctx) as any;
    expect(chatted.failed).not.toBe(true);
    expect((await writeNote(5)).failed).toBe(true);

    // 2) dryRun mc_do completion must NOT reopen memory write budget
    const dry = await doTool.handler({ steps: [{ skill: 'goto', at: [12, 64, 0], dryRun: true }] }, ctx) as any;
    expect(dry.failed).not.toBe(true);
    expect((await writeNote(6)).failed).toBe(true);

    // 3) Unchanged blocked task report must NOT reopen memory write budget
    (world as any).onTaskReport({
      kind: 'blocked',
      taskId: 8001,
      text: '目标占着',
      steps: [{
        step: 1, skill: 'goto', outcome: 'fail', why: 'occupied',
        observedEffect: {
          schema: 'agent-mc-observed-effect/v1', skill: 'goto', dimension: 'overworld', status: 'unchanged',
          before: { at: '2026-12-07T00:00:00Z', position: [0, 64, 0] },
          after: { at: '2026-12-07T00:00:01Z', position: [0, 64, 0] },
          changed: { position: false },
        },
      }],
      progress: { protocol: 'agent-mc-task-effect-progress/v1', observation: 'unchanged', workObservation: 'unknown', workSteps: 0, workNoopSteps: 0, measuredSteps: 1, unknownSteps: 0, noopSteps: 0, goalVerified: false },
    });
    expect((await writeNote(7)).failed).toBe(true);

    // 4) Micro-movement (< 8 blocks from last write) must NOT reopen memory write budget
    r.bot.entity.position = new Vec3(3.5, 64, 0.5);
    (world as any).onTaskReport({
      kind: 'done',
      taskId: 8002,
      text: '短步完成',
      steps: [{ step: 1, skill: 'goto', outcome: 'ok', why: null, observedEffect: { schema: 'agent-mc-observed-effect/v1', status: 'changed', changed: { position: true } } }],
      progress: { protocol: 'agent-mc-task-effect-progress/v1', observation: 'changed', workObservation: 'unknown', workSteps: 0, workNoopSteps: 0, measuredSteps: 1, unknownSteps: 0, noopSteps: 0, goalVerified: false },
    });
    expect((await writeNote(8)).failed).toBe(true);

    // 5) Real work terminal (e.g. craft/build/collect done) reopens full 3-write budget!
    (world as any).onTaskReport({
      kind: 'done',
      taskId: 8003,
      text: '合成完成',
      steps: [{ step: 1, skill: 'craft', outcome: 'ok', why: null, observedEffect: { schema: 'agent-mc-observed-effect/v1', status: 'changed', changed: { inventory: true } } }],
      progress: { protocol: 'agent-mc-task-effect-progress/v1', observation: 'changed', workObservation: 'changed', workSteps: 1, workNoopSteps: 0, measuredSteps: 1, unknownSteps: 0, noopSteps: 0, goalVerified: false },
    });
    expect(unavailableNoteChoices(sample(62_000),62_001)).toBeUndefined();
    expect((await writeNote(9)).failed).not.toBe(true);
    expect((await writeNote(10)).failed).not.toBe(true);
    expect((await writeNote(11)).failed).not.toBe(true);
    expect((await writeNote(12)).failed).toBe(true);
  });

  it('returns mode-matched minimal_legal_example on invalid spatial args, compresses 2nd+ unchanged detail:full burst within 15s, and bounds mc_do build actionContract', async () => {
    const { r, world } = fixture();
    const observe = world.tools().find(t => t.name === 'mc_observe')!;
    const mcDo = world.tools().find(t => t.name === 'mc_do')!;
    const ctx = { role: 'test', log: r.host.log, turnId: 't-build-err' };

    // 1) Mode-aware diagnostic examples (unit-vector mistake on rays, missing/oversized sites, invalid summary)
    const badRays = await observe.handler({ mode: 'rays', rays: [[0, 1, 0], [-1, 0, 0]] }, ctx) as any;
    expect(badRays.failed).toBe(true);
    expect(badRays.data.minimal_legal_example).toEqual({ mode: 'rays', rays: [[0, 0, 16]] });

    const badSites = await observe.handler({ mode: 'sites' }, ctx) as any;
    expect(badSites.failed).toBe(true);
    expect(badSites.data.minimal_legal_example).toEqual({ mode: 'sites', sites: [[0, 64, 0]] });

    const badSummary = await observe.handler({ mode: 'summary', bounds: [-1, 0, -1, 1, 1, 1] }, ctx) as any;
    expect(badSummary.failed).toBe(true);
    expect(badSummary.data.minimal_legal_example).toEqual({ mode: 'summary' });

    const badVoxels = await observe.handler({ mode: 'voxels', bounds: [0, 0] }, ctx) as any;
    expect(badVoxels.failed).toBe(true);
    expect(badVoxels.data.minimal_legal_example).toEqual({ mode: 'voxels', bounds: [0, 0, 0, 0, 0, 0] });

    // 2) Rapid identical detail:"full" sites burst at unchanged position:
    // call 1 preserves compact full readout text; call 2+ within 15s returns compact reused text while keeping full structured data
    const query = { mode: 'sites', sites: [[1, 64, 0]], detail: 'full' };
    const full1 = await observe.handler(query, ctx) as any;
    expect(full1.failed).not.toBe(true);
    expect(JSON.parse(full1.text).readout).toBeDefined();

    const full2 = await observe.handler(query, ctx) as any;
    expect(full2.failed).not.toBe(true);
    const full2Text = JSON.parse(full2.text);
    expect(full2Text.status).toBe('reused');
    expect(full2Text.reused).toBe(true);
    expect(full2Text.repeat_count).toBe(2);
    expect(full2.text.length).toBeLessThan(full1.text.length);
    // Structured data and observation metadata remain complete (never throttled)
    expect(full2.data.status).not.toBe('throttled');
    expect(full2.data.readout.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(full2.meta?.observation?.revision).toBe(full2.data.readout.revision);

    // 3) Once a target block changes, the next detail:"full" query returns fresh full text immediately
    r.set(1, 64, 0, 'stone');
    const afterChange = await observe.handler(query, ctx) as any;
    expect(afterChange.failed).not.toBe(true);
    expect(JSON.parse(afterChange.text).status).not.toBe('reused');
    expect(JSON.parse(afterChange.text).readout).toBeDefined();

    // 4) mc_do build schema rejection bounds inlined actionContract and points to mc_blueprint
    const buildErr = await mcDo.handler({
      steps: [{ skill: 'build', at: [1, 64, 0], shape: 'rect', material: 'cobblestone' }],
    }, ctx) as any;
    expect(buildErr.failed).toBe(true);
    expect(buildErr.text).toContain('mc_blueprint');
    const match = /\{.*\}/.exec(buildErr.text);
    expect(match).not.toBeNull();
    const visible = JSON.parse(match![0]);
    expect(String(visible.actionContract?.text ?? '').length).toBeLessThanOrEqual(1400);
  });
});

it('keeps the same surface goto receipt for an identical immediate restart without swallowing route changes', async () => {
  const {r,world} = fixture();
  const executor = (world as any).executor;
  const call = {skill:'goto', at:[1,64,3]};
  const now = Date.now();
  const prior = executor.task;
  try {
    executor.task = { flag:{aborted:false}, escape:{active:false}, id:72, steps:[call], stepIndex:0, startedAt:now };
    expect(executor.matchingFreshGoto({...call},now+50)).toBe(72);
    expect(executor.matchingFreshGoto({...call,at:[2,64,3]},now+50)).toBeNull();
    expect(executor.matchingFreshGoto({...call,exact:true},now+50)).toBeNull();
    expect(executor.matchingFreshGoto({...call},now+6000)).toBeNull();
    executor.task.flag.aborted = true;
    expect(executor.matchingFreshGoto(call,now+50)).toBeNull();
    executor.task.flag.aborted = false;
    executor.task.escape.active = true;
    expect(executor.matchingFreshGoto(call,now+50)).toBeNull();
  } finally { executor.task = prior; }
});
it('refuses fabricated completion and a home mark on a filled box while retaining the site as a landmark', () => {
  const {r,world} = fixture();
  const w = world as any;
  const at = Date.now() - 3000;
  const g = {slot:1,text:'搭临时庇护所',kind:'building',at,plan:{steps:[{do:'在庇护所里插火把照明'}]}};
  const table = {list:[g]};
  w.goalTable = () => table;
  for (let x=0;x<4;x++) for(let z=0;z<3;z++) for (let y=63;y<=65;y++) {
    if (y===65 && z===1 && (x===1 || x===2)) continue;
    r.set(x,y,z,'jungle_planks');
    w.works.note('overworld',x,y,z,{kind:'built',site:null,block:'jungle_planks',world:'minecraft:overworld'});
  }
  expect(w.setGoal({done:1})).toMatch(/尚未验收.*4×3/);
  expect(table.list).toHaveLength(1);
  const set=(kind:string)=>w.setMap({set:[{kind,name:'施工点',pos:[2,64,1]}]});
  expect(set('家')).toContain('未写入');
  expect(set('地标')).not.toMatch(/未写入|失败/);
});

it('rejects a redundant immediate meal before it interrupts a live build, leaving medical and special uses alone', async () => {
  const {world,r} = fixture();
  const {ordinaryFullMeal} = await import('../core/nutrition.ts');
  for(const item of ['golden_apple','enchanted_golden_apple','potion','milk_bucket','chorus_fruit','server:bread']) {
    expect(ordinaryFullMeal(item,20,r.bot.registry.foodsByName)).toBe(false);
  }
  expect(ordinaryFullMeal('bread',19,r.bot.registry.foodsByName)).toBe(false);
  expect(ordinaryFullMeal('bread',20,r.bot.registry.foodsByName,'creative')).toBe(false);
  const executor = (world as any).executor;
  const status = executor.status;
  const act = world.tools().find(t => t.name === 'mc_do')!;
  try {
    r.bot.food=20;
    executor.status = () => ({running:{id:42,skill:'build'},waiting:[]});
    const result = await act.handler({queue:'now',steps:[{skill:'eat',item:'bread'}]},{role:'test',log:r.host.log}) as any;
    expect(result.data).toMatchObject({reason:'already_full',executed:false,retryable:false,runningTaskId:42});
    expect(result.meta.admission.dispatched).toBe(false);
  } finally { executor.status=status; }
});

it('distinguishes fresh travel progress from polling, preserves evidence and never assumes arrival', async()=>{
  const c=new TravelSummaryCadence();
  const scan=(ms:number,x:number,p={},hp=20)=>c.record(ms,hp,{task:8,step:0,dimension:'a',destination:[50,0],anchor:[x,64,0],...p});
  expect([scan(0,0),scan(2,2),scan(4,4)]).toEqual([false,false,true]);
  for(const [i,x] of [9,11,11,12,10,13].entries())expect(scan(10+i,x)).toBe(false);
  expect(scan(30,14,{dimension:'b'})).toBe(false);
  expect(scan(31,15,{task:10})).toBe(false);
  expect(scan(32,17,{step:1})).toBe(false);
  expect(scan(34,20,{step:1})).toBe(false);
  expect(scan(35,22,{step:1},12)).toBe(false);
  for (const [i,x] of [24,27,30].entries()) expect(scan(40+i*7000,x)).toBe(false);
  expect(scan(15_000,46)).toBe(false);
  const {r,world}=fixture(), tool=world.tools().find(t=>t.name==='mc_observe')!;
  const ctx={role:'main',log:r.host.log};
  r.bot.health=20;
  const exec=(world as any).executor, real=exec.status.bind(exec);
  exec.status=()=>({...real(), running:{skill:'goto',id:1,stepIndex:0,travel:{destination:[80,0],dimension:'minecraft:overworld'}}});
  const scanNow=async(i:number,args:Record<string,string>={})=>{
    r.bot.entity.position=new Vec3(i*4,64,0);
    return await tool.handler({mode:'summary',...args},ctx) as any;
  };
  for (let i=0;i<2;i++)expect((await scanNow(i)).data.summaryPoll).toBeUndefined();
  const third=await scanNow(2);
  expect(third.data).toMatchObject({summaryPoll:'advancing_travel',changed:true,query_anchor:[8,64,0]});
  expect(third.data.readout).toEqual(third.meta.observation);
  expect(JSON.parse(third.text).note).toContain('未验到达');
  for (let i=3;i<5;i++)expect((await scanNow(i)).data.summaryPoll).toBeUndefined();
  expect((await scanNow(5,{detail:'full'})).data.summaryPoll).toBeUndefined();
  expect((await scanNow(6)).data.summaryPoll).toBeUndefined();
  exec.status=real;
});

it('paces slow combat checks only with the same suspended task, preserving health loss and all unheld reads',()=>{
  const c=new CombatSummaryCadence();
  const at=(s:number,id?:number,health=20)=>c.record(s*1000,health,true,id);
  expect([at(0,1),at(5,1),at(10,1),at(15,1)]).toEqual([false,false,false,true]);
  for(const [i,id] of [1,1,1,2,2,2,3,3,3].entries())expect(at(20+4*i,id)).toBe(false);
  expect(at(56,3,13)).toBe(false);
  for(let i=0;i<6;i++)expect(at(60+4*i)).toBe(false);
});

it('offers an exact wrapper for a bare numeric goto without moving or losing fields in a larger request',async()=>{
  const {r,world}=fixture(),go=world.tools().find(t=>t.name==='mc_do')!;
  const ctx={role:'main',log:r.host.log};
  for(const at of [[7,-9],[7,0,-9]]){
    const original={skill:'goto',at};
    const result=await go.handler(original,ctx) as any;
    expect(result.failed).toBe(true);
    expect(result.data).toMatchObject({status:'invalid_arguments',executed:false,minimal_legal_example:{steps:[original]}});
    expect(result.text).toContain(JSON.stringify({steps:[original]}));
    for(const extra of [{queue:'now'},{exact:true},{fake:true}])
      expect((await go.handler({...original,...extra},ctx) as any).data?.minimal_legal_example).not.toEqual({steps:[original]});
    expect(r.exec.status()).toMatchObject({running:null,waiting:[]});
  }
});

it('fails closed on a remembered ID from a different world, even when the dimension type matches', async () => {
  const {r,world}=fixture(), mem=world.tools().find(t=>t.name==='mc_memory')!;
  const ctx={role:'main',log:r.host.log};
  const note=await mem.handler({action:'remember',kind:'note',summary:'fixture note',
    content:'original-local-value',source:{kind:'agent_note',speaker:'tester',reference:'fixture:one'}},ctx);
  const {entry}=JSON.parse(note.text);
  const found=await mem.handler({action:'search',query:'fixture'},ctx);
  expect(found.text).toContain(entry.id);
  expect(JSON.parse(found.text).warning).toMatch(/本世界|当前世界/);
  r.bot._client.emit('respawn',{worldName:'minecraft:extra'});
  for(const id of [entry.id,'unknown-id']){
    const result=await mem.handler({action:'get',id},ctx);
    expect(result).toMatchObject({failed:true,feedback:{outcomeKind:'fail_precondition',code:'memory_absent_in_scope'}});
    expect(result.text).toMatch(/当前世界/);
    expect(result.text).not.toMatch(/original-local-value|minecraft:overworld|fixture note/);
    expect(result.meta?.gameMemory).toBeUndefined();
  }
  const unrelated=await mem.handler({action:'get'},ctx);
  expect(unrelated.feedback?.code).toBe('memory_arguments');
  r.bot._client.emit('respawn',{worldName:'minecraft:overworld'});
  const again=await mem.handler({action:'get',id:entry.id},ctx);
  expect(JSON.parse(again.text).entry).toMatchObject({id:entry.id,revision:entry.revision,content:'original-local-value'});
});

it('treats repeated nutrition at full hunger as one intent, across items but never turns or worlds', async () => {
  const {world,r}=fixture();
  const act=world.tools().find(t=>t.name==='mc_do')!;
  const run=(turnId:string, ...items:string[])=>act.handler({steps:items.map(item=>({skill:'eat',item}))},
    {role:'test',log:r.host.log,turnId}) as Promise<any>;
  r.bot.food=20;
  const first=await run('one','golden_carrot','bread');
  expect(first.data).toMatchObject({reason:'already_full',executed:false,retryable:false});
  expect(first.feedback?.terminalNoRetry).not.toBe(true);
  expect((await run('one','rotten_flesh')).feedback?.terminalNoRetry).toBe(true);
  expect((await run('two','bread')).feedback?.terminalNoRetry).not.toBe(true);
  r.bot._client.emit('respawn',{worldName:'minecraft:another'});
  expect((await run('two','minecraft:bread')).feedback?.terminalNoRetry).not.toBe(true);
  r.bot.food=17;
  expect((await run('two','bread')).data?.reason).not.toBe('already_full');
});

it('does not replace suspended work or queued supplies with an impossible ordinary meal', async () => {
  const {world, r} = fixture();
  const act = world.tools().find(t => t.name === 'mc_do')!;
  const exec = (world as any).executor;
  const current = {id: 71, skill: 'goto'};
  const pending = [{id: 72, skill: 'take'}];
  const state = vi.spyOn(exec, 'status').mockReturnValue({running: current, waiting: pending, hold: null});
  const dispatch = vi.spyOn(exec, 'submitDetailed');
  const meal = (queue?: string) => act.handler({
    steps: [{skill: 'eat', item: 'cooked_chicken', count: 1}], ...(queue ? {queue} : {}),
  }, {role: 'test', log: r.host.log, turnId: 'recovery'}) as Promise<any>;
  r.bot.food = 20;
  r.bot.health = 5;
  Object.assign(r.bot.inventory, {items: () => [{name: 'cooked_chicken', count: 2, slot: 37}]});
  try {
    expect((await meal()).data).toMatchObject({reason: 'already_full', executed: false, runningTaskId: 71});
    expect((await meal('replace')).feedback).toMatchObject({code: 'already_full', terminalNoRetry: true});
    state.mockReturnValue({running: null, waiting: pending, hold: null});
    expect((await meal()).data?.reason).toBe('already_full');
    state.mockReturnValue({running: null, waiting: [], hold: 'retreating'});
    expect((await meal('append')).data?.reason).toBe('already_full');
    expect(dispatch).not.toHaveBeenCalled();
  } finally {
    state.mockRestore();
    dispatch.mockRestore();
  }
});

it('reports usable recovery options instead of ordinary rations at full hunger', () => {
  const {world, r} = fixture();
  const bridge = (world as any).bridge;
  const fact = () => (world as any).recoveryFoodFact(r.bot);
  r.bot.health = 5;
  r.bot.food = 20;
  bridge.invSynced = true;
  Object.assign(r.bot.inventory, {items: () => [
    {name: 'spider_eye', count: 30}, {name: 'rotten_flesh', count: 63},
    {name: 'cooked_chicken', count: 2}, {name: 'golden_apple', count: 1},
  ]});
  expect(fact()).toMatch(/已满 20\/20.*普通食物吃不下/);
  expect(fact()).not.toMatch(/spider_eye|rotten_flesh|cooked_chicken/);
  expect(fact()).toContain('golden_apple');
  bridge.invSynced = false;
  expect(fact()).not.toContain('golden_apple');
  bridge.invSynced = true;
  Object.assign(r.bot.inventory, {selectedItem: {name: 'sand', count: 1}});
  expect(fact()).not.toContain('golden_apple');
  Object.assign(r.bot.inventory, {selectedItem: null});
  r.bot.food = 16;
  expect(fact()).toContain('cooked_chicken');
  Object.assign(r.bot, {food: undefined});
  expect(fact()).not.toMatch(/已满|20\/20/);
});

it('keeps the immediate admission guard off drinks, special uses, mixed batches and later meals', async()=>{
  const {world,r}=fixture();
  const act=world.tools().find(t=>t.name==='mc_do')!;
  const exec=(world as any).executor, before=exec.status;
  r.bot.food=20;
  try {
    exec.status=()=>({running:{id:71,skill:'build'},waiting:[],hold:null});
    const check=async(steps:unknown[],queue='now')=>(await act.handler({steps,queue},{role:'test',log:r.host.log}) as any).data;
    const meal={skill:'eat',item:'bread'};
    expect(await check([meal,{skill:'eat',item:'rotten_flesh'}])).toMatchObject({reason:'already_full',runningTaskId:71});
    for(const item of ['milk_bucket','golden_apple','honey_bottle','chorus_fruit']){
      expect((await check([meal,{skill:'eat',item}]))?.reason).not.toBe('already_full');
    }
    expect((await check([meal,{skill:'look',yaw:12,pitch:0}]))?.reason).not.toBe('already_full');
    for (const queue of ['append', 'afterCheckpoint']) {
      expect((await check([meal,meal],queue))?.reason).not.toBe('already_full');
    }
  }finally{exec.status=before;}
});

it('surfaces measured project context early in a stationary survey without hiding distinct reads or changing SDK data',async()=>{
  const {r,world}=fixture();
  const read=world.tools().find(t=>t.name==='mc_observe')!;
  const ctx={role:'main',log:r.host.log,turnId:'survey'};
  const hook=vi.fn(()=> 'Current measured work area, exact remaining output');
  Object.assign(world,{extensionProjectDecision:hook});
  const sample=(x:number,extra={})=>read.handler({mode:'sites',sites:[[x,64,0]],...extra},ctx) as Promise<any>;
  const first=await sample(1),second=await sample(2);
  expect(first.text).not.toContain('Current measured');
  expect(JSON.parse(second.text).project).toContain('Current measured');
  expect(second.data).not.toHaveProperty('project');
  expect(second.data.summary?.sites?.[0]?.at??JSON.parse(second.text).summary.sites[0].at).toEqual([2,64,0]);
  expect(second.feedback?.terminalNoRetry).not.toBe(true);
  expect(hook).toHaveBeenCalledTimes(1);
  const full=await sample(2,{detail:'full'});
  expect(full.text).not.toContain('Current measured');
  expect(hook).toHaveBeenCalledTimes(1);
});

it('counts a verified ascent to a 3D goal, never bobbing at a 2D arrival or suffering damage',()=>{
  const c=new TravelSummaryCadence();
  const steps=(dest:number[],ys:number[],hurt=false)=>ys.map((y,i)=>c.record(i*1000,hurt&&i===2?15:20,
      {task:1,step:0,dimension:'a',destination:dest,anchor:[0,y,1]}));
  expect(steps([0,80,0],[60,61,62])).toEqual([false,false,true]);
  expect(steps([0,0],[60,61,62])).toEqual([false,false,false]);
  expect(steps([0,80,0],[60,61,60,61])).not.toContain(true);
  c.reset();
  expect(steps([0,80,0],[60,61,62],true)).not.toContain(true);
});

it('full site surveys can include project evidence without changing the SDK observation',async()=>{
  const {r,world}=fixture();
  const read=world.tools().find(t=>t.name==='mc_observe')!;
  const ctx={role:'main',log:r.host.log,turnId:'complete-survey'};
  const hook=vi.fn(()=> 'Measured remaining output');
  Object.assign(world,{extensionProjectDecision:hook});
  const survey=(x:number)=>read.handler({mode:'sites',sites:[[x,64,0]],detail:'full'},ctx) as Promise<any>;
  expect((await survey(1)).text).not.toContain('Measured remaining');
  const second=await survey(2);
  expect(JSON.parse(second.text).project).toBe('Measured remaining output');
  expect(second.data).not.toHaveProperty('project');
  expect(second.data.sites[0].at).toEqual([2,64,0]);
  expect(second.meta.observation).toEqual(second.data.readout);
  expect(hook).toHaveBeenCalledTimes(1);
});

it('preserves the complete typed terrain fan on a moving detailed read',async()=>{
  const {r,world}=fixture(), tool=world.tools().find(t=>t.name==='mc_observe')!;
  r.bot.health=20;
  const args={mode:'rays',detail:'full',rays:[[0,0,16],[0,90,12],[0,-90,12]]};
  r.bot.entity.position=new Vec3(3,64,0);
  const fresh=await tool.handler(args,{role:'main',log:r.host.log}) as any;
  expect(fresh.data.readout).toEqual(fresh.meta.observation);
  expect(fresh.data).toMatchObject({kind:'rays',status:'complete',complete:true,unreadEntityIds:[],
    readout:{historical:false,scanComplete:true,remainingCount:0,continuationAvailable:false},frame:{feet:[3,64,0]}});
});

it.each(['1.21.1','1.21.11'])('counts a measured horizontal survey between fresh travel summaries without suppressing its result (%s)',async version=>{
  const {r,world}=fixture(version), tool=world.tools().find(t=>t.name==='mc_observe')!;
  const exec=(world as any).executor, real=exec.status.bind(exec);
  let task=13;
  r.bot.health=20;
  exec.status=()=>({...real(),running:{skill:'goto',id:task,stepIndex:0,travel:{destination:[180,0],dimension:'minecraft:overworld'}}});
  const fan={mode:'rays',rays:[[0,0,32],[-30,0,24],[30,0,24],[0,90,24],[0,-90,24]]};
  let x=0;
  const scan=async(args:Record<string,unknown>={})=>{
    r.bot.entity.position=new Vec3(x+=3,64,0);
    return await tool.handler({mode:'summary',...args},{role:'main',log:r.host.log}) as any;
  };
  try {
    expect((await scan()).data.summaryPoll).toBeUndefined();
    const fresh=await scan(fan);
    expect(fresh.data).toMatchObject({mode:'rays',changed:true,summary:{checked:5,entityHits:0,unknownRays:0}});
    expect(fresh.data.readout).toEqual(fresh.meta.observation);
    expect(fresh.data.summaryPoll).toBeUndefined();
    expect((await scan()).data.summaryPoll).toBe('advancing_travel');
    for (const probe of [{mode:'rays',rays:[[0,0,12]]},{...fan,detail:'full'},{mode:'rays',rays:[[0,0,22],[90,0,22],[-90,0,22]]}]) {
      task++;
      await scan();await scan(probe);
      expect((await scan()).data.summaryPoll).toBeUndefined();
    }
    task++;await scan();await scan(fan);task++;
    expect((await scan()).data.summaryPoll).toBeUndefined();
    await scan(fan); r.bot.health=17;
    expect((await scan()).data.summaryPoll).toBeUndefined();
    task++;await scan(); await scan();
    expect((await scan(fan)).data.summaryPoll).toBeUndefined();
  } finally {exec.status=real;}
});
