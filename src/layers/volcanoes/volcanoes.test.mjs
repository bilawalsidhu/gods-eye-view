import assert from 'node:assert/strict';
import test from 'node:test';
import { createVolcanoesLayer } from './index.js';
import {
  mapAnalystRecord,
  selectVolcanoOverlayCohort,
  volcanoColor,
  volcanoStatusText,
} from './model.js';
import { normalizeVolcanoSnapshot, volcanoConcern } from './records.js';
import { createUsgsVolcanoSource } from './source.js';

/** Rows shaped like the live USGS HANS payloads. */
const catalogueRow = (overrides = {}) => ({
  obs_fullname: 'Alaska Volcano Observatory',
  vnum: '311120',
  volcano_name: 'Great Sitkin',
  region: 'Alaska - Aleutians',
  latitude: 52.0765,
  longitude: -176.1109,
  elevation_meters: 1740,
  volcano_url: 'https://avo.alaska.edu/volcano/great-sitkin',
  nvews_threat: 'High Threat',
  ...overrides,
});
const noticeRow = (overrides = {}) => ({
  vnum: '311120',
  volcano_name: 'Great Sitkin',
  alert_level: 'WATCH',
  color_code: 'ORANGE',
  sent_unixtime: 1791668515,
  notice_url: 'https://volcanoes.usgs.gov/hans-public/notice/DOI-USGS-AVO-1',
  ...overrides,
});

test('the catalogue is joined with current notices by volcano number', () => {
  const rows = normalizeVolcanoSnapshot(
    [catalogueRow(), catalogueRow({ vnum: '311800', volcano_name: 'Adagdak' })],
    [noticeRow()],
  );
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    stableId: '311120',
    vnum: '311120',
    name: 'Great Sitkin',
    lat: 52.0765,
    lon: -176.1109,
    elevationM: 1740,
    region: 'Alaska - Aleutians',
    observatory: 'Alaska Volcano Observatory',
    threat: 'High Threat',
    url: 'https://avo.alaska.edu/volcano/great-sitkin',
    monitored: true,
    alertLevel: 'WATCH',
    colorCode: 'ORANGE',
    noticeUrl: 'https://volcanoes.usgs.gov/hans-public/notice/DOI-USGS-AVO-1',
    noticeTimeMs: 1791668515000,
  });
  // No notice is not the same as NORMAL: the status stays unknown.
  assert.equal(rows[1].monitored, false);
  assert.equal(rows[1].alertLevel, null);
  assert.equal(rows[1].colorCode, null);
  assert.equal(volcanoStatusText(rows[1]), 'UNASSIGNED');
  assert.equal(volcanoStatusText(rows[0]), 'WATCH / ORANGE');
});

test('unrecognised status words and unsafe links never reach a record', () => {
  const [row] = normalizeVolcanoSnapshot(
    [catalogueRow({ volcano_url: 'javascript:alert(1)' })],
    [
      noticeRow({
        alert_level: 'UNASSIGNED',
        color_code: '<b>red</b>',
        notice_url: 'http://insecure.example/notice',
        sent_unixtime: 'soon',
      }),
    ],
  );
  assert.equal(row.alertLevel, null);
  assert.equal(row.colorCode, null);
  assert.equal(row.url, null);
  assert.equal(row.noticeUrl, null);
  assert.equal(row.noticeTimeMs, null);
  assert.equal(row.monitored, true);
});

test('a malformed payload is rejected whole; an unplaceable row is skipped', () => {
  assert.equal(normalizeVolcanoSnapshot(null, []), null);
  assert.equal(normalizeVolcanoSnapshot([], { error: true }), null);
  assert.equal(normalizeVolcanoSnapshot([null], []), null);
  assert.equal(normalizeVolcanoSnapshot([catalogueRow()], [null]), null);
  // A duplicated volcano number means the catalogue cannot be trusted.
  assert.equal(
    normalizeVolcanoSnapshot([catalogueRow(), catalogueRow()], []),
    null,
  );
  const rows = normalizeVolcanoSnapshot(
    [
      catalogueRow({ latitude: null }),
      catalogueRow({ vnum: '2', longitude: 500 }),
      catalogueRow({ vnum: '3', volcano_name: '   ' }),
      catalogueRow({ vnum: '4', elevation_meters: 'high' }),
    ],
    [],
  );
  assert.deepEqual(
    rows.map((row) => [row.vnum, row.elevationM]),
    [['4', null]],
  );
});

test('concern takes the higher of alert level and colour code', () => {
  assert.equal(volcanoConcern({ alertLevel: null, colorCode: null }), 0);
  assert.equal(volcanoConcern({ alertLevel: 'NORMAL', colorCode: 'GREEN' }), 0);
  assert.equal(
    volcanoConcern({ alertLevel: 'ADVISORY', colorCode: 'ORANGE' }),
    2,
  );
  assert.equal(volcanoConcern({ alertLevel: 'WARNING', colorCode: null }), 3);
  assert.notEqual(
    volcanoColor({ alertLevel: 'WARNING' }),
    volcanoColor({ alertLevel: 'NORMAL' }),
  );
  assert.deepEqual(
    selectVolcanoOverlayCohort([
      { id: 'b', priority: 1000 },
      { id: 'a', priority: 1000 },
      { id: 'c', priority: 3000 },
    ]).map((entry) => entry.id),
    ['c', 'a', 'b'],
  );
  assert.equal(mapAnalystRecord(undefined, 7).id, 'VOLCANO-0007');
});

test('the source requests both fixed USGS endpoints and validates the join', async () => {
  const urls = [];
  const source = createUsgsVolcanoSource({
    fetchImpl: async (url) => {
      urls.push(url);
      return {
        ok: true,
        json: async () =>
          url.endsWith('getUSVolcanoes') ? [catalogueRow()] : [noticeRow()],
      };
    },
  });
  const rows = await source.getSnapshot();
  assert.deepEqual(urls.sort(), [
    'https://volcanoes.usgs.gov/hans-public/api/volcano/getMonitoredVolcanoes',
    'https://volcanoes.usgs.gov/hans-public/api/volcano/getUSVolcanoes',
  ]);
  assert.equal(rows[0].alertLevel, 'WATCH');

  await assert.rejects(
    createUsgsVolcanoSource({
      fetchImpl: async () => ({ ok: false, status: 503 }),
    }).getSnapshot(),
    /USGS HTTP 503/,
  );
  await assert.rejects(
    createUsgsVolcanoSource({
      fetchImpl: async () => ({ ok: true, json: async () => ({}) }),
    }).getSnapshot(),
    /Malformed USGS response/,
  );
  const abort = new AbortController();
  await assert.rejects(
    createUsgsVolcanoSource({
      fetchImpl: async () => ({
        ok: true,
        json: async () => {
          abort.abort();
          return [];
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
  const layer = createVolcanoesLayer({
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
  normalizeVolcanoSnapshot(
    [catalogueRow(), catalogueRow({ vnum: '311800', volcano_name: 'Adagdak' })],
    [noticeRow()],
  );

test('every volcano is drawn and only elevated ones are labelled', async () => {
  const h = harness({ getSnapshot: async () => rows() });
  assert.equal(await h.layer.update(h.viewer), true);
  assert.equal(h.sources[0].entities.values.length, 2);
  assert.deepEqual(h.layer.getStats().count, 2);
  assert.equal(h.layer.getStats().elevated, 1);
  const [sourceId, entries] = h.published.at(-1);
  assert.equal(sourceId, 'volcanoes');
  assert.deepEqual(
    entries.map((entry) => entry.title),
    ['Great Sitkin · WATCH'],
  );
  assert.deepEqual(
    h.layer.getAnalystRecords().map((record) => [record.name, record.concern]),
    [
      ['Great Sitkin', 2],
      ['Adagdak', 0],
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
      if (fail) throw new Error('USGS HTTP 503');
      return rows();
    },
  });
  await h.layer.update(h.viewer);
  fail = true;
  assert.equal(await h.layer.update(h.viewer), false);
  assert.equal(h.layer.getStats().count, 2);
  assert.equal(h.layer.getStats().error, 'USGS HTTP 503');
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

test('construction refuses a missing source or overlay host', () => {
  assert.throws(() => createVolcanoesLayer({ overlayHost: {} }), TypeError);
  assert.throws(
    () => createVolcanoesLayer({ source: { getSnapshot() {} } }),
    TypeError,
  );
});
