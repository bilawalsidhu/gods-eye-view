import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import {
  coverageZoom,
  createLineCoverage,
  freshCoverage,
  ZOOM_IN_HINT,
} from './lineCoverage.js';
import { resolveFilter } from './filter.js';
import { approxDistanceM } from '../../data/approxDistance.js';
import { viewSummaryForLayer } from '../../data/entityContext.js';
import { encodeCoverageTile } from './providers/mapillary/coverageFixture.mjs';
import { decodeCoverageTile } from './providers/mapillary/decode.js';
import {
  drawnLineSets,
  rayCamera,
  streetPorts,
} from '../../testSupport/streetLevelFakes.mjs';
import { fakeDrawPort } from '../../testSupport/fakeDrawPort.mjs';
import { until } from '../../testSupport/until.mjs';
import { createCesiumDraw } from '../../render/cesium/draw.js';
import { bindRenderer } from '../../render/rendererOf.js';
import {
  COLORS,
  COVERAGE_TUNING,
  COVERAGE_ZOOMS,
  KEY_REJECTED_MESSAGE,
  PICK_PREFIX,
  RATE_LIMITED_MESSAGE,
  photoPickId,
} from './providers/mapillary/policy.js';
import {
  lonToTileX,
  latToTileY,
  tileBounds,
  zoomForHeight,
} from './tileMath.js';
import { lastLoadedCounts, recordLoadedCounts } from '../../ui/contextLists.js';

const mapillaryZoomFor = (h) => zoomForHeight(h, COVERAGE_ZOOMS);

const { maxSequences: COVERAGE_MAX_SEQUENCES, maxTiles: COVERAGE_MAX_TILES } =
  COVERAGE_TUNING;

/** Line coverage as the Mapillary provider builds it, over `source`. */
function createCoverage({ state, source, zoomFor = mapillaryZoomFor }) {
  return createLineCoverage({
    state,
    fetchTile: async (tile, { signal }) =>
      decodeCoverageTile(
        await source.getTile('coverage', tile.z, tile.x, tile.y, { signal }),
        tile,
      ),
    zoomFor,
    colors: COLORS,
    pickPrefix: PICK_PREFIX.sequence,
    renderKey: 'mapillary-coverage',
    tuning: COVERAGE_TUNING,
    messages: {
      keyRejected: KEY_REJECTED_MESSAGE,
      rateLimited: RATE_LIMITED_MESSAGE,
    },
  });
}

const RAD = Math.PI / 180;
// Node has no WebGL context to report line-width limits; a browser's
// context sets these on startup, and the renderer's lines validate against them.
Cesium.ContextLimits._minimumAliasedLineWidth = 1;
Cesium.ContextLimits._maximumAliasedLineWidth = 10;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The centre of the z14 tile holding a point, so a small view is one tile. */
function tileCentre(lon, lat) {
  const x = lonToTileX(lon, 14);
  const y = latToTileY(lat, 14);
  const { west, east, south, north } = tileBounds(x, y, 14);
  return {
    tile: { x, y, z: 14 },
    lon: (west + east) / 2,
    lat: (south + north) / 2,
  };
}

/** A viewer looking straight down on a 0.004° square around `view`, drawing on a fake draw port. */
function fakeViewer(view, { draw = fakeDrawPort(), capabilities } = {}) {
  const viewer = {
    view,
    draw,
    scene: {
      canvas: { clientWidth: 100, clientHeight: 100 },
      globe: { show: false, ellipsoid: Cesium.Ellipsoid.WGS84 },
    },
    camera: {
      get positionCartographic() {
        return {
          longitude: view.lon * RAD,
          latitude: view.lat * RAD,
          height: view.height,
        };
      },
      get positionWC() {
        return Cesium.Cartesian3.fromDegrees(view.lon, view.lat, view.height);
      },
      pickEllipsoid(point) {
        if (view.sky) return undefined;
        return Cesium.Cartesian3.fromDegrees(
          view.lon - 0.002 + (point.x / 100) * 0.004,
          view.lat + 0.002 - (point.y / 100) * 0.004,
        );
      },
    },
  };
  bindRenderer(viewer, {
    ...streetPorts(viewer, { camera: true, draw }),
    ...(capabilities ? { capabilities } : {}),
  });
  return viewer;
}

/** A source whose tile requests the test resolves, one call at a time. */
function deferredSource() {
  const calls = [];
  return {
    calls,
    getTile(layer, z, x, y, { signal } = {}) {
      return new Promise((resolve, reject) => {
        calls.push({ key: `${z}/${x}/${y}`, z, signal, resolve, reject });
      });
    },
  };
}

function setup({
  zoomFor,
  draw,
  capabilities,
  at = [-121.4944, 38.5816],
} = {}) {
  const centre = tileCentre(...at);
  const viewer = fakeViewer(
    { lon: centre.lon, lat: centre.lat, height: 900 },
    { ...(draw ? { draw } : {}), capabilities },
  );
  const source = deferredSource();
  const state = {
    viewer,
    services: {},
    enabled: true,
    providerOn: true,
    filter: { pano: 'all', sinceDays: 0 },
    context: {
      getFilter: () => resolveFilter(state.filter),
      isActive: () => state.enabled && state.providerOn,
      notify() {},
    },
    coverage: {
      ...freshCoverage(),
      // The key status is in.
      blocked: null,
    },
    sequence: { selectedId: null },
  };
  const coverage = createCoverage({ state, source, zoomFor });
  const bytes = encodeCoverageTile(centre.tile, {
    sequences: [
      {
        id: 'seq-1',
        parts: [
          [
            [centre.lon - 0.001, centre.lat],
            [centre.lon + 0.001, centre.lat],
          ],
        ],
      },
    ],
  });
  const tileKey = `14/${centre.tile.x}/${centre.tile.y}`;
  const onGlobe = () =>
    drawnLineSets(viewer, { empty: true }).filter((set) => set.items.size)
      .length;
  return { viewer, source, state, coverage, bytes, tileKey, onGlobe, centre };
}

test('a superseded tile request cannot strand lines on the globe', async () => {
  const { viewer, source, state, coverage, bytes, tileKey, onGlobe } = setup();
  const forTile = () => source.calls.filter((call) => call.key === tileKey);

  coverage.refresh(); // street zoom: request #1 for the tile
  assert.equal(forTile().length, 1);
  viewer.view.height = 100_000; // zoom out: clear() drops request #1
  coverage.refresh();
  viewer.view.height = 900; // back in before #1 settles: request #2
  coverage.refresh();
  assert.equal(forTile().length, 2);
  await settle();

  // The superseded request finishes late. It must not settle request #2's
  // key, or the next refresh would start a duplicate load.
  forTile()[0].resolve(bytes);
  await settle();
  assert.equal(
    state.coverage.pending.has(tileKey),
    true,
    '#2 still owns the key',
  );
  assert.equal(state.coverage.pending.size, 1, 'still loading');
  coverage.refresh();
  assert.equal(forTile().length, 2, 'no duplicate request');

  forTile()[1].resolve(bytes);
  await settle();
  assert.equal(state.coverage.tiles.size, 1);
  assert.ok(onGlobe() > 0, 'the tile drew its lines');

  // Everything drawn can be removed: nothing is orphaned.
  coverage.clear();
  assert.equal(onGlobe(), 0);
});

test('sequence lines are draped on the globe and on 3D tiles alike', async () => {
  const { viewer, source, coverage, bytes, centre } = setup();
  coverage.refresh();
  source.calls[0].resolve(bytes);
  await settle();
  const sets = drawnLineSets(viewer, { empty: true });
  assert.equal(sets.length, 1);
  const [line] = sets[0].items.values();
  assert.equal(
    line.id,
    `${PICK_PREFIX.sequence}seq-1`,
    'it picks its sequence',
  );
  assert.equal(line.meta.pick, `${PICK_PREFIX.sequence}seq-1`);
  assert.equal(line.mode, 'draped');
  assert.equal(line.clampTo, 'both');
  assert.equal(line.widthPx, COVERAGE_TUNING.lineWidthPx);
  assert.equal(line.style.kind, 'solid');
  assert.equal(line.style.color[3], 0.92);
  // Flat positions: x, y and z for each of its two points.
  assert.ok(line.positions instanceof Float64Array);
  assert.equal(line.positions.length, 6);
  const start = Cesium.Cartesian3.fromDegrees(centre.lon - 0.001, centre.lat);
  const first = new Cesium.Cartesian3(...line.positions.subarray(0, 3));
  // Within the tile encoding's rounding.
  assert.ok(Cesium.Cartesian3.distance(first, start) < 1);
  coverage.clear();
  assert.equal(drawnLineSets(viewer, { empty: true }).length, 0);
});

test("a sequence's parts are drawn apart, every one picking the sequence", async () => {
  const { viewer, source, coverage, centre } = setup();
  coverage.refresh();
  const part = (dLat) => [
    [centre.lon - 0.001, centre.lat + dLat],
    [centre.lon + 0.001, centre.lat + dLat],
  ];
  source.calls[0].resolve(
    encodeCoverageTile(centre.tile, {
      sequences: [{ id: 'seq-1', parts: [part(0), part(0.0005)] }],
    }),
  );
  await settle();
  const items = [...drawnLineSets(viewer, { empty: true })[0].items.values()];
  const pick = `${PICK_PREFIX.sequence}seq-1`;
  assert.deepEqual(
    items.map(({ id, meta }) => [id, meta.pick]),
    [
      [pick, pick],
      [`${pick}#1`, pick],
    ],
  );
  assert.ok(
    items[1].meta.coordinates[0][1] > items[0].meta.coordinates[0][1],
    'each hit carries only its own decoded part',
  );
  coverage.clear();
});

test('panning off a tile that is still loading stops counting it as loading', async () => {
  const { viewer, source, state, coverage } = setup();
  coverage.refresh();
  assert.equal(state.coverage.pending.size, 1);
  // Same zoom, two tiles east: the first request is dropped, a new one starts.
  viewer.view.lon += 0.05;
  coverage.refresh();
  assert.equal(source.calls.length, 2);
  assert.equal(source.calls[0].signal.aborted, true);
  assert.equal(
    state.coverage.pending.size,
    1,
    'only the live request counts as loading',
  );
  source.calls[0].reject(new DOMException('aborted', 'AbortError'));
  source.calls[1].resolve(new Uint8Array());
  await settle();
  assert.equal(state.coverage.pending.size, 0, 'LOADING clears');
  coverage.clear();
});

test('a view with a failed tile is no confirmed empty read, whatever loads after it', async () => {
  const { viewer, source, coverage, centre } = setup();
  // On the tile's east edge the view needs two tiles.
  viewer.view.lon = tileBounds(centre.tile.x, centre.tile.y, 14).east;
  coverage.refresh();
  await settle();
  assert.ok(source.calls.length >= 2, `tiles asked: ${source.calls.length}`);
  const [failing, ...rest] = source.calls;
  failing.reject(new Error('Mapillary tiles HTTP 500'));
  await settle();
  for (const call of rest)
    call.resolve(encodeCoverageTile(centre.tile, { sequences: [] }));
  await settle();
  const after = coverage.stats();
  assert.deepEqual(
    { loading: after.loading, count: after.count, error: after.error },
    { loading: false, count: 0, error: 'Mapillary tiles HTTP 500' },
  );
  const asked = source.calls.length;
  coverage.refresh();
  const again = source.calls.slice(asked);
  assert.deepEqual(
    again.map((call) => call.key),
    [failing.key],
    'only the failed tile is asked again',
  );
  again[0].resolve(encodeCoverageTile(centre.tile, { sequences: [] }));
  await settle();
  assert.equal(coverage.stats().error, null);
  coverage.clear();
});

test('a zoomFor in the older {zoom, kind} shape still draws its lines', async () => {
  // Providers written before the core went slim (#1139's Vegbilder) answer
  // an object: it must not ask for no tiles and say nothing.
  const { source, coverage, bytes, onGlobe } = setup({
    zoomFor: (height) => {
      const zoom = mapillaryZoomFor(height);
      return zoom == null ? null : { zoom, kind: 'sequence' };
    },
  });
  coverage.refresh();
  assert.equal(source.calls.length, 1, 'the tile is asked for');
  assert.equal(source.calls[0].z, 14);
  source.calls[0].resolve(bytes);
  await settle();
  assert.equal(onGlobe(), 1, 'its line drawn');
  assert.equal(coverage.stats().hint, '');
  coverage.clear();
});

test('a zoom level is read from either shape; an overview or a bad answer draws nothing', () => {
  assert.equal(coverageZoom(14), 14);
  assert.equal(coverageZoom({ zoom: 15, kind: 'sequence' }), 15);
  assert.equal(coverageZoom({ zoom: 12 }), 12);
  assert.equal(coverageZoom({ zoom: 5, kind: 'overview' }), null, 'orbit');
  assert.equal(coverageZoom(null), null);
  assert.equal(coverageZoom(undefined), null);
  assert.equal(coverageZoom({}), null);
  assert.equal(coverageZoom(14.5), null);
  assert.equal(coverageZoom('14'), null);
});

test('from orbit nothing is requested or drawn, and the hint says to zoom in', async () => {
  const { viewer, source, state, coverage, bytes, onGlobe } = setup();
  coverage.refresh();
  source.calls[0].resolve(bytes);
  await settle();
  assert.ok(onGlobe() > 0, 'street lines');
  viewer.view.height = 20_000_000;
  coverage.refresh();
  assert.equal(source.calls.length, 1, 'no tile is asked for');
  assert.equal(onGlobe(), 0, 'nothing drawn');
  assert.equal(state.coverage.zoom, null);
  assert.equal(coverage.stats().hint, ZOOM_IN_HINT);
  assert.equal(coverage.stats().tooHigh, true);
  viewer.view.height = 900;
  coverage.refresh();
  assert.equal(coverage.stats().hint, '', 'back at street zoom');
  assert.equal(coverage.stats().tooHigh, false);
  assert.equal(source.calls.length, 2);
  coverage.clear();
});

test('the key status gates coverage: nothing before it answers, nothing without a key', () => {
  for (const configured of [false, true]) {
    const { source, state, coverage } = setup();
    state.coverage.blocked = 'status';
    coverage.refresh();
    assert.equal(source.calls.length, 0, 'nothing before the status answers');
    assert.equal(coverage.stats().loading, true, 'waiting reads as loading');
    state.enabled = false;
    assert.equal(coverage.stats().loading, false, 'but not while off');
    state.enabled = true;
    coverage.setKeyStatus(configured);
    if (configured)
      assert.equal(source.calls.length, 1, 'coverage loads once it is known');
    else {
      assert.equal(source.calls.length, 0, 'a key-less install never asks');
      assert.equal(coverage.stats().loading, false);
      assert.equal(coverage.stats().keyRequired, true);
      assert.equal(coverage.stats().keyRejected, false);
      coverage.unblock();
      assert.equal(
        coverage.stats().keyRequired,
        true,
        'kept: it is no refusal',
      );
    }
    coverage.clear();
  }
});

test('a rejected key stops coverage requests until the layer goes off', async () => {
  const { viewer, source, state, coverage } = setup();
  coverage.refresh();
  const rejected = Object.assign(
    new Error('Mapillary rejected the access token'),
    {
      keyRejected: true,
    },
  );
  source.calls[0].reject(rejected);
  await settle();
  assert.equal(state.coverage.blocked, 'rejected');
  assert.equal(coverage.stats().keyRequired, true, 'gated like a missing key');
  assert.equal(coverage.stats().keyRejected, true);
  assert.match(coverage.stats().error, /rejected MAPILLARY_CLIENT_TOKEN/);
  viewer.view.lon += 0.05;
  coverage.refresh();
  assert.equal(source.calls.length, 1, 'panning asks for nothing more');
  // Turning the layer off forgets the verdict; the next run asks again.
  coverage.clear();
  coverage.unblock();
  assert.equal(coverage.stats().keyRejected, false);
  assert.equal(coverage.stats().error, null);
  coverage.refresh();
  assert.equal(source.calls.length, 2);
  coverage.clear();
});

test('a rate limit keeps the drawn tiles and asks again once the wait is over', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { viewer, source, coverage } = setup();
  coverage.refresh();
  source.calls[0].reject(
    Object.assign(new Error('rate limited'), { retryAfterSec: 30 }),
  );
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.match(coverage.stats().error, /rate-limited/);
  assert.equal(coverage.stats().keyRequired, false);
  viewer.view.lon += 0.05;
  coverage.refresh();
  assert.equal(source.calls.length, 1, 'held: nothing is requested');
  t.mock.timers.tick(30_000);
  assert.equal(source.calls.length, 2, 'one refresh once the wait is over');
  assert.equal(coverage.stats().error, null);
  coverage.clear();
  coverage.unblock();
});

test('the per-tile cap applies after the imagery filter, so a dense tile keeps its 360° lines', async () => {
  const { state, source, coverage, centre } = setup();
  const line = (n) => [
    [
      [centre.lon - 0.001, centre.lat + n * 1e-6],
      [centre.lon + 0.001, centre.lat + n * 1e-6],
    ],
  ];
  // 700 newer flat sequences, then 300 older 360° ones.
  const sequences = [];
  for (let i = 0; i < 700; i++)
    sequences.push({
      id: `flat-${i}`,
      parts: line(i),
      capturedAt: 2_000_000_000_000 + i,
    });
  for (let i = 0; i < 300; i++)
    sequences.push({
      id: `pano-${i}`,
      parts: line(i),
      capturedAt: 1_000_000_000_000 + i,
      isPano: true,
    });
  state.filter = { pano: 'pano', sinceDays: 0 };
  coverage.refresh();
  source.calls[0].resolve(encodeCoverageTile(centre.tile, { sequences }));
  await settle();
  const [entry] = state.coverage.tiles.values();
  const cap = Math.floor(COVERAGE_MAX_SEQUENCES / COVERAGE_MAX_TILES);
  assert.equal(
    entry.sequences.size,
    Math.min(300, cap),
    'every 360° line is drawn',
  );
  assert.equal(coverage.stats().count, Math.min(300, cap));
  // Picking and the highlight look sequences up among the drawn lines.
  assert.ok(entry.sequences.has('pano-0'), 'drawn lines can be looked up');
  assert.equal(entry.sequences.has('flat-699'), false);
  state.filter = { pano: 'all', sinceDays: 0 };
  coverage.rebuild();
  assert.equal(entry.sequences.size, cap, 'all imagery is capped as before');
  assert.ok(entry.sequences.has('flat-699'), 'the newest flat line is drawn');
  assert.equal(entry.sequences.has('pano-299'), false, 'over the cap');
  const visible = () =>
    coverage.linesNear(centre, 1).some((row) => row.sequenceId === 'pano-299');
  assert.equal(visible(), false);
  const before = coverage.stats().drawnVersion;
  coverage.highlight('pano-299');
  assert.ok(coverage.stats().drawnVersion > before);
  assert.equal(visible(), true);
  coverage.highlight(null);
  assert.equal(visible(), false);
  coverage.clear();
});

test('a sequence that crosses a tile edge is counted once', async () => {
  const { viewer, source, coverage, centre } = setup();
  // Look straight down on the edge between this tile and its east neighbour.
  const { east } = tileBounds(centre.tile.x, centre.tile.y, 14);
  viewer.view.lon = east;
  coverage.refresh();
  assert.equal(source.calls.length, 2, 'two tiles in view');
  const across = [
    [
      [east - 0.001, centre.lat],
      [east + 0.001, centre.lat],
    ],
  ];
  for (const call of source.calls) {
    const [, x, y] = call.key.split('/').map(Number);
    call.resolve(
      encodeCoverageTile(
        { x, y, z: 14 },
        {
          sequences: [
            { id: 'across', parts: across },
            { id: `only-${x}`, parts: across },
          ],
        },
      ),
    );
  }
  await settle();
  assert.equal(coverage.stats().count, 3, 'across, plus one per tile');
  coverage.clear();
});

test('the lines near a point: each sequence once, at its nearest point, within the radius, nearest first', async () => {
  const { viewer, source, coverage, centre } = setup();
  const { east } = tileBounds(centre.tile.x, centre.tile.y, 14);
  viewer.view.lon = east;
  coverage.refresh();
  // One line crosses the edge (in both tiles), one is 0.002° east of it.
  const across = [
    [
      [east - 0.001, centre.lat],
      [east + 0.001, centre.lat],
    ],
  ];
  const beyond = [
    [
      [east + 0.002, centre.lat],
      [east + 0.003, centre.lat],
    ],
  ];
  for (const call of source.calls) {
    const [, x, y] = call.key.split('/').map(Number);
    call.resolve(
      encodeCoverageTile(
        { x, y, z: 14 },
        {
          sequences: [
            { id: 'across', parts: across },
            ...(x === centre.tile.x ? [] : [{ id: 'beyond', parts: beyond }]),
          ],
        },
      ),
    );
  }
  await settle();
  assert.equal(coverage.stats().count, 2);
  const here = { lat: centre.lat, lon: east - 0.001 };
  const near = coverage.linesNear(here, 1);
  assert.deepEqual(
    near.map((line) => line.sequenceId),
    ['across', 'beyond'],
    'every line the Data Layers row counts, once each, nearest first',
  );
  assert.ok(near[0].km < 0.001, 'at the point of the line nearest here');
  assert.ok(Math.abs(near[1].lon - (east + 0.002)) < 1e-6);
  assert.equal(
    coverage.linesNear(here, 1),
    near,
    'the same question is not worked out again',
  );
  assert.deepEqual(
    coverage.linesNear(here, 0.1).map((line) => line.sequenceId),
    ['across'],
    'a line past the radius is left out',
  );
  coverage.clear();
  assert.deepEqual(
    coverage.linesNear(here, 1),
    [],
    'nothing drawn, nothing near',
  );
});

test('the nearest point can lie inside the segment between chunks across the dateline', () => {
  const { state, coverage } = setup();
  const sequence = {
    id: 'cross',
    parts: [[...Array(32).fill([179.998, 0]), [-179.998, 0]]],
  };
  state.coverage.tiles.set('tile', {
    sequences: new Map([['cross', sequence]]),
  });
  const [line] = coverage.linesNear({ lon: 180, lat: 0.0001 }, 0.05);
  assert.ok(line && Math.abs(line.km - 0.011132) < 0.00001);
  assert.equal(Math.abs(line.lon), 180);
  assert.equal(line.lat, 0);
  const rect = { west: 179.999, east: -179.999, south: -0.001, north: 0.001 };
  const [visible] = coverage.linesNear(
    { lon: 179.998, lat: 0 },
    Infinity,
    rect,
  );
  assert.equal(visible?.sequenceId, 'cross');
  assert.ok(Math.abs(visible.lon - rect.west) < 1e-8);
  assert.deepEqual(
    coverage.linesNear({ lon: 0, lat: 0 }, Infinity, {
      ...rect,
      west: -1,
      east: 1,
    }),
    [],
  );
});

test('repeated sequence features keep all drawn parts and count once', async () => {
  const { source, coverage, centre } = setup();
  coverage.refresh();
  const part = (offset) => [
    [centre.lon - 0.001, centre.lat + offset],
    [centre.lon + 0.001, centre.lat + offset],
  ];
  for (const call of source.calls) {
    const [z, x, y] = call.key.split('/').map(Number);
    call.resolve(
      encodeCoverageTile(
        { z, x, y },
        {
          sequences: [
            { id: 'same', capturedAt: 1700000000000, parts: [part(0)] },
            { id: 'same', capturedAt: 1700000000000, parts: [part(0.003)] },
          ],
        },
      ),
    );
  }
  await settle();
  const rect = {
    west: centre.lon - 0.002,
    east: centre.lon + 0.002,
    south: centre.lat - 0.001,
    north: centre.lat + 0.001,
  };
  const visible = () => coverage.linesNear(centre, Infinity, rect);
  assert.deepEqual(
    visible().map((row) => row.sequenceId),
    ['same'],
  );
  assert.ok(visible()[0].km < 0.01);
  coverage.highlight('same');
  assert.deepEqual(
    visible().map((row) => row.sequenceId),
    ['same'],
  );
  assert.equal(coverage.stats().count, 1);
  coverage.clear();
});

test('counts a drawn sequence clipped to a viewport edge', () => {
  const { state, coverage } = setup();
  const id = 'on-edge';
  const sequence = {
    id,
    parts: [
      [
        [0.0009737485572230071, 51.476025415544398],
        [-0.00018275678581558172, 51.477969294237439],
      ],
    ],
  };
  state.coverage.tiles.set('tile', { sequences: new Map([[id, sequence]]) });
  const layer = { id: 'street-level', name: 'Street Level', enabled: true };
  const module = {
    getViewRecords(_, { center, rect }) {
      return coverage.linesNear(center, Infinity, rect).map((line) => ({
        ...line,
        id: line.sequenceId,
      }));
    },
  };
  const dm = { layers: new Map([[layer.id, { module }]]) };
  const rect = { west: 0.0003, east: 0.0023, south: 51.477, north: 51.479 };
  const center = { lat: 51.478, lon: 0.0013 };
  const visible = viewSummaryForLayer(dm, layer, rect, center, {
    includeEmpty: true,
    includeDrawnCoverage: true,
  });
  assert.equal(visible.count, 1);
  assert.equal(visible.items[0].identity.record.lon, rect.west);
});

test('drawn-line lookup matches point-only parts and preserves their distance bound for connected lines', () => {
  const state = { coverage: freshCoverage({ keyless: true }), services: {} };
  let seed = 1234567;
  const random = () => (seed = (1664525 * seed + 1013904223) >>> 0) / 2 ** 32;
  const sequences = Array.from({ length: 30 }, (_, id) => ({
    id: String(id),
    capturedAt: id,
    isPano: id % 2 === 0,
    parts: Array.from({ length: 2 }, () =>
      Array.from({ length: 97 }, () => [
        170 + random() * 30,
        id < 15 ? 85 + random() * 5 : -90 + random() * 5,
      ]),
    ),
  }));
  // The closest point can arrive late, after a whole distant chunk.
  sequences.push({
    id: 'late',
    parts: [
      Array.from({ length: 64 }, (_, i) =>
        i < 32 ? [170, 85] : [180.5 + (i - 32) * 0.0001, 89.5],
      ),
    ],
  });
  // A tie spanning chunk boundaries keeps the first point, including -180/180.
  sequences.push({
    id: 'tie',
    parts: [Array.from({ length: 65 }, (_, i) => [i === 0 ? -180 : 180, 89])],
  });
  const entries = [sequences.slice(0, 20), sequences.slice(10)];
  entries.forEach((rows, i) =>
    state.coverage.tiles.set(String(i), {
      sequences: new Map(rows.map((sequence) => [sequence.id, sequence])),
    }),
  );
  const coverage = createLineCoverage({
    state,
    tuning: { maxTiles: 2, maxSequences: 100 },
    messages: {},
    colors: {},
  });
  const reference = (point, radiusKm) => {
    const best = new Map();
    for (const rows of entries)
      for (const sequence of rows) {
        let closest = best.get(sequence.id)?.metres ?? Infinity;
        let at = null;
        for (const part of sequence.parts)
          for (const [lon, lat] of part) {
            const metres = approxDistanceM(point, { lat, lon });
            if (metres < closest) {
              closest = metres;
              at = { lat, lon };
            }
          }
        if (at && closest <= radiusKm * 1000)
          best.set(sequence.id, { sequence, metres: closest, ...at });
      }
    return [...best.values()]
      .sort((a, b) => a.metres - b.metres)
      .map(({ sequence, metres, lat, lon }) => ({
        sequenceId: sequence.id,
        lat,
        lon,
        km: metres / 1000,
        capturedAt: sequence.capturedAt || 0,
        isPano: sequence.isPano === true,
      }));
  };
  const isolatedState = {
    ...state,
    coverage: freshCoverage({ keyless: true }),
  };
  for (const [id, entry] of state.coverage.tiles) {
    isolatedState.coverage.tiles.set(id, {
      sequences: new Map(
        [...entry.sequences].map(([key, seq]) => [
          key,
          {
            ...seq,
            parts: seq.parts.flatMap((part) => part.map((vertex) => [vertex])),
          },
        ]),
      ),
    });
  }
  const isolated = createLineCoverage({
    state: isolatedState,
    tuning: { maxTiles: 2, maxSequences: 100 },
    messages: {},
    colors: {},
  });
  for (const point of [
    { lat: 89, lon: -180 },
    { lat: 89.5, lon: -179.5 },
    { lat: -89.5, lon: 181 },
    { lat: 90, lon: 0 },
  ]) {
    for (const radius of [1, 100, 1000]) {
      const vertices = reference(point, radius);
      assert.deepEqual(isolated.linesNear(point, radius), vertices);
      const lines = new Map(
        coverage.linesNear(point, radius).map((row) => [row.sequenceId, row]),
      );
      for (const vertex of vertices)
        assert.ok(lines.get(vertex.sequenceId)?.km <= vertex.km + 1e-10);
    }
  }
});

/** A camera over a 100×100 canvas with a 60°×40° view (see rayCamera). */
function tiltedCamera({ lon, lat, height, heading, pitch }) {
  return rayCamera({
    lon,
    lat,
    altitude: height,
    heading,
    pitch,
    width: 100,
    height: 100,
    fovX: 60,
    fovY: 40,
  });
}

/**
 * Denver: 300 m above a street 1,600 m up, at a z14 tile centre, looking east
 * at ground `aheadM` metres out; the globe terrain knows the ground.
 */
function denverStreetView(aheadM) {
  const z = 14;
  const x = lonToTileX(-104.99, z);
  const y = latToTileY(39.74, z);
  const tile = tileBounds(x, y, z);
  const lon = (tile.west + tile.east) / 2;
  const lat = (tile.south + tile.north) / 2;
  const ground = 1600;
  const above = 300;
  const context = setup();
  context.viewer.scene.globe = {
    show: true,
    ellipsoid: Cesium.Ellipsoid.WGS84,
    getHeight: () => ground,
  };
  const tileWidthM = (tile.east - tile.west) * 111_320 * Math.cos(lat * RAD);
  context.viewer.camera = tiltedCamera({
    lon,
    lat,
    height: ground + above,
    heading: 90,
    pitch: -Math.atan(above / aheadM(tileWidthM)) / RAD,
  });
  context.coverage.refresh();
  const keys = context.source.calls.map((call) => call.key);
  /** Requested tiles as [dx, dy] from the tile under the camera. */
  const offsets = keys.map((k) => {
    const [, tx, ty] = k.split('/').map(Number);
    return [tx - x, ty - y];
  });
  return {
    ...context,
    keys,
    offsets,
    key: (dx, dy) => `${z}/${x + dx}/${y + dy}`,
  };
}

test('a tilted street view over ground 1,600 m up asks for the ground it looks at, nearest the camera first', () => {
  // The screen centre meets the ground at the centre of the next tile east.
  const { state, coverage, keys, offsets, key } = denverStreetView(
    (tileWidthM) => tileWidthM,
  );
  assert.equal(state.coverage.zoom, 14, 'height measured from the ground');
  assert.equal(keys[0], key(0, 0), 'the tile under the camera first');
  assert.ok(keys.includes(key(1, 0)), 'the tile the screen centre looks at');
  for (const [dx, dy] of offsets)
    assert.ok(dx >= 0 && dx <= 2 && Math.abs(dy) <= 1, `${dx},${dy} in view`);
  coverage.clear();
});

test('a street view toward the horizon asks only for the ground within range', () => {
  // The screen centre meets the ground 6 km out, past the 3 km range.
  const { coverage, keys, offsets, key } = denverStreetView(() => 6000);
  assert.equal(keys[0], key(0, 0), 'the tile under the camera first');
  for (const [dx, dy] of offsets)
    assert.ok(dx >= 0 && dx <= 1 && Math.abs(dy) <= 1, `${dx},${dy} near it`);
  coverage.clear();
});

test('the selected sequence is drawn over the coverage, and goes with the selection', async () => {
  const { viewer, source, state, coverage, bytes } = setup();
  coverage.refresh();
  source.calls[0].resolve(bytes);
  await settle();
  const lines = () => drawnLineSets(viewer, { empty: true });
  assert.equal(lines().length, 1, 'the coverage');
  const [tile] = lines();
  const own = () => [...tile.items.values()][0];
  const writes = tile.writes;
  coverage.highlight('seq-1');
  assert.equal(lines().length, 2);
  const highlight = lines().at(-1);
  assert.equal(state.coverage.highlight.set.id, highlight.spec.id);
  const [line] = highlight.items.values();
  assert.equal(line.mode, 'draped');
  assert.equal(line.clampTo, 'both');
  assert.equal(line.widthPx, COVERAGE_TUNING.lineWidthPx + 1);
  assert.equal(line.style.color, COLORS.selected);
  assert.equal(line.meta.pick, `${PICK_PREFIX.sequence}seq-1`);
  // The tile hides its own line of it, whichever set draws over which.
  assert.equal(own().show, false, 'hidden under the highlight');
  assert.equal(tile.writes, writes + 1, 'one write: only its show changed');
  // Selected again: the one highlight, redrawn in place.
  coverage.highlight('seq-1');
  assert.equal(lines().at(-1), highlight, 'the same set');
  coverage.highlight('not-drawn');
  assert.equal(lines().length, 1, 'nothing to highlight off the map');
  assert.equal(own().show, true, 'the tile draws it again');
  coverage.highlight('seq-1');
  coverage.highlight(null);
  assert.equal(state.coverage.highlight, null);
  assert.equal(own().show, true);
  coverage.clear();
  assert.equal(lines().length, 0);
});

test('parts and repeated ids each keep their own line', async () => {
  const { viewer, source, coverage, centre } = setup();
  coverage.refresh();
  const part = (dLat) => [
    [centre.lon - 0.001, centre.lat + dLat],
    [centre.lon + 0.001, centre.lat + dLat],
  ];
  source.calls[0].resolve(
    encodeCoverageTile(centre.tile, {
      sequences: [
        { id: 'a', parts: [part(0), part(0.0002)] },
        // Its id is what a second part of `a` would be numbered.
        { id: 'a#1', parts: [part(0.0004)] },
      ],
    }),
  );
  await settle();
  const items = [...drawnLineSets(viewer, { empty: true })[0].items.values()];
  assert.equal(items.length, 3, 'no line drawn over another');
  assert.deepEqual(items.map(({ meta }) => meta.sequenceId).sort(), [
    'a',
    'a',
    'a#1',
  ]);
  coverage.clear();
});

test('a rebuild draws in place, with a set more or fewer as the batches need', async () => {
  const { viewer, source, state, coverage, centre } = setup();
  const line = (n) => [
    [
      [centre.lon - 0.001, centre.lat + n * 1e-6],
      [centre.lon + 0.001, centre.lat + n * 1e-6],
    ],
  ];
  const sequences = Array.from({ length: 130 }, (_, i) => ({
    id: `s-${i}`,
    parts: line(i),
    capturedAt: 1_000 + i,
    isPano: i === 0,
  }));
  coverage.refresh();
  source.calls[0].resolve(encodeCoverageTile(centre.tile, { sequences }));
  await settle();
  const sets = () => drawnLineSets(viewer, { empty: true });
  const [first] = sets();
  assert.equal(sets().length, 2, '120 parts, then 10');
  state.sequence.selectedId = 's-0';
  coverage.highlight();
  // 360° only: one line left, in the first set, redrawn in place.
  state.filter = { pano: 'pano', sinceDays: 0 };
  coverage.rebuild();
  assert.deepEqual(
    sets().map((set) => set.spec.id),
    [first.spec.id, state.coverage.highlight.set.id],
    'the second set goes; the first draws in place',
  );
  assert.equal(first.items.get(`${PICK_PREFIX.sequence}s-0`).show, false);
  // Everything again: a set more for the second batch.
  state.filter = { pano: 'all', sinceDays: 0 };
  coverage.rebuild();
  assert.equal(sets().length, 3);
  assert.equal(sets()[0], first);
  const own = sets()
    .filter((set) => set.spec.id !== state.coverage.highlight.set.id)
    .map((set) => set.items.get(`${PICK_PREFIX.sequence}s-0`))
    .filter(Boolean);
  assert.equal(own.length, 1, 'drawn once, oldest last');
  assert.equal(own[0].show, false, 'still hidden under the highlight');
  coverage.clear();
  assert.equal(sets().length, 0);
});

test('a tile that lands with the selected sequence is highlighted, its own line hidden', async () => {
  const { viewer, source, state, coverage, bytes } = setup();
  state.sequence.selectedId = 'seq-1';
  coverage.refresh();
  assert.equal(state.coverage.highlight, null, 'nothing loaded yet');
  source.calls[0].resolve(bytes);
  await settle();
  assert.ok(state.coverage.highlight, 'highlighted once its tile is in');
  const [tile, highlight] = drawnLineSets(viewer, { empty: true });
  assert.equal(highlight.spec.id, state.coverage.highlight.set.id);
  assert.equal(
    tile.items.get(`${PICK_PREFIX.sequence}seq-1`).show,
    false,
    'the tile hides its own line of it',
  );
  coverage.clear();
});

test("a zoom change keeps the old zoom's lines until the new zoom's cover them, a failed tile included", async () => {
  const { viewer, source, state, coverage, bytes, centre } = setup();
  coverage.refresh();
  source.calls[0].resolve(bytes);
  await settle();
  const [old] = drawnLineSets(viewer, { empty: true });
  assert.ok(old, 'the z14 lines are drawn');
  viewer.view.height = 3000; // zoom out to z13
  coverage.refresh();
  assert.equal(state.coverage.zoom, 13);
  assert.ok(state.coverage.pending.size > 0, 'the new zoom is loading');
  assert.equal(old.disposed, false, 'the z14 lines stay meanwhile');
  assert.equal(coverage.stats().count, 1, 'and still count');
  // The z13 tile the z14 tile lies in, and the others.
  const under = `13/${centre.tile.x >> 1}/${centre.tile.y >> 1}`;
  const z13 = source.calls.filter((call) => call.z === 13);
  assert.ok(z13.some((call) => call.key === under));
  for (const call of z13)
    if (call.key !== under) call.resolve(new Uint8Array(0));
  await settle();
  assert.equal(old.disposed, false, 'the tile over it is still loading');
  // It fails: nothing covers the old lines, so they stay.
  z13.find((call) => call.key === under).reject(new Error('down'));
  await settle();
  assert.equal(old.disposed, false, 'no hole where the read failed');
  assert.equal(state.coverage.outgoing.size, 1);
  // Asked again, it loads: the old lines go.
  coverage.refresh();
  source.calls.at(-1).resolve(new Uint8Array(0));
  await settle();
  assert.equal(old.disposed, true);
  assert.equal(state.coverage.outgoing.size, 0);
  coverage.clear();
});

test('back to a zoom whose lines still show, they are the current ones again', async () => {
  const { viewer, source, state, coverage, bytes, tileKey } = setup();
  coverage.refresh();
  source.calls[0].resolve(bytes);
  await settle();
  const [z14] = drawnLineSets(viewer, { empty: true });
  viewer.view.height = 3000; // z13, still loading
  coverage.refresh();
  viewer.view.height = 900; // back to z14 before z13 lands
  coverage.refresh();
  assert.equal(state.coverage.tiles.has(tileKey), true);
  assert.equal(z14.disposed, false, 'drawn, not read again');
  assert.equal(source.calls.filter((call) => call.key === tileKey).length, 1);
  assert.equal(state.coverage.outgoing.size, 0);
  coverage.clear();
  assert.equal(z14.disposed, true);
});

/** Mapillary's coverage with photo dots, over `setup()`'s source. */
function photoCoverage(state, source) {
  return createLineCoverage({
    state,
    fetchTile: async (tile, { signal }) =>
      decodeCoverageTile(
        await source.getTile('coverage', tile.z, tile.x, tile.y, { signal }),
        tile,
      ),
    zoomFor: mapillaryZoomFor,
    colors: COLORS,
    pickPrefix: PICK_PREFIX.sequence,
    renderKey: 'mapillary-coverage',
    tuning: COVERAGE_TUNING,
    messages: { rateLimited: RATE_LIMITED_MESSAGE },
    photos: { pickId: photoPickId, pixelSize: 4 },
  });
}

/** Two photos at the tile's centre and 0.0005° east, the second a newer 360°. */
function photoTile(centre) {
  return encodeCoverageTile(centre.tile, {
    images: [
      {
        id: 1,
        lon: centre.lon,
        lat: centre.lat,
        capturedAt: 100,
        sequenceId: 'a',
      },
      {
        id: 2,
        lon: centre.lon + 0.0005,
        lat: centre.lat,
        capturedAt: 200,
        isPano: true,
        sequenceId: 'b',
      },
    ],
  });
}

const liveDots = (viewer) =>
  [...viewer.draw.sets.values()].filter(
    (set) => set.kind === 'points' && !set.disposed,
  );

/**
 * A shared ground floor as `services.groundFloor` gives it: cells warm once
 * `resolveGroundFloorCells` asks for them, from `ground(lon, lat)`; every warm
 * or `move` bumps the revision. `reads` counts floor reads.
 */
function fakeGroundFloor(ground) {
  const cells = new Map();
  const key = ({ lat, lon }) => `${lat.toFixed(4)},${lon.toFixed(4)}`;
  const floor = {
    reads: 0,
    revision: 0,
    floorRevision: () => floor.revision,
    floorPoint: (lat, lon) => ({ lat, lon }),
    readFloorPoint(point, out) {
      floor.reads++;
      const height = cells.get(key(point));
      if (height === undefined) return false;
      out[0] = height;
      return true;
    },
    async resolveGroundFloorCells(points) {
      for (const point of points)
        cells.set(key(point), ground(point.lon, point.lat));
      floor.revision++;
    },
    /** The floor under a point changed (a finer cell landed). */
    move(point, height) {
      cells.set(key(point), height);
      floor.revision++;
    },
  };
  return floor;
}

test('each photo dot stands on its own ground-floor cell once warm, hidden until then', async () => {
  const { viewer, source, state, centre } = setup();
  // A 40 m roof at the centre photo, a street at 2 m beside it.
  const floor = fakeGroundFloor((lon) => (lon < centre.lon + 0.0002 ? 40 : 2));
  state.services.groundFloor = floor;
  const coverage = photoCoverage(state, source);
  coverage.refresh();
  source.calls[0].resolve(photoTile(centre));
  await settle();
  const [set] = liveDots(viewer);
  assert.ok(set.spec.id.startsWith('street-level:'), 'its picks are ours');
  await settle();
  assert.deepEqual([...set.items.keys()], ['mly:photo:2:b', 'mly:photo:1:a']);
  const { toLonLatH } = await import('../../geo/index.js');
  const heightOf = (id) => toLonLatH(set.items.get(id).pos).height;
  assert.ok(Math.abs(heightOf('mly:photo:1:a') - 41.5) < 0.01, 'on the roof');
  assert.ok(Math.abs(heightOf('mly:photo:2:b') - 3.5) < 0.01, 'on the street');
  const item = set.items.get('mly:photo:1:a');
  assert.equal(item.height, 'absolute', 'not clamped');
  assert.equal(item.color, COLORS.coverage);
  assert.equal(item.meta.pick, 'mly:photo:1:a');
  // Nothing changed: a camera move reads and writes nothing.
  const { reads } = floor;
  const writes = set.writes;
  coverage.refresh();
  assert.equal(floor.reads, reads);
  assert.equal(set.writes, writes);
  // The floor under one dot changed: only that dot is written.
  floor.move({ lon: centre.lon + 0.0005, lat: centre.lat }, 7);
  coverage.refresh();
  assert.equal(set.writes, writes + 1);
  assert.ok(Math.abs(heightOf('mly:photo:2:b') - 8.5) < 0.01);
  assert.ok(Math.abs(heightOf('mly:photo:1:a') - 41.5) < 0.01);
  // The imagery filter thins the dots as it thins the lines.
  state.filter = { pano: 'pano', sinceDays: 0 };
  coverage.rebuild();
  assert.deepEqual([...set.items.keys()], ['mly:photo:2:b']);
  coverage.clear();
  assert.equal(set.disposed, true);
});

test('photo dots are clamped only with no ground floor at all', async () => {
  const { viewer, source, state, centre } = setup();
  const coverage = photoCoverage(state, source);
  coverage.refresh();
  source.calls[0].resolve(photoTile(centre));
  await settle();
  const [set] = liveDots(viewer);
  assert.equal(set.items.get('mly:photo:1:a').height, 'clampGround');
  coverage.clear();
});

test('a map click finds the nearest dot, an earlier zoom included, not one still waiting for its ground (hidden)', async () => {
  const { viewer, source, state, centre } = setup();
  const floor = fakeGroundFloor(() => 10);
  const resolve = floor.resolveGroundFloorCells;
  let land = null;
  floor.resolveGroundFloorCells = (points) =>
    new Promise((done) => {
      land = () => resolve(points).then(done);
    });
  state.services.groundFloor = floor;
  const coverage = photoCoverage(state, source);
  coverage.refresh();
  source.calls[0].resolve(photoTile(centre));
  await settle();
  const near = { lon: centre.lon + 0.0001, lat: centre.lat };
  const [set] = liveDots(viewer);
  for (const item of set.items.values()) {
    // Never clamped, and not at sea level: hidden until its ground lands.
    assert.equal(item.height, 'absolute', item.id);
    assert.equal(item.show, false, item.id);
  }
  assert.equal(coverage.photoNear(near, 50), null, 'hidden meanwhile');
  land();
  await settle();
  for (const item of set.items.values())
    assert.notEqual(item.show, false, `${item.id} shown on its ground`);
  assert.equal(coverage.photoNear(near, 50).image.id, '1');
  assert.equal(
    coverage.photoNear({ lon: centre.lon + 0.01, lat: centre.lat }, 50),
    null,
    'none within 50 m',
  );
  // An earlier zoom's dots are drawn until the new zoom loads: still found.
  viewer.view.height = 3000;
  coverage.refresh();
  assert.equal(state.coverage.outgoing.size, 1);
  assert.equal(coverage.photoNear(near, 50).image.id, '1');
  coverage.clear();
});

test('far north the search still reaches 50 m east and west of a tile', async () => {
  const { source, state, centre } = setup({ at: [25.0, 70.0] });
  const coverage = photoCoverage(state, source);
  coverage.refresh();
  // A photo on the tile's west edge; a click 45 m west of it, off the tile.
  const { west } = tileBounds(centre.tile.x, centre.tile.y, 14);
  const bytes = encodeCoverageTile(centre.tile, {
    images: [{ id: 5, lon: west + 1e-6, lat: centre.lat, capturedAt: 1 }],
  });
  source.calls[0].resolve(bytes);
  await settle();
  const metresPerDegree = 111_320 * Math.cos((centre.lat * Math.PI) / 180);
  const click = { lon: west - 45 / metresPerDegree, lat: centre.lat };
  const found = coverage.photoNear(click, 50);
  assert.equal(found?.image.id, '5');
  coverage.clear();
});

test('panning at one zoom off the highlighted line draws the highlight again from what is left', async () => {
  const { viewer, source, state, coverage, bytes } = setup();
  state.sequence.selectedId = 'seq-1';
  coverage.refresh();
  source.calls[0].resolve(bytes);
  await settle();
  coverage.highlight('seq-1');
  assert.ok(state.coverage.highlight);
  viewer.view.lon += 0.05; // same zoom, far off the tile
  coverage.refresh();
  assert.equal(state.coverage.tiles.size, 0);
  assert.equal(state.coverage.highlight, null, 'none of its geometry is kept');
  coverage.clear();
});

test('zooms switched faster than they load never draw more than three times the tile budget', async () => {
  const { viewer, source, state, coverage, bytes } = setup();
  // From a tile corner, so each zoom wants several tiles.
  const { tile } = tileCentre(viewer.view.lon, viewer.view.lat);
  const corner = tileBounds(tile.x, tile.y, 14);
  viewer.view.lat = corner.north;
  viewer.view.lon = corner.west;
  const answered = new Set();
  // Through three zooms and back, one tile of each loaded and the rest still
  // loading at every switch.
  for (const height of [900, 3000, 8000, 900, 3000, 8000, 900]) {
    viewer.view.height = height;
    coverage.refresh();
    const next = source.calls.find(
      (call) =>
        !answered.has(call) &&
        !call.signal?.aborted &&
        call.z === state.coverage.zoom,
    );
    if (next) {
      answered.add(next);
      next.resolve(bytes);
    }
    await settle();
    assert.ok(
      state.coverage.tiles.size + state.coverage.outgoing.size <=
        3 * COVERAGE_TUNING.maxTiles,
    );
  }
  coverage.clear();
});

test('earlier-zoom tiles the camera leaves go at once, and a refused key drops them', async () => {
  const { viewer, source, state, coverage, bytes } = setup();
  coverage.refresh();
  source.calls[0].resolve(bytes);
  await settle();
  viewer.view.height = 3000; // z13, loading: the z14 tile stays meanwhile
  coverage.refresh();
  assert.equal(state.coverage.outgoing.size, 1);
  viewer.view.lon += 0.5; // far away at z13: the z14 tile is not in view
  coverage.refresh();
  assert.equal(state.coverage.outgoing.size, 0, 'pruned by position');
  // Again, then the key is refused: the earlier zoom goes with it.
  viewer.view.lon -= 0.5;
  viewer.view.height = 900;
  coverage.refresh();
  await settle();
  const z14 = source.calls.filter((call) => call.z === 14).at(-1);
  z14.resolve(bytes);
  await settle();
  viewer.view.height = 3000;
  coverage.refresh();
  assert.equal(state.coverage.outgoing.size, 1);
  source.calls
    .at(-1)
    .reject(Object.assign(new Error('rejected'), { keyRejected: true }));
  await settle();
  assert.equal(state.coverage.blocked, 'rejected');
  assert.equal(state.coverage.outgoing.size, 0);
  coverage.clear();
  coverage.unblock();
});

test('the highlight is drawn again from the current tiles once the earlier zoom goes', async () => {
  const { viewer, source, state, coverage, bytes } = setup();
  state.sequence.selectedId = 'seq-1';
  coverage.refresh();
  source.calls[0].resolve(bytes);
  await settle();
  coverage.highlight('seq-1');
  viewer.view.height = 3000;
  coverage.refresh();
  const old = [...state.coverage.outgoing.values()][0];
  assert.ok(
    state.coverage.highlight.sequences.has(old),
    'drawn from the z14 tile',
  );
  // The z13 tiles load, without seq-1: the highlight keeps nothing of z14.
  for (const call of source.calls.filter((c) => c.z === 13))
    call.resolve(new Uint8Array(0));
  await settle();
  assert.equal(state.coverage.outgoing.size, 0);
  assert.equal(state.coverage.highlight, null, 'nothing of it is drawn now');
  coverage.clear();
});

test('a rate limit holds every refresh inside its wait, not only the first', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { viewer, source, coverage } = setup();
  coverage.refresh();
  source.calls[0].reject(
    Object.assign(new Error('rate limited'), { retryAfterSec: 30 }),
  );
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  t.mock.timers.tick(1000);
  viewer.view.lon += 0.05;
  coverage.refresh();
  assert.equal(source.calls.length, 1, 'held 1 s into a 30 s wait');
  t.mock.timers.tick(28_000);
  viewer.view.lon += 0.05;
  coverage.refresh();
  assert.equal(source.calls.length, 1, 'held 29 s into a 30 s wait');
  t.mock.timers.tick(1000);
  assert.ok(source.calls.length > 1, 'asked again once the wait is over');
  coverage.clear();
  coverage.unblock();
});

test('a tile that fails is reported at once, never unhandled', async () => {
  const { source, state, coverage, tileKey } = setup();
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    coverage.refresh();
    source.calls
      .find((call) => call.key === tileKey)
      .reject(new Error('Mapillary tiles HTTP 500'));
    await until(() => state.coverage.lastError);
    // A turn past the report: an unhandled rejection would be raised by now.
    await settle();
    assert.equal(state.coverage.lastError, 'Mapillary tiles HTTP 500');
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('the selected sequence is drawn and highlighted even past the per-tile cap', async () => {
  const { state, source, coverage, centre } = setup();
  const line = (n) => [
    [
      [centre.lon - 0.001, centre.lat + n * 1e-6],
      [centre.lon + 0.001, centre.lat + n * 1e-6],
    ],
  ];
  const sequences = [];
  for (let i = 0; i < 700; i++)
    sequences.push({
      id: `new-${i}`,
      parts: line(i),
      capturedAt: 2_000_000_000_000 + i,
    });
  sequences.push({
    id: 'old',
    parts: line(800),
    capturedAt: 1_000_000_000_000,
  });
  state.sequence.selectedId = 'old';
  coverage.refresh();
  source.calls[0].resolve(encodeCoverageTile(centre.tile, { sequences }));
  await settle();
  const [entry] = state.coverage.tiles.values();
  assert.ok(entry.sequences.has('old'), 'the selected line is drawn');
  coverage.highlight('old');
  assert.ok(state.coverage.highlight, 'the selected line is highlighted');
  coverage.clear();
});

test('on the Cesium renderer the lines drape on terrain and tiles, and the highlight stays on top', async () => {
  const added = [];
  const scene = {
    camera: { positionWC: new Cesium.Cartesian3(2e7, 0, 0) },
    frameState: { mode: Cesium.SceneMode.SCENE3D },
    primitives: {
      add: (primitive) => (added.push(primitive), primitive),
      remove: (primitive) => {
        const at = added.indexOf(primitive);
        if (at >= 0) added.splice(at, 1);
        return at >= 0;
      },
      get length() {
        return added.length;
      },
      get: (i) => added[i],
    },
    requestRender() {},
  };
  const { port } = createCesiumDraw({
    scene,
    report: (error) => assert.fail(error),
  });
  const { source, state, coverage, bytes } = setup({ draw: port });
  state.sequence.selectedId = 'seq-1';
  coverage.refresh();
  source.calls[0].resolve(bytes);
  await settle();
  const grounds = () => added.map((host) => host.get(host.length - 1));
  const [tile, highlight] = grounds();
  assert.equal(state.coverage.lastError, null);
  assert.equal(added.length, 2, 'the tile, then the highlight over it');
  assert.ok(tile instanceof Cesium.GroundPolylinePrimitive);
  assert.equal(tile.classificationType, Cesium.ClassificationType.BOTH);
  const [instance] = tile.geometryInstances;
  assert.equal(instance.id.id, `${PICK_PREFIX.sequence}seq-1`);
  assert.equal(instance.id.meta.pick, `${PICK_PREFIX.sequence}seq-1`);
  assert.equal(
    highlight.geometryInstances[0].geometry.width,
    COVERAGE_TUNING.lineWidthPx + 1,
  );
  assert.equal(
    added.at(-1).drawSetId,
    state.coverage.highlight.set.id,
    'drawn last, on top',
  );
  coverage.clear();
  assert.equal(added.length, 0, 'nothing left in the scene');
});

test('a new selection hands the highlight over; a filter that hides it lets the tiles go back', async () => {
  const { viewer, source, state, coverage, centre } = setup();
  const line = (dLat) => [
    [
      [centre.lon - 0.001, centre.lat + dLat],
      [centre.lon + 0.001, centre.lat + dLat],
    ],
  ];
  coverage.refresh();
  source.calls[0].resolve(
    encodeCoverageTile(centre.tile, {
      sequences: [
        { id: 'a', parts: line(0), isPano: true },
        { id: 'b', parts: line(0.0005) },
      ],
    }),
  );
  await settle();
  const [tile] = drawnLineSets(viewer, { empty: true });
  // An item drawn without a `show` shows.
  const shown = (id) =>
    tile.items.get(`${PICK_PREFIX.sequence}${id}`)?.show !== false;
  coverage.highlight('a');
  assert.deepEqual([shown('a'), shown('b')], [false, true]);
  coverage.highlight('b');
  assert.deepEqual([shown('a'), shown('b')], [true, false], 'a back, b hidden');
  const highlight = drawnLineSets(viewer).at(-1);
  assert.equal(
    [...highlight.items.values()][0].meta.sequenceId,
    'b',
    'the one set now draws b',
  );
  // 360° only: b is filtered out, so nothing is highlighted or hidden.
  state.sequence.selectedId = 'b';
  state.filter = { pano: 'pano', sinceDays: 0 };
  coverage.rebuild();
  assert.equal(state.coverage.highlight, null);
  assert.equal(shown('a'), true, 'the tile draws a itself again');
  coverage.clear();
});

test('a coverage line is placed at its nearest visible point', () => {
  const { state, coverage } = setup();
  const sequence = {
    id: 'cross',
    parts: [
      [
        [-1, 0],
        [1, 0],
      ],
    ],
  };
  state.coverage.tiles.set('tile', {
    sequences: new Map([[sequence.id, sequence]]),
  });
  const point = { lat: 0.5, lon: 0 };
  const rect = { west: -1, east: 1, south: -1, north: 1 };
  assert.equal(coverage.linesNear(point, Infinity, rect)[0].lon, 0);
  const [line] = coverage.linesNear(point, Infinity, rect, {
    visible: (at) => at.lon > 0.4,
    key: 'east',
  });
  assert.ok(line.lon > 0.4 && line.lon < 0.41);
});

test('a coverage tile that loads empty still dates the read', async () => {
  const { source, coverage, centre } = setup();
  assert.equal(coverage.stats().loadedAt, null);
  coverage.refresh();
  await settle();
  source.calls[0].resolve(encodeCoverageTile(centre.tile, { sequences: [] }));
  await settle();
  assert.equal(coverage.stats().count, 0);
  assert.ok(Number.isFinite(coverage.stats().loadedAt));
});

// Turning the camera to the sky after a partial read (one tile empty, one
// failed) must not turn that read into a confirmed zero that erases the
// remembered Inspect count.
test('sky after a partial read keeps the remembered count', async () => {
  const x = lonToTileX(-121.4944, 14);
  const y = latToTileY(38.5816, 14);
  const b = tileBounds(x, y, 14);
  // On the west edge of the tile: the view spans two tiles.
  const view = { lon: b.west, lat: (b.south + b.north) / 2, height: 900 };
  const viewer = fakeViewer(view);
  const source = deferredSource();
  const { calls } = source;
  const tileOf = (call) => {
    const [z, tx, ty] = call.key.split('/').map(Number);
    return { x: tx, y: ty, z };
  };
  const state = {
    viewer,
    services: {},
    enabled: true,
    providerOn: true,
    filter: { pano: 'all', sinceDays: 0 },
    context: {
      getFilter: () => resolveFilter(state.filter),
      isActive: () => state.enabled && state.providerOn,
      notify() {},
    },
    coverage: { ...freshCoverage(), blocked: null },
    sequence: { selectedId: null },
  };
  const coverage = createCoverage({ state, source });
  lastLoadedCounts.clear();
  const id = 'streetLevel';
  const record = () =>
    recordLoadedCounts(
      [{ id, enabled: true, stats: coverage.stats() }],
      () => true,
    );
  // A positive count remembered from an earlier view.
  lastLoadedCounts.set(id, {
    count: 7,
    at: Date.now() - 60_000,
    seenAt: Date.now() - 60_000,
  });
  coverage.refresh();
  await settle();
  assert.equal(calls.length, 2, 'two tiles wanted');
  calls[0].resolve(encodeCoverageTile(tileOf(calls[0]), { sequences: [] }));
  await settle();
  calls[1].reject(Object.assign(new Error('HTTP 500'), { status: 500 }));
  await settle();
  const partial = coverage.stats();
  assert.equal(partial.loading, false);
  assert.ok(partial.error, 'the failed tile shows an error');
  record();
  assert.equal(
    lastLoadedCounts.get(id)?.count,
    7,
    'partial view keeps the count',
  );
  // Camera turns to the sky: nothing wanted, no new read.
  view.sky = true;
  coverage.refresh();
  await settle();
  assert.equal(calls.length, 2, 'no further request');
  record();
  assert.equal(
    lastLoadedCounts.get(id)?.count,
    7,
    'no new read: the remembered count stays',
  );
});

/**
 * The line sets on screen: a set's lines show once it said `drawn` (draped
 * lines are built in the background), until it is disposed. `drawNow`
 * draws every set not drawn yet, as the renderer's next frames do.
 */
function screen(viewer) {
  const drawn = new Set();
  const live = () =>
    [...viewer.draw.sets.values()].filter(
      (set) => set.kind === 'lines' && !set.disposed,
    );
  return {
    lines: () =>
      live()
        .filter((set) => drawn.has(set.spec.id))
        .reduce((count, set) => count + set.items.size, 0),
    /** Draw one set, as the renderer does when its build ends first. */
    drawOne(id) {
      drawn.add(id);
      viewer.draw.drawn(id);
    },
    drawNow() {
      for (const set of live())
        if (!drawn.has(set.spec.id)) {
          drawn.add(set.spec.id);
          viewer.draw.drawn(set.spec.id);
        }
    },
  };
}

test('lines stay on screen through z14, z13 and z12, every tile drawn before the one under it goes', async () => {
  const { viewer, source, state, coverage, centre } = setup({
    capabilities: new Set(['setDrawn']),
  });
  const shown = screen(viewer);
  // Each zoom's tile under the view holds a line there; the others are empty.
  const answer = (z) => {
    for (const call of source.calls.filter(
      (c) => c.z === z && !c.answered && !c.signal?.aborted,
    )) {
      call.answered = true;
      const tile = {
        x: lonToTileX(centre.lon, z),
        y: latToTileY(centre.lat, z),
        z,
      };
      call.resolve(
        call.key === `${z}/${tile.x}/${tile.y}`
          ? encodeCoverageTile(tile, {
              sequences: [
                {
                  id: `seq-${z}`,
                  parts: [
                    [
                      [centre.lon - 0.001, centre.lat],
                      [centre.lon + 0.001, centre.lat],
                    ],
                  ],
                },
              ],
            })
          : new Uint8Array(0),
      );
    }
  };
  const counts = [];
  const look = (what) => {
    counts.push([what, shown.lines()]);
  };
  coverage.refresh();
  answer(14);
  await settle();
  shown.drawNow();
  look('z14 drawn');

  // Out to z13: its tile loads, its lines are not drawn yet.
  viewer.view.height = 3000;
  coverage.refresh();
  look('z13 asked');
  answer(13);
  await settle();
  look('z13 loaded, building');
  assert.equal(state.coverage.outgoing.size, 1, 'z14 stays while z13 builds');

  // Out to z12 before z13 is drawn.
  viewer.view.height = 8000;
  coverage.refresh();
  assert.equal(state.coverage.zoom, 12);
  look('z12 asked');
  answer(12);
  await settle();
  look('z12 loaded, building');

  // The renderer draws what is built: only now do the older lines go.
  shown.drawNow();
  look('z12 drawn');
  assert.equal(state.coverage.outgoing.size, 0, 'every older tile let go');
  for (const [what, lines] of counts) assert.ok(lines > 0, `${what}: ${lines}`);
  coverage.clear();
});

test('a z13 tile drawn lets the z14 tile under it go; one still building keeps it', async () => {
  const { viewer, source, state, coverage, bytes } = setup({
    capabilities: new Set(['setDrawn']),
  });
  const shown = screen(viewer);
  coverage.refresh();
  source.calls[0].resolve(bytes);
  await settle();
  shown.drawNow();
  viewer.view.height = 3000;
  coverage.refresh();
  for (const call of source.calls.filter((c) => c.z === 13))
    call.resolve(new Uint8Array(0));
  await settle();
  // Empty tiles draw no lines: they cover at once.
  assert.equal(state.coverage.outgoing.size, 0);
  assert.equal(shown.lines(), 0, 'z13 has no lines here');
  coverage.clear();
});

test('a dot whose ground read failed is hidden and not found, then shown on its ground once the read is asked again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const flush = async () => {
    for (let i = 0; i < 50; i++) await Promise.resolve();
  };
  const { viewer, source, state, centre } = setup();
  const floor = fakeGroundFloor(() => 10);
  const warm = floor.resolveGroundFloorCells;
  floor.FLOOR_RETRY_MS = 60_000;
  floor.down = true;
  floor.asked = 0;
  // The terrain service is down: a read falls back, the cells stay cold. A
  // fallback is stored once (the revision moves), then waits out its retry.
  let fellBack = false;
  floor.resolveGroundFloorCells = async (points) => {
    floor.asked++;
    if (!floor.down) return warm(points);
    if (!fellBack) floor.revision++;
    fellBack = true;
  };
  state.services.groundFloor = floor;
  const coverage = photoCoverage(state, source);
  coverage.refresh();
  source.calls[0].resolve(photoTile(centre));
  await flush();
  const [set] = liveDots(viewer);
  assert.deepEqual(
    [...set.items.values()].map((item) => [item.height, item.show]),
    [
      ['absolute', false],
      ['absolute', false],
    ],
    'hidden meanwhile, never clamped',
  );
  const near = { lon: centre.lon + 0.0001, lat: centre.lat };
  assert.equal(coverage.photoNear(near, 50), null, 'a click does not find it');
  const asked = floor.asked;
  t.mock.timers.tick(30_000);
  await flush();
  assert.equal(floor.asked, asked, 'not asked again while the read waits');
  floor.down = false;
  t.mock.timers.tick(32_000);
  await flush();
  assert.equal(floor.asked, asked + 1, 'asked again once the wait is over');
  const { toLonLatH } = await import('../../geo/index.js');
  const item = set.items.get('mly:photo:1:a');
  assert.equal(item.height, 'absolute', 'on its ground');
  assert.notEqual(item.show, false, 'shown');
  assert.ok(Math.abs(toLonLatH(item.pos).height - 11.5) < 0.01);
  assert.equal(coverage.photoNear(near, 50)?.image.id, '1', 'a click finds it');
  coverage.clear();
});

test('a click finds a dot across the date line', async () => {
  // The z14 tile at the date line's east side (x = 0), as in Fiji.
  const { source, state, centre } = setup({ at: [-179.995, -16.8] });
  const coverage = photoCoverage(state, source);
  coverage.refresh();
  const { west } = tileBounds(centre.tile.x, centre.tile.y, 14);
  assert.equal(west, -180);
  const bytes = encodeCoverageTile(centre.tile, {
    images: [{ id: 7, lon: west + 1e-6, lat: centre.lat, capturedAt: 1 }],
  });
  source.calls[0].resolve(bytes);
  await settle();
  const metresPerDegree = 111_320 * Math.cos((centre.lat * Math.PI) / 180);
  // 35 m west of it, on the other side of the line.
  const click = { lon: 180 - 35 / metresPerDegree, lat: centre.lat };
  const found = coverage.photoNear(click, 50);
  assert.equal(found?.image.id, '7');
  assert.ok(found.metres < 40);
  coverage.clear();
});

/** A line across the view centre `at`, in tile `tile`. */
function lineTile(tile, at, id = 'seq-line') {
  return encodeCoverageTile(tile, {
    sequences: [
      {
        id,
        parts: [
          [
            [at.lon - 0.0005, at.lat],
            [at.lon + 0.0005, at.lat],
          ],
        ],
      },
    ],
  });
}

test('a tile whose lines are written again by a filter change covers nothing until they say drawn', async () => {
  const { viewer, source, state, coverage } = setup({
    capabilities: new Set(['setDrawn']),
  });
  const shown = screen(viewer);
  // The corner shared by four z14 tiles of one z13 tile (odd x and y: its
  // north-west corner is the z13 tile's centre).
  const { tile } = tileCentre(viewer.view.lon, viewer.view.lat);
  const x = tile.x | 1;
  const y = tile.y | 1;
  const corner = tileBounds(x, y, 14);
  viewer.view.lon = corner.west;
  viewer.view.lat = corner.north;
  const parent = { x: x >> 1, y: y >> 1, z: 13 };
  viewer.view.height = 3000;
  coverage.refresh();
  for (const call of source.calls.filter((c) => c.z === 13))
    call.resolve(
      call.key === `13/${parent.x}/${parent.y}`
        ? lineTile(parent, viewer.view)
        : new Uint8Array(0),
    );
  await settle();
  shown.drawNow();
  const parentSets = drawnLineSets(viewer, { empty: true });
  assert.equal(parentSets.length, 1);
  // In to z14: one child loads and is drawn, the others still load.
  viewer.view.height = 900;
  coverage.refresh();
  const children = source.calls.filter((c) => c.z === 14);
  assert.ok(children.length > 1, `children: ${children.length}`);
  const [first, ...rest] = children;
  const [, fx, fy] = first.key.split('/').map(Number);
  first.resolve(lineTile({ x: fx, y: fy, z: 14 }, viewer.view));
  await settle();
  shown.drawNow();
  assert.equal(parentSets[0].disposed, false, 'the others still load');
  // A filter change writes the drawn child's lines again; the others then
  // land empty. The parent stays until the child's new lines say drawn.
  coverage.rebuild();
  for (const call of rest) call.resolve(new Uint8Array(0));
  await settle();
  assert.equal(parentSets[0].disposed, false, 'no blank while it rebuilds');
  assert.equal(state.coverage.outgoing.size, 1);
  for (const set of drawnLineSets(viewer, { empty: true }))
    if (!set.disposed) viewer.draw.drawn(set.spec.id);
  assert.equal(state.coverage.outgoing.size, 0, 'then the parent goes');
  coverage.clear();
});

test('a filter that leaves the new tile no lines lets the old tile go at once', async () => {
  const { viewer, source, state, coverage, bytes, centre } = setup({
    capabilities: new Set(['setDrawn']),
  });
  const shown = screen(viewer);
  coverage.refresh();
  source.calls[0].resolve(bytes);
  await settle();
  shown.drawNow();
  viewer.view.height = 3000;
  coverage.refresh();
  const under = `13/${centre.tile.x >> 1}/${centre.tile.y >> 1}`;
  for (const call of source.calls.filter((c) => c.z === 13))
    call.resolve(
      call.key === under
        ? lineTile(
            { x: centre.tile.x >> 1, y: centre.tile.y >> 1, z: 13 },
            viewer.view,
          )
        : new Uint8Array(0),
    );
  await settle();
  assert.equal(state.coverage.outgoing.size, 1, 'z13 still building');
  // Only 360° lines now: the z13 tile has none to draw, and covers at once.
  state.filter = { pano: 'pano', sinceDays: 0 };
  coverage.rebuild();
  assert.equal(state.coverage.outgoing.size, 0);
  coverage.clear();
});

test('a warm that finds the cell still waiting never puts the retry later', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const flush = async () => {
    for (let i = 0; i < 50; i++) await Promise.resolve();
  };
  const { source, state, centre } = setup();
  const floor = fakeGroundFloor(() => 10);
  const warm = floor.resolveGroundFloorCells;
  floor.FLOOR_RETRY_MS = 60_000;
  floor.down = true;
  floor.asked = 0;
  let fellBack = false;
  floor.resolveGroundFloorCells = async (points) => {
    floor.asked++;
    if (!floor.down) return warm(points);
    if (!fellBack) floor.revision++;
    fellBack = true;
  };
  state.services.groundFloor = floor;
  const coverage = photoCoverage(state, source);
  coverage.refresh();
  source.calls[0].resolve(photoTile(centre));
  await flush();
  const asked = floor.asked;
  // Halfway through the wait, the floor changes elsewhere: the tile looks
  // again and finds its cell still waiting.
  t.mock.timers.tick(30_000);
  floor.revision++;
  coverage.refresh();
  await flush();
  const revisits = floor.asked - asked;
  assert.ok(revisits >= 1, 'it looked again');
  floor.down = false;
  // The first retry, 61 s after the first read, still comes then.
  t.mock.timers.tick(32_000);
  await flush();
  assert.equal(floor.asked, asked + revisits + 1, 'retried on time');
  coverage.clear();
});

test('past the tile cap, quick zooms down to z11 never leave the screen without lines', async () => {
  const { viewer, source, state } = setup({
    capabilities: new Set(['setDrawn']),
  });
  // Two tiles a zoom, so every switch passes twice the cap.
  const coverage = createLineCoverage({
    state,
    fetchTile: async (tile, { signal }) =>
      decodeCoverageTile(
        await source.getTile('coverage', tile.z, tile.x, tile.y, { signal }),
        tile,
      ),
    zoomFor: mapillaryZoomFor,
    colors: COLORS,
    pickPrefix: PICK_PREFIX.sequence,
    renderKey: 'mapillary-coverage',
    tuning: { ...COVERAGE_TUNING, maxTiles: 2 },
    messages: { rateLimited: RATE_LIMITED_MESSAGE },
  });
  // A z11 tile corner (a corner at every finer zoom): each zoom wants several.
  const x11 = lonToTileX(viewer.view.lon, 11);
  const y11 = latToTileY(viewer.view.lat, 11);
  const corner = tileBounds(x11, y11, 11);
  viewer.view.lon = corner.west;
  viewer.view.lat = corner.north;
  const shown = screen(viewer);
  // Every tile holds a line at its centre.
  const answer = (z) => {
    for (const call of source.calls.filter(
      (c) => c.z === z && !c.answered && !c.signal?.aborted,
    )) {
      call.answered = true;
      const [, x, y] = call.key.split('/').map(Number);
      const b = tileBounds(x, y, z);
      call.resolve(
        lineTile(
          { x, y, z },
          { lon: (b.west + b.east) / 2, lat: (b.south + b.north) / 2 },
          `s-${call.key}`,
        ),
      );
    }
  };
  const counts = [];
  const look = (what) => counts.push([what, shown.lines()]);
  coverage.refresh();
  answer(14);
  await settle();
  shown.drawNow();
  look('z14 drawn');
  for (const [height, z] of [
    [3000, 13],
    [8000, 12],
    [30_000, 11],
  ]) {
    viewer.view.height = height;
    coverage.refresh();
    assert.equal(state.coverage.zoom, z);
    look(`z${z} asked`);
    answer(z);
    await settle();
    look(`z${z} loaded, building`);
    assert.ok(state.coverage.tiles.size + state.coverage.outgoing.size <= 6);
  }
  shown.drawNow();
  look('z11 drawn');
  for (const [what, lines] of counts) assert.ok(lines > 0, `${what}: ${lines}`);
  coverage.clear();
});

/** One tile's coverage, one tile wanted a zoom, over `setup()`'s source. */
function oneTileCoverage(state, source) {
  return createLineCoverage({
    state,
    fetchTile: async (tile, { signal }) =>
      decodeCoverageTile(
        await source.getTile('coverage', tile.z, tile.x, tile.y, { signal }),
        tile,
      ),
    zoomFor: mapillaryZoomFor,
    colors: COLORS,
    pickPrefix: PICK_PREFIX.sequence,
    renderKey: 'mapillary-coverage',
    tuning: { ...COVERAGE_TUNING, maxTiles: 1, maxSequences: 1000 },
    messages: { rateLimited: RATE_LIMITED_MESSAGE },
  });
}

/** `count` short lines across tile `key`'s centre: past 120, two line sets. */
function linesTile(key, count) {
  const [z, x, y] = key.split('/').map(Number);
  const b = tileBounds(x, y, z);
  const lon = (b.west + b.east) / 2;
  const lat = (b.south + b.north) / 2;
  const sequences = [];
  for (let i = 0; i < count; i++)
    sequences.push({
      id: `s-${key}-${i}`,
      parts: [
        [
          [lon - 0.0005, lat + i * 1e-5],
          [lon + 0.0005, lat + i * 1e-5],
        ],
      ],
    });
  return encodeCoverageTile({ x, y, z }, { sequences });
}

/** The line sets live now, in the order they were made. */
const liveLineSets = (viewer) =>
  [...viewer.draw.sets.values()].filter(
    (set) => set.kind === 'lines' && !set.disposed,
  );

/**
 * Up to z12 on one tile a zoom (twice the cap is 2): z14 loads (drawn when
 * `drawZ14`), z13 loads 121 lines in two sets of which only the first is
 * drawn, z12 loads. Returns the lines on screen at each step.
 */
async function partlyDrawnZooms({
  viewer,
  source,
  state,
  coverage,
  shown,
  drawZ14,
}) {
  const answer = (z, count) => {
    for (const call of source.calls.filter((c) => c.z === z && !c.answered)) {
      call.answered = true;
      call.resolve(linesTile(call.key, count));
    }
  };
  const counts = [];
  coverage.refresh();
  answer(14, 1);
  await settle();
  if (drawZ14) shown.drawNow();
  counts.push(['z14', shown.lines()]);
  viewer.view.height = 3000;
  coverage.refresh();
  const before = new Set(liveLineSets(viewer));
  answer(13, 121);
  await settle();
  const z13 = liveLineSets(viewer).filter((set) => !before.has(set));
  assert.equal(z13.length, 2, 'two sets');
  shown.drawOne(z13[0].spec.id);
  counts.push(['z13 half drawn', shown.lines()]);
  viewer.view.height = 8000;
  coverage.refresh();
  answer(12, 1);
  await settle();
  counts.push(['z12 loaded, building', shown.lines()]);
  return counts;
}

test('past the tile cap, a tile with some of its lines drawn stays; one that drew nothing goes first', async () => {
  const { viewer, source, state } = setup({
    capabilities: new Set(['setDrawn']),
  });
  const coverage = oneTileCoverage(state, source);
  const shown = screen(viewer);
  const counts = await partlyDrawnZooms({
    viewer,
    source,
    state,
    coverage,
    shown,
    drawZ14: false,
  });
  assert.deepEqual(
    [...state.coverage.outgoing.values()].map((entry) => entry.tile.z),
    [13],
    'the z14 tile, never drawn, went',
  );
  for (const [what, lines] of counts.slice(1))
    assert.ok(lines >= 120, `${what}: ${lines}`);
  coverage.clear();
});

test('a filter change past the tile cap keeps the tiles still drawing their old lines', async () => {
  const { viewer, source, state } = setup({
    capabilities: new Set(['setDrawn']),
  });
  const coverage = oneTileCoverage(state, source);
  const shown = screen(viewer);
  const counts = await partlyDrawnZooms({
    viewer,
    source,
    state,
    coverage,
    shown,
    drawZ14: true,
  });
  const total = () => state.coverage.tiles.size + state.coverage.outgoing.size;
  assert.equal(total(), 3, 'between twice and three times the cap');
  // A filter change writes every tile's lines again, none drawn yet: the
  // outgoing tiles still draw their old lines, and stay.
  coverage.rebuild();
  assert.equal(state.coverage.outgoing.size, 2, 'none still drawing goes');
  counts.push(['rebuilt', shown.lines()]);
  shown.drawNow();
  counts.push(['z12 drawn', shown.lines()]);
  for (const [what, lines] of counts) assert.ok(lines > 0, `${what}: ${lines}`);
  assert.equal(state.coverage.outgoing.size, 0, 'then they go');
  coverage.clear();
});
