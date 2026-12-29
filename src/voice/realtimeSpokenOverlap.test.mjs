// The assistant is not cut off when the user talks over it, and the server
// makes no reply to speech that ends while a response is still being made. The
// client asks for that reply itself, once the response is done.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestVoiceUi } from '../testSupport/voiceUi.mjs';
import { GevRealtimeController } from './realtimeController.js';

function harness() {
  const sent = [];
  const controller = new GevRealtimeController({
    ui: createTestVoiceUi(),
    runner: async () => ({ ok: true }),
  });
  controller.dc = { readyState: 'open' };
  controller.sendRealtimeEvent = (event) => {
    sent.push(event);
    return true;
  };
  controller.debugLog = () => {};
  controller.setStatus = () => {};
  controller.setVoiceSpeaker = () => {};
  controller.recordUsage = () => {};
  const event = (payload) =>
    controller.handleRealtimeEvent({ data: JSON.stringify(payload) });
  return {
    controller,
    event,
    created: (id) => event({ type: 'response.created', response: { id } }),
    done: (id, status = 'completed') =>
      event({ type: 'response.done', response: { id, status } }),
    startSpeech: () => event({ type: 'input_audio_buffer.speech_started' }),
    async endSpeech(itemId) {
      await event({
        type: 'input_audio_buffer.speech_stopped',
        item_id: itemId,
      });
      await event({ type: 'input_audio_buffer.committed', item_id: itemId });
    },
    heard: (itemId, transcript) =>
      event({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: itemId,
        transcript,
      }),
    replies: () => sent.filter((e) => e.type === 'response.create'),
  };
}

test('speech that ends during a reply is answered once that reply is done', async () => {
  const h = harness();
  await h.created('a');
  await h.startSpeech();
  await h.endSpeech('item-1');
  await h.heard('item-1', 'How far is it to Pietermaritzburg?');
  assert.equal(h.replies().length, 0, 'not while the reply is still made');
  await h.done('a');
  assert.deepEqual(h.replies(), [{ type: 'response.create' }]);
  await h.created('b');
  await h.done('b');
  assert.equal(h.replies().length, 1, 'answered once');
});

test('speech begun before a reply was created and ended during it is answered', async () => {
  const h = harness();
  await h.startSpeech();
  await h.created('a');
  await h.endSpeech('item-1');
  await h.done('a');
  assert.equal(h.replies().length, 1);
});

test('the server refusing its own reply to that speech does not lose the answer', async () => {
  const h = harness();
  await h.created('a');
  await h.startSpeech();
  await h.endSpeech('item-1');
  await h.event({
    type: 'error',
    error: {
      type: 'invalid_request_error',
      code: 'conversation_already_has_active_response',
    },
  });
  await h.done('a');
  assert.equal(h.replies().length, 1);
});

test('speech with no reply in progress is left to the server', async () => {
  const h = harness();
  await h.created('a');
  await h.done('a');
  await h.startSpeech();
  await h.endSpeech('item-1');
  await h.created('b');
  await h.done('b');
  assert.equal(h.replies().length, 0);
});

test('a sound with no words during a reply is not answered', async () => {
  const h = harness();
  await h.created('a');
  await h.startSpeech();
  await h.endSpeech('item-1');
  await h.heard('item-1', ' ');
  await h.done('a');
  assert.equal(h.replies().length, 0);
});

test('a wordless sound does not drop the question spoken after it', async () => {
  const h = harness();
  await h.created('a');
  await h.startSpeech();
  await h.endSpeech('item-1');
  await h.startSpeech();
  await h.endSpeech('item-2');
  await h.heard('item-1', '');
  await h.done('a');
  assert.equal(h.replies().length, 1);
});

test('a wordless sound after the question does not drop the question', async () => {
  const h = harness();
  await h.created('a');
  await h.startSpeech();
  await h.endSpeech('item-1');
  await h.heard('item-1', 'Take me to the N3 highway');
  await h.startSpeech();
  await h.endSpeech('item-2');
  await h.heard('item-2', '');
  await h.done('a');
  assert.equal(h.replies().length, 1);
});

test('speech and a typed message during one reply share one answer', async () => {
  const h = harness();
  await h.created('a');
  await h.startSpeech();
  await h.endSpeech('item-1');
  h.controller.sendTextCommand('zoom in');
  await h.done('a');
  await h.created('b');
  await h.done('b');
  assert.equal(h.replies().length, 1);
});

test('speech over a reply that failed is still answered', async () => {
  const h = harness();
  await h.created('a');
  await h.startSpeech();
  await h.endSpeech('item-1');
  await h.done('a', 'failed');
  assert.equal(h.replies().length, 1);
});

test('the reply does not start while the user is speaking again', async () => {
  const h = harness();
  await h.created('a');
  await h.startSpeech();
  await h.endSpeech('item-1');
  await h.startSpeech();
  await h.done('a');
  assert.equal(h.replies().length, 0, 'the server answers when they finish');
});

test('ending the session drops the waiting answer', async () => {
  const h = harness();
  await h.created('a');
  await h.startSpeech();
  await h.endSpeech('item-1');
  h.controller._turns.reset();
  await h.created('b');
  await h.done('b');
  assert.equal(h.replies().length, 0);
});
