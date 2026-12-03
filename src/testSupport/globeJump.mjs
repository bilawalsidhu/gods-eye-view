import { createStubRenderer } from '../render/stub/index.js';
import { bindRenderer } from '../render/rendererOf.js';
import { NavigationController } from '../ui/navigationController.js';
import { LocationNavigation } from '../ui/locationNavigation.js';
import { interruptCameraMotion } from '../cameraVerbs.js';

function stubWindow(renderer) {
  return {
    performance: { now: () => renderer.testing.now() },
    matchMedia: () => ({ matches: false }),
    setTimeout,
    clearTimeout,
  };
}

/** A bound stub viewer and window with a clock driven by its frames. */
export function harness(pose) {
  const renderer = createStubRenderer();
  const viewer = {};
  bindRenderer(viewer, renderer);
  renderer.camera.setView({
    destination: pose,
    orientation: {
      heading: pose.heading ?? 0,
      pitch: pose.pitch ?? -0.6,
      roll: 0,
    },
  });
  return { renderer, viewer, win: stubWindow(renderer) };
}

/** The real navigation handoff, with tracking and cockpit dependencies supplied. */
export function navigation(viewer, { cockpit = false } = {}) {
  const noop = { stopTracking() {}, releaseCameraOwnership() {} };
  return new NavigationController({
    viewer,
    tracking: {
      flightsLayer: noop,
      militaryFlightsLayer: noop,
      satellitesLayer: noop,
      aisLiveVesselsLayer: noop,
      militaryAwarenessLayer: noop,
      rocketLaunchesLayer: noop,
    },
    interruptCameraMotion: (reason) => interruptCameraMotion(reason),
    isCockpitActive: () => cockpit,
    cancelShareSelection: () => false,
    getDataManager: () => null,
    stopOrbit: () => {},
    showToast: () => {},
  });
}

/** Run `fn` with `window` as the app's code reads it, on the stub's clock. */
export function withWindow(renderer, fn) {
  const previous = globalThis.window;
  globalThis.window = stubWindow(renderer);
  try {
    return fn();
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
}

/** A LocationNavigation with just what its world jumps use, and a count. */
export function locationNavigation(viewer, count, timers) {
  const nav = navigation(viewer);
  const self = Object.create(LocationNavigation.prototype);
  Object.assign(self, {
    _disposed: false,
    viewer,
    services: {
      suspendDetection: () => {},
      resumeDetection: () => count.resume++,
      trafficLayer: { beginWorldJump() {}, endWorldJump: () => count.end++ },
    },
    _runExplicitNavigation: (noun, navigate) =>
      nav._runExplicitNavigation(noun, navigate),
    _updateTrafficSyncChip: () => {},
  });
  globalThis.window = {
    performance: { now: () => 0 },
    matchMedia: () => ({ matches: false }),
    setTimeout: (fn, ms) => timers.push({ fn, ms }),
    clearTimeout: () => {},
  };
  return self;
}
