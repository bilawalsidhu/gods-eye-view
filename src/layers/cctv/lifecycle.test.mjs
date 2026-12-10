import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLifecycle } from './lifecycle.js';
import { createControls } from './controls.js';
import { createSelection } from './selection.js';
import { ownsCctvPick } from './pickIds.js';
import { GIZMO_ID_PREFIX } from '../../data/cctvGizmo.js';
import { CCTV_OVERLAY_SOURCE_ID } from '../../data/cctvCards.js';
import { fakeInput, fakeInputUnderLabel } from '../../input/testDoubles.mjs';
import * as picking from '../../data/pickRegistry.js';
import { bindRenderer } from '../../render/rendererOf.js';
import { fakeCameraPort } from '../../testSupport/fakeCameraPort.mjs';

function viewerWithCamera() {
  const camera = fakeCameraPort();
  const viewer = {};
  bindRenderer(viewer, { camera: camera.port });
  return { viewer, camera };
}

function lifecycleFor(state) {
  const passes = [];
  const lifecycle = createLifecycle({
    state,
    services: {
      sprites: {},
      activation: {},
      picking: {},
      focus: {},
      render: {},
    },
    parts: {
      rendering: {
        refreshHorizonCulling: () => {
          passes.push('view');
          return false;
        },
      },
      geometryQueue: { enqueueViewGeometry() {} },
      cards: { refreshAmbientCards() {} },
      presentation: { notifyListeners() {} },
      navigation: { reopenNearestCamera() {} },
    },
  });
  return { lifecycle, passes };
}

test('the view listeners follow the camera port and let go on teardown', () => {
  const first = viewerWithCamera();
  const state = { _viewer: first.viewer, _enabled: false };
  const { lifecycle, passes } = lifecycleFor(state);
  const counts = (camera) => [
    camera.listenerCount('moveStart'),
    camera.listenerCount('moveEnd'),
  ];

  lifecycle.attachViewListeners();
  assert.deepEqual(counts(first.camera), [1, 1]);
  first.camera.emit('moveStart');
  assert.equal(state._cameraMoving, true, 'hover pauses while moving');
  first.camera.emit('moveEnd');
  assert.equal(state._cameraMoving, false);
  assert.deepEqual(passes, ['view'], 'a settled move reruns the view pass');

  // A re-init on the same viewer keeps its listeners.
  lifecycle.attachViewListeners();
  assert.deepEqual(counts(first.camera), [1, 1]);

  // One on a new viewer moves them to its camera.
  const second = viewerWithCamera();
  state._viewer = second.viewer;
  first.camera.emit('moveStart');
  lifecycle.attachViewListeners();
  assert.equal(state._cameraMoving, false, 'the old move is forgotten');
  assert.deepEqual(counts(first.camera), [0, 0]);
  assert.deepEqual(counts(second.camera), [1, 1]);

  lifecycle.detachViewListeners();
  assert.deepEqual(counts(second.camera), [0, 0]);
  assert.equal(state._viewListenerCamera, null);
});

test('terrain loading and surface changes rerun the view pass', () => {
  const viewer = {};
  let version = 1,
    progress,
    removed = false;
  bindRenderer(viewer, {
    camera: fakeCameraPort().port,
    globe: {
      surfaceVersion: () => version,
      on(event, cb) {
        assert.equal(event, 'progress');
        progress = cb;
        return () => {
          removed = true;
        };
      },
    },
  });
  const { lifecycle, passes } = lifecycleFor({
    _viewer: viewer,
    _enabled: true,
  });
  lifecycle.attachViewListeners();
  progress({ terrainPending: 2 });
  assert.equal(passes.length, 0);
  progress({ terrainPending: 0 });
  assert.equal(passes.length, 1);
  version++;
  progress({ terrainPending: 0 });
  assert.equal(passes.length, 2);
  lifecycle.detachViewListeners();
  assert.ok(removed);
});

/** A part whose members are `own`'s, and any other a function that does
 *  nothing. */
const inert = (own = {}) =>
  new Proxy(own, {
    get: (target, name) => (name in target ? target[name] : () => {}),
  });

test("a click on a mission label over a camera's card never turns that camera on, and keeps the active one", async (t) => {
  const { viewer } = viewerWithCamera();
  viewer.scene = { canvas: {}, pick: () => null };
  // The card of camera `cam-1` lies under every click, under the label.
  const fake = fakeInputUnderLabel(viewer, {
    beneath: () => ({ sourceId: CCTV_OVERLAY_SOURCE_ID, entryId: 'cam-1' }),
  });
  t.after(() => fake.destroy());
  const activated = [];
  const deactivated = [];
  const state = {};
  const lifecycle = createLifecycle({
    state,
    services: {
      activation: {
        activateCctvCameraFromWorldClick: (id) => activated.push(id),
      },
      picking,
      focus: {},
      render: {},
    },
    parts: {
      calibration: { loadCalibrationStore: () => new Map() },
      catalog: {
        loadCameraSources: async () => [],
        buildCatalogFromSources: () => [],
        seedCatalog: () => [],
      },
      ground: {
        resolveGroundPriors: async () => [],
        shippedGroundPrior: () => null,
        currentSurfaceRegime: () => null,
      },
      rendering: inert({ refreshHorizonCulling: () => false }),
      health: { syncHealthState: async () => {} },
      geometryQueue: inert(),
      cards: inert(),
      projection: inert(),
      presentation: inert(),
      navigation: inert(),
      hover: inert(),
      selection: {
        // The camera's own gate takes only clean clicks; these are.
        bindCctvWorldClickGesture: (input, onClick) => input.onClick(onClick),
        extractPickedCameraId: () => null,
        cctvEmptyClickDeselects: (picked, { activeCameraId }) =>
          Boolean(activeCameraId) && picking.resolvePickId(picked) === null,
        deactivateActiveCamera: () => deactivated.push(state._activeCameraId),
      },
    },
  });
  // Init's bounded wait for ground heights never runs out here: they are in.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await lifecycle.methods.init(viewer);
  t.after(() => state._clickSubscription?.());
  state._enabled = true;
  state._activeCameraId = 'cam-0';
  state._recordById.set('cam-1', {});

  fake.label.over = true;
  fake.click();
  assert.deepEqual(activated, [], 'the camera under the label stays off');
  assert.deepEqual(deactivated, [], 'the active camera stays on');

  // Off the label, a click on the card turns its camera on.
  fake.label.over = false;
  fake.click();
  assert.deepEqual(activated, ['cam-1']);
});

test('the card painted on top takes world clicks, whatever is drawn under it', async (t) => {
  const noop = () => {};
  const { viewer } = viewerWithCamera();
  let picked = null;
  viewer.scene = {
    canvas: {},
    pick: () => (picked ? { id: picked } : undefined),
    drillPick: () => drilled.map((id) => ({ id })),
  };
  let drilled = [];
  const input = fakeInput(viewer);
  // An aircraft layer that runs before ours and tracks the plane it was
  // clicked on, standing aside under another layer's card.
  let tracked = null;
  input.input.onClick((event) => {
    if (picking.isUnderOtherCard(event)) return;
    if (event.hit?.id === 'plane:9') tracked = 'plane:9';
  });
  const ownCard = { sourceId: CCTV_OVERLAY_SOURCE_ID, entryId: 'cam-1' };
  const foreignCard = {
    sourceId: 'earthquake-card',
    entryId: 'earthquake-card:qa',
  };
  let painted = [];
  const actions = [];
  // The card on top at a click, as the host answers the pick registry.
  picking.setClickCardHitTest(() => painted[0] ?? null);
  const state = {
    _cctvOverlayHost: {
      hitTest: (_x, _y, options = {}) =>
        painted.find(
          (hit) => !options.sourceId || hit.sourceId === options.sourceId,
        ) ?? null,
    },
  };
  const parts = {
    calibration: { loadCalibrationStore: () => new Map() },
    catalog: {
      loadCameraSources: async () => [],
      buildCatalogFromSources: () => [],
      seedCatalog: () => [],
    },
    ground: {
      resolveGroundPriors: async () => [],
      shippedGroundPrior: () => null,
      currentSurfaceRegime: () => 'terrain-globe',
    },
    cards: { teardownAmbientCards: noop },
    projection: { clearProjectionOverlay: noop },
    geometryQueue: { stopGeometryLoadQueue: noop },
    rendering: {
      createCameraIcons: noop,
      refreshHorizonCulling: () => false,
      refreshCoverageStyles: noop,
      extractPickedCameraId: (hit) =>
        hit?.set === 'cctv:fixture' ? (hit.meta?.cameraId ?? hit.id) : null,
    },
    hover: { handleHoverMove: noop },
    health: { syncHealthState: async () => {} },
    presentation: { notifyListeners: noop },
  };
  const services = {
    sprites: {},
    focus: { onFocusTargetAppear: () => noop },
    render: { releaseContinuousRender: noop },
    picking,
    activation: { activateCctvCameraFromWorldClick: (id) => actions.push(id) },
  };
  parts.selection = createSelection({ state, services, parts });
  parts.selection.deactivateActiveCamera = () => actions.push('clear');
  const lifecycle = createLifecycle({ state, services, parts });
  t.after(() => {
    state._clickSubscription?.();
    lifecycle.detachViewListeners();
    input.destroy();
    picking.setClickCardHitTest(null);
    picking.unregisterPickOwner('area-control');
    picking.unregisterPickOwner('test-trails');
    picking.unregisterPickOwner('test-planes');
    picking.unregisterPickOwner('test-tracking');
    picking.unregisterPickOwner('test-exact');
  });
  await lifecycle.methods.init(viewer);
  state._enabled = true;
  state._activeCameraId = 'cam-1';
  state._recordById.set('cam-1', { camera: { id: 'cam-1' } });
  const click = (hit, cards, expected) => {
    picked = hit;
    painted = cards;
    actions.length = 0;
    input.tap();
    assert.deepEqual(actions, expected, JSON.stringify({ hit, cards }));
  };
  const drone = {
    set: 'drone-airspace:1:fills',
    id: 'drone-airspace:zone:0',
    surface: false,
  };
  const perimeter = {
    set: 'fire-perimeters:1:lines',
    id: 'fire-perimeter:incident:0',
    surface: false,
  };
  const quake = { set: 'earthquakes:1', id: 'earthquake:q1', surface: false };
  const cable = { set: 'submarine-cables:1:lines', id: 'c:0', surface: false };
  const launch = {
    set: 'launches:1:markers',
    id: 'rocket-x:1',
    surface: false,
  };
  const backgrounds = [drone, perimeter, quake, cable, launch];
  for (const area of backgrounds) {
    click(area, [ownCard], ['cam-1']);
    click(area, [], []);
    click(area, [foreignCard, ownCard], []);
  }
  // The live top card acts over anything drawn under it; with no card an
  // identified object is not empty map.
  for (const hit of [
    { set: 'flights:1', id: 'aircraft', surface: false },
    { set: '', id: 'unregistered-local-entity', surface: false },
    { ...drone, set: 'unrelated:1:fills' },
    { ...drone, id: 'unregistered-local-entity' },
  ]) {
    click(hit, [ownCard], ['cam-1']);
    click(hit, [], []);
  }
  // A trail under the live top card: the card keeps the click, and with no
  // card the owned pick is not empty map.
  const trail = { set: 'trails:1', id: 'gev-trail:fl-1:head', surface: false };
  picking.registerPickOwner('test-trails', (id) => id === trail.id);
  click(trail, [ownCard], ['cam-1']);
  click(trail, [], []);
  click(trail, [foreignCard, ownCard], []);
  picking.unregisterPickOwner('test-trails');
  // A coarse tap whose touch contact is an aircraft (a layer that acts on
  // nearby contacts) under a live CCTV card is the card's.
  const previousMatch = globalThis.matchMedia;
  const restoreMatch = () => {
    if (previousMatch) globalThis.matchMedia = previousMatch;
    else delete globalThis.matchMedia;
  };
  // Restored below for the fine-pointer clicks that follow; here too, so a
  // failing assertion cannot leave the coarse pointer for later tests.
  t.after(restoreMatch);
  globalThis.matchMedia = () => ({ matches: true });
  picking.registerPickOwner('test-planes', (id) => id === 'plane:1');
  drilled = ['plane:1'];
  click(null, [ownCard], ['cam-1']);
  // With no card, the bare tap near the aircraft still deselects.
  click(null, [], ['clear']);
  // Context accepts a registered ray inside the touch radius.
  picking.registerPickOwner('cctv', (id) =>
    ownsCctvPick(id, state._recordById, GIZMO_ID_PREFIX),
  );
  t.after(() => picking.unregisterPickOwner('cctv'));
  drilled = [
    {
      set: 'cctv:fixture',
      id: 'cctv-cam-1-ray-tl',
      meta: { cameraId: 'cam-1' },
    },
  ];
  click(null, [], ['cam-1']);
  click(null, [foreignCard], []);
  // A contact whose layer acts only on exact hits leaves the card its tap.
  picking.registerPickOwner('test-exact', (id) => id === 'exact:1');
  drilled = ['exact:1'];
  click(null, [ownCard], ['cam-1']);
  picking.unregisterPickOwner('test-exact');
  drilled = [];
  click(null, [ownCard], ['cam-1']);
  picking.unregisterPickOwner('test-planes');
  restoreMatch();
  // The live card over an aircraft takes the click; the aircraft layer,
  // run first, stands aside and does not track.
  picking.registerPickOwner('test-tracking', (id) => id === 'plane:9');
  click(
    { set: 'flights:1', id: 'plane:9', surface: false },
    [ownCard],
    ['cam-1'],
  );
  assert.equal(tracked, null, 'the aircraft did not track');
  picking.unregisterPickOwner('test-tracking');
  picking.registerPickOwner('area-control', (id) => id === drone.id);
  click(drone, [ownCard], ['cam-1']);
  picking.unregisterPickOwner('area-control');
  click(null, [foreignCard, ownCard], []);
  click(null, [ownCard], ['cam-1']);
  click(null, [], ['clear']);
  click(drone, [{ ...ownCard, entryId: 'stale-camera' }], []);
  // A card of ours that is going away is still not the scene under it: no
  // camera beneath it activates, and nothing clears.
  const staleCard = { ...ownCard, entryId: 'stale-camera' };
  click({ set: 'cctv:fixture', id: 'cam-1' }, [staleCard], []);
  click(null, [staleCard], []);
  // A camera icon under another layer's card is that card's click.
  click({ set: 'cctv:fixture', id: 'cam-1' }, [foreignCard, ownCard], []);
  click({ set: 'cctv:fixture', id: 'cam-1' }, [], ['cam-1']);
});

test('moveStart immediately releases a hover-pinned camera card so it cannot ride up into high altitude', () => {
  const { viewer, camera } = viewerWithCamera();
  let hoverCleared = 0;
  let ambientPushed = 0;
  const state = {
    _viewer: viewer,
    _enabled: true,
    _hoverCardId: 'cam-ruoholahti',
  };
  const lifecycle = createLifecycle({
    state,
    services: {
      sprites: {},
      activation: {},
      picking: {},
      focus: {},
      render: {},
    },
    parts: {
      rendering: { refreshHorizonCulling: () => false },
      geometryQueue: { enqueueViewGeometry() {} },
      hover: {
        clearHoverCard() {
          hoverCleared++;
          state._hoverCardId = null;
        },
      },
      cards: {
        refreshAmbientCards() {},
        pushAmbientCardEntries() {
          ambientPushed++;
        },
      },
      presentation: { notifyListeners() {} },
      navigation: { reopenNearestCamera() {} },
    },
  });
  lifecycle.attachViewListeners();
  camera.emit('moveStart');
  assert.equal(hoverCleared, 1);
  assert.equal(ambientPushed, 1);
  assert.equal(state._hoverCardId, null);
  lifecycle.detachViewListeners();
});

test('getDetectableObjects gates the layer\'s own opening camera by height, whatever the projection setting, and compacts agency codes', () => {
  let heightM = 2_800_000;
  const viewer = {};
  bindRenderer(viewer, {
    camera: {
      pose: () => ({ height: heightM }),
    },
  });
  const records = [
    {
      camera: { id: 'CA-caltrans-d6-d6-88' },
      position: { x: 1, y: 2, z: 3 },
    },
    {
      camera: { id: 'CA-caltrans-d4-d4-808' },
      position: { x: 4, y: 5, z: 6 },
    },
  ];
  // The layer's real defaults: the projection is on, and the camera enable()
  // opened is provisional.
  const state = {
    _viewer: viewer,
    _enabled: true,
    _cameraMoving: false,
    _activeCameraId: 'CA-caltrans-d6-d6-88',
    _activeCameraCardEnabled: false,
    _showProjection: true,
    _openingCameraProvisional: true,
    _projectionOverlayOwnerId: null,
    _viewRecords: records,
  };
  const controls = createControls({
    state,
    services: {
      render: { holdContinuousRender() {}, releaseContinuousRender() {} },
      activation: { CCTV_ACTIVATION_RESULT: {} },
    },
    parts: { navigation: { canStepNearby: () => false } },
    source: {},
    presentation: {
      detectMaxAltitudeM: 8_960,
      detectMaxCount: 8,
      compactDetectIds: true,
    },
  });
  const ids = () => controls.methods.getDetectableObjects().map((o) => o.id);

  // An opening camera nobody chose emits no pill above the ceiling: not at
  // orbit, not at the heights Smart Layers has Cameras on or kept at (88, 58,
  // 38 and 21 km), not just above the ceiling.
  for (const h of [2_800_000, 149_000, 88_000, 58_000, 38_000, 21_000, 8_961]) {
    heightM = h;
    assert.deepEqual(ids(), [], `${h} m`);
  }
  // The same with the card setting on: the camera is still nobody's choice.
  state._activeCameraCardEnabled = true;
  heightM = 22_000;
  assert.deepEqual(ids(), []);
  state._activeCameraCardEnabled = false;

  // 3.2 km street zoom: steady even while camera is moving, with clean compact IDs.
  heightM = 3_200;
  state._cameraMoving = true;
  assert.deepEqual(ids(), ['CAM-D6-88', 'CAM-D4-808']);
  heightM = 8_960;
  assert.deepEqual(ids(), ['CAM-D6-88', 'CAM-D4-808']);

  // A camera the person chose shows at 22 km, and is still suppressed at orbit.
  state._openingCameraProvisional = false;
  heightM = 22_000;
  assert.deepEqual(ids(), ['CAM-D6-88']);
  heightM = 2_800_000;
  assert.deepEqual(ids(), []);

  // While the active camera's monitor plane shows its title card, its CAM
  // tag keeps its bracket and drops its label: one name on the video, not
  // two. Every other camera keeps its label, and so does the active one
  // once the plane's title is gone.
  heightM = 3_200;
  const labels = () =>
    controls.methods
      .getDetectableObjects()
      .map((item) => [item.id, item.skipLabel]);
  assert.deepEqual(labels(), [
    ['CAM-D6-88', false],
    ['CAM-D4-808', false],
  ]);
  state._projectionOverlayOwnerId = 'CA-caltrans-d6-d6-88';
  assert.deepEqual(labels(), [
    ['CAM-D6-88', true],
    ['CAM-D4-808', false],
  ]);
  state._activeCameraId = 'CA-caltrans-d4-d4-808';
  assert.deepEqual(
    labels().sort(),
    [
      ['CAM-D4-808', false],
      ['CAM-D6-88', false],
    ],
    'a title left over from another camera hides no label',
  );
  // With the projection off and no card, nothing says it was opened.
  state._showProjection = false;
  heightM = 22_000;
  assert.deepEqual(ids(), []);
});

test('a camera whose monitor plane header is showing gets no CAM-* label of its own', () => {
  let heightM = 3_000;
  const viewer = {};
  bindRenderer(viewer, { camera: { pose: () => ({ height: heightM }) } });
  const records = ['a', 'b', 'c'].map((id, i) => ({
    camera: { id, name: `Camera ${id}` },
    position: { x: i, y: i, z: i },
  }));
  const state = {
    _viewer: viewer,
    _enabled: true,
    _activeCameraId: 'b',
    _activeCameraCardEnabled: false,
    _showProjection: true,
    _openingCameraProvisional: false,
    _projectionOverlayOwnerId: null,
    _viewRecords: records,
  };
  const controls = createControls({
    state,
    services: {
      render: { holdContinuousRender() {}, releaseContinuousRender() {} },
      activation: { CCTV_ACTIVATION_RESULT: {} },
    },
    parts: { navigation: { canStepNearby: () => false } },
    source: {},
    presentation: { detectMaxAltitudeM: 8_960, detectMaxCount: 8 },
  });
  const skipped = () =>
    Object.fromEntries(
      controls.methods
        .getDetectableObjects()
        .map((o) => [o.sourceId, o.skipLabel]),
    );

  // No header on screen: every camera keeps its label.
  assert.deepEqual(skipped(), { a: false, b: false, c: false });
  // The header names camera b: its own label is withdrawn, the others stay.
  state._projectionOverlayOwnerId = 'b';
  assert.deepEqual(skipped(), { a: false, b: true, c: false });
  // At 22 km only the chosen camera is listed, still without a second label.
  heightM = 22_000;
  assert.deepEqual(skipped(), { b: true });
  // Another camera is chosen and takes the header: the pooled entries follow.
  heightM = 3_000;
  state._activeCameraId = 'c';
  state._projectionOverlayOwnerId = 'c';
  assert.deepEqual(skipped(), { a: false, b: false, c: true });
  state._projectionOverlayOwnerId = null;
  assert.deepEqual(skipped(), { a: false, b: false, c: false });
});

test('auto-managed re-enable drops a retained provisional camera after manual toggle-off while preserving an explicit pick', () => {
  const noop = () => {};
  const record = { camera: { id: 'cam-1' }, activationDone: false };
  const projectionCalls = [];
  const frameCalls = [];
  const state = {
    _enabled: false,
    _records: [record],
    _recordById: new Map([['cam-1', record]]),
    _activeCameraId: null,
    _autoManaged: false,
    _openingCameraProvisional: false,
    _openingWithheld: false,
    _autoHopSuspended: false,
    _cameraMoving: false,
    _calibrationMode: false,
    _cctvOverlayHost: { setVisible: noop },
    _viewRecords: [],
  };
  const lifecycle = createLifecycle({
    state,
    services: {
      sprites: {},
      activation: {},
      picking: {
        registerPickOwner: noop,
        unregisterPickOwner: noop,
        registerClickClaim: noop,
        unregisterClickClaim: noop,
      },
      focus: { onFocusTargetAppear: () => noop },
      render: { releaseContinuousRender: noop },
    },
    parts: {
      navigation: { openingCameraId: () => 'cam-1' },
      selection: {
        countClickCard: () => null,
        getActiveRecord: () =>
          state._activeCameraId
            ? state._recordById.get(state._activeCameraId) || null
            : null,
        deactivateActiveCamera: noop,
      },
      geometry: {
        clearProbeClampOnDeactivation: noop,
        applyFrustumGeometry: noop,
      },
      ground: { groundAltFor: () => 0 },
      projection: {
        ensureProjectionRuntime: (rec) => projectionCalls.push(rec.camera.id),
        startProjectionLoop: noop,
        stopProjectionLoop: noop,
      },
      frames: {
        refreshProjectionImage: (rec) => frameCalls.push(rec.camera.id),
      },
      rendering: {
        refreshHorizonCulling: noop,
        refreshCoverageStyles: noop,
        hideCctvVisuals: noop,
      },
      geometryQueue: {
        startGeometryLoadQueue: noop,
        stopGeometryLoadQueue: noop,
      },
      cards: {
        refreshAmbientCards: noop,
        teardownAmbientCards: noop,
      },
      presentation: { notifyListeners: noop },
    },
  });

  // 1. Manual enable seeds the provisional opening camera.
  lifecycle.methods.enable();
  assert.equal(state._activeCameraId, 'cam-1');
  assert.equal(state._openingCameraProvisional, true);
  assert.deepEqual(projectionCalls, ['cam-1']);
  assert.deepEqual(frameCalls, ['cam-1']);

  // 2. Manual disable retains the provisional ID; Smart Layers then marks
  // auto-managed while disabled and re-enables the layer.
  lifecycle.methods.disable();
  projectionCalls.length = 0;
  frameCalls.length = 0;
  lifecycle.setAutoManaged(true);
  lifecycle.methods.enable();

  assert.equal(state._activeCameraId, null);
  assert.equal(state._openingCameraProvisional, false);
  assert.equal(state._openingWithheld, true);
  assert.equal(state._autoHopSuspended, true);
  assert.deepEqual(projectionCalls, []);
  assert.deepEqual(frameCalls, []);

  // 3. Explicit user pick survives manual-off -> auto-managed-on.
  state._activeCameraId = 'cam-1';
  state._openingCameraProvisional = false;
  state._openingWithheld = false;
  lifecycle.methods.disable();
  lifecycle.setAutoManaged(false);
  lifecycle.setAutoManaged(true);
  lifecycle.methods.enable();

  assert.equal(state._activeCameraId, 'cam-1');
  assert.equal(state._openingCameraProvisional, false);
  assert.deepEqual(projectionCalls, ['cam-1']);
  assert.deepEqual(frameCalls, ['cam-1']);
});
