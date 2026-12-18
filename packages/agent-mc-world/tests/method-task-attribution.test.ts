import { describe,expect,it } from 'vitest';
import { methodHarness, methodEnded } from './method-harness.ts';

describe('cross-kind terminal attribution', () => {
  it.each(['task-first','method-first'])('gives body order #1 and method #1 distinct external IDs (%s)', async order => {
    const h = methodHarness('1.21.11');
    try {
      const tool = (name:string) => h.world.tools().find(t=>t.name===name)!;
      const ctx = {role:'main' as const,log:h.host.log};
      const action = async () => {
        const r = await tool('mc_do').handler({steps:[{skill:'look',at:[1,65,1]}]},ctx);
        expect(r.execution, r.text).toMatchObject({kind:'task'});
        await expect.poll(()=>h.host.events.some(e=>e.execution?.id===r.execution?.id && e.execution?.kind==='task' && e.execution?.terminal)).toBe(true);
        return r.execution!.id;
      };
      const script = async () => {
        const r = await tool('mc_script').handler({name:'first',code:'return (await mc.state()).snapshot.position;'},ctx);
        expect(r.execution,r.text).toMatchObject({kind:'method',evidence:{localId:1}});
        await methodEnded(h,1);
        const completion=h.host.events.find(e=>e.type==='minecraft.method'&&e.execution?.terminal);
        expect(completion?.execution?.id).toBe(r.execution!.id);
        return r.execution!.id;
      };
      const a=await (order==='task-first'?action():script());
      const b=await (order==='task-first'?script():action());
      for(const id of [a,b])expect(id).toMatch(/^[\da-f-]{36}:1$/);
      expect(a).not.toBe(b);
    } finally {h.close()}
  });

  it('never marks a completed validation wait as a body execution',async()=>{
    const h=methodHarness();
    try {
      const r=await h.world.tools().find(t=>t.name==='mc_script')!.handler(
        {name:'check',code:'return 1;',validate:true,waitMs:2000},{role:'main',log:h.host.log});
      expect(r.execution,r.text).toMatchObject({kind:'method',phase:'validated',terminal:true,goalCompleted:false});
    } finally {h.close()}
  });

  it('uses the same identity in a built-in routine admission, terminal and work attachment', async () => {
    const h=methodHarness();
    try {
      const tool=h.world.tools().find(t=>t.name==='mc_script')!;
      const r=await tool.handler({routine:{op:'run',id:'camp_torch_patrol'},params:{dimension:'minecraft:overworld'}},{role:'main',log:h.host.log});
      expect(r.execution,r.text).toMatchObject({kind:'method',phase:'accepted',evidence:{localId:1}});
      await methodEnded(h,1);
      const end=h.host.events.find(e=>e.type==='minecraft.method'&&e.execution?.terminal);
      expect(end?.execution?.id).toBe(r.execution!.id);
      expect(end?.execution?.goalCompleted).toBe(false);
      const blob=end?.blobs?.find(b=>'name' in b&&b.name==='work-run.json');
      expect(blob).toBeDefined();
      if(!blob||!('bytes' in blob))throw Error('missing work attachment');
      expect(JSON.parse(new TextDecoder().decode(blob.bytes))).toMatchObject({runId:1,executionId:r.execution!.id});
      const task=await h.world.tools().find(t=>t.name==='mc_do')!.handler(
        {steps:[{skill:'look',at:[1,65,1]}]},{role:'main',log:h.host.log});
      expect(task.execution?.id).toMatch(/^[\da-f-]{36}:1$/);
      expect(r.execution!.id).not.toBe(task.execution!.id);
    } finally {h.close()}
  });
});
