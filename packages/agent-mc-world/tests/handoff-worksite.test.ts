import type { Bot } from 'mineflayer';
import { afterEach, expect, it } from 'vitest';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

const cleanups: Array<() => void> = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });

function fixture() {
  const h = methodHarness('1.21.1');
  cleanups.push(h.close, installWorldIdentity(h.bot as unknown as Bot));
  const w = h.world as any;
  w.bridge.retune = () => {};
  const level = (name: string) => h.bot._client.emit('respawn', { worldName: name });
  level('minecraft:test');
  w.goalTable();
  const read = (key: string) => h.world.requestFacts()?.parts?.find(p => p.key === key)?.text;
  const layer = (y: number) => Array.from({ length: 9 }, (_, z) => Array.from({ length: 9 }, (_, x) =>
    !y || (x === 0 || x === 8 || z === 8 || (z === 0 && (x !== 4 || y > 2))) ? 1 : 0));
  const plan = acceptBlueprint({ size_xyz: [9, 4, 9], axis_order: 'YZX', site_mode: 'new',
    palette: ['minecraft:air', 'minecraft:cobblestone'], layers: [0,1,2,3].map(layer) });
  if (!plan.ok) throw Error('fixture must be valid');
  const site = (key: string, x: number, measured?: number) => {
    w.blueprints.save({ key, name: key }, plan);
    w.blueprints.bind(key,[x,64,7],Date.now()-1000);
    if (measured !== undefined) w.blueprints.progress(key,0,{matchedCells:measured,totalCells:160});
  };
  const receipt = (taskId:number, skill:string, kind:string, prefix='') => {
    w.onTaskReport({taskId,kind,text:'private report body',steps:[{
      step:1,skill,what:prefix+'按蓝图「hut」施工,锚点 (12, 64, 7)',
      outcome:kind === 'done' ? 'ok':'partial',why:kind === 'done' ? null : 'missing stone',
    }]});
  };
  return { w, site, level, receipt, read };
}

it('keeps only the most recent measured unfinished site, subordinate to an explicit binding',()=>{
  const {w,site,read}=fixture();
  site('old',42,20);
  w.blueprints.binding('old').at -= 500;
  site('hut',12,91); site('full',7,160); site('not-started',15); site('empty',17,0);
  w.setGoal({add:{text:'build house',plan:[{do:'work',judgment:'verified'}]}});
  w.goalTable().list[0].blueprint='old';
  expect(read('construction')).toContain('#1 old @[42,64,7]');
  expect(read('construction')).not.toContain('hut');
  w.setGoal({drop:1});
  expect(w.goalTable().list).toHaveLength(1);
  const cancel = {slot:1,expectedRevision:w.goalTable().list[0].revision,reason:'owner cancelled'};
  expect(w.setGoal({drop:{...cancel,cancelProject:'hut'}})).toContain('已开工，未撤销');
  expect(read('construction')).toContain('#1 old @[42,64,7]');
  w.setGoal({drop:{...cancel,cancelProject:'old'}});
  const line = read('construction');
  expect(line).toContain('hut @[12,64,7] 上次实测 91/160 格');
  expect(line).toContain('勿自动续单');
  expect(line).not.toMatch(/old|empty|not-started|full/);
  expect(w.goalTable().list).toHaveLength(0);
});

it('retains site obstruction across micro actions and simulation but clears it after real build success',()=>{
  const {site,read,receipt}=fixture(); site('hut',12,91);
  receipt(1,'build','partial');receipt(2,'look','done');receipt(3,'goto','done');
  receipt(4,'build','done','试算:');
  expect(read('lastObstacle')).toContain('missing stone');
  expect(read('lastObstacle')).not.toContain('private report');
  receipt(5,'build','done');
  expect(read('lastObstacle')).toBeUndefined();
});

it('drops stale, rebound and other-world site evidence',()=>{
  const {w,site,read,receipt,level}=fixture(); site('hut',12,91);
  receipt(1,'build','partial');w.lastFinishedTask.at -= 181000;
  expect(read('lastObstacle')).toBeUndefined();
  receipt(2,'build','blocked');
  expect(read('lastObstacle')).toContain('missing stone');
  w.blueprints.bind('hut',[21,64,7]);
  w.blueprints.progress('hut',0,{matchedCells:3,totalCells:160});
  expect(read('lastObstacle')).toBeUndefined();
  level('minecraft:another');
  expect(read('construction')).toBeUndefined();
  expect(read('lastObstacle')).toBeUndefined();
});

it('supersedes stale procurement estimates with nearby channel evidence after a dropped goal without resuming it',()=>{
  const {w,level,read}=fixture();
  const accepted=acceptBlueprint({size_xyz:[3,2,3],axis_order:'YZX',site_mode:'new',
    palette:['minecraft:dirt','minecraft:water[level=0]','minecraft:farmland[moisture=0]'],
    layers:[[[0,0,0],[0,0,0],[0,0,0]],[[2,1,2],[2,1,2],[2,1,2]]]});
  if (!accepted.ok) throw Error(JSON.stringify(accepted.failures));
  w.blueprints.save({key:'plot',name:'plot'},accepted);
  w.blueprints.bind('plot',[3,64,7],Date.now()-1000);
  w.blueprints.progress('plot',0,{matchedCells:12,totalCells:18});
  const bot=w.bridge.bot, previous=bot.blockAt;
  bot.blockAt=(p:{x:number;y:number;z:number})=>{
    if(p.x<3 || p.x>5 || p.z<7 || p.z>9 || p.y<64 || p.y>65) return previous(p);
    const name=p.y===64?'dirt':p.x===4?'water':'farmland';
    return {name,position:p,getProperties:()=>name==='water'?{level:p.z===7?1:0}:{}};
  };
  expect(read('construction')).toContain('待补源水 1 格');
  expect(read('construction')).toContain('其余用料无需再收集');
  const waterProbe = (y:number) => w.runCheck({checks:[{at:[4,y,8],is:'water'}]});
  expect(waterProbe(64)).toContain('设计水层 Y=65，所查 Y=64 不是水层');
  expect(waterProbe(65)).toContain('全图 17/18 格，待补源水 1 格');
  expect(waterProbe(65)).not.toContain('不是水层');
  expect(w.goalTable().list).toHaveLength(0);
  bot.blockAt=previous;
  level('minecraft:other');
  expect(waterProbe(65)).not.toContain('设计水层');
  expect(read('construction')).toBeUndefined();
});
