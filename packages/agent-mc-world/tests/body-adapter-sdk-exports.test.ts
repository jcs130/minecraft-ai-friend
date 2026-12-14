import { expect, expectTypeOf, it } from 'vitest';
import {
  ACTION_VERBS, BODY_PROTOCOL, createBodyAdapterWorld, classifyWake, operationObservation,
  SKILL_NAMES, SKILL_STEP_SCHEMA, parseSteps, MINING_LIMIT_DEFAULTS, isMiningWarningText,
  type BodyAdapter, type BodyWorldSelection, type MiningLimits, type NumenBodyPort, type NumenBodyFacts,
} from '../src/client/index.ts';

it('exposes the shared driver contract and observation checks through the public client', () => {
  expect(BODY_PROTOCOL).toBe('agent-mc-body/v1');
  expect(ACTION_VERBS).toContain('native');
  expectTypeOf(createBodyAdapterWorld).parameter(0).toEqualTypeOf<BodyAdapter>();
  expectTypeOf(createBodyAdapterWorld).parameter(1).toEqualTypeOf<BodyWorldSelection | undefined>();
  expectTypeOf<NonNullable<NumenBodyPort['facts']>>().returns.resolves.toEqualTypeOf<NumenBodyFacts | null>();
  expect(classifyWake({ type: 'minecraft.chat', text: 'hello', meta: { channel: 'private' } }))
    .toEqual({ wake: true, category: 'whisper' });
  expect(operationObservation(null)).toBeNull();
});

it('supports skill preflight and warning checks without importing private engine paths', () => {
  expect(SKILL_NAMES).toContain('goto');
  const contracts = SKILL_STEP_SCHEMA['x-agent-mc-skill-contracts'];
  expect(contracts).toMatchObject({ goto: expect.any(Array) });
  expect(parseSteps([{ skill: 'goto', at: [1, 64, 2] }])).toHaveProperty('steps.0.skill', 'goto');
  expect(parseSteps([{ skill: 'not_a_skill' }])).toHaveProperty('error');
  const limits: MiningLimits = MINING_LIMIT_DEFAULTS;
  const warning = '检测到自动挖矿';
  expect(isMiningWarningText(warning, limits)).toBe(true);
  expect(isMiningWarningText('<player> ' + warning, limits)).toBe(false);
});
