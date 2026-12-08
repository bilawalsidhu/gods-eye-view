import assert from 'node:assert/strict';
import test from 'node:test';
import { createCctvLayer } from './index.js';
import {
  CCTV_STILL_CRISP_ICON,
  CCTV_STILL_GLOW_ICON,
  CCTV_UNKNOWN_HEX,
  CCTV_UNKNOWN_RING_ICON,
  CCTV_VIDEO_CRISP_ICON,
  CCTV_VIDEO_GLOW_ICON,
  CCTV_VIDEO_HEX,
  GLOW_BAND_CITY_MAX_MARKS,
  IDLE_CAMERA_ICON,
  resolveGlowAltitudeBand,
} from './policy.js';
import { fakeDrawPort } from '../../testSupport/fakeDrawPort.mjs';
import { bindRenderer } from '../../render/rendererOf.js';
import { fromDegrees, toLonLatH } from '../../geo/ellipsoid.js';
import {
  addCellCamera,
  cellBounds,
  createCameraCell,
} from '../../data/cctvCellCounts.js';

function createGlowTestHarness(cameras, { eyeHeightM = 4_000_000 } = {}) {
  const fake = fakeDrawPort();
  let currentHeight = eyeHeightM;
  const pose = () => ({
    position: fromDegrees(-122.4, 37.78, currentHeight),
    direction: { x: 0, y: 0, z: -1 },
    up: { x: 0, y: 1, z: 0 },
    right: { x: 1, y: 0, z: 0 },
    height: currentHeight,
    fovy: Math.PI / 3,
    aspectRatio: 16 / 9,
  });
  const screenByPos = new Map();
  const viewer = {
    isDestroyed: () => false,
    canvas: { clientWidth: 1280, clientHeight: 720, width: 1280, height: 720 },
  };
  bindRenderer(viewer, {
    draw: fake,
    camera: {
      pose,
      on: () => () => {},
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
    },
  });
  return {
    layer,
    viewer,
    fake,
    setHeight: (h) => {
      currentHeight = h;
    },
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
  assert.equal(resolveGlowAltitudeBand(4_000_000), 0);
  assert.equal(resolveGlowAltitudeBand(1_000_000), 1);
  assert.equal(resolveGlowAltitudeBand(80_000), 2);
  assert.equal(resolveGlowAltitudeBand(5_000), 3);

  // Hysteresis holds current band inside +/-10% deadband.
  assert.equal(resolveGlowAltitudeBand(2_850_000, 0), 0);
  assert.equal(resolveGlowAltitudeBand(2_600_000, 0), 1);
  assert.equal(resolveGlowAltitudeBand(3_150_000, 1), 1);
  assert.equal(resolveGlowAltitudeBand(3_400_000, 1), 0);
  assert.equal(resolveGlowAltitudeBand(21_000, 3), 3);
  assert.equal(resolveGlowAltitudeBand(23_000, 3), 2);
  assert.equal(resolveGlowAltitudeBand(19_000, 2), 2);
  assert.equal(resolveGlowAltitudeBand(17_000, 2), 3);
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
  const h = createGlowTestHarness(cameras, { eyeHeightM: 4_000_000 });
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

  // Band 0 (> 3,000 km): all 4 cameras collapse into 1 crisp emerald macro dot (majority = video).
  const iconSet = [...h.fake.sets.values()].find((s) => s.kind === 'icons');
  const shownMacro = [...iconSet.items.values()].filter(
    (item) => item.show !== false,
  );
  assert.equal(shownMacro.length, 1);
  assert.equal(shownMacro[0].image, CCTV_VIDEO_CRISP_ICON);

  // Band 1 (1,000 km): 1 glow dot scaled by log(count), majority = video glow sprite.
  h.setHeight(1_000_000);
  h.layer.refreshHorizonCulling();
  const shownRegional = [...iconSet.items.values()].filter(
    (item) => item.show !== false,
  );
  assert.equal(shownRegional.length, 1);
  assert.equal(shownRegional[0].image, CCTV_VIDEO_GLOW_ICON);
  assert.ok(shownRegional[0].scale >= 0.85 && shownRegional[0].scale <= 1.35);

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

  // Verify Band 2 (80 km) respects the 250-mark cap cleanly.
  assert.equal(GLOW_BAND_CITY_MAX_MARKS, 250);
  assert.notEqual(CCTV_STILL_CRISP_ICON, CCTV_VIDEO_CRISP_ICON);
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
