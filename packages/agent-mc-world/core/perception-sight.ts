/** Conservative geometry gate for public observations. Unloaded is unknown. */
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { positiveDimension } from './geometry.ts';
import { bindEntityIdentityResolver, observedEntityIdentity } from './entity-identity.ts';
type Point={x:number;y:number;z:number};
const observationSources=new WeakMap<object,Bot>();
export interface ObservationPolicy {
  /** Operator-only exact NPC exceptions, default none; damage/aggression always wins. */
  npcThreatAnchors?: readonly import('./entity-threat.ts').NpcThreatAnchor[];
  mineralVision?: boolean;
  /** Surroundings uses loaded line of sight in every direction; camera also applies the yaw/pitch cone. */
  entityView?: 'surroundings' | 'camera';
  /** Maximum entity observation distance in blocks, 1..64. */
  entityRange?: number;
  /** Report tracked but non-visible entities this close, with explicit occlusion/unknown provenance. 0 disables. */
  nearbyOccludedRange?: number;
}
export const OBSERVATION_DEFAULTS = { mineralVision: false, entityView: 'surroundings' as const, entityRange: 64, nearbyOccludedRange: 8 };
const policies=new WeakMap<object,()=>ObservationPolicy|undefined>();
export function entityObservationScope(bot: object): { view: 'surroundings' | 'camera'; range: number; nearbyOccludedRange: number } {
  const policy=policies.get(observationSources.get(bot)??bot)?.();
  const range=policy?.entityRange??OBSERVATION_DEFAULTS.entityRange;
  return {view:policy?.entityView??OBSERVATION_DEFAULTS.entityView,range,
    nearbyOccludedRange:Math.min(range,policy?.nearbyOccludedRange??OBSERVATION_DEFAULTS.nearbyOccludedRange)};
}
/** Host configuration only; an Agent cannot silently grant itself mineral vision. */
export function configureObservationPolicy(bot:object,policy:()=>ObservationPolicy|undefined):void {
  policies.set(observationSources.get(bot)??bot,policy);
}
/** Explicit opt-in exposes only already received mineral cells, never unloaded terrain or entities. */
export function mineralObservationAllowed(bot:any,position:Point):boolean {
  bot=observationSources.get(bot)??bot;
  if(policies.get(bot)?.()?.mineralVision!==true||!finite(position)||!finite(bot?.entity?.position))return false;
  const p=bot.entity.position;
  if(Math.hypot(position.x-p.x,position.y-p.y,position.z-p.z)>32)return false;
  const name=bot.blockAt?.(new Vec3(Math.floor(position.x),Math.floor(position.y),Math.floor(position.z)),false)?.name;
  return typeof name==='string'&&(name.endsWith('_ore')||name==='ancient_debris');
}
const finite=(p:Point|undefined):p is Point=>!!p&&[p.x,p.y,p.z].every(Number.isFinite);
/** Vision only. Glass is transparent but retains its native collision boxes. Tinted glass is opaque. */
export const observationTransparent=(name:string)=>['air','cave_air','void_air','water','glass','glass_pane'].includes(name)
  ||name.endsWith('_stained_glass')||name.endsWith('_stained_glass_pane');
const transparent=observationTransparent;

export function currentEyeHeight(bot: Bot): number {
  const height = (bot.entity as (Bot['entity'] & { eyeHeight?: number }) | undefined)?.eyeHeight;
  return Number.isFinite(height) && height! > 0 ? height! : 1.62;
}

function playerEye(bot: Bot): Point | null {
  const self = bot.entity as (Bot['entity'] & { eyeHeight?: number }) | undefined;
  if (!finite(self?.position)) return null;
  return { x: self.position.x, y: self.position.y + currentEyeHeight(bot), z: self.position.z };
}

function enclosedEye(block: NonNullable<ReturnType<Bot['blockAt']>>, cell: Point, eye: Point): boolean {
  if (transparent(block.name) || block.name === 'lava') return false;
  // Only native collision evidence can extend trusted visibility to the
  // currently occupied voxel. An empty part of a slab is not eye contact.
  if (!Array.isArray(block.shapes)) return false;
  const local = [eye.x - cell.x, eye.y - cell.y, eye.z - cell.z];
  return block.shapes.some(shape => shape.length === 6 && shape.every(Number.isFinite)
    && local.every((n, axis) => n > shape[axis]! && n < shape[axis + 3]!));
}

/** Current eye's occupied opaque voxel only; never inspect neighbors. */
export function opaqueEyeVoxel(bot: Bot): { cell: Point; name: string } | null {
  bot = observationSources.get(bot) ?? bot;
  if (typeof bot.blockAt !== 'function') return null;
  const eye = playerEye(bot);
  if (!eye) return null;
  const cell = { x: Math.floor(eye.x), y: Math.floor(eye.y), z: Math.floor(eye.z) };
  const block = bot.blockAt(new Vec3(cell.x, cell.y, cell.z), false);
  return block && enclosedEye(block, cell, eye) ? { cell, name: block.name } : null;
}

function intersects(a:number[],d:number[],shape:number[],cell:number[]):boolean {
  let near=0,far=1-1e-6;
  for(let i=0;i<3;i++){
    const lo=shape[i]!+cell[i]!,hi=shape[i+3]!+cell[i]!;
    if(Math.abs(d[i]!)<1e-9){if(a[i]!<lo||a[i]!>hi)return false;}
    else{const u=(lo-a[i]!)/d[i]!,v=(hi-a[i]!)/d[i]!;near=Math.max(near,Math.min(u,v));far=Math.min(far,Math.max(u,v));if(near>far)return false;}
  }
  return far>=0&&near<1-1e-6;
}
type RayScanResult =
  | { clear: true }
  | { clear: false; reason: 'unloaded' }
  | { clear: false; reason: 'blocked'; cell: Point; name: string };

function scanObservationRay(bot:any,from:Point,to:Point,interaction=false,ignoredTarget?:Point):RayScanResult|null {
  bot=observationSources.get(bot)??bot;
  if(!finite(from)||!finite(to)||typeof bot?.blockAt!=='function')return null;
  const a=[from.x,from.y,from.z],d=[to.x-from.x,to.y-from.y,to.z-from.z];
  if(Math.hypot(...d)>65)return null;
  const cell=a.map(Math.floor),end=[to.x,to.y,to.z].map(Math.floor),step=d.map(Math.sign);
  const delta=d.map(n=>n?Math.abs(1/n):Infinity);
  const edge=d.map((n,i)=>n?((step[i]!>0?cell[i]!+1:cell[i]!)-a[i]!)/n:Infinity),tested=new Set<string>();
  const check=(at:number[]):RayScanResult|null=>{
    for(let dy=-1;dy<=1;dy++){
      const p=[at[0]!,at[1]!+dy,at[2]!],key=p.join(',');if(tested.has(key))continue;tested.add(key);
      const block=bot.blockAt(new Vec3(p[0]!,p[1]!,p[2]!),false);if(!block)return {clear:false,reason:'unloaded'};
      if(ignoredTarget&&p[0]===ignoredTarget.x&&p[1]===ignoredTarget.y&&p[2]===ignoredTarget.z)continue;
      if(interaction?['air','cave_air','void_air','water','lava'].includes(block.name):transparent(String(block.name)))continue;
      const shapes=Array.isArray(block.shapes)?block.shapes:[[0,0,0,1,1,1]];
      if(shapes.some((s:number[])=>intersects(a,d,s,p)))return {clear:false,reason:'blocked',cell:{x:p[0]!,y:p[1]!,z:p[2]!},name:String(block.name)};
    }
    return {clear:true};
  };
  for(let count=0;count<256;count++){
    const checked=check(cell);if(!checked||!checked.clear)return checked;
    if(cell.every((n,i)=>n===end[i]))return {clear:true};
    const next=Math.min(...edge);if(next>1)return {clear:true};
    const axes=edge.map((v,i)=>Math.abs(v-next)<1e-10?i:-1).filter(i=>i>=0);
    // A diagonal grazing a corner cannot skip the other adjacent cells.
    for(let mask=1;mask<(1<<axes.length);mask++){
      const neighbor=[...cell];axes.forEach((axis,j)=>{if(mask&(1<<j))neighbor[axis]!+=step[axis]!;});
      const checked=check(neighbor);if(!checked||!checked.clear)return checked;
    }
    for(const i of axes){cell[i]!+=step[i]!;edge[i]!+=delta[i]!;}
  }
  return null;
}
export function observationRay(bot:any,from:Point,to:Point):boolean|null {
  const res=scanObservationRay(bot,from,to);
  if(!res)return null;
  if(res.clear)return true;
  return res.reason==='unloaded'?null:false;
}
export function clearObservationRay(bot:any,from:Point,to:Point):boolean { return observationRay(bot,from,to)===true; }

/** Test the exact click ray with collision shapes, including transparent solids. */
export function clearInteractionRay(bot:Bot,from:Point,to:Point):boolean {
  return scanObservationRay(bot,from,to,true)?.clear===true;
}
export interface EntityAwareness {
  source: 'line-of-sight' | 'nearby-entity-tracking';
  visibility: 'visible' | 'occluded' | 'unknown';
  lineOfSight: boolean|null;
}
/** Reporting an occluded actor never grants visual or interaction permission. No synthetic sound evidence. */
export function entityAwareness(bot:any,entity:any,cone?:boolean):EntityAwareness|null {
  return sampleActorSight(bot, entity, cone, true);
}

function sampleActorSight(bot:any,entity:any,cone:boolean|undefined,shoulders:boolean):EntityAwareness|null {
  bot=observationSources.get(bot)??bot;
  const scope=entityObservationScope(bot);
  const self=bot?.entity,p=entity?.position;
  if(!finite(self?.position)||!finite(p)||entity.isValid===false||entity.invisible||entity.dead||entity.health===0)return null;
  const distance=Math.hypot(p.x-self.position.x,p.y-self.position.y,p.z-self.position.z);
  if(distance>scope.range)return null;
  const keys=bot.registry?.entitiesByName?.[entity.name]?.metadataKeys??[];
  const flags=entity.metadata?.[keys.indexOf('shared_flags')];if(typeof flags==='number'&&(flags&32))return null;
  const eye={x:self.position.x,y:self.position.y+(Number.isFinite(self.eyeHeight)?self.eyeHeight:1.62),z:self.position.z};
  let unknown=false, tested=false;
  function sample(part:number, offsetX=0, offsetZ=0):boolean {
    const point={x:p.x+offsetX,y:p.y+positiveDimension(entity.height,1)*part,z:p.z+offsetZ};
    const dx=point.x-eye.x,dy=point.y-eye.y,dz=point.z-eye.z,flat=Math.hypot(dx,dz);
    if(cone??scope.view==='camera'){
      const diff=Math.atan2(Math.sin(Math.atan2(-dx,-dz)-(self.yaw??0)),Math.cos(Math.atan2(-dx,-dz)-(self.yaw??0)));
      if(Math.abs(diff)>55*Math.PI/180||Math.abs(Math.atan2(dy,flat)-(self.pitch??0))>40*Math.PI/180)return false;
    }
    tested=true;
    const ray=observationRay(bot,eye,point);
    if(ray===null)unknown=true;
    return ray===true;
  }
  if (sample(.25) || sample(.5) || sample(.85)) {
    return {source:'line-of-sight',visibility:'visible',lineOfSight:true};
  }
  // Nearby mobs can be partly visible at the edge of a doorway. Only passive
  // observation gets two extra rays *inside* the body; interaction stays strict.
  if (shoulders && tested && distance <= 12 && entity.name !== 'player'
      && (entity.type === 'mob' || entity.type === 'hostile' || entity.type === 'monster')
      && Number.isFinite(entity.width) && entity.width > 0 && entity.height > 0) {
    const dx = p.x-eye.x, dz = p.z-eye.z;
    const flat = Math.hypot(dx, dz);
    if (flat > .01) {
      const k = Math.min(entity.width * .4, .55) / flat;
      if (sample(.68, -dz*k, dx*k) || sample(.68, dz*k, -dx*k)) {
        return {source:'line-of-sight',visibility:'visible',lineOfSight:true};
      }
    }
  }
  if(!tested||scope.nearbyOccludedRange===0||distance>scope.nearbyOccludedRange)return null;
  return {source:'nearby-entity-tracking',visibility:unknown?'unknown':'occluded',lineOfSight:unknown?null:false};
}
/** Strict visual gate used by execution, spatial geometry and completion checks. */
export function observedEntity(bot:any,entity:any,cone?:boolean):boolean {
  return sampleActorSight(bot,entity,cone,false)?.visibility==='visible';
}

/** A visible face establishes the block identity; hidden neighboring cells stay unknown. */
export function observedBlock(bot:any,position:Point):boolean {
  bot=observationSources.get(bot)??bot;
  const eye=bot && playerEye(bot);
  if(!eye||!finite(position)||typeof bot.blockAt!=='function')return false;
  const cell={x:Math.floor(position.x),y:Math.floor(position.y),z:Math.floor(position.z)};
  const center={x:cell.x+.5,y:cell.y+.5,z:cell.z+.5};
  if(Math.hypot(center.x-eye.x,center.y-eye.y,center.z-eye.z)>entityObservationScope(bot).range)return false;
  const target=bot.blockAt(new Vec3(cell.x,cell.y,cell.z),false);
  if(!target)return false;
  // A solid block enclosing the player's eye (e.g. falling gravel/sand) directly touches the eye;
  // face rays originating inside it self-intersect and would otherwise trap digging.
  if(Math.floor(eye.x)===cell.x&&Math.floor(eye.y)===cell.y&&Math.floor(eye.z)===cell.z
    &&enclosedEye(target,cell,eye))return true;
  const points=transparent(String(target.name))?[center]:[
    {x:cell.x-.001,y:center.y,z:center.z},{x:cell.x+1.001,y:center.y,z:center.z},
    {x:center.x,y:cell.y-.001,z:center.z},{x:center.x,y:cell.y+1.001,z:center.z},
    {x:center.x,y:center.y,z:cell.z-.001},{x:center.x,y:center.y,z:cell.z+1.001},
  ];
  return points.some(p=>clearObservationRay(bot,eye,p));
}

/** A block can be seen through glass without being reachable by a click. */
export function interactionBlockVisible(bot:Bot,position:Point,eyeOverride?:Point):boolean {
  bot=observationSources.get(bot)??bot;
  const eye=eyeOverride??(bot&&playerEye(bot));
  if(!eye||!finite(position)||typeof bot.blockAt!=='function')return false;
  const cell={x:Math.floor(position.x),y:Math.floor(position.y),z:Math.floor(position.z)};
  const target=bot.blockAt(new Vec3(cell.x,cell.y,cell.z),false);
  if(!target)return false;
  if(Math.floor(eye.x)===cell.x&&Math.floor(eye.y)===cell.y&&Math.floor(eye.z)===cell.z
    &&enclosedEye(target,cell,eye))return true;
  const shapes=target.shapes?.length?target.shapes:[[0.15,0.05,0.15,0.85,0.65,0.85]];
  return shapes.some(([x1,y1,z1,x2,y2,z2])=>{
    const x=cell.x+(x1!+x2!)/2,y=cell.y+(y1!+y2!)/2,z=cell.z+(z1!+z2!)/2;
    const points=[{x,y,z},{x:cell.x+x1!,y,z},{x:cell.x+x2!,y,z},{x,y:cell.y+y1!,z},
      {x,y:cell.y+y2!,z},{x,y,z:cell.z+z1!},{x,y,z:cell.z+z2!}];
    return points.some(p=>scanObservationRay(bot,eye,p,true,cell)?.clear===true);
  });
}

function blockShapeBounds(block: NonNullable<ReturnType<Bot['blockAt']>>): [number,number,number,number,number,number] {
  const shapes = Array.isArray(block.shapes) && block.shapes.length > 0 ? block.shapes : null;
  if (!shapes) return [0, 0, 0, 1, 1, 1];
  let x1 = Infinity, y1 = Infinity, z1 = Infinity, x2 = -Infinity, y2 = -Infinity, z2 = -Infinity;
  for (const s of shapes) {
    if (!Array.isArray(s) || s.length < 6) continue;
    x1 = Math.min(x1, s[0]!); y1 = Math.min(y1, s[1]!); z1 = Math.min(z1, s[2]!);
    x2 = Math.max(x2, s[3]!); y2 = Math.max(y2, s[4]!); z2 = Math.max(z2, s[5]!);
  }
  return Number.isFinite(x1) ? [x1, y1, z1, x2, y2, z2] : [0, 0, 0, 1, 1, 1];
}

/** Return the first front-facing unobstructed face normal for interaction/digging, or null. */
export function visibleInteractionFace(bot:Bot,position:Point,eyeOverride?:Point):Vec3|null {
  bot=observationSources.get(bot)??bot;
  const eye=eyeOverride??(bot&&playerEye(bot));
  if(!eye||!finite(position)||typeof bot.blockAt!=='function')return null;
  const cell={x:Math.floor(position.x),y:Math.floor(position.y),z:Math.floor(position.z)};
  const target=bot.blockAt(new Vec3(cell.x,cell.y,cell.z),false);
  if(!target)return null;
  const [x1,y1,z1,x2,y2,z2]=target.shapes?.length?blockShapeBounds(target):[0.15,0.05,0.15,0.85,0.65,0.85];
  const mx=cell.x+(x1+x2)/2,my=cell.y+(y1+y2)/2,mz=cell.z+(z1+z2)/2;
  const candidates:[number,number,number,Point][]=[
    [0,1,0,{x:mx,y:cell.y+y2+0.002,z:mz}],
    [0,-1,0,{x:mx,y:cell.y+y1-0.002,z:mz}],
    [0,0,-1,{x:mx,y:my,z:cell.z+z1-0.002}],
    [0,0,1,{x:mx,y:my,z:cell.z+z2+0.002}],
    [-1,0,0,{x:cell.x+x1-0.002,y:my,z:mz}],
    [1,0,0,{x:cell.x+x2+0.002,y:my,z:mz}],
  ];
  for (const [nx,ny,nz,pt] of candidates) {
    const dot=(eye.x-pt.x)*nx+(eye.y-pt.y)*ny+(eye.z-pt.z)*nz;
    if (dot<=1e-4) continue;
    if (scanObservationRay(bot,eye,pt,true,cell)?.clear===true) return new Vec3(nx,ny,nz);
  }
  return null;
}

/**
 * Strict face-level visibility & reach gate for block placement.
 * Rejects back-facing clicks (through a wall/ceiling/floor) and any ray obstructed by
 * solid blocks, glass, panes, iron bars, or the reference block itself.
 */
export function canClickBlockFace(
  bot:Bot,
  refPosition:Point,
  faceVector:Point,
  reach=5.1,
  eyeOverride?:Point,
):boolean {
  bot=observationSources.get(bot)??bot;
  const eye=eyeOverride??(bot&&playerEye(bot));
  if(!eye||!finite(refPosition)||!finite(faceVector)||typeof bot.blockAt!=='function')return false;
  const nx=Math.sign(faceVector.x),ny=Math.sign(faceVector.y),nz=Math.sign(faceVector.z);
  if(Math.abs(nx)+Math.abs(ny)+Math.abs(nz)!==1)return interactionBlockVisible(bot,refPosition,eye);
  const cell={x:Math.floor(refPosition.x),y:Math.floor(refPosition.y),z:Math.floor(refPosition.z)};
  const ref=bot.blockAt(new Vec3(cell.x,cell.y,cell.z),false);
  if(!ref)return false;
  const [x1,y1,z1,x2,y2,z2]=blockShapeBounds(ref);
  const fx=nx>0?cell.x+x2:nx<0?cell.x+x1:cell.x+(x1+x2)/2;
  const fy=ny>0?cell.y+y2:ny<0?cell.y+y1:cell.y+(y1+y2)/2;
  const fz=nz>0?cell.z+z2:nz<0?cell.z+z1:cell.z+(z1+z2)/2;
  // Front-face check: eye must lie strictly on the outward side of the clicked face plane.
  const sideDot=(eye.x-fx)*nx+(eye.y-fy)*ny+(eye.z-fz)*nz;
  if(sideDot<=1e-4)return false;
  // Allow replacing thin snow layers occupying dest directly in front of the clicked face.
  const dest={x:cell.x+nx,y:cell.y+ny,z:cell.z+nz};
  const destBlock=bot.blockAt(new Vec3(dest.x,dest.y,dest.z),false);
  const ignoreDest=destBlock&&(destBlock.name==='snow'||destBlock.boundingBox==='empty')?dest:undefined;
  const eps=0.002;
  const offsets=[0,-0.28,0.28];
  const samples:Point[]=[];
  if(nx!==0){
    const spanY=Math.max(0.05,y2-y1),spanZ=Math.max(0.05,z2-z1);
    for(const oy of offsets)for(const oz of offsets){
      if(oy!==0&&oz!==0)continue;
      samples.push({x:fx+nx*eps,y:fy+oy*spanY,z:fz+oz*spanZ});
    }
  }else if(ny!==0){
    const spanX=Math.max(0.05,x2-x1),spanZ=Math.max(0.05,z2-z1);
    for(const ox of offsets)for(const oz of offsets){
      if(ox!==0&&oz!==0)continue;
      samples.push({x:fx+ox*spanX,y:fy+ny*eps,z:fz+oz*spanZ});
    }
  }else{
    const spanX=Math.max(0.05,x2-x1),spanY=Math.max(0.05,y2-y1);
    for(const ox of offsets)for(const oy of offsets){
      if(ox!==0&&oy!==0)continue;
      samples.push({x:fx+ox*spanX,y:fy+oy*spanY,z:fz+nz*eps});
    }
  }
  return samples.some(pt=>Math.hypot(pt.x-eye.x,pt.y-eye.y,pt.z-eye.z)<=reach
    &&scanObservationRay(bot,eye,pt,true,ignoreDest)?.clear===true);
}

/** Identify the first solid occluding block between the player's eye and a target cell center. */
export function firstBlockingBlock(bot:any,position:Point,interaction=false):{cell:Point;name:string}|null {
  bot=observationSources.get(bot)??bot;
  const eye=bot && playerEye(bot);
  if(!eye||!finite(position)||typeof bot.blockAt!=='function')return null;
  const cell={x:Math.floor(position.x),y:Math.floor(position.y),z:Math.floor(position.z)};
  const center={x:cell.x+.5,y:cell.y+.5,z:cell.z+.5};
  if(Math.hypot(center.x-eye.x,center.y-eye.y,center.z-eye.z)>entityObservationScope(bot).range)return null;
  if(Math.floor(eye.x)===cell.x&&Math.floor(eye.y)===cell.y&&Math.floor(eye.z)===cell.z)return null;
  const enclosing=opaqueEyeVoxel(bot);
  if(enclosing)return enclosing;
  const res=scanObservationRay(bot,eye,center,interaction);
  if(!res||res.clear||res.reason!=='blocked')return null;
  if(res.cell.x===cell.x&&res.cell.y===cell.y&&res.cell.z===cell.z)return null;
  // The collision scan's vertical collar can encounter a protruding shape
  // before another cell's geometry. Never expose a hidden block identity.
  if(!observedBlock(bot,res.cell))return null;
  return {cell:res.cell,name:res.name};
}

/** Read-only observation facade. Execution/pathfinding keeps its original Bot. */
export function observationView<T extends Bot>(bot:T):T {
  if(observationSources.has(bot))return bot;
  const view=new Proxy(bot, {get(target,key){
    if(key==='blockAt')return (p:Point,extra=true)=>observedBlock(target,p)||mineralObservationAllowed(target,p)?target.blockAt(new Vec3(p.x,p.y,p.z),extra):null;
    if(key==='entities')return Object.fromEntries(Object.entries(target.entities??{}).filter(([,e])=>e===target.entity||observedEntity(target,e)));
    if(key==='findBlocks'||key==='findBlock')return (options:Parameters<Bot['findBlocks']>[0])=>{
      const found=target.findBlocks({...options,count:Math.min(2048,Math.max(options.count??1,128))})
        .filter(p=>observedBlock(target,p)||mineralObservationAllowed(target,p)).slice(0,options.count??1);
      return key==='findBlock'?(found[0]?target.blockAt(found[0]):null):found;
    };
    const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
  }});
  observationSources.set(view,bot);
  bindEntityIdentityResolver(view, entity => observedEntityIdentity(bot, entity));
  return view;
}
