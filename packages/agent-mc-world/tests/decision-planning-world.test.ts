import type { Bot } from 'mineflayer';
import { expect,it,vi } from 'vitest';
import { methodHarness } from './method-harness.ts';
import { installWorldIdentity } from '../core/world-scope.ts';

function fixture() {
  const f=methodHarness('1.21.1');
  const detach=installWorldIdentity(f.bot as unknown as Bot);
  f.bot._client.emit('respawn',{worldState:{name:'minecraft:overworld',dimension:0}});
  Object.assign((f.world as any).bridge,{connectionState:{ready:true,phase:'ready'}});
  const planning=vi.fn(async()=>({next:'检查用地',verify:'确认通行',alternative:'换地点'}));
  Object.assign(f.host,{planMinecraft:planning});
  const push=vi.spyOn(f.host,'pushEvent');
  const ctx={role:'main',log:f.host.log,receiptFrame:{session:'s',through:0}};
  return {...f,push,ctx,planning,close:()=>{detach();f.close();}};
}

it('connects the real goal board to the planning lane and accepts no autonomous completion',async()=>{
  const h=fixture();
  try {
    const goal=h.world.tools().find(t=>t.name==='mc_goal')!;
    const reply=await goal.handler({add:{text:'修建道路',plan:[
      {do:'核对用地',judgment:'允许施工'},{do:'检查地基',judgment:'下方有支撑'},{do:'铺路',verify:{source:'path',dimension:'minecraft:overworld',at:[1,63,1],to:[5,63,1],is:'cobblestone',minCells:5}}
    ]}},h.ctx);
    expect(reply, JSON.stringify(reply)).not.toHaveProperty('failed',true);
    await vi.waitFor(()=>expect(h.planning).toHaveBeenCalledOnce(),{timeout:1400});
    expect(h.push.mock.calls.some(([e])=>e.type==='minecraft.analysis'&&e.text?.includes('未执行、未验收'))).toBe(true);
    expect(h.exec.status().running).toBeFalsy();
    expect(h.exec.status().waiting).toHaveLength(0);
  } finally {h.close();}
});

it('reuses the exact terminal even when the executor drained during the next inference',async()=>{
  const h=fixture();
  try {
    const order=h.world.tools().find(t=>t.name==='mc_do')!;
    const sent=vi.spyOn(h.exec,'submit');
    const first=await order.handler({steps:[{skill:'find',target:'oak_log',direction:'west',distance:16}]},h.ctx);
    expect(first).not.toHaveProperty('failed',true);
    await vi.waitFor(()=>expect(h.push.mock.calls.some(([e])=>e.type==='minecraft.task')).toBe(true),{timeout:1800});
    const repeat=await order.handler({steps:[{distance:16,skill:'find',direction:'west',target:'oak_log'}]},h.ctx);
    expect(repeat).toMatchObject({feedback:{code:'queue.terminal-in-transit'},data:{original:{id:1},dispatched:false}});
    expect(sent).toHaveBeenCalledOnce();
    expect(h.planning).not.toHaveBeenCalled();
  } finally {h.close();}
});
