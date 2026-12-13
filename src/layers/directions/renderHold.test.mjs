// src/layers/directions/renderHold.test.mjs — Directions stops its 30 FPS
// continuous render hold when worldClock is paused, when the route is
// off-screen, or under prefers-reduced-motion (HAL-1941 P1-7).
import assert from 'node:assert/strict';
import test from 'node:test';
import { createDirectionsLayer } from './index.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { fakeCameraPort } from '../../testSupport/fakeCameraPort.mjs';
import { fakeInput } from '../../input/testDoubles.mjs';

function makeClock(initialPlaying = true) {
  let playing = initialPlaying;
  const listeners = new Set();
  return {
    isLive: () => playing,
    isPlaying: () => playing,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    setPlaying(next) {
      playing = next;
      for (const fn of listeners) fn();
    },
  };
}

test('directions gates 30 FPS hold on clock playback, view overlap, and reduced motion', async (t) => {
  let reducedMotion = false;
  const mediaListeners = new Set();
  const origMatchMedia = globalThis.matchMedia;
  globalThis.matchMedia = () => ({
    get matches() {
      return reducedMotion;
    },
    addEventListener: (_e, fn) => mediaListeners.add(fn),
    removeEventListener: (_e, fn) => mediaListeners.delete(fn),
  });
  t.after(() => {
    if (origMatchMedia === undefined) delete globalThis.matchMedia;
    else globalThis.matchMedia = origMatchMedia;
  });

  const holds = [];
  const releases = [];
  const clock = makeClock(true);
  const viewer = { scene: {} };
  const camera = fakeCameraPort({
    viewRectangle: { west: 24.0, south: 60.0, east: 25.5, north: 60.5 },
  });
  const { draw } = bindFakeDraw(viewer, { camera: camera.port });
  const input = fakeInput(viewer);
  t.after(() => input.destroy());

  const layer = createDirectionsLayer({
    source: {
      getRoute: async () => ({
        ok: true,
        distanceM: 1200,
        durationS: 120,
        geometry: [
          [24.9, 60.17],
          [24.95, 60.19],
        ],
        steps: [
          {
            instruction: 'Go north',
            distanceM: 1200,
            durationS: 120,
            lat: 60.17,
            lon: 24.9,
          },
        ],
      }),
    },
    overlayHost: {
      setEntries() {},
      setVisible() {},
      clearSource() {},
    },
    services: {
      clock,
      credits: {
        creditSource() {},
        releaseSource() {},
      },
      render: {
        holdContinuousRender: (owner, opts) => holds.push([owner, opts]),
        releaseContinuousRender: (owner) => releases.push(owner),
        governorRequestRender() {},
      },
      picking: {
        registerPickOwner() {},
        unregisterPickOwner() {},
      },
      sprites: {
        spriteDrawOrder: () => 1,
      },
      ground: {
        cachedGroundFloor: () => 0,
        warmGroundFloor() {},
        resolveGroundFloorCells: () => Promise.resolve(),
        GROUND_FLOOR_LIFT_M: 2,
      },
      input: {
        claimPointer: () => ({ id: 1 }),
        releasePointer() {},
        isLeaseCurrent: () => true,
      },
      camera: {
        flyRoute: () => ({ cancel() {}, done: Promise.resolve() }),
      },
    },
  });

  layer.init(viewer);
  layer.enable(viewer);
  t.after(() => layer.destroy());

  // Place A and B to request a route inside the visible camera rectangle.
  layer.placeEndpoint('a', { lat: 60.17, lon: 24.9 });
  layer.placeEndpoint('b', { lat: 60.19, lon: 24.95 });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(
    holds,
    [['directions', { maxFps: 30 }]],
    'live in-view route acquires 30 FPS hold',
  );

  // Pausing worldClock releases the hold; resuming re-acquires it.
  clock.setPlaying(false);
  assert.deepEqual(releases, ['directions'], 'paused clock releases hold');
  clock.setPlaying(true);
  assert.equal(holds.length, 2, 'resumed clock re-acquires hold');

  // Panning the camera away from the route releases the hold; panning back restores it.
  camera.setViewRectangle({ west: -100, south: 20, east: -90, north: 30 });
  camera.emit('moveEnd');
  assert.equal(releases.length, 2, 'off-screen route releases hold');
  camera.setViewRectangle({ west: 24.0, south: 60.0, east: 25.5, north: 60.5 });
  camera.emit('moveEnd');
  assert.equal(holds.length, 3, 'returning route into view restores hold');

  // Enabling prefers-reduced-motion releases the hold and freezes dash speed to 0.
  reducedMotion = true;
  for (const fn of mediaListeners) fn();
  assert.equal(releases.length, 3, 'reduced motion releases hold');
  const routeSet = [...draw.sets.values()].find((s) =>
    s.spec.id.endsWith(':route'),
  );
  const routeLine = [...routeSet.items.values()][0];
  assert.equal(
    routeLine.style.speed,
    0,
    'reduced motion redraws route with static speed: 0',
  );
});
