// One reply answers all the calls a response made: it waits for the last of
// them, and is told about the first that did not complete.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestVoiceUi } from '../testSupport/voiceUi.mjs';
import { GevRealtimeController } from './realtimeController.js';
import {
  MAX_TOOL_ROUNDS,
  responseInstructionForToolResult,
} from './realtimeProtocol.js';
import { turns } from '../testSupport/until.mjs';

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

test("a count's output says what area it covers, whatever the reply is told about", async () => {
  const counted = {
    ok: true,
    tool: 'aircraft_in_area',
    data: { total: 3, counted_over: { kind: 'place_outline' } },
  };
  const { controller, sent, call, done, replies } = harness(async (name) =>
    name === 'aircraft_in_area' ? counted : { ok: true, action: name },
  );
  // The turn's last tool round, whose reply is told only that it was.
  for (let round = 1; round < MAX_TOOL_ROUNDS; round += 1)
    controller._turns.turnToolResponses.add(`earlier-${round}`);
  await call('aircraft_in_area');
  await call('set_visual_style');
  done();
  assert.doesNotMatch(replies()[0].response.instructions, /outline/);
  const [count, style] = sent
    .filter((e) => e.item?.type === 'function_call_output')
    .map((e) => JSON.parse(e.item.output));
  const { responseGuidance, ...result } = count;
  assert.match(
    responseGuidance,
    /^The count is inside the outline \(borders\) of the place;/,
  );
  assert.deepEqual(result, counted);
  assert.deepEqual(style, { ok: true, action: 'set_visual_style' });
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

test('a reply stops waiting for a call that never answers once the turn cap passes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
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
  await elapse(t, 29);
  assert.equal(replies().length, 0, 'the reply still waits within the cap');
  // The cap's timer releases the reply.
  await elapse(t, 1);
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

/**
 * Moves mocked time on by `ms`, a millisecond at a time, letting the work
 * each timer that fires starts run before the next one is due.
 */
async function elapse(t, ms) {
  for (let step = 0; step < ms; step += 1) {
    await turns();
    t.mock.timers.tick(1);
  }
  await turns();
}

/** A mocked-time sleep, for a call that takes a while to answer. */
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

test('a call still waiting its turn is not taken as stuck', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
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
  // set_layer_visibility answers at 30 ms; track_entity is passed over at 80.
  await elapse(t, 100);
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

test('a lone call that never answers is answered as still running after the cap', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { controller, sent, call, done, replies } = harness(
    async () => new Promise(() => {}),
  );
  controller._turns.callTurnMs = 30;
  void call('set_layer_visibility');
  done();
  await elapse(t, 60);
  const output = outputOf(sent, 'call-response-1-set_layer_visibility');
  assert.equal(output.ok, false);
  assert.equal(output.stillRunning, true);
  assert.equal(replies().length, 1);
  assert.equal(
    replies()[0].response.instructions,
    responseInstructionForToolResult(output),
  );
});

test('a call whose viewport image never settles still gets its reply after the cap', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { controller, call, done, replies } = harness(async (name) => ({
    ok: true,
    action: name,
  }));
  controller._turns.callTurnMs = 30;
  controller.sendVisualContextIfUseful = () => new Promise(() => {});
  void call('set_layer_visibility');
  done();
  await elapse(t, 60);
  assert.equal(replies().length, 1);
});

test('a response whose stuck call never settles is forgotten once replied', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { controller, call, done, replies } = harness(async (name) =>
    name === 'set_layer_visibility'
      ? new Promise(() => {})
      : { ok: true, action: name },
  );
  controller._turns.callTurnMs = 30;
  void call('set_layer_visibility');
  await call('control_time');
  done();
  await elapse(t, 60);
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

test('a reset stops the cap of a call without a response id', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { controller, sent, call, done } = harness(
    async () => new Promise(() => {}),
  );
  controller._turns.callTurnMs = 30;
  done();
  void call('set_layer_visibility', null);
  await elapse(t, 5);
  controller._turns.reset();
  const before = sent.length;
  await elapse(t, 60);
  assert.equal(sent.length, before, 'nothing is sent after the reset');
});

test('a call waiting at the globe gates for a reset that never settles is answered as not run', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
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
  await elapse(t, 100);
  assert.equal(
    outputOf(sent, 'call-response-1-zoom_to_globe').stillRunning,
    true,
  );
  assert.equal(outputOf(sent, 'rotation').skipped, true);
  assert.equal(replies().length, 1);
  assert.equal(controller._turns.responseCalls.size, 0);
});

test('a call queued behind another whose turn never comes is still answered', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { controller, sent, call, done, replies } = harness(
    async (name, args, options) => {
      options.onQueued?.();
      return new Promise(() => {});
    },
  );
  controller._turns.callTurnMs = 30;
  void call('set_layer_visibility');
  done();
  await elapse(t, 120);
  const outputs = sent.filter(
    (e) => e.item?.call_id === 'call-response-1-set_layer_visibility',
  );
  assert.equal(outputs.length, 1);
  assert.equal(JSON.parse(outputs[0].item.output).ok, false);
  assert.equal(replies().length, 1);
});

const functionCall = (controller, id, name, args = {}, type = 'arguments') =>
  controller.handleRealtimeEvent({
    data: JSON.stringify(
      type === 'arguments'
        ? {
            type: 'response.function_call_arguments.done',
            response_id: 'response-1',
            item_id: `item-${id}`,
            call_id: id,
            name,
            arguments: JSON.stringify(args),
          }
        : {
            type: 'response.output_item.done',
            response_id: 'response-1',
            item: {
              type: 'function_call',
              id: `item-${id}`,
              call_id: id,
              name,
              arguments: JSON.stringify(args),
            },
          },
    ),
  });

test('a sibling held at the globe gate behind healthy slow calls still runs', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ran = [];
  const { controller, sent, done, replies } = harness(async (name) => {
    ran.push(name);
    await wait(['zoom_to_globe', 'move_camera'].includes(name) ? 40 : 1);
    return { ok: true, action: name };
  });
  controller._turns.callTurnMs = 60;
  const all = [
    functionCall(controller, 'reset', 'zoom_to_globe'),
    functionCall(controller, 'rotation', 'move_camera', {
      motion: 'rotate_globe',
    }),
    functionCall(controller, 'time', 'control_time'),
  ];
  done();
  // 40 + 40 + 1 ms of calls, each well within its 60 ms turn.
  await elapse(t, 100);
  await Promise.all(all);
  assert.deepEqual(ran, ['zoom_to_globe', 'move_camera', 'control_time']);
  assert.equal(outputOf(sent, 'time').ok, true);
  assert.equal(replies().length, 1);
});

test('a reset passed over lets its siblings at the gate go ahead', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ran = [];
  const { controller, sent, done, replies } = harness(async (name) => {
    ran.push(name);
    return name === 'zoom_to_globe'
      ? new Promise(() => {})
      : { ok: true, action: name };
  });
  controller._turns.callTurnMs = 30;
  void functionCall(controller, 'reset', 'zoom_to_globe');
  void functionCall(controller, 'rotation', 'move_camera', {
    motion: 'rotate_globe',
  });
  const time = functionCall(controller, 'time', 'control_time');
  done();
  // The reset is passed over at its 30 ms cap.
  await elapse(t, 40);
  await time;
  assert.equal(outputOf(sent, 'reset').stillRunning, true);
  assert.equal(outputOf(sent, 'rotation').reason, 'globe-reset-failed');
  assert.equal(outputOf(sent, 'time').ok, true);
  assert.deepEqual(ran, ['zoom_to_globe', 'control_time']);
  assert.equal(replies().length, 1);
});

test('a call whose event repeats gets one output', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { controller, sent, done, replies } = harness(async (name) =>
    name === 'zoom_to_globe'
      ? new Promise(() => {})
      : { ok: true, action: name },
  );
  controller._turns.callTurnMs = 30;
  // Each call arrives twice: its arguments, then its finished item. The
  // last waits at the globe gate behind a reset that never settles.
  for (const type of ['arguments', 'item'])
    void functionCall(controller, 'reset', 'zoom_to_globe', {}, type);
  for (const type of ['arguments', 'item'])
    void functionCall(
      controller,
      'rotation',
      'move_camera',
      { motion: 'rotate_globe' },
      type,
    );
  for (const type of ['arguments', 'item'])
    void functionCall(controller, 'time', 'control_time', {}, type);
  done();
  await elapse(t, 150);
  const outputs = sent
    .filter((e) => e.item?.type === 'function_call_output')
    .map((e) => e.item.call_id)
    .sort();
  assert.deepEqual(outputs, ['reset', 'rotation', 'time']);
  assert.equal(replies().length, 1);
});

test('a still-running answer that fails to send leaves the real result to be sent', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let finish;
  const { controller, sent, call, done } = harness(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  controller._turns.callTurnMs = 30;
  const attempts = [];
  controller.sendRealtimeEvent = (event) => {
    if (event.item?.type !== 'function_call_output') {
      sent.push(event);
      return true;
    }
    attempts.push(JSON.parse(event.item.output));
    // The first output (the still-running answer) does not go out.
    if (attempts.length === 1) return false;
    sent.push(event);
    return true;
  };
  const running = call('set_layer_visibility');
  done();
  // Past the cap (30 ms), before the backstop (60 ms).
  await elapse(t, 45);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].stillRunning, true);
  finish({ ok: true, action: 'set_layer_visibility' });
  await running;
  assert.equal(attempts.length, 2);
  assert.equal(attempts[1].ok, true);
});

test('a call answered as not run while it waited does nothing once released', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ran = [];
  const { controller, sent, done } = harness(async (name) => {
    ran.push(name);
    return { ok: true, action: name };
  });
  const turns = controller._turns;
  turns.callTurnMs = 20;
  const reserved = [];
  const reserve = turns.reserveRadioToolHandoff.bind(turns);
  turns.reserveRadioToolHandoff = (options) => {
    reserved.push(options);
    return reserve(options);
  };
  // A gate held past the call's backstop.
  let open;
  const gate = {
    promise: new Promise((resolve) => {
      open = resolve;
    }),
  };
  gate.resolve = open;
  turns.globeAdmissionGates.set('response-1', gate);
  const radio = functionCall(controller, 'radio', 'control_radio', {
    action: 'stop',
  });
  done();
  await elapse(t, 80);
  assert.equal(outputOf(sent, 'radio').skipped, true);
  turns.globeAdmissionGates.delete('response-1');
  open();
  await radio;
  assert.deepEqual(reserved, []);
  assert.deepEqual(ran, []);
});

test('after a still-running answer fails to send, the backstop answers the call once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let finish;
  const { controller, sent, call, done } = harness(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  controller._turns.callTurnMs = 30;
  const attempts = [];
  controller.sendRealtimeEvent = (event) => {
    if (event.item?.type !== 'function_call_output') {
      sent.push(event);
      return true;
    }
    attempts.push(JSON.parse(event.item.output));
    if (attempts.length === 1) return false;
    sent.push(event);
    return true;
  };
  const running = call('set_layer_visibility');
  done();
  // Past the cap (30 ms) and the backstop (60 ms for a lone call).
  await elapse(t, 140);
  // The call is answered by the backstop, even though its run never settled.
  assert.equal(attempts.length, 2);
  assert.equal(attempts[1].ok, false);
  // Its result, arriving later, adds no second output for the same call.
  finish({ ok: true, action: 'set_layer_visibility' });
  await running;
  assert.equal(attempts.length, 2);
});

test('a reset after a failed still-running answer leaves no backstop to fire', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { controller, sent, call, done } = harness(() => new Promise(() => {}));
  controller._turns.callTurnMs = 30;
  const attempts = [];
  controller.sendRealtimeEvent = (event) => {
    if (event.item?.type !== 'function_call_output') {
      sent.push(event);
      return true;
    }
    attempts.push(JSON.parse(event.item.output));
    return attempts.length > 1 && (sent.push(event), true);
  };
  call('set_layer_visibility');
  done();
  await elapse(t, 40);
  assert.equal(attempts.length, 1);
  controller._turns.reset();
  await elapse(t, 100);
  assert.equal(attempts.length, 1, 'nothing answers after the reset');
  assert.equal(
    sent.filter((event) => event.type === 'response.create').length,
    0,
  );
});

test('a call of a response arriving after its reply gets its output but no second reply', async () => {
  const { sent, call, done, replies } = harness(async (name) => ({
    ok: true,
    action: name,
  }));
  await call('set_layer_visibility');
  done();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(replies().length, 1);
  await call('control_time');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    sent.filter(
      (event) =>
        event.item?.type === 'function_call_output' &&
        event.item.call_id === 'call-response-1-control_time',
    ).length,
    1,
  );
  assert.equal(replies().length, 1);
});
