import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createAccessConsole, createWorldConsole } from '../core/server-console.ts';
import type { MinecraftServerState } from '../core/server.ts';

it('rereads server ownership and account settings when an already open panel is used', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-server-panel-'));
  const state: MinecraftServerState = {
    phase: 'stopped', address: '', detail: null, pid: null, reachable: false, serverDir: dir, configured: true,
  };
  const server = { directory: () => dir, state: async () => state, command: vi.fn((_command: string) => true) };
  let name = 'First';
  let autoOp = false;
  const world = createWorldConsole(server);
  const access = createAccessConsole(server, () => [{ name, role: 'player' }], () => autoOp);
  try {
    expect((await world.select('valley')).settings.levelName).toBe('valley');
    const saved = readFileSync(join(dir, 'server.properties'), 'utf8');
    state.reachable = true;
    expect((await world.create('hill', {})).settings.levelName).toBe('valley');
    expect((await access.setOp('Visitor', true)).hosted).toBe(false);
    expect(server.command).not.toHaveBeenCalled();
    state.pid = 12;
    await world.apply({ difficulty: 'hard' });
    await access.setOp('Visitor', false);
    expect(server.command.mock.calls.map(call => call[0])).toEqual(['difficulty hard', 'deop Visitor']);
    expect(readFileSync(join(dir, 'server.properties'), 'utf8')).toBe(saved);
    name = 'Second';
    autoOp = true;
    expect(await access.state()).toMatchObject({ autoOp: true, members: [{ name: 'Second', role: 'player' }] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
