import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { MINECRAFT_DEFAULTS } from '../core/config.ts';
import { MinecraftWorld } from '../core/world.ts';
import { methodHarness } from './method-harness.ts';

it('does not refresh notebook writes from a completed read-only or camera-only program', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'mc-memory-evidence-'));
  const r = methodHarness('1.21.1', () => new MinecraftWorld({ cfg: structuredClone(MINECRAFT_DEFAULTS), dataDir }));
  try {
    const memory = r.world.tools().find(tool => tool.name === 'mc_memory')!;
    const script = r.world.tools().find(tool => tool.name === 'mc_script')!;
    const ctx = { role: 'main', log: r.host.log };
    const note = async (n: number) => {
      const reply = await memory.handler({ action: 'remember', kind: 'note', summary: `note-${n}`,
        content: `notes from fixture ${n}`, source: { kind: 'agent_note', reference: `fixture:${n}` } }, ctx);
      if (typeof reply === 'string') throw new Error(reply);
      return reply;
    };
    for (const n of [1, 2, 3]) expect((await note(n)).failed).not.toBe(true);
    expect((await note(4)).failed).toBe(true);

    for (const args of [
      { code: 'const state = await mc.state(); return state.snapshot?.health;', waitMs: 3000 },
      { native: { name: 'look', args: [0, 0] }, waitMs: 3000 },
    ]) {
      const reply = await script.handler(args, ctx);
      expect(typeof reply).toBe('object');
      if (typeof reply === 'string') throw new Error(reply);
      const execution = reply.execution;
      expect(execution?.phase).toBe('completed');
      expect(JSON.parse((await note(4)).text)).toMatchObject({ throttled: true, written: false });
    }
  } finally {
    r.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
