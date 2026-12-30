import { it, expect } from 'vitest';
import { ObservationDisclosure } from '../src/client/turn-poll.ts';
import { createHash } from 'node:crypto';

const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const text='技能完整说明:\n {"skill":"use","target":"villager"}     示例\n'+' '.repeat(50)+'完整说明'.repeat(220);
it('preserves the first help, changes and explicit plural reads, and never renews on hit',()=>{
  const c=new ObservationDisclosure();
  const call=(at:number,scope='A',args:Record<string,unknown>={skill:'use'},body=text)=>
    c.decisionText(c.epoch,scope,'mc_help',args,{text:body},hash,at)!;
  expect(call(1)).toContain('完整说明'.repeat(220));
  expect(call(1200)).toContain('{"skills":["use"]}');
  expect(call(58000)).toContain('说明未变');
  expect(call(60001)).toContain('完整说明'.repeat(220));
  expect(call(61001,'A',{skills:['use']})).toContain('完整说明'.repeat(220));
  expect(call(61002,'A',undefined,text+'!')).toContain('!');
  expect(call(61003,'B',undefined,text+'!')).toContain('完整说明'.repeat(220));
  c.reset();
  expect(c.decisionText(c.epoch-1,'B','mc_help',{skill:'use'},{text},hash)).toBeUndefined();
  expect(call(61004,'B')).toContain('完整说明'.repeat(220));
});
it('keeps server result, id, claim boundaries, business fields and full SDK data',()=>{
  const c=new ObservationDisclosure();
  const data={requestId:'q-1',generation:'private-transport',username:'name',afterSequence:78,sentAtMs:1200,
    query:'example',arguments:['x'],phase:'replied',requestNonce:false,goal_completed:false,
    outcomeUnknown:false,sentAt:'T1',endedAt:'T2',reply:{data:{generation:12,code:'example',progress:'1/2'},text:'ok',ok:true}};
  const header='A matching server reply was observed. No unique request.\n';
  const raw=header+JSON.stringify(data);
  const project=(text:string,extra={})=>c.decisionText(0,'s','mc_query',{}, {text,data,...extra},hash);
  const short=project(raw)!;
  expect(short.length).toBeLessThan(raw.length);
  expect(short).not.toContain('private-transport');
  expect(JSON.parse(short.split('\n')[1]!)).toMatchObject({requestId:'q-1',query:'example',arguments:['x'],
    reply:data.reply,sentAt:'T1',endedAt:'T2',requestNonce:false,goal_completed:false,outcomeUnknown:false});
  expect(header+JSON.stringify(data)).toBe(raw);
  expect(project(raw,{failed:true})).toBeUndefined();
  expect(project(raw,{execution:{}})).toBeUndefined();
  expect(project(raw,{data:{...data,next_safe_read:{}}})).toBeUndefined();
  expect(project(raw.replace('q-1','q-9'))).toBeUndefined();
  expect(project(raw.slice(0,-1))).toBeUndefined();
});
it('never hides inventory changes or risk notices',()=>{
  const c=new ObservationDisclosure();
  const view={protocol:'agent-mc/inventory-slots/v1',scope:'self',slotSpace:'player-window',filter:null,
    occupiedTable:{columns:['name','count'],rows:[['apple',5]]},freeSlots:2,
    note:' '.repeat(110)+'移走整堆后复查 freeSlots。'};
  const read=(data:unknown)=>c.decisionText(0,'realm','mc_bag',{detail:'slots'},{text:JSON.stringify(data)},hash);
  expect(JSON.parse(read(view)!).occupiedTable).toEqual(view.occupiedTable);
  expect(JSON.parse(read({...view,freeSlots:1})!).freeSlots).toBe(1);
  expect(read({...view,category:'food'})).toBeUndefined();
  expect(read({...view,note:view.note+'warning'})).toBeUndefined();
});
