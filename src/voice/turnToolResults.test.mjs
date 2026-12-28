// src/voice/turnToolResults.test.mjs — each turn's tool results in call
// order, for the typed chat and the voice card.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { bindChatControl } from './chatControl.js';
import { GevRealtimeController } from './realtimeController.js';
import { createTestVoiceUi } from '../testSupport/voiceUi.mjs';
import {
  initialVoiceCardState,
  reduceVoiceCard,
  voiceCardView,
} from './voiceCardPresentation.js';

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

function typedSession() {
  const listeners = new Set();
  const session = {
    state: 'idle',
    adapter: {
      getStartOptions: () => ({ textOnly: true }),
      cancelTurn() {},
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    emit(event) {
      for (const fn of [...listeners]) fn(event);
    },
    setState(state) {
      session.state = state;
      session.emit({ type: 'state', state });
    },
    isActive: () => !['idle', 'error'].includes(session.state),
    start() {
      session.setState('listening');
    },
    stop() {
      session.setState('idle');
    },
    sendText: () => true,
  };
  return session;
}

function chat(t) {
  const session = typedSession();
  const ui = createTestVoiceUi({ panel: true });
  const control = bindChatControl({ ui, session });
  t.after(() => control.destroy());
  const send = async (text) => {
    ui.emit('chat-input', text);
    ui.emit('chat-submit');
    await flush();
  };
  const call = (callId, name, args = {}) =>
    session.emit({ type: 'action-call', callId, name, arguments: args });
  const result = (callId, name, res = { ok: true, data: {} }) =>
    session.emit({ type: 'action-result', callId, name, result: res });
  const answer = (itemId = 'r1') => {
    session.emit({
      type: 'transcript',
      role: 'assistant',
      itemId,
      text: 'Done.',
      final: true,
    });
    session.emit({ type: 'completion', status: 'completed' });
  };
  const lastReply = () =>
    ui.chatMessages.filter((m) => m.role === 'assistant').at(-1);
  return { ui, session, send, call, result, answer, lastReply };
}

test('a tool with no card still lands in toolResults', async (t) => {
  const { send, call, result, answer, lastReply } = chat(t);
  await send('hi');
  call('c1', 'catalog_x', { q: 1 });
  result('c1', 'catalog_x');
  answer();
  const reply = lastReply();
  assert.equal(reply.results, undefined);
  assert.deepEqual(
    reply.toolResults.map((r) => [r.seq, r.tool, r.callId]),
    [[1, 'catalog_x', 'c1']],
  );
  assert.deepEqual(reply.toolResults[0].args, { q: 1 });
  assert.ok(Object.isFrozen(reply.toolResults[0]));
});

test('parallel calls that finish out of order keep call order', async (t) => {
  const { send, call, result, answer, lastReply } = chat(t);
  await send('hi');
  call('c1', 'osm_query');
  call('c2', 'osm_query');
  result('c2', 'osm_query');
  result('c1', 'osm_query');
  answer();
  const reply = lastReply();
  assert.deepEqual(
    reply.toolResults.map((r) => r.callId),
    ['c1', 'c2'],
  );
  // Visible cards keep the order they arrived in, as without an application.
  assert.deepEqual(
    reply.results.map((c) => c.callId),
    ['c2', 'c1'],
  );
  assert.deepEqual(
    reply.results.map((c) => c.seq),
    [2, 1],
  );
});

test('a card arriving after the reply is appended', async (t) => {
  const { session, send, call, result, lastReply } = chat(t);
  await send('hi');
  call('c1', 'osm_query');
  call('c2', 'osm_query');
  result('c2', 'osm_query');
  session.emit({
    type: 'transcript',
    role: 'assistant',
    itemId: 'r1',
    text: 'Done.',
    final: true,
  });
  result('c1', 'osm_query');
  assert.deepEqual(
    lastReply().results.map((c) => c.callId),
    ['c2', 'c1'],
  );
});

test('results arriving after the reply exists are inserted in call order', async (t) => {
  const { session, send, call, result, lastReply } = chat(t);
  await send('hi');
  call('c1', 'osm_query');
  call('c2', 'osm_query');
  result('c2', 'osm_query');
  session.emit({
    type: 'transcript',
    role: 'assistant',
    itemId: 'r1',
    text: 'Done.',
    final: true,
  });
  result('c1', 'osm_query');
  assert.deepEqual(
    lastReply().toolResults.map((r) => r.callId),
    ['c1', 'c2'],
  );
});

test('seq restarts each turn; a stopped turn leaks nothing into the next', async (t) => {
  const { ui, send, call, result, answer, lastReply } = chat(t);
  await send('first');
  call('c1', 'osm_query');
  ui.emit('chat-stop');
  result('c1', 'osm_query');
  await send('second');
  call('c9', 'osm_query');
  result('c9', 'osm_query');
  answer('r2');
  assert.deepEqual(
    lastReply().toolResults.map((r) => [r.seq, r.callId]),
    [[1, 'c9']],
  );
  assert.deepEqual(
    lastReply().results.map((c) => [c.seq, c.callId]),
    [[1, 'c9']],
  );
});

test('voice turnResults follow call order and clear on a new turn', () => {
  const run = (state, ...events) => events.reduce(reduceVoiceCard, state);
  let state = run(
    initialVoiceCardState(),
    {
      type: 'action-call',
      callId: 'a',
      name: 'osm_query',
      arguments: { x: 1 },
    },
    { type: 'action-call', callId: 'b', name: 'osm_query' },
    {
      type: 'action-result',
      callId: 'b',
      name: 'osm_query',
      result: { ok: true },
    },
    {
      type: 'action-result',
      callId: 'a',
      name: 'osm_query',
      result: { ok: true },
    },
  );
  const view = voiceCardView(state);
  assert.deepEqual(
    view.turnResults.map((r) => [r.seq, r.callId]),
    [
      [1, 'a'],
      [2, 'b'],
    ],
  );
  assert.deepEqual(view.turnResults[0].args, { x: 1 });
  assert.ok(Object.isFrozen(view.turnResults[0]));
  // The reducer starts a new turn on an interruption.
  state = reduceVoiceCard(state, { type: 'interruption' });
  assert.deepEqual(voiceCardView(state).turnResults, []);
  state = run(state, { type: 'action-call', callId: 'z', name: 'osm_query' });
  state = reduceVoiceCard(state, {
    type: 'action-result',
    callId: 'z',
    name: 'osm_query',
    result: { ok: true },
  });
  assert.equal(voiceCardView(state).turnResults[0].seq, 1);
});

test('no host: chat messages and the voice card view keep their old fields', async (t) => {
  const { send, call, result, answer, lastReply } = chat(t);
  await send('hi');
  call('c1', 'analyst_query');
  result('c1', 'analyst_query', { ok: true, count: 0, items: [] });
  answer();
  const keys = Object.keys(lastReply()).sort();
  assert.deepEqual(keys, ['id', 'results', 'role', 'text', 'toolResults']);
  const view = voiceCardView(initialVoiceCardState());
  assert.deepEqual(Object.keys(view).sort(), [
    'announce',
    'assistant',
    'busy',
    'phase',
    'pointer',
    'result',
    'steps',
    'turnResults',
    'user',
    'visible',
  ]);
});

test('a late result from a stopped turn is not a tool result of the next turn', async (t) => {
  const { ui, send, call, result, answer, lastReply } = chat(t);
  await send('first');
  call('c1', 'osm_query');
  ui.emit('chat-stop');
  await send('second');
  result('c1', 'osm_query');
  call('c9', 'osm_query');
  result('c9', 'osm_query');
  answer('r2');
  assert.deepEqual(
    lastReply().toolResults.map((r) => [r.seq, r.callId]),
    [[1, 'c9']],
  );
});

test('an in-band spoken update between two tool rounds keeps both results', () => {
  const call = (callId) => ({ type: 'action-call', callId, name: 'osm_query' });
  const done = (callId) => ({
    type: 'action-result',
    callId,
    name: 'osm_query',
    result: { ok: true },
  });
  const said = (text, responseId) => ({
    type: 'transcript',
    role: 'assistant',
    text,
    final: true,
    responseId,
  });
  const state = [
    call('c1'),
    done('c1'),
    said('Now checking the second city.', 'r2'),
    call('c2'),
    done('c2'),
    said('Berlin has 1, Paris has 1.', 'r3'),
  ].reduce(reduceVoiceCard, initialVoiceCardState());
  assert.deepEqual(
    voiceCardView(state).turnResults.map((r) => [r.seq, r.callId]),
    [
      [1, 'c1'],
      [2, 'c2'],
    ],
  );
});

test('a typed command in an OpenAI voice session starts fresh results', () => {
  const events = [];
  const controller = new GevRealtimeController({
    runner: async () => ({ ok: true }),
    backend: {},
    debugSink: null,
    ui: createTestVoiceUi(),
    onSessionEvent: (event) => events.push(event),
  });
  controller.dc = {
    readyState: 'open',
    send() {},
    close() {
      this.readyState = 'closed';
    },
  };
  controller.status = 'listening';
  controller._turns.narration = null;
  let state = [
    { type: 'action-call', callId: 'c1', name: 'osm_query' },
    {
      type: 'action-result',
      callId: 'c1',
      name: 'osm_query',
      result: { ok: true },
    },
    {
      type: 'transcript',
      role: 'assistant',
      text: 'Here are the hospitals.',
      final: true,
    },
  ].reduce(reduceVoiceCard, initialVoiceCardState());
  assert.equal(voiceCardView(state).turnResults.length, 1);
  controller.sendTextCommand('How is the weather?');
  state = events.reduce(reduceVoiceCard, state);
  // The next answer may use no tools at all; its footer must not cite c1.
  assert.deepEqual(voiceCardView(state).turnResults, []);
});

test('user input keeps the card and leaves out late results of earlier calls', () => {
  const call = (callId) => ({ type: 'action-call', callId, name: 'osm_query' });
  const done = (callId) => ({
    type: 'action-result',
    callId,
    name: 'osm_query',
    result: { ok: true },
  });
  const ids = (state) =>
    voiceCardView(state).turnResults.map((r) => [r.seq, r.callId]);
  const before = [call('a'), done('a'), call('b')].reduce(
    reduceVoiceCard,
    initialVoiceCardState(),
  );
  let state = reduceVoiceCard(before, { type: 'user-input' });
  assert.deepEqual(ids(state), []);
  // What the card shows is untouched.
  assert.deepEqual(
    { ...voiceCardView(state), turnResults: null },
    { ...voiceCardView(before), turnResults: null },
  );
  // Nothing collected, nothing changes: the card does not render again.
  assert.equal(reduceVoiceCard(state, { type: 'user-input' }), state);
  state = [done('b'), call('c'), done('c')].reduce(reduceVoiceCard, state);
  assert.deepEqual(ids(state), [[1, 'c']]);
});
