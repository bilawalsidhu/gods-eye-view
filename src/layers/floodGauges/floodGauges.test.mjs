import assert from 'node:assert/strict';
import test from 'node:test';
import { createFloodGaugesLayer } from './index.js';
import {
  floodGaugeColor,
  floodGaugeStatusText,
  mapAnalystRecord,
  selectFloodGaugeOverlayCohort,
} from './model.js';
import { floodSeverity, normalizeFloodGaugeSnapshot } from './records.js';
import { createNoaaFloodGaugeSource, FLOOD_GAUGE_URL } from './source.js';

/** A feature shaped like the live NOAA "Observed River Stages" payload. */
const feature = (overrides = {}) => ({
  attributes: {
    gaugelid: 'ABAG1',
    status: 'minor',
    location: 'GA Highway 203 near Blackshear',
    waterbody: 'Alabaha River',
    state: 'GA',
    obstime: '2026-10-11 15:30:00',
    wfo: 'jax',
    url: 'https://water.noaa.gov/gauges/abag1',
    action: '7',
    units: 'ft',
    secvalue: '0.906',
    secunit: 'kcfs',
    flood: '9',
    moderate: '12',
    major: '14',
    observed: '9.42',
    latitude: 31.375278,
    longitude: -82.288889,
    ...overrides,
  },
});

test('a gauge row carries its category, stages and observation time', () => {
  assert.deepEqual(normalizeFloodGaugeSnapshot({ features: [feature()] }), [
    {
      stableId: 'ABAG1',
      lid: 'ABAG1',
      name: 'GA Highway 203 near Blackshear',
      waterbody: 'Alabaha River',
      state: 'GA',
      office: 'JAX',
      lat: 31.375278,
      lon: -82.288889,
      category: 'minor',
      stage: 9.42,
      units: 'ft',
      flowKcfs: 0.906,
      actionStage: 7,
      floodStage: 9,
      moderateStage: 12,
      majorStage: 14,
      observedAtMs: Date.UTC(2026, 9, 11, 15, 30),
      url: 'https://water.noaa.gov/gauges/abag1',
    },
  ]);
});

test('blank and sentinel readings, foreign links and odd times become null', () => {
  const [row] = normalizeFloodGaugeSnapshot({
    features: [
      feature({
        observed: '',
        secvalue: '-999',
        moderate: ' ',
        major: 'n/a',
        obstime: 'yesterday',
        url: 'https://example.com/gauges/abag1',
        waterbody: '  ',
      }),
    ],
  });
  assert.equal(row.stage, null);
  assert.equal(row.flowKcfs, null);
  assert.equal(row.moderateStage, null);
  assert.equal(row.majorStage, null);
  assert.equal(row.observedAtMs, null);
  assert.equal(row.url, null);
  assert.equal(row.waterbody, null);
  assert.equal(
    normalizeFloodGaugeSnapshot({
      features: [feature({ url: 'http://water.noaa.gov/gauges/abag1' })],
    })[0].url,
    null,
  );
  // A secondary reading in another unit is not a flow in kcfs.
  assert.equal(
    normalizeFloodGaugeSnapshot({
      features: [feature({ secunit: 'ft' })],
    })[0].flowKcfs,
    null,
  );
});

test('a malformed payload is rejected whole; an unusable gauge is skipped', () => {
  assert.equal(normalizeFloodGaugeSnapshot(null), null);
  assert.equal(normalizeFloodGaugeSnapshot({}), null);
  assert.equal(
    normalizeFloodGaugeSnapshot({ error: { code: 400 }, features: [] }),
    null,
  );
  assert.equal(normalizeFloodGaugeSnapshot({ features: [{}] }), null);
  assert.deepEqual(normalizeFloodGaugeSnapshot({ features: [] }), []);
  const rows = normalizeFloodGaugeSnapshot({
    features: [
      feature({ status: 'no_flooding' }),
      feature({ gaugelid: '' }),
      feature({ gaugelid: 'BAD ID!' }),
      feature({ latitude: 91 }),
      feature({ longitude: null }),
      feature({ gaugelid: 'KEEP1', status: 'MAJOR' }),
      feature({ gaugelid: 'keep1', status: 'action' }),
    ],
  });
  assert.deepEqual(
    rows.map((row) => [row.lid, row.category]),
    [['KEEP1', 'major']],
  );
});

test('severity orders the four flood categories', () => {
  assert.deepEqual(
    ['action', 'minor', 'moderate', 'major', 'no_flooding', undefined].map(
      (category) => floodSeverity({ category }),
    ),
    [1, 2, 3, 4, 0, 0],
  );
  assert.equal(floodSeverity(null), 0);
  assert.notEqual(
    floodGaugeColor({ category: 'minor' }),
    floodGaugeColor({ category: 'major' }),
  );
  assert.equal(
    floodGaugeStatusText({ category: 'moderate', stage: 12.4, units: 'ft' }),
    'MODERATE · 12.4 ft',
  );
  assert.equal(floodGaugeStatusText({ category: 'action' }), 'ACTION');
  assert.equal(floodGaugeStatusText(null), 'UNKNOWN');
});

test('the source asks one fixed nationwide question and validates the answer', async () => {
  const urls = [];
  const source = createNoaaFloodGaugeSource({
    fetchImpl: async (url) => {
      urls.push(url);
      return { ok: true, json: async () => ({ features: [feature()] }) };
    },
  });
  const rows = await source.getSnapshot();
  assert.deepEqual(urls, [FLOOD_GAUGE_URL]);
  const url = new URL(FLOOD_GAUGE_URL);
  assert.equal(url.origin, 'https://mapservices.weather.noaa.gov');
  assert.equal(
    url.searchParams.get('where'),
    "status IN ('action','minor','moderate','major')",
  );
  assert.equal(url.searchParams.get('returnGeometry'), 'false');
  assert.equal(rows[0].lid, 'ABAG1');

  await assert.rejects(
    createNoaaFloodGaugeSource({
      fetchImpl: async () => ({ ok: false, status: 503 }),
    }).getSnapshot(),
    /NOAA HTTP 503/,
  );
  await assert.rejects(
    createNoaaFloodGaugeSource({
      fetchImpl: async () => ({ ok: true, json: async () => ({}) }),
    }).getSnapshot(),
    /Malformed NOAA response/,
  );
  const abort = new AbortController();
  await assert.rejects(
    createNoaaFloodGaugeSource({
      fetchImpl: async () => ({
        ok: true,
        json: async () => {
          abort.abort();
          return { features: [] };
        },
      }),
    }).getSnapshot({ signal: abort.signal }),
    { name: 'AbortError' },
  );
});

function harness(source) {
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
  const layer = createFloodGaugesLayer({
    source,
    overlayHost: {
      setEntries(...args) {
        published.push(args);
      },
      setVisible() {},
      clearSource() {},
    },
  });
  layer.init(viewer);
  layer.enable(viewer);
  return { layer, viewer, sources, published };
}
const rows = () =>
  normalizeFloodGaugeSnapshot({
    features: [
      feature(),
      feature({ gaugelid: 'ACTN1', status: 'action', observed: '7.5' }),
    ],
  });

test('every gauge is drawn and only flooding ones are labelled', async () => {
  const h = harness({ getSnapshot: async () => rows() });
  assert.equal(await h.layer.update(h.viewer), true);
  assert.equal(h.sources[0].entities.values.length, 2);
  assert.equal(h.layer.getStats().count, 2);
  assert.equal(h.layer.getStats().flooding, 1);
  const [sourceId, entries] = h.published.at(-1);
  assert.equal(sourceId, 'flood-gauges');
  assert.deepEqual(
    entries.map((entry) => entry.title),
    ['Alabaha River · MINOR · 9.42 ft'],
  );
  assert.deepEqual(
    h.layer
      .getAnalystRecords()
      .map((record) => [record.id, record.severity, record.stage]),
    [
      ['ABAG1', 2, 9.42],
      ['ACTN1', 1, 7.5],
    ],
  );
  h.layer.disable(h.viewer);
  assert.deepEqual(h.layer.getAnalystRecords(), []);
  h.layer.destroy(h.viewer);
  assert.equal(h.sources.length, 0);
});

test('a failed refresh keeps the last good display and reports the error', async () => {
  let fail = false;
  const h = harness({
    getSnapshot: async () => {
      if (fail) throw new Error('NOAA HTTP 503');
      return rows();
    },
  });
  await h.layer.update(h.viewer);
  fail = true;
  assert.equal(await h.layer.update(h.viewer), false);
  assert.equal(h.layer.getStats().count, 2);
  assert.equal(h.layer.getStats().error, 'NOAA HTTP 503');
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

test('the label cohort keeps the worst flooding and analyst records are JSON-safe', () => {
  const entries = [
    { id: 'b', priority: 2000 },
    { id: 'a', priority: 2000 },
    { id: 'c', priority: 4000 },
  ];
  assert.deepEqual(
    selectFloodGaugeOverlayCohort(entries, 2).map((entry) => entry.id),
    ['c', 'a'],
  );
  assert.deepEqual(selectFloodGaugeOverlayCohort(entries, 0), []);
  assert.deepEqual(selectFloodGaugeOverlayCohort(null), []);
  assert.deepEqual(mapAnalystRecord({}, 3), {
    id: 'GAUGE-0003',
    name: null,
    waterbody: null,
    state: null,
    lat: null,
    lon: null,
    category: null,
    severity: 0,
    stage: null,
    units: null,
    floodStage: null,
    flowKcfs: null,
    observedAtMs: null,
  });
});

test('construction refuses a missing source or overlay host', () => {
  assert.throws(() => createFloodGaugesLayer({ overlayHost: {} }), TypeError);
  assert.throws(
    () => createFloodGaugesLayer({ source: { getSnapshot() {} } }),
    TypeError,
  );
});
