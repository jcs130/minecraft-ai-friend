import assert from 'node:assert/strict';
import test from 'node:test';
import { NumenVerticalRoute } from '../src/vertical-route.ts';
import { prepareSkills } from '../src/minecraft-skills.ts';

const planner = new NumenVerticalRoute();
const op = { op:'act', verb:'native', name:'survey', request_id:'local_survey', args:{ladders:true} };
const dimension = 'minecraft:overworld';
const apply = (origin:number[], segment:object, id=op.request_id) => {
  const raw = {request_id:id, verb:'native', status:'completed', terminal:true,
    data:{survey:{origin, dimension, ladders:{state:'found',segments:[segment]}}}};
  return planner.receipt(op,raw) as any;
};
const cut = {bottomRung:[-450,55,-410], topRung:[-450,67,-410], rungCount:13, facing:'east',
  bottomEndObserved:false, topEndObserved:true, approachState:'unchecked'};
const shaft = {...cut, bottomRung:[-450,-17,-410], rungCount:85, bottomEndObserved:true, dry:true,
  topLanding:[-450,67,-409], bottomLanding:[-450,-17,-409]};
test('both historical truncated samples stop short of the unsupported rung', () => {
  for (const origin of [[-448,67,-410],[-450,67,-412]]) {
    assert.deepEqual(apply(origin,cut).verticalRoute.suggestions,[{stage:'stop',reason:'unverified_column'}]);
  }
});
test('a landing closed on three sides cannot become an approach waypoint', () => {
  const closed = {...shaft, topLanding:undefined};
  assert.deepEqual(apply([-450,67,-412],closed).verticalRoute.suggestions,[{stage:'stop',reason:'no_landing'}]);
});
test('fresh landing evidence proposes exactly one non-destructive leg', () => {
  const step = {skill:'goto',dimension,walkOnly:true};
  assert.deepEqual(apply([-450,67,-412], shaft).verticalRoute.suggestions,[
    {stage:'approach',step:{...step,at:shaft.topLanding}}]);
  assert.deepEqual(apply(shaft.topLanding,shaft).verticalRoute.suggestions,[
    {stage:'traverse',step:{...step,at:shaft.bottomLanding,viaLadder:shaft.topRung}}]);
  assert.deepEqual(apply(shaft.bottomLanding,shaft).verticalRoute.suggestions,[
    {stage:'traverse',step:{...step,at:shaft.topLanding,viaLadder:shaft.bottomRung}}]);
});
test('no suggestions from mismatched IDs, pending, ordinary surveys or original-ID readbacks', () => {
  const r = apply(shaft.topLanding,shaft,'not_this');
  assert.equal(r.verticalRoute,undefined);
  const matched = {...r,request_id:op.request_id};
  assert.equal(planner.receipt({...op,op:'result'},matched),matched);
  assert.equal(planner.receipt({...op,args:{}},matched),matched);
  assert.equal((planner.receipt(op,{...matched,status:'unknown',terminal:false}) as any).verticalRoute,undefined);
});

test('a proposed crossing survives the official skills parser and cannot be widened', () => {
  const step = apply(shaft.topLanding,shaft).verticalRoute.suggestions[0].step;
  assert.deepEqual(prepareSkills([step]),[step]);
  assert.throws(()=>prepareSkills([step, step]));
  for (const patch of [{walkOnly:false},{radius:1},{dimension:undefined},{viaLadder:[2,3]}, {at:['~',2,3]}]) {
    assert.throws(()=>prepareSkills([{...step,...patch}]));
  }
});
