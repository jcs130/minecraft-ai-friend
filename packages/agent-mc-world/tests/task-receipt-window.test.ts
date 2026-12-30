import { describe, expect, it } from 'vitest';
import { TaskReceiptWindow } from '../core/task-receipt-window.ts';
import type { SkillCall } from '../core/skills.ts';

const steps = [{skill:'use', entityId:17, target:'villager'}, {skill:'menu_click', slot:3}] as SkillCall[];
const frame = {session:'run',through:1_000};
const scope = 'realm:account:world:session';
function setup() {
  const w=new TaskReceiptWindow();
  const key=w.key(scope,frame,'append',steps);
  w.admittedTask(5,key);
  return {w,key};
}

describe('orders decided before the body receipt arrived',()=>{
  it.each(['done','partial','blocked'])('preserves the original %s outcome without another action',phase=>{
    const {w,key}=setup();
    expect(key).toBeTruthy();
    expect(w.read(key,frame,1090)).toBeUndefined();
    w.settle(5,'suspended','paused',1030);
    w.settle(5,'resumed','ready',1060);
    w.settle(5,phase,'original',1115);
    w.settle(5,'blocked','late',1120);
    const reordered=[{entityId:17,skill:'use',target:'villager'},steps[1]] as SkillCall[];
    expect(w.key(scope,frame,'append',reordered)).toBe(key);
    const r=w.read(key,frame,1659);
    expect(r?.text).toContain('original');
    expect(r?.data).toMatchObject({code:'queue.terminal-in-transit',dispatched:false,executed:false,
      original:{id:5,phase:phase==='done'?'completed':phase},goal_completed:false});
    expect(r?.feedback).toEqual({outcomeKind:'ok_reused',code:'queue.terminal-in-transit'});
    expect(w.read(key,{...frame,through:1115},1659)).toBeUndefined();
    expect(w.read(key,frame,13116)).toBeUndefined();
  });
  it('does not replay after changed arguments, order, control intent, realm or run',()=>{
    const {w,key}=setup();
    w.settle(5,'done','x',1115);
    for(const other of [w.key(scope,undefined,'append',steps),w.key(scope,frame,'now',steps),
      w.key(scope,frame,'replace',steps),w.key(scope+'2',frame,'append',steps),
      w.key(scope,{...frame,session:'another'},'append',steps),w.key(scope,frame,'append',[...steps].reverse()),
      w.key(scope,frame,'append',[{...steps[0],entityId:21}] as SkillCall[])]) {
      expect(w.read(other,frame,1300)).toBeUndefined();
    }
    expect(w.read(key,frame,1300)).toBeDefined();
    w.admittedTask(6);
    expect(w.read(key,frame,1300)).toBeUndefined();
    w.admittedTask(7,key);
    w.settle(7,'cancelled','x',1500);
    expect(w.read(key,frame,1600)).toBeUndefined();
    w.admittedTask(8,key);
    w.reset();
    w.settle(8,'done','x',2000);
    expect(w.read(key,frame,2100)).toBeUndefined();
  });
  it('returns A when A and B both settled after the next decision started',()=>{
    const {w,key}=setup();
    const other=w.key(scope,frame,'append',[{skill:'use',entityId:17,target:'player'}] as SkillCall[]);
    w.admittedTask(6,other);
    w.settle(5,'done','first',2093);
    w.settle(6,'blocked','second',2260);
    expect(w.read(key,frame,3822)?.data).toMatchObject({original:{id:5,phase:'completed'}});
    expect(w.read(other,frame,3822)?.data).toMatchObject({original:{id:6,phase:'blocked'}});
    expect(w.read(key,{...frame,through:2093},3822)).toBeUndefined();
    expect(w.read(other,{...frame,through:2093},3822)?.text).toContain('second');
    w.admittedTask(7);
    expect(w.read(other,frame,3822)).toBeUndefined();
  });
  it('forgets superseded admissions even when the older terminal arrives last',()=>{
    const {w,key}=setup();
    w.admittedTask(6,key);
    w.settle(6,'done','current',1200);
    w.settle(5,'blocked','obsolete',1250);
    expect(w.read(key,frame,1350)?.data).toMatchObject({original:{id:6,phase:'completed'}});
    w.admittedTask(7,key);
    w.admittedTask(8);
    w.settle(7,'done','before takeover',1400);
    expect(w.read(key,frame,1500)).toBeUndefined();
  });
  it('evicts the oldest receipt when a burst contains more than sixteen orders',()=>{
    const {w,key}=setup();
    w.settle(5,'done','oldest',1100);
    for (let n=1;n<=16;n++) {
      const id=5+n;
      w.admittedTask(id,'order'+n);
      w.settle(id,'done','task',1100+n);
    }
    expect(w.read(key,frame,1200)).toBeUndefined();
    expect(w.read('order1',frame,1200)).toBeDefined();
    expect(w.read('order16',frame,1200)).toBeDefined();
  });
  it('coalesces only the most recent failed entity sequence on a drained body',()=>{
    const w=new TaskReceiptWindow();
    const visit=[{skill:'use',target:'Trader',item:'villager'},
      {skill:'use',target:'Trader',item:'villager',index:1,times:1}] as SkillCall[];
    const prev=w.identify(scope,frame,'afterCheckpoint',visit);
    const request=w.identify(scope,frame,'now',visit);
    expect(request.key).toBeUndefined();
    expect(request.interaction).toBeDefined();
    w.admittedTask(161,prev.key,prev.interaction);
    w.settle(161,'blocked','missing item',1135,true);
    const idle=()=>true;
    expect(w.readDrained(request.interaction,frame,1838,idle)?.data).toMatchObject({
      dispatched:false,original:{id:161,phase:'blocked'},goal_completed:false});
    expect(w.readDrained(request.interaction,frame,1838,()=>false)).toBeUndefined();
    expect(w.readDrained(request.interaction,{...frame,through:1135},1838,idle)).toBeUndefined();
    expect(w.readDrained(request.interaction,frame,4136,idle)).toBeUndefined();
    for (const test of [w.identify('foreign',frame,'now',visit),
        w.identify(scope,{...frame,session:'foreign'},'now',visit),w.identify(scope,frame,'now',visit.slice(1)),
        w.identify(scope,frame,'now',[...visit].reverse())]){
      expect(w.readDrained(test.interaction,frame,1838,idle)).toBeUndefined();
    }
    w.admittedTask(162,'something-else');
    expect(w.readDrained(request.interaction,frame,1838,idle)).toBeUndefined();
    w.admittedTask(163,request.key,request.interaction);
    w.settle(163,'blocked','missing',1880,true);
    expect(w.readDrained(request.interaction,frame,1920,idle)?.data).toMatchObject({original:{id:163}});
    w.reset();
    expect(w.readDrained(request.interaction,frame,1921,idle)).toBeUndefined();
  });
  it('does not reuse an immediate interaction with partial progress, or apply its priority rule to rescue',()=>{
    const w=new TaskReceiptWindow();
    const order=w.identify(scope,frame,'now',[{skill:'use',entityId:32}]);
    for(const phase of ['done','cancelled','partial','blocked']){
      w.admittedTask(3,order.key,order.interaction);
      w.settle(3,phase,'prior',1100,phase!=='blocked');
      expect(w.readDrained(order.interaction,frame,1150,()=>true)).toBeUndefined();
    }
    for(const s of [{skill:'eat'},{skill:'use',item:'water_bucket'}, {skill:'use',at:[1,2,3]},
        {skill:'goto'}, {skill:'fight'}, {skill:'equip'}, {skill:'toss',cursor:true}]){
      expect(w.identify(scope,frame,'now',[s] as SkillCall[])).toEqual({});
      expect(w.identify(scope,frame,'now',[{skill:'use',entityId:7},s] as SkillCall[])).toEqual({});
    }
  });
  it('never gates emergency, continuous control, communication or dry runs',()=>{
    const {w}=setup();
    for (const skill of ['eat','attack','control','flee','ride','swim','chat','stop']) {
      expect(w.key(scope,frame,'append',[{skill}] as SkillCall[])).toBeUndefined();
    }
    expect(w.key(scope,frame,'append',[{skill:'build',dryRun:true}] as SkillCall[])).toBeUndefined();
    expect(w.key(scope,{session:'test',through:NaN},'append',steps)).toBeUndefined();
  });
});
