import {expect,it} from 'vitest';
import {methodHarness} from './method-harness.ts';

const spoken='我在小溪边钓鱼，刚钓上一竿';
const mockCast=(started=true)=>({id:123,steps:[{skill:'fish'}],stepIndex:0,flag:{aborted:!started,epoch:0}});

it('checks a catch before public chat, including a step dispatched after a wait',async()=>{
  const r=methodHarness('1.21.1');
  const task=mockCast();
  try{
    Reflect.get(r.world,'bridge').connectionState={ready:true};
    Reflect.set(r.exec,'task',task);
    const chat=r.world.tools().find(t=>t.name==='mc_chat')!;
    const refused=await chat.handler({text:spoken},{role:'test',log:r.host.log,callId:'cast'});
    expect(refused.data).toMatchObject({code:'FISHING_CATCH_UNVERIFIED',sent:false,terminal:true,retryable:false});
    expect(r.said).toEqual([]);
    // Recheck even if a script originally queued the message before casting.
    for (const line of [spoken,'/msg TestPeer '+spoken]) {
      let sent=false;
      expect(()=>Reflect.get(r.world,'dispatchServerChat').call(r.world,line,()=>{sent=true;})).toThrow('还在进行中');
      expect(sent).toBe(false);
    }
    expect(task.flag.aborted).toBe(false);
    const check=(line:string)=>Reflect.get(r.world,'groupArrivalRejection').call(r.world,line);
    for(const phrase of ['刚钓上来一条鱼！','这次我钓到了鱼','I just caught a fish!']) expect(check(phrase)?.data?.sent).toBe(false);
    for(const phrase of ['我在等鱼咬钩','刚抛了一竿','一条都没钓到','还没有钓上来呢','希望能钓上一条鱼','你刚钓到了鱼吗？','上次钓到的鱼还在箱子里','我记得昨天钓到了鱼','他说自己刚钓到了','If I catch a fish I will share it']) expect(check(phrase)).toBeUndefined();
    task.flag.epoch=2;
    expect(check(spoken)).toBeUndefined();
    task.flag.epoch=0;
    task.flag.aborted=true;
    expect(check(spoken)).toBeUndefined();
  }finally{Reflect.set(r.exec,'task',null);r.close();}
});

it('distinguishes a pending cast from a recent actual catch in this dimension and ignores stale outcomes',()=>{
  const r=methodHarness('1.21.1');
  try{
    const history=Reflect.get(r.world,'taskReadouts');
    const check=()=>Reflect.get(r.world,'groupArrivalRejection').call(r.world,spoken,200000);
    const row=(at:number,outcome:string,dimension='minecraft:overworld')=>({at,steps:[{skill:'fish',outcome,observedEffect:{dimension}}]});
    history.set(1,row(1,'fail'));expect(check()).toBeUndefined();
    history.set(2,row(190000,'fail','minecraft:other'));expect(check()).toBeUndefined();
    history.set(3,row(195000,'fail'));expect(check()?.data.code).toBe('FISHING_CATCH_UNVERIFIED');
    history.set(4,row(196000,'ok','minecraft:other'));expect(check()?.data.code).toBe('FISHING_CATCH_UNVERIFIED');
    history.set(5,row(197000,'ok'));expect(check()).toBeUndefined();
    Reflect.set(r.exec,'task',mockCast());
    expect(check()).toBeUndefined(); // Legitimate previous catch, now fishing again.
    expect(Reflect.get(r.world,'groupArrivalRejection').call(r.world,'这一竿已经钓上来了',200000)?.data.code).toBe('FISHING_CATCH_UNVERIFIED');
    history.clear();expect(check()?.data.code).toBe('FISHING_CATCH_UNVERIFIED');
  }finally{Reflect.set(r.exec,'task',null);r.close();}
});
