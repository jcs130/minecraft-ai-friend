import { expect, it } from 'vitest';
import { evaluateVerticalRoute, type VerticalCell, type VerticalSegment } from '../src/client/vertical-route.ts';

const shaft: VerticalSegment = {
  bottomRung: [2, -17, -3], topRung: [2, 67, -3], rungCount: 85, facing: 'east',
  dry: true, topEndObserved: true, bottomEndObserved: true,
  topLanding: [2, 67, -2], bottomLanding: [2, -17, -2],
};
const plan = (origin: VerticalCell, change: Partial<VerticalSegment> = {}, maxSpan = 96) =>
  evaluateVerticalRoute({origin, segment: {...shaft, ...change}, maxSpan});

it('approaches the sampled side, traverses only from the exact landing and supports return', () => {
  expect(plan([2, 67, -5])).toEqual({stage:'approach', at:shaft.topLanding});
  expect(plan(shaft.topLanding!)).toEqual({stage:'traverse', from:shaft.topLanding, via:shaft.topRung, at:shaft.bottomLanding});
  expect(plan(shaft.bottomLanding!)).toEqual({stage:'traverse', from:shaft.bottomLanding, via:shaft.bottomRung, at:shaft.topLanding});
});

it('does not use a truncated ladder as a landing or split an unsupported shaft into air stops', () => {
  const cut = {bottomRung: [2, 55, -3] as const, rungCount: 13, bottomEndObserved: false};
  expect(plan([2, 67, -5], cut)).toEqual({stage:'stop',reason:'unverified_column'});
  expect(plan([2, 67, -2], {}, 24)).toEqual({stage:'stop',reason:'outside_capability'});
  expect(plan([2, 30, -3])).toEqual({stage:'stop',reason:'between_landings'});
});

it('refuses missing evidence, contradictory geometry, unsafe feet or wet rungs', () => {
  for (const change of [{dry: false}, {dry: undefined}, {topEndObserved: false},
    {bottomLanding: undefined}, {topLanding: shaft.topRung}, {topLanding: [1, 67, -4] as const},
    {topLanding: [2, 68, -2] as const}, {bottomRung: [1, -17, -3] as const}, {rungCount:84},
    {topRung:[2, NaN, -3] as const}]) {
    expect(plan([2, 67, -2],change).stage).toBe('stop');
  }
});
