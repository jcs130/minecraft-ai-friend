import { describe, expect, it, vi } from 'vitest';
import { invalidSceneReview, parseSceneReview } from '../core/analysis-jobs.ts';
import { readSkillHelp, parseSteps } from '../core/skills.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { MINECRAFT_TOOL_DECLS } from '../core/world-declarations.ts';
import { methodHarness } from './method-harness.ts';

describe('review diagnostics at the tool boundary', () => {
  it('keeps both the seen-terrain promise and structure-survey view limits in the compact help', () => {
    const help = MINECRAFT_TOOL_DECLS.find(t => t.name === 'mc_review_view')!.description;
    expect(help).toMatch(/overview for seen terrain/i);
    expect(help).toMatch(/structure_survey only first\/third/);
  });

  const hidden = 'nonpublic-scene-label';
  const correction = (args:Record<string,unknown>)=>{
    expect(parseSceneReview(args)).toBeNull();
    const failure = invalidSceneReview(args);
    expect(failure).toMatchObject({ failed:true, feedback:{outcomeKind:'fail_schema',code:'review_arguments'},
      data:{status:'invalid_arguments',executed:false} });
    expect(JSON.stringify(failure)).not.toContain(hidden);
    return failure;
  };

  it.each(['godview','overview','submap',undefined])('keeps a structure survey on a real view, even for %s', mode => {
    const result = correction({mode,purpose:'structure_survey',focus:hidden,...(mode==='overview'||mode==='submap'?{}:{godview:{anchor:[1,64,2]}})});
    expect(result.text).toMatch(/structure_survey.*first.*third/);
    expect(result.text).not.toContain('"mode":"godview"');
    const sample=result.data.minimal_legal_example;
    expect(sample).toEqual({mode:'first',purpose:'structure_survey'});
    expect(parseSceneReview(sample)).not.toBeNull();
    expect(result.text).toContain(JSON.stringify(sample));
    expect(parseSceneReview({mode:'third',purpose:'structure_survey',focus:hidden})).not.toBeNull();
  });

  it.each([{focus:hidden,purpose:'prebuild_review'},{focus:hidden,anchor:[3,55,4]},{purpose:'prebuild_review',anchor:[3,55,4]}])('reports misplaced framing fields without guessing a location or including the input', godview=>{
    const result=correction({mode:'godview',purpose:'prebuild_review',godview});
    expect(result.text).toMatch(/focus.*purpose.*顶层/);
    expect(result.text).toContain('anchor');
    expect(result.text).not.toContain('[0,64,0]');
    expect(result.data.minimal_legal_example).toBeNull();
    expect(result.data.errors[0].path).toMatch(/^\/godview\/(focus|purpose)$/);
  });

  it('disallows impossible or ambiguous camera controls and does not use raw exception text',()=>{
    const bad = correction({mode:'godview',godview:{distance:245,label:hidden}});
    expect(bad.text).toContain('distance');
    const other=correction({mode:'godview',godview:{[hidden]:3}});
    expect(other.text).toContain('anchor');
    expect(parseSceneReview({mode:'godview',focus:hidden,purpose:'prebuild_review',godview:{anchor:[1,64,2]}})).not.toBeNull();
  });

  it('diagnoses the view operation of mc_analyze without copying it to mc_review_view',async()=>{
    const h=methodHarness('1.21.1');
    const detach=installWorldIdentity(h.bot);
    try {
      Object.assign(h.world['bridge']!,{connectionState:{ready:true,phase:'connected'}});
      h.bot._client.emit('login',{worldState:{name:'minecraft:overworld'}});
      const tool=h.world.tools().find(t=>t.name==='mc_analyze')!;
      const result=await tool.handler({op:'view',mode:'godview',purpose:'structure_survey',focus:hidden},{} as never);
      expect(result.text).toContain('mc_analyze');
      expect(result.data.minimal_legal_example).toEqual({op:'view',mode:'first',purpose:'structure_survey'});
      expect(JSON.stringify(result)).not.toContain(hidden);
    } finally {detach();h.close()}
  });
});

it('distinguishes the optional explore selector from a skill when looking up a name',()=>{
  const help=readSkillHelp({skills:['explore']});
  expect(help).toHaveProperty('error');
  expect((help as {error:string}).error).toMatch(/explore.*mc_do.*顶层.*mc_tool_help/);
  expect(readSkillHelp({skill:'goto'})).toHaveProperty('text');
  expect(readSkillHelp({skill:'invented'})).toEqual({error:expect.not.stringContaining('explore')});
});

it('a malformed goto with mode is not executed and never resets the queue',async()=>{
  const h=methodHarness('1.21.1');
  try{
    const tool=h.world.tools().find(t=>t.name==='mc_do')!;
    const submit=vi.spyOn(h.exec,'submitDetailed');
    const x=await tool.handler({skill:'goto',at:[2,61,8],mode:'auto',queue:'append'},{} as never);
    expect(x).toMatchObject({failed:true,data:{executed:false},meta:{admission:{dispatched:false}}});
    expect(x.text).toMatch(/steps.*mode.*posture/);
    expect(x.data.minimal_legal_example).toEqual({queue:'append',steps:[{skill:'goto',at:[2,61,8],posture:'auto'}]});
    expect(parseSteps(x.data.minimal_legal_example.steps)).not.toHaveProperty('error');
    for(const extra of [{mode:'walk'}, {mode:'auto',dryRun:true}, {mode:'auto',steps:[{skill:'goto',at:[1,64,0]}]}, {mode:'auto',dimension:'custom'}]){
      const other=await tool.handler({skill:'goto',at:[1,0],...extra},{} as never);
      expect(other).toMatchObject({failed:true,data:{executed:false,minimal_legal_example:null}});
    }
    expect(submit).not.toHaveBeenCalled();
  }finally{h.close()}
});
