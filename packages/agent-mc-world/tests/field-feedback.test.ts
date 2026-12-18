import { expect, it } from 'vitest';
import { Vec3 } from 'vec3';
import { parseSteps, describeSkillInputCorrection } from '../core/skills.ts';
import { spatialArgumentDiagnostic } from '../core/spatial-query-schema.ts';
import { methodHarness } from './method-harness.ts';

function correction(step: Record<string, unknown>) {
  const raw = [{ skill: 'menu_close' }, step];
  const parsed = parseSteps(raw);
  if (!('error' in parsed)) throw Error('invalid step accepted');
  return describeSkillInputCorrection(raw, parsed.error, parsed.additionalErrors);
}

it('attributes the incompatible reference-face list to anchors, never a missing shape', () => {
  const anchors = [{ at: [1, 64, 0], face: 'down' }];
  const c = correction({ skill: 'build', material: 'stone', anchors });
  expect(c.errors[0]).toMatchObject({ path: '/steps/1/anchors', actual: anchors, problem: expect.stringContaining('on:') });
  expect(c.minimal_legal_example).toBeNull();
  for (const variant of [{ on: anchors }, { anchors: [[1,64,0]] }]) {
    expect(parseSteps([{ skill:'build', material:'stone', ...variant }])).toHaveProperty('steps');
  }
});
it('diagnoses actual malformed coordinates separately from the chosen shape', () => {
  expect(correction({ skill:'build', material:'stone', shape:'box', anchors:[[1,64,0]] }).path).toBe('/steps/1/anchors');
  expect(correction({ skill:'build', material:'stone', at:[0] }).path).toBe('/steps/1/at');
  expect(correction({ skill:'build', material:'stone', shape:'invalid', anchors:[[1,64,0]] }).path).toBe('/steps/1/shape');
});

it('offers the requested valid radius only with scene_graph, with no mode conversion or read', () => {
  const args = Object.freeze({ mode:'summary', radius:16 });
  const result = spatialArgumentDiagnostic(args,'invalid');
  expect(result).toMatchObject({ executed:false, minimal_legal_example:{mode:'summary'}, next_safe_read:null });
  expect(result.errors[0]?.problem).toContain('{"mode":"scene_graph","radius":16}');
  for(const radius of [7, 29, '16', 13.5, -1, null]) {
    expect(spatialArgumentDiagnostic({ ...args, radius }, 'invalid').errors[0]?.problem).not.toContain('{"mode":');
  }
});

it('corrects the observation origin without exposing occluded containers, contents or a replacement action', () => {
  const h = methodHarness('1.21.1');
  try {
    h.exec.pauseForEnvironment('check admissions');
    h.bot.entity.position.set(-0.3,64,0.5);
    h.set(-1,64,2,'chest');
    h.set(-1,64,4,'barrel');
    for(let y=63;y<=67;y++)for(let x=-2;x<=0;x++) h.set(x,y,3,'stone');
    h.bot.findBlocks = () => [new Vec3(-1,64,4),new Vec3(-1,64,2)] as never;
    const result = h.exec.submitDetailed([{ skill:'take',at:[-1,64,0],item:'bread',count:1 }],'append');
    expect(result.accepted).toBe(false);
    expect(result.receipt).toContain('query_anchor');
    expect(result.receipt).toContain('(-1,64,2)');
    expect(result.receipt).not.toContain('(-1,64,4)');
    expect(result.receipt).toContain('核验物品与访问权限');
    expect(h.exec.status().waiting).toHaveLength(0);
  }finally {h.close()}
});
it('survives an unavailable scan and does not misidentify another empty cell as the current origin', () => {
  const h=methodHarness('1.21.1');
  try {
    h.exec.pauseForEnvironment('check admissions');
    h.bot.findBlocks = () => {throw Error('chunk unloaded')};
    const result=h.exec.submitDetailed([{skill:'take',at:[2,64,2],item:'bread',count:1}],'append');
    expect(result.accepted).toBe(false);
    expect(result.receipt).not.toContain('query_anchor');
    expect(result.receipt).toContain('find');
    expect(h.exec.status().waiting).toHaveLength(0);
  }finally {h.close()}
});

it('describes an unregistered step by skill rather than rejecting its valid JSON array', () => {
  for (const skill of ['place', 'unlisted']) {
    const c = correction({ skill, at:[4, 64, 9], material:'stone' });
    expect(c.path).toBe('/steps/1/skill');
    expect(c.hint).not.toContain('JSON 数组');
    expect(c.hint).toContain('mc_help');
    expect(c.errors[0]?.expected).toBe(c.hint);
    expect(c.minimal_legal_example).toBeNull();
    if (skill === 'place') expect(c.hint).toMatch(/build.*use/);
  }
  const broken = describeSkillInputCorrection('[{', 'steps');
  expect(broken.hint).toContain('JSON 数组');
});
