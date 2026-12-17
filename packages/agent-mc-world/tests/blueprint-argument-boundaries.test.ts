import { describe, expect, it, vi } from 'vitest';
import { MINECRAFT_TOOL_DECLS } from '../core/world-declarations.ts';
import { describeSkillInputCorrection, parseSteps } from '../core/skills.ts';
import { deferToolParameters } from '../src/client/tool-help.ts';
import { methodHarness } from './method-harness.ts';

const decl = MINECRAFT_TOOL_DECLS.find(t => t.name === 'mc_blueprint')!;
const sample = { key: 'porch-v2', cells: [[0,0,0]] };

describe.each(['mc_blueprint','mymc_blueprint'])('%s deferred inspection', name => {
  const outline = deferToolParameters({ ...decl, name })!;

  it('keeps the exact read selector and coordinate bounds without expanding other operations', () => {
    const schema = outline.parameters.properties;
    expect(schema.inspect).toMatchObject({
      type:'object', required:['key'], additionalProperties:false,
      properties:{ key:{type:'string'}, cells:{minItems:1,maxItems:24,items:{type:'array',maxItems:3,items:{type:'integer',minimum:0}}} }
    });
    expect(schema.patch).toEqual({type:'object'});
    expect(outline.validate({inspect:sample})).toBeUndefined();
    expect(outline.validate({inspect:{...sample,cells:[[-1,0,0]]}})).toMatchObject({failed:true});
  });

  it('corrects a misplaced key without issuing an edit or echoing the supplied identifier', () => {
    for (const args of [{inspect:{cells:sample.cells},key:sample.key}, {action:'inspect', key:sample.key}, {inspect:{cells:sample.cells}}]) {
      const fail = outline.validate(args)!;
      expect(fail.data.message).toContain('inspect.key');
      expect(fail.text).not.toContain(sample.key);
      expect(fail.data.executed).toBe(false);
      const example = fail.data.minimal_legal_example;
      expect(example).toMatchObject({inspect:{key:expect.any(String)}});
      expect(outline.validate(example)).toBeUndefined();
    }
  });

  it('explains how to split a long read, without treating ambiguous or mutating requests as reads', () => {
    const limit = outline.validate({inspect:{...sample,cells:Array(25).fill([0,0,0])}})!;
    expect(limit.data.message).toMatch(/24.*分批/);
    for (const args of [{action:'save',key:sample.key},{inspect:sample,patch:{},key:sample.key},{action:'inspect',unload:sample.key}]) {
      const fail = outline.validate(args)!;
      expect(fail.data.message).not.toContain('inspect.key');
      expect(fail.data.minimal_legal_example).toBeNull();
    }
  });
});

it('reports the step wrapper and clearance conflict together without choosing a clearance policy', async () => {
  const h = methodHarness('1.21.1');
  try {
    const tool = h.world.tools().find(t=>t.name==='mc_do')!;
    const submit=vi.spyOn(h.exec,'submitDetailed');
    const wrong = {skill:'build',blueprint:sample.key,at:[2,64,0],confirm:'True',skipConflicts:'True'};
    for (const args of [wrong, {...wrong,steps:[{skill:'look',at:[1,64,0]}]}]) {
      const result=await tool.handler(args,{} as never);
      expect(result).toMatchObject({failed:true,data:{executed:false,minimal_legal_example:null},
        meta:{admission:{dispatched:false,fieldPath:'/steps',recovery:[{tool:'mc_help',arguments:{skill:'build'}}]}}});
      expect(result.text).toContain('steps[0]');
      expect(result.text).toContain('布尔值');
      expect(result.text).toMatch(/confirm.*skipConflicts.*二选一/);
      expect(result.text).not.toContain(sample.key);
    }
    expect(submit).not.toHaveBeenCalled();
  } finally {h.close();}
});

it('never suggests a material build as a replacement for a rejected blueprint operation', () => {
  for (const flags of [{confirm:'True'}, {skipConflicts:'False'}, {confirm:true,skipConflicts:true}, {dryRun:'true'}]) {
    const input=[{skill:'build',blueprint:sample.key,...flags}];
    const parsed=parseSteps(input);
    if (!('error' in parsed)) throw Error('a write policy was silently accepted');
    expect(describeSkillInputCorrection(input,parsed.error).minimal_legal_example).toBeNull();
  }
  expect(parseSteps([{skill:'build',blueprint:sample.key,skipConflicts:true}])).toHaveProperty('steps');
});
