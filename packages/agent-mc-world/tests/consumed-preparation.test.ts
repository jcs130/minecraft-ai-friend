import { describe, expect, it, vi } from 'vitest';
import { consumedPreparation, type DeliveredInventory } from '../src/client/index.ts';

const proof:DeliveredInventory={scope:'order:one',item:'bread',at:4000,quantity:2,complete:true,committed:true};
const ingredient={state:'pending',verify:[{source:'inventory',item:'bread',count:{op:'>=',n:2}}]};
const end={state:'pending',judgment:'check actual delivery'};
const goal={at:1000,revisionStartedAt:1500,evidenceScope:'order:one',status:'blocked',plan:{steps:[ingredient,end]}};
describe('terminal receipts and consumptive preparation',()=>{
  it('returns only a matching candidate while leaving inventory, blockers and judgments untouched',()=>{
    const input=structuredClone(goal), veto=vi.fn(()=>true);
    expect(consumedPreparation([input],proof,veto)).toBe(input);
    expect(veto).toHaveBeenCalledWith(input);
    expect(input).toEqual(goal);
    expect(consumedPreparation([goal],proof,()=>false)).toBeUndefined();
  });
  it('requires a single attempt and rejects stale or contradictory status and physical work',()=>{
    expect(consumedPreparation([goal,goal],proof,()=>true)).toBeUndefined();
    for(const patch of [{at:4001},{at:0},{revisionStartedAt:5000},{evidenceScope:'other'},{status:'paused'},
        {recheckHold:true},{delivery:{}},{signAnchor:{}},{projectId:'x'},{blueprint:'x'},{progress:{}}])
      expect(consumedPreparation([{...goal,...patch}],proof,()=>true)).toBeUndefined();
    for(const patch of [{at:NaN},{item:'stick'},{item:''},{quantity:1},{quantity:Infinity},{quantity:2.2},
         {committed:false},{complete:false},{scope:''}])
      expect(consumedPreparation([goal],{...proof,...patch} as DeliveredInventory,()=>true)).toBeUndefined();
  });
  it('cannot spend the same units twice, discharge mixed plans, or skip a separate obligation',()=>{
    for(const steps of [[ingredient,ingredient,end],[end],[ingredient],[ingredient,{...end,state:'judged'}],
      [{...ingredient,judgment:'also share'},end],[{...ingredient,state:'skipped'},end],
      [{...ingredient,verify:[null]},end],[{...ingredient,verify:[{source:'inventory',item:'bread',count:{op:'=',n:2}}]},end]]){
      const predicate=vi.fn(()=>true);
      expect(consumedPreparation([{...goal,plan:{steps}}],proof,predicate)).toBeUndefined();
      expect(predicate).not.toHaveBeenCalled();
    }
  });
});