import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { loadMinecraftClientConfig } from '../src/client/config-file.ts';

it('loads the stable viewer speech ID independently of the Minecraft account through strict JSON', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-viewer-speech-profile-'));
  const file = join(dir, 'profile.json');
  const load = (viewerSpeechSourceId?: unknown) => {
    writeFileSync(file, JSON.stringify({ dataDir: './data', world: {
      host: '127.0.0.1', username: 'Fixture', viewerSpeechSourceId,
    } }));
    return loadMinecraftClientConfig(file).cfg;
  };
  try {
    expect(load('stage.role-1')).toMatchObject({ username: 'Fixture', viewerSpeechSourceId: 'stage.role-1' });
    expect(load().viewerSpeechSourceId).toBe('');
    expect(load('').viewerSpeechSourceId).toBe('');
    expect(() => load('a player')).toThrow('viewerSpeechSourceId');
    expect(() => load(17)).toThrow('viewerSpeechSourceId');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
