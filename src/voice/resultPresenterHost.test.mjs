import assert from 'node:assert/strict';
import test from 'node:test';
import { presentResult, setResultPresenter } from './resultDisplay.js';
import {
  formatResultCardView,
  initialVoiceCardState,
  reduceVoiceCard,
} from './voiceCardPresentation.js';

const OSM_RESULT = {
  ok: true,
  count: 3,
  kind: 'hospitals',
  area: 'Berlin',
  complete: true,
  referents: [{ n: 1, label: 'A' }],
  display: {
    merged: 'A, B, C',
    caveat: 'Partial; check',
    source: 'OpenStreetMap',
  },
};

// Captured from the code before the presenter hook existed.
const BASELINE_OSM_CARD = {
  display: {
    title: '3 hospitals',
    lines: ['In Berlin', 'A, B, C'],
    notes: ['Partial', 'check'],
    sources: [{ label: 'OpenStreetMap' }],
  },
  referents: [{ n: 1, label: 'A' }],
  totalCount: 3,
  complete: true,
  resultSet: true,
};

test('no presenter: presentResult is unchanged', (t) => {
  t.after(() => setResultPresenter(null));
  setResultPresenter(null);
  assert.deepEqual(presentResult('osm_query', OSM_RESULT), BASELINE_OSM_CARD);
  assert.equal(
    presentResult('some_catalog_tool', {
      ok: true,
      tool: 'x',
      summary: 's',
      data: {},
    }),
    null,
  );
});

test('presenter gets Core card and may replace it', (t) => {
  t.after(() => setResultPresenter(null));
  const seen = [];
  setResultPresenter((name, result, args, card) => {
    seen.push([name, card]);
    return name === 'x'
      ? { display: { title: 'T' }, kind: 'k', extra: { a: 1 } }
      : null;
  });
  assert.equal(presentResult('x', { ok: true, data: {} }).kind, 'k');
  assert.equal(
    presentResult('osm_query', OSM_RESULT).display.title,
    BASELINE_OSM_CARD.display.title,
  );
  assert.equal(seen[0][1], null);
  assert.equal(seen[1][1].display.title, BASELINE_OSM_CARD.display.title);
});

test('presenter that throws or returns no title falls back to Core', (t) => {
  t.after(() => setResultPresenter(null));
  setResultPresenter(() => {
    throw new Error('boom');
  });
  assert.deepEqual(presentResult('osm_query', OSM_RESULT), BASELINE_OSM_CARD);
  setResultPresenter(() => ({ display: {} }));
  assert.deepEqual(presentResult('osm_query', OSM_RESULT), BASELINE_OSM_CARD);
});

test('cancelled and silent results never reach the presenter', (t) => {
  t.after(() => setResultPresenter(null));
  let calls = 0;
  setResultPresenter(() => {
    calls++;
    return { display: { title: 'T' } };
  });
  assert.equal(presentResult('x', { ok: true, cancelled: true }), null);
  assert.equal(presentResult('x', { ok: true, schedule: 'silent' }), null);
  assert.equal(presentResult('x', null), null);
  assert.equal(calls, 0);
});

test('formatResultCardView and the voice reducer keep kind and extra', (t) => {
  t.after(() => setResultPresenter(null));
  const view = formatResultCardView({
    display: { title: 'T' },
    kind: 'k',
    extra: { a: 1 },
  });
  assert.equal(view.kind, 'k');
  assert.deepEqual(view.extra, { a: 1 });
  const plain = formatResultCardView({ display: { title: 'T' } });
  assert.equal(plain.kind, null);
  assert.equal(plain.extra, null);

  setResultPresenter(() => ({
    display: { title: 'T' },
    kind: 'k',
    extra: { a: 1 },
  }));
  let state = initialVoiceCardState();
  state = reduceVoiceCard(state, { type: 'interruption' });
  state = reduceVoiceCard(state, {
    type: 'action-call',
    callId: 'c1',
    name: 'x',
    arguments: {},
  });
  state = reduceVoiceCard(state, {
    type: 'action-result',
    callId: 'c1',
    name: 'x',
    result: { ok: true, data: {} },
  });
  assert.equal(state.result.kind, 'k');
  assert.deepEqual(state.result.extra, { a: 1 });
});
