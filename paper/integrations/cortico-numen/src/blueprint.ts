import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isAbsolute, join } from 'node:path';
import { blockIdOf, forEachCell, isAirState, isStructureVoidState, normalizeBlueprint } from 'cortico/worlds/minecraft/blueprint.ts';
import type { Cell } from 'cortico/worlds/minecraft/geometry.ts';

export function readBlueprint(directory: string | undefined, key: string, origin: Cell, stopAfter?: number) {
  const root=directory || fileURLToPath(new URL('../toolkit/blueprints/',import.meta.url));
  if (!isAbsolute(root)) throw new Error('The configured blueprint directory must be absolute.');
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(key)) throw new Error('Use a registered blueprint key, e.g. courtyard.');
  const file=join(root,key+'.json');
  const info=lstatSync(file,{throwIfNoEntry:false});
  if (!info?.isFile() || info.size>64*1024) throw new Error('No bounded blueprint matching that key is registered.');
  const blueprint=normalizeBlueprint(JSON.parse(readFileSync(file,'utf8')));
  if (blueprint.size_xyz.some(length=>length>16)) throw new Error('Split the blueprint into sections of at most sixteen blocks per side.');
  const cells:number[][]=[];
  const materials:string[]=[];
  forEachCell(blueprint,(x,y,z,state)=>{
    if ((stopAfter!==undefined && y>stopAfter) || isAirState(state) || isStructureVoidState(state)) return;
    if (state!==blockIdOf(state)) throw new Error('Use plain block IDs in hosted blueprints. Block-state-specific placement is unavailable.');
    cells.push([origin.x+x,origin.y+y,origin.z+z]);
    materials.push(state);
  });
  if (!cells.length || cells.length>64) throw new Error('Use a blueprint section with 1 to 64 non-air cells.');
  return {resolvedCells:cells,cellMaterials:materials,blueprintSha256:readBlueprintDigest(cells,materials,blueprint.site_mode)};
}

function readBlueprintDigest(cells:number[][],materials:string[],site:string) {
  return createHash('sha256').update(JSON.stringify({cells,materials,site})).digest('hex');
}
