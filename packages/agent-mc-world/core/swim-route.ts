/** Loaded water geometry only: bounded, oxygen-aware A* and ordinary water inputs. */
import type { Bot } from 'mineflayer';
import { SWIM_RANGE } from './swim-limits.ts';
import { readWorldIdentity, worldDimensionOf } from './world-scope.ts';
import { Vec3 } from 'vec3';
import { cancelControlInput, movementReadout, ownNativeControlInput, skillControl } from './skills-control.ts';
import { checkAbort, sleep, SkillBlocked, type BodyInputContext } from './skill-context.ts';
import { WATER_BLOCKS } from './terrain.ts';
import { dropGoal } from './travel.ts';
import { remainingWaterBreathingMs } from './status-effects.ts';
import { breathingReadout } from './breathing.ts';
import { stableDryFooting } from './skills-build.ts';
import { swimWaterlineCell } from './water-observation.ts';

type Point = { x: number; y: number; z: number };
type Cell = [number, number, number];
type Node = { at: Cell; air: number; cost: number; rank: number; parent: Node | null };
export interface SwimBlockedSegment {
  from: Cell; to: Cell; position: Point; reason: 'no_progress';
}
export interface SwimPlan {
  schema: 'agent-mc.swim-plan/v1'; sampledAt: string; from: Point; at: Cell;
  complete: boolean; reason: string | null; waypoints: Array<{ at: Cell; breathe: boolean; bank?: true }>;
  rangeFailure?: { distance: number; limit: number; guidance: string };
  expanded: number; planningMs: number; estimatedMs: number | null; reserveOxygen: number;
  terrainSource: 'loaded-collision-map'; unknownCells: number; waterBreathingMs: number;
}
export interface SwimResult {
  schema: 'agent-mc.swim/v1'; taskId: number | null; dimension: string;
  startedAt: string; sampledAt: string; at: Cell; from: Point; position: Point;
  complete: boolean; reason: string | null; plan: SwimPlan | null;
  controlPulses: number; replans: number; breathStops: number; elapsedMs: number;
  failedSegments: SwimBlockedSegment[];
  breathing: { start: SwimBreathingSample; end: SwimBreathingSample };
}
type SwimBreathingSample = Pick<ReturnType<typeof breathingReadout>, 'oxygen' | 'oxygenUpdatedAt' | 'headWet' | 'bodyWet'>;
function swimBreathingSample(bot: Bot): SwimBreathingSample {
  const { oxygen, oxygenUpdatedAt, headWet, bodyWet } = breathingReadout(bot, { attach: false });
  return { oxygen, oxygenUpdatedAt, headWet, bodyWet };
}
const results = new WeakMap<Bot, SwimResult>();
const owners = new WeakMap<Bot, { deadline: number; progressAt: number; reserve: number; taskId?: number; dimension: string; surface?: Cell }>();
export const lastSwimResult = (bot: Bot): SwimResult | null => results.get(bot) ?? null;

/** A rescue can synchronously release the active swim pulse before issuing its own inputs. */
export function cancelSwimInput(bot: Bot, reason: string): void {
  if (owners.has(bot)) cancelControlInput(bot, reason);
}
const target = (at: Cell): Vec3 => new Vec3(at[0] + .5, at[1], at[2] + .5);
const key = (at: Cell): string => at.join(',');
const edgeKey = (from: Cell, to: Cell): string => `${key(from)}>${key(to)}`;
const floorCell = (position: Point): Cell => [Math.floor(position.x), Math.floor(position.y), Math.floor(position.z)];
const HORIZONTAL_MS = 800, VERTICAL_MS = 1200, SEARCH_NODES = 4096;
const STALL_INPUT_MS = 1_200, MIN_PROGRESS = .05, MAX_REPLANS = 2;
const finite = (p: Point) => [p.x,p.y,p.z].every(Number.isFinite);

/** Test the line of body centers against a collision shape expanded by body width. */
function overlapsHorizontalSweep(a: Point, b: Point, x0:number, x1:number, z0:number, z1:number): boolean {
  let enter=0,leave=1;
  for(const [start,end,low,high] of [[a.x,b.x,x0,x1],[a.z,b.z,z0,z1]] as const) {
    if(start===end) {
      if(start<=low || start>=high)return false;
      continue;
    }
    const t0=(low-start)/(end-start),t1=(high-start)/(end-start);
    enter=Math.max(enter,Math.min(t0,t1));leave=Math.min(leave,Math.max(t0,t1));
    if(enter>=leave)return false;
  }
  return true;
}

/** Only a bounded route with real progress and current breathing evidence can defer the timer. */
export function progressingSwim(bot: Bot, now: number): boolean {
  const owner = owners.get(bot);
  if (!owner || now >= owner.deadline || now - owner.progressAt > 1_600) return false;
  if (remainingWaterBreathingMs(bot) > 0) return true;
  const breath = breathingReadout(bot, { attach: false });
  const updated = Date.parse(breath.oxygenUpdatedAt ?? '');
  return breath.oxygen !== null && breath.oxygen > owner.reserve && updated <= now && now - updated <= 2_000;
}

// Only surface-only legs with a live owner and measured movement may offer
// progress to a host. A dive, replan or unknown oxygen never qualifies.
export function activeSurfaceSwim(bot: Bot, taskId: number, now: number): Cell | null {
  const owner=owners.get(bot);
  if (!owner?.surface || owner.taskId!==taskId || !owner.progressAt || owner.progressAt>now
    || now-owner.progressAt>1600 || now>=owner.deadline || owner.dimension!==worldDimensionOf(bot)) return null;
  const b=breathingReadout(bot,{attach:false});
  if (b.headWet!==false || (b.bodyWet!==true && !swimWaterlineCell(bot))
    || b.oxygen===null || !Number.isFinite(b.oxygen) || b.oxygen<=owner.reserve
    || Math.floor(bot.entity.position.y)!==owner.surface[1]) return null;
  return [...owner.surface];
}

/** Does not expose block names or scan for materials. Unknown collision cells are impassable. */
function waterGeometry(bot: Bot) {
  const cache = new Map<string, { open: boolean; wet: boolean; support: boolean; safe: boolean; shapes: number[][] } | null>();
  let unknown = 0;
  const cell = (x: number,y: number,z: number) => {
    const id = `${x},${y},${z}`;
    if (cache.has(id)) return cache.get(id)!;
    const block = bot.blockAt(new Vec3(x,y,z), false);
    if (!block) { cache.set(id,null); unknown++; return null; }
    const shapes = block.shapes ?? (block.boundingBox === 'block' ? [[0,0,0,1,1,1]] : []);
    const open = !shapes.some(s => s[0]! < .8 && s[3]! > .2 && s[2]! < .8 && s[5]! > .2 && s[1]! < 1 && s[4]! > 0);
    const wet = WATER_BLOCKS.has(block.name) || block.isWaterlogged === true;
    const safe = !/^(lava|fire|soul_fire|magma_block|cactus|powder_snow|campfire|soul_campfire)$/.test(block.name);
    const support = !wet && safe && shapes.some(s => s[0]! <= .2 && s[3]! >= .8 && s[2]! <= .2 && s[5]! >= .8 && s[4] === 1);
    const entry = { open: open && safe, wet, support, safe, shapes };
    cache.set(id, entry); return entry;
  };
  return {
    lateral(from: Cell, to: Cell, start?: Point): boolean {
      const a = start ?? target(from), b = target(to);
      const lowX = Math.min(a.x,b.x)-.3, highX = Math.max(a.x,b.x)+.3;
      const lowZ = Math.min(a.z,b.z)-.3, highZ = Math.max(a.z,b.z)+.3;
      // Check the actual head height on the first move, including partial cells.
      const floorY = a.y;
      const height = Number.isFinite(bot.entity.height) ? Math.max(.6, Math.min(1.8, bot.entity.height)) : 1.8;
      const ceilingY = floorY+height;
      for (let y=Math.floor(floorY); y<Math.ceil(ceilingY); y++) {
        for (let x=Math.floor(lowX); x<Math.ceil(highX); x++) {
          for (let z=Math.floor(lowZ); z<Math.ceil(highZ); z++) {
            if(!overlapsHorizontalSweep(a,b,x-.3,x+1.3,z-.3,z+1.3))continue;
            const block = cell(x,y,z);
            if (!block?.safe || block.shapes.some(shape =>
              y+shape[1]! < ceilingY && y+shape[4]! > floorY &&
              overlapsHorizontalSweep(a,b,x+shape[0]!-.3,x+shape[3]!+.3,z+shape[2]!-.3,z+shape[5]!+.3)))return false;
          }
        }
      }
      return true;
    },
    // Flowing water can be a block below its source. Only bridge this
    // height transition when the entire rise is open on both sides.
    surfaceRise(from: Cell, to: Cell, start?: Point): boolean {
      const [x,y,z] = from;
      return y + 1 === to[1] && cell(x,y+2,z)?.open === true
        && cell(to[0],y,to[2])?.wet === true
        && this.lateral(from,to,start)
        && this.lateral([x,y+1,z],to,start && {...start,y:y+1});
    },
    point(at: Cell): { breathe: boolean; wet: boolean } | null {
      const [x,y,z] = at, feet=cell(x,y,z), head=cell(x,y+1,z);
      if (!feet?.open || !head?.open) return null;
      if (!feet.wet && !head.wet && !cell(x,y-1,z)?.wet) return null;
      return {breathe:!head.wet,wet:feet.wet||head.wet};
    },
    bank(from: Cell, to: Cell): boolean {
      const [x,y,z] = to, feet = cell(x,y,z), head = cell(x,y+1,z), support = cell(x,y-1,z);
      return Math.abs(x-from[0])+Math.abs(z-from[2])===1
        && (y === from[1] || (y === from[1]+1 && cell(from[0],from[1]+2,from[2])?.open === true))
        && !!feet?.open && !feet.wet && !!head?.open && !head.wet && !!support?.support;
    },
    unknown: () => unknown,
  };
}
function push(heap: Node[], value: Node): void {
  heap.push(value); let i=heap.length-1;
  while(i>0) { const p=(i-1)>>1; if(heap[p]!.rank<=value.rank)break; heap[i]=heap[p]!;i=p; } heap[i]=value;
}
function pop(heap: Node[]): Node {
  const first=heap[0]!,last=heap.pop()!;
  if(heap.length) { let i=0;while(i*2+1<heap.length) { let c=i*2+1;if(c+1<heap.length && heap[c+1]!.rank<heap[c]!.rank)c++;
    if(last.rank<=heap[c]!.rank)break;heap[i]=heap[c]!;i=c; } heap[i]=last; }return first;
}

export async function planSwim(bot: Bot, at: Cell, reserveOxygen = 6, aborted: () => boolean = () => false,
  options: { seekBank?: boolean; forwardBank?: boolean; excludedEdges?: ReadonlySet<string> } = {}): Promise<SwimPlan> {
  const started=Date.now(), p=bot.entity?.position;
  if(!p || !finite(p))throw new SkillBlocked('还没进入世界，不能规划水路');
  const from={x:p.x,y:p.y,z:p.z}, movement=movementReadout(bot),breathingMs=remainingWaterBreathingMs(bot);
  const result:SwimPlan={schema:'agent-mc.swim-plan/v1',sampledAt:new Date().toISOString(),from,at,complete:false,
    reason:null,waypoints:[],expanded:0,planningMs:0,estimatedMs:null,reserveOxygen,terrainSource:'loaded-collision-map',unknownCells:0,waterBreathingMs:breathingMs};
  const geometry=waterGeometry(bot);
  const finish=(reason:string|null) => ({...result,reason,planningMs:Date.now()-started,unknownCells:geometry.unknown()});
  if(!at.every(Number.isSafeInteger) || at.some(n=>Math.abs(n)>30_000_000) || !Number.isInteger(reserveOxygen) || reserveOxygen<6 || reserveOxygen>16) return finish('invalid_parameters');
  if(movement.bodyWet===null || movement.headWet===null)return finish('water_state_unknown');
  const waterline = movement.bodyWet ? null : swimWaterlineCell(bot);
  if(movement.vehicleAttached || (!movement.bodyWet && !waterline))return finish(movement.vehicleAttached?'vehicle_attached':'not_in_water');
  const seekBank=options.seekBank===true, forward=seekBank && options.forwardBank===true;
  const range=forward ? 5 : seekBank ? 12 : SWIM_RANGE;
  // This is an internal, surface-only exit for a stalled walk. It must
  // not turn a rescue/dive/regular bank search into a journey constraint.
  if (forward && movement.headWet!==false) return finish('not_on_surface');
  const distance=p.distanceTo(target(at));
  if(!seekBank && distance>range){
    const measured=distance.toFixed(2)===range.toFixed(2) ? String(distance) : distance.toFixed(2);
    result.rangeFailure={distance,limit:range,guidance:
      `从当前脚位到目标格底面中心的三维直线距离约 ${measured} 格，超过单段 ${range} 格。先选范围内已观察的中间水格，用 dryRun:true 核对路线和氧气，按实际到达位置续段；距离合规不代表可通行。`};
    return finish('target_out_of_range');
  }
  if(!seekBank && !geometry.point(at))return finish('target_not_swimmable_or_unloaded');
  if(movement.headWet && movement.oxygen===null && !breathingMs)return finish('oxygen_unknown');
  const oxygen=movement.oxygen;
  if(movement.headWet && oxygen!==null && oxygen<=reserveOxygen && !breathingMs)return finish('low_oxygen');
  const start: Cell = waterline ? [waterline.x, waterline.y, waterline.z] : floorCell(p);
  if (!geometry.point(start)) return finish('start_not_swimmable_or_unloaded');
  const estimate=(c:Cell)=>seekBank?0:Math.abs(c[0]-at[0])*HORIZONTAL_MS+Math.abs(c[1]-at[1])*VERTICAL_MS+Math.abs(c[2]-at[2])*HORIZONTAL_MS;
  // A breath node is a planning assumption; execution waits for an actual air reading before diving again.
  const capacity=(20-reserveOxygen)*750;
  const initialAir=oxygen===null?0:Math.max(0,(oxygen-reserveOxygen)*750);
  const heap:Node[]=[],seen=new Map<string,Array<{cost:number;air:number}>>();
  const first:Node={at:start,air:initialAir,cost:0,rank:estimate(start),parent:null};push(heap,first);
  let oxygenLimited=false;
  while(heap.length && result.expanded<SEARCH_NODES && Date.now()-started<500) {
    if(aborted())return finish('cancelled');
    const node=pop(heap);result.expanded++;
    const bank=seekBank && node.parent && geometry.bank(node.parent.at,node.at);
    if(bank || (!seekBank && key(node.at)===key(at))) {
      const chain:Node[]=[];for(let n:Node|null=node;n?.parent;n=n.parent)chain.push(n);
      chain.reverse();result.waypoints=(chain.length?chain:[node]).map(n=>bank && n===node
        ? {at:n.at,breathe:true,bank:true} : {at:n.at,breathe:geometry.point(n.at)!.breathe});
      result.at=node.at;
      result.complete=true;result.estimatedMs=node.cost;return finish(null);
    }
    if(result.expanded%64===0)await sleep(0);
    const edges=seekBank?BANK_EDGES:WATER_EDGES;
    for(const [dx,dy,dz] of edges) {
      const next:Cell=[node.at[0]+dx!,node.at[1]+dy!,node.at[2]+dz!];
      if(Math.hypot(next[0]-start[0],next[1]-start[1],next[2]-start[2])>range)continue;
      if(options.excludedEdges?.has(edgeKey(node.at,next)))continue;
      const landing=seekBank&&(dx!==0||dz!==0)&&geometry.bank(node.at,next);
      if(forward && landing && Math.hypot(at[0]-next[0],at[2]-next[2]) >
        Math.hypot(at[0]-start[0],at[2]-start[2])-.25)continue;
      const rise=dy===1&&(dx!==0||dz!==0);
      if(!landing && rise && (!forward || !geometry.surfaceRise(node.at,next,node.parent?undefined:from)))continue;
      const terrain=landing?{breathe:true,wet:false}:geometry.point(next);
      if(!terrain || (seekBank && !landing && !terrain.wet))continue;
      if(forward && (!terrain.breathe || dy<0 || next[1]>start[1]+1))continue;
      // Ledges use the separate support/rise check and physical dry settlement.
      if(!landing&&(dx!==0||dz!==0)&&!geometry.lateral(node.at,next,node.parent?undefined:from))continue;
      const ms=dy?VERTICAL_MS:HORIZONTAL_MS, cost=node.cost+ms;
      const protectedMs=Math.min(ms,Math.max(0,breathingMs-node.cost));
      if(landing && geometry.point(node.at)?.breathe!==true && node.air < ms-protectedMs) {oxygenLimited=true;continue;}
      const air=terrain.breathe?capacity:node.air-(ms-protectedMs);
      if(air<0) {oxygenLimited=true;continue;}
      const previous=seen.get(key(next))??[];
      if(previous.some(n=>n.cost<=cost && n.air>=air))continue;
      seen.set(key(next),[...previous.filter(n=>!(cost<=n.cost && air>=n.air)),{cost,air}]);
      push(heap,{at:next,air,cost,rank:cost+estimate(next),parent:node});
    }
  }
  return finish(heap.length?'planning_budget_exhausted':oxygenLimited?'oxygen_budget_insufficient':seekBank?'no_loaded_bank_route':'no_loaded_water_route');
}

const WATER_EDGES = [[1,0,0],[-1,0,0],[0,0,1],[0,0,-1],[0,1,0],[0,-1,0]] as const;
const BANK_EDGES = [...WATER_EDGES,[1,1,0],[-1,1,0],[0,1,1],[0,1,-1]] as const;

// Only map unambiguous planner decisions. A combined collision/unloaded
// result, cancellation or exhausted planning budget is not proof of a bad target.
function swimBlockCode(reason: string | null): SkillBlocked['code'] {
  switch (reason) {
    case 'oxygen_unknown': return 'swim-oxygen-unknown';
    case 'water_state_unknown': return 'swim-water-unknown';
    case 'low_oxygen':
    case 'oxygen_budget_insufficient': return 'swim-low-oxygen';
    case 'no_loaded_water_route':
    case 'no_loaded_bank_route': return 'swim-no-loaded-route';
    default: return;
  }
}

export async function skillSwim(bot: Bot, call: {at: Cell;reserveOxygen?:number;maxDurationMs?:number;dryRun?:boolean;seekBank?:boolean;forwardBank?:boolean}, ctx:BodyInputContext,
  initialPlan?: SwimPlan): Promise<string> {
  checkAbort(ctx);
  const reserve=call.reserveOxygen??6,started=Date.now(),deadline=started+(call.maxDurationMs??45000);
  let plan:SwimPlan|null=null,reason:string|null=null,pulses=0,replans=0,breathStops=0;
  let release: (() => void) | undefined;
  const owner: NonNullable<ReturnType<typeof owners.get>>={deadline,progressAt:0,reserve,taskId:ctx.taskId,dimension:worldDimensionOf(bot)};
  const from=bot.entity.position.clone();
  const startBreathing = swimBreathingSample(bot);
  const dimension = String(bot.game?.dimension ?? 'unknown');
  const failedSegments: SwimBlockedSegment[] = [];
  const excludedEdges = new Set<string>();
  const save=(complete:boolean) => {
    const result:SwimResult={schema:'agent-mc.swim/v1',taskId:ctx.taskId??null,dimension,
      startedAt:new Date(started).toISOString(),sampledAt:new Date().toISOString(),at:plan?.at??call.at,from,
      position:bot.entity?.position?.clone() ?? from,complete,reason,plan,controlPulses:pulses,replans,breathStops,
      elapsedMs:Date.now()-started,failedSegments,breathing:{ start:startBreathing, end:swimBreathingSample(bot) }};
    results.set(bot,result);return result;
  };
  try {
    plan=initialPlan??await planSwim(bot,call.at,reserve,ctx.aborted,{seekBank:call.seekBank,forwardBank:call.forwardBank});
    checkAbort(ctx);
    if(call.dryRun)return JSON.stringify(plan);
    if (!plan.complete) {
      reason = plan.reason;
      const hint = reason === 'target_not_swimmable_or_unloaded'
        ? '；swim 目标须在已加载水中。上岸请核实低岸落脚点后用 goto，不要反复游向干地。'
        : '';
      throw new SkillBlocked('水路受阻: ' + reason + hint + (plan.rangeFailure ? '；' + plan.rangeFailure.guidance : ''),
        [], 'local', swimBlockCode(reason));
    }
    dropGoal(bot,'task','水下路线接管',ctx.diag);
    release=ownNativeControlInput(bot);
    if (!call.seekBank && plan.waypoints.length && Math.floor(plan.from.y)===plan.at[1]
      && plan.waypoints.every(w=>w.breathe && !w.bank && w.at[1]===plan!.at[1])) owner.surface=[...plan.at];
    owners.set(bot,owner);
    let index=0,stalled=0,bestDistance=Infinity,buoyancyCorrections=0;
    const swimWorld = readWorldIdentity(bot);
    const arrived = () => {
      if (!plan || bot.entity.position.distanceTo(target(plan.at)) > .8) return false;
      const reading = movementReadout(bot);
      if (call.seekBank) return bot.entity.onGround && reading.bodyWet === false && !swimWaterlineCell(bot);
      if (plan.waypoints.at(-1)?.breathe === false) return reading.headWet === true && reading.bodyWet === true;
      return reading.headWet === false && (reading.bodyWet === true || swimWaterlineCell(bot) !== null);
    };
    while(!arrived()) {
      checkAbort(ctx);
      if(Date.now()>deadline) {reason='movement_timeout';break;}
      const reading=movementReadout(bot);
      const waypoint=plan.waypoints[index];
      if(!waypoint) {reason='route_end_unconfirmed';break;}
      if(reading.vehicleAttached || (!reading.bodyWet && !swimWaterlineCell(bot) && (!waypoint.bank || bot.entity.onGround))) {
        reason='left_water_or_vehicle_changed';break;
      }
      if(reading.headWet && !remainingWaterBreathingMs(bot) && (reading.oxygen===null || reading.oxygen<=reserve)) {reason=reading.oxygen===null?'oxygen_unknown':'low_oxygen';break;}
      const destination=target(waypoint.at),before=bot.entity.position.clone(),dist=before.distanceTo(destination);
      // A surface node may be the water cell OR the air cell immediately
      // above it. Chasing the latter's integer Y made the swimmer turn back to
      // each cell centre every time buoyancy took it outside the 3-D sphere.
      // Keep exact arrival, dive/refill, bank and unknown terrain checks intact.
      const next=plan.waypoints[index+1];
      const surfaceLeg=waypoint.breathe && !waypoint.bank && (!next || (next.breathe && !next.bank));
      const cell=surfaceLeg ? bot.blockAt(destination,false) : null;
      const sourceY=cell?.name==='water' ? destination.y
        : /^(?:air|cave_air|void_air)$/.test(cell?.name ?? '') && bot.blockAt(destination.offset(0,-1,0),false)?.name==='water' ? destination.y-1 : null;
      const surface=sourceY!==null && before.y>=sourceY-.35 && before.y<=sourceY+1.35;
      const horizontal=Math.hypot(destination.x-before.x,destination.z-before.z);
      const passedSurface=surface && next && next.at[1]===waypoint.at[1] && horizontal<=.5
        && waterGeometry(bot).lateral(waypoint.at,next.at,before);
      if(!waypoint.bank && (dist<=.55 || passedSurface) && (!waypoint.breathe || reading.headWet===false)) {
        // Surface travel does not spend the planner's underwater air budget.
        // Verify a refill before the next submerged leg, not at every surface cell.
        if(waypoint.breathe && plan.waypoints[index+1]?.breathe===false && !remainingWaterBreathingMs(bot) && (reading.oxygen===null || reading.oxygen<20)) {
          breathStops++;const until=Math.min(deadline,Date.now()+3000);
          while(Date.now()<until) {
            checkAbort(ctx);const r=movementReadout(bot);if(r.headWet!==false || (r.bodyWet!==true && !swimWaterlineCell(bot)))break;
            if(r.oxygen!==null && r.oxygen>=20)break;
            await skillControl(bot,{skill:'control',mode:'water',keys:bot.entity.position.y<destination.y+.25?['jump']:[],
              durationMs:Math.min(200,until-Date.now())},ctx,{allowWaterline:true});
            pulses++;
          }
          const r=movementReadout(bot);
          if(r.headWet!==false || r.oxygen===null || r.oxygen<20) {reason='breathing_unconfirmed';break;}
        }
        index++;stalled=0;bestDistance=Infinity;continue;
      }
      const dx=destination.x-before.x,dz=destination.z-before.z;
      const desired=Math.atan2(-dx,-dz),delta=desired-(reading.yaw??0);
      const keys:Array<'forward'|'jump'>=[];
      const steer=horizontal>(surface ? .34 : .2);
      if(steer)keys.push('forward');
      const vy=bot.entity.velocity?.y ?? 0;
      // A short stroke and three ticks of vertical velocity lookahead damp
      // bobbing. Stay inside the same .8 final tolerance for either Y encoding.
      const lift=surface ? before.y+3*vy<sourceY+.42
        : destination.y-before.y>.18 || (waypoint.breathe && before.y<destination.y+.25);
      if(reading.bodyWet && (lift || (waypoint.breathe && reading.headWet===true)))keys.push('jump');
      // Vertical travel must not aim at tiny horizontal drift: atan2 around the
      // waypoint centre flips by pi while no horizontal input is even active.
      const durationMs=surface ? 100 : 200;
      try {
        await skillControl(bot,{skill:'control',mode:'water',keys,durationMs,
          ...(steer ? {yawDeg:Math.atan2(Math.sin(delta),Math.cos(delta))*180/Math.PI} : {})},ctx,
          {finishAtBank:waypoint.bank,allowWaterline:true});
      } catch (err) {
        const live = bot.entity?.position;
        const latestWorld = readWorldIdentity(bot);
        const sameWorld = worldDimensionOf(bot) === owner.dimension
          && latestWorld.key === swimWorld.key
          && latestWorld.revision === swimWorld.revision;
        const liveRead = movementReadout(bot);
        const tinyWaterCorrection = err instanceof SkillBlocked
          && err.source === 'server'
          && err.message.includes('服务端修正了位置')
          && sameWorld
          && !liveRead.vehicleAttached
          && (liveRead.bodyWet === true || swimWaterlineCell(bot) !== null)
          && !!live
          && live.distanceTo(before) < 1.8
          && buoyancyCorrections < 2;
        if (!tinyWaterCorrection) throw err;
        buoyancyCorrections++;
        await sleep(150);
        checkAbort(ctx);
        continue;
      }
      pulses++;
      if(bestDistance===Infinity)bestDistance=dist;
      const p=bot.entity.position, remaining=p.distanceTo(destination);
      // Small movements accumulate, but a current pushing the body back and
      // forth cannot make the same segment appear to progress indefinitely.
      if(bestDistance-remaining>=MIN_PROGRESS) {
        bestDistance=remaining;owner.progressAt=Date.now();stalled=0;
      } else stalled+=durationMs;
      if(stalled>=STALL_INPUT_MS) {
        const startCell=plan.waypoints[index-1]?.at ?? floorCell(plan.from);
        const sampledCell=floorCell(p);
        failedSegments.push({from:startCell,to:waypoint.at,position:{x:p.x,y:p.y,z:p.z},reason:'no_progress'});
        excludedEdges.add(edgeKey(startCell,waypoint.at));
        if(sampledCell.reduce((sum,value,axis)=>sum+Math.abs(value-waypoint.at[axis]!),0)===1)
          excludedEdges.add(edgeKey(sampledCell,waypoint.at));
        if(replans>=MAX_REPLANS) {reason='no_progress';break;}
        owner.surface=undefined;
        replans++;plan=await planSwim(bot,call.at,reserve,ctx.aborted,{seekBank:call.seekBank,forwardBank:call.forwardBank,excludedEdges});checkAbort(ctx);
        if(!plan.complete) {reason=plan.reason;break;}
        index=0;stalled=0;bestDistance=Infinity;
      }
    }
    checkAbort(ctx);
    if(call.seekBank && !reason && !(await stableDryFooting(bot,ctx)))reason='bank_footing_unconfirmed';
    const done=!reason && arrived();
    const result=save(done);
    if (!done) {
      const leftWater = reason === 'left_water_or_vehicle_changed' && !movementReadout(bot).vehicleAttached;
      throw new SkillBlocked(`水路尚未完成: ${reason??'arrival_unconfirmed'}${plan.rangeFailure?'；'+plan.rangeFailure.guidance:''}`,
        [JSON.stringify(result)], 'local', leftWater ? 'swim-left-water' : swimBlockCode(reason));
    }
    let boatHint = '';
    if (!call.seekBank && !movementReadout(bot).vehicleAttached && result.breathing.end.headWet === false) {
      const dist = Math.hypot(result.position.x - from.x, result.position.z - from.z);
      const boat = dist >= 16 ? bot.inventory?.items?.().find((i) => /_boat$|_raft$/.test(i.name) && i.count > 0) : undefined;
      if (boat) {
        boatHint = `（提示：背包已有 ${boat.name}，水面长距离移动建议直接 use item:${boat.name} 放船到身旁 2 格水面再 ride 划船，比持续游泳快得多）`;
      }
    }
    return `水路抵达${boatHint}。现场和回执已有坐标与进度，无新发现无需逐段记笔记；${JSON.stringify(result)}`;
  } catch(error) {
    reason??=ctx.aborted()?'cancelled':error instanceof Error?error.message:'operation_failed';save(false);throw error;
  } finally {
    if(owners.get(bot)===owner)owners.delete(bot);
    release?.();
  }
}
