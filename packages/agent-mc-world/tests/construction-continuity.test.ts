import { describe, expect, it } from 'vitest';
import { MinecraftWorld } from '../core/world.ts';
import { MINECRAFT_CLIENT_DEFAULTS } from '../src/client/index.ts';
import { acceptBlueprint, diffBlueprint } from '../core/blueprint-plan.ts';
import { parseBlueprintArgs } from '../core/blueprint-submission.ts';
import { resolveConstructionLink, unavailableBuildKey } from '../core/construction-link.ts';
import { projectGapPage, describeGapPage, remainingCandidates } from '../core/project-execution.ts';
import { projectReading } from '../core/project-reading.ts';
import { goalRequirements } from '../core/goal-materials.ts';
import { listBlueprintCatalog } from '../core/blueprint-catalog.ts';

const anchor:[number,number,number]=[10,64,20];
const goal=()=>({kind:null,blueprint:null,text:'小屋剩余 2 格补填',status:'blocked',slot:2,revision:4,
  plan:{steps:['挖开 (-1,65,1) 上方岩石','补填 (11,64,20) 石块','安装 (12,64,20) 和 (13,64,20)'].map(doText=>({do:doText,state:'pending'}))}} as any);
function fixture(){
  const world:any=new MinecraftWorld({cfg:structuredClone(MINECRAFT_CLIENT_DEFAULTS)});
  const book=world.blueprints;
  book.useRealm('scope-a','overworld');
  const r=acceptBlueprint({key:'shed',site_mode:'new',size_xyz:[10,1,2],axis_order:'YZX',
    palette:['minecraft:cobblestone'],layers:[[Array(10).fill(0),Array(10).fill(0)]]},{restoreCached:true});
  const design={blueprint:r.blueprint!,plan:r.plan!,metrics:r.metrics!};
  book.save({key:'shed',name:'Shed'},design);
  book.bind('shed',anchor,20);
  return {world,book,design};
}
describe('one scoped supply and project identity',()=>{
  it('reconciles an old blocked plan by positive work cells without resuming or completing it',()=>{
    const {world,book,design}=fixture(),g=goal();
    book.save({key:'shed'},design,undefined,null,30,{preserveAnchors:true});
    expect(world.syncGoalBlueprintLinks({list:[g]})).toBe(true);
    expect(g).toMatchObject({slot:2,status:'blocked',revision:4,kind:'build',blueprint:'shed'});
    expect(world.syncGoalBlueprintLinks({list:[g]})).toBe(false);
    const needs=goalRequirements([g],()=>true,key=>key==='shed'?[{item:'ladder',need:3}]:undefined);
    expect(needs).toEqual([{item:'ladder',required:3,slots:[2]}]);
    expect(projectReading(g,book.binding('shed'),[],new Set(),1,undefined,{matched:7,total:20,conflicts:0})?.summary).toContain('余13格');
    g.status='paused';
    expect(goalRequirements([g],()=>true,()=>[{item:'ladder',need:3}])).toEqual([]);
  });
  it('does not use one point, an overlapping plan, another map, an unsited design or a dig as proof',()=>{
    const {book,design}=fixture(),g=goal(),link=()=>resolveConstructionLink(g,book.keys(),book);
    g.plan.steps.pop();
    expect(link()).toBeUndefined();
    g.plan=goal().plan;
    g.text='参观小屋已补填的位置';
    expect(link()).toBeUndefined();
    g.text='补填小屋';
    book.save({key:'shed-2'},design);
    book.bind('shed-2',anchor,40);
    expect(link()).toBeUndefined();
    book.useRealm('scope-b','overworld');
    expect(link()).toBeUndefined();
    book.save({key:'shed'},design);
    expect(link()).toBeUndefined();
  });
  it('keeps the start of a continued job but not superseded measurements',()=>{
    const {book,design}=fixture();
    book.progress('shed',1,{doneSteps:1,matchedCells:12,totalCells:20});
    expect(book.binding('shed').matchedCells).toBe(12);
    const old=book.get('shed').versionId;
    book.save({key:'shed'},design,undefined,null,30,{preserveAnchors:true,continueWork:true});
    expect(book.get('shed').versionId).not.toBe(old);
    expect(book.binding('shed')).toMatchObject({cursor:0,startedAt:null,continuedFrom:20,anchor});
    expect(book.binding('shed').matchedCells).toBeUndefined();
    book.bind('shed',anchor,50);
    expect(book.binding('shed')).toMatchObject({startedAt:50,continuedFrom:20});
    book.bind('shed',[80,64,20],60);
    expect(book.binding('shed').continuedFrom).toBeUndefined();
  });
  it('prevents missing version prefix matches while keeping design and research available',()=>{
    const {book}=fixture(),g=goal();
    g.text='建造 shed-v4 蓝图';
    expect(unavailableBuildKey(g,['shed'])).toBe('shed-v4');
    expect(resolveConstructionLink(g,['shed'],book)).toBeUndefined();
    expect(unavailableBuildKey({...g,text:'设计并建造 shed-v4 蓝图'},['shed'])).toBeUndefined();
    expect(listBlueprintCatalog({query:'ice'}).some(x=>x.id.includes('rice'))).toBe(false);
  });
  it('keeps all cells of a merged step, labels samples, and pages absolute coordinates',()=>{
    const {design}=fixture();
    const diff=diffBlueprint(design.blueprint,design.plan,anchor,()=> 'minecraft:air');
    expect(remainingCandidates(diff,anchor)).toMatch(/还差20格.*仅列第1–4格/);
    const a=projectGapPage(diff,anchor)!,b=projectGapPage(diff,anchor,a.nextOffset!)!;
    expect(a.nextOffset).toBe(16);
    expect(b.nextOffset).toBeNull();
    expect(new Set([...a.cells,...b.cells].map(c=>c.at.join(','))).size).toBe(20);
    expect(describeGapPage(b)).toContain('[19,64,21]');
    expect(projectGapPage({...diff,unknown:1},anchor)).toBeUndefined();
    expect(parseBlueprintArgs({inspect:{key:'shed',gapOffset:16}})).toMatchObject({kind:'inspect',gapOffset:16});
    for(const extra of [{gapOffset:-1},{gapOffset:0,cells:[[1,0,1]]}])
      expect(parseBlueprintArgs({inspect:{key:'shed',...extra}})).toHaveProperty('error');
  });
});
