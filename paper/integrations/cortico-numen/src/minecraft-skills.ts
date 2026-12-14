import { readFileSync } from 'node:fs';
import { SKILL_NAMES, parseSteps } from 'cortico/worlds/minecraft/skills.ts';
import { cellOnFace, rasterize, resolveAnchors, type Anchor, type Cell } from 'cortico/worlds/minecraft/geometry.ts';
import { readBlueprint } from './blueprint.ts';
import type { ToolDef } from 'cortico/core/types.ts';

const legacy = {
  goto: ['at dimension radius walkOnly room viaLadder', 'at:[x,y,z], optional radius 1..4 and walkOnly; dungeon: walkOnly:true, dimension and room:{site,runId,stage} from current own status. Ladder: single traverse step from a fresh ladder survey, including viaLadder and dimension, walkOnly:true, no radius or room'],
  eat: ['item', 'ordinary edible item or golden apple'],
  chat: ['text', 'plain in-game message'],
  stow: ['at item count', 'item and count; optional reachable chest coordinate, otherwise search nearby'],
  take: ['at item count', 'item and count; optional chest or completed workstation coordinate, otherwise search nearby chests'],
  fish: ['', 'cast once from your current dry shore'],
  collect: ['block count mature', 'exact visible block ID, count 1..4, optional mature for vanilla crops'],
} as const;
type Spec = {lua?: string; fields: string[]; usage: string};
const {extended} = JSON.parse(readFileSync(new URL('../toolkit/manifest.json', import.meta.url), 'utf8')) as {extended: Record<string, Spec>};
const forms: Record<string, Spec> = Object.fromEntries([
  ...Object.entries(legacy).map(([name,[fields,usage]]) => [name,{fields:fields ? fields.split(' ') : [],usage}]),
  ...Object.entries(extended),
]);
const coordinate = {type:'array',minItems:3,maxItems:3,items:{type:'integer'}};
const relativeGotoCoordinate = /^~(?:[+-]?[0-9]{1,8})?$/;
const field = (type: string, description = '') => ({type,description});
const strings = {type:'array',maxItems:8,items:{type:'string'}};
const requestId = {type:'string',pattern:'^[A-Za-z0-9_-]{8,48}$',description:'Original request ID, if known.'};
const properties: Record<string, unknown> = {
  skill: {type:'string',enum: SKILL_NAMES.filter(name => Object.hasOwn(forms,name))},
  at: {...coordinate,items:{type:['integer','string'],pattern:relativeGotoCoordinate.source}},
  radius:{type:'integer',minimum:1,maximum:4}, walkOnly:{type:'boolean'}, useNearbyTable:{type:'boolean'},
  room:{type:'object',required:['site','runId','stage'],additionalProperties:false,properties:{
    site:field('string'),runId:field('string'),stage:{type:'integer',minimum:1},
  }},
  viaLadder:coordinate, to:coordinate, grid:{type:'array',minItems:1,maxItems:3,items:{
    type:'array',minItems:1,maxItems:3,items:{type:['string','null']},
  }}, anchors:{type:'array',minItems:1,maxItems:16,items:coordinate},
  on:{type:'array',minItems:1,maxItems:16,items:{type:'object',required:['at','face'],additionalProperties:false,properties:{
    at:coordinate,face:{type:'string',enum:['up','down','north','south','east','west']},
  }}},
  hand:{type:'string',enum:['main','off']}, slot:{type:'string',enum:['head','chest','legs','feet']},
  direction:{type:'string',enum:['north','south','east','west']},
  shape:{type:'string',enum:['line','rect','triangle','arc','box']},
  fill:{type:'string',enum:['solid','outline','edges']}, mode:{type:'string',enum:['auto']},
  op:{type:'string',enum:['repair','combine','rename']}, where:strings, until:strings,
  ...Object.fromEntries(['count','distance','seconds','times','index','tolerance','stopAfter'].map(k=>[k,field('integer')])),
  ...Object.fromEntries(['dryRun','back','off','keep','confirm','skipConflicts','mature'].map(k=>[k,field('boolean')])),
  ...Object.fromEntries(['dimension','item','text','block','material','name','target','input','bottle','fuel','with','tool','blueprint'].map(k=>[k,field('string')])),
};

export const skillTools: Omit<ToolDef,'handler'>[] = [
  {
    name:'numen_do',
    description:'Run a sequence of real Minecraft skills on the owned Numen body. Wait for numen.skill_result or read the original ID with numen_queue. A failed or unverified step stops the remaining steps.',
    tags:['act'], barrierAfter:true,
    parameters:{type:'object',required:['steps'],additionalProperties:false,properties:{
      requestId,
      steps:{type:'array',minItems:1,maxItems:6,description:Object.entries(forms).map(([k,s])=>k+' '+s.usage).join('\n'),
        items:{type:'object',required:['skill'],additionalProperties:false,properties}},
    }},
  },
  {
    name:'numen_queue',
    description:'Read the active or most recent Minecraft skill sequence, or look up a specific original request and every recorded step.',
    tags:['read'], parameters:{type:'object',additionalProperties:false,properties:{requestId}},
  },
];

function exact(anchor: Anchor): Cell {
  if (!anchor.every(v => typeof v === 'number' && Number.isSafeInteger(v) && Math.abs(v)<=30_000_000)) {
    throw new Error('Use absolute integer block coordinates.');
  }
  const p = resolveAnchors([anchor],{x:0,y:0,z:0});
  if ('error' in p) throw new Error(p.error);
  return p[0];
}

function bounded(cells: Cell[]) {
  if (!cells.length || cells.length>64) throw new Error('Use a plan of 1 to 64 cells.');
  return cells.map(p=>[p.x,p.y,p.z]);
}

function resolveCells(step: Extract<ReturnType<typeof parsedStep>,{skill:'build'|'excavate'|'probe'}>) {
  if ('on' in step) return bounded(step.on.map(({at,face})=>cellOnFace(exact(at),face)));
  if (!('anchors' in step)) throw new Error('This hosted body uses shape anchors or explicit faces for construction.');
  const points=step.anchors.map(exact);
  if (!step.shape) return bounded(points);
  for (const axis of ['x','y','z'] as const) {
    const values=points.map(p=>p[axis]);
    if (Math.max(...values)-Math.min(...values)>16) throw new Error('Split shapes that span over sixteen blocks on an axis.');
  }
  const cells=rasterize(step.shape,points,step.fill);
  if ('error' in cells) throw new Error(cells.error);
  return bounded(cells);
}

function parsedStep(raw: Record<string,unknown>, index: number) {
  const skill=String(raw.skill);
  const spec=Object.hasOwn(forms,skill) ? forms[skill] : undefined;
  if (!spec) throw new Error('Step '+index+': unsupported skill. Use the supported forms in numen_do.');
  const unexpected=Object.keys(raw).filter(k=>k!=='skill' && !spec.fields.includes(k));
  if (unexpected.length) throw new Error('Step '+index+': unsupported options '+unexpected.join(', ')+'. '+spec.usage);
  const core={...raw};
  if (skill==='goto') {
    delete core.radius; delete core.walkOnly; delete core.room; delete core.viaLadder;
  }
  if (skill==='stow') delete core.at;
  if (skill==='follow') delete core.seconds;
  if (skill==='craft') delete core.useNearbyTable;
  // Upstream release syntax omits target on release. The hosted body cannot list
  // its leads, so release must explicitly name the observed animal.
  if (skill==='lead' && core.off===true) {
    if (core.to!==undefined || core.keep!==undefined || core.tolerance!==undefined) {
      throw new Error('lead off:true requires target only.');
    }
    return {skill:'lead' as const,off:true as const,target:typeof core.target==='string' ? core.target : undefined};
  }
  const result=parseSteps([core]);
  if ('error' in result) throw new Error('Step '+index+': '+result.error);
  if (result.notes?.some(note=>note.kind==='dropped')) throw new Error('Step '+index+': one of the options applies to a different form of this skill.');
  return result.steps[0];
}

export function prepareSkills(input: unknown, blueprintDirectory?: string) {
  if (!Array.isArray(input) || !input.length || input.length>6) throw new Error('Provide one to six skill steps.');
  return input.map((raw:unknown,i)=>{
    if (!raw || typeof raw!=='object' || Array.isArray(raw)) throw new Error('Each step is an object with a skill.');
    const value=raw as Record<string,unknown>;
    const step=parsedStep(value,i+1);
    if (step.skill==='goto') {
      if (step.groundY || !step.at.every(component => typeof component==='number'
        ? Number.isSafeInteger(component) && Math.abs(component)<=30_000_000
        : relativeGotoCoordinate.test(component) && Math.abs(Number(component.slice(1)))<=30_000_000)) {
        throw new Error('Step '+(i+1)+': give goto at:[x,y,z] using bounded integer or relative (~, ~3, ~-3) components.');
      }
      if (value.radius!==undefined && (typeof value.radius!=='number' || !Number.isInteger(value.radius) || value.radius<1 || value.radius>4)) {
        throw new Error('Step '+(i+1)+': goto radius must be an integer from 1 to 4.');
      }
      if (value.walkOnly!==undefined && typeof value.walkOnly!=='boolean') {
        throw new Error('Step '+(i+1)+': goto walkOnly must be true or false.');
      }
      if (value.room!==undefined && (value.walkOnly!==true || !step.dimension || !value.room || typeof value.room!=='object' || Array.isArray(value.room))) {
        throw new Error('Step '+(i+1)+': room goto needs current room, dimension and walkOnly:true.');
      }
      if (value.viaLadder!==undefined) {
        if (input.length!==1 || !step.dimension || value.radius!==undefined || value.room!==undefined ||
            value.walkOnly!==true || !step.at.every(v=>typeof v==='number') ||
            !Array.isArray(value.viaLadder) || value.viaLadder.length!==3 ||
            !value.viaLadder.every(v=>Number.isSafeInteger(v) && Math.abs(v)<=30_000_000)) {
          throw new Error('Use the single walkOnly traverse step from a fresh ladder survey.');
        }
        return {...step,viaLadder:value.viaLadder,walkOnly:true};
      }
      return {...step,...(value.radius===undefined ? {} : {radius:value.radius}),
        ...(value.walkOnly===undefined ? {} : {walkOnly:value.walkOnly}),
        ...(value.room===undefined ? {} : {room:value.room})};
    }
    if (step.skill==='follow' && value.seconds!==undefined) return {...step,seconds:value.seconds};
    if (step.skill==='craft' && value.useNearbyTable!==undefined) {
      if (typeof value.useNearbyTable!=='boolean' || !('item' in step)) {
        throw new Error('Step '+(i+1)+': useNearbyTable must be true or false and needs an exact recipe ID.');
      }
      return {...step,useNearbyTable:value.useNearbyTable};
    }
    if (step.skill==='use' && value.times!==undefined) return {...step,times:value.times};
    if (step.skill==='stow' && value.at!==undefined) {
      const parsed=parseSteps([{skill:'use',at:value.at}]);
      if ('error' in parsed) throw new Error('Step '+(i+1)+': stow requires at:[x,y,z] for the exact chest.');
      const use=parsed.steps[0];
      if (use.skill!=='use' || !use.at) throw new Error('stow requires at:[x,y,z] for the exact chest.');
      const p=exact(use.at);
      return {...step,at:[p.x,p.y,p.z]};
    }
    if (step.skill==='build' && 'blueprint' in step) {
      if (!step.at) throw new Error('Give the blueprint origin at:[x,y,z].');
      return {...step,...readBlueprint(blueprintDirectory,step.blueprint,exact(step.at),step.stopAfter)};
    }
    if (step.skill==='build' || step.skill==='excavate' || step.skill==='probe') {
      if (step.skill==='build' && 'anchors' in step && step.anchors.length===1 && !step.shape && !step.dryRun) return step;
      return {...step,resolvedCells:resolveCells(step)};
    }
    return step;
  });
}
