import type { Bot } from 'mineflayer';
import type { BlueprintDesk } from './skill-context.ts';
import type { MinecraftGoal } from './goal-board.ts';
import { walkCheckHint } from './goal-path.ts';
import type { PathProbe } from './path-proof.ts';
import type { PositionXYZ } from './blueprint.ts';
import type { PavedWalk } from './route-contract.ts';
import { SkillBlocked, checkAbort, sleep, type BlueprintSite, type SkillContext } from './skill-context.ts';
import { groundInputSequence } from './skills-control.ts';
import { normalizeDimension } from './escape.ts';
import { readWorldIdentity, worldDimensionOf } from './world-scope.ts';
import { loadedSurfaceReader } from './path-sight.ts';
import { surfaceUnchanged } from './path-proof.ts';

const key=(at:PositionXYZ)=>at.join(',');
const column=(x:number,z:number)=>x+','+z;
const reject=(reason:string):never=>{throw new SkillBlocked(reason,[],'local','route-obstructed');};

/** Derive the deck from the approved plan, never an A* shortcut on terrain.
 * Lower cells in the same column are foundations. No diagonals or gap jumps. */
export function deckRoute(site:BlueprintSite, from:PositionXYZ, to:PositionXYZ) {
  if (!site.anchor || !site.versionId || site.blueprint.site_mode!=='retrofit')
    return reject('需要当前世界已绑定的窄路改造蓝图');
  const deck=new Map<string,PositionXYZ>();
  const [ax,ay,az]=site.anchor;
  let material:string|undefined;
  let volume=0;
  for (const [y,layer] of site.blueprint.layers.entries()) {
    for (const [z,row] of layer.entries()) {
      for (const [x,state] of row.entries()) {
        if (++volume>160_000) return reject('验走范围过大，请分段');
        const name=state.replace(/^minecraft:/,'');
        if (name==='structure_void') continue;
        if (!['cobblestone','stone_bricks','spruce_planks'].includes(name) ||
          (material && name!==material)) return reject('只支持单一铺材的窄路蓝图，不穿越建筑');
        material=name;
        deck.set(column(ax+x,az+z),[ax+x,ay+y,az+z]);
      }
    }
  }
  if (!material || deck.size>256) return reject('需要已绑定的窄路，长路分段验走');
  const top=(p:PositionXYZ)=>deck.get(column(p[0],p[2]))?.[1]===p[1];
  if (!top(to)) return reject('to 应为已绑定蓝图中的路面方块坐标，脚站在它上方');
  if (!top(from)) return reject('请先站在已绑定窄路的起点铺材上，从脚下开始逐格验走');
  if (key(from)===key(to)) return reject('已经位于终点，一处落脚不能证明全程');
  const queue=[from];
  const prior=new Map<string,PositionXYZ|null>([[key(from),null]]);
  for (const p of queue) {
    if (key(p)===key(to)) {
      const path:PositionXYZ[]=[];
      for(let u:PositionXYZ|null|undefined=p;u;u=prior.get(key(u))) path.push(u);
      if(path.length>128) return reject('验走超过128格，请分段');
      return {path:path.reverse(),material};
    }
    for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]] as const) {
      const n=deck.get(column(p[0]+dx,p[2]+dz));
      if(!n || Math.abs(n[1]-p[1])>1 || prior.has(key(n))) continue;
      prior.set(key(n),p);
      queue.push(n);
    }
  }
  return reject('蓝图内两点之间没有正交连续、相邻高差≤1的铺面，未改道');
}

/** Land and brake within every deck cell. Check just the current and next
 * footing; a plan can describe remote terrain but cannot certify it. */
export async function walkPavement(bot:Bot, call:PavedWalk, ctx:SkillContext):Promise<string> {
  checkAbort(ctx);
  const desk=ctx.blueprints?.(), site=desk?.get(call.blueprint);
  const world=readWorldIdentity(bot);
  if(!desk||!site?.anchor||!world.key||
    (call.dimension && normalizeDimension(call.dimension)!==worldDimensionOf(bot)))
    return reject('当前世界没有这段已绑定窄路或维度不符');
  const start=bot.entity?.position?.floored();
  if(!start || !bot.entity.onGround) return reject('请在窄路上站稳后验走');
  const from:PositionXYZ=[start.x,start.y-1,start.z];
  if (call.at && key(from)!==key(call.at)) {
    const [x,y,z]=call.at;
    return reject('当前脚下 ['+from+'] 与约定起点 ['+call.at+'] 不同，未开走。先 goto exact:true 到脚位 ['+[x,y+1,z]+']');
  }
  const {path,material}=deckRoute(site,from,call.to);
  const read=loadedSurfaceReader(bot);
  const checkStep=(p:PositionXYZ,q:PositionXYZ)=>{
    if(!surfaceUnchanged(read,p,material,q[1]>p[1]) || !surfaceUnchanged(read,q,material,p[1]>q[1]))
      return reject('相邻铺面、净空或区块待核对 ['+key(p)+'] → ['+key(q)+']，未绕行或改动地形');
  };
  checkStep(from,path[1]!);
  const report={blueprint:site.key,from,to:call.to,material,cells:path.length};
  if(call.dryRun) return JSON.stringify({...report,dryRun:true,arrived:false,checked:'first-edge-only'});
  const anchor=key(site.anchor), started=Date.now();
  const bound=()=>{
    const active=desk.get(call.blueprint), identity=readWorldIdentity(bot);
    if(identity.key!==world.key || identity.revision!==world.revision ||
        active?.versionId!==site.versionId || !active?.anchor || key(active.anchor)!==anchor)
      reject('窄路版本、施工位置或世界发生变化，本次未验收');
  };
  return groundInputSequence(bot,ctx,async input=>{
    let i=0,off=false;
    const track=()=>{
      const p=bot.entity?.position;
      if(!p || ![path[Math.max(i-1,0)]!,path[i]!].some(q=>
        Math.floor(p.x)===q[0] && Math.floor(p.z)===q[2] &&
        p.y>=q[1]+.85 && p.y<=q[1]+3.35)) off=true;
    };
    bot.on('physicsTick',track);
    try {
      for(;i<path.length;i++) {
        const prev=path[Math.max(i-1,0)]!, next=path[i]!;
        const [x,y,z]=next, since=Date.now();
        for(;;) {
          input.check();
          bound();
          track();
          if(off) return reject('已偏离铺面，停止于第 '+(i+1)+' 格附近，不记为走通');
          if(Date.now()-started>=call.timeoutMs || Date.now()-since>3000)
            throw new SkillBlocked('验走未完成，第 '+(i+1)+' 格 ['+key(next)+'] 前超时',[],'local','route-timeout');
          checkStep(prev,next);
          const {position:p,velocity:v,onGround}=bot.entity;
          const dx=x+.5-p.x,dz=z+.5-p.z,d=Math.hypot(dx,dz),speed=Math.hypot(v.x,v.z);
          const level=Math.abs(p.y-y-1)<.04;
          if(onGround && level && d<.18 && speed<.05) {
            input.keys([]);
            break;
          }
          const climb=onGround && prev[1]<y && !level;
          const brake=d<.09+speed*(onGround?1.5:3.3);
          if(!brake) await bot.look(Math.atan2(-dx,-dz),0,true);
          input.keys(brake?[]:climb?['forward','jump']:['forward']);
          await sleep(50);
        }
      }
      input.check();
      bound();
      for(let j=1;j<path.length;j++) checkStep(path[j-1]!,path[j]!);
      desk.walkedTrail?.(path,material);
      return JSON.stringify({...report,landed:i,arrived:true,goalCompleted:false});
    } finally {
      bot.off('physicsTick',track);
      ctx.diag?.write({lane:'body',event:'paved-walk-ended',taskId:ctx.taskId,
        msg:JSON.stringify({...report,landed:i,elapsedMs:Date.now()-started})});
    }
  });
}

/** Offer an executable check only for an existing, explicitly referenced plan
 * that matches both endpoints and the requested material. No movement on read. */
export function walkingPlanHint(goal:MinecraftGoal, p:PathProbe,
  desk:Pick<BlueprintDesk,'get'|'keys'>, standing?:readonly number[]):string {
  const named = new Set([goal.blueprint,...desk.keys().filter(key=>goal.text.includes(key) ||
    goal.plan.steps.some(s=>s.do.includes(key)))]);
  for (const key of named) {
    if (!key) continue;
    const site=desk.get(key);
    if (!site?.anchor) continue;
    try {
      const { path,material }=deckRoute(site,p.at,p.to);
      if (material!==p.is.replace(/^minecraft:/,'') || path.length<p.minCells) continue;
      const at = [p.at[0],p.at[1]+1,p.at[2]];
      const here = standing && at.every((x,i)=>standing[i]===x);
      const steps=[...(!here ? [{skill:'goto',at,exact:true,walkOnly:true}]:[]),
                   {skill:'follow_route',blueprint:key,at:p.at,to:p.to}];
      return '验走 #'+goal.slot+' 要从起点脚位沿铺面连续走，普通赶路不算。mc_do '+JSON.stringify({steps});
    } catch { /* A changed or invalid site must not produce an action example. */ }
  }
  return walkCheckHint(p);
}
