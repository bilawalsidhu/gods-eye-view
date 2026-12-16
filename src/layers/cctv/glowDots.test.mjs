import assert from 'node:assert/strict';
import test from 'node:test';
import { createCctvLayer } from './index.js';
import {
  AUTO_STREET_BADGE_MAX_M,
  CCTV_STILL_CRISP_ICON,
  CCTV_STILL_GLOW_ICON,
  CCTV_STILL_HEX,
  CCTV_UNKNOWN_HEX,
  CCTV_UNKNOWN_RING_ICON,
  CCTV_VIDEO_CRISP_ICON,
  CCTV_VIDEO_GLOW_ICON,
  CCTV_VIDEO_HEX,
  GLOW_BAND_CITY_AUTO_MAX_MARKS,
  GLOW_BAND_CITY_AUTO_SPACING,
  GLOW_BAND_CITY_MAX_MARKS,
  IDLE_CAMERA_ICON,
  resolveGlowAltitudeBand,
} from './policy.js';
import { ATLAS_ACTIVE_HEX, createCctvAtlasStyles } from './atlasStyles.js';
import { fakeDrawPort } from '../../testSupport/fakeDrawPort.mjs';
import { bindRenderer } from '../../render/rendererOf.js';
import { fromDegrees, toLonLatH } from '../../geo/ellipsoid.js';
import {
  addCellCamera,
  cellBounds,
  createCameraCell,
} from '../../data/cctvCellCounts.js';

function nadirPose(lon, lat, height) {
  const position = fromDegrees(lon, lat, height);
  const len = Math.hypot(position.x, position.y, position.z) || 1;
  const direction = {
    x: -position.x / len,
    y: -position.y / len,
    z: -position.z / len,
  };
  const lonRad = (lon * Math.PI) / 180;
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
    height,
    fovy: Math.PI / 3,
    aspectRatio: 16 / 9,
  };
}

function createGlowTestHarness(
  cameras,
  {
    eyeHeightM = 4_000_000,
    lon = -122.4,
    lat = 37.78,
    presentation: extraPresentation = {},
    capabilities = ['iconTrueSize'],
  } = {},
) {
  const fake = fakeDrawPort();
  const upsertBatchSizes = [];
  const rawIcons = fake.icons;
  fake.icons = (spec) => {
    const set = rawIcons(spec);
    const rawUpsert = set.upsert;
    set.upsert = (items) => {
      upsertBatchSizes.push(items.length);
      return rawUpsert(items);
    };
    return set;
  };
  let currentLon = lon;
  let currentLat = lat;
  let currentHeight = eyeHeightM;
  let currentPitch;
  const pose = () => {
    const nadir = nadirPose(currentLon, currentLat, currentHeight);
    return currentPitch === undefined
      ? nadir
      : { ...nadir, pitch: currentPitch };
  };
  const screenByPos = new Map();
  /** The layer's camera listeners, by event. */
  const cameraListeners = new Map();
  const viewer = {
    isDestroyed: () => false,
    canvas: { clientWidth: 1280, clientHeight: 720, width: 1280, height: 720 },
  };
  bindRenderer(viewer, {
    capabilities: new Set(capabilities),
    draw: fake,
    camera: {
      pose,
      on: (event, listener) => {
        const list = cameraListeners.get(event) ?? [];
        cameraListeners.set(event, list);
        list.push(listener);
        return () => list.splice(list.indexOf(listener), 1);
      },
      flyToBounds: () => {},
    },
    query: {
      project: (p) => screenByPos.get(p) ?? { x: 640, y: 360 },
      pick: () => null,
    },
    globe: {
      isGlobeVisible: () => false,
      isSettled: () => true,
      surfaceVersion: () => 1,
      on: () => () => {},
    },
    frame: {
      requestRender: () => {},
      on: () => () => {},
    },
    input: {
      on: () => () => {},
      setCameraInputEnabled: () => {},
    },
  });
  let publishedEntries = [];
  const overlayHost = {
    clearSource: () => {
      publishedEntries = [];
    },
    hitTest: () => null,
    setEntries: (_id, entries) => {
      publishedEntries = entries;
    },
    setVisible: () => {},
  };
  let panelInvalidations = 0;
  const services = {
    overlays: {
      clearOverlaySource: overlayHost.clearSource,
      hitTestWorldOverlay: overlayHost.hitTest,
      setOverlayEntries: overlayHost.setEntries,
      setOverlaySourceVisible: overlayHost.setVisible,
      registerWorldOverlayPaintLane: () => {
        throw new Error(
          'glow-dot mode must never register a 2D countMarkers paint lane',
        );
      },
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
    sprites: {
      spriteDrawOrder: () => -15,
    },
    credits: {
      addDataCredit: () => {},
      removeDataCredit: () => {},
      syncLayerCredits: () => {},
    },
    locations: { CITY_POIS: {} },
    terrain: {
      resolveEllipsoidalGround: () => 0,
      geoidUndulationAt: () => 0,
    },
    mesh: {
      sampleMeshFloor: () => null,
      cachedMeshFloor: () => null,
      resetMeshFloorCache: () => {},
    },
    ground: {
      resolveGroundFloorCells: async () => new Map(),
      cachedGroundFloor: () => null,
      floorAltitudeM: () => 0,
      warmGroundFloor: async () => {},
    },
    context: {
      selectEntityContext: () => {},
      clearSelectedEntityContextForLayer: () => {},
    },
  };
  const source = {
    getCatalog: async () => ({ sources: cameras }),
    getHealth: async () => ({}),
    getFrameUrl: (cam) => `https://example.test/frame/${cam.id}`,
    getMediaUrl: (cam) => `https://example.test/media/${cam.id}`,
  };
  const layer = createCctvLayer({
    services,
    source,
    presentation: {
      markerMode: 'glow',
      feedFilterChips: true,
      detectMaxAltitudeM: 8_000,
      detectMaxCount: 8,
      compactDetectIds: true,
      ...extraPresentation,
    },
  });
  return {
    layer,
    viewer,
    fake,
    setHeight: (h) => {
      currentHeight = h;
    },
    setPose: ({
      lon: nextLon,
      lat: nextLat,
      height: nextHeight,
      pitch: nextPitch,
    } = {}) => {
      if (nextPitch !== undefined) currentPitch = nextPitch;
      if (Number.isFinite(nextLon)) currentLon = nextLon;
      if (Number.isFinite(nextLat)) currentLat = nextLat;
      if (Number.isFinite(nextHeight)) currentHeight = nextHeight;
    },
    /** Raise a camera event to the layer's listeners; how many heard it. */
    raiseCamera: (event) => {
      const list = [...(cameraListeners.get(event) ?? [])];
      for (const listener of list) listener();
      return list.length;
    },
    upsertBatchSizes,
    publishedEntries: () => publishedEntries,
    panel: {
      invalidate: () => {
        panelInvalidations++;
      },
    },
    panelInvalidations: () => panelInvalidations,
  };
}

test('resolveGlowAltitudeBand switches cleanly across all 4 bands with +/-10% hysteresis', () => {
  assert.equal(resolveGlowAltitudeBand(7_000_000), 0);
  assert.equal(resolveGlowAltitudeBand(8_000_000), 0);
  assert.equal(resolveGlowAltitudeBand(3_600_000), 1);
  assert.equal(resolveGlowAltitudeBand(1_000_000), 1);
  assert.equal(resolveGlowAltitudeBand(80_000), 2);
  assert.equal(resolveGlowAltitudeBand(5_000), 3);

  // Hysteresis holds current band inside +/-10% deadband around 7,000 km.
  assert.equal(resolveGlowAltitudeBand(6_400_000, 0), 0);
  assert.equal(resolveGlowAltitudeBand(6_200_000, 0), 1);
  assert.equal(resolveGlowAltitudeBand(7_600_000, 1), 1);
  assert.equal(resolveGlowAltitudeBand(7_800_000, 1), 0);
  assert.equal(resolveGlowAltitudeBand(26_000, 3), 3);
  assert.equal(resolveGlowAltitudeBand(28_000, 3), 2);
  assert.equal(resolveGlowAltitudeBand(23_500, 2), 2);
  assert.equal(resolveGlowAltitudeBand(21_000, 2), 3);
});

test('glow-dot CCTV renders pure WebGL dots across altitude bands, zero 2D count pills, and feed filter chips', async (t) => {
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
        fillRect: () => {},
        clearRect: () => {},
        drawImage: () => {},
        fillText: () => {},
        strokeRect: () => {},
        beginPath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        stroke: () => {},
        createLinearGradient: () => ({ addColorStop: () => {} }),
      }),
    }),
  };
  t.after(() => {
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
    if (prevImage === undefined) delete globalThis.Image;
    else globalThis.Image = prevImage;
  });
  const cameras = [
    {
      id: 'cam-v1',
      name: 'Embarcadero Video 1',
      lat: 37.78,
      lon: -122.4,
      feedType: 'image',
      feedKind: 'video',
      groundHeights: { mount: 0 },
    },
    {
      id: 'cam-v2',
      name: 'Embarcadero Video 2',
      lat: 37.7801,
      lon: -122.4001,
      feedType: 'image',
      feedKind: 'video',
      groundHeights: { mount: 0 },
    },
    {
      id: 'cam-s1',
      name: 'Bay Bridge Still',
      lat: 37.7802,
      lon: -122.4002,
      feedType: 'image',
      feedKind: 'still',
      groundHeights: { mount: 0 },
    },
    {
      id: 'cam-u1',
      name: 'Unverified Cam',
      lat: 37.7803,
      lon: -122.4003,
      feedType: 'image',
      feedKind: 'unknown',
      groundHeights: { mount: 0 },
    },
  ];
  const h = createGlowTestHarness(cameras, { eyeHeightM: 8_000_000 });
  h.layer.setParams({ showProjection: false });
  await h.layer.init(h.viewer, { panel: h.panel });
  await h.layer.enable(h.viewer);

  // Verify filter chips expose real counts and hollow swatch for UNKNOWN
  // alongside Prev/Next camera step chips.
  const controls = h.layer.getRowControls();
  const feedChips = controls.chips.filter((c) => c.id.startsWith('feed-'));
  assert.equal(feedChips.length, 3);
  assert.equal(feedChips[0].id, 'feed-video');
  assert.equal(feedChips[0].swatch, CCTV_VIDEO_HEX);
  assert.equal(feedChips[0].count, 2);
  assert.equal(feedChips[1].id, 'feed-still');
  assert.equal(feedChips[1].count, 1);
  assert.equal(feedChips[2].id, 'feed-unknown');
  assert.equal(feedChips[2].swatch, CCTV_UNKNOWN_HEX);
  assert.equal(feedChips[2].swatchHollow, true);
  assert.equal(feedChips[2].count, 1);

  // Band 0 (>= 7,000 km): all 4 cameras collapse into 1 orbital rimmed dot (majority = video), never axis-rotated.
  const iconSet = [...h.fake.sets.values()].find((s) => s.kind === 'icons');
  const shownMacro = [...iconSet.items.values()].filter(
    (item) => item.show !== false,
  );
  assert.equal(shownMacro.length, 1);
  assert.equal(shownMacro[0].image, CCTV_VIDEO_CRISP_ICON);
  assert.equal(shownMacro[0].rotationMode, undefined);

  // Band 1 (3,600 km continental): 1 glow dot scaled 0.90-1.20 by log(count), never axis-rotated.
  h.setHeight(3_600_000);
  h.layer.refreshHorizonCulling();
  const shownRegional = [...iconSet.items.values()].filter(
    (item) => item.show !== false,
  );
  assert.equal(shownRegional.length, 1);
  assert.equal(shownRegional[0].image, CCTV_VIDEO_GLOW_ICON);
  assert.ok(shownRegional[0].scale >= 0.9 && shownRegional[0].scale <= 1.2);
  assert.equal(shownRegional[0].rotationMode, undefined);

  // Toggle VIDEO filter OFF -> video cameras hidden, cell flips to STILL glow dot,
  // and getParams() round-trips feedFilters cleanly.
  h.layer.setParams({ feedFilters: { video: false } });
  assert.deepEqual(h.layer.getParams().feedFilters, {
    video: false,
    still: true,
    unknown: true,
  });
  const shownNoVideo = [...iconSet.items.values()].filter(
    (item) => item.show !== false,
  );
  assert.equal(shownNoVideo.length, 1);
  assert.equal(shownNoVideo[0].image, CCTV_STILL_GLOW_ICON);

  // Toggle STILL filter OFF too -> only UNKNOWN remains as hollow ring,
  // and refreshCoverageStyles keeps the exact same Band 1 ring sprite (no flip-flop).
  h.layer.setParams({ feedFilters: { still: false } });
  h.layer.refreshCoverageStyles();
  const shownUnknownOnly = [...iconSet.items.values()].filter(
    (item) => item.show !== false,
  );
  assert.equal(shownUnknownOnly.length, 1);
  assert.equal(shownUnknownOnly[0].image, CCTV_UNKNOWN_RING_ICON);

  // Restore filters and drop into Band 3 (< 20 km): street camera glyphs appear.
  h.layer.setParams({ feedFilters: { video: true, still: true } });
  h.setHeight(5_000);
  h.layer.refreshHorizonCulling();
  const shownStreet = [...iconSet.items.values()].filter(
    (item) => item.show !== false,
  );
  assert.equal(shownStreet.length, 4);
  assert.ok(
    shownStreet.some((item) => item.image === IDLE_CAMERA_ICON),
    'street band switches to camera glyphs',
  );

  // Verify Band 2 respects the 320-mark cap and pure rimless luminous SVGs (no dark backing).
  assert.equal(GLOW_BAND_CITY_MAX_MARKS, 320);
  assert.notEqual(CCTV_STILL_CRISP_ICON, CCTV_VIDEO_CRISP_ICON);
  assert.ok(CCTV_VIDEO_CRISP_ICON.svg.includes('<radialGradient'));
  assert.ok(CCTV_VIDEO_GLOW_ICON.svg.includes('<radialGradient'));
  for (const icon of [
    CCTV_VIDEO_CRISP_ICON,
    CCTV_STILL_CRISP_ICON,
    CCTV_VIDEO_GLOW_ICON,
    CCTV_STILL_GLOW_ICON,
    CCTV_UNKNOWN_RING_ICON,
  ]) {
    assert.ok(
      !icon.svg.includes('#070b12'),
      'CCTV glow sprites must stay rimless with zero dark backing',
    );
  }
  h.layer.destroy(h.viewer);
});

test('addCellCamera unwraps antimeridian longitudes so cluster zoom stays local', () => {
  const cell = createCameraCell('glow:1:antimeridian');
  addCellCamera(cell, { lat: -16.8, lon: 179.9, absoluteHeightM: 20 });
  addCellCamera(cell, { lat: -16.8, lon: -179.9, absoluteHeightM: 20 });
  const bounds = cellBounds(cell);
  const center = toLonLatH(bounds.center);
  assert.ok(
    Math.abs(Math.abs(center.lon) - 180) < 0.05,
    `expected antimeridian center near +/-180 deg, got ${center.lon}`,
  );
  assert.ok(
    bounds.radius < 20_000,
    `expected tight cluster radius (< 20 km), got ${bounds.radius} m`,
  );
});

test('glow-dot steady-altitude pan keeps stable world-cell winners and emits zero redundant icon writes', async (t) => {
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
        fillRect: () => {},
        clearRect: () => {},
        drawImage: () => {},
        fillText: () => {},
        strokeRect: () => {},
        beginPath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        stroke: () => {},
        createLinearGradient: () => ({ addColorStop: () => {} }),
      }),
    }),
  };
  t.after(() => {
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
    if (prevImage === undefined) delete globalThis.Image;
    else globalThis.Image = prevImage;
  });

  // 120 cameras spread across 6 distinct Bay Area / California clusters so
  // every altitude band (0, 1, 2) has multi-camera cells and clear boundaries.
  const hubs = [
    { name: 'sf', lon: -122.42, lat: 37.78 },
    { name: 'sf2', lon: -122.47, lat: 37.76 },
    { name: 'oak', lon: -122.27, lat: 37.8 },
    { name: 'sj', lon: -121.89, lat: 37.33 },
    { name: 'sac', lon: -121.49, lat: 38.58 },
    { name: 'la', lon: -118.24, lat: 34.05 },
  ];
  const cameras = [];
  for (const hub of hubs) {
    for (let i = 0; i < 20; i++) {
      cameras.push({
        id: `${hub.name}-${String(i).padStart(2, '0')}`,
        name: `${hub.name.toUpperCase()} Cam ${i}`,
        lat: hub.lat + (i % 5) * 0.0005,
        lon: hub.lon + Math.floor(i / 5) * 0.0005,
        feedType: 'image',
        feedKind: i % 3 === 0 ? 'video' : i % 3 === 1 ? 'still' : 'unknown',
        groundHeights: { mount: 0 },
      });
    }
  }

  const h = createGlowTestHarness(cameras, {
    lon: -121.5,
    lat: 38.0,
    eyeHeightM: 8_500_000,
  });
  t.after(() => h.layer.destroy(h.viewer));
  h.layer.setParams({ showProjection: false });
  await h.layer.init(h.viewer, { panel: h.panel });
  await h.layer.enable(h.viewer);

  const iconSet = [...h.fake.sets.values()].find((s) => s.kind === 'icons');
  const shownIds = () =>
    [...iconSet.items.values()]
      .filter((item) => item.show !== false)
      .map((item) => item.id)
      .sort();

  // Band 0 (8,500 km): panning across North America keeps identical world-cell
  // winner IDs and triggers ZERO icon writes when the visible set stays fixed.
  const band0Initial = shownIds();
  assert.ok(band0Initial.length >= 1 && band0Initial.length <= hubs.length);
  const writesAfterBand0 = iconSet.writes;
  for (const step of [
    { lon: -121.0, lat: 38.2, height: 8_600_000 },
    { lon: -120.2, lat: 37.9, height: 8_400_000 },
    { lon: -119.5, lat: 37.6, height: 8_550_000 },
  ]) {
    h.setPose(step);
    h.layer.refreshHorizonCulling();
    assert.deepEqual(shownIds(), band0Initial);
  }
  assert.equal(
    iconSet.writes,
    writesAfterBand0,
    'steady-altitude Band 0 pan must emit zero redundant icon writes',
  );

  // Band 1 (1,000 km): GPU scaleByDistance & fadeByDistance handle oblique falloff;
  // panning across California keeps identical winners with zero icon writes.
  h.setPose({ lon: -121.8, lat: 37.8, height: 1_000_000 });
  h.layer.refreshHorizonCulling();
  const band1Initial = shownIds();
  assert.ok(band1Initial.length >= 2);
  for (const id of band1Initial) {
    const item = iconSet.items.get(id);
    assert.ok(item.scaleByDistance, 'Band 1 uses GPU scaleByDistance');
    assert.ok(item.fadeByDistance, 'Band 1 uses GPU fadeByDistance');
  }
  const writesAfterBand1 = iconSet.writes;
  for (const step of [
    { lon: -121.7, lat: 37.85, height: 1_020_000 },
    { lon: -121.6, lat: 37.9, height: 980_000 },
  ]) {
    h.setPose(step);
    h.layer.refreshHorizonCulling();
    assert.deepEqual(shownIds(), band1Initial);
  }
  assert.equal(
    iconSet.writes,
    writesAfterBand1,
    'steady-altitude Band 1 pan must emit zero redundant icon writes',
  );

  // Band 2 (28 km over SF): steady pan emits zero writes when same cells stay in view,
  // and only touches exiting/entering winners (never all 120 cameras) when panning across the Bay.
  h.setPose({ lon: -122.44, lat: 37.77, height: 28_000 });
  h.layer.refreshHorizonCulling();
  const sfWinners = shownIds();
  assert.ok(sfWinners.length >= 2 && sfWinners.length < 20);
  const nonActiveSfWinners = sfWinners.filter((id) => id !== 'sf-00');
  assert.ok(nonActiveSfWinners.length >= 1);
  for (const id of nonActiveSfWinners) {
    const item = iconSet.items.get(id);
    assert.ok(item.scaleByDistance, 'Band 2 uses GPU scaleByDistance');
    assert.ok(item.fadeByDistance, 'Band 2 uses GPU fadeByDistance');
  }
  const writesAfterSf = iconSet.writes;
  h.setPose({ lon: -122.435, lat: 37.772, height: 28_400 });
  h.layer.refreshHorizonCulling();
  assert.deepEqual(shownIds(), sfWinners);
  assert.equal(
    iconSet.writes,
    writesAfterSf,
    'Band 2 pan within viewport must emit zero redundant icon writes',
  );

  // Pan from SF across the Bay to Oakland: diff-only write touches <= (SF + OAK winners), never 120.
  h.upsertBatchSizes.length = 0;
  h.setPose({ lon: -122.27, lat: 37.8, height: 28_000 });
  h.layer.refreshHorizonCulling();
  const oakWinners = shownIds();
  assert.ok(oakWinners.some((id) => id.startsWith('oak-')));
  assert.ok(
    h.upsertBatchSizes.every((n) => n < 20),
    `expected diff-only upsert (< 20 items), saw batches: ${h.upsertBatchSizes}`,
  );
});

test('atlas glow mode stands metro cameras on stems and lays street badges flat', async (t) => {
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
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
    if (prevImage === undefined) delete globalThis.Image;
    else globalThis.Image = prevImage;
  });
  const cameras = [
    ['cam-v1', 'video', 0],
    ['cam-s1', 'still', 0.002],
    ['cam-u1', 'unknown', 0.004],
  ].map(([id, feedKind, offset]) => ({
    id,
    name: id,
    lat: 37.78 + offset,
    lon: -122.4 + offset,
    feedType: 'image',
    feedKind,
    groundHeights: { mount: 0 },
  }));
  const h = createGlowTestHarness(cameras, {
    eyeHeightM: 8_500_000,
    presentation: { atlas: { stems: true, streetBadges: true } },
  });
  t.after(() => h.layer.destroy(h.viewer));
  h.layer.setParams({ showProjection: false });
  await h.layer.init(h.viewer, { panel: h.panel });
  await h.layer.enable(h.viewer);
  const iconSet = [...h.fake.sets.values()].find((s) => s.kind === 'icons');
  const shown = () =>
    [...iconSet.items.values()].filter((item) => item.show !== false);
  // The stems ease over time: a settled view is the passes of a second of
  // frames on a fake clock.
  const clock = installStemClock(t);
  const settle = () => {
    for (let i = 0; i < 60; i++) {
      clock.advance(1000 / 60);
      h.layer.refreshHorizonCulling();
    }
  };

  // Globe band (>= 7,000 km): the plain rimmed orbital orb, centred, with no stem.
  h.setPose({ height: 8_000_000 });
  h.layer.refreshHorizonCulling();
  const globe = shown();
  assert.equal(globe.length, 1);
  assert.equal(globe[0].image, CCTV_VIDEO_CRISP_ICON);
  assert.equal(globe[0].anchor, 'center');
  assert.deepEqual([...globe[0].size], [24, 24]);
  assert.equal(globe[0].rotationMode, undefined);

  // Oblique metro band: stemmed glow heads, turned along the local
  // vertical, taller than wide, with a fading gradient stem.
  // Above the 25 km metro tier (40 km): still plain dots, no stems yet.
  h.setPose({ height: 40_000, pitch: (-35 * Math.PI) / 180 });
  h.layer.refreshHorizonCulling();
  for (const item of shown())
    if (item.id !== 'cam-v1') assert.equal(item.rotationMode, undefined);
  h.setPose({ height: 9_000 });
  settle();
  const metro = shown();
  assert.equal(metro.length, 3);
  for (const item of metro.filter((item) => item.id !== 'cam-v1')) {
    // Centred on the ground point: the sprite is symmetric about it, so the
    // axis rotation turns the stem about its foot.
    assert.equal(item.anchor, 'center');
    assert.equal(item.rotationMode, 'axis');
    assert.ok(item.size[1] > item.size[0] * 3);
    assert.ok(item.image.svg.includes('<linearGradient'));
    // Only a rimless head turns: nothing with a glyph in it.
    assert.ok(!item.image.svg.includes('<rect'));
    const { x, y, z } = item.alignedAxis;
    assert.ok(Math.abs(Math.hypot(x, y, z) - 1) < 1e-9);
  }
  // The first camera is active: the active badge with focus brackets, flat
  // on its ground point and upright; the others stand glow heads in their
  // feed colour on the full stem.
  const active = metro.find((item) => item.id === 'cam-v1');
  assert.ok(active.image.svg.includes(`stroke="${ATLAS_ACTIVE_HEX}"`));
  assert.equal(active.rotationMode, undefined);
  assert.equal(active.anchor, 'center');
  assert.equal(active.size[0], active.size[1]);
  const still = metro.find((item) => item.id === 'cam-s1');
  assert.ok(
    still.image.svg.includes(CCTV_VIDEO_HEX) &&
      still.image.svg.includes('fill-opacity="0.62"') &&
      !still.image.svg.includes('fill="#ffffff"'),
    'still CCTV orb shares the layer accent at 0.62 core opacity with no white pip',
  );
  assert.ok(still.size[1] > still.size[0] * 4);
  const unknown = metro.find((item) => item.id === 'cam-u1');
  assert.ok(
    unknown.image.svg.includes(CCTV_VIDEO_HEX) &&
      unknown.image.svg.includes(`fill="${CCTV_VIDEO_HEX}" fill-opacity="0.56"`) &&
      unknown.image.svg.includes('fill="#ffffff" fill-opacity="0.34"') &&
      !unknown.image.svg.includes('fill-opacity="0.94"') &&
      !unknown.image.svg.includes('fill="none"'),
    'unverified CCTV orb renders as a translucent filled tinted core with soft inner highlight and no verified pip',
  );

  // A steady repeat writes nothing: every field set is reused.
  const writes = iconSet.writes;
  h.layer.refreshHorizonCulling();
  assert.equal(iconSet.writes, writes);

  // By 74° pitch (before entering the nadir singularity), metro heads drop
  // their stems and switch back to screen-upright (no world-up axis rotation).
  h.setPose({ pitch: (-74 * Math.PI) / 180 });
  settle();
  for (const item of shown()) {
    assert.equal(item.rotationMode, undefined);
    assert.equal(item.alignedAxis, undefined);
  }

  // Straight down, the metro heads remain stemless and screen-upright.
  h.setPose({ pitch: -Math.PI / 2 });
  settle();
  for (const item of shown()) {
    assert.equal(item.rotationMode, undefined);
    assert.equal(item.alignedAxis, undefined);
  }

  // Street level: dark circular badges with the feed's rim colour and a
  // camera glyph, flat on their ground points and never turned. The view
  // gets there mid-move: the camera's `changed` event re-tiers it, with no
  // settle.
  h.setPose({ height: 1_500, pitch: (-30 * Math.PI) / 180 });
  assert.equal(h.raiseCamera('changed'), 1);
  for (let i = 0; i < 60; i++) {
    clock.advance(1000 / 60);
    h.raiseCamera('changed');
  }
  const streetWrites = iconSet.writes;
  // More movement inside the tier is read and left alone.
  h.setPose({ height: 1_450 });
  h.raiseCamera('changed');
  assert.equal(iconSet.writes, streetWrites);
  const street = shown();
  assert.equal(street.length, 3);
  const rimOf = (id) => street.find((item) => item.id === id).image.svg;
  assert.ok(rimOf('cam-v1').includes(`stroke="${ATLAS_ACTIVE_HEX}"`));
  assert.ok(rimOf('cam-s1').includes(`stroke="${CCTV_VIDEO_HEX}"`));
  assert.ok(rimOf('cam-u1').includes(`stroke="${CCTV_VIDEO_HEX}"`));
  for (const item of street) {
    assert.equal(item.rotationMode, undefined, 'a glyph is never turned');
    assert.equal(item.alignedAxis, undefined);
    assert.equal(item.anchor, 'center');
    assert.equal(item.size[0], item.size[1], 'no stem: on the ground point');
    assert.ok(!item.image.svg.includes('<linearGradient'), 'no stem');
    assert.ok(item.image.svg.includes('<rect'), 'camera glyph');
  }

  // CAM tags take the flat badge's footprint, so the bracket hugs the badge
  // and the label starts outside it (the active badge is the wider one).
  const tags = h.layer.getDetectableObjects({ maxCount: 8 });
  const tagOf = (id) => tags.find((tag) => tag.sourceId === id);
  assert.equal(tagOf('cam-s1').bracketHalfWidth, 12);
  assert.equal(tagOf('cam-s1').bracketHalfHeight, 12);
  assert.equal(tagOf('cam-v1').bracketHalfWidth, 14);

  // Inside the badge hysteresis band the badges hold.
  h.setPose({ height: 2_700 });
  h.layer.refreshHorizonCulling();
  assert.ok(shown()[0].image.svg.includes('<rect'));
  // Well above it, street cameras return to stemmed glow heads.
  h.setPose({ height: 8_000 });
  settle();
  // A glow head keeps the default fixture bracket; the active badge its own.
  const metroTags = h.layer.getDetectableObjects({ maxCount: 8 });
  assert.equal(
    metroTags.find((tag) => tag.sourceId === 'cam-s1').bracketHalfWidth,
    0,
  );
  assert.equal(
    metroTags.find((tag) => tag.sourceId === 'cam-v1').bracketHalfWidth,
    14,
  );
  for (const item of shown().filter((item) => item.id !== 'cam-v1')) {
    assert.ok(!item.image.svg.includes('<rect'));
    assert.equal(item.rotationMode, 'axis');
  }
});

/** Freeze `performance.now`, the clock the Atlas stems ease by. */
function installStemClock(t, startMs = 3_000_000) {
  const original = performance.now;
  let nowMs = startMs;
  performance.now = () => nowMs;
  t.after(() => {
    performance.now = original;
  });
  return {
    advance(ms) {
      nowMs += ms;
    },
  };
}

test('atlas CCTV stems grow, and sink before the street badge, one baked step at a time', (t) => {
  const clock = installStemClock(t);
  const requests = [];
  const styles = createCctvAtlasStyles(
    { markerMode: 'glow', atlas: { stems: true, streetBadges: true } },
    () => 'still',
  );
  const record = { camera: { id: 'cam', lon: -97.74, lat: 30.27 } };
  const pitch = (-35 * Math.PI) / 180;
  /** One frame at `height`: the pass the layer runs when the tier changed. */
  const frame = (height) => {
    clock.advance(1000 / 60);
    const pose = { height, pitch };
    const changed = styles.tierChanged(pose);
    if (changed) styles.beginPass(pose);
    if (styles.animating) requests.push(height);
    const fields = styles.streetFields(record, 'still', false);
    return {
      changed,
      stemPx: (fields.size[1] - fields.size[0]) / 2,
      badge: fields.image.svg.includes('<rect'),
      turned: fields.rotationMode === 'axis',
    };
  };
  // Switched on in the metro tier: the stem grows from the ground.
  styles.resetStems();
  const grown = [];
  for (let i = 0; i < 40; i++) grown.push(frame(8_000));
  const full = grown.at(-1).stemPx;
  assert.ok(full > 40, `a full stem: ${full} px`);
  assert.ok(grown[0].stemPx < full * 0.3);
  for (let i = 1; i < grown.length; i++) {
    const step = grown[i].stemPx - grown[i - 1].stemPx;
    assert.ok(step >= 0 && step <= full * 0.25, `frame ${i}: +${step} px`);
    assert.equal(grown[i].turned, grown[i].stemPx > 0);
  }
  // Settled: no pass, no frame asked for.
  requests.length = 0;
  for (let i = 0; i < 30; i++) assert.equal(frame(8_000).changed, false);
  assert.deepEqual(requests, []);
  // A slow zoom to the street and back: no cliff, and the badge only ever
  // replaces a head already on the ground.
  const heights = [];
  for (let height = 8_000; height >= 1_200; height -= 25) heights.push(height);
  for (let height = 1_200; height <= 8_000; height += 25) heights.push(height);
  let previous = grown.at(-1);
  let sawBadge = false;
  for (const height of heights) {
    const now = frame(height);
    assert.ok(
      Math.abs(now.stemPx - previous.stemPx) <= full * 0.1,
      `no jump at ${height} m: ${previous.stemPx} -> ${now.stemPx} px`,
    );
    if (now.badge !== previous.badge)
      assert.equal(previous.stemPx, 0, `badge on a flat stem (${height} m)`);
    if (now.badge) {
      assert.equal(now.stemPx, 0);
      assert.equal(now.turned, false, 'a glyph is never turned');
      sawBadge = true;
    }
    previous = now;
  }
  assert.equal(sawBadge, true);
  // A wheel jump into the street tier sinks the stem before the badge.
  for (let i = 0; i < 40; i++) frame(8_000);
  const jump = [];
  for (let i = 0; i < 40; i++) jump.push(frame(1_500));
  assert.equal(jump[0].badge, false, 'the badge waits for the stem');
  assert.ok(jump[0].stemPx > 0);
  const badgeAt = jump.findIndex((f) => f.badge);
  assert.ok(badgeAt > 3, `the badge follows the stem down (frame ${badgeAt})`);
  for (let i = 1; i <= badgeAt; i++)
    assert.ok(jump[i].stemPx <= jump[i - 1].stemPx, 'only ever sinking');
});

test('atlas glow mode stays off where icons cannot turn along an axis (WebGL 1)', async (t) => {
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
        fillRect: () => {},
        strokeRect: () => {},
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
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
    if (prevImage === undefined) delete globalThis.Image;
    else globalThis.Image = prevImage;
  });
  const h = createGlowTestHarness(
    [
      {
        id: 'cam-v9',
        name: 'cam-v9',
        lat: 37.79,
        lon: -122.41,
        feedType: 'image',
        feedKind: 'video',
        groundHeights: { mount: 0 },
      },
      {
        id: 'cam-s1',
        name: 'cam-s1',
        lat: 37.78,
        lon: -122.4,
        feedType: 'image',
        feedKind: 'still',
        groundHeights: { mount: 0 },
      },
    ],
    {
      eyeHeightM: 1_500,
      presentation: { atlas: { stems: true, streetBadges: true } },
      capabilities: [],
    },
  );
  t.after(() => h.layer.destroy(h.viewer));
  h.layer.setParams({ showProjection: false });
  h.setPose({ pitch: (-30 * Math.PI) / 180 });
  await h.layer.init(h.viewer, { panel: h.panel });
  await h.layer.enable(h.viewer);
  h.layer.refreshHorizonCulling();
  const iconSet = [...h.fake.sets.values()].find((s) => s.kind === 'icons');
  // Nothing WebGL 1 GPU icons refuse, at street level or for an unselected
  // metro winner at 40 km, whose glow style carries a distance fade.
  const refusedOnWebgl1 = (item) =>
    item.rotationMode === 'axis' ||
    Boolean(item.fadeByDistance) ||
    Boolean(item.displayRange) ||
    (item.anchor !== undefined && item.anchor !== 'center');
  for (const item of iconSet.items.values())
    assert.ok(!refusedOnWebgl1(item), JSON.stringify(item.id));
  h.setPose({ height: 40_000, pitch: (-45 * Math.PI) / 180 });
  h.layer.refreshHorizonCulling();
  const winners = [...iconSet.items.values()].filter((i) => i.show !== false);
  assert.ok(winners.length >= 1);
  for (const item of winners)
    assert.ok(!refusedOnWebgl1(item), JSON.stringify(item.id));
});

test('auto-managed Band 3 thins dense metro street cameras into world cells while preserving close-up intersections and manual mode', async (t) => {
  // 12 densely packed downtown cameras inside a ~120 m square (~0.001 deg).
  const denseCams = Array.from({ length: 12 }, (_, idx) => ({
    id: `cam-atx-${String(idx).padStart(2, '0')}`,
    name: `Austin Cam ${idx}`,
    lat: 30.2672 + (idx % 4) * 0.00025,
    lon: -97.7431 + Math.floor(idx / 4) * 0.00025,
    feedType: 'image',
    feedKind: idx === 5 ? 'video' : 'still',
    groundHeights: { mount: 0 },
  }));
  const h = createGlowTestHarness(denseCams, {
    eyeHeightM: 2_000,
    lon: -97.7431,
    lat: 30.2672,
  });
  t.after(() => h.layer.destroy(h.viewer));
  h.layer.setParams({ showProjection: false });
  await h.layer.init(h.viewer, { panel: h.panel });

  // Under Auto Layers at 2 km (Band 3), dense cameras thin into world-anchored
  // cells so downtown cores stay readable instead of overlapping 12 icons.
  h.layer.setAutoManaged(true);
  await h.layer.enable(h.viewer);
  h.layer.refreshHorizonCulling();
  const iconSet = [...h.fake.sets.values()].find((s) => s.kind === 'icons');
  const shownAuto2km = [...iconSet.items.values()].filter(
    (item) => item.show !== false,
  );
  assert.ok(
    shownAuto2km.length >= 1 && shownAuto2km.length <= 4,
    `expected auto-managed 2 km thinning to 1-4 cells, got ${shownAuto2km.length}`,
  );
  assert.ok(
    shownAuto2km.some((item) => item.id === 'cam-atx-05'),
    'video feed wins its cell over still feeds deterministically',
  );

  // Zooming close to a single intersection (400 m) drops below VIEW_MIN_CELL_M
  // and reveals every individual camera.
  h.setPose({ height: 400 });
  h.layer.refreshHorizonCulling();
  const shownAuto400m = [...iconSet.items.values()].filter(
    (item) => item.show !== false,
  );
  assert.equal(
    shownAuto400m.length,
    12,
    'close-up intersection (< VIEW_MIN_CELL_M) reveals every camera',
  );

  // Back at 2 km under manual ownership, every individual camera still draws.
  h.setPose({ height: 2_000 });
  h.layer.setAutoManaged(false);
  h.layer.refreshHorizonCulling();
  const shownManual2km = [...iconSet.items.values()].filter(
    (item) => item.show !== false,
  );
  assert.equal(
    shownManual2km.length,
    12,
    'manual Cameras preserves full unthinned Band 3 coverage',
  );
});

test('auto-managed Atlas CCTV blooms street badges by 3,080 m on descent (3,500 m ceiling) while manual keeps 2,500 m, and caps Auto Band 2 at 160 marks / 4x spacing', async (t) => {
  const clock = installStemClock(t);
  // 260 spread-out cameras across Austin metro so Band 2 exercises spacing and the 160 vs 320 mark cap.
  const austinCams = Array.from({ length: 260 }, (_, idx) => ({
    id: `atx-${String(idx).padStart(3, '0')}`,
    name: `Austin Cam ${idx}`,
    lat: 30.18 + (idx % 20) * 0.011,
    lon: -97.86 + Math.floor(idx / 20) * 0.014,
    feedType: 'image',
    feedKind: idx % 3 === 0 ? 'video' : 'still',
    groundHeights: { mount: 0 },
  }));
  const h = createGlowTestHarness(austinCams, {
    eyeHeightM: 18_000,
    lon: -97.75,
    lat: 30.28,
    presentation: {
      atlas: {
        stems: true,
        streetBadges: true,
        streetBadgeMaxM: 2_500,
        autoStreetBadgeMaxM: AUTO_STREET_BADGE_MAX_M,
      },
    },
  });
  t.after(() => h.layer.destroy(h.viewer));
  h.layer.setParams({ showProjection: false });
  await h.layer.init(h.viewer, { panel: h.panel });

  const iconSet = [...h.fake.sets.values()].find((s) => s.kind === 'icons');
  const shown = () =>
    [...iconSet.items.values()].filter((item) => item.show !== false);
  const settle = () => {
    for (let i = 0; i < 60; i++) {
      clock.advance(1000 / 60);
      h.layer.refreshHorizonCulling();
    }
  };

  assert.equal(AUTO_STREET_BADGE_MAX_M, 3_500);
  assert.equal(GLOW_BAND_CITY_AUTO_SPACING, 4);
  assert.equal(GLOW_BAND_CITY_AUTO_MAX_MARKS, 160);

  // At 18 km (G5 city view) under Auto Layers: Band 2 uses 4x spacing and <= 160 marks.
  h.layer.setAutoManaged(true);
  await h.layer.enable(h.viewer);
  h.setPose({ height: 18_000, pitch: (-35 * Math.PI) / 180 });
  settle();
  const autoBand2 = shown();
  assert.ok(
    autoBand2.length > 0 && autoBand2.length <= GLOW_BAND_CITY_AUTO_MAX_MARKS,
    `Auto Band 2 capped at <= 160 marks, got ${autoBand2.length}`,
  );

  // Under Manual ownership at 26 km (Band 2), spacing=1x and cap=320 yields denser coverage than Auto.
  h.setPose({ height: 26_000, pitch: (-35 * Math.PI) / 180 });
  h.layer.setAutoManaged(true);
  settle();
  const auto26kmCount = shown().length;
  h.layer.setAutoManaged(false);
  settle();
  const manual26kmCount = shown().length;
  assert.ok(
    auto26kmCount < manual26kmCount,
    `Auto Band 2 (${auto26kmCount}) is airier than Manual Band 2 (${manual26kmCount})`,
  );

  // Descend to SF 2,327 m: Auto Cameras blooms circular street badges (< 3,080 m descent),
  // whereas Manual Cameras stays on glow heads (> 2,200 m descent).
  h.layer.setAutoManaged(true);
  h.setPose({ height: 5_000, pitch: (-35 * Math.PI) / 180 });
  settle();
  h.setPose({ height: 2_327, pitch: (-35 * Math.PI) / 180 });
  settle();
  const auto2327 = shown();
  assert.ok(auto2327.length > 0);
  assert.ok(
    auto2327.every((item) => item.image.svg.includes('<rect')),
    'Auto Cameras shows street badges at 2,327 m (below 3,080 m descent threshold)',
  );

  // Ascending to 3,800 m stays in badge hysteresis (< 3,920 m exit); 4,100 m exits to glow heads.
  h.setPose({ height: 3_800, pitch: (-35 * Math.PI) / 180 });
  settle();
  assert.ok(
    shown().every((item) => item.image.svg.includes('<rect')),
    'Auto Cameras holds street badges up to 3,920 m exit hysteresis',
  );
  h.setPose({ height: 4_100, pitch: (-35 * Math.PI) / 180 });
  settle();
  assert.ok(
    shown().every((item) => !item.image.svg.includes('<rect')),
    'Auto Cameras returns to glow heads above 3,920 m',
  );

  // Manual Cameras at 2,327 m on descent from 5,000 m keeps glow heads (manual descent is 2,200 m).
  h.layer.setAutoManaged(false);
  h.setPose({ height: 5_000, pitch: (-35 * Math.PI) / 180 });
  settle();
  h.setPose({ height: 2_327, pitch: (-35 * Math.PI) / 180 });
  settle();
  const manual2327 = shown().filter((item) => item.id !== 'atx-000');
  assert.ok(manual2327.length > 0);
  assert.ok(
    manual2327.every((item) => !item.image.svg.includes('<rect')),
    'Manual Cameras preserves 2,500 m ceiling (no badge yet at 2,327 m descent)',
  );
});
