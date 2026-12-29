import { expect, it, vi } from 'vitest';
import { installWorldIdentity } from '../core/world-scope.ts';
import { pendingBlockHint } from '../core/goal-board.ts';
import { methodHarness } from './method-harness.ts';

function setup(version: string) {
  const h = methodHarness(version);
  const world = h.world as any;
  installWorldIdentity(h.bot as any);
  h.bot._client.emit('login', {worldName:'minecraft:overworld'});
  world.goalLoadedRealm = world.realmKey();
  const goal = h.world.tools().find(t => t.name === 'mc_goal')!;
  const run = async (args:Record<string, unknown>) => {
    const out = await goal.handler(args, {role:'test',log:h.host.log,round:1});
    return typeof out === 'string' ? {text:out,failed:false} : out;
  };
  h.set(2,64,0,'torch');
  return { ...h, world, run };
}

const check = (text = 'Check the lamp') => ({ add:{ text, plan:[
  {do:'Install light',verify:{source:'block',at:[2,64,0],is:'wall_torch'}},
] } });

it.each(['1.21.1','1.21.11'])('exposes one live discrepancy and rechecks it without substituting the requested block on %s',async version=>{
  const h=setup(version);
  try {
    expect((await h.run(check())).failed).not.toBe(true);
    const current = () => h.world.goalTable().list[0];
    const first = await h.run({done:1});
    expect(first.failed).toBe(true);
    expect(first.text).toContain('[2,64,0] 要 wall_torch，实见 torch');
    const again = await h.run({done:1});
    expect(again.failed).toBe(true);
    expect(again.text).toContain('实见 torch');
    expect(again.text.length).toBeLessThan(first.text.length);
    expect(again).not.toHaveProperty('endsTurn');
    expect(current().plan.steps[0].verify[0].is).toBe('wall_torch');
    expect(current().plan.steps[0].state).toBe('pending');
    h.set(2,64,0,'stone');
    expect((await h.run({done:1})).text).toContain('实见 stone');
    h.set(2,64,0,'wall_torch');
    expect((await h.run({done:1})).failed).not.toBe(true);
    expect(current()).toBeUndefined();
  } finally { h.close(); }
});

it('keeps the structural rejection and the pending block mismatch together',async()=>{
  const h=setup('1.21.11');
  try {
    await h.run(check('Build a shelter'));
    const a=await h.run({done:1});
    expect(a.failed).toBe(true);
    expect(a.text).toContain('住所尚未验收');
    expect(a.text).toContain('[2,64,0] 要 wall_torch，实见 torch');
    h.set(2,64,0,'wall_torch');
    const b=await h.run({done:1});
    expect(b.failed).toBe(true);
    expect(b.text).toContain('住所尚未验收');
    expect(b.text).not.toContain('实见 torch');
  } finally { h.close(); }
});

it('does not leak a previously seen or occluded block through failed verification',async()=>{
  const h=setup('1.21.11');
  try {
    await h.run(check());
    expect((await h.run({done:1})).text).toContain('实见 torch');
    for (const y of [64,65,66]) h.set(1,y,0,'stone');
    h.set(2,64,0,'diamond_block');
    const result=await h.run({done:1});
    expect(result.failed).toBe(true);
    expect(result.text).not.toMatch(/实见|diamond_block/);
    expect(result.text).toContain('尚未看清');
  } finally { h.close(); }
});

it('keeps an exact middle step pending even when both neighboring conditions can pass', async()=>{
  const h=setup('1.21.11');
  try {
    await h.run({add:{text:'Inspect the rest stop',plan:[
      {do:'Check the floor',verify:{source:'block',at:[0,63,0],is:'stone'}},
      ...check().add.plan,
      {do:'Confirm standing room',verify:{source:'block',at:[0,64,0],is:'air'}},
    ]}});
    const goal = h.world.goalTable().list[0];
    const r = await h.run({done:1});
    expect(r.text).toContain('1/3');
    expect(r.text).toContain('[2,64,0] 要 wall_torch，实见 torch');
    expect(goal.plan.steps.map((step:{state:string})=>step.state)).toEqual(['verified','pending','pending']);
    const ctx=h.world.goalProbeContext(h.bot);
    const visible=vi.spyOn(ctx,'visibleCell');
    const original=structuredClone(goal);
    expect(pendingBlockHint(goal,'minecraft:other',ctx)).toBe('');
    expect(pendingBlockHint({...goal,status:'paused'},ctx.dimension,ctx)).toBe('');
    expect(pendingBlockHint({...goal,status:'blocked'},ctx.dimension,ctx)).toBe('');
    expect(visible).not.toHaveBeenCalled();
    expect(pendingBlockHint(goal,ctx.dimension,ctx)).toContain('实见 torch');
    expect(goal).toEqual(original);
  } finally {h.close();}
});
