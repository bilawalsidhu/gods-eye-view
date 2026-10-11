import assert from 'node:assert/strict';
import test from 'node:test';
import { createAirspaceLayer } from './index.js';
import {
  AIRSPACE_UNKNOWN_CEILING_M,
  airspaceDisplayStatus,
  airspaceVolumeM,
  mapAnalystRecord,
  selectAirspaceOverlayCohort,
} from './model.js';
import {
  buildAirspaceRows,
  normalizeAirspaceSnapshot,
  parseTfrDetail,
  tfrContainsPoint,
  tfrLimitsText,
  tfrStatus,
} from './records.js';
import { createFaaAirspaceSource } from './source.js';

const vertex = (lat, lon) =>
  `<Avx><codeDatum>WGE</codeDatum><geoLat>${lat}</geoLat><geoLong>${lon}</geoLong></Avx>`;
/** One area group shaped like the FAA XNOTAM detail document. */
const areaGroup = ({
  name = 'Area A',
  upper = ['ALT', '10000', 'FT'],
  lower = ['HEI', '0', 'FT'],
  box = [48, 49, 121, 120],
} = {}) => `<TFRAreaGroup><aseTFRArea><txtName>${name}</txtName>
<codeDistVerUpper>${upper[0]}</codeDistVerUpper><valDistVerUpper>${upper[1]}</valDistVerUpper><uomDistVerUpper>${upper[2]}</uomDistVerUpper>
<codeDistVerLower>${lower[0]}</codeDistVerLower><valDistVerLower>${lower[1]}</valDistVerLower><uomDistVerLower>${lower[2]}</uomDistVerLower>
<Avx><geoLat>10N</geoLat><geoLong>10W</geoLong></Avx></aseTFRArea>
<abdMergedArea>${vertex(`${box[0]}N`, `${box[2]}W`)}${vertex(`${box[1]}N`, `${box[3]}W`)}</abdMergedArea></TFRAreaGroup>`;
const detailXml = (groups = [areaGroup()], zone = 'UTC') =>
  `<XNOTAM-Update><Group><Add><Not><dateEffective>2026-10-01T16:00:00</dateEffective>
<dateExpire>2026-10-15T02:00:00</dateExpire><codeTimeZone>${zone}</codeTimeZone>
<TfrNot>${groups.join('')}</TfrNot></Not></Add></Group></XNOTAM-Update>`;
const square = (west, south, east, north) => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
  [west, south],
];
const feature = (overrides = {}, ring = square(-121, 48, -120, 49)) => ({
  type: 'Feature',
  properties: {
    NOTAM_KEY: '6/6654-1-FDC-F',
    TITLE: '28NM W TWISP, WA',
    LAST_MODIFICATION_DATETIME: '202610011551',
    STATE: 'wa',
    CNS_LOCATION_ID: 'ZSE',
    LEGAL: 'HAZARDS',
    ...overrides,
  },
  geometry: { type: 'Polygon', coordinates: [ring] },
});

test('a detail document yields the period and each area limits and bounds', () => {
  assert.deepEqual(parseTfrDetail(detailXml()), {
    effectiveMs: Date.UTC(2026, 9, 1, 16),
    expireMs: Date.UTC(2026, 9, 15, 2),
    areas: [
      {
        name: 'Area A',
        lowerFt: 0,
        lowerRef: 'AGL',
        upperFt: 10000,
        upperRef: 'MSL',
        // Only the merged outline counts, not the construction vertices.
        bounds: [-121, 48, -120, 49],
      },
    ],
  });
  const flightLevel = parseTfrDetail(
    detailXml([areaGroup({ upper: ['STD', '180', 'FL'] })]),
  ).areas[0];
  assert.deepEqual([flightLevel.upperFt, flightLevel.upperRef], [18000, 'MSL']);
});

test('unreadable limits are unknown; the display zone does not shift times', () => {
  const odd = parseTfrDetail(
    detailXml(
      [areaGroup({ upper: ['ALT', 'UNL', 'FT'], lower: ['XYZ', '5', 'FT'] })],
      'EST',
    ),
  );
  assert.equal(odd.effectiveMs, Date.UTC(2026, 9, 1, 16));
  assert.equal(odd.expireMs, Date.UTC(2026, 9, 15, 2));
  assert.equal(
    parseTfrDetail(detailXml().replace('2026-10-01T16:00:00', 'Oct 1'))
      .effectiveMs,
    null,
  );
  assert.deepEqual(
    [
      odd.areas[0].upperFt,
      odd.areas[0].upperRef,
      odd.areas[0].lowerFt,
      odd.areas[0].lowerRef,
    ],
    [null, null, null, null],
  );
  assert.equal(parseTfrDetail('<XNOTAM-Update/>'), null);
  assert.equal(parseTfrDetail(null), null);
});

test('polygons are joined with their own area by outline, not by order', () => {
  const inner = square(-97.45, 47.9, -97.39, 48.02);
  const outer = square(-97.65, 47.78, -97.37, 48.14);
  const detail = parseTfrDetail(
    detailXml([
      areaGroup({
        name: 'Inner',
        upper: ['ALT', '2400', 'FT'],
        box: [47.9, 48.02, 97.45, 97.39],
      }),
      areaGroup({
        name: 'Outer',
        lower: ['ALT', '2400', 'FT'],
        upper: ['STD', '180', 'FL'],
        box: [47.78, 48.14, 97.65, 97.37],
      }),
    ]),
  );
  // The service lists the outer ring first; the detail lists the inner first.
  const rows = buildAirspaceRows(
    {
      features: [
        feature({ NOTAM_KEY: '6/4348-1-FDC-F', LEGAL: 'SECURITY' }, outer),
        feature({ NOTAM_KEY: '6/4348-1-FDC-F', LEGAL: 'SECURITY' }, inner),
      ],
    },
    new Map([['6/4348', detail]]),
  );
  assert.deepEqual(
    rows.map((row) => [row.stableId, tfrLimitsText(row)]),
    [
      ['6/4348#1', '2400 ft MSL-FL180'],
      ['6/4348#2', 'SFC-2400 ft MSL'],
    ],
  );
  // Neither area fits a polygon somewhere else: no limits are claimed.
  const [stray] = buildAirspaceRows(
    { features: [feature({ NOTAM_KEY: '6/4348-1-FDC-F' })] },
    { '6/4348': detail },
  );
  assert.equal(tfrLimitsText(stray), 'limits unknown');
});

test('a row carries identity, category, centre and a fixed FAA link', () => {
  const [row] = buildAirspaceRows(
    { features: [feature()] },
    new Map([['6/6654', parseTfrDetail(detailXml())]]),
  );
  assert.deepEqual(
    { ...row, ring: row.ring.length },
    {
      stableId: '6/6654#1',
      notamId: '6/6654',
      type: 'HAZARDS',
      title: '28NM W TWISP, WA',
      state: 'WA',
      facility: 'ZSE',
      lat: 48.5,
      lon: -120.5,
      ring: 5,
      lowerFt: 0,
      lowerRef: 'AGL',
      upperFt: 10000,
      upperRef: 'MSL',
      effectiveMs: Date.UTC(2026, 9, 1, 16),
      expireMs: Date.UTC(2026, 9, 15, 2),
      modifiedMs: Date.UTC(2026, 9, 1, 15, 51),
      url: 'https://tfr.faa.gov/tfr3/?page=detail_6_6654',
    },
  );
  const [bare] = buildAirspaceRows({
    features: [feature({ LEGAL: 'SOMETHING NEW', TITLE: ' ' })],
  });
  assert.equal(bare.type, 'OTHER');
  assert.equal(bare.title, 'TFR 6/6654');
  assert.equal(bare.upperFt, null);
  assert.equal(bare.effectiveMs, null);
});

test('a malformed collection is rejected; an undrawable polygon is skipped', () => {
  assert.equal(buildAirspaceRows(null), null);
  assert.equal(buildAirspaceRows({ features: [{}] }), null);
  assert.deepEqual(buildAirspaceRows({ features: [] }), []);
  const rows = buildAirspaceRows({
    features: [
      feature({ NOTAM_KEY: 'not-a-notam' }),
      feature({}, [
        [0, 0],
        [1, 1],
      ]),
      feature({}, square(-200, 0, 1, 1)),
      { properties: { NOTAM_KEY: '6/0001-1-FDC-F' }, geometry: null },
      feature({ NOTAM_KEY: '6/0002-1-FDC-F' }),
    ],
  });
  assert.deepEqual(
    rows.map((row) => row.stableId),
    ['6/0002#1'],
  );
});

test('the browser re-validates every served row and rebuilds the link', () => {
  const rows = buildAirspaceRows({ features: [feature()] });
  const [row] = normalizeAirspaceSnapshot({
    rows: [{ ...rows[0], url: 'https://example.com/', extra: 1 }],
  });
  assert.equal(row.url, 'https://tfr.faa.gov/tfr3/?page=detail_6_6654');
  assert.equal('extra' in row, false);
  assert.equal(normalizeAirspaceSnapshot(null), null);
  assert.equal(normalizeAirspaceSnapshot({ rows: [null] }), null);
  for (const bad of [
    { stableId: '6/6654' },
    { notamId: '6/9999' },
    { type: 'PARTY' },
    { title: '' },
    { ring: [[0, 0]] },
    { upperFt: 5000, upperRef: null },
    { lowerFt: -1, lowerRef: 'AGL' },
    { effectiveMs: 'soon' },
  ])
    assert.equal(
      normalizeAirspaceSnapshot({ rows: [{ ...rows[0], ...bad }] }),
      null,
      JSON.stringify(bad),
    );
  assert.equal(normalizeAirspaceSnapshot({ rows: [rows[0], rows[0]] }), null);
});

test('status, containment and drawn volume follow the published limits', () => {
  const row = {
    ring: square(-121, 48, -120, 49),
    effectiveMs: 1000,
    expireMs: 2000,
    lowerFt: 0,
    lowerRef: 'AGL',
    upperFt: 3000,
    upperRef: 'AGL',
  };
  assert.deepEqual(
    [999, 1000, 1999, 2000].map((at) => tfrStatus(row, at)),
    ['upcoming', 'active', 'active', 'expired'],
  );
  // Standing restrictions publish no period.
  assert.equal(tfrStatus({ effectiveMs: null, expireMs: null }, 5), 'active');
  assert.equal(airspaceDisplayStatus(row, 999), 'upcoming');
  assert.equal(airspaceDisplayStatus(row, 1000 - 25 * 3_600_000), null);
  assert.equal(airspaceDisplayStatus(row, 2000), null);

  assert.equal(tfrContainsPoint(row, { lat: 48.5, lon: -120.5 }), true);
  assert.equal(tfrContainsPoint(row, { lat: 49.5, lon: -120.5 }), false);
  assert.equal(tfrContainsPoint(row, { lat: 48.5 }), false);
  assert.equal(tfrContainsPoint(null, { lat: 48.5, lon: -120.5 }), false);

  // Limits above ground level ride on the ground under the restriction.
  assert.deepEqual(airspaceVolumeM(row, 1600), {
    floorM: 1600,
    ceilingM: 1600 + 3000 * 0.3048,
    ceilingKnown: true,
  });
  // A sea-level floor cannot start underground.
  const msl = airspaceVolumeM(
    { lowerFt: 0, lowerRef: 'MSL', upperFt: 10000, upperRef: 'MSL' },
    1600,
  );
  assert.equal(msl.floorM, 1600);
  assert.equal(msl.ceilingM, 3048);
  const unknown = airspaceVolumeM({ lowerFt: null, upperFt: null }, 200);
  assert.deepEqual(unknown, {
    floorM: 200,
    ceilingM: 200 + AIRSPACE_UNKNOWN_CEILING_M,
    ceilingKnown: false,
  });
  // A ceiling below the ground estimate still draws a visible slab.
  assert.ok(
    airspaceVolumeM(
      { lowerFt: 0, lowerRef: 'MSL', upperFt: 500, upperRef: 'MSL' },
      1600,
    ).ceilingM > 1600,
  );
  assert.equal(
    tfrLimitsText({
      lowerFt: 0,
      lowerRef: 'AGL',
      upperFt: 3000,
      upperRef: 'AGL',
    }),
    'SFC-3000 ft AGL',
  );
});

test('the source reads the same-origin route and validates the snapshot', async () => {
  const rows = buildAirspaceRows({ features: [feature()] });
  const urls = [];
  const source = createFaaAirspaceSource({
    fetchImpl: async (url) => {
      urls.push(url);
      return new Response(JSON.stringify({ fetchedAt: 1, rows }));
    },
  });
  assert.equal((await source.getSnapshot())[0].stableId, '6/6654#1');
  assert.deepEqual(urls, ['/api/airspace']);
  await assert.rejects(
    createFaaAirspaceSource({
      fetchImpl: async () => new Response('{}', { status: 502 }),
    }).getSnapshot(),
    /Airspace HTTP 502/,
  );
  await assert.rejects(
    createFaaAirspaceSource({
      fetchImpl: async () => new Response('{"rows":[{}]}'),
    }).getSnapshot(),
    /Malformed airspace snapshot/,
  );
});

function harness(source, options = {}) {
  const sources = [];
  const published = [];
  const viewer = {
    dataSources: {
      add(value) {
        sources.push(value);
      },
      remove(value) {
        sources.splice(sources.indexOf(value), 1);
      },
    },
  };
  const layer = createAirspaceLayer({
    source,
    now: () => Date.UTC(2026, 9, 5),
    overlayHost: {
      setEntries(...args) {
        published.push(args);
      },
      setVisible() {},
      clearSource() {},
    },
    ...options,
  });
  layer.init(viewer);
  layer.enable(viewer);
  return { layer, viewer, sources, published };
}
const rows = () =>
  buildAirspaceRows(
    {
      features: [
        feature(),
        feature({ NOTAM_KEY: '6/7000-1-FDC-F', LEGAL: 'VIP' }),
        feature({ NOTAM_KEY: '6/8000-1-FDC-F' }),
      ],
    },
    new Map([
      ['6/6654', parseTfrDetail(detailXml())],
      // Starts weeks after the harness clock: listed, not drawn.
      [
        '6/8000',
        {
          effectiveMs: Date.UTC(2026, 10, 1),
          expireMs: Date.UTC(2026, 10, 2),
          areas: [],
        },
      ],
    ]),
  );

test('restrictions in effect are drawn as volumes on the resolved ground', async () => {
  const asked = [];
  const h = harness(
    { getSnapshot: async () => rows() },
    {
      terrain: {
        async resolveEllipsoidalGround(coords) {
          asked.push(coords);
          return coords.map(() => ({ ellipsoid: 500 }));
        },
      },
    },
  );
  assert.equal(await h.layer.update(h.viewer), true);
  assert.deepEqual(h.layer.getStats().count, 3);
  assert.equal(h.layer.getStats().drawn, 2);
  assert.deepEqual(asked, [
    [
      { lat: 48.5, lon: -120.5 },
      { lat: 48.5, lon: -120.5 },
    ],
  ]);
  const [hazard, vip] = h.sources[0].entities.values;
  assert.equal(hazard.polygon.height.getValue(), 500);
  assert.equal(hazard.polygon.extrudedHeight.getValue(), 3048);
  assert.equal(
    vip.polygon.extrudedHeight.getValue(),
    500 + AIRSPACE_UNKNOWN_CEILING_M,
  );
  const [sourceId, entries] = h.published.at(-1);
  assert.equal(sourceId, 'airspace');
  assert.deepEqual(
    entries.map((entry) => entry.title),
    ['TFR VIP · limits unknown', 'TFR HAZARDS · SFC-10000 ft MSL'],
  );
  assert.deepEqual(
    h.layer.getActiveRestrictions().map((row) => row.stableId),
    ['6/6654#1', '6/7000#1'],
  );
  assert.deepEqual(
    h.layer.getAnalystRecords().map((record) => [record.id, record.status]),
    [
      ['6/6654#1', 'active'],
      ['6/7000#1', 'active'],
      ['6/8000#1', 'upcoming'],
    ],
  );
  h.layer.disable(h.viewer);
  assert.deepEqual(h.layer.getAnalystRecords(), []);
  assert.deepEqual(h.layer.getActiveRestrictions(), []);
  h.layer.destroy(h.viewer);
  assert.equal(h.sources.length, 0);
});

test('unavailable terrain falls back to sea level instead of failing', async () => {
  const h = harness(
    { getSnapshot: async () => rows() },
    {
      terrain: {
        async resolveEllipsoidalGround() {
          throw new Error('terrain down');
        },
      },
    },
  );
  assert.equal(await h.layer.update(h.viewer), true);
  assert.equal(h.sources[0].entities.values[0].polygon.height.getValue(), 0);
  h.layer.destroy(h.viewer);
});

test('a failed refresh keeps the last good display and reports the error', async () => {
  let fail = false;
  const h = harness({
    getSnapshot: async () => {
      if (fail) throw new Error('Airspace HTTP 502');
      return rows();
    },
  });
  await h.layer.update(h.viewer);
  fail = true;
  assert.equal(await h.layer.update(h.viewer), false);
  assert.equal(h.layer.getStats().count, 3);
  assert.equal(h.layer.getStats().error, 'Airspace HTTP 502');
  assert.equal(h.sources[0].entities.values.length, 2);
  h.layer.destroy(h.viewer);
});

test('a late refresh cannot publish after disable or destroy', async () => {
  for (const action of ['disable', 'destroy']) {
    let resolve, signal;
    const h = harness({
      getSnapshot(options) {
        signal = options.signal;
        return new Promise((done) => {
          resolve = done;
        });
      },
    });
    const pending = h.layer.update(h.viewer);
    h.layer[action](h.viewer);
    assert.equal(signal.aborted, true);
    if (action === 'disable') h.layer.enable(h.viewer);
    resolve(rows());
    assert.equal(await pending, false);
    assert.equal(h.layer.getStats().count, 0);
    assert.equal(h.published.length, 0);
    h.layer.destroy(h.viewer);
  }
});

test('label cohort, analyst fallback and construction guards', () => {
  assert.deepEqual(
    selectAirspaceOverlayCohort(
      [
        { id: 'b', priority: 1 },
        { id: 'a', priority: 1 },
        { id: 'c', priority: 9 },
      ],
      2,
    ).map((entry) => entry.id),
    ['c', 'a'],
  );
  assert.deepEqual(selectAirspaceOverlayCohort(null), []);
  assert.equal(mapAnalystRecord({}, 2, 0).id, 'TFR-0002');
  assert.throws(() => createAirspaceLayer({ overlayHost: {} }), TypeError);
  assert.throws(
    () => createAirspaceLayer({ source: { getSnapshot() {} } }),
    TypeError,
  );
});
