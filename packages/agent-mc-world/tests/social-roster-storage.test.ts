import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SocialRosterBook } from '../core/social-roster.ts';

const scope = { realm: 'test.test:25565', account: 'offline:Player', agent: 'agent' };
const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mc-social-roster-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('SocialRosterBook storage boundary', () => {
  it('stores valid usernames that happen to match object properties', () => {
    const dir = tempDir();
    const book = new SocialRosterBook(dir);
    expect(book.getProfile(scope, 'constructor')).toBeNull();
    expect(book.resolveAccount(scope, '__proto__', ['__proto__'])).toMatchObject({
      status: 'ok', matchedBy: 'online-account', profile: null,
    });
    expect(book.touchSeen(scope, 'constructor')?.stats.coPlaySessions).toBe(1);
    expect(book.recordInteraction(scope, '__proto__', 'whisper')?.stats.whispers).toBe(1);

    const reloaded = new SocialRosterBook(dir);
    expect(reloaded.getProfile(scope, 'constructor')?.stats.coPlaySessions).toBe(1);
    expect(reloaded.getProfile(scope, '__proto__')?.stats.whispers).toBe(1);
    expect(reloaded.resolveAccount({ ...scope, account: 'offline:AnotherPlayer' }, 'constructor'))
      .toEqual({ status: 'not_found' });
  });

  it('rejects a roster under the wrong scope and skips invalid entries in the correct scope', () => {
    const dir = tempDir();
    new SocialRosterBook(dir).setProfile(scope, { account: 'Alice', aliases: ['朋友'] });
    const file = join(dir, readdirSync(dir)[0]!);
    const record = JSON.parse(readFileSync(file, 'utf8'));
    record.profiles.bob = { account: 'Bob' };
    writeFileSync(file, JSON.stringify(record));
    let a = new SocialRosterBook(dir);
    expect(a.getProfile(scope, 'Bob')).toBeNull();
    expect(a.resolveAccount(scope, '朋友')).toMatchObject({ status: 'ok', account: 'Alice' });

    record.scope.realm = 'other.test:25565';
    writeFileSync(file, JSON.stringify(record));
    a = new SocialRosterBook(dir);
    expect(a.getProfile(scope, 'Alice')).toBeNull();
    expect(a.resolveAccount(scope, '朋友')).toEqual({ status: 'not_found' });
  });

  it('keeps chat observations available when the roster cannot be written', () => {
    const file = join(tempDir(), 'not-a-directory');
    writeFileSync(file, '');
    const book = new SocialRosterBook(file);
    expect(book.touchSeen(scope, 'Alice')?.stats.coPlaySessions).toBe(1);
    expect(book.recordInteraction(scope, 'Alice', 'reply')?.stats.whispers).toBe(1);
    expect(book.getProfile(scope, 'Alice')?.stats.whispers).toBe(1);
    expect(() => book.setProfile(scope, { account: 'Alice', aliases: ['朋友'] })).toThrow();
  });

  it('leaves the roster unchanged when a conflicting alias update is rejected', () => {
    const book = new SocialRosterBook(null);
    book.setProfile(scope, { account: 'Alice', aliases: ['朋友'] });
    expect(() => book.setProfile(scope, { account: 'Bob', aliases: ['朋友'] })).toThrow();
    expect(book.getProfile(scope, 'Bob')).toBeNull();
    expect(book.resolveAccount(scope, '朋友')).toMatchObject({ status: 'ok', account: 'Alice' });
  });
});
