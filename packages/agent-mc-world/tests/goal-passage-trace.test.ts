import { describe, expect, it, vi } from 'vitest';
import { applyGoal, parseGoal, recordedMilestone, type GoalTable } from '../core/goal-board.ts';
import { createGoalCheckpoint, restoreGoalCheckpoint } from '../core/goal-checkpoint.ts';
import { goalPlanSummary, parseGoalPlan, type GoalProbeContext } from '../core/goal-plan.ts';
import { passageContract, PassageTracker } from '../core/goal-passage.ts';
import { methodHarness } from './method-harness.ts';
import { installWorldIdentity } from '../core/world-scope.ts';

const dimension='minecraft:forest';
const scope={realm:'test-realm',account:'account',agent:'bot'};
const segment={do:'沿山坡实走到路口',judgment:'找到连续可达路径至林口 （4，64，0），记录落脚方块'};
const note='从草地上离开，沿坡走通全程，已到林口。';
const session='same/connection';
function setup(step=segment) {
  const t=new PassageTracker();
  const plan=parseGoalPlan([step]);
  if ('error' in plan) throw Error(plan.error);
  const s=plan.steps[0]!;
  t.sync(session,[s]);
  const read=()=>t.read(session,s);
  const ground=vi.fn(()=>'grass_block');
  const sample=(x:number,ms=200+50*x,y=64,down=true,tag=session)=>
    t.sample(tag,dimension,ms,{x:x+.2,y,z:.5},down,ground);
  return {t,s,plan,read,sample,ground};
}
describe('scoped movement evidence',()=>{
  it('does not scan terrain between endpoints or collect inactive history',()=>{
    const {t,sample,ground,read,s}=setup();
    sample(0);sample(1);sample(2,300,64.5,false);sample(3);sample(4);sample(4,500);
    expect(read()).toMatchObject({from:[0,64,0],to:[4,64,0],ticks:5,dimension});
    expect(ground).toHaveBeenCalledTimes(2);
    expect(t.read('other',s)).toBeUndefined();
    expect(t.read(session,{...s})).toBeUndefined();
    t.sync(session,[]);
    sample(0);sample(1);
    expect(ground).toHaveBeenCalledTimes(2);
    expect(read()).toBeUndefined();
  });

  it.each(['gap','time','forcedMove','wrongFloor','reconnect','newPlan','vehicle','unloaded','airborne'])(
    'rejects a %s even with the correct endpoint',why=>{
      const {t,sample,read,s,ground}=setup();
      if(why==='unloaded') ground.mockReturnValue('air');
      const y=why==='wrongFloor'?42:64;
      sample(0,200,y);
      sample(1,250,y);
      if(why==='reconnect') t.sync('new/session',[s]);
      if(why==='newPlan') t.sync(session,[{...s}]);
      if(why==='forcedMove') t.interrupt();
      if(why==='vehicle') t.sample(session,dimension,280,undefined,false,ground);
      if(why!=='gap') sample(2,why==='time'?5000:300,y);
      sample(3,350,y);
      sample(4,400,y,why!=='airborne');
      expect(read()).toBeUndefined();
    });

  it('binds a designated departure and supports recovery by returning to it',()=>{
    const {t,s,sample,read}=setup({do:'探路',judgment:'找到从 (0,64,0) 至 (4,64,0) 的连续可达路径'});
    expect(passageContract(s)).toEqual({from:[0,64,0],to:[4,64,0]});
    sample(3);sample(4);expect(read()).toBeUndefined();
    t.interrupt();
    for (let x=0;x<=4;x++) sample(x,600+x*50);
    expect(read()?.from).toEqual([0,64,0]);
  });

  it('respects a departure specified by the action and tolerates unavailable blocks',()=>{
    const {s,sample,read,ground}=setup({do:'从路口 [0,64,0] 出发步行',judgment:segment.judgment});
    expect(passageContract(s)).toEqual({from:[0,64,0],to:[4,64,0]});
    sample(1);sample(2);sample(3);sample(4);
    expect(read()).toBeUndefined();
    ground.mockImplementationOnce(()=>{throw Error('chunk unloaded')});
    expect(()=>sample(0,500)).not.toThrow();
    for(let x=0;x<=4;x++) sample(x,650+x*50);
    expect(read()?.from).toEqual([0,64,0]);
  });

  it('cannot use a landing as a fresh departure, even by stepping away and back',()=>{
    const {sample,read}=setup();
    sample(4);sample(3,450);sample(4,500);expect(read()).toBeUndefined();
  });

  it('persists only the accepted terminal in its own checkpoint and validates it again',()=>{
    const {s,plan,sample,t}=setup();
    const table:GoalTable={list:[{slot:1,text:'探察林间路',at:100,realTime:'2026-01-01',day:null,blueprint:null,plan}]};
    const op={kind:'milestone' as const,slot:1,step:1,judgment:note};
    const context=(world:string)=>({dimension:world,observedAt:500,passage:(row:typeof s)=>t.read(session,row)} as GoalProbeContext);
    const claim=(world:string)=>applyGoal(table,op,{at:500,realTime:'2026-01-01',day:null},undefined,undefined,world,undefined,undefined,context(world));
    for(let x=0;x<=4;x++) sample(x);
    expect(claim('minecraft:overworld')).toContain('尚缺');
    expect(claim(dimension)).toContain('实走脚位');
    expect(goalPlanSummary(plan).completed).toBe(1);
    expect(claim(dimension)).toContain('原步骤已登记');
    const checkpoint=createGoalCheckpoint(scope,table.list,600);
    const restored=()=>restoreGoalCheckpoint(checkpoint,scope)[0]!;
    expect(goalPlanSummary(restored().plan).completed).toBe(1);
    expect(recordedMilestone(restored(),op,'other')).toBeUndefined();
    expect(applyGoal(table,{kind:'done',slot:1},{at:700,realTime:'2026-01-01',day:null},undefined,undefined,'other')).toContain('不属于当前世界');
    const first=checkpoint.goals[0]!.plan.steps[0]!.evidence!;
    if (!('passage' in first) || !first.passage) throw Error('missing passage');
    first.passage.to=[5,64,0];
    expect(goalPlanSummary(restored().plan).completed).toBe(0);
    expect(parseGoal({milestone:{slot:1,step:1,judgment:note,passage:first.passage}},table,dimension)).toHaveProperty('error');
  });

  it('uses live physics samples for mc_goal and stops sampling after save',async()=>{
    const h=methodHarness('1.21.1');
    try {
      const w=h.world as any;
      installWorldIdentity(h.bot as any);
      h.bot._client.emit('login',{worldName:dimension});
      w.goalLoadedRealm=w.realmKey();
      w.hookBotEvents(h.bot);
      const tool=h.world.tools().find(t=>t.name==='mc_goal')!;
      const call=(arg:Record<string,unknown>)=>tool.handler(arg,{role:'test',log:h.host.log});
      await call({add:{text:'探路去林口',plan:[segment]}});
      const request={milestone:{slot:1,step:1,judgment:note}};
      expect((await call(request)).failed).toBe(true);
      h.bot.physicsEnabled=false;
      for(let i=0;i<=8;i++){
        h.bot.entity.position.x=.25+i/2;
        h.bot.emit('physicsTick');
        await new Promise(r=>setTimeout(r,3));
      }
      const reply=await call(request);
      expect(typeof reply==='string' ? reply : reply.text).toContain('实走脚位');
      expect(reply.failed).not.toBe(true);
      expect(w.goalPassages).toBeUndefined();
      expect((await call({done:1})).failed).not.toBe(true);
    } finally {h.close();}
  });
});
