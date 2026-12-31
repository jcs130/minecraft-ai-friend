/** Track ordinary terrain actually walked on. This is a local route aid, never objective credit. */
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { observedBlock } from './perception-sight.ts';
import { bodyInWater } from './terrain.ts';

type Cell = [number,number,number];
type Point = { x:number; y:number; z:number };
type Step = { at: Cell; time:number };
type Sight = { here:Cell; time:number; at?:Cell };
export type ElevationAim = { minimumY:number };
const validGround = /^(?:grass_block|dirt|coarse_dirt|podzol|stone|granite|diorite|andesite|tuff|deepslate|red_sand|sand|gravel|terracotta|snow_block|calcite|packed_ice|mycelium|moss_block)$/;
const clear = /^(?:air|cave_air|short_grass|tall_grass|fern|large_fern)$/;
const dist=(a:Cell,b:Cell)=>Math.hypot(a[0]-b[0],a[2]-b[2]);

function origin(bot:Bot):Cell|undefined {
  const p=bot.entity?.position;
  if(!p||!bot.entity.onGround||(bot as Bot & {vehicle?:unknown}).vehicle||bot.entity.vehicle||!Number.isFinite(p.x+p.y+p.z)||
    !Number.isInteger(p.y)||typeof bot.blockAt!=='function'||bodyInWater(bot))return;
  return [Math.floor(p.x),p.y,Math.floor(p.z)];
}
function terrain(bot:Bot,base:Vec3){
  const b=bot.blockAt(base,false);
  return !!b&&b.boundingBox==='block'&&!b.isWaterlogged&&validGround.test(b.name);
}
function visibleDry(bot:Bot,at:Cell) {
  const foot=new Vec3(...at),base=foot.offset(0,-1,0);
  if(!terrain(bot,base))return false;
  for(const p of [foot,foot.offset(0,1,0)]){
    const b=bot.blockAt(p,false);
    if(!b||b.boundingBox!=='empty'||b.isWaterlogged||!clear.test(b.name))return false;
  }
  return observedBlock(bot,base);
}
// Sparse, bounded samples. Test only exposed surfaces and stop after six sight checks.
// No chunk loading, map probing, or model call. This is not a traversability assertion.
export function visibleRise(bot:Bot, preference?:Point):Cell|undefined {
  const p=origin(bot);if(!p)return;
  const [x,y,z]=p;
  const angles=Array.from({length:8},(_,i)=>i*Math.PI/4);
  const bearing=preference?Math.atan2(preference.z-z,preference.x-x):undefined;
  if(bearing!==undefined)angles.sort((a,b)=>Math.cos(b-bearing)-Math.cos(a-bearing));
  let tested=0;
  for(const [range,gain] of [[12,6],[9,4],[6,3],[5,2],[3,1]] as const){
    for(const a of angles){
      const base=new Vec3(x+Math.round(range*Math.cos(a)),y+gain-1,z+Math.round(range*Math.sin(a)));
      if(!terrain(bot,base)||!clear.test(bot.blockAt(base.offset(0,1,0),false)?.name??''))continue;
      const at:Cell=[base.x,base.y+1,base.z];
      if(visibleDry(bot,at))return at;
      if(++tested>=6)return;
    }
  }
}
export function ascentAlternative(bot:Bot,target:Point):string|undefined {
  if(!(target.y>=bot.entity?.position?.y+3))return;
  const at=visibleRise(bot,target);
  if(at)return '可见较高落脚候选 ['+at+']，未验通路；勿把期望高度当落脚点。';
}
export class GroundRelief {
  private scope='';
  private trail:Step[]=[];
  private sight?:Sight;
  private last?:Cell;
  private sampled=0;
  // One sparse survey per settled position; never run the sweep on fact reads.
  sample(bot:Bot,scope:string,now:number,aim?:ElevationAim){
    const p=bot.entity?.position;
    if(!scope||!p||!Number.isFinite(p.x+p.y+p.z))return;
    if(this.scope!==scope||now<this.sampled||this.last&&
      Math.hypot(this.last[0]-p.x,this.last[1]-p.y,this.last[2]-p.z)>96){
      this.scope=scope;this.trail=[];this.sight=undefined;this.sampled=0;
    }
    this.last=[p.x,p.y,p.z];
    if(now-this.sampled<700&&this.sampled)return;
    this.sampled=now;
    const here=origin(bot);
    if(!here){this.sight=undefined;return}
    const prev=this.trail.at(-1);
    if((!prev||dist(prev.at,here)>=5||Math.abs(prev.at[1]-here[1])>=2)&&
      terrain(bot,new Vec3(...here).offset(0,-1,0))){
      this.trail.push({at:here,time:now});
      if(this.trail.length>512)this.trail.shift();
    }
    if(!aim||here[1]>=aim.minimumY){this.sight=undefined;return}
    const s=this.sight;
    if(!s||now-s.time>=5000||s.here[1]!==here[1]||dist(s.here,here)>=3)
      this.sight={time:now,here,at:visibleRise(bot)};
  }

  read(bot:Bot,scope:string,now:number,aim:ElevationAim){
    if(!scope||scope!==this.scope||!Number.isSafeInteger(aim.minimumY)||now<this.sampled||now-this.sampled>8000)return;
    const here=origin(bot);
    if(!here||here[1]>=aim.minimumY||!this.last||dist(here,this.last)>5)return;
    const current=here[1];
    let high:Step|undefined,first:Step|undefined;
    for(const step of this.trail){
      if(step.time<now-1800000||step.time>now)continue;
      if(!high||step.at[1]>=high.at[1])high=step;
      if(step.time>=now-90000&&!first)first=step;
    }
    const s=this.sight;
    const at=s?.at&&now>=s.time&&now-s.time<=5500&&s.at[1]>current&&
      dist(s.here,here)<=2&&s.here[1]===current&&visibleDry(bot,s.at)?[...s.at] as Cell:undefined;
    const dropped=high&&high.at[1]>=current+5?high.at:undefined;
    const flat=first&&now-first.time>=30000&&dist(first.at,here)>=40&&current<=first.at[1]+1;
    const gap=aim.minimumY-current;
    const near=gap<=12&&terrain(bot,new Vec3(...here).offset(0,-1,0));
    if(!dropped&&!flat&&!at&&!near)return;
    return {minimumY:aim.minimumY,...(at?{at}:{}),text:[
      '地势 Y'+current+'，目标下限 '+aim.minimumY+'。',
      near?'还差 '+gap+' 格。先看周边高点，沿坡短走；长段水平探路可能下山。':'',
      dropped?'近期到过 ['+dropped+']，已下降 '+(dropped[1]-current)+' 格。':'',
      flat?'近段横走未升高。':'',
      at?'可见高处落点 ['+at+']，通路待验。':'转向找坡面，不盲走平地或指定空中高度。',
    ].join('')};
  }
}
