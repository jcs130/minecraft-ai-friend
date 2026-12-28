import type { PositionXYZ } from './blueprint.ts';
import type { LandscapeTerrainSampler } from './blueprint-landscape.ts';
import { MinHeap } from './blueprint-road-astar.ts';
import { pathClearance } from './path-proof.ts';

type Site = { at: PositionXYZ; fill: number; jump: boolean };
type Node = { site: Site; prev: number; cost: number };
export type TrailPlan = { path: PositionXYZ[]; missing: PositionXYZ[]; cells: PositionXYZ[] };
const ground = new Set([
  'dirt','grass_block','coarse_dirt','rooted_dirt','podzol','muddy_mangrove_roots','gravel','sand','red_sand',
  'stone','deepslate','andesite','granite','diorite','tuff','calcite','clay','terracotta','red_sandstone',
  'sandstone','basalt','netherrack','end_stone','mycelium','moss_block',
]);
const air = (s:string|null) => s==='air'||s==='void_air'||s==='cave_air';
const free = (s:string|null) => air(s)||s==='short_grass'||s==='fern'||s==='leaf_litter';
const dirs = [[1,0],[-1,0],[0,1],[0,-1]] as const;
const same = (a:PositionXYZ,b:PositionXYZ) => a.every((n,i)=>n===b[i]);
const key = (p:PositionXYZ)=>p.join(',');

/**
 * One-cell paved trail. Search the actual 3-D walk surface, never the top
 * of a column. Exact endpoints, no diagonal gap, no clipping an obstacle
 * after planning. Only extend a dry natural surface by up to two blocks
 * of foundation. Unknown, roofs, station cells and claims are barriers.
 * This produces a proposal, never a placement receipt or a goal proof.
 */
export function routePavedTrail(start:PositionXYZ, end:PositionXYZ, material:string,
  sampler:LandscapeTerrainSampler):TrailPlan|{error:string} {
  const read=sampler.blockNameAt;
  if (!read) return {error:'铺路需要已加载地形，请到端点附近核实环境'};
  if (Math.abs(start[1]-end[1])>48 || ![...start,...end].every(Number.isSafeInteger) ||
      Math.abs(start[0]-end[0])>48 || Math.abs(start[2]-end[2])>48 || same(start,end))
    return {error:'两端应是不同的整数路面坐标，单轴超过 48 格请分段规划'};
  const memo=new Map<string,string|null>();
  function block(x:number,y:number,z:number) {
    const k=x+','+y+','+z;
    if (memo.has(k)) return memo.get(k)!;
    const n=read!(x,y,z)?.replace(/^minecraft:/,'')??null;
    memo.set(k,n);
    return n;
  }
  const tested=new Map<string,Site|null>();
  function inspect(at:PositionXYZ):Site|null {
    const [x,y,z]=at;
    const k=key(at);
    if (tested.has(k)) return tested.get(k)!;
    tested.set(k,null);
    const n=block(x,y,z);
    if (n!==material&&!free(n)) return null;
    if (!pathClearance(block(x,y+1,z))||!pathClearance(block(x,y+2,z))) return null;
    let fill=0;
    if (n!==material) {
      for (let d=1;d<=3;d++) {
        const below=block(x,y-d,z);
        if (below===material || (below&&ground.has(below))) {fill=d; break;}
        if (!free(below)) return null;
      }
      if (!fill) return null;
    }
    if (sampler.boundSites?.some(s=>x>=s.min[0]&&x<=s.max[0]&&z>=s.min[2]&&z<=s.max[2]&&
      y+2>=s.min[1]&&y-fill<=s.max[1])) return null;
    const hit={at,fill,jump:pathClearance(block(x,y+3,z))};
    tested.set(k,hit);
    return hit;
  }
  const first=inspect(start), last=inspect(end);
  if (!first||!last) {
    const p=!first?start:end;
    const [x,y,z]=p;
    const options=[1,-1,2,-2].map(d=>inspect([x,y+d,z])).filter(Boolean);
    return {error:(!first?'起':'终')+'点路面 ['+key(p)+'] 无安全支撑、占格、未知或在保护范围。'+
      (options.length?'可核实邻近路面 ['+key(options[0]!.at)+']，原端点未移动。':'先核对实际地面上方空位及两格净空。')};
  }
  const h=([x,y,z]:PositionXYZ)=>Math.max(Math.abs(end[0]-x)+Math.abs(end[2]-z),Math.abs(end[1]-y));
  const nodes:Node[]=[{site:first,prev:-1,cost:0}];
  const best=new Map<string,number>([[key(start),0]]);
  const open=new MinHeap();
  open.push({idx:0,f:h(start)});
  let closest=start;
  const low=start.map((n,i)=>Math.min(n,end[i]!)-7);
  const high=start.map((n,i)=>Math.max(n,end[i]!)+7);
  // One bounded local search. Refuse partial plans instead of joining
  // disconnected strips or producing a floating fallback.
  while (open.size && tested.size<12000) {
    const {idx}=open.pop()!;
    const {site,prev,cost}=nodes[idx]!;
    const p=site.at;
    if (best.get(key(p))!==idx) continue;
    if (h(p)<h(closest)) closest=p;
    if (same(p,end)) {
      const path:PositionXYZ[]=[],cells:PositionXYZ[]=[],missing:PositionXYZ[]=[];
      const used=new Set<string>();
      for (let i=idx;i>=0;i=nodes[i]!.prev) {
        const {at,fill}=nodes[i]!.site;
        const [x,y,z]=at;
        const col=x+','+z;
        if (used.has(col)) return {error:'回头弯占用同一立柱，请在坡外另选转折点分段'};
        used.add(col);
        path.unshift(at);
        for(let d=0;d<Math.max(1,fill);d++) {
          const pos:PositionXYZ=[x,y-d,z];
          cells.unshift(pos);
          if (fill) missing.unshift(pos);
        }
      }
      return {path,cells,missing};
    }
    const before=nodes[prev]?.site.at;
    for (const [dx,dz] of dirs) for (const dy of [0,1,-1]) {
      if (dy>0&&!site.jump) continue;
      const q:PositionXYZ=[p[0]+dx,p[1]+dy,p[2]+dz];
      if (q.some((v,i)=>v<low[i]!||v>high[i]!) || (before&&before[0]===q[0]&&before[2]===q[2])) continue;
      const k=key(q), prior=best.get(k);
      if (prior!=null&&nodes[prior]!.cost<=cost+1) continue;
      const next=inspect(q);
      if (!next|| (dy<0&&!next.jump)) continue;
      const turn=before&&(p[0]-before[0]!==dx||p[2]-before[2]!==dz);
      const g=cost+1+(turn?0.26:0)+(dy?0.35:0)+(next.fill?0.5+(next.fill-1)*2:0);
      if (prior!=null&&nodes[prior]!.cost<=g) continue;
      const i=nodes.push({site:next,prev:idx,cost:g})-1;
      best.set(k,i);
      open.push({idx:i,f:g+h(q)});
    }
  }
  return {error:'未算通，未生成断路。起点侧可规划至 ['+key(closest)+'] 附近，核实两格净空与承托，选侧坡折返或分段。'};
}
