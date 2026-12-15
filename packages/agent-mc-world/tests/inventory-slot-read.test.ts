import { describe,it,expect } from 'vitest';
import { methodHarness } from './method-harness.ts';
import { REPEATED_QUERY_RECEIPT } from '../core/round.ts';

describe('exact inventory slot reads through the public tool',()=>{
  it.each(['1.20.6','1.21.1'])('reads self slots, including stacks and hotbar, without executing or reading a container (%s)',async version=>{
    const r=methodHarness(version);
    try{
      const slots=r.bot.inventory.slots as any[];
      slots[9]={name:'bone',count:64};slots[35]={name:'iron_chestplate',count:1};
      slots[36]={name:'bone',count:25};slots[44]={name:'rotten_flesh',count:2};
      slots[42]={name:'torch',count:63};
      slots[5]={name:'diamond_helmet',count:1};slots[45]={name:'shield',count:1};
      r.bot.inventory.items=()=>slots.slice(9,45).filter(Boolean) as never;
      (r.bot as any).currentWindow={title:'Chest',slots:[{name:'diamond',count:64}],selectedItem:null};
      const tool=r.world.tools().find(t=>t.name==='mc_bag')!,ctx={role:'test',log:r.host.log};
      const before=r.exec.status();
      const summary=await tool.handler({},ctx);
      expect(typeof summary==='string'?summary:summary.text).not.toContain('windowSlot');
      const result=await tool.handler({detail:'slots'},ctx) as any;
      expect(result.data.occupied.map((s:any)=>[s.windowSlot,s.inventorySlot,s.name,s.count])).toEqual([
        [9,9,'bone',64],[35,35,'iron_chestplate',1],[36,0,'bone',25],[42,6,'torch',63],[44,8,'rotten_flesh',2]]);
      expect(result.data.emptyWindowSlots).toHaveLength(31);
      expect(result.data.emptyWindowSlots).not.toContain(36);
      expect(result.text).not.toContain('diamond');
      const filtered=await tool.handler({detail:'slots',item:'骨头'},ctx) as any;
      expect(filtered.data.occupied.map((s:any)=>s.windowSlot)).toEqual([9,36]);
      expect(filtered.data.freeSlots).toBe(31);
      slots[42].count=31;
      const partial=await tool.handler({detail:'slots',item:'torch'},ctx) as any;
      expect(partial.data).toMatchObject({freeSlots:31,occupied:[{inventorySlot:6,count:31}]});
      slots[42]=null;
      const cleared=await tool.handler({detail:'slots',item:'torch'},ctx) as any;
      expect(cleared.data).toMatchObject({freeSlots:32,occupied:[]});
      // Same aggregate quantity, different physical slots: do not return the old repeated-read pointer.
      [slots[9],slots[10]]=[slots[10],slots[9]];
      const moved=await tool.handler({detail:'slots',item:'minecraft:bone'},ctx) as any;
      expect(moved.data.occupied.map((s:any)=>s.windowSlot)).toEqual([10,36]);
      expect(moved.text).toContain('windowSlot');
      expect(r.exec.status()).toEqual(before);expect(r.said).toEqual([]);
    }finally{r.close()}
  });
  it.each(['1.21.1', '1.21.11'])('filters slot JSON by registry food and preserves whole-bag space and stack evidence (%s)', async version => {
    const r = methodHarness(version);
    try {
      const slots = r.bot.inventory.slots as any[];
      for (let i = 9; i < 44; i++) slots[i] = { name: 'stone', count: 64, lore: ['unrelated'.repeat(12)] };
      slots[9] = { name: 'bread', count: 3, customName: '午餐', lore: ['一份'] };
      slots[10] = { name: 'torch', count: 20 };
      slots[11] = { name: 'ominous_bottle', count: 1 };
      slots[12] = { name: 'cod_bucket', count: 1 };
      slots[36] = { name: 'pufferfish', count: 1 };
      slots[45] = { name: 'apple', count: 2 };
      const tool = r.world.tools().find(t => t.name === 'mc_bag')!;
      const ctx = { role: 'test', log: r.host.log, round: 1 };
      const read = async (args: Record<string, string>) => await tool.handler({ detail: 'slots', ...args }, ctx) as any;
      const all = await read({});
      const food = await read({ category: 'food' });
      expect(JSON.parse(food.text)).toEqual(food.data);
      expect(food.text.length).toBeLessThan(all.text.length / 5);
      expect(food.data).toMatchObject({ category: 'food', freeSlots: 1, emptyWindowSlots: [44], occupied: [
        { windowSlot: 9, inventorySlot: 9, name: 'bread', displayName: '午餐', lore: ['一份'], count: 3 },
        { windowSlot: 36, inventorySlot: 0, name: 'pufferfish', count: 1 },
      ] });
      expect(food.data.occupied).toEqual(all.data.occupied.filter((s: any) => [9, 36].includes(s.windowSlot)));
      expect(await read({ category: '食物' })).toEqual({ text: REPEATED_QUERY_RECEIPT, data: food.data });
      slots[9].count = 2;
      expect(JSON.parse((await read({ category: 'food' })).text).occupied[0].count).toBe(2);
      expect((await read({ category: 'food', item: '午餐' })).data.occupied).toHaveLength(1);
      expect((await read({ category: 'food', item: 'torch' })).data).toMatchObject({ occupied: [], freeSlots: 1 });
      expect((await read({ category: 'consumable', item: 'torch' })).data.occupied).toMatchObject([{ name: 'torch' }]);
      expect((await read({ detail: 'storage', category: 'food' })).data.category).toBe('consumable');
    } finally { r.close(); }
  });
  it('reports unknown food when the connection has no food registry', async () => {
    const r = methodHarness('1.21.1');
    try {
      r.bot.registry = { ...r.bot.registry, foodsByName: {} };
      const tool = r.world.tools().find(t => t.name === 'mc_bag')!;
      const result = await tool.handler({ detail: 'slots', category: 'food' }, { role: 'test', log: r.host.log });
      expect(typeof result === 'string' ? result : result.text).toContain('食物未知');
      expect(typeof result === 'string' ? undefined : result.data).toBeUndefined();
    } finally { r.close(); }
  });
  it('does not label initial unsynchronized inventory as 36 empty slots',async()=>{
    const r=methodHarness('1.21.1');try{
      (r.world as any).bridge.invSynced=false;
      const result=await r.world.tools().find(t=>t.name==='mc_bag')!.handler({detail:'slots'},{role:'test',log:r.host.log});
      expect((result as any).data).toBeUndefined();
      expect(typeof result==='string'?result:result.text).not.toContain('emptyWindowSlots');
    }finally{r.close()}
  });

  it('reads every worn enchantment on demand without including equipment in carried slots', async () => {
    const r = methodHarness('1.21.1');
    try {
      const enchantments = [
        { id: 'minecraft:protection', level: 5 },
        { id: 'minecraft:aqua_affinity', level: 1 },
        { id: 'minecraft:mending', level: 1 },
      ];
      r.bot.inventory.slots[5] = { name: 'iron_helmet', count: 1, componentMap: new Map([
        ['enchantments', { data: { enchantments } }],
      ]) } as never;
      const tool = r.world.tools().find(tool => tool.name === 'mc_bag')!;
      const ctx = { role: 'test', log: r.host.log, round: 1 };
      const summary = await tool.handler({}, ctx);
      expect(typeof summary === 'string' ? summary : summary.text).toContain('（3项附魔）');
      const detail = await tool.handler({ detail: 'equipment' }, ctx);
      expect(detail).toMatchObject({ data: { source: 'current-inventory', equipment: [
        { slot: 'head', name: 'iron_helmet', enchantments: enchantments.map(({ id, level }) => ({
          name: id.replace('minecraft:', ''), level,
        })) },
      ] } });
      expect(await tool.handler({ detail: 'slots' }, ctx)).toMatchObject({ data: { occupied: [], freeSlots: 36 } });
      (r.world as any).bridge.invSynced = false;
      expect(await tool.handler({ detail: 'equipment' }, ctx)).toMatchObject({ failed: true, text: expect.stringContaining('未知') });
    } finally { r.close(); }
  });
});
