// src/annotations/annotationsEntry.test.mjs — what src/annotations/index.js
// adds over the engine: the pill by the search bar, and a click on a mark's
// label.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  annotationPill,
  clearPillMarks,
  selectMarkFromLabel,
  selectOpenedMark,
} from './index.js';
import { DRAW_MARK_DETAILS_EVENT } from '../ui/contextEvents.js';

test('the pill counts outlines kept from search or voice, never shapes drawn by hand', () => {
  const drawn = { id: 'd1', manual: true, color: 'red' };
  const kept = { id: 'k1', color: 'green' };
  const outline = {
    id: 't1',
    transient: true,
    label: 'Austin',
    color: 'amber',
  };
  assert.deepEqual(annotationPill([drawn]), {
    totalCount: 0,
    keptCount: 0,
    keptColorCss: annotationPill([]).keptColorCss,
    transientMark: null,
  });
  const pill = annotationPill([drawn, kept, outline]);
  assert.equal(pill.keptCount, 1);
  assert.equal(pill.totalCount, 2);
  assert.equal(pill.transientMark.id, 't1');
  assert.equal(pill.keptColorCss, annotationPill([kept]).keptColorCss);
  assert.notEqual(pill.keptColorCss, annotationPill([drawn]).keptColorCss);
});

test('a click on a label selects its mark; on a drawn shape it also asks for the shape’s card', () => {
  const marks = [
    { id: 'd1', manual: true },
    { id: 'v1', manual: false },
  ];
  const selected = [];
  const engine = {
    list: () => marks,
    select: (id) => (selected.push(id), id !== 'hidden'),
  };
  const asked = [];
  const listen = (event) => asked.push(event.detail.id);
  document.addEventListener(DRAW_MARK_DETAILS_EVENT, listen);
  try {
    selectMarkFromLabel(engine, 'd1');
    selectMarkFromLabel(engine, 'd1');
    selectMarkFromLabel(engine, 'v1');
    selectMarkFromLabel(engine, 'hidden');
  } finally {
    document.removeEventListener(DRAW_MARK_DETAILS_EVENT, listen);
  }
  assert.deepEqual(selected, ['d1', 'd1', 'v1', 'hidden']);
  assert.deepEqual(
    asked,
    ['d1', 'd1'],
    'a second click on the label opens it again',
  );
});

test('the pill’s Clear removes what the pill counts and keeps shapes drawn by hand', () => {
  const marks = [
    { id: 'd1', manual: true },
    { id: 'k1' },
    { id: 't1', transient: true },
  ];
  const asked = [];
  clearPillMarks({ clear: (opts) => asked.push(opts) });
  assert.equal(asked.length, 1);
  assert.deepEqual(
    marks.filter((mark) => !asked[0].keep(mark)).map(({ id }) => id),
    ['k1', 't1'],
  );
});

test('a shape opened in Context is the one Delete removes; one that cannot be selected leaves nothing selected', () => {
  let selectedId = 'a';
  const engine = {
    select: (id) => (id === 'hidden' ? false : ((selectedId = id), true)),
    deselect: () => ((selectedId = null), true),
    getSelectedId: () => selectedId,
  };
  selectOpenedMark(engine, 'b');
  assert.equal(engine.getSelectedId(), 'b');
  selectOpenedMark(engine, 'hidden');
  assert.equal(engine.getSelectedId(), null);
});
