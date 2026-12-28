import type { MinecraftGoal } from './goal-board.ts';

type Cell = [number,number,number];
type Peek = (at: Cell) => string | null;
const directions = [[1,0],[-1,0],[0,1],[0,-1]] as const;
const indoors = /(?:庇护所|避难所|小屋|木屋|房子|住所|\b(?:shelter|cabin|(?:tree|farm)?house)\b)/iu;
const open = (n:string|null) => !!n && /^(?:(?:cave_|void_)?air|(?:soul_)?(?:wall_)?torch|short_grass|carpet|[a-z_]+_carpet)$/u.test(n);
const door = (n:string|null) => !!n && n.endsWith('_door');
const solid = (n:string|null) => !!n && !open(n) && !door(n) && !/(?:water|lava|leaves|fence|sign|lantern|sand_layer|ladder|trapdoor|sapling|vine|grass|flower|snow|tall_grass|fire|cactus|scaffolding|glass_pane)$/u.test(n);

// A destination is not a deliverable. Bind the construction verb and
// its object in ONE declared action. "自建" is an adjective in a place
// name, but can also start an instruction to build a new shelter.
const shelterNames = new RegExp(indoors.source, 'giu');
const buildVerb = /(?:搭|造|建|盖|修好|完工|修复|\b(?:build|rebuild|finish|construct|expand)\b)/giu;
function buildsShelter(text: string): boolean {
  for (const part of text.split(/[。；;，,\n]/u)) {
    const clause = part.trim().replace(/已建(?:成|好)?的|已搭好的|self[- ]built|newly built/giu, '')
      .replace(/自建/gu, (word, offset) => offset === 0 && !/(?:复查|查验|核查|核验|附近|旁|侧|周边|入口|门口)/u.test(part) ? word : '');
    for (const match of clause.matchAll(shelterNames)) {
      const left = clause.slice(0, match.index), right = clause.slice(left.length + match[0].length);
      if (/^\s*(?:的)?(?:已|需|待|要|重新|继续|即将)?(?:竣工|完工|搭好|建成|建好|盖好|扩建|重建|修好|建造|验收通过)/u.test(right)) return true;
      const verb = [...left.matchAll(buildVerb)].at(-1);
      if (!verb) continue;
      const between = left.slice(verb.index! + verb[0].length);
      if (/(?:道路|小路|小径|路面|桥|通往|前往|连到|从|到达|通向|回到|至|不含|\b(?:path|road|bridge|to|from|near)\b)/iu.test(between)) continue;
      if (/^\s*(?:的)?(?:附近|旁|周边|周围|外的|[东南西北]侧|方向)/u.test(right)) continue;
      return true;
    }
  }
  return false;
}

/** Conservative check for a newly built, unbound small shelter. Never infer
 * interior clearance from the amount of material spent or from a map label. */
export function claimsShelter(goal: MinecraftGoal, step?: string): boolean {
  if (goal.blueprint || /^(?:exploration|explore|gather|探索|采集)$/iu.test(goal.kind ?? '')) return false;
  const title = goal.text + (goal.kind === 'build' && goal.target ? ' ' + goal.target : '');
  const work = goal.plan?.steps ?? [];
  if (!buildsShelter(title) && !work.some(s => buildsShelter(s.do))) return false;
  if (/(?:选址|备料|设计|只做|只建|只搭|仅做|仅建|拆除|拆掉|拆改|寻找|找一处|材料清单|规划图)/u.test(goal.text)
    && !/(?:建成|完工|盖好|搭好|交付)/u.test(goal.text)) return false;
  if (step !== undefined) return indoors.test(step) && /(?:建成|搭好|建好|盖好|搭完|竣工|完工|完成|验收通过|搭了|built|finished)/iu.test(step)
    && !/(?:地基|备料|选址|设计|图纸)/u.test(step);
  return true;
}

export function shelterIssue(cells: Cell[], peek: Peek, requireLight: boolean): string | null {
  if (!cells.length) return '没有本目标在当前世界的施工记录。核对地点和实际施工，已有建筑请绑定蓝图或改为查验目标。';
  const [cx,,cz]=cells[0]!;
  // Ignore remote work sites. Prefer the connected footprint of the latest construction.
  const columns = new Set(cells.filter(([x,,z])=>Math.abs(x-cx)<=16 && Math.abs(z-cz)<=16).map(([x,,z])=>x+','+z));
  const site = new Set([cx+','+cz]);
  for (const col of site) {
    const [x,z]=col.split(',').map(Number);
    for (const [dx,dz] of directions) {
      const k=(x+dx)+','+(z+dz);
      if (columns.has(k)) site.add(k);
    }
  }
  const near=cells.filter(([x,,z])=>site.has(x+','+z));
  const xs=near.map(c=>c[0]), zs=near.map(c=>c[2]);
  const x0=Math.min(...xs), x1=Math.max(...xs), z0=Math.min(...zs), z1=Math.max(...zs);
  const size=(x1-x0+1)+'×'+(z1-z0+1);
  const why='本次自建范围 '+size+'。';
  if (x1-x0<2 || z1-z0<2) return why+'尚无可核实的室内空间。请补齐房体或绑定整栋蓝图。';
  const cache=new Map<string,string|null>();
  const read=(x:number,y:number,z:number)=>{
    const key=[x,y,z].join(',');
    if (!cache.has(key)) cache.set(key,peek([x,y,z]));
    return cache.get(key) ?? null;
  };
  const inside=(x:number,z:number)=>x>x0 && x<x1 && z>z0 && z<z1;
  let clearance=false, covered=false, entrance=false, completeRoof=false;
  const minY=Math.min(...near.map(c=>c[1]));
  const highest=Math.max(...near.map(c=>c[1]));
  for(const y of [minY+1,minY,minY+2]) {
    if (y+1>highest) continue;
    const walkable=(x:number,z:number)=>{
      const feet=read(x,y,z),head=read(x,y+1,z);
      return solid(read(x,y-1,z)) && ((open(feet)&&open(head)) || (door(feet)&&feet===head));
    };
    const todo: Array<[number,number]> = [];
    const seen=new Set<string>();
    for(let x=x0+1;x<x1;x++) for(let z=z0+1;z<z1;z++){
      if(!walkable(x,z) || door(read(x,y,z))) continue;
      clearance=true;
      for(let dy=2;dy<=6;dy++) {
        const top=read(x,y+dy,z);
        if (!top) break;
        if (!solid(top)) continue;
        covered=true;
        todo.push([x,z]);
        break;
      }
    }
    const roofed = new Set(todo.map(p => p.join(',')));
    // Assess each covered room independently; light in another sealed room is not evidence.
    for (const start of todo) {
      if (seen.has(start.join(','))) continue;
      const path = [start];
      seen.add(start.join(','));
      let exit=false;
      let lit=false, gap=false;
      // Walk out through a two-high passage or a real door, never through solid walls.
      for(const [x,z] of path) {
        if (!inside(x,z)) continue;
        if (!roofed.has([x,z].join(',')) && !door(read(x,y,z))) gap=true;
        for (const [dx,dz] of directions) {
          const a=x+dx,b=z+dz,k=a+','+b;
          if (seen.has(k) || !walkable(a,b)) continue;
          if(!inside(a,b)) {
            if(walkable(a+dx,b+dz)) exit=true;
          } else {seen.add(k);path.push([a,b]);}
        }
        for(let dy=0;dy<=3;dy++) if(/(?:torch|lantern|glowstone|shroomlight)$/.test(read(x,y+dy,z)??'')) lit=true;
      }
      if (gap) continue;
      completeRoof=true;
      if (exit && (!requireLight || lit)) return null;
      if (exit) entrance=true;
    }
  }
  if (entrance) return why+'未核实室内照明，屋外的火把不作数。';
  return why+(!clearance?'未核实两格高的可站净空，墙只围外圈，不要填实内层。':!covered || !completeRoof?'未核实室内上方有完整屋顶。':'未核实通向屋外的两格高入口。')+'靠近现场复查；不明格不算完成。';
}
