import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestVoiceUi } from '../testSupport/voiceUi.mjs';
import { GevRealtimeController } from './realtimeController.js';
import { MAX_TOOL_ROUNDS } from './realtimeProtocol.js';

function harness() {
  const sent = [];
  const controller = new GevRealtimeController({
    ui: createTestVoiceUi(),
    runner: async () => ({ ok: true, action: 'set_layer_visibility' }),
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
  controller.captureViewportScreenshot = async () => null;
  controller.cancelRadioHandoff = () => {};
  return { controller, sent };
}

const event = (controller, payload) =>
  controller.handleRealtimeEvent({ data: JSON.stringify(payload) });

/** One model response that calls one tool, then its follow-up reply. */
async function round(controller, sent, index) {
  const id = `response-${index}`;
  controller.updateResponseState({
    type: 'response.created',
    response: { id },
  });
  await event(controller, {
    type: 'response.function_call_arguments.done',
    response_id: id,
    item_id: `item-${index}`,
    call_id: `call-${index}`,
    name: 'set_layer_visibility',
    arguments: JSON.stringify({ layerId: 'flights', enabled: true }),
  });
  controller.updateResponseState({
    type: 'response.done',
    response: { id, status: 'completed' },
  });
  return sent.filter((e) => e.type === 'response.create').at(-1).response;
}

/** The spoken follow-up reply runs and ends without tools. */
function answer(controller, index) {
  const id = `answer-${index}`;
  controller.updateResponseState({
    type: 'response.created',
    response: { id },
  });
  controller.updateResponseState({
    type: 'response.done',
    response: { id, status: 'completed' },
  });
}

test('tool rounds in one user turn stop at the cap with an answer', async () => {
  const { controller, sent } = harness();
  await event(controller, { type: 'input_audio_buffer.speech_started' });
  for (let i = 1; i < MAX_TOOL_ROUNDS; i++) {
    const reply = await round(controller, sent, i);
    assert.equal(reply.tool_choice, undefined, `round ${i} may call tools`);
  }
  const last = await round(controller, sent, MAX_TOOL_ROUNDS);
  assert.equal(last.tool_choice, 'none');
  assert.match(last.instructions, /no tools are available in this reply/);
});

test('a new user turn starts the tool round count again', async () => {
  const { controller, sent } = harness();
  for (let i = 1; i < MAX_TOOL_ROUNDS; i++) await round(controller, sent, i);
  answer(controller, 1);
  await event(controller, { type: 'input_audio_buffer.speech_started' });
  const reply = await round(controller, sent, MAX_TOOL_ROUNDS);
  assert.equal(reply.tool_choice, undefined);
  answer(controller, 2);
  for (let i = 1; i < MAX_TOOL_ROUNDS; i++) {
    await round(controller, sent, 100 + i);
    answer(controller, 100 + i);
  }
  controller.sendTextCommand('and the ships');
  answer(controller, 3);
  const typed = await round(controller, sent, MAX_TOOL_ROUNDS + 1);
  assert.equal(typed.tool_choice, undefined);
});
