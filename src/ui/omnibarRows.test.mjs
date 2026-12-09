// src/ui/omnibarRows.test.mjs — the Omnibar's one pipeline from typed text
// to rows, read without the DOM: what Enter runs for a line before any row is
// chosen, what may go to the place service, and the rows themselves.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createOmnibar, readLine } from './omnibarRows.js';
import { isRealQuestion, normalizeLine } from './omnibarIntent.js';

const LAYERS = [
  { id: 'flights', name: 'Live Flights', enabled: false },
  { id: 'military', name: 'Military Flights', enabled: false },
  { id: 'radio', name: 'Radio', enabled: false },
  { id: 'cctv', name: 'CCTV', enabled: false },
  { id: 'earthquakes', name: 'Earthquakes', enabled: false },
  { id: 'traffic', name: 'Traffic', enabled: false },
  { id: 'weather-radar', name: 'Weather radar', enabled: false },
];
const layers = (on = []) =>
  LAYERS.map((layer) => ({ ...layer, enabled: on.includes(layer.id) }));

/** One step of a plan, as the table writes it. */
function stepOutcome(step) {
  switch (step.kind) {
    case 'place':
      return `fly(${step.place})`;
    case 'layer':
      return `layer(${step.layer.id},${step.enabled ? 'on' : 'off'})`;
    case 'style':
      return `style(${step.style})`;
    case 'stack':
      return `map(${step.stack})`;
    case 'camera':
      return `camera(${step.act || step.args?.motion || step.args?.direction || step.name})`;
    case 'hud':
      return `hud(${step.visible})`;
    case 'panel':
      return `panel(${step.action} ${step.item || step.side})`;
    case 'radio':
      return `radio(${step.action || 'enable'})`;
    case 'follow':
      return `follow(${step.query})`;
    default:
      return step.kind;
  }
}

/** What Enter runs for a line before any row is chosen. */
function outcome(
  text,
  { on = [], places = [], layers: known = layers(on) } = {},
) {
  const omnibar = createOmnibar({ layers: known });
  const { rows, defaultIndex } = omnibar.rows(text, { places });
  const row = rows[defaultIndex];
  if (!row) return 'nothing';
  switch (row.kind) {
    case 'place':
      return `search(${row.place})`;
    case 'layer':
      return `layer(${row.id},${row.enabled ? 'on' : 'off'})`;
    case 'ask':
      return `ask(${row.query})`;
    case 'plan':
      return row.steps.map(stepOutcome).join(' + ');
    default:
      return row.kind;
  }
}

// Every line is read with no row chosen. `search(q)` is the place search,
// `nothing` means Enter runs nothing.
const OUTCOMES = [
  // A switch after what it switches is a switch, never a place.
  ['noir off', 'style(normal)'],
  ['Noir off', 'style(normal)'],
  ['noir on', 'style(noir)'],
  ['turn off noir', 'style(normal)'],
  ['thermal off', 'style(normal)'],
  ['night vision off', 'style(normal)'],
  ['orbit off', 'camera(stop)'],
  ['osm off', 'nothing'],
  ['hud off', 'hud(off)'],
  ['radio off', 'radio(disable)'],
  ['cctv off', 'layer(cctv,off)'],
  ['Bath on', 'search(Bath on)'],
  // A verb ends at a space: hyphenated names are names.
  ['Hide-A-Way Lake noir', 'search(Hide-A-Way Lake noir)'],
  ['Hide-A-Way Lake', 'search(Hide-A-Way Lake)'],
  ['Show-Me Lake radio', 'search(Show-Me Lake radio)'],
  // A closing full stop, curly apostrophes and "please".
  ['Show flights.', 'layer(flights,on)'],
  ['show flights!', 'layer(flights,on)'],
  ['please show flights', 'layer(flights,on)'],
  ['Please, show flights', 'layer(flights,on)'],
  ['show flights please', 'layer(flights,on)'],
  ['North up.', 'camera(northUp)'],
  ['please north up', 'camera(northUp)'],
  ['Clear all layers!', 'camera(clear)'],
  ['what’s here', 'ask(what’s here)'],
  ['what’s here?', 'ask(what’s here?)'],
  ['Paris, Texas.', 'search(Paris, Texas.)'],
  ['Washington D.C.', 'search(Washington D.C.)'],
  ['please', 'search(please)'],
  // Ask GEV (a billed call) needs a question, not a name.
  ['Do it Best Hardware', 'search(Do it Best Hardware)'],
  ['Can You Imagine', 'search(Can You Imagine)'],
  ['Is This It', 'search(Is This It)'],
  ['Where Is My Mind', 'search(Where Is My Mind)'],
  ['can you show me', 'nothing'],
  ['is it raining in tokyo', 'nothing'],
  ['is it raining in tokyo?', 'ask(is it raining in tokyo?)'],
  ['where is my mind', 'ask(where is my mind)'],
  ['how far is paris', 'ask(how far is paris)'],
  ['Can Tho City', 'search(Can Tho City)'],
  ['Is there', 'search(Is there)'],
  // Pasted sentences are no place, and words about a layer are no place.
  ['Show radio stations', 'layer(radio,on)'],
  ['show radio station', 'layer(radio,on)'],
  ['show flights here', 'layer(flights,on)'],
  ['flights here', 'search(flights here)'],
  ['I went to the store yesterday and it was really great', 'nothing'],
  ['the quick brown fox jumps over the lazy dog', 'nothing'],
  ['we saw so many flights over the city and it was loud', 'nothing'],
  ['go to Austin and show flights', 'fly(austin) + layer(flights,on)'],
  // keywords without a verb ask for nothing,
  // however many clauses they fill, and names keep their words.
  ['Fire and Rain', 'search(Fire and Rain)'],
  ['Rain, Thermal', 'search(Rain, Thermal)'],
  ['Weather and Traffic', 'search(Weather and Traffic)'],
  // Each word alone is a command that runs ("orbit", "tilt").
  ['Orbit and Tilt', 'camera(orbit) + camera(tilt)'],
  ['Noir and Thermal', 'search(Noir and Thermal)'],
  ['Trains and Boats and Planes', 'search(Trains and Boats and Planes)'],
  ['Storm Lake and Spencer', 'search(Storm Lake and Spencer)'],
  ['Fire Island and Ocean Beach', 'search(Fire Island and Ocean Beach)'],
  ['Thermal and Indio', 'search(Thermal and Indio)'],
  ['Please Touch Museum', 'search(Please Touch Museum)'],
  ['Kindly Lane', 'search(Kindly Lane)'],
  ['Pretty Please', 'search(Pretty Please)'],
  ['Yahoo!', 'search(Yahoo!)'],
  ['Draw Bridge', 'search(Draw Bridge)'],
  ['draw well', 'search(draw well)'],
  ['draw a line', 'open-draw'],
  ['How To Train Your Dragon', 'nothing'],
  ['how to see satelites', 'ask(how to see satelites)'],
  ['Train Station', 'search(Train Station)'],
  ['Traffic Status', 'search(Traffic Status)'],
  ['Remove Island', 'search(Remove Island)'],
  ['Toggle Inn', 'search(Toggle Inn)'],
  ['Disable Canyon', 'search(Disable Canyon)'],
  ['remove island', 'nothing'],
  ['show noir and show cctv', 'style(noir) + layer(cctv,on)'],
  // a name with "?" is offered to GEV,
  // never sent; a question's form is.
  ['New York?', 'nothing'],
  ['Truth or Consequences?', 'nothing'],
  ['Ho Chi Minh City?', 'nothing'],
  ['Santa Cruz de la Sierra?', 'nothing'],
  ['東京都？', 'nothing'],
  ['東京はどこ？', 'ask(東京はどこ？)'],
  ['is it far?', 'ask(is it far?)'],
  ['how about the weather in paris today?', 'nothing'],
  // a switch with its place after "in" asks;
  // a vague "how do I" runs no walk; names with "senha" or "xox" in them
  // and addresses with numbers are places.
  ['turn on radio in tokyo', 'fly(tokyo) + radio(enable)'],
  ['enable radio in tokyo', 'fly(tokyo) + radio(enable)'],
  ['turn on noir in tokyo', 'fly(tokyo) + style(noir)'],
  ['how do I share', 'guide'],
  ['how do I sha', 'nothing'],
  ['Sachsenhausen', 'search(Sachsenhausen)'],
  ['Xoxocotla', 'search(Xoxocotla)'],
  ['Meguro Honmachi 2-chome', 'search(Meguro Honmachi 2-chome)'],
  [
    '1600 Pennsylvania Ave NW Washington DC 20500',
    'search(1600 Pennsylvania Ave NW Washington DC 20500)',
  ],
  // A long comma address beside a layer word is a sentence; a verb that
  // starts a name asks for nothing; small talk asks no question.
  ['San Jose, Santa Clara County, California, USA flights', 'nothing'],
  ['Start Point noir', 'search(Start Point noir)'],
  ['Track Hill noir', 'search(Track Hill noir)'],
  ['Open Bay north up', 'search(Open Bay north up)'],
  ['show noir', 'style(noir)'],
  ['play radio tokyo', 'fly(tokyo) + radio(enable)'],
  ["what's up", "search(what's up)"],
  ["how's it going", "search(how's it going)"],
  ["what's the weather in paris", "ask(what's the weather in paris)"],
  ['Hauptstrasse 12 10115 Berlin', 'search(Hauptstrasse 12 10115 Berlin)'],
  // "of" and "at" may join the words of a name; CJK addresses and
  // postcodes are places.
  ['Planes of Fame Air Museum', 'search(Planes of Fame Air Museum)'],
  ['Boats at Sea', 'search(Boats at Sea)'],
  ['flights over texas', 'fly(texas) + layer(flights,on)'],
  ['北京市朝阳区建国路88号', 'search(北京市朝阳区建国路88号)'],
  ['東京都港区六本木6丁目', 'search(東京都港区六本木6丁目)'],
  ['Washington DC 20500-0003', 'search(Washington DC 20500-0003)'],
  ['Calle 100 # 19-61 Bogota', 'search(Calle 100 # 19-61 Bogota)'],
  // Long names are offered to search on purpose; Enter runs nothing.
  // "Track 7" and "Nearest Plane Crash Site" are names.
  ['Tverskaya 13 125009 Moscow', 'search(Tverskaya 13 125009 Moscow)'],
  ['San Miguel de las Piedras Primera Sección', 'nothing'],
  ['Goto', 'search(Goto)'],
  ['goto tokyo', 'search(tokyo)'],
  ['Track 7', 'search(Track 7)'],
  ['Track 29', 'search(Track 29)'],
  ['Nearest Plane Crash Site', 'search(Nearest Plane Crash Site)'],
  ['nearest plane', 'nearest'],
  // Lines the mounted Enter table pins too, read through the module.
  ['tokyo traffic', 'search(tokyo traffic)'],
  ['flights near tokyo', 'fly(tokyo) + layer(flights,on)'],
  ['radio near Clear Lake', 'search(clear lake)'],
  ['Thermal', 'search(Thermal)'],
  ['Thermal, California', 'search(Thermal, California)'],
  ['radio', 'search(radio)'],
  ['share', 'nothing'],
  ['hide', 'nothing'],
  ['Turn on the radio', 'layer(radio,on)'],
];

for (const [text, expected] of OUTCOMES)
  test(`Enter on ${JSON.stringify(text)} runs ${expected}`, () => {
    assert.equal(outcome(text), expected);
  });

test('"show flights" with Live Flights on offers Live Flights, not Military Flights', () => {
  assert.equal(
    outcome('show flights', { on: ['flights'] }),
    'layer(flights,on)',
  );
  assert.equal(
    outcome('turn on flights', { on: ['flights'] }),
    'layer(flights,on)',
  );
  const { rows, defaultIndex } = createOmnibar({
    layers: layers(['flights']),
  }).rows('show flights');
  // Nothing to switch on the default row; Military Flights is offered after.
  assert.equal(rows[defaultIndex].hint, 'Layer');
  assert.ok(rows.some((row) => row.id === 'military'));
  assert.equal(outcome('hide flights', { on: [] }), 'layer(flights,off)');
  // "military" names Military Flights, never Live Flights.
  assert.equal(outcome('show military'), 'layer(military,on)');
});

test('a layer near a place cannot admit an unrelated bare style step', () => {
  assert.doesNotMatch(outcome('flights near Austin and noir'), /style\(noir\)/);
  assert.equal(
    outcome('flights near Austin'),
    'fly(austin) + layer(flights,on)',
  );
});

// Layers whose names share words with the imagery synonyms.
const IMAGERY_LAYERS = [
  ...LAYERS,
  { id: 'recent-imagery', name: 'Recent Imagery', enabled: false },
  { id: 'satellites', name: 'Satellites', enabled: false },
  { id: 'weather-satellite', name: 'Satellite clouds', enabled: false },
  { id: 'news', name: 'News', enabled: false },
];
const imagery = (text) => outcome(text, { layers: IMAGERY_LAYERS });

test('the words people use for satellite pictures reach Recent Imagery', () => {
  for (const text of [
    'sentinel',
    'sentinel-2',
    'sentinel 2',
    'landsat',
    'landsat 8/9',
    'show landsat 8',
    'hls',
    'satellite images',
    'satellite image',
    'recent imagery',
    'latest imagery',
    'new imagery',
    'recent satellite imagery',
    'latest satellite imagery',
    'new satellite imagery',
    'show sentinel',
    'show recent imagery here',
    'show recent satellite imagery here',
  ])
    assert.equal(imagery(text), 'layer(recent-imagery,on)', text);
  assert.equal(
    imagery('latest satellite image near kyiv'),
    'fly(kyiv) + layer(recent-imagery,on)',
  );
  // "of" may join a name, so the place leads, with the plan beside it.
  const { rows } = createOmnibar({ layers: IMAGERY_LAYERS }).rows(
    'latest satellite image of kyiv',
  );
  assert.ok(
    rows.some(
      (row) =>
        row.kind === 'plan' &&
        row.steps.map(stepOutcome).join(' + ') ===
          'fly(kyiv) + layer(recent-imagery,on)',
    ),
  );
});

test('track or follow Sentinel-2 follows the satellite', () => {
  const layers = IMAGERY_LAYERS.map((layer) => ({
    ...layer,
    enabled: layer.id === 'satellites',
  }));
  for (const text of ['track Sentinel-2', 'follow Sentinel-2'])
    assert.equal(outcome(text, { layers }), 'follow(sentinel-2)', text);
  assert.equal(imagery('show sentinel-2'), 'layer(recent-imagery,on)');
});

test('a mission number or product after a sensor name is no place', () => {
  const omnibar = createOmnibar({ layers: IMAGERY_LAYERS });
  const layerLines = ['show Landsat 8/9', 'show Landsat 8', 'show Landsat 9'];
  for (const text of layerLines) {
    const { rows, defaultIndex } = omnibar.rows(text);
    assert.equal(rows[defaultIndex].kind, 'layer', text);
    assert.equal(rows[defaultIndex].id, 'recent-imagery', text);
  }
  for (const text of [
    ...layerLines,
    'landsat 9',
    'sentinel 1',
    'sentinel hub',
  ]) {
    const { rows } = omnibar.rows(text);
    assert.ok(
      !rows.some(
        (row) =>
          row.kind === 'plan' &&
          row.steps.some(
            (step) =>
              step.kind === 'place' && /^(?:[\d/]+|hub)$/.test(step.place),
          ),
      ),
      text,
    );
  }
  // With a place after it, the number stays with the name.
  for (const [text, place] of [
    ['show landsat 8 kyiv', 'kyiv'],
    ['show landsat 9 kyiv', 'kyiv'],
    ['show sentinel 2 paris', 'paris'],
  ])
    assert.equal(imagery(text), `fly(${place}) + layer(recent-imagery,on)`);
  const plans = omnibar
    .rows('sentinel hub kyiv')
    .rows.filter((row) => row.kind === 'plan')
    .map((row) => row.steps.map(stepOutcome).join(' + '));
  assert.deepEqual(plans, ['fly(kyiv) + layer(recent-imagery,on)']);
});

test('a number or "hub" after another layer name reads as on main', () => {
  const known = [
    ...IMAGERY_LAYERS.filter((layer) => layer.id !== 'earthquakes'),
    { id: 'earthquakes', name: 'Earthquakes (24h)', enabled: false },
    { id: 'local-firms', name: 'FIRMS Active Fires', enabled: false },
    { id: 'transit', name: 'Transit', enabled: false },
  ];
  const omnibar = createOmnibar({ layers: known });
  for (const [text, place, id] of [
    ['show earthquakes 24h', '24h', 'earthquakes'],
    ['show news 24', '24', 'news'],
    ['show fires 3', '3', 'local-firms'],
    ['show flights 2', '2', 'flights'],
    ['show me flights 2', '2', 'flights'],
    ['show cctv 5', '5', 'cctv'],
    ['show weather 2', '2', 'weather-radar'],
    ['show traffic 5', '5', 'traffic'],
    ['show transit hub', 'hub', 'transit'],
    ['show radio 1', '1', 'radio'],
  ]) {
    assert.equal(
      outcome(text, { layers: known }),
      `fly(${place}) + layer(${id},on)`,
      text,
    );
    const { rows } = omnibar.rows(text);
    assert.ok(
      rows.some((row) => row.kind === 'layer' && row.id === id),
      text,
    );
  }
});

test('recent satellite imagery is never offered with the Esri map, and no map or style adds the layer', () => {
  const omnibar = createOmnibar({ layers: IMAGERY_LAYERS });
  for (const text of [
    'show recent satellite imagery here',
    'recent satellite imagery',
    'latest satellite imagery',
    'new satellite imagery',
  ]) {
    assert.ok(
      !omnibar
        .rows(text)
        .rows.some(
          (row) =>
            row.kind === 'plan' &&
            row.steps.some(
              (step) => step.kind === 'stack' && step.stack === 'esri-imagery',
            ),
        ),
      text,
    );
  }
  for (const text of [
    'esri imagery',
    'esri world imagery',
    'esri satellite imagery',
    'show esri satellite imagery',
    'bing imagery',
    'bing aerial imagery',
    'show bing imagery',
    'show Bing aerial imagery',
    'osm imagery',
    'street map imagery',
    'thermal imagery',
    'infrared imagery',
    'nvg imagery',
    'imagery map',
  ]) {
    for (const row of omnibar.rows(text).rows) {
      if (row.kind !== 'plan') continue;
      const mapOrStyle = row.steps.some(
        (step) => step.kind === 'stack' || step.kind === 'style',
      );
      const hasImagery = row.steps.some(
        (step) => step.kind === 'layer' && step.layer.id === 'recent-imagery',
      );
      assert.ok(!(mapOrStyle && hasImagery), text);
    }
  }
  for (const text of [
    'show Bing imagery',
    'show Bing aerial imagery',
    'imagery map',
  ])
    assert.doesNotMatch(imagery(text), /recent-imagery/, text);
});

test('satellite imagery and Esri still mean the Esri map, and the neighbours keep their names', () => {
  const omnibar = createOmnibar({ layers: IMAGERY_LAYERS });
  for (const text of [
    'satellite imagery',
    'show satellite imagery',
    'esri',
    'esri imagery',
  ]) {
    const plan = omnibar.rows(text).rows.find((row) => row.kind === 'plan');
    assert.equal(plan?.steps.map(stepOutcome).join(' + '), 'map(esri-imagery)');
  }
  for (const [text, expected] of [
    ['satellite', 'layer(satellites,on)'],
    ['satellites', 'layer(satellites,on)'],
    ['show satellites', 'layer(satellites,on)'],
    ['satellite clouds', 'layer(weather-satellite,on)'],
    ['news', 'layer(news,on)'],
    ['new york', 'search(new york)'],
  ])
    assert.equal(imagery(text), expected, text);
  // The start of another layer's name lists no Recent Imagery row.
  for (const text of ['sat', 'satellite', 'new', 'late', 'rad']) {
    const ids = omnibar.rows(text).rows.map((row) => row.id);
    assert.ok(!ids.includes('recent-imagery'), text);
  }
  assert.ok(
    omnibar
      .rows('satellite im')
      .rows.some((row) => row.kind === 'layer' && row.id === 'recent-imagery'),
  );
});

test('postcodes, street numbers and coordinates are places; callsigns are not', () => {
  const omnibar = createOmnibar({ layers: layers() });
  assert.equal(omnibar.placeQuery('SW1A 1AA'), 'SW1A 1AA');
  assert.equal(omnibar.placeQuery('10 Downing Street'), '10 Downing Street');
  assert.equal(omnibar.placeQuery('Route 66'), 'Route 66');
  for (const callsign of ['UAL2110', 'BAW15K', 'N123AB'])
    assert.equal(omnibar.placeQuery(callsign), null, callsign);
  for (const text of ['30.2672, -97.7431', '14R PU 2090 4906']) {
    const { rows, defaultIndex } = omnibar.rows(text);
    assert.equal(rows[defaultIndex].kind, 'place', text);
    assert.ok(rows[defaultIndex].coords, text);
  }
});

test('typed photo results use the same translated title as the entity strip', () => {
  const translateTitle = (item) =>
    item.titleWords?.text === 'Street-level photo'
      ? 'Photo au niveau de la rue'
      : item.title;
  const omnibar = createOmnibar({
    layers: layers(),
    entityTitle: translateTitle,
  });
  const identity = { layerId: 'street-level', id: 'panoramax:1' };
  const { rows } = omnibar.rows('panoramax:1', {
    entities: () => [
      {
        key: 'street-level:panoramax:1',
        title: 'Street-level photo',
        titleWords: { text: 'Street-level photo' },
        layerName: 'Street Level',
        identity,
      },
    ],
  });
  const photo = rows.find((row) => row.kind === 'entity');
  assert.equal(photo.label, 'Photo au niveau de la rue');
  assert.equal(photo.identity, identity);
});

test('a map item named like a place follows the place; a callsign leads', () => {
  const omnibar = createOmnibar({ layers: layers() });
  const entities = (text) =>
    [
      {
        key: 's1',
        icon: 'directions_boat',
        identity: 's1',
        title: 'HAMBURG',
        layerName: 'Vessels',
      },
      {
        key: 'f1',
        icon: 'flight',
        identity: 'f1',
        title: 'UAL123',
        layerName: 'Flights',
      },
    ].filter((item) => item.title.toLowerCase().startsWith(text.toLowerCase()));
  const hamburg = omnibar.rows('Hamburg', { entities });
  assert.equal(hamburg.rows[hamburg.defaultIndex].kind, 'place');
  assert.equal(hamburg.rows[1].kind, 'entity');
  const callsign = omnibar.rows('UAL123', { entities });
  assert.equal(callsign.rows[callsign.defaultIndex].kind, 'entity');
});

test('a callsign or flight number is never flown to as a place, nor a loaded one it only starts', () => {
  const omnibar = createOmnibar({ layers: layers() });
  // "BA117" reads as a postcode ("BA11 7"): offered as a place only to pick.
  for (const text of ['BA117', 'BAW117', 'N26909']) {
    const { rows, defaultIndex } = omnibar.rows(text, { entities: () => [] });
    assert.equal(defaultIndex, -1, text);
    assert.ok(
      rows.some((row) => row.kind === 'place' && row.explicit),
      text,
    );
  }
  // BAW42DB is loaded; "BAW42" is listed with it, but Enter does not pick it.
  const loaded = () => [
    {
      key: 'f1',
      icon: 'flight',
      identity: { layerId: 'flights', id: 'abc123' },
      title: 'BAW42DB',
      layerName: 'Flights',
    },
  ];
  const prefix = omnibar.rows('BAW42', { entities: loaded });
  assert.equal(prefix.rows[0].kind, 'entity');
  assert.equal(prefix.rows[0].loose, true);
  assert.equal(prefix.defaultIndex, -1);
  // The lookup's answer for the code leads, and Enter runs it.
  const answered = omnibar.rows('BAW42', {
    entities: loaded,
    found: [
      {
        kind: 'aircraft',
        id: '400f01',
        name: 'BAW42',
        detail: 'Not in the air',
        lat: null,
        lon: null,
        layerId: 'flights',
        mmsi: null,
        placed: false,
      },
    ],
  });
  assert.equal(answered.rows[0].key, 'found:flights:400f01');
  assert.equal(answered.defaultIndex, 0);
});

// Without a host lookup, what Enter does for a code rests on the aircraft
// loaded on the map.
test('a loaded aircraft named exactly by its hex code or a spaced callsign is picked by Enter', () => {
  const omnibar = createOmnibar({ layers: layers() });
  const sas = (exact) => () => [
    {
      key: 'flights:4ac9e1',
      icon: 'flight',
      identity: { layerId: 'flights', id: '4ac9e1' },
      title: 'SAS1415',
      layerName: 'Flights',
      exact,
    },
  ];
  for (const text of ['4ac9e1', '4AC9E1', 'SAS 1415', 'sas1415']) {
    const { rows, defaultIndex } = omnibar.rows(text, { entities: sas(true) });
    assert.equal(rows[defaultIndex]?.label, 'SAS1415', text);
    assert.ok(!rows[defaultIndex].loose, text);
  }
  // Only the start of a callsign: listed, never run.
  const prefix = omnibar.rows('SAS14', { entities: sas(false) });
  assert.equal(prefix.rows[0].loose, true);
  assert.equal(prefix.defaultIndex, -1);
  // A flight number with nothing loaded: offered as a place only to pick.
  const none = omnibar.rows('SK1415', { entities: () => [] });
  assert.equal(none.defaultIndex, -1);
  assert.ok(none.rows.some((row) => row.kind === 'place' && row.explicit));
});

test('a long name can be searched on purpose', () => {
  const omnibar = createOmnibar({ layers: layers() });
  for (const text of ['San Miguel de las Piedras Primera Sección']) {
    const { rows, defaultIndex } = omnibar.rows(text);
    assert.equal(defaultIndex, -1, text);
    const row = rows.find((each) => each.explicit);
    assert.equal(row?.place, text, text);
    assert.equal(omnibar.placeQuery(text), null, text);
  }
});

test('a pasted sentence is never sent to the place service', () => {
  const omnibar = createOmnibar({ layers: layers() });
  for (const text of [
    'I went to the store yesterday and it was really great',
    'we saw so many flights over the city and it was loud',
    'Show radio stations',
    'noir off',
    'can you show me',
  ])
    assert.equal(omnibar.placeQuery(text), null, text);
  assert.equal(omnibar.placeQuery('Tokyo traffic'), 'Tokyo traffic');
  assert.equal(omnibar.placeQuery('flights near Tokyo.'), 'tokyo');
  assert.equal(omnibar.placeQuery('Paris, Texas.'), 'Paris, Texas.');
  assert.equal(omnibar.placeQuery('go to Paris, noir'), 'paris');
  assert.equal(omnibar.placeQuery('turn on radio in tokyo'), 'tokyo');
  assert.equal(omnibar.placeQuery('Sachsenhausen'), 'Sachsenhausen');
});

// The wording people use reaches each feature's own walk, and Enter starts
// it.
const GUIDE_PHRASES = [
  ['how do i change the map style', 'styles'],
  ['how to change the visual style', 'styles'],
  ['show me how to use night vision', 'styles'],
  ['how do i turn on the hud', 'hud'],
  ['how do i hide the hud', 'hud'],
  ['how do i tilt', 'tilt'],
  ['how do i tilt the map', 'tilt'],
  ['how to tilt the camera', 'tilt'],
  ['how to share this view', 'share'],
  ['how do i share a link', 'share'],
  ['how do i reset', 'globe'],
  ['how do i get back to the globe', 'globe'],
  ['how do i see the whole globe', 'globe'],
  ['how do i point north', 'north'],
  ['how do i use the compass', 'north'],
  ['how do i clear all layers', 'clear'],
  ['how to turn off all layers', 'clear'],
  ['how do i change the map', 'map-source'],
  ['how do i switch to openstreetmap', 'map-source'],
  ['how to measure distance', 'draw'],
  ['how do i draw', 'draw'],
  ['how do i draw a line', 'draw'],
  ['how do i measure an area', 'draw'],
  ['how do i search layers', 'find-layer'],
  ['how do i change language', 'preferences'],
];
for (const [text, feature] of GUIDE_PHRASES)
  test(`${JSON.stringify(text)} starts the ${feature} walk`, () => {
    const { rows, defaultIndex } = createOmnibar({ layers: layers() }).rows(
      text,
    );
    assert.equal(rows[defaultIndex]?.kind, 'guide', text);
    assert.equal(rows[defaultIndex].guide.feature, feature, text);
  });

test("a walk's title names its topic, never just Guide", () => {
  const omnibar = createOmnibar({ layers: IMAGERY_LAYERS });
  for (const [text, title] of [
    ['how do I see recent imagery', 'Recent Imagery'],
    ['flights settings', 'Live Flights'],
    ['how do i tilt the map', 'Tilt / 3D view'],
    ['how to share this view', 'Sharing this view'],
  ]) {
    const { rows, defaultIndex } = omnibar.rows(text);
    assert.equal(rows[defaultIndex].guide.title, title, text);
  }
  for (const [text] of GUIDE_PHRASES)
    for (const row of omnibar.rows(text).rows)
      if (row.kind === 'guide')
        assert.ok(row.guide.title && row.guide.title !== 'Guide', text);
});

test('changing the imagery is the map-source walk; recent imagery is the layer walk', () => {
  const omnibar = createOmnibar({ layers: IMAGERY_LAYERS });
  for (const text of [
    'how do i change the imagery',
    'how to change imagery',
    'how do i switch imagery',
  ]) {
    const { rows, defaultIndex } = omnibar.rows(text);
    assert.equal(rows[defaultIndex].kind, 'guide', text);
    assert.equal(rows[defaultIndex].guide.feature, 'map-source', text);
  }
  const { rows, defaultIndex } = omnibar.rows('how do i see recent imagery');
  assert.equal(rows[defaultIndex].guide.layer.id, 'recent-imagery');
});

test('a layer named in full leads a feature topic its words also hold', () => {
  const all = createOmnibar({
    layers: [
      ...layers(),
      { id: 'recent-imagery', name: 'Recent Imagery', enabled: false },
      { id: 'weather-lightning', name: 'Lightning density', enabled: false },
    ],
  });
  for (const [text, id] of [
    ['how do I see recent imagery', 'recent-imagery'],
    ['how do I see lightning density', 'weather-lightning'],
  ]) {
    const { rows, defaultIndex } = all.rows(text);
    assert.equal(rows[defaultIndex].guide.layer?.id, id, text);
  }
  // The Context panel's walk stays first beside a layer named Global
  // Context.
  const context = createOmnibar({
    layers: [
      { id: 'military-awareness', name: 'Global Context', enabled: false },
    ],
  }).rows('how do I open global context');
  assert.equal(context.rows[context.defaultIndex].guide.feature, 'context');
});

test("a line naming a layer still starts that layer's walk", () => {
  const { rows, defaultIndex } = createOmnibar({ layers: layers() }).rows(
    'how to turn on flights',
  );
  assert.equal(rows[defaultIndex].guide.layer.id, 'flights');
});

test('every feature the words name has a walk', async () => {
  const { FEATURE_GUIDES } = await import('./omnibarGuide.js');
  const omnibar = createOmnibar({ layers: layers() });
  for (const [text] of GUIDE_PHRASES) {
    const { rows, defaultIndex } = omnibar.rows(text);
    const feature = rows[defaultIndex].guide.feature;
    assert.equal(typeof FEATURE_GUIDES[feature], 'function', feature);
  }
});

test('the line is normalised once, in one place', () => {
  assert.equal(normalizeLine('  Show   flights.  '), 'Show flights');
  // "please" goes only around a request; in a name it stays.
  assert.equal(readLine('please, north up!'), 'north up');
  assert.equal(readLine('please show flights'), 'show flights');
  assert.equal(readLine('Please Touch Museum'), 'Please Touch Museum');
  assert.equal(readLine('Kindly Lane'), 'Kindly Lane');
  assert.equal(readLine('Pretty Please'), 'Pretty Please');
  assert.equal(normalizeLine('please, north up!'), 'please, north up');
  assert.equal(normalizeLine('what’s here'), "what's here");
  assert.equal(normalizeLine('東京？'), '東京?');
  assert.equal(normalizeLine('Ｔｏｋｙｏ'), 'Tokyo');
  assert.equal(normalizeLine('Washington D.C.'), 'Washington D.C.');
  assert.equal(normalizeLine('St. Louis.'), 'St. Louis');
  assert.equal(normalizeLine('please'), 'please');
});

test('the rows the parser and the Enter rule agree on come from one place', () => {
  // A command named exactly is the default; one merely begun only follows.
  const omnibar = createOmnibar({ layers: layers() });
  assert.equal(outcome('North up'), 'camera(northUp)');
  assert.equal(outcome('> North up'), 'camera(northUp)');
  const begun = omnibar.rows('> nort');
  assert.equal(begun.defaultIndex, -1);
  assert.equal(begun.rows[0].command, 'north');
  // A Photon place counts for the credit.
  const { rows } = omnibar.rows('Shibuya', {
    places: [
      {
        name: 'Shibuya',
        detail: 'Tokyo, Japan',
        latitude: 35.66,
        longitude: 139.7,
      },
    ],
  });
  assert.equal(rows[0].source, 'photon');
});

test('coordinates named as the place are flown to, never refused or looked up', () => {
  const omnibar = createOmnibar({ layers: layers() });
  for (const text of [
    'go to 30.27, -97.74',
    'go to 48.85 2.35',
    'go to 14R PU 2090 4906',
  ]) {
    const { rows, defaultIndex } = omnibar.rows(text);
    assert.equal(rows[defaultIndex]?.kind, 'place', text);
    assert.match(rows[defaultIndex].label, /°[NS] .*°[EW]/, text);
    assert.equal(omnibar.placeQuery(text), null, text);
  }
  const { rows, defaultIndex } = omnibar.rows(
    'show flights near 30.27, -97.74',
  );
  assert.equal(rows[defaultIndex].kind, 'plan');
  assert.equal(omnibar.placeQuery('show flights near 30.27, -97.74'), null);
  assert.equal(omnibar.placeQuery('go to ,'), null);
});

test('only a layer in or near a place is counted, never a name', () => {
  const omnibar = createOmnibar({
    layers: [...layers(), { id: 'ships', name: 'Ships', enabled: false }],
  });
  assert.ok(omnibar.countRequest('flights over Texas'));
  assert.ok(omnibar.countRequest('quakes above M5 in Japan'));
  for (const text of [
    'Ship Bottom',
    'Radio City Music Hall',
    'radio settings',
    'show me how to turn off flights',
  ])
    assert.equal(omnibar.countRequest(text), null, text);
});

test('a place named Left or Right is no panel to close', () => {
  const omnibar = createOmnibar({ layers: layers(['flights']) });
  const { rows, defaultIndex } = omnibar.rows(
    'hide flights near Left Bank, Paris',
  );
  assert.equal(rows[defaultIndex].kind, 'plan');
  assert.ok(rows[defaultIndex].steps.every((step) => step.kind !== 'panel'));
  for (const text of ['hide the left panel', 'close right side']) {
    const read = omnibar.rows(text);
    assert.ok(
      read.rows[read.defaultIndex].steps.some((step) => step.kind === 'panel'),
      text,
    );
  }
});

test('the place service gets the whole place, however it is asked', () => {
  const omnibar = createOmnibar({ layers: layers() });
  assert.equal(
    omnibar.placeQuery('flights near Trinidad and Tobago'),
    'trinidad and tobago',
  );
  assert.equal(
    omnibar.placeQuery('take me to New York City NY'),
    'New York City NY',
  );
  // A signed longitude or a semicolon stays inside the coordinates.
  for (const text of [
    'show flights near 30.27, +97.74',
    'go to 30.27; -97.74',
  ]) {
    const { rows, defaultIndex } = omnibar.rows(text);
    assert.ok(defaultIndex >= 0, text);
    assert.equal(omnibar.placeQuery(text), null, text);
    assert.notEqual(rows[defaultIndex].kind, 'none', text);
  }
});

test('several switches in one line are one plan', () => {
  const omnibar = createOmnibar({ layers: layers(['flights']) });
  for (const text of ['hide flights, show radio', 'hide flights; show radio']) {
    const { rows, defaultIndex } = omnibar.rows(text);
    assert.equal(rows[defaultIndex].kind, 'plan', text);
  }
});

const SFO = {
  ident: 'KSFO',
  iata: 'SFO',
  name: 'San Francisco International Airport',
  lat: 37.6198,
  lon: -122.3748,
  size: 'large',
  city: 'San Francisco',
  country: 'US',
};
const AUS = {
  ident: 'KAUS',
  iata: 'AUS',
  name: 'Austin Bergstrom International Airport',
  lat: 30.1975,
  lon: -97.662,
  size: 'large',
  city: 'Austin',
  country: 'US',
};
const ELY = {
  ident: 'KELY',
  iata: 'ELY',
  name: 'Ely Airport Yelland Field',
  lat: 39.2997,
  lon: -114.842,
  size: 'medium',
  city: 'Ely',
  country: 'US',
};

test('a large airport’s code in capitals leads with the airport; the place service follows with its own places', () => {
  const omnibar = createOmnibar({ layers: layers() });
  const sfo = omnibar.rows('SFO', {
    airport: SFO,
    places: [
      {
        name: 'SFO',
        detail: 'Tølløse, Region Zealand, Denmark',
        latitude: 55.61,
        longitude: 11.77,
      },
    ],
  });
  const [airport, found] = sfo.rows;
  assert.equal(sfo.defaultIndex, 0, 'Enter opens the airport');
  assert.equal(airport.kind, 'place');
  assert.equal(airport.icon, 'local_airport');
  assert.equal(airport.airport, 'SFO');
  assert.equal(
    airport.label,
    'San Francisco International Airport (SFO) · San Francisco, United States',
  );
  assert.deepEqual(airport.coords, {
    latitude: 37.6198,
    longitude: -122.3748,
  });
  // The place service's hit is where it says, and names no airport.
  assert.equal(found.label, 'Go to SFO');
  assert.equal(found.hint, 'Tølløse, Region Zealand, Denmark');
  assert.deepEqual(found.coords, { latitude: 55.61, longitude: 11.77 });
  assert.equal(found.airport, undefined);

  // Typed in lower case the place service leads; the airport follows it.
  const lower = omnibar.rows('sfo', { airport: SFO, places: [] });
  assert.notEqual(lower.rows[lower.defaultIndex]?.airport, 'SFO');
  assert.ok(lower.rows.some((row) => row.airport === 'SFO'));

  // A country's code names the country first, even for a large airport.
  const aus = omnibar.rows('AUS', {
    airport: AUS,
    places: [
      {
        name: 'Australia',
        detail: 'Oceania',
        latitude: -25.27,
        longitude: 133.77,
      },
    ],
  });
  assert.equal(aus.rows[aus.defaultIndex].label, 'Go to Australia');
  assert.equal(aus.rows[aus.defaultIndex + 1].airport, 'AUS');

  const typed = omnibar.rows('AUS', { airport: AUS });
  assert.equal(typed.rows[typed.defaultIndex].label, 'Go to AUS');
  assert.equal(typed.rows[typed.defaultIndex + 1].airport, 'AUS');
});

test('a smaller airport’s code that is also a place name: the place, then the airport', () => {
  const omnibar = createOmnibar({ layers: layers() });
  const ely = {
    name: 'Ely',
    detail: 'Cambridgeshire, England, United Kingdom',
    latitude: 52.4,
    longitude: 0.26,
  };
  const { rows, defaultIndex } = omnibar.rows('ELY', {
    airport: ELY,
    places: [ely],
  });
  assert.equal(rows[defaultIndex].label, 'Go to Ely');
  const airport = rows.find((row) => row.airport === 'ELY');
  assert.equal(
    airport?.label,
    'Ely Airport Yelland Field (ELY) · Ely, United States',
  );
  assert.ok(rows.indexOf(airport) > defaultIndex, 'listed after the place');
  // An airport for some other line is never offered.
  const other = omnibar.rows('Elyria', { airport: ELY, places: [] });
  assert.ok(other.rows.every((row) => !row.airport));
  // Without an airport the line is the place service's alone.
  const plain = omnibar.rows('ely', { places: [ely] });
  assert.equal(plain.rows[0].label, 'Go to Ely');
});

test('a place named with "and" stays whole, and a place keeps how it was typed', () => {
  const omnibar = createOmnibar({
    layers: [{ id: 'flights', name: 'Live Flights', enabled: false }],
  });
  const first = (text) => omnibar.rows(text, { places: [] }).rows[0];
  const plan = first('flights near Trinidad and Tobago');
  assert.equal(plan.kind, 'plan');
  assert.equal(plan.steps[0].place, 'trinidad and tobago');
  assert.equal(
    first('flights near Bosnia & Herzegovina').steps[0].place,
    'bosnia and herzegovina',
  );
  assert.equal(
    first('flights near Saint Vincent and the Grenadines').steps[0].place,
    'saint vincent and the grenadines',
  );
  // Two places joined by "and" are still two.
  assert.equal(
    first('flights near Austin and Dallas').steps[0].place,
    'austin',
  );
  // "İstanbul" is searched without a stray combining dot, and labelled as typed.
  const istanbul = first('show flights in İstanbul');
  assert.equal(istanbul.steps[0].place, 'istanbul');
  assert.match(istanbul.label, /^İstanbul /);
  assert.equal(first('iPhone store').label, 'Go to iPhone store');
});

test('"everything except" keeps the layers named and switches off the rest', () => {
  const omnibar = createOmnibar({
    layers: layers(['flights', 'radio', 'cctv']),
  });
  const first = (text) => omnibar.rows(text, { places: [] }).rows[0];
  for (const text of [
    'hide everything except flights',
    'turn off all but live flights',
    'clear everything other than flights',
  ]) {
    const plan = first(text);
    assert.equal(plan.kind, 'plan', text);
    assert.deepEqual(
      plan.steps.map(stepOutcome),
      ['layer(radio,off)', 'layer(cctv,off)'],
      text,
    );
  }
  assert.deepEqual(
    first('hide everything except flights and the cctv').steps.map(stepOutcome),
    ['layer(radio,off)'],
  );
  // Enter runs it: the line asked for it in so many words.
  assert.equal(
    outcome('hide everything except flights', { on: ['flights', 'radio'] }),
    'layer(radio,off)',
  );
  // A layer to keep that is not read switches nothing off.
  const unread = omnibar.rows('hide everything except flights and the fog', {
    places: [],
  });
  assert.deepEqual(
    unread.rows.map((row) => row.kind),
    ['ask'],
  );
  assert.equal(unread.defaultIndex, -1);
  const alone = createOmnibar({ layers: layers(['flights']) });
  assert.equal(
    alone.rows('hide everything except flights').rows[0].kind,
    'none',
  );
  // Naming no layer to keep is not this reading.
  assert.notEqual(first('hide everything except the coast').kind, 'plan');
});

test('"from the map" and a doubled verb do not change the request', () => {
  assert.equal(
    outcome('remove flights from the map', { on: ['flights'] }),
    'layer(flights,off)',
  );
  assert.equal(
    outcome('hide flights off the globe', { on: ['flights'] }),
    'layer(flights,off)',
  );
  assert.equal(normalizeLine('show show flights'), 'show flights');
  assert.equal(normalizeLine('turn off turn off flights'), 'turn off flights');
});

test('a grid reference after "near" is the place', () => {
  const omnibar = createOmnibar({ layers: layers() });
  const plan = omnibar.rows('flights near 14R PU 2090 4906', { places: [] })
    .rows[0];
  assert.equal(plan.kind, 'plan');
  assert.equal(plan.steps[0].kind, 'place');
  assert.match(plan.steps[0].place, /^14R PU 2090 4906$/i);
});

test('a keyword that begins a name offers no plan to the rest of it', () => {
  const omnibar = createOmnibar({ layers: layers() });
  for (const text of ['Radio City', 'Traffic Island', 'radio island']) {
    const { rows } = omnibar.rows(text, { places: [] });
    assert.equal(rows[0].kind, 'place', text);
    assert.ok(!rows.some((row) => row.kind === 'plan'), text);
    assert.ok(
      rows.some((row) => row.kind === 'layer'),
      text,
    );
  }
  // A keyword after the place, or before a place that is no name's
  // fragment, still offers its plan.
  for (const text of [
    'tokyo traffic',
    'earthquakes japan',
    'radio London',
    'traffic city hall',
    'traffic county cork',
    'earthquakes valley forge',
    'traffic road to hana',
  ]) {
    const { rows } = omnibar.rows(text, { places: [] });
    assert.ok(
      rows.some((row) => row.kind === 'plan'),
      text,
    );
  }
});

test('"except" keeps a layer and the one it shows through together', () => {
  const omnibar = createOmnibar({
    layers: [
      { id: 'flights', name: 'Live Flights', enabled: true },
      { id: 'satellites', name: 'Satellites', enabled: true },
      { id: 'rocket-launches', name: 'Space Missions', enabled: true },
    ],
  });
  for (const text of [
    'hide everything except space missions',
    'hide everything except satellites',
  ])
    assert.deepEqual(
      omnibar.rows(text, { places: [] }).rows[0].steps.map(stepOutcome),
      ['layer(flights,off)'],
      text,
    );
});

test('"except" leaves Satellites to switch off with Space Missions off', () => {
  const omnibar = createOmnibar({
    layers: [
      { id: 'flights', name: 'Live Flights', enabled: true },
      { id: 'satellites', name: 'Satellites', enabled: true },
      { id: 'rocket-launches', name: 'Space Missions', enabled: false },
    ],
  });
  assert.deepEqual(
    omnibar
      .rows('hide everything except space missions', { places: [] })
      .rows[0].steps.map(stepOutcome),
    ['layer(flights,off)', 'layer(satellites,off)'],
  );
  for (const text of [
    'hide everything except flights from the map',
    'clear everything except flights from the map',
    'please clear everything except flights from the map',
    'hide everything except flights from the map, please',
  ])
    assert.deepEqual(
      omnibar.rows(text, { places: [] }).rows[0].steps.map(stepOutcome),
      ['layer(satellites,off)'],
      text,
    );
  // "clear" takes the ending off only for the whole map: "clear flights
  // from the map" never offers to turn Flights on.
  for (const text of [
    'clear flights from the map',
    'clear all flights from the map',
    'clear all flights except ships from the map',
  ])
    assert.ok(
      !omnibar
        .rows(text, { places: [] })
        .rows.some((row) =>
          (row.steps || []).some(
            (step) => step.kind === 'layer' && step.enabled,
          ),
        ),
    );
  // After "show" the ending is part of what is asked.
  assert.equal(
    omnibar.rows('show me the view from the map', { places: [] }).defaultIndex,
    -1,
  );
  // The whole map cleared "from the map" is the same plan, not a place.
  for (const text of [
    'hide everything from the map',
    'remove all layers from the map',
    'clear the layers from the map',
  ]) {
    const { rows } = omnibar.rows(text, { places: [] });
    assert.equal(rows[0].kind, 'plan', text);
    assert.ok(!rows.some((row) => row.kind === 'place'), text);
  }
});

test('"turn off the screen" is no layer switch and no place', () => {
  for (const text of ['turn off the screen', 'switch off the map'])
    assert.equal(outcome(text, { on: ['flights'] }), 'nothing', text);
});

test('a place after a compound country is another place', () => {
  const omnibar = createOmnibar({ layers: layers() });
  const places = (text) =>
    omnibar
      .rows(text, { places: [] })
      .rows.filter((row) => row.kind === 'place')
      .map((row) => row.place.toLowerCase());
  assert.deepEqual(places('flights near trinidad and tobago and barbados'), [
    'trinidad and tobago',
    'barbados',
  ]);
  assert.deepEqual(places('flights near Paris and Trinidad and Tobago'), [
    'paris',
    'trinidad and tobago',
  ]);
});

test('a kind of place written before its name keeps the plan', () => {
  const omnibar = createOmnibar({ layers: layers() });
  for (const text of [
    'earthquakes lake tahoe',
    'earthquakes mount fuji',
    'traffic tower bridge',
  ]) {
    const { rows } = omnibar.rows(text, { places: [] });
    assert.ok(
      rows.some((row) => row.kind === 'plan'),
      text,
    );
  }
});

// Which typed codes an airport's row takes Enter for, with the bundled pack:
// a large airport's code in capitals, never a country's code or a smaller
// airport's, and never a word typed in lower case.
test('an airport row leads only for a large airport typed as its code', async () => {
  const { readFile } = await import('node:fs/promises');
  const { airportByCodeIn, indexAirports } =
    await import('../data/airports.js');
  const pack = JSON.parse(
    await readFile(
      new URL('../data/local_data/ourairports/airports.json', import.meta.url),
      'utf8',
    ),
  );
  const index = indexAirports(pack.rows);
  const omnibar = createOmnibar({ layers: layers() });
  const westernSydney = airportByCodeIn(index, 'YSWS');
  const byIcao = omnibar.rows('YSWS', { airport: westernSydney, places: [] });
  const explicit = byIcao.rows.find((row) => row.key === 'airport:AU-0539');
  assert.equal(explicit?.airport, 'WSI');
  assert.deepEqual(explicit.coords, {
    latitude: westernSydney.lat,
    longitude: westernSydney.lon,
  });
  assert.equal(byIcao.rows[byIcao.defaultIndex], explicit);
  const lower = omnibar.rows('ysws', {
    airport: airportByCodeIn(index, 'ysws'),
    places: [],
  });
  assert.equal(lower.rows[lower.defaultIndex].airport, undefined);
  assert.ok(lower.rows.some((row) => row.key === explicit.key));

  const lead = (line) => {
    const airport = airportByCodeIn(index, line);
    const { rows, defaultIndex } = omnibar.rows(line, { airport, places: [] });
    return Boolean(rows[defaultIndex]?.airport);
  };
  for (const [line, leads] of [
    ['SFO', true],
    ['JFK', true],
    ['LHR', true],
    ['SEA', true],
    ['USA', false],
    ['RUS', false],
    ['SYR', false],
    ['GPS', false],
    ['ITA', false],
    ['GER', false],
    ['sea', false],
    ['man', false],
    ['del', false],
  ])
    assert.equal(lead(line), leads, line);
});

test("what the host's entity lookup found is listed, one named exactly first", () => {
  const omnibar = createOmnibar({ layers: layers() });
  const jal = {
    kind: 'aircraft',
    id: '86d3f0',
    name: 'JAL58',
    detail: 'Japan Airlines',
    lat: 50,
    lon: -120,
    layerId: 'flights',
    mmsi: null,
  };
  const ship = {
    kind: 'vessel',
    id: 'uuid-1',
    name: 'EVER GIVEN',
    lat: 30,
    lon: 32,
    layerId: 'ais-live-vessels',
    mmsi: '353136000',
  };
  const camera = {
    kind: 'camera',
    id: 'tfl:1',
    name: 'London Rd / Staines Av',
    lat: 51.4,
    lon: -0.5,
    layerId: 'cctv',
    mmsi: null,
  };
  // Named exactly (case, spaces and punctuation aside): first, and Enter
  // picks it, over a place found by a like name.
  const places = [
    {
      name: 'Ever Given memorial',
      detail: 'Suez',
      latitude: 30,
      longitude: 32.5,
    },
  ];
  for (const [text, found, key] of [
    ['JAL58', [jal], 'found:flights:86d3f0'],
    ['ever given', [ship], 'found:ais-live-vessels:uuid-1'],
    ['london rd staines av', [camera], 'found:cctv:tfl:1'],
  ]) {
    const { rows, defaultIndex } = omnibar.rows(text, {
      found,
      places,
      entities: () => [],
    });
    assert.equal(rows[0].key, key, text);
    assert.equal(rows[0].kind, 'found', text);
    assert.equal(defaultIndex, 0, text);
    assert.deepEqual(rows[0].match, found[0], text);
  }
  assert.equal(
    omnibar.rows('JAL58', { found: [jal] }).rows[0].hint,
    'Japan Airlines',
  );
  // Not named exactly: after the loaded items, before the places.
  const loaded = () => [
    {
      key: 'l1',
      icon: 'flight',
      identity: { layerId: 'flights', id: 'abc123' },
      title: 'JAL581',
      layerName: 'Flights',
    },
  ];
  // A flight number: the aircraft the host found for it leads a loaded one
  // that only starts with it, and Enter runs it.
  const flightNumber = omnibar.rows('JL58', { found: [jal], entities: loaded });
  assert.equal(flightNumber.rows[0].key, 'found:flights:86d3f0');
  assert.equal(flightNumber.defaultIndex, 0);
  assert.ok(
    flightNumber.rows.some((row) => row.kind === 'entity' && row.loose),
  );
  // Not named exactly, and not a code: ahead of the places, and nothing
  // loaded is marked loose.
  const name = omnibar.rows('Hamburg', {
    found: [{ ...ship, id: 'uuid-3', name: 'HAMBURG EXPRESS', mmsi: null }],
    entities: () => [
      {
        key: 'l2',
        icon: 'directions_boat',
        identity: { layerId: 'ais-live-vessels', id: 'v2' },
        title: 'HAMBURG BAY',
        layerName: 'Vessels',
      },
    ],
  });
  const kinds = name.rows.map((row) => row.kind);
  assert.ok(kinds.includes('place'));
  assert.ok(kinds.indexOf('found') < kinds.indexOf('place'));
  assert.ok(!name.rows.some((row) => row.loose));
  const city = omnibar.rows('Hamburg', {
    found: [{ ...ship, id: 'uuid-2', name: 'HAMBURG EXPRESS', mmsi: null }],
    places: [
      { name: 'Hamburg', detail: 'Germany', latitude: 53.55, longitude: 10 },
    ],
  });
  assert.equal(city.rows[0].kind, 'found');
  assert.equal(city.rows[1].kind, 'place');
  // An MMSI is a bare number; the host's answer for it is listed.
  const mmsi = omnibar.rows('353136000', { found: [ship], entities: () => [] });
  assert.equal(mmsi.rows[0].key, 'found:ais-live-vessels:uuid-1');
  assert.equal(mmsi.defaultIndex, 0);
  // Already loaded in its layer (by id or MMSI): listed once, as loaded.
  const twice = omnibar.rows('Ever Given', {
    found: [ship],
    entities: () => [
      {
        key: 'v',
        icon: 'directions_boat',
        identity: {
          layerId: 'ais-live-vessels',
          id: 'other',
          record: { mmsi: '353136000' },
        },
        title: 'EVER GIVEN',
        layerName: 'Vessels',
      },
    ],
  });
  assert.ok(!twice.rows.some((row) => row.kind === 'found'));
  assert.equal(twice.rows[0].kind, 'entity');
  // A command, a switch, a question or coordinates is never looked up.
  for (const text of [
    'zoom in',
    'show flights',
    'where is JAL58?',
    '30.2672, -97.7431',
    'go to Hamburg',
  ]) {
    assert.equal(omnibar.lookupQuery(text), null, text);
    assert.ok(
      !omnibar
        .rows(text, { found: [jal] })
        .rows.some((row) => row.kind === 'found'),
      text,
    );
  }
  for (const text of [
    'JAL58',
    'JL58',
    'Ever Given',
    '353136000',
    'ISS',
    '25544',
  ])
    assert.equal(omnibar.lookupQuery(text), text, text);
});

test("a looked-up thing comes before an airport's row, and the airport before the places", () => {
  const omnibar = createOmnibar({ layers: layers() });
  const airport = {
    ident: 'KSFO',
    iata: 'SFO',
    icao: 'KSFO',
    name: 'San Francisco International Airport',
    lat: 37.619,
    lon: -122.375,
    city: 'San Francisco',
    country: 'US',
    size: 'large',
  };
  const places = [
    {
      name: 'San Francisco',
      detail: 'California',
      latitude: 37.77,
      longitude: -122.42,
    },
  ];
  const plane = {
    kind: 'aircraft',
    id: 'a0b1c2',
    name: 'SFO1',
    lat: 37.6,
    lon: -122.4,
    layerId: 'flights',
    mmsi: null,
  };
  for (const found of [[{ ...plane, name: 'SFO' }], [plane]]) {
    const { rows, defaultIndex } = omnibar.rows('SFO', {
      airport,
      places,
      found,
      entities: () => [],
    });
    const name = found[0].name;
    const foundAt = rows.findIndex((row) => row.kind === 'found');
    const airportAt = rows.findIndex((row) => row.key === 'airport:KSFO');
    const placeAt = rows.findIndex(
      (row) => row.kind === 'place' && !row.airport,
    );
    assert.equal(foundAt, 0, name);
    assert.equal(defaultIndex, 0, name);
    assert.ok(airportAt > foundAt, name);
    assert.ok(placeAt === -1 || placeAt > airportAt, name);
  }
});

test('a suggested place row keeps its kind and extent for framing', () => {
  const omnibar = createOmnibar({ layers: layers() });
  const extent = [-2.3199185, 53.5445923, -2.1468288, 53.3401044];
  const { rows } = omnibar.rows('Manchester', {
    places: [
      {
        name: 'Manchester',
        detail: 'England, United Kingdom',
        latitude: 53.4794892,
        longitude: -2.2451148,
        type: 'city',
        types: ['locality'],
        extent,
      },
    ],
  });
  const row = rows.find((item) => item.kind === 'place');
  assert.deepEqual(row.coords, { latitude: 53.4794892, longitude: -2.2451148 });
  assert.deepEqual(row.types, ['locality']);
  assert.deepEqual(row.extent, extent);
});

test('count questions use the local layer index and keep the entire place name', () => {
  const reader = createOmnibar({
    layers: [
      ...layers(),
      { id: 'ais-live-vessels', name: 'Live Vessels' },
      { id: 'satellites', name: 'Satellites' },
      { id: 'news', name: 'News' },
    ],
  });
  for (const [line, id, place, enable] of [
    ['how many flights near Austin?', 'flights', 'Austin', false],
    ['how many flights are near Austin?', 'flights', 'Austin', false],
    ['How many flights above Show Low?', 'flights', 'Show Low', false],
    [
      'number of vessels around Singapore',
      'ais-live-vessels',
      'Singapore',
      false,
    ],
    ['count satellites over Japan', 'satellites', 'Japan', true],
    [
      'how many flights near How Hill, Norfolk',
      'flights',
      'How Hill, Norfolk',
      false,
    ],
  ]) {
    const request = reader.countNearRequest(line);
    assert.deepEqual(
      [request.layer.id, request.place, request.enable],
      [id, place, enable],
    );
    assert.equal(reader.placeQuery(line), place);
    assert.equal(reader.lookupQuery(line), null);
    const { rows, defaultIndex } = reader.rows(line);
    assert.deepEqual(
      rows.map(({ kind }) => kind),
      ['count-near-resolve', 'ask'],
    );
    assert.equal(defaultIndex, 0);
    const offer = reader.rows(line, {
      nearCount: { state: 'off', place: { name: place } },
    });
    // An offer that cannot run gives way to a real question's Ask GEV.
    const asksFirst = !enable && isRealQuestion(line);
    assert.deepEqual(
      offer.rows.map(({ kind }) => kind),
      asksFirst ? ['ask', 'count-near-enable'] : ['count-near-enable', 'ask'],
      line,
    );
    assert.equal(offer.defaultIndex, enable || asksFirst ? 0 : -1, line);
  }
  for (const line of [
    'How Hill',
    'How To Train Your Dragon',
    'Count Basie Square',
    'how far is Austin',
    'how many airports near Austin',
    'flights above Austin',
    'how many flights around UAL2110',
    // Layers whose count is always Unavailable stay questions.
    'how many cameras near Austin?',
    'count radio near Austin',
    'count news near Austin',
  ])
    assert.equal(reader.countNearRequest(line), null, line);
  assert.equal(
    reader.countNearRequest('how many vessels at anchor near Singapore'),
    null,
  );
  assert.ok(
    reader
      .rows('how many cameras near Austin?')
      .rows.some(({ kind }) => kind === 'ask'),
  );
  // Coordinates are counted around the point, never looked up as a name.
  const point = 'how many flights near 30.27, -97.74?';
  assert.deepEqual(reader.countNearRequest(point).point, {
    lat: 30.27,
    lon: -97.74,
  });
  assert.equal(reader.placeQuery(point), null);

  for (const line of [
    'how many flights near ' + 'Austin '.repeat(10),
    'how many flights near ' + 'A'.repeat(201),
  ]) {
    assert.equal(reader.placeQuery(line), null);
    const { rows, defaultIndex } = reader.rows(line);
    assert.equal(rows[0].kind, 'ask');
    assert.equal(rows[1].kind, 'count-near-status');
    assert.equal(rows[1].label, 'Place not found');
    assert.equal(defaultIndex, 0);
  }
});

// Count-near questions must not take time, deictic, unit or magnitude tails as
// a place, and a count-near answer keeps a way to Ask GEV.
const COUNT_LAYERS = [
  { id: 'flights', name: 'Live Flights', enabled: true },
  { id: 'earthquakes', name: 'Earthquakes', enabled: true },
  { id: 'satellites', name: 'Satellites', enabled: true },
  { id: 'ais-live-vessels', name: 'Live Vessels', enabled: true },
  { id: 'local-firms', name: 'Active Fires', enabled: true },
];

test('count questions without a real place keep the Ask GEV row', () => {
  const reader = createOmnibar({ layers: COUNT_LAYERS });
  for (const line of [
    'how many flights near me?',
    'how many flights around here?',
    'how many flights in view?',
    'how many flights in the last hour?',
    'how many flights are in the air right now?',
    'how many satellites in orbit?',
    'how many flights over 30000 feet?',
    'how many quakes above M5 in Japan?',
  ]) {
    const place = reader.countNearRequest(line)?.place ?? null;
    assert.equal(
      reader.placeQuery(line),
      null,
      `${line}: "${place}" is sent to the place service`,
    );
    assert.ok(
      reader.rows(line).rows.some(({ kind }) => kind === 'ask'),
      `${line}: no Ask GEV row`,
    );
  }
  // A real place still counts, and the place is the last clause.
  assert.equal(
    reader.countNearRequest('how many flights near Austin?').place,
    'Austin',
  );
  assert.equal(
    reader.countNearRequest('how many flights in the air near Austin').place,
    'Austin',
  );
});

test('an Unavailable count answer still offers Ask GEV', () => {
  const reader = createOmnibar({ layers: COUNT_LAYERS });
  const line = 'how many flights near Austin?';
  const { rows } = reader.rows(line, {
    nearCount: { state: 'unavailable', place: { name: 'Austin' } },
  });
  assert.ok(
    rows.some(({ kind }) => kind === 'ask'),
    'no Ask GEV row beside Unavailable',
  );
});

test('a time, height or floor qualifier never becomes part of a count place', () => {
  const reader = createOmnibar({ layers: COUNT_LAYERS });
  // A trailing time phrase is stripped or the line declines.
  for (const [line, place] of [
    ['how many flights near Austin right now?', 'Austin'],
    ['how many flights near Austin today?', 'Austin'],
    ['how many earthquakes in Japan this week?', 'Japan'],
    ['how many flights over Texas at the moment?', 'Texas'],
  ]) {
    const asked = reader.placeQuery(line);
    assert.ok(
      asked === null || asked === place,
      `${line}: "${asked}" is looked up as the place`,
    );
  }
  // A tail that is no place, or that carries a measure/floor, stays a question.
  for (const line of [
    'how many flights above 10000 feet near Austin?',
    'how many flights near Austin in the last hour?',
    'how many fires near Fresno above 20 MW?',
    'how many flights at night',
    'how many flights in 5 minutes',
    'how many flights in general',
    'how many satellites in low earth orbit',
    'how many vessels at sea',
  ]) {
    assert.equal(
      reader.placeQuery(line),
      null,
      `${line}: "${reader.placeQuery(line)}" is looked up as a place`,
    );
    const { rows, defaultIndex } = reader.rows(line);
    assert.equal(
      rows[defaultIndex]?.kind,
      'ask',
      `${line}: Enter does not run Ask GEV`,
    );
  }
  // Not a question: read as a place line, but never as a count.
  const year = 'number of flights in 2024';
  assert.equal(reader.countNearRequest(year), null);
  assert.ok(
    !reader.rows(year).rows.some(({ kind }) => kind.startsWith('count-near')),
  );
  // Controls that keep counting.
  assert.equal(
    reader.countNearRequest('how many flights near Austin?').place,
    'Austin',
  );
  assert.equal(
    reader.countNearRequest('how many flights in the air near Austin').place,
    'Austin',
  );
});

test('a vessel status qualifier is not dropped from a count', () => {
  const reader = createOmnibar({ layers: COUNT_LAYERS });
  for (const line of [
    'how many vessels at anchor near Rotterdam?',
    'how many vessels in port at Rotterdam?',
    'how many ships are at sea near Singapore?',
  ]) {
    assert.equal(
      reader.countNearRequest(line),
      null,
      `${line}: counted as every vessel near the place`,
    );
  }
  assert.equal(
    reader.countNearRequest('how many flights in the air near Austin').place,
    'Austin',
  );
});

test('a count tail that goes on into another clause is no place', () => {
  const reader = createOmnibar({ layers: COUNT_LAYERS });
  for (const line of [
    'how many flights near Austin and is my flight UA123 delayed',
    'how many vessels near Rotterdam since my colleague Anna left',
  ]) {
    assert.equal(reader.placeQuery(line), null, line);
    assert.equal(reader.countNearRequest(line), null, line);
  }
  assert.equal(
    reader.countNearRequest('how many flights near Trinidad and Tobago').place,
    'Trinidad and Tobago',
  );
  assert.equal(
    reader.countNearRequest('how many flights near Rio Grande do Sul').place,
    'Rio Grande do Sul',
  );
});

test('a time, route or condition after a count place never reaches the place service', () => {
  const reader = createOmnibar({ layers: COUNT_LAYERS });
  for (const line of [
    'how many flights near Austin in the morning?',
    'how many flights near Austin on Monday?',
    'how many flights near Austin at 5pm?',
    'how many flights near Austin in December?',
    'how many flights near Austin in the last few hours?',
    'how many flights near Austin over the weekend?',
    'how many flights near Austin lately?',
    'how many flights near Austin during rush hour?',
    'how many flights near Austin at low altitude?',
    'how many flights near Austin on the ground?',
    'how many flights near Austin to Dallas?',
    'how many flights near Austin from United?',
    'how many vessels near Rotterdam with cargo?',
    'how many quakes in Japan larger than 5?',
    'how many flights near the selected flight?',
    'how many flights near the airport?',
    'how many flights near home?',
    'how many flights near downtown?',
  ]) {
    assert.equal(reader.countNearRequest(line), null, line);
    assert.equal(reader.placeQuery(line), null, line);
    assert.ok(
      reader.rows(line).rows.some((row) => row.kind === 'ask'),
      `${line}: no Ask GEV row`,
    );
  }
  for (const [line, place] of [
    ['how many flights near Cape May', 'Cape May'],
    ['how many flights near the City of London', 'the City of London'],
    ['how many flights near the Hague', 'the Hague'],
    ['how many flights near downtown Austin', 'downtown Austin'],
    ['how many flights near Burton in Kendal', 'Burton in Kendal'],
    ['how many flights near Isle of Wight', 'Isle of Wight'],
    ['how many flights near the airport in Austin', 'the airport in Austin'],
  ]) {
    assert.equal(reader.countNearRequest(line)?.place, place, line);
  }
});

test('Context queries share the resolved place and preserve each layer result', () => {
  const reader = createOmnibar({
    layers: [
      ...layers(),
      { id: 'ais-live-vessels', name: 'Live Vessels' },
      { id: 'cctv', name: 'CCTV' },
      { id: 'local-firms', name: 'Active Fires' },
    ],
  });
  const query = 'How many flights and vessels near San Francisco?';
  const {
    layers: [flight, vessel],
    place,
  } = reader.countNearRequest(query);
  assert.equal(place, 'San Francisco');
  assert.deepEqual([flight.id, vessel.id], ['flights', 'ais-live-vessels']);
  const { rows } = reader.rows(query, {
    nearCount: {
      place: { name: place },
      results: [
        { layer: flight, result: { state: 'count', value: 3, radius: 25 } },
        { layer: vessel, result: { state: 'not-loaded' } },
      ],
    },
  });
  assert.equal(
    rows.find(({ key }) => key === 'count-near:flights').label,
    'Live Flights: 3 items within 25 km of San Francisco',
  );
  assert.equal(
    rows.find(({ key }) => key === 'count-near:ais-live-vessels').hint,
    vessel.shown,
  );
  assert.equal(
    rows.find(({ key }) => key === 'count-near:ais-live-vessels').needsCoverage,
    true,
  );
  assert.equal(
    reader.countNearRequest('Open the public camera list near downtown Austin.')
      .cameraList,
    true,
  );
  assert.equal(
    reader.countNearRequest(
      'Show only high-confidence fire detections above 20 MW near Fresno.',
    ).minFrp,
    20,
  );
});

test('a count row that gives way lets the other counted layer run on Enter', () => {
  const reader = createOmnibar({ layers: COUNT_LAYERS });
  const line = 'how many vessels and flights near Rotterdam?';
  const {
    layers: [vessel, flight],
  } = reader.countNearRequest(line);
  const order = (vesselResult, flightResult) =>
    reader.rows(line, {
      nearCount: {
        place: { name: 'Rotterdam' },
        results: [
          { layer: vessel, result: vesselResult },
          { layer: flight, result: flightResult },
        ],
      },
    });
  const count = { state: 'count', value: 3, radius: 25 };
  for (const given of [{ state: 'unavailable' }, { state: 'off' }]) {
    const { rows, defaultIndex } = order(given, count);
    assert.equal(defaultIndex, 0, given.state);
    assert.equal(rows[0].key, 'count-near:flights', given.state);
  }
  const neither = order({ state: 'unavailable' }, { state: 'off' });
  assert.equal(neither.rows[neither.defaultIndex].kind, 'ask');
});

test('News queries resolve Hormuz and use the selected report’s own publication time and grouping', () => {
  const news = (enabled) =>
    createOmnibar({ layers: [{ id: 'news', name: 'News', enabled }] });
  const reader = news(true);
  const hormuz = 'What are the latest developments on the striat of Hormuz?';
  const on = reader.rows(hormuz);
  assert.deepEqual(
    on.rows.map(({ kind }) => kind),
    ['news-hormuz', 'ask'],
  );
  assert.equal(on.rows[0].hotspot, 'iran-hormuz');
  assert.equal(on.defaultIndex, 0);
  // With News off Enter asks GEV, and the row follows it.
  const off = news(false).rows(hormuz);
  assert.deepEqual(
    off.rows.map(({ kind }) => kind),
    ['ask', 'news-hormuz'],
  );
  assert.equal(off.defaultIndex, 0);
  const unread = reader.rows(hormuz, { hasHotspot: () => null });
  assert.equal(unread.rows[0].kind, 'news-hormuz');
  assert.equal(unread.rows[0].inert, true);
  assert.equal(unread.defaultIndex, -1);
  const newsReport = () => ({
    title: 'First report',
    publisher: 'First publisher',
    published: 'Published Sep 22, 2026, 10:15 AM UTC',
    sources: '6 sources',
    grouped: [{ title: 'Grouped report', publisher: 'Second publisher' }],
  });
  const publication = reader.rows('When was the selected story published?', {
    newsReport,
  }).rows;
  assert.match(publication[0].label, /UTC$/);
  assert.equal(publication[0].hint, 'First report');
  const grouping = reader.rows('Which reports share this event grouping?', {
    newsReport,
  }).rows;
  assert.deepEqual(grouping.map(({ label }) => label).slice(0, 2), [
    'First report',
    'Grouped report',
  ]);
  assert.equal(grouping[0].hint, 'First publisher · 6 sources');
  assert.equal(grouping.at(-1).kind, 'ask');
  assert.equal(
    reader.rows('When was the selected story published?').rows[0].label,
    'Select a report first',
  );
});
