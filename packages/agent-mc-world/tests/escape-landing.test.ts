import { it, expect } from 'vitest';
import { Vec3 } from 'vec3';
import { installWorldIdentity } from '../core/world-scope.ts';
import { placementExitRisk, wouldSelfEncloseOnPlace } from '../core/travel.ts';
import { recentLanding, recentWallHint, recordEscapeLanding, repeatAtSameCell } from '../core/escape-landing.ts';
import { methodHarness } from './method-harness.ts';

function room() {
  const r=methodHarness('1.21.11');
  const bot=r.bot as any;
  installWorldIdentity(bot);
  bot._client.emit('login',{worldName:'minecraft:one'});
  bot.entity.position.set(.5,64,.5);
  bot.health=20;
  const cells=new Map<string,string>();
  const put=(x:number,y:number,z:number,name='cobblestone')=>cells.set([x,y,z].join(),name);
  for(const [x,z] of [[1,0],[-1,0],[0,1],[1,-1],[-1,-1],[0,-2]]) {
    put(x,64,z); put(x,65,z);
  }
  const block=(p:Vec3)=>{
    const name=cells.get([p.x,p.y,p.z].join()) ?? (p.y===63?'stone':'air');
    return { name, type:name==='air'?0:1, position:p, boundingBox:name==='air'?'empty':'block',
      shapes:name==='air'?[]:[[0,0,0,1,1,1]], transparent:name==='air' };
  };
  bot.blockAt=block;
  return {bot,put,works:(r.world as any).works,close:r.close};
}

it('does not make the pocket smaller or close the ceiling, permits unrelated changes',()=>{
  const {bot,close}=room();
  try {
    expect(wouldSelfEncloseOnPlace(bot,{x:0,y:65,z:-1})).toBe(true);
    expect(wouldSelfEncloseOnPlace(bot,{x:0,y:66,z:0})).toBe(true);
    expect(wouldSelfEncloseOnPlace(bot,{x:2,y:64,z:0})).toBe(false);
  } finally {close();}
});

it('protects the last exit even with the builder standing outside; excludes unreliable movement',()=>{
  const {bot,put,close}=room();
  try {
    put(0,64,-2,'air'); put(0,65,-2,'air');
    const result={sent:true,status:'arrived',movement:{distance:27,changedWorld:false,forced:false}};
    recordEscapeLanding(bot,'/escape',result);
    expect(recentLanding(bot)).toBeNull();
    result.movement.forced=true;
    recordEscapeLanding(bot,'/escape',result);
    bot.entity.position.set(0.5,64,-3.5);
    expect(placementExitRisk(bot,{x:0,y:65,z:-2})).toContain('落点');
    expect(placementExitRisk(bot,{x:1,y:64,z:-4})).toBeNull();
    expect(recentLanding(bot,Date.now()+31*60_000)).toBeNull();
  } finally {close();}
});

it('never binds a correction as a new safe landing or extends a failed send cooldown on reads',()=>{
  const {bot,close}=room();
  try {
    const still={sent:true,status:'unconfirmed',movement:{distance:0,changedWorld:false,forced:true}};
    recordEscapeLanding(bot,'/escape',still,0);
    recordEscapeLanding(bot,'/escape',still,100);
    expect(recentLanding(bot)).toBeNull();
    expect(repeatAtSameCell(bot,'/escape',1000)).toBe(true);
    expect(repeatAtSameCell(bot,'/other',1000)).toBe(false);
    expect(repeatAtSameCell(bot,'/escape',92_000)).toBe(false);
    bot._client.emit('respawn',{worldName:'minecraft:two'});
    expect(repeatAtSameCell(bot,'/escape',1000)).toBe(false);
  } finally {close();}
});

it('limits the suggested opening to recently observed matching, non-project, same-world owned blocks',()=>{
  const {bot,put,works,close}=room();
  try {
    const now=Date.now();
    const note=(x:number, y:number, z:number, block:string, opts:{at?:number;kind?:string;site?:string;world?:string}={})=>works.note(bot.game.dimension,x,y,z,
      {kind:'built',site:null,block,world:'minecraft:one',...opts},opts.at ?? now);
    put(0,65,-1,'grass_block'); note(0,65,-1,'dirt');
    for(const y of [64,65]){
      note(1,y,0,'cobblestone',{world:'minecraft:two'});
      note(-1,y,0,'cobblestone',{at:now-40*60_000});
      note(0,y,1,'cobblestone',{kind:'blueprint',site:'home'});
    }
    const hint=recentWallHint(bot,works,now);
    expect(hint).toContain('(0, 65, -1)');
    expect(hint).not.toMatch(/东面|南面|西面/);
    expect(recentWallHint(bot,works,now+800)).toBe('');
    put(0,65,-1,'stone');
    expect(recentWallHint(bot,works,now+62_000)).toBe('');
  } finally {close();}
});
