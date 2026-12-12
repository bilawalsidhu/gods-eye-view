import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLifecycle } from './lifecycle.js';
import { GROUND_PRIOR_INIT_WAIT_MS } from './policy.js';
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
  assert.deepEqual(controls.methods.getDetectableObjects(), []);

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

test('disable() hides previous view icons so re-enabling at continental height never leaks stale street sprites', async (t) => {
  const prevDocument = globalThis.document;
  const prevImage = globalThis.Image;
  globalThis.Image = class {
    removeAttribute() {}
  };
  globalThis.document = {
    hidden: false,
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        fillStyle: '',
        strokeStyle: '',
        font: '',
        strokeRect: () => {},
        fillRect: () => {},
        clearRect: () => {},
        drawImage: () => {},
        fillText: () => {},
        beginPath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        stroke: () => {},
        createLinearGradient: () => ({ addColorStop: () => {} }),
      }),
    }),
  };
  t.after(() => {
    globalThis.document = prevDocument;
    globalThis.Image = prevImage;
  });
  const { createCctvLayer } = await import('./index.js');
  const { fakeDrawPort } = await import('../../testSupport/fakeDrawPort.mjs');
  const { fromDegrees } = await import('../../geo/ellipsoid.js');
  const fake = fakeDrawPort();
  let eyeHeightM = 8_000;
  let eyeLon = -117.16;
  let eyeLat = 32.72;
  const pose = () => {
    const position = fromDegrees(eyeLon, eyeLat, eyeHeightM);
    const len = Math.hypot(position.x, position.y, position.z) || 1;
    const direction = {
      x: -position.x / len,
      y: -position.y / len,
      z: -position.z / len,
    };
    const lonRad = (eyeLon * Math.PI) / 180;
    const right = { x: -Math.sin(lonRad), y: Math.cos(lonRad), z: 0 };
    const up = {
      x: right.y * direction.z - right.z * direction.y,
      y: right.z * direction.x - right.x * direction.z,
      z: right.x * direction.y - right.y * direction.x,
    };
    return {
      position,
      direction,
      up,
      right,
      height: eyeHeightM,
      pitch: (-35 * Math.PI) / 180,
      fovy: Math.PI / 3,
      aspectRatio: 16 / 9,
    };
  };
  const viewer = {
    isDestroyed: () => false,
    canvas: { clientWidth: 1280, clientHeight: 720, width: 1280, height: 720 },
  };
  bindRenderer(viewer, {
    capabilities: new Set(['iconTrueSize']),
    draw: fake,
    camera: { pose, on: () => () => {}, flyToBounds: () => {} },
    query: { project: () => ({ x: 640, y: 360 }), pick: () => null },
    globe: {
      isGlobeVisible: () => false,
      isSettled: () => true,
      surfaceVersion: () => 1,
      on: () => () => {},
    },
    frame: { requestRender: () => {}, on: () => () => {} },
    input: { on: () => () => {}, setCameraInputEnabled: () => {} },
  });
  const cameras = Array.from({ length: 12 }, (_, i) => ({
    id: `sd-cam-${i}`,
    name: `San Diego Cam ${i}`,
    lat: 32.72 + i * 0.001,
    lon: -117.16 - i * 0.001,
    feedType: 'image',
    feedKind: 'still',
    groundHeights: { mount: 0 },
  }));
  const layer = createCctvLayer({
    presentation: {
      markerMode: 'glow',
      atlas: { stems: true, streetBadges: true, accent: '#5cc8ff' },
    },
    source: {
      getCatalog: async () => ({ sources: cameras }),
      getHealth: async () => ({}),
      getFrameUrl: () => '',
      getMediaUrl: () => '',
    },
    services: {
      overlays: {
        clearOverlaySource: () => {},
        hitTestWorldOverlay: () => null,
        setOverlayEntries: () => {},
        setOverlaySourceVisible: () => {},
      },
      render: {
        holdContinuousRender: () => {},
        releaseContinuousRender: () => {},
        governorRequestRender: () => {},
      },
      activation: {
        CCTV_ACTIVATION_RESULT: {
          ACTIVATED: 'activated',
          UNCHANGED: 'unchanged',
          NOT_FOUND: 'not-found',
        },
        activateCctvCameraFromWorldClick: () => {},
      },
      picking: {
        resolvePickId: () => null,
        findPickOwner: () => null,
        registerPickOwner: () => {},
        unregisterPickOwner: () => {},
        registerClickClaim: () => {},
        unregisterClickClaim: () => {},
        clickCard: () => null,
        isOwnedByOtherLayer: () => false,
        isUnderOtherCard: () => false,
      },
      focus: {
        focusNowMs: () => 0,
        getFocusTarget: () => null,
        focusPassIsNeeded: () => false,
        advanceSpriteFocus: () => ({
          factor: 1,
          active: false,
          transitioning: false,
        }),
        focusAlphaNeedsWrite: () => false,
        onFocusTargetAppear: () => () => {},
      },
      terrain: {
        resolveEllipsoidalGround: () => 0,
        geoidUndulationAt: () => 0,
      },
      mesh: {
        sampleMeshFloor: () => null,
        sampleMeshFloorCells: async () => new Map(),
        cachedMeshFloor: () => null,
        resetMeshFloorCache: () => {},
      },
      ground: {
        resolveGroundPriors: async () => null,
        resolveGroundFloorCells: async () => new Map(),
        cachedGroundFloor: () => null,
        floorAltitudeM: () => 0,
        warmGroundFloor: async () => {},
      },
      credits: {
        addDataCredit: () => {},
        removeDataCredit: () => {},
        syncLayerCredits: () => {},
      },
      locations: { CITY_POIS: {} },
      context: {
        selectEntityContext: () => {},
        clearSelectedEntityContextForLayer: () => {},
      },
      sprites: { spriteDrawOrder: () => 0 },
    },
  });
  layer.setParams({ showProjection: false });
  await layer.init(viewer);
  layer.enable(viewer);

  const iconSet = [...fake.sets.values()].find((s) => s.kind === 'icons');
  const shownStreet = [...iconSet.items.values()].filter(
    (item) => item.show !== false,
  );
  assert.equal(shownStreet.length, 12, 'all 12 San Diego street cameras shown');

  // Switch off, move to continental US framing (3,600 km), switch back on.
  layer.disable(viewer);
  eyeLon = -98;
  eyeLat = 39;
  eyeHeightM = 3_600_000;
  layer.enable(viewer);

  const shownContinental = [...iconSet.items.values()].filter(
    (item) => item.show !== false,
  );
  const viewIds = new Set(layer._viewRecordIdsForTest());
  assert.equal(
    shownContinental.length,
    viewIds.size,
    'no icon outside the new shown set keeps show: true after disable -> enable',
  );
  for (const item of shownContinental) {
    assert.ok(viewIds.has(item.id), `unexpected stale icon ${item.id}`);
    assert.equal(
      item.rotationMode,
      undefined,
      'continental band never draws stemmed axis-rotated sprites',
    );
  }
  layer.destroy(viewer);
});

test('altitude-gated CCTV frame prefetch: orbital/continental skips bulk loading, descent resumes, climb cancels & resets counters, explicit selection/hover still loads', async (t) => {
  const prevDocument = globalThis.document;
  const prevImage = globalThis.Image;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;

  const createdImages = [];
  const removedImageSrcs = [];
  class FakeImage {
    constructor() {
      this._src = '';
      this.onload = null;
      this.onerror = null;
      createdImages.push(this);
    }
    set src(value) {
      this._src = value;
    }
    get src() {
      return this._src;
    }
    removeAttribute(name) {
      if (name === 'src') {
        removedImageSrcs.push(this._src);
        this._src = '';
      }
    }
  }
  globalThis.Image = FakeImage;
  const rafCallbacks = new Map();
  let nextRafId = 1;
  globalThis.requestAnimationFrame = (cb) => {
    const id = nextRafId++;
    rafCallbacks.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    rafCallbacks.delete(id);
  };
  globalThis.document = {
    hidden: false,
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        fillStyle: '',
        strokeStyle: '',
        font: '',
        strokeRect: () => {},
        fillRect: () => {},
        clearRect: () => {},
        drawImage: () => {},
        fillText: () => {},
        beginPath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        stroke: () => {},
        createLinearGradient: () => ({ addColorStop: () => {} }),
      }),
    }),
  };
  const fetchedUrls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    fetchedUrls.push(String(url));
    return new Response(new Uint8Array([1, 2, 3]), {
      headers: { 'content-type': 'image/jpeg' },
    });
  });
  t.mock.method(URL, 'createObjectURL', () => 'blob:test-frame');
  t.mock.method(URL, 'revokeObjectURL', () => {});
  t.after(() => {
    unsubscribe?.();
    layer?.destroy(viewer);
    globalThis.document = prevDocument;
    globalThis.Image = prevImage;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancelRaf;
  });

  const { createCctvLayer } = await import('./index.js');
  const { createCards } = await import('./cards.js');
  const { createModel } = await import('./model.js');
  const { fakeDrawPort } = await import('../../testSupport/fakeDrawPort.mjs');
  const { fromDegrees } = await import('../../geo/ellipsoid.js');

  let layer;
  let unsubscribe;
  const fake = fakeDrawPort();
  let eyeHeightM = 3_000_000;
  let eyeLon = -98;
  let eyeLat = 39;
  const listeners = new Map();
  const emitCamera = (event) => {
    for (const cb of listeners.get(event) || []) cb();
  };
  const pose = () => {
    const position = fromDegrees(eyeLon, eyeLat, eyeHeightM);
    const len = Math.hypot(position.x, position.y, position.z) || 1;
    const direction = {
      x: -position.x / len,
      y: -position.y / len,
      z: -position.z / len,
    };
    const lonRad = (eyeLon * Math.PI) / 180;
    const right = { x: -Math.sin(lonRad), y: Math.cos(lonRad), z: 0 };
    const up = {
      x: right.y * direction.z - right.z * direction.y,
      y: right.z * direction.x - right.x * direction.z,
      z: right.x * direction.y - right.y * direction.x,
    };
    return {
      lat: eyeLat,
      lon: eyeLon,
      position,
      direction,
      up,
      right,
      height: eyeHeightM,
      pitch: (-45 * Math.PI) / 180,
      fovy: Math.PI / 3,
      aspectRatio: 16 / 9,
    };
  };
  const viewer = {
    isDestroyed: () => false,
    canvas: { clientWidth: 1280, clientHeight: 720, width: 1280, height: 720 },
  };
  bindRenderer(viewer, {
    capabilities: new Set(['iconTrueSize']),
    draw: fake,
    camera: {
      pose,
      visiblePoints: () => true,
      on(event, cb) {
        let set = listeners.get(event);
        if (!set) {
          set = new Set();
          listeners.set(event, set);
        }
        set.add(cb);
        return () => set.delete(cb);
      },
      flyToBounds: () => {},
    },
    query: {
      project: (pos) => {
        const idx = cameras.findIndex(
          (cam) =>
            Math.abs(cam.lat - eyeLat) < 1 &&
            Math.abs(fromDegrees(cam.lon, cam.lat, 24).x - pos.x) < 100_000,
        );
        const col = Math.max(0, idx) % 6;
        const row = Math.floor(Math.max(0, idx) / 6);
        return { x: 120 + col * 180, y: 180 + row * 150 };
      },
      pick: () => null,
    },
    globe: {
      isGlobeVisible: () => true,
      isSettled: () => true,
      surfaceVersion: () => 1,
      on: () => () => {},
    },
    frame: { requestRender: () => {}, on: () => () => {} },
    input: { on: () => () => {}, setCameraInputEnabled: () => {} },
  });

  const cameras = Array.from({ length: 18 }, (_, i) => ({
    id: `na-cam-${i}`,
    name: `Camera ${i}`,
    city: 'Test City',
    lat: 32.72 + Math.floor(i / 6) * 0.002,
    lon: -117.16 - (i % 6) * 0.002,
    feedType: 'image',
    feedKind: 'still',
    groundHeights: { mount: 0 },
  }));

  layer = createCctvLayer({
    presentation: {
      markerMode: 'glow',
      atlas: { stems: true, streetBadges: true, accent: '#5cc8ff' },
    },
    source: {
      getCatalog: async () => ({ sources: cameras }),
      getHealth: async () => ({}),
      getFrameUrl: (cam) => `/api/cctv/frame?id=${cam.id}`,
      getMediaUrl: () => '',
    },
    services: {
      overlays: {
        clearOverlaySource: () => {},
        hitTestWorldOverlay: () => null,
        setOverlayEntries: () => {},
        setOverlaySourceVisible: () => {},
      },
      render: {
        holdContinuousRender: () => {},
        releaseContinuousRender: () => {},
        governorRequestRender: () => {},
      },
      activation: {
        CCTV_ACTIVATION_RESULT: {
          ACTIVATED: 'activated',
          UNCHANGED: 'unchanged',
          NOT_FOUND: 'not-found',
        },
        activateCctvCameraFromWorldClick: () => {},
      },
      picking: {
        resolvePickId: () => null,
        findPickOwner: () => null,
        registerPickOwner: () => {},
        unregisterPickOwner: () => {},
        registerClickClaim: () => {},
        unregisterClickClaim: () => {},
        clickCard: () => null,
        isOwnedByOtherLayer: () => false,
        isUnderOtherCard: () => false,
      },
      focus: {
        focusNowMs: () => 0,
        getFocusTarget: () => null,
        focusPassIsNeeded: () => false,
        advanceSpriteFocus: () => ({
          factor: 1,
          active: false,
          transitioning: false,
        }),
        focusAlphaNeedsWrite: () => false,
        onFocusTargetAppear: () => () => {},
      },
      terrain: {
        resolveEllipsoidalGround: () => 0,
        geoidUndulationAt: () => 0,
      },
      mesh: {
        sampleMeshFloor: () => null,
        sampleMeshFloorCells: async () => new Map(),
        cachedMeshFloor: () => null,
        resetMeshFloorCache: () => {},
      },
      ground: {
        resolveGroundPriors: async () => null,
        resolveGroundFloorCells: async () => new Map(),
        cachedGroundFloor: () => null,
        floorAltitudeM: () => 0,
        warmGroundFloor: async () => {},
      },
      credits: {
        addDataCredit: () => {},
        removeDataCredit: () => {},
        syncLayerCredits: () => {},
      },
      locations: { CITY_POIS: {} },
      context: {
        selectEntityContext: () => {},
        clearSelectedEntityContextForLayer: () => {},
      },
      sprites: { spriteDrawOrder: () => 0 },
    },
  });

  t.mock.timers.enable({
    apis: ['setTimeout', 'setInterval', 'Date'],
    now: 1_000_000,
  });
  const observedStates = [];
  await layer.init(viewer);
  unsubscribe = layer.subscribe((ui) => observedStates.push(ui));

  // 1. Enable at 3,000 km continental altitude: zero bulk loading, zero frame prefetches.
  layer.enable(viewer);
  t.mock.timers.tick(600);
  assert.deepEqual(layer.getUIState().loading, {
    active: false,
    loaded: 0,
    total: 0,
  });
  assert.equal(layer.getStats().loading, false);
  assert.equal(layer.getStats().loadingTotal, 0);
  assert.equal(layer.getUIState().ambientCards.count, 0);
  assert.equal(layer.getUIState().ambientCards.frameFetches, 0);
  assert.equal(fetchedUrls.length, 0);
  assert.equal(
    createdImages.filter((img) => img.src).length,
    0,
    '3,000 km view launches zero thumbnail Image fetches',
  );

  // Also stays silent at 500 km regional altitude on pan/settle.
  eyeHeightM = 500_000;
  eyeLon = -117.16;
  eyeLat = 32.72;
  emitCamera('moveEnd');
  t.mock.timers.tick(600);
  assert.deepEqual(layer.getUIState().loading, {
    active: false,
    loaded: 0,
    total: 0,
  });
  assert.equal(layer.getUIState().ambientCards.frameFetches, 0);
  assert.equal(fetchedUrls.length, 0);

  // 2. Descend below the metro/street threshold (1.5 km) without toggling CCTV off/on:
  //    ambient card selection, card frame prefetching, and projection fetching resume cleanly.
  eyeHeightM = 1_500;
  emitCamera('moveEnd');
  assert.ok(
    layer.getUIState().ambientCards.count > 0,
    'street descent populates ambient cards without toggling the layer',
  );
  // Advance pacer ticks so burst ambient card fetches launch.
  t.mock.timers.tick(1_200);
  assert.ok(
    layer.getUIState().ambientCards.frameFetches > 0,
    'ambient card frame prefetching resumes smoothly below the ceiling',
  );
  // Run one projection rAF tick to confirm provisional projection resumes too.
  for (const [id, cb] of [...rafCallbacks]) {
    rafCallbacks.delete(id);
    cb();
  }
  assert.ok(
    fetchedUrls.length > 0,
    'projection frame prefetch resumes below the ceiling',
  );

  // 3. Re-enable at 1.5 km so the initial geometry drain (`LOADING FRAMES X/Y`) is mid-flight
  //    alongside in-flight ambient Image fetches, then climb back above 500 km.
  layer.disable(viewer);
  layer.enable(viewer);
  // Start the first geometry batch without letting the full queue drain.
  t.mock.timers.tick(10);
  const midLoad = layer.getUIState().loading;
  assert.equal(midLoad.active, true, 'street enable enters active loading');
  assert.ok(midLoad.total > 0, 'street enable reports non-zero loading total');
  // Launch an in-flight ambient thumbnail fetch that has not yet settled.
  t.mock.timers.tick(260);
  assert.ok(
    layer.getUIState().ambientCards.fetchesInFlight > 0,
    'at least one ambient frame fetch is in flight before climbing',
  );

  // Climb back above the regional/metro ceiling to 500 km.
  observedStates.length = 0;
  const fetchesBeforeClimb = layer.getUIState().ambientCards.frameFetches;
  const removedBeforeClimb = removedImageSrcs.length;
  eyeHeightM = 500_000;
  emitCamera('moveEnd');
  assert.deepEqual(
    layer.getUIState().loading,
    { active: false, loaded: 0, total: 0 },
    'climbing above the ceiling clears LOADING FRAMES counters immediately',
  );
  assert.ok(
    observedStates.some(
      (s) =>
        s.loading.active === false &&
        s.loading.loaded === 0 &&
        s.loading.total === 0,
    ),
    'subscribers receive the cleared loading state so the HUD chip hides cleanly',
  );
  assert.equal(
    layer.getUIState().ambientCards.fetchesInFlight,
    0,
    'in-flight background ambient fetches are cancelled on climb',
  );
  assert.ok(
    removedImageSrcs.length > removedBeforeClimb,
    'cancelled ambient Image elements detach their src',
  );
  // Further ticks above the ceiling launch zero additional background fetches.
  t.mock.timers.tick(2_000);
  assert.equal(
    layer.getUIState().ambientCards.frameFetches,
    fetchesBeforeClimb,
    'no new background card fetches launch above the ceiling',
  );

  // 4. Explicit user-selected camera still loads its frame even when zoomed out to 3,000 km.
  eyeHeightM = 3_000_000;
  const projectionFetchesBeforeSelect = fetchedUrls.length;
  layer.setCardPresentationOptions({ activeCameraCardEnabled: true });
  layer.selectCamera('na-cam-3');
  assert.ok(
    fetchedUrls.length > projectionFetchesBeforeSelect,
    'explicitly selected camera fetches its projection frame at 3,000 km',
  );
  const cardFetchesBeforeTick = layer.getUIState().ambientCards.frameFetches;
  t.mock.timers.tick(1_500);
  assert.ok(
    layer.getUIState().ambientCards.frameFetches > cardFetchesBeforeTick,
    'explicitly selected active camera card still fetches its frame at 3,000 km',
  );
  // And an actively hovered camera (userGesture: true) still fetches even above the ceiling.
  const hoverState = {
    _viewer: viewer,
    _enabled: true,
    _activeCameraId: null,
    _openingCameraProvisional: true,
    _activeCameraCardEnabled: false,
    _hoverCardId: 'na-cam-5',
    _cardIds: new Set(),
    _cardGraceState: new Map(),
    _cardFrameSlots: new Map(),
    _cardFetchTimer: 0,
    _cardFetchInFlightCount: 0,
    _cardFetchImages: new Set(),
    _cardFetchPendingIds: new Set(),
    _cardFetchCount: 0,
    _cardLastFetchAt: 0,
    _cardMinFetchSpacingMs: null,
    _cardFetchMode: 'steady',
    _cctvOverlayHost: { setEntries: () => {} },
    _recordById: new Map(),
    _records: [],
  };
  const hoverParts = {
    frames: { frameUrlFor: (cam) => `/api/cctv/frame?id=${cam.id}` },
  };
  hoverParts.model = createModel({
    state: hoverState,
    services: {
      focus: { focusPassIsNeeded: () => false, getFocusTarget: () => null },
    },
    parts: hoverParts,
    source: {},
  });
  const hoverCards = createCards({
    state: hoverState,
    services: {},
    parts: hoverParts,
    source: {},
  });
  const hoverRecord = { camera: cameras[5] };
  const hoverSlot = hoverCards.ensureCardFrameSlot('na-cam-5');
  // Background fetch at 3,000 km is blocked:
  hoverCards.fetchCardFrame(hoverRecord, hoverSlot, 60_000, {
    userGesture: false,
  });
  assert.equal(hoverState._cardFetchCount, 0);
  // Explicit hover gesture fetch at 3,000 km is allowed:
  hoverCards.fetchCardFrame(hoverRecord, hoverSlot, 60_000, {
    userGesture: true,
  });
  assert.equal(hoverState._cardFetchCount, 1);
  layer.destroy(viewer);
});

test('orbital CCTV enable does not start provisional MP4 video preload and picking current provisional camera wakes projection', async (t) => {
  const prevDocument = globalThis.document;
  const prevImage = globalThis.Image;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;

  const videoSrcAssignments = [];
  const createdVideos = [];
  class FakeImage {
    constructor() {
      this._src = '';
    }
    set src(v) {
      this._src = v;
    }
    get src() {
      return this._src;
    }
    removeAttribute(name) {
      if (name === 'src') this._src = '';
    }
  }
  globalThis.Image = FakeImage;
  let rafScheduled = 0;
  let rafCallback = null;
  let hasExternalFocus = true;
  globalThis.requestAnimationFrame = (cb) => {
    rafScheduled += 1;
    rafCallback = cb;
    return rafScheduled;
  };
  globalThis.cancelAnimationFrame = () => {
    rafCallback = null;
  };
  globalThis.document = {
    hidden: false,
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: (tag) => {
      if (tag === 'video') {
        const video = {
          _src: '',
          paused: true,
          ended: false,
          readyState: 0,
          set src(val) {
            this._src = val;
            if (val) videoSrcAssignments.push(val);
          },
          get src() {
            return this._src;
          },
          addEventListener: () => {},
          removeEventListener: () => {},
          removeAttribute(name) {
            if (name === 'src') this._src = '';
          },
          play: () => Promise.resolve(),
          pause: () => {},
          load: () => {},
        };
        createdVideos.push(video);
        return video;
      }
      return {
        width: 0,
        height: 0,
        getContext: () => ({
          fillStyle: '',
          strokeStyle: '',
          font: '',
          strokeRect: () => {},
          fillRect: () => {},
          clearRect: () => {},
          drawImage: () => {},
          fillText: () => {},
          beginPath: () => {},
          moveTo: () => {},
          lineTo: () => {},
          stroke: () => {},
          createLinearGradient: () => ({ addColorStop: () => {} }),
        }),
      };
    },
  };
  const fetchedUrls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    fetchedUrls.push(String(url));
    return new Response(new Uint8Array([1, 2, 3]), {
      headers: { 'content-type': 'image/jpeg' },
    });
  });
  t.mock.method(URL, 'createObjectURL', () => 'blob:test-frame');
  t.mock.method(URL, 'revokeObjectURL', () => {});
  t.after(() => {
    globalThis.document = prevDocument;
    globalThis.Image = prevImage;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancelRaf;
  });

  const { createCctvLayer } = await import('./index.js');
  const { fakeDrawPort } = await import('../../testSupport/fakeDrawPort.mjs');
  const { fromDegrees } = await import('../../geo/ellipsoid.js');

  const fake = fakeDrawPort();
  let eyeHeightM = 3_000_000;
  let eyeLon = -97.74;
  let eyeLat = 30.27;
  const listeners = new Map();
  const emitCamera = (event) => {
    for (const cb of listeners.get(event) || []) cb();
  };
  const pose = () => {
    const position = fromDegrees(eyeLon, eyeLat, eyeHeightM);
    const len = Math.hypot(position.x, position.y, position.z) || 1;
    const direction = {
      x: -position.x / len,
      y: -position.y / len,
      z: -position.z / len,
    };
    const lonRad = (eyeLon * Math.PI) / 180;
    const right = { x: -Math.sin(lonRad), y: Math.cos(lonRad), z: 0 };
    const up = {
      x: right.y * direction.z - right.z * direction.y,
      y: right.z * direction.x - right.x * direction.z,
      z: right.x * direction.y - right.y * direction.x,
    };
    return {
      lat: eyeLat,
      lon: eyeLon,
      position,
      direction,
      up,
      right,
      height: eyeHeightM,
      pitch: (-45 * Math.PI) / 180,
      fovy: Math.PI / 3,
      aspectRatio: 16 / 9,
    };
  };
  const viewer = {
    isDestroyed: () => false,
    canvas: { clientWidth: 1280, clientHeight: 720, width: 1280, height: 720 },
  };
  const unbind = bindRenderer(viewer, {
    capabilities: new Set(['iconTrueSize']),
    draw: fake,
    camera: {
      pose,
      visiblePoints: () => true,
      on(event, cb) {
        let set = listeners.get(event);
        if (!set) {
          set = new Set();
          listeners.set(event, set);
        }
        set.add(cb);
        return () => set.delete(cb);
      },
      flyToBounds: () => {},
    },
    query: {
      project: () => ({ x: 400, y: 300 }),
      pick: () => null,
    },
    globe: {
      isGlobeVisible: () => true,
      isSettled: () => true,
      surfaceVersion: () => 1,
      on: () => () => {},
    },
    frame: { requestRender: () => {}, on: () => () => {} },
    input: { on: () => () => {}, setCameraInputEnabled: () => {} },
  });
  t.after(unbind);

  const cameras = [
    {
      id: 'mp4-orbital-cam',
      name: 'Orbital MP4',
      city: 'Austin',
      lon: -97.74,
      lat: 30.27,
      feedType: 'video',
      feedKind: 'mp4',
      streamUrl: 'https://example.test/live.mp4',
      headingDeg: 0,
      pitchDeg: -10,
      fovDeg: 60,
      rangeM: 120,
      mountHeightM: 12,
      groundElevationM: 150,
      groundHeights: { mount: 150 },
    },
    {
      id: 'still-orbital-cam',
      name: 'Orbital Still',
      city: 'Denver',
      lon: -104.99,
      lat: 39.74,
      feedType: 'image',
      feedKind: 'still',
      imageUrl: 'https://example.test/still.jpg',
      headingDeg: 0,
      pitchDeg: -10,
      fovDeg: 60,
      rangeM: 120,
      mountHeightM: 12,
      groundElevationM: 1600,
      groundHeights: { mount: 1600 },
    },
  ];

  const layer = createCctvLayer({
    presentation: {
      markerMode: 'glow',
      atlas: { stems: true, streetBadges: true, accent: '#5cc8ff' },
    },
    source: {
      getCatalog: async () => ({ sources: cameras }),
      getHealth: async () => ({}),
      getFrameUrl: (c) => c.imageUrl || `/api/cctv/frame?id=${c.id}`,
      getMediaUrl: (c) =>
        c.id === 'mp4-orbital-cam' ? 'https://example.test/live.mp4' : '',
    },
    services: {
      overlays: {
        clearOverlaySource: () => {},
        hitTestWorldOverlay: () => null,
        setOverlayEntries: () => {},
        setOverlaySourceVisible: () => {},
      },
      render: {
        holdContinuousRender: () => {},
        releaseContinuousRender: () => {},
        governorRequestRender: () => {},
      },
      activation: {
        CCTV_ACTIVATION_RESULT: {
          ACTIVATED: 'activated',
          UNCHANGED: 'unchanged',
          NOT_FOUND: 'not-found',
        },
        activateCctvCameraFromWorldClick: () => {},
      },
      picking: {
        resolvePickId: () => null,
        findPickOwner: () => null,
        registerPickOwner: () => {},
        unregisterPickOwner: () => {},
        registerClickClaim: () => {},
        unregisterClickClaim: () => {},
        clickCard: () => null,
        isOwnedByOtherLayer: () => false,
        isUnderOtherCard: () => false,
      },
      focus: {
        focusNowMs: () => 0,
        getFocusTarget: () => (hasExternalFocus ? { id: 'other-entity' } : null),
        focusPassIsNeeded: () => hasExternalFocus,
        advanceSpriteFocus: () => ({
          factor: 1,
          active: false,
          transitioning: false,
        }),
        focusAlphaNeedsWrite: () => false,
        onFocusTargetAppear: () => () => {},
      },
      terrain: {
        resolveEllipsoidalGround: () => 0,
        geoidUndulationAt: () => 0,
      },
      mesh: {
        sampleMeshFloor: () => null,
        sampleMeshFloorCells: async () => new Map(),
        cachedMeshFloor: () => null,
        resetMeshFloorCache: () => {},
      },
      ground: {
        resolveGroundPriors: async () => null,
        resolveGroundFloorCells: async () => new Map(),
        cachedGroundFloor: () => null,
        floorAltitudeM: () => 0,
        warmGroundFloor: async () => {},
      },
      credits: {
        addDataCredit: () => {},
        removeDataCredit: () => {},
        syncLayerCredits: () => {},
      },
      locations: { CITY_POIS: {} },
      context: {
        selectEntityContext: () => {},
        clearSelectedEntityContextForLayer: () => {},
      },
      sprites: { spriteDrawOrder: () => 0 },
    },
  });

  await layer.init(viewer);
  layer.enable(viewer);
  // 1. Provisional MP4 camera at 3,000 km must NOT start preloading video,
  //    even when another focused entity keeps the animation loop ticking.
  if (typeof rafCallback === 'function') rafCallback();
  assert.equal(
    videoSrcAssignments.length,
    0,
    'orbital enable and focus-driven rAF tick must not start unrequested MP4 video preload',
  );
  assert.equal(fetchedUrls.length, 0);

  // 2. Pan over still camera, then back over MP4 camera at 3,000 km:
  //    provisional reopening must NOT preload either still frames or MP4 video.
  eyeLon = -104.99;
  eyeLat = 39.74;
  emitCamera('moveEnd');
  assert.equal(layer.getUIState().activeCameraId, 'still-orbital-cam');
  assert.equal(fetchedUrls.length, 0);

  eyeLon = -97.74;
  eyeLat = 30.27;
  emitCamera('moveEnd');
  assert.equal(layer.getUIState().activeCameraId, 'mp4-orbital-cam');
  if (typeof rafCallback === 'function') rafCallback();
  assert.equal(
    videoSrcAssignments.length,
    0,
    'provisional moveEnd reopen onto MP4 camera at 3,000 km must not start video preload',
  );

  // 3. Drop external focus so the loop stops cleanly, then pan to provisional still camera and explicitly pick it: projection wakes.
  hasExternalFocus = false;
  if (typeof rafCallback === 'function') rafCallback();
  eyeLon = -104.99;
  eyeLat = 39.74;
  emitCamera('moveEnd');
  assert.equal(layer.getUIState().activeCameraId, 'still-orbital-cam');
  rafScheduled = 0;

  const picked = layer.pickById('still-orbital-cam', { center: false });
  assert.equal(picked, true);
  assert.ok(
    rafScheduled > 0,
    'picking current provisional camera wakes projection rAF loop',
  );
  assert.ok(
    fetchedUrls.length > 0,
    'picking current provisional camera requests its first projection frame',
  );

  // 4. Explicitly picking the MP4 camera at 3,000 km starts its video stream.
  assert.equal(layer.pickById('mp4-orbital-cam', { center: false }), true);
  assert.ok(
    videoSrcAssignments.length > 0,
    'explicitly picking MP4 camera at 3,000 km starts video stream',
  );
  layer.destroy(viewer);
});

test('provisional MP4 runtime created at street zoom never starts video after climbing to 3,000 km and changing media URL', async (t) => {
  const prevDocument = globalThis.document;
  const prevImage = globalThis.Image;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;
  const videoSrcAssignments = [];

  class FakeImage {
    set src(_) {}
  }
  globalThis.Image = FakeImage;
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  globalThis.document = {
    hidden: false,
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: (tag) => {
      if (tag === 'video') {
        const video = {
          muted: true,
          loop: true,
          playsInline: true,
          preload: 'auto',
          crossOrigin: 'anonymous',
          readyState: 0,
          paused: true,
          ended: false,
          _src: '',
          set src(v) {
            this._src = v;
            if (v) videoSrcAssignments.push(v);
          },
          get src() {
            return this._src;
          },
          addEventListener: () => {},
          removeEventListener: () => {},
          load: () => {},
          play: () => Promise.resolve(),
          pause: () => {},
          removeAttribute: () => {},
        };
        return video;
      }
      return {
        width: 320,
        height: 180,
        getContext: () => ({
          fillStyle: '',
          strokeStyle: '',
          lineWidth: 1,
          font: '',
          textAlign: '',
          textBaseline: '',
          createLinearGradient: () => ({ addColorStop: () => {} }),
          fillRect: () => {},
          strokeRect: () => {},
          fillText: () => {},
          drawImage: () => {},
          clearRect: () => {},
          beginPath: () => {},
          moveTo: () => {},
          lineTo: () => {},
          stroke: () => {},
        }),
      };
    },
  };
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    status: 200,
    blob: async () => new Blob([]),
    json: async () => ({}),
  }));
  t.after(() => {
    globalThis.document = prevDocument;
    globalThis.Image = prevImage;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancelRaf;
  });

  const { createCctvLayer } = await import('./index.js');
  const { fakeDrawPort } = await import('../../testSupport/fakeDrawPort.mjs');
  const { fromDegrees } = await import('../../geo/ellipsoid.js');

  let eyeHeightM = 1_000;
  let mediaAvailable = false;
  const listeners = new Map();
  const emitCamera = (event) => {
    for (const cb of listeners.get(event) || []) cb();
  };
  const viewer = {
    isDestroyed: () => false,
    canvas: { clientWidth: 1280, clientHeight: 720, width: 1280, height: 720 },
  };
  const unbind = bindRenderer(viewer, {
    capabilities: new Set(['iconTrueSize']),
    draw: fakeDrawPort(),
    camera: {
      pose: () => {
        const position = fromDegrees(-97.74, 30.27, eyeHeightM);
        return {
          lat: 30.27,
          lon: -97.74,
          position,
          direction: { x: 0, y: 0, z: -1 },
          up: { x: 0, y: 1, z: 0 },
          right: { x: 1, y: 0, z: 0 },
          height: eyeHeightM,
          pitch: (-45 * Math.PI) / 180,
          fovy: Math.PI / 3,
          aspectRatio: 16 / 9,
        };
      },
      visiblePoints: () => true,
      on(event, cb) {
        let set = listeners.get(event);
        if (!set) {
          set = new Set();
          listeners.set(event, set);
        }
        set.add(cb);
        return () => set.delete(cb);
      },
      flyToBounds: () => {},
    },
    query: { project: () => ({ x: 400, y: 300 }), pick: () => null },
    globe: {
      isGlobeVisible: () => true,
      isSettled: () => true,
      surfaceVersion: () => 1,
      on: () => () => {},
    },
    frame: { requestRender: () => {}, on: () => () => {} },
    input: { on: () => () => {}, setCameraInputEnabled: () => {} },
  });
  t.after(unbind);

  const layer = createCctvLayer({
    presentation: {
      markerMode: 'glow',
      atlas: { stems: true, streetBadges: true, accent: '#5cc8ff' },
    },
    source: {
      getCatalog: async () => ({
        sources: [
          {
            id: 'climb-mp4-cam',
            name: 'Climb MP4',
            city: 'Austin',
            lon: -97.74,
            lat: 30.27,
            feedType: 'video',
            feedKind: 'mp4',
            headingDeg: 0,
            pitchDeg: -10,
            fovDeg: 60,
            rangeM: 120,
            mountHeightM: 12,
            groundElevationM: 150,
            groundHeights: { mount: 150 },
          },
        ],
      }),
      getHealth: async () => ({}),
      getFrameUrl: (c) => `/api/cctv/frame?id=${c.id}`,
      getMediaUrl: () => (mediaAvailable ? 'https://example.test/late.mp4' : ''),
    },
    services: {
      overlays: {
        clearOverlaySource: () => {},
        hitTestWorldOverlay: () => null,
        setOverlayEntries: () => {},
        setOverlaySourceVisible: () => {},
      },
      render: {
        holdContinuousRender: () => {},
        releaseContinuousRender: () => {},
        governorRequestRender: () => {},
      },
      activation: {
        CCTV_ACTIVATION_RESULT: {
          ACTIVATED: 'activated',
          UNCHANGED: 'unchanged',
          NOT_FOUND: 'not-found',
        },
        activateCctvCameraFromWorldClick: () => {},
      },
      picking: {
        resolvePickId: () => null,
        findPickOwner: () => null,
        registerPickOwner: () => {},
        unregisterPickOwner: () => {},
        registerClickClaim: () => {},
        unregisterClickClaim: () => {},
        clickCard: () => null,
        isOwnedByOtherLayer: () => false,
        isUnderOtherCard: () => false,
      },
      focus: {
        focusNowMs: () => 0,
        getFocusTarget: () => null,
        focusPassIsNeeded: () => false,
        advanceSpriteFocus: () => ({
          factor: 1,
          active: false,
          transitioning: false,
        }),
        focusAlphaNeedsWrite: () => false,
        onFocusTargetAppear: () => () => {},
      },
      terrain: {
        resolveEllipsoidalGround: () => 0,
        geoidUndulationAt: () => 0,
      },
      mesh: {
        sampleMeshFloor: () => null,
        sampleMeshFloorCells: async () => new Map(),
        cachedMeshFloor: () => null,
        resetMeshFloorCache: () => {},
      },
      ground: {
        resolveGroundPriors: async () => null,
        resolveGroundFloorCells: async () => new Map(),
        cachedGroundFloor: () => null,
        floorAltitudeM: () => 0,
        warmGroundFloor: async () => {},
      },
      credits: {
        addDataCredit: () => {},
        removeDataCredit: () => {},
        syncLayerCredits: () => {},
      },
      locations: { CITY_POIS: {} },
      context: {
        selectEntityContext: () => {},
        clearSelectedEntityContextForLayer: () => {},
      },
      sprites: { spriteDrawOrder: () => 0 },
    },
  });

  await layer.init(viewer);
  layer.enable(viewer);
  assert.equal(videoSrcAssignments.length, 0);

  // Climb to 3,000 km without picking, then make media URL available and republish.
  eyeHeightM = 3_000_000;
  emitCamera('moveEnd');
  mediaAvailable = true;
  layer.setParams?.({});
  assert.equal(
    videoSrcAssignments.length,
    0,
    'syncMediaSources must not start MP4 playback for a provisional camera at 3,000 km',
  );

  // Also verify stable-URL path: attach below ceiling, climb to 3,000 km (detaches & clears mediaKey),
  // then explicitly pick the same camera so video reattaches cleanly.
  eyeHeightM = 1_000;
  emitCamera('moveEnd');
  layer.setParams?.({});
  assert.ok(
    layer.getActiveVideoElement(),
    'below 35 km with media URL available, video attaches',
  );
  eyeHeightM = 3_000_000;
  await layer.update?.();
  assert.equal(
    layer.getActiveVideoElement(),
    null,
    'climbing to 3,000 km detaches provisional video while retaining runtime',
  );
  assert.equal(layer.pickById('climb-mp4-cam', { center: false }), true);
  assert.ok(
    layer.getActiveVideoElement(),
    'explicitly picking the same camera at 3,000 km reattaches video despite unchanged URL',
  );
  layer.destroy(viewer);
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
        hideViewIcons: noop,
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

test('setAutoManaged(false, { promote: true }) above the prefetch ceiling seeds provisional camera without starting orbital projection', () => {
  const noop = () => {};
  const record = { camera: { id: 'cam-1' }, activationDone: false };
  const projectionCalls = [];
  const frameCalls = [];
  const state = {
    _enabled: true,
    _records: [record],
    _recordById: new Map([['cam-1', record]]),
    _activeCameraId: null,
    _autoManaged: true,
    _openingCameraProvisional: false,
    _openingWithheld: true,
    _autoHopSuspended: true,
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
      model: {
        isExplicitActiveCamera: () => false,
        isPrefetchAltitudeAllowed: () => false,
      },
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
        hideViewIcons: noop,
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

  lifecycle.setAutoManaged(false, { promote: true });
  assert.equal(state._activeCameraId, 'cam-1');
  assert.equal(state._openingCameraProvisional, true);
  assert.deepEqual(projectionCalls, []);
  assert.deepEqual(frameCalls, []);
});

test('cold ground-prior init timeout trims wait to 2 s and applies late ground priors when they arrive', async (t) => {
  assert.equal(GROUND_PRIOR_INIT_WAIT_MS, 2000);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const noop = () => {};
  const { viewer } = viewerWithCamera();
  viewer.scene = { canvas: {}, pick: () => null };
  const fake = fakeInput(viewer);
  t.after(() => fake.destroy());
  let resolvePriors;
  const priorsPromise = new Promise((resolve) => {
    resolvePriors = resolve;
  });
  const lateApplied = [];
  const state = {
    _enabled: false,
    _records: [],
    _recordById: new Map(),
    _listeners: new Set(),
  };
  const lifecycle = createLifecycle({
    state,
    services: {
      sprites: {},
      activation: { activateCctvCameraFromWorldClick: noop },
      picking: {
        resolvePickId: () => null,
        registerPickOwner: noop,
        unregisterPickOwner: noop,
        clickCard: () => null,
        registerClickClaim: noop,
        unregisterClickClaim: noop,
      },
      focus: { onFocusTargetAppear: () => noop },
      render: { releaseContinuousRender: noop },
    },
    parts: {
      catalog: {
        loadCameraSources: async () => [],
        buildCatalogFromSources: () => [
          {
            id: 'cam-cold-1',
            lat: 30.27,
            lon: -97.74,
            groundElevationM: 150,
            mountHeightM: 8,
            rangeM: 120,
          },
        ],
        seedCatalog: () => [],
      },
      calibration: {
        loadCalibrationStore: () => new Map(),
        normalizeCalibration: (v) => v,
      },
      model: {
        ensureCameraPose: noop,
      },
      ground: {
        resolveGroundPriors: () => priorsPromise,
        shippedGroundPrior: () => null,
        applyLateGroundPriors: (records, late) => {
          lateApplied.push({ ids: records.map((r) => r.camera.id), late });
        },
        currentSurfaceRegime: () => 'terrain-globe',
      },
      rendering: {
        createCameraIcons: noop,
        addCameraIcon: noop,
        refreshHorizonCulling: () => false,
        refreshCoverageStyles: noop,
      },
      geometryQueue: {
        stopGeometryLoadQueue: noop,
        enqueueViewGeometry: noop,
      },
      cards: {
        teardownAmbientCards: noop,
        refreshAmbientCards: noop,
        handleVisibilityChange: noop,
      },
      projection: {
        clearProjectionOverlay: noop,
      },
      selection: {
        bindCctvWorldClickGesture: () => noop,
      },
      hover: {
        handleHoverMove: noop,
      },
      health: {
        syncHealthState: async () => {},
      },
      presentation: {
        notifyListeners: noop,
      },
      navigation: {
        reopenNearestCamera: noop,
      },
    },
  });

  let initSettled = false;
  const initPromise = lifecycle.methods.init(viewer).then(() => {
    initSettled = true;
  });

  // Flush microtasks through loadCameraSources() so init reaches Promise.race.
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(initSettled, false);

  // Just before 2 s, init is still waiting on the cold ground-prior batch.
  t.mock.timers.tick(GROUND_PRIOR_INIT_WAIT_MS - 1);
  await Promise.resolve();
  assert.equal(initSettled, false);

  // At 2 s (well short of the 8 s probe timeout), init completes on catalog
  // fallback heights without stalling.
  t.mock.timers.tick(1);
  await initPromise;
  assert.equal(initSettled, true);
  assert.equal(state._catalogLoaded, true);
  assert.equal(state._records.length, 1);
  assert.equal(state._records[0].groundPrior, null);
  assert.equal(state._records[0].camera.absoluteHeightM, 158);
  assert.equal(lateApplied.length, 0);

  // When the cold ground-prior upstream resolves later, applyLateGroundPriors
  // upgrades the initialized records post-hoc.
  const latePriors = [{ ellipsoid: 162.5, source: 'dem' }];
  resolvePriors(latePriors);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(lateApplied, [
    { ids: ['cam-cold-1'], late: latePriors },
  ]);

  lifecycle.detachViewListeners();
});

test('auto-managed Cameras over an MP4 camera at 22,000 m starts zero videos on Cameras row OFF and Smart Layers OFF, while pin and explicit pick still open it', async (t) => {
  const prevDocument = globalThis.document;
  const prevImage = globalThis.Image;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;

  const videoSrcAssignments = [];
  let rafCallback = null;
  globalThis.Image = class FakeImage {
    set src(_) {}
  };
  globalThis.requestAnimationFrame = (cb) => {
    rafCallback = cb;
    return 1;
  };
  globalThis.cancelAnimationFrame = () => {
    rafCallback = null;
  };
  globalThis.document = {
    hidden: false,
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: (tag) => {
      if (tag === 'video') {
        return {
          _src: '',
          paused: true,
          ended: false,
          readyState: 0,
          set src(val) {
            this._src = val;
            if (val) videoSrcAssignments.push(val);
          },
          get src() {
            return this._src;
          },
          addEventListener: () => {},
          removeEventListener: () => {},
          removeAttribute(name) {
            if (name === 'src') this._src = '';
          },
          play: () => Promise.resolve(),
          pause: () => {},
          load: () => {},
        };
      }
      return {
        width: 0,
        height: 0,
        getContext: () => ({
          fillStyle: '',
          strokeStyle: '',
          font: '',
          strokeRect: () => {},
          fillRect: () => {},
          clearRect: () => {},
          drawImage: () => {},
          fillText: () => {},
          beginPath: () => {},
          moveTo: () => {},
          lineTo: () => {},
          stroke: () => {},
          createLinearGradient: () => ({ addColorStop: () => {} }),
        }),
      };
    },
  };
  t.after(() => {
    globalThis.document = prevDocument;
    globalThis.Image = prevImage;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancelRaf;
  });

  const { createCctvLayer } = await import('./index.js');
  const { LayerLifecycle } = await import('../../data/lifecycle.js');
  const { createSmartLayersController } = await import(
    '../../smartLayers/controller.js'
  );
  const { SETTLE_MS } = await import('../../smartLayers/policy.js');
  const { fakeDrawPort } = await import('../../testSupport/fakeDrawPort.mjs');
  const { fromDegrees } = await import('../../geo/ellipsoid.js');

  const createScenario = async () => {
    videoSrcAssignments.length = 0;
    rafCallback = null;

    let now = 1_000;
    let nextTimerId = 1;
    const tasks = new Map();
    const timers = {
      now: () => now,
      setTimeout(fn, ms) {
        const id = nextTimerId++;
        tasks.set(id, { at: now + Math.max(0, ms || 0), fn });
        return id;
      },
      clearTimeout(id) {
        tasks.delete(id);
      },
    };
    const advance = async (ms) => {
      const target = now + ms;
      while (true) {
        let earliest = null;
        for (const [id, task] of tasks) {
          if (task.at <= target && (!earliest || task.at < earliest.at)) {
            earliest = { id, ...task };
          }
        }
        if (!earliest) break;
        tasks.delete(earliest.id);
        now = earliest.at;
        earliest.fn();
        for (let i = 0; i < 8; i++) await Promise.resolve();
      }
      now = target;
      for (let i = 0; i < 8; i++) await Promise.resolve();
    };

    const eyeLat = 30.27;
    const eyeLon = -97.74;
    const eyeHeightM = 22_000;
    const listeners = new Map();
    const emitCamera = (event) => {
      for (const cb of listeners.get(event) || []) cb();
    };
    const pose = () => {
      const position = fromDegrees(eyeLon, eyeLat, eyeHeightM);
      const len = Math.hypot(position.x, position.y, position.z) || 1;
      const direction = {
        x: -position.x / len,
        y: -position.y / len,
        z: -position.z / len,
      };
      const lonRad = (eyeLon * Math.PI) / 180;
      const right = { x: -Math.sin(lonRad), y: Math.cos(lonRad), z: 0 };
      const up = {
        x: right.y * direction.z - right.z * direction.y,
        y: right.z * direction.x - right.x * direction.z,
        z: right.x * direction.y - right.y * direction.x,
      };
      return {
        lat: eyeLat,
        lon: eyeLon,
        position,
        direction,
        up,
        right,
        height: eyeHeightM,
        pitch: (-45 * Math.PI) / 180,
        fovy: Math.PI / 3,
        aspectRatio: 16 / 9,
      };
    };

    const cameraPort = {
      pose,
      visiblePoints: () => true,
      on(event, cb) {
        let set = listeners.get(event);
        if (!set) {
          set = new Set();
          listeners.set(event, set);
        }
        set.add(cb);
        return () => set.delete(cb);
      },
      flyToBounds: () => {},
    };
    const viewer = {
      isDestroyed: () => false,
      canvas: { clientWidth: 1280, clientHeight: 720, width: 1280, height: 720 },
    };
    const unbind = bindRenderer(viewer, {
      capabilities: new Set(['iconTrueSize']),
      draw: fakeDrawPort(),
      camera: cameraPort,
      query: { project: () => ({ x: 400, y: 300 }), pick: () => null },
      globe: {
        isGlobeVisible: () => true,
        isSettled: () => true,
        surfaceVersion: () => 1,
        on: () => () => {},
      },
      frame: { requestRender: () => {}, on: () => () => {} },
      input: { on: () => () => {}, setCameraInputEnabled: () => {} },
    });

    const cameras = [
      {
        id: 'mp4-city-cam',
        name: 'Austin MP4',
        city: 'Austin',
        lon: -97.74,
        lat: 30.27,
        feedType: 'video',
        feedKind: 'mp4',
        streamUrl: 'https://example.test/city-live.mp4',
        headingDeg: 0,
        pitchDeg: -10,
        fovDeg: 60,
        rangeM: 120,
        mountHeightM: 12,
        groundElevationM: 150,
        groundHeights: { mount: 150 },
      },
    ];
    const cctvLayer = createCctvLayer({
      presentation: {
        markerMode: 'glow',
        atlas: { stems: true, streetBadges: true, accent: '#5cc8ff' },
      },
      source: {
        getCatalog: async () => ({ sources: cameras }),
        getHealth: async () => ({}),
        getFrameUrl: (c) => `/api/cctv/frame?id=${c.id}`,
        getMediaUrl: (c) =>
          c.id === 'mp4-city-cam' ? 'https://example.test/city-live.mp4' : '',
      },
      services: {
        overlays: {
          clearOverlaySource: () => {},
          hitTestWorldOverlay: () => null,
          setOverlayEntries: () => {},
          setOverlaySourceVisible: () => {},
        },
        render: {
          holdContinuousRender: () => {},
          releaseContinuousRender: () => {},
          governorRequestRender: () => {},
        },
        activation: {
          CCTV_ACTIVATION_RESULT: {
            ACTIVATED: 'activated',
            UNCHANGED: 'unchanged',
            NOT_FOUND: 'not-found',
          },
          activateCctvCameraFromWorldClick: () => {},
        },
        picking: {
          resolvePickId: () => null,
          findPickOwner: () => null,
          registerPickOwner: () => {},
          unregisterPickOwner: () => {},
          registerClickClaim: () => {},
          unregisterClickClaim: () => {},
          clickCard: () => null,
          isOwnedByOtherLayer: () => false,
          isUnderOtherCard: () => false,
        },
        focus: {
          focusNowMs: () => 0,
          getFocusTarget: () => null,
          focusPassIsNeeded: () => false,
          advanceSpriteFocus: () => ({
            factor: 1,
            active: false,
            transitioning: false,
          }),
          focusAlphaNeedsWrite: () => false,
          onFocusTargetAppear: () => () => {},
        },
        terrain: {
          resolveEllipsoidalGround: () => 0,
          geoidUndulationAt: () => 0,
        },
        mesh: {
          sampleMeshFloor: () => null,
          sampleMeshFloorCells: async () => new Map(),
          cachedMeshFloor: () => null,
          resetMeshFloorCache: () => {},
        },
        ground: {
          resolveGroundPriors: async () => null,
          resolveGroundFloorCells: async () => new Map(),
          cachedGroundFloor: () => null,
          floorAltitudeM: () => 0,
          warmGroundFloor: async () => {},
        },
        credits: {
          addDataCredit: () => {},
          removeDataCredit: () => {},
          syncLayerCredits: () => {},
        },
        locations: { CITY_POIS: {} },
        context: {
          selectEntityContext: () => {},
          clearSelectedEntityContextForLayer: () => {},
        },
        sprites: { spriteDrawOrder: () => 0 },
      },
    });

    const manager = new LayerLifecycle(viewer);
    manager.register(cctvLayer);
    const store = new Map();
    const storage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    const ctrl = createSmartLayersController({
      manager,
      camera: cameraPort,
      timers,
      storage,
      startLayerIds: [],
    });

    const cleanup = async () => {
      ctrl.destroy();
      await manager.destroyLayer('cctv');
      unbind();
    };

    try {
      // Settle at City (22,000 m): Smart Layers enables Cameras auto-managed.
      await advance(SETTLE_MS + 100);
      await new Promise((r) => setTimeout(r, 0));
      await advance(100);
      if (typeof rafCallback === 'function') rafCallback();
      assert.equal(manager.isEnabled('cctv'), true);
      assert.equal(ctrl.isAuto('cctv'), true);
      assert.equal(cctvLayer.getUIState().showProjection, true);
      assert.equal(cctvLayer.getUIState().activeCameraId, null);
      assert.deepEqual(videoSrcAssignments, []);
    } catch (err) {
      await cleanup();
      throw err;
    }

    return {
      manager,
      ctrl,
      cctvLayer,
      emitCamera,
      cleanup,
    };
  };

  // 1. Cameras row toggle OFF from auto-managed state starts zero videos.
  {
    const s = await createScenario();
    try {
      await s.manager.setEnabled('cctv', false, { origin: 'user' });
      if (typeof rafCallback === 'function') rafCallback();
      assert.equal(s.manager.isEnabled('cctv'), false);
      assert.equal(s.cctvLayer.getUIState().activeCameraId, null);
      assert.deepEqual(
        videoSrcAssignments,
        [],
        'turning Cameras row OFF must assign zero video sources',
      );
    } finally {
      await s.cleanup();
    }
  }

  // 2. Switching Smart Layers OFF from auto-managed state starts zero videos
  //    and leaves activeCameraId === null.
  {
    const s = await createScenario();
    try {
      s.ctrl.setEnabled(false);
      if (typeof rafCallback === 'function') rafCallback();
      assert.equal(s.manager.isEnabled('cctv'), true);
      assert.equal(s.ctrl.isAuto('cctv'), false);
      assert.equal(s.cctvLayer.getUIState().activeCameraId, null);
      assert.deepEqual(
        videoSrcAssignments,
        [],
        'switching Smart Layers OFF must assign zero video sources',
      );
      // Settled move afterward must not spontaneously open a camera either.
      s.emitCamera('moveEnd');
      if (typeof rafCallback === 'function') rafCallback();
      assert.equal(s.cctvLayer.getUIState().activeCameraId, null);
      assert.deepEqual(videoSrcAssignments, []);
    } finally {
      await s.cleanup();
    }
  }

  // 3. Explicitly pinning Cameras below 35 km restores the withheld opening
  //    camera and starts projection normally.
  {
    const s = await createScenario();
    try {
      await s.ctrl.pin('cctv');
      if (typeof rafCallback === 'function') rafCallback();
      assert.equal(s.ctrl.isAuto('cctv'), false);
      assert.equal(s.cctvLayer.getUIState().activeCameraId, 'mp4-city-cam');
      assert.deepEqual(videoSrcAssignments, [
        'https://example.test/city-live.mp4',
      ]);
    } finally {
      await s.cleanup();
    }
  }

  // 4. Explicitly picking a camera while auto-managed opens and projects it.
  {
    const s = await createScenario();
    try {
      const picked = s.cctvLayer.pickById('mp4-city-cam', { center: false });
      assert.equal(picked, true);
      if (typeof rafCallback === 'function') rafCallback();
      assert.equal(s.cctvLayer.getUIState().activeCameraId, 'mp4-city-cam');
      assert.deepEqual(videoSrcAssignments, [
        'https://example.test/city-live.mp4',
      ]);
    } finally {
      await s.cleanup();
    }
  }
});

test('35 km bulk prefetch ceiling stays separate from 45–50.4 km hover reveal while preserving intentional hover and active/selected bypass on manual enable', async (t) => {
  const prevDocument = globalThis.document;
  const prevImage = globalThis.Image;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;

  const createdImages = [];
  class FakeImage {
    constructor() {
      this._src = '';
      this.onload = null;
      this.onerror = null;
      createdImages.push(this);
    }
    set src(value) {
      this._src = value;
      if (value && value.startsWith('blob:')) {
        queueMicrotask(() => this.onload?.());
      }
    }
    get src() {
      return this._src;
    }
    removeAttribute(name) {
      if (name === 'src') this._src = '';
    }
  }
  globalThis.Image = FakeImage;
  const rafCallbacks = new Map();
  let nextRafId = 1;
  globalThis.requestAnimationFrame = (cb) => {
    const id = nextRafId++;
    rafCallbacks.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    rafCallbacks.delete(id);
  };
  globalThis.document = {
    hidden: false,
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        fillStyle: '',
        strokeStyle: '',
        font: '',
        strokeRect: () => {},
        fillRect: () => {},
        clearRect: () => {},
        drawImage: () => {},
        fillText: () => {},
        beginPath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        stroke: () => {},
        createLinearGradient: () => ({ addColorStop: () => {} }),
      }),
    }),
  };
  const fetchedUrls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    fetchedUrls.push(String(url));
    return new Response(new Uint8Array([1, 2, 3]), {
      headers: { 'content-type': 'image/jpeg' },
    });
  });
  t.mock.method(URL, 'createObjectURL', () => 'blob:city-hover-frame');
  t.mock.method(URL, 'revokeObjectURL', () => {});

  const { createCctvLayer } = await import('./index.js');
  const { createCards } = await import('./cards.js');
  const { createHover } = await import('./hover.js');
  const { createModel } = await import('./model.js');
  const { fakeDrawPort } = await import('../../testSupport/fakeDrawPort.mjs');
  const { fromDegrees } = await import('../../geo/ellipsoid.js');

  let layer;
  let eyeHeightM = 45_000;
  let eyeLat = 32.72;
  let eyeLon = -117.16;
  const listeners = new Map();
  const emitCamera = (event) => {
    for (const cb of listeners.get(event) || []) cb();
  };
  const pose = () => {
    const position = fromDegrees(eyeLon, eyeLat, eyeHeightM);
    const len = Math.hypot(position.x, position.y, position.z) || 1;
    const direction = {
      x: -position.x / len,
      y: -position.y / len,
      z: -position.z / len,
    };
    const lonRad = (eyeLon * Math.PI) / 180;
    const right = { x: -Math.sin(lonRad), y: Math.cos(lonRad), z: 0 };
    const up = {
      x: right.y * direction.z - right.z * direction.y,
      y: right.z * direction.x - right.x * direction.z,
      z: right.x * direction.y - right.y * direction.x,
    };
    return {
      lat: eyeLat,
      lon: eyeLon,
      position,
      direction,
      up,
      right,
      height: eyeHeightM,
      pitch: (-45 * Math.PI) / 180,
      fovy: Math.PI / 3,
      aspectRatio: 16 / 9,
    };
  };
  const viewer = {
    isDestroyed: () => false,
    canvas: { clientWidth: 1280, clientHeight: 720, width: 1280, height: 720 },
  };
  const cameras = Array.from({ length: 12 }, (_, i) => ({
    id: `city-cam-${i}`,
    name: `City Camera ${i}`,
    city: 'Test City',
    lat: 32.72 + Math.floor(i / 4) * 0.08,
    lon: -117.16 - (i % 4) * 0.08,
    feedType: 'image',
    feedKind: 'still',
    groundHeights: { mount: 0 },
  }));
  const publishedEntries = [];
  const fake = fakeDrawPort();
  const unbind = bindRenderer(viewer, {
    capabilities: new Set(['iconTrueSize']),
    draw: fake,
    camera: {
      pose,
      visiblePoints: () => true,
      on(event, cb) {
        let set = listeners.get(event);
        if (!set) {
          set = new Set();
          listeners.set(event, set);
        }
        set.add(cb);
        return () => set.delete(cb);
      },
      flyToBounds: () => {},
    },
    query: {
      project: () => ({ x: 640, y: 360 }),
      pick: () => null,
    },
    globe: {
      isGlobeVisible: () => true,
      isSettled: () => true,
      surfaceVersion: () => 1,
      on: () => () => {},
    },
    frame: { requestRender: () => {}, on: () => () => {} },
    input: { on: () => () => {}, setCameraInputEnabled: () => {} },
  });

  t.after(() => {
    layer?.destroy(viewer);
    unbind();
    globalThis.document = prevDocument;
    globalThis.Image = prevImage;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancelRaf;
  });

  layer = createCctvLayer({
    presentation: {
      markerMode: 'glow',
      atlas: { stems: true, streetBadges: true, accent: '#5cc8ff' },
    },
    source: {
      getCatalog: async () => ({ sources: cameras }),
      getHealth: async () => ({}),
      getFrameUrl: (cam) => `/api/cctv/frame?id=${cam.id}`,
      getMediaUrl: () => '',
    },
    services: {
      overlays: {
        clearOverlaySource: () => {},
        hitTestWorldOverlay: () => null,
        setOverlayEntries: (_id, entries) => {
          publishedEntries.length = 0;
          publishedEntries.push(...entries);
        },
        setOverlaySourceVisible: () => {},
      },
      render: {
        holdContinuousRender: () => {},
        releaseContinuousRender: () => {},
        governorRequestRender: () => {},
      },
      activation: {
        CCTV_ACTIVATION_RESULT: {
          ACTIVATED: 'activated',
          UNCHANGED: 'unchanged',
          NOT_FOUND: 'not-found',
        },
        activateCctvCameraFromWorldClick: () => {},
      },
      picking: {
        resolvePickId: () => null,
        findPickOwner: () => null,
        registerPickOwner: () => {},
        unregisterPickOwner: () => {},
        registerClickClaim: () => {},
        unregisterClickClaim: () => {},
        clickCard: () => null,
        isOwnedByOtherLayer: () => false,
        isUnderOtherCard: () => false,
      },
      focus: {
        focusNowMs: () => 0,
        getFocusTarget: () => null,
        focusPassIsNeeded: () => false,
        advanceSpriteFocus: () => ({
          factor: 1,
          active: false,
          transitioning: false,
        }),
        focusAlphaNeedsWrite: () => false,
        onFocusTargetAppear: () => () => {},
      },
      terrain: {
        resolveEllipsoidalGround: () => 0,
        geoidUndulationAt: () => 0,
      },
      mesh: {
        sampleMeshFloor: () => null,
        sampleMeshFloorCells: async () => new Map(),
        cachedMeshFloor: () => null,
        resetMeshFloorCache: () => {},
      },
      ground: {
        resolveGroundPriors: async () => null,
        resolveGroundFloorCells: async () => new Map(),
        cachedGroundFloor: () => null,
        floorAltitudeM: () => 0,
        warmGroundFloor: async () => {},
      },
      credits: {
        addDataCredit: () => {},
        removeDataCredit: () => {},
        syncLayerCredits: () => {},
      },
      locations: { CITY_POIS: {} },
      context: {
        selectEntityContext: () => {},
        clearSelectedEntityContextForLayer: () => {},
      },
      sprites: { spriteDrawOrder: () => 0 },
    },
  });

  t.mock.timers.enable({
    apis: ['setTimeout', 'setInterval', 'Date'],
    now: 2_000_000,
  });
  await layer.init(viewer);

  // 1. Manual enable at 45 km (non-auto-managed, matching manual enable on a
  //    constrained device): seeds a provisional camera but performs zero bulk
  //    geometry loading and zero provisional frame/card prefetch above 35 km.
  layer.setCardPresentationOptions({ activeCameraCardEnabled: true });
  layer.enable(viewer);
  t.mock.timers.tick(1_500);
  assert.deepEqual(layer.getUIState().loading, {
    active: false,
    loaded: 0,
    total: 0,
  });
  assert.equal(fetchedUrls.length, 0);
  assert.equal(layer.getUIState().ambientCards.frameFetches, 0);
  assert.equal(
    createdImages.filter((img) => img.src).length,
    0,
    'manual enable at 45 km launches zero bulk or provisional frame fetches',
  );

  // Also stays silent at 35,001 m (just above the 35 km bulk prefetch ceiling).
  eyeHeightM = 35_001;
  emitCamera('moveEnd');
  t.mock.timers.tick(1_500);
  assert.deepEqual(layer.getUIState().loading, {
    active: false,
    loaded: 0,
    total: 0,
  });
  assert.equal(fetchedUrls.length, 0);
  assert.equal(layer.getUIState().ambientCards.frameFetches, 0);

  // 2. Descending to 35 km starts bulk geometry loading; climbing back to 40 km
  //    (inside the hover-reveal band, above 35 km) cancels bulk loading immediately.
  eyeHeightM = 35_000;
  layer.disable(viewer);
  layer.enable(viewer);
  t.mock.timers.tick(10);
  assert.equal(layer.getUIState().loading.active, true);
  assert.ok(layer.getUIState().loading.total > 0);
  eyeHeightM = 40_000;
  emitCamera('moveEnd');
  assert.deepEqual(
    layer.getUIState().loading,
    { active: false, loaded: 0, total: 0 },
    'climbing into 35–50.4 km cancels bulk geometry loading and clears counters',
  );

  // 3. Promoting a previously activated provisional camera at 45 km (e.g.
  //    after climbing from <= 35 km on manual enable) wakes both its
  //    projection and its active card frame pacer immediately while bulk
  //    geometry loading stays off.
  eyeHeightM = 30_000;
  eyeLat = 32.88;
  eyeLon = -117.4;
  emitCamera('moveEnd');
  // Settled pan reopened the nearest camera provisionally (activationDone=true).
  const provisionalId = layer.getUIState().activeCameraId;
  assert.ok(provisionalId);
  // Let the 30 km provisional projection fetch decode and settle before climbing.
  for (let i = 0; i < 6; i++) await Promise.resolve();
  // Climb to 45 km: provisional active card pacer stops and no prefetch runs.
  eyeHeightM = 45_000;
  emitCamera('moveEnd');
  const fetchesBeforePromote = layer.getUIState().ambientCards.frameFetches;
  t.mock.timers.tick(2_000);
  assert.equal(
    layer.getUIState().ambientCards.frameFetches,
    fetchesBeforePromote,
    'provisional active card does not prefetch after climbing to 45 km',
  );
  // Explicit pick of that same provisional camera promotes it and resumes fetches.
  const projBeforePromote = fetchedUrls.length;
  // Advance past the 15s frame refresh/retry window so the promoted card is due.
  t.mock.timers.tick(65_000);
  assert.equal(
    layer.getUIState().ambientCards.frameFetches,
    fetchesBeforePromote,
    'provisional active card stays silent above 35 km even after cadence elapses',
  );
  assert.equal(layer.pickById(provisionalId, { center: false }), true);
  assert.ok(
    fetchedUrls.length > projBeforePromote,
    'promoting provisional camera at 45 km fetches projection frame',
  );
  t.mock.timers.tick(1_500);
  assert.ok(
    layer.getUIState().ambientCards.frameFetches > fetchesBeforePromote,
    'promoting provisional camera at 45 km resumes active card frame pacer',
  );

  // 3b. Explicit selection of another camera at 45 km (manual enable): loads
  //     its projection frame and active card while bulk geometry stays off.
  const otherId = provisionalId === 'city-cam-2' ? 'city-cam-3' : 'city-cam-2';
  const projBeforeSelect = fetchedUrls.length;
  const cardFetchesBeforeSelect = layer.getUIState().ambientCards.frameFetches;
  assert.equal(layer.selectCamera(otherId), true);
  assert.ok(
    fetchedUrls.length > projBeforeSelect,
    'explicitly selected camera fetches its projection frame at 45 km',
  );
  t.mock.timers.tick(1_500);
  assert.ok(
    layer.getUIState().ambientCards.frameFetches > cardFetchesBeforeSelect,
    'explicitly selected active camera card refreshes at 45 km',
  );
  assert.deepEqual(
    layer.getUIState().loading,
    { active: false, loaded: 0, total: 0 },
    'explicit selection at 45 km does not trigger bulk neighbor geometry loading',
  );

  // 4. Intentional hover reveal in 45–50.4 km (both glow mode and Open Core):
  //    hovering a still camera publishes the pinned thumbnail with 45–50.4 km
  //    fade and launches the single on-demand userGesture frame fetch; above
  //    50.4 km Open Core skips hover and glow mode shows a glass summary card
  //    without fetching a frame.
  for (const mode of ['glow', 'core']) {
    const hoverEntries = [];
    const hoveredRecord = {
      camera: cameras[4],
      position: fromDegrees(cameras[4].lon, cameras[4].lat, 24),
      viewGrouped: false,
    };
    const hoverState = {
      _viewer: viewer,
      _enabled: true,
      _cameraMoving: false,
      _calibrationMode: false,
      _activeCameraId: cameras[0].id,
      _openingCameraProvisional: true,
      _activeCameraCardEnabled: false,
      _hoverCardId: null,
      _hoverReleaseTimer: 0,
      _hoverLastPickAt: 0,
      _cardIds: new Set(),
      _cardGraceState: new Map(),
      _cardFrameSlots: new Map(),
      _cardFetchTimer: 0,
      _cardFetchInFlightCount: 0,
      _cardFetchImages: new Set(),
      _cardFetchPendingIds: new Set(),
      _cardFetchCount: 0,
      _cardLastFetchAt: 0,
      _cardMinFetchSpacingMs: null,
      _cardFetchMode: 'steady',
      _glowClusters: new Map(),
      _cctvOverlayHost: {
        setEntries: (_id, entries) => {
          hoverEntries.length = 0;
          hoverEntries.push(...entries);
        },
      },
      _recordById: new Map([[cameras[4].id, hoveredRecord]]),
      _records: [hoveredRecord],
    };
    const presentation = mode === 'glow' ? { markerMode: 'glow' } : null;
    const hoverParts = {
      frames: { frameUrlFor: (cam) => `/api/cctv/frame?id=${cam.id}` },
      rendering: {
        pickCameraIdAt: () => cameras[4].id,
        atlasBadgeHalfPx: () => 0,
        cctvVisualFeedKind: () => 'still',
      },
    };
    hoverParts.model = createModel({
      state: hoverState,
      services: {
        focus: { focusPassIsNeeded: () => false, getFocusTarget: () => null },
      },
      parts: hoverParts,
      source: {},
    });
    hoverParts.cards = createCards({
      state: hoverState,
      services: {},
      parts: hoverParts,
      source: {},
      presentation,
    });
    const hover = createHover({
      state: hoverState,
      services: {},
      parts: hoverParts,
      source: {},
      presentation,
    });

    // At 50,400 m (top of hover reveal fade, well above 35 km bulk ceiling):
    eyeHeightM = 50_400;
    t.mock.timers.tick(200);
    hover.handleHoverMove({ x: 640, y: 360 });
    assert.equal(hoverState._hoverCardId, cameras[4].id);
    assert.equal(
      hoverState._cardFetchCount,
      1,
      `${mode}: intentional hover at 50.4 km fetches frame on demand`,
    );
    assert.equal(hoverEntries.length, 1);
    assert.equal(hoverEntries[0].variant, 'thumbnail');
    assert.equal(hoverEntries[0].pinned, true);
    assert.equal(hoverEntries[0].altitudeFadeStart, 45_000);
    assert.equal(hoverEntries[0].altitudeFadeEnd, 50_400);

    // Clear and test at 50,401 m (above hover reveal ceiling):
    hover.clearHoverCard();
    hoverState._cardFrameSlots.clear();
    hoverState._cardFetchPendingIds.clear();
    hoverState._cardFetchInFlightCount = 0;
    hoverEntries.length = 0;
    eyeHeightM = 50_401;
    t.mock.timers.tick(200);
    hover.handleHoverMove({ x: 640, y: 360 });
    assert.equal(
      hoverState._cardFetchCount,
      1,
      `${mode}: hovering above 50.4 km fetches zero thumbnail frames`,
    );
    if (mode === 'core') {
      assert.equal(hoverState._hoverCardId, null);
      assert.equal(hoverEntries.length, 0);
    } else {
      assert.equal(hoverState._hoverCardId, cameras[4].id);
      assert.equal(hoverEntries.length, 1);
      assert.equal(hoverEntries[0].variant, 'card');
    }
  }
});
