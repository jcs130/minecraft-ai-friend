import { describe, expect, it } from 'vitest';
import { queryMinecraftKnowledge, readMinecraftKnowledge } from '../core/knowledge.ts';
import { compactOptionsForText, minecraftOptionsFromSnapshot, readMinecraftOptions, renderMinecraftOptionIndex } from '../core/options.ts';
import { readSkillHelp } from '../core/skills.ts';
import type { WorldSnapshot } from '../core/terrain.ts';
import { VANILLA_ACTIVITY_REFERENCES } from '../core/vanilla-activities.ts';

describe('optional vanilla Minecraft lifestyle & sandbox activity references', () => {
  it.each(['1.21.1', '1.21.11'] as const)(
    'exposes all bounded read-only activity references on Java %s with valid registered skills and bilingual search',
    (version) => {
      const listed = readMinecraftKnowledge({ kind: 'activity', limit: 10 }, version) as any;
      expect(listed.currentWorldVerified).toBe(false);
      expect(listed.total).toBe(VANILLA_ACTIVITY_REFERENCES.length);
      expect(listed.nextOffset).toBeNull();
      expect(listed.entries.every((e: any) => !('content' in e) && !('sources' in e))).toBe(true);

      for (const card of VANILLA_ACTIVITY_REFERENCES) {
        const full = readMinecraftKnowledge({ id: `activity/${card.name}` }, version) as any;
        expect(full.currentWorldVerified).toBe(false);
        expect(full.entry.id).toBe(`activity/${card.name}`);
        expect(full.entry.kind).toBe('activity');
        expect(Buffer.byteLength(full.entry.content)).toBeLessThanOrEqual(2000);
        expect(full.entry.sources.length).toBeGreaterThan(0);
        expect(full.entry.relatedSkills.length).toBeGreaterThan(0);
        for (const skill of full.entry.relatedSkills as string[]) {
          expect(readSkillHelp({ skill })).not.toHaveProperty('error');
        }
        expect(full.entry.relatedReads.length).toBeGreaterThan(0);
        for (const id of full.entry.relatedReads as string[]) {
          expect(readMinecraftKnowledge({ id }, version)).toMatchObject({ entry: { id } });
        }
      }

      const fishSearch = readMinecraftKnowledge({ query: '钓鱼 栈桥', kind: 'activity', limit: 2 }, version) as any;
      expect(fishSearch.entries[0]?.id).toBe('activity/fishing');

      const cookSearch = readMinecraftKnowledge({ query: 'cooking kitchen bakery', kind: 'activity', limit: 2 }, version) as any;
      expect(cookSearch.entries[0]?.id).toBe('activity/cooking_hearth');

      const villageSearch = readMinecraftKnowledge({ query: '村庄 交易', kind: 'activity', limit: 2 }, version) as any;
      expect(villageSearch.entries[0]?.id).toBe('activity/village_life');

      const homeSearch = readMinecraftKnowledge({ query: '选址建家 庭院', kind: 'activity', limit: 2 }, version) as any;
      expect(homeSearch.entries[0]?.id).toBe('activity/homestead_building');
    },
  );

  it('keeps legacy 1.20.6 empty, preserves exact 1.21.1 guide count, and includes activities in source:all recall', async () => {
    const legacy = readMinecraftKnowledge({ kind: 'activity', limit: 10 }, '1.20.6') as any;
    expect(legacy.entries).toEqual([]);
    expect(() => readMinecraftKnowledge({ id: 'activity/fishing' }, '1.20.6')).toThrow(/not found/i);

    // Existing survival-knowledge guide count on 1.21.1 stays unchanged (11)
    const guides = readMinecraftKnowledge({ kind: 'guide', limit: 10 }, '1.21.1') as any;
    expect(guides.total).toBe(11);

    // Unified source:all search on 1.21.11 surfaces matching lifestyle activities
    const unified = await queryMinecraftKnowledge(
      { source: 'all', query: '钓鱼 做饭 村庄', limit: 5 },
      '1.21.11',
    ) as any;
    expect(unified.sections.vanilla.some((e: any) => String(e.id).startsWith('activity/'))).toBe(true);
  });

  it('surfaces core.sandbox-activities on demand via mc_options without bloating the default option index', () => {
    const snap = {
      realTime: '2026-12-07T00:00:00+08:00',
      invSynced: true,
      inventory: [{ name: 'bread', count: 4 }, { name: 'iron_sword', count: 1 }],
      equipment: [],
      entities: [],
      food: 20,
      inWater: false,
      oxygen: 20,
    } as unknown as WorldSnapshot;
    const state = { freeSlots: 12, task: null, travelling: false, restriction: null };
    const opts = minecraftOptionsFromSnapshot(snap, { bread: { foodPoints: 5 } }, { ...state, version: '1.21.11' });
    for (const version of [undefined, 'auto', '1.20.6', '1.21.5']) {
      const unsupported = minecraftOptionsFromSnapshot(snap, {}, { ...state, version });
      expect(unsupported.options.some(option => option.id === 'core.sandbox-activities')).toBe(false);
    }

    // Zero context bloat in the compact always-on option index
    expect(renderMinecraftOptionIndex(opts)).not.toContain('core.sandbox-activities');

    // Discoverable on demand under both explore and food intents
    for (const intent of ['explore', 'food'] as const) {
      const result = readMinecraftOptions(opts, { intent }) as { options: Array<{ id: string; read: Array<{ tool: string; args: Record<string, unknown> }> }> };
      const card = result.options.find(o => o.id === 'core.sandbox-activities');
      expect(card).toBeDefined();
      expect(card!.read).toContainEqual({ tool: 'mc_knowledge', args: { kind: 'activity', limit: 8 } });
      expect(card!.read).toContainEqual({ tool: 'mc_blueprint', args: {} });
      expect(compactOptionsForText(result)).toMatchObject({ options: expect.arrayContaining([
        expect.objectContaining({ id: card!.id, read: card!.read }),
      ]) });
    }
  });

  it('preserves water safety and distinct option provenance in compact travel text', () => {
    const snap = { realTime: '2026-12-07T00:00:00+08:00', invSynced: false, entities: [],
      inWater: true, oxygen: 8 } as unknown as WorldSnapshot;
    const snapshot = minecraftOptionsFromSnapshot(snap, {}, {
      version: '1.21.11', freeSlots: null, task: null, travelling: false, restriction: null,
    });
    const walk = snapshot.options.find(option => option.id === 'core.walk-route')!;
    const custom = { ...walk, source: { ...walk.source, reference: 'independent-route-reference' } };
    const discovery = readMinecraftOptions({
      ...snapshot, options: snapshot.options.map(option => option === walk ? custom : option),
    }, { intent: 'travel' });
    expect(compactOptionsForText(discovery)).toMatchObject({
      context: { inWater: true, headInWater: true, oxygen: 8 },
      options: expect.arrayContaining([expect.objectContaining({ id: walk.id, source: custom.source })]),
    });
  });
});
