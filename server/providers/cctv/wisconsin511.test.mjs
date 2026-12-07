import assert from 'node:assert/strict';
import test from 'node:test';

import { createCctvCatalog } from './catalog.js';
import {
  _resetWisconsinKeyWarningForTest,
  loadWisconsinSourcesFromOpenData,
  normalizeWisconsinCctvUrl,
} from './wisconsin511.js';

// Shaped like a CARS/511 /api/v2/get/cameras row (the Ontario 511 fixture
// shape). Field names for 511WI are unverified until a real key is available.
const ROW = {
  Id: '7',
  Latitude: 43.0389,
  Longitude: -87.9065,
  Location: 'I-94 at 35th St',
  Roadway: 'I-94',
  Direction: 'Eastbound',
  Views: [
    {
      Status: 'Enabled',
      Url: 'https://511wi.gov/map/Cctv/701',
      Description: 'Eastbound',
    },
  ],
};

function captureConsole(t) {
  const lines = [];
  const capture = (...args) => lines.push(args.join(' '));
  t.mock.method(console, 'warn', capture);
  t.mock.method(console, 'log', capture);
  return lines;
}

test.beforeEach(() => _resetWisconsinKeyWarningForTest());

test('without WISCONSIN_511_API_KEY the pack makes no request and logs once', async (t) => {
  const lines = captureConsole(t);
  let fetches = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    fetches += 1;
    return Response.json([ROW]);
  });
  assert.deepEqual(await loadWisconsinSourcesFromOpenData({}, {}), []);
  assert.deepEqual(
    await loadWisconsinSourcesFromOpenData({}, { WISCONSIN_511_API_KEY: '  ' }),
    [],
  );
  assert.equal(fetches, 0);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /WISCONSIN_511_API_KEY/);
});

test('with a key the catalog is requested once with it and parsed', async (t) => {
  const lines = captureConsole(t);
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requested.push(String(url));
    return Response.json([ROW]);
  });
  const cameras = await loadWisconsinSourcesFromOpenData(
    {},
    { WISCONSIN_511_API_KEY: ' test-key ' },
  );
  assert.equal(requested.length, 1, 'one call per refresh (10 calls/min cap)');
  const url = new URL(requested[0]);
  assert.equal(url.protocol, 'https:');
  assert.equal(url.host, '511wi.gov');
  assert.equal(url.pathname, '/api/v2/get/cameras');
  assert.equal(url.searchParams.get('key'), 'test-key');
  assert.equal(url.searchParams.get('format'), 'json');
  assert.equal(cameras.length, 1);
  assert.equal(cameras[0].id, 'wi-7');
  assert.equal(cameras[0].cityId, 'wisconsin');
  assert.equal(cameras[0].provider, 'Wisconsin 511');
  assert.equal(cameras[0].feedType, 'image');
  assert.equal(cameras[0].url, 'https://511wi.gov/map/Cctv/701');
  assert.equal(cameras[0].snapshotUrl, 'https://511wi.gov/map/Cctv/701');
  assert.equal(cameras[0].headingConfidence, 'high');
  // The key is added at fetch time and must not reach records or logs.
  assert.doesNotMatch(JSON.stringify(cameras), /test-key/);
  assert.doesNotMatch(lines.join('\n'), /test-key/);
});

test('the frame URL canonicaliser accepts only https://511wi.gov/map/Cctv/<id>', () => {
  assert.equal(
    normalizeWisconsinCctvUrl('https://511wi.gov/map/Cctv/1'),
    'https://511wi.gov/map/Cctv/1',
  );
  assert.equal(
    normalizeWisconsinCctvUrl('https://511WI.gov/map/Cctv/A_b-1.2?x=1#y'),
    'https://511wi.gov/map/Cctv/A_b-1.2',
  );
  for (const bad of [
    'http://511wi.gov/map/Cctv/1',
    'https://511on.ca/map/Cctv/1',
    'https://www.511wi.gov/map/Cctv/1',
    'https://cdn.traveliq.co/map/Cctv/1',
    'https://511wi.gov.evil.example/map/Cctv/1',
    'https://evil.example/511wi.gov/map/Cctv/1',
    'https://user:pw@511wi.gov/map/Cctv/1',
    'https://511wi.gov:8443/map/Cctv/1',
    'https://511wi.gov/map/Cctv/',
    'https://511wi.gov/map/Cctv/1/2',
    'https://511wi.gov/map/Cctv/..%2fsecret',
    'https://511wi.gov/other/Cctv/1',
    'https://511wi.gov/api/v2/get/cameras?key=k',
    '//511wi.gov/map/Cctv/1',
    'not a url',
    '',
    null,
  ]) {
    assert.equal(normalizeWisconsinCctvUrl(bad), '', `rejects ${bad}`);
  }
});

test('rows with an off-host view, disabled view, bad coords or no id are dropped', async (t) => {
  captureConsole(t);
  const rows = [
    { ...ROW, Id: '1' },
    {
      ...ROW,
      Id: '2',
      Views: [{ ...ROW.Views[0], Url: 'https://evil.example/map/Cctv/9' }],
    },
    { ...ROW, Id: '3', Views: [{ ...ROW.Views[0], Status: 'Disabled' }] },
    { ...ROW, Id: '4', Latitude: 43.65, Longitude: -79.38 }, // Toronto
    { ...ROW, Id: '' },
    { ...ROW, Id: '6', Latitude: 'x' },
  ];
  t.mock.method(globalThis, 'fetch', async () => Response.json(rows));
  const cameras = await loadWisconsinSourcesFromOpenData(
    {},
    { WISCONSIN_511_API_KEY: 'k' },
  );
  assert.deepEqual(
    cameras.map((c) => c.id),
    ['wi-1'],
  );
});

test('duplicates collapse and the source cap is read from the same environment', async (t) => {
  captureConsole(t);
  const rows = Array.from({ length: 12 }, (_, i) => ({
    ...ROW,
    Id: String(100 + i),
    Latitude: ROW.Latitude + i * 0.01,
    Views: [{ ...ROW.Views[0], Url: `https://511wi.gov/map/Cctv/${100 + i}` }],
  }));
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json([...rows, rows[0]]),
  );
  const cameras = await loadWisconsinSourcesFromOpenData(
    {},
    { WISCONSIN_511_API_KEY: 'test-key', CCTV_WISCONSIN_MAX_SOURCES: '8' },
  );
  assert.equal(cameras.length, 8);
  assert.equal(new Set(cameras.map((c) => c.id)).size, 8);
});

for (const status of [400, 401, 403]) {
  test(`a ${status} points at the key by name, never by value`, async (t) => {
    const lines = captureConsole(t);
    t.mock.method(globalThis, 'fetch', async () =>
      Response.json({ Message: 'Invalid Key' }, { status }),
    );
    const cameras = await loadWisconsinSourcesFromOpenData(
      {},
      { WISCONSIN_511_API_KEY: 'secret-key-value' },
    );
    assert.deepEqual(cameras, []);
    assert.match(
      lines.join('\n'),
      new RegExp(`failed: ${status} \\(check WISCONSIN_511_API_KEY\\)`),
    );
    assert.doesNotMatch(lines.join('\n'), /secret-key-value/);
  });
}

for (const status of [429, 500, 503]) {
  test(`a ${status} is reported without blaming the key`, async (t) => {
    const lines = captureConsole(t);
    t.mock.method(globalThis, 'fetch', async () =>
      Response.json({}, { status }),
    );
    const cameras = await loadWisconsinSourcesFromOpenData(
      {},
      { WISCONSIN_511_API_KEY: 'secret-key-value' },
    );
    assert.deepEqual(cameras, []);
    assert.deepEqual(lines, [
      `[CCTV] Wisconsin 511 camera download failed: ${status}`,
    ]);
  });
}

for (const failure of ['transport', 'invalid-json']) {
  test(`${failure} failures cannot log reflected keys or request URLs`, async (t) => {
    const lines = captureConsole(t);
    const key = 'synthetic secret&/=%value';
    t.mock.method(globalThis, 'fetch', async (url) => {
      if (failure === 'transport')
        throw new Error(`request failed: ${url} ${key}`);
      return new Response(`not JSON: ${url} ${key}`);
    });
    assert.deepEqual(
      await loadWisconsinSourcesFromOpenData(
        {},
        { WISCONSIN_511_API_KEY: key },
      ),
      [],
    );
    assert.equal(lines.length, 1);
    assert.match(lines[0], /Wisconsin 511 camera download error/);
    assert.equal(lines[0].includes('synthetic'), false);
    assert.equal(lines[0].includes('https://'), false);
  });
}

test('the key is URL-encoded and credential-bearing redirects are refused', async (t) => {
  const lines = captureConsole(t);
  const key = 'synthetic &/=% value';
  let request;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    request = { url: new URL(url), init };
    return Response.json([ROW]);
  });
  const cameras = await loadWisconsinSourcesFromOpenData(
    {},
    { WISCONSIN_511_API_KEY: key },
  );
  assert.equal(request.url.searchParams.get('key'), key);
  assert.equal(request.init.redirect, 'error');
  assert.equal(JSON.stringify(cameras).includes('synthetic'), false);
  assert.equal(lines.join(' ').includes('synthetic'), false);
});

test('a refused redirect and a system code are named without the request text', async (t) => {
  const lines = captureConsole(t);
  const key = 'synthetic-secret';
  const failures = [
    new TypeError('fetch failed', { cause: new Error('unexpected redirect') }),
    new TypeError('fetch failed', {
      cause: Object.assign(new Error(`getaddrinfo ENOTFOUND ${key}`), {
        code: 'ENOTFOUND',
      }),
    }),
  ];
  t.mock.method(globalThis, 'fetch', async () => {
    throw failures.shift();
  });
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(
      await loadWisconsinSourcesFromOpenData(
        {},
        { WISCONSIN_511_API_KEY: key },
      ),
      [],
    );
  }
  assert.deepEqual(lines, [
    '[CCTV] Wisconsin 511 camera download error (TypeError, redirect refused)',
    '[CCTV] Wisconsin 511 camera download error (TypeError ENOTFOUND)',
  ]);
});

test('an error response body is released', async (t) => {
  captureConsole(t);
  let cancelled = false;
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        new ReadableStream({
          cancel() {
            cancelled = true;
          },
        }),
        { status: 503 },
      ),
  );
  assert.deepEqual(
    await loadWisconsinSourcesFromOpenData({}, { WISCONSIN_511_API_KEY: 'k' }),
    [],
  );
  assert.equal(cancelled, true);
});

/** One catalog refresh with every upstream mocked; returns the URLs requested. */
const runCatalog = async (t) => {
  const requested = [];
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async (url) => {
    const href = String(url);
    requested.push(href);
    if (href.startsWith('https://511wi.gov/api/v2/get/cameras'))
      return Response.json([ROW]);
    return Response.json([]);
  });
  const sources = await createCctvCatalog({ sourceRoot: '/nonexistent' })();
  return { requested, sources };
};

const restoreEnv = (saved) => {
  for (const key of Object.keys(process.env)) {
    if (!(key in saved)) delete process.env[key];
  }
  Object.assign(process.env, saved);
};

test('with a key and no flag set the Wisconsin lane is wired into the catalog', async (t) => {
  const saved = { ...process.env };
  try {
    delete process.env.CCTV_SOURCES_FILE;
    delete process.env.CCTV_SOURCES_JSON;
    delete process.env.CCTV_WISCONSIN_ENABLED;
    process.env.WISCONSIN_511_API_KEY = 'test-key';
    const { requested, sources } = await runCatalog(t);
    assert.equal(
      requested.filter((h) => h.startsWith('https://511wi.gov/')).length,
      1,
    );
    assert.deepEqual(
      sources.filter((s) => s.cityId === 'wisconsin').map((s) => s.id),
      ['wi-7'],
    );
  } finally {
    restoreEnv(saved);
  }
});

test('the Wisconsin lane makes no request without WISCONSIN_511_API_KEY', async (t) => {
  const saved = { ...process.env };
  try {
    delete process.env.CCTV_SOURCES_FILE;
    delete process.env.CCTV_SOURCES_JSON;
    delete process.env.CCTV_WISCONSIN_ENABLED;
    delete process.env.WISCONSIN_511_API_KEY;
    const { requested, sources } = await runCatalog(t);
    assert.equal(
      requested.some((h) => h.includes('511wi.gov')),
      false,
      'a keyless lane never reaches 511wi.gov',
    );
    assert.deepEqual(
      sources.filter((s) => s.cityId === 'wisconsin'),
      [],
    );
  } finally {
    restoreEnv(saved);
  }
});

test('CCTV_WISCONSIN_ENABLED=0 turns the Wisconsin lane off even with a key', async (t) => {
  const saved = { ...process.env };
  try {
    delete process.env.CCTV_SOURCES_FILE;
    delete process.env.CCTV_SOURCES_JSON;
    process.env.CCTV_WISCONSIN_ENABLED = '0';
    process.env.WISCONSIN_511_API_KEY = 'test-key';
    const { requested, sources } = await runCatalog(t);
    assert.equal(
      requested.some((h) => h.includes('511wi.gov')),
      false,
      'the switched-off lane never reaches 511wi.gov, even with a key set',
    );
    assert.deepEqual(
      sources.filter((s) => s.cityId === 'wisconsin'),
      [],
    );
  } finally {
    restoreEnv(saved);
  }
});
