import { afterEach, expect, it } from 'vitest';
import { observedEffect } from '../core/observed-effect.ts';
import { stepDecision } from '../core/step-decision.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

const closes: (()=>void)[]=[];
afterEach(()=>{ for(const close of closes.splice(0)) close(); });

const step1={do:'核对备料', verify:{source:'inventory',item:'jungle_log',count:'>=2'}};
const step2={do:'加工原料',judgment:'核对成品'};
async function fixture(version='1.21.1',plan:unknown[]=[step1,step2]){
  const h=methodHarness(version);
  closes.push(h.close);
  const w=h.world as any, bot=h.bot as any;
  installWorldIdentity(bot);
  bot._client.emit('login',{worldName:'minecraft:overworld'});
  w.goalLoadedRealm=w.realmKey();
  const bag=[{name:'jungle_log',count:2}];
  bot.inventory.items=()=>bag.filter(s=>s.count>0);
  const call=(name:string,args:any)=>w.tools().find((t:any)=>t.name===name).handler(args,{role:'test',log:h.host.log,round:1});
  const goal=(args:any)=>call('mc_goal',args);
  const out=await goal({add:{text:'准备原料后制作木板',plan}});
  expect(out.failed).not.toBe(true);
  const g=w.goalTable().list[0], now=Date.now();
  g.at=now-100;
  const sample=(t:number,inventory:Record<string,number>)=>({at:new Date(t).toISOString(),inventory,position:null,target:null});
  const observed=observedEffect('craft','minecraft:overworld',null,
    sample(now-20,{jungle_log:2}),sample(now-10,{jungle_log:1,jungle_planks:4}));
  const step={skill:'craft',outcome:'ok',observedEffect:observed,decision:stepDecision('ok',undefined,undefined,
    {status:'completed',unit:'items',completed:4,producedItem:'jungle_planks'})};
  const receipt={taskId:3,at:now,kind:'done',steps:[step]};
  w.taskReadouts.set(3,receipt);
  bag[0]!.count=1;
  bag.push({name:'jungle_planks',count:4});
  w.coordinateGoalPlans();
  return {w,g,bag,goal,call,receipt,step,h};
}

it.each(['1.21.1','1.21.11'])('distinguishes an earlier supply reading from a present shortage after a recipe on %s',async v=>{
  const {w,g,bag,goal,call,h}=await fixture(v);
  const evidence={taskId:3,before:2,after:1,product:'jungle_planks',produced:4};
  const failed=await goal({done:1});
  expect(failed.failed).toBe(true);
  expect(failed.data.unmetInventory).toMatchObject([{item:'jungle_log',carried:1,required:2,missing:1,recipeChange:evidence}]);
  const listed=await goal({});
  const backpack=await call('mc_bag',{item:'jungle_log'});
  for(const s of [failed.text,listed.text,backpack.text,w.requestFacts().parts.map((p:any)=>p.text).join('\n')]){
    expect(s).toContain('#3 合成 jungle_planks×4');
    expect(s).toContain('2→1');
    expect(s).not.toMatch(/再补1|先核取或补足/);
  }
  expect(listed.data.goalMaterials[0]).toMatchObject({reserved:1,missing:1,recipeChange:evidence});
  expect(w.reservedGoalMaterials()[0]).toMatchObject({reserved:1,missing:1});
  expect(w.reservedGoalMaterials()[0]).not.toHaveProperty('recipeChange');
  expect(g.plan.steps[0].state).toBe('pending');
  expect(h.exec.status().running).toBeNull();
  bag[0]!.count=2;
  expect((await goal({done:1})).text).not.toContain('2→1');
  expect(g.plan.steps[0].state).toBe('verified');
  expect(g.plan.steps[1].state).toBe('pending');
});

it.each(['other level','revised','resumed','recovered','wrong task','withdrawal','failed','unknown','no gain',
  'no decrease','misattributed product','before insufficient','not current','delivery','implicit handoff','other goal','older change','attempt','unknown timing','stale','interrupted','after world change','stock increased later','different receipt total'])
('keeps strict stock advice for %s',async mode=>{
  const {w,g,goal,step,receipt,bag}=await fixture();
  const effect=step.observedEffect;
  switch(mode){
    case 'other level':effect.dimension='minecraft:world_new';break;
    case 'revised':g.revisionStartedAt=receipt.at;break;
    case 'resumed':g.resumedAt=receipt.at;break;
    case 'recovered':g.recoveredAt=receipt.at;break;
    case 'wrong task':receipt.taskId=4;break;
    case 'withdrawal':step.skill=effect.skill='take';break;
    case 'failed':step.outcome='fail';break;
    case 'unknown':effect.before.inventory=null;break;
    case 'no gain':effect.after.inventory!.jungle_planks=0;break;
    case 'no decrease':effect.changed.inventory=false;break;
    case 'misattributed product':step.decision.producedItem='stick';break;
    case 'before insufficient':effect.before.inventory!.jungle_log=1;break;
    case 'not current':bag[0]!.count=0;break;
    case 'delivery':g.delivery={item:'jungle_log',required:2};break;
    case 'implicit handoff':g.plan.steps[1].do='交给对方';g.plan.steps[1].judgment='交付 jungle_log 对方签收';break;
    case 'other goal':w.goalTable().list.push({...structuredClone(g),slot:2});break;
    case 'older change':w.taskReadouts.set(4,{...receipt,taskId:4,steps:[{...step,skill:'stow'}]});break;
    case 'attempt':g.evidenceScope='trial';break;
    case 'unknown timing':effect.after.at='bad';break;
    case 'stale':g.at-=1200000;effect.before.at=new Date(g.at+1).toISOString();effect.after.at=new Date(g.at+2).toISOString();break;
    case 'interrupted':step.decision.interruptedStock={item:'jungle_log',before:2,held:1,delta:-1};break;
    case 'after world change':case 'stock increased later': {
      const last=structuredClone(step);
      if(mode==='after world change') last.observedEffect.dimension='minecraft:other';
      else last.observedEffect.before.inventory!.jungle_log=0;
      w.taskReadouts.set(4,{...receipt,taskId:4,steps:[last]});
      break;
    }
    case 'different receipt total':step.decision.completed=1;break;
  }
  const failed=await goal({done:1});
  expect(failed.failed).toBe(true);
  expect(failed.text).toContain('先核取或补足');
  expect(failed.text).not.toContain('#3 合成');
  expect((await goal({})).text).not.toContain('#3 合成');
});

it('does not reinterpret terminal stock, a mixed check or a quantity handoff as an ingredient',async()=>{
  for(const plan of [[step1],[{...step1,verify:[step1.verify,{source:'inventory',item:'stick',count:'>=1'}]},step2]]){
    const {goal}=await fixture('1.21.1',plan);
    expect((await goal({done:1})).text).not.toContain('#3 合成');
  }
});

it('finds the input delta of a nested recipe without counting other crafting steps twice',async()=>{
  const {receipt,step,bag,goal}=await fixture();
  const after=structuredClone(step);
  after.observedEffect.before=structuredClone(step.observedEffect.after);
  after.observedEffect.after.inventory={jungle_log:1,jungle_planks:2,stick:4};
  after.decision.producedItem='stick';
  receipt.steps.push(after);
  const seen=await goal({});
  expect(seen.data.goalMaterials[0].recipeChange).toEqual({taskId:3,before:2,after:1,product:'jungle_planks',produced:4});
  expect(seen.text.match(/2→1/g)).toHaveLength(1);
  bag[0]!.count=0;
  expect((await goal({})).text).not.toContain('2→1');
});
