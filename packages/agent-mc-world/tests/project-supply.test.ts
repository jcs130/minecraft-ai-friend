import {describe,it,expect} from 'vitest';
import {EventEmitter} from 'node:events';
import {installWorldIdentity} from '../core/world-scope.ts';
import {MinecraftWorld} from '../core/world.ts';
import {projectSupply} from '../core/project-supply.ts';

const remaining = [{method:{kind:'place'},item:'cobblestone',cells:6}] as any;
function fixture(){
  const goal={slot:2,blueprint:'east-tower',status:'blocked',text:'东楼剩余 2 格补填'};
  const list=[goal];
  const world:any=Object.create(MinecraftWorld.prototype);
  const bot:any=Object.assign(new EventEmitter(),{_client:new EventEmitter(),inventory:{},entity:{},game:{dimension:'overworld'}});
  installWorldIdentity(bot);
  bot._client.emit('login',{worldName:'custom:current',worldType:'minecraft:overworld'});
  world.bridge={invSynced:false,bot};
  world.goalLoadedRealm='current';
  world.realmKey=()=>world.goalLoadedRealm;
  world.goals=()=>({list});
  world.blueprints={realm:'current',dimension:'minecraft:overworld',
    get:()=>({name:'城堡东楼'}),keys:()=>['east-tower'],binding:()=>({protectExisting:true,startedAt:null})};
  world.billSurvey=()=>({remaining,counts:{total:20,matched:14,conflicts:0}});
  world.stockNow=()=>({carried:{cobblestone:6},stored:{}});
  return {world,goal,list};
}

describe('one live construction reading during inventory transitions',()=>{
  it('does not convert a pending inventory into a shortage, or a full bag into a completed site',()=>{
    const {world,goal}=fixture();
    const spoken=(text:string)=>world.groupArrivalRejection(text);
    expect(world.projectDecisionLine()).toMatch(/14\/20格，余6格.*cobblestone×6.*背包待同步/);
    expect(spoken('东楼缺料卡住了')).toMatchObject({failed:true,data:{sent:false,stock:'unknown'}});
    expect(spoken('东楼材料齐了')?.failed).toBe(true);
    world.bridge.invSynced=true;
    expect(world.projectDecisionLine()).toContain('清单材料已随身备够');
    expect(spoken('东楼缺料卡住了')).toMatchObject({failed:true,data:{stock:'ready',retryable:false}});
    expect(spoken('东楼材料齐了')).toBeUndefined();
    expect(spoken('东楼还差六格')).toBeUndefined();
    expect(spoken('东楼缺料吗？')).toBeUndefined();
    expect(spoken('西楼缺料卡住了')).toBeUndefined();
    world.stockNow=()=>({carried:{cobblestone:3},stored:{cobblestone:9}});
    expect(spoken('东楼材料齐了')?.data.stock).toBe('short');
    expect(spoken('东楼缺料卡住了')).toBeUndefined();
    expect(goal.status).toBe('blocked');
  });
  it('discards old claims after unloading and does not judge another map or ambiguous work',()=>{
    const {world,list,goal}=fixture();
    world.bridge.invSynced=true;
    world.billSurvey=()=>null;
    expect(world.groupArrivalRejection('东楼材料齐了')?.data.stock).toBe('unknown');
    expect(world.projectDecisionLine()).toBeUndefined();
    world.goalLoadedRealm='elsewhere';
    expect(world.scopedConstruction()).toBeUndefined();
    world.goalLoadedRealm='current';
    list.push({...goal,slot:4});
    expect(world.scopedConstruction()).toBeUndefined();
  });
  it('verifies live stock on a revised blocked site even with unrelated holds, without granting a restart',()=>{
    const {world,list,goal}=fixture();
    Object.assign(goal,{recheckHold:true,revision:2});
    for(const slot of [1,3,4]) list.push({slot,status:'blocked',blueprint:'',text:'unrelated'});
    const before=JSON.stringify(list);
    expect(world.projectDecisionLine()).toMatch(/14\/20格.*背包待同步.*原目标仍受阻/);
    world.bridge.invSynced=true;
    expect(world.projectDecisionLine()).not.toContain('试放');
    expect(world.groupArrivalRejection('东楼缺料卡住了')?.data.stock).toBe('ready');
    expect(JSON.stringify(list)).toEqual(before);
    goal.status='paused';
    expect(world.scopedConstruction()).toBeUndefined();
  });
  it('keeps water and unloaded requirements unknown',()=>{
    expect(projectSupply(null,{}).state).toBe('unknown');
    expect(projectSupply([{...remaining[0],item:'water_bucket'}],{}).state).toBe('unknown');
    expect(projectSupply([],{}).state).toBe('ready');
  });
});
