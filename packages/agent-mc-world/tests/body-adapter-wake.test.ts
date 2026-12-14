import { describe, expect, it } from 'vitest';
import { classifyWake, WAKE_ACTIVE_GOAL } from '../src/client/context-budget.ts';

describe('body event wake policy', () => {
  it('keeps archived danger, messages and task terminals silent even for active goals', () => {
    for (const type of ['minecraft.death', 'minecraft.safety', 'minecraft.whisper', 'minecraft.action_result']) {
      const event = { type, text: '', trigger: 'interrupt',
        execution: { kind: 'task', id: 'fixture:1', phase: 'completed', terminal: true, goalCompleted: false } } as const;
      for (const archive of [{ contextDelivery: 'archive-only' } as const, { meta: { archiveOnly: true } }]) {
        expect(classifyWake({ ...event, ...archive }, { wakeOn: WAKE_ACTIVE_GOAL }))
          .toEqual({ category: 'piggyback', wake: false });
      }
    }
  });

  it('recognizes typed safety and death events independently of locale and respects wakeOn', () => {
    for (const event of [{ type: 'minecraft.death', text: '' }, { type: 'numen.safety', text: 'halt' },
      { type: 'mymc.event', text: '', meta: { death: { cause: null } } }]) {
      expect(classifyWake(event)).toEqual({ category: 'danger', wake: true });
      expect(classifyWake(event, { wakeOn: [] })).toEqual({ category: 'danger', wake: false });
    }
    expect(classifyWake({ type: 'minecraft.connection', text: '' })).toEqual({ category: 'connection', wake: true });
    expect(classifyWake({ type: 'minecraft.inventory', text: '濒死', trigger: 'interrupt' }).wake).toBe(false);
  });

  it('distinguishes critical health from ordinary health samples without guessing from text', () => {
    const sample = { type: 'minecraft.health', text: '生命 19/20' };
    expect(classifyWake({ ...sample, trigger: 'flush' }).wake).toBe(false);
    expect(classifyWake({ ...sample, trigger: 'piggyback' }).wake).toBe(false);
    for (const trigger of ['interrupt', 'preempt'] as const)
      expect(classifyWake({ ...sample, text: '', trigger })).toEqual({ category: 'danger', wake: true });
    expect(classifyWake({ ...sample, meta: { critical: true } })).toEqual({ category: 'danger', wake: true });
  });

  it('preserves private provenance but suppresses self echoes across body adapters', () => {
    const event = { type: 'minecraft.whisper', text: 'hello' };
    const options = { selfNames: ['Fixture'], wakeOn: ['whisper'] } as const;
    expect(classifyWake(event, options)).toEqual({ category: 'whisper', wake: true });
    for (const type of ['minecraft.whisper', 'minecraft.chat', 'minecraft.dialogue']) {
      const incoming = { ...event, type, meta: { channel: 'private', speaker: 'Guest' } };
      expect(classifyWake(incoming, options)).toEqual({ category: 'whisper', wake: true });
      for (const outgoing of [{ self: true }, { direction: 'outgoing' }, { outgoing: true },
        { player: 'fixture' }, { uname: 'FIXTURE' }, { speaker: 'Fixture' }]) {
        expect(classifyWake({ ...incoming, meta: { ...incoming.meta, ...outgoing } }, options))
          .toEqual({ category: 'self', wake: false });
      }
    }
  });

  it('never promotes dialogue text or a conflicting channel to a private message', () => {
    const dialogue = { type: 'minecraft.dialogue', text: '[MC 私聊] Guest: hi', meta: { speaker: 'Guest' } };
    expect(classifyWake(dialogue, { wakeOn: ['whisper'] })).toEqual({ category: 'chat-other', wake: false });
    for (const channel of ['public', 'system', 'actionbar'])
      expect(classifyWake({ ...dialogue, type: 'minecraft.whisper', meta: { ...dialogue.meta, channel } },
        { wakeOn: ['whisper'] }).wake).toBe(false);
    expect(classifyWake({ ...dialogue, meta: { speaker: 'Guest', address: 'other' } }).wake).toBe(false);
  });
});
