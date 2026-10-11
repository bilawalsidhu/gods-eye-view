import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  alaskaSiteToSources,
  coloradoCameraToSource,
  loadAlaskaSourcesFromOpenData,
  loadColoradoSourcesFromOpenData,
  normalizeColoradoImageUrl,
} from '../../server/providers/cctv/sources.js';
import {
  ALASKA_511_CAMERAS_URL,
  ALASKA_511_IMAGE_ORIGIN,
  ALASKA_511_PAGE_SIZE,
  COLORADO_CAMERAS_URL,
  COLORADO_IMAGE_ORIGIN,
} from '../../server/providers/cctv/constants.js';
import { createCctvCatalog } from '../../server/providers/cctv/catalog.js';

/** One COtrip camera, shaped like the live `cameras_v1` payload. */
const coloradoRow = (overrides = {}) => ({
  id: 14336,
  public: true,
  name: 'I-70 MP 227.00 EB : 0.9 miles W of 15th St in Georgetown',
  location: { latitude: 39.703969, longitude: -105.704145, routeId: 'I-70' },
  cameraOwner: { name: 'Colorado DOT' },
  views: [
    {
      type: 'WMP',
      url: 'https://publicstreamer4.cotrip.org:443/rtplive/070E22700CAM1RHS/playlist.m3u8',
      videoPreviewUrl:
        'https://cocam.carsprogram.org/Snapshots/070E22700CAM1RHS.flv.png',
    },
  ],
  active: true,
  ...overrides,
});

/** One Alaska 511 site, shaped like the live list payload. */
const alaskaRow = (overrides = {}) => ({
  id: 1,
  visible: true,
  roadway: 'Seward Highway',
  direction: 'Northbound',
  location: 'Seward Highway MP 78.9 / Portage Glacier Road (#0)',
  latLng: {
    geography: { wellKnownText: 'POINT (-148.975515 60.818883)' },
  },
  images: [{ id: 1, description: 'N/A', disabled: false, blocked: false }],
  ...overrides,
});

const withFetch = async (impl, run) => {
  const saved = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await run();
  } finally {
    globalThis.fetch = saved;
  }
};
const withEnv = async (values, run) => {
  const saved = {};
  for (const [key, value] of Object.entries(values)) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
};
const json = (value) =>
  new Response(JSON.stringify(value), {
    headers: { 'content-type': 'application/json' },
  });

test('a COtrip video camera registers its still on the pinned frame host', () => {
  const source = coloradoCameraToSource(coloradoRow());
  assert.equal(source.id, 'co-14336');
  assert.equal(source.cityId, 'colorado');
  assert.equal(source.provider, 'COtrip');
  assert.equal(source.feedType, 'image');
  assert.equal(
    source.url,
    'https://cocam.carsprogram.org/Snapshots/070E22700CAM1RHS.flv.png',
  );
  assert.equal(source.url, source.snapshotUrl);
  assert.ok(source.url.startsWith(`${COLORADO_IMAGE_ORIGIN}/`));
  // "EB" in the route name is an unambiguous travel direction.
  assert.equal(source.headingDeg, 90);
  assert.equal(source.headingConfidence, 'high');
});

test('a COtrip still-image view uses its own url and credits a partner owner', () => {
  const source = coloradoCameraToSource(
    coloradoRow({
      id: 20001,
      name: 'Founders Pkwy at Crowfoot Valley Rd',
      cameraOwner: { name: 'Douglas County' },
      views: [
        {
          type: 'STILL_IMAGE',
          url: 'https://cocam.carsprogram.org/Douglas/cam12.jpg',
        },
      ],
    }),
  );
  assert.equal(source.url, 'https://cocam.carsprogram.org/Douglas/cam12.jpg');
  assert.equal(source.provider, 'COtrip (Douglas County)');
  assert.equal(source.headingConfidence, 'low');
});

test('COtrip frames off the pinned host are refused', () => {
  for (const url of [
    'http://cocam.carsprogram.org/Snapshots/a.png',
    'https://cocam.carsprogram.org.evil.example/Snapshots/a.png',
    'https://user:pw@cocam.carsprogram.org/Snapshots/a.png',
    'https://cocam.carsprogram.org:8443/Snapshots/a.png',
    'https://cocam.carsprogram.org/Snapshots/a.png?next=https://evil.example',
    'https://websvc.coloradosprings.gov/live/TOC/cam1.jpg',
    'https://publicstreamer4.cotrip.org:443/rtplive/x/playlist.m3u8',
    '',
    null,
  ])
    assert.equal(normalizeColoradoImageUrl(url), null, String(url));
  assert.equal(
    coloradoCameraToSource(
      coloradoRow({
        views: [{ type: 'STILL_IMAGE', url: 'https://evil.example/a.jpg' }],
      }),
    ),
    null,
  );
});

test('COtrip rows that are inactive, private, malformed or out of state are dropped', () => {
  assert.equal(coloradoCameraToSource(coloradoRow({ active: false })), null);
  assert.equal(coloradoCameraToSource(coloradoRow({ public: false })), null);
  assert.equal(coloradoCameraToSource(coloradoRow({ id: 'abc' })), null);
  assert.equal(coloradoCameraToSource(coloradoRow({ views: [] })), null);
  // The live catalog carries at least one row far outside the state.
  assert.equal(
    coloradoCameraToSource(
      coloradoRow({ location: { latitude: 69.633287, longitude: -105 } }),
    ),
    null,
  );
  assert.equal(coloradoCameraToSource(null), null);
});

test('the Colorado loader fetches the fixed catalog, dedupes and honours its cap', async () => {
  const calls = [];
  const rows = [];
  for (let index = 0; index < 20; index++)
    rows.push(
      coloradoRow({
        id: 100 + index,
        location: { latitude: 39.7 + index * 0.01, longitude: -105 },
      }),
    );
  rows.push(coloradoRow({ id: 100 }));
  const sources = await withEnv({ CCTV_COLORADO_MAX_SOURCES: '10' }, () =>
    withFetch(
      async (url, init) => {
        calls.push({ url, init });
        return json(rows);
      },
      () => loadColoradoSourcesFromOpenData(),
    ),
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, COLORADO_CAMERAS_URL);
  assert.equal(calls[0].init.redirect, 'error');
  assert.equal(sources.length, 10);
  assert.equal(new Set(sources.map((source) => source.id)).size, 10);
});

test('the Colorado loader fails closed on an error status or a non-array body', async () => {
  assert.deepEqual(
    await withFetch(
      async () => new Response('nope', { status: 503 }),
      () => loadColoradoSourcesFromOpenData(),
    ),
    [],
  );
  assert.deepEqual(
    await withFetch(
      async () => json({ healthy: true }),
      () => loadColoradoSourcesFromOpenData(),
    ),
    [],
  );
  assert.deepEqual(
    await withFetch(
      async () => {
        throw new Error('offline');
      },
      () => loadColoradoSourcesFromOpenData(),
    ),
    [],
  );
});

test('an Alaska 511 single-view site maps to one camera with the site heading', () => {
  const [source, ...rest] = alaskaSiteToSources(alaskaRow());
  assert.equal(rest.length, 0);
  assert.equal(source.id, 'ak-1');
  assert.equal(source.name, 'Seward Highway MP 78.9 / Portage Glacier Road');
  assert.equal(source.cityId, 'alaska');
  assert.equal(source.provider, 'Alaska 511');
  assert.equal(source.lat, 60.818883);
  assert.equal(source.lon, -148.975515);
  assert.equal(source.url, `${ALASKA_511_IMAGE_ORIGIN}1`);
  assert.equal(source.url, 'https://511.alaska.gov/map/Cctv/1');
  assert.equal(source.headingDeg, 0);
  assert.equal(source.headingConfidence, 'high');
});

test('an Alaska 511 multi-view site fans out one camera per usable view', () => {
  const sources = alaskaSiteToSources(
    alaskaRow({
      direction: 'All Directions',
      images: [
        { id: 10, description: 'A -1' },
        { id: 11, description: 'A -2', disabled: true },
        { id: 12, description: 'A -3', blocked: true },
        { id: 13, description: 'Test data' },
        { id: '14/../../x', description: 'A -5' },
        { id: 15, description: 'A -6' },
      ],
    }),
  );
  assert.deepEqual(
    sources.map((source) => source.id),
    ['ak-10', 'ak-15'],
  );
  assert.deepEqual(
    sources.map((source) => source.name),
    [
      'Seward Highway MP 78.9 / Portage Glacier Road - View 1',
      'Seward Highway MP 78.9 / Portage Glacier Road - View 2',
    ],
  );
  for (const source of sources) {
    assert.equal(source.headingConfidence, 'low');
    assert.match(source.url, /^https:\/\/511\.alaska\.gov\/map\/Cctv\/\d+$/);
  }
});

test('Alaska 511 sites with unusable positions or visibility are dropped', () => {
  const at = (wellKnownText) =>
    alaskaSiteToSources(
      alaskaRow({ latLng: { geography: { wellKnownText } } }),
    );
  assert.deepEqual(at('POINT (-104.99 39.74)'), []);
  assert.deepEqual(at('POINT (abc def)'), []);
  assert.deepEqual(at('LINESTRING (-149 61, -150 62)'), []);
  assert.deepEqual(alaskaSiteToSources(alaskaRow({ latLng: null })), []);
  assert.deepEqual(alaskaSiteToSources(alaskaRow({ visible: false })), []);
  assert.deepEqual(alaskaSiteToSources(alaskaRow({ images: null })), []);
  assert.deepEqual(alaskaSiteToSources(null), []);
});

test('the Alaska loader pages the list until the reported total is covered', async () => {
  const site = (id) =>
    alaskaRow({ id, images: [{ id, description: 'N/A' }], direction: '' });
  const pages = [
    Array.from({ length: ALASKA_511_PAGE_SIZE }, (_, index) => site(index + 1)),
    Array.from({ length: 30 }, (_, index) => site(index + 101)),
  ];
  const calls = [];
  const sources = await withEnv({ CCTV_ALASKA_MAX_SOURCES: undefined }, () =>
    withFetch(
      async (url, init) => {
        calls.push({ url, init });
        return json({ recordsTotal: 130, data: pages[calls.length - 1] ?? [] });
      },
      () => loadAlaskaSourcesFromOpenData(),
    ),
  );
  assert.deepEqual(
    calls.map((call) => call.url),
    [ALASKA_511_CAMERAS_URL(0), ALASKA_511_CAMERAS_URL(ALASKA_511_PAGE_SIZE)],
  );
  assert.ok(calls.every((call) => call.init.redirect === 'error'));
  assert.ok(
    calls.every((call) => call.url.startsWith('https://511.alaska.gov/')),
  );
  assert.equal(sources.length, 130);
});

test('the Alaska loader yields an empty pack when the list changes shape', async () => {
  assert.deepEqual(
    await withFetch(
      async () => json({ unexpected: [] }),
      () => loadAlaskaSourcesFromOpenData(),
    ),
    [],
  );
  assert.deepEqual(
    await withFetch(
      async () => new Response('<Error/>', { status: 400 }),
      () => loadAlaskaSourcesFromOpenData(),
    ),
    [],
  );
});

test('both packs are registered and each has a working kill switch', async () => {
  const requested = [];
  const fetchImpl = async (url) => {
    requested.push(String(url));
    if (String(url) === COLORADO_CAMERAS_URL) return json([coloradoRow()]);
    if (String(url).startsWith('https://511.alaska.gov/'))
      return json({ recordsTotal: 1, data: [alaskaRow()] });
    return new Response('', { status: 503 });
  };
  const others = {
    CCTV_SOURCES_FILE: 'does-not-exist.json',
    CCTV_SOURCES_JSON: undefined,
    CCTV_FORCE_AUSTIN: '1',
    CCTV_CALTRANS_DISTRICTS: '',
    CCTV_TXDOT_DISTRICTS: '',
  };
  const packsOf = (sources) => new Set(sources.map((source) => source.pack));

  const enabled = await withEnv(
    { ...others, CCTV_COLORADO_ENABLED: undefined, CCTV_ALASKA_ENABLED: '1' },
    () => withFetch(fetchImpl, () => createCctvCatalog()()),
  );
  assert.ok(packsOf(enabled).has('colorado'));
  assert.ok(packsOf(enabled).has('alaska'));

  requested.length = 0;
  const disabled = await withEnv(
    { ...others, CCTV_COLORADO_ENABLED: '0', CCTV_ALASKA_ENABLED: '0' },
    () => withFetch(fetchImpl, () => createCctvCatalog()()),
  );
  assert.ok(!packsOf(disabled).has('colorado'));
  assert.ok(!packsOf(disabled).has('alaska'));
  assert.ok(!requested.includes(COLORADO_CAMERAS_URL));
  assert.ok(
    !requested.some((url) => url.startsWith('https://511.alaska.gov/')),
  );
});
