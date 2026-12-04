import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  loadMissouriSnapshotCameras,
  loadMissouriSources,
  loadMissouriStreamingCameras,
  missouriMetroFor,
  missouriSnapshotToSource,
  missouriStreamToSource,
  missouriStreamUrl,
} from './missouri.js';
import {
  MISSOURI_SNAPSHOT_CAMERAS_URL,
  MISSOURI_SNAPSHOT_IMAGE_ORIGIN,
  MISSOURI_SNAPSHOT_MAX_CATALOG_BYTES,
  MISSOURI_STREAMING_CAMERAS_URL,
  MISSOURI_STREAMING_MAX_CATALOG_BYTES,
} from './constants.js';
import { isLikelyMissouriCoordinate } from './normalize.js';
import { createCctvCatalog } from './catalog.js';
import {
  expectFetchRefusals,
  expectUpstreamFailureEmpty,
} from '../../../src/testSupport/cctvPackFixture.mjs';

const MODOT_STREAM =
  'https://sfs03-traveler.modot.mo.gov/rtplive/MODOT_CAM_210/playlist.m3u8';
const OZARKS_STREAM =
  'https://s2.ozarkstrafficoneview.com/rtplive/CAM1045/playlist.m3u8';

/** One `StreamingCams2.json` row, shaped like the live feed. */
const liveRow = (overrides = {}) => ({
  location: '141 AT ASTRA WAY, MM 28.9',
  x: -90.4046,
  y: 38.4438,
  rtmp: null,
  html: MODOT_STREAM,
  err: false,
  ...overrides,
});

const ozarksRow = (overrides = {}) =>
  liveRow({
    location: 'Republic and Fremont',
    x: -93.2667,
    y: 37.1767,
    html: OZARKS_STREAM,
    ...overrides,
  });

/** One `snapshot.json` camera, shaped like the live feed. */
const stillRow = (overrides = {}) => ({
  id: 3,
  caption: 'I-44 @ Rolla Highway Patrol',
  url: '/traffic_camera_snapshots/I-44@RollaHighwayPatrol/I-44@RollaHighwayPatrol.jpg',
  location: { x: -91.788359, y: 37.954265 },
  ...overrides,
});

test('a MoDOT live row maps to an HLS source on its own stream host', () => {
  const source = missouriStreamToSource(liveRow());
  assert.equal(source.id, 'modot-cam-210');
  assert.equal(source.name, '141 AT ASTRA WAY, MM 28.9');
  assert.equal(source.provider, 'MoDOT');
  assert.equal(source.city, 'St. Louis');
  assert.equal(source.cityId, 'st-louis');
  assert.equal(source.lat, 38.4438);
  assert.equal(source.lon, -90.4046);
  assert.equal(source.feedType, 'hls');
  assert.equal(source.url, MODOT_STREAM);
  assert.equal(source.snapshotUrl, '');
  assert.equal(source.sourceKind, 'modot-traveler');
  assert.equal(source.headingConfidence, 'low');
  assert.ok(Number.isFinite(source.headingDeg));
  assert.equal(source.code, '141 AT ASTRA WAY, MM 28.9');
});

test('an Ozarks Traffic row is credited to Ozarks Traffic in Springfield', () => {
  const source = missouriStreamToSource(ozarksRow());
  assert.equal(source.id, 'ozarks-cam1045');
  assert.equal(source.provider, 'Ozarks Traffic');
  assert.equal(source.sourceKind, 'ozarks-traffic');
  assert.equal(source.cityId, 'springfield-mo');
  assert.equal(source.url, OZARKS_STREAM);
});

test('rows MoDOT flags as erroring are dropped', () => {
  assert.equal(missouriStreamToSource(liveRow({ err: true })), null);
  assert.ok(missouriStreamToSource(liveRow({ err: false })));
});

test('only HTTPS rtplive playlists on a known operator host are accepted', () => {
  assert.deepEqual(missouriStreamUrl(MODOT_STREAM), {
    url: MODOT_STREAM,
    operator: 'modot',
    key: 'MODOT_CAM_210',
  });
  assert.equal(
    missouriStreamUrl(
      'https://sfs03-traveler.modot.mo.gov:443/rtplive/MODOT_CAM_210/playlist.m3u8',
    ).url,
    MODOT_STREAM,
  );
  for (const rejected of [
    'http://sfs03-traveler.modot.mo.gov/rtplive/MODOT_CAM_210/playlist.m3u8',
    'https://sfs03-traveler.modot.mo.gov:8443/rtplive/MODOT_CAM_210/playlist.m3u8',
    'https://user:pass@sfs03-traveler.modot.mo.gov/rtplive/MODOT_CAM_210/playlist.m3u8',
    `${MODOT_STREAM}?redirect=https://evil.example`,
    `${MODOT_STREAM}#x`,
    'https://sfs03-traveler.modot.mo.gov.evil.example/rtplive/MODOT_CAM_210/playlist.m3u8',
    'https://evil-sfs03-traveler.modot.mo.gov/rtplive/MODOT_CAM_210/playlist.m3u8',
    'https://sfs3-traveler.modot.mo.gov/rtplive/MODOT_CAM_210/playlist.m3u8',
    'https://s2.ozarkstrafficoneview.com.evil.example/rtplive/CAM1/playlist.m3u8',
    'https://sfs03-traveler.modot.mo.gov/rtplive/../admin/playlist.m3u8',
    'https://sfs03-traveler.modot.mo.gov/rtplive/MODOT%2FCAM/playlist.m3u8',
    'https://sfs03-traveler.modot.mo.gov/rtplive/MODOT_CAM_210/chunklist.m3u8',
    'https://traveler.modot.org/tisvc/api/Tms/CameraStream/M029NBC-07-LQ',
    'not a url',
    null,
  ]) {
    assert.equal(missouriStreamUrl(rejected), null, String(rejected));
    assert.equal(
      missouriStreamToSource(liveRow({ html: rejected })),
      null,
      String(rejected),
    );
  }
});

test('rows outside Missouri or without coordinates are dropped', () => {
  assert.equal(missouriStreamToSource(liveRow({ x: -87.63, y: 41.88 })), null);
  assert.equal(missouriStreamToSource(liveRow({ x: 0, y: 0 })), null);
  assert.equal(missouriStreamToSource(liveRow({ x: null, y: null })), null);
  assert.equal(missouriStreamToSource(null), null);
  assert.equal(isLikelyMissouriCoordinate(38.627, -90.199), true);
  assert.equal(isLikelyMissouriCoordinate(39.11, -94.63), true);
  assert.equal(isLikelyMissouriCoordinate(41.88, -87.63), false);
  assert.equal(isLikelyMissouriCoordinate(NaN, -92), false);
});

test('a camera far from every metro is labelled Missouri', () => {
  assert.equal(missouriMetroFor(38.627, -90.199).cityId, 'st-louis');
  assert.equal(missouriMetroFor(39.11, -94.63).cityId, 'kansas-city');
  assert.equal(missouriMetroFor(36.758538, -90.407624), null);
  const source = missouriStreamToSource(
    liveRow({ x: -90.407624, y: 36.758538 }),
  );
  assert.equal(source.city, 'Missouri');
  assert.equal(source.cityId, 'missouri');
});

test('a still row maps to a pinned JPEG on the MoDOT snapshot directory', () => {
  const source = missouriSnapshotToSource(stillRow());
  const url = `${MISSOURI_SNAPSHOT_IMAGE_ORIGIN}I-44@RollaHighwayPatrol/I-44@RollaHighwayPatrol.jpg`;
  assert.equal(source.id, 'modot-still-3');
  assert.equal(source.name, 'I-44 @ Rolla Highway Patrol');
  assert.equal(source.provider, 'MoDOT');
  assert.equal(source.feedType, 'image');
  assert.equal(source.url, url);
  assert.equal(source.snapshotUrl, url);
  assert.equal(source.cityId, 'missouri');
});

test('still frames that leave the snapshot directory or are not JPEGs are dropped', () => {
  for (const url of [
    'https://evil.example/traffic_camera_snapshots/x/x.jpg',
    '//evil.example/traffic_camera_snapshots/x/x.jpg',
    'http://traveler.modot.org/traffic_camera_snapshots/x/x.jpg',
    '/traffic_camera_snapshots/../map/x.jpg',
    '/traffic_camera_snapshots/%2e%2e/map/x.jpg',
    '/traffic_camera_snapshots/x%2Fy.jpg',
    '/traffic_camera_snapshots_other/x/x.jpg',
    '/traffic_camera_snapshots/x/x.png',
    '',
  ]) {
    assert.equal(missouriSnapshotToSource(stillRow({ url })), null, url);
  }
  for (const id of [0, -1, 'abc', 1.5, null]) {
    assert.equal(missouriSnapshotToSource(stillRow({ id })), null, String(id));
  }
  assert.equal(
    missouriSnapshotToSource(stillRow({ location: { x: -87.63, y: 41.88 } })),
    null,
  );
});

test('the live loader reads the keyless catalog and collapses duplicates', async (t) => {
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requested.push([String(url), init.redirect]);
    return Response.json([
      liveRow(),
      ozarksRow(),
      ozarksRow({ location: 'Republic and Fremont (duplicate)' }),
      liveRow({ err: true, html: MODOT_STREAM.replace('210', '211') }),
      liveRow({
        html: 'https://traveler.modot.org/tisvc/api/Tms/CameraStream/M029NBC-07-LQ',
      }),
    ]);
  });
  const cameras = await loadMissouriStreamingCameras();
  assert.deepEqual(requested, [[MISSOURI_STREAMING_CAMERAS_URL, 'manual']]);
  assert.deepEqual(
    cameras.map((camera) => camera.id),
    ['modot-cam-210', 'ozarks-cam1045'],
  );
  assert.equal(cameras[1].name, 'Republic and Fremont');
});

test('the still loader reads the keyless catalog', async (t) => {
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requested.push([String(url), init.redirect]);
    return Response.json({ cameras: [stillRow(), stillRow({ id: 0 })] });
  });
  const cameras = await loadMissouriSnapshotCameras();
  assert.deepEqual(requested, [[MISSOURI_SNAPSHOT_CAMERAS_URL, 'manual']]);
  assert.deepEqual(
    cameras.map((camera) => camera.id),
    ['modot-still-3'],
  );
});

test('a live catalog failure yields no live cameras and releases the response', (t) =>
  expectUpstreamFailureEmpty(t, loadMissouriStreamingCameras));

test('a still catalog failure yields no still cameras and releases the response', (t) =>
  expectUpstreamFailureEmpty(t, loadMissouriSnapshotCameras));

test('the live catalog fetch refuses redirects and oversized bodies', (t) =>
  expectFetchRefusals(t, {
    load: loadMissouriStreamingCameras,
    url: MISSOURI_STREAMING_CAMERAS_URL,
    maxBytes: MISSOURI_STREAMING_MAX_CATALOG_BYTES,
    contentType: 'application/json',
    body: JSON.stringify([liveRow()]),
    firstChunk: '[',
  }));

test('the still catalog fetch refuses redirects and oversized bodies', (t) =>
  expectFetchRefusals(t, {
    load: loadMissouriSnapshotCameras,
    url: MISSOURI_SNAPSHOT_CAMERAS_URL,
    maxBytes: MISSOURI_SNAPSHOT_MAX_CATALOG_BYTES,
    contentType: 'application/json',
    body: JSON.stringify({ cameras: [stillRow()] }),
  }));

test('a bot-challenge HTML page instead of JSON yields an empty pack', async (t) => {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response('<html><script>challenge()</script></html>', {
        headers: { 'Content-Type': 'text/html' },
      }),
  );
  assert.deepEqual(await loadMissouriStreamingCameras(), []);
});

test('one failed catalog does not drop the other', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async (url) =>
    String(url) === MISSOURI_SNAPSHOT_CAMERAS_URL
      ? Response.json({ cameras: [stillRow()] })
      : new Response('down', { status: 503 }),
  );
  const cameras = await loadMissouriSources();
  assert.deepEqual(
    cameras.map((camera) => camera.id),
    ['modot-still-3'],
  );
});

test('a reduced pack cap keeps cameras nearest the metro anchors', async (t) => {
  t.mock.method(console, 'log', () => {});
  const saved = process.env.CCTV_MISSOURI_MAX_SOURCES;
  t.after(() => {
    if (saved === undefined) delete process.env.CCTV_MISSOURI_MAX_SOURCES;
    else process.env.CCTV_MISSOURI_MAX_SOURCES = saved;
  });
  process.env.CCTV_MISSOURI_MAX_SOURCES = '8';
  const rural = Array.from({ length: 6 }, (_, i) =>
    liveRow({
      location: `Rural ${i}`,
      x: -92.0,
      y: 36.6 + i * 0.01,
      html: MODOT_STREAM.replace('210', String(500 + i)),
    }),
  );
  const downtown = Array.from({ length: 6 }, (_, i) =>
    liveRow({
      location: `Downtown ${i}`,
      x: -90.199,
      y: 38.627 + i * 0.001,
      html: MODOT_STREAM.replace('210', String(600 + i)),
    }),
  );
  t.mock.method(globalThis, 'fetch', async (url) =>
    String(url) === MISSOURI_STREAMING_CAMERAS_URL
      ? Response.json([...rural, ...downtown])
      : Response.json({ cameras: [] }),
  );
  const cameras = await loadMissouriSources();
  assert.equal(cameras.length, 8);
  assert.deepEqual(
    cameras.slice(0, 6).map((camera) => camera.name.slice(0, 8)),
    Array(6).fill('Downtown'),
  );
});

const runCatalogWithMockedUpstreams = async (t) => {
  const requested = [];
  t.mock.restoreAll();
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async (url) => {
    const href = String(url);
    requested.push(href);
    if (href === MISSOURI_STREAMING_CAMERAS_URL)
      return Response.json([liveRow(), ozarksRow()]);
    if (href === MISSOURI_SNAPSHOT_CAMERAS_URL)
      return Response.json({ cameras: [stillRow()] });
    return Response.json([]);
  });
  const sources = await createCctvCatalog({ sourceRoot: '/nonexistent' })();
  return { requested, sources };
};

const MISSOURI_IDS = new Set([
  'modot-cam-210',
  'ozarks-cam1045',
  'modot-still-3',
]);

const withCleanEnv = async (fn) => {
  const saved = { ...process.env };
  try {
    delete process.env.CCTV_SOURCES_FILE;
    delete process.env.CCTV_SOURCES_JSON;
    await fn();
  } finally {
    for (const key of Object.keys(process.env)) {
      if (!(key in saved)) delete process.env[key];
    }
    Object.assign(process.env, saved);
  }
};

test('the Missouri lane is wired into the catalog and its loaders run', (t) =>
  withCleanEnv(async () => {
    process.env.CCTV_MISSOURI_ENABLED = '1';
    const { requested, sources } = await runCatalogWithMockedUpstreams(t);
    assert.ok(requested.includes(MISSOURI_STREAMING_CAMERAS_URL));
    assert.ok(requested.includes(MISSOURI_SNAPSHOT_CAMERAS_URL));
    assert.deepEqual(
      sources
        .filter((s) => MISSOURI_IDS.has(s.id))
        .map((s) => s.id)
        .sort(),
      [...MISSOURI_IDS].sort(),
    );
  }));

test('Missouri stays unloaded unless CCTV_MISSOURI_ENABLED=1', (t) =>
  withCleanEnv(async () => {
    for (const value of [undefined, '0', 'true']) {
      if (value === undefined) delete process.env.CCTV_MISSOURI_ENABLED;
      else process.env.CCTV_MISSOURI_ENABLED = value;
      const { requested, sources } = await runCatalogWithMockedUpstreams(t);
      assert.equal(
        requested.some((url) => url.startsWith('https://traveler.modot.org/')),
        false,
        `no MoDOT request with CCTV_MISSOURI_ENABLED=${value}`,
      );
      assert.deepEqual(
        sources.filter((s) => MISSOURI_IDS.has(s.id)),
        [],
      );
    }
  }));
