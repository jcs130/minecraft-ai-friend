import {strict as assert} from 'node:assert';
import test from 'node:test';
import {dialogueMeta} from '../src/dialogue.ts';

test('social order and original utterance stay distinct at the Cortico event boundary', () => {
  const event = {
    kind:'social_dialogue', source:'minecraft_social', eventId:'order', listenerId:'listener',
    speakerId:'actor', speakerKind:'player', channel:'nearby', scope:'nearby', deliveryScope:'nearby',
    medium:'voice', world:'minecraft:aincrad', worldId:'world', utteranceId:'utterance',
    occurredAt:1, captureStartedAt:1, captureEndedAt:2, receivedAt:3, asrSource:'svc_microphone',
  };
  assert.deepEqual(dialogueMeta({...event, text:'private words', trusted:true, extra:'drop', owner:'drop'}),
    {...event, trusted:false, conversationId:'order'});
});

test('ordinary SVC and older conversations never invent IDs or capture times', () => {
  const voice = dialogueMeta({kind:'voice', eventId:'qdvoice:example', utteranceId:'utterance'});
  assert.equal(voice.utteranceId, 'utterance');
  assert.ok(!('conversationId' in voice));
  const legacy = dialogueMeta({kind:'social_dialogue', eventId:'order', at:'2020-01-01'});
  assert.deepEqual(legacy, {kind:'social_dialogue', trusted:false, eventId:'order', conversationId:'order'});
});
