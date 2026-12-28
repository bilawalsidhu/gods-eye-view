import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { bindFakeDraw } from '../testSupport/fakeDrawPort.mjs';
import { until } from '../testSupport/until.mjs';
import {
  DEFAULT_DIRECTIONS_MODE,
  DIRECTIONS_MODES,
  DIRECTIONS_POINTER_OWNER,
  DIRECTIONS_ROUTE_COLOR,
  DIRECTIONS_MARKER_OVERLAY_SOURCE_ID,
  createDirectionsMarkerOverlayEntry,
  createDirectionsStepOverlayEntry,
  directionsRequestUrl,
  directionsRowControls,
  directionsStats,
  directionsStepCopy,
  directionsStepList,
  normalizeDirectionsParams,
  normalizeRoutePayload,
  stepAnchorDelayMs,
  stepIndexAtDistance,
  stepMarkerHeightM,
  stepMarkerIndices,
  STEP_ANCHOR_DEADLINE_MS,
  STEP_ANCHOR_RETRY_MS,
  STEP_ANCHOR_SLOW_RETRY_MS,
  STEP_ANCHOR_FAST_ATTEMPTS,
} from '../layers/directions/index.js';
import { createDirectionsSource } from '../layers/directions/source.js';
import { createApplicationDirections } from '../app/layers/directions.js';
import { createSurfaceServices } from '../app/surfaceServices.js';
import * as terrain from './terrainHeights.js';
import { GROUND_FLOOR_LIFT_M } from './groundFloor.js';
import { isOwnedByOtherLayer, setClickCardHitTest } from './pickRegistry.js';
import { fakeInput } from '../input/testDoubles.mjs';
import { instructionFor } from './routeSteps.js';
import { setLocale } from '../i18n/index.js';
import {
  directionsInstruction,
  routeDistanceText,
  routeDurationText,
} from '../layers/directions/index.js';
import {
  claimPointer,
  isPointerFree,
  pointerOwner,
  releasePointer,
  resetPointerOwnership,
} from './inputOwnership.js';

/** Take the pointer as some other tool, and hand back its release. */
function claimAs(owner) {
  const lease = claimPointer(owner);
  assert.ok(lease, `${owner} should have taken the pointer`);
  return () => releasePointer(lease);
}
import { LAYER_STATE_REGISTRY } from './layerState.js';
import { SPRITE_LAYER_ORDER } from './spriteOrder.js';

/** The instance under test; each ownership fixture builds a fresh one. */
let directionsLayer = createApplicationDirections({
  source: createDirectionsSource(),
  surface: { terrain },
});

const idle = {
  enabled: true,
  mode: 'car',
  armed: null,
  a: null,
  b: null,
  status: 'idle',
  error: null,
  route: null,
  lastUpdate: null,
};
const A = { lat: 60.1699, lon: 24.9384 };
const B = { lat: 60.2055, lon: 24.6559 };
const route = {
  distanceM: 21479,
  durationS: 1478,
  geometry: [
    [24.9384, 60.1699],
    [24.6559, 60.2055],
  ],
  steps: [
    {
      index: 0,
      instruction: 'Head out on Kaivokatu',
      distanceM: 8,
      durationS: 1,
      lat: 60.1699,
      lon: 24.9384,
    },
    {
      index: 1,
      instruction: 'Turn right onto Kansakoulukatu',
      distanceM: 236,
      durationS: 39,
      lat: 60.1683,
      lon: 24.9349,
    },
    {
      index: 2,
      instruction: 'Arrive at your destination',
      distanceM: 0,
      durationS: 0,
      lat: 60.2055,
      lon: 24.6559,
    },
  ],
  mode: 'car',
};

test('layer module declares the manager contract, params, and row controls', () => {
  assert.equal(directionsLayer.id, 'directions');
  assert.equal(directionsLayer.updateInterval, 0);
  for (const method of [
    'init',
    'enable',
    'disable',
    'update',
    'getStats',
    'destroy',
    'setParams',
    'getParams',
    'getRowControls',
  ]) {
    assert.equal(
      typeof directionsLayer[method],
      'function',
      `${method} is implemented`,
    );
  }
  for (const removed of ['setRowControlsListener', 'attachDataManager'])
    assert.equal(directionsLayer[removed], undefined, `${removed} is gone`);
  assert.deepEqual(directionsLayer.getParams(), {
    mode: DEFAULT_DIRECTIONS_MODE,
  });
  const entry = LAYER_STATE_REGISTRY.find((row) => row.id === 'directions');
  assert.ok(entry, 'directions has a share-link token');
  assert.equal(
    LAYER_STATE_REGISTRY.filter((row) => row.token === entry.token).length,
    1,
  );
  assert.ok(SPRITE_LAYER_ORDER.includes('directions'));
});

test('params: unknown modes are rejected, commands and arm state are normalized', () => {
  assert.deepEqual(normalizeDirectionsParams({ mode: 'FOOT' }), {
    mode: 'foot',
  });
  assert.equal(normalizeDirectionsParams({ mode: 'rocket' }), null);
  assert.deepEqual(normalizeDirectionsParams({ arm: 'a' }), { arm: 'a' });
  assert.deepEqual(normalizeDirectionsParams({ arm: 'zzz' }), { arm: null });
  assert.deepEqual(
    normalizeDirectionsParams({ swap: true, fly: true, clear: true }),
    { swap: true, fly: true, clear: true },
  );
  assert.deepEqual(normalizeDirectionsParams({ swap: 'yes' }), {});
  assert.deepEqual(normalizeDirectionsParams(), {});
  // The live module refuses an unknown mode without touching state.
  assert.equal(directionsLayer.setParams({ mode: 'rocket' }), false);
  assert.deepEqual(directionsLayer.getParams(), {
    mode: DEFAULT_DIRECTIONS_MODE,
  });
});

test('row chips: modes, arming, and command availability follow the state', () => {
  const { chips } = directionsRowControls(idle);
  const ids = chips.map((c) => c.id);
  assert.deepEqual(ids, [
    'mode-car',
    'mode-foot',
    'mode-bike',
    'set-a',
    'set-b',
    'swap',
    'fly',
    'clear',
  ]);
  assert.equal(chips.find((c) => c.id === 'mode-car').active, true);
  assert.equal(chips.find((c) => c.id === 'set-a').label, 'SET A');
  assert.deepEqual(chips.find((c) => c.id === 'set-a').params, { arm: 'a' });
  assert.equal(chips.find((c) => c.id === 'fly').disabled, true);
  assert.equal(chips.find((c) => c.id === 'swap').disabled, true);
  assert.equal(chips.find((c) => c.id === 'clear').disabled, true);

  const armed = directionsRowControls({ ...idle, armed: 'a' }).chips;
  assert.equal(armed.find((c) => c.id === 'set-a').label, 'CLICK MAP');
  assert.deepEqual(
    armed.find((c) => c.id === 'set-a').params,
    { arm: null },
    'clicking again cancels',
  );

  const ready = directionsRowControls({
    ...idle,
    a: A,
    b: B,
    status: 'ready',
    route,
  }).chips;
  assert.equal(ready.find((c) => c.id === 'set-a').label, 'A ✓');
  assert.equal(ready.find((c) => c.id === 'fly').disabled, false);
  assert.equal(ready.find((c) => c.id === 'swap').disabled, false);
  assert.equal(ready.find((c) => c.id === 'clear').disabled, false);

  const routing = directionsRowControls({
    ...idle,
    a: A,
    b: B,
    status: 'routing',
  }).chips;
  assert.equal(routing.find((c) => c.id === 'fly').busy, true);
  for (const mode of Object.keys(DIRECTIONS_MODES))
    assert.ok(ids.includes(`mode-${mode}`));
});

test('stats guide the user, show progress, and summarize a route honestly', () => {
  assert.equal(directionsStats(idle).coverage, 'SET A, then click the globe');
  assert.equal(
    directionsStats({ ...idle, armed: 'b' }).coverage,
    'Click the globe to place B',
  );
  assert.equal(
    directionsStats({ ...idle, a: A }).coverage,
    'SET B, then click the globe',
  );
  const routing = directionsStats({ ...idle, a: A, b: B, status: 'routing' });
  assert.equal(routing.loading, true);
  const ready = directionsStats({
    ...idle,
    a: A,
    b: B,
    status: 'ready',
    route,
    lastUpdate: 5,
  });
  assert.equal(ready.count, 3);
  assert.equal(ready.coverage, '21\u00a0km · 25\u00a0min · Drive');
  assert.equal(
    ready.loadingLabel,
    '21\u00a0km · 25\u00a0min · Drive',
    'the summary is the row detail line',
  );
  assert.equal(ready.loading, undefined);
  assert.equal(
    directionsStats(idle).loadingLabel,
    'SET A, then click the globe',
  );
  const failed = directionsStats({
    ...idle,
    a: A,
    b: B,
    status: 'error',
    error: 'No route found between A and B',
  });
  assert.equal(failed.error, 'No route found between A and B');
  assert.equal(failed.count, 0);
  assert.equal(directionsLayer.getStats().count, 0);
});

test('step cards name the maneuver, its leg, and what comes next', () => {
  const copy = directionsStepCopy(route.steps, 1);
  assert.equal(copy.title, 'Turn right onto Kansakoulukatu');
  assert.deepEqual(copy.details, [
    'Step 2 of 3 · then 240\u00a0m · 39\u00a0s',
    'Then: Arrive at your destination',
  ]);
  const last = directionsStepCopy(route.steps, 2);
  assert.deepEqual(last.details, ['Step 3 of 3']);
  const position = Cesium.Cartesian3.fromDegrees(24.9349, 60.1683, 2);
  const card = createDirectionsStepOverlayEntry(1, position, copy);
  assert.equal(card.accent, DIRECTIONS_ROUTE_COLOR);
  assert.equal(card.id, 'directions-step-1');
  assert.equal(createDirectionsStepOverlayEntry(null, position, copy), null);
});

test('the proxy request carries both endpoints, the profile, and asks for steps', () => {
  const url = directionsRequestUrl('foot', A, B);
  assert.match(
    url,
    /^\/api\/route\?profile=foot&coords=24\.938400%2C60\.169900%3B24\.655900%2C60\.205500&steps=1$/,
  );
});

test('route payloads are validated; a failed route never becomes a straight line', () => {
  const ok = normalizeRoutePayload(
    {
      ok: true,
      distanceM: 21479,
      durationS: 1478,
      geometry: route.geometry,
      steps: route.steps,
    },
    'car',
  );
  assert.equal(ok.distanceM, 21479);
  assert.equal(ok.steps.length, 3);
  assert.equal(ok.mode, 'car');
  assert.equal(
    normalizeRoutePayload({ ok: false, error: 'no route found' }, 'car'),
    null,
  );
  assert.equal(
    normalizeRoutePayload({ ok: true, geometry: [[1, 1]] }, 'car'),
    null,
  );
  assert.equal(
    normalizeRoutePayload(
      {
        ok: true,
        geometry: [
          [999, 1],
          [1, 1],
        ],
      },
      'car',
    ),
    null,
  );
  const noSteps = normalizeRoutePayload(
    { ok: true, geometry: route.geometry },
    'bike',
  );
  assert.deepEqual(noSteps.steps, []);
  assert.equal(normalizeRoutePayload(null, 'car'), null);
});

test('maneuver dots skip departure and arrival and ride the shared ground floor', () => {
  assert.deepEqual(stepMarkerIndices(route.steps), [1]);
  assert.deepEqual(stepMarkerIndices([]), []);
  assert.deepEqual(stepMarkerIndices(null), []);
  assert.deepEqual(
    stepMarkerIndices([{}, {}, {}, {}, {}]),
    [1, 2, 3],
    'every decision between the endpoints gets a dot',
  );
  // Denver: ground is ~1.6 km ellipsoidal. A dot fixed near zero would sit a
  // kilometre and a half under the junction it marks.
  const lift = GROUND_FLOOR_LIFT_M;
  assert.equal(stepMarkerHeightM(1609.3, lift), 1609.3 + lift);
  assert.equal(stepMarkerHeightM(0, lift), lift);
  assert.equal(
    stepMarkerHeightM(null, lift),
    null,
    'a cold cell has no honest height',
  );
  assert.equal(stepMarkerHeightM(undefined, lift), null);
  assert.equal(stepMarkerHeightM(Number.NaN, lift), null);
});

test('the turn-by-turn list is ordered, labelled, and highlights the flown step', () => {
  assert.equal(directionsStepList({ route: null }), null);
  assert.equal(directionsStepList({ route: { steps: [] } }), null);
  const list = directionsStepList({
    route,
    selectedStep: null,
    flightStep: null,
  });
  assert.deepEqual(
    list.items.map((item) => item.ordinal),
    [1, 2, 3],
    'items are in route order',
  );
  assert.deepEqual(
    list.items.map((item) => item.text),
    route.steps.map((step) => step.instruction),
  );
  assert.deepEqual(
    list.items.map((item) => item.lead),
    ['8\u00a0m', '240\u00a0m', '0\u00a0m'],
  );
  assert.deepEqual(
    list.items.map((item) => item.params),
    [{ step: 0 }, { step: 1 }, { step: 2 }],
  );
  assert.equal(
    list.items.some((item) => item.active),
    false,
  );

  const selected = directionsStepList({
    route,
    selectedStep: 2,
    flightStep: null,
  });
  assert.deepEqual(
    selected.items.map((item) => item.active),
    [false, false, true],
  );
  assert.deepEqual(
    selected.items.map((item) => item.current),
    [false, false, false],
  );

  // A running FLY owns the highlight; the clicked step yields to it.
  const flying = directionsStepList({ route, selectedStep: 2, flightStep: 1 });
  assert.deepEqual(
    flying.items.map((item) => item.active),
    [false, true, false],
  );
  assert.deepEqual(
    flying.items.map((item) => item.current),
    [false, true, false],
  );

  const rowList = directionsRowControls({
    ...idle,
    a: A,
    b: B,
    status: 'ready',
    route,
  }).list;
  assert.equal(rowList.items.length, 3);
  assert.equal(rowList.ariaLabel, 'Turn-by-turn directions');
  assert.equal(directionsRowControls(idle).list, null, 'no route, no list');
});

test('the flown step follows distance travelled, never running off either end', () => {
  const steps = [{ distanceM: 100 }, { distanceM: 250 }, { distanceM: 0 }];
  assert.equal(stepIndexAtDistance(steps, 0), 0);
  assert.equal(stepIndexAtDistance(steps, 99), 0);
  assert.equal(stepIndexAtDistance(steps, 100), 1);
  assert.equal(stepIndexAtDistance(steps, 349), 1);
  assert.equal(stepIndexAtDistance(steps, 350), 2, 'the arrival step is last');
  assert.equal(stepIndexAtDistance(steps, 99999), 2);
  assert.equal(stepIndexAtDistance(steps, -5), 0);
  assert.equal(stepIndexAtDistance(steps, Number.NaN), 0);
  assert.equal(stepIndexAtDistance([], 10), null);
  assert.equal(stepIndexAtDistance(null, 10), null);
});

test('the FLY chip reports a flight in progress', () => {
  const flying = directionsRowControls({
    ...idle,
    a: A,
    b: B,
    status: 'ready',
    route,
    flightStep: 1,
  }).chips.find((chip) => chip.id === 'fly');
  assert.equal(flying.label, 'FLYING');
  assert.equal(flying.busy, true);
  assert.equal(flying.active, true);
});

test('a step selection can be requested and cleared through params', () => {
  assert.deepEqual(normalizeDirectionsParams({ step: 3 }), { step: 3 });
  assert.deepEqual(normalizeDirectionsParams({ step: 0 }), { step: 0 });
  assert.deepEqual(normalizeDirectionsParams({ step: null }), { step: null });
  assert.deepEqual(normalizeDirectionsParams({ step: -1 }), { step: null });
  assert.deepEqual(normalizeDirectionsParams({ step: 'two' }), { step: null });
});

/** A Directions layer over the app's scene owners and the given overlay host. */
function directionsWithOverlay(host) {
  return createApplicationDirections({
    source: createDirectionsSource(),
    surface: { terrain },
    overlayHost: host,
  });
}

/**
 * Drive the live layer module with the overlay host stubbed out. No viewer is
 * needed for the arming paths: they are pure state plus the pointer claim.
 */
function ownershipFixture(t) {
  directionsLayer = directionsWithOverlay({
    setEntries() {},
    setVisible() {},
    clearSource() {},
  });
  resetPointerOwnership();
  t.after(() => {
    directionsLayer.setParams({ clear: true });
    resetPointerOwnership();
  });
}

// Directions owns its route, markers and steps while enabled: none of them
// is empty space to other layers.
test('enabled, directions owns its picks', (t) => {
  ownershipFixture(t);
  const viewer = {
    scene: {
      pick: () => null,
      canvas: { clientWidth: 100, clientHeight: 100 },
    },
  };
  const input = fakeInput(viewer);
  t.after(() => input.destroy());
  directionsLayer.enable(viewer);
  try {
    for (const id of [
      'directions:route',
      'directions:marker:a',
      'directions:step:3',
    ])
      assert.equal(isOwnedByOtherLayer('earthquakes', id), true, id);
  } finally {
    directionsLayer.disable(viewer);
  }
  assert.equal(isOwnedByOtherLayer('earthquakes', 'directions:route'), false);
});

// The card or label painted on top takes the click: directions does not even
// pick under another layer's card, so no step is selected or cleared there.
test("another layer's card over directions keeps the click", (t) => {
  ownershipFixture(t);
  let picks = 0;
  const viewer = {
    scene: {
      pick: () => {
        picks++;
        return null;
      },
      canvas: { clientWidth: 100, clientHeight: 100 },
    },
  };
  const input = fakeInput(viewer);
  let top = { sourceId: 'earthquake-card', entryId: 'earthquake-card:ak1' };
  setClickCardHitTest(() => top);
  t.after(() => {
    setClickCardHitTest(null);
    input.destroy();
  });
  directionsLayer.enable(viewer);
  try {
    input.tap({ x: 10, y: 10 });
    assert.equal(picks, 0, 'covered: the scene under the card is not picked');
    top = null;
    input.tap({ x: 10, y: 10 });
    assert.ok(picks > 0, 'open map: the click reaches the scene');
  } finally {
    directionsLayer.disable(viewer);
  }
});

test('placing an endpoint takes the pointer, and every exit path gives it back', (t) => {
  ownershipFixture(t);

  assert.equal(isPointerFree(), true);
  assert.equal(directionsLayer.setParams({ arm: 'a' }), true);
  assert.equal(
    pointerOwner(),
    DIRECTIONS_POINTER_OWNER,
    'arming claims the pointer',
  );
  assert.equal(
    directionsLayer.getRowControls().chips.find((c) => c.id === 'set-a').active,
    true,
  );

  // Re-arming for the other endpoint keeps the same claim; it never stacks.
  directionsLayer.setParams({ arm: 'b' });
  assert.equal(pointerOwner(), DIRECTIONS_POINTER_OWNER);

  // Cancel (clicking the armed chip again).
  directionsLayer.setParams({ arm: null });
  assert.equal(isPointerFree(), true, 'cancelling releases');
  assert.equal(
    directionsLayer.getRowControls().chips.find((c) => c.id === 'set-b').active,
    false,
  );

  // CLEAR while armed.
  directionsLayer.setParams({ arm: 'a' });
  directionsLayer.setParams({ clear: true });
  assert.equal(isPointerFree(), true, 'CLEAR releases');

  // disable() while armed.
  directionsLayer.setParams({ arm: 'a' });
  directionsLayer.disable(null);
  assert.equal(isPointerFree(), true, 'disabling the layer releases');

  // destroy() while armed, on a layer that was never enabled.
  directionsLayer.setParams({ arm: 'b' });
  assert.equal(pointerOwner(), DIRECTIONS_POINTER_OWNER);
  directionsLayer.destroy({ scene: { primitives: { remove() {} } } });
  assert.equal(isPointerFree(), true, 'destroy releases');
});

test('arming takes the pointer from another tool, which is told', (t) => {
  ownershipFixture(t);
  let lost = 0;
  claimPointer('draw', { onLost: () => (lost += 1) });
  assert.equal(directionsLayer.setParams({ arm: 'a' }), true);
  assert.equal(pointerOwner(), DIRECTIONS_POINTER_OWNER, 'the newest wins');
  assert.equal(lost, 1, 'the other tool is told once');
  const chips = directionsLayer.getRowControls().chips;
  assert.equal(chips.find((chip) => chip.id === 'set-a').active, true);
  assert.equal(directionsLayer.getStats().error, null);
});

test('a newer tool taking the pointer disarms, as Escape would', (t) => {
  ownershipFixture(t);
  let told = 0;
  const viewer = { isDestroyed: () => false, scene: { requestRender() {} } };
  const { unbind } = bindFakeDraw(viewer);
  t.after(unbind);
  directionsLayer.init(viewer, { panel: { invalidate: () => (told += 1) } });
  t.after(() => directionsLayer.destroy(viewer));
  directionsLayer.setParams({ arm: 'b' });
  told = 0;
  const releaseDraw = claimAs('draw');
  const chips = directionsLayer.getRowControls().chips;
  assert.equal(chips.find((chip) => chip.id === 'set-b').active, false);
  assert.ok(told > 0, 'the row hears it');
  assert.equal(
    directionsLayer.getStats().error,
    null,
    'nothing to complain of',
  );
  // Its own later release frees nothing of the newer tool's.
  directionsLayer.setParams({ arm: null });
  assert.equal(pointerOwner(), 'draw');
  assert.equal(releaseDraw(), true);
  directionsLayer.setParams({ arm: 'a' });
  assert.equal(pointerOwner(), DIRECTIONS_POINTER_OWNER, 'it arms again');
});

test('a release names this layer, so it cannot free a successor tool claim', (t) => {
  ownershipFixture(t);

  directionsLayer.setParams({ arm: 'a' });
  assert.equal(pointerOwner(), DIRECTIONS_POINTER_OWNER);
  // A superseding teardown: the layer is disabled, then another tool claims.
  directionsLayer.disable(null);
  const releaseDraw = claimAs('draw');
  // A late second teardown of ours must not free the draw tool's claim.
  directionsLayer.disable(null);
  directionsLayer.setParams({ clear: true });
  assert.equal(pointerOwner(), 'draw');
  releaseDraw();
});

test('the pointer claim outlives the click that consumed it', async (t) => {
  ownershipFixture(t);
  // The renderer's click comes from the pointer's up, and the browser's own
  // `click` on the canvas follows inside ONE input event; DOM listeners there
  // ask `isPointerFree()` then. Releasing the claim the moment the endpoint is
  // placed hands the rest of that same click to them.
  directionsLayer.setParams({ arm: 'a' });
  assert.equal(pointerOwner(), DIRECTIONS_POINTER_OWNER);

  assert.equal(
    directionsLayer.placeEndpoint('a', { lat: 37.7955, lon: -122.3937 }),
    true,
  );
  // Still inside the dispatch: an ambient handler that runs after this one
  // asks the same question the real ones ask, and must be told to stand down.
  assert.equal(
    isPointerFree(),
    false,
    'a later handler in the same click yields',
  );
  assert.equal(pointerOwner(), DIRECTIONS_POINTER_OWNER);
  // A microtask checkpoint runs BETWEEN two DOM listeners, so the release must
  // not be on one.
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(
    isPointerFree(),
    false,
    'a microtask is not the end of the click',
  );

  // The click is over; the pointer goes back.
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(
    isPointerFree(),
    true,
    'the claim is returned once the click ends',
  );

  // A bad placement request changes nothing.
  directionsLayer.setParams({ arm: 'b' });
  assert.equal(directionsLayer.placeEndpoint('c', { lat: 1, lon: 1 }), false);
  assert.equal(
    directionsLayer.placeEndpoint('b', { lat: Number.NaN, lon: 1 }),
    false,
  );
  assert.equal(pointerOwner(), DIRECTIONS_POINTER_OWNER, 'still armed');
});

test("an endpoint placed without a click stands on the application's terrain, not on a 3D tile over it", async (t) => {
  const plain = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: 'sign in' }, { status: 401 }),
  );
  const { signal } = new AbortController();
  const surface = createSurfaceServices({
    signal,
    terrainSource: {
      getHeights: async (points) =>
        points.map(({ lat, lon }) => ({
          lat,
          lon,
          elevation: 30,
          geoid: 45,
          ellipsoid: 75,
        })),
    },
  });
  surface.groundFloor.reportMeshFloorCell(A.lat, A.lon, 140);
  assert.equal(surface.groundFloor.cachedGroundFloor(A.lat, A.lon), 140);
  let entries = [];
  const layer = createApplicationDirections({
    source: createDirectionsSource(),
    surface,
    overlayHost: {
      setEntries: (_id, given) => (entries = given),
      clearSource() {},
      setVisible() {},
    },
  });
  const viewer = { isDestroyed: () => false, scene: { requestRender() {} } };
  const { unbind } = bindFakeDraw(viewer);
  t.after(unbind);
  layer.init(viewer, {});
  t.after(() => layer.destroy(viewer));
  assert.equal(layer.placeEndpoint('a', A), true);
  const letter = entries[0].position;
  await until(() => letter() !== null);
  const { height } = Cesium.Cartographic.fromCartesian(letter());
  assert.ok(Math.abs(height - 75) < 0.01, `stands at ${height} m`);
  assert.equal(plain.mock.callCount(), 0, "not by the page's plain fetch");
});

test('Directions is not made without the terrain it stands on', () => {
  assert.throws(
    () => createApplicationDirections({ source: createDirectionsSource() }),
    /requires terrain/,
  );
});

test('a teardown during the pending release still frees the pointer at once', async (t) => {
  ownershipFixture(t);
  directionsLayer.setParams({ arm: 'a' });
  directionsLayer.placeEndpoint('a', { lat: 37.7955, lon: -122.3937 });
  assert.equal(isPointerFree(), false);
  // Disabling mid-click must not wait for a timer that may never be reached.
  directionsLayer.disable(null);
  assert.equal(isPointerFree(), true);
  // And the pending timer cannot then release someone else's later claim.
  const releaseDraw = claimAs('draw');
  // A zero-delay timer set now fires after the pending release would have.
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(pointerOwner(), 'draw');
  releaseDraw();
});

test('a cold ground cell is re-read for as long as the terrain proxy can take', () => {
  // The proxy behind the shared floor can take tens of seconds on a cold
  // cache. Twelve quick retries covered four seconds of that.
  assert.ok(
    STEP_ANCHOR_DEADLINE_MS >= 60_000,
    `the budget must outlast a slow terrain round trip, is ${STEP_ANCHOR_DEADLINE_MS} ms`,
  );
  assert.equal(stepAnchorDelayMs(0, 0), STEP_ANCHOR_RETRY_MS);
  assert.equal(
    stepAnchorDelayMs(STEP_ANCHOR_FAST_ATTEMPTS - 1, 1000),
    STEP_ANCHOR_RETRY_MS,
  );
  assert.equal(
    stepAnchorDelayMs(STEP_ANCHOR_FAST_ATTEMPTS, 2000),
    STEP_ANCHOR_SLOW_RETRY_MS,
    'the re-reads back off once the quick ones have not settled it',
  );
  // The last wait never overshoots the budget, and past it there is no wait.
  assert.equal(stepAnchorDelayMs(50, STEP_ANCHOR_DEADLINE_MS - 100), 100);
  assert.equal(stepAnchorDelayMs(50, STEP_ANCHOR_DEADLINE_MS), null);
  assert.equal(stepAnchorDelayMs(50, STEP_ANCHOR_DEADLINE_MS + 1), null);
  assert.equal(stepAnchorDelayMs(0, Number.NaN), null);
});

test('a route cut off at the step cap says so instead of ending at a random turn', () => {
  const cut = { ...route, stepsTruncated: true };
  const list = directionsStepList({ route: cut });
  assert.equal(list.items.length, route.steps.length + 1);
  const last = list.items.at(-1);
  assert.match(last.text, /Only the first 3 turns of this route are shown/);
  assert.equal(last.disabled, true, 'the note is not an action');
  assert.equal(last.params, undefined, 'and carries no command');
  assert.match(
    directionsStats({ ...idle, a: A, b: B, status: 'ready', route: cut })
      .coverage,
    /first 3 turns$/,
  );
  // A complete route says nothing extra.
  assert.equal(directionsStepList({ route }).items.length, route.steps.length);
  assert.equal(
    normalizeRoutePayload(
      { ok: true, geometry: route.geometry, steps: route.steps },
      'car',
    ).stepsTruncated,
    false,
  );
  assert.equal(
    normalizeRoutePayload(
      {
        ok: true,
        geometry: route.geometry,
        steps: route.steps,
        stepsTruncated: true,
      },
      'car',
    ).stepsTruncated,
    true,
  );
});

test('re-arming reuses the lease this layer already holds', (t) => {
  ownershipFixture(t);
  // A claim never stacks, not even under the same name — two live instances of
  // one tool are two owners. So arming B after arming A must not ask for a
  // second claim it cannot get.
  assert.equal(directionsLayer.setParams({ arm: 'a' }), true);
  assert.equal(pointerOwner(), DIRECTIONS_POINTER_OWNER);
  assert.equal(directionsLayer.setParams({ arm: 'b' }), true);
  assert.equal(
    pointerOwner(),
    DIRECTIONS_POINTER_OWNER,
    'the layer still holds the pointer after re-arming',
  );
  const chips = directionsLayer.getRowControls().chips;
  assert.equal(chips.find((chip) => chip.id === 'set-b').active, true);
  assert.equal(
    directionsLayer.getStats().error,
    null,
    'and nothing is refused',
  );
});

test('maneuvers are phrased on the page, in English word for word as the proxy does', () => {
  const types = [
    'depart',
    'arrive',
    'turn',
    'new name',
    'continue',
    'end of road',
    'fork',
    'merge',
    'on ramp',
    'off ramp',
    'roundabout',
    'rotary',
    'roundabout turn',
    'exit roundabout',
    'exit rotary',
    'use lane',
    'notification',
    'something new',
  ];
  const modifiers = [
    null,
    'left',
    'right',
    'slight left',
    'slight right',
    'sharp left',
    'sharp right',
    'straight',
    'uturn',
  ];
  const roads = [
    { name: '', ref: null },
    { name: 'Congress Avenue', ref: null },
    { name: 'Mannerheimintie', ref: 'E12' },
    { name: '', ref: 'I 35' },
  ];
  for (const type of types)
    for (const modifier of modifiers)
      for (const road of roads)
        for (const exit of [null, 1, 2, 3, 4, 11, 12, 13, 21, 22]) {
          const step = { type, modifier, exit, ...road };
          assert.equal(
            directionsInstruction(step),
            instructionFor(step),
            JSON.stringify(step),
          );
        }
  // An older payload without a maneuver type keeps the proxy's sentence.
  assert.equal(
    directionsInstruction({ instruction: 'Head out on Kaivokatu' }),
    'Head out on Kaivokatu',
  );
});

test('route numbers follow the page language and never break from their unit', (t) => {
  t.after(() => setLocale('en'));
  assert.equal(routeDistanceText(8.4), '8\u00a0m');
  assert.equal(routeDistanceText(236), '240\u00a0m');
  assert.equal(routeDistanceText(994), '990\u00a0m');
  assert.equal(routeDistanceText(996), '1.0\u00a0km');
  assert.equal(routeDistanceText(1500), '1.5\u00a0km');
  assert.equal(routeDistanceText(9940), '9.9\u00a0km');
  assert.equal(routeDistanceText(9960), '10\u00a0km');
  assert.equal(routeDistanceText(2_345_000), '2345\u00a0km');
  assert.equal(routeDurationText(39), '39\u00a0s');
  assert.equal(routeDurationText(59.4), '59\u00a0s');
  assert.equal(routeDurationText(59.6), '1\u00a0min');
  assert.equal(routeDurationText(3900), '1\u00a0h\u00a05\u00a0min');
  assert.equal(routeDurationText(7200), '2\u00a0h');
  assert.equal(routeDistanceText(-1), '');
  assert.equal(routeDurationText(Number.NaN), '');

  setLocale('ru');
  assert.equal(routeDistanceText(1500), '1,5\u00a0км');
  assert.equal(routeDurationText(240), '4\u00a0мин');
  assert.equal(
    directionsInstruction({
      type: 'turn',
      modifier: 'right',
      name: 'East 7th Street',
    }),
    'Поверните направо на East 7th Street',
  );
  assert.equal(
    directionsInstruction({ type: 'roundabout', exit: 2, name: '' }),
    'На кольце сверните на 2-й съезд',
  );
  const list = directionsStepList({ route });
  assert.equal(list.items[1].lead, '240\u00a0м');

  // Japanese unit words follow the number: 1時間5分, but 1.5 km.
  setLocale('ja');
  assert.equal(routeDistanceText(1500), '1.5\u00a0km');
  assert.equal(routeDurationText(39), '39秒');
  assert.equal(routeDurationText(3900), '1時間5分');
  assert.equal(routeDurationText(7200), '2時間');
});

test('ramp and lane wording stays localized after choosing the maneuver form', (t) => {
  t.after(() => setLocale('en'));
  const cases = [
    [
      'ru',
      'Въезжайте по съезду плавно налево на I-95',
      'Сверните на съезд резко направо',
      'Займите левую полосу',
    ],
    [
      'es',
      'Toma la rampa ligeramente a la izquierda hacia I-95',
      'Toma la salida bruscamente a la derecha',
      'Toma el carril izquierdo',
    ],
    [
      'ja',
      'ランプを斜め左に進んでI-95に入る',
      '出口を急角度で右に出る',
      '左車線を通行',
    ],
    [
      'zh-CN',
      '向左前方驶入匝道，进入 I-95',
      '从出口向右后方驶出',
      '使用左转车道',
    ],
  ];
  for (const [locale, ramp, exit, lane] of cases) {
    setLocale(locale);
    assert.equal(
      directionsInstruction({
        type: 'on ramp',
        modifier: 'slight left',
        name: 'I-95',
      }),
      ramp,
    );
    assert.equal(
      directionsInstruction({ type: 'off ramp', modifier: 'sharp right' }),
      exit,
    );
    assert.equal(
      directionsInstruction({ type: 'use lane', modifier: 'sharp left' }),
      lane,
    );
  }
});

test('the reroute tooltip keeps German mode nouns capitalized', (t) => {
  t.after(() => setLocale('en'));
  const title = (id) =>
    directionsRowControls(idle).chips.find((chip) => chip.id === id).title;
  assert.equal(title('mode-foot'), 'Walk — reroute for walk');
  setLocale('de');
  assert.equal(
    title('mode-foot'),
    'Zu Fuß – Route im Modus „Zu Fuß“ neu berechnen',
  );
  assert.equal(
    title('mode-bike'),
    'Fahrrad – Route im Modus „Fahrrad“ neu berechnen',
  );
});

test('the A and B letters are protected overlay labels in the marker colour', () => {
  const position = Cesium.Cartesian3.fromDegrees(-122.39, 37.79);
  const entry = createDirectionsMarkerOverlayEntry('B', position, '#ff6b6b');
  assert.equal(entry.id, 'directions-marker-b');
  assert.equal(entry.title, 'B');
  assert.equal(entry.variant, 'label');
  assert.equal(entry.accent, '#ff6b6b');
  assert.equal(entry.protected, true);
  assert.equal(entry.position, position);
  assert.equal(entry.placement, 'above');
});

test('a placed endpoint draws its letter through the overlay, not as entity text', async (t) => {
  const published = [];
  const cleared = [];
  const visibility = [];
  const markerVisibility = () =>
    visibility
      .filter(([source]) => source === DIRECTIONS_MARKER_OVERLAY_SOURCE_ID)
      .at(-1)?.[1];
  directionsLayer = directionsWithOverlay({
    setEntries: (source, entries) => published.push([source, entries]),
    setVisible: (source, visible) => visibility.push([source, visible]),
    clearSource: (source) => cleared.push(source),
  });
  resetPointerOwnership();
  const viewer = {
    isDestroyed: () => false,
    scene: { requestRender() {} },
  };
  const { draw, unbind } = bindFakeDraw(viewer);
  t.after(() => {
    unbind();
    directionsLayer.destroy(viewer);
    resetPointerOwnership();
  });
  directionsLayer.init(viewer);
  assert.equal(markerVisibility(), false, 'hidden until enabled');
  directionsLayer.placeEndpoint('a', { lat: 37.7955, lon: -122.3937 });

  const markers = [...draw.sets.values()].find(
    (set) => !set.disposed && set.spec.id.endsWith(':markers'),
  );
  assert.deepEqual([...markers.items.keys()], ['directions:marker:A']);
  const marker = markers.items.get('directions:marker:A');
  assert.equal(marker.label, undefined, 'no renderer label on the marker');
  assert.equal(marker.height, 'clampGround', 'a dot on the ground');
  const [source, entries] = published.at(-1);
  assert.equal(source, DIRECTIONS_MARKER_OVERLAY_SOURCE_ID);
  assert.deepEqual(
    entries.map((entry) => entry.title),
    ['A'],
  );
  // Hidden until the floor cell settles, then anchored (the ellipsoid here,
  // where the test resolver finds no height).
  assert.equal(entries[0].position(), null);
  await until(() => entries[0].position());
  const anchor = Cesium.Cartographic.fromCartesian(entries[0].position());
  assert.ok(Math.abs(Cesium.Math.toDegrees(anchor.latitude) - 37.7955) < 1e-9);

  directionsLayer.setParams({ clear: true });
  assert.equal(markers.items.size, 0, 'CLEAR takes the markers');
  assert.ok(cleared.includes(DIRECTIONS_MARKER_OVERLAY_SOURCE_ID));
  cleared.length = 0;
  directionsLayer.destroy(viewer);
  assert.ok(cleared.includes(DIRECTIONS_MARKER_OVERLAY_SOURCE_ID));
});

test('the snapshot and change hook follow arming, clearing and the switch', (t) => {
  ownershipFixture(t);
  const viewer = {
    isDestroyed: () => false,
    scene: {
      requestRender() {},
      pick: () => null,
      canvas: { clientWidth: 100, clientHeight: 100 },
    },
  };
  const { unbind } = bindFakeDraw(viewer);
  t.after(unbind);
  const input = fakeInput(viewer);
  t.after(() => input.destroy());
  directionsLayer.init(viewer);
  t.after(() => directionsLayer.destroy(viewer));
  const seen = [];
  const stop = directionsLayer.subscribe(() =>
    seen.push(directionsLayer.getSnapshot()),
  );
  directionsLayer.enable(viewer);
  assert.equal(seen.at(-1).enabled, true, 'switching on is heard');
  directionsLayer.setParams({ arm: 'a' });
  assert.equal(seen.at(-1).armed, 'a');
  directionsLayer.setParams({ mode: 'bike' });
  assert.equal(seen.at(-1).mode, 'bike');
  const releaseDraw = claimAs('draw');
  assert.equal(seen.at(-1).armed, null, 'losing the pointer is heard');
  releaseDraw();
  directionsLayer.disable(viewer);
  assert.equal(seen.at(-1).enabled, false, 'switching off is heard');
  const count = seen.length;
  stop();
  directionsLayer.setParams({ arm: 'b' });
  assert.equal(seen.length, count, 'a stopped listener hears nothing more');
});

test('Avoid is a list of known road kinds, kept in order and asked for with each route', async (t) => {
  assert.deepEqual(
    normalizeDirectionsParams({ avoid: ['tolls', 'motorways', 'tolls'] }),
    {
      avoid: ['motorways', 'tolls'],
    },
  );
  assert.deepEqual(
    normalizeDirectionsParams({ avoid: ['bridges', 'ferries'] }),
    {
      avoid: ['ferries'],
    },
  );
  assert.deepEqual(normalizeDirectionsParams({ avoid: 'tolls' }), {
    avoid: [],
  });
  const asked = [];
  directionsLayer = createApplicationDirections({
    surface: { terrain },
    source: {
      async getRoute(query) {
        asked.push(query);
        return { ok: false, error: 'no route found' };
      },
    },
    overlayHost: { setEntries() {}, setVisible() {}, clearSource() {} },
  });
  resetPointerOwnership();
  const viewer = {
    scene: {
      pick: () => null,
      canvas: { clientWidth: 100, clientHeight: 100 },
    },
  };
  const input = fakeInput(viewer);
  t.after(() => {
    directionsLayer.disable(viewer);
    input.destroy();
    resetPointerOwnership();
  });
  directionsLayer.enable(viewer);
  directionsLayer.setParams({ avoid: ['tolls'] });
  assert.deepEqual(directionsLayer.getParams(), {
    mode: 'car',
    avoid: ['tolls'],
  });
  directionsLayer.placeEndpoint('a', A);
  directionsLayer.placeEndpoint('b', B);
  await until(() => asked.length === 1);
  assert.deepEqual(asked[0].avoid, ['tolls']);
  // A change of Avoid reroutes, as a change of mode does.
  directionsLayer.setParams({ avoid: [] });
  await until(() => asked.length === 2);
  assert.deepEqual(asked[1].avoid, []);
  // CLEAR forgets it, so a route placed later avoids nothing it was not told to.
  directionsLayer.setParams({ avoid: ['ferries'] });
  directionsLayer.setParams({ clear: true });
  assert.deepEqual(directionsLayer.getParams(), { mode: 'car' });
});
