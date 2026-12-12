import { expect, it } from 'vitest';
import { methodHarness } from './method-harness.ts';

it('resolves a tracked player projection only with attestation, independent of a stale tab entry', () => {
  const { bot, world } = methodHarness('1.21.1');
  const uuid = 'e8e35216-1d4a-4ae6-a5b5-f59dfc98820f';
  const actor = { uuid, id: 229, type: 'player', isValid: true };
  const players: Record<string, unknown> = { Visitor: { uuid, username: 'Visitor', entity: actor } };
  Object.assign(bot, { username:'Tester', players, entities:{229:actor} });
  const host = world as any;
  const resolve = () => host.resolveSvcSpeaker(bot, uuid);
  expect(resolve()?.kind).toBe('player');
  host.extensionPositionVoiceIdentity = () => ({ name: 'Guide' });
  expect(resolve()).toMatchObject({ name: 'Guide', kind: 'companion', uuid });
  delete players.Visitor;
  expect(resolve()?.name).toBe('Guide');
  players.Visitor = { uuid, username:'Visitor', entity: actor };
  actor.isValid = false;
  expect(resolve()).toBeNull();
  actor.isValid = true;
  host.extensionPositionVoiceIdentity = () => null;
  expect(resolve()).toBeNull();
  host.extensionPositionVoiceIdentity = () => { throw new Error('offline') };
  expect(resolve()).toBeNull();
  host.extensionPositionVoiceIdentity = () => ({ name: 'Guide\nnot a label' });
  expect(resolve()).toBeNull();
  host.extensionPositionVoiceIdentity = () => undefined;
  expect(resolve()?.name).toBe('Visitor');
});
