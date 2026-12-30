import {EventEmitter} from 'node:events';
import {Vec3} from 'vec3';
import {afterEach,expect,it,vi} from 'vitest';
import {Executor,type TaskReport} from '../core/executor.ts';
import {TravelLoopWatch} from '../core/travel.ts';

afterEach(()=>{vi.useRealTimers();});

// A failed search can keep emitting "stuck" even while walking many blocks
// sideways.  The temporary waypoint is replaceable; the destination is not.
it.each(['complete-side','no-side','single-reset','climbing','complete-leg','final-leg','fresh-path','renewed','chunks','advancing'] as const)(
  'handles diverging walk prefixes without spending the whole leg budget (%s)',async scenario=>{
  vi.useFakeTimers();
  const reports:TaskReport[]=[], visits:number[][]=[];
  const bot=Object.assign(new EventEmitter(),{
    entity:{id:1,onGround:true,position:new Vec3(.5,64,.5)},game:{dimension:'overworld'},
    inventory:{items:()=>[]},blockAt:()=>null,clearControlStates(){},
    pathfinder:{movements:{canDig:true,scafoldingBlocks:[]},goal:null as unknown,stop(){},
      setGoal(g:unknown){this.goal=g;},
      async goto(g:{x:number;z:number}){
        this.goal=g;
        visits.push([g.x,g.z]);
        expect(this.movements.canDig).toBe(false);
        if(visits.length===1){
          bot.emit('path_update',{status:scenario==='fresh-path'?'success':'partial',path:[{x:1,y:64,z:0}]});
          for(let t=1;t<=32;t++){
            await new Promise(resolve=>setTimeout(resolve,1000));
            if(this.goal!==g)return;
            bot.entity.position=new Vec3(.5+(scenario==='advancing'?t:0),64+(scenario==='climbing'?Math.floor(t/2):0),.5+t*2);
            if(scenario==='renewed'&&t%12===0){
              bot.emit('path_update',{status:'success',path:[{x:1,y:64,z:0}]});
              bot.emit('path_update',{status:'partial',path:[{x:1,y:64,z:0}]});
            }
            if(t===4||t%4===0&&scenario!=='single-reset')bot.emit('path_reset',scenario==='chunks'?'chunk_loaded':'stuck');
          }
        }
        bot.entity.position=new Vec3(g.x+.5,64,g.z+.5);
      }},
  });
  const exec=new Executor({
    getBot:()=>bot as never,report:r=>reports.push(r),nextId:()=>1,
    log:{child(){return this;},info(){},warn(){},error(){},debug(){},trace(){},emit(){}} as never,
    probeRoutes:()=>[{profile:'walk',status:visits.length===0?
      scenario==='complete-leg'?'complete':'timeout':scenario==='no-side'?'partial':'complete',
      steps:44,place:0,breaks:0,endDist:0}],
  });
  const dest=scenario==='final-leg'?48:128;
  expect(exec.submitDetailed([{skill:'goto',at:[dest,64,0],walkOnly:true}]).accepted).toBe(true);
  await vi.advanceTimersByTimeAsync(30000);
  if(scenario==='no-side'){
    expect(reports[0]?.kind).toBe('blocked');
    expect(reports[0]?.text).toContain('偏离');
    expect(visits).toHaveLength(1);
  }else{
    if(scenario==='complete-side'){
      expect(reports[0]?.kind,reports[0]?.text).toBe('done');
      expect(visits.length).toBeGreaterThan(1);
    }else{
      expect(reports).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(5000);
    }
    expect(visits.at(-1)).toEqual([dest,0]);
    expect(reports.map(r=>r.kind)).toEqual(['done']);
  }
  expect(bot.listenerCount('path_reset')).toBe(0);
  expect(bot.pathfinder.movements.canDig).toBe(true);
});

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
