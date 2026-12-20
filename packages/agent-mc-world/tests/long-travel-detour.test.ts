import {EventEmitter} from 'node:events';
import {Vec3} from 'vec3';
import {afterEach,expect,it,vi} from 'vitest';
import {Executor,type TaskReport} from '../core/executor.ts';
import {TravelLoopWatch} from '../core/travel.ts';

afterEach(()=>{vi.useRealTimers();});

it('only trips after two wide returns without better approach, never across ownership gaps',()=>{
  const watch=new TravelLoopWatch();
  for(let t=0;t<=24;t++){
    const z=2*Math.min(t%12,12-t%12);
    expect(watch.sample({x:0,y:65,z},48,t*1000)).toBe(t===24);
  }
  expect(watch.sample({x:0,y:65,z:0},48,32000)).toBe(false);
  for(let t=0;t<=60;t++){
    const z=2*Math.min(t%12,12-t%12);
    expect(watch.sample({x:0,y:65+t,z},48,(t+33)*1000)).toBe(false);
  }
  watch.reset();
  for(let t=0;t<=60;t++){
    const z=2*Math.min(t%12,12-t%12);
    expect(watch.sample({x:0,y:65,z},80-t,t*1000)).toBe(false);
  }
});

it('lets the recorded climb out of a valley continue, including a single backtrack',()=>{
  const watch=new TravelLoopWatch();
  const path=[[-96,69,-89],[-98,77,-75],[-101,91,-66],[-82,103,-74],[-98,98,-105],[-110,83,-119]];
  for(let i=1;i<path.length;i++)for(let j=0;j<10;j++){
    const [x,y,z]=path[i-1]!.map((v,k)=>v+(path[i]![k]!-v)*j/10);
    expect(watch.sample({x:x!,y:y!,z:z!},Math.hypot(x!+113,z!+136),i*10_000+j*1000)).toBe(false);
  }
});

it.each([true,false])('changes only an expensive intermediate leg and only for a complete walk (%s)',async(complete)=>{
  vi.useFakeTimers();
  const reports:TaskReport[]=[], visited:number[][]=[];
  const bot=Object.assign(new EventEmitter(),{
    entity:{id:1,onGround:true,position:new Vec3(.5,64,.5)},game:{dimension:'overworld'},
    inventory:{items:()=>[]},blockAt:()=>null,clearControlStates(){},
    pathfinder:{movements:{canDig:true,scafoldingBlocks:[]},stop(){},setGoal(){},
      async goto(goal:{x:number;y?:number;z:number}){
        visited.push([goal.x,goal.z]);
        expect(bot.pathfinder.movements.canDig).toBe(false);
        bot.entity.position=new Vec3(goal.x+.5,goal.y??64,goal.z+.5);
      }},
  });
  const exec=new Executor({
    getBot:()=>bot as never,report:r=>reports.push(r),nextId:()=>1,
    log:{child(){return this;},info(){},warn(){},error(){},debug(){},trace(){},emit(){}} as never,
    probeRoutes:t=>[{profile:'walk',status:!complete&&Math.abs(t.z)>10?'timeout':'complete',
      steps:t.x===48||t.x===49?140:40,place:0,breaks:0,endDist:0}],
  });
  expect(exec.submitDetailed([{skill:'goto',at:[120,64,0],walkOnly:true}]).accepted).toBe(true);
  await vi.advanceTimersByTimeAsync(3000);
  expect(reports[0]?.kind,reports[0]?.text).toBe('done');
  expect(Math.abs(visited[0]![1]!)>10).toBe(complete);
  expect(visited.at(-1)).toEqual([120,0]);
  expect(bot.pathfinder.movements.canDig).toBe(true);
});
