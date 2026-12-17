import { expect, it } from 'vitest';
import { supplyRequest, supplyWording, disprovedShortage, repeatedIngredient, requestedUse } from '../core/material-conversation.ts';
import { methodHarness } from './method-harness.ts';

const items={coal:{},glass:{},torch:{}};
it('translates only Chinese supply prose and separates identifiers and players',()=>{
  expect(supplyWording('我缺coal和glass，你有coal吗？',items)).toBe('我缺煤炭和玻璃，你有煤炭吗？');
  for(const t of ['你有coal吗？','你有coal吗？请用英文','你有coal_ore吗？','/msg test 你有coal吗','have coal?'])
    expect(supplyWording(t,items,{Coal:{}})).toBe(t);
  expect(supplyRequest('还缺煤炭和玻璃，你有煤炭吗？')).toBe(supplyRequest('还缺玻璃和煤炭，你有玻璃吗？'));
  expect(supplyRequest('还缺玻璃和煤炭，你有玻璃吗？')).toBeTruthy();
  expect(supplyRequest('另缺2个玻璃，你有玻璃吗？')).toBeUndefined();
  const row={item:'torch',carried:16,required:4,reserved:4,stored:0,retrieve:0,missing:0,sources:[],slots:[1]};
  expect(disprovedShortage('我还缺火把，你有火把吗？',[row])).toContain('已足');
  expect(disprovedShortage('我还缺火把，你有火把吗？',[{...row,carried:0,stored:20}])).toBeUndefined();
  for(const t of ['我缺火把花','之前我缺火把','我还缺火把，另外有用','你还缺火把吗']) expect(disprovedShortage(t,[row])).toBeUndefined();
});
it('deduplicates a reordered request to the same player on the actual chat path',async()=>{
  const r=methodHarness('1.21.1');
  try {
    const tool=r.world.tools().find(t=>t.name==='mc_chat')!;
    const ctx={role:'test',log:r.host.log,callId:'ask-material'};
    Reflect.get(r.world,'bridge').connectionState={ready:true};
    await tool.handler({to:'Alex',text:'小屋缺coal和glass，你有coal吗？'},ctx);
    const again=await tool.handler({to:'Alex',text:'小屋缺glass和coal，你有glass吗？'},{...ctx,callId:'ask-material2'});
    expect(r.said).toEqual(['/msg Alex 小屋缺煤炭和玻璃，你有煤炭吗？']);
    expect(again.data).toMatchObject({sent:false,retryable:false});
  } finally {r.close();}
});

it('retires only recently declared ingredient uses with a live verified product and no independent deficit',()=>{
  const use=requestedUse(supplyWording('差1个coal做火把，你有coal吗？',items));
  expect(use).toEqual({ingredient:'煤炭',product:'火把'});
  const source='正愁煤炭来源，你那边有线索吗？';
  const recent=[{at:100,use}], rows=[{item:'torch',carried:16,required:4}];
  expect(repeatedIngredient(source,200,recent,rows,[])).toContain('已满足');
  for(const q of ['正愁煤炭来源，要烧玻璃','另外正愁煤炭来源','正愁玻璃来源','正愁煤炭来源，想合成别的'])
    expect(repeatedIngredient(q,200,recent,rows,[])).toBeUndefined();
  expect(repeatedIngredient(source,200,recent,[],[])).toBeUndefined();
  expect(repeatedIngredient(source,200,recent,rows,[{item:'coal',carried:0,required:2}])).toBeUndefined();
  expect(repeatedIngredient(source,180100,recent,rows,[])).toBeUndefined();
  expect(repeatedIngredient(source,200,[...recent,{at:150,use:{ingredient:'煤炭',product:'煤炭块'}}],rows,[])).toBeUndefined();
});
