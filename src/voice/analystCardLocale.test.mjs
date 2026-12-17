// The analyst card shows its headline, scope, chips and caveats in the UI
// language; the spoken headline stays English for the model.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setLocale } from '../i18n/index.js';
import { presentResult } from './resultDisplay.js';
import { attachVoiceResult as withSpeech } from './speech.js';
import {
  initialVoiceCardState,
  reduceVoiceCard,
  voiceCardView,
} from './voiceCardPresentation.js';

function cardFor(name, result, args = {}) {
  const shaped = withSpeech(name, result, args);
  return {
    shaped,
    view: voiceCardView(
      [
        { type: 'action-call', callId: 'c1', name, arguments: args },
        { type: 'action-result', callId: 'c1', name, result: shaped },
      ].reduce(reduceVoiceCard, initialVoiceCardState()),
    ),
  };
}

const analyst = {
  ok: true,
  count: 3,
  complete: true,
  scopeLabel: 'anywhere in the loaded data',
  partial: true,
  feedState: 'degraded',
  unanswered: ['earthquakes'],
  coverage: { layersQueried: [{ layerKey: 'flights', source: 'OpenSky' }] },
  display: { scope: 'anywhere in the loaded data' },
  items: [],
};

const radius = {
  ...analyst,
  count: 1234,
  complete: false,
  partial: false,
  feedState: 'nominal',
  unanswered: [],
  scopeLabel: 'in view',
  display: {
    scope: 'within 42 km of the view centre',
    window: 'last 24 h',
    caveat:
      'counted 1,000 of 2,345 loaded records; earthquakes loading; flights: distance is ground distance, not overhead',
  },
  coverage: {
    layersQueried: [{ layerKey: 'flights', source: 'OpenSky' }],
    note: 'the flights layer loads by viewport',
  },
};

test('analyst card in es has no English text', () => {
  setLocale('es');
  try {
    const { view } = cardFor('analyst_query', analyst);
    assert.doesNotMatch(view.result.title, /anywhere in the loaded data/);
    assert.ok(!view.result.chips.includes('partial'));
    assert.ok(!view.result.chips.includes('degraded'));
    assert.ok(!view.result.notes.some((n) => n.startsWith('Not answered')));
  } finally {
    setLocale('en');
  }
});

test('analyst scope, window and caveats in ru', () => {
  setLocale('ru');
  try {
    const { shaped, view } = cardFor('analyst_query', radius);
    assert.match(shaped.say, /^At least 1,234 aircraft in view/);
    assert.doesNotMatch(
      JSON.stringify(view.result),
      /aircraft|within|view centre|last 24 h|counted|loading|ground distance|loads by viewport/,
    );
    assert.match(view.result.title, /^1\s234 /);
  } finally {
    setLocale('en');
  }
});

test('a station-discovery caveat shows in the UI language, as on the layer card', () => {
  const discovering = {
    ...radius,
    display: { caveat: 'OpenAQ: loading stations, 1,204 of 3,000' },
  };
  setLocale('ru');
  try {
    const { view } = cardFor('analyst_query', discovering);
    assert.doesNotMatch(JSON.stringify(view.result.notes), /loading stations/);
    assert.ok(
      view.result.notes.some((note) =>
        note.startsWith('OpenAQ: загрузка станций'),
      ),
      JSON.stringify(view.result.notes),
    );
  } finally {
    setLocale('en');
  }
});

test('en: the card keeps its English text and names layers', () => {
  const { shaped, view } = cardFor('analyst_query', analyst);
  assert.equal(view.result.title, '3 aircraft anywhere in the loaded data');
  assert.deepEqual(view.result.chips, ['degraded', 'partial']);
  assert.ok(view.result.notes.includes('Not answered: Earthquakes (24h)'));
  // The model still gets the layer key.
  assert.match(shaped.say, /earthquakes not answered/);
  const capped = cardFor('analyst_query', radius).view.result;
  assert.equal(capped.title, 'At least 1,234 aircraft in view');
  assert.deepEqual(capped.lines, [
    'within 42 km of the view centre',
    'last 24 h',
  ]);
  assert.ok(capped.notes.includes('counted 1,000 of 2,345 loaded records'));
  assert.ok(capped.notes.includes('the flights layer loads by viewport'));
});

test('en: a counted-records caveat words its count with its plural', () => {
  const notesFor = (caveat) =>
    cardFor('analyst_query', { ...radius, display: { ...radius.display, caveat } })
      .view.result.notes;
  assert.ok(
    notesFor('counted the first 1 loaded records').includes(
      'counted the first 1 loaded record',
    ),
  );
  assert.ok(
    notesFor('counted the first 2 loaded records').includes(
      'counted the first 2 loaded records',
    ),
  );
});

test('ar: the analyst card title keeps the bidi isolates around its values', () => {
  setLocale('ar');
  try {
    const { title } = presentResult('analyst_query', radius).display;
    assert.match(title, /\u20681,234\u2069/);
    assert.match(title, /\u2069 \u2068[^\u2068\u2069]+\u2069/);
  } finally {
    setLocale('en');
  }
});

test('an unknown-value caveat shows in the UI language with a readable label', () => {
  const notesFor = (caveat) =>
    cardFor('analyst_query', { ...radius, display: { ...radius.display, caveat } })
      .view.result.notes;
  const many =
    'routeDestination is unknown for 23 records that match the rest of the query, so they are not counted';
  assert.ok(
    notesFor(many).includes('destination unknown for 23 matching flights, not counted'),
  );
  assert.ok(
    notesFor(
      'routeOrigin is unknown for 1 record that matches the rest of the query, so it is not counted',
    ).includes('origin unknown for 1 matching flight, not counted'),
  );
  assert.ok(
    notesFor(
      'verticalRateMps is unknown for 2 records that match the rest of the query, so they are not counted',
    ).includes('value unknown for 2 matching records, not counted'),
  );
  setLocale('de');
  try {
    const notes = notesFor(many);
    assert.ok(
      notes.includes('Ziel unbekannt bei 23 passenden Flügen, nicht gezählt'),
      JSON.stringify(notes),
    );
    assert.doesNotMatch(JSON.stringify(notes), /routeDestination/);
  } finally {
    setLocale('en');
  }
});
