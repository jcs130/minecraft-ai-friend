import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMinecraftPlanner, type MinecraftPlannerOptions } from '../src/client/planning-model.ts';
import type { MinecraftPlanningRequest } from '../src/contracts/planning.ts';

const hour = 3_600_000;
const complex: MinecraftPlanningRequest = { trigger: 'complex-goal', position: [0, 65, 0], attempts: [] };
const stuck: MinecraftPlanningRequest = { ...complex, trigger: 'repeated-block' };
const signal = new AbortController().signal;
const valid = (model: string) => Response.json({
  status: 'completed', model, output: [{type: 'message', role: 'assistant',
    content: [{type: 'output_text', text: JSON.stringify({next: '查', verify: '核', alternative: '等'})}]}],
});
function harness(options: Partial<MinecraftPlannerOptions> = {}, answer = valid) {
  vi.useFakeTimers({toFake: ['Date']});
  vi.setSystemTime(100 * hour);
  const calls: string[] = [], results: string[] = [];
  vi.stubGlobal('fetch', async (_: string, init: { body: string }) => {
    const model: string = JSON.parse(init.body).model;
    calls.push(model);
    return answer(model);
  });
  const plan = createMinecraftPlanner({
    url: 'https://example.invalid/v1/responses', model: 'primary',
    onResult: row => results.push(row.budgetReason ?? row.status), ...options,
  });
  const ask = (request: MinecraftPlanningRequest) => plan(request, signal).then(() => true, () => false);
  return { calls, results, ask, later: (ms: number) => vi.setSystemTime(Date.now() + ms) };
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('planner spending over an uninterrupted session', () => {
  it('protects complex plans from a simultaneous wave of blockers and debits before I/O', async () => {
    const { calls, results, ask, later } = harness();
    const ordinary = await Promise.all(Array.from({length: 10}, () => ask(stuck)));
    expect(ordinary.filter(Boolean)).toHaveLength(2);
    expect(results.filter(x => x === 'reserve')).toHaveLength(8);
    expect(await ask(complex)).toBe(true);
    expect(await ask(complex)).toBe(true);
    expect(await ask(complex)).toBe(false);
    expect(results.at(-1)).toBe('refill');
    later(-3 * hour);
    expect(await ask(complex)).toBe(false);
    later(3 * hour + Math.floor(24 * hour / 44));
    expect(await ask(complex)).toBe(false);
    later(1);
    expect(await ask(complex)).toBe(true);
    expect(calls).toHaveLength(5);
  });

  it('spreads a day of attempts across both halves without a midnight reset', async () => {
    const { ask, calls, later } = harness();
    const first: number[] = [];
    for (let h = 0; h < 24; ++h) {
      const was = calls.length;
      for (let k = 0; k < 8; ++k) await ask(stuck);
      first.push(calls.length - was);
      later(hour);
    }
    expect(first.every(n => n >= 1 && n <= 8)).toBe(true);
    expect(calls.length).toBeLessThanOrEqual(48);
    expect(await ask(complex)).toBe(true);
    expect(await ask(complex)).toBe(true);
    expect(await ask(stuck)).toBe(false);
  });

  it('charges a real alternate even when the last available credit went to the primary', async () => {
    let throttled = false;
    const { calls, results, ask, later } = harness({ alternate: {model: 'other'} },
      model => throttled && model === 'primary' ? new Response(null, {status: 429}) : valid(model));
    for (let i = 0; i < 3; ++i) expect(await ask(complex)).toBe(true);
    throttled = true;
    expect(await ask(complex)).toBe(true);
    expect(calls.slice(-2)).toEqual(['primary', 'other']);
    // An eligible alternate may complete the job. A fresh request during the cooldown cannot borrow.
    later(35 * 60_000);
    expect(await ask(complex)).toBe(false);
    expect(results.at(-1)).toBe('refill');
    later(35 * 60_000);
    expect(await ask(complex)).toBe(true);
    expect(calls.filter(x => x === 'other')).toHaveLength(2);
  });

  it('backs off repeated primary 429s with a standby, restoring the normal probe after recovery', async () => {
    let exhausted = true;
    const { ask, calls, later } = harness({alternate:{model:'other'}},
      model => exhausted && model === 'primary' ? new Response(null, {status:429}) : valid(model));
    expect(await ask(complex)).toBe(true);
    later(hour);
    expect(await ask(complex)).toBe(true);
    later(hour);
    expect(await ask(complex)).toBe(true);
    expect(calls).toEqual(['primary', 'other', 'primary', 'other', 'other']);
    exhausted = false;
    later(hour);
    expect(await ask(complex)).toBe(true);
    expect(calls.at(-1)).toBe('primary');
    exhausted = true;
    expect(await ask(complex)).toBe(true);
    later(hour);
    expect(await ask(complex)).toBe(true);
    expect(calls.slice(-4)).toEqual(['primary','other','primary','other']);
  });

  it('enforces the hourly hard limit even when an alternate would be eligible', async () => {
    let sent = 0;
    const { ask, calls, results } = harness({alternate:{model:'other'},maxPerHour:3,maxPerDay:48},
      model => model === 'primary' && ++sent === 3 ? new Response(null,{status:503}) : valid(model));
    expect(await ask(complex)).toBe(true);
    expect(await ask(complex)).toBe(true);
    expect(await ask(complex)).toBe(false);
    expect(calls).toEqual(['primary','primary','primary']);
    expect(results.at(-1)).toBe('hour');
  });

  it('supports explicit burst pacing while preserving the rolling daily limit', async () => {
    const { ask, calls, results, later } = harness({pacing:'burst'});
    for (let h = 0; h < 6; h++) {
      for (let k = 0; k < 8; k++) expect(await ask(stuck)).toBe(true);
      later(hour);
    }
    expect(await ask(complex)).toBe(false);
    expect(results.at(-1)).toBe('day');
    expect(calls).toHaveLength(48);
  });

  it('preserves small custom hourly and daily limits', async () => {
    const tight = harness({maxPerHour:1,maxPerDay:2});
    expect(await tight.ask(stuck)).toBe(true);
    tight.later(hour);
    expect(await tight.ask(stuck)).toBe(true);
    tight.later(hour);
    expect(await tight.ask(complex)).toBe(false);
    expect(tight.results.at(-1)).toBe('day');
  });

  it('refuses unknown pacing options', () => {
    expect(() => harness({pacing: 'unbounded' as 'steady'})).toThrow(/pacing/);
  });
});
