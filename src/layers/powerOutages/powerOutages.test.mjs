import assert from 'node:assert/strict';
import test from 'node:test';
import { createPowerOutagesLayer } from './index.js';
import {
  mapAnalystRecord,
  outageCountText,
  outagePixelSize,
  selectOutageOverlayCohort,
} from './model.js';
import { normalizeOutageSnapshot, outageSeverity } from './records.js';
import { createOdinOutageSource, OUTAGE_URL } from './source.js';

/** A record shaped like the live ODIN county export. */
const record = (overrides = {}) => ({
  communitydescriptor: '42003',
  metersaffected: 1200,
  name: 'DUQUESNE LIGHT CO,5487',
  county: 'Allegheny',
  state: 'Pennsylvania',
  centroid: { lon: -79.98, lat: 40.47 },
  reportedstarttime: '2026-10-11T15:08:00+00:00',
  cause: 'Pending Investigation',
  ...overrides,
});

test('reports are summed per county, largest first', () => {
  assert.deepEqual(
    normalizeOutageSnapshot([
      record({
        communitydescriptor: '12131',
        metersaffected: 50,
        county: 'Walton',
        state: 'Florida',
        reportedstarttime: null,
        cause: null,
      }),
      record(),
      record({
        metersaffected: 300,
        name: 'WEST PENN POWER COMPANY,20387',
        reportedstarttime: '2026-10-11T14:00:00+00:00',
        cause: 'Storm',
      }),
      record({ metersaffected: 5 }),
    ]),
    [
      {
        stableId: '42003',
        fips: '42003',
        county: 'Allegheny',
        state: 'Pennsylvania',
        lat: 40.47,
        lon: -79.98,
        customersOut: 1505,
        utilities: ['DUQUESNE LIGHT CO', 'WEST PENN POWER COMPANY'],
        reportCount: 3,
        startedAtMs: Date.UTC(2026, 9, 11, 14),
        cause: 'Pending Investigation',
      },
      {
        stableId: '12131',
        fips: '12131',
        county: 'Walton',
        state: 'Florida',
        lat: 40.47,
        lon: -79.98,
        customersOut: 50,
        utilities: ['DUQUESNE LIGHT CO'],
        reportCount: 1,
        startedAtMs: null,
        cause: null,
      },
    ],
  );
});

test('a malformed payload is rejected; an unusable report is skipped', () => {
  assert.equal(normalizeOutageSnapshot(null), null);
  assert.equal(normalizeOutageSnapshot({ results: [] }), null);
  assert.equal(normalizeOutageSnapshot([null]), null);
  assert.deepEqual(normalizeOutageSnapshot([]), []);
  assert.deepEqual(
    normalizeOutageSnapshot([
      record({ communitydescriptor: 'Allegheny' }),
      record({ metersaffected: 0 }),
      record({ metersaffected: '1200' }),
      record({ metersaffected: 1.5 }),
      record({ centroid: null }),
      record({ centroid: { lat: 95, lon: 0 } }),
    ]),
    [],
  );
});

test('severity steps at 100, 1,000 and 10,000 customers', () => {
  assert.deepEqual(
    [99, 100, 999, 1000, 9999, 10_000, undefined].map((customersOut) =>
      outageSeverity({ customersOut }),
    ),
    [0, 1, 1, 2, 2, 3, 0],
  );
  assert.equal(outageCountText({ customersOut: 36376 }), '36,376 out');
  assert.ok(
    outagePixelSize({ customersOut: 10 }) <
      outagePixelSize({ customersOut: 10_000 }),
  );
  assert.equal(outagePixelSize({ customersOut: 1e12 }), 26);
});

test('the source asks one fixed question without county outlines', async () => {
  const urls = [];
  const source = createOdinOutageSource({
    fetchImpl: async (url) => {
      urls.push(url);
      return { ok: true, json: async () => [record()] };
    },
  });
  assert.equal((await source.getSnapshot())[0].customersOut, 1200);
  assert.deepEqual(urls, [OUTAGE_URL]);
  const url = new URL(OUTAGE_URL);
  assert.equal(url.origin, 'https://ornl.opendatasoft.com');
  assert.doesNotMatch(url.searchParams.get('select'), /geom/);
  await assert.rejects(
    createOdinOutageSource({
      fetchImpl: async () => ({ ok: false, status: 503 }),
    }).getSnapshot(),
    /ODIN HTTP 503/,
  );
  await assert.rejects(
    createOdinOutageSource({
      fetchImpl: async () => ({ ok: true, json: async () => ({}) }),
    }).getSnapshot(),
    /Malformed ODIN response/,
  );
});

function harness(source) {
  const sources = [];
  const published = [];
  const viewer = {
    dataSources: {
      add: (value) => sources.push(value),
      remove: (value) => sources.splice(sources.indexOf(value), 1),
    },
  };
  const layer = createPowerOutagesLayer({
    source,
    overlayHost: {
      setEntries: (...args) => published.push(args),
      setVisible() {},
      clearSource() {},
    },
  });
  layer.init(viewer);
  layer.enable(viewer);
  return { layer, viewer, sources, published };
}
const rows = () =>
  normalizeOutageSnapshot([
    record(),
    record({
      communitydescriptor: '12131',
      metersaffected: 40,
      county: 'Walton',
    }),
  ]);

test('every county is drawn and only large outages are labelled', async () => {
  const h = harness({ getSnapshot: async () => rows() });
  assert.equal(await h.layer.update(h.viewer), true);
  assert.equal(h.sources[0].entities.values.length, 2);
  assert.deepEqual(
    h.published.at(-1)[1].map((entry) => entry.title),
    ['Allegheny, Pennsylvania · 1,200 out'],
  );
  assert.deepEqual(
    [
      h.layer.getStats().count,
      h.layer.getStats().customersOut,
      h.layer.getStats().large,
    ],
    [2, 1240, 1],
  );
  assert.deepEqual(
    h.layer.getAnalystRecords().map((r) => [r.id, r.customersOut, r.severity]),
    [
      ['42003', 1200, 2],
      ['12131', 40, 0],
    ],
  );
  h.layer.disable(h.viewer);
  assert.deepEqual(h.layer.getAnalystRecords(), []);
  h.layer.destroy(h.viewer);
  assert.equal(h.sources.length, 0);
});

test('a failed refresh keeps the display; a late one cannot publish', async () => {
  let fail = false;
  const h = harness({
    getSnapshot: async () => {
      if (fail) throw new Error('ODIN HTTP 503');
      return rows();
    },
  });
  await h.layer.update(h.viewer);
  fail = true;
  assert.equal(await h.layer.update(h.viewer), false);
  assert.equal(h.layer.getStats().error, 'ODIN HTTP 503');
  assert.equal(h.sources[0].entities.values.length, 2);
  h.layer.destroy(h.viewer);

  let resolve;
  const late = harness({
    getSnapshot: () =>
      new Promise((done) => {
        resolve = done;
      }),
  });
  const pending = late.layer.update(late.viewer);
  late.layer.destroy(late.viewer);
  resolve(rows());
  assert.equal(await pending, false);
  assert.equal(late.published.length, 0);
});

test('label cohort, analyst fallback and construction guards', () => {
  assert.deepEqual(
    selectOutageOverlayCohort(
      [
        { id: 'b', priority: 1 },
        { id: 'a', priority: 1 },
        { id: 'c', priority: 5 },
      ],
      2,
    ).map(({ id }) => id),
    ['c', 'a'],
  );
  assert.equal(mapAnalystRecord({}, 4).id, 'OUTAGE-0004');
  assert.throws(() => createPowerOutagesLayer({ overlayHost: {} }), TypeError);
  assert.throws(
    () => createPowerOutagesLayer({ source: { getSnapshot() {} } }),
    TypeError,
  );
});
