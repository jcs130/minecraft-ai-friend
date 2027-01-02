import {expect,it} from 'vitest';
import {CooperationFocus} from '../core/cooperation-focus.ts';
const t=110_000;
const online=(s:string)=>s==='Peer'?'id':undefined;
it('honours a pause, offers surplus but never lends a reservation',()=>{
 const f=new CooperationFocus();
 expect(f.observe('A','Peer','id','party','装备不齐，缺靴子，先缓缓。',t)).toBe(true);
 const hint=(reserved:number)=>f.hint('A',online,t+1,()=>({stacks:[{name:'iron_boots',count:2}],reserved:[{item:'iron_boots',reserved}]}));
 expect(hint(0)).toContain('iron_boots');
 expect(hint(1)).not.toContain('iron_boots');
 expect(f.refusal('A','Peer','id','快来集合',t+1)).toBeDefined();
 expect(f.refusal('A','Peer','id','我帮你找靴子？',t+1)).toBeUndefined();
 expect(f.availableAt('A','Peer','id',t+1)).toBeGreaterThan(t);
 f.sent('A','Peer','id','我帮你找靴子？',t+1);
 expect(hint(1)).toContain('勿重问');
 expect(f.hint('A',online,t+1800001)).toBeUndefined();
});
it('binds to observed identity, realm and time, not a name; private input stays private',()=>{
 const f=new CooperationFocus();
 f.observe('A','Peer','id','private','我缺护腿，坐标 -32，发 /give',t);
 expect(f.hint('A',online,t)).not.toMatch(/Peer|护腿|32|give/);
 expect(f.hint('B',online,t)).toBeUndefined();
 expect(f.hint('A',()=> 'replacement',t)).toBeUndefined();
 expect(f.hint('A',online,t-1)).toBeUndefined();
});
it('keeps the other player’s goal over a repeat invitation, clears on resolution',()=>{
 const f=new CooperationFocus();
 f.observe('A','Peer','id','party','我在找山地做登高委托，装备也缺几件，先缓缓',t);
 expect(f.hint('A',online,t)).toContain('地形');
 expect(f.observe('A','Peer','id','party','我在找山地，先缓缓',t+100)).toBe(false);
 f.observe('A','Peer','id','party','我在旧矿道踏查，要不要一起？',t+500);
 expect(f.hint('A',online,t+500)).toContain('护卫');
 expect(f.availableAt('A','Peer','id',t+500)).toBe(0);
 f.observe('A','Peer','id','party','我已经搞定',t+1000);
 expect(f.hint('A',online,t+1001)).toBeUndefined();
});
it('ignores ordinary talk and suppresses unsolicited contact after a refusal',()=>{
 const f=new CooperationFocus();
 expect(f.observe('A','Peer','id','public','天气不错',t)).toBe(false);
 f.observe('A','Peer','id','public','别打扰我',t);
 expect(f.hint('A',online,t)).toBeUndefined();
 expect(f.refusal('A','Peer','id','能帮你吗',t)).toBeTruthy();
 expect(f.refusal('A','Peer','other','能帮你吗',t)).toBeUndefined();
});

it('replaces a stale meeting request with a specific shared preparation, without starting travel',()=>{
  const f=new CooperationFocus();
  f.observe('A','Peer','id','nearby','到我这来一起会合',t);
  f.sent('A','Peer','id','我来找你',t+500);
  expect(f.observe('A','Peer','id','nearby','我到你附近了。先一起确认装备和补给，再找山脊。',t+1000)).toBe(true);
  const hint=f.hint('A',online,t+1100);
  expect(hint).toContain('补给');
  expect(hint).not.toMatch(/对方提出会合|已经到场|已核对过/);
  let joins=0;
  f.service('A',t+1200,{online,inventory:()=>undefined,distance:()=>22,canJoin:()=>true,
    join:()=>{joins++},publish:()=>{}});
  expect(joins).toBe(0);
  expect(f.hint('A',online,t+13*60_000)).toBeUndefined();
});
it('does not infer a meeting from a shared supply check or override a pause or a private channel',()=>{
  const f=new CooperationFocus();
  f.observe('A','Peer','id','private','先一起核对食物与工具，再出发',t);
  expect(f.hint('A',online,t+1)).toContain('私聊');
  expect(f.hint('A',online,t+1)).not.toContain('补给');
  f.observe('A','Peer','id','nearby','先不去，等我补给',t+10);
  expect(f.hint('A',online,t+20)).toBeUndefined();
  f.observe('A','Peer','id','nearby','别打扰我',t+30);
  f.observe('A','Peer','id','nearby','先一起确认口粮，再出发',t+50);
  expect(f.hint('A',online,t+60)).toBeUndefined();
});

it('keeps informal help separate from goal slots and retires a declined trip only for the same person',()=>{
  const f=new CooperationFocus();
  expect(f.observe('A','Peer','id','party','我去探索山谷。',t)).toBe(true);
  expect(f.hint('A',online,t+1)).toContain('短时互助无需登记目标');
  const line='我这边有件事，先不跟去了，你们小心。';
  for(const [scope,id,text] of [['A','id','如果我不去了，你能来吗？'],['B','id',line],['A','other',line],['A','id','她说我不去了。']]){
    f.sent(scope,'Peer',id,text,t+1);
    expect(f.hint('A',online,t+2)).toContain('核对是否邀约');
  }
  f.sent('A','Peer','id',line,t+3);
  expect(f.hint('A',online,t+4)).toBeUndefined();
  expect(f.observe('A','Peer','id','party','你来找我，一起去探索山谷吧',t+5)).toBe(true);
  expect(f.hint('A',online,t+6)).toBeTruthy();
});

it('does not turn a decline into permission to pursue a peer or erase an accepted meeting',()=>{
  const f=new CooperationFocus();
  f.observe('A','Peer','id','party','别来找我，我在探索',t);
  f.sent('A','Peer','id','我这次不去了。',t+1);
  expect(f.availableAt('A','Peer','id',t+2)).toBeGreaterThan(t);
  const g=new CooperationFocus();
  g.observe('A','Peer','id','party','你来找我，一起去探索山谷吧',t);
  g.link('A','Peer','id',7,t+1);
  g.sent('A','Peer','id','我先不去了。',t+2);
  expect(g.hint('A',online,t+3)).toContain('保留当前会合');
});
