import { isAirState } from './blueprint.ts';
import type { BlueprintSite } from './skill-context.ts';

const clear = (state?:string) => !!state && (isAirState(state) || /_(?:door|fence_gate)(?:\[|$)/u.test(state));

/** Narrow, two-high exterior opening, framed on both sides. Do not infer
 * doors from a single empty column, an unbound plan or an interior window. */
export function plannedEntry(site: BlueprintSite, x:number, y:number, z:number) {
  const {size_xyz:[w,,d],layers}=site.blueprint;
  const solid=(a:number,b:number,c:number)=>{
    const state=layers[b]?.[c]?.[a];
    return !!state && !clear(state);
  };
  if(!solid(x,y-1,z) || !solid(x,y+2,z) || !clear(layers[y]?.[z]?.[x]) || !clear(layers[y+1]?.[z]?.[x]))return;
  const jamb=(a:number,b:number)=>solid(a,y,b)&&solid(a,y+1,b);
  if(Math.min(z,d-1-z)<=2 && jamb(x-1,z)&&jamb(x+1,z))return 'z';
  if(Math.min(x,w-1-x)<=2 && jamb(x,z-1)&&jamb(x,z+1))return 'x';
}

/** Applied only to manual solid infill, including the first step on either
 * side. Explicitly designed blocks, floors, doors and gates stay available. */
export function blocksPlannedEntry(site:BlueprintSite, cell:{x:number;y:number;z:number}) {
  if(!site.anchor||!site.blueprint?.layers)return false;
  const [ax,ay,az]=site.anchor;
  const x=cell.x-ax,y=cell.y-ay,z=cell.z-az;
  if(!clear(site.blueprint.layers[y]?.[z]?.[x]))return false;
  for (const h of [y,y-1]) {
    if(plannedEntry(site,x,h,z))return true;
    for(const offset of [-1,1]){
      if(plannedEntry(site,x+offset,h,z)==='x'||plannedEntry(site,x,h,z+offset)==='z')return true;
    }
  }
  return false;
}
