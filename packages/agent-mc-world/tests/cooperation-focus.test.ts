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