import { expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DeathBook } from '../core/deaths.ts';

it('recalls recurring setbacks across respawn and reload, isolated by world and player, without inferring a current target', () => {
  const dir = mkdtempSync(join(tmpdir(),'challenge-'));
  try {
    const path = join(dir,'history.json');
    const book = new DeathBook(path,'UTC');
    const now = Date.now();
    const record = (scope?:string,cause:string|null='lost',cell='custom:mine:-1,64,3') =>
      book.record('realm',new Date(now),{scope,cause,cell});
    record();
    expect(book.challenge('alice','custom:mine',now)).toBeNull();
    record('alice');
    record('alice',null,'custom:mine:20,62,4');
    book.noteCause('lost',new Date(now+500));
    record('alice','other');
    const restored = new DeathBook(path,'UTC');
    const choice = restored.challenge('alice','custom:mine',now+1000)!;
    expect(choice.evidence.join(' ')).toMatch(/2 次.*-1,64,3.*20,62,4/u);
    expect(choice.support).toBe('unknown');
    expect(restored.challenge('bob','custom:mine',now+1000)).toBeNull();
    expect(restored.challenge('alice','minecraft:overworld',now+1000)).toBeNull();
    expect(restored.challenge('alice','custom:mine',now+49*3600_000)).toBeNull();
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
