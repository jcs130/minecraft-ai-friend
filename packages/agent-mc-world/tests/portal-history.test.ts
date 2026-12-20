import {it,expect} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PortalHistory} from '../core/portal-history.ts';

it('restores only the observed direction and scope, never resurrects a stale or future lead',()=>{
  const folder=mkdtempSync(join(tmpdir(),'portal-history-'));
  try {
    const file=join(folder,'routes.json');
    const scope='b'.repeat(64), from='minecraft:custom',to='minecraft:the_nether';
    const history=new PortalHistory(file);
    const entry={scope,from,to,at:[-35,72,64],observedAt:100,evidence:'transition-only' as const};
    history.remember(entry);
    history.remember({...entry,at:[1.5,71,5],observedAt:190});
    const saved=new PortalHistory(file);
    expect(saved.lookup(scope,from,to,200)).toEqual(entry);
    expect(saved.lookup(scope,to,from,200)).toBeUndefined();
    expect(saved.lookup(scope,'minecraft:overworld',to,200)).toBeUndefined();
    expect(saved.lookup('c'.repeat(64),from,to,200)).toBeUndefined();
    expect(saved.lookup(scope,from,to,99)).toBeUndefined();
    expect(saved.lookup(scope,from,to,8*86400000)).toBeUndefined();
  } finally {rmSync(folder,{recursive:true,force:true});}
});
