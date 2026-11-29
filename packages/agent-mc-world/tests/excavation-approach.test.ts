import { expect, it, vi } from 'vitest';
import { methodHarness } from './method-harness.ts';
import { SkillBlocked } from '../core/skill-context.ts';
import type { SkillCall } from '../core/skills.ts';

const excavate = vi.hoisted(() => vi.fn(async () => 'fixture excavation'));
vi.mock('../core/skills-dig.ts', async original => ({ ...await original<typeof import('../core/skills-dig.ts')>(), skillExcavate: excavate }));
vi.mock('../core/travel.ts', async original => ({ ...await original<typeof import('../core/travel.ts')>(),
  gotoGoal: async () => { throw new SkillBlocked('water route: oxygen_budget_insufficient'); } }));

it.each([
  ['same remote worksite', 14, undefined, false],
  ['within reach at current position', 1, undefined, true],
  ['independent site', -12, undefined, true],
  ['explicit independent step', 14, [], true],
] as const)('handles excavation after a refused approach: %s', async (_name, x, needs, shouldRun) => {
  const r = methodHarness();
  excavate.mockClear();
  try {
    const call: SkillCall = { skill: 'excavate', shape: 'box', anchors: [[x,63,0], [x+1,63,0]], ...(needs ? {needs:[...needs]} : {}) };
    const op = r.exec.submitDetailed([{ skill:'goto', at:[15,64,0] }, call, {skill:'chat',text:'ready to replan'}],'append');
    expect(op.accepted).toBe(true);
    await vi.waitFor(() => expect(r.said).toContain('ready to replan'));
    expect(excavate.mock.calls.length).toBe(shouldRun ? 1 : 0);
    if (!shouldRun) expect(r.host.events.some(e => String(e.text).includes('没到场'))).toBe(true);
  } finally {r.close();}
});
