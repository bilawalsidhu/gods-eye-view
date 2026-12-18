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
