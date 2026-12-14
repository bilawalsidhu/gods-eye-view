// A pad on high ground (Jiuquan sits about 1 km up): the climb starts on the
// ground, also when the ground height arrives after the path was built.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fromDegrees, toCartographicRadians } from '../../geo/ellipsoid.js';
import { createState } from './state.js';
import { createRendering } from './rendering.js';
import { createPaths } from './paths.js';

const { liftAboveGround } = createPaths();

const heights = (path) =>
  path.map((point) => Math.round(toCartographicRadians(point).height));

test('the lift is the pad height at liftoff and fades out over the climb', () => {
  const path = [0, 10_000, 40_000].map((height) =>
    fromDegrees(100, 40, height),
  );
  liftAboveGround(path, 1_000);
  const [pad, climb, high] = heights(path);
  assert.equal(pad, 1_000);
  assert.ok(climb > 10_000 && climb < 11_000, 'less of it higher up');
  assert.equal(high, 40_000, 'none above the fade');
});

test('a path built before its pad height arrived is lifted once it is known', () => {
  const state = createState();
  const launch = { id: 'jq', lat: 40.96, lon: 100.29 };
  state._launches = [launch];
  const ascentPath = [0, 5_000].map((height) =>
    fromDegrees(launch.lon, launch.lat, height),
  );
  state._replayTracks.set(launch.id, { ascentPath, groundM: 0 });
  let ground;
  const rendering = createRendering({
    state,
    services: {
      satellites: {},
      groundFloor: { cachedGroundFloor: () => ground, warmGroundFloor() {} },
    },
    parts: { paths: createPaths() },
  });
  assert.equal(rendering.liftReplayPath(launch.id), false, 'not known yet');
  assert.deepEqual(heights(ascentPath), [0, 5_000]);
  ground = 1_000;
  assert.equal(rendering.liftReplayPath(launch.id), true);
  assert.equal(heights(ascentPath)[0], 1_000, 'the climb starts on the ground');
  assert.equal(rendering.liftReplayPath(launch.id), false, 'lifted once');
  assert.equal(heights(ascentPath)[0], 1_000);
});

test('starting a replay lifts a path whose pad height arrived after it was built', async () => {
  const { bindRenderer } = await import('../../render/rendererOf.js');
  const { createReplay } = await import('./replay.js');
  const state = createState();
  const launch = { id: 'jq', lat: 40.96, lon: 100.29 };
  state._launches = [launch];
  state._enabled = true;
  const ascentPath = [0, 5_000].map((height) =>
    fromDegrees(launch.lon, launch.lat, height),
  );
  state._replayTracks.set(launch.id, {
    ascentPath,
    groundM: 0,
    ascentDurationSec: 60,
  });
  const viewer = {};
  const unbind = bindRenderer(viewer, {
    // Any other camera call the replay makes is a no-op here.
    camera: new Proxy(
      { pose: () => ({ height: 1e6 }), on: () => () => {}, followed: null },
      { get: (target, key) => (key in target ? target[key] : () => {}) },
    ),
    frame: { on: () => () => {} },
  });
  state._viewer = viewer;
  const noop = () => {};
  const parts = { paths: createPaths() };
  parts.rendering = createRendering({
    state,
    services: {
      satellites: {},
      groundFloor: { cachedGroundFloor: () => 1_000, warmGroundFloor: noop },
    },
    parts,
  });
  Object.assign(parts, {
    selection: { stopMissionZoomAnchor: noop },
    camera: { replayInitialCameraHeading: () => 0 },
    panel: { publishPanel: noop },
    overlays: { syncMissionOverlayEntries: noop },
    policyHelpers: { releaseAircraftTracking: noop },
  });
  parts.replay = createReplay({ state, parts });
  try {
    parts.replay.startMissionReplay(launch.id);
    assert.equal(
      heights(ascentPath)[0],
      1_000,
      'the replay climbs from the ground',
    );
  } finally {
    unbind();
  }
});
