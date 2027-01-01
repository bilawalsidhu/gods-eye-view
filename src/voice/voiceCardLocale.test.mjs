// The voice card names layers, sources and distances in the interface
// language; what the model receives stays English.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../i18n/index.js';
import {
  attachVoiceResult,
  planStepLabel,
  shownEntityLabel,
} from './speech.js';
import {
  initialVoiceCardState,
  reduceVoiceCard,
  voiceCardView,
} from './voiceCardPresentation.js';
import { presentResult } from './resultDisplay.js';

for (const locale of ['ru', 'es']) {
  test(`voice card is in ${locale} for a layer switch`, (t) => {
    t.after(() => setLocale('en'));
    setLocale(locale);
    const out = attachVoiceResult(
      'set_layer_visibility',
      {
        ok: true,
        layerId: 'flights',
        label: 'Live Flights',
        enabled: true,
        source: 'Flights',
      },
      { layerId: 'flights', enabled: true },
    );
    const view = voiceCardView({ steps: [], result: out });
    assert.doesNotMatch(out.display.title, /Live Flights/);
    assert.doesNotMatch(JSON.stringify(view), /Flights/);
  });
  test(`voice card distance is in ${locale}`, (t) => {
    t.after(() => setLocale('en'));
    setLocale(locale);
    const out = attachVoiceResult('fly_to_location', {
      ok: true,
      label: 'Paris',
      rangeM: 2500,
    });
    assert.doesNotMatch(out.display.lines[0], /2\.5 km/);
  });
  test(`plan label is in ${locale}`, (t) => {
    t.after(() => setLocale('en'));
    setLocale(locale);
    const a = planStepLabel('select_nearest_aircraft', {});
    const b = planStepLabel('set_layer_visibility', {
      layerId: 'earthquakes',
      enabled: true,
    });
    assert.doesNotMatch(a, /Here/);
    assert.doesNotMatch(b, /Earthquakes/);
  });
}

test('en: layer switch, distance and plan labels in English', () => {
  const out = attachVoiceResult(
    'set_layer_visibility',
    {
      ok: true,
      layerId: 'flights',
      label: 'Live Flights',
      enabled: true,
      source: 'Flights',
    },
    { layerId: 'flights', enabled: true },
  );
  assert.equal(out.say, 'Live Flights on.');
  assert.equal(out.display.title, 'Live Flights on');
  assert.deepEqual(out.display.sources, [{ label: 'Flights' }]);
  const fly = attachVoiceResult('fly_to_location', {
    ok: true,
    label: 'Paris',
    rangeM: 2500,
  });
  assert.equal(fly.display.lines[0].replace(/\s/g, ' '), 'Camera range 2.5 km');
  assert.equal(
    planStepLabel('select_nearest_aircraft', {}),
    'Nearest aircraft to Here',
  );
  assert.equal(
    planStepLabel('frame_overhead', { target: 'vessels' }),
    'Frame vessels',
  );
  // The plan names the layer as its result card does, not by its id.
  assert.equal(
    planStepLabel('set_layer_visibility', {
      layerId: 'earthquakes',
      enabled: true,
    }),
    'Earthquakes (24h) on',
  );
});

// FIRMS and ALPR register English entity labels: the model reads them as data
// (get_entity_context, pointer_context), the card shows them translated.
const ENTITY_LABELS = {
  ru: { fire: 'Пожар · FRP 12 МВт', alpr: 'Камера ALPR' },
  es: { fire: 'Incendio · FRP 12 MW', alpr: 'Cámara ALPR' },
};

for (const [locale, shown] of Object.entries(ENTITY_LABELS)) {
  test(`entity labels stay English in the result and show in ${locale}`, (t) => {
    t.after(() => setLocale('en'));
    setLocale(locale);
    const out = attachVoiceResult('get_entity_context', {
      ok: true,
      selected: {
        id: 'fire-1',
        name: 'Fire · FRP 12 MW',
        layerId: 'local-firms',
        layerName: 'NASA FIRMS',
      },
    });
    assert.equal(out.selected.name, 'Fire · FRP 12 MW');
    assert.equal(out.display.title, shown.fire);

    const state = reduceVoiceCard(initialVoiceCardState(), {
      type: 'pointer',
      pointer: { kind: 'this', label: 'ALPR camera' },
    });
    assert.equal(state.pointer.label, 'ALPR camera');
    assert.equal(voiceCardView(state).pointer.text, shown.alpr);
    assert.equal(state.announce, `This: ${shown.alpr}`);
  });
}

test('only the registered entity labels are translated', () => {
  assert.equal(shownEntityLabel('Fire · FRP 4.9 MW'), 'Fire · FRP 4.9 MW');
  assert.equal(shownEntityLabel('ALPR camera'), 'ALPR camera');
  setLocale('ru');
  try {
    assert.equal(shownEntityLabel('Fire · FRP 4.9 MW'), 'Пожар · FRP 4.9 МВт');
    assert.equal(shownEntityLabel('UPS793'), 'UPS793');
    assert.equal(shownEntityLabel('Fire Station 5'), 'Fire Station 5');
  } finally {
    setLocale('en');
  }
});

for (const locale of ['ar', 'he']) {
  test(`a plan step and a result note keep place names isolated and bounded in ${locale}`, (t) => {
    t.after(() => setLocale('en'));
    setLocale(locale);
    const shown = (...missing) => {
      const outlines = [
        { id: 'a0', label: 'Presidio', status: 'resolved' },
        ...missing.map((label, index) => ({
          id: `a${index + 1}`,
          label,
          status: 'failed',
        })),
      ];
      const view = voiceCardView({
        steps: [{ id: 1, outlines }],
        result: { display: { title: 'Marks' }, outlines },
      });
      return [view.steps[0].detail, ...view.result.notes];
    };
    // Without the isolates "30" moves to the other end of the name.
    const short = shown('30 Rockefeller Plaza');
    const long = shown(
      '30 Rockefeller Plaza, Midtown Manhattan',
      'Adolfo Suárez Madrid–Barajas Airport',
      'Golden Gate National Recreation Area',
    );
    assert.equal(short.length, 2);
    assert.equal(long.length, 2);
    for (const text of short)
      assert.match(text, /: \u206830 Rockefeller Plaza\u2069$/u);
    for (const text of long) {
      assert.match(text, /\u206830 Rockefeller Plaza.*…\u2069$/u);
      assert.ok(text.replace(/[\u2068\u2069]/gu, '').length <= 96);
    }
  });
}

// A title or a line that is only a name has no t() around it to isolate it.
const NAME = '30 St Mary Axe';
const NAMED_RESULTS = {
  'fly-to title': ['fly_to_location', { label: NAME }],
  'selected item title': [
    'get_entity_context',
    { selected: { id: 'p1', name: NAME, layerId: 'osm-places' } },
  ],
  'marks from the last list': [
    'annotate_map',
    {
      items: [{ ok: true, id: 'a1', label: NAME }],
      resolvedFrom: { source: 'referent' },
    },
  ],
  'street-level place': ['show_street_level', { label: NAME }],
  'street-level photo title': [
    'show_street_level',
    { label: 'London', title: NAME },
  ],
  'street level ready to open': [
    'show_street_level',
    { label: NAME, armed: true },
  ],
  'street level waiting for permission': [
    'show_street_level',
    { label: NAME, armed: true, consentRequired: true },
  ],
  'area title': ['resolve_area', { name: NAME, country: 'United Kingdom' }],
  'which-place line': [
    'resolve_area',
    { ok: false, needsClarification: true, candidates: [{ name: NAME }] },
  ],
};

for (const locale of ['ar', 'he', 'en'])
  test(`a card title or line that is only a name keeps its order in ${locale}`, (t) => {
    t.after(() => setLocale('en'));
    setLocale(locale);
    for (const [where, [tool, fields]] of Object.entries(NAMED_RESULTS)) {
      const out = attachVoiceResult(tool, { ok: true, ...fields });
      const { title, lines } = voiceCardView({
        ...initialVoiceCardState(),
        result: presentResult(tool, out),
      }).result;
      const text = [title, ...lines].find((part) => part.includes(NAME));
      assert.ok(text, where);
      if (locale === 'en') assert.doesNotMatch(text, /[\u2066-\u2069]/, where);
      else assert.match(text, /\u206830 St Mary Axe[^\u2068]*\u2069/, where);
      assert.doesNotMatch(out.say ?? '', /[\u2066-\u2069]/, where);
    }
  });

for (const locale of ['ar', 'he', 'en'])
  test(`a which-place line keeps the region and the country in order in ${locale}`, (t) => {
    t.after(() => setLocale('en'));
    setLocale(locale);
    const { lines } = voiceCardView({
      ...initialVoiceCardState(),
      result: presentResult('resolve_area', {
        ok: false,
        needsClarification: true,
        candidates: [
          { name: 'Flores', level: 'natural', region: '9 S 121 E' },
          { name: 'Punjab', level: 'admin1', region: 'PB', country: 'India' },
        ],
      }),
    }).result;
    if (locale === 'en')
      assert.deepEqual(lines, [
        '1 · Flores — natural region, 9 S 121 E',
        '2 · Punjab — state or province, PB, India',
      ]);
    else {
      // After an Arabic or Hebrew word "9" moves away from its "S".
      assert.match(lines[0], /, \u20689 S 121 E\u2069$/u);
      assert.match(lines[1], /, \u2068PB\u2069, \u2068India\u2069$/u);
    }
  });
