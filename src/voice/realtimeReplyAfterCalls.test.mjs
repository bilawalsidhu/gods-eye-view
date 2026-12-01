// One reply answers all the calls a response made: it waits for the last of
// them, and is told about the first that did not complete.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestVoiceUi } from '../testSupport/voiceUi.mjs';
import { GevRealtimeController } from './realtimeController.js';
import { responseInstructionForToolResult } from './realtimeProtocol.js';

function harness(runner) {
  const sent = [];
  const controller = new GevRealtimeController({
    ui: createTestVoiceUi(),
    runner,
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
  const begin = (id = 'response-1') =>
    controller.updateResponseState({
      type: 'response.created',
      response: { id },
    });
  begin();
  const call = (name, id = 'response-1') =>
    controller.handleRealtimeEvent({
      data: JSON.stringify({
        type: 'response.function_call_arguments.done',
        response_id: id,
        item_id: `item-${id}-${name}`,
        call_id: `call-${id}-${name}`,
        name,
        arguments: '{}',
      }),
    });
  const done = (id = 'response-1') =>
    controller.updateResponseState({
      type: 'response.done',
      response: { id, status: 'completed' },
    });
  const replies = () => sent.filter((e) => e.type === 'response.create');
  return { controller, sent, begin, call, done, replies };
}

test('one reply answers all the calls of a response, once the last has finished', async () => {
  let finishSlow;
  const slow = new Promise((resolve) => {
    finishSlow = resolve;
  });
  const { sent, call, done, replies } = harness(async (name) =>
    name === 'set_layer_visibility' ? slow : { ok: true, action: name },
  );
  const first = call('set_layer_visibility');
  await call('control_time');
  done();
  assert.equal(replies().length, 0, 'no reply while a call still runs');
  finishSlow({ ok: true, action: 'set_layer_visibility' });
  await first;
  assert.equal(replies().length, 1, 'one reply for both');
  assert.equal(
    sent.filter((e) => e.item?.type === 'function_call_output').length,
    2,
  );
});

test('a reply for several calls is told about the one that failed, though a later one completed', async () => {
  const failed = { ok: false, action: 'track_entity', error: 'No match.' };
  const { call, done, replies } = harness(async (name) =>
    name === 'track_entity' ? failed : { ok: true, action: name },
  );
  await call('track_entity');
  await call('set_visual_style');
  done();
  assert.equal(replies().length, 1);
  assert.equal(
    replies()[0].response.instructions,
    responseInstructionForToolResult(failed),
  );
});

test('a reply stops waiting for a call that never answers once the turn cap passes', async () => {
  const { controller, call, done, replies } = harness(async (name) =>
    name === 'set_layer_visibility'
      ? new Promise(() => {})
      : { ok: true, action: name },
  );
  controller._turns.callTurnMs = 30;
  void call('set_layer_visibility');
  await call('control_time');
  done();
  assert.equal(replies().length, 0, 'the reply waits within the cap');
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(replies().length, 1);
});

test('one reply when a call is still finishing after the others have answered', async () => {
  let finishShot;
  const shot = new Promise((resolve) => {
    finishShot = resolve;
  });
  const failed = { ok: false, action: 'set_layer_visibility', error: 'No.' };
  const { controller, call, done, replies } = harness(async (name) =>
    name === 'set_layer_visibility' ? failed : { ok: true, action: name },
  );
  // The first call's handler is still busy after its result is out.
  controller.sendVisualContextIfUseful = (result) =>
    result.action === 'set_layer_visibility' ? shot : undefined;
  const first = call('set_layer_visibility');
  await call('control_time');
  done();
  assert.equal(replies().length, 0, 'no reply while a handler still runs');
  finishShot();
  await first;
  assert.equal(replies().length, 1);
  assert.equal(
    replies()[0].response.instructions,
    responseInstructionForToolResult(failed),
  );
  // Later events flush nothing more for that response.
  done();
  assert.equal(replies().length, 1);
});

test("a reply waits only for its own response's calls", async () => {
  const { begin, call, done, replies } = harness(async (name) =>
    name === 'set_layer_visibility'
      ? new Promise(() => {})
      : { ok: true, action: name },
  );
  void call('set_layer_visibility');
  done();
  begin('response-2');
  await call('control_time', 'response-2');
  done('response-2');
  assert.equal(replies().length, 1);
});
