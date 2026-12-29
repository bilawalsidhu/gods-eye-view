// Mapped places in relation to live layers, both ways round: "hospitals near
// active fires", "fires within 5 km of a power plant". What the answer says of
// both sides, and that a layer nobody could read never reads as "none near".
//
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createGevActionRunner } from './gevActions.js';
import { matchLiveKind, readLiveSide } from './liveSide.js';
import { boxDeg2, osmQuery } from './osmActions.js';
import { presentResult } from './resultDisplay.js';
import { createReferentRegistry } from './referents.js';
import { createAnalystEngine } from '../data/analystEngine.js';
import { createAreaStore } from '../data/areaStore.js';
import { layerSnapshot } from '../data/layerSnapshot.js';
import { setLocale } from '../i18n/index.js';
import { worldClock } from '../time/worldClock.js';
import {
  fakeVoiceManager,
  fakeVoiceViewer,
  installVoiceWindow,
} from '../testSupport/voiceRunnerFakes.mjs';
import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';

installVoiceWindow();

const NOW = Date.parse('2026-08-12T14:30:00Z');
const HOUR = 3_600_000;
const LISBON = JSON.parse(
  readFileSync(
    new URL('../data/fixtures/osm-places-lisbon.json', import.meta.url),
    'utf8',
  ),
).map(({ type, id, lat, lon, center, tags }) => ({
  id: `${type}/${id}`,
  ...(center || { lat, lon }),
  tags,
}));
const LISBON_BOX = [-9.25, 38.69, -9.09, 38.81];
const TAG = {
  hospital: ['amenity', 'hospital'],
  airport: ['aeroway', 'aerodrome'],
  power_plant: ['power', 'plant'],
};

const mapped = (id, lat, lon, preset, name) => ({
  id: `node/${id}`,
  lat,
  lon,
  tags: { name, [TAG[preset][0]]: TAG[preset][1] },
});
const fire = (id, lat, lon, frp = 20, extra = {}) => ({
  id: `fire-${id}`,
  key: `key-${id}`,
  lat,
  lon,
  frp,
  confidence: 0.9,
  satellite: 'NOAA-20',
  sensor: 'VIIRS',
  acqTime: NOW - 2 * HOUR,
  ...extra,
});
const quake = (id, lat, lon, magnitude, place) => ({
  id,
  lat,
  lon,
  magnitude,
  depthKm: 10,
  place,
  timeMs: NOW - HOUR,
});

/** The layers' side: providers as the action runner builds them. */
function world(layers, { replay = null } = {}) {
  const of = (id) => layers[id] || { enabled: false };
  return {
    providers: {
      now: () => replay ?? NOW,
      getRecords: (id) => (of(id).enabled === false ? [] : of(id).rows || []),
      getRecordsAt: (id) => of(id).recordsAt ?? null,
      getRecordCoverage: (id, rows) => ({
        total: of(id).total ?? rows.length,
      }),
      getHiddenCount: (id) => of(id).hidden ?? 0,
      getTimeOutsideCoverage: (id) => of(id).outside ?? null,
      getLayerSnapshot: (id) =>
        layerSnapshot({
          id,
          enabled: of(id).enabled !== false,
          source: id === 'earthquakes' ? 'USGS' : 'NASA FIRMS',
          stats: {
            count: of(id).rows?.length ?? 0,
            lastUpdate: NOW,
            ...of(id).stats,
          },
        }),
    },
    clock: { isLive: () => replay === null, wallNow: () => NOW },
  };
}

function ask(
  args,
  { places = LISBON, box = LISBON_BOX, area = null, layers = {}, ...rest } = {},
) {
  const searches = [];
  const shown = [];
  const remembered = [];
  return osmQuery(
    {
      dataManager: {
        layers: new Map([
          [
            'osm-places',
            { module: { setResults: (records) => shown.push(records) } },
          ],
        ]),
        isEnabled: () => true,
      },
      getArea: () => area,
      viewBox: () => box,
      enableLayer: async () => ({ ok: true }),
      search: async ({ preset, bbox, mode }) => {
        assert.equal(mode, 'features');
        assert.ok(boxDeg2(bbox) <= 4, 'the server takes no larger box');
        searches.push({ preset, bbox });
        const [w, s, e, n] = bbox;
        return {
          ok: true,
          truncated: rest.cut === preset,
          features: places.filter(
            ({ lat, lon, tags }) =>
              tags[TAG[preset][0]] === TAG[preset][1] &&
              lat >= s &&
              lat <= n &&
              (w <= e ? lon >= w && lon <= e : lon >= w || lon <= e),
          ),
        };
      },
      readLive: (id, request, options) =>
        readLiveSide(world(layers, rest), id, request, options),
      rememberResults: (rows, presentation, extra) =>
        remembered.push({ rows, presentation, ...extra }),
    },
    { ...(area ? { areaId: area.areaId } : {}), ...args },
  ).then((result) => ({ result, searches, shown, remembered }));
}

/** Portugal in rough: the mainland and an island far out. */
const portugal = () =>
  createAreaStore().put({
    geometry: [
      [
        [
          [-9.5, 37],
          [-6.2, 37],
          [-6.2, 42.1],
          [-9.5, 42.1],
          [-9.5, 37],
        ],
      ],
      [
        [
          [-25.9, 37.7],
          [-25.1, 37.7],
          [-25.1, 37.9],
          [-25.9, 37.9],
          [-25.9, 37.7],
        ],
      ],
    ],
    name: 'Portugal',
    level: 'country',
    source: 'natural-earth',
    sourceId: 'pt',
  });

const COUNTRY = [
  mapped(1, 40.2, -8.4, 'hospital', 'Coimbra Hospital'),
  mapped(2, 40.3, -8.3, 'hospital', 'Hill Hospital'),
  mapped(3, 41.15, -8.6, 'hospital', 'Porto Hospital'),
  mapped(4, 40.25, -6.0, 'hospital', 'Hospital in Spain'),
  mapped(5, 40.2, -8.47, 'airport', 'Coimbra Airfield'),
  mapped(6, 38.77, -9.13, 'airport', 'Lisbon Airport'),
  mapped(7, 40.1, -8.9, 'power_plant', 'Coast Power Plant'),
];
const FIRES = [
  fire('a', 40.28, -8.3, 45),
  fire('b', 40.12, -8.88, 12),
  fire('c', 41.8, -6.6, 300),
  fire('d', 10, 10, 900),
];

test('hospitals near active fires in a country: both sides, distances, time and sources', async () => {
  const { result, searches, shown, remembered } = await ask(
    { what: 'hospitals', near: { what: 'active fires', km: 20 } },
    {
      area: portugal(),
      places: COUNTRY,
      layers: { 'local-firms': { rows: FIRES } },
    },
  );
  assert.equal(result.ok, true, result.error);
  assert.equal(
    result.say,
    '2 hospitals in Portugal (within 20 km of active fires), per OpenStreetMap and NASA FIRMS; ' +
      'closest: Hill Hospital, 2.2 km from 45 MW fire; ' +
      'active fires: last 24 h as of 2026-08-12T14:30Z',
  );
  assert.deepEqual(
    result.referents.map(({ label, nearKm, nearName }) => [
      label,
      nearKm,
      nearName,
    ]),
    [
      ['Hill Hospital', 2.23, '45 MW fire'],
      ['Coimbra Hospital', 12.31, '45 MW fire'],
    ],
  );
  assert.deepEqual(result.live, [
    {
      layerId: 'local-firms',
      label: 'active fires',
      source: 'NASA FIRMS',
      asOf: '2026-08-12T14:30:00.000Z',
      window: 'last 24 h',
    },
  ]);
  assert.ok(
    searches.length <= 3 &&
      searches.every(({ bbox }) => bbox[0] > -10 && bbox[2] < -6),
    'only the ground around the fires is searched',
  );
  assert.equal(shown.at(-1).length, 2);
  assert.match(
    remembered.at(-1).presentation.display.caveat,
    /active fires: last 24 h as of/,
    'a follow-up keeps the time of the data',
  );
  const card = presentResult('osm_query', result);
  assert.deepEqual(
    card.display.sources.map(({ label }) => label),
    ['OpenStreetMap', 'NASA FIRMS'],
  );
  assert.ok(
    card.display.notes.includes(
      'active fires: last 24 h as of 2026-08-12T14:30Z',
    ),
  );
});

test('the other way round: fires within 5 km of a power plant', async () => {
  const { result, shown, remembered, searches } = await ask(
    { what: 'fires', near: { what: 'power plant', km: 5 } },
    {
      area: portugal(),
      places: COUNTRY,
      layers: { 'local-firms': { rows: FIRES } },
    },
  );
  assert.equal(result.ok, true, result.error);
  assert.equal(
    result.say,
    '1 active fire in Portugal (within 5 km of power plants), per OpenStreetMap and NASA FIRMS; ' +
      'closest: 12 MW fire, 2.8 km from Coast Power Plant; ' +
      'active fires: last 24 h as of 2026-08-12T14:30Z',
  );
  const [first] = result.referents;
  assert.deepEqual(
    [first.layerId, first.id, first.key, first.time],
    ['local-firms', 'fire-b', 'key-b', '2026-08-12T12:30:00.000Z'],
  );
  assert.ok(searches.every(({ preset }) => preset === 'power_plant'));
  assert.equal(shown.length, 0, 'fires are not OSM Places');
  assert.equal(remembered.at(-1).layerId, 'local-firms');
  assert.equal(remembered.at(-1).rows[0].frp, 12);
});

test('conditions on the live side use the analyst fields, on either side', async () => {
  const layers = { 'local-firms': { rows: FIRES } };
  const liveFilters = [{ field: 'frp', op: 'gt', value: 100 }];
  const options = { area: portugal(), places: COUNTRY, layers };
  const strong = await ask(
    {
      what: 'hospitals',
      near: { what: 'fires', km: 20 },
      liveFilters,
    },
    options,
  );
  assert.equal(strong.result.count, 0);
  assert.match(
    strong.result.say,
    /^0 hospitals in Portugal \(within 20 km of active fires with frp > 100 MW\)/,
  );
  const fires = await ask(
    {
      what: 'fires',
      farFrom: { what: 'power plants', km: 5 },
      liveFilters,
      sortBy: 'frp',
    },
    options,
  );
  assert.match(
    fires.result.say,
    /^1 active fire in Portugal \(frp > 100 MW, more than 5 km from power plants\).*highest by frp: 300 MW fire, 300 MW/,
  );
  const refused = async (args) => (await ask(args, options)).result;
  const unknown = await refused({
    what: 'hospitals',
    near: { what: 'fires', km: 5 },
    liveFilters: [{ field: 'magnitude', op: 'gt', value: 4 }],
  });
  assert.equal(unknown.code, 'UNKNOWN_FIELD');
  assert.match(unknown.error, /magnitude.*frp/);
  assert.equal(
    (
      await refused({
        what: 'hospitals',
        near: { what: 'schools', km: 5 },
        liveFilters,
      })
    ).code,
    'BAD_CONDITION',
  );
  assert.equal(
    (
      await refused({
        what: 'fires',
        near: { what: 'hospitals', km: 5 },
        conditions: [{ field: 'open24h', op: 'eq', value: true }],
      })
    ).code,
    'BAD_CONDITION',
  );
  const alone = await refused({ what: 'fires' });
  assert.equal(alone.code, 'NO_RELATION');
  assert.match(alone.error, /analyst_query.*local-firms/);
});

test('a condition goes to the live side that has its field', async () => {
  const { result } = await ask(
    {
      what: 'hospitals',
      near: { what: 'earthquakes', km: 30 },
      farFrom: { what: 'fires', km: 5 },
      liveFilters: [
        { field: 'magnitude', op: 'gte', value: 4 },
        { field: 'frp', op: 'gt', value: 30 },
      ],
    },
    {
      box: [-9, 39.5, -8, 40.9],
      places: COUNTRY,
      layers: {
        'local-firms': { rows: FIRES },
        earthquakes: {
          rows: [
            quake('q1', 40.21, -8.41, 4.2, 'near Coimbra'),
            quake('q2', 40.3, -8.3, 3, 'weak one'),
          ],
        },
      },
    },
  );
  assert.equal(result.count, 1);
  assert.equal(result.referents[0].label, 'Coimbra Hospital');
  assert.equal(result.referents[0].nearName, 'M4.2 · near Coimbra');
  assert.match(
    result.say,
    /within 30 km of M2\.5\+ earthquakes with magnitude ≥ 4, more than 5 km from active fires with frp > 30 MW\), per OpenStreetMap, USGS and NASA FIRMS/,
  );
});

test('airports with no fire within 50 km', async () => {
  const layers = { 'local-firms': { rows: FIRES } };
  const args = { what: 'airports', farFrom: { what: 'fires', km: 50 } };
  const { result, searches } = await ask(args, {
    box: [-9.5, 37, -6.2, 42.1],
    places: COUNTRY,
    layers,
  });
  assert.equal(result.count, 1);
  assert.equal(result.checked, 2);
  assert.match(
    result.say,
    /^1 airport in view \(more than 50 km from active fires\).*farthest: Lisbon Airport, more than [\d.]+ km from any/,
  );
  assert.ok(searches.length > 1 && searches.length <= 6);
  // No fire anywhere is a finding when the layer was read.
  const none = await ask(args, {
    box: [-9.5, 38, -8, 40.5],
    places: COUNTRY,
    layers: { 'local-firms': { rows: [fire('d', 10, 10)] } },
  });
  assert.equal(none.result.count, 2);
  assert.equal(none.result.complete, true);
  const wide = await ask(args, {
    box: [-20, 30, 10, 60],
    places: COUNTRY,
    layers,
  });
  assert.equal(wide.result.code, 'AREA_TOO_LARGE');
  assert.equal(wide.searches.length, 0);
});

test('nothing live around: none, said with the distance and time, and no search', async () => {
  const { result, searches } = await ask(
    { what: 'hospitals', near: { what: 'earthquakes', km: 20 } },
    { layers: { earthquakes: { rows: [quake('q', -10, 100, 5, 'Java')] } } },
  );
  assert.equal(result.count, 0);
  assert.equal(result.complete, true);
  assert.equal(
    result.say,
    '0 hospitals in view (within 20 km of M2.5+ earthquakes), per USGS; ' +
      'no M2.5+ earthquakes in the view or within 20 km of it; ' +
      'M2.5+ earthquakes: last 24 h as of 2026-08-12T14:30Z',
  );
  assert.deepEqual(searches, []);
});

test('a layer that is off, loading, failed or never read is refused, never "none near"', async () => {
  const states = [
    [{ enabled: false }, 'LAYER_OFF', /layer is off.*set_layer_visibility/],
    [{ stats: { loading: true } }, 'NOT_READY', /loading.*cannot tell/],
    [
      { stats: { lastUpdate: null, error: 'HTTP 503' } },
      'FEED_UNAVAILABLE',
      /unavailable.*cannot tell/,
    ],
    [{ stats: { lastUpdate: null } }, 'NOT_READY', /has not loaded yet/],
    [
      { rows: FIRES, outside: { start: NOW - HOUR, end: null } },
      'OUTSIDE_COVERAGE',
      /has data from/,
    ],
  ];
  for (const [state, code, says] of states)
    for (const args of [
      { what: 'hospitals', near: { what: 'fires', km: 20 } },
      { what: 'hospitals', farFrom: { what: 'fires', km: 20 } },
      { what: 'fires', near: { what: 'hospitals', km: 20 } },
    ]) {
      const { result, searches, shown } = await ask(args, {
        layers: { 'local-firms': state },
      });
      assert.equal(result.ok, false, code);
      assert.equal(result.code, code);
      assert.match(result.error, says);
      assert.deepEqual([searches, shown], [[], []]);
    }
});

test('a live side that is not whole gives a floor, or no answer at all', async () => {
  const near = { what: 'hospitals', near: { what: 'fires', km: 5 } };
  const far = { what: 'hospitals', farFrom: { what: 'fires', km: 5 } };
  const by = [fire('x', 38.75, -9.16)];
  const cases = [
    [{ rows: by, total: 9 }, /counted the first 1 loaded records/],
    [{ rows: by, hidden: 7 }, /the layer's own filter hides 7 active fires/],
    [
      { rows: by, stats: { partial: true } },
      /only part of the active fires feed/,
    ],
    [
      { rows: by, stats: { stale: true, lastUpdate: NOW - 5 * HOUR } },
      /the active fires feed was last updated 5h ago, so newer ones are missing/,
    ],
    // A refresh failed; the fires from before it are still there.
    [
      { rows: by, stats: { error: 'offline', lastUpdate: NOW - HOUR } },
      /the active fires feed was last updated 1h ago, so newer ones are missing/,
    ],
  ];
  for (const [state, says] of cases) {
    const layers = { 'local-firms': state };
    const floor = (await ask(near, { layers })).result;
    assert.equal(floor.complete, false);
    assert.match(floor.say, /^At least \d+ hospitals/);
    assert.match(floor.say, says);
    assert.match(floor.display.caveat, says);
    const refused = (await ask(far, { layers })).result;
    assert.equal(refused.code, 'RELATION_INCOMPLETE');
    assert.match(refused.error, says);
    // Nothing near in what was read is not "none".
    const lone = (
      await ask(near, {
        layers: { 'local-firms': { ...state, rows: [fire('d', 10, 10)] } },
      })
    ).result;
    assert.equal(lone.count, null);
    assert.match(lone.say, /^Unknown number of hospitals/);
    assert.doesNotMatch(lone.say, /no active fires/);
  }
  // Fires left out may be near a plant elsewhere, where nobody searched.
  const elsewhere = await ask(
    { what: 'fires', near: { what: 'power plants', km: 5 } },
    {
      area: portugal(),
      places: COUNTRY,
      layers: { 'local-firms': { rows: [fire('c', 41.8, -6.6)], total: 9 } },
    },
  );
  assert.equal(elsewhere.result.count, null);
  assert.match(elsewhere.result.say, /^Unknown number of active fires/);
  // A fire whose confidence is not known is not a fire that fails it.
  const unread = await ask(
    {
      ...near,
      liveFilters: [{ field: 'confidence', op: 'gte', value: 0.8 }],
    },
    {
      layers: {
        'local-firms': {
          rows: [fire('x', 38.75, -9.16, 20, { confidence: null })],
        },
      },
    },
  );
  assert.equal(unread.result.count, null);
  assert.match(unread.result.say, /confidence is unknown for 1 record/);
});

test('a cut search over several boxes says how many places it reached', async () => {
  const { result } = await ask(
    { what: 'airports', farFrom: { what: 'fires', km: 50 } },
    {
      box: [-9.5, 37, -6.2, 42.1],
      places: COUNTRY,
      layers: { 'local-firms': { rows: FIRES } },
      cut: 'airport',
    },
  );
  assert.equal(result.complete, false);
  assert.match(result.say, /^At least 1 airport .*the first 2 airports were/);
});

test('in replay the answer gives the time of the data, or says it is of now', async () => {
  const then = NOW - 72 * HOUR;
  const args = { what: 'hospitals', near: { what: 'fires', km: 5 } };
  const rows = [
    fire('x', 38.75, -9.16, 20, { acqTime: then - 2 * HOUR }),
    fire('y', 38.75, -9.16, 20, { acqTime: then - 20 * HOUR }),
  ];
  const past = await ask(
    { ...args, liveFilters: [{ field: 'ageHours', op: 'lt', value: 3 }] },
    {
      replay: then,
      layers: { 'local-firms': { rows, recordsAt: then } },
    },
  );
  assert.match(past.result.say, /as of 2026-08-09T14:30Z$/);
  assert.equal(past.result.live[0].notAtMapTime, undefined);
  assert.ok(past.result.count > 0, 'ages count from the time of the data');
  const now = await ask(args, {
    replay: then,
    layers: { 'local-firms': { rows: [fire('x', 38.75, -9.16)] } },
  });
  assert.match(
    now.result.say,
    /as of 2026-08-12T14:30Z; active fires are as they are now, not at the map's time$/,
  );
  assert.equal(now.result.live[0].notAtMapTime, true);
});

test('a follow-up in replay counts ages from the same time as the answer', async () => {
  const replay = NOW - 72 * HOUR;
  const { remembered } = await ask(
    {
      what: 'fires',
      near: { what: 'hospitals', km: 5 },
      liveFilters: [{ field: 'ageHours', op: 'lt', value: 3 }],
    },
    {
      replay,
      layers: { 'local-firms': { rows: [fire('x', 38.75, -9.16)] } },
    },
  );
  const { layerId, rows, ...options } = remembered.at(-1);
  assert.equal(rows.length, 1);
  const engine = createAnalystEngine({ now: () => replay });
  engine.remember(layerId, rows, options);
  const older = await engine.query({
    followUp: true,
    filters: [{ field: 'ageHours', op: 'gt', value: 1 }],
  });
  assert.equal(older.count, 1, 'two hours old, as the answer had it');
});

test('a live kind goes by the name the tool lists it under and by common ones', () => {
  for (const name of [
    'active fires',
    'forest fires',
    'wild fires',
    'wildfires',
    'bushfires',
  ])
    assert.equal(matchLiveKind(name)?.id, 'local-firms', name);
  for (const name of ['M2.5+ earthquakes', 'recent earthquakes'])
    assert.equal(matchLiveKind(name)?.id, 'earthquakes', name);
  // Taken as plain fires, "large" would be lost without a word.
  for (const name of ['large fires', 'strong earthquakes'])
    assert.equal(matchLiveKind(name), null, name);
});

test('a condition both live kinds could take is about the listed one', async () => {
  const old = quake('q', 40.28, -8.3, 5, 'Hills');
  old.timeMs = NOW - 20 * HOUR;
  const { result } = await ask(
    {
      what: 'fires',
      near: { what: 'earthquakes', km: 20 },
      liveFilters: [{ field: 'ageHours', op: 'lt', value: 3 }],
    },
    {
      area: portugal(),
      layers: { 'local-firms': { rows: FIRES }, earthquakes: { rows: [old] } },
    },
  );
  assert.equal(result.count, 1, result.error);
  assert.match(
    result.say,
    /\(ageHours < 3, within 20 km of M2\.5\+ earthquakes\)/,
  );
});

test('more far fires than can be spread into one call', async () => {
  const rows = Array.from({ length: 200_000 }, (_, i) =>
    fire(i, 38.7 + (i % 300) / 10_000, -9.24 + Math.floor(i / 300) / 30_000),
  );
  // One with a known distance, so the others' bounds are compared with it.
  rows.push(fire('near', 38.77, -9.155));
  const { result } = await ask(
    { what: 'fires', farFrom: { what: 'airports', km: 1 } },
    { places: COUNTRY, layers: { 'local-firms': { rows } } },
  );
  assert.equal(result.ok, true, result.error);
  assert.equal(result.count, 200_001);
  assert.match(result.say, /farthest not certain: 200000 of them/);
});

test('two mapped kinds around live records share the searches', async () => {
  // Six fires, each more than a box away from the next.
  const spread = Array.from({ length: 6 }, (_, i) => 
    fire(i, 40 + (i % 2) * 5, i * 5),
  );
  const near = { what: 'hospitals', km: 5 };
  const options = {
    box: [-1, 39, 26, 46],
    places: spread.map(({ lat, lon }, i) =>
      mapped(i, lat, lon, 'hospital', `H${i}`),
    ),
    layers: { 'local-firms': { rows: spread } },
  };
  const one = await ask({ what: 'fires', near }, options);
  assert.equal(one.result.count, 6, one.result.error);
  assert.equal(one.searches.length, 6);
  const both = await ask(
    { what: 'fires', near, farFrom: { what: 'airports', km: 5 } },
    options,
  );
  assert.equal(both.result.code, 'AREA_TOO_LARGE');
  assert.ok(both.searches.length <= 6);
});

test('the notes about a live side are in the language of the page', async (t) => {
  t.after(() => setLocale('en'));
  const notesOf = async (state) => {
    const { result } = await ask(
      { what: 'hospitals', near: { what: 'fires', km: 5 } },
      { layers: { 'local-firms': state } },
    );
    return presentResult('osm_query', result).display.notes.join(' | ');
  };
  const rows = [fire('x', 38.75, -9.16)];
  const stale = { stale: true, lastUpdate: NOW - 5 * HOUR };
  setLocale('de');
  assert.match(await notesOf({}), /nicht im Bild oder im Umkreis von 5\skm/);
  assert.match(
    await notesOf({ rows, stats: { partial: true } }),
    /Feed nur teilweise geladen: active fires/,
  );
  assert.match(
    await notesOf({ rows, stats: stale }),
    /Feed zuletzt aktualisiert vor 5\sh, neuere fehlen/,
  );
});

test('through the action runner: the layers’ own records, and a follow-up on the fires', async () => {
  const layer = (rows, stats) => ({
    module: {
      getAnalystRecords: () => rows,
      getStats: () => ({ count: rows.length, lastUpdate: NOW, ...stats }),
    },
  });
  const on = new Set(['osm-places', 'local-firms']);
  const referents = createReferentRegistry();
  const run = createGevActionRunner({
    viewer: bindFakeCesiumCamera(
      fakeVoiceViewer({
        camera: {
          moveEnd: { addEventListener() {} },
          positionCartographic: { height: 300_000, latitude: 0, longitude: 0 },
        },
      }),
    ),
    styleManager: {},
    dataManager: fakeVoiceManager(
      [
        ['osm-places', { module: { setResults() {} } }],
        ['local-firms', layer(FIRES, { source: 'NASA FIRMS' })],
        ['earthquakes', layer([], {})],
      ],
      { isEnabled: (id) => on.has(id) },
    ),
    deixis: { referents },
    areaOptions: {
      findRegion: async () => null,
      findAdminCandidates: async () => [
        {
          kind: 'state',
          name: 'Centro',
          country: 'Portugal',
          source: 'natural-earth',
          polygons: [
            [
              [
                [-9, 39.5],
                [-8, 39.5],
                [-8, 40.9],
                [-9, 40.9],
                [-9, 39.5],
              ],
            ],
          ],
        },
      ],
    },
    osmSearch: async ({ preset }) => ({
      ok: true,
      truncated: false,
      features: COUNTRY.filter(
        ({ tags }) => tags[TAG[preset][0]] === TAG[preset][1],
      ),
    }),
  });
  assert.equal(worldClock.isLive(), true);
  const { areaId } = await run('resolve_area', {
    query: 'Centro',
    level: 'admin1',
  });
  const near = await run('osm_query', {
    what: 'hospitals',
    areaId,
    near: { what: 'active fires', km: 20 },
  });
  assert.equal(near.count, 2, near.error);
  const off = await run('osm_query', {
    what: 'hospitals',
    areaId,
    near: { what: 'earthquakes', km: 20 },
  });
  assert.equal(off.code, 'LAYER_OFF');
  const fires = await run('osm_query', {
    what: 'fires',
    areaId,
    near: { what: 'power plants', km: 200 / 2 },
  });
  assert.equal(fires.count, 2, fires.error);
  const strong = await run('analyst_query', {
    layers: ['local-firms'],
    followUp: true,
    filters: [{ field: 'frp', op: 'gt', value: 30 }],
  });
  assert.equal(strong.ok, true, strong.error);
  assert.equal(strong.count, 1);
  assert.equal(strong.scopeLabel, 'inside Centro');
});
