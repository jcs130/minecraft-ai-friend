import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bot } from 'mineflayer';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { GameMemoryBook, type GameMemoryContext, MemoryReceiptConflict } from '../core/game-memory.ts';
import { MinecraftWorld } from '../core/world.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

const dirs:string[]=[];
function dir() {
  const path=mkdtempSync(join(tmpdir(),'mc-storage-note-'));
  dirs.push(path);
  return path;
}
afterEach(()=>{ for (const d of dirs.splice(0)) rmSync(d,{recursive:true,force:true,maxRetries:3}); });
const note={action:'remember',kind:'place',summary:'基地实测：白床(1,65,0)、箱子(2,65,0)、熔炉(3,65,0)附近',
  content:'白床在 (1,65,0)，旁边 (2,65,0) 是箱子可开。',source:{kind:'agent_note'}};

it.each(['1.21.1','1.21.11'])('checks an exact address on the bound map via mc_memory (%s)',async version=>{
  const r=methodHarness(version,()=>new MinecraftWorld({cfg:structuredClone(MINECRAFT_DEFAULTS),dataDir:dir()}));
  const detach=installWorldIdentity(r.bot as unknown as Bot);
  try {
    r.bot._client.emit('login',{worldState:{name:'test:one'}});
    const tool=r.world.tools().find(t=>t.name==='mc_memory')!;
    const send=async (args:Record<string,unknown>)=>await tool.handler(args,{role:'main',log:r.host.log}) as any;
    r.set(2,65,0,'white_bed');
    for (let i=0;i<3;i++) expect(await send(note)).toMatchObject({failed:true,
      feedback:{terminalNoRetry:true},text:expect.stringContaining('white_bed')});
    r.set(2,65,0,'chest');
    const accepted=await send(note);
    expect(accepted.meta.gameMemory).toMatchObject({saved:true,goalCompleted:false});
    const id=accepted.meta.gameMemory.entry.id;
    r.set(2,65,0,'torch');
    const current=await send({action:'get',id});
    expect(current.meta.gameMemory.entry.newerReceipt).toContain('torch');
    expect(current.meta.gameMemory.entry).toMatchObject({revision:1,summary:note.summary,historical:true});
    const matches=await send({action:'search',query:'白床'});
    expect(matches.meta.gameMemory.entries[0].newerReceipt).toContain('torch');
    expect(matches.text).toContain('torch');
    expect((await send({action:'get',id,revision:1})).meta.gameMemory.entry.newerReceipt).toBeUndefined();
    r.set(1,65,0,'stone');
    r.set(2,65,0,'diamond_ore');
    expect((await send({action:'get',id})).text).not.toContain('diamond_ore');
    expect((await send({action:'get',id})).meta.gameMemory.entry.newerReceipt).toBeUndefined();
    r.set(1,65,0,'air');
    r.set(2,65,0,'barrel');
    expect((await send({action:'get',id})).meta.gameMemory.entry.newerReceipt).toBeUndefined();
    r.bot._client.emit('respawn',{worldState:{name:'test:two'}});
    expect((await send({action:'search',query:'白床'})).meta.gameMemory.entries).toEqual([]);
  } finally {detach(); r.close();}
});

function setup(){
  const book=new GameMemoryBook(dir());
  let reads=0;
  const ctx:GameMemoryContext={scope:{realm:'test',account:'test',agent:'test'},dimension:'overworld',
    storageSiteAt:([x,y,z])=>{reads++;return x===2&&y===65&&z===0?{storage:false,block:'white_bed'}:undefined;}};
  const write=(text:string,extra:Record<string,unknown>={})=>book.execute({...note,summary:text,content:text,...extra},ctx);
  return {ctx,book,write,reads:()=>reads};
}

it('requires a precise, affirmative storage claim and fresh evidence, not a nearby landmark',()=>{
  const {write}=setup();
  for (const text of ['箱子（2，65，0）','储物箱在 [2,65,0]','旁边 (2,65,0) 是箱子可开。','Chest at (2,65,0)','[2, 65, 0] is a chest'])
    expect(()=>write(text,{kind:'resource'})).toThrow(MemoryReceiptConflict);
  for(const text of ['在 (2,65,0) 附近有箱子','箱子在(2,65,0)旁边','之前的箱子(2,65,0)已拆','打算放箱子(2,65,0)',
    '计划：箱子(2,65,0)','这里不是箱子(2,65,0)','可能是箱子(2,65,0)','(2,65,0) 是箱子吗？','箱子(2,65,0) 待复查',
    '箱子(2,65,0)已搬走','原来把 (2,65,0) 误当箱子','从箱子取过木头，落脚点(2,65,0)','not a chest at (2,65,0)',
    'chest at (2,65,0) was moved','箱子(-2,65,0)','箱子(2,66,0)','箱子(2,65,-1)','箱子(2.0,65,0)'])
    expect(()=>write(text),text).not.toThrow();
});

it('does not use a later observation to rewrite history, player reports or another map',()=>{
  const {write,reads}=setup();
  const text='箱子(2,65,0)';
  expect(()=>write(text,{source:{kind:'user_report',speaker:'speaker',reference:'chat-1'}})).not.toThrow();
  expect(()=>write(text,{source:{kind:'agent_note',observedAt:'2001-01-01T00:00:00Z'}})).not.toThrow();
  expect(()=>write(text,{kind:'task'})).not.toThrow();
  expect(()=>write(text,{dimension:'the_nether'})).not.toThrow();
  expect(reads()).toBe(0);
});

it('a conflicting revision is terminal, preserves the old revision and can be corrected',()=>{
  const {ctx,book,write}=setup();
  const old=write('入口位置待查') as any,id=old.entry.id;
  const edit={action:'revise',id,expectedRevision:1};
  expect(()=>write('箱子(2,65,0)',edit)).toThrow('white_bed');
  expect((book.execute({action:'get',id},ctx) as any).entry.revision).toBe(1);
  expect(write('更正：(2,65,0) 是白床，不是箱子',edit)).toMatchObject({entry:{revision:2}});
});

it('bounds checks, skips speculative claims, and never probes the same cell twice for a note',()=>{
  const {write,reads}=setup();
  const label='箱子(2,65,0)';
  for (const text of ['旧址：'+label,label+'，已经搬走','下一步：放置'+label,'假如(2,65,0)是箱子',
    '原来这里有个箱子，现已拆除。','此前，(2,65,0)是箱子','曾有(2,65,0)是箱子'])
    expect(()=>write(text),text).not.toThrow();
  expect(()=>write(label,{source:{kind:'hypothesis'}})).not.toThrow();
  expect(reads()).toBe(0);
  write('箱子(9,65,0)、箱子(9,65,0)');
  expect(reads()).toBe(1);
  write(Array.from({length:11},(_,i)=>'箱子('+(10+i)+',65,0)').join('、'));
  expect(reads()).toBe(9);
});

it('invalidates an in-flight read after returning to the original map and never samples an obscured or far cell',()=>{
  const r=methodHarness('1.21.11',()=>new MinecraftWorld({cfg:structuredClone(MINECRAFT_DEFAULTS),dataDir:dir()}));
  const detach=installWorldIdentity(r.bot as unknown as Bot);
  try {
    r.bot._client.emit('login',{worldState:{name:'test:one'}});
    const w=r.world as any, read=w.storageSiteReader(r.bot);
    r.set(2,65,0,'torch');
    expect(read([2,65,0])).toMatchObject({storage:false,block:'torch'});
    expect(read([28,65,0])).toBeUndefined();
    r.set(1,65,0,'stone');
    expect(read([2,65,0])).toBeUndefined();
    r.set(1,65,0,'air');
    r.bot._client.emit('respawn',{worldState:{name:'test:two'}});
    expect(read([2,65,0])).toBeUndefined();
    r.bot._client.emit('respawn',{worldState:{name:'test:one'}});
    expect(read([2,65,0])).toBeUndefined();
    const fresh=w.storageSiteReader(r.bot);
    expect(fresh([2,65,0])).toMatchObject({storage:false,block:'torch'});
    w.bridge.connected=false;
    expect(fresh([2,65,0])).toBeUndefined();
  } finally {detach(); r.close();}
});
