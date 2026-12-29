import type { ObservedEffect } from '../contracts/observed-effect.ts';
import type { RecoveryInput } from '../../core/recovery-input.ts';
import { SPATIAL_QUERY_LIMITS } from '../../core/voxel-query-contract.ts';
import { procedureHash } from '../../core/support/procedure.ts';
import type { Probe, ReplayFrame, FailureKind } from './recovery-replay.ts';

type Point = [number,number,number];
export interface RecoveryStep {
  skill:string;
  outcome:string;
  detail?:{text:string};
  why?:string|null;
  observedEffect?:ObservedEffect;
  practiceInput?:RecoveryInput;
}
export interface RecoveryWitness {
  binding?:string;
  skill:string; item?:string; count?:number; at?:Point; fuel?:string; horizontal?:boolean; exact?:boolean;
}
export interface RecoveryPlan {
  probe:Probe; next:RecoveryWitness; text:string;
}
export interface Incident {
  frame:ReplayFrame; plans:RecoveryPlan[];
}
const distance=(p:Point,q:Point)=>Math.hypot(p[0]-q[0],p[1]-q[1],p[2]-q[2]);
// A local path search can fail hundreds of blocks before the destination.
// Diagnose this leg from the latest position. Do not rebind the witness to
// an arbitrary waypoint, or treat an unobserved endpoint as obstructed.
function approachHint(p:Point,at:Point,horizontal:boolean):string|undefined {
  const dx=at[0]-p[0],dz=at[2]-p[2];
  const remaining=Math.hypot(dx,dz);
  if (remaining<=SPATIAL_QUERY_LIMITS.range) return;
  const bearing=['东','东南','南','西南','西','西北','北','东北'][(Math.round(Math.atan2(dz,dx)*4/Math.PI)+8)%8];
  const dest=horizontal?[at[0],at[2]]:at;
  return '终点 ['+dest+'] 在'+bearing+'约 '+Math.round(remaining)+' 格外，未核实。先从 ['+cell(p)+
    '] 选可见安全出口，绕过眼前阻碍分段接近；地表赶路用 goto [x,z]，到附近再核实高度。途中受阻不能判定终点不通。';
}
const cell=(p:Point)=>p.map(Math.floor) as Point;
const eq=(p?:Point|null,q?:Point|null)=>!!p&&!!q&&distance(p,q)===0;
const id=(s?:string)=>s && /^[a-z0-9_]{1,64}$/.test(s)?s:undefined;
const position=(p?:Point|null):p is Point=>!!p&&p.length===3&&p.every(Number.isFinite);
function change(e:ObservedEffect,item:string) {
  const a=e.before.inventory,b=e.after.inventory;
  return a&&b?(b[item]??0)-(a[item]??0):null;
}
/** Require an action bound to the actual alternative, not another success from the same skill. */
export function matchesPlan(plan:RecoveryPlan,s:RecoveryStep) {
  const n=plan.next, e=s.observedEffect, a=s.practiceInput;
  return !!e && !!a && s.skill===n.skill && e.skill===s.skill && (!n.item||a.item===n.item)
    && (!n.binding||a.site?.binding===n.binding)
    && (!n.count||a.count===n.count) && (!n.fuel||a.fuel===n.fuel)
    && (n.skill!=='goto'||!!n.horizontal===!!a.horizontal)
    && (!n.at || (n.horizontal?e.at?.[0]===n.at[0]&&e.at?.[2]===n.at[2]&&a.horizontal===true:eq(n.at,e.at)))
    && (n.exact===undefined || !!a.exact===n.exact);
}
/** A failed multi-step task can still end in an independently measured
 * placement. Require both a known cell change and consumption in this exact
 * step. Never infer completion of the containing task or blueprint. */
export function confirmedPlacement(plan:RecoveryPlan,step:RecoveryStep):boolean {
  const n=plan.next,e=step.observedEffect;
  return !!(n.skill==='build'&&plan.probe==='inspect'&&!n.binding&&n.item&&position(n.at)
    &&e?.status==='changed'&&e.before.target&&e.before.target.name!==n.item
    &&e.changed.inventory===true&&(change(e,n.item)??0)===-1
    &&verifiedEffect(plan,step));
}
/** The generic probes ask for a change before retrying. A passing mob, a
 * sub-block drift, or an unrelated inventory update cannot prove a new route. */
export function changedApproach(plan:RecoveryPlan,failed:RecoveryStep,retry:RecoveryStep):boolean {
  const old=failed.observedEffect, next=retry.observedEffect;
  if(!old||!next)return false;
  const a=old.after,b=next.before;
  if(plan.probe==='inventory'){
    if(plan.next.skill==='take')return position(old.at)&&position(next.at)&&!eq(old.at,next.at);
    const prior=a.inventory;
    if(!prior||!b.inventory)return false;
    // Require the replenished input to actually be used by the operation.
    return Object.entries(b.inventory).some(([item,count])=>item!==plan.next.item && count>(prior[item]??0)
      && (plan.next.skill!=='smelt'||item===retry.practiceInput?.fuel) && (change(next,item)??0)<0);
  }
  if(plan.probe!=='inspect')return true;
  if(plan.next.binding)return retry.practiceInput?.site?.exact===true;
  // A build can approach the support face and place in one step. Require
  // meaningful displacement from both the failed and retry start positions.
  const end=next.after.position;
  if(next.changed.position===true&&position(a.position)&&position(b.position)&&position(end)
    &&distance(a.position,end)>=1&&distance(b.position,end)>=1&&confirmedPlacement(plan,retry))return true;
  return !!(position(a.position)&&position(b.position)&&!eq(cell(a.position),cell(b.position))
    ||a.target&&b.target&&(a.target.name!==b.target.name||a.target.stateId!==b.target.stateId));
}
export function verifiedEffect(plan:RecoveryPlan,s:RecoveryStep) {
  if (!matchesPlan(plan,s)||s.outcome!=='ok') return false;
  const n=plan.next,e=s.observedEffect!, p=e.after.position;
  if ((n.skill==='goto'||n.skill==='tunnel') && n.at && position(p) && e.changed.position===true) {
    const dest=cell(p);
    if (!position(e.before.position)) return false;
    const d=(v:Point)=>n.horizontal?Math.hypot(v[0]-n.at![0],v[2]-n.at![2]):distance(v,n.at!);
    const radius=n.horizontal?2:n.exact||n.skill==='tunnel'?0:1;
    return d(cell(e.before.position))>radius && d(dest)<=radius;
  }
  if(n.binding) return n.skill==='build' && s.practiceInput?.site?.exact===true && s.practiceInput.site.grown>0;
  if (!n.item) return false;
  if (n.skill==='build') return e.changed.target===true&&e.after.target?.name===n.item;
  if (n.skill==='smelt') return e.changed.inventory===true && (change(e,n.item)??0)<=-(n.count??1)
    && /投|放入|装入|放了|输入槽/.test(s.detail?.text??'');
  return ['take','craft'].includes(n.skill) && (change(e,n.item)??0)>=(n.count??1);
}

/** Read-only queries over observed, scoped evidence. No world I/O, permissions or movement. */
export class RecoveryHistory {
  private recent:Array<{at:Point;time:number;item?:string}>=[];
  record(s:RecoveryStep,time:number) {
    const e=s.observedEffect,a=s.practiceInput;
    if(!e||s.outcome!=='ok'||!a||s.skill!==e.skill)return;
    if(s.skill==='goto' && position(e.after.position)&&e.changed.position===true)
      this.recent.unshift({at:cell(e.after.position),time});
    if(s.skill==='take' && position(e.at)&&id(a.item)&&(change(e,a.item!)??0)>0)
      this.recent.unshift({at:e.at,time,item:a.item});
    this.recent.length=Math.min(64,this.recent.length);
  }
  incident(s:RecoveryStep,receiptId:string,time:number):Incident|undefined {
    const e=s.observedEffect, a=s.practiceInput;
    if(!e||!a||s.skill!==e.skill|| (s.outcome!=='fail' && !(a.site && s.outcome==='partial')))return;
    const detail=(s.detail?.text??s.why??'').slice(0,450);
    if(/quarantin|inventory-click|unknown.delivery|未确认|权限|禁用|保护区|无权/i.test(detail))return;
    const p=e.after.position,at=e.at,bag=e.after.inventory, plans:RecoveryPlan[]=[];
    let kind:FailureKind;
    const add=(probe:Probe,next:RecoveryWitness,text:string)=>plans.push({probe,next,text});
    const recent=this.recent.filter(r=>time>=r.time&&time-r.time<=600_000);
    if(s.skill==='build' && a.site && !a.site.exact && a.site.grown>0
      && /^[a-f0-9]{64}$/.test(a.site.binding) && /冲突格|冲突|草方块|grass_block/.test(detail)){
      kind='soil-drift';
      const {binding,grown,recorded}=a.site;
      if(recorded>0)add('site-history',{skill:'build',binding},
        '开工前 '+grown+' 格要求泥土却读到草方块，其中 '+recorded+' 格在本世界本工地有放土记录。可能长草，先对照蓝图与现场，别反复清场；评估耐久铺面，未知归属先保留。');
      add('inspect',{skill:'build',binding},'开工前有 '+grown+' 格泥土读成草方块，先 dryRun 重新核查差异与遮挡。未核实归属别拆，不凭到达或耗材算建完。');
    } else if(s.skill==='goto' && position(at)&&position(p)&&!a.exact&&a.horizontal){
      // Y is a wire placeholder. It must never be treated as an observed destination floor.
      if(!/走不过去|寻路暂未形成|noPath|钉在原地|路径内部几何校验/.test(detail))return;
      kind='horizontal-path';
      const d=(v:Point)=>Math.hypot(v[0]-at[0],v[2]-at[2]);
      const ledge=recent.filter(r=>!r.item&&distance(r.at,p)<=SPATIAL_QUERY_LIMITS.range&&d(r.at)<=5&&d(r.at)+2<d(p))
        .sort((a,b)=>d(a.at)-d(b.at))[0];
      if(ledge)add('last-footing',{skill:'goto',at:ledge.at},'目标附近曾实到 ['+ledge.at+']，先确认那里仍能落脚，再评估余程。');
      add('inspect',{skill:'goto',at,horizontal:true},approachHint(p,at,true)??'水平目标 ['+at[0]+','+at[2]+'] 的高度未知。先从当前脚格 ['+cell(p)+'] 看 sites 找能走的出口，确认路线变化再续程。');
    } else if(s.skill==='tunnel' && position(at)&&position(p)&&/没到底|没挖通/.test(detail)
        && /没有可贴的实心面|脚下悬空|下面就是空的|再挖就是往下掉/.test(detail)){
      kind='tunnel-gap';
      const vantage=recent.find(r=>!r.item&&distance(r.at,p)>2&&distance(r.at,p)<=6&&Math.abs(r.at[1]-p[1])<=1);
      if(vantage)add('vantage',{skill:'goto',at:vantage.at},'通道前方缺支撑。曾在同层 ['+vantage.at+'] 落脚，先核实能否安全侧看，别越过断口。');
      add('inspect',{skill:'tunnel',at},'断口附近最后脚格 ['+cell(p)+']。先看 sites 或 voxels 核对落差、侧壁和支撑面，保留目标 ['+at+']，不要沿原线盲挖。');
    } else if(s.skill==='goto' && position(at)&&position(p)&&!a.exact&&!a.horizontal){
      if(/站不进人|缺少支撑|noStand|noSupport/.test(detail))kind='height';
      else if(/走不过去|寻路暂未形成|noPath/.test(detail))kind='no-path';
      else return;
      const ledge=recent.filter(r=>!r.item&&distance(r.at,p)<=SPATIAL_QUERY_LIMITS.range&&distance(r.at,at)<=5 && distance(r.at,p)>2 && distance(r.at,at)+1<distance(p,at))
        .sort((a,b)=>distance(a.at,at)-distance(b.at,at))[0];
      if(ledge) add('last-footing',{skill:'goto',at:ledge.at},'上次实到落脚点 ['+ledge.at+'] 更接近目标，可先走到这里复核；它不是终点。');
      if(kind==='height'&&Math.hypot(p[0]-at[0],p[2]-at[2])>3)
        add('horizontal',{skill:'goto',at,horizontal:true},'仅水平探路可改用 goto at:['+at[0]+','+at[2]+']；指定高度任务保留原目标。');
      add('inspect',{skill:'goto',at},approachHint(p,at,false)??'先用 sites 看 ['+at+'] 的脚下支撑和两格净空，现场有变化才重走。');
    } else if(s.skill==='build' && position(at)&&position(p)&&id(a.item)
      && !/没有一格空着|占格[:：]|被别的方块占着/.test(detail)
      && /六个面|没有能贴|贴不住|遮挡|参照面被|接近阶段受阻|放置失败|负缓存|未放上|没放上/.test(detail)){
      kind='support';
      const stand=recent.find(r=>!r.item&&distance(r.at,at)>=1.5&&distance(r.at,at)<=4&&distance(r.at,p)>2);
      if(stand)add('vantage',{skill:'goto',at:stand.at},'曾站过 ['+stand.at+']，可换到这侧核对支撑面，勿重复原位放置。');
      add('inspect',{skill:'build',item:a.item,at},'核对 ['+at+'] 下方 ['+[at[0],at[1]-1,at[2]]+'] 和相邻支撑，先补合法连接面或换位。');
    } else if(id(a.item)&&bag&&Number.isSafeInteger(a.count)&&a.count!>0&&a.count!<=1728){
      const item=a.item!, count=a.count!;
      let need=item;
      if(s.skill==='take' && /没取到|取不到|没有找到/.test(detail))kind='stock';
      else if(s.skill==='smelt' && id(a.fuel) && /燃料|包里没有/.test(detail) && (bag[item]??0)>=count){
        kind='fuel';need=a.fuel!;
        if((bag[need]??0)>0&&need!==item)return;
        const fuel=['coal','charcoal',...Object.keys(bag).filter(k=>/^[a-z0-9_]+_planks$/.test(k))]
          .find(k=>k!==item&&k!==need&&bag[k]>=Math.ceil(count/(/_planks$/.test(k)?1.5:8)));
        if(fuel)add('fuel',{skill:'smelt',item,count,fuel},'背包已核实 '+fuel+'×'+bag[fuel]+'，若要继续烧 '+item+'×'+count+' 可换 fuel:"'+fuel+'"，先核对炉槽。');
      } else if(s.skill==='craft' && /还差|缺少|不够/.test(detail))kind='ingredients';
      else return;
      const store=recent.find(r=>r.item===need&&!eq(at,r.at))?.at ?? a.sources?.find(pt=>position(pt)&&!eq(pt,at));
      if(store&&kind!=='ingredients')add('storage',{skill:'take',at:store,item:need},'实际记录 ['+store+'] 存过 '+need+'，优先复核那一箱，余量未知。');
      const relevant=Object.keys(bag).filter(k=>id(k)&&k.split('_')[0]===item.split('_')[0]).slice(0,4);
      const summary=relevant.filter(k=>k!==item).map(k=>k+'×'+bag[k]).join('、');
      add('inventory',{skill:s.skill,item,count},'包内 '+item+'×'+(bag[item]??0)+(summary?'，同类 '+summary:'')
        +(kind==='ingredients'?'。先按缺料表倒推合成，别重复提交成品。':kind==='fuel'?'。先补燃料，别消耗待烧原料。':'。改查其他来源，原箱无新证据不重取。'));
    } else return;
    return {frame:{kind,ref:procedureHash(receiptId),options:plans.map(x=>x.probe)},plans};
  }
}
