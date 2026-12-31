// The analyst card shows its headline, scope, chips and caveats in the UI
// language; the spoken headline stays English for the model.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setLocale } from '../i18n/index.js';
import { preloadPlaceNames } from '../ui/placeNames.js';
import { MAX_SHOWN_LINE, presentResult } from './resultDisplay.js';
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
    cardFor('analyst_query', {
      ...radius,
      display: { ...radius.display, caveat },
    }).view.result.notes;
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
    const { title } = cardFor('analyst_query', radius).view.result;
    assert.match(title, /\u20681,234\u2069/);
    assert.match(title, /\u2069 \u2068[^\u2068\u2069]+\u2069/);
  } finally {
    setLocale('en');
  }
});

test('sv: a region card names the sea and the ships note in Swedish', async () => {
  const overSea = {
    ...analyst,
    count: 73,
    partial: false,
    feedState: 'nominal',
    unanswered: [],
    scopeLabel: 'over Baltic Sea',
    display: {
      areaLevel: 'natural',
      scope: 'over Baltic Sea (approximate outline) · map outline',
    },
    coverage: {
      layersQueried: [{ layerKey: 'ais-live-vessels', source: 'AIS' }],
      note: 'the ships layer loads by viewport',
    },
  };
  setLocale('sv');
  try {
    await preloadPlaceNames();
    const { view } = cardFor('analyst_query', overSea);
    assert.match(view.result.title, /över Östersjön$/);
    assert.deepEqual(view.result.lines.slice(0, 1), [
      'över Östersjön (ungefärlig kontur) · kontur på kartan',
    ]);
    assert.ok(
      view.result.notes.includes(
        'lagret ”Livefartyg” laddar data för aktuell vy',
      ),
      JSON.stringify(view.result.notes),
    );
    const inside = cardFor('analyst_query', {
      ...overSea,
      scopeLabel: 'inside Sweden',
      display: { areaLevel: 'country', scope: 'inside Sweden · Natural Earth' },
    }).view.result;
    assert.match(inside.title, /inom Sverige$/);
    assert.equal(inside.lines[0], 'inom Sverige · Natural Earth');
  } finally {
    setLocale('en');
  }
});

test('sv: an unnamed drawn or outlined area reads Swedish on the card', () => {
  const unnamed = (scopeLabel, scope) =>
    presentResult('analyst_query', {
      ...analyst,
      partial: false,
      feedState: 'nominal',
      unanswered: [],
      scopeLabel,
      display: { scope },
    }).display;
  setLocale('sv');
  try {
    const drawn = unnamed(
      'inside the drawn area',
      'inside the drawn area · drawn by hand',
    );
    assert.match(drawn.title, /inom det ritade området$/);
    assert.equal(drawn.lines[0], 'inom det ritade området · ritad för hand');
    const outlined = unnamed(
      'inside the outlined area',
      'inside the outlined area · map outline',
    );
    assert.equal(
      outlined.lines[0],
      'inom det markerade området · kontur på kartan',
    );
    // The loading card's "over the drawn area" still shows the whole unnamed-area phrase (UNNAMED_AREAS), so it reads "inom".
    const loadingResult = {
      ok: true,
      count: null,
      complete: false,
      coverageStatus: 'loading',
      layersStillLoading: ['ais-live-vessels'],
      scopeLabel: 'over the drawn area',
      listed: 0,
      items: [],
      summary: { count: null },
      display: {
        scope: 'over the drawn area',
        caveat: 'Live Vessels still loading for the drawn area',
      },
      coverage: {
        layersQueried: [
          {
            layerKey: 'ais-live-vessels',
            status: 'loading',
            returned: 0,
            total: null,
            truncated: false,
          },
        ],
        records: { returned: 0, total: null, truncated: false },
        scope: 'region:the drawn area',
      },
    };
    const loading = presentResult('analyst_query', loadingResult).display;
    assert.match(loading.title, /^Laddar .+ inom det ritade området$/);
    assert.deepEqual(loading.notes, [
      'Livefartyg laddas fortfarande för det ritade området',
    ]);
    setLocale('en');
    assert.deepEqual(
      presentResult('analyst_query', loadingResult).display.notes,
      ['Live Vessels still loading for the drawn area'],
    );
  } finally {
    setLocale('en');
  }
});

test('sv: the loading note names the area as its level says', async () => {
  const loadingOver = (name, areaLevel) =>
    presentResult('analyst_query', {
      ok: true,
      count: null,
      complete: false,
      coverageStatus: 'loading',
      layersStillLoading: ['ais-live-vessels'],
      scopeLabel: `over ${name}`,
      listed: 0,
      items: [],
      summary: { count: null },
      display: {
        scope: `over ${name}`,
        areaLevel,
        caveat: `Live AIS Vessels still loading for ${name}`,
      },
      coverage: {
        layersQueried: [
          {
            layerKey: 'ais-live-vessels',
            status: 'loading',
            returned: 0,
            total: null,
            truncated: false,
          },
        ],
        records: { returned: 0, total: null, truncated: false },
        scope: `region:${name}`,
      },
    }).display.notes;
  setLocale('sv');
  try {
    await preloadPlaceNames();
    assert.deepEqual(loadingOver('Baltic Sea', 'natural'), [
      'Livefartyg laddas fortfarande för Östersjön',
    ]);
    // A drawing keeps the name the person gave it.
    assert.deepEqual(loadingOver('Baltic Sea', 'drawn'), [
      'Livefartyg laddas fortfarande för Baltic Sea',
    ]);
  } finally {
    setLocale('en');
  }
});

test('sv: external bidi controls are stripped from the title and scope line', () => {
  setLocale('sv');
  try {
    const scopeLabel = 'inside Foo\u2069 \u2067bar';
    const { title, lines } = presentResult('analyst_query', {
      ...analyst,
      scopeLabel,
      display: { scope: `${scopeLabel} · \u200fOpenStreetMap` },
    }).display;
    assert.match(title, /inom Foo bar$/);
    assert.equal(lines[0], 'inom Foo bar · OpenStreetMap');
  } finally {
    setLocale('en');
  }
});

test('ar: the title and the scope line keep the area name isolated, even when shortened', () => {
  setLocale('ar');
  try {
    for (const name of [
      'Kathmandu',
      'Kathmandu'.repeat(10),
      'Kathmandu'.repeat(14),
    ]) {
      const scopeLabel = `inside ${name}`;
      const { view } = cardFor('analyst_query', {
        ...analyst,
        scopeLabel,
        display: { scope: `${scopeLabel} · OpenStreetMap` },
      });
      const [line] = view.result.lines;
      assert.match(line, /\u2068Kathmandu.*\u2069 · OpenStreetMap$/);
      assert.ok(line.length <= 80);
      const { title } = view.result;
      assert.match(title, /\u2068Kathmandu.*\u2069/);
      assert.equal(
        (title.match(/[\u2066-\u2068]/g) || []).length,
        (title.match(/\u2069/g) || []).length,
      );
      if (name === 'Kathmandu'.repeat(14)) assert.ok(title.includes('…'));
    }
  } finally {
    setLocale('en');
  }
});

test('he/ar: the loading note keeps the area name isolated on the card', () => {
  for (const locale of ['he', 'ar']) {
    setLocale(locale);
    try {
      const name = '12 West';
      const { view } = cardFor('analyst_query', {
        ok: true,
        action: 'analyst_query',
        show: 'highlight',
        count: null,
        complete: false,
        coverageStatus: 'loading',
        layersStillLoading: ['ais-live-vessels'],
        scopeLabel: `over ${name}`,
        listed: 0,
        items: [],
        summary: { count: null },
        display: {
          scope: `over ${name}`,
          areaLevel: 'drawn',
          caveat: `Live AIS Vessels still loading for ${name}`,
        },
        coverage: {
          layersQueried: [
            {
              layerKey: 'ais-live-vessels',
              status: 'loading',
              returned: 0,
              total: null,
              truncated: false,
            },
          ],
          records: { returned: 0, total: null, truncated: false },
          scope: `region:${name}`,
        },
        feedState: 'loading',
      });
      assert.ok(
        view.result.title.includes('\u206812 West\u2069'),
        'title keeps the isolates',
      );
      const note = view.result.notes.find((n) => n.includes('12 West'));
      assert.ok(note, 'a loading note names the area');
      assert.ok(
        note.includes('\u206812 West\u2069'),
        `note keeps the isolates: ${JSON.stringify(note)}`,
      );
    } finally {
      setLocale('en');
    }
  }
});

test('a shortened area line keeps the outline qualifier and the source', () => {
  for (const [locale, qualifier, source] of [
    ['fr', 'contour approximatif', 'contour sur la carte'],
    ['en', 'approximate outline', 'map outline'],
  ]) {
    setLocale(locale);
    try {
      for (const name of [
        'Cathédrale Notre-Dame de Strasbourg',
        'The northern approach to the international airport terminal',
      ]) {
        const scopeLabel = `inside ${name}`;
        const [line] = cardFor('analyst_query', {
          ...analyst,
          scopeLabel,
          display: {
            scope: `${scopeLabel} (approximate outline) · map outline`,
          },
        }).view.result.lines;
        assert.ok(line.includes(`(${qualifier})`), line);
        assert.ok(line.endsWith(` · ${source}`), line);
        assert.ok(
          line.replace(/[\u2066-\u2069]/g, '').length <= MAX_SHOWN_LINE,
          line,
        );
      }
      // An approximate outline whose source is that phrase says it once.
      const [once] = cardFor('analyst_query', {
        ...analyst,
        scopeLabel: 'inside Ferry Building',
        display: {
          scope:
            'inside Ferry Building (approximate outline) · approximate outline',
        },
      }).view.result.lines;
      assert.equal(once.split(qualifier).length - 1, 1, once);
    } finally {
      setLocale('en');
    }
  }
});

test('an unknown-value caveat shows in the UI language with a readable label', () => {
  const notesFor = (caveat) =>
    cardFor('analyst_query', {
      ...radius,
      display: { ...radius.display, caveat },
    }).view.result.notes;
  const many =
    'routeDestination is unknown for 23 records that match the rest of the query, so they are not counted';
  assert.ok(
    notesFor(many).includes(
      'destination unknown for 23 matching flights, not counted',
    ),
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
