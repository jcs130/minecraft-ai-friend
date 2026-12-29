import type { PositionXYZ } from './blueprint.ts';
import type { CheckCell, CheckResult } from './check.ts';

/** Both ends are surface blocks, not the coordinates of a player's feet. */
export interface PathProbe {
  source: 'path';
  at: PositionXYZ;
  to: PositionXYZ;
  is: string;
  dimension: string;
  minCells: number;
  walk?: true;
}

type Cell = CheckCell & { cube?: boolean };
type Reader = (x: number, y: number, z: number) => Cell | null;
type Surface = { at: PositionXYZ; material: string; jump: boolean };
const key = (p: PositionXYZ) => p.join(',');
const steps = [[1,0],[-1,0],[0,1],[0,-1]] as const;
const walkLifetime=15*60_000;
// Clearance is different from permission to replace a block. Keep markers
// intact. "Not solid" alone would also admit water, fire and tripwire.
export function pathClearance(state: string | null): boolean {
  return !!state && !state.includes('waterlogged=true') &&
    /^(?:minecraft:)?(?:air|void_air|cave_air|(?:soul_)?(?:wall_)?torch|short_grass|fern|leaf_litter)(?:\[[^\]]*\])?$/.test(state);
}
const clear = (c: Cell) => c.solid === false && pathClearance(c.state);
const near = (a: PositionXYZ, b: PositionXYZ, r: number) => a.every((n,i)=>Math.abs(n-b[i]!)<=r);

/** A solid support plus two passable cells. A step up also needs jumping room
 * above the lower cell. Reject partial/hazardous surfaces conservatively. */
function surface(at: PositionXYZ, material: string, read: Reader): Surface | null | false {
  const [x,y,z] = at;
  const floor = read(x,y,z);
  if (!floor) return null;
  if (!floor.solid || floor.cube === false || floor.state.split('[')[0]!.replace(/^minecraft:/,'') !== material ||
      /waterlogged=true/.test(floor.state) || /^(?:magma_block|cactus|campfire|soul_campfire|powder_snow)$/.test(material)) return false;
  for (let i=1; i<=2; i++) {
    const cell=read(x,y+i,z);
    if (!cell) return null;
    if (!clear(cell)) return false;
  }
  const top=read(x,y+3,z);
  return { at, material, jump: !!top && clear(top) };
}

function adjacent(at: PositionXYZ, visit: (p:PositionXYZ)=>void) {
  for (const [dx,dz] of steps) for (const dy of [0,1,-1]) visit([at[0]+dx,at[1]+dy,at[2]+dz]);
}

/** Positive witness cache. Discovery only sees visible cells. The optional
 * equality check can invalidate an already seen surface in loaded chunks,
 * never discover, repair or reveal a hidden block. No stale/offline pass. */
export class PathSurvey {
  private scope = '';
  private seen = new Map<string, Surface>();

  private walks: {material:string; keys:string[]; at:number}[]=[];
  private switchScope(scope:string) {
    this.scope=scope;
    this.seen.clear();
    this.walks=[];
  }

  /** Called only after the ground controller observed every consecutive
   * landing. No pathfinder "arrived", position sample pair or plan is proof. */
  recordWalk(scope:string, cells:PositionXYZ[], material:string, read:Reader, now=Date.now()) {
    if (!scope || cells.length<2 || cells.length>128 || !Number.isFinite(now)) return;
    if (scope!==this.scope) this.switchScope(scope);
    const landed: Surface[]=[];
    for (const p of cells) {
      const s=surface(p,material,read);
      if (!s) return;
      const prev=landed.at(-1);
      if (prev && (Math.abs(prev.at[0]-p[0])+Math.abs(prev.at[2]-p[2])!==1 ||
          Math.abs(prev.at[1]-p[1])>1 || (prev.at[1]<p[1]&&!prev.jump) || (prev.at[1]>p[1]&&!s.jump))) return;
      landed.push(s);
    }
    for (const s of landed) {
      this.seen.delete(key(s.at));
      this.seen.set(key(s.at),s);
    }
    this.walks=[{material,keys:cells.map(key),at:now},...this.walks].slice(0,4);
    while (this.seen.size>768) this.seen.delete(this.seen.keys().next().value!);
  }

  /**
   * Read-only projection for handoff and recovery before a manual prerequisite
   * is settled. Only recheck previously landed cells; never discover or credit
   * a cell here. A separate verify() still checks the shortest span and all
   * live conditions before work can count.
   */
  recentWalk(probe:PathProbe, scope:string, read:Reader, now=Date.now()): string|undefined {
    if (!probe.walk || !scope || scope!==this.scope || !Number.isFinite(now)) return;
    const start=key(probe.at), end=key(probe.to);
    for (const w of this.walks) {
      if (w.material!==probe.is || now<w.at || now-w.at>=walkLifetime ||
          w.keys[0]!==start || w.keys.at(-1)!==end || w.keys.length<probe.minCells) continue;
      if (w.keys.every(k=>{
        const s=this.seen.get(k);
        return s && s.material===w.material && surfaceUnchanged(read,s.at,s.material,s.jump);
      })) return '已有同向实走 '+w.keys.length+' 格回执，铺面复核未变。无需重走、重铺；按顺序核对其余步骤。';
    }
  }

  verify(probe: PathProbe, scope: string, foot: PositionXYZ, visible: Reader,
    unchanged?: (p: PositionXYZ, material: string, jump: boolean)=>boolean): CheckResult {
    if (!scope || scope !== this.scope || !unchanged) {
      this.switchScope(scope);
    }
    const {at,to,is}=probe;
    const start=key(at), end=key(to);
    const known=new Map<string,Surface>();
    for (const [k,s] of this.seen) {
      if (s.material !== is) continue;
      if (!unchanged?.(s.at,is,s.jump)) this.seen.delete(k);
      else known.set(k,s);
    }
    // Bounded flood from visible anchors and the current survey position.
    // Walk a long or winding road in sections, without scanning a cuboid.
    const sampled=new Set<string>();
    const invalid=new Set<string>();
    const queue:PositionXYZ[]=[];
    const take=(p:PositionXYZ) => {
      const k=key(p);
      if (sampled.has(k) || sampled.size>=192 || !near(p,foot,16)) return;
      sampled.add(k);
      const hit=surface(p,is,visible);
      if (hit===false) {
        invalid.add(k);
        known.delete(k);
        this.seen.delete(k);
      } else if (hit) {
        const prior=known.get(k);
        if (prior?.jump) hit.jump=true; // unchanged() verified the extra headroom
        known.set(k,hit);
        this.seen.set(k,hit);
      }
      if (known.has(k)) queue.push(p);
    };
    take(at);
    take(to);
    take(foot);
    adjacent(foot,take);
    for (const [dx,dz] of steps) for (const dy of [0,1,-1,2,-2])
      take([foot[0]+2*dx,foot[1]+dy,foot[2]+2*dz]);
    for (let i=0; i<queue.length && sampled.size<192; i++) adjacent(queue[i]!, take);
    while (this.seen.size>768) this.seen.delete(this.seen.keys().next().value!);

    // Never revive an earlier walk after a material, clearance or connection
    // change. A recent traversal is stronger than two endpoint sightings.
    const now=Date.now();
    this.walks=this.walks.filter(w=>w.at<=now && now-w.at<walkLifetime &&
      (w.material!==is||w.keys.every(k=>known.has(k)&&!invalid.has(k))));
    const walked=probe.walk && this.walks.some(w=>w.material===is &&
      w.keys[0]===start && w.keys.at(-1)===end);
    const prefix=is+' 路面 '+start+' → '+end+'：';
    const blocked=invalid.has(start) ? start : invalid.has(end) ? end : null;
    if (blocked) return {verdict:'bad',text:prefix+blocked+' 处铺材或两格净空不符'};
    if (!known.has(start)) return {verdict:'unknown',text:prefix+'先到起点核实铺材和净空'};
    const reached=new Map([[start,1]]);
    const todo=[at];
    let closest=at, distance=Infinity;
    for (let i=0; i<todo.length; i++) {
      const pos=todo[i]!, current=known.get(key(pos))!, n=reached.get(key(pos))!;
      if (key(pos)===end) return n<probe.minCells
        ? {verdict:'bad',text:prefix+'最短路仅 '+n+' 格，要求至少 '+probe.minCells+' 格'}
        : probe.walk&&!walked
          ? {verdict:'unknown',text:prefix+'铺面已通，但没有同向全程踩格证据。站到起点后用 follow_route {blueprint:已绑定窄路键,to:终点路面}。'}
          : {verdict:'ok', text:prefix+'连通 '+n+' 格，逐格净空与高差通过'+(walked?'，已沿铺面走完全程':'')};
      const d=Math.hypot(to[0]-pos[0],to[1]-pos[1],to[2]-pos[2]);
      if (d<distance) {distance=d; closest=pos;}
      adjacent(pos,p=>{
        const k=key(p), next=known.get(k);
        if (!next || reached.has(k) || (p[1]>pos[1] && !current.jump) || (p[1]<pos[1] && !next.jump)) return;
        reached.set(k,n+1);
        todo.push(p);
      });
    }
    return {verdict:'unknown',text:prefix+'从起点连到 '+key(closest)+'，尚未证实全通。沿路核查断点，邻格高差≤1，上坡低端留三格净空'};
  }
}

export function surfaceUnchanged(read: Reader, at:PositionXYZ, material:string, jump:boolean): boolean {
  const cell=surface(at,material,read);
  return !!cell && (!jump || cell.jump);
}
