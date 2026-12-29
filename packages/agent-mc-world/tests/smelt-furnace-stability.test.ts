import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { rememberWindow, furnaceDoneAt, furnaceReadings, trackWindowProps } from '../core/containers.ts';
import { pickSmeltInput, skillSmelt, skillTakeAt } from '../core/skills-container.ts';
import { matchMaterialName } from '../core/chests.ts';
import { skillUse } from '../core/skills-interact.ts';
import { SkillBlocked } from '../core/skill-context.ts';

const dependency = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const registry = dependency('prismarine-registry')('1.21.1');
const Item = dependency('prismarine-item')(registry);

afterEach(() => {
  vi.useRealTimers();
});

interface MockFurnaceOpts {
  id?: number;
  input?: { name: string; count: number } | null;
  fuel?: { name: string; count: number } | null;
  output?: { name: string; count: number } | null;
  fuelProp?: number | null;
  progressProp?: number | null;
  onPutFuel?: (itemType: number, metadata: number | null, count: number) => void;
  onPutInput?: (itemType: number, metadata: number | null, count: number) => void;
}

function makeItem(name: string, count: number) {
  const def = registry.itemsByName[name];
  if (!def) throw new Error(`Unknown item ${name}`);
  return new Item(def.id, count);
}

function makeFurnaceRig(inv: Array<[string, number]>, opts: MockFurnaceOpts = {}) {
  const slots = Array(46).fill(null);
  inv.forEach(([name, count], idx) => {
    slots[9 + idx] = makeItem(name, count);
  });

  const changeCarried = (name: string, delta: number) => {
    const index = slots.findIndex(slot => slot?.name === name);
    const target = index < 0 ? slots.findIndex((slot, i) => slot === null && i >= 9 && i < 45) : index;
    const count = (slots[target]?.count ?? 0) + delta;
    slots[target] = count > 0 ? makeItem(name, count) : null;
  };
  const furnaceAt = new Vec3(-683, 63, 430);
  const furnaceBlock = {
    name: 'furnace',
    position: furnaceAt,
    getProperties: () => ({ facing: 'north', lit: 'false' }),
  };

  let curInput = opts.input ? makeItem(opts.input.name, opts.input.count) : null;
  let curFuel = opts.fuel ? makeItem(opts.fuel.name, opts.fuel.count) : null;
  let curOutput = opts.output ? makeItem(opts.output.name, opts.output.count) : null;

  const client = new EventEmitter();
  const windowId = opts.id ?? 7;

  const putFuel = vi.fn(async (itemType: number, metadata: number | null, count: number) => {
    if (opts.onPutFuel) {
      opts.onPutFuel(itemType, metadata, count);
      return;
    }
    const name = registry.items[itemType].name;
    if (curFuel && curFuel.name !== name) throw new Error('destination full');
    const nextCount = (curFuel?.count ?? 0) + count;
    if (nextCount > 64) throw new Error('destination full');
    curFuel = makeItem(name, nextCount);
    changeCarried(name, -count);
  });

  const putInput = vi.fn(async (itemType: number, metadata: number | null, count: number) => {
    if (opts.onPutInput) {
      opts.onPutInput(itemType, metadata, count);
      return;
    }
    const name = registry.items[itemType].name;
    if (curInput && curInput.name !== name) throw new Error('destination full');
    const nextCount = (curInput?.count ?? 0) + count;
    if (nextCount > 64) throw new Error('destination full');
    curInput = makeItem(name, nextCount);
    changeCarried(name, -count);
  });

  const furnaceWindow = Object.assign(new EventEmitter(), {
    id: windowId,
    type: 'minecraft:furnace',
    fuel: opts.fuelProp ?? 0,
    progress: opts.progressProp ?? 0,
    inputItem: () => curInput,
    fuelItem: () => curFuel,
    outputItem: () => curOutput,
    putFuel,
    putInput,
    takeOutput: vi.fn(async () => { curOutput = null; }),
    close: vi.fn(() => { bot.currentWindow = null; }),
  });

  const bot = Object.assign(new EventEmitter(), {
    registry,
    version: '1.21.1',
    _client: client,
    entity: { id: 1, position: new Vec3(-683, 62, 429), velocity: new Vec3(0, 0, 0), onGround: true, yaw: 0, pitch: 0 },
    game: { dimension: 'overworld', gameMode: 'survival' },
    entities: {},
    players: {},
    health: 20,
    food: 20,
    inventory: { slots, selectedItem: null, items: () => slots.slice(9, 45).filter(Boolean) },
    heldItem: null,
    currentWindow: null as unknown,
    blockAt: (p: Vec3) => {
      if (Math.floor(p.x) === -683 && Math.floor(p.y) === 63 && Math.floor(p.z) === 430) return furnaceBlock;
      return { name: 'air', position: p, getProperties: () => ({}) };
    },
    findBlocks: () => [],
    openFurnace: vi.fn(async () => {
      client.emit('open_window', { windowId });
      bot.currentWindow = furnaceWindow;
      return furnaceWindow;
    }),
    closeWindow: vi.fn(),
  });

  trackWindowProps(bot as never);

  const ctx = {
    aborted: () => false,
    taskId: 'test-smelt',
    recordDecision: vi.fn(),
    diag: { write: vi.fn() },
    chests: { rememberFurnace: vi.fn(), loadedFurnaces: () => [] },
  };

  return {
    bot,
    client,
    ctx,
    windowId,
    furnaceWindow,
    putFuel,
    putInput,
    at: [-683, 63, 430] as [number, number, number],
    changeCarried,
    setCurOutput: (name: string | null, count = 0) => { curOutput = name ? makeItem(name, count) : null; },
    setCurFuel: (name: string | null, count = 0) => { curFuel = name ? makeItem(name, count) : null; },
    setCurInput: (name: string | null, count = 0) => { curInput = name ? makeItem(name, count) : null; },
  };
}

describe('furnaceReadings and skillSmelt stability', () => {
  it('reads burn and smelt progress from tracked window properties even when property 0/2 arrive before 1/3', () => {
    const client = new EventEmitter();
    const bot = { _client: client } as never;
    trackWindowProps(bot);
    const win = { id: 12, fuel: 0, progress: 0 };

    client.emit('open_window', { windowId: 12 });
    // Vanilla cold-furnace ignition packet order: 0 -> 1 -> 2 -> 3
    client.emit('craft_progress_bar', { windowId: 12, property: 0, value: 1600 });
    client.emit('craft_progress_bar', { windowId: 12, property: 1, value: 1600 });
    client.emit('craft_progress_bar', { windowId: 12, property: 2, value: 1 });
    client.emit('craft_progress_bar', { windowId: 12, property: 3, value: 200 });

    const r = furnaceReadings(bot, win, 'furnace');
    expect(r.fuel).toBe(1);
    expect(r.progress).toBeCloseTo(0.005, 6);
    const now = 1_700_000_000_000;
    const doneAt = furnaceDoneAt(win, { name: 'cobblestone', count: 10 }, 'furnace', now, bot);
    expect(doneAt).toBe(now + (10 - 0.005) * 10_000);
  });

  it('confirms smelting via tracked window properties when mineflayer furnace.fuel/progress remain 0', async () => {
    const rig = makeFurnaceRig([['cobblestone', 20], ['charcoal', 5]], {
      onPutInput: (itemType, _meta, count) => {
        rig.setCurInput(registry.items[itemType].name, count);
        rig.changeCarried(registry.items[itemType].name, -count);
        rig.setCurFuel('charcoal', 4);
        // Simulate Mineflayer leaving furnace.fuel=0 / furnace.progress=0 while server sends craft_progress_bar
        rig.client.emit('craft_progress_bar', { windowId: rig.windowId, property: 0, value: 1600 });
        rig.client.emit('craft_progress_bar', { windowId: rig.windowId, property: 1, value: 1600 });
        rig.client.emit('craft_progress_bar', { windowId: rig.windowId, property: 2, value: 1 });
        rig.client.emit('craft_progress_bar', { windowId: rig.windowId, property: 3, value: 200 });
      },
    });

    const receipt = await skillSmelt(rig.bot as never, 'cobblestone', 20, 'charcoal', rig.ctx as never, rig.at);
    expect(receipt).toContain('炉火读数正在燃烧');
    expect(receipt).toContain('烧炼进度读数 1%');
    expect(rig.putFuel).toHaveBeenCalledTimes(1);
    expect(rig.putInput).toHaveBeenCalledTimes(1);
  });

  it('still rejects with target-not-ready when neither progress nor output advances', async () => {
    const rig = makeFurnaceRig([['cobblestone', 4], ['charcoal', 2]]);
    let caught: unknown;
    try {
      await skillSmelt(rig.bot as never, 'cobblestone', 4, 'charcoal', rig.ctx as never, rig.at);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(SkillBlocked);
    expect((caught as SkillBlocked).code).toBe('target-not-ready');
  });

  it('reports exact fuel slot conflict instead of generic bag/chest full when furnace holds a different fuel', async () => {
    const rig = makeFurnaceRig([['cobblestone', 16], ['coal', 4]], {
      fuel: { name: 'charcoal', count: 14 },
      input: { name: 'cobblestone', count: 10 },
    });

    let caught: unknown;
    try {
      await skillSmelt(rig.bot as never, 'cobblestone', 16, 'coal', rig.ctx as never, rig.at);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(SkillBlocked);
    const msg = (caught as Error).message;
    expect(msg).toContain('燃料槽已有木炭×14');
    expect(msg).toContain('不能直接混放煤炭');
    expect(msg).toContain('fuel:"charcoal"');
    expect(msg).toContain('"skill":"take"');
    expect(msg).not.toContain('箱子满了或包满了');
    expect(rig.putFuel).not.toHaveBeenCalled();
    expect(rig.putInput).not.toHaveBeenCalled();
  });

  it('clamps fuel and input deposits to remaining stack room when topping up a partially loaded furnace', async () => {
    const rig = makeFurnaceRig([['cobblestone', 32], ['charcoal', 64]], {
      input: { name: 'cobblestone', count: 50 },
      fuel: { name: 'charcoal', count: 14 },
      onPutInput: (itemType, _meta, count) => {
        rig.setCurInput(registry.items[itemType].name, 50 + count);
        rig.changeCarried(registry.items[itemType].name, -count);
        rig.client.emit('craft_progress_bar', { windowId: rig.windowId, property: 0, value: 1200 });
        rig.client.emit('craft_progress_bar', { windowId: rig.windowId, property: 1, value: 1600 });
        rig.client.emit('craft_progress_bar', { windowId: rig.windowId, property: 2, value: 20 });
        rig.client.emit('craft_progress_bar', { windowId: rig.windowId, property: 3, value: 200 });
      },
    });

    const receipt = await skillSmelt(rig.bot as never, 'cobblestone', 32, 'charcoal', rig.ctx as never, rig.at);
    expect(rig.putFuel).toHaveBeenCalledWith(registry.itemsByName.charcoal.id, 0, 50);
    expect(rig.putInput).toHaveBeenCalledWith(registry.itemsByName.cobblestone.id, 0, 14);
    expect(receipt).toContain('圆石×14');
    expect(receipt).toContain('木炭×50');
  });

  it('skips putFuel cleanly when fuel slot is already a full stack of the requested fuel', async () => {
    const rig = makeFurnaceRig([['cobblestone', 8], ['charcoal', 10]], {
      fuel: { name: 'charcoal', count: 64 },
      onPutInput: (itemType, _meta, count) => {
        rig.setCurInput(registry.items[itemType].name, count);
        rig.changeCarried(registry.items[itemType].name, -count);
        rig.client.emit('craft_progress_bar', { windowId: rig.windowId, property: 0, value: 1600 });
        rig.client.emit('craft_progress_bar', { windowId: rig.windowId, property: 1, value: 1600 });
        rig.client.emit('craft_progress_bar', { windowId: rig.windowId, property: 2, value: 4 });
        rig.client.emit('craft_progress_bar', { windowId: rig.windowId, property: 3, value: 200 });
      },
    });

    const receipt = await skillSmelt(rig.bot as never, 'cobblestone', 8, 'charcoal', rig.ctx as never, rig.at);
    expect(rig.putFuel).not.toHaveBeenCalled();
    expect(rig.putInput).toHaveBeenCalledWith(registry.itemsByName.cobblestone.id, 0, 8);
    expect(receipt).toContain('燃料槽已有木炭×64未再补料');
  });

  it('includes observed furnace slot state if putInput throws unexpectedly', async () => {
    const rig = makeFurnaceRig([['cobblestone', 8], ['charcoal', 4]], {
      onPutInput: () => { throw new Error('destination full'); },
    });

    await expect(
      skillSmelt(rig.bot as never, 'cobblestone', 8, 'charcoal', rig.ctx as never, rig.at),
    ).rejects.toThrow(/当前输入槽空,燃料槽木炭×4,输出槽空/);
  });

  it('fails clearly when input slot is already full of the same item without attempting deposits', async () => {
    const rig = makeFurnaceRig([['cobblestone', 16], ['charcoal', 8]], {
      input: { name: 'cobblestone', count: 64 },
      fuel: { name: 'charcoal', count: 8 },
    });

    await expect(
      skillSmelt(rig.bot as never, 'cobblestone', 16, 'charcoal', rig.ctx as never, rig.at),
    ).rejects.toThrow(/输入槽已满.*圆石×64/);
    expect(rig.putFuel).not.toHaveBeenCalled();
    expect(rig.putInput).not.toHaveBeenCalled();
  });

  it('does not credit old output to a rejected deposit while the furnace is already working', async () => {
    const rig = makeFurnaceRig([['cobblestone', 8], ['charcoal', 2]], {
      input: { name: 'cobblestone', count: 5 }, fuel: { name: 'charcoal', count: 64 },
      fuelProp: 0.5, progressProp: 0.9,
      onPutInput: () => {
        rig.setCurInput('cobblestone', 4);
        rig.setCurOutput('stone', 1);
        rig.furnaceWindow.progress = 0.02;
      },
    });

    await expect(skillSmelt(rig.bot as never, 'cobblestone', 8, 'charcoal', rig.ctx as never, rig.at))
      .rejects.toMatchObject({ code: 'container-transfer-unconfirmed', decision: { status: 'unknown', retryable: false } });
    expect(rig.furnaceWindow.outputItem()?.count).toBe(1);
  });

  it('waits for rollback before accepting a predicted deposit on an active furnace', async () => {
    const rig = makeFurnaceRig([['cobblestone', 8], ['charcoal', 2]], {
      input: { name: 'cobblestone', count: 5 }, fuel: { name: 'charcoal', count: 64 },
      fuelProp: 0.5, progressProp: 0.9,
      onPutInput: (_type, _metadata, count) => {
        rig.setCurInput('cobblestone', 5 + count);
        rig.changeCarried('cobblestone', -count);
        setTimeout(() => {
          rig.setCurInput('cobblestone', 4);
          rig.setCurOutput('stone', 1);
          rig.changeCarried('cobblestone', count);
          rig.furnaceWindow.progress = 0.02;
        }, 100);
      },
    });

    await expect(skillSmelt(rig.bot as never, 'cobblestone', 8, 'charcoal', rig.ctx as never, rig.at))
      .rejects.toMatchObject({ code: 'container-transfer-unconfirmed' });
  });

  it('distinguishes each carried input balance from the rising furnace stack in a short receipt', async () => {
    const rig = makeFurnaceRig([['cod', 4], ['salmon', 1]], {
      fuel: { name: 'oak_planks', count: 2 }, fuelProp: 0.9, progressProp: 0.1,
    });
    for (const left of [3, 2, 1, 0]) {
      const text = await skillSmelt(rig.bot as never, 'cod', 1, 'oak_planks', rig.ctx as never, rig.at);
      const short = text.slice(0, 96);
      expect(short).toContain(`核实投入生鳕鱼×1，随身余${left}`);
      expect(short.includes('多件可用 count')).toBe(left > 1);
      expect(short.includes('勿续投，出成品后用 take 指定本炉 at')).toBe(left === 0);
      expect(rig.furnaceWindow.inputItem()?.count).toBe(4 - left);
    }
    expect(rig.putInput).toHaveBeenCalledTimes(4);
    expect(rig.putFuel).not.toHaveBeenCalled();
    await expect(skillSmelt(rig.bot as never, 'cod', 1, 'oak_planks', rig.ctx as never, rig.at))
      .rejects.toThrow('包里没有生鳕鱼');
    expect(rig.bot.openFurnace).toHaveBeenCalledTimes(4);
  });

  it('reports only the confirmed part of newly deposited input and fuel on an active furnace', async () => {
    const rig = makeFurnaceRig([['cobblestone', 8], ['charcoal', 4]], {
      input: { name: 'cobblestone', count: 5 }, fuel: { name: 'charcoal', count: 6 },
      fuelProp: 0.5, progressProp: 0.25,
      onPutFuel: () => {
        rig.setCurFuel('charcoal', 7);
        rig.changeCarried('charcoal', -1);
      },
      onPutInput: () => {
        rig.setCurInput('cobblestone', 7);
        rig.changeCarried('cobblestone', -2);
      },
    });

    const receipt = await skillSmelt(rig.bot as never, 'cobblestone', 8, 'charcoal', rig.ctx as never, rig.at);
    expect(receipt).toContain('核实投入圆石×2（请求 8，其余 6 件未核实入炉）');
    expect(receipt).toContain('新增燃料木炭核实了×1');
    expect(receipt.slice(0, 96)).toContain('随身余6');
    expect(receipt).toContain('沿用原炉续料');
    expect(rig.ctx.recordDecision).toHaveBeenCalledWith({
      status: 'partial', unit: 'items', completed: 2, remaining: 6, retryable: false,
    });
  });

  it('does not record the original furnace after a server changes the window during settlement', async () => {
    const rig = makeFurnaceRig([['cobblestone', 8], ['charcoal', 2]], {
      fuel: { name: 'charcoal', count: 64 },
      onPutInput: () => { rig.bot.currentWindow = { id: rig.windowId, type: 'minecraft:generic_9x3' }; },
    });

    await expect(skillSmelt(rig.bot as never, 'cobblestone', 8, 'charcoal', rig.ctx as never, rig.at))
      .rejects.toThrow(/窗口已关闭或被替换/);
    expect(rig.ctx.chests.rememberFurnace).not.toHaveBeenCalled();
    expect(rig.furnaceWindow.close).not.toHaveBeenCalled();
  });

  it('guides callers to use/take/stow/smelt when use(open) is called on a chest or furnace', async () => {
    const makeUseBot = (blockName: string) => Object.assign(new EventEmitter(), {
      registry,
      version: '1.21.1',
      _client: new EventEmitter(),
      entity: { id: 1, position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0), onGround: true, yaw: 0, pitch: 0 },
      game: { dimension: 'overworld', gameMode: 'survival' },
      entities: {},
      players: {},
      inventory: { slots: Array(46).fill(null), selectedItem: null, items: () => [] },
      heldItem: null,
      currentWindow: null,
      blockAt: (p: Vec3) => (Math.floor(p.x) === 1 && Math.floor(p.y) === 64 && Math.floor(p.z) === 0
        ? { name: blockName, position: p, getProperties: () => ({ facing: 'north' }) }
        : { name: 'air', position: p, getProperties: () => ({}) }),
      findBlocks: () => [],
    });

    const ctx = { aborted: () => false } as never;
    await expect(
      skillUse(makeUseBot('chest') as never, { skill: 'use', at: [1, 64, 0], open: true }, ctx),
    ).rejects.toThrow(/不支持 open.*take \/ stow/);

    await expect(
      skillUse(makeUseBot('furnace') as never, { skill: 'use', at: [1, 64, 0], open: true }, ctx),
    ).rejects.toThrow(/不支持 open.*smelt.*take/);
  });
});

// The same registered ID can appear as a vanilla resource location on the
// wire and a bare item name in the player's window.
describe('exact furnace item selectors and early pickup evidence',()=>{
  it('only resolves known vanilla items and never turns an exact selector into a suffix',()=>{
    const rig=makeFurnaceRig([['cooked_cod',16],['cod',2],['oak_planks',3]]);
    expect(pickSmeltInput(rig.bot as never,'minecraft:cod')?.name).toBe('cod');
    expect(pickSmeltInput(rig.bot as never,'minecraft:cooked_cod')?.name).toBe('cooked_cod');
    expect(pickSmeltInput(rig.bot as never,'minecraft:planks')).toBeUndefined();
    expect(pickSmeltInput(rig.bot as never,'planks')?.name).toBe('oak_planks');
    expect(matchMaterialName(registry,'mod:cod','cod')).toBe(false);
    expect(matchMaterialName(registry,'mod:cod','cod_mod:cod')).toBe(false);
    expect(matchMaterialName(registry,'mod:cod','mod:cod')).toBe(true);
    expect(matchMaterialName(registry,'minecraft:cod','cooked_cod')).toBe(false);
    expect(matchMaterialName(null,'minecraft:cod','cod')).toBe(false);
    expect(matchMaterialName(registry,'minecraft:cod','mod:cod')).toBe(false);
    expect(matchMaterialName(registry,'minecraft:planks','oak_planks')).toBe(false);
  });

  it('accepts a registered input and fuel with the vanilla namespace',async()=>{
    const rig=makeFurnaceRig([['cod',2],['charcoal',3]],{
      onPutFuel: (type,_meta,count)=>{
        rig.changeCarried(registry.items[type].name,-count);
        rig.setCurFuel('charcoal',count);
        rig.client.emit('craft_progress_bar',{windowId:rig.windowId,property:0,value:350});
        rig.client.emit('craft_progress_bar',{windowId:rig.windowId,property:2,value:13});
      },
    });
    await skillSmelt(rig.bot as never,'minecraft:cod',1,'minecraft:charcoal',rig.ctx as never,rig.at);
    expect(rig.putFuel.mock.calls[0]?.[0]).toBe(registry.itemsByName.charcoal.id);
    expect(rig.putInput.mock.calls[0]?.[0]).toBe(registry.itemsByName.cod.id);
  });

  it('matches a namespaced cooked output, verifies the actual gain and never pulls the raw stack',async()=>{
    const rig=makeFurnaceRig([['cooked_cod',1]],{input:{name:'cod',count:2},output:{name:'cooked_cod',count:1}});
    rig.furnaceWindow.takeOutput.mockImplementationOnce(async()=>{
      rig.setCurOutput(null);
      rig.changeCarried('cooked_cod',1);
    });
    const recordDecision=vi.fn();
    const receipt=await skillTakeAt(rig.bot as never,{skill:'take',at:rig.at,item:'minecraft:cooked_cod',count:1},{...rig.ctx,recordDecision} as never);
    expect(recordDecision).toHaveBeenCalledWith({furnaceOutput:{item:'cooked_cod',count:1}});
    expect(receipt).toContain('熟鳕鱼');
    expect(rig.furnaceWindow.takeOutput).toHaveBeenCalledOnce();
    expect(rig.furnaceWindow.inputItem()?.count).toBe(2);
  });

  it.each([true,false])('separates empty output from verified heat and progress (active=%s)',async active=>{
    const rig=makeFurnaceRig([],{input:{name:'cod',count:3},fuelProp:active?0.3:0,progressProp:0.4});
    await expect(skillTakeAt(rig.bot as never,{skill:'take',at:rig.at,item:'minecraft:cooked_cod',count:1},rig.ctx as never))
      .rejects.toThrow(active?/进度.*约 6 秒.*核对/:/未同时确认.*炉火.*进度/);
    expect(rig.furnaceWindow.takeOutput).not.toHaveBeenCalled();
    expect(rig.furnaceWindow.inputItem()?.count).toBe(3);
    expect(rig.furnaceWindow.close).toHaveBeenCalledOnce();
  });
});

describe('authorized reuse of fuel in a named furnace', () => {
  it.each(['oak_planks','minecraft:oak_planks'])('does not require a second stack of %s in the bag', async fuel => {
    const rig=makeFurnaceRig([['beef',2],['jungle_planks',2],['stick',19]],{
      fuel:{name:'oak_planks',count:2}, fuelProp:0.9, progressProp:0.02,
    });
    const text=await skillSmelt(rig.bot as never,'beef',2,fuel,rig.ctx as never,rig.at);
    expect(rig.putInput).toHaveBeenCalledTimes(1);
    expect(rig.putFuel).not.toHaveBeenCalled();
    expect(text).toContain('燃料槽已有橡木木板×2未再补料');
    expect(text).not.toContain('已烧好');
    expect(rig.ctx.diag.write).toHaveBeenCalledWith(expect.objectContaining({
      event:'smelt-loaded',data:expect.objectContaining({confirmed:{input:2,fuel:0}}),
    }));
    expect(rig.furnaceWindow.close).toHaveBeenCalledTimes(1);
  });

  it('does not seek or place a furnace for a missing stack without an explicit destination',async()=>{
    const rig=makeFurnaceRig([['beef',2]],{fuel:{name:'oak_planks',count:2}});
    await expect(skillSmelt(rig.bot as never,'beef',2,'oak_planks',rig.ctx as never)).rejects.toThrow(/包里没有.*at/);
    expect(rig.bot.openFurnace).not.toHaveBeenCalled();
  });

  it.each([
    ['empty',null,null,null],
    ['different fuel',{name:'stick',count:1},null,null],
    ['other product',{name:'oak_planks',count:1},null,{name:'glass',count:1}],
    ['other input',{name:'oak_planks',count:1},{name:'sand',count:1},null],
    ['stale output with no fuel',null,null,{name:'glass',count:1}],
  ] as const)('leaves the station untouched on %s',async(_,fuel,input,output)=>{
    const rig=makeFurnaceRig([['beef',2],['stick',3]],{fuel,input,output,fuelProp:0.8});
    await expect(skillSmelt(rig.bot as never,'beef',2,'oak_planks',rig.ctx as never,rig.at)).rejects.toBeInstanceOf(SkillBlocked);
    expect(rig.putFuel).not.toHaveBeenCalled();
    expect(rig.putInput).not.toHaveBeenCalled();
    expect(rig.furnaceWindow.takeOutput).not.toHaveBeenCalled();
    expect(rig.furnaceWindow.close).toHaveBeenCalledTimes(1);
  });

  it('gives a usable station and exact alternate choice instead of silently spending another fuel',async()=>{
    const rig=makeFurnaceRig([['beef',2],['charcoal',4]],{fuel:{name:'oak_planks',count:2}});
    await expect(skillSmelt(rig.bot as never,'beef',2,'charcoal',rig.ctx as never,rig.at))
      .rejects.toThrow(/at:\[-683,63,430\].*fuel:"oak_planks".*沿用/);
    expect(rig.putInput).not.toHaveBeenCalled();
    expect(rig.putFuel).not.toHaveBeenCalled();
  });

  it('requires an immediate fuel re-read, including while swapping between two loaded stacks',async()=>{
    const rig=makeFurnaceRig([['beef',2]],{fuel:{name:'oak_planks',count:2}});
    let reads=0;
    const fuelRead=rig.furnaceWindow.fuelItem;
    rig.furnaceWindow.fuelItem=()=>++reads===1 ? fuelRead() : makeItem('charcoal',1);
    await expect(skillSmelt(rig.bot as never,'beef',2,'oak_planks',rig.ctx as never,rig.at)).rejects.toBeInstanceOf(SkillBlocked);
    expect(reads).toBeGreaterThan(1);
    expect(rig.putInput).not.toHaveBeenCalled();
    expect(rig.putFuel).not.toHaveBeenCalled();
  });
});

it('does not offer a spent bucket as a fuel source',async()=>{
  const rig=makeFurnaceRig([['beef',2]],{fuel:{name:'bucket',count:1}});
  await expect(skillSmelt(rig.bot as never,'beef',2,'bucket',rig.ctx as never,rig.at)).rejects.toBeInstanceOf(SkillBlocked);
  expect(rig.putInput).not.toHaveBeenCalled();
  expect(rig.putFuel).not.toHaveBeenCalled();
});

it('still accepts confirmed ignition with an empty bucket returned by the supplied lava',async()=>{
  const rig=makeFurnaceRig([['beef',2],['lava_bucket',1]],{progressProp:0.1, fuelProp:0.9,
    onPutFuel:()=>{rig.setCurFuel('bucket',1);rig.changeCarried('lava_bucket',-1);}});
  const text=await skillSmelt(rig.bot as never,'beef',2,'lava_bucket',rig.ctx as never,rig.at);
  expect(text).toContain('核实投入');
  expect(rig.putInput).toHaveBeenCalledTimes(1);
});

describe('food recovery without silently choosing a server recipe', () => {
  it.each(['wheat','rotten_flesh'])('reports unconfirmed %s from occupied slots without another ignition instruction', input => {
    const rig=makeFurnaceRig([]);
    const win={ id:31, title:'Furnace', slots:[makeItem(input,3),makeItem('coal',12),null], fuel:0, progress:0 };
    const receipt=rememberWindow(rig.bot as never,rig.ctx as never,{x:1,y:64,z:3},'furnace',win as never);
    expect(receipt).toContain('原版');
    expect(receipt).toContain('"item":"'+input+'"');
    expect(receipt).toContain('煤炭×12');
    expect(receipt).not.toContain('装料点火');
    expect(receipt).toMatch(input==='wheat'?/工作台.*bread/:/腐肉.*熟肉/);
    expect(rig.putInput).not.toHaveBeenCalled();
    expect(rig.putFuel).not.toHaveBeenCalled();
  });

  it.each(['wheat','rotten_flesh'])('reports a recipe mismatch only after a real no-progress trial with %s',async item=>{
    const rig=makeFurnaceRig([[item,3],['coal',2]]);
    const request=skillSmelt(rig.bot as never,item,3,'coal',rig.ctx as never,rig.at);
    await expect(request).rejects.toThrow(/原版.*本服/);
    expect(rig.putInput).toHaveBeenCalledOnce();
    expect(rig.furnaceWindow.inputItem()?.name).toBe(item);
  });

  it.each(['cod','wheat'])('respects live positive progress for %s, including custom recipes', input=>{
    const rig=makeFurnaceRig([]);
    const win={id:44,title:'Furnace',slots:[makeItem(input,2),makeItem('coal',7),null],fuel:0.86,progress:0.51};
    const text=rememberWindow(rig.bot as never,rig.ctx as never,{x:1,y:64,z:3},'furnace',win as never);
    expect(text).not.toMatch(/原版|装料点火|收回/);
    expect(text).toContain('进度');
  });

  it('leaves an empty furnace eligible for loading',()=>{
    const rig=makeFurnaceRig([]);
    const text=rememberWindow(rig.bot as never,rig.ctx as never,{x:1,y:64,z:3},'furnace',
      {id:45,title:'Furnace',slots:[null,null,null]} as never);
    expect(text).toContain('装料点火');
  });
  it.each([[0,3,'可用3'],[2,3,'还差2'],[0,1,'还差2']] as const)(
    'uses the confirmed post-close total less %s reserved units when recovering %s raw wheat',async(floor,n,expected)=>{
      const rig=makeFurnaceRig([],{input:{name:'wheat',count:n}});
      const takeInput=vi.fn(async()=>{rig.setCurInput(null);rig.changeCarried('wheat',n)});
      Object.assign(rig.furnaceWindow,{takeInput});
      const result=await skillTakeAt(rig.bot as never,{skill:'take',at:rig.at,item:'wheat',count:n},
        {...rig.ctx,materialFloor:()=>floor} as never);
      expect(takeInput).toHaveBeenCalledOnce();
      expect(result).toContain('仅取回原料');
      expect(result).toContain(expected);
      expect(result.includes('"item":"bread"')).toBe(n-floor>=3);
    });
});
