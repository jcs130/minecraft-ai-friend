import { expect, it } from 'vitest';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

it('keeps the native project ledger fresh in request facts without reloading environment instructions', async () => {
  const r = methodHarness('1.21.1');
  try {
    const goal = r.world.tools().find(t => t.name === 'mc_goal')!;
    const current = () => r.world.requestFacts()!.parts!.find(p => p.key === 'goals')?.text;
    expect(current()).toContain('0');
    await goal.handler({ add: { text: 'Grow food', plan: [{ do: 'Sow wheat', judgment: 'Read actual planted crops' }] } },
      { role: 'test', log: r.host.log });
    expect(current()).toContain('Grow food');
    expect(current()).toContain('Sow wheat');
    await goal.handler({ add: { text: 'Explore river', plan: [{ do: 'Reach river', judgment: 'Original arrival receipt' }] } },
      { role: 'test', log: r.host.log });
    expect(current()).toContain('Grow food');
    expect(current()).toContain('Explore river');
    expect(r.world.requestFacts()!.parts!.filter(p => p.key === 'goals')).toHaveLength(1);
  } finally { r.close(); }
});

it.each(['1.21.1','1.21.11'])('points at the support without moving or completing a standing-height block check on %s', async version=>{
  const h=methodHarness(version);
  try {
    const w=h.world as any;
    installWorldIdentity(h.bot as any);
    h.bot._client.emit('login',{worldName:'minecraft:overworld'});
    w.goalLoadedRealm=w.realmKey();
    const tool=h.world.tools().find(t=>t.name==='mc_goal')!;
    const run=async (op:Record<string,unknown>)=>{
      const out=await tool.handler(op,{role:'test',log:h.host.log,round:1});
      return typeof out==='string' ? {text:out} : out;
    };
    const plan=(y:number)=>({text:'检查石头落脚点',plan:[
      {do:'确认脚下支撑',verify:[{source:'block',at:[0,y,0],is:'stone'}]},
    ]});
    const add=await run({add:plan(64)});
    expect(add.text).toContain('[0,63,0] 才是 stone');
    const wrong=await run({milestone:{slot:1,step:1,judgment:'石头已核实'}});
    expect(wrong.text).toContain('revise');
    const done=await run({done:1});
    expect(done.text).toContain('还不能结案');
    expect(done.text).toContain('[0,64,0] 是空气');
    const rev=await run({revise:{slot:1,expectedRevision:1,...plan(63),reason:'改核实支撑格'}});
    expect(rev.text).not.toContain('才是 stone');
    expect(rev.text).toContain('goal-revision');
    expect(h.bot.entity.position.y).toBe(64);
  } finally {h.close();}
});
