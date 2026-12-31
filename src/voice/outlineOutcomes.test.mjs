// src/voice/outlineOutcomes.test.mjs — how each mark a result left untraced
// reaches the cards: the engine's event, or the board when no event comes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bindOutlineOutcomes, outlineMarksOf } from './outlineOutcomes.js';

function fixture() {
  const marks = new Map();
  let tellOutline = null;
  let tellChange = null;
  let tellSession = null;
  const cards = [];
  const events = [];
  const off = bindOutlineOutcomes({
    annotations: {
      list: () => [...marks.values()],
      onOutlineEvent(listener) {
        tellOutline = listener;
        return () => {
          tellOutline = null;
        };
      },
      onChange(listener) {
        tellChange = listener;
        return () => {
          tellChange = null;
        };
      },
    },
    session: {
      subscribe(listener) {
        tellSession = listener;
        return () => {
          tellSession = null;
        };
      },
    },
    onOutcome: ({ id, status }) => cards.push([id, status]),
    onEvent: (event) => events.push(event),
  });
  return {
    marks,
    cards,
    events,
    off,
    outline: (event) => tellOutline(event),
    changed: () => tellChange(),
    listening: () => [tellOutline, tellChange, tellSession].filter(Boolean),
    result: (...ids) =>
      tellSession({
        type: 'action-result',
        name: 'annotate_map',
        result: {
          ok: true,
          items: ids.map((id) => ({ ok: true, id, outlinePending: true })),
        },
      }),
  };
}

test('an engine event reaches the cards and the session once', () => {
  const f = fixture();
  f.marks.set('a1', { id: 'a1', pendingOutline: true });
  f.result('a1');
  assert.deepEqual(f.cards, [], 'still traced');
  f.outline({ id: 'a1', status: 'failed', label: 'Barajas' });
  f.marks.delete('a1');
  f.changed();
  assert.deepEqual(f.cards, [['a1', 'failed']]);
  assert.deepEqual(f.events, [
    { id: 'a1', status: 'failed', label: 'Barajas' },
  ]);
});

test('an outline that ended before its result arrived is read from the board', () => {
  const f = fixture();
  f.marks.set('a1', { id: 'a1', pendingOutline: false, ring: [[0, 0]] });
  f.marks.set('a2', { id: 'a2', pendingOutline: false, ring: null });
  f.marks.set('a3', { id: 'a3', pendingOutline: true, ring: null });
  f.result('a1', 'a2', 'a3');
  assert.deepEqual(f.cards, [
    ['a1', 'resolved'],
    ['a2', 'failed'],
  ]);
});

test('a mark removed before its outline came is settled without a session event', () => {
  const f = fixture();
  f.marks.set('a1', { id: 'a1', pendingOutline: true });
  f.marks.set('a2', { id: 'a2', pendingOutline: true });
  f.result('a1', 'a2');
  f.marks.delete('a1');
  f.changed();
  f.changed();
  assert.deepEqual(f.cards, [['a1', 'removed']]);
  assert.deepEqual(f.events, []);
  f.off();
  assert.deepEqual(f.listening(), []);
});

test('a mark that keeps its drawn outline is not called outline-less when a new trace fails', () => {
  for (const status of ['failed', 'unavailable']) {
    const f = fixture();
    f.marks.set('a1', { id: 'a1', pendingOutline: true, ring: [[0, 0]] });
    f.result('a1');
    assert.deepEqual(f.cards, [], 'still traced');
    f.marks.set('a1', { id: 'a1', pendingOutline: false, ring: [[0, 0]] });
    f.outline({ id: 'a1', status });
    assert.deepEqual(f.cards, [['a1', 'resolved']]);
    assert.deepEqual(f.events, [{ id: 'a1', status }], 'the model is told');
  }
});

test('a result that keeps a drawn outline does not list its mark as outline-less', () => {
  const item = (id, fields) => ({ ok: true, id, label: id, ...fields });
  assert.deepEqual(
    outlineMarksOf({
      items: [
        item('kept', { outline: true, outlineUnavailable: true }),
        item('missing', { outline: false, outlineUnavailable: true }),
        item('retraced', { outline: true, outlinePending: true }),
      ],
    }),
    [
      { id: 'missing', label: 'missing', status: 'failed' },
      { id: 'retraced', label: 'retraced', status: 'pending' },
    ],
  );
});
