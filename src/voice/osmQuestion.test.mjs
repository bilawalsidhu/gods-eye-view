// Questions about places made of free parts: conditions, near and far from
// another kind, and an order. Answers over a real sample of Lisbon, and what
// each answer says about facts OpenStreetMap does not hold.
//
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { boxDeg2, osmQuery } from './osmActions.js';
import { presentResult } from './resultDisplay.js';
import { createAnalystEngine } from '../data/analystEngine.js';
import {
  compileOsmFeatureQuery,
  OSM_FEATURE_LIMITS,
  summarizeOsmFeatures,
} from '../../server/providers/overpass/osmFeatures.js';

const LISBON = JSON.parse(
  readFileSync(
    new URL('../data/fixtures/osm-places-lisbon.json', import.meta.url),
    'utf8',
  ),
);
const LISBON_BOX = [-9.25, 38.69, -9.09, 38.81];

const at = (element) => element.center || element;
const el = (id, lat, lon, tags) => ({ type: 'node', id, lat, lon, tags });

/** The server's own compile and summary over fixed elements, no network. */
function serve(elements, calls = []) {
  return async (request) => {
    calls.push(request);
    const compiled = compileOsmFeatureQuery(request);
    assert.equal(compiled.ok, true, compiled.error);
    const inside = ({ lat, lon }) =>
      compiled.boxes.some(
        ([s, w, n, e]) => lat >= s && lat <= n && lon >= w && lon <= e,
      );
    return {
      ok: true,
      ...summarizeOsmFeatures(
        {
          elements: elements
            .filter(
              (element) =>
                inside(at(element)) &&
                compiled.preset.tags.some(([k, v]) => element.tags[k] === v),
            )
            .slice(0, compiled.limit),
        },
        compiled,
      ),
    };
  };
}

function ask(
  args,
  { elements = LISBON, box = LISBON_BOX, options, ...deps } = {},
) {
  const calls = [];
  const shown = [];
  const remembered = [];
  const layer = {
    setResults: (records, meta) => shown.push({ records, meta }),
  };
  return osmQuery(
    {
      dataManager: {
        layers: new Map([['osm-places', { module: layer }]]),
        isEnabled: () => true,
      },
      getArea: () => null,
      viewBox: () => box,
      viewCenter: () => ({ lat: 38.7139, lon: -9.1394 }),
      enableLayer: async () => ({ ok: true }),
      search: serve(elements, calls),
      rememberResults: (rows, presentation, extra) =>
        remembered.push({ rows, presentation, ...extra }),
      ...deps,
    },
    args,
    options,
  ).then((result) => ({ result, calls, shown, remembered }));
}

test('hospitals within 1 km of a rail station, nearest first', async () => {
  const { result, calls, shown, remembered } = await ask({
    what: 'hospitals',
    near: { what: 'rail station', km: 1 },
    sortBy: 'near',
  });
  assert.equal(result.count, 24);
  assert.equal(result.checked, 40);
  assert.equal(result.complete, true);
  assert.equal(
    result.say,
    '24 hospitals in view (within 1 km of train stations), per OpenStreetMap; closest: Hospital dos Lusíadas, 190 m from Alto dos Moinhos',
  );
  assert.deepEqual(
    calls.map(({ preset, mode, limit }) => [preset, mode, limit]),
    [
      ['hospital', 'features', 1000],
      ['train_station', 'features', 1000],
    ],
  );
  const [w, s, e, n] = calls[1].bbox;
  assert.ok(w < -9.26 && s < 38.682 && e > -9.08 && n > 38.818, 'grown box');
  const { records } = shown.at(-1);
  assert.equal(records.length, 24, 'the map shows the matches');
  assert.ok(
    records.every(({ nearKm, nearName }) => nearKm <= 1 && nearName),
    'every row names its station and distance',
  );
  assert.deepEqual(
    records.map((r) => r.nearKm),
    records.map((r) => r.nearKm).sort((a, b) => a - b),
  );
  assert.deepEqual(remembered.at(-1).rows, records);
  assert.deepEqual(
    result.referents.map((r) => r.id),
    records.slice(0, 5).map((r) => r.id),
    'numbered in the sorted order',
  );
  assert.equal(result.referents[0].nearName, 'Alto dos Moinhos');
  assert.equal(result.referents[0].nearKm, 0.19);
});

test('a relation and a property together, with how often the property is known', async () => {
  const { result } = await ask({
    what: 'hospitals',
    near: { what: 'train stations', km: 1 },
    conditions: [{ field: 'emergency', op: 'eq', value: true }],
  });
  assert.equal(result.count, 2);
  assert.deepEqual(result.facts, [
    { label: 'emergency department', known: 11, of: 40 },
  ]);
  assert.match(
    result.say,
    /^2 hospitals in view \(with an emergency department, within 1 km of train stations\).*known for 11 of 40$/,
  );
});

test('schools far from every fire station, farthest first', async () => {
  const { result } = await ask({
    what: 'schools',
    farFrom: { what: 'fire stations', km: 2 },
    sortBy: 'farFrom',
  });
  assert.equal(result.count, 3);
  assert.equal(result.referents[0].farFromKm, 3.5);
  assert.match(result.say, /farthest: Escola .*3\.5 km from Bombeiros/);
});

test('round-the-clock pharmacies and state schools', async () => {
  const pharmacies = await ask({
    what: 'pharmacies',
    conditions: [{ field: 'open24h', op: 'eq', value: true }],
  });
  assert.equal(
    pharmacies.result.say,
    '7 pharmacies in view (open 24 hours), per OpenStreetMap; opening hours known for 20 of 35',
  );
  assert.equal(pharmacies.calls.length, 1);
  const card = presentResult('osm_query', pharmacies.result).display;
  assert.ok(card.lines.includes('Matching: open 24 hours'));
  assert.ok(card.lines.includes('opening hours: known for 20 of 35'));
  const schools = await ask({
    what: 'schools',
    conditions: [{ field: 'sector', op: 'eq', value: 'public' }],
  });
  assert.ok(schools.result.count > 10);
  assert.match(schools.result.say, /operator type known for \d+ of \d+$/);
});

test('names, operators and access are free to combine', async () => {
  const { result } = await ask({
    what: 'train stations',
    conditions: [
      { field: 'wheelchair', op: 'eq', value: 'yes' },
      { field: 'operator', op: 'contains', value: 'metropolitano' },
    ],
  });
  assert.equal(result.count, 9);
  const saints = await ask({
    what: 'hospitals',
    conditions: [
      { field: 'name', op: 'contains', value: ['Santa', 'Santo', 'São '] },
    ],
  });
  assert.equal(saints.result.count, 8);
});

test('near one kind and far from another run one search after the other', async () => {
  let running = 0;
  const serveOne = serve(LISBON);
  const { result } = await ask(
    {
      what: 'pharmacies',
      near: { what: 'hospitals', km: 0.3 },
      farFrom: { what: 'fire stations', km: 1 },
    },
    {
      search: async (request) => {
        running += 1;
        assert.equal(running, 1, 'one running search per client');
        await new Promise((resolve) => setImmediate(resolve));
        running -= 1;
        return serveOne(request);
      },
    },
  );
  assert.equal(result.count, 1);
  assert.equal(result.referents[0].nearKm <= 0.3, true);
});

test('the oldest is a place whose date is known; the unknown go last', async () => {
  const oldest = await ask({
    what: 'train stations',
    sortBy: 'startYear',
    sortDir: 'asc',
    limit: 1,
  });
  assert.match(
    oldest.result.say,
    /^33 train stations in view, per OpenStreetMap; earliest by start year: Lisboa - Santa Apolónia, 1865-05-01; start year known for 8 of 33$/,
  );
  assert.equal(oldest.result.listed, 1);
  assert.equal(oldest.shown.at(-1).records.length, 1);
  assert.equal(oldest.remembered.at(-1).truncated, true);
  assert.equal(oldest.result.referents[0].startDate, '1865-05-01');

  const all = await ask({ what: 'train stations', sortBy: 'startYear' });
  const years = all.shown.at(-1).records.map((r) => r.startYear);
  assert.equal(years.length, 33);
  assert.ok(years.slice(0, 8).every(Number.isFinite));
  assert.ok(years.slice(8).every((year) => year === null));

  const tallest = await ask({
    what: 'hospitals',
    sortBy: 'heightM',
    limit: 1,
  });
  assert.deepEqual(tallest.result.referents, [], 'no height, no tallest');
  assert.match(tallest.result.say, /height known for 0 of 40$/);
  assert.equal(
    tallest.result.display.caveat,
    'OpenStreetMap coverage varies by place',
  );
});

test('a century is told as mapped, not as the year it is sorted by', async () => {
  const { result } = await ask(
    { what: 'bridges', sortBy: 'startYear', sortDir: 'asc' },
    {
      elements: [
        el(1, 0.5, 0.5, {
          man_made: 'bridge',
          name: 'New',
          start_date: '1901',
        }),
        el(2, 0.5, 0.6, { man_made: 'bridge', name: 'Old', start_date: 'C18' }),
      ],
      box: [0.4, 0.4, 0.7, 0.7],
    },
  );
  assert.match(result.say, /earliest by start year: Old, C18$/);
});

test('distance is from the view centre, or from a given point', async () => {
  const here = await ask({ what: 'pharmacies', sortBy: 'distance', limit: 3 });
  assert.match(here.result.say, /closest: Farmácia Estácio, 249 m$/);
  assert.equal(here.result.referents.length, 3);
  const there = await ask({
    what: 'pharmacies',
    sortBy: 'distance',
    center: { lat: 38.76, lon: -9.2 },
  });
  assert.notEqual(there.result.referents[0].id, here.result.referents[0].id);
  const texts = await ask({
    what: 'pharmacies',
    sortBy: 'distance',
    center: { lat: '38.76', lon: '-9.2' },
  });
  assert.deepEqual(texts.result.referents, there.result.referents);
  for (const center of [
    { lat: null, lon: null },
    { lat: '', lon: 'x' },
    {},
    '',
  ])
    assert.deepEqual(
      (await ask({ what: 'pharmacies', sortBy: 'distance', limit: 3, center }))
        .result,
      here.result,
      JSON.stringify(center),
    );
  const blind = await ask(
    { what: 'pharmacies', sortBy: 'distance' },
    { viewCenter: () => null },
  );
  assert.equal(blind.result.code, 'NO_VIEW');
});

const school = (id, lat, lon, name) =>
  el(id, lat, lon, { amenity: 'school', name });
const station = (id, lat, lon) =>
  el(id, lat, lon, { amenity: 'fire_station', name: `Station ${id}` });
const FAR = {
  what: 'schools',
  farFrom: { what: 'fire station', km: 2 },
  sortBy: 'farFrom',
};

test('the farthest place may have nothing in the searched box', async () => {
  // Station at 0,0; one school 3 km away, one about 50 km away.
  const elements = [
    station(1, 0, 0),
    school(2, 0.027, 0, 'Three'),
    school(3, 0.45, 0, 'Fifty'),
  ];
  const box = [-0.01, 0.02, 0.01, 0.46];
  const { result } = await ask({ ...FAR, limit: 1 }, { elements, box });
  assert.equal(result.count, 2);
  assert.equal(result.referents[0].label, 'Fifty');
  assert.match(result.say, /farthest: Fifty, more than 5\.1 km from any$/);
  const { farFromAtLeastKm, farFromKm } = result.referents[0];
  assert.ok(farFromAtLeastKm >= 4 && farFromAtLeastKm <= 50);
  assert.equal(farFromKm, undefined, 'no exact distance is claimed');

  const closest = await ask({ ...FAR, sortDir: 'asc' }, { elements, box });
  assert.deepEqual(
    closest.result.referents.map((r) => r.label),
    ['Three', 'Fifty'],
  );
  assert.match(closest.result.say, /closest: Three, 3 km from Station 1$/);
});

test('several places with only a lower bound have no farthest', async () => {
  const elements = [
    station(1, 0, 0),
    school(2, 0.027, 0, 'Three'),
    school(3, 0.45, 0, 'Fifty'),
    school(4, 0.4, 0, 'Forty-four'),
  ];
  const { result, shown } = await ask(
    { ...FAR, limit: 2 },
    { elements, box: [-0.01, 0.02, 0.01, 0.46] },
  );
  assert.doesNotMatch(result.say, /farthest:/);
  assert.match(
    result.say,
    /farthest not certain: 2 of them are more than 5\.1 km from any/,
  );
  assert.deepEqual(
    shown
      .at(-1)
      .records.map((r) => r.name)
      .sort(),
    ['Fifty', 'Forty-four'],
  );
});

test('a kind nobody mapped around here is said, not read as far away', async () => {
  const elements = [school(1, 0.5, 0.5, 'A'), school(2, 0.51, 0.5, 'B')];
  const box = [0.4, 0.4, 0.6, 0.6];
  const far = await ask(FAR, { elements, box });
  assert.equal(
    far.result.say,
    'No fire stations mapped around here to measure from: 2 schools in view, per OpenStreetMap',
  );
  assert.equal(far.result.criteria, undefined);
  assert.match(
    far.result.display.caveat,
    /^no fire stations mapped around here;/,
  );
  assert.ok(
    presentResult('osm_query', far.result).display.notes.includes(
      'no fire stations mapped around here',
    ),
  );
  assert.match(
    far.remembered.at(-1).presentation.display.caveat,
    /no fire stations mapped/,
  );
  const near = await ask(
    { what: 'schools', near: { what: 'fire station', km: 2 } },
    { elements, box },
  );
  assert.equal(
    near.result.say,
    '0 schools in view (within 2 km of fire stations), per OpenStreetMap; no fire stations mapped around here',
  );
});

test('a site mapped twice is judged by both mappings', async () => {
  const at2 = { lat: 38.7, lon: -9.1 };
  const elements = [
    el(1, at2.lat, at2.lon, { amenity: 'school', name: 'Condessa' }),
    {
      type: 'way',
      id: 2,
      center: { lat: 38.7001, lon: -9.1 },
      tags: {
        amenity: 'school',
        name: 'Condessa',
        'operator:type': 'public',
        start_date: '1950',
      },
    },
  ];
  const { result, shown } = await ask(
    {
      what: 'schools',
      conditions: [{ field: 'sector', op: 'eq', value: 'public' }],
      sortBy: 'startYear',
    },
    { elements },
  );
  assert.equal(result.count, 1);
  assert.deepEqual(result.facts, [{ label: 'operator type', known: 1, of: 1 }]);
  assert.match(result.say, /latest by start year: Condessa, 1950$/);
  assert.equal(shown.at(-1).records[0].sector, 'public');
});

test('the caveat names how many are really listed', async () => {
  const { result } = await ask(
    { what: 'schools', sortBy: 'startYear', limit: 5 },
    {
      elements: [1, 2, 3].map((id) =>
        el(id, 0.5, 0.5 + id / 100, {
          amenity: 'school',
          name: `S${id}`,
          ...(id < 3 ? { start_date: `190${id}` } : {}),
        }),
      ),
      box: [0.4, 0.4, 0.6, 0.6],
    },
  );
  assert.equal(result.listed, 2);
  assert.equal(result.display.caveat, 'listed the first 2; there are more');
});

test('a neighbour just outside the searched box still counts', async () => {
  const elements = [
    el(1, 0.5, 0.9995, { amenity: 'school', name: 'Edge' }),
    el(2, 0.5, 1.002, { amenity: 'fire_station', name: 'Over the line' }),
  ];
  const box = [0.9, 0.4, 1, 0.6];
  const relation = { what: 'fire station', km: 1 };
  const near = await ask(
    { what: 'schools', near: relation },
    { elements, box },
  );
  assert.equal(near.result.count, 1);
  const far = await ask(
    { what: 'schools', farFrom: relation },
    { elements, box },
  );
  assert.equal(far.result.count, 0);
});

test('a relation reaches across the antimeridian', async () => {
  const elements = [
    el(1, -16.5, 179.995, { amenity: 'school', name: 'West' }),
    el(2, -16.5, -179.995, { amenity: 'fire_station', name: 'East' }),
  ];
  const { result, calls } = await ask(
    { what: 'schools', near: { what: 'fire station', km: 5 } },
    { elements, box: [179.9, -16.6, 180, -16.4] },
  );
  assert.equal(result.count, 1);
  assert.equal(result.referents[0].nearName, 'East');
  assert.ok(calls[1].bbox[0] > calls[1].bbox[2]);
  assert.ok(boxDeg2(calls[1].bbox) < 1);
});

test('a kind near itself never matches the place itself', async () => {
  const elements = [
    el(1, 0.5, 0.5, { amenity: 'cafe', name: 'Alone' }),
    {
      type: 'way',
      id: 9,
      center: { lat: 0.5001, lon: 0.5 },
      tags: { amenity: 'cafe', name: 'Alone' },
    },
    el(2, 0.55, 0.5, { amenity: 'cafe', name: 'A' }),
    el(3, 0.551, 0.5, { amenity: 'cafe', name: 'B' }),
  ];
  const { result } = await ask(
    { what: 'cafes', near: { what: 'cafes', km: 0.5 } },
    { elements, box: [0.4, 0.4, 0.6, 0.6] },
  );
  assert.deepEqual(
    result.referents.map((r) => [r.label, r.nearName]),
    [
      ['A', 'B'],
      ['B', 'A'],
    ],
  );
});

test('a cut-off list of the other kind: near is a floor, far is refused', async () => {
  const cutting =
    (preset, elements = LISBON) =>
    (request) =>
      serve(elements)(request).then((answer) =>
        request.preset === preset ? { ...answer, truncated: true } : answer,
      );
  const cut = cutting('fire_station');
  const near = await ask(
    { what: 'schools', near: { what: 'fire stations', km: 1 } },
    { search: cut },
  );
  assert.equal(near.result.complete, false);
  assert.match(
    near.result.say,
    /^At least .*only the first 1,000 fire stations were checked$/,
  );
  assert.equal(
    near.result.display.caveat,
    'checked the first 1,000; there are more',
  );
  assert.equal(near.remembered.at(-1).truncated, true);
  // None near the ones read: not known, for want of the cut kind.
  const lone = await ask(
    { what: 'schools', near: { what: 'fire stations', km: 1 } },
    {
      search: cutting('fire_station', [
        school(1, 0.5, 0.5, 'A'),
        station(2, 0.55, 0.5),
      ]),
      box: [0.4, 0.4, 0.6, 0.6],
    },
  );
  assert.equal(lone.result.count, null);
  assert.match(
    lone.result.say,
    /^Unknown number of schools .*only the first 1,000 fire stations were checked, and they give no match$/,
  );
  // Near a kind nobody mapped: none, though the schools themselves were cut.
  const none = await ask(
    { what: 'schools', near: { what: 'fire stations', km: 1 } },
    {
      search: cutting('school', [school(1, 0.5, 0.5, 'A')]),
      box: [0.4, 0.4, 0.6, 0.6],
    },
  );
  assert.equal(none.result.count, 0);
  assert.equal(none.result.complete, true);
  assert.equal(
    none.result.say,
    '0 schools in view (within 1 km of fire stations), per OpenStreetMap; no fire stations mapped around here',
  );
  const far = await ask(
    { what: 'schools', farFrom: { what: 'fire stations', km: 1 } },
    { search: cut },
  );
  assert.equal(far.result.code, 'RELATION_INCOMPLETE');
  assert.match(far.result.error, /cannot be sure.*smaller area/);
  assert.equal(far.shown.length, 0);
});

test('an area too large to list, or to grow, is refused before any search', async () => {
  const condition = { field: 'open24h', op: 'eq', value: true };
  const wide = await ask(
    { what: 'pharmacies', conditions: [condition] },
    { box: [-10, 37, -7, 40] },
  );
  assert.equal(wide.result.code, 'AREA_TOO_LARGE');
  assert.match(wide.result.error, /smaller area/);
  const grown = await ask(
    { what: 'pharmacies', near: { what: 'hospitals', km: 50 } },
    { box: [-10, 37, -8.1, 39] },
  );
  assert.equal(grown.result.code, 'AREA_TOO_LARGE');
  assert.match(grown.result.error, /50 km.*hospitals/);
  assert.deepEqual([wide.calls, grown.calls], [[], []]);
});

test('unknown kinds, fields, orders and bad distances name what is possible', async () => {
  const refused = async (args) =>
    (await ask({ what: 'hospitals', ...args })).result;
  const kind = await refused({ near: { what: 'unicorn stables', km: 1 } });
  assert.equal(kind.code, 'UNKNOWN_KIND');
  assert.match(kind.error, /unicorn stables.*train stations/);
  for (const km of [0, -1, 101, null, 'far']) {
    const distance = await refused({ near: { what: 'schools', km } });
    assert.equal(distance.code, 'BAD_DISTANCE', String(km));
  }
  const text = await refused({ near: 'fire station' });
  assert.equal(text.code, 'BAD_VALUE');
  assert.match(text.error, /near needs \{what, km\}.*"fire station"/);
  const field = await refused({
    conditions: [{ field: 'stars', op: 'gt', value: 3 }],
  });
  assert.equal(field.code, 'BAD_CONDITION');
  assert.match(field.error, /open24h/);
  const order = await refused({ sortBy: 'fame' });
  assert.match(order.error, /distance, near, farFrom.*heightM/);
  assert.equal((await refused({ sortBy: 'near' })).code, 'BAD_SORT');
  assert.equal(
    (await refused({ sortBy: 'distance', center: { lat: 95, lon: 0 } })).code,
    'BAD_SORT',
  );
});

test('empty optional parts are the plain question', async () => {
  const plain = await ask({ what: 'hospitals' });
  const empty = await ask({
    what: 'hospitals',
    conditions: [],
    near: null,
    farFrom: null,
    sortBy: '',
  });
  for (const blank of [{ what: '', km: 0 }, { what: ' ', km: 1 }, {}, '']) {
    const { result } = await ask({
      what: 'hospitals',
      near: blank,
      farFrom: blank,
      sortBy: ' ',
    });
    assert.deepEqual(result, plain.result, JSON.stringify(blank));
  }
  assert.deepEqual(empty.result, plain.result);
  assert.deepEqual(empty.calls, plain.calls);
  assert.equal(plain.result.say, '40 hospitals in view, per OpenStreetMap');
  assert.equal(plain.calls[0].limit, 1000);
  assert.equal('checked' in plain.result, false);
});

test('the second search shares the first one’s time budget', async () => {
  let second = null;
  const { result, shown } = await ask(
    { what: 'schools', near: { what: 'fire stations', km: 1 } },
    {
      options: { budgetMs: 40 },
      search: (request, { signal }) => {
        if (request.preset === 'school') return serve(LISBON)(request);
        second = signal;
        return new Promise((resolve) =>
          signal.addEventListener('abort', () => resolve({ ok: false }), {
            once: true,
          }),
        );
      },
    },
  );
  assert.equal(result.code, 'OSM_TIMEOUT');
  assert.equal(second.aborted, true);
  assert.equal(shown.length, 0);
});

test('follow-ups filter and rank the last list by its facts', async () => {
  const { remembered } = await ask({
    what: 'schools',
    near: { what: 'fire stations', km: 2 },
  });
  const { rows, presentation, truncated } = remembered.at(-1);
  const engine = createAnalystEngine({
    getRecords: () => rows,
    resolveRegionRing: async () => null,
    getViewContext: () => ({ lat: 38.7, lon: -9.1, viewRadiusKm: 20 }),
  });
  engine.remember('osm-places', rows, { presentation, truncated });
  const state = await engine.query({
    layers: ['osm-places'],
    followUp: true,
    filters: [{ field: 'sector', op: 'eq', value: 'public' }],
  });
  assert.equal(state.ok, true, state.error);
  assert.equal(
    state.count,
    rows.filter((row) => row.sector === 'public').length,
  );
  assert.ok(state.count > 0 && state.count < rows.length);
  engine.remember('osm-places', rows, { presentation, truncated });
  const oldest = await engine.query({
    layers: ['osm-places'],
    followUp: true,
    sortBy: 'startYear',
    sortDir: 'asc',
    limit: 1,
  });
  assert.equal(oldest.items[0].startYear, 1714);
  const nearest = await engine.query({
    layers: ['osm-places'],
    followUp: true,
    sortBy: 'nearKm',
    sortDir: 'asc',
    limit: 1,
  });
  assert.ok(nearest.items[0].nearName);
});

test('1000 places with every kept tag full stay well under the byte limit', () => {
  const compiled = compileOsmFeatureQuery({
    preset: 'hospital',
    bbox: '0,0,1,1',
    limit: 1000,
  });
  const long = 'x'.repeat(255);
  const everyTag = new Proxy(
    {},
    { get: () => long, has: () => true, ownKeys: () => [] },
  );
  const body = JSON.stringify(
    summarizeOsmFeatures(
      {
        elements: Array.from({ length: 1000 }, (_, id) => ({
          type: 'way',
          id,
          center: { lat: 0.5, lon: 0.5 },
          tags: everyTag,
        })),
      },
      compiled,
    ),
  );
  assert.ok(
    body.length * 3 < OSM_FEATURE_LIMITS.maxResponseBytes,
    `${body.length} characters`,
  );
});

test('an order by a number says which end it names', async () => {
  const ordered = (sortDir) =>
    ask({ what: 'train stations', sortBy: 'startYear', sortDir });
  assert.match((await ordered('asc')).result.say, /earliest by start year: /);
  // Newest first is the default: it must never pass for the oldest.
  assert.match((await ordered()).result.say, /latest by start year: /);
});
