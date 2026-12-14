import { expect, it } from 'vitest';
import { bodyActivity } from '../src/client/body-activity.ts';
import type { WorldRequestFacts } from '../src/contracts/host.ts';

it('derives stability from the sample time without treating unknown activity as idle', () => {
  const now = Date.now() - 400;
  const facts = (t: number) => ({ decisionBoundary: 'isolated-scene',
    experience: { observation: { at: new Date(t).toISOString(), dimension: 'map-a', position: { x: 1, y: 2, z: 3 } } },
  } as WorldRequestFacts);
  expect(bodyActivity(facts(now - 6000), false, false)).toEqual({});
  expect(bodyActivity(null, false, false)).toEqual({});
  expect(bodyActivity(facts(now), false).decisionStability).toMatchObject({ sampledAtMs: now, position: [1,2,3] });
  expect(bodyActivity(facts(now), false).performanceActivity).toBeUndefined();
  for (const [pending, native, mode] of [[false, false, 'idle'], [true, false, 'busy'], [false, true, 'busy']] as const) {
    expect(bodyActivity(facts(now), pending, native).performanceActivity).toMatchObject({ observedAt: now, mode });
  }
});
