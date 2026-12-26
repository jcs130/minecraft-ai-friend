import type { Bot } from 'mineflayer';
import { expect, it, vi } from 'vitest';
import { runSkill } from '../core/executor.ts';
import type { SkillCall } from '../core/skills.ts';
import { methodHarness } from './method-harness.ts';

const hold: SkillCall = { skill: 'control', keys: [], durationMs: 2000, mode: 'ground' };
const wrong: SkillCall = { skill: 'goto', at: [12, 428, -24] };

it.each(['1.21.1', '1.21.11'])('rejects a transposed Y before dispatch on %s, without replacing work', async version => {
  const r = methodHarness(version);
  try {
    Object.assign(r.bot.game, { minY: -64, height: 384 });
    const result = await r.world.tools().find(t => t.name === 'mc_do')!.handler({
      queue: 'now', steps: [wrong],
    }, { role: 'test', log: r.host.log });
    expect(result).toMatchObject({ failed: true, meta: { admission: {
      accepted: false, rule: 'goto.height', kind: 'correction',
    } } });
    expect(r.exec.status()).toMatchObject({ running: null, waiting: [] });
    r.exec.submitDetailed([hold], 'append');
    r.exec.submitDetailed([hold], 'append');
    const before = r.exec.status(), admit = vi.fn();
    const decision = r.exec.submitDetailed([wrong], 'now', undefined, admit);
    expect(decision).toMatchObject({ accepted: false, rejection: { rule: 'goto.height' } });
    expect(decision.receipt).toContain('Y=428');
    expect(decision.receipt).toContain('[x,z]');
    expect(admit).not.toHaveBeenCalled();
    expect(r.exec.status().running?.id).toBe(before.running?.id);
    expect(r.exec.status().waiting).toEqual(before.waiting);
    expect(r.exec.submitDetailed([wrong], 'append').accepted).toBe(true);
  } finally { r.close(); }
});

it.each([
  [321, true, false], [321, false, true], [320, true, true], [-64, true, true],
  [-65, false, true], [-66, false, false], [-65, true, false],
] as const)('respects foot height and the actual one-block arrival radius at %i (exact %s)', (y, exact, accepted) => {
  const r = methodHarness();
  try {
    Object.assign(r.bot.game, { minY: -64, height: 384 });
    const decision = r.exec.submitDetailed([{ skill: 'goto', at: [12, y, -24], exact }], 'append');
    expect(decision.accepted).toBe(accepted);
    if (!accepted) expect(decision.rejection?.rule).toBe('goto.height');
  } finally { r.close(); }
});

it.each([
  ['unknown bounds', {}, wrong],
  ['tall custom dimension', { minY: -128, height: 768 }, wrong],
  ['horizontal only', { minY: -64, height: 384 }, { ...wrong, groundY: true }],
  ['spectator', { minY: -64, height: 384, gameMode: 'spectator' }, wrong],
] as const)('keeps %s available', (_case, game, call) => {
  const r = methodHarness();
  try {
    Object.assign(r.bot.game, game);
    expect(r.exec.submitDetailed([call], 'now').accepted).toBe(true);
  } finally { r.close(); }
});

it('rechecks resolved relative height at execution, before starting any movement', async () => {
  const r = methodHarness();
  try {
    Object.assign(r.bot.game, { minY: -64, height: 384 });
    const before = r.bot.entity.position.clone();
    await expect(runSkill(r.bot as unknown as Bot,
      { skill: 'goto', at: [12, '~400', 3] }, {} as never)).rejects.toThrow('Y=464');
    expect(r.bot.entity.position).toEqual(before);
  } finally { r.close(); }
});
