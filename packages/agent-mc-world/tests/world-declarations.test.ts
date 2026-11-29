import { expect, it, vi } from 'vitest';

// The host must be able to inspect an unstarted World without evaluating child runtime code.
vi.mock('../core/world.ts', () => { throw new Error('host loaded the game World'); });
vi.mock('../core/executor.ts', () => { throw new Error('host loaded the body executor'); });

it('discovers the tools, panels and storage independently of the game process', async () => {
  const { MINECRAFT_TOOL_DECLS, minecraftToolDecls, MINECRAFT_PANEL_DECLS, MINECRAFT_STORAGE_DECLS } =
    await import('../core/world-declarations.ts');
  expect(minecraftToolDecls()).toBe(MINECRAFT_TOOL_DECLS);
  expect(minecraftToolDecls().map(tool => tool.name)).toEqual(expect.arrayContaining(['mc_goal', 'mc_map', 'mc_blueprint', 'mc_do']));
  expect(MINECRAFT_PANEL_DECLS.map(panel => panel.id)).toContain('connection');
  expect(MINECRAFT_STORAGE_DECLS.map(part => part.key)).toContain('minecraft-pwsr');
  expect((await import('../core/proxy.ts')).MinecraftWorldProxy).toBeTypeOf('function');
});
