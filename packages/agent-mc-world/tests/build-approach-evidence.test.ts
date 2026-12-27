import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { afterEach, expect, it, vi } from 'vitest';
import { skillBuild } from '../core/skills-build.ts';
import { Aborted, SkillBlocked, type SkillContext } from '../core/skill-context.ts';
import { precheckStep } from '../core/precheck.ts';
import { gotoGoal } from '../core/travel.ts';

vi.mock('../core/travel.ts', async original => ({ ...await original<typeof import('../core/travel.ts')>(), gotoGoal: vi.fn() }));
const require = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
function rig(material = 'dirt', version = '1.21.1') {
  const registry = require('prismarine-registry')(version);
  const Block = require('prismarine-block')(registry);
  const blocks = new Map<string, any>();
  const set = (p: Vec3, name: string, props: Record<string,string> = {}) => {
    const b = Block.fromProperties(registry.blocksByName[name].id, props); b.position = p;
    blocks.set(p.toString(), b); return b;
  };
  const at = (p: Vec3) => blocks.get(p.toString()) ?? (() => {
    const b = Block.fromProperties(registry.blocksByName.air.id, {}); b.position = p; return b;
  })();
  const target = new Vec3(0, 96, 0); set(target.offset(0, -1, 0), 'dirt');
  const item = { name: material, type: registry.itemsByName[material].id, count: 10 };
  const bot = Object.assign(new EventEmitter(), {
    registry, entity: { id: 1, position: new Vec3(.5, 70, 2.5), onGround: true, height: 1.8, width: .6 },
    game: { dimension: 'overworld' }, heldItem: item, inventory: { items: () => [item] },
    blockAt: at, world: { getBlock: at }, setControlState: vi.fn(), lookAt: vi.fn(async () => undefined),
    placeBlock: vi.fn(async (ref: any, face: Vec3) => { set(ref.position.plus(face), material); item.count--; }),
  }) as unknown as Bot;
  const ctx = { aborted: () => false, taskId: 1, partial: vi.fn() } as unknown as SkillContext;
  return { bot, ctx, target, set, item };
}
afterEach(() => { vi.useRealTimers(); vi.mocked(gotoGoal).mockReset(); });

it.each(['1.21.1', '1.21.11'])('does not budget one bed per target cell in a %s trial', async version=>{
  const r=rig('white_bed',version);
  r.item.count=1;
  const text=await skillBuild(r.bot,{skill:'build',material:'white_bed',dryRun:true,anchors:[[1,70,0],[1,70,-1]]},r.ctx);
  expect(text).toContain('一张床占两格');
  expect(text).not.toContain('差 1');
  expect(r.bot.placeBlock).not.toHaveBeenCalled();
  const separate=await skillBuild(r.bot,{skill:'build',material:'white_bed',dryRun:true,anchors:[[1,70,0],[1,70,-2]]},r.ctx);
  expect(separate).toContain('差 1');
});

it.each(['paired', 'delayed', 'other-direction', 'missing', 'same-part', 'wrong-color', 'wrong-facing'] as const)(
  'reads the bed footprint separately from the two requested cells (%s)',async mode=>{
    vi.useFakeTimers();
    const r=rig('white_bed',mode==='paired' ? '1.21.1' : '1.21.11');
    const anchors:[number,number,number][]=[[1,70,0],[1,70,-1]];
    for(const z of [0,-1]) for(const x of [1,2]) r.set(new Vec3(x,69,z),'stone');
    r.item.count=mode==='missing'?2:1;
    r.bot.inventory.items=()=>r.item.count>0 ? [r.item as any] : [];
    vi.mocked(r.bot.placeBlock).mockImplementation(async (ref, face)=>{
      const base=ref.position.plus(face);
      expect(r.bot.placeBlock).toHaveBeenCalledTimes(1);
      const dir=mode==='other-direction'?'east':base.z===0?'north':'south';
      const head=dir==='east'?base.offset(1,0,0):base.offset(0,0,base.z===0?-1:1);
      r.set(base,'white_bed',{part:'foot',facing:dir});
      const companion=()=>r.set(head,mode==='wrong-color'?'red_bed':'white_bed',
        {part:mode==='same-part'?'foot':'head',facing:mode==='wrong-facing'?'west':dir});
      if(mode==='delayed') setTimeout(companion,50);
      else if(mode!=='missing') companion();
      r.item.count--;
    });
    const record=vi.fn();
    const run=skillBuild(r.bot,{skill:'build',material:'white_bed',anchors},{...r.ctx,recordObservation:record});
    await vi.runAllTimersAsync();
    const text=await run;
    expect(r.bot.placeBlock).toHaveBeenCalledTimes(1);
    if(mode==='paired'||mode==='delayed'){
      expect(text).toContain('一张床');
      expect(text).toContain('新增2格，未确认0格');
      expect(record.mock.lastCall?.[0]).toMatchObject({placedCells:2,requestedCells:2,unconfirmedCells:0});
      expect(r.ctx.partial).not.toHaveBeenCalled();
    }else{
      expect(record.mock.lastCall?.[0]).toMatchObject({placedCells:1,requestedCells:2,unconfirmedCells:1});
      const note=vi.mocked(r.ctx.partial!).mock.lastCall?.[0];
      expect(note).toContain(mode==='other-direction'?'床头在目标外':'床头未核实');
      expect(note).not.toContain('还差 1 处没放上');
      if(mode!=='other-direction') expect(note).not.toContain('已核实一张床');
    }
  },
);


it('does not credit a delayed bed half after the action is cancelled', async () => {
  vi.useFakeTimers();
  const r=rig('red_bed','1.21.11');
  const record=vi.fn();
  const receipt=new Set<string>();
  let stopped=false;
  r.set(new Vec3(1,69,0),'stone');
  r.set(new Vec3(1,69,-1),'stone');
  vi.mocked(r.bot.placeBlock).mockImplementation(async(ref,face)=>{
    const base=ref.position.plus(face);
    const facing=base.z===0?'north':'south';
    r.set(base,'red_bed',{part:'foot',facing});
    setTimeout(()=>{
      stopped=true;
      r.set(base.offset(0,0,base.z===0?-1:1),'red_bed',{part:'head',facing});
    },25);
  });
  const outcome=skillBuild(r.bot,{skill:'build',material:'red_bed',anchors:[[1,70,0],[1,70,-1]]},
    {...r.ctx,aborted:()=>stopped,manualBuildCells:receipt,recordObservation:record}).catch(error=>error);
  await vi.runAllTimersAsync();
  expect(await outcome).toBeInstanceOf(Aborted);
  expect(r.bot.placeBlock).toHaveBeenCalledTimes(1);
  expect(receipt.size).toBeLessThan(2);
  expect(record.mock.calls.some(([o])=>o.placedCells===2)).toBe(false);
});

it('preserves the failed approach and measured height without claiming a target placement was sent', async () => {
  const r = rig();
  vi.mocked(gotoGoal).mockRejectedValue(new SkillBlocked('path needs an unsupported two-block rise'));
  const error = await skillBuild(r.bot, { skill: 'build', anchors: [[0, 96, 0]], material: 'dirt' }, r.ctx).catch(e => e);
  expect(error).toBeInstanceOf(SkillBlocked);
  expect(error.source).toBe('local');
  expect(error.message).toContain('path needs an unsupported two-block rise');
  expect(error.message).toContain('尚未发出对该目标的放置');
  expect(error.message).toContain('(0, 70, 2)');
  expect(error.message).toContain('高 26 格');
  expect(error.message).not.toContain('可用参照面未确认放置成功');
  expect(r.bot.placeBlock).not.toHaveBeenCalled();
  expect(r.item.count).toBe(10);
});

it('keeps a failed approach local to its cell and still completes a different reachable placement', async () => {
  vi.useFakeTimers(); const r = rig();
  r.set(new Vec3(1, 69, 0), 'dirt');
  vi.mocked(gotoGoal).mockRejectedValue(new Error('no route to the high cell'));
  const result = skillBuild(r.bot, { skill: 'build', anchors: [[0, 96, 0], [1, 70, 0]], material: 'dirt' }, r.ctx);
  await vi.runAllTimersAsync();
  const text = await result;
  expect(text).toContain('放上了 1/2');
  expect(text).toContain('no route to the high cell');
  expect(r.bot.placeBlock).toHaveBeenCalledTimes(1);
  expect(r.bot.blockAt(new Vec3(1, 70, 0))?.name).toBe('dirt');
  expect(r.bot.blockAt(r.target)?.name).toBe('air');
  expect(r.ctx.partial).toHaveBeenCalled();
});

it('propagates cancellation instead of reporting it as a failed placement', async () => {
  const r = rig(); const abort = new Aborted(); vi.mocked(gotoGoal).mockRejectedValue(abort);
  await expect(skillBuild(r.bot, { skill: 'build', anchors: [[0, 96, 0]], material: 'dirt' }, r.ctx)).rejects.toBe(abort);
  expect(r.bot.placeBlock).not.toHaveBeenCalled();
});

it.each(['throws-before-write', 'socket-closed', 'unrelated-face'] as const)(
  'does not attribute %s to a sent placement or server refusal', async mode => {
    const r = rig();
    r.set(new Vec3(1, 69, 0), 'dirt');
    const client = Object.assign(new EventEmitter(), { write: vi.fn(), serializer: { writable: mode !== 'socket-closed' } });
    Object.assign(r.bot, { _client: client });
    vi.mocked(r.bot.placeBlock).mockImplementation(async () => {
      if (mode !== 'throws-before-write') {
        client.write('block_place', { location: new Vec3(1, 69, 0), direction: mode === 'unrelated-face' ? 0 : 1, hand: 0 });
      }
      throw new Error('Native place call did not establish the target block');
    });
    const error = await skillBuild(r.bot, { skill: 'build', anchors: [[1, 70, 0]], material: 'dirt', face: 'up' }, r.ctx)
      .catch(e => e);
    expect(error).toMatchObject({ source: 'local' });
    expect(error.message).toContain('未观察到目标放置发包');
    expect(error.message).not.toContain('已发送放置');
  },
);

it('front-loads already correct, new and unresolved counts before a long per-cell list',async()=>{
  vi.useFakeTimers(); const r=rig();
  const anchors:[number,number,number][]=[];
  for(let x=-1;x<=1;x++)for(let z=-2;z<=0;z++){
    anchors.push([x,70,z]);
    r.set(new Vec3(x,69,z),'stone');
    if(x!==0||z===-2)r.set(new Vec3(x,70,z),'dirt');
  }
  const record=vi.fn();
  const run=skillBuild(r.bot,{skill:'build',anchors,material:'dirt'}, {...r.ctx,recordObservation:record});
  await vi.runAllTimersAsync();
  const text=await run;
  expect(text.slice(0,96)).toContain('已有7格，新增2格，未确认0格');
  expect(record.mock.lastCall?.[0]).toMatchObject({placedCells:2,alreadyCells:7,requestedCells:9,unconfirmedCells:0});
  expect(r.bot.placeBlock).toHaveBeenCalledTimes(2);
  expect(r.ctx.partial).not.toHaveBeenCalled();
});

it.each(['occupied','unknown'] as const)('keeps a mixed %s cell out of completion when all other placements succeeded',async problem=>{
  vi.useFakeTimers(); const r=rig();
  const at=new Vec3(-1,70,0);
  r.set(at,'bedrock');r.set(new Vec3(1,69,0),'stone');
  if(problem==='unknown'){
    const blockAt=r.bot.blockAt.bind(r.bot);
    r.bot.blockAt=(p:Vec3)=>p.equals(at)?null:blockAt(p);
  }
  const record=vi.fn();
  const run=skillBuild(r.bot,{skill:'build',anchors:[[-1,70,0],[1,70,0]],material:'dirt'},{...r.ctx,recordObservation:record});
  await vi.runAllTimersAsync();
  const text=await run;
  expect(text.slice(0,96)).toContain('已有0格，新增1格，未确认1格');
  expect(record.mock.lastCall?.[0]).toMatchObject({placedCells:1,alreadyCells:0,requestedCells:2,unconfirmedCells:1});
  expect(r.ctx.partial).toHaveBeenCalledWith(expect.stringContaining(problem==='unknown'?'未加载':'占格'));
  expect(r.bot.placeBlock).toHaveBeenCalledTimes(1);
});

it.each(['air', 'cave_air', 'water', 'leaf_litter'])(
  'does not walk, dig or click a side face to float litter above %s', async below => {
    const material = 'leaf_litter';
    const r = rig(material, '1.21.11');
    const floor = new Vec3(1, 69, 0);
    r.set(floor, below);
    r.set(new Vec3(2, 70, 0), 'stone');
    r.bot.dig = vi.fn();
    const step = { skill: 'build' as const, material, anchors: [[1, 70, 0] as [number, number, number]] };
    const trial = await skillBuild(r.bot, { ...step, dryRun: true }, r.ctx);
    expect(trial).toContain('完整顶面');
    const error = await skillBuild(r.bot, step, r.ctx).catch(e => e);
    expect(error).toMatchObject({ code: 'target-not-ready', source: 'local' });
    expect(error.message).toContain('实心材料');
    expect(error.message).not.toMatch(/缓存|服务端拒绝|[0-9]+ 秒/);
    expect(r.bot.placeBlock).not.toHaveBeenCalled();
    expect(r.bot.dig).not.toHaveBeenCalled();
    expect(gotoGoal).not.toHaveBeenCalled();
    expect(r.item.count).toBe(10);
  },
);

it('keeps supported spots and sends measured stock and deficit through the partial-only event', async () => {
  vi.useFakeTimers();
  const r = rig('leaf_litter', '1.21.11');
  r.set(new Vec3(1, 69, 0), 'stone');
  r.set(new Vec3(-1, 69, 0), 'leaf_litter');
  r.set(new Vec3(-2, 70, 0), 'stone');
  r.set(new Vec3(0, 70, 0), 'leaf_litter');
  r.set(new Vec3(0, 69, 0), 'stone');
  const record = vi.fn();
  const work = skillBuild(r.bot, { skill: 'build', material: 'leaf_litter', shape: 'line',
    anchors: [[-1, 70, 0], [1, 70, 0]] }, { ...r.ctx, recordObservation: record });
  await vi.runAllTimersAsync();
  const result = await work;
  const [gap] = vi.mocked(r.ctx.partial!).mock.lastCall!;
  for (const note of [gap, result]) {
    expect(note).toContain('已有1格，新增1格，未确认1格');
    expect(note).toContain('完整顶面');
    expect(note).toContain('包里还有 9 个');
  }
  expect(record.mock.lastCall?.[0]).toMatchObject({ placedCells: 1, alreadyCells: 1, unconfirmedCells: 1 });
  expect(r.bot.placeBlock).toHaveBeenCalledTimes(1);
  expect(r.bot.blockAt(new Vec3(-1, 70, 0))?.name).toBe('air');
  // A real support added afterwards is enough. No negative placement cache.
  r.set(new Vec3(-1, 69, 0), 'stone');
  const retry = skillBuild(r.bot, { skill: 'build', material: 'leaf_litter', anchors: [[-1, 70, 0]] }, r.ctx);
  await vi.runAllTimersAsync();
  await expect(retry).resolves.toContain('包里还有 8 个');
  expect(r.bot.placeBlock).toHaveBeenCalledTimes(2);
});

it('rechecks a disappearing floor at the packet boundary, including blueprint work', async () => {
  const r = rig('leaf_litter', '1.21.11');
  const floor = new Vec3(1, 69, 0);
  r.set(floor, 'stone');
  const send = vi.fn();
  const client = { write: send, serializer: { writable: true } };
  Object.assign(r.bot, { _client: client });
  vi.mocked(r.bot.placeBlock).mockImplementation(async () => {
    r.set(floor, 'air');
    client.write('block_place', { location: floor, direction: 1, hand: 0 });
  });
  const step = { skill: 'build' as const, material: 'leaf_litter', anchors: [[1, 70, 0] as [number, number, number]] };
  await expect(skillBuild(r.bot, step, r.ctx, undefined, { inBlueprint: true }))
    .rejects.toMatchObject({ code: 'target-not-ready', source: 'local' });
  expect(r.bot.placeBlock).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
  expect(r.item.count).toBe(10);
});

it('does not diagnose unloaded support as air or make a temporary bridge for a decoration', async () => {
  const r = rig('leaf_litter', '1.21.11');
  const below = new Vec3(1, 69, 0);
  const at = r.bot.blockAt.bind(r.bot);
  r.bot.blockAt = (p: Vec3) => p.equals(below) ? null : at(p);
  r.set(new Vec3(2, 70, 0), 'stone');
  const error = await skillBuild(r.bot, { skill: 'build', material: 'leaf_litter', anchors: [[1, 70, 0]] },
    r.ctx, undefined, { inBlueprint: true }).catch(e => e);
  expect(error.message).toContain('下方未加载');
  expect(error.message).not.toContain('空气');
  expect(gotoGoal).not.toHaveBeenCalled();
  expect(r.bot.placeBlock).not.toHaveBeenCalled();
});

it('does not reserve floor cover for impossible targets or override a valid sibling', () => {
  const r = rig('leaf_litter', '1.21.11');
  const cells = [new Vec3(-1, 70, 0), new Vec3(1, 70, 0)];
  const deps = { resolve: () => null, cellsOf: () => cells, blockAt: ({ x, y, z }: { x: number; y: number; z: number }) => r.bot.blockAt(new Vec3(x, y, z)) };
  const check = () => precheckStep(r.bot, {
    skill: 'build', material: 'leaf_litter', anchors: [[-1, 70, 0], [1, 70, 0]],
  }, deps);
  r.item.count = 1;
  expect(check()).toMatchObject({ level: 'hard', rule: 'build.missingSupport' });
  r.set(new Vec3(1, 69, 0), 'stone');
  expect(check()).toMatchObject({ level: 'soft', rule: 'build.missingSupport' });
  r.set(new Vec3(-1, 69, 0), 'stone');
  expect(check()).toMatchObject({ level: 'hard', rule: 'build.short' });
  r.item.count = 2;
  expect(check()).toBeNull();
});
