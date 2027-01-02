import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { LandmarkCheckpointBook } from '../src/client/index.ts';
import { MinecraftWorld } from '../core/world.ts';
import { gameMemoryScopeKey } from '../core/game-memory.ts';
import { MINECRAFT_CLIENT_DEFAULTS } from '../src/client/config.ts';
import type { MinecraftMark } from '../core/landmarks.ts';

const dirs: string[] = [];
function directory() { const dir=mkdtempSync(join(tmpdir(),'mc-marks-')); dirs.push(dir); return dir; }
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir,{recursive:true,force:true}); });
const dimension='minecraft:overworld';
const scopeFor=(map=dimension,server='fixture') => ({
  realm: JSON.stringify([server,['vanilla-world',map]]), account:'offline:a', agent:'fixture',
});
const scope=scopeFor();
const t=1_700_000_000_000;
const mark: MinecraftMark={name:'ridge',dimension,kind:'地标',pos:[9,70,-1],note:'survey again',radius:null,at:t};

class World extends MinecraftWorld {
  key=dimension;
  protected override realmKey() { return scopeFor(this.key,this.serverRealmKey()).realm; }
  map(args: Record<string, unknown>={}) { return this.setMap(args); }
  goalsNow() { return this.goalTable().list; }
}
function world(dataDir?: string, username='fixture', botName='fixture') {
  return new World({cfg:{...structuredClone(MINECRAFT_CLIENT_DEFAULTS),username},botName,dataDir});
}

it('restores registered places only on the same server, account, agent and native map',()=>{
  const dir=directory(),book=new LandmarkCheckpointBook(dir);
  book.save(scope,[mark,{...mark,name:'other',dimension:'minecraft:other'}],t);
  const after=new LandmarkCheckpointBook(dir);
  expect(after.load(scope,t)).toEqual([mark]);
  for(const other of [scopeFor('minecraft:other'),scopeFor(dimension,'b'),{...scope,agent:'b'},{...scope,account:'offline:b'}])
    expect(after.load(other,t)).toEqual([]);
  expect(readdirSync(dir)).toEqual([gameMemoryScopeKey(scope)+'.json']);
});

it('never persists pending/unknown maps or accepts anonymous check-ins',()=>{
  const dir=directory(),book=new LandmarkCheckpointBook(dir);
  for(const other of [{...scope,realm:'fixture'},{...scope,realm:JSON.stringify(['fixture','unobserved-world'])},
    {...scope,realm:JSON.stringify(['fixture',['unknown-world','guid',2]])},{...scope,account:'offline:'},{...scope,agent:''}]) {
    expect(book.load(other)).toEqual([]);
    expect(()=>book.save(other,[mark])).toThrow();
  }
  expect(readdirSync(dir)).toHaveLength(0);
});

it('does not renew registration on a read, rename, or another registration',()=>{
  const dir=directory(),book=new LandmarkCheckpointBook(dir), end=t+86_400_000;
  book.save(scope,[mark],t);
  expect(book.load(scope,end-1)).toEqual([mark]);
  const recent={...mark,name:'trail',pos:[1,2,3] as MinecraftMark['pos'],at:end-5};
  book.save(scope,[{...mark,name:'renamed'},recent],end-1);
  expect(book.load(scope,end)).toEqual([recent]);
  expect(book.load(scope,end+86_400_000)).toEqual([]);
});

it('fails closed on a mismatched, malformed or future snapshot and clears only owned files',()=>{
  const dir=directory(),file=join(dir,gameMemoryScopeKey(scope)+'.json');
  for (const data of ['{','x'.repeat(150000),...[
    {scopeKey:'other'},{list:[{...mark,at:t+1}]},{list:[{...mark,pos:[1,1.75,1]}]},
    {list:[mark,mark]},{list:[{...mark,dimension:'minecraft:other'}]}].map(part=>JSON.stringify({
      version:1,scopeKey:gameMemoryScopeKey(scope),list:[mark],...part}))]) {
    writeFileSync(file,data);
    const book=new LandmarkCheckpointBook(dir);
    expect(()=>book.load(scope,t)).toThrow();
    expect(()=>book.save(scope,[],t)).toThrow();
    expect(readFileSync(file,'utf8')).toBe(data);
  }
  writeFileSync(join(dir,'keep.json'),'{}');
  new LandmarkCheckpointBook(dir).clear();
  expect(readdirSync(dir)).toEqual(['keep.json']);
});

it('rehydrates ordinary map calls without installing goals or assuming a registered chest exists',()=>{
  const dir=directory(),w=world(dir);
  const answer=w.map({set:[{name:'chest',kind:'箱',pos:[0,1,-2]}]});
  expect(answer).toContain('24小时');
  const next=world(dir);
  expect(next.map()).toContain('「chest」');
  expect(next.goalsNow()).toEqual([]);
  expect(world(dir,'other').map()).not.toContain('「chest」');
  expect(world(dir,'fixture','other').map()).not.toContain('「chest」');
  next.key='minecraft:new_map';
  expect(next.map()).not.toContain('「chest」');
  next.key=dimension;
  expect(next.map()).toContain('「chest」');
  next.map({rename:{from:'chest',to:'old'}});
  const last=world(dir);
  expect(last.map()).toContain('「old」');
  last.map({drop:'old'});
  expect(world(dir).map()).not.toContain('「old」');
});

it('keeps the original table on failed persistence and leaves diskless worlds transient',()=>{
  const dir=directory(),w=world(dir);
  expect(w.map({set:[mark]})).toContain('24小时');
  expect(w.map({rename:{from:'ridge',to:'a'.repeat(121)}})).toContain('未写入');
  expect(w.map()).toContain('「ridge」');
  expect(world(dir).map()).toContain('「ridge」');
  expect(world().map({set:[mark]})).toContain('临时登记');
  expect(world().map()).not.toContain('「ridge」');
});
