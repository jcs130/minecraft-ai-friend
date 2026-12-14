import assert from 'node:assert/strict';
import test from 'node:test';
import {SeatActivities} from '../src/activities.ts';

const now = 1_800_000_000_000;
function sample(natural=true) {
  const activities=new SeatActivities();
  const key='contract:natural_site';
  activities.observe({kind:'journal',observedAt:now,objectives:[
    {key,instance:key+':run',observedAt:now,progress:0,target:10,phase:'active',
     missing:natural ? ['natural_structure_interior'] : []},
  ]},'journal1',now);
  return {activities,key};
}

test('an in-scope find_target suggests horizontal approach only for an unverified structure reference',()=>{
  const {activities,key}=sample();
  const detail={kind:'detail',key,phase:'find_target',progress:0,target:10};
  activities.observe(detail,'reading1',now+1);
  const cue=activities.describe({idle:true},'initial',now+2);
  assert.match(cue,/numen_move.*column:true.*dimension.*省略 y.*64 格.*入口/);
  assert.equal(activities.describe({idle:false},'initial',now+3),'');
  activities.observe({...detail,phase:'resume_same_structure'},'reading2',now+4);
  assert.doesNotMatch(activities.describe({idle:true},'initial',now+5),/column:true/);
});

test('other task types and uncorrelated details never receive the column hint',()=>{
  for (const natural of [true,false]) {
    const {activities,key}=sample(natural);
    activities.observe({kind:'detail',key:natural?'contract:another':key,
      phase:'find_target',progress:0,target:10},'reading1',now+1);
    assert.doesNotMatch(activities.describe({idle:true},'initial',now+2),/column:true/);
  }
});
