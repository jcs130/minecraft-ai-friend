import { installPavedSpace } from '../core/paved-space.ts';
import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { expect, it, vi } from 'vitest';
import { installWorldIdentity } from '../core/world-scope.ts';
import { dimensionOf } from '../core/cell-facts.ts';
import { connectedNaturalTreeCells, structureProtectionEvidence } from '../core/navigation-stewardship.ts';
import { configureObservationPolicy } from '../core/perception-sight.ts';
import { Aborted, type SkillContext } from '../core/skill-context.ts';
import { skillExcavate, skillTunnel } from '../core/skills-dig.ts';
import { describeSelfEnclosure } from '../core/travel.ts';
import { FindObservationCache } from '../core/search-observation.ts';
import { parseSteps } from '../core/skills.ts';
import * as tools from '../core/tools.ts';
import { skillHarvest } from '../core/skills-harvest.ts';
import { skillCollect, skillFind } from '../core/skills-gather.ts';
import { WorksBook } from '../core/works.ts';
import { methodHarness } from './method-harness.ts';

const req = createRequire(createRequire(import.meta.url).resolve('mineflayer'));

function fixture(version = '1.21.1') {
  const world = methodHarness(version);
  const bot = world.bot as unknown as Bot;
  const Blocks = req('prismarine-block')(bot.registry);
  const bag: Array<{ name: string; count: number; type: number; slot: number }> = [];
  const stateId = (name: string, props: Record<string, unknown> = {}) =>
    Blocks.fromProperties(bot.registry.blocksByName[name].id, props).stateId as number;
  const dig = vi.fn(async (block: NonNullable<ReturnType<Bot['blockAt']>>) => {
    const { x, y, z } = block.position;
    world.set(x, y, z, 'air');
    const item = bot.registry.itemsByName[block.name];
    if (item) {
      const existing = bag.find(i => i.name === block.name);
      if (existing) existing.count++;
      else bag.push({ name: block.name, count: 1, type: item.id, slot: 9 + bag.length });
    }
  });
  Object.assign(bot, {
    physicsEnabled: false,
    canDigBlock: () => true,
    canSeeBlock: () => true,
    digTime: () => 20,
    dig,
    inventory: { ...bot.inventory, items: () => bag },
    findBlocks: ({ matching, maxDistance = 48, count = Infinity }: {
      matching: number | number[] | ((b: NonNullable<ReturnType<Bot['blockAt']>>) => boolean);
      maxDistance?: number;
      count?: number;
    }) => {
      const ids = typeof matching === 'function' ? null : new Set(Array.isArray(matching) ? matching : [matching]);
      const p = bot.entity.position.floored();
      const hits: Vec3[] = [];
      const r = Math.min(12, maxDistance);
      for (let y = Math.max(60, p.y - 6); y <= p.y + 10; y++) {
        for (let x = p.x - r; x <= p.x + r; x++) {
          for (let z = p.z - r; z <= p.z + r; z++) {
            const b = bot.blockAt(new Vec3(x, y, z));
            if (!b) continue;
            const ok = ids ? ids.has(b.type) : (matching as (b: NonNullable<ReturnType<Bot['blockAt']>>) => boolean)(b);
            if (ok) hits.push(new Vec3(x, y, z));
          }
        }
      }
      hits.sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position));
      return Number.isFinite(count) ? hits.slice(0, count) : hits;
    },
  });
  const ctx = { aborted: () => false, noLight: true, works: new WorksBook(null),
    search: { history: new FindObservationCache(), scope: () => ({ realm: 'fixture', dimension: 'overworld', connectionGeneration: 1 }) },
  } as SkillContext;
  return { ...world, bot, ctx, dig, stateId };
}

it.each(['1.21.1','1.21.11'])('preserves a planted cane root and only harvests the exact upper segment (%s)',async version=>{
  const h=fixture(version);
  try {
    h.set(2,63,0,'sand');
    h.set(2,63,1,'water');
    h.set(2,64,0,h.stateId('sugar_cane',{age:15}));
    const cut=(y:number)=>skillHarvest(h.bot,{skill:'harvest',block:'sugar_cane',at:[2,y,0]},h.ctx);
    await expect(cut(64)).rejects.toMatchObject({code:'target-not-ready',message:expect.stringContaining('留根')});
    h.set(2,65,0,h.stateId('sugar_cane',{age:0}));
    await expect(cut(64)).rejects.toMatchObject({code:'target-not-ready'});
    expect(h.dig).not.toHaveBeenCalled();
    expect(await cut(65)).toContain('实际入包 1 个');
    expect(h.bot.blockAt(new Vec3(2,64,0))?.name).toBe('sugar_cane');
    expect(h.dig).toHaveBeenCalledTimes(1);
  } finally { h.close(); }
});

it.each([false,true])('collects only surplus cane, even with mature=%s',async mature=>{
  const h=fixture();
  try {
    for (const x of [1,3]) h.set(x,64,0,'sugar_cane');
    h.set(3,65,0,'sugar_cane');
    const partial=vi.fn();
    const result=await skillCollect(h.bot,'minecraft:sugar_cane',2,{...h.ctx,partial},false,mature);
    expect(result).toContain('入包 1 个');
    expect(result).toContain('留根');
    expect(partial).toHaveBeenCalledTimes(1);
    expect(h.dig.mock.calls.map(([b])=>b.position.toArray())).toEqual([[3,65,0]]);
    await expect(skillCollect(h.bot,'sugar_cane',1,h.ctx)).rejects.toMatchObject({code:'target-not-ready'});
    expect(h.dig).toHaveBeenCalledTimes(1);
  } finally {h.close();}
});

it('distinguishes planted cane roots from protected construction above them', async () => {
  const h = fixture();
  const detach = installWorldIdentity(h.bot);
  try {
    h.bot._client.emit('login', {worldState: {name: 'test:farm'}});
    const note = (y: number) => h.ctx.works!.note('overworld', 2, y, 0,
      {kind: 'built', block: 'sugar_cane', site: null, world: 'test:farm'});
    const cut = (y: number) => skillHarvest(h.bot, {skill: 'harvest', block: 'sugar_cane', at: [2,y,0]}, h.ctx);
    h.set(2,64,0,'sugar_cane');
    note(64);
    await expect(cut(64)).rejects.toMatchObject({code: 'target-not-ready', message: expect.stringContaining('留根')});
    expect(await skillFind(h.bot,'sugar_cane',undefined,8,h.ctx)).toContain('留根');
    h.set(2,65,0,'sugar_cane');
    expect(await cut(65)).toContain('实际入包 1 个');
    h.set(2,65,0,'sugar_cane');
    note(65);
    await expect(cut(65)).rejects.toMatchObject({code: 'protection-denied'});
    expect(h.dig).toHaveBeenCalledTimes(1);
  } finally { detach(); h.close(); }
});

it('does not mistake a lone cane root for a harvestable source in find',async()=>{
  const h=fixture();
  try {
    h.set(2,64,0,'sugar_cane');
    const base=await skillFind(h.bot,'sugar_cane',undefined,8,h.ctx);
    expect(base).toContain('留根');
    expect(base).toContain('(2, 64, 0)');
    expect(base).not.toContain('blockAt=');
    h.set(2,65,0,'sugar_cane');
    const upper=await skillFind(h.bot,'sugar_cane',undefined,8,h.ctx);
    expect(upper).toContain('blockAt=(2, 65, 0)');
    expect(upper).not.toContain('blockAt=(2, 64, 0)');
  } finally {h.close();}
});

it('does not cut when support disappears during tool selection',async()=>{
  const h=fixture();
  try {
    h.set(2,64,0,'sugar_cane'); h.set(2,65,0,'sugar_cane');
    const equip=vi.spyOn(tools,'equipToolFor').mockImplementationOnce(async()=>{
      h.set(2,64,0,'air');
    });
    await expect(skillHarvest(h.bot,{skill:'harvest',block:'sugar_cane',at:[2,65,0]},h.ctx))
      .rejects.toMatchObject({code:'target-not-ready'});
    expect(equip).toHaveBeenCalled();
    expect(h.dig).not.toHaveBeenCalled();
  } finally {vi.restoreAllMocks();h.close();}
});

it('shows only visible structural evidence, even with mineral vision deliberately enabled', () => {
  const h = fixture();
  try {
    configureObservationPolicy(h.bot, () => ({ mineralVision: true }));
    for (let y = 63; y <= 67; y++) for (let z = -1; z <= 1; z++) h.set(1, y, z, 'stone');
    h.set(2, 64, 0, 'oak_planks');
    expect(structureProtectionEvidence(h.bot, h.bot.blockAt(new Vec3(2, 64, 0))!)).toBeNull();
  } finally { h.close(); }
});

it('preserves unverified construction during a tight excavation and does not treat a matching plan ledger as permission', async () => {
  const h = fixture();
  try {
    h.set(1, 64, 0, 'oak_planks');
    h.ctx.works?.note(dimensionOf(h.bot), 1, 64, 0, { kind: 'blueprint', block: 'oak_planks', site: 'fixture' });
    const call: Parameters<typeof skillExcavate>[1] = { skill: 'excavate', shape: 'box', anchors: [[1, 64, 0], [1, 64, 0]] };
    await expect(skillExcavate(h.bot, { ...call, dryRun: true }, h.ctx))
      .resolves.toContain('来源未核实');
    await expect(skillExcavate(h.bot, call, h.ctx)).rejects.toMatchObject({ code: 'protection-denied' });
    expect(h.dig).not.toHaveBeenCalled();
  } finally { h.close(); }
});

it('keeps stone under a visible rail and still allows regular exposed mining next to it', async () => {
  const h = fixture();
  try {
    h.set(1, 64, 0, 'stone');
    h.set(1, 65, 0, 'rail');
    await expect(skillTunnel(h.bot, { skill: 'tunnel', at: [1, 64, 0] }, h.ctx))
      .rejects.toMatchObject({ code: 'protection-denied' });
    expect(h.dig).not.toHaveBeenCalled();
    h.set(1, 64, 1, 'dirt');
    await expect(skillExcavate(h.bot, { skill: 'excavate', shape: 'box', anchors: [[1, 64, 1], [1, 64, 1]] }, h.ctx))
      .resolves.toContain('挖开了 1/1 块');
    expect(h.dig).toHaveBeenCalledOnce();
    expect(h.bot.blockAt(new Vec3(1, 64, 0))?.name).toBe('stone');
  } finally { h.close(); }
});

it('refuses collecting logs from a house pillar/beam with planks and an attached stone_button', async () => {
  const h = fixture();
  try {
    for (let y = 64; y <= 67; y++) h.set(2, y, 0, 'spruce_log');
    h.set(3, 68, 0, h.stateId('spruce_log', { axis: 'x' }));
    h.set(2, 65, 1, 'spruce_planks');
    h.set(2, 65, -1, h.stateId('stone_button', { face: 'wall', facing: 'north' }));
    await expect(skillCollect(h.bot, 'log', 10, h.ctx)).rejects.toMatchObject({ code: 'protection-denied' });
    await expect(skillCollect(h.bot, 'spruce_log', 4, h.ctx)).rejects.toMatchObject({ code: 'protection-denied' });
    expect(h.dig).not.toHaveBeenCalled();
  } finally { h.close(); }
});

it('refuses collecting leafless vertical logs or logs with only persistent hedge leaves', async () => {
  const h = fixture();
  try {
    h.set(2, 63, 0, 'dirt');
    for (let y = 64; y <= 67; y++) h.set(2, y, 0, 'spruce_log');
    await expect(skillCollect(h.bot, 'log', 4, h.ctx)).rejects.toMatchObject({ code: 'protection-denied' });
    h.set(2, 68, 0, h.stateId('spruce_leaves', { persistent: true }));
    await expect(skillCollect(h.bot, 'log', 4, h.ctx)).rejects.toMatchObject({ code: 'protection-denied' });
    expect(h.dig).not.toHaveBeenCalled();
  } finally { h.close(); }
});

function spruce(h: ReturnType<typeof fixture>, x: number, z: number) {
  h.set(x, 63, z, 'dirt');
  for (let y = 64; y <= 66; y++) h.set(x, y, z, 'spruce_log');
  h.set(x, 67, z, h.stateId('spruce_leaves', { persistent: false }));
}

function failedTreeWalk() {
  const h = fixture();
  const dispose = installWorldIdentity(h.bot);
  h.bot._client.emit('login', { worldName:'minecraft:first' });
  spruce(h, 7, 0);
  const go = vi.fn(async (goal: unknown) => {
    Object.assign(h.bot.pathfinder, { goal });
    throw Object.assign(new Error('blocked approach'), { name:'NoPath' });
  });
  Object.assign(h.bot.pathfinder, { movements:{canDig:true,scafoldingBlocks:[2]}, goto:go,
    setGoal(goal:unknown) { Object.assign(h.bot.pathfinder, { goal }); } });
  Object.assign(h.bot, { canDigBlock:(b: { position:Vec3 })=>b.position.distanceTo(h.bot.entity.position)<4.5 });
  return { ...h, go, close:()=>{ dispose();h.close(); } };
}

it('does not re-walk a failed trunk from the same side or offer the same target through find', async () => {
  const h = failedTreeWalk();
  try {
    await expect(skillCollect(h.bot,'log',1,h.ctx)).rejects.toMatchObject({code:'pathfinder-no-path'});
    await expect(skillCollect(h.bot,'spruce_log',1,h.ctx)).rejects.toThrow(/刚才.*未走到/);
    expect(h.go).toHaveBeenCalledOnce();
    const found = await skillFind(h.bot,'spruce_log',undefined,12,h.ctx);
    expect(found).not.toContain('blockAt=(7,');
    expect(found).toContain('未走到');
    expect(h.dig).not.toHaveBeenCalled();
    // A different natural source is still eligible and permissions still apply.
    spruce(h, 0, 3);
    expect(await skillFind(h.bot,'log',undefined,12,h.ctx)).toContain('blockAt=(0, 64, 3)');
    await expect(skillCollect(h.bot,'log',1,h.ctx)).resolves.toContain('实际入包 1 个');
    expect(h.dig.mock.calls[0]?.[0].position).toEqual(new Vec3(0,64,3));
    expect(h.go).toHaveBeenCalledOnce();
  } finally { h.close(); }
});

it.each(['world','viewpoint','expiry','inReach','protection'] as const)('rechecks a tree walk after %s changes',async change=>{
  const h=failedTreeWalk();
  try {
    await expect(skillCollect(h.bot,'log',1,h.ctx)).rejects.toMatchObject({code:'pathfinder-no-path'});
    if(change==='world') h.bot._client.emit('respawn',{worldName:'minecraft:second'});
    if(change==='viewpoint') h.bot.entity.position=new Vec3(0.5,64,7.5);
    if(change==='expiry') vi.spyOn(Date,'now').mockReturnValue(Date.now()+60_000);
    if(change==='inReach'||change==='protection') {
      h.bot.entity.position=new Vec3(3.5,64,.5);
      if(change==='protection'){
        Object.assign(h.bot,{cortiBreakVerdict:()=> 'protected'});
        await expect(skillCollect(h.bot,'log',1,h.ctx)).rejects.toThrow(/受保护/);
        expect(h.dig).not.toHaveBeenCalled();
      }else{
        await expect(skillCollect(h.bot,'log',1,h.ctx)).resolves.toContain('实际入包 1 个');
        expect(h.dig).toHaveBeenCalledOnce();
      }
      expect(h.go).toHaveBeenCalledOnce();
    }else{
      await expect(skillCollect(h.bot,'log',1,h.ctx)).rejects.toMatchObject({code:'pathfinder-no-path'});
      expect(h.go).toHaveBeenCalledTimes(2);
    }
  } finally { vi.restoreAllMocks(); h.close(); }
});

/** Only the high log is visible in the initial index search. The path ends
 * alongside the trunk, six blocks below that original target. */
function highTree(afterWalk?: (h: ReturnType<typeof fixture>) => void) {
  const h = fixture();
  h.set(10, 63, 0, 'dirt');
  for (let y = 64; y <= 70; y++) h.set(10, y, 0, 'spruce_log');
  h.set(10, 71, 0, h.stateId('spruce_leaves', { persistent: false }));
  const high = new Vec3(10, 70, 0);
  const movements = { canDig: true, scafoldingBlocks: [2] };
  const walks: Array<typeof movements> = [];
  const go = vi.fn(async () => {
    walks.push(structuredClone(movements));
    h.bot.entity.position = new Vec3(6.5 + walks.length, 64, .5);
    afterWalk?.(h);
    throw new Error('no reachable face');
  });
  Object.assign(h.bot.pathfinder, { movements, goto: go });
  Object.assign(h.bot, {
    findBlocks: ({ maxDistance }: { maxDistance: number }) => maxDistance >= high.distanceTo(h.bot.entity.position) ? [high] : [],
    canDigBlock: (b: { position: Vec3 }) => b.position.distanceTo(h.bot.entity.position) < 4.5,
  });
  return { ...h, movements, go, walks };
}

it('walks without scaffolding and cuts a newly reachable lower log on the same tree', async () => {
  const h = highTree();
  try {
    const receipt = await skillCollect(h.bot, 'log', 1, h.ctx);
    expect(receipt).toMatch(/^高处原木.*同树.*\(10, 64, 0\).*实际入包 1 个/);
    expect(h.walks).toEqual([{ canDig: false, scafoldingBlocks: [] }]);
    expect(h.movements).toEqual({ canDig: true, scafoldingBlocks: [2] });
    expect(h.dig).toHaveBeenCalledOnce();
    expect(h.dig.mock.calls[0][0].position).toEqual(new Vec3(10, 64, 0));
  } finally { h.close(); }
});

it('only reselects a lower cut once per collect, even when the next approach reveals other low logs', async () => {
  const h = highTree();
  try {
    await expect(skillCollect(h.bot, 'spruce_log', 2, h.ctx)).rejects.toMatchObject({
      message: expect.stringMatching(/高出脚下 6 格.*未垫脚.*find/),
    });
    expect(h.go).toHaveBeenCalledTimes(2);
    expect(h.dig).toHaveBeenCalledOnce();
  } finally { h.close(); }
});

it.each(['protected', 'unknown', 'wall', 'planks', 'gap', 'world'])('does not substitute a low trunk after a %s change', async change => {
  const h = highTree(r => {
    if (change === 'protected' || change === 'unknown') {
      Object.assign(r.bot, { cortiBreakVerdict: () => change });
    } else if (change === 'planks') r.set(10, 65, 1, 'spruce_planks');
    else if (change === 'gap') r.set(10, 67, 0, 'air');
    else if (change === 'world') Object.assign(r.bot.game, { dimension: 'the_nether' });
    else for (let y = 64; y <= 67; y++) r.set(9, y, 0, 'glass');
  });
  const probe = vi.fn(() => ({ kind: 'noStand' as const }));
  h.ctx.probeTarget = probe;
  try {
    const error = await skillCollect(h.bot, 'spruce_log', 1, h.ctx, true).catch(err => err);
    expect(error).toBeInstanceOf(Error);
    if (change !== 'world') expect(error.message).toMatch(/^.*\(10, 70, 0\)高出脚下 6 格.*find.*spruce_log/);
    expect(probe).not.toHaveBeenCalled();
    expect(h.walks).toEqual([{ canDig: false, scafoldingBlocks: [] }]);
    expect(h.movements).toEqual({ canDig: true, scafoldingBlocks: [2] });
    expect(h.dig).not.toHaveBeenCalled();
  } finally { h.close(); }
});

it('does not cut a newly revealed trunk after cancellation', async () => {
  const h = highTree(r => { r.ctx.aborted = () => true; });
  try {
    await expect(skillCollect(h.bot, 'log', 1, h.ctx)).rejects.toBeInstanceOf(Aborted);
    expect(h.dig).not.toHaveBeenCalled();
    expect(h.movements).toEqual({ canDig: true, scafoldingBlocks: [2] });
  } finally { h.close(); }
});

it('checks the new log again if a window appears during the tool change', async () => {
  const h = highTree();
  const axe = h.bot.registry.itemsByName.iron_axe;
  const equip = vi.fn(async () => {
    if (h.go.mock.calls.length) h.set(9, 64, 0, 'glass');
  });
  Object.assign(h.bot, { equip });
  Object.assign(h.bot.inventory, { items: () => [{ name: axe.name, type: axe.id, slot: 9, count: 1 }] });
  try {
    await expect(skillCollect(h.bot, 'log', 1, h.ctx, false, false, 'iron_axe'))
      .rejects.toMatchObject({ code: 'target-not-ready' });
    expect(equip).toHaveBeenCalledTimes(2);
    expect(h.dig).not.toHaveBeenCalled();
  } finally { h.close(); }
});

it('find and collect agree on the tree past a nearby house, stripped beam and server claim', async () => {
  const h = fixture();
  try {
    spruce(h, 2, 0);
    h.set(2, 65, 1, 'spruce_planks');
    h.set(0, 64, -2, 'stripped_spruce_log');
    spruce(h, 0, 2);
    let synced = false;
    Object.assign(h.bot, { cortiBreakVerdict: (b: { position: Vec3 }) =>
      b.position.z === 2 ? 'protected' : synced ? 'allowed' : 'unknown' });
    spruce(h, -4, 0);
    for (const target of ['minecraft:spruce_log', 'log', '#logs']) {
      const report = await skillFind(h.bot, target, undefined, 12, h.ctx);
      expect(report).toContain('blockAt=(-4, 64, 0)');
      expect(report).not.toMatch(/blockAt=\((?:0|2),/);
      expect(report).toContain('疑似建筑');
      expect(report).toContain('受保护');
      expect(h.ctx.search.history.recall(h.ctx.search.scope(), target, 'block')?.at).toEqual([-4, 64, 0]);
    }
    await expect(skillCollect(h.bot, 'spruce_log', 1, h.ctx)).rejects.toMatchObject({
      code: 'protection-denied', message: expect.stringContaining('尚未从服务端同步'),
    });
    expect(h.dig).not.toHaveBeenCalled();
    synced = true;
    await expect(skillCollect(h.bot, 'spruce_log', 1, h.ctx)).resolves.toContain('实际入包 1 个');
    expect(h.dig.mock.calls[0][0].position).toEqual(new Vec3(-4, 64, 0));
  } finally { h.close(); }
});

it('a directed wood search walks past village logs and rescans without enabling path digging', async () => {
  const h = fixture();
  try {
    h.set(1, 64, 0, 'spruce_log');
    h.set(1, 65, 0, 'spruce_log');
    spruce(h, -18, 0);
    const movements = { canDig: true, scafoldingBlocks: [1] };
    const go = vi.fn(async () => {
      expect(movements).toEqual({ canDig: false, scafoldingBlocks: [] });
      h.bot.entity.position = new Vec3(-15.5, 64, .5);
    });
    Object.assign(h.bot.pathfinder, { movements, goto: go });
    const report = await skillFind(h.bot, 'spruce_log', 'west', 16, h.ctx);
    expect(go).toHaveBeenCalledOnce();
    expect(movements).toEqual({ canDig: true, scafoldingBlocks: [1] });
    expect(report).toContain('blockAt=(-18, 64, 0)');
    expect(report).not.toContain('还没往');
    expect(h.dig).not.toHaveBeenCalled();
  } finally { h.close(); }
});

it('returns an executable direction from visible species foliage, never a wood hit or stale beam location', async () => {
  const h = fixture();
  try {
    h.set(2, 64, 0, 'spruce_log');
    h.ctx.search.history.remember(h.ctx.search.scope(), { kind: 'block', target: 'spruce_log', at: [2, 64, 0], what: '旧树干' });
    h.set(0, 67, 5, h.stateId('oak_leaves', { persistent: false }));
    h.set(0, 67, -6, h.stateId('spruce_leaves', { persistent: true }));
    h.set(-9, 67, 0, h.stateId('spruce_leaves', { persistent: false }));
    const report = await skillFind(h.bot, 'spruce_log', undefined, 12, h.ctx);
    expect(report).not.toMatch(/blockAt=|旧树干/);
    expect(report).toContain('仅为树冠线索');
    const step = JSON.parse(report.match(/\{"skill":"find"[^}]+\}/)![0]);
    expect(step).toEqual({ skill: 'find', target: 'spruce_log', direction: 'west', distance: 9 });
    expect(parseSteps([step])).toHaveProperty('steps');
    await expect(skillCollect(h.bot, 'spruce_log', 1, h.ctx)).rejects.toMatchObject({
      code: 'protection-denied', message: expect.stringContaining(JSON.stringify(step)),
    });
    expect(h.dig).not.toHaveBeenCalled();
  } finally { h.close(); }
});

it('avoids unseen canopy clues and respects the static search radius when suggesting exploration', async () => {
  const h = fixture();
  try {
    for (let y = 63; y <= 70; y++) for (let z = -2; z <= 2; z++) h.set(2, y, z, 'stone');
    h.set(7, 67, 0, h.stateId('spruce_leaves', { persistent: false }));
    h.set(0, 63, -6, 'magma_block');
    const report = await skillFind(h.bot, 'spruce_log', undefined, 48, h.ctx);
    expect(report).not.toMatch(/树冠线索|blockAt=|direction":"east/);
    expect(report).toContain('路线未验证');
    expect(report).toContain('"direction":"south","distance":6');
    expect(h.ctx.search.history.recall(h.ctx.search.scope(), 'spruce_log', 'block')).toBeNull();
    h.set(-8, 67, 0, h.stateId('spruce_leaves', { persistent: false }));
    const near = await skillFind(h.bot, 'spruce_log', undefined, 3, h.ctx);
    expect(near).toContain('扩大原地观察范围');
    expect(near).not.toContain('树冠线索');
    expect(h.dig).not.toHaveBeenCalled();
  } finally { h.close(); }
});

it('allows collecting a genuine natural tree with non-persistent leaves on soil', async () => {
  const h = fixture();
  try {
    h.set(2, 63, 0, 'dirt');
    for (let y = 64; y <= 66; y++) h.set(2, y, 0, 'spruce_log');
    h.set(2, 67, 0, h.stateId('spruce_leaves', { persistent: false }));
    h.set(1, 66, 0, h.stateId('spruce_leaves', { persistent: false }));
    const receipt = await skillCollect(h.bot, 'log', 3, h.ctx);
    expect(receipt).toContain('实际入包 3 个');
    expect(h.dig).toHaveBeenCalledTimes(3);
  } finally { h.close(); }
});

it('refuses direct collection of built architectural materials like oak_planks', async () => {
  const h = fixture();
  try {
    h.set(1, 64, 0, 'oak_planks');
    await expect(skillCollect(h.bot, 'oak_planks', 1, h.ctx)).rejects.toMatchObject({ code: 'protection-denied' });
    expect(h.dig).not.toHaveBeenCalled();
  } finally { h.close(); }
});

it('preserves blocks supporting wall-mounted buttons and wall torches in tunnel/excavate', async () => {
  const h = fixture();
  try {
    h.set(1, 64, 0, 'stone');
    h.set(1, 64, -1, h.stateId('stone_button', { face: 'wall', facing: 'north' }));
    await expect(skillTunnel(h.bot, { skill: 'tunnel', at: [1, 64, 0] }, h.ctx))
      .rejects.toMatchObject({ code: 'protection-denied' });
    h.set(1, 64, 2, 'stone');
    h.set(1, 64, 1, h.stateId('wall_torch', { facing: 'north' }));
    await expect(skillExcavate(h.bot, { skill: 'excavate', shape: 'box', anchors: [[1, 64, 2], [1, 64, 2]] }, h.ctx))
      .rejects.toMatchObject({ code: 'protection-denied' });
    expect(h.dig).not.toHaveBeenCalled();
  } finally { h.close(); }
});

it('allows excavate built:"remove" to dismantle unverified crafting_table and planks while still guarding chests, beds, and server claims', async () => {
  const h = fixture();
  try {
    h.set(1, 64, 0, 'crafting_table');
    // Default excavate & tunnel still guard unverified crafting_table, with actionable built:"remove" hint
    await expect(skillTunnel(h.bot, { skill: 'tunnel', at: [1, 64, 0] }, h.ctx))
      .rejects.toMatchObject({ code: 'protection-denied', message: expect.stringContaining('built":"remove"') });
    await expect(skillExcavate(h.bot, { skill: 'excavate', shape: 'box', anchors: [[1, 64, 0], [1, 64, 0]] }, h.ctx))
      .rejects.toMatchObject({ code: 'protection-denied', message: expect.stringContaining('built":"remove"') });
    expect(h.dig).not.toHaveBeenCalled();

    // Explicit built:"remove" dismantles crafting_table and oak_planks cleanly
    const res = await skillExcavate(h.bot, { skill: 'excavate', shape: 'box', anchors: [[1, 64, 0], [1, 64, 0]], built: 'remove' }, h.ctx);
    expect(res).toContain('挖开了 1/1 块');
    expect(h.bot.blockAt(new Vec3(1, 64, 0))?.name).toBe('air');

    h.set(1, 64, 1, 'oak_planks');
    const res2 = await skillExcavate(h.bot, { skill: 'excavate', shape: 'box', anchors: [[1, 64, 1], [1, 64, 1]], built: 'remove' }, h.ctx);
    expect(res2).toContain('挖开了 1/1 块');

    // built:"remove" must NOT bypass storage containers, beds, or server claim protection
    h.set(1, 64, 2, 'chest');
    await expect(skillExcavate(h.bot, { skill: 'excavate', shape: 'box', anchors: [[1, 64, 2], [1, 64, 2]], built: 'remove' }, h.ctx))
      .rejects.toThrow(/保留的容器/);
    h.set(1, 64, -1, 'white_bed');
    await expect(skillExcavate(h.bot, { skill: 'excavate', shape: 'box', anchors: [[1, 64, -1], [1, 64, -1]], built: 'remove' }, h.ctx))
      .rejects.toMatchObject({ code: 'protection-denied' });
    h.set(2, 64, 0, 'crafting_table');
    (h.bot as unknown as { cortiBreakVerdict?: (b: unknown) => string }).cortiBreakVerdict = () => 'protected';
    await expect(skillExcavate(h.bot, { skill: 'excavate', shape: 'box', anchors: [[2, 64, 0], [2, 64, 0]], built: 'remove' }, h.ctx))
      .rejects.toThrow(/服务端标记.*受保护/);
  } finally { h.close(); }
});

it('detects sealed self-enclosure (1x1 and 2x2 rooms) while ignoring rooms with doors, jumpable pits, and open pillars', () => {
  const h = fixture();
  try {
    // Open ground: not enclosed
    expect(describeSelfEnclosure(h.bot)).toBeNull();

    // Build a 3x3 cobblestone shell around (0, 64, 0) with roof at y=66
    for (let x = -1; x <= 1; x++) {
      for (let z = -1; z <= 1; z++) {
        for (let y = 64; y <= 66; y++) {
          if (x === 0 && z === 0 && y < 66) continue;
          h.set(x, y, z, 'cobblestone');
        }
      }
    }
    const enclosed = describeSelfEnclosure(h.bot);
    expect(enclosed).toContain('被四面实心方块围困');
    expect(enclosed).toContain('圆石');
    expect(enclosed).toContain('built:"remove"');
    expect(enclosed).toContain('tool:"hand"');
    expect(enclosed).toContain('mc_escape');

    // Add an oak door on east side -> no longer sealed
    h.set(1, 64, 0, 'oak_door');
    h.set(1, 65, 0, 'oak_door');
    expect(describeSelfEnclosure(h.bot)).toBeNull();

    // Open doorway (air) -> no longer sealed
    h.set(1, 64, 0, 'air');
    h.set(1, 65, 0, 'air');
    expect(describeSelfEnclosure(h.bot)).toBeNull();
  } finally { h.close(); }
});

it('allows excavate tool:"hand" to break cobblestone bare-handed for emergency escape when no pickaxe is carried', async () => {
  const h = fixture();
  try {
    h.set(1, 64, 0, 'cobblestone');
    // Default economy mode refuses without a pickaxe and hints tool:"hand"
    await expect(skillExcavate(h.bot, { skill: 'excavate', shape: 'box', anchors: [[1, 64, 0], [1, 64, 0]] }, h.ctx))
      .rejects.toThrow(/tool:"hand"/);
    expect(h.dig).not.toHaveBeenCalled();

    // Explicit tool:"hand" punches through bare-handed
    const res = await skillExcavate(h.bot, { skill: 'excavate', shape: 'box', anchors: [[1, 64, 0], [1, 64, 0]], tool: 'hand' }, h.ctx);
    expect(res).toContain('挖开了 1/1 块');
    expect(h.bot.blockAt(new Vec3(1, 64, 0))?.name).toBe('air');
  } finally { h.close(); }
});

it('checks the crown beyond a wide trunk scan without treating an attached beam or a hedge as a tree', () => {
  const h = fixture();
  try {
    for (const x of [2,3]) for (const z of [0,1]) {
      h.set(x,63,z,'dirt');
      for (let y=64;y<=90;y++) h.set(x,y,z,h.stateId('spruce_log',{axis:'y'}));
    }
    const base = h.bot.blockAt(new Vec3(2,64,0))!;
    const scan = () => connectedNaturalTreeCells(h.bot,base);
    expect(scan()).toBeNull();
    for (let y=86;y<=89;y++) h.set(1,y,0,h.stateId('spruce_leaves',{persistent:true}));
    expect(scan()).toBeNull();
    for (let y=86;y<=89;y++) h.set(1,y,0,h.stateId('spruce_leaves',{persistent:false}));
    expect(scan()?.size).toBe(27);
    h.set(1,84,0,'oak_planks');
    expect(scan()).toBeNull();
    h.set(1,84,0,h.stateId('spruce_log',{axis:'x'}));
    expect(scan()).toBeNull();
  } finally { h.close(); }
});

it('refuses even built:remove on the precise delivered surface without recommending a retry',async()=>{
  const h=fixture();
  try {
    h.set(1,64,0,'cobblestone');
    const site:any={key:'trail',versionId:'v1',startedAt:1,pavedTrail:true,anchor:[1,64,0],
      blueprint:{size_xyz:[2,1,1],layers:[[['cobblestone','cobblestone']]],site_mode:'retrofit'}};
    installPavedSpace(h.bot,()=>({desk:{get:()=>site,keys:()=>['trail']},paths:[]}));
    const call:Parameters<typeof skillExcavate>[1]={skill:'excavate',shape:'box',anchors:[[1,64,0],[1,64,0]],built:'remove'};
    const err=await skillExcavate(h.bot,call,h.ctx).then(()=>null,e=>e);
    expect(err).toMatchObject({code:'protection-denied'});
    expect(err.message).toContain('保留的路面');
    expect(err.message).not.toContain('"built":"remove"');
    expect(h.dig).not.toHaveBeenCalled();
    h.set(1,65,0,'crafting_table');
    await skillExcavate(h.bot,{...call,anchors:[[1,65,0],[1,65,0]]},h.ctx);
    expect(h.dig).toHaveBeenCalledTimes(1);
  } finally {h.close();}
});

it.each(['1.21.1', '1.21.11'])('a passage preserves a verified wall even with confirm, while a one-cell remodel remains available (%s)', async version => {
  const h = fixture(version);
  const detach = installWorldIdentity(h.bot);
  try {
    h.bot._client.emit('login', {worldName: 'test:homestead'});
    const cells = [[1, 64, 'cobblestone'], [1, 65, 'cobblestone'], [2, 64, 'spruce_planks'],
      [2, 65, 'spruce_planks'], [3, 64, 'brown_terracotta'], [4, 64, 'brown_terracotta']] as const;
    for (const [x, y, block] of cells) {
      h.set(x, y, 0, block);
      h.ctx.works!.note(dimensionOf(h.bot), x, y, 0, {
        kind: x === 1 ? 'blueprint' : 'built', block, site: x === 1 ? 'sample' : null, world: 'test:homestead',
      });
    }
    const order = {skill: 'tunnel' as const, at: [4, 64, 0] as [number, number, number], confirm: true};
    await expect(skillTunnel(h.bot, {...order, dryRun: true}, h.ctx)).resolves.toContain('已登记的自建成果');
    await expect(skillTunnel(h.bot, order, h.ctx)).rejects.toMatchObject({
      code: 'protection-denied', message: expect.stringContaining('先找门'),
    });
    expect(h.dig).not.toHaveBeenCalled();
    for (const [x, y, name] of cells) expect(h.bot.blockAt(new Vec3(x, y, 0))?.name).toBe(name);
    await skillExcavate(h.bot, {skill: 'excavate', shape: 'box', anchors: [[1,64,0],[1,64,0]], built: 'remove', tool: 'hand'}, h.ctx);
    expect(h.dig).toHaveBeenCalledOnce();
    expect(h.bot.blockAt(new Vec3(1,65,0))?.name).toBe('cobblestone');
  } finally { detach(); h.close(); }
});

it.each(['spruce_planks', 'brown_terracotta', 'stone', 'dirt'])('a visible built %s protects its cross-section before the other half is mined', async block => {
  const h = fixture();
  const detach = installWorldIdentity(h.bot);
  try {
    h.bot._client.emit('login', {worldName: 'test:base'});
    h.set(1,64,0,block);
    h.set(1,65,0,'stone');
    h.ctx.works!.note(dimensionOf(h.bot),1,64,0,{kind:'built',block,site:null,world:'test:base'});
    await expect(skillTunnel(h.bot,{skill:'tunnel',at:[1,64,0]},h.ctx)).rejects.toMatchObject({
      code:'protection-denied',message:expect.stringContaining('已登记的自建成果'),
    });
    expect(h.dig).not.toHaveBeenCalled();
  } finally {detach();h.close();}
});

it.each([64,65])('respects a bound structural cell and the footing under it even without a placement record (anchor y=%s)',async y=>{
  const h=fixture();
  try {
    h.set(1,64,0,'stone');
    const site={key:'future', anchor:[1,y,0],blueprint:{size_xyz:[1,1,1],layers:[[['stone']]]}};
    h.ctx.blueprints=(()=>({keys:()=>['future'],get:()=>site})) as unknown as NonNullable<SkillContext['blueprints']>;
    await expect(skillTunnel(h.bot,{skill:'tunnel',at:[1,64,0]},h.ctx)).rejects.toMatchObject({
      code:'protection-denied',message:expect.stringContaining('绑定蓝图'),
    });
    expect(h.dig).not.toHaveBeenCalled();
  } finally {h.close();}
});

it.each(['other-world','different-block','no-entry'])('does not classify natural dirt using stale work evidence (%s)',async reason=>{
  const h=fixture();
  const detach=installWorldIdentity(h.bot);
  try {
    h.bot._client.emit('login',{worldName:'test:here'});
    h.set(1,64,0,'dirt');
    if(reason!=='no-entry')h.ctx.works!.note(dimensionOf(h.bot),1,64,0,{kind:'built',
      block:reason==='different-block'?'stone':'dirt',site:null,world:reason==='other-world'?'test:other':'test:here'});
    h.dig.mockRejectedValueOnce(new Error('natural cell reached'));
    await expect(skillTunnel(h.bot,{skill:'tunnel',at:[1,64,0]},h.ctx)).rejects.toThrow('natural cell reached');
    expect(h.dig).toHaveBeenCalledOnce();
  } finally {detach();h.close();}
});

it.each(['replacement','new-work','world'])('does not reuse tunnel authority on a late retry after %s',async change=>{
  const h=fixture();
  const detach=installWorldIdentity(h.bot);
  try {
    h.bot._client.emit('login',{worldName:'test:first'});
    h.set(1,64,0,'dirt');
    h.dig.mockImplementationOnce(async()=>{
      if(change==='replacement') h.set(1,64,0,'spruce_planks');
      if(change==='new-work') h.ctx.works!.note(dimensionOf(h.bot),1,64,0,{kind:'built',block:'dirt',site:null,world:'test:first'});
      if(change==='world') h.bot._client.emit('respawn',{worldName:'test:second'});
      throw new Error('服务端没认这一下');
    });
    await expect(skillTunnel(h.bot,{skill:'tunnel',at:[1,64,0]},h.ctx)).rejects.toMatchObject({code:'protection-denied'});
    expect(h.dig).toHaveBeenCalledOnce();
    expect(h.bot.blockAt(new Vec3(1,64,0))?.name).toBe(change==='replacement'?'spruce_planks':'dirt');
  } finally {detach();h.close();}
});
