// Typed chat reads the pointer too. Writing a message takes the cursor off the
// map, so chat keeps the last place it rested on until the view moves.
import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveDeicticArgs } from './deixis.js';
import { POINTER_DWELL_MS, createPointerTracker } from './pointerContext.js';
import { createPickKeeper } from './pointerPick.js';
import { createTextChat } from './textChat.js';

const PLANE = {
  layerId: 'flights',
  id: 'a1b2c3',
  label: 'UPS793',
  kind: 'aircraft',
};

/** A tracker over a 1000 x 500 canvas; the ground at a pixel is (y/10, x/10). */
function map({ entity = () => null, keepsEntity } = {}) {
  let clock = 1000;
  let camera = 'pose-A';
  let nextTimer = 1;
  const timers = new Map();
  const listeners = new Map();
  const picks = [];
  const element = {
    clientWidth: 1000,
    clientHeight: 500,
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    addEventListener: (type, handler) => listeners.set(type, handler),
  };
  const pointer = createPointerTracker({
    element,
    now: () => clock,
    cameraKey: () => camera,
    keepsEntity,
    setTimer: (fn, ms) => {
      timers.set(nextTimer, { fn, at: clock + ms });
      return nextTimer++;
    },
    clearTimer: (id) => timers.delete(id),
    pick: (x, y) => {
      picks.push([x, y]);
      return {
        entity: entity(x, y),
        ground: { lat: y / 10, lon: x / 10 },
        radiusKm: 10,
      };
    },
  });
  const h = {
    pointer,
    picks,
    element,
    advance(ms) {
      clock += ms;
      for (const [id, timer] of [...timers])
        if (timer.at <= clock) {
          timers.delete(id);
          timer.fn();
        }
    },
    move: (clientX, clientY) =>
      listeners.get('pointermove')({ clientX, clientY }),
    press: (clientX, clientY) =>
      listeners.get('pointerdown')({ clientX, clientY }),
    wheel: () => listeners.get('wheel')?.({}),
    leave: () => listeners.get('pointerleave')({}),
    moveCamera: (pose) => {
      camera = pose;
    },
    /** Rest on a spot, then cross the map to the chat field. */
    pointThenLeave(x, y) {
      h.move(x, y);
      h.advance(POINTER_DWELL_MS);
      h.goToChat();
    },
    goToChat() {
      for (const x of [600, 750, 900]) h.move(x, 480);
      h.leave();
    },
  };
  return h;
}

const at = (snapshot) =>
  snapshot.fresh ? [snapshot.lat, snapshot.lon] : 'none';

test('the spot the cursor rested on survives the way to the chat field', () => {
  const h = map();
  h.pointThenLeave(300, 200);
  h.advance(10 * 60_000); // a long message, or a long think
  const snapshot = h.pointer.beginChatTurn();
  assert.deepEqual(
    at(snapshot),
    [20, 30],
    'where it rested, not where it left',
  );
  assert.deepEqual(snapshot.screenPx, { x: 300, y: 200 });
  assert.equal(h.pointer.activeSnapshot(), snapshot);
  assert.equal(h.picks.length, 1, 'the resting pick is reused');
});

test('a cursor still on the map is read where it is', () => {
  const h = map();
  h.move(300, 200);
  h.advance(10 * 60_000);
  assert.deepEqual(at(h.pointer.beginChatTurn()), [20, 30]);
  h.move(700, 100);
  assert.deepEqual(at(h.pointer.beginChatTurn()), [10, 70]);
});

test('no spot, or a view that moved since, is not a pointer', () => {
  const never = map();
  assert.equal(at(never.pointer.beginChatTurn()), 'none');

  const passing = map();
  passing.goToChat(); // crossed the map without stopping
  assert.equal(at(passing.pointer.beginChatTurn()), 'none');

  const moved = map();
  moved.pointThenLeave(300, 200);
  assert.deepEqual(at(moved.pointer.beginChatTurn()), [20, 30]);
  moved.moveCamera('pose-B');
  assert.equal(at(moved.pointer.beginChatTurn()), 'none');
  assert.equal(moved.pointer.activeSnapshot(), null, 'the old spot is dropped');

  const resized = map();
  resized.pointThenLeave(300, 200);
  resized.element.clientWidth = 700;
  assert.equal(at(resized.pointer.beginChatTurn()), 'none');
});

test('a cursor left on the map while chat moved the view points at nothing until it moves', () => {
  const h = map();
  h.move(300, 200);
  h.advance(POINTER_DWELL_MS);
  h.pointer.beginChatTurn(); // "fly to Tokyo"
  h.moveCamera('pose-B');
  assert.equal(at(h.pointer.beginChatTurn()), 'none');
  h.move(302, 200); // a nudge starts pointing again
  assert.deepEqual(at(h.pointer.beginChatTurn()), [20, 30.2]);
  h.moveCamera('pose-C');
  h.goToChat();
  assert.equal(
    at(h.pointer.beginChatTurn()),
    'none',
    'leaving does not revive the spot under the new view',
  );
});

test('zooming or panning to a spot counts the view it ended on', () => {
  const zoomed = map();
  zoomed.move(300, 200);
  zoomed.advance(POINTER_DWELL_MS);
  zoomed.wheel();
  zoomed.moveCamera('pose-closer');
  zoomed.goToChat();
  assert.deepEqual(at(zoomed.pointer.beginChatTurn()), [20, 30]);
  assert.equal(zoomed.picks.length, 2, 'picked again under the new view');

  const afterChat = map();
  afterChat.move(300, 200);
  afterChat.advance(POINTER_DWELL_MS);
  afterChat.pointer.beginChatTurn();
  afterChat.wheel();
  afterChat.moveCamera('pose-closer');
  assert.deepEqual(at(afterChat.pointer.beginChatTurn()), [20, 30]);
});

test('a tap or a quick click is pointing, without a rest', () => {
  const h = map();
  h.press(300, 200);
  h.leave();
  assert.deepEqual(at(h.pointer.beginChatTurn()), [20, 30]);
});

test('a contact stays the one pointed at after it flies on', () => {
  let over = PLANE;
  const h = map({ entity: () => over && { ...over, lat: 20, lon: 30 } });
  h.pointThenLeave(300, 200);
  over = null;
  const snapshot = h.pointer.beginChatTurn();
  assert.equal(snapshot.entity.id, 'a1b2c3');
  const resolve = (name, args) =>
    resolveDeicticArgs(name, args, { pointer: snapshot });
  assert.equal(
    resolve('track_entity', { query: 'pointer' }).args.query,
    'a1b2c3',
  );
  assert.equal(
    resolve('get_entity_context', { scope: 'pointer' }).args.target.id,
    'a1b2c3',
  );
});

for (const layerId of ['flights', 'local-adsb', 'wildlife-sightings'])
  test(`${layerId}: an object whose layer was turned off is no longer pointed at`, () => {
    let on = true;
    const h = map({
      entity: () => (on ? { ...PLANE, layerId, lat: 21, lon: 31 } : null),
      keepsEntity: createPickKeeper({ isEnabled: () => on }),
    });
    h.pointThenLeave(300, 200);
    assert.equal(h.pointer.beginChatTurn().entity.label, 'UPS793');
    on = false;
    const snapshot = h.pointer.beginChatTurn();
    assert.equal(snapshot.entity, null);
    assert.deepEqual(at(snapshot), [20, 30], 'the ground is still there');
    for (const [name, args] of [
      ['fly_to_location', { query: 'pointer' }],
      ['track_entity', { query: 'pointer' }],
      ['annotate_map', PIN.args],
      ['get_entity_context', { scope: 'pointer' }],
      ['find_imagery', { area: 'pointer' }],
    ])
      assert.doesNotMatch(
        JSON.stringify(resolveDeicticArgs(name, args, { pointer: snapshot })),
        /UPS793|a1b2c3|21|31/,
        name,
      );
  });

test('a wildlife sighting is read again: its source may have moved or withdrawn it', () => {
  const sighting = { ...PLANE, layerId: 'wildlife-sightings' };
  let source = { ...sighting, lat: 20.12345, lon: 30.12345 };
  const h = map({
    entity: () => source,
    keepsEntity: createPickKeeper({ isEnabled: () => true }),
  });
  h.pointThenLeave(300, 200);
  source = { ...sighting, lat: 20.1, lon: 30.1 };
  assert.deepEqual(at(h.pointer.beginChatTurn()), [20.1, 30.1]);
  source = null;
  assert.equal(h.pointer.beginChatTurn().entity, null);
});

test('"around here" over bare ground counts in the view, unless a radius is asked', () => {
  const count = (h, scope) => {
    h.pointThenLeave(300, 200);
    return resolveDeicticArgs(
      'analyst_query',
      { layers: ['flights'], scope: { kind: 'pointer', ...scope } },
      { pointer: h.pointer.beginChatTurn() },
    );
  };
  const plain = count(map());
  assert.equal(plain.error, null);
  assert.deepEqual(plain.args, {
    layers: ['flights'],
    scope: { kind: 'view' },
  });
  assert.equal(plain.used, null, 'no pointer to show');

  const asked = count(map(), { km: 20 }).args.scope;
  assert.equal(asked.km, 20);
  assert.deepEqual(asked.center, { lat: 20, lon: 30 });

  const contact = count(
    map({ entity: () => ({ ...PLANE, lat: 21, lon: 31 }) }),
  );
  assert.deepEqual(contact.args.scope.center, { lat: 21, lon: 31 });
  assert.equal(contact.args.scope.km, 10);
});

test('a small move after a rest counts where it ended', () => {
  // The plane is 8 px from where the cursor first rested: the same dwell.
  const nudged = () => {
    const h = map({ entity: (x) => (x >= 305 && x < 400 ? PLANE : null) });
    h.move(300, 200);
    h.advance(POINTER_DWELL_MS);
    return h;
  };
  const still = nudged();
  still.move(308, 200);
  assert.equal(still.pointer.beginChatTurn().entity?.id, 'a1b2c3');

  const left = nudged();
  left.move(308, 200);
  left.advance(POINTER_DWELL_MS);
  left.goToChat();
  const snapshot = left.pointer.beginChatTurn();
  assert.equal(snapshot.entity?.id, 'a1b2c3');
  assert.deepEqual(snapshot.screenPx, { x: 308, y: 200 });

  const pressed = nudged();
  pressed.press(308, 200);
  pressed.leave();
  assert.equal(pressed.pointer.beginChatTurn().entity?.id, 'a1b2c3');

  const passing = nudged();
  passing.move(308, 200); // on its way off the map
  passing.goToChat();
  assert.deepEqual(passing.pointer.beginChatTurn().screenPx, {
    x: 300,
    y: 200,
  });
});

test('a cursor parked at the edge does not replace the spot pointed at', () => {
  const h = map();
  h.move(300, 200);
  h.advance(POINTER_DWELL_MS);
  h.move(998, 498);
  h.advance(POINTER_DWELL_MS);
  h.goToChat();
  assert.deepEqual(at(h.pointer.beginChatTurn()), [20, 30]);
});

test('voice turns do not use the spot kept for chat', () => {
  const h = map();
  h.pointThenLeave(300, 200);
  for (const turn of ['text', 'speech_start', 'keydown'])
    assert.equal(h.pointer.beginTurn(turn).fresh, false, turn);
  assert.equal(h.pointer.capture('keydown').fresh, false);
});

const wire = {
  openai: {
    reply: (call) => ({
      content: call
        ? {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'c1',
                type: 'function',
                function: {
                  name: call.name,
                  arguments: JSON.stringify(call.args),
                },
              },
            ],
          }
        : { role: 'assistant', content: 'Done' },
      finishReason: call ? 'tool_calls' : 'stop',
    }),
    userText: (body) =>
      body.messages.findLast((item) => item.role === 'user').content,
  },
  gemini: {
    reply: (call) => ({
      content: {
        role: 'model',
        parts: [
          call ? { functionCall: { ...call, id: 'c1' } } : { text: 'Done' },
        ],
      },
      finishReason: 'STOP',
    }),
    userText: (body) =>
      body.contents.findLast(
        (item) => item.role === 'user' && item.parts[0].text,
      ).parts[0].text,
  },
};

const PIN = {
  name: 'annotate_map',
  args: { annotations: [{ type: 'pin', target: 'pointer' }] },
};

for (const provider of ['openai', 'gemini'])
  test(`${provider} chat: "mark this spot" tells the model and marks the spot`, async () => {
    const h = map();
    const sent = [];
    const marks = [];
    let call = PIN;
    let done;
    const chat = createTextChat({
      provider,
      pointer: h.pointer,
      emit: (event) => {
        if (event.type === 'completion' || event.state === 'error') done(event);
      },
      runAction: async (name, args) => {
        const out = resolveDeicticArgs(name, args, {
          pointer: h.pointer.activeSnapshot(),
        });
        marks.push(out.error || out.args.annotations[0]);
        return out.error ? { ok: false, error: out.error } : { ok: true };
      },
      fetchImpl: async (_url, { body }) => {
        sent.push(wire[provider].userText(JSON.parse(body)));
        const next = call;
        call = null;
        return Response.json(wire[provider].reply(next));
      },
    });
    const say = async (text, next) => {
      call = next;
      sent.length = 0;
      const ended = new Promise((resolve) => {
        done = resolve;
      });
      assert.equal(chat.sendText(text), true);
      assert.equal((await ended).status, 'completed');
      return sent[0];
    };
    chat.start();

    assert.equal(await say('hello', null), 'hello', 'nothing to say about it');

    h.pointThenLeave(300, 200);
    for (const turn of ['first', 'second']) {
      const text = await say('mark this spot', PIN);
      assert.match(text, /"type":"pointer_context"/, turn);
      assert.match(text, /"pointing":"ground"/, turn);
      assert.doesNotMatch(text, /"lat"|"lon"/, 'only the kind is sent');
      assert.deepEqual(marks.pop(), {
        type: 'pin',
        latitude: 20,
        longitude: 30,
      });
    }

    h.moveCamera('pose-B');
    assert.match(await say('mark this spot', PIN), /"target":"none"/);
    assert.match(marks.pop(), /Nothing is under the pointer/);
    assert.equal(await say('thanks', null), 'thanks', 'said once');
    chat.stop();
  });
