import Ajv from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { describe, expect, it } from 'vitest';
import { SCOUT_STEP_SCHEMA, SKILL_STEP_SCHEMA, parseScoutSteps, readSkillHelp } from '../core/skills.ts';
import { SPATIAL_QUERY_SCHEMA, observeSpatial, parseSpatialObservation } from '../core/spatial-observation.ts';
import { spatialArgumentDiagnostic } from '../core/spatial-query-schema.ts';
import { MINECRAFT_TOOL_DECLS } from '../core/world-declarations.ts';
import { compactToolSchema } from '../src/client/context-budget.ts';

describe('public collision ray contract', () => {
  it.each([SKILL_STEP_SCHEMA, SCOUT_STEP_SCHEMA])('accepts Draft-07 and Draft-2020-12 compilation while enforcing ray bounds', schema => {
    const validate7 = new Ajv({ strict: false }).compile(schema);
    const validate2020 = new Ajv2020({ strict: false }).compile(schema);
    const observe2020 = new Ajv2020({ strict: false }).compile(SPATIAL_QUERY_SCHEMA);
    for (const ray of [[0, 0, 24], [90, 180, 64], [-90, -180, 0.1]]) {
      const step = { skill: 'observe', mode: 'rays', rays: [ray] };
      expect(validate7(step)).toBe(true);
      expect(validate2020(step)).toBe(true);
      expect(observe2020({ mode: 'rays', rays: [ray] })).toBe(true);
      expect(parseSpatialObservation(step)).not.toHaveProperty('error');
      expect(parseScoutSteps([step])).not.toHaveProperty('error');
    }
    for (const ray of [[0, 270, 24], [0, -181, 24], [0, 0], [0, 0, 24, 1]]) {
      const step = { skill: 'observe', mode: 'rays', rays: [ray] };
      expect(validate7(step), JSON.stringify(ray)).toBe(false);
      expect(validate2020(step), JSON.stringify(ray)).toBe(false);
    }
    for (const ray of [[0, 270, 24], [0, -181, 24], [91, 0, 24], [-91, 0, 24], [0, 0, 0], [0, 0, 65]]) {
      const step = { skill: 'observe', mode: 'rays', rays: [ray] };
      expect(parseSpatialObservation(step), JSON.stringify(ray)).toHaveProperty('error');
      expect(parseScoutSteps([step]), JSON.stringify(ray)).toHaveProperty('error');
    }
  });

  it('documents offsets from the execution-time body orientation, with matching signs', () => {
    const help = readSkillHelp({ skill: 'observe' });
    expect(help).toHaveProperty('text');
    if (!('text' in help)) throw new Error('Missing observe help');
    expect(help.text).toContain('pitch ±90、yaw ±180');
    expect(help.text).toContain('yaw=0 沿当前朝向');
    expect(help.text).not.toContain('yaw=0 朝北');
    const bot = { entity: { position: new Vec3(0, 64, 0), yaw: Math.PI / 2, pitch: Math.PI / 6 },
      game: { dimension: 'overworld' }, entities: {},
      blockAt: () => ({ name: 'air', stateId: 0, shapes: [], getProperties: () => ({}) }) } as unknown as Bot;
    const result = observeSpatial(bot, { mode: 'rays', rays: [[0, 0, 1], [0, 90, 1], [30, 0, 1]] });
    if (result.kind !== 'rays') throw new Error('Missing ray observation');
    expect(result.rays.map(ray => ray.worldBearing)).toEqual(['west', 'south', 'west']);
    [[-0.866025, 0.5, 0], [0, 0.5, 0.866025], [-0.5, 0.866025, 0]].forEach((expected, index) =>
      expected.forEach((value, axis) => expect(result.rays[index].direction[axis]).toBeCloseTo(value, 6)));
    bot.entity.yaw = 38.55 * Math.PI / 180;
    bot.entity.pitch = 0;
    const rotated = observeSpatial(bot, { mode: 'rays', rays: [[0, -90, 1], [90, 0, 1]] });
    if (rotated.kind !== 'rays') throw new Error('Missing ray observation');
    expect(rotated.rays.map(ray => ray.worldBearing)).toEqual(['northeast', null]);
  });

  it('documents exact parameter bounds in exposed schema descriptions to prevent gateway rejections', () => {
    const observeRaysDesc = String((SPATIAL_QUERY_SCHEMA.properties as Record<string, Record<string, unknown>>).rays.description);
    expect(observeRaysDesc).toContain('-90..90');
    expect(observeRaysDesc).toContain('-180..180');
    expect(observeRaysDesc).toContain('<=64');
    const stepProps = SKILL_STEP_SCHEMA.properties as Record<string, Record<string, unknown>>;
    expect(String(stepProps.rays.description)).toContain('<=64');
    expect(String(stepProps.direction.description)).toContain('north/south/east/west');
    expect(String(stepProps.within.description)).toContain('1-16');
    expect(String(stepProps.radius.description)).toContain('0.06-0.25');
  });

  it.each([
    ['mc_observe', 350], ['mc_do', 350], ['mc_scout', 120],
  ] as const)('keeps the bounds when the hosted %s drops nested descriptions', (name, parameterChars) => {
    const declaration = MINECRAFT_TOOL_DECLS.find(tool => tool.name === name)!;
    const { schema } = compactToolSchema(declaration, declaration.parameters, {
      parameterChars, collapseProperties: Infinity, nestedCollapseProperties: Infinity,
    });
    const fields = (schema as { properties: Record<string, { description: string }> }).properties;
    const visibleText = fields[name === 'mc_observe' ? 'rays' : 'steps'].description;
    expect(visibleText).toContain('1..64');
    expect(visibleText).toContain('-90..90');
    expect(visibleText).toContain('-180..180');
    expect(visibleText).toContain('<=64');
    if (name === 'mc_do') {
      expect(visibleText).toContain('north/south/east/west');
      expect(visibleText).toContain('server_travel.within: 1-16');
    }
    if (name !== 'mc_observe') {
      expect(visibleText).toContain('radius 0.06-0.25');
      expect(visibleText).toContain('timeoutMs 500-120000');
    }
  });
});

it('offers specific repairs without clamping or dispatching malformed observations', () => {
  for (const [args,hint] of [
    [{mode:'rays',rays:[[0,270,8]]},'与 -90° 同向'],
    [{mode:'rays',rays:[[0,0,32],[-30,0,-24]]},'/rays/1/2 距离=-24'],
    [{mode:'rays',rays:[[0,0,0]]},'/rays/0/2 距离=0'],
    [{mode:'rays',rays:[[91,0,64]]},'/rays/0/0 pitch=91'],
    [{mode:'rays',rays:[[0,'90',8]]},'/rays/0/1 yaw 需要数值'],
    [{mode:'sites',sites:[[0,64,0,2]]},'/sites/0 只收绝对格'],
    [{mode:'rays',rays:[[0,-270,8]]},'与 90° 同向'],
    [{mode:'sites',sites:Array.from({length:8},(_,n)=>[n,64,0])},'给了 8 格'],
    [{mode:'voxels',bounds:[-3,-1,-3,3,64,3]},'脚层为 0'],
  ] as const) {
    const input=JSON.parse(JSON.stringify(args));
    const parsed=parseSpatialObservation(input);
    if (!('error' in parsed)) throw Error('should be rejected');
    const result=spatialArgumentDiagnostic(input,parsed.error);
    expect(result.executed).toBe(false);
    expect(result.errors[0].problem).toContain(hint);
    expect(input).toEqual(args);
    expect(parseSpatialObservation(result.minimal_legal_example)).not.toHaveProperty('error');
  }
});

it('gives a valid relative yaw example for a failed pan without swapping or executing the query',()=>{
  for(const angle of [135,-135,180,-180]){
    const input={mode:'rays',rays:[[0,0,12],[45,0,12],[angle,0,12]]};
    const before=JSON.stringify(input);
    const parsed=parseSpatialObservation(input);
    if(!('error' in parsed))throw Error('invalid pitch must fail');
    const d=spatialArgumentDiagnostic(input,parsed.error);
    expect(d.executed).toBe(false);
    expect(d.retryable).toBe(false);
    expect(d.errors[0].path).toBe('/rays');
    expect(d.errors[0].problem).toContain('/rays/2/0 pitch='+angle);
    expect(d.errors[0].problem).toContain('左右转只改第2项');
    expect(d.errors[0].problem).toContain('[0,'+angle+',12]');
    expect(d.errors[0].actual).toEqual(input.rays);
    expect(parseSpatialObservation(d.minimal_legal_example)).not.toHaveProperty('error');
    expect(JSON.stringify(input)).toEqual(before);
  }
});
it('does not infer panning from a mixed scan, illegal range or an impossible angle',()=>{
  for(const rays of [[[120,10,8]],[[135,0,-1]],[[180,0,65]],[[250,0,6]],[[120,0,9],[0,30,3]],[[135,0,8],[1,0]]]){
    const args={mode:'rays',rays};
    const result=spatialArgumentDiagnostic(args,'rays');
    expect(result.errors[0].problem).not.toMatch(/左右转只改第2项/);
    expect(result.minimal_legal_example).toEqual({mode:'rays',rays:[[0,0,16]]});
  }
});
it('does not silently reinterpret a legal vertical scan with zero yaw',()=>{
  const parsed=parseSpatialObservation({mode:'rays',rays:[[90,0,24],[-90,0,24]]});
  expect(parsed).not.toHaveProperty('error');
});

it('keeps forward scan, horizontal sweep and full-detail examples usable without nested help', () => {
  const tool = MINECRAFT_TOOL_DECLS.find(d=>d.name==='mc_observe')!;
  // The default MCP compact catalogue is half the size of the host menu.
  // condenseText stops at the previous sentence even if the yaw is visible
  // in the uncondensed string.
  const {description}=compactToolSchema(tool, tool.parameters,{helpTool:'mc_tool_help'});
  expect(description).toContain('detail:"full"');
  expect(description).toContain('0<range<=64');
  expect(description).toContain('query_anchor');
  expect(description).toContain('left +90, right -90');
  expect(description).toContain('水平环视只改第2项');
  const samples = [...description.matchAll(/\{"mode":"rays"[^}]*\}/g)].map(m=>JSON.parse(m[0]));
  expect(samples).toHaveLength(2);
  const fan=parseSpatialObservation(samples[0]);
  if ('error' in fan || fan.mode!=='rays') throw Error('wrong default scan');
  expect(fan.rays).toHaveLength(15);
  expect(fan.rays.every(ray=>ray[2]===24 && Math.abs(ray[1])<=30)).toBe(true);
  expect(parseSpatialObservation(samples[1])).toMatchObject({
    mode:'rays',rays:[[0,0,24],[0,90,24],[0,180,24],[0,-90,24]],
  });
});
