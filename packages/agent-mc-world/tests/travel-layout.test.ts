import {expect,it} from 'vitest';
import {ObservationDisclosure} from '../src/client/turn-poll.ts';

function sample(z:number,i:number) {
  const now=20000+750*i;
  const running={id:6,stepIndex:0,skill:'goto',pos:{x:0,y:62,z},travel:{dimension:'custom',destination:[0,62,0]}};
  const route={generation:1,positionEpoch:2,worldRevision:5,journeyId:3,risks:[] as string[],fighting:false,
    environment:null,windowOpen:false,cursorOccupied:false,hold:null,speedBlocksPerSec:4,task:{id:6},
    footing:{kind:'support',grounded:true},entities:[] as unknown[]};
  const state={connection:{ready:true},constraints:{body:null},danger:{hostileCount:0,water:false,unreportedEntities:0},health:20,food:18};
  const facts={world:{key:'custom'},liveQueue:{observedAt:now,running,hold:null,waiting:[] as unknown[]},
    decision:{sampledAtMs:now,state},decisionStability:{sampledAtMs:now,route}};
  const args:Record<string,unknown>={mode:'scene_graph',radius:18};
  const empty=()=>({total:0,examples:[]});
  const data={protocol:'agent-mc-scene-graph/v1',observedAt:new Date(now).toISOString(),world:{worldKey:'custom'},
    radius:18,origin:[0,62,z],coverage:{loadedBlocks:13000,unloadedColumns:0},storage:empty(),lighting:{countWithin12:0},
    facilities:{beds:empty(),workstations:empty(),doors:empty(),signs:empty(),visibleContainers:empty()},
    buildablePads:[{at:[2,62,z]}],structures:[] as unknown[],relations:[] as unknown[]};
  return {now,args,data,state,route,running,facts};
}
function walk(patch?:(s:ReturnType<typeof sample>)=>void, dist=[51,48,45]) {
  const g=new ObservationDisclosure();
  return dist.map((z,i)=>{
    const s=sample(z,i);
    if (i===1) patch?.(s);
    const {args,data,facts,now}=s;
    const original=structuredClone(data);
    const op=g.reviewRead(g.epoch,'demo',1+i,'mc_observe',args,{data},facts,false,now);
    expect(data).toEqual(original);
    return op;
  });
}
it('delivers three different empty surveys and waits on the active walk without calling them unchanged',()=>{
  expect(walk()).toEqual(['normal','normal','yield']);
  expect(walk(undefined,[55,55,55])).not.toContain('yield');
  expect(walk(undefined,[54,56,50])).not.toContain('yield');
  expect(walk(undefined,[13,10,6])).not.toContain('yield');
});
it('preserves discoveries, interruptions, explicit reads and incomplete samples',()=>{
  const changes:Array<(s:ReturnType<typeof sample>)=>void>=[
    s=>s.args.detail='full',s=>s.data.coverage.unloadedColumns++,s=>s.data.structures.push({}),s=>s.data.storage.total++,
    s=>s.route.entities.push({id:3}),s=>s.data.facilities.doors.total++,s=>s.state.danger.unreportedEntities++,
    s=>s.route.footing.grounded=false,s=>s.state.health--,s=>s.state.danger.water=true,s=>s.route.risks.push('fire'),
    s=>s.data.observedAt=new Date(0).toISOString(),s=>s.route.positionEpoch++,s=>s.route.worldRevision++,
    s=>s.data.world.worldKey='other',s=>s.route.journeyId++,s=>s.running.id++,s=>s.running.skill='swim',
    s=>s.facts.liveQueue.waiting.push({}),s=>s.data.origin[2]!+=7,s=>s.data.lighting.countWithin12++,
    s=>s.args.radius=s.data.radius=27,s=>s.args.cursor='another',s=>s.args.format='dense',
  ];
  for(const change of changes) expect(walk(change),String(change)).not.toContain('yield');
});
