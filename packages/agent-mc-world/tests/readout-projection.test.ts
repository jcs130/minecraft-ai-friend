import { describe, expect, it } from 'vitest';
import { sceneTextView, slotTextView } from '../core/readout-projection.ts';
import { methodHarness } from './method-harness.ts';

function decode({columns,rows}: {columns:string[];rows:unknown[][]}) {
  return rows.map(row=>{
    expect(row).toHaveLength(columns.length);
    const { otherFields, ...common } = Object.fromEntries(columns.map((k,i)=>[k,row[i]]));
    return {...common,...(otherFields as Record<string,unknown>)};
  });
}
const wire = (value:unknown)=>JSON.parse(JSON.stringify(value));
const entries = Array.from({length:12},(_,i)=>({
  name:'oak_sign',position:[i,64,-1],distance:i,visible:true,
  ...(i===0?{variant:null}:i===11?{variant:{flags:[false,true]},title:'bank'}:{}),
}));

describe('lossless model readouts',()=>{
  it.each(['1.21.1','1.21.11'])('keeps an unmodified slot contract and decodable compact unfiltered text (%s)', async version=>{
    const r=methodHarness(version);
    try{
      const slots=r.bot.inventory.slots as any[];
      for(let i=9;i<=44;i++) slots[i]={name:i===36?'torch':'stone',count:i};
      r.bot.inventory.items=()=>slots.slice(9,45) as never;
      const tool=r.world.tools().find(t=>t.name==='mc_bag')!,ctx={role:'test',log:r.host.log};
      const result=await tool.handler({detail:'slots'},ctx) as any;
      const {occupiedTable,...rest}=JSON.parse(result.text);
      expect(occupiedTable.columns).toEqual(expect.arrayContaining(['windowSlot','inventorySlot','name','count']));
      expect({...rest,occupied:decode(occupiedTable)}).toStrictEqual(wire(result.data));
      expect(result.data.occupied[27]).toMatchObject({windowSlot:36,inventorySlot:0,name:'torch',count:36});
      expect(result.text.length).toBeLessThan(JSON.stringify(result.data).length*0.9);
      const filtered=await tool.handler({detail:'slots',item:'stone'},ctx) as any;
      expect(JSON.parse(filtered.text).occupied).toHaveLength(35);
      expect(JSON.parse(filtered.text)).toStrictEqual(wire(filtered.data));
    } finally { r.close(); }
  });

  it('round trips optional attributes without promoting a missing field to null or mutating the SDK graph',()=>{
    const data={
      protocol:'agent-mc-scene-graph/v1',
      lighting:{examples:entries},storage:{examples:entries},
      facilities:{signs:{total:32,examples:entries}},relations:entries,
      structures:entries,buildablePads:entries,custom:{examples:entries},
    };
    const before=wire(data);
    const view=wire(sceneTextView(data));
    expect(view.facilities.signs.total).toBe(32);
    expect(view.custom).toEqual(data.custom);
    for(const table of [view.facilities.signs.examplesTable,view.storage.examplesTable,
      view.lighting.examplesTable,view.relationsTable,view.structuresTable,view.buildablePadsTable]){
      expect(decode(table)).toStrictEqual(entries);
    }
    expect(data).toStrictEqual(before);
  });

  it('keeps small, categorized, incompatible and colliding records verbatim',()=>{
    const data={protocol:'agent-mc/inventory-slots/v1',occupied:entries};
    for(const extra of [{category:'food'},{occupied:entries.slice(0,2)},{occupiedTable:1},{protocol:'other/v1'},
      {occupied:entries.map(e=>({...e,otherFields:3}))}]){
      const plain={...data,...extra};
      expect(slotTextView(plain)).toBe(plain);
    }
    const scene={protocol:'agent-mc-scene-graph/v1',structures:entries,structuresTable:'future'};
    expect(sceneTextView(scene)).toStrictEqual(scene);
  });
});
