import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fromDegrees, toLonLatH } from '../geo/ellipsoid.js';
import { bindRenderer } from '../render/rendererOf.js';
import { viewFrameOf } from '../geo/viewFrame.js';
import { poseAt } from '../testSupport/cameraPoses.mjs';
import { heightsOf, loadViewGround, viewGroundHeight } from './heights.js';

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);

const AUSTIN = { lon: -97.74, lat: 30.27 };

/**
 * A viewer double with a fake renderer whose query port answers `height` (a
 * number, or a function of the point and options) and records each call.
 */
function bound({
  height = 150,
  capabilities = ['sampleHeight'],
  ...query
} = {}) {
  const calls = [];
  const viewer = {};
  const answer = (point, options) =>
    typeof height === 'function' ? height(point, options) : height;
  const port = {
    sampleHeightNow(point, options) {
      calls.push(['now', { ...point }, options]);
      return answer(point, options);
    },
    async sampleHeight(points, options) {
      calls.push(['sample', points, options]);
      return points.map((point) => {
        const h = answer(point, options);
        return h === null
          ? null
          : { height: h, confidence: 1, source: 'tiles', lod: 'finest' };
      });
    },
    async clampToSurface(positions, options) {
      calls.push(['clamp', positions, options]);
      return positions.map((p) => {
        const { lon, lat } = toLonLatH(p);
        const h = answer({ lon, lat }, options);
        return h === null ? null : fromDegrees(lon, lat, h);
      });
    },
    ...query,
  };
  bindRenderer(viewer, { query: port, capabilities: new Set(capabilities) });
  return { viewer, calls, port };
}

const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

test('now asks the query port, seeing through the sets the caller excludes', () => {
  const { viewer, calls } = bound();
  assert.equal(heightsOf(viewer).now(AUSTIN, { exclude: ['own:1'] }), 150);
  assert.deepEqual(calls, [['now', AUSTIN, { exclude: ['own:1'] }]]);
});

test('now takes radians as a cartographic gives them', () => {
  const { viewer, calls } = bound();
  heightsOf(viewer).now({
    longitude: (AUSTIN.lon * Math.PI) / 180,
    latitude: (AUSTIN.lat * Math.PI) / 180,
  });
  const [[, point, options]] = calls;
  assert.ok(near(point.lon, AUSTIN.lon) && near(point.lat, AUSTIN.lat));
  assert.deepEqual(options, {});
});

test('a miss is null, whatever form it takes', () => {
  for (const height of [
    null,
    () => undefined,
    Number.NaN,
    () => {
      throw new Error('lost context');
    },
  ]) {
    const { viewer } = bound({ height });
    assert.equal(heightsOf(viewer).now(AUSTIN), null);
  }
  const { viewer, calls } = bound();
  assert.equal(heightsOf(viewer).now({ lon: 'x', lat: 1 }), null);
  assert.equal(calls.length, 0, 'a bad point is not asked');
  assert.equal(heightsOf({}).now(AUSTIN), null, 'no renderer, no height');
});

test('against picks the surface the port samples', () => {
  const { viewer, calls } = bound({
    height: (_, { against }) => (against === 'terrain' ? 140 : 150),
  });
  assert.equal(heightsOf(viewer).now(AUSTIN, { against: 'terrain' }), 140);
  assert.deepEqual(calls[0][2], { against: 'terrain' });
});

test('clampNow moves a position onto the surface, or misses with null', () => {
  const { viewer, calls } = bound();
  const position = fromDegrees(AUSTIN.lon, AUSTIN.lat, 0);
  const clamped = heightsOf(viewer).clampNow(position, { exclude: ['own:1'] });
  const at = toLonLatH(clamped);
  assert.ok(near(at.height, 150) && near(at.lon, AUSTIN.lon, 1e-9));
  assert.deepEqual(calls[0][2], { exclude: ['own:1'] });
  assert.equal(
    heightsOf(bound({ height: null }).viewer).clampNow(position),
    null,
  );
  assert.equal(heightsOf(viewer).clampNow({ x: Number.NaN, y: 0, z: 0 }), null);
  assert.equal(heightsOf(viewer).clampNow({ x: 0, y: 0, z: 0 }), null);
});

test('batch asks for the finest heights, null per miss and per bad point', async () => {
  const { viewer, calls } = bound({
    height: (point) => (point.lon === 0 ? null : 100),
  });
  const heights = await heightsOf(viewer).batch(
    [
      AUSTIN,
      { lon: 0, lat: 0 },
      { lon: 'bad' },
      { longitude: 0.1, latitude: 0.1 },
    ],
    { exclude: ['own:1'] },
  );
  assert.deepEqual(heights, [100, null, null, 100]);
  const [[, points, options]] = calls;
  assert.equal(points.length, 3, 'only valid points are asked');
  assert.deepEqual(options, { exclude: ['own:1'], mostDetailed: true });
});

test('batch can count an answer from the bare ellipsoid as a miss', async () => {
  const sources = ['terrain', 'ellipsoid'];
  const { viewer, calls } = bound({
    async sampleHeight(points, options) {
      calls.push(['sample', points, options]);
      return points.map((_, i) => ({
        height: 120,
        confidence: 1,
        source: sources[i],
        lod: 'finest',
      }));
    },
  });
  const points = [AUSTIN, { lon: 0, lat: 0 }];
  assert.deepEqual(await heightsOf(viewer).batch(points), [120, 120]);
  assert.deepEqual(
    await heightsOf(viewer).batch(points, {
      against: 'terrain',
      ellipsoidMisses: true,
    }),
    [120, null],
  );
  assert.deepEqual(calls.at(-1)[2], { against: 'terrain', mostDetailed: true });
});

test('batch misses everything without a renderer, and rejects when the query fails', async () => {
  assert.deepEqual(await heightsOf({}).batch([AUSTIN]), [null]);
  assert.deepEqual(await heightsOf({}).clampBatch([{ x: 1, y: 0, z: 0 }]), [
    null,
  ]);
  const { viewer } = bound({
    sampleHeight: async () => {
      throw new Error('scene destroyed');
    },
    clampToSurface: async () => {
      throw new Error('scene destroyed');
    },
  });
  await assert.rejects(heightsOf(viewer).batch([AUSTIN]), /destroyed/);
  await assert.rejects(
    heightsOf(viewer).clampBatch([{ x: 1, y: 0, z: 0 }]),
    /destroyed/,
  );
});

test('a destroyed scene fails the asynchronous queries', async () => {
  const viewer = { isDestroyed: () => true };
  await assert.rejects(heightsOf(viewer).batch([AUSTIN]), /destroyed/);
  await assert.rejects(
    heightsOf(viewer).clampBatch([{ x: 1, y: 0, z: 0 }]),
    /destroyed/,
  );
  assert.equal(heightsOf(viewer).now(AUSTIN), null);
});

test('clampBatch clamps copies and misses per position', async () => {
  const { viewer, calls } = bound({
    height: (point) => (point.lon > 0 ? null : 150),
  });
  const position = fromDegrees(AUSTIN.lon, AUSTIN.lat, 0);
  const [first, second] = await heightsOf(viewer).clampBatch([
    position,
    fromDegrees(10, 10, 0),
  ]);
  assert.ok(near(toLonLatH(first).height, 150));
  assert.equal(second, null);
  assert.notEqual(
    calls[0][1][0],
    position,
    'the caller’s position is not passed on',
  );
});

test('clampBatch answers null for a malformed position, sending only the rest', async () => {
  const { viewer, calls } = bound({
    height: (point) => (point.lon > 0 ? 20 : 150),
  });
  const result = await heightsOf(viewer).clampBatch([
    null,
    fromDegrees(AUSTIN.lon, AUSTIN.lat, 0),
    { x: Number.NaN, y: 0, z: 0 },
    fromDegrees(10, 10, 0),
  ]);
  assert.equal(result.length, 4);
  assert.equal(result[0], null);
  assert.ok(near(toLonLatH(result[1]).height, 150));
  assert.equal(result[2], null);
  assert.ok(near(toLonLatH(result[3]).height, 20));
  assert.equal(calls.at(-1)[1].length, 2);
});

test('clampBatch keeps its answers in place when the caller changes its positions meanwhile', async () => {
  const { viewer } = bound({ height: (point) => (point.lon > 0 ? 20 : 150) });
  const positions = [
    fromDegrees(AUSTIN.lon, AUSTIN.lat, 0),
    fromDegrees(10, 10, 0),
  ];
  const pending = heightsOf(viewer).clampBatch(positions);
  positions[0].x = Number.NaN;
  const [first, second] = await pending;
  assert.ok(near(toLonLatH(first).height, 150));
  assert.ok(near(toLonLatH(second).height, 20));
});

test('supported reports the renderer’s sampleHeight capability', () => {
  assert.deepEqual(heightsOf(bound().viewer).supported(), {
    surface: true,
    clamp: true,
  });
  assert.deepEqual(heightsOf(bound({ capabilities: [] }).viewer).supported(), {
    surface: false,
    clamp: false,
  });
  assert.deepEqual(heightsOf({}).supported(), { surface: false, clamp: false });
});

test('supported answers without allocating', () => {
  const { viewer } = bound();
  assert.equal(heightsOf(viewer).supported(), heightsOf(viewer).supported());
});

test('one service per host', () => {
  const { viewer } = bound();
  assert.equal(heightsOf(viewer), heightsOf(viewer));
  assert.notEqual(heightsOf(viewer), heightsOf(bound().viewer));
});

test('a view is tested at the ground floor under Google 3D, at what is drawn until its cell loads', () => {
  const { calls, port } = bound({ height: 302 });
  const viewer = {};
  let floor = -18;
  let globeShown = false;
  const warmed = [];
  const floors = {
    cachedGroundFloor: (lat, lon) =>
      lat === AUSTIN.lat && lon === AUSTIN.lon ? floor : null,
    warmGroundFloor: (points) => warmed.push(...points),
  };
  bindRenderer(viewer, {
    query: port,
    capabilities: new Set(['sampleHeight']),
    globe: { isGlobeVisible: () => globeShown },
  });
  assert.equal(viewGroundHeight(viewer, AUSTIN, floors), -18);
  assert.deepEqual([calls, warmed], [[], []]);
  floor = null;
  assert.equal(viewGroundHeight(viewer, AUSTIN, floors), 302);
  assert.deepEqual(warmed, [AUSTIN]);
  // A floor its caller waited for stands in before what is drawn.
  calls.length = 0;
  assert.equal(viewGroundHeight(viewer, AUSTIN, floors, -20), -20);
  assert.deepEqual([calls, warmed], [[], [AUSTIN, AUSTIN]]);
  floor = -18;
  assert.equal(viewGroundHeight(viewer, AUSTIN, floors, -20), -18);
  globeShown = true;
  assert.equal(viewGroundHeight(viewer, AUSTIN, floors), 302);
  assert.deepEqual(calls.at(-1), ['now', AUSTIN, { against: 'terrain' }]);
});

/** Google 3D over ground floor cells that load only when a resolve is awaited. */
function coldGround({ loads = true, late = null, globeShown = false } = {}) {
  const { calls, port } = bound({ height: 1902 });
  const viewer = {};
  bindRenderer(viewer, {
    query: port,
    capabilities: new Set(['sampleHeight']),
    globe: { isGlobeVisible: () => globeShown },
  });
  const loaded = new Set();
  const asked = [];
  const cell = (lat, lon) => `${lat.toFixed(3)},${lon.toFixed(3)}`;
  const floors = {
    cachedGroundFloor: (lat, lon) => (loaded.has(cell(lat, lon)) ? 1600 : null),
    warmGroundFloor() {},
    async resolveGroundFloorCellsBounded(points, { signal }) {
      asked.push({ points, signal });
      if (loads) for (const { lat, lon } of points) loaded.add(cell(lat, lon));
      return { late };
    },
  };
  return { viewer, floors, asked, calls };
}

test('a view that waits for its ground is not tested at a roof', async () => {
  const { viewer, floors, asked, calls } = coldGround();
  const pose = poseAt(39.74, -104.99, 2400, 0, -45);
  const frameOn = (groundAt) => viewFrameOf(pose, groundAt);
  assert.equal(await loadViewGround(viewer, frameOn, floors), 1600);
  // The height at the first centre moved it to a second cell.
  assert.equal(asked.length, 2);
  const frame = frameOn((at) => viewGroundHeight(viewer, at, floors));
  assert.equal(frame.groundM, 1600);
  assert.deepEqual(calls, []);
  await loadViewGround(viewer, frameOn, floors);
  assert.equal(asked.length, 2, 'loaded cells are not asked for again');
});

test('the wait for the ground of a view is bounded', async () => {
  const pose = poseAt(39.74, -104.99, 2400, 0, -45);
  const frameOn = (groundAt) => viewFrameOf(pose, groundAt);
  const asks = async (options, signal) => {
    const { viewer, floors, asked } = coldGround(options);
    const waitedM = await loadViewGround(viewer, frameOn, floors, signal);
    assert.equal(waitedM, options.answers ?? null);
    return asked.length;
  };
  assert.equal(await asks({ globeShown: true }), 0);
  assert.equal(await asks({ loads: false }), 2);
  assert.equal(await asks({ late: Promise.resolve(), answers: 1600 }), 1);
  assert.equal(await asks({ answers: 1600 }, AbortSignal.abort()), 1);
  await loadViewGround({}, frameOn, undefined);
});

test('a floor waited for stands in for the same view, not for another place', async () => {
  /** The view takes the next pose during each wait; the last wait runs late. */
  const waitedOver = async (...poses) => {
    const { viewer, floors } = coldGround();
    const load = floors.resolveGroundFloorCellsBounded;
    let at = 0;
    floors.resolveGroundFloorCellsBounded = async (...args) => {
      await load(...args);
      return { late: ++at === poses.length - 1 ? Promise.resolve() : null };
    };
    const frameOn = (groundAt) => viewFrameOf(poses[at], groundAt);
    return loadViewGround(viewer, frameOn, floors);
  };
  const eye = (lat, heading = 0) => poseAt(lat, -104.99, 2400, heading, -30);
  const street = (lat) => poseAt(lat, -73.98, -31, 0, -5);
  // Followed for 300 m, over high ground and at an eye under the ellipsoid.
  assert.equal(await waitedOver(eye(39.74), eye(39.7427)), 1600);
  assert.equal(await waitedOver(street(40.75), street(40.7527)), 1600);
  // Flown 20 km away, in the first wait or the second, and turned round.
  assert.equal(await waitedOver(eye(39.74), eye(39.92)), null);
  assert.equal(await waitedOver(eye(39.74), eye(39.7427), eye(39.92)), null);
  assert.equal(await waitedOver(eye(39.74), eye(39.74, 90)), null);
});

test('height queries go through the service', () => {
  // The app asks the query port through src/queries/heights.js; a site that
  // asks the port's height members itself, or Cesium directly, bypasses it.
  const SERVICE = 'src/queries/heights.js';
  // The renderer contract's own height members, and the renderer, stub and suite
  // that implement and call them: the Cesium adapter answers them through
  // this service.
  const CONTRACT = /^src\/render\/(contract|stub|conformance|cesium)\//;
  // Sites that asked the query port's height members before this service
  // went onto the port; each is to move onto `heightsOf`, and none is to be
  // added.
  const KNOWN = new Set([
    'src/layers/alpr/overlay.js',
    'src/layers/streetLevel/cameraFraming.js',
    'src/layers/streetLevel/view.js',
  ]);
  const NAMES =
    'sampleHeight|sampleHeightNow|clampToSurface|clampToHeight|sampleHeightMostDetailed|clampToHeightMostDetailed|getHeight';
  const direct = new RegExp(
    `\\.(${NAMES})\\b|\\[\\s*['"\`](${NAMES})['"\`]\\s*\\]|\\bsampleTerrain(MostDetailed)?\\b`,
  );
  /** A file's code without its comments. */
  const codeOf = (file) =>
    fs
      .readFileSync(path.join(ROOT, file), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
  const walk = (dir) =>
    fs
      .readdirSync(path.join(ROOT, dir), { withFileTypes: true })
      .flatMap((entry) => {
        const rel = path.join(dir, entry.name);
        if (entry.isDirectory()) return walk(rel);
        return /\.(js|vue)$/.test(entry.name) ? [rel] : [];
      });
  const offenders = walk('src').filter((file) => {
    const posix = file.split(path.sep).join('/');
    if (posix === SERVICE || CONTRACT.test(posix) || KNOWN.has(posix))
      return false;
    return direct.test(codeOf(file));
  });
  assert.deepEqual(offenders, []);
  // A known site that has moved onto the service leaves the list.
  const stale = [...KNOWN].filter((file) => !direct.test(codeOf(file)));
  assert.deepEqual(stale, []);
});
