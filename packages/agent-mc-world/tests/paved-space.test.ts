import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bot } from 'mineflayer';
import { expect, it } from 'vitest';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { BlueprintBook } from '../core/blueprint-book.ts';
import { boundPavingLength, installPavedSpace, matchingPavement, matchesPavement, pavedRepairIssue, pavingConflict } from '../core/paved-space.ts';
import type { PathProbe } from '../core/path-proof.ts';
import type { BlueprintSite } from '../core/skill-context.ts';

const m='cobblestone', a='structure_void';
function fixture(){
  const bot={} as Bot;
  const path:PathProbe={source:'path',at:[0,60,0],to:[2,61,0],minCells:3,is:m,dimension:'sandbox:ridge'};
  const site={key:'lane',anchor:[0,60,0],versionId:'v1',startedAt:22,
    blueprint:{site_mode:'retrofit',size_xyz:[3,2,1],layers:[[[m,m,a]],[[a,m,m]]]}} as BlueprintSite;
  const desk={keys:()=>['lane'],get:()=>site};
  const check=(op:'break'|'place', x:number,y:number,b=m,z=0)=>pavingConflict(bot,op,{x,y,z},b);
  return {bot,site,desk,check,path};
}

it('protects only paving, specified supports, headroom and the low side of a jump',()=>{
  const {bot,site,desk,check}=fixture();
  site.pavedTrail=true;
  installPavedSpace(bot,()=>({desk,paths:[]}));
  expect(check('break',0,60)).toContain('保留');
  expect(check('break',1,60)).toContain('支撑');
  expect(check('break',2,60)).toBeUndefined();
  expect(check('break',0,61,'crafting_table')).toBeUndefined();
  expect(check('place',1,61)).toBeUndefined();
  expect(check('place',1,61,'dirt')).toBeTruthy();
  expect(check('place',0,61,'crafting_table')).toContain('通行');
  expect(check('place',0,62)).toBeTruthy();
  expect(check('place',0,63)).toBeTruthy();
  expect(check('place',1,64)).toBeUndefined();
  expect(check('place',0,61,'wall_torch')).toBeUndefined();
  expect(check('place',0,61,'crafting_table',1)).toBeUndefined();
  site.anchor=[9,60,0];
  expect(check('break',0,60)).toBeUndefined();
  expect(check('break',9,60)).toBeTruthy();
  site.anchor=null;
  expect(check('break',9,60)).toBeUndefined();
});

it('accepts legacy roads only with full, scoped, unique geometry for advice',()=>{
  const {bot,site,desk,check,path}=fixture();
  let present=true;
  installPavedSpace(bot,()=>present?{desk,paths:[path]}:undefined);
  expect(matchingPavement(desk,path)).toBe(site);
  expect(matchingPavement({...desk,keys:()=>['a','b']},path)).toBeUndefined();
  expect(check('break',2,61)).toBeTruthy();
  present=false;
  expect(check('break',2,61)).toBeUndefined();
  expect(matchesPavement(site,{...path,to:[1,61,0],minCells:2})).toBe(false);
  expect(matchesPavement(site,{...path,to:[2,60,0]})).toBe(false);
  expect(matchesPavement(site,{...path,is:'stone_bricks'})).toBe(false);
  expect(matchesPavement(site,{...path,minCells:4})).toBe(false);
  site.startedAt=null;
  expect(matchesPavement(site,path)).toBe(false);
  site.pavedTrail=true;
  present=true;
  expect(check('break',2,61)).toBeUndefined();
  site.protectExisting=true;
  expect(check('break',2,61)).toBeTruthy();
  site.blueprint={...site.blueprint,site_mode:'new'};
  expect(check('break',2,61)).toBeUndefined();
});

it('round trips planner provenance on an intact revision, not a different realm or mismatched hash',({onTestFinished})=>{
  const dir=mkdtempSync(join(tmpdir(),'road-shape-'));
  onTestFinished(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'blueprints.json');
  function open(realm='slope') {
    const book=new BlueprintBook(file);
    book.useRealm(realm);
    return book;
  }
  const book=open(), key='lane';
  const plan=acceptBlueprint({key,site_mode:'retrofit',size_xyz:[3,1,1],axis_order:'YZX',
    palette:['minecraft:cobblestone'],layers:[[[0,0,0]]]});
  expect(plan.ok).toBe(true);
  const saved=book.save({key,name:null},{blueprint:plan.blueprint!,plan:plan.plan!,metrics:plan.metrics!},
    undefined,null,12,{pavedTrail:true});
  expect(open().get(key)).toMatchObject({pavedTrail:true,versionId:saved.versionId});
  expect(open('other').get(key)).toBeFalsy();
  const raw=readFileSync(file,'utf8');
  expect(raw).toContain(saved.contentHash);
  writeFileSync(file,raw.replaceAll(saved.contentHash,'mismatch'));
  const legacy=open();
  expect(legacy.get(key)?.pavedTrail).toBeUndefined();
  const revision=legacy.get(key)!.versionId;
  legacy.bind(key,[1,63,0],100);
  legacy.rememberPavedTrail(key,'other',[1,63,0]);
  legacy.rememberPavedTrail(key,revision,[0,63,0]);
  expect(open().get(key)?.pavedTrail).toBeUndefined();
  legacy.rememberPavedTrail(key,revision,[1,63,0]);
  expect(open().get(key)?.pavedTrail).toBe(true);
});

it('checks claimed gap approaches against the bound surface without rejecting distant supply or optional detours',()=>{
  const {desk,path}=fixture();
  const check=(x:number,y:number,z:number,action='携带圆石回到附近断点',dimension=path.dimension)=>
    pavedRepairIssue(desk,path,{readyAnnounced:false,steps:[{
      do:action,judgment:null,state:'pending',completedAt:null,evidence:null,
      verify:[{source:'position',region:{dimension,min:[x,y,z],max:[x+1,y+1,z+1]}}],
    }]});
  expect(boundPavingLength(desk,path)).toBe(3);
  expect(boundPavingLength({keys:()=>['lane','other'],get:()=>desk.get()},path)).toBeUndefined();
  const manual=(action:string)=>pavedRepairIssue(desk,path,{readyAnnounced:false,steps:[{
    do:action,judgment:'核对缺口',state:'pending',completedAt:null,evidence:null,verify:null,
  }]});
  expect(manual('天亮后先采集木料，再回 (-15,63,400) 断点')).toContain('断点区域');
  expect(manual('修复缺口坐标：［15，63，400］')).toContain('断点区域');
  expect(manual('先去营地 (-15,63,400) 备料，再回 (1,61,0) 断点')).toBeUndefined();
  expect(manual('在箱子 (-15,63,400) 领取缺口需要的石料')).toBeUndefined();
  expect(manual('并非 (-15,63,400) 断点，另核对原图')).toBeUndefined();
  expect(check(80,61,290)).toContain('断点区域');
  expect(check(0,87,0)).toContain('断点区域');
  expect(check(-2,61,0)).toBeUndefined();
  expect(check(8,68,0)).toBeUndefined();
  expect(check(80,61,290,'去箱子里为缺口取料')).toBeUndefined();
  expect(check(80,61,290,'先到村庄找马')).toBeUndefined();
  expect(check(80,61,290,'到断点','sandbox:other')).toBeUndefined();
  expect(pavedRepairIssue({get:()=>undefined,keys:()=>[]},path,{readyAnnounced:false,steps:[{
    do:'到断点',state:'pending',judgment:null,completedAt:null,evidence:null,
    verify:[{source:'position',region:{dimension:path.dimension,min:[70,61,0],max:[70,61,0]}}],
  }]})).toBeUndefined();
});
