import { createRequire } from 'node:module';
import { afterEach, expect, it, vi } from 'vitest';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

const dep = createRequire(createRequire(import.meta.url).resolve('mineflayer'));
const close: (() => void)[] = [];
afterEach(() => { for (const fn of close.splice(0)) fn(); });

async function setup(version = '1.21.11', item = 'white_wool', count = 3) {
  const h = methodHarness(version);
  close.push(h.close);
  const w = h.world as any, bot = h.bot as any;
  const Recipe = dep('prismarine-recipe')(bot.registry).Recipe;
  const Item = dep('prismarine-item')(bot.registry);
  w.cfg.username = 'fixture';
  installWorldIdentity(bot);
  bot._client.emit('login', { worldName: 'minecraft:overworld' });
  w.goalLoadedRealm = w.realmKey();
  bot.recipesAll = vi.fn((id: number) => Recipe.find(id, null));
  bot.craft = vi.fn();
  const slots = bot.inventory.slots;
  bot.inventory.items = () => slots.slice(9,45).filter(Boolean);
  function set(slot: number, name: string, qty: number) {
    slots[slot] = qty ? new Item(bot.registry.itemsByName[name].id, qty) : null;
  }
  set(9, 'string', 12);
  const call = (name: string, args: unknown = {}) => w.tools().find((x:any) => x.name === name)
    .handler(args, { role: 'test', log: h.host.log, round: 1 });
  const goal = () => call('mc_goal');
  const bag = (args: unknown) => call('mc_bag', args);
  const added = await call('mc_goal',{ add: { text: '另有一次野外寻访', plan: [
    { do: '找动物', judgment: '目击动物' },
    { do: '补齐原料', verify: { source: 'inventory', item, count: '>=' + count } },
  ] } });
  expect(added.failed).not.toBe(true);
  const g = w.goalTable().list[0];
  g.status = 'blocked';
  g.blockerKind = 'other';
  const facts = () => w.requestFacts().parts.filter((p:any) => p.key === 'goalMaterials').map((p:any) => p.text).join('');
  return { w, bot, set, g, bag, goal, facts };
}

it.each(['1.21.1','1.21.11'])('shows a counted pocket recipe while preserving the distinct field step (%s)', async version => {
  const { w, bot, g, set, goal, bag, facts } = await setup(version);
  set(9, 'string', 58);
  const clone = structuredClone(g);
  w.goalTable().list.push({...clone, slot:2});
  const option = { source:'version-recipe',status:'candidate',item:'white_wool', carried:0, required:3, output:3, input:{item:'string',carried:58,consume:12},
    step:2, slot:1, skillCall:{skill:'craft',item:'white_wool',count:3} };
  const out = await goal();
  expect(out.data.goalCraftOption).toMatchObject(option);
  expect(out.text.match(/随身合成备选/g)).toHaveLength(1);
  expect(out.text).toContain('线×12');
  expect(out.text).toContain('白色羊毛×3');
  expect(facts()).toContain('随身合成备选');
  expect((await bag({item:'white_wool'})).data.goalCraftOption).toMatchObject(option);
  expect((await bag({item:'stick'})).data.goalCraftOption).toBeUndefined();
  expect((await bag({detail:'slots'})).data.goalCraftOption).toBeUndefined();
  expect(g).toEqual(clone);
  expect(bot.craft).not.toHaveBeenCalled();
  set(10,'white_wool',2);
  expect((await goal()).data.goalCraftOption).toMatchObject({carried:2,output:1,input:{consume:4}});
  set(10,'white_wool',3);
  expect((await goal()).data.goalCraftOption).toBeUndefined();
  expect(facts()).not.toContain('随身合成备选');
});

it.each(['short','cursor','occupied','busy','oldScope','unknown','paused','measured','project','future','le','other','protected','named','delivery','reserved','no recipe','failed provider','held','verified dependency'])(
  'offers no spendable recipe on %s', async reason => {
    const { w, bot, g, set, goal } = await setup();
    const s = g.plan.steps[1];
    switch (reason) {
      case 'short': set(9,'string',11); break;
      case 'cursor': bot.inventory.selectedItem=bot.inventory.slots[9]; break;
      case 'occupied': bot.inventory.slots[2]=bot.inventory.slots[9]; break;
      case 'busy': bot.currentWindow={items:()=>[],slots:[]}; break;
      case 'oldScope': bot._client.emit('respawn',{worldName:'minecraft:other'}); break;
      case 'unknown': w.bridge.invSynced=false;break;
      case 'paused': g.status='paused'; break;
      case 'measured': s.state='verified'; break;
      case 'project': g.evidenceScope='issued'; break;
      case 'future': s.dependsOn=['not-yet'];break;
      case 'le': s.verify[0].count.op='<=';break;
      case 'other': s.verify=null;g.text='制造 white_wool ×3';break;
      case 'protected': vi.spyOn(w.policy,'get').mockReturnValue({...w.policy.get(),reserve:['string']});break;
      case 'named': Object.defineProperty(bot.inventory.slots[9],'customName',{value:'keep'});break;
      case 'delivery': w.deliveryStock=()=>new Map([['string',1]]);break;
      case 'reserved': w.reservedGoalMaterials=()=>[{item:'string',required:1}];break;
      case 'held': g.recheckHold=true; break;
      case 'verified dependency': s.verify.push({source:'position',region:{x:0,y:1,z:2,radius:3}});break;
      case 'failed provider': bot.recipesAll=()=>{throw new Error('recipe registry unavailable')};break;
      case 'no recipe': bot.recipesAll=()=>[];break;
    }
    const r = await goal();
    expect(r.failed).not.toBe(true);
    expect(r.data?.goalCraftOption).toBeUndefined();
    expect(bot.craft).not.toHaveBeenCalled();
  });

it('uses yield and rounds up whole batches, even with partial stock and a floor', async () => {
  const { w,set,goal } = await setup('1.21.11','oak_planks',6);
  set(9,'oak_log',3);set(10,'oak_planks',1);
  w.reservedGoalMaterials=()=>[{item:'oak_log',required:1}];
  expect((await goal()).data.goalCraftOption).toMatchObject({item:'oak_planks',required:6,carried:1,output:8,
    input:{item:'oak_log',consume:2,available:2},skillCall:{count:5}});
  set(9,'oak_log',2);
  expect((await goal()).data.goalCraftOption).toBeUndefined();
});

it('does not imply a crafting table is available for a three-cell row', async () => {
  const { set,goal } = await setup('1.21.11','bread',1);
  set(9,'wheat',3);
  expect((await goal()).data.goalCraftOption).toBeUndefined();
});

it('does not spend an ingredient another live goal reserves', async () => {
  const {w,goal} = await setup();
  const input = structuredClone(w.goalTable().list[0]);
  input.status = 'active';
  input.slot = 3;
  input.plan.steps = [{...input.plan.steps[1], do: '保留原料', verify: [
    {source:'inventory',item:'string',count:{op:'>=', n:13}},
  ]}];
  w.goalTable().list.push(input);
  const result = await goal();
  expect(result.data.goalMaterials).toEqual(expect.arrayContaining([
    expect.objectContaining({ item:'string', reserved:12, missing:1 }),
  ]));
  expect(result.data.goalCraftOption).toBeUndefined();
});

it('retains live stock when an active goal is short without completing it', async () => {
  const { g,goal,facts } = await setup();
  g.status = 'active';
  g.plan.steps.shift();
  const result = await goal();
  expect(result.data.goalMaterials).toEqual(expect.arrayContaining([
    expect.objectContaining({ item:'white_wool', carried:0, missing:3 }),
  ]));
  expect(result.data.goalCraftOption).toMatchObject({step:1, carried:0, input:{consume:12}});
  expect(facts()).toContain('随身合成备选');
  expect(g.plan.steps[0].state).toBe('pending');
});

it('retains the source lead without a call on a full pack, then recomputes after freeing space', async () => {
  const { set, goal } = await setup();
  for (let i = 10; i < 45; i++) set(i,'stone',64);
  const full = await goal();
  expect(full.data.goalCraftOption).toMatchObject({status:'check-space',input:{item:'string', consume:12}});
  expect(full.data.goalCraftOption.skillCall).toBeUndefined();
  expect(full.text).toContain('满包，先腾格再核对');
  set(10,'stone',0);
  expect((await goal()).data.goalCraftOption).toMatchObject({status:'candidate', skillCall:{count:3}});
  set(9,'string',0);
  expect((await goal()).data.goalCraftOption).toBeUndefined();
});

async function transferSetup(version = '1.21.11') {
  const r = await setup(version);
  const { w, bot, g, set } = r;
  g.status = 'active';
  g.plan.steps.shift();
  set(9,'string',0);
  const p = { x:18, y:65, z:34 };
  const scope = w.campScope();
  expect(scope).toBeTruthy();
  const remember = (count: number) => w.chestBook().remember(bot.game.dimension,p,
    count ? [{name:'string',count}] : [],1,27,'chest');
  remember(30);
  const record = (count = 30, key = scope) => w.campStock.recordDeposit(key,p,'string',count,Date.now());
  return {...r,remember,record};
}

it.each(['1.21.1','1.21.11'])('uses the last personal transfer as an unconfirmed route, never as carried stock (%s)', async version => {
  const { record, g, bot, set, goal, bag, facts } = await transferSetup(version);
  expect((await goal()).data?.goalCraftOption).toBeUndefined();
  record(30,'another/account');
  expect((await goal()).data?.goalCraftOption).toBeUndefined();
  record();
  const source = { status:'check-storage',shortBy:12,deposit:{at:[18,65,34],deposited:30},
    item:'white_wool',carried:0,required:3,output:3,input:{item:'string',carried:0,available:0,consume:12} };
  const result = await goal();
  expect(result.data.goalCraftOption).toMatchObject(source);
  expect(result.data.goalCraftOption.skillCall).toBeUndefined();
  expect(result.data.goalMaterials).toEqual(expect.arrayContaining([
    expect.objectContaining({item:'white_wool',carried:0,missing:3}),
  ]));
  expect(result.text).toMatch(/先核.*权限.*未计入库存/u);
  expect(facts()).toContain('[18,65,34]');
  expect((await bag({item:'white_wool'})).data.goalCraftOption).toMatchObject(source);
  expect((await bag({item:'cobblestone'})).data.goalCraftOption).toBeUndefined();
  set(10,'string',4);
  expect((await goal()).data.goalCraftOption).toMatchObject({status:'check-storage',shortBy:8,input:{carried:4,available:4}});
  set(10,'string',12);
  const inHand = (await goal()).data.goalCraftOption;
  expect(inHand).toMatchObject({status:'candidate',skillCall:{skill:'craft',item:'white_wool',count:3}});
  expect(inHand.deposit).toBeUndefined();
  expect(g.plan.steps[0].state).toBe('pending');
  expect(bot.craft).not.toHaveBeenCalled();
});

it.each(['reopened','dimension','overclaim','short','reserved','protected','held','unavailable'])(
  'hides a pocket supply lead on %s', async scenario => {
    const { w, g, bot, goal, remember, record } = await transferSetup();
    record(scenario==='short' ? 11 : scenario==='overclaim' ? 31 : 30);
    switch (scenario) {
      case 'reopened': remember(0); break;
      case 'dimension': bot._client.emit('respawn',{ worldName:'custom:elsewhere' }); break;
      case 'reserved': w.reservedGoalMaterials=()=>[{item:'string',required:19}]; break;
      case 'protected': vi.spyOn(w.policy,'get').mockReturnValue({...w.policy.get(),reserve:['string']}); break;
      case 'held': g.recheckHold=true;break;
      case 'unavailable': w.bridge.invSynced=false;break;
    }
    const result = await goal();
    expect(result.data?.goalCraftOption).toBeUndefined();
    expect(result.text ?? result).not.toContain('[18,65,34]');
  });

it('prefers a current in-hand option over a box even when the first goal has a transfer',async () => {
  const { record, w, g, set, goal } = await transferSetup();
  record();
  const next = structuredClone(g);
  next.slot=2;
  next.plan.steps[0].verify[0].item='oak_planks';
  w.goalTable().list.push(next);
  set(10,'oak_log',1);
  expect((await goal()).data.goalCraftOption).toMatchObject({status:'candidate',item:'oak_planks',skillCall:{count:3}});
});

it.each(['1.21.1', '1.21.11'])('does not replenish wool for a parked search after a bed was crafted (%s)', async version => {
  const { w, set, g, goal, facts, bag } = await setup(version);
  const current = structuredClone(g);
  current.slot = 2;
  current.status = 'active';
  delete current.blockerKind;
  current.text = '在工作台制作一张床';
  current.plan.steps = [{ ...current.plan.steps[0], do: '合成三块羊毛', judgment: '随身white_wool≥3' }];
  w.goalTable().list.push(current);
  set(9, 'string', 17);
  set(10, 'white_wool', 3);
  expect((await goal()).data.goalCraftOption).toBeUndefined();
  // Now the wool has been consumed by the active order. The older
  // exploration plan still has an unrelated mechanical inventory test.
  set(10, 'white_wool', 0);
  set(11, 'white_bed', 1);
  expect((await goal()).data.goalCraftOption).toBeUndefined();
  expect((await bag({item: 'white_wool'})).data.goalCraftOption).toBeUndefined();
  expect(facts()).not.toContain('随身合成备选');
  expect(g.status).toBe('blocked');
  expect(current.plan.steps[0].state).toBe('pending');
  current.status = 'paused';
  expect((await goal()).data.goalCraftOption).toMatchObject({slot: 1, output: 3});
});

it.each(['1.21.1', '1.21.11'])('uses the active shortage before a parked request in either slot order (%s)', async version => {
  const { w, set, g, goal, facts } = await setup(version);
  const current = structuredClone(g);
  current.slot = 2;
  current.status = 'active';
  delete current.blockerKind;
  current.text = '用一块羊毛做装饰';
  current.plan.steps[1].verify[0].count.n = 1;
  w.goalTable().list.push(current);
  set(9, 'string', 12);
  for (let i = 0; i < 2; i++) {
    expect((await goal()).data.goalCraftOption).toMatchObject({slot: 2, required: 1, output: 1});
    expect(facts()).toContain('随身合成备选 #2');
    set(10, 'white_wool', 1);
    expect((await goal()).data.goalCraftOption).toBeUndefined();
    set(10, 'white_wool', 0);
    w.goalTable().list.reverse();
  }
});
