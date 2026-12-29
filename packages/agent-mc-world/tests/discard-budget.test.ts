import { describe, it, expect, vi } from 'vitest';
import { parseSteps, type SkillCall } from '../core/skills.ts';
import { methodHarness } from './method-harness.ts';

const loose = (n: number): SkillCall[] => Array.from({ length: n }, (_, i) => ({
  skill: 'toss', item: ['stone', 'dirt', 'sand', 'feather', 'cobblestone', 'glass', 'oak_log'][i % 7], count: 1,
}));

describe('disposal needs a fresh decision before a long sequence of irreversible actions', () => {
  it.each([7, 16, 23])('rejects %i ordinary throws even when other steps intervene', n => {
    const steps: SkillCall[] = [{ skill: 'chat', text: 'ready' }, ...loose(3), { skill: 'goto', at: [0,64,1] }, ...loose(n - 3)];
    for (const input of [steps, JSON.stringify(steps)]) {
      const result = parseSteps(input);
      expect(result).toMatchObject({ error: expect.stringMatching(/toss.*整单未执行.*stow.*freeSlots/u) });
      expect(result).not.toHaveProperty('steps');
    }
  });
  it('charges individual tosses, not items, and distinguishes real directed operations and the cursor', () => {
    const steps = [...loose(6), ...Array.from({ length: 4 }, () => ({ skill:'toss', item:'gold_ingot', at:[1,64,1] })),
      { skill:'toss', item:'dirt', cursor:true }, { skill:'toss', item:'torch', target:'Friend' }];
    expect(parseSteps(steps)).toHaveProperty('steps');
    expect(parseSteps([{skill:'toss', item:'stone', count:64}])).toHaveProperty('steps');
    expect(parseSteps([...loose(6), {skill:'toss', item:'stone', pick:'Worn'}])).toHaveProperty('error');
  });
  it('preserves work and does not silently run a prefix via mc_do or typed submissions', async () => {
    const r = methodHarness('1.21.1');
    try {
      r.exec.submitDetailed([{ skill:'goto', at:[8,64,0] }], 'append');
      const before = r.exec.status();
      const submit = vi.spyOn(r.exec,'submitDetailed');
      const steps: SkillCall[] = [{skill:'chat',text:'ready'}, ...loose(23)];
      const result = await r.world.tools().find(t=>t.name==='mc_do')!.handler({ queue:'now',steps }, {role:'test',log:r.host.log});
      expect(result).toMatchObject({failed:true,data:{executed:false},meta:{admission:{dispatched:false}}});
      expect(submit).not.toHaveBeenCalled();
      const hook = vi.fn();
      for(const q of ['now','replace','append','afterCheckpoint'] as const) {
        expect(r.exec.submitDetailed(steps,q,undefined,hook)).toMatchObject({
          accepted:false, rejection:{ kind:'correction', rule:'toss.batch-budget' },
        });
      }
      expect(hook).not.toHaveBeenCalled();
      expect(r.said).toEqual([]);
      expect(r.exec.status().running?.id).toBe(before.running?.id);
      expect(r.exec.status().waiting.map(t => t.id)).toEqual(before.waiting.map(t => t.id));
    } finally { r.close(); }
  });
});
