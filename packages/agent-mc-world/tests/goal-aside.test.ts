import { describe, expect, it, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { applyGoal, parseGoal, type GoalTable } from '../core/goal-board.ts';
import { asideLine, readAside } from '../core/goal-aside.ts';
import { GoalCheckpointBook } from '../core/goal-checkpoint.ts';
import { methodHarness } from './method-harness.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { MinecraftWorld } from '../core/world.ts';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';

const draft = {text:'Survey the shoreline',next:'Check the path near the pier'};
const plan = [{do:'Check a delivery',judgment:'Recipient confirms receipt'}];
const board = (): GoalTable => ({list:[]});
const now = Date.now();
const scope = {realm:'test-a',account:'test:one',agent:'fixture'};
const temporary: string[] = [];
function folder() {
  const path = mkdtempSync(join(tmpdir(),'mc-aside-'));
  temporary.push(path);
  return path;
}
const cleanup: Array<() => void> = [];
afterEach(() => {
  for(const close of cleanup.splice(0)) close();
  for(const directory of temporary.splice(0)) rmSync(directory,{recursive:true,force:true});
  vi.restoreAllMocks();
});
function write(t: GoalTable, args: Record<string,unknown>, at=now) {
  const op = parseGoal(args,t);
  if ('error' in op) return op.error;
  return applyGoal(t,op,{day:1,realTime:new Date(at).toISOString(),at});
}
function full() {
  const table = board();
  for(let i=1;i<=5;i++) write(table,{add:{text:'work '+i,plan}});
  return table;
}
function online(dataDir?:string, name='test-user') {
  const harness = methodHarness('1.21.1',()=>new MinecraftWorld({
    dataDir,botName:name,cfg:structuredClone(MINECRAFT_DEFAULTS)
  }));
  const {world,bot}=harness;
  const uninstall = installWorldIdentity(bot);
  const enter = (key:string) => (bot._client as any).emit('respawn',{worldState:{name:key,dimension:0,gamemode:0}});
  enter('minecraft:test_map');
  cleanup.push(()=>{uninstall();harness.close();});
  const call = async (args:Record<string,unknown>) => {
    const result=await world.tools().find(t=>t.name==='mc_goal')!.handler(args,{} as never);
    return typeof result==='string'?{text:result}:result as any;
  };
  return {world,call,enter};
}

describe('one independent reminder, never a sixth project',()=>{
  it('rejects overflowing and malformed adds without writing anything, including the note',()=>{
    const t=full(), before=structuredClone(t);
    expect(write(t,{add:{text:'a separate trip',plan}})).toContain('"aside"');
    expect(write(t,{add:{text:'bad'}})).toContain('5/5');
    expect(t).toEqual(before);
    const reply=write(t,{aside:draft});
    expect(reply).toContain('未改目标');
    expect(t.list).toEqual(before.list);
    expect(write(t,{})).toContain(draft.next);
    expect(write(t,{add:{text:'extra',plan}})).toContain('5/5');
    expect(write(t,{done:6})).toContain('1..5');
    expect(t.list).toEqual(before.list);
  });
  it('keeps explicit capacity-based reuse from destroying an existing plan',()=>{
    const t=full();
    t.list[0].evidenceScope='external-attempt';
    const before=structuredClone(t);
    const edit = {slot:1,expectedRevision:1,text:'new plan',plan};
    for(const reason of ['目标槽已满，把独立行程并入原槽','目标板已满，补充独立测试计划','原项目未完成，改做独立测试']) {
      expect(write(t,{revise:{...edit,reason}})).toContain('未修订');
      expect(t).toEqual(before);
    }
    expect(write(t,{revise:{...edit,reason:'背包已满，先清理附近材料再交接'}})).toContain('goal-revision');
  });
  it('catches a newly described side test even when capacity is mentioned only in the reason',()=>{
    const t=full(),before=structuredClone(t);
    const change={slot:1,expectedRevision:1,reason:'目标板已满，原采购仍在办，补充材料缺口。',
      text:'保留原采购。候选独立测试位设在屋内。',plan};
    expect(write(t,{revise:change})).toContain('未修订');
    expect(t).toEqual(before);
  });
  it('allows a regular revision that explicitly declines to repurpose a slot',()=>{
    const t=full();
    expect(write(t,{revise:{slot:1,expectedRevision:1,plan,
      text:'在原址先检查独立供电',reason:'目标板已满，不另开，不借用别的槽位，在原址改走南侧。'}})).toContain('goal-revision');
  });
  it('compares exact note versions, handles duplicates and retires without marking success',()=>{
    const t=board();
    write(t,{aside:draft});
    const id=t.aside!.id;
    expect(write(t,{aside:draft},now+8000)).toContain('未续期');
    expect(t.aside!.writtenAt).toBe(now);
    const next={...draft,next:'Inspect the pier'};
    expect(write(t,{aside:next})).toContain('未写入');
    write(t,{aside:{...next,expectedId:id}});
    expect(t.aside!.id).not.toBe(id);
    expect(write(t,{aside:{clear:true,expectedId:id}})).toContain('未写入');
    expect(write(t,{aside:{clear:true,expectedId:t.aside!.id}})).toContain('未验收');
    expect(t).toEqual(board());
  });
  it('ignores expired, future or malformed notes and bounds the dynamic projection',()=>{
    const t=board();
    write(t,{aside:{text:'🌊'.repeat(40),next:'x'.repeat(80)}});
    expect(asideLine(t.aside,now).length).toBeLessThan(140);
    expect(asideLine(t.aside,now)).not.toMatch(/[\ud800-\udfff]/u);
    expect(asideLine(t.aside,now-1)).toBe('');
    const end=now+86_400_000;
    expect(readAside(t.aside,end-1)).toBeDefined();
    expect(asideLine(t.aside,end)).toBe('');
    expect(write(t,{aside:draft},end)).toContain('未改目标');
    for (const args of [{aside:draft,done:1},{aside:{...draft,verified:true}},{aside:{...draft,next:'line\nbreak'}},
      {aside:{...draft,text:'x'.repeat(81)}},{aside:{...draft,expectedId:'bad'}},{aside:{clear:true}},
      {aside:null,add:null,extra:1},{aside:{...draft,clear:true}},{aside:{text:'next?'}}])
      expect(parseGoal(args)).toHaveProperty('error');
  });
  it('loads regular v1 boards and rejects cross-realm, account and bot reuse',()=>{
    const book=new GoalCheckpointBook(folder()), t=full();
    book.save(scope,t.list);
    expect(book.loadTable(scope).aside).toBeUndefined();
    write(t,{aside:draft});
    book.save(scope,t.list,t.aside);
    expect(book.loadTable(scope).aside).toEqual(t.aside);
    for(const key of Object.keys(scope))expect(book.loadTable({...scope,[key]:'other'})).toEqual(board());
    expect(book.load(scope)).toHaveLength(5);
  });
  it('does not discard an otherwise valid board because a note was damaged',()=>{
    const dir=folder(),book=new GoalCheckpointBook(dir),t=full();
    book.save(scope,t.list);
    const path=join(dir,readdirSync(dir)[0]);
    const saved=JSON.parse(readFileSync(path,'utf8'));
    writeFileSync(path,JSON.stringify({...saved,aside:{id:'broken',text:'malformed'}}));
    const result=book.loadTable(scope);
    expect(result.list).toHaveLength(5);
    expect(result.aside).toBeUndefined();
  });
  it('does not promote a failed check or update formal clocks through an explicit aside', async()=>{
    const {world,call,enter}=online(folder());
    await call({add:{text:'Await delivery',plan}});
    const before=structuredClone((world as any).goals());
    const mark=vi.spyOn(world as any,'markGoalWrite');
    const note=await call({aside:draft});
    expect(note).toMatchObject({data:{goalCompleted:false,goalAside:{...draft}}});
    expect(mark).not.toHaveBeenCalled();
    expect((world as any).goals().list).toEqual(before.list);
    expect((await call({})).text).toContain(draft.text);
    const goals=()=>world.requestFacts()?.parts.filter(p=>p.key==='goals').map(p=>p.text).join(' ');
    expect(goals()).toContain(draft.next);
    expect(goals()).not.toContain(note.data.goalAside.id);
    enter('minecraft:test_map_b');
    expect((world as any).goalAsideHint(Date.now())).toBe('');
    expect((await call({})).text).not.toContain(draft.text);
    expect(goals()).not.toContain(draft.text);
    enter('minecraft:test_map');
    expect((await call({})).text).toContain(draft.text);
  });
  it('survives a formal write and restart, is removable, fails closed on storage error',async()=>{
    const dir=folder(),a=online(dir);
    const note=await a.call({aside:draft});
    expect(note.data?.goalAside?.id).toBeTruthy();
    await a.call({add:{text:'Await delivery',plan}});
    const b=online(dir);
    expect((await b.call({})).data?.goalAside?.id).toBe(note.data.goalAside.id);
    const clear={aside:{clear:true,expectedId:note.data.goalAside.id}};
    vi.spyOn((b.world as any).goalCheckpoints,'save').mockImplementationOnce(()=>{throw Error('disk');});
    expect((await b.call(clear)).failed).toBe(true);
    expect((await b.call({})).text).toContain(draft.text);
    expect((await b.call(clear)).data?.goalAside).toBe(null);
    expect((await online(dir).call({})).text).not.toContain(draft.text);
  });
});
