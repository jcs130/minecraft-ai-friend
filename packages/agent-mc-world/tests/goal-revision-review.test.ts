import {it, expect} from 'vitest';
import {methodHarness} from './method-harness.ts';
import {goalContinuity, type GoalRevisionReview} from '../core/goal-attention.ts';
import type {MinecraftGoal} from '../core/goal-board.ts';

interface ReviewCase {
  w:{requestFacts():{parts?:readonly {key:string;text:string}[];goalContinuity?:{focus:string}} | null;goalTable():{list:MinecraftGoal[]};goalWorld():string;clearTaskProjection():void;goalRevisionReview?:GoalRevisionReview};
  list:MinecraftGoal[];before:string;start:number;note?:GoalRevisionReview;
  result:{text:string;failed?:boolean;data?:Record<string,unknown>;feedback?:{terminalNoRetry?:boolean}};
  edit:Record<string,unknown>;call:(a:Record<string,unknown>)=>Promise<{text:string}>;
}
async function reviewFixture(example: 'owner'|'copy'|'text'|'accepted', run:(x:ReviewCase)=>Promise<void>){
  const h=methodHarness('1.21.1');
  try{
    const goalTool=h.world.tools().find(t=>t.name==='mc_goal')!;
    const call=(args:Record<string,unknown>)=>goalTool.handler(args,{role:'test',log:h.host.log,round:1});
    const plan=[{do:'read local scene',judgment:'checked in person'}];
    const w=h.world as unknown as ReviewCase['w'] & {
      goalTable():{list:MinecraftGoal[]};goalWorld():string;goalRevisionReview?:GoalRevisionReview;
      clearTaskProjection():void;
      extensionGoalAdmission:(g:Pick<MinecraftGoal,'text'>,others:readonly MinecraftGoal[],slot?:number,review?:(row:MinecraftGoal)=>void)=>string|null;
    };
    w.goalWorld=()=>'minecraft:overworld';
    for (const text of ['original assignment','unrelated work','personal errand']) await call({add:{text,plan}});
    const list=w.goalTable().list;
    expect(list).toHaveLength(3);
    w.extensionGoalAdmission=(g,others,slot,review)=>{
      if(slot===1)return 'check current conditions first'; // held copy on the scene, same original slot
      if(slot!==3||g.text!=='change the plan')return null;
      const owner=others.find(row=>row.slot===1)!;
      if(example==='owner'||example==='accepted')review?.(owner);
      if(example==='copy')review?.({...owner});
      return example==='accepted'?null:'核对原槽 #1 v1';
    };
    const edit={revise:{slot:3,expectedRevision:1,text:'change the plan',plan,reason:'new evidence'}};
    const start=Date.now();
    const before=JSON.stringify(list);
    const result=await call(edit);
    const parsed=(raw:unknown)=>typeof raw==='string'?{text:raw}:raw as ReviewCase['result'];
    await run({list,call:async args=>parsed(await call(args)),w,result:parsed(result),before,start,note:w.goalRevisionReview,edit});
  }finally{h.close();}
}
it('returns just the exact review reference without a conflicting step and never moves progress',async()=>{
  await reviewFixture('owner',async({list,call,w,result,before,note,edit})=>{
    expect(result).toMatchObject({failed:true,data:{requestedSlot:3,reviewGoal:{slot:1,revision:1},
      changed:false,goalCompleted:false},feedback:{code:'goal.pack.revise',terminalNoRetry:true}});
    expect(result.data).not.toHaveProperty('goalCursor');
    expect(result.text).not.toContain('当前待办');
    expect(result.text).toContain('#1 v1');
    expect(JSON.stringify(list)).toBe(before);
    expect((await call(edit)).text).not.toContain('当前待办 #3');
    expect(w.goalTable().list).toEqual(JSON.parse(before));
    expect(note?.involves(2)).toBe(false);
    expect((await call({})).text).toContain('#3 上次改写未生效');
    await call({pause:{slot:2,reason:'unrelated hold'}});
    expect(w.goalRevisionReview).toBeDefined();
    await call({pause:{slot:1,reason:'await confirmation'}});
    expect(w.goalRevisionReview).toBeUndefined();
  });
});
it('keeps the original reference when the current scene displays a derived hold',async()=>{
  await reviewFixture('owner',async({w,list,before})=>{
    const facts=w.requestFacts();
    expect(facts?.goalContinuity?.focus).toContain('原槽 #1 v1');
    expect(facts?.parts?.find(p=>p.key==='goals')?.text).toContain('#3 上次改写未生效');
    expect(JSON.stringify(list)).toBe(before);
  });
});
it('expires the cue on either revision, another board, world change, ten minutes, or disconnect',async()=>{
  await reviewFixture('owner',async({w,list,note,start})=>{
    if(!note)throw new Error('missing review reference');
    const now=Date.now(),world=w.goalWorld();
    const hint=note.read(list,world,now);
    expect(hint).toMatch(/#3.*#1 v1/);
    expect(goalContinuity(list,list[2],world,undefined,undefined,hint)?.focus).toContain(hint);
    expect(note.read(list,world,start-1)).toBeUndefined();
    expect(note.read(list,world,now+600000)).toBeUndefined();
    expect(note.read(list,'minecraft:another',now)).toBeUndefined();
    expect(note.read(structuredClone(list),world,now)).toBeUndefined();
    for (const i of [0,2]){
      list[i].revision=2;
      expect(note.read(list,world,now)).toBeUndefined();
      list[i].revision=1;
    }
    w.clearTaskProjection();
    expect(w.goalRevisionReview).toBeUndefined();
  });
});
it.each(['copy','text'] as const)('does not derive a review target from %s',async example=>{
  await reviewFixture(example,async({result,note})=>{
    expect(result).toMatchObject({failed:true,feedback:{code:'goal.pack.revise'}});
    expect(result.data).not.toHaveProperty('goalCursor');
    expect(result.data).not.toHaveProperty('reviewGoal');
    expect(result.feedback?.terminalNoRetry).not.toBe(true);
    expect(note).toBeUndefined();
  });
});
it('only actual rejections create a reminder',async()=>{
  await reviewFixture('accepted',async({result,note,list})=>{
    expect(result?.failed).not.toBe(true);
    expect(list[2].text).toBe('change the plan');
    expect(note).toBeUndefined();
  });
});
