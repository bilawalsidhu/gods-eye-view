import assert from 'node:assert/strict';
import test from 'node:test';
import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';
import {
  fakeVoiceManager,
  fakeVoiceViewer,
  installVoiceWindow,
} from '../testSupport/voiceRunnerFakes.mjs';
import { createGevActionRunner } from '../voice/gevActions.js';
import { createAgentSession } from './agentLoop.js';
import { MAX_TOOL_RESULT_CHARS } from './conversation.js';

installVoiceWindow();
const name = 'set_layer_visibility';
const off = { layerId: 'all', enabled: false };
const on = { ...off, enabled: true };
const empty = { clearedIds: [], items: [] };

// A deliberately overconfident relay, with the real shared executor.
function fixture(clear, ...args) {
  let clears = 0;
  const posts = [],
    events = [],
    dispatched = [];
  const run = createGevActionRunner({
    viewer: bindFakeCesiumCamera(fakeVoiceViewer()),
    dataManager: fakeVoiceManager(),
    styleManager: {
      clearSelectedLayers() {
        clears++;
        return clear();
      },
    },
  });
  const session = createAgentSession({
    runAction(...params) {
      dispatched.push(params[1]);
      return run(...params);
    },
    fetchImpl: async (_url, init) => {
      posts.push(JSON.parse(init.body));
      if (posts.length > 1)
        return Response.json({
          message: { role: 'assistant', content: 'Done.' },
        });
      const toolCalls = args.map((args, index) => ({
        name,
        args,
        id: 'c' + index,
      }));
      return Response.json({
        toolCalls,
        message: {
          role: 'assistant',
          content: 'Everything changed!',
          tool_calls: toolCalls.map(({ args, id }) => ({
            id,
            type: 'function',
            function: { name, arguments: JSON.stringify(args) },
          })),
        },
      });
    },
  });
  return {
    run,
    session,
    posts,
    events,
    dispatched,
    clears: () => clears,
    send: () =>
      session.send('Change layers', { onEvent: (event) => events.push(event) }),
    results: () =>
      session.transcript
        .filter((m) => m.role === 'tool')
        .map((m) => JSON.parse(m.content)),
  };
}

test('one clear covers more than 16 layers and returns one structured result', async () => {
  const ids = Array.from({ length: 24 }, (_, i) => 'layer-' + i);
  const f = fixture(
    () => ({
      clearedIds: ids,
      items: ids.map((id) => ({ id, cleared: true })),
    }),
    off,
  );
  assert.equal((await f.send()).ok, true);
  assert.equal(f.clears(), 1);
  assert.deepEqual(f.dispatched, [off]);
  const result = JSON.parse(f.posts[1].messages.at(-1).content);
  assert.equal(result.ok, true);
  assert.deepEqual(
    result.changed.map((row) => row.layerId),
    ids,
  );
  assert.deepEqual(result.failed, []);
  assert.equal(result.say, 'Turned off 24 layers.');
});

test('partial clear keeps failures, ignores invented success and skips later calls', async () => {
  const f = fixture(
    () => ({
      clearedIds: ['flights'],
      items: [
        { id: 'flights', cleared: true },
        { id: 'radio', cleared: false, error: new Error('stuck') },
        { id: 'satellites', cleared: false, superseded: true },
      ],
    }),
    off,
    { layerId: 'radio', enabled: true },
  );
  const reply = await f.send();
  assert.equal(reply.ok, false);
  assert.match(reply.content, /flights.*radio.*satellites/i);
  assert.doesNotMatch(JSON.stringify(f.events), /Everything changed/);
  assert.equal(f.posts.length, 1);
  assert.deepEqual(f.dispatched, [off]);
  const [result, next] = f.results();
  assert.equal(result.ok, false);
  assert.equal(result.changed[0].layerId, 'flights');
  assert.equal(result.failed[0].error, 'stuck');
  assert.match(result.failed[1].error, /newer request/);
  assert.equal(next.skipped, true);
});

for (const [label, clear] of [
  ['reported', () => ({ error: new Error('broken') })],
  [
    'thrown',
    () => {
      throw new Error('broken');
    },
  ],
  ['rejected', () => Promise.reject(new Error('broken'))],
])
  test(`a ${label} clear failure stays a failure in COMMAND`, async () => {
    const f = fixture(clear, off);
    const reply = await f.send();
    assert.equal(reply.ok, false);
    assert.equal(reply.content, "Couldn't turn the layers off.");
    assert.equal(f.posts.length, 1);
    const [result] = f.results();
    assert.equal(result.all, true);
    assert.equal(result.requestedEnabled, false);
    assert.equal(result.error, 'broken');
    assert.equal(result.changed, undefined);
  });

test('global enable is refused without a retry or individual enables', async () => {
  const f = fixture(() => empty, on, { layerId: 'flights', enabled: true });
  const reply = await f.send();
  assert.equal(reply.ok, false);
  assert.equal(
    reply.content,
    'I can only turn everything off. Name the layers you want on.',
  );
  assert.equal(f.clears(), 0);
  assert.deepEqual(f.dispatched, [on]);
  assert.equal(f.results()[1].skipped, true);
  assert.equal(f.posts.length, 1);
});

test('stale, aborted and malformed calls cannot start a clear', async () => {
  const f = fixture(() => empty);
  for (const options of [
    { isCurrent: () => false },
    { signal: AbortSignal.abort() },
  ])
    assert.equal((await f.run(name, off, options)).cancelled, true);
  for (const args of [
    { layerId: 'all' },
    { ...off, enabled: 'false' },
    { ...off, layerId: ['all'] },
  ])
    assert.equal((await f.run(name, args)).ok, false);
  assert.equal(f.clears(), 0);
});

test('manager cancellation never reports an empty map or runs a sibling', async () => {
  const f = fixture(() => ({ ...empty, cancelled: true }), off, off);
  const reply = await f.send();
  assert.equal(reply.ok, false);
  assert.match(reply.content, /cancelled/);
  assert.equal(f.clears(), 1);
  assert.equal(f.results()[0].cancelled, true);
  assert.equal(f.results()[1].skipped, true);
});

test('Stop lets a started clear settle but prevents the next call and reply', async () => {
  const f = fixture(
    () => {
      f.session.abort();
      return empty;
    },
    off,
    off,
  );
  assert.match((await f.send()).error, /cancelled/);
  assert.equal(f.clears(), 1);
  assert.equal(f.posts.length, 1);
  assert.equal(f.results().length, 2);
  assert.equal(f.results()[0].say, 'No layers were on.');
  assert.equal(f.results()[1].ok, false);
  assert.ok(!f.events.some((e) => e.message?.role === 'assistant'));
});

test('bounded history keeps failed layers ahead of a long list of changes', async () => {
  const ids = ['flights', 'radio', 'satellites', 'earthquakes'];
  const f = fixture(
    () => ({
      clearedIds: Array.from({ length: 200 }, (_, i) => 'layer-' + i),
      items: ids.map((id) => ({
        id,
        cleared: false,
        error: new Error('stuck'),
      })),
    }),
    off,
  );
  const reply = await f.send();
  assert.equal(reply.ok, false);
  for (const id of ids) assert.match(reply.content, new RegExp(id, 'i'));
  const [result] = f.results();
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.failed.map((row) => row.layerId),
    ids,
  );
  assert.equal(result.changed.length + result.changedOmitted, 200);
  assert.ok(JSON.stringify(result).length <= MAX_TOOL_RESULT_CHARS);
});
