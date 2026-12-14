import test from 'node:test';
import assert from 'node:assert/strict';
import { globeJumpActive, startGlobeJump, stopGlobeJump } from './globeJump.js';
import { OrbitController } from './orbit.js';
import { flyToLandmark } from './locations.js';
import {
  getActiveCameraMotion,
  initCameraVerbs,
  interruptCameraMotion,
  moveCamera,
} from './cameraVerbs.js';
import {
  harness,
  navigation,
  locationNavigation,
  withWindow,
} from './testSupport/globeJump.mjs';
import { fromDegrees } from './geo/index.js';

const AUSTIN = { lon: -97.74, lat: 30.27, height: 800 };
const NEW_YORK = { lon: -74, lat: 40.7, height: 800 };
const TOKYO = { lon: 139.69, lat: 35.69, height: 600 };

test('an O-key orbit waiting on a jump stops, not lands, when the user stops the jump', () => {
  const { renderer, viewer, win } = harness(AUSTIN);
  withWindow(renderer, () => {
    const orbit = new OrbitController(viewer);
    let cancels = 0;
    try {
      const jump = startGlobeJump(viewer, TOKYO, { win });
      assert.ok(jump);
      renderer.testing.advance(jump.ms / 3);
      orbit.start(fromDegrees(TOKYO.lon, TOKYO.lat, 30), {
        radius: 500,
        pitch: -30,
        onCancel: () => cancels++,
      });
      renderer.testing.advance(100);
      assert.equal(globeJumpActive(), true, 'the O key keeps the jump going');
      renderer.canvas.dispatchEvent(new Event('wheel'));
      assert.equal(globeJumpActive(), false);
      const stopped = renderer.camera.pose();
      renderer.testing.advance(100);
      const after = renderer.camera.pose();
      assert.ok(
        Math.abs(after.height - stopped.height) < 1 &&
          Math.abs(after.lat - stopped.lat) < 1e-6,
        `the eye moved from ${Math.round(stopped.height)} m at ${stopped.lat.toFixed(2)},${stopped.lon.toFixed(2)} to ${Math.round(after.height)} m at ${after.lat.toFixed(2)},${after.lon.toFixed(2)}`,
      );
      assert.equal(orbit.active, false);
      assert.equal(cancels, 1);
    } finally {
      orbit.stop();
      stopGlobeJump();
    }
  });
});

test('an O-key orbit waiting on a jump orbits the place once it lands', () => {
  const { renderer, viewer, win } = harness(AUSTIN);
  withWindow(renderer, () => {
    const orbit = new OrbitController(viewer);
    let cancels = 0;
    try {
      const jump = startGlobeJump(viewer, TOKYO, { win });
      assert.ok(jump);
      renderer.testing.advance(jump.ms / 3);
      orbit.start(fromDegrees(TOKYO.lon, TOKYO.lat, 30), {
        radius: 500,
        pitch: -30,
        onCancel: () => cancels++,
      });
      renderer.testing.advance(jump.ms);
      const commands = [];
      renderer.camera.onCommand(({ kind }) => commands.push(kind));
      renderer.testing.advance(100);
      assert.equal(orbit.active, true);
      assert.equal(cancels, 0);
      assert.ok(commands.includes('lookAt'));
      assert.ok(renderer.camera.pose().height < 10_000);
    } finally {
      orbit.stop();
      stopGlobeJump();
    }
  });
});

test('an orbit asked for during a jump waits for its landing', () => {
  const { renderer, viewer, win } = harness(AUSTIN);
  const calls = [];
  const jump = startGlobeJump(viewer, NEW_YORK, {
    win,
    onComplete: () => calls.push('complete'),
    onCancel: () => calls.push('cancel'),
  });
  initCameraVerbs(viewer, () => fromDegrees(0, 0, 0));
  renderer.testing.advance(jump.ms / 3);
  const nav = navigation(viewer);
  try {
    // As the voice runner does: through the navigation handoff.
    const result = moveCamera(
      { motion: 'orbit', mode: 'continuous' },
      (go, options) => nav._runExplicitNavigation('camera', go, options),
    );
    assert.equal(result.armed, 'waiting-for-arrival');
    assert.deepEqual(calls, [], 'the handoff leaves the jump');
    assert.equal(globeJumpActive(), true);
    renderer.testing.advance(jump.ms);
    assert.deepEqual(calls, ['complete']);
  } finally {
    interruptCameraMotion('test-cleanup');
  }
});

test('a handoff that keeps the flight leaves a city jump running', () => {
  const { renderer, viewer, win } = harness(AUSTIN);
  globalThis.window = win;
  try {
    const calls = [];
    const flown = flyToLandmark(viewer, 35.6895, 139.6917, {
      range: 600,
      pitch: -30,
      onComplete: () => calls.push('arrived'),
      onCancel: () => calls.push('cancelled'),
    });
    renderer.testing.advance(flown.durationMs / 3);
    navigation(viewer)._releaseFollowCamera({ preserveCameraFlight: true });
    assert.equal(globeJumpActive(), true);
    renderer.testing.advance(flown.durationMs + 100);
    assert.deepEqual(calls, ['arrived']);
  } finally {
    delete globalThis.window;
  }
});

test('a once orbit armed mid-jump spends its time after the landing', () => {
  const { renderer, viewer, win } = harness({
    lon: 37.62,
    lat: 55.75,
    height: 600,
  });
  // cameraVerbs' tick reads the global clock: the stub's here.
  const own = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  Object.defineProperty(globalThis, 'performance', {
    value: { now: () => renderer.testing.now() },
    configurable: true,
    writable: true,
  });
  try {
    const commands = [];
    renderer.camera.onCommand((c) => commands.push(c.kind));
    const calls = [];
    const jump = startGlobeJump(viewer, NEW_YORK, {
      win,
      onComplete: () => calls.push('complete'),
      onCancel: () => calls.push('cancel'),
    });
    initCameraVerbs(viewer, () => fromDegrees(-74, 40.7, 0));
    assert.equal(moveCamera({ motion: 'orbit' }).armed, 'waiting-for-arrival');
    renderer.testing.advance(jump.ms + 100);
    assert.deepEqual(calls, ['complete']);
    commands.length = 0;
    renderer.testing.advance(1000);
    assert.ok(commands.includes('lookAt'), 'it orbits after the landing');
    assert.equal(getActiveCameraMotion()?.kind, 'orbit');
    renderer.testing.advance(1000);
    assert.equal(getActiveCameraMotion(), null);
  } finally {
    interruptCameraMotion('test-cleanup');
    if (own) Object.defineProperty(globalThis, 'performance', own);
  }
});

test('a once orbit with nothing under the centre and no flight stops within its budget', () => {
  const { renderer, viewer } = harness({
    lon: 0,
    lat: 0,
    height: 800,
    pitch: 0.2,
  });
  const own = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  Object.defineProperty(globalThis, 'performance', {
    value: { now: () => renderer.testing.now() },
    configurable: true,
    writable: true,
  });
  let picks = 0;
  try {
    initCameraVerbs(viewer, () => {
      picks++;
      return null;
    });
    const r = moveCamera({ motion: 'orbit' });
    assert.equal(r.armed, 'waiting-for-arrival');
    renderer.testing.advance(950);
    assert.equal(
      getActiveCameraMotion(),
      null,
      `still active after its budget, ${picks} picks`,
    );
  } finally {
    interruptCameraMotion('test-cleanup');
    if (own) Object.defineProperty(globalThis, 'performance', own);
  }
});

test('a press that stops a city jump resumes detection at once, once', () => {
  const { renderer, viewer } = harness(AUSTIN);
  const count = { resume: 0, end: 0 };
  const timers = [];
  const self = locationNavigation(viewer, count, timers);
  try {
    const flown = self._flyWithTransition(true, (hooks) =>
      flyToLandmark(viewer, 35.6895, 139.6917, {
        range: 600,
        pitch: -30,
        ...hooks,
      }),
    );
    assert.deepEqual(
      timers.map(({ ms }) => ms),
      [flown.durationMs + 2200],
    );
    renderer.testing.advance(flown.durationMs / 3);
    renderer.canvas.dispatchEvent(new Event('pointerdown'));
    assert.equal(globeJumpActive(), false);
    assert.deepEqual(count, { resume: 1, end: 1 });
    assert.equal(self._worldJumpActive, false);
    for (const timer of timers) timer.fn();
    assert.deepEqual(count, { resume: 1, end: 1 }, 'the fallback adds none');
  } finally {
    delete globalThis.window;
  }
});

test('a city jump replaced by another keeps detection paused until it lands', () => {
  const { renderer, viewer } = harness(AUSTIN);
  const count = { resume: 0, end: 0 };
  const timers = [];
  const self = locationNavigation(viewer, count, timers);
  try {
    const first = self._flyWithTransition(true, (hooks) =>
      flyToLandmark(viewer, 35.6895, 139.6917, {
        range: 600,
        pitch: -30,
        ...hooks,
      }),
    );
    renderer.testing.advance(first.durationMs / 3);
    const second = self._flyWithTransition(true, (hooks) =>
      flyToLandmark(viewer, 51.5, -0.12, { range: 600, pitch: -30, ...hooks }),
    );
    assert.equal(
      count.resume,
      0,
      "the first jump's cancel leaves the second's",
    );
    assert.equal(self._worldJumpActive, true);
    renderer.testing.advance(second.durationMs + 100);
    assert.equal(count.resume, 1);
    for (const timer of timers) timer.fn();
    assert.equal(count.resume, 1);
  } finally {
    delete globalThis.window;
  }
});

test('a landmark of the city being jumped to keeps detection paused until it lands', () => {
  const { renderer, viewer } = harness(AUSTIN);
  const count = { resume: 0, end: 0 };
  const timers = [];
  const self = locationNavigation(viewer, count, timers);
  try {
    const first = self._flyWithTransition(true, (hooks) =>
      flyToLandmark(viewer, 35.6586, 139.7454, {
        range: 850,
        pitch: -25,
        ...hooks,
      }),
    );
    renderer.testing.advance(first.durationMs / 3);
    // _onPoiClick for the city already active: cityChanged is false.
    const second = self._flyWithTransition(false, (hooks) =>
      flyToLandmark(viewer, 35.7101, 139.8107, {
        range: 600,
        pitch: -25,
        ...hooks,
      }),
    );
    assert.ok(
      second.durationMs > 3000,
      'still a long jump: ' + second.durationMs,
    );
    assert.equal(
      count.resume,
      0,
      'detection resumed while the jump to the landmark still flies',
    );
    renderer.testing.advance(second.durationMs + 100);
    assert.equal(count.resume, 1);
    for (const timer of timers) timer.fn();
    assert.equal(count.resume, 1);
  } finally {
    delete globalThis.window;
  }
});

test('a refused replacement leaves the jump under way its transition', () => {
  const { renderer, viewer } = harness(AUSTIN);
  const count = { resume: 0, end: 0 };
  const self = locationNavigation(viewer, count, []);
  try {
    const first = self._flyWithTransition(true, (hooks) =>
      flyToLandmark(viewer, 35.6895, 139.6917, {
        range: 600,
        pitch: -30,
        ...hooks,
      }),
    );
    renderer.testing.advance(first.durationMs / 3);
    const nav = navigation(viewer, { cockpit: true });
    self._runExplicitNavigation = (noun, navigate) =>
      nav._runExplicitNavigation(noun, navigate);
    assert.equal(
      self._flyWithTransition(true, () => assert.fail('replacement ran')),
      false,
    );
    assert.equal(count.resume, 0);
    renderer.testing.advance(first.durationMs + 100);
    assert.equal(count.resume, 1);
  } finally {
    delete globalThis.window;
  }
});
