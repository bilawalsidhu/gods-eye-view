import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCctvCatalog } from './catalog.js';
import {
  CCTV_FRAME_MAX_BODY_BYTES,
  DEFAULT_USGS_HIVIS_MAX_SOURCES,
  USGS_HIVIS_CAMERAS_URL,
  USGS_HIVIS_MAX_CATALOG_BYTES,
} from './constants.js';
import { fetchCctvImageFromUpstream, fetchWithinHost } from './media.js';
import { loadUsgsHivisSources, usgsHivisCameraToSource } from './usgsHivis.js';
import {
  expectFetchRefusals,
  expectUpstreamFailureEmpty,
} from '../../../src/testSupport/cctvPackFixture.mjs';
import { mountCctvProvider } from '../../../src/testSupport/cctvProviderHarness.mjs';

/** Set (or, for `undefined`, delete) environment variables for one test. */
function withEnv(t, env) {
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

/** A JPEG: the SOI marker, a JFIF header and the EOI marker. */
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);

/** When the rows below were fetched from the live catalog. */
const NOW = Date.parse('2026-12-13T12:20:00Z');

/** Rows of `nims/v0/cameras` on 2026-12-13, with the fields the pack reads. */
const ILLINOIS = {
  camId: 'IL_Lick_Creek_near_Woodside',
  camName: 'Lick Creek near Woodside',
  camDesc: 'Lick Creek near Woodside, IL',
  lat: '39.71553889',
  lng: '-89.7024444',
  stateAbrv: 'IL',
  newestImageDT: '2026-12-13T12:15:01.000Z',
  hideCam: false,
};
const COLORADO = {
  camId: 'CO_White_River_below_Boise_Creek_near_Rangely',
  camName: 'White River below Boise Creek near Rangely',
  camDesc: 'White River below Boise Creek HIVIS Camera',
  lat: '40.17969335',
  lng: '-108.5653775',
  stateAbrv: 'CO',
  newestImageDT: '2026-12-13T12:15:22.000Z',
  hideCam: false,
};
/** Rows the pack leaves out: HIVIS hides the first, the rest show no frame. */
const HIDDEN = {
  camId: 'HI_Kilauea_KWcam',
  camName: 'Kilauea KWcam',
  lat: '19.407540',
  lng: '-155.291750',
  stateAbrv: 'HI',
  newestImageDT: '2026-12-13T12:20:02.000Z',
  hideCam: true,
};
const STALE = {
  camId: 'FL_Sand_Key',
  camName: 'Sand Key',
  camDesc: 'CoastCam - Sand Key, FL',
  lat: '27.93907',
  lng: '-82.83934',
  stateAbrv: 'FL',
  newestImageDT: '2026-08-03T23:00:02.000Z',
  hideCam: false,
};
const NO_IMAGE = {
  camId: 'WI_Swallow_Bay_Tributary_at_Lake_Redstone_near_La_Valle',
  camName: 'Swallow Bay Tributary at Lake Redstone near La Valle',
  lat: '43.619722',
  lng: '-90.073056',
  stateAbrv: 'WI',
  hideCam: false,
};

const FRAME_DIR = 'https://usgs-nims-images.s3.amazonaws.com/720/';

const jsonResponse = (body) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

test('a shown camera with a recent image maps to a still pinned to its newest 720 px frame', () => {
  const source = usgsHivisCameraToSource(ILLINOIS, NOW);
  assert.equal(source.id, 'usgs-hivis-IL_Lick_Creek_near_Woodside');
  assert.equal(source.name, 'Lick Creek near Woodside');
  assert.equal(source.city, 'IL, United States');
  assert.equal(source.cityId, 'usgs-hivis');
  assert.equal(source.provider, 'U.S. Geological Survey (HIVIS)');
  assert.equal(source.lat, 39.71553889);
  assert.equal(source.lon, -89.7024444);
  assert.equal(source.feedType, 'image');
  assert.equal(source.sourceKind, 'usgs-hivis');
  assert.match(source.license, /public domain/i);
  assert.equal(
    source.url,
    `${FRAME_DIR}IL_Lick_Creek_near_Woodside/IL_Lick_Creek_near_Woodside_newest.jpg`,
  );
  assert.equal(source.snapshotUrl, source.url);
  // The catalog gives no bearing: a stable, low-confidence pose.
  assert.equal(source.headingConfidence, 'low');
  assert.equal(source.headingDeg % 22.5, 0);
  assert.equal(
    source.headingDeg,
    usgsHivisCameraToSource({ ...ILLINOIS, camName: 'Renamed' }, NOW)
      .headingDeg,
  );
  assert.equal(source.code, 'LICK CREEK NEAR WOODSIDE');
});

test('hidden cameras and cameras with no image in the last 24 hours are left out', () => {
  assert.equal(usgsHivisCameraToSource(HIDDEN, NOW), null);
  assert.equal(usgsHivisCameraToSource(STALE, NOW), null);
  assert.equal(usgsHivisCameraToSource(NO_IMAGE, NOW), null);
  assert.equal(
    usgsHivisCameraToSource({ ...ILLINOIS, newestImageDT: 'yesterday' }, NOW),
    null,
  );
  // A daylight-only camera last shot yesterday afternoon is still shown.
  assert.ok(
    usgsHivisCameraToSource(
      { ...COLORADO, newestImageDT: '2026-12-12T22:45:00.000Z' },
      NOW,
    ),
  );
  assert.equal(
    usgsHivisCameraToSource(
      { ...COLORADO, newestImageDT: '2026-12-12T12:19:00.000Z' },
      NOW,
    ),
    null,
  );
});

test('a camera id that could leave its frame directory is refused', () => {
  for (const camId of [
    'NM_EAGLE_LAKE_(SOUTH_12)', // a real id: kept out rather than escaped
    '../IL_Lick_Creek_near_Woodside',
    'IL/Lick',
    'IL%2FLick',
    '.hidden',
    '',
    undefined,
    'x'.repeat(202),
  ]) {
    assert.equal(
      usgsHivisCameraToSource({ ...ILLINOIS, camId }, NOW),
      null,
      String(camId),
    );
  }
});

test('rows with an unusable point are dropped and a blank name falls back to the id', () => {
  for (const over of [
    { lat: '-032536655', lng: '-0.3252555' }, // a real test row
    { lat: undefined },
    { lng: '' },
    { lat: 'north' },
    { lat: '0', lng: '0' },
  ]) {
    assert.equal(
      usgsHivisCameraToSource({ ...ILLINOIS, ...over }, NOW),
      null,
      JSON.stringify(over),
    );
  }
  assert.equal(usgsHivisCameraToSource(null, NOW), null);
  assert.equal(usgsHivisCameraToSource({}, NOW), null);
  assert.equal(
    usgsHivisCameraToSource({ ...ILLINOIS, camName: '  ' }, NOW).name,
    'IL_Lick_Creek_near_Woodside',
  );
});

test('the loader makes one keyless request with redirects refused and spreads its cap across states', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  withEnv(t, { CCTV_USGS_HIVIS_MAX_SOURCES: '8' });
  // Ten Wisconsin cameras lead the list, as the dense state does in the live
  // catalog; the cap still keeps the Colorado and Illinois ones.
  const wisconsin = Array.from({ length: 10 }, (_, i) => ({
    ...NO_IMAGE,
    camId: `WI_Camera_${i}`,
    newestImageDT: '2026-12-13T12:00:00.000Z',
  }));
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    seen.push([String(url), init.redirect, init.headers]);
    return jsonResponse([
      ...wisconsin,
      HIDDEN,
      STALE,
      { ...COLORADO, camName: 'Old' },
      COLORADO,
      ILLINOIS,
    ]);
  });
  const sources = await loadUsgsHivisSources();
  assert.equal(seen.length, 1);
  assert.equal(seen[0][0], USGS_HIVIS_CAMERAS_URL);
  assert.equal(seen[0][1], 'manual');
  assert.equal(
    Object.keys(seen[0][2]).some((name) => /api.?key/i.test(name)),
    false,
  );
  assert.equal(sources.length, 8);
  assert.deepEqual(
    sources.slice(0, 3).map((source) => source.id),
    [
      'usgs-hivis-CO_White_River_below_Boise_Creek_near_Rangely',
      'usgs-hivis-IL_Lick_Creek_near_Woodside',
      'usgs-hivis-WI_Camera_0',
    ],
  );
  // A camera the catalog repeats keeps its last row.
  assert.equal(sources[0].name, COLORADO.camName);
});

test('the default cap is DEFAULT_USGS_HIVIS_MAX_SOURCES and the env cap is clamped to 8..1500', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  withEnv(t, { CCTV_USGS_HIVIS_MAX_SOURCES: undefined });
  const rows = Array.from({ length: 1600 }, (_, i) => ({
    ...ILLINOIS,
    camId: `IL_Camera_${i}`,
  }));
  t.mock.method(globalThis, 'fetch', async () => jsonResponse(rows));
  assert.equal(
    (await loadUsgsHivisSources()).length,
    DEFAULT_USGS_HIVIS_MAX_SOURCES,
  );
  for (const [value, expected] of [
    ['0', 8],
    ['3', 8],
    ['9000', 1500],
    ['abc', DEFAULT_USGS_HIVIS_MAX_SOURCES],
  ]) {
    process.env.CCTV_USGS_HIVIS_MAX_SOURCES = value;
    assert.equal((await loadUsgsHivisSources()).length, expected, value);
  }
});

test('the loader fails soft on HTTP errors, bad payloads and network errors', async (t) => {
  t.mock.method(console, 'log', () => {});
  await expectUpstreamFailureEmpty(t, loadUsgsHivisSources);
  for (const payload of [
    '{"message":"Unauthorized"}',
    '[]',
    'not json',
    JSON.stringify([HIDDEN, STALE, NO_IMAGE]),
  ]) {
    t.mock.restoreAll();
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'warn', () => {});
    t.mock.method(
      globalThis,
      'fetch',
      async () =>
        new Response(payload, {
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    assert.deepEqual(await loadUsgsHivisSources(), [], payload);
  }
});

test('the catalog fetch refuses redirects and oversized bodies', (t) =>
  expectFetchRefusals(t, {
    load: loadUsgsHivisSources,
    url: USGS_HIVIS_CAMERAS_URL,
    maxBytes: USGS_HIVIS_MAX_CATALOG_BYTES,
    contentType: 'application/json',
    body: JSON.stringify([ILLINOIS]),
    firstChunk: '[',
  }));

test('a redirect on the image bucket stays inside the 720 px directory', async () => {
  const frame = usgsHivisCameraToSource(ILLINOIS, NOW).url;
  const redirectTo = (location) => async (url) =>
    url === frame
      ? new Response(null, { status: 302, headers: { location } })
      : new Response('frame', { headers: { 'content-type': 'image/jpeg' } });
  for (const location of [
    'https://usgs-nims-images.s3.amazonaws.com/overlay/IL_Lick_Creek_near_Woodside/x.jpg',
    'https://usgs-nims-images.s3.amazonaws.com/other-bucket/x.jpg',
    'https://evil.example/720/x.jpg',
    'http://usgs-nims-images.s3.amazonaws.com/720/x.jpg',
  ])
    assert.equal(
      await fetchWithinHost(frame, {}, redirectTo(location)),
      null,
      location,
    );
  const followed = await fetchWithinHost(
    frame,
    {},
    redirectTo('/720/IL_Lick_Creek_near_Woodside/moved.jpg'),
  );
  assert.equal(await followed.text(), 'frame');
});

test('a frame is the JPEG the bucket serves, and a page or an oversized body is not', async () => {
  const frame = usgsHivisCameraToSource(ILLINOIS, NOW).url;
  const ok = await fetchCctvImageFromUpstream(frame, {
    fetchImpl: async () =>
      new Response(JPEG, { headers: { 'content-type': 'image/jpeg' } }),
  });
  assert.equal(ok.contentType, 'image/jpeg');
  assert.deepEqual(ok.body, JPEG);
  assert.equal(
    await fetchCctvImageFromUpstream(frame, {
      fetchImpl: async () =>
        new Response('<Error><Code>AccessDenied</Code></Error>', {
          headers: { 'content-type': 'application/xml' },
        }),
    }),
    null,
  );
  assert.equal(
    await fetchCctvImageFromUpstream(frame, {
      fetchImpl: async () =>
        new Response(JPEG, {
          headers: {
            'content-type': 'image/jpeg',
            'content-length': String(CCTV_FRAME_MAX_BODY_BYTES + 1),
          },
        }),
    }),
    null,
  );
});

test('the frame route serves the registered frame from the bucket', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const camera = usgsHivisCameraToSource(COLORADO, NOW);
  const requested = [];
  const app = mountCctvProvider(t, {
    cameras: [camera],
    fetch: async (url) => {
      requested.push(String(url));
      return new Response(JPEG, { headers: { 'content-type': 'image/jpeg' } });
    },
  });
  const frame = await app.call(`/frame/${camera.id}`);
  assert.equal(frame.headers['Content-Type'], 'image/jpeg');
  assert.equal(frame.headers['X-CCTV-Source'], 'upstream-image');
  assert.equal((await app.health(camera.id)).status, 'ok');
  assert.ok(requested.includes(camera.url), 'the registered URL is fetched');
});

test('CCTV catalog merges the USGS cameras and CCTV_USGS_HIVIS_ENABLED=0 skips the request', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const sourceRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'gev-cctv-catalog-usgs-hivis-'),
  );
  t.after(() => fs.rmSync(sourceRoot, { recursive: true, force: true }));
  withEnv(t, {
    CCTV_SOURCES_FILE: undefined,
    CCTV_SOURCES_JSON: undefined,
    CCTV_FORCE_AUSTIN: undefined,
    CCTV_MONTE_HERMOSO_ENABLED: '0',
    CCTV_PREFER_AUSTIN: undefined,
    CCTV_MAX_SOURCES: undefined,
    CCTV_CALTRANS_DISTRICTS: undefined,
    CCTV_TFL_ENABLED: undefined,
    CCTV_USGS_HIVIS_ENABLED: undefined,
    CCTV_USGS_HIVIS_MAX_SOURCES: undefined,
  });
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requested.push(String(url));
    if (String(url) !== USGS_HIVIS_CAMERAS_URL) {
      return new Response('unavailable', { status: 503 });
    }
    return jsonResponse([COLORADO]);
  });

  const sources = await createCctvCatalog({ sourceRoot })();
  assert.deepEqual(
    sources.map((source) => source.id),
    [usgsHivisCameraToSource(COLORADO, NOW).id],
  );

  process.env.CCTV_USGS_HIVIS_ENABLED = '0';
  requested.length = 0;
  assert.deepEqual(await createCctvCatalog({ sourceRoot })(), []);
  assert.ok(requested.length > 0, 'the other live packs still load');
  assert.equal(requested.includes(USGS_HIVIS_CAMERAS_URL), false);
});
