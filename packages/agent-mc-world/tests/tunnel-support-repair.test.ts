import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { Executor, type TaskReport } from '../core/executor.ts';
import { parseSteps, type SkillCall } from '../core/skills.ts';
import { SkillBlocked, type SkillContext } from '../core/skill-context.ts';
import { skillTunnel } from '../core/skills-dig.ts';
import { Upkeep } from '../core/placement.ts';
import { PlacementRetryDeferred } from '../core/placement-miss-state.ts';

// Keep the executor, dependency gates and tunnel's physical checks real. Only
// replace placement/movement transport so the test controls server confirmation.
vi.mock('../core/skills-build.ts', async original => ({
  ...await original<typeof import('../core/skills-build.ts')>(),
  skillBuild: async (bot: Bot, call: SkillCall) => (bot as any).confirmBuild(call),
}));
vi.mock('../core/travel.ts', async original => ({
  ...await original<typeof import('../core/travel.ts')>(),
  gotoGoal: async (bot: Bot, goal: { x: number; y: number; z: number }) => {
    (bot as any).moves.push([goal.x, goal.y, goal.z]);
    bot.entity.position = new Vec3(goal.x + .5, goal.y, goal.z + .5);
  },
}));

const require = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const registry = require('minecraft-data')('1.21.1');
const repair: SkillCall = { skill: 'build', material: 'netherrack', anchors: [[1, 63, 0]] };
const tunnel: SkillCall = { skill: 'tunnel', at: [3, 64, 0] };

function rig(mode: 'confirmed' | 'failed' | 'unconfirmed' = 'confirmed') {
  let id = 0, stock = 1; const reports: TaskReport[] = [], cells = new Map<string, string>();
  cells.set('1,63,0', 'air');
  const key = (p: { x: number; y: number; z: number }) => `${p.x},${p.y},${p.z}`;
  const bot = Object.assign(new EventEmitter(), {
    registry, entity: { id: 1, position: new Vec3(.5, 64, .5), onGround: true },
    game: { dimension: 'overworld' }, health: 20, food: 20, entities: {}, players: {},
    inventory: { items: () => stock ? [{ name: 'netherrack', count: stock, type: registry.itemsByName.netherrack.id }] : [],
      slots: Array(46).fill(null) }, currentWindow: null, moves: [] as number[][],
    blockAt: (position: Vec3) => {
      const name = cells.get(key(position)) ?? (position.y < 64 ? 'stone' : 'air');
      return { name, type: registry.blocksByName[name].id, stateId: registry.blocksByName[name].defaultState,
        position, boundingBox: registry.blocksByName[name].boundingBox, getProperties: () => ({}) };
    },
    confirmBuild: vi.fn(async (call: Extract<SkillCall, { skill: 'build' }>) => {
      if (call.dryRun) return 'preview only';
      stock = 0;
      if (mode === 'failed') throw new SkillBlocked('server rejected placement');
      if (!('material' in call) || !registry.blocksByName[call.material]) throw new SkillBlocked('unknown material');
      if (mode === 'confirmed' && 'anchors' in call) for (const at of call.anchors) cells.set(at.join(','), call.material);
      return 'placement call returned';
    }),
    dig: vi.fn(), equip: vi.fn(), placeBlock: vi.fn(), setControlState: vi.fn(),
    pathfinder: { stop: vi.fn(), setGoal: vi.fn(), goto: vi.fn() },
  }) as unknown as Bot & { confirmBuild: ReturnType<typeof vi.fn>; moves: number[][] };
  const log = { child() { return this; }, info() {}, warn() {}, error() {}, debug() {}, trace() {}, emit() {} };
  const exec = new Executor({ getBot: () => bot, report: r => reports.push(r), log: log as never,
    nextId: () => ++id, fleeHealth: () => 0 });
  const stops = [{ at: Date.now(), dimension: 'overworld', cell: { x: 1, y: 64, z: 0 } }];
  Object.assign(exec, { tunnelSupportStops: stops });
  return { exec, bot, cells, reports, stops };
}

it.each(['unconfirmed', 'reference-disappears', 'no-reference', 'deferred', 'denied'] as const)(
  'reports the actual support placement path: %s', async mode => {
    const r = rig();
    const cell = { x: -63, y: 81, z: -78 };
    const support = '-63,80,-78';
    if (mode !== 'no-reference') r.cells.set(support, 'stone');
    const placement = vi.mocked(r.bot.placeBlock).mockImplementation(async () => {
      if (mode === 'denied') throw new SkillBlocked('服务端保护预检 deny', [], 'server');
      if (mode === 'deferred') throw new PlacementRetryDeferred(cell, 100, 900);
      if (mode === 'reference-disappears') r.cells.delete(support);
      throw new Error('Timed out waiting for block update');
    });
    const finish = vi.fn();
    const ctx = { aborted: () => false, escape: { active: false }, policy: { get: () => ({ scaffold: ['netherrack'] }) },
      permitResourcePlacement: () => ({ ok: true, finish }) } as unknown as SkillContext;
    const upkeep = new Upkeep(r.bot, ctx);
    try {
      if (mode === 'denied') {
        await expect(upkeep.footing(cell)).rejects.toThrow('服务端保护预检 deny');
      } else {
        expect(await upkeep.footing(cell, '试算直塔')).toBe(false);
        const reason = upkeep.why('footing');
        expect(reason.includes('试算直塔')).toBe(mode === 'no-reference');
        if (mode === 'no-reference') expect(reason).toMatch(/放置时没有可贴的实心面，本次未发包/);
        else if (mode === 'deferred') expect(reason).toContain('同场景失败缓存');
        else expect(reason).toMatch(/填充 \(-63, 81, -78\).*未确认放置成功.*回读：air/);
      }
      expect(placement).toHaveBeenCalledTimes(mode === 'no-reference' ? 0 : 1);
      expect(finish).toHaveBeenCalledWith(false);
    } finally { r.exec.shutdown(); }
  },
);

afterEach(() => vi.useRealTimers());

it.each(['deny','unknown','cached','transient'] as const)('keeps a tower placement outcome distinct: %s', async mode => {
  const r=rig();
  const ctx={aborted:()=>false, escape:{active:false}, policy:{get:()=>({scaffold:['netherrack']})}} as SkillContext;
  Object.assign(r.bot,{lookAt:vi.fn()});
  vi.mocked(r.bot.setControlState).mockImplementation((key,on)=>{
    if(key==='jump')r.bot.entity.position.y=on?65.2:64;
  });
  const block=mode==='cached' ? new PlacementRetryDeferred({x:0,y:64,z:0},100,900)
    : new SkillBlocked(`服务端放置保护预检 ${mode}: (0, 64, 0) fixture`, [], 'server');
  const place=vi.mocked(r.bot.placeBlock);
  try {
    if(mode==='transient'){
      place.mockRejectedValueOnce(new Error('timing')).mockImplementationOnce(async()=>{r.cells.set('0,64,0','netherrack');});
      await expect(new Upkeep(r.bot,ctx).climb()).resolves.toBe(true);
      expect(place).toHaveBeenCalledTimes(2);
    }else{
      place.mockRejectedValue(block);
      const attempt=new Upkeep(r.bot,ctx).climb();
      if(mode==='cached')await expect(attempt).rejects.toMatchObject({message:block.message,source:'local',code:'placement-retry-cached'});
      else await expect(attempt).rejects.toBe(block);
      expect(place).toHaveBeenCalledTimes(1);
    }
    expect(r.bot.setControlState).toHaveBeenLastCalledWith('jump',false);
  } finally { r.exec.shutdown(); }
});

it.each([{rise:16,spiral:true},{rise:12,spiral:false}])('reports the shared stock gate for a $rise-block climb without dispatching a placement', async ({rise,spiral}) => {
  const r = rig();
  const ctx = {aborted:()=>false, escape:{active:false},
    policy:{get:()=>({scaffold:['netherrack','cobblestone']})}} as SkillContext;
  vi.spyOn(r.bot.inventory,'items').mockReturnValue([]);
  try {
    const result = skillTunnel(r.bot,{skill:'tunnel',at:[0,64+rise,0],spiral},ctx);
    await expect(result).rejects.toThrow('若材料在随身容器里，先开容器并取到随身槽再用');
    await expect(result).rejects.not.toThrow('直塔');
    expect(r.bot.placeBlock).not.toHaveBeenCalled();
    expect(r.bot.equip).not.toHaveBeenCalled();
    expect(r.bot.moves).toEqual([]);
  } finally { r.exec.shutdown(); }
});

it('previews the actual rising diagonal step and its lower floor before taking a step', async () => {
  const r = rig();
  const ctx = { aborted: () => false, escape: { active: false } } as SkillContext;
  const call = { skill: 'tunnel' as const, at: [-2, 65, -2] as [number, number, number] };
  try {
    const preview = await skillTunnel(r.bot, { ...call, dryRun: true }, ctx);
    expect(preview).toContain('终点 (-2, 65, -2)');
    expect(preview).toContain('4 个落脚点中，1 处脚下已有支撑');
    expect(preview).toContain('第2步预定脚格 (-1, 65, -1)，支撑格 (-1, 64, -1) 是空气');
    expect(preview).toContain('再下一格 (-1, 63, -1) 是石头');
    expect(preview).toContain('垫脚名单里的方块包里都没有');
    expect(r.bot.moves).toEqual([]);
    expect(r.bot.dig).not.toHaveBeenCalled();
    expect(r.bot.placeBlock).not.toHaveBeenCalled();

    await expect(skillTunnel(r.bot, call, ctx)).rejects.toThrow('前面 (-1, 65, -1) 脚下悬空');
    expect(r.bot.moves).toEqual([[-1, 64, 0]]);
  } finally { r.exec.shutdown(); }
});

it('separates liquid and unread support from a material gap and queries only preview permissions', async () => {
  const r = rig();
  r.cells.set('2,63,0', 'lava');
  const read = r.bot.blockAt.bind(r.bot);
  vi.spyOn(r.bot, 'blockAt').mockImplementation(at => at.equals(new Vec3(3, 63, 0)) ? null : read(at));
  const items = [{ name: 'dirt', count: 2, type: registry.itemsByName.dirt.id }] as ReturnType<Bot['inventory']['items']>;
  vi.spyOn(r.bot.inventory, 'items').mockReturnValue(items);
  const previewResourcePlacement = vi.fn(() => ({ ok: false, reason: '测试材料已预留' }));
  const permitResourcePlacement = vi.fn();
  const ctx = { aborted: () => false, previewResourcePlacement, permitResourcePlacement } as unknown as SkillContext;
  try {
    const call = { ...tunnel, dryRun: true } as Extract<SkillCall, { skill: 'tunnel' }>;
    const preview = await skillTunnel(r.bot, call, ctx);
    expect(preview).toContain('1 处缺支撑');
    expect(preview).toContain('测试材料已预留');
    expect(preview).toContain('1 处脚下为液体，首处在第2步 (2, 63, 0)');
    expect(preview).toContain('1 处支撑格未读到，首处在第3步 (3, 63, 0)');
    expect(previewResourcePlacement).toHaveBeenCalledOnce();
    previewResourcePlacement.mockReturnValue({ ok: true, reason: '' });
    const stocked = await skillTunnel(r.bot, call, ctx);
    expect(stocked).toContain('当前可选垫材泥土，背包有 2 块');
    expect(permitResourcePlacement).not.toHaveBeenCalled();
    expect(r.bot.placeBlock).not.toHaveBeenCalled();
    expect(r.bot.equip).not.toHaveBeenCalled();
    expect(r.bot.moves).toEqual([]);
  } finally { r.exec.shutdown(); }
});

it('keeps support behind an opaque wall unknown even when the chunk contains lava', async () => {
  const r = rig();
  for (let y = 63; y <= 67; y++) for (let z = -1; z <= 1; z++) r.cells.set(`1,${y},${z}`, 'stone');
  r.cells.set('3,63,0', 'lava');
  try {
    const preview = await skillTunnel(r.bot, { skill: 'tunnel', at: [3, 64, 0], dryRun: true },
      { aborted: () => false } as SkillContext);
    expect(preview).toContain('支撑格未读到');
    expect(preview).not.toContain('处脚下为液体');
  } finally { r.exec.shutdown(); }
});

it('admits repair then tunnel without declaring a planned support already repaired', async () => {
  vi.useFakeTimers(); const r = rig();
  try {
    expect(r.exec.submitDetailed([repair, { ...tunnel, needs: [1] }], 'append').accepted).toBe(true);
    expect((r.exec as any).tunnelSupportStops).toEqual(r.stops);
    await vi.runAllTimersAsync();
    expect(r.bot.confirmBuild).toHaveBeenCalledOnce();
    expect(r.cells.get('1,63,0')).toBe('netherrack');
    expect(r.bot.moves).toContainEqual([3, 64, 0]);
    expect(r.reports.find(r => r.kind === 'done')?.steps?.map(s => s.outcome)).toEqual(['ok', 'ok']);
  } finally { r.exec.shutdown(); }
});

it('keeps dependency failure from moving onto an unconfirmed repair', async () => {
  vi.useFakeTimers(); const r = rig('failed');
  try {
    expect(r.exec.submitDetailed([repair, { ...tunnel, needs: [1] }], 'append').accepted).toBe(true);
    await vi.runAllTimersAsync();
    expect(r.reports.find(r => r.kind === 'blocked')?.steps?.map(s => s.outcome)).toEqual(['fail', 'skip']);
    expect(r.bot.moves).toEqual([]);
    expect(r.cells.get('1,63,0')).toBe('air');
  } finally { r.exec.shutdown(); }
});

it('rechecks actual footing even when a preceding placement returns without a dependency', async () => {
  vi.useFakeTimers(); const r = rig('unconfirmed');
  try {
    expect(r.exec.submitDetailed([repair, tunnel], 'append').accepted).toBe(true);
    await vi.runAllTimersAsync();
    expect(r.bot.moves).toEqual([]);
    expect(r.cells.get('1,63,0')).toBe('air');
    expect(r.reports.find(r => r.kind === 'blocked')?.steps?.at(-1)).toMatchObject({ outcome: 'fail',
      why: expect.stringContaining('脚下悬空') });
  } finally { r.exec.shutdown(); }
});

it.each([
  ['no repair', []],
  ['preview only', [{ ...repair, dryRun: true }]],
  ['different cell', [{ skill: 'build', material: 'netherrack', anchors: [[1, 62, 0]] }]],
  ['non-support material', [{ skill: 'build', material: 'torch', anchors: [[1, 63, 0]] }]],
  ['unknown material', [{ skill: 'build', material: 'unknown_block', anchors: [[1, 63, 0]] }]],
] as [string, SkillCall[]][])('admits %s with history while execution still checks actual support', async (_name, prefix) => {
  vi.useFakeTimers();
  const r = rig();
  try {
    r.exec.submitDetailed([{ skill: 'wait', ticks: 100 }], 'append');
    const before = r.exec.status();
    const result = r.exec.submitDetailed([...prefix, tunnel], 'append');
    expect(result.accepted).toBe(true);
    expect(r.exec.status().running?.id).toBe(before.running?.id);
    await vi.runAllTimersAsync();
    expect(r.bot.moves).toEqual([]);
    expect(r.reports.at(-1)?.kind).toBe('blocked');
  } finally { r.exec.shutdown(); }
});

it('a later repair cannot make an earlier unsupported crossing succeed', async () => {
  vi.useFakeTimers();
  const r = rig();
  try {
    expect(r.exec.submitDetailed([tunnel, repair], 'append').accepted).toBe(true);
    await vi.runAllTimersAsync();
    expect(r.bot.moves).toEqual([]);
    expect(r.reports.at(-1)?.steps?.[0].outcome).toBe('fail');
  } finally { r.exec.shutdown(); }
});

it.each([
  { skill: 'build', material: 'netherrack', anchors: [[1, 63, 0], [1, 62, 0]] },
  { skill: 'build', material: 'netherrack', shape: 'line', anchors: [[1, 62, 0], [1, 63, 0]] },
  { skill: 'build', material: 'netherrack', on: [{ at: [1, 62, 0], face: 'up' }] },
] as SkillCall[])('recognizes the actual build footprint after an earlier waypoint: %j', planned => {
  const r = rig();
  try {
    expect(r.exec.submitDetailed([
      { skill: 'goto', at: [-1, 64, 0] }, { ...planned, needs: [1] }, { ...tunnel, needs: [2] },
    ], 'append').accepted).toBe(true);
    expect((r.exec as any).tunnelSupportStops).toEqual(r.stops);
  } finally { r.exec.shutdown(); }
});

// A single-use mining decision is separate from having a way to get back out.
// The block currently in reach is real, nothing beyond the face is inspected.
it.each([
  {rise:10,tool:'hand'}, {rise:-10,tool:'hand'}, {rise:5,tool:undefined},
])('checks return material before breaking a non-yielding shaft face ($rise, $tool)', async ({rise,tool}) => {
  const r = rig();
  const ctx = { aborted:()=>false, escape:{active:false},
    policy:{ get:()=>({scaffold:['netherrack']}) } } as SkillContext;
  r.cells.set('0,66,0','deepslate');
  vi.spyOn(r.bot.inventory,'items').mockReturnValue([]);
  r.bot.canDigBlock = () => true;
  r.bot.digTime = () => 15_000;
  vi.mocked(r.bot.dig).mockRejectedValue(new Error('dig-dispatched'));
  try {
    const result = skillTunnel(r.bot,{skill:'tunnel',at:[0,64+rise,0],tool},ctx);
    await expect(result).rejects.toMatchObject({ code:'resource-unavailable',
      decision:{ completed:0, remaining: Math.abs(rise), retryable:false },
      message:expect.stringMatching(/垫脚.+mc_escape/),
    });
    expect(r.bot.dig).not.toHaveBeenCalled();
    expect(r.bot.equip).not.toHaveBeenCalled();
    expect(r.bot.placeBlock).not.toHaveBeenCalled();
  } finally { r.exec.shutdown(); }
});

it.each(['one-step','escape','stock','harvestable'] as const)('leaves the normal shaft path available for %s', async mode => {
  const r=rig();
  const ctx={aborted:()=>false,escape:{active:mode==='escape'},
    policy:{get:()=>({scaffold:['netherrack']})}} as SkillContext;
  if(mode!=='stock') vi.spyOn(r.bot.inventory,'items').mockReturnValue([]);
  if(mode==='harvestable') r.cells.set('0,63,0','dirt');
  r.bot.canDigBlock = () => true;
  r.bot.digTime = () => 15_000;
  const gate = new Error('dig-dispatched');
  vi.mocked(r.bot.dig).mockRejectedValue(gate);
  try {
    const result=skillTunnel(r.bot,{skill:'tunnel',at:[0,mode==='one-step'?63:61,0],tool:'hand'},ctx);
    await expect(result).rejects.toThrow('dig-dispatched');
    expect(r.bot.dig).toHaveBeenCalledOnce();
  } finally {r.exec.shutdown();}
});

/** Simulate actual removal, including canHarvest. Movement still has to finish
 * at the next foot position before another cross section becomes reachable. */
function bore(stock: Record<string, number> = { cobblestone: 96, stick: 8, oak_planks: 4 }, rock = 'stone') {
  const r = rig();
  const ctx = { aborted: () => false, escape: { active: false } } as SkillContext;
  const bag = Object.entries(stock).map(([name, count]) => ({ name, count, type: registry.itemsByName[name].id }));
  vi.spyOn(r.bot.inventory, 'items').mockReturnValue(bag as any);
  r.cells.delete('1,63,0');
  for (let x = 1; x <= 4; x++) for (const y of [64, 65]) r.cells.set([x, y, 0].join(','), rock);
  const at = r.bot.blockAt;
  r.bot.blockAt = ((...args: Parameters<Bot['blockAt']>) => {
    const block = at(...args)!;
    block.canHarvest = (id: number | null) => {
      const tools = registry.blocksByName[block.name]?.harvestTools;
      return !tools || (id !== null && !!tools[id]);
    };
    return block;
  }) as Bot['blockAt'];
  r.bot.canDigBlock = () => true;
  r.bot.digTime = () => 8_000;
  vi.mocked(r.bot.dig).mockImplementation(async block => {
    const { x, y, z } = block.position;
    r.cells.set([x, y, z].join(','), 'air');
  });
  const call: Extract<SkillCall, { skill: 'tunnel' }> = { skill: 'tunnel', at: [4,64,0], tool: 'hand' };
  return { ...r, ctx, call, bag };
}

it('stops long unproductive hand cutting at a reached step and accounts for the actual recipe and table', async () => {
  const r = bore();
  try {
    await expect(skillTunnel(r.bot, r.call, r.ctx)).rejects.toMatchObject({
      code: 'resource-unavailable', decision: { completed: 1, remaining: 3, retryable: false },
      message: expect.stringMatching(/cobblestone 96\/3.*stick 8\/2.*crafting_table.*craft stone_pickaxe/),
    });
    expect(r.bot.moves).toEqual([[1,64,0]]);
    expect(r.bot.dig).toHaveBeenCalledTimes(2);
    expect(r.bot.equip).not.toHaveBeenCalled();
    expect(r.bot.placeBlock).not.toHaveBeenCalled();
  } finally { r.exec.shutdown(); }
});

it('uses the same supply proof for missing equipment without breaking the first block', async () => {
  const r = bore({ cobbled_deepslate: 3, stick: 2 });
  try {
    await expect(skillTunnel(r.bot, { ...r.call, tool: undefined }, r.ctx)).rejects.toMatchObject({
      code: 'resource-unavailable', decision: { completed: 0, remaining: 4 },
      message: expect.stringMatching(/cobbled_deepslate 3\/3.*找可用工作台.*stone_pickaxe/),
    });
    expect(r.bot.dig).not.toHaveBeenCalled();
  } finally { r.exec.shutdown(); }
});

it.each(['goal', 'delivery', 'reserved', 'cursor', 'initial', 'named', 'tier', 'missing'] as const)(
  'does not recommend a pick using unavailable materials or the wrong harvest tier (%s)', async mode => {
    const r = bore({ cobblestone: 3, stick: mode === 'missing' ? 1 : 2 },
      mode === 'tier' ? 'diamond_ore' : 'stone');
    if (mode === 'goal') r.ctx.materialFloor = item => +(item === 'cobblestone');
    if (mode === 'delivery') r.ctx.deliveryStock = () => new Map([['stick', 1]]);
    if (mode === 'reserved') r.ctx.policy = { get: () => ({ reserve: ['cobblestone'] }) } as any;
    if (mode === 'cursor') (r.bot.inventory as any).selectedItem = r.bag[0];
    if (mode === 'initial') r.ctx.inventorySynced = () => false;
    if (mode === 'named') Object.assign(r.bag[1], { customName: 'souvenir' });
    try {
      await expect(skillTunnel(r.bot, { ...r.call, tool: undefined }, r.ctx)).rejects.toMatchObject({
        code: 'resource-unavailable', message: expect.not.stringMatching(/craft .*pickaxe|随身可用/),
      });
      expect(r.bot.dig).not.toHaveBeenCalled();
    } finally { r.exec.shutdown(); }
  },
);

it('does not count planks for the same pick and its table twice', async () => {
  const r = bore({ oak_planks: 4, stick: 2 });
  try {
    await expect(skillTunnel(r.bot, r.call, r.ctx)).rejects.toThrow(/先找可用工作台.*wooden_pickaxe/);
  } finally { r.exec.shutdown(); }
});

it.each(['short', 'escape', 'creative', 'confirmed', 'soft', 'gap'] as const)(
  'preserves safe passage for %s without inventing hidden rock', async mode => {
    const r = bore({}, mode === 'soft' ? 'dirt' : 'stone');
    if (mode === 'short') r.call.at = [2,64,0];
    if (mode === 'escape') Object.assign(r.ctx.escape, { active: true });
    if (mode === 'creative') r.bot.game.gameMode = 'creative';
    if (mode === 'gap') for (const key of r.cells.keys()) if (!key.startsWith('1,')) r.cells.delete(key);
    if (mode === 'confirmed') {
      const parsed = parseSteps([{ ...r.call, confirm: true }]);
      if ('error' in parsed) throw new Error(parsed.error);
      expect(parsed.steps[0]).toMatchObject({ skill: 'tunnel', confirm: true });
      r.call.confirm = true;
    }
    try {
      await expect(skillTunnel(r.bot, r.call, r.ctx)).resolves.toContain(mode === 'short' ? '2/2' : '4/4');
      expect(r.bot.moves).toHaveLength(mode === 'short' ? 2 : 4);
    } finally { r.exec.shutdown(); }
  },
);
