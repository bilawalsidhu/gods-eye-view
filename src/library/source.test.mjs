import test from 'node:test';
import assert from 'node:assert/strict';
import { createLibrarySource } from './source.js';
import { libraryEntry } from './catalog.js';
import { libraryViewBox, validateLibraryManifest } from './manifest.js';
import { libraryImagerySpec } from './layers.js';

const tiles = libraryEntry('usgs-topo');
const view = libraryEntry('fema-usa-structures');
const entries = [tiles, view];

function serverSaying(rows, calls = []) {
  return async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith('/catalog'))
      return Response.json({ entries: rows });
    return Response.json({ features: [], truncated: false });
  };
}

test('the server can hide an entry and route a browser-direct one through itself', async () => {
  const source = createLibrarySource({
    entries,
    storage: null,
    fetchImpl: serverSaying([
      { id: tiles.id, available: true, reason: null, fetch: 'proxied' },
      {
        id: view.id,
        available: false,
        reason: 'operator-disabled',
        listed: false,
      },
    ]),
  });
  assert.equal(source.tileTemplate(tiles), tiles.source.url);
  const { availability } = await source.getAvailability();
  assert.deepEqual(availability.get(view.id), {
    available: false,
    reason: 'operator-disabled',
    listed: false,
  });
  assert.equal(availability.get(tiles.id).available, true);
  assert.equal(
    source.tileTemplate(tiles),
    `/api/library/tile/${tiles.id}/{z}/{x}/{y}`,
  );
});

test('a routed view-bounded dataset asks the server for its snapped box, through the host fetch', async () => {
  const calls = [];
  const asked = [];
  const source = createLibrarySource({
    entries,
    storage: null,
    fetchImpl: serverSaying(
      [{ id: view.id, available: true, reason: null, fetch: 'proxied' }],
      calls,
    ),
    fetchData: async ({ entry, url }) => {
      asked.push({ entry: entry.id, url });
      return Response.json({ features: [], truncated: true });
    },
  });
  await source.getAvailability();
  const bbox = [-77.031, 38.889, -77.02, 38.9];
  const result = await source.loadDataset(view, { bbox });
  assert.equal(result.truncated, true);
  assert.deepEqual(asked, [
    {
      entry: view.id,
      url: `/api/library/data/${view.id}?bbox=${libraryViewBox(bbox).join(',')}`,
    },
  ]);
  // No box, nothing asked.
  assert.deepEqual(await source.loadDataset(view), {
    features: [],
    truncated: false,
  });
  assert.equal(asked.length, 1);
  assert.equal(calls.length, 1);
});

test("a host's tile fetch reaches the imagery spec, told the entry", async () => {
  const seen = [];
  const source = createLibrarySource({
    entries,
    storage: null,
    fetchTile: async ({ entry, url }) => {
      seen.push([entry.id, url]);
      return { missing: true };
    },
  });
  const spec = libraryImagerySpec(
    tiles,
    source.tileTemplate(tiles),
    source.tileFetch(tiles),
  );
  assert.deepEqual(await spec.fetchTile({ tile: {}, url: 'u' }), {
    missing: true,
  });
  assert.deepEqual(seen, [[tiles.id, 'u']]);
  assert.equal(
    'fetchTile' in libraryImagerySpec(tiles, tiles.source.url),
    false,
  );
  assert.equal(
    createLibrarySource({ entries, storage: null }).tileFetch(tiles),
    null,
  );
});

test('a browser-direct grid is fetched bare and loads as its grid', async () => {
  const { errors, entry: grid } = validateLibraryManifest({
    id: 'direct-grid',
    kind: 'dataset',
    family: 'weather',
    title: 'Direct grid',
    provider: 'Fixture',
    description: 'A grid fixture.',
    maintainer: 'test',
    coverage: { global: true },
    source: {
      format: 'grid',
      url: 'https://data.example.org/grid.json',
      fetch: 'browser-direct',
      maxBytes: 2048,
    },
    display: {
      threshold: 3,
      ramp: [
        { value: 3, color: '#2bd94f' },
        { value: 90, color: '#e8453c' },
      ],
    },
    licence: { name: 'Public domain', url: 'https://example.org/licence' },
    attribution: { text: 'Fixture' },
    status: 'community',
  });
  assert.deepEqual(errors, []);
  const calls = [];
  let body = JSON.stringify([
    [10, 50, 1],
    [11, 50, 7],
    [10, 51, 3],
    [11, 51, 0],
  ]);
  const source = createLibrarySource({
    entries: [grid],
    storage: null,
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      return new Response(body);
    },
  });
  const loaded = await source.loadDataset(grid);
  assert.equal(loaded.type, 'grid');
  assert.deepEqual(loaded.values, [3, 0, 1, 7]);
  assert.equal(loaded.above, 2);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://data.example.org/grid.json');
  assert.equal(calls[0].options.credentials, 'omit');
  assert.equal(calls[0].options.redirect, 'error');
  // Past maxBytes, the body is refused, not read in part.
  body = JSON.stringify(
    Array.from({ length: 400 }, (_, i) => [i % 20, Math.floor(i / 20), 5]),
  );
  assert.ok(body.length > 2048);
  await assert.rejects(source.loadDataset(grid), /too large/);
});

/** A browser-direct dataset entry of `format` with a `maxBytes` budget. */
function directDataset(format, maxBytes, extra = {}) {
  const { errors, entry } = validateLibraryManifest({
    id: `direct-${format}`,
    kind: 'dataset',
    family: 'events',
    title: `Direct ${format}`,
    provider: 'Fixture',
    description: 'A dataset fixture.',
    maintainer: 'test',
    coverage: { global: true },
    source: {
      format,
      url: `https://data.example.org/${format}`,
      fetch: 'browser-direct',
      maxBytes,
      ...extra,
    },
    display: { label: 'name' },
    licence: { name: 'Public domain', url: 'https://example.org/licence' },
    attribution: { text: 'Fixture' },
    status: 'community',
  });
  assert.deepEqual(errors, []);
  return entry;
}

/** A streamed body with no Content-Length, in the given byte chunks. */
function streamed(chunks, seen = {}) {
  let next = 0;
  return new Response(
    new ReadableStream({
      pull(controller) {
        if (next < chunks.length) controller.enqueue(chunks[next++]);
        else controller.close();
      },
      cancel() {
        seen.cancelled = true;
      },
    }),
  );
}

const utf8 = (text) => new TextEncoder().encode(text);
const names = (loaded) =>
  loaded.features.map((feature) => feature.properties.name);

test('a direct CSV body is decoded from its bytes: BOM dropped, split characters joined, bad bytes replaced', async () => {
  const entry = directDataset('csv', 1024);
  const body = utf8('\uFEFFname,lat,lon\r\n"Zürich, ""HB""",47.37,8.54\r\n');
  // Split inside the BOM and inside the two-byte "ü".
  const cut = [2, 7, body.indexOf(0xc3) + 1];
  const chunks = [];
  let from = 0;
  for (const at of [...cut, body.length]) {
    chunks.push(body.slice(from, at));
    from = at;
  }
  const bad = new Uint8Array([
    ...utf8('name,lat,lon\nA'),
    0xff,
    0xc3,
    ...utf8(',1,2\n'),
  ]);
  const bodies = [streamed(chunks), streamed([bad])];
  const source = createLibrarySource({
    entries: [entry],
    storage: null,
    fetchImpl: async () => bodies.shift(),
  });
  assert.deepEqual(names(await source.loadDataset(entry)), ['Zürich, "HB"']);
  assert.deepEqual(names(await source.loadDataset(entry)), ['A\uFFFD\uFFFD']);
});

test('a direct dataset may use exactly maxBytes, counted as bytes received, and is refused one byte over', async () => {
  const entry = directDataset('csv', 1024);
  const head = 'name,lat,lon\n';
  const row = 'é,1,2\n';
  // Lengthen the one name so the body is exactly 1,024 bytes ("é" is two).
  const exact = utf8(
    `${head}${'é'.repeat((1024 - utf8(head + row).length) / 2)}${row}`,
  );
  assert.equal(exact.byteLength, 1024);
  const over = new Uint8Array([...exact.slice(0, 1023), 0x78, 0x0a]);
  // Invalid bytes are charged as received (one each), not re-encoded as
  // three-byte replacement characters.
  const invalid = new Uint8Array(1024).fill(0x41);
  invalid.set(utf8(head));
  invalid.fill(0xff, 13, 1015);
  invalid.set(utf8(',1,2\n'), 1015);
  invalid.fill(0x0a, 1020);
  const seen = {};
  const bodies = [
    streamed([exact.slice(0, 500), exact.slice(500)]),
    streamed([over.slice(0, 1000), over.slice(1000), utf8('x,3,4\n')], seen),
    streamed([invalid]),
  ];
  const source = createLibrarySource({
    entries: [entry],
    storage: null,
    fetchImpl: async () => bodies.shift(),
  });
  assert.equal((await source.loadDataset(entry)).features.length, 1);
  await assert.rejects(source.loadDataset(entry), /too large/);
  assert.equal(seen.cancelled, true);
  const loaded = await source.loadDataset(entry);
  assert.equal(loaded.features.length, 1);
  assert.match(loaded.features[0].properties.name, /^\uFFFD{16}/);
});

test('ArcGIS pages share one byte budget: each page may use only what the pages before it left', async () => {
  const entry = directDataset('arcgis', 1024, { maxPages: 3 });
  const page = (name, more, pad = '') =>
    utf8(
      JSON.stringify({
        type: 'FeatureCollection',
        exceededTransferLimit: more,
        pad,
        features: [
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [1, 2] },
            properties: { name },
          },
        ],
      }),
    );
  // The first page's bytes, not its characters, come out of the budget.
  const first = page('a', true, 'é'.repeat(200));
  const sized = (bytes) =>
    page('b', false, 'x'.repeat(bytes - page('b', false).byteLength));
  const rest = 1024 - first.byteLength;
  const bodies = [
    streamed([first]),
    streamed([sized(rest)]),
    streamed([first]),
    streamed([sized(rest + 1)]),
  ];
  const urls = [];
  const source = createLibrarySource({
    entries: [entry],
    storage: null,
    fetchImpl: async (url) => {
      urls.push(String(url));
      return bodies.shift();
    },
  });
  assert.deepEqual(names(await source.loadDataset(entry)), ['a', 'b']);
  assert.equal(urls.length, 2);
  await assert.rejects(source.loadDataset(entry), /too large/);
  assert.equal(urls.length, 4);
});

test('an aborted direct dataset read stops and cancels the body', async () => {
  const entry = directDataset('csv', 4096);
  const controller = new AbortController();
  const seen = {};
  let pulls = 0;
  const body = new ReadableStream({
    pull(stream) {
      pulls++;
      stream.enqueue(utf8('name,lat,lon\n'));
      // The caller gives up while the body is still arriving.
      if (pulls === 2) controller.abort(new Error('view moved'));
    },
    cancel() {
      seen.cancelled = true;
    },
  });
  const source = createLibrarySource({
    entries: [entry],
    storage: null,
    fetchImpl: async () => new Response(body),
  });
  await assert.rejects(
    source.loadDataset(entry, { signal: controller.signal }),
    /view moved/,
  );
  assert.equal(seen.cancelled, true);
  assert.ok(pulls <= 3, `read ${pulls} chunks after the abort`);
});
