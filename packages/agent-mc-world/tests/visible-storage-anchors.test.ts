import { describe, expect, it } from 'vitest';
import type { Bot } from 'mineflayer';
import { MinecraftWorld } from '../core/world.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { MINECRAFT_CLIENT_DEFAULTS } from '../src/client/config.ts';
import { narrateWorld, narrateWorldSegments, snapshotFromBot, type WorldSnapshot } from '../core/terrain.ts';
import { methodHarness } from './method-harness.ts';

const visible = (name: string, x: number, contents?: WorldSnapshot['nearbyBlocks'][number]['contents']) =>
  ({ name, x, y: 64, z: 1, direction:'east' as const, distance:x, dy:0, contents });
function scene(): WorldSnapshot {
  const r = methodHarness('1.21.11');
  try {
    const s = snapshotFromBot(r.bot,{scanBlocks:false});
    const stock = Array.from({length:54},(_,i)=>({name:'stone',displayName:'Long item label '+i, count:i+1}));
    return {...s,blocksScanned:true,nearbyBlocks:[
      visible('torch',1),visible('chest',2,stock),visible('barrel',3,null),visible('furnace',4,[]),
      visible('trapped_chest',5,[{name:'stick',count:4}]),
    ]};
  } finally {r.close();}
}
const structure=(s:WorldSnapshot)=>narrateWorldSegments(s).find(g=>g.key==='structure')!;
describe('visible storage location and history have separate budgets',()=>{
  it('keeps every actual address before long bag and container contents in a bounded arrival event',()=>{
    const s=scene();
    s.inventory=structuredClone(s.nearbyBlocks[1].contents!);
    const before=structuredClone(s);
    const full=narrateWorld(s), first=full.slice(0,980), part=structure(s);
    expect(first).toContain('生命');
    expect(first).not.toContain('容器历史');
    expect(full.indexOf('容器历史')).toBeGreaterThan(full.indexOf('Long item label 53'));
    for (const x of [2,3,4,5]){
      const pos='坐标 '+x+', 64, 1';
      expect(first).toContain(pos);
      expect(full.split(pos)).toHaveLength(2);
      expect(part.text.slice(0,180)).toContain(pos);
    }
    expect(part.text.length).toBeLessThan(300);
    expect(part.text).toContain('坐标 1, 64, 1');
    expect(part.text).toContain('mc_bag');
    expect(part.text).not.toContain('Long item label');
    expect(full).toContain('Long item label 53');
    expect(s).toEqual(before);
    s.nearbyBlocks[1].contents![45].count++;
    expect(structure(s).cmp).not.toBe(part.cmp);
  });
  it('distinguishes unopened, previously empty, previously nonempty and unknown while keeping furnace contents',()=>{
    const s=scene();
    s.nearbyBlocks.push(visible('chest',6));
    const text=structure(s).text;
    expect(text).toContain('没开过');
    expect(text).toContain('上次为空');
    expect(text).toContain('上次木棍×4');
    expect(text).not.toContain('[6,64,1]没开过');
    s.nearbyBlocks=[visible('furnace',4,[{name:'coal',count:2},{name:'raw_iron',count:5}])];
    expect(narrateWorld(s)).toContain('上次粗铁×5、煤炭×2');
    expect(narrateWorld(s)).not.toContain('未见可报告');
    s.blocksScanned=false;
    expect(narrateWorld(s)).not.toContain('坐标 4, 64, 1');
    expect(narrateWorld(s)).toContain('没扫方块');
  });
  it('keeps non-storage state, single coordinates and long-name limits',()=>{
    const s=scene();
    s.nearbyBlocks=[{...visible('oak_door',1),open:true},visible('barrel',2,[{name:'stick',count:4,displayName:'x'.repeat(4096)}])];
    expect(structure(s).text).toContain('开着，坐标 1, 64, 1');
    expect(narrateWorld(s).split('坐标 1, 64, 1')).toHaveLength(2);
    expect(structure(s).text.length).toBeLessThan(180);
    s.nearbyBlocks=[];
    expect(narrateWorld(s)).toContain('未见可报告');
  });
});

it.each(['1.21.1','1.21.11'])('separates a visible address mismatch from scoped historical storage (%s)',async version=>{
  const r=methodHarness(version,()=>new MinecraftWorld({cfg:{...structuredClone(MINECRAFT_CLIENT_DEFAULTS),username:'fixture'}}));
  const detach=installWorldIdentity(r.bot as unknown as Bot);
  try {
    r.bot._client.emit('login',{worldState:{name:'test:one'}});
    const w=r.world as any;
    const read=async (item?:string)=>await r.world.tools().find(t=>t.name==='mc_bag')!
      .handler({detail:'storage',at:[2,65,0],...(item?{item}:{})},{role:'test',round:3,log:r.host.log}) as any;
    r.set(2,65,0,'torch');
    const wrong=await read();
    expect(JSON.parse(wrong.text).visibleSite).toMatchObject({block:'torch',at:[2,65,0],storage:false});
    expect(wrong.data.containers).toEqual([]);
    expect(wrong.data.visibleSite.hint).toContain('mc_observe');
    w.campStock.observe(w.campScope(),{x:2,y:65,z:0},'chest','window',120,[{name:'stick',count:4}]);
    const prior=await read('stick');
    expect(prior.data.lookup.matchedInLastWindow).toBe(4);
    expect(prior.text).toContain('torch');
    expect(prior.text).not.toContain('重新打开');
    r.set(2,65,0,'chest');
    expect((await read()).data.visibleSite).toMatchObject({block:'chest',storage:true});
    r.set(2,65,0,'air');
    expect((await read()).data.visibleSite).toMatchObject({block:'air',storage:false});
    r.set(1,65,0,'stone');
    r.set(2,65,0,'diamond_ore');
    const hidden=await read('stick');
    expect(hidden.data).not.toHaveProperty('visibleSite');
    expect(hidden.text).not.toContain('diamond_ore');
    expect(hidden.data.lookup.matchedInLastWindow).toBe(4);
    r.bot._client.emit('respawn',{worldState:{name:'test:two'}});
    expect((await read('stick')).data.lookup.matchedInLastWindow).toBeNull();
    r.set(1,65,0,'air');
    r.set(2,65,0,'barrel');
    expect((await read('stick')).data.visibleSite).toMatchObject({storage:true,block:'barrel'});
    const blockAt=r.bot.blockAt;
    r.bot.blockAt=() => null as any;
    try { expect((await read()).data).not.toHaveProperty('visibleSite'); }
    finally { r.bot.blockAt=blockAt; }
    expect(r.said).toEqual([]);
  } finally {detach();r.close();}
});
