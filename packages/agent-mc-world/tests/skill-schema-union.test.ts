import Ajv from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { parseScoutSteps, parseSteps, SCOUT_STEP_SCHEMA, SKILL_STEP_SCHEMA } from '../core/skills.ts';

describe('shared field declarations accept every skill-specific target', () => {
  const validate = new Ajv({ strict: false }).compile(SKILL_STEP_SCHEMA);
  const validate2020 = new Ajv2020({ strict: false }).compile(SKILL_STEP_SCHEMA);
  const scout = new Ajv({ strict: false }).compile(SCOUT_STEP_SCHEMA);
  const scout2020 = new Ajv2020({ strict: false }).compile(SCOUT_STEP_SCHEMA);

  it.each([
    { skill: 'find', target: 'oak_log', direction: 'west', distance: 32 },
    { skill: 'find', target: 'spruce_log', distance: 48 },
    { skill: 'attack', target: 'zombie' },
    { skill: 'use', target: 'villager' },
    { skill: 'ride', target: 'boat' },
    { skill: 'toss', item: 'dirt', count: 1, target: 'ExamplePlayer' },
  ])('does not let the organize target enum reject %j', step => {
    expect(parseSteps([step])).not.toHaveProperty('error');
    expect(validate(step), JSON.stringify(validate.errors)).toBe(true);
    expect(validate2020(step), JSON.stringify(validate2020.errors)).toBe(true);
  });

  it('preserves relative coordinate components after a numeric-only anchor skill', () => {
    const step = { skill: 'goto', at: ['~', 64, '~5'] };
    expect(parseSteps([step])).not.toHaveProperty('error');
    expect(validate(step), JSON.stringify(validate.errors)).toBe(true);
    expect(validate2020(step), JSON.stringify(validate2020.errors)).toBe(true);
    expect(validate2020({ skill: 'goto', at: 'home' })).toBe(true);
    expect(validate2020({ skill: 'goto', at: [1, 2] })).toBe(true);
    expect((SKILL_STEP_SCHEMA.properties as any).at).toMatchObject({
      anyOf: [
        { type: 'array', items: { anyOf: [{ type: 'number' }, { type: 'string' }] }, minItems: 2, maxItems: 3 },
        { type: 'string' },
      ],
    });
    expect(validate({ skill: 'goto', at: [{ x: 1 }, 64, 2] })).toBe(false);
    expect(validate2020({ skill: 'goto', at: [{ x: 1 }, 64, 2] })).toBe(false);
  });

  it('does not expand the separate scout skill allowlist', () => {
    const step = { skill: 'find', target: 'oak_log', distance: 32 };
    expect(validate(step)).toBe(true);
    expect(scout(step)).toBe(false);
    expect(scout2020(step)).toBe(false);
    expect(parseScoutSteps([step])).toHaveProperty('error');
  });

  it('still rejects invalid per-skill enum values and item quantities', () => {
    expect(parseSteps([{ skill: 'organize', target: 'oak_log', rules: [] }])).toHaveProperty('error');
    expect(parseSteps([{ skill: 'take', item: 'arrow', count: 1, from: 'invented' }])).toHaveProperty('error');
    expect(parseSteps([{ skill: 'take', item: 'arrow', count: 0 }])).toHaveProperty('error');
    expect(validate({ skill: 'take', item: 'arrow', count: 0 })).toBe(false);
    expect(validate({ skill: 'control', mode: 'invented' })).toBe(false);
  });
});
