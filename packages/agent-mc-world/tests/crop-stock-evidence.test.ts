import {expect,it} from 'vitest';
import {createTurnPoll} from '../src/client/turn-poll.ts';
import {methodHarness} from './method-harness.ts';
import {installWorldIdentity} from '../core/world-scope.ts';
import {noteTilled} from '../core/placed-ledger.ts';
import {spatialSites} from '../core/spatial-site.ts';
import {computeSpatialDelta,summarizeSpatialObservation} from '../core/spatial-observation.ts';
import {cropAgeAt} from '../core/terrain.ts';
import {assertExactCollectTarget} from '../core/skills-gather.ts';

const soil={x:2,y:63,z:0};
function rows(age:unknown,name='wheat',hidden=false){
  return spatialSites(([x,y,z])=>{
    const top=x===2&&y===64&&z===0;
    if(hidden&&top)return {unknown:'notVisible'};
    const block=top?name:y===63?'farmland':'air';
    return {material:{name:block,liquid:false,properties:top?{age:age as string}:null,collision:[]}};
  },[[2,64,0],[2,63,0]]);
}
function brief(age:unknown,name='wheat',hidden=false){
  return summarizeSpatialObservation({kind:'sites',sites:rows(age,name,hidden)});
}
it.each(['wheat','carrots','potatoes','beetroots'])('retains %s age and separates the harvest and planting coordinates',name=>{
  const max=name==='beetroots'?3:7;
  const pending=brief('0',name),ready=brief(max,name);
  for(const row of pending.sites as any[])expect(row.crop).toEqual({at:[2,64,0],block:name,age:0,max,mature:false});
  for(const row of ready.sites as any[])expect(row.crop).toMatchObject({age:max,max,mature:true});
  expect(computeSpatialDelta(pending,ready)).not.toBeNull();
});
it.each([null,undefined,'',false,'0.0',-1,8,Infinity,'7tail'])('never turns invalid age %j into a growth reading',age=>{
  for(const row of brief(age).sites as any[])expect(row).not.toHaveProperty('crop');
  expect(cropAgeAt({blockAt:()=>({name:'wheat',getProperties:()=>({age})})},soil)).toBeNull();
});
it('does not infer a hidden plant from farmland, a non-crop age, or adjacent cells',()=>{
  for(const s of [brief(7,'wheat',true),brief(3,'oak_sapling'),brief(7,'beetroots')]){
    for(const row of s.sites as any[])expect(row).not.toHaveProperty('crop');
  }
});
it.each(['1.21.1','1.21.11'])('preserves %s growth when polling, refreshes stock and avoids premature harvest',async version=>{
  const h=methodHarness(version);
  const bot=h.bot as any;
  const detach=installWorldIdentity(bot);
  try{
    bot._client.emit('login',{worldState:{name:'test:first'}});
    const w=h.world as any;
    const observe=w.tools().find((t:any)=>t.name==='mc_observe');
    h.set(2,63,0,'farmland');
    const wheat=bot.registry.blocksByName.wheat;
    h.set(2,64,0,wheat.minStateId);
    let amount=1;
    bot.inventory.items=()=>[{name:'wheat',count:amount},{name:'wheat_seeds',count:32}];
    const read=async(extra={})=>observe.handler({mode:'sites',sites:[[2,64,0]],...extra},{role:'main',log:h.host.log});
    const first=await read();
    expect(first.data.summary.sites[0].crop).toMatchObject({age:0,max:7,mature:false});
    expect(first.data.readout).toEqual(first.meta.observation);
    expect(JSON.parse(first.text).cropCheck).toMatch(/0\/7.*先.*随身小麦1.*差2/);
    amount=4;
    const second=await read();
    expect(JSON.parse(second.text).cropCheck).toContain('随身小麦4');
    expect(second.text).not.toContain('还差2');
    expect(second.text).toContain('craft');
    w.reservedGoalMaterials=()=>[{item:'wheat',required:2}];
    const third=await read();
    expect(JSON.parse(third.text).cropCheck).toMatch(/随身小麦4.*预留2.*差1/);
    w.bridge.invSynced=false;
    const full=await read({detail:'full'});
    expect(full.data.sites[0].target.block).toBe('wheat');
    expect(JSON.parse(full.text).cropCheck).not.toContain('随身小麦');
    w.bridge.invSynced=true;
    h.set(2,64,0,wheat.maxStateId);
    const final=await read();
    expect(JSON.parse(final.text).cropCheck).toMatch(/7\/7.*可收/);
    expect(final.text).not.toContain('还差2');
    h.set(2,64,0,'air');
    expect(JSON.parse((await read()).text)).not.toHaveProperty('cropCheck');
  }finally{detach();h.close()}
});
it('never attributes a retill to trampling and never carries it over to a different world with the same type',()=>{
  const h=methodHarness('1.21.11');
  const bot=h.bot as any,detach=installWorldIdentity(bot);
  try{
    bot._client.emit('login',{worldState:{name:'test:first'}});
    expect(noteTilled(bot,soil)).toBe('');
    const second=noteTilled(bot,soil);
    expect(second).toContain('之前翻过');
    expect(second).not.toContain('是被踩');
    bot._client.emit('respawn',{worldState:{name:'test:second'}});
    expect(noteTilled(bot,soil)).toBe('');
  }finally{detach();h.close()}
});
it.each(['dirt','grass_block','farmland'])('identifies %s as soil only and does not dig the crop on behalf of an incorrect explicit request',block=>{
  const h=methodHarness('1.21.11');
  try{
    h.set(2,63,0,block);
    h.set(2,64,0,'air');
    Object.assign(h.bot,{canSeeBlock:()=>true});
    const act=()=>assertExactCollectTarget(h.bot as never,soil,'wheat');
    expect(act).toThrow(/核对上一格 \[2,64,0\]/);
    expect(act).toThrow(/没有改采别处/);
  }finally{h.close()}
});

it.each(['1.21.1','1.21.11'])('explains blind full site scans without altering the observation in %s',async version=>{
  const h=methodHarness(version);
  const detach=installWorldIdentity(h.bot as never);
  try {
    (h.bot as any)._client.emit('login',{worldState:{name:'test:first'}});
    const observe=(h.world as any).tools().find((t:any)=>t.name==='mc_observe');
    const read=(sites:number[][])=>observe.handler({mode:'sites',sites,detail:'full'},{role:'main',log:h.host.log});
    h.set(1,65,0,'stone');
    h.set(2,65,0,'stone');
    for (let i=0;i<2;i++) {
      const out=await read([[4,65,0]]);
      expect(out.data.sites[0].target).toBeNull();
      expect(out.data).not.toHaveProperty('siteCheck');
      expect(JSON.parse(out.text).siteCheck).toMatch(/未看清.*空气.*侧移/);
      expect(out.meta.observation).toEqual(out.data.readout);
      const {repeatReadKey}=createTurnPoll(key=>key);
      expect(repeatReadKey('run','mc_observe',{mode:'sites',sites:[[4,65,0]],detail:'full'},out,
        {world:out.data.world.key,scope:'connection'})).toBeTruthy();
    }
    const visible=await read([[1,65,0]]);
    expect(visible.data.sites[0].target.block).toBe('stone');
    expect(JSON.parse(visible.text)).not.toHaveProperty('siteCheck');
  } finally {detach();h.close()}
});
