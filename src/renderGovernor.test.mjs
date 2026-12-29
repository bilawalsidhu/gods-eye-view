import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  installRenderGovernor,
  holdContinuousRender,
  releaseContinuousRender,
  governorRequestRender,
  getRenderGovernorDiagnostics,
  _resetRenderGovernorForTest,
  uninstallRenderGovernor,
  DEFAULT_FRAME_RATE,
  setFrameRateCap,
  frameRateCap,
  isUpdateFrame,
  updateFrameNow,
  updateFrameTime,
} from './renderGovernor.js';
import { framePortFor } from './testSupport/fakeFramePort.mjs';

function makeViewer() {
  const calls = { requestRender: 0 };
  const scene = {
    requestRenderMode: false,
    maximumRenderTimeChange: 0,
    requestRender() {
      calls.requestRender += 1;
    },
  };
  return { viewer: { scene }, scene, calls };
}

beforeEach(() => _resetRenderGovernorForTest());

test('install with zero holds leaves the loop on demand', () => {
  const { viewer, scene } = makeViewer();
  installRenderGovernor(framePortFor(viewer.scene));
  assert.equal(scene.requestRenderMode, true);
  assert.equal(getRenderGovernorDiagnostics().mode, 'idle');
});

test('holds taken before install apply at install', () => {
  holdContinuousRender('boot');
  const { viewer, scene } = makeViewer();
  installRenderGovernor(framePortFor(viewer.scene));
  assert.equal(scene.requestRenderMode, false);
  releaseContinuousRender('boot');
  assert.equal(scene.requestRenderMode, true);
});

test('uninstall gives back what the governor holds on the port', () => {
  const { viewer, scene } = makeViewer();
  const frame = framePortFor(viewer.scene);
  installRenderGovernor(frame);
  holdContinuousRender('flights');
  assert.equal(scene.requestRenderMode, false);
  uninstallRenderGovernor(frame);
  assert.equal(scene.requestRenderMode, true);
  assert.deepEqual(getRenderGovernorDiagnostics().holds, []);
});

test('install needs a frame port', () => {
  assert.throws(() => installRenderGovernor({ scene: {} }), TypeError);
});

test('a hold flips to continuous; releasing the last hold returns to idle with a settling frame', () => {
  const { viewer, scene, calls } = makeViewer();
  installRenderGovernor(framePortFor(viewer.scene));
  const settleBaseline = calls.requestRender;
  holdContinuousRender('flights');
  assert.equal(scene.requestRenderMode, false);
  assert.equal(getRenderGovernorDiagnostics().mode, 'continuous');
  releaseContinuousRender('flights');
  assert.equal(scene.requestRenderMode, true);
  // Entering idle renders one settling frame.
  assert.equal(calls.requestRender, settleBaseline + 1);
});

test('holds are identity-keyed: double-hold cannot leak, double-release cannot corrupt', () => {
  const { viewer, scene } = makeViewer();
  installRenderGovernor(framePortFor(viewer.scene));
  holdContinuousRender('traffic');
  holdContinuousRender('traffic');
  releaseContinuousRender('traffic');
  assert.equal(
    scene.requestRenderMode,
    true,
    'single release clears an idempotent double-hold',
  );
  releaseContinuousRender('traffic');
  releaseContinuousRender('never-held');
  assert.equal(scene.requestRenderMode, true);
});

test('mode stays continuous until the LAST holder releases', () => {
  const { viewer, scene } = makeViewer();
  installRenderGovernor(framePortFor(viewer.scene));
  holdContinuousRender('flights');
  holdContinuousRender('satellites');
  releaseContinuousRender('flights');
  assert.equal(scene.requestRenderMode, false);
  assert.deepEqual(getRenderGovernorDiagnostics().holds, ['satellites']);
  releaseContinuousRender('satellites');
  assert.equal(scene.requestRenderMode, true);
});

test('governorRequestRender forwards to the scene and records reasons only in idle mode', () => {
  const { viewer, calls } = makeViewer();
  installRenderGovernor(framePortFor(viewer.scene));
  const baseline = calls.requestRender;
  governorRequestRender('layer-tick:earthquakes');
  assert.equal(calls.requestRender, baseline + 1);
  assert.equal(
    getRenderGovernorDiagnostics().recentRequests.at(-1).reason,
    'layer-tick:earthquakes',
  );
  holdContinuousRender('flights');
  const idleRequests = getRenderGovernorDiagnostics().recentRequests.length;
  governorRequestRender('slider');
  assert.equal(
    getRenderGovernorDiagnostics().recentRequests.length,
    idleRequests,
    'continuous-mode requests are not recorded as idle diagnostics',
  );
});

test('hold/release/request are safe no-ops before install (test environments without a viewer)', () => {
  holdContinuousRender('flights');
  releaseContinuousRender('flights');
  governorRequestRender('noop');
  assert.equal(getRenderGovernorDiagnostics().installed, false);
});

test('holds registered before install apply at install time', () => {
  holdContinuousRender('flights');
  const { viewer, scene } = makeViewer();
  installRenderGovernor(framePortFor(viewer.scene));
  assert.equal(
    scene.requestRenderMode,
    false,
    'pre-install hold keeps continuous mode',
  );
  releaseContinuousRender('flights');
  assert.equal(scene.requestRenderMode, true);
});

/** A camera port double: `moveStart`/`moveEnd` listeners and a pose. */
function makeCamera({ position = null, direction = null } = {}) {
  const listeners = { moveStart: new Set(), moveEnd: new Set() };
  const camera = {
    position,
    direction,
    on(event, cb) {
      listeners[event]?.add(cb);
      return () => listeners[event]?.delete(cb);
    },
    pose: () =>
      camera.position
        ? { position: camera.position, direction: camera.direction }
        : null,
    raise(event) {
      for (const cb of [...listeners[event]]) cb();
    },
    size: (event) => listeners[event].size,
  };
  return camera;
}

test('unlimited, the loop ticks at the display rate, idle or held', () => {
  // Unlimited: the rates the holds ask for, uncapped by the user's.
  setFrameRateCap(0);
  const { viewer, scene } = makeViewer();
  installRenderGovernor(framePortFor(viewer.scene));
  assert.equal(scene.targetFps, 0, 'idle at install');
  holdContinuousRender('flights');
  assert.equal(scene.targetFps, 0, 'held: the display rate');
  releaseContinuousRender('flights');
  assert.equal(scene.targetFps, 0);
});

test('a hold already out at install draws at the display rate', () => {
  // Unlimited: the rates the holds ask for, uncapped by the user's.
  setFrameRateCap(0);
  holdContinuousRender('boot');
  const { viewer, scene } = makeViewer();
  installRenderGovernor(framePortFor(viewer.scene));
  assert.equal(scene.targetFps, 0);
  releaseContinuousRender('boot');
  assert.equal(scene.targetFps, 0);
});

test('the renderer holding the loop itself (animated visual styles) also draws at the display rate', () => {
  // Unlimited: the rates the holds ask for, uncapped by the user's.
  setFrameRateCap(0);
  const { viewer, scene } = makeViewer();
  const frame = framePortFor(viewer.scene);
  installRenderGovernor(frame);
  const release = frame.holdContinuous('effects:animated');
  assert.equal(scene.targetFps, 0, 'held by the renderer');
  holdContinuousRender('flights');
  release();
  assert.equal(scene.targetFps, 0, 'still held by flights');
  releaseContinuousRender('flights');
  assert.equal(scene.targetFps, 0);
  // Uninstalled, the governor no longer sets the rate.
  uninstallRenderGovernor(frame);
  frame.holdContinuous('effects:animated');
  assert.equal(scene.targetFps, 0);
});

test('a camera move holds continuous render from moveStart to moveEnd', () => {
  const { viewer, scene } = makeViewer();
  const frame = framePortFor(viewer.scene);
  const camera = makeCamera();
  installRenderGovernor(frame, { camera });
  camera.raise('moveStart');
  assert.equal(scene.requestRenderMode, false);
  assert.deepEqual(getRenderGovernorDiagnostics().holds, ['camera']);
  camera.raise('moveEnd');
  assert.equal(scene.requestRenderMode, true);
  // Installing again does not double the listeners; uninstall removes them.
  installRenderGovernor(frame, { camera });
  assert.equal(camera.size('moveStart'), 1);
  uninstallRenderGovernor(frame);
  assert.equal(camera.size('moveStart'), 0);
  assert.equal(camera.size('moveEnd'), 0);
});

function fakeTimers() {
  const queue = new Map();
  let next = 1;
  return {
    setTimeout: (fn) => {
      queue.set(next, fn);
      return next++;
    },
    clearTimeout: (id) => queue.delete(id),
    run() {
      const due = [...queue.entries()];
      queue.clear();
      for (const [, fn] of due) fn();
    },
    get pending() {
      return queue.size;
    },
  };
}

test('a camera that drifts by rounding errors and never raises moveEnd still releases its hold', () => {
  const { viewer, scene } = makeViewer();
  const timers = fakeTimers();
  const camera = makeCamera({
    position: { x: 6_400_000, y: 0, z: 0 },
    direction: { x: -1, y: 0, z: 0 },
  });
  installRenderGovernor(framePortFor(viewer.scene), { camera, ...timers });
  camera.raise('moveStart');
  assert.equal(scene.requestRenderMode, false);
  // Still moving: the hold stays.
  camera.position = { x: 6_399_000, y: 0, z: 0 };
  timers.run();
  assert.equal(scene.requestRenderMode, false);
  // Drifting by far less than a millimetre: half a second of this is at rest.
  camera.position = { x: 6_399_000 + 1e-7, y: 0, z: 0 };
  timers.run();
  timers.run();
  assert.equal(scene.requestRenderMode, true);
  // A later move with no new moveStart takes the hold again.
  camera.position = { x: 6_000_000, y: 0, z: 0 };
  timers.run();
  assert.equal(scene.requestRenderMode, false);
  // moveEnd stops the sampling and releases.
  camera.raise('moveEnd');
  assert.equal(scene.requestRenderMode, true);
  assert.equal(timers.pending, 0);
});

test('sampling keeps running until moveEnd, so a move after a long drift still takes the hold', () => {
  const { viewer, scene } = makeViewer();
  const timers = fakeTimers();
  const camera = makeCamera({
    position: { x: 1, y: 0, z: 0 },
    direction: { x: -1, y: 0, z: 0 },
  });
  installRenderGovernor(framePortFor(viewer.scene), { camera, ...timers });
  camera.raise('moveStart');
  // Ten minutes at rest (2,400 samples): released, still sampling.
  for (let i = 0; i < 2_400; i++) timers.run();
  assert.equal(scene.requestRenderMode, true);
  assert.equal(timers.pending, 1);
  camera.position = { x: 1_000, y: 0, z: 0 };
  timers.run();
  assert.equal(scene.requestRenderMode, false);
});

test('installing again drops a camera hold the old listeners can no longer release', () => {
  const { viewer, scene } = makeViewer();
  const timers = fakeTimers();
  const frame = framePortFor(viewer.scene);
  const camera = makeCamera();
  installRenderGovernor(frame, { camera, ...timers });
  camera.raise('moveStart');
  assert.equal(scene.requestRenderMode, false);
  installRenderGovernor(frame, { camera, ...timers });
  assert.equal(scene.requestRenderMode, true);
  assert.equal(timers.pending, 0);
});

test('no hold lowers the frame rate: held or not, the loop draws at the cap', () => {
  for (const cap of [60, 144, 0]) {
    _resetRenderGovernorForTest();
    setFrameRateCap(cap);
    const { viewer, scene } = makeViewer();
    const frame = framePortFor(viewer.scene);
    installRenderGovernor(frame);
    assert.equal(scene.targetFps, cap, `idle at ${cap}`);
    holdContinuousRender('satellites', { updateFps: 15 });
    assert.equal(scene.targetFps, cap, 'a layer updating at 15');
    holdContinuousRender('flights', { updateFps: 30 });
    assert.equal(scene.targetFps, cap, 'and one at 30');
    holdContinuousRender('flights', { updateFps: 20 });
    assert.equal(scene.targetFps, cap, 'a holder lowering its rate');
    const release = frame.holdContinuous('effects:animated');
    holdContinuousRender('traffic');
    assert.equal(scene.targetFps, cap, 'holds without a rate');
    release();
    releaseContinuousRender('traffic');
    releaseContinuousRender('flights');
    releaseContinuousRender('satellites');
    assert.equal(scene.targetFps, cap, 'idle again');
  }
});

/** Which of `ticks` ticks, `dt` seconds apart from `from` ms, are `owner`'s
 *  update frames. */
function updateFramesOf(frame, owner, ticks, dt, from = 0) {
  const seen = [];
  for (let i = 0; i < ticks; i++) {
    frame.tick({ now: from + i * dt * 1000, dt });
    seen.push(isUpdateFrame(owner));
  }
  return seen;
}

test('each rated owner updates at its own rate, whatever else holds, the map every frame', () => {
  const { viewer, scene } = makeViewer();
  const frame = framePortFor(viewer.scene);
  installRenderGovernor(frame);
  holdContinuousRender('satellites', { updateFps: 15 });
  holdContinuousRender('flights', { updateFps: 30 });
  assert.equal(scene.targetFps, DEFAULT_FRAME_RATE);
  const flights = [];
  const satellites = [];
  for (let i = 0; i < 8; i++) {
    frame.tick({ now: (i * 1000) / 60, dt: 1 / 60 });
    flights.push(isUpdateFrame('flights'));
    satellites.push(isUpdateFrame('satellites'));
  }
  // At 60 frames a second, 30 updates is every other frame and 15 every
  // fourth: one owner's rate never lifts another's.
  assert.deepEqual(flights, [
    true,
    false,
    true,
    false,
    true,
    false,
    true,
    false,
  ]);
  assert.deepEqual(satellites, [
    true,
    false,
    false,
    false,
    true,
    false,
    false,
    false,
  ]);
  // A layer holding with no rate (a moving transit fleet) changes neither.
  holdContinuousRender('transit');
  const before = updateFramesOf(frame, 'satellites', 4, 1 / 60, 1000);
  assert.equal(before.filter(Boolean).length, 1);
  assert.equal(isUpdateFrame('transit'), true, 'its own: every frame');
  releaseContinuousRender('transit');
  // At 120, 20 a second is every sixth frame.
  holdContinuousRender('flights', { updateFps: 20 });
  assert.deepEqual(updateFramesOf(frame, 'flights', 9, 1 / 120, 2000), [
    true,
    false,
    false,
    false,
    false,
    false,
    true,
    false,
    false,
  ]);
  // At 144, 30 a second: one in about five, never two in a row.
  holdContinuousRender('flights', { updateFps: 30 });
  const at144 = updateFramesOf(frame, 'flights', 144, 1 / 144, 3000);
  assert.equal(at144.filter(Boolean).length, 30);
  assert.ok(!at144.some((shown, i) => shown && at144[i + 1]));
});

test('every frame is an update frame while the camera moves, a target is followed or the clock plays', () => {
  const { viewer } = makeViewer();
  const frame = framePortFor(viewer.scene);
  installRenderGovernor(frame);
  assert.equal(isUpdateFrame('flights'), true, 'no hold: every frame');
  holdContinuousRender('flights', { updateFps: 30 });
  frame.tick({ now: 0, dt: 1 / 60 });
  frame.tick({ now: 16, dt: 1 / 60 });
  assert.equal(isUpdateFrame('flights'), false);
  for (const owner of ['camera', 'tracked-entity', 'world-time']) {
    holdContinuousRender(owner);
    assert.equal(isUpdateFrame('flights'), true, `${owner}: from the hold on`);
    assert.ok(
      Number.isFinite(updateFrameTime('flights')),
      'its own time still, so it never steps back',
    );
    releaseContinuousRender(owner);
    assert.equal(isUpdateFrame('flights'), false, `${owner} let go`);
  }
  // The renderer's own holds (animated styles) change nothing.
  const release = frame.holdContinuous('effects:animated');
  assert.equal(isUpdateFrame('flights'), false);
  release();
  releaseContinuousRender('flights');
  assert.equal(isUpdateFrame('flights'), true, 'no rate: every frame');
});

test('an owner taking a rate another owner has updates at once, on a beat of its own', () => {
  const { viewer } = makeViewer();
  const frame = framePortFor(viewer.scene);
  installRenderGovernor(frame);
  holdContinuousRender('traffic', { updateFps: 15 });
  frame.tick({ now: 0, dt: 1 / 60 });
  frame.tick({ now: 16.7, dt: 1 / 60 });
  holdContinuousRender('flights', { updateFps: 15 });
  assert.equal(isUpdateFrame('flights'), true, 'its first frame is one');
  frame.tick({ now: 33.3, dt: 1 / 60 });
  assert.equal(isUpdateFrame('flights'), true, 'and its beat starts there');
  assert.equal(isUpdateFrame('traffic'), false, "traffic's is its own");
});

test('after the camera stops, an owner resumes from the last frame it moved, never earlier', () => {
  let wall = 1_000;
  const { viewer } = makeViewer();
  const frame = framePortFor(viewer.scene);
  installRenderGovernor(frame, { wallClock: () => wall });
  holdContinuousRender('satellites', { updateFps: 15 });
  frame.tick({ now: 0, dt: 1 / 60 });
  holdContinuousRender('camera');
  wall = 1_017;
  frame.tick({ now: 16.7, dt: 1 / 60 });
  wall = 1_033;
  frame.tick({ now: 33.3, dt: 1 / 60 });
  releaseContinuousRender('camera');
  wall = 1_050;
  frame.tick({ now: 50, dt: 1 / 60 });
  assert.equal(isUpdateFrame('satellites'), false);
  assert.equal(updateFrameTime('satellites'), 1_033, 'the last moving frame');
  wall = 1_100;
  frame.tick({ now: 100, dt: 1 / 60 });
  assert.equal(isUpdateFrame('satellites'), true, 'a period after it');
});

test('a hold with a rate taken part way through a tick reads the time now', () => {
  let wall = 1_000;
  let page = 10;
  const { viewer } = makeViewer();
  const frame = framePortFor(viewer.scene);
  installRenderGovernor(frame, {
    wallClock: () => wall,
    pageClock: () => page,
  });
  frame.tick({ now: 0, dt: 1 / 60 });
  wall = 5_000;
  page = 4_010;
  holdContinuousRender('flights', { updateFps: 30 });
  assert.equal(isUpdateFrame('flights'), true);
  assert.equal(updateFrameTime('flights'), 5_000);
  assert.equal(updateFrameNow('flights'), 4_010);
});

test("an owner's update frame time is the wall time of its last update frame, while it has a rate", () => {
  let wall = 1_000;
  const { viewer } = makeViewer();
  const frame = framePortFor(viewer.scene);
  installRenderGovernor(frame, { wallClock: () => wall });
  holdContinuousRender('flights', { updateFps: 30 });
  frame.tick({ now: 0, dt: 1 / 60 });
  assert.equal(updateFrameTime('flights'), 1_000);
  wall = 1_016;
  frame.tick({ now: 16, dt: 1 / 60 });
  assert.equal(updateFrameTime('flights'), 1_000, 'held still between them');
  wall = 1_033;
  frame.tick({ now: 33, dt: 1 / 60 });
  assert.equal(updateFrameTime('flights'), 1_033);
  assert.ok(Number.isNaN(updateFrameTime('transit')), 'an owner with no rate');
  releaseContinuousRender('flights');
  assert.ok(
    Number.isNaN(updateFrameTime('flights')),
    "the renderer's own time",
  );
});

for (const [cap, expected, label] of [
  [undefined, DEFAULT_FRAME_RATE, 'the default cap, 60'],
  [60, 60, 'a cap of 60'],
  [120, 120, 'a cap of 120'],
  [0, 0, 'unlimited: no cap, the display rate'],
]) {
  test(`following draws at the user's frame rate, with no rate of its own: ${label}`, () => {
    if (cap !== undefined) setFrameRateCap(cap);
    const { viewer, scene } = makeViewer();
    const camera = makeCamera();
    installRenderGovernor(framePortFor(viewer.scene), { camera });
    // A moving layer paced at 30 and a camera carried along by the target.
    holdContinuousRender('flights', { updateFps: 30 });
    camera.raise('moveStart');
    holdContinuousRender('tracked-entity');
    assert.equal(scene.targetFps, expected, 'following');
    camera.raise('moveEnd');
    assert.equal(scene.targetFps, expected, 'following, camera at rest');
    releaseContinuousRender('tracked-entity');
    assert.equal(
      scene.targetFps,
      expected,
      "no longer following: still the user's rate, never the layer's pace",
    );
  });
}

test("pointer and wheel input leave a followed scene at the user's frame rate", () => {
  const previousWindow = globalThis.window;
  const page = new EventTarget();
  globalThis.window = page;
  try {
    setFrameRateCap(120);
    const { viewer, scene } = makeViewer();
    installRenderGovernor(framePortFor(viewer.scene), fakeTimers());
    holdContinuousRender('tracked-entity');
    holdContinuousRender('camera');
    assert.equal(scene.targetFps, 120);
    page.dispatchEvent(new Event('pointerdown'));
    assert.equal(scene.targetFps, 120, 'steering');
    page.dispatchEvent(new Event('pointerup'));
    page.dispatchEvent(new Event('wheel'));
    assert.equal(scene.targetFps, 120, 'released');
  } finally {
    _resetRenderGovernorForTest();
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test('the follow hold asks for no frame rate of its own', () => {
  const tools = readFileSync(
    new URL('./app/toolsCore.js', import.meta.url),
    'utf8',
  );
  const holds = tools.match(/holdContinuousRender\('tracked-entity'[^)]*\)/g);
  assert.deepEqual(holds, ["holdContinuousRender('tracked-entity')"]);
});

test("the user's frame rate is the rate, idle or held, 60 until set", () => {
  const { viewer, scene } = makeViewer();
  installRenderGovernor(framePortFor(viewer.scene));
  assert.equal(frameRateCap(), DEFAULT_FRAME_RATE);
  assert.equal(scene.targetFps, 60, 'idle');
  holdContinuousRender('camera');
  assert.equal(scene.targetFps, 60, 'a hold asking no rate');
  holdContinuousRender('satellites', { updateFps: 15 });
  assert.equal(scene.targetFps, 60);
  releaseContinuousRender('camera');
  assert.equal(scene.targetFps, 60, 'a layer updating at 15 leaves it');
  setFrameRateCap(10);
  assert.equal(scene.targetFps, 10);
  setFrameRateCap(144);
  assert.equal(scene.targetFps, 144);
  releaseContinuousRender('satellites');
  assert.equal(scene.targetFps, 144, 'idle at the cap');
  setFrameRateCap(0);
  assert.equal(scene.targetFps, 0, 'unlimited: the display rate');
  setFrameRateCap(Number.NaN);
  assert.equal(frameRateCap(), 0, 'not a rate: unlimited');
});
