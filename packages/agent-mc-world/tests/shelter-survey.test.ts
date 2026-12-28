import {expect,it} from 'vitest';
import {claimsShelter,shelterIssue} from '../core/shelter-survey.ts';
import {WorksBook} from '../core/works.ts';

function house() {
  const cells:[number,number,number][]=[];
  const grid=new Map<string,string>();
  function set(x:number,y:number,z:number,name:string) {
    cells.push([x,y,z]);grid.set([x,y,z].join(','),name);
  }
  for(let x=0;x<=3;x++)for(let z=0;z<=2;z++) {
    for (let y=0;y<=2;y++) if(y!==2||x===0||x===3||z!==1) set(x,y,z,'jungle_planks');
  }
  function survey(light=false) {return shelterIssue(cells, ([x,y,z])=>grid.get([x,y,z].join(','))??(y===0?'grass_block':'air'), light);}
  return {set,survey,grid};
}
it('replays 12+12+10 manual placements and requires a real interior, cover, entrance and indoor light',()=>{
  const h=house();
  expect(h.grid.size).toBe(34);
  expect(h.survey()).toMatch(/4×3.*净空/);
  for(const x of [1,2]) h.set(x,1,1,'air');
  expect(h.survey()).toContain('屋顶');
  h.set(1,3,1,'oak_planks');
  expect(h.survey()).toContain('屋顶');
  h.set(2,3,1,'oak_planks');
  expect(h.survey()).toContain('入口');
  h.set(1,1,0,'oak_door');h.set(1,2,0,'oak_door');
  expect(h.survey()).toBeNull();
  expect(h.survey(true)).toContain('照明');
  h.set(2,1,1,'wall_torch');
  expect(h.survey(true)).toBeNull();
});
it('never borrows an older house, a different world, or a blueprint for loose blocks',()=>{
  const w=new WorksBook(null);
  for (const [x,world,at] of [[1,'a',4],[2,'b',6],[3,'a',7]] as const)
    w.note('overworld',x,64,0,{kind:'built',site:null,block:'stone',world},at);
  expect(w.recentManualBuild('overworld','a',5)).toEqual([[3,64,0]]);
  const goal={text:'找木头搭临时庇护所',blueprint:null} as any;
  expect(claimsShelter(goal)).toBe(true);
  expect(claimsShelter(goal,'已找到原木')).toBe(false);
  expect(claimsShelter(goal,'用木板搭了简易庇护所的地板和四面墙')).toBe(true);
  expect(claimsShelter({...goal,blueprint:'custom'})).toBe(false);
  expect(claimsShelter({...goal,text:'为小屋备料'})).toBe(false);
});

import { MinecraftWorld } from '../core/world.ts';
it('repairs a stale exploration kind only for a unique sited project and explicit construction intent', () => {
  const world = Object.create(MinecraftWorld.prototype) as any;
  const link = (text:string, sited=true) => {
    const keys = ['bay-hut','bay-hut-v2'];
    world.blueprints = { list:()=>keys.map(key=>({key})), get:(key:string)=>keys.includes(key), binding:()=>sited };
    const g = { text,kind:'exploration',blueprint:null };
    world.syncGoalBlueprintLinks({list:[g]});
    return g;
  };
  expect(link('完成林边小屋 bay-hut（去工地继续施工）')).toMatchObject({kind:'build',blueprint:'bay-hut'});
  expect(link('完成林边小屋 bay-hut-v2')).toMatchObject({kind:'build',blueprint:'bay-hut-v2'});
  expect(link('完成林边小屋 bay-hut',false).blueprint).toBeNull();
  expect(link('完成 bay-hut 周围的探索')).toMatchObject({kind:'exploration',blueprint:null});
  expect(link('参观 bay-hut 小屋').blueprint).toBeNull();
  expect(link('完成 bay-hut 或 bay-hut-v2').blueprint).toBeNull();
});

it('selects shelter verification by the work being delivered, not a route landmark', () => {
  const requiresShell = (text:string, work:string[]=[]) => claimsShelter({
    text, plan:{steps:work.map(line=>({do:line}))},
  } as Parameters<typeof claimsShelter>[0]);
  for (const text of [
    '短探：到自建小屋北侧草地实地看一次并安全返回',
    '到自建小屋看一眼，不含建设或扩建',
    '自建小屋验收复查：实地核验两格高净空，确认现状，不含扩建',
    '把小径修好，走到自建木屋门口', '修建一条通往庇护所的石路',
    '从木屋到井边，建一段木桥', '回住所，把采集的木头做成建材',
    'Build a path to the cabin', 'Walk back to the self-built shelter', 'Build a warehouse',
  ]) expect(requiresShell(text),text).toBe(false);
  for (const text of [
    '用原木搭简易庇护所', '林边小屋完工', '新建木屋', '自建小屋', '搭一间路边小屋',
    '扩建自建木屋', '修路后在营地盖小屋', '铺路，随后建一座小屋', 'Build a small cabin',
  ]) expect(requiresShell(text),text).toBe(true);
  expect(requiresShell('营地工程', ['铺完小径', '搭起一座木屋'])).toBe(true);
  expect(requiresShell('修建一条小路', ['沿着旧路回自建小屋', '检查路面'])).toBe(false);
});
