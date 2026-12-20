import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { installWorldIdentity,readWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

const rigs: ReturnType<typeof methodHarness>[] = [];
beforeEach(() => vi.useFakeTimers());
afterEach(() => { for (const rig of rigs.splice(0)) rig.close(); vi.useRealTimers(); });

function fixture() {
  const r = methodHarness('1.21.1'); rigs.push(r);
  const bot = r.bot as unknown as Bot;
  const detach = installWorldIdentity(bot), close = r.close;
  r.close = () => { close(); detach(); };
  const world = r.world as any;
  const events: any[] = [];
  world.emit = (type:string,text:string,_urgent:boolean,options:any) => {
    if (type === 'minecraft.task') events.push({ text,...options });
  };
  r.bot._client.emit('login',{worldState:{name:'minecraft:overworld'}});
  world.spatialWorldKey = readWorldIdentity(bot).key;
  world.lastDimension = 'minecraft:overworld';
  world.spatialRealm = world.realmKey();
  world.syncRealm();
  (r.exec as any).opts.nextId = () => ++world.taskSeq;
  const move = (name:string) => {
    r.bot._client.emit('respawn',{worldState:{name}});
    world.observeNativeWorldChange(bot);
  };
  return {...r,world,events,move};
}
const travel = { skill:'server_travel' as const, command:'/home', at:[10,64,10] as [number,number,number],
  dimension:'minecraft:other', within:3 };
const wait = { skill:'control' as const, keys:['sneak' as const],durationMs:2000, mode:'ground' as const };

describe('World and executor exchange the same arrival receipt', () => {
  it.each(['rebind','report','again','generation','account','server','revision'] as const)(
    'only the expected portal receipt survives a delayed destination column (%s)', async which => {
    const r=fixture(), bot=r.bot;
    // Start already standing in the selected portal. Run the real transit,
    // including its settle timer, while changing the observed packet world.
    r.set(0,64,0,'nether_portal');
    Object.assign(bot.pathfinder, { movements: { getBlock: vi.fn() }, goto: async () => {} });
    const crossing=r.exec.submitDetailed([{skill:'transit',at:[0,64,0]}],'append');
    await vi.advanceTimersByTimeAsync(200);
    expect(r.exec.currentTask?.id).toBe(crossing.taskId);
    const queued=r.exec.submitDetailed([{skill:'chat',text:'old-map-only'}],'append');
    // An authenticated bridge still owns the login but hides .bot while
    // worldReady is false between respawn and the first destination column.
    r.world.bridge.bot = null;
    bot.game.dimension='the_nether';
    r.move('minecraft:the_nether');
    expect(r.exec.verifyingArrival?.id).toBe(crossing.taskId);
    // Two Mineflayer game notifications before the destination column is ready.
    // The authenticated bot is identical, the public bridge still hides it.
    r.world.observeNativeWorldChange(bot);
    expect(r.exec.verifyingArrival?.id).toBe(crossing.taskId);
    expect(r.events.find(e=>e.execution?.id.endsWith(':'+queued.taskId)))
      .toMatchObject({deliver:false,meta:{priorMap:true},execution:{phase:'cancelled'}});
    bot.entity.position.set(12.5,64,-4.5);
    r.world.bridge.bot = bot;
    if (which==='generation') r.world.connectionGeneration++;
    if (which==='account') r.world.cfg.username='different-account';
    if (which==='server') r.world.cfg.host='elsewhere.invalid';
    if (which==='revision') {
      bot._client.emit('respawn',{worldState:{name:'minecraft:overworld'}});
      bot._client.emit('respawn',{worldState:{name:'minecraft:the_nether'}});
    }
    if (which==='again') r.move('minecraft:other');
    if (which==='rebind') r.world.syncRealm();
    await vi.advanceTimersByTimeAsync(1600);
    expect(r.said).toEqual([]);
    const reports=r.events.filter(e=>e.execution?.terminal && e.execution.id.endsWith(':'+crossing.taskId));
    expect(reports).toHaveLength(1);
    expect(r.world.retainedArrival).toBeUndefined();
    if (which!=='rebind' && which!=='report') {
      expect(reports[0]).toMatchObject({deliver:false,meta:{priorMap:true},execution:{goalCompleted:false}});
      if (which==='again') expect(reports[0].execution.phase).toBe('cancelled');
      expect(r.world.lastFinishedTask).toBeNull();
      return;
    }
    expect(reports[0].execution.phase).toBe('completed');
    expect(reports[0].deliver).not.toBe(false);
    expect(reports[0].meta?.priorMap).toBeUndefined();
    expect(reports[0].execution.evidence.steps[0].detail.text).toContain('穿门成功');
    expect(reports[0].execution.goalCompleted).toBe(false);
    expect(r.world.goalLoadedRealm).toEqual(r.world.realmKey());
    expect(r.world.lastFinishedTask?.taskId).toBe(crossing.taskId);
    expect(r.world.portalLead('minecraft:overworld')).toBeUndefined();
    bot.game.dimension='overworld';
    r.move('minecraft:overworld');
    expect(r.world.portalLead('minecraft:the_nether')).toMatchObject({at:[0,64,0],evidence:'settled'});
  });

  it.each(['landed','missed','other','again'] as const)('only the expected crossing can finish on the destination map (%s)', async which => {
    const r = fixture();
    r.bot.chat = vi.fn(text => {
      r.said.push(text);
      if (text !== '/home') return;
      r.move(which === 'other' ? 'minecraft:unexpected' : 'minecraft:other');
      r.bot.entity.position = new Vec3(which === 'missed' ? 22.5 : 10.5,64,10.5);
    });
    const t=r.exec.submitDetailed([travel,which === 'again' ? wait : {skill:'chat',text:'arrived'}], 'append');
    await vi.advanceTimersByTimeAsync(200);
    if (which === 'again') r.move('minecraft:overworld');
    await vi.advanceTimersByTimeAsync(6300);
    const reports = r.events.filter(e => e.execution?.terminal && e.execution.id.endsWith(':'+t.taskId));
    expect(reports).toHaveLength(1);
    const e=reports[0];
    expect(r.said).toEqual(which === 'landed' ? ['/home','arrived'] : ['/home']);
    if (which==='other' || which==='again') {
      expect(e.execution.phase).toBe('cancelled');
      expect(e.deliver).toBe(false);
      expect(e.meta.priorMap).toBe(true);
      expect(r.world.lastFinishedTask).toBeNull();
    } else {
      expect(e.execution.phase).toBe(which==='landed'?'completed':'blocked');
      expect(e.deliver).not.toBe(false);
      expect(e.meta.priorMap).toBeUndefined();
      expect(e.execution.goalCompleted).toBe(false);
      expect(r.world.lastFinishedTask?.taskId).toBe(t.taskId);
    }
  });

  it('scopes the receipt and task readout to the authorized leg, never an older queued task',async()=>{
    const r=fixture();
    r.bot.chat=vi.fn(text=>{
      r.said.push(text);
      if(text==='/home'){
        r.move('minecraft:other');
        r.bot.entity.position=new Vec3(10.5,64,10.5);
      }
    });
    const t=r.exec.submitDetailed([{skill:'chat',text:'previous-map-marker'}, travel,{skill:'chat',text:'landed'}],'append');
    const q=r.exec.submitDetailed([travel],'append');
    await vi.advanceTimersByTimeAsync(2100);
    const pick=(n:number|undefined)=>r.events.filter(e=>e.execution?.terminal&&e.execution.id.endsWith(':'+n));
    const landed=pick(t.taskId),cancelled=pick(q.taskId);
    expect(landed).toHaveLength(1);
    expect(landed[0].deliver).not.toBe(false);
    expect(landed[0].execution.phase).toBe('completed');
    expect(landed[0].execution.evidence.steps.map((x:any)=>[x.step,x.skill])).toEqual([[2,'server_travel'],[3,'chat']]);
    expect(JSON.stringify(landed)).not.toContain('previous-map-marker');
    expect(JSON.stringify(r.world.lastFinishedTask)).not.toContain('previous-map-marker');
    expect(cancelled).toHaveLength(1);
    expect(cancelled[0]).toMatchObject({deliver:false,meta:{priorMap:true},execution:{phase:'cancelled'}});
    expect(r.said).toEqual(['previous-map-marker','/home','landed']);
    expect(r.world.retainedArrival).toBeUndefined();
  });

  it('does not reauthorize an old receipt merely because its last skill was travel',()=>{
    const r=fixture();
    r.world.taskSeq=20;
    r.move('minecraft:other');
    r.world.onTaskReport({kind:'done',taskId:19,lastSkill:'server_travel',text:'stale'});
    expect(r.events.at(-1)).toMatchObject({deliver:false,meta:{priorMap:true}});
    expect(r.world.lastFinishedTask).toBeNull();
  });
});
