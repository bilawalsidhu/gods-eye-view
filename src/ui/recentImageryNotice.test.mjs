// Box-tool and model refusals on the Recent Imagery notice line are
// shown in the UI language; the layer keeps them in English.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { setLocale } from '../i18n/index.js';
import { validateBox } from '../layers/recentImagery/model.js';
import { areaForPlace } from '../layers/recentImagery/placeArea.js';
import { localizeNotice } from './recentImagery.js';
import { clearDayNote, runWording } from './recentImagery/notices.js';

const REFUSALS = [
  'Drag to size the box', // imageryBoxTool.js, click without drag
  'Press on the ground, not the sky', // imageryBoxTool.js
  'Point the camera at the ground to use the view', // layers/recentImagery/index.js
  'That point cannot anchor a box', // layers/recentImagery/index.js
  'That outline cannot anchor a box', // layers/recentImagery/index.js
  'Site is larger than one box covers · showing its centre', // the same, a notice
  // A workflow's drawn shape (layers/recentImagery/placeArea.js): too large,
  // and across the dateline.
  ...[
    { west: 0, south: 0, east: 12, north: 1 },
    { west: 179, south: 0, east: -179, north: 1 },
  ].map(
    (bbox) =>
      areaForPlace({
        kind: 'shape',
        bbox,
        outline: { type: 'Polygon', coordinates: [] },
        crossesAntimeridian: bbox.west > bbox.east,
      }).refused,
  ),
  ...[
    { west: 170, south: 10, east: -170, north: 20 }, // dateline, over the size cap
    { west: 10, south: 84, east: 20, north: 89 }, // polar, under the size cap
    { west: 10, south: 10, east: 10, north: 20 },
    { west: 10, south: 10, east: 200, north: 20 },
    { west: Number.NaN, south: 10, east: 20, north: 20 },
  ].map((box) => {
    const result = validateBox(box);
    assert.equal(result.ok, false);
    return result.message;
  }),
];

test('en: refusals stay English', () => {
  setLocale('en');
  for (const text of REFUSALS) {
    const shown = localizeNotice(text);
    // Size refusals are rewritten with a non-breaking space before the unit.
    const expected = / km wide/.test(text)
      ? text.replaceAll(' km', '\u00a0km')
      : text;
    assert.equal(shown, expected);
  }
  assert.ok(REFUSALS.includes('Imagery stops at ±85.05° latitude'));
});

for (const locale of ['es', 'ru']) {
  test(`${locale}: box-tool and model refusals are translated`, () => {
    setLocale(locale);
    try {
      for (const text of REFUSALS)
        assert.notEqual(localizeNotice(text), text, `untranslated: ${text}`);
      assert.match(
        localizeNotice('Imagery stops at ±85.05° latitude'),
        /85,05/,
      );
    } finally {
      setLocale('en');
    }
  });
}

test('runWording: a run’s Esri notes name Remove, translated like the layer’s', () => {
  const notes = [
    'Imagery on Esri · Google 3D returns when cleared',
    'Imagery stays on Esri · CLEAR to use Google 3D',
  ];
  assert.deepEqual(notes.map(runWording), [
    'Imagery on Esri · Google 3D returns on Remove',
    'Imagery stays on Esri · Remove to use Google 3D',
  ]);
  assert.equal(runWording('Search cancelled'), 'Search cancelled');
  setLocale('de');
  try {
    for (const note of notes)
      assert.notEqual(
        localizeNotice(runWording(note)),
        runWording(note),
        `untranslated: ${runWording(note)}`,
      );
  } finally {
    setLocale('en');
  }
});

// ---- the clear-day note (START HERE line and the site card) ----------

// Whole days to 2026-12-06, as the layer counts them by its clock.
const daysTo = (day) =>
  Math.round((Date.parse('2026-12-06') - Date.parse(day)) / 86_400_000);
const noteSnapshot = ({
  reason = 'cloudy',
  day = '2026-12-05',
  cloud = 43,
  older = false,
  finer = false,
  searching = false,
  lookback = { state: 'done', days: 90 },
} = {}) => ({
  searching,
  recommended: reason
    ? {
        key: `S2:${day}`,
        reason,
        day,
        cloud,
        ageDays: daysTo(day),
        ...(finer ? { finer } : {}),
      }
    : null,
  candidates: reason ? [{ key: `S2:${day}`, day, older }] : [],
  lookback,
});

test('clearDayNote: an older clear day says how old', () => {
  setLocale('en');
  assert.equal(
    clearDayNote(
      noteSnapshot({
        reason: 'clear',
        day: '2026-11-05',
        cloud: 10,
        older: true,
      }),
    ),
    'newest clear day · 31 days ago',
  );
});

test('clearDayNote: one day and one look-back day take the singular', () => {
  setLocale('en');
  assert.equal(
    clearDayNote(
      noteSnapshot({ reason: 'clear', day: '2026-12-05', older: true }),
    ),
    'newest clear day · 1 day ago',
  );
  assert.equal(
    clearDayNote(noteSnapshot({ lookback: { state: 'done', days: 1 } })),
    'no clear day in 1 day · newest shown, 43% cloud',
  );
});

test('clearDayNote: nothing clear after the look-back', () => {
  setLocale('en');
  assert.equal(
    clearDayNote(noteSnapshot()),
    'no clear day in 90 days · newest shown, 43% cloud',
  );
});

test('clearDayNote: a partial day keeps its own reason', () => {
  setLocale('en');
  assert.equal(clearDayNote(noteSnapshot({ reason: 'partial', cloud: 5 })), '');
});

test('clearDayNote: a 10 m day picked over a newer 30 m day is not called the newest', () => {
  setLocale('en');
  const snapshot = noteSnapshot({
    reason: 'clear',
    day: '2026-11-05',
    cloud: 3,
    older: true,
    finer: true,
  });
  assert.doesNotMatch(clearDayNote(snapshot), /newest/);
});

test('clearDayNote: nothing while the 30-day search still runs', () => {
  setLocale('en');
  assert.equal(
    clearDayNote(
      noteSnapshot({ searching: true, lookback: { state: 'none', days: 30 } }),
    ),
    '',
  );
});

test('clearDayNote: nothing after an incomplete 30-day answer', () => {
  setLocale('en');
  assert.equal(
    clearDayNote(noteSnapshot({ lookback: { state: 'incomplete', days: 30 } })),
    '',
  );
});

test('clearDayNote: look-back skipped or failed says 30 days', () => {
  setLocale('en');
  for (const state of ['skipped', 'failed'])
    assert.equal(
      clearDayNote(noteSnapshot({ lookback: { state, days: 30 } })),
      'no clear day in 30 days · newest shown, 43% cloud',
    );
});

test('clearDayNote: cloud unknown', () => {
  setLocale('en');
  assert.equal(
    clearDayNote(noteSnapshot({ cloud: null })),
    'no clear day in 90 days · newest shown',
  );
});

test('clearDayNote: empty while searching, for a clear recent day, for the overview, and with nothing to show', () => {
  setLocale('en');
  const empty = [
    noteSnapshot({ lookback: { state: 'searching', days: 30 } }),
    noteSnapshot({
      reason: 'clear',
      older: false,
      lookback: { state: 'none', days: 30 },
    }),
    noteSnapshot({ reason: 'overview', cloud: null }),
    noteSnapshot({ reason: null }),
    null,
  ];
  for (const snapshot of empty) assert.equal(clearDayNote(snapshot), '');
});

test('es and ru translate the new sentences', () => {
  for (const locale of ['es', 'ru']) {
    setLocale(locale);
    for (const snapshot of [
      noteSnapshot(),
      noteSnapshot({ cloud: null }),
      noteSnapshot({ reason: 'clear', day: '2026-11-05', older: true }),
    ]) {
      const shown = clearDayNote(snapshot);
      assert.ok(shown, `${locale}: a sentence`);
      assert.doesNotMatch(
        shown,
        /clear day|newest shown/,
        `${locale}: translated`,
      );
    }
  }
  setLocale('en');
});
