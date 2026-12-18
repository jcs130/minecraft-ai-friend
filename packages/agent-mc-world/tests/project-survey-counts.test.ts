import { expect, it, vi } from 'vitest';
import { acceptBlueprint } from '../core/blueprint-plan.ts';
import { installWorldIdentity } from '../core/world-scope.ts';
import { methodHarness } from './method-harness.ts';

it('shares full inspect counts with goal and idle reads without changing the binding or rescanning', async () => {
  const h = methodHarness('1.21.1'), w = h.world as any, bot = h.bot as any;
  const detach = installWorldIdentity(bot);
  try {
    w.bridge.retune = () => {};
    bot._client.emit('respawn', {worldName:'minecraft:test'});
    w.goalTable();
    const design = acceptBlueprint({size_xyz:[3,1,1], axis_order:'YZX', site_mode:'new',
      palette:['minecraft:air','minecraft:cobblestone'], layers:[[[1,1,1]]]});
    if (!design.ok) throw Error(JSON.stringify(design));
    const key = 'arch';
    w.blueprints.save({key,name:'arch'},design);
    w.blueprints.bind(key,[5,64,7],Date.now()-1000);
    w.blueprints.progress(key,0,{matchedCells:2,totalCells:3});
    w.setGoal({add:{text:'build',blueprint:key,plan:[{do:'build',judgment:'check on site'}]}});
    w.setGoal({block:{slot:1,reason:'site access'}});
    h.set(5,64,7,'cobblestone');
    h.set(6,64,7,'stone');
    const binding = w.blueprints.binding(key);
    const inspect = () => w.blueprintInspect({kind:'inspect',key});
    const read = () => h.world.tools().find(t=>t.name==='mc_goal')!.handler({},{role:'test',log:h.host.log}) as any;
    expect(inspect().text).toContain('1/3 格，冲突 1 格');
    const scan = vi.spyOn(w,'localProjectReading');
    const result = await read();
    expect(result.data.projectReadings[0].summary).toContain('现场匹配1/3格，冲突1格');
    expect(w.requestFacts().idleWork.project.summary).toContain('现场匹配1/3格，冲突1格');
    expect(scan.mock.calls.filter(([,waterOnly])=>!waterOnly)).toHaveLength(0);
    expect(binding.matchedCells).toBe(2);
    w.blueprintPlacementLives.set(bot,1);
    expect(w.billSurvey(key,'peek')).toBeNull();
    bot.blockAt = () => null;
    inspect();
    expect((await read()).data.projectReadings[0].summary).toContain('上次匹配2/3格');
    expect(binding.matchedCells).toBe(2);
    expect(h.exec.status().running).toBeNull();
  } finally { detach(); h.close(); }
});
