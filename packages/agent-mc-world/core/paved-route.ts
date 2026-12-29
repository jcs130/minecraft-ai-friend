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
import { nativeWorldEpoch, readWorldIdentity, worldDimensionOf } from './world-scope.ts';
import { loadedSurfaceReader } from './path-sight.ts';
import { pathClearance, surfaceUnchanged } from './path-proof.ts';
import { observedBlock } from './perception-sight.ts';
import { deckRoute, matchingPavement, plannedFloor } from './paved-space.ts';
export { deckRoute } from './paved-space.ts';

const key=(at:PositionXYZ)=>at.join(',');

const reject=(reason:string):never=>{throw new SkillBlocked(reason,[],'local','route-obstructed');};

// Negative evidence can protect stock, never award progress. Bound to one
// connection, native world and exact revision. Evict aggressively. A remote
// chunk can invalidate a witness, never create or refresh one.
type Shortfall = {at:PositionXYZ; plan:string; time:number};
const holes=new WeakMap<Bot,Map<string,Shortfall>>();
function planScope(bot:Bot, site:BlueprintSite) {
  const epoch=nativeWorldEpoch(bot);
  return epoch && site.anchor && site.versionId && site.startedAt!=null
    ? JSON.stringify([epoch,site.key,site.versionId,site.anchor,site.startedAt]) : undefined;
}
// Keep the last directly observed mismatch separate from reservation
// accounting. Resolving a shortage releases supplies, not the observation.
type SeenDefect=Shortfall & {offset:number; state:string};
const defects=new WeakMap<Bot,Map<string,SeenDefect>>();
function rememberDefect(bot:Bot, site:BlueprintSite, at:PositionXYZ, offset:number, state:string) {
  const plan=planScope(bot,site);
  if (!plan) return;
  const rows=defects.get(bot)??new Map<string,SeenDefect>();
  const id=key(at)+'+'+offset;
  rows.delete(id);
  rows.set(id,{plan,at:[...at],offset,state,time:Date.now()});
  while(rows.size>16) rows.delete(rows.keys().next().value!);
  defects.set(bot,rows);
}

/** Describes only earlier observations. No inference about the cause,
 * author, current state or completion. Rebinding and world changes isolate them. */
export function trailHistory(bot:Bot, desk:Pick<BlueprintDesk,'get'|'keys'>, p:PathProbe):string {
  const rows=defects.get(bot);
  if (!rows?.size || worldDimensionOf(bot)!==p.dimension) return '';
  const site=matchingPavement(desk,p);
  if (!site) return '';
  const plan=planScope(bot,site), now=Date.now();
  const changes=[...rows.values()].filter(v=>v.plan===plan && now>=v.time && now-v.time<15*60_000)
    .slice(-3).map(({at:[x,y,z],offset,state})=>'['+[x,y+offset,z]+'] '+state);
  return changes.length?' 此前曾见 '+changes.join('、')+'。保留前后区别。':'';
}

function rememberOpening(bot:Bot, site:BlueprintSite, at:PositionXYZ) {
  const plan=planScope(bot,site);
  if (!plan) return;
  const seen=holes.get(bot)??new Map<string,Shortfall>();
  seen.delete(key(at));
  seen.set(key(at),{plan,at:[...at],time:Date.now()});
  while(seen.size>32) seen.delete(seen.keys().next().value!);
  holes.set(bot,seen);
}

function seenOpenings(bot:Bot,site:BlueprintSite):PositionXYZ[] {
  const seen=holes.get(bot);
  if (!seen?.size) return [];
  const plan=planScope(bot,site), now=Date.now(), read=loadedSurfaceReader(bot);
  const result:PositionXYZ[]=[];
  for (const [k,v] of seen) {
    if(now<v.time || now-v.time>=30*60_000) { seen.delete(k); continue; }
    if(v.plan!==plan) continue;
    const cell=read(...v.at);
    if (cell && !isAir(cell.state)) { seen.delete(k); continue; }
    result.push([...v.at]);
  }
  return result;
}
const isAir=(state:string)=>/^(?:minecraft:)?(?:air|cave_air|void_air)$/u.test(state);
export const hasRecentPavingGap=(bot:Bot)=>!!holes.get(bot)?.size;
export function measuredPavingGaps(bot:Bot, desk:()=>Pick<BlueprintDesk,'get'|'keys'>, p:PathProbe):PositionXYZ[] {
  if (!holes.get(bot)?.size || p.dimension!==worldDimensionOf(bot)) return [];
  const site=matchingPavement(desk(),p);
  return site ? seenOpenings(bot,site) : [];
}

// Only describe a mismatch that is in sight. When visibility is poor
// the plan still tells us which surface to check, never what is there.
function explainStep(bot:Bot, read:ReturnType<typeof loadedSurfaceReader>, p:PositionXYZ, material:string, jump:boolean, site:BlueprintSite) {
  const [x,y,z]=p;
  for (let h=0;h<=(jump?3:2);h++) {
    const cell=read(x,y+h,z);
    if (!cell) continue;
    if (h ? (!cell.solid && pathClearance(cell.state)) :
        (cell.solid && cell.cube && cell.state.replace(/^minecraft:/,'')===material)) continue;
    if (!observedBlock(bot,{x,y:y+h,z})) continue;
    if (Math.hypot(bot.entity.position.x-x-.5,bot.entity.position.y-y-1,bot.entity.position.z-z-.5)<=6) {
      rememberDefect(bot,site,p,h,cell.state);
      if (h===0 && isAir(cell.state)) rememberOpening(bot,site,p);
    }
    return h ? '路面 ['+p+'] 上方'+(h===3?'起跳':'通行')+'净空 ['+[x,y+h,z]+'] 有 '+cell.state+'，先核实归属。'
      : '路面 ['+p+'] 现为 '+cell.state+'，应为 '+material+'；下层 ['+[x,y-1,z]+'] 是支撑位，补下层不算补路。';
  }
}

/** A scoped match is useful even with a mixed repair goal. Never count
 * an advice read as seeing, surveying or walking any of the deck. */
export function boundTrailHint(bot:Bot, desk:Pick<BlueprintDesk,'get'|'keys'>, p:PathProbe, issueOnly=false, blocked=false) {
  const site=matchingPavement(desk,p);
  if (!site) return;
  const {path,material}=deckRoute(site,p.at,p.to);
  const b=bot.entity.position, read=loadedSurfaceReader(bot);
  const distance=([x,y,z]:PositionXYZ)=>Math.hypot(b.x-x-.5,b.y-y-1,b.z-z-.5);
  const near=path.map((at,i)=>({at,i,d:distance(at)})).filter(e=>e.d<=6).sort((a,b)=>a.d-b.d);
  const label='沿用「'+site.key+'」';
  for(const {at,i} of near.slice(0,8)){
    const jump=[path[i-1],path[i+1]].some(n=>n && n[1]>at[1]);
    if (surfaceUnchanged(read,at,material,jump)) continue;
    const issue=explainStep(bot,read,at,material,jump,site);
    if (issue) return label+'第'+(i+1)+'格'+issue;
  }
  if (issueOnly) return;
  const gaps=seenOpenings(bot,site);
  if(gaps.length) return label+'，上次见路面 ['+gaps[0]+'] 等'+gaps.length+'格缺料，随身留 '+material+' ×'+gaps.length+'，到场复核。';
  if(blocked) return;
  return label+'。goto exact:true 至脚位 ['+[p.at[0],p.at[1]+1,p.at[2]]+']；follow_route 用 blueprint 键和原路面 at、to。';
}

// A repair claim concerning a surface must name the surface itself,
// never a point in its clearance or a block below it. No world mutation.
export function reviewPavementPatch(bot:Bot, desk:Pick<BlueprintDesk,'get'|'keys'>, p:PathProbe,
  coords:string[], writing:boolean):string|undefined {
  const site=matchingPavement(desk,p);
  if (!site) return;
  const {path,material}=deckRoute(site,p.at,p.to);
  const exact=path.filter(at=>coords.includes(key(at)));
  const intended=path.filter(([x,y,z])=>coords.includes([x,y-1,z].join())||coords.includes([x,y+1,z].join()));
  const warn=(message:string)=>writing ? '未写入：'+message+' 请只记实放格和仍缺的部分。' : '旧补路记录待复核：'+message;
  if (!exact.length && intended.length===1) return warn('对应路面是 ['+intended[0]+']，脚位或下层支撑都不能当成已补路面。');
  if (exact.length!==1 || intended.length) return;
  const at=exact[0]!, i=path.indexOf(at);
  const jump=[path[i-1],path[i+1]].some(n=>n && n[1]>at[1]);
  const problem=explainStep(bot,loadedSurfaceReader(bot),at,material,jump,site);
  if (problem) return warn(problem);
}

function shouldBrake(distance:number, speed:number, grounded:boolean) {
  return distance < .09+speed*(grounded?1.5:3.3);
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
    const floor=plannedFloor(site,x,z);
    if (floor && y===floor[1]+1) {
      return reject('follow_route.at 要填路面 ['+floor+']，脚位 ['+call.at+'] 只用于 goto exact:true。未开走。');
    }
    return reject('当前脚下 ['+from+'] 与约定起点 ['+call.at+'] 不同，未开走。先 goto exact:true 到脚位 ['+[x,y+1,z]+']');
  }
  const {path,material}=deckRoute(site,from,call.to);
  const read=loadedSurfaceReader(bot);
  const checkStep=(p:PositionXYZ,q:PositionXYZ)=>{
    for (const [cell,next] of [[p,q],[q,p]] as const) {
      const jump=next[1]>cell[1];
      if (surfaceUnchanged(read,cell,material,jump)) continue;
      const reason=explainStep(bot,read,cell,material,jump,site) ??
        '相邻铺面、净空或区块待核对，计划路面 ['+cell+'] 应为 '+material+'。';
      return reject(reason+'未验走通过，未绕行或改动地形。');
    }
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
    // During a lag spike Mineflayer advances several physics ticks before
    // sleep(50) resumes. A held forward input can carry the body across
    // the next *lower* edge. Only release on tick; the ordinary controller
    // retains turn, jump, checks, and all decisions about landing.
    const tick=()=>{
      track();
      if (off) { input.brake(); return; }
      const next=path[i], prev=path[i-1];
      if (!next || !prev || prev[1]<=next[1]) return;
      const {position:p,velocity:v,onGround}=bot.entity;
      const dx=next[0]+.5-p.x, dz=next[2]+.5-p.z;
      if (shouldBrake(Math.hypot(dx,dz),Math.hypot(v.x,v.z),onGround)) input.brake();
    };
    bot.on('physicsTick',tick);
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
          const brake=shouldBrake(d,speed,onGround);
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
      bot.off('physicsTick',tick);
      ctx.diag?.write({lane:'body',event:'paved-walk-ended',taskId:ctx.taskId,
        msg:JSON.stringify({...report,landed:i,elapsedMs:Date.now()-started})});
    }
  });
}

/** Offer an executable check only for a named or uniquely matching plan
 * that matches both endpoints and the requested material. No movement on read. */
export function walkingPlanHint(goal:MinecraftGoal, p:PathProbe,
  desk:Pick<BlueprintDesk,'get'|'keys'>, standing?:readonly number[]):string {
  const named = new Set([goal.blueprint,...desk.keys().filter(key=>goal.text.includes(key) ||
    goal.plan.steps.some(s=>s.do.includes(key)))]);
  if (![...named].some(Boolean)) {
    const matched=matchingPavement(desk,p);
    if (matched) named.add(matched.key);
  }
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
