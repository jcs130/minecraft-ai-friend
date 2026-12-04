import { describe, expect, it } from 'vitest';
import { Vec3 } from 'vec3';
import { executionFactParts, executionFactKeys, executionFeedbackContext, hasExecutionFeedbackContext, projectDecisionEvidence } from '../src/context.ts';
import { methodHarness } from './method-harness.ts';

describe('source-owned execution context', () => {
  it('closes source-owned dependencies after a narrow override without loading unrelated facts', () => {
    const facts={partDependencies:{gear:['equip','inventoryIds'],equip:['gear'],inventoryIds:['gear','missing']},
      parts:[{key:'gear',text:'bag: spare gold boots'},{key:'equip',text:'worn: iron chestplate and leggings'},
        {key:'inventoryIds',text:'golden_boots'},{key:'farm',text:'unrelated'}]};
    expect(executionFactKeys(facts,['gear','gear'],false)).toEqual(['gear','equip','inventoryIds','missing']);
    const selected=executionFactParts(facts,['gear'],false);
    expect(selected.map(p=>p.text)).toEqual(['bag: spare gold boots','worn: iron chestplate and leggings',
      'golden_boots','[当前分区不可用；旧值不作现场]']);
    expect(executionFactParts(facts,[],false)).toEqual([]);
    expect(facts.parts).toHaveLength(4);
    const rig=methodHarness('1.21.1');
    try { expect(executionFactKeys(rig.world.requestFacts(),['gear'],false)).toEqual(['gear','equip','inventoryIds','carriedInventory']); }
    finally {rig.close();}
  });

  it('keeps bounded original evidence, explicit omissions and read routes without declaring completion', () => {
    const original=[{id:'failed',kind:'event' as const,source:'fixture',observedAt:'2026-11-13T00:00:00Z',
      text:'ACCEPTED'+'.'.repeat(4000)+'NATIVE_FAILED_NO_ITEM_USED',read:{cursor:22}},
      {id:'huge',kind:'fact' as const,source:'fixture',observedAt:null,text:'x'.repeat(12000),read:{key:'bag'}},
      {id:'more',kind:'call' as const,source:'fixture',observedAt:null,text:'x'.repeat(4000),read:{callId:'original'}}];
    const copy=JSON.stringify(original),view=projectDecisionEvidence(original,{maxChars:2048,maxItemChars:1200});
    expect(view.evidenceChars).toBeLessThanOrEqual(2048);
    expect(view.items[0].text).toContain('NATIVE_FAILED_NO_ITEM_USED');
    expect(view.items[0].truncated).toBe(true);expect(view.complete).toBe(false);
    expect(view.omitted.length).toBeGreaterThan(0);expect(view.omitted[0].read).toBeTruthy();
    expect(view).not.toHaveProperty('goalCompleted');expect(JSON.stringify(original)).toBe(copy);
  });
  it('binds server feedback to the original text without establishing an action result', () => {
    const text = 'Directory entry: fixture_site';
    const marker = executionFeedbackContext(text);
    expect(hasExecutionFeedbackContext(text, marker)).toBe(true);
    expect(hasExecutionFeedbackContext(`${text} changed`, marker)).toBe(false);
    expect(hasExecutionFeedbackContext(text, { ...marker, protocol: 'other' })).toBe(false);
    expect(hasExecutionFeedbackContext(text, null)).toBe(false);
    expect(marker).not.toHaveProperty('taskId');
    expect(marker).not.toHaveProperty('completed');
  });
  it('budgets the complete serialized projection and pages every omitted original', () => {
    const originals = Array.from({length: 90}, (_, i) => ({id:`fact:${i}`,kind:'fact' as const,
      source:'server',observedAt:null,text:'CURRENT_FACT_\n"'.repeat(800),
      read:{tool:'read',id:`fact:${i}`,assignmentId:'same-assignment'}}));
    for (const maxChars of [1024, 2048, 6000, 24000]) {
      const covered = new Set<number>(); let offset = 0;
      for (let page = 0; page < 90; page++) {
        const view = projectDecisionEvidence(originals,{maxChars,offset,envelope:{assignmentId:'same-assignment'}});
        expect(JSON.stringify(view).length).toBe(view.evidenceChars);
        expect(view.evidenceChars).toBeLessThanOrEqual(maxChars);
        for (const item of [...view.items,...view.omitted]) covered.add(item.index);
        if (view.nextOffset === null) break;
        expect(view.nextOffset).toBeGreaterThan(offset); offset = view.nextOffset;
      }
      expect(covered.size).toBe(originals.length);
    }
    const huge = projectDecisionEvidence([{...originals[0],read:{path:'x'.repeat(20000)}}],{maxChars:1024});
    expect(huge.omitted).toEqual([{index:0,originalChars:originals[0].text.length,metadataTruncated:true}]);
    expect(huge.complete).toBe(false);
    expect(JSON.stringify(huge).length).toBeLessThanOrEqual(1024);
    expect(()=>projectDecisionEvidence(originals,{maxChars:1024,envelope:{body:'x'.repeat(1024)}})).toThrow(/envelope/);
    expect(()=>projectDecisionEvidence(originals,{offset:-1})).toThrow(/page/);
    expect(()=>projectDecisionEvidence(originals,{envelope:{complete:true}})).toThrow(/Reserved/);
  });

  it('keeps compact references when host metadata takes nearly all of the budget', () => {
    const original = {id:'fact:large', kind:'fact' as const, source:'server', observedAt:null,
      text:'a'.repeat(2000), read:{path:'b'.repeat(20000)}};
    const options = {maxChars:1024,envelope:{body:'x'.repeat(747)}};
    const page = projectDecisionEvidence([original, original], options);
    expect(page.items).toEqual([]);
    expect(page.omitted).toEqual([{index:0,originalChars:2000,metadataTruncated:true}]);
    expect(page.nextOffset).toBe(1);
    expect(page.evidenceChars).toBe(JSON.stringify(page).length);
    expect(page.evidenceChars).toBeLessThanOrEqual(1024);
    const last = projectDecisionEvidence([original, original], {...options,offset:page.nextOffset!});
    expect(last.omitted.map(item => item.index)).toEqual([1]);
    expect(last.nextOffset).toBeNull();
    expect(last.evidenceChars).toBeLessThanOrEqual(1024);
  });

  it('includes producer-required current state for a body owner while preserving optional focus and semantic digests', () => {
    const current = {
      executionPartKeys: ['queue', 'lastTask'],
      parts: [
        { key: 'place', text: 'Current location' },
        { key: 'queue', text: 'Task 19 running', stateRevision: `sha256:${'a'.repeat(64)}` },
        { key: 'lastTask', text: 'Task 18 failed at 12:00' },
        { key: 'farm', text: 'Unrelated farm details' },
      ],
    };
    const parts = executionFactParts(current, ['place'], true);
    expect(parts.map(part => part.key)).toEqual(['place', 'queue', 'lastTask']);
    expect(parts[1]).toEqual(current.parts[1]);
    expect(executionFactParts(current, ['place'], false).map(part => part.key)).toEqual(['place']);
    expect(parts).not.toContainEqual(current.parts[3]);
    expect(executionFactParts({ executionPartKeys: ['queue'], parts: [] }, ['place'], true))
      .toEqual([{ key: 'place', text: '[当前分区不可用；旧值不作现场]' }, { key: 'queue', text: '[当前分区不可用；旧值不作现场]' }]);
    expect(executionFactParts({ parts: current.parts }, ['place'], true)).toEqual([current.parts[0]]);
  });

  it('delivers the water travel option to a narrowly scoped body owner and drops it after leaving water', () => {
    const rig = methodHarness('1.21.1');
    try {
      rig.set(0,64,0,'water');
      const facts=rig.world.requestFacts()!;
      expect(facts.partKeys).toContain('travelOptions');
      expect(facts.executionPartKeys).toContain('travelOptions');
      const ownerFacts=executionFactParts(facts,['body','gear','sample'],true);
      const option=ownerFacts.find(part=>part.key==='travelOptions')!.text;
      expect(option).toContain('mc_options {"intent":"water"}');
      expect(option).toContain('当前位置触水');
      expect(option.length).toBeLessThan(500);
      expect(option).toContain('已同步随身候选木料');
      expect(option).toContain('goto 只步行/游泳');
      expect(ownerFacts.some(part=>part.key==='options')).toBe(false);
      expect(executionFactParts(facts,['body'],false).some(part=>part.key==='travelOptions')).toBe(false);
      expect(facts.options?.options.find(choice=>choice.id==='core.boat')?.read)
        .toContainEqual({tool:'mc_knowledge',args:{kind:'recipe',query:'boat'}});
      rig.set(0,64,0,'air');
      const ashore=rig.world.requestFacts()!;
      expect(ashore.executionPartKeys).not.toContain('travelOptions');
      expect(ashore.parts?.some(part=>part.key==='travelOptions')).toBe(false);
    } finally { rig.close(); }
  });

  it('delivers mountOptions and animalOptions dynamically to body owners and drops them once absent', () => {
    const rig = methodHarness('1.21.1');
    try {
      const baseline = rig.world.requestFacts()!;
      expect(baseline.executionPartKeys).not.toContain('mountOptions');
      expect(baseline.executionPartKeys).not.toContain('animalOptions');
      expect(baseline.parts?.some(p => p.key === 'mountOptions' || p.key === 'animalOptions')).toBe(false);

      (rig.bot as any).entities = {
        31: { id: 31, name: 'horse', isValid: true, position: new Vec3(3.5, 64, 0.5), height: 1.6 },
        32: { id: 32, name: 'wolf', isValid: true, position: new Vec3(4.5, 64, 0.5), height: 0.85 },
      };
      (rig.bot.world as any).raycast = () => null;
      const withEntities = rig.world.requestFacts()!;
      expect(withEntities.partKeys).toContain('mountOptions');
      expect(withEntities.partKeys).toContain('animalOptions');
      expect(withEntities.executionPartKeys).toContain('mountOptions');
      expect(withEntities.executionPartKeys).toContain('animalOptions');
      const ownerParts = executionFactParts(withEntities, ['body', 'sample'], true);
      expect(ownerParts.find(p => p.key === 'mountOptions')?.text).toContain('horse#31');
      expect(ownerParts.find(p => p.key === 'animalOptions')?.text).toContain('wolf#32');
      expect(executionFactParts(withEntities, ['body'], false).some(p => p.key === 'mountOptions' || p.key === 'animalOptions')).toBe(false);

      (rig.bot as any).entities = {};
      const cleared = rig.world.requestFacts()!;
      expect(cleared.executionPartKeys).not.toContain('mountOptions');
      expect(cleared.executionPartKeys).not.toContain('animalOptions');
      expect(cleared.parts?.some(p => p.key === 'mountOptions' || p.key === 'animalOptions')).toBe(false);
    } finally {
      rig.close();
    }
  });

  it('marks native server packets and excludes player chat, whispers and login messages', async () => {
    const rig = methodHarness('1.21.1');
    try {
      (rig.world as any).hookMessageEvents(rig.bot);
      rig.bot.emit('message', { toString: () => 'Login message' }, 'system', null);
      (rig.world as any).hookedBots.add(rig.bot);
      rig.bot.emit('message', { toString: () => 'Directory entry: fixture_site' }, 'system', null);
      rig.bot.emit('message', { toString: () => 'Player quote: Directory entry' }, 'system', '12345678-1234-1234-1234-123456789012');
      rig.bot.emit('message', { toString: () => 'Public player words' }, 'chat', '12345678-1234-1234-1234-123456789012');
      rig.bot.emit('message', { translate: 'commands.message.display.incoming', toString: () => 'Private player words' }, 'system', null);
      await Promise.resolve();
      await Promise.resolve();
      const native = rig.host.events.find(row => row.text.includes('Directory entry: fixture_site'))!;
      expect(hasExecutionFeedbackContext(native.text, native.meta?.executionFeedback)).toBe(true);
      for (const row of rig.host.events.filter(row => row !== native))
        expect(row.meta?.executionFeedback).toBeUndefined();
      const facts = rig.world.requestFacts()!;
      expect(facts.executionPartKeys).toContain('queue');
      expect(facts.executionPartKeys).toContain('lastTask');
    } finally {
      rig.close();
    }
  });
});
