import { closeSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { OperationExperienceBook, operationScopeKey } from '../core/operation-experience.ts';
import { JournalPublisher } from '../core/operation-publication.ts';
import { ClientOperationLearning } from '../src/client/operation-learning.ts';

vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});
const realRename = vi.mocked(renameSync).getMockImplementation()!;
const dirs: string[] = [];
function dir() {
  const d = mkdtempSync(join(tmpdir(), 'mc-journal-publish-')); dirs.push(d); return d;
}
const scope = { realm: 'test', account: 'local', agent: 'a' };
const path = (d: string) => join(d, 'operations', operationScopeKey(scope));
const sample = (x = 0) => ({ at: new Date().toISOString(), dimension:'overworld', position:{ x, y:64, z:0 }, health:20, food:18, inventory:{} });
const accepted = { kind:'task' as const, id:'body:1', phase:'accepted' as const, terminal:false, goalCompleted:false as const };
const completed = { ...accepted, phase:'completed' as const, terminal:true };
const share = (dest: string) => Object.assign(new Error('busy'), { code:'EPERM', syscall:'rename', dest });
function hold(file: string, simulate = false) {
  // On Windows use an actual concurrent open handle. Emulate the same syscall
  // contract on platforms that allow replacing a file with an active reader.
  if (!simulate && process.platform === 'win32') {
    const fd = openSync(file, 'r'); return () => closeSync(fd);
  }
  vi.mocked(renameSync).mockImplementation((a,b) => {
    if (b === file) throw share(file);
    realRename(a,b);
  });
  return () => vi.mocked(renameSync).mockImplementation(realRename);
}
afterEach(() => {
  vi.mocked(renameSync).mockImplementation(realRename);
  for (const d of dirs.splice(0)) rmSync(d, { recursive:true, force:true });
});

it.each([true,false])('coalesces admission and exact terminal behind a reader (force simulation = %s)', async simulate => {
  const d = dir(), book = new OperationExperienceBook(d);
  const row = book.begin(scope,'run','call','mc_do',{},sample());
  const file = join(path(d),row.id+'.json'), release = hold(file,simulate);
  try {
    book.finish(scope,row.id,{text:'accepted', execution:accepted},sample(1),9);
    expect(book.get(scope,row.id).dispatch).toBe('pending');
    expect(() => book.terminal(scope,row.id,{...completed,id:'another'},sample(2))).toThrow(/identity/);
    book.terminal(scope,row.id,completed,sample(5));
    expect(book.publicationStatus()).toEqual({ pendingWrites:1, recoveredWrites:0, failedWrites:0 });
    expect(book.get(scope,row.id).execution).toBeNull();
  } finally { release(); await book.flushSnapshots(); }
  expect(book.get(scope,row.id)).toMatchObject({ id:row.id, requestId:'call', dispatch:'returned',
    elapsedMs:9, execution:{id:accepted.id,phase:'completed',terminal:true}, after:{position:{x:5}} });
  expect(book.publicationStatus()).toEqual({ pendingWrites:0, recoveredWrites:1, failedWrites:0 });
  expect(readdirSync(path(d)).some(f=>f.endsWith('.tmp'))).toBe(false);
});

it('retains an early terminal, the same admission ID and the original position after a retry', async () => {
  const d=dir(); let x=1;
  const learning=new ClientOperationLearning(d,'run',()=>({text:'',snapshotTypes:[],experience:{scope,observation:sample(x)}}),()=>scope);
  const row=learning.begin({name:'mc_do',tags:['act'],description:'',parameters:{},handler:async()=>''},{},'call')!;
  const memory=join(d,'minecraft-memory'), release=hold(join(path(memory),row.id+'.json'));
  try {
    x=2;learning.execution(completed);x=3;
    expect(learning.finish(row,{text:'accepted',execution:accepted})?.id).toBe(row.id);
    x=4;expect(learning.status().publication.pendingWrites).toBe(1);
  } finally {release();await learning.flushSnapshots();}
  expect(learning.status()).toMatchObject({recordingFailures:0,pendingExecutions:0,publication:{recoveredWrites:1}});
  expect(new OperationExperienceBook(memory).get(scope,row.id)).toMatchObject({dispatch:'returned',execution:{terminal:true},after:{position:{x:2}}});
});

it('does not lose intermediate admissions during a recent index read', async () => {
  const d=dir(),book=new OperationExperienceBook(d);
  const a=book.begin(scope,'run','a','mc_do',{},sample());
  const file=join(path(d),'recent.json'), release=hold(file);
  const ids=[a.id];
  try {
    for(const key of ['b','c','d']) ids.push(book.begin(scope,'run',key,'mc_do',{},sample()).id);
    expect(JSON.parse(readFileSync(file,'utf8'))).toEqual([a.id]);
  } finally {release();await book.flushSnapshots();}
  expect(JSON.parse(readFileSync(file,'utf8'))).toEqual(ids);
  expect(book.publicationStatus().recoveredWrites).toBe(1);
});

it('does not overwrite a competing writer or publish it as a local observation', async () => {
  const file=join(dir(),'one.json');writeFileSync(file,'old');
  const committed=vi.fn(), replace=vi.fn().mockImplementationOnce(()=>{throw share(file);});
  const pub=new JournalPublisher(replace);
  pub.write(file,'ours',committed);
  writeFileSync(file,'other instance');
  expect(()=>pub.staged(file)).toThrow(/revision changed/);
  expect(()=>pub.write(file,'later')).toThrow(/revision changed/);
  await pub.flush();
  expect(replace).toHaveBeenCalledTimes(1);expect(committed).not.toHaveBeenCalled();
  expect(pub.status()).toEqual({ pendingWrites:0,recoveredWrites:0,failedWrites:1 });
  expect(readFileSync(file,'utf8')).toBe('other instance');
});

it('bounded replacement failures are visible, preserve the old data, and never reissue actions', async () => {
  const file=join(dir(),'one.json');writeFileSync(file,'old');
  const write=vi.fn(()=>{throw share(file);});
  const pub=new JournalPublisher(write);
  const commit=vi.fn();pub.write(file,'next',commit);
  await pub.flush();
  expect(write).toHaveBeenCalledTimes(5);
  expect(commit).not.toHaveBeenCalled();expect(pub.staged(file)).toBeUndefined();
  expect(pub.status()).toEqual({pendingWrites:0,failedWrites:1,recoveredWrites:0});
  expect(readFileSync(file,'utf8')).toBe('old');
});
it('rejects new, unrelated, or non-replace failures without a delayed retry', async () => {
  const file=join(dir(),'one.json');
  const first=new JournalPublisher(()=>{throw share(file);});
  expect(()=>first.write(file,'new')).toThrow('busy');
  writeFileSync(file,'old');
  for(const fail of [share('unrelated'),{...share(file),syscall:'write'},{...share(file),code:'ENOSPC'}]){
    const pub=new JournalPublisher(()=>{throw fail;});
    expect(()=>pub.write(file,'new')).toThrow();
    expect(pub.status().pendingWrites).toBe(0);
  }
  expect(first.status().pendingWrites).toBe(0);
});
