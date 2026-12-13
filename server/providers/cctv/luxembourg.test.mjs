import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCctvCatalog } from './catalog.js';
import {
  CCTV_FRAME_MAX_BODY_BYTES,
  DEFAULT_LUXEMBOURG_MAX_SOURCES,
  LUXEMBOURG_CAMERAS_URL,
  LUXEMBOURG_IMAGE_ORIGIN,
  LUXEMBOURG_MAX_CATALOG_BYTES,
} from './constants.js';
import { fetchCctvImageFromUpstream, fetchWithinHost } from './media.js';
import { isLikelyLuxembourgCoordinate } from './normalize.js';
import {
  loadLuxembourgSources,
  luxembourgCameraToSource,
  parseLuxembourgKml,
} from './luxembourg.js';
import {
  expectFetchRefusals,
  expectUpstreamFailureEmpty,
} from '../../../src/testSupport/cctvPackFixture.mjs';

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

/** Any other JPEG: the SOI marker, a JFIF header and the EOI marker. */
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);

/** One placemark shaped like the live KML, style block included. */
const placemark = ({
  id = '3',
  name = 'A6 - Camera 3',
  coordinates = '5.921276000000001,49.63694099999999,0',
} = {}) => `
            <Placemark id="camera_${id}">
                <name>${name}</name>
                <description><![CDATA[<iframe class="cam-frame" src="https://www.cita.lu/webcam/map/${id}" height="245" width="270" scrolling="no" ></iframe>]]>
                </description>
                <styleUrl>#camera</styleUrl>
                <Style>
                    <IconStyle>
                        <Icon>
                            <href>https://www.cita.lu/images/kml/cams/cctv_185.png</href>
                        </Icon>
                    </IconStyle>
                </Style>
                <Point>
                    <coordinates>${coordinates}</coordinates>
                </Point>
            </Placemark>`;

const kml = (...placemarks) => `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
    <Document>
        <name>cita_cameras</name>
        <Folder>
            <name>Cameras</name>
            <description>tous les caméras sur www.cita.lu</description>${placemarks.join('')}
        </Folder>
    </Document>
</kml>`;

const kmlResponse = (body) =>
  new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'application/vnd.google-earth.kml+xml' },
  });

test('a CITA placemark maps to a source on the pinned frame directory', () => {
  const [row] = parseLuxembourgKml(kml(placemark()));
  const source = luxembourgCameraToSource(row);
  assert.equal(source.id, 'lu-cita-3');
  assert.equal(source.name, 'A6 - Camera 3');
  assert.equal(source.city, 'Luxembourg');
  assert.equal(source.cityId, 'luxembourg');
  assert.equal(source.provider, 'CITA (Administration des ponts et chaussées)');
  // KML orders a point as lon,lat,alt.
  assert.equal(source.lon, 5.921276000000001);
  assert.equal(source.lat, 49.63694099999999);
  assert.equal(source.feedType, 'image');
  assert.equal(source.sourceKind, 'luxembourg-cita');
  assert.equal(source.code, 'A6 - CAMERA 3');
  assert.match(source.license, /CC0/);
  assert.equal(source.url, `${LUXEMBOURG_IMAGE_ORIGIN}cccam_3.jpg`);
  assert.equal(source.snapshotUrl, source.url);
  // The list names no facing, so the pose is the low-confidence id hash.
  assert.equal(source.headingConfidence, 'low');
  assert.equal(source.headingDeg % 22.5, 0);
  assert.equal(
    source.headingDeg,
    luxembourgCameraToSource({ ...row, name: 'Renamed' }).headingDeg,
    'the fallback depends on the id, not on the text',
  );
});

test('only camera placemarks are read, with their own name and point', () => {
  const rows = parseLuxembourgKml(
    kml(
      placemark({ id: '3' }),
      placemark({
        id: '6006',
        name: 'A6 - Camera 6006',
        coordinates: '5.96,49.63,0',
      }),
    ).replace(
      '<Folder>',
      '<Placemark id="tunnel_1"><name>Tunnel</name><Point><coordinates>6,49.6,0</coordinates></Point></Placemark><Folder>',
    ),
  );
  assert.deepEqual(
    rows.map((row) => [row.id, row.name, row.coordinates]),
    [
      ['3', 'A6 - Camera 3', '5.921276000000001,49.63694099999999,0'],
      ['6006', 'A6 - Camera 6006', '5.96,49.63,0'],
    ],
  );
  assert.deepEqual(parseLuxembourgKml(''), []);
  assert.deepEqual(parseLuxembourgKml(null), []);
  assert.deepEqual(parseLuxembourgKml('<html>not kml</html>'), []);
});

test('the label decodes entities and falls back to the camera id', () => {
  const label = (name) =>
    luxembourgCameraToSource({ id: '12', name, coordinates: '6.1,49.6,0' })
      .name;
  assert.equal(label('A3 &amp; A4 - Camera&#32;12'), 'A3 & A4 - Camera 12');
  assert.equal(label('  A1   -  Camera 12 '), 'A1 - Camera 12');
  assert.equal(label(''), 'CITA camera 12');
  assert.equal(label(undefined), 'CITA camera 12');
});

test('rows with an unusable id, point or place are dropped', () => {
  const good = { id: '3', name: 'A6 - Camera 3', coordinates: '5.92,49.64,0' };
  assert.ok(luxembourgCameraToSource(good));
  const bad = [
    { id: '' },
    { id: '0' },
    { id: '03' },
    { id: '-3' },
    { id: '3a' },
    { id: '3/../4' },
    { id: '3%2f4' },
    { id: '1234567' },
    { id: undefined },
    { coordinates: '' },
    { coordinates: undefined },
    { coordinates: '5.92' },
    { coordinates: '5.92,' },
    { coordinates: ',49.64,0' },
    { coordinates: '5.92,49.64,0,1' },
    { coordinates: 'abc,def,0' },
    { coordinates: '0,0,0' }, // the null island
    { coordinates: '49.64,5.92,0' }, // latitude and longitude swapped
    { coordinates: '2.35,48.85,0' }, // Paris
    { coordinates: '6.13,50.5,0' }, // north of the country
  ];
  for (const over of bad) {
    assert.equal(
      luxembourgCameraToSource({ ...good, ...over }),
      null,
      JSON.stringify(over),
    );
  }
  assert.equal(luxembourgCameraToSource(null), null);
  assert.equal(luxembourgCameraToSource({}), null);
  // A point with no altitude is still a point.
  assert.ok(luxembourgCameraToSource({ ...good, coordinates: '5.92,49.64' }));
  assert.equal(isLikelyLuxembourgCoordinate(49.6116, 6.1319), true);
  assert.equal(isLikelyLuxembourgCoordinate(49.8, 6.5), true);
  assert.equal(isLikelyLuxembourgCoordinate(49.3, 6.1), false);
});

test('the loader reads the list with redirects refused and keeps the nearest cameras', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  withEnv(t, { CCTV_LUXEMBOURG_MAX_SOURCES: '8' });
  const far = Array.from({ length: 12 }, (_, i) =>
    placemark({
      id: String(100 + i),
      name: `A7 - Camera ${100 + i}`,
      coordinates: `6.${100 + i},49.82,0`,
    }),
  );
  // Luxembourg City comes last in the list but first in the priority order.
  // A camera the list repeats keeps its last row, as the other packs do.
  const body = kml(
    ...far,
    placemark({ id: '3', name: 'Old', coordinates: '6.1319,49.6116,0' }),
    placemark({
      id: '3',
      name: 'A6 - Camera 3',
      coordinates: '6.1319,49.6116,0',
    }),
  );
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    seen.push([String(url), init.redirect]);
    return kmlResponse(body);
  });
  const sources = await loadLuxembourgSources();
  assert.deepEqual(seen, [[LUXEMBOURG_CAMERAS_URL, 'manual']]);
  assert.equal(sources.length, 8);
  assert.equal(sources[0].id, 'lu-cita-3');
  assert.equal(sources[0].name, 'A6 - Camera 3');
  assert.equal(
    new Set(sources.map((source) => source.id)).size,
    sources.length,
    'a camera the list repeats collapses to one',
  );
  assert.equal(sources.available, 13);
});

test('the default cap is DEFAULT_LUXEMBOURG_MAX_SOURCES and the env cap is clamped to 8..300', async (t) => {
  t.mock.method(console, 'log', () => {});
  withEnv(t, { CCTV_LUXEMBOURG_MAX_SOURCES: undefined });
  const body = kml(
    ...Array.from({ length: 320 }, (_, i) =>
      placemark({ id: String(i + 1), name: `A1 - Camera ${i + 1}` }),
    ),
  );
  t.mock.method(globalThis, 'fetch', async () => kmlResponse(body));
  assert.equal(
    (await loadLuxembourgSources()).length,
    DEFAULT_LUXEMBOURG_MAX_SOURCES,
  );
  for (const [value, expected] of [
    ['0', 8],
    ['3', 8],
    ['1000', 300],
    ['abc', DEFAULT_LUXEMBOURG_MAX_SOURCES],
  ]) {
    process.env.CCTV_LUXEMBOURG_MAX_SOURCES = value;
    assert.equal((await loadLuxembourgSources()).length, expected, value);
  }
});

test('the loader fails soft on HTTP errors, bad payloads and network errors', async (t) => {
  t.mock.method(console, 'log', () => {});
  await expectUpstreamFailureEmpty(t, loadLuxembourgSources);
  t.mock.restoreAll();
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  for (const payload of ['<html>maintenance</html>', kml(), '{"rows":[]}']) {
    t.mock.method(globalThis, 'fetch', async () => kmlResponse(payload));
    assert.deepEqual(await loadLuxembourgSources(), [], payload);
    t.mock.restoreAll();
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'warn', () => {});
  }
});

test('the catalog fetch refuses redirects and oversized bodies', (t) =>
  expectFetchRefusals(t, {
    load: loadLuxembourgSources,
    url: LUXEMBOURG_CAMERAS_URL,
    maxBytes: LUXEMBOURG_MAX_CATALOG_BYTES,
    contentType: 'application/vnd.google-earth.kml+xml',
    body: kml(placemark()),
    firstChunk: '<kml>',
  }));

test('a redirect on the frame host stays inside info_trafic/cameras/images/', async () => {
  const frame = `${LUXEMBOURG_IMAGE_ORIGIN}cccam_3.jpg`;
  const redirectTo = (location) => async (url) =>
    url === frame
      ? new Response(null, { status: 302, headers: { location } })
      : new Response('frame', { headers: { 'content-type': 'image/jpeg' } });
  for (const location of [
    '/info_trafic/datex/situationrecord',
    '/info_trafic/cameras/images/../../datex/x.jpg',
    '/webcam/map/3',
    '/',
  ])
    assert.equal(
      await fetchWithinHost(frame, {}, redirectTo(location)),
      null,
      location,
    );
  const followed = await fetchWithinHost(
    frame,
    {},
    redirectTo('/info_trafic/cameras/images/cccam_3b.jpg'),
  );
  assert.equal(await followed.text(), 'frame');
});

test('a frame is the JPEG CITA serves, and an oversized body is refused', async () => {
  const url = `${LUXEMBOURG_IMAGE_ORIGIN}cccam_3.jpg`;
  const ok = await fetchCctvImageFromUpstream(url, {
    fetchImpl: async () =>
      new Response(JPEG, { headers: { 'content-type': 'image/jpeg' } }),
  });
  assert.equal(ok.contentType, 'image/jpeg');
  assert.deepEqual(ok.body, JPEG);
  // A page where a frame should be is not a frame.
  assert.equal(
    await fetchCctvImageFromUpstream(url, {
      fetchImpl: async () =>
        new Response('<html></html>', {
          headers: { 'content-type': 'text/html; charset=UTF-8' },
        }),
    }),
    null,
  );
  assert.equal(
    await fetchCctvImageFromUpstream(url, {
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

test('CCTV catalog merges Luxembourg cameras and CCTV_LUXEMBOURG_ENABLED=0 skips the request', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const sourceRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'gev-cctv-catalog-luxembourg-'),
  );
  t.after(() => fs.rmSync(sourceRoot, { recursive: true, force: true }));
  withEnv(t, {
    CCTV_SOURCES_FILE: undefined,
    CCTV_SOURCES_JSON: undefined,
    CCTV_FORCE_AUSTIN: undefined,
    CCTV_PREFER_AUSTIN: undefined,
    CCTV_MAX_SOURCES: undefined,
    CCTV_CALTRANS_DISTRICTS: undefined,
    CCTV_TFL_ENABLED: undefined,
    CCTV_LUXEMBOURG_ENABLED: undefined,
    CCTV_LUXEMBOURG_MAX_SOURCES: undefined,
  });
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requested.push([String(url), init.redirect]);
    if (String(url) !== LUXEMBOURG_CAMERAS_URL) {
      return new Response('unavailable', { status: 503 });
    }
    return kmlResponse(kml(placemark()));
  });

  const sources = await createCctvCatalog({ sourceRoot })();
  assert.deepEqual(
    sources.map((source) => source.id),
    ['lu-cita-3'],
  );

  process.env.CCTV_LUXEMBOURG_ENABLED = '0';
  requested.length = 0;
  assert.deepEqual(await createCctvCatalog({ sourceRoot })(), []);
  assert.ok(requested.length > 0, 'the other live packs still load');
  assert.equal(
    requested.some(([url]) => url === LUXEMBOURG_CAMERAS_URL),
    false,
    'a disabled pack makes no request',
  );
});
