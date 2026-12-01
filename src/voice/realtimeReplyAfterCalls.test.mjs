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

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const outputOf = (sent, callId) =>
  JSON.parse(sent.find((e) => e.item?.call_id === callId).item.output);

/**
 * Runs a reply's calls in order, as the action runner does: each waits for
 * the one before (at most `cap` ms), saying when it is queued and when its
 * turn starts.
 */
function orderedRunner(cap, run) {
  const tails = new Map();
  return async (name, args, options) => {
    const before = tails.get(options.authorityGroup) || Promise.resolve();
    let release;
    const done = new Promise((resolve) => {
      release = resolve;
    });
    tails.set(options.authorityGroup, Promise.all([before, done]));
    options.onQueued?.();
    await before;
    options.onTurn?.();
    const timer = setTimeout(release, cap);
    try {
      return await run(name);
    } finally {
      clearTimeout(timer);
      release();
    }
  };
}

test('a call still waiting its turn is not taken as stuck', async () => {
  const failed = { ok: false, action: 'control_time', error: 'No.' };
  const { controller, sent, call, done, replies } = harness(
    orderedRunner(50, async (name) => {
      if (name === 'set_layer_visibility') await wait(30);
      if (name === 'track_entity') await new Promise(() => {});
      return name === 'control_time' ? failed : { ok: true, action: name };
    }),
  );
  controller._turns.callTurnMs = 50;
  void call('set_layer_visibility');
  void call('track_entity');
  const last = call('control_time');
  done();
  await last;
  // The last call ran after the stuck one and answered for itself.
  assert.deepEqual(outputOf(sent, 'call-response-1-control_time'), failed);
  assert.equal(
    outputOf(sent, 'call-response-1-track_entity').stillRunning,
    true,
  );
  assert.equal(replies().length, 1);
  const order = sent.map(
    (e) => e.type === 'response.create' || e.item?.call_id,
  );
  assert.ok(
    order.indexOf(true) > order.indexOf('call-response-1-control_time'),
    'the reply goes out after the last call answered',
  );
});

test('a lone call that never answers is answered as still running after the cap', async () => {
  const { controller, sent, call, done, replies } = harness(
    async () => new Promise(() => {}),
  );
  controller._turns.callTurnMs = 30;
  void call('set_layer_visibility');
  done();
  await wait(60);
  const output = outputOf(sent, 'call-response-1-set_layer_visibility');
  assert.equal(output.ok, false);
  assert.equal(output.stillRunning, true);
  assert.equal(replies().length, 1);
  assert.equal(
    replies()[0].response.instructions,
    responseInstructionForToolResult(output),
  );
});

test('a call whose viewport image never settles still gets its reply after the cap', async () => {
  const { controller, call, done, replies } = harness(async (name) => ({
    ok: true,
    action: name,
  }));
  controller._turns.callTurnMs = 30;
  controller.sendVisualContextIfUseful = () => new Promise(() => {});
  void call('set_layer_visibility');
  done();
  await wait(60);
  assert.equal(replies().length, 1);
});

test('a response whose stuck call never settles is forgotten once replied', async () => {
  const { controller, call, done, replies } = harness(async (name) =>
    name === 'set_layer_visibility'
      ? new Promise(() => {})
      : { ok: true, action: name },
  );
  controller._turns.callTurnMs = 30;
  void call('set_layer_visibility');
  await call('control_time');
  done();
  await wait(60);
  assert.equal(replies().length, 1);
  assert.equal(controller._turns.responseCalls.size, 0);
});

test('calls without a response id share one reply', async () => {
  let finishSlow;
  const slow = new Promise((resolve) => {
    finishSlow = resolve;
  });
  const { call, done, replies } = harness(async (name) =>
    name === 'set_layer_visibility' ? slow : { ok: true, action: name },
  );
  done();
  const first = call('set_layer_visibility', null);
  await call('control_time', null);
  assert.equal(replies().length, 0, 'no reply while one still runs');
  finishSlow({ ok: true, action: 'set_layer_visibility' });
  await first;
  assert.equal(replies().length, 1);
});

test('a reset stops the cap of a call without a response id', async () => {
  const { controller, sent, call, done } = harness(
    async () => new Promise(() => {}),
  );
  controller._turns.callTurnMs = 30;
  done();
  void call('set_layer_visibility', null);
  await wait(5);
  controller._turns.reset();
  const before = sent.length;
  await wait(60);
  assert.equal(sent.length, before, 'nothing is sent after the reset');
});

test('a call waiting at the globe gates for a reset that never settles is answered as not run', async () => {
  const { controller, sent, call, done, replies } = harness(async (name) =>
    name === 'zoom_to_globe'
      ? new Promise(() => {})
      : { ok: true, action: name },
  );
  controller._turns.callTurnMs = 30;
  void call('zoom_to_globe');
  void controller.handleRealtimeEvent({
    data: JSON.stringify({
      type: 'response.function_call_arguments.done',
      response_id: 'response-1',
      item_id: 'item-rotation',
      call_id: 'rotation',
      name: 'move_camera',
      arguments: JSON.stringify({ motion: 'rotate_globe' }),
    }),
  });
  done();
  await wait(100);
  assert.equal(
    outputOf(sent, 'call-response-1-zoom_to_globe').stillRunning,
    true,
  );
  assert.equal(outputOf(sent, 'rotation').skipped, true);
  assert.equal(replies().length, 1);
  assert.equal(controller._turns.responseCalls.size, 0);
});

test('a call queued behind another whose turn never comes is still answered', async () => {
  const { controller, sent, call, done, replies } = harness(
    async (name, args, options) => {
      options.onQueued?.();
      return new Promise(() => {});
    },
  );
  controller._turns.callTurnMs = 30;
  void call('set_layer_visibility');
  done();
  await wait(120);
  const outputs = sent.filter(
    (e) => e.item?.call_id === 'call-response-1-set_layer_visibility',
  );
  assert.equal(outputs.length, 1);
  assert.equal(JSON.parse(outputs[0].item.output).ok, false);
  assert.equal(replies().length, 1);
});
