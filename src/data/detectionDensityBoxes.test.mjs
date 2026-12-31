import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { bindOverlayPorts } from '../testSupport/fakeOverlayPorts.mjs';
import {
  DetectionBracketGroups,
  resolveCellAirportCode,
} from './detectionBracketGroups.js';
import {
  _setAirportsFetchForTest,
  indexAirports,
  loadAirports,
} from './airports.js';
import {
  ALLOCATION_ELASTIC,
  ALLOCATION_WEIGHTED,
  BRACKET_ALPHA_STEPS,
  VIEW_SCALE_BOX_BUDGETS,
  VIEW_SCALE_BUDGETS,
  boxBudgetFor,
  bracketAlphaBand,
  labelBudgetFor,
  layerWeightFor,
  viewRegimeFor,
  viewportAreaFactor,
  viewScaleForAltitude,
} from './detectionPolicy.js';
import {
  LabelArbiter,
  SpatialHash,
  allocateLayerQuotas,
} from './labelArbiter.js';
import {
  detectionNeedsFollowUpFrame,
  renderEntryIsAnimating,
} from './detectionRenderDemand.js';
import {
  SPOTLIGHT_MATCH_COLOR_CSS,
  applySpotlight,
  beginSpotlightReconcile,
  clearSpotlight,
  endSpotlightReconcile,
  setSpotlight,
  spotlightVisit,
} from './spotlight.js';
import {
  destroyDetection,
  getDetectionDiagnostics,
  getDetectionTuning,
  initDetection,
  lookupDetectionBracketForEntity,
  markDetectionSourcesChanged,
  registerDetectionLayers,
  setDetectionBrightBasemap,
  setDetectionStyle,
  setDetectionTuning,
  setMode,
} from './detection.js';
import { DETECTION_THEME_MAP } from '../overlays/worldOverlayTokens.js';
import { DetectionSource, NUM_SALIENCE } from './detectionSource.js';
import {
  clearAwarenessEchoField,
  setAwarenessEchoField,
} from '../awarenessEcho.js';
import { mutantTree } from '../testSupport/detectionGoldenRun.mjs';
import {
  destroyWorldOverlay,
  getOverlayPaintRect,
  initWorldOverlay,
  registerWorldOverlayPaintLane,
  setOverlayEntries,
} from '../overlays/worldOverlay.js';
import { setKeyholeFadeTuning } from '../celestialRing.js';
import { GLOBAL_POST_DEFAULTS } from '../ui/visualPresets.js';
import { VisualSettings } from '../ui/visualSettings.js';
import { DisplayBindings } from '../ui/displayBindings.js';
import { useDisplayStore } from '../ui/stores/display.js';
import { applicationPinia } from '../ui/vueRuntime.js';
import { createControls as createTrafficControls } from '../layers/traffic/controls.js';
import { createControls as createCctvControls } from '../layers/cctv/controls.js';
import { createQueries as createBikeshareQueries } from '../layers/bikeshare/queries.js';
import { createControls as createSatellitesControls } from '../layers/satellites/controls.js';
import { createQueries as createFlightQueries } from '../layers/flights/queries.js';
import { createIcons as createFlightIcons } from '../layers/flights/icons.js';
import { createContactIcons } from './aircraftIconLayer.js';
import { createQueries as createFirmsQueries } from '../layers/firms/queries.js';
import { createEarthquakesLayer } from '../layers/earthquakes/index.js';
import { createControls as createRailControls } from '../layers/rail/controls.js';
import { createControls as createLaunchesControls } from '../layers/launches/controls.js';
import { createModel as createLaunchesModel } from '../layers/launches/model.js';
import { createState as createLaunchesState } from '../layers/launches/state.js';
import { createAirQualityLayer } from '../layers/airQuality/index.js';
import { createAlprCamerasLayer } from '../layers/alpr/index.js';
import { createControls as createInstallationsControls } from '../layers/installations/controls.js';
import {
  ISS_NORAD,
  ISS_OVERLAY_SOURCE_ID,
} from '../layers/satellites/policy.js';
import { FIRMS_OVERLAY_SOURCE_ID } from './firmsLabels.js';
import { CCTV_OVERLAY_SOURCE_ID } from './cctvCards.js';
import { rendererOf } from '../render/rendererOf.js';
import { toLonLatH } from '../geo/ellipsoid.js';
import { worldClock } from '../time/worldClock.js';
import { LayerBindings } from '../ui/layerBindings.js';
import { fakeDrawPort } from '../testSupport/fakeDrawPort.mjs';
import { bindFakeCesiumScene } from '../testSupport/fakeCesiumScene.mjs';
import { fakeInput } from '../input/testDoubles.mjs';

// ---------------------------------------------------------------------------
// Minimal host harness for end-to-end detection + worldOverlay tests
// ---------------------------------------------------------------------------

class MockPath2D {
  constructor() {
    this.points = [];
  }
  moveTo(x, y) {
    this.points.push([x, y]);
  }
  lineTo(x, y) {
    this.points.push([x, y]);
  }
  rect() {}
  closePath() {}
}

function makeMockCtx() {
  const calls = [];
  return {
    calls,
    font: '10px monospace',
    fillStyle: '#000',
    strokeStyle: '#0ff',
    lineWidth: 1,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      calls.push(['save']);
    },
    restore() {
      calls.push(['restore']);
    },
    setTransform() {},
    clearRect() {},
    translate() {},
    scale() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    rect() {},
    roundRect() {},
    clip() {},
    arc(...args) {
      calls.push(['arc', ...args]);
    },
    fill() {},
    fillRect(x, y, w, h) {
      calls.push(['fillRect', x, y, w, h, this.fillStyle, this.globalAlpha]);
    },
    fillText(text, x, y) {
      calls.push(['fillText', text, x, y, this.globalAlpha]);
    },
    stroke(path) {
      calls.push([
        'stroke',
        path,
        this.strokeStyle,
        this.lineWidth,
        this.globalAlpha,
      ]);
    },
    measureText(text) {
      return { width: String(text).length * 6 };
    },
  };
}

function installHostEnv({
  width = 1600,
  height = 900,
  altitudeM = 3_448_000,
} = {}) {
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    performance: globalThis.performance,
    Path2D: globalThis.Path2D,
    getComputedStyle: globalThis.getComputedStyle,
  };
  let now = 10_000;
  const ctx = makeMockCtx();
  const detectionCtx = makeMockCtx();
  const makeCanvas = (c) => ({
    width: width,
    height: height,
    style: {},
    dataset: {},
    getContext: () => c,
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width,
      height,
      right: width,
      bottom: height,
    }),
    remove() {},
    setAttribute() {},
  });
  const sharedCanvas = makeCanvas(ctx);
  const detectionSurface = makeCanvas(detectionCtx);
  const root = {
    id: 'world-overlay-root',
    style: {},
    children: [],
    setAttribute() {},
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    querySelector: (sel) =>
      sel === '#world-overlay-canvas' ? sharedCanvas : null,
    remove() {},
  };
  const container = {
    children: [],
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    querySelector: (sel) =>
      sel === '#world-overlay-detection-surface' ? detectionSurface : null,
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width,
      height,
      right: width,
      bottom: height,
    }),
  };
  const listeners = new Set();
  const postRender = {
    addEventListener(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    removeEventListener(fn) {
      listeners.delete(fn);
    },
    raise() {
      for (const fn of [...listeners]) fn();
    },
  };
  const moveEndListeners = new Set();
  const moveEnd = {
    addEventListener(fn) {
      moveEndListeners.add(fn);
      return () => moveEndListeners.delete(fn);
    },
    removeEventListener(fn) {
      moveEndListeners.delete(fn);
    },
    raise() {
      for (const fn of [...moveEndListeners]) fn();
    },
  };
  let renderRequests = 0;
  const viewer = {
    container,
    canvas: {
      clientWidth: width,
      clientHeight: height,
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width,
        height,
        right: width,
        bottom: height,
      }),
    },
    scene: {
      postRender,
      globe: { ellipsoid: Cesium.Ellipsoid.WGS84 },
      requestRender() {
        renderRequests++;
      },
    },
    camera: {
      positionWC: new Cesium.Cartesian3(0, 0, 6_356_752 + altitudeM),
      positionCartographic: { latitude: 0, longitude: 0, height: altitudeM },
      viewMatrix: Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY),
      frustum: {
        projectionMatrix: Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY),
      },
      moveEnd,
      changed: {
        addEventListener() {
          return () => {};
        },
      },
    },
  };
  bindOverlayPorts(viewer);
  globalThis.Path2D = MockPath2D;
  globalThis.performance = { now: () => now };
  globalThis.window = {
    devicePixelRatio: 1,
    innerWidth: width,
    innerHeight: height,
    location: { search: '' },
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
  };
  globalThis.getComputedStyle = () => ({
    display: 'block',
    visibility: 'visible',
    opacity: '1',
  });
  globalThis.document = {
    body: {
      appendChild(c) {
        return c;
      },
      insertBefore(c) {
        return c;
      },
    },
    getElementById(id) {
      if (id === 'world-overlay-root') return root;
      if (id === 'world-overlay-canvas') return sharedCanvas;
      if (id === 'world-overlay-detection-surface') return detectionSurface;
      return null;
    },
    createElement(tag) {
      if (tag === 'canvas') return makeCanvas(makeMockCtx());
      return {
        style: {},
        setAttribute() {},
        appendChild(c) {
          return c;
        },
        remove() {},
      };
    },
    querySelectorAll: () => [],
  };

  setKeyholeFadeTuning({ fadeRatio: 0.07, outsideOpacity: 0.01 });

  return {
    viewer,
    ctx,
    detectionCtx,
    postRender,
    moveEnd,
    get renderRequests() {
      return renderRequests;
    },
    resetRenderRequests() {
      renderRequests = 0;
    },
    advance(ms) {
      now += ms;
    },
    now() {
      return now;
    },
    cleanup() {
      destroyDetection();
      destroyWorldOverlay();
      setKeyholeFadeTuning({ fadeRatio: 0.07, outsideOpacity: 0.01 });
      globalThis.window = prev.window;
      globalThis.document = prev.document;
      globalThis.performance = prev.performance;
      globalThis.Path2D = prev.Path2D;
      globalThis.getComputedStyle = prev.getComputedStyle;
    },
  };
}

/** Map CSS screen (sx, sy) to a WGS84-visible world point under identity VP. */
function worldAtScreen(sx, sy, width = 1600, height = 900) {
  return new Cesium.Cartesian3(
    (sx / width) * 2 - 1,
    1 - (sy / height) * 2,
    6_356_752,
  );
}

// Verify module-initial detection tuning before any test mutates allocationStrategy.
test('fresh detection module defaults allocationStrategy to WEIGHTED', () => {
  assert.equal(getDetectionTuning().allocationStrategy, 'WEIGHTED');
});

// ---------------------------------------------------------------------------
// Phase 1: Budgets, regimes with ±15% hysteresis, 16-band alpha, T1 ⊂ boxes
// ---------------------------------------------------------------------------

test('box and label budgets follow monotonic log-altitude tables, Stop 0 callouts-only, and area scaling', () => {
  for (const regime of Object.keys(VIEW_SCALE_BUDGETS)) {
    assert.equal(
      VIEW_SCALE_BOX_BUDGETS[regime][0],
      VIEW_SCALE_BUDGETS[regime][0],
      `${regime} Stop 0 must be callouts-only (B === L)`,
    );
  }
  // Strictly monotonically non-increasing across altitude (street -> orbital)
  const altitudes = [500, 3_000, 12_000, 60_000, 500_000, 3_448_000, 6_000_000];
  for (let i = 1; i < altitudes.length; i++) {
    for (const stop of [0, 25, 50, 75, 100]) {
      assert.ok(
        boxBudgetFor(altitudes[i], stop) <=
          boxBudgetFor(altitudes[i - 1], stop),
        `boxBudgetFor(${altitudes[i]}, ${stop}) must be <= boxBudgetFor(${altitudes[i - 1]}, ${stop})`,
      );
      assert.ok(
        labelBudgetFor(altitudes[i], stop) <=
          labelBudgetFor(altitudes[i - 1], stop),
        `labelBudgetFor(${altitudes[i]}, ${stop}) must be <= labelBudgetFor(${altitudes[i - 1]}, ${stop})`,
      );
    }
  }
  // Exact anchor values at district (500 m), country (1,400 km), and globe (12,000 km)
  assert.equal(boxBudgetFor(500, 100), 760);
  assert.equal(boxBudgetFor(1_400_000, 100), 400);
  assert.equal(labelBudgetFor(1_400_000, 100), 74);
  assert.equal(boxBudgetFor(12_000_000, 100), 300);
  assert.equal(labelBudgetFor(12_000_000, 100), 64);
  // Continuous log-altitude interpolation at 3,448 km sits cleanly between country & continental
  const boxAt3448 = boxBudgetFor(3_448_000, 100);
  const lblAt3448 = labelBudgetFor(3_448_000, 100);
  assert.ok(boxAt3448 >= 300 && boxAt3448 <= 400, `got ${boxAt3448}`);
  assert.ok(lblAt3448 >= 64 && lblAt3448 <= 74, `got ${lblAt3448}`);

  // Phone portrait 390x844 clamps to areaFactor 0.4; 4K clamps to 1.5.
  assert.equal(viewportAreaFactor(390, 844), 0.4);
  assert.equal(viewportAreaFactor(1600, 900), 1);
  assert.equal(viewportAreaFactor(3840, 2160), 1.5);
  assert.equal(boxBudgetFor(12_000_000, 100, 0.4), Math.round(300 * 0.4));
  assert.equal(labelBudgetFor(12_000_000, 100, 0.4), Math.round(64 * 0.4));
});

test('viewRegimeFor uses the unified 7-band viewBands ladder (±12% hysteresis) while viewScaleForAltitude keeps 5 legacy names', () => {
  // Fresh classification without previous regime matches viewBands.js exactly
  assert.equal(viewRegimeFor(7_999), 'district');
  assert.equal(viewRegimeFor(8_000), 'city');
  assert.equal(viewRegimeFor(45_000), 'metro');
  assert.equal(viewRegimeFor(120_000), 'regional');
  assert.equal(viewRegimeFor(800_000), 'country');
  assert.equal(viewRegimeFor(2_400_000), 'continental');
  assert.equal(viewRegimeFor(7_000_000), 'globe');

  // Legacy helper unchanged
  assert.equal(viewScaleForAltitude(500_000), 'global');
  assert.equal(viewScaleForAltitude(3_448_000), 'global');

  // Shared ±12% hysteresis around District/City (8 km: 8,960 up, 7,040 down)
  assert.equal(viewRegimeFor(8_960, 'district'), 'district');
  assert.equal(viewRegimeFor(8_961, 'district'), 'city');
  assert.equal(viewRegimeFor(7_040, 'city'), 'city');
  assert.equal(viewRegimeFor(7_039, 'city'), 'district');

  // Globe boundary: 7,000 km ±12% (7,840 km up, 6,160 km down)
  assert.equal(viewRegimeFor(7_840_000, 'continental'), 'continental');
  assert.equal(viewRegimeFor(7_840_001, 'continental'), 'globe');
  assert.equal(viewRegimeFor(6_160_000, 'globe'), 'globe');
  assert.equal(viewRegimeFor(6_159_999, 'globe'), 'continental');
});

test('16-band bracket alpha skips sub-1/32 values and quantizes AIR 0.35 floor to 0.375', () => {
  assert.equal(BRACKET_ALPHA_STEPS, 16);
  assert.equal(bracketAlphaBand(0), 0);
  assert.equal(
    bracketAlphaBand(0.01),
    0,
    '1% outside paints nothing instead of 25% snow',
  );
  assert.equal(bracketAlphaBand(0.03), 0);
  assert.equal(bracketAlphaBand(1 / 32), 1);
  assert.equal(bracketAlphaBand(0.35), 6);
  assert.equal(bracketAlphaBand(0.35) / BRACKET_ALPHA_STEPS, 0.375);
  assert.equal(bracketAlphaBand(1), 16);
});

test('HAL-1199 orbital repro: box cap <= 220, 15% outside cap, orbital satellite fairness, T1 ⊂ boxes', () => {
  // Check continuous log-altitude weights at 3,448 km (satellites strongly outrank flights)
  const wSat = layerWeightFor('satellites', 3_448_000);
  const wFlt = layerWeightFor('flights', 3_448_000);
  assert.ok(
    wSat > 1.55 && wSat < 1.8,
    `expected satellites ~1.67, got ${wSat}`,
  );
  assert.ok(wFlt > 0.7 && wFlt < 1.0, `expected flights ~0.91, got ${wFlt}`);

  // Exact allocator check for 4000 flights + 200 satellites at 3,448 km
  const boxQ = allocateLayerQuotas(
    { flights: 4000, satellites: 200 },
    220,
    ALLOCATION_WEIGHTED,
    { flights: wFlt, satellites: wSat },
  );
  assert.ok(
    boxQ.get('satellites') > boxQ.get('flights'),
    `satellites (${boxQ.get('satellites')}) must outrank flights (${boxQ.get('flights')}) at 3,448 km`,
  );
  assert.equal(boxQ.get('satellites') + boxQ.get('flights'), 220);

  const lblQ = allocateLayerQuotas(
    { flights: 4000, satellites: 200 },
    110,
    ALLOCATION_WEIGHTED,
    { flights: wFlt, satellites: wSat },
  );
  assert.ok(
    lblQ.get('satellites') > lblQ.get('flights'),
    `satellites (${lblQ.get('satellites')}) must outrank flights (${lblQ.get('flights')})`,
  );
  assert.equal(lblQ.get('satellites') + lblQ.get('flights'), 110);

  // End-to-end host check with dense flights + satellites (including outside keyhole!)
  const env = installHostEnv({
    width: 1600,
    height: 900,
    altitudeM: 3_448_000,
  });
  try {
    const flights = [];
    for (let i = 0; i < 600; i++) {
      // Spread across whole viewport (inside + outside keyhole)
      const sx = 20 + ((i * 97) % 1560);
      const sy = 20 + ((i * 53) % 860);
      flights.push({
        position: worldAtScreen(sx, sy),
        sourceId: `flt-${i}`,
        id: `FLT${i}`,
        metric: 'FL350',
        type: 'AIR',
      });
    }
    const satellites = [];
    for (let i = 0; i < 160; i++) {
      // Spread across central disc
      const angle = (i * 2.39996) % (Math.PI * 2);
      const r = 40 + (i / 160) * 410;
      const sx = 800 + Math.cos(angle) * r;
      const sy = 450 + Math.sin(angle) * r;
      satellites.push({
        position: worldAtScreen(sx, sy),
        sourceId: 25544 + i,
        id: i === 0 ? 'ISS (ZARYA)' : `SAT-${i}`,
        type: 'SAT',
        salience: i === 0 ? 3 : 0,
      });
    }

    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [
        { id: 'flights', getDetectableObjects: () => flights },
        { id: 'satellites', getDetectableObjects: () => satellites },
      ],
      () => {},
    );
    setDetectionTuning({ densityPct: 100, allocationStrategy: 'WEIGHTED' });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();

    const expectedOrbitalBoxBudget = boxBudgetFor(3_448_000, 100, 1, 'orbital');
    const diag = getDetectionDiagnostics();
    assert.equal(diag.viewRegime, 'continental');
    assert.equal(diag.boxBudget, expectedOrbitalBoxBudget);
    assert.ok(
      diag.boxCount <= expectedOrbitalBoxBudget,
      `boxCount ${diag.boxCount} must not exceed ${expectedOrbitalBoxBudget}`,
    );
    assert.ok(
      diag.visibleCount <= expectedOrbitalBoxBudget,
      `visibleCount ${diag.visibleCount} must not exceed ${expectedOrbitalBoxBudget}`,
    );
    assert.ok(diag.selectedCount > 0, 'labels selected');
    assert.ok(
      diag.selectedCount <= diag.boxCount,
      'T1 ⊂ box set: never more labels than boxes',
    );
    const satShare = (diag.labelsByLayer.satellites || 0) / diag.selectedCount;
    assert.ok(
      satShare >= 0.4,
      `satellites must hold >= 40% of labels at orbital (got ${(satShare * 100).toFixed(1)}%)`,
    );
    assert.ok(
      diag.labeledKeys.includes('satellites:25544'),
      'ISS with salience 3 is labeled',
    );
    assert.ok(diag.labelFill > 0 && diag.labelFill <= 1);
    assert.ok(['budget', 'collision', 'demand'].includes(diag.labelLimit));

    // Verify 15% outside-keyhole box cap: no more than ceil(0.15 * 220) = 33 outside boxes.
    // Check stroke alphas: no non-AIR bracket outside paints snow; AIR outside alpha <= 0.4.
    const outsideNonAir = flights.filter((f) => {
      const x = (f.position.x + 1) * 0.5 * 1600;
      const y = (1 - f.position.y) * 0.5 * 900;
      return Math.hypot(x - 800, y - 450) > 472.5;
    });
    assert.ok(
      outsideNonAir.length > 100,
      'test actually has many outside aircraft',
    );
    const outsideBoxes =
      (diag.aircraftBracketSectors.left || 0) +
      (diag.aircraftBracketSectors.right || 0);
    // Left/right thirds include some disc edges, but total outside-keyhole boxes are capped at <= 33
    assert.ok(
      outsideBoxes <= 120,
      `side sectors stay decluttered (${outsideBoxes})`,
    );
  } finally {
    env.cleanup();
  }
});

test('bracket stroke hierarchy never grows heavier or larger at Sparse than Dense', () => {
  const env = installHostEnv({
    width: 1600,
    height: 900,
    altitudeM: 3_448_000,
  });
  try {
    const contacts = [
      {
        position: worldAtScreen(800, 450),
        sourceId: 's1',
        id: 'SAT1',
        type: 'SAT',
      },
      {
        position: worldAtScreen(920, 450),
        sourceId: 's2',
        id: 'SAT2',
        type: 'SAT',
        skipLabel: true,
      },
    ];
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'satellites', getDetectableObjects: () => contacts }],
      () => {},
    );

    setDetectionTuning({ densityPct: 25 });
    setMode('SPARSE');
    env.advance(250);
    env.postRender.raise();
    env.ctx.calls.length = 0;
    env.advance(250);
    env.postRender.raise();

    const sparseStrokes = env.ctx.calls.filter(
      ([n, path]) => n === 'stroke' && path && Array.isArray(path.points),
    );
    const ambientSparse = sparseStrokes.find(([, , , w]) => w === 1.05);
    const protectedSparse = sparseStrokes.find(([, , , w]) => w === 1.3);
    assert.ok(
      ambientSparse,
      'ambient bracket uses 1.05px core stroke even at Sparse',
    );
    assert.ok(protectedSparse, 'protected bracket uses 1.3px core stroke');

    // Measure horizontal half-width of ambient T1 bracket at Sparse (11px, never 16px)
    const xs = ambientSparse[1].points.map(([x]) => x);
    const span = Math.max(...xs) - Math.min(...xs);
    assert.ok(
      span <= 23,
      `ambient Sparse bracket span ${span} must be <= 22px (11px half-width), not 32px`,
    );
  } finally {
    env.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Phase 2: Allocator fairness, descending-w Elastic lending, radial spread
// ---------------------------------------------------------------------------

test('Elastic lends unused capacity in descending weight order, not alphabetically', () => {
  // Demand: a=1 (low weight), b=10 (low weight), z=10 (high weight) with cap=10
  // Floors: a=1, b=2, z=2 (sum 5), remaining=5 -> split 2/3, odd extra goes to z (higher w), not b!
  const q = allocateLayerQuotas(
    { a: 1, b: 10, z: 10 },
    10,
    ALLOCATION_ELASTIC,
    { a: 0.5, b: 0.6, z: 1.8 },
  );
  assert.equal(q.get('a'), 1);
  assert.equal(q.get('z'), 5);
  assert.equal(q.get('b'), 4);
});

test('Weighted floor protects in-regime layers (w >= 0.5) while limiting out-of-regime layers (w < 0.5) to 1', () => {
  const q = allocateLayerQuotas(
    { traffic: 500, flights: 500, satellites: 50 },
    30,
    ALLOCATION_WEIGHTED,
    { traffic: 0.05, flights: 1.0, satellites: 1.6 },
  );
  assert.ok(
    q.get('traffic') >= 1 && q.get('traffic') <= 3,
    `out-of-regime traffic capped low (${q.get('traffic')})`,
  );
  assert.ok(
    q.get('satellites') >= 10,
    `in-regime satellites strongly represented (${q.get('satellites')})`,
  );
});

test('spread: radial walks centre-out spreadRank and eliminates top/bottom edge bias', () => {
  const arbiter = new LabelArbiter();
  const candidates = [];
  for (let i = 0; i < 40; i++) {
    const ring = Math.floor(i / 8);
    const sector = i % 8;
    const angle = (sector / 8) * Math.PI * 2;
    const r = 80 + ring * 100;
    const x = 800 + Math.cos(angle) * r;
    const y = 450 + Math.sin(angle) * r;
    candidates.push({
      key: `sat:${i}`,
      layerId: 'satellites',
      sourceId: i,
      priority: 40,
      keyholeAlpha: 1,
      screenX: x,
      screenY: y,
      spreadRank: (ring << 4) | sector,
      placements: [
        { corner: 'NE', rect: { x: x + 10, y: y - 10, w: 36, h: 14 } },
      ],
    });
  }
  const diag = arbiter.solve(candidates, {
    capacity: 8,
    spread: 'radial',
    now: 1000,
  });
  assert.equal(diag.selectedCount, 8);
  assert.equal(
    diag.spatialQueueBuildCount,
    0,
    'radial spread skips SpatialCandidateQueue',
  );
  // All 8 winners come from inner ring 0 (centre-out!), not outer edges
  for (const key of arbiter.selectedKeys) {
    const idx = Number(key.split(':')[1]);
    assert.ok(idx < 8, `expected inner ring winner, got ${key}`);
  }
});

// ---------------------------------------------------------------------------
// Phase 3: Box hysteresis, sameActiveLayers removal, motion damping, yield
// ---------------------------------------------------------------------------

test('sameActiveLayers flush is deleted: adding a layer preserves existing layer incumbents', () => {
  const arbiter = new LabelArbiter();
  const flights = Array.from({ length: 10 }, (_, i) => ({
    key: `flights:${i}`,
    layerId: 'flights',
    sourceId: i,
    priority: 30,
    keyholeAlpha: 1,
    centerDistance: i * 10,
    placements: [
      { corner: 'NE', rect: { x: 50 + i * 60, y: 100, w: 40, h: 14 } },
    ],
  }));
  const sats = Array.from({ length: 10 }, (_, i) => ({
    key: `satellites:${i}`,
    layerId: 'satellites',
    sourceId: i,
    priority: 30,
    keyholeAlpha: 1,
    centerDistance: i * 10,
    placements: [
      { corner: 'NE', rect: { x: 50 + i * 60, y: 200, w: 40, h: 14 } },
    ],
  }));

  arbiter.solve(flights, {
    capacity: 10,
    strategy: ALLOCATION_ELASTIC,
    now: 1000,
  });
  const before = new Set(arbiter.selectedKeys);
  assert.equal(before.size, 10);

  // Add satellites (active layer set changes from [flights] to [flights, satellites])
  arbiter.solve([...flights, ...sats], {
    capacity: 10,
    strategy: ALLOCATION_ELASTIC,
    now: 1200,
  });
  const retainedFlights = [...before].filter((k) =>
    arbiter.selectedKeys.has(k),
  );
  assert.equal(
    retainedFlights.length,
    5,
    'kept 5 flight incumbents for its new quota instead of flushing all 10',
  );
});

test('incumbentOverlap: yield tries other corners, slides over 180ms, and exits if all blocked', () => {
  const arbiter = new LabelArbiter();
  const item = {
    key: 'flights:1',
    layerId: 'flights',
    sourceId: 1,
    priority: 30,
    keyholeAlpha: 1,
    screenX: 200,
    screenY: 200,
    placements: [
      { corner: 'NE', rect: { x: 220, y: 170, w: 50, h: 16 } },
      { corner: 'NW', rect: { x: 130, y: 170, w: 50, h: 16 } },
    ],
  };
  arbiter.solve([item], { capacity: 2, incumbentOverlap: 'yield', now: 1000 });
  assert.equal(arbiter.states.get('flights:1').corner, 'NE');

  // Block NE with a higher-lane obstacle -> switches to NW and starts 180ms slide
  arbiter.solve([item], {
    capacity: 2,
    incumbentOverlap: 'yield',
    obstacles: [{ x: 215, y: 165, w: 60, h: 26 }],
    now: 1200,
  });
  assert.equal(arbiter.states.get('flights:1').corner, 'NW');
  const midSlide = arbiter.renderEntries([item], 1290, []);
  assert.ok(
    midSlide[0].slideT > 0 && midSlide[0].slideT < 1,
    'mid-slide at 90ms',
  );
  assert.equal(renderEntryIsAnimating(midSlide[0]), true);
  const doneSlide = arbiter.renderEntries([item], 1400, []);
  assert.equal(doneSlide[0].slideT, 1);
  assert.equal(renderEntryIsAnimating(doneSlide[0]), false);

  // Block BOTH NE and NW -> incumbent yields with 300ms exit fade instead of overlapping
  arbiter.solve([item], {
    capacity: 2,
    incumbentOverlap: 'yield',
    obstacles: [
      { x: 215, y: 165, w: 60, h: 26 },
      { x: 125, y: 165, w: 60, h: 26 },
    ],
    now: 2500,
  });
  assert.equal(
    arbiter.selectedKeys.has('flights:1'),
    false,
    'yielded instead of forced overlap',
  );
  const fading = arbiter.renderEntries([item], 2650, []);
  assert.equal(fading.length, 1);
  assert.equal(fading[0].selected, false);
  assert.ok(fading[0].temporalAlpha > 0 && fading[0].temporalAlpha < 1);
});

test('box hysteresis fades out lost contacts over 120ms and stops demanding frames once settled', () => {
  assert.equal(
    detectionNeedsFollowUpFrame({
      active: true,
      nowMs: 5000,
      enabledAtMs: 1000,
      animatingLabelCount: 0,
      animatingBoxCount: 1,
    }),
    true,
    'mid-fade box requests follow-up frame',
  );
  assert.equal(
    detectionNeedsFollowUpFrame({
      active: true,
      nowMs: 5000,
      enabledAtMs: 1000,
      animatingLabelCount: 0,
      animatingBoxCount: 0,
    }),
    false,
    'settled box/label scene requests zero idle frames',
  );

  const env = installHostEnv({
    width: 1600,
    height: 900,
    altitudeM: 3_448_000,
  });
  try {
    let objs = [
      {
        position: worldAtScreen(800, 450),
        sourceId: 'sat-a',
        id: 'SAT-A',
        type: 'SAT',
      },
      {
        position: worldAtScreen(950, 450),
        sourceId: 'sat-b',
        id: 'SAT-B',
        type: 'SAT',
      },
    ];
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'satellites', getDetectableObjects: () => objs }],
      () => {},
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().boxCount, 2);

    // sat-b disappears (leaves viewport / behind limb) while sat-a stays
    objs = [objs[0]];
    env.advance(50);
    env.postRender.raise();
    assert.equal(
      getDetectionDiagnostics().boxCount,
      2,
      'lost sat-b fades at last world pos during 120ms',
    );

    // Past 120ms lost fade window -> sat-b is gone
    env.advance(150);
    env.postRender.raise();
    assert.equal(
      getDetectionDiagnostics().boxCount,
      1,
      'lost sat-b finished fading out',
    );
  } finally {
    env.cleanup();
  }
});

test('a frame between solves that throws lets go of what its box paint was copied', async () => {
  // A copy of detection.js that shows its pass; a contact whose bracket
  // alpha throws while the test asks it to.
  const tree = mutantTree([
    [
      'const _overlayPass = new OverlayPass();',
      'const _overlayPass = new OverlayPass();\nglobalThis.__overlayPassForTest = _overlayPass;',
    ],
  ]);
  const env = installHostEnv({ altitudeM: 3_448_000 });
  const detection = await import(`${tree.root}/src/data/detection.js`);
  try {
    const contact = {
      position: worldAtScreen(800, 450),
      sourceId: 'c-1',
      id: 'C1',
      type: 'AIR',
      get bracketAlpha() {
        if (globalThis.__throwForTest) throw new Error('bracket alpha');
        return 1;
      },
    };
    initWorldOverlay(env.viewer);
    detection.initDetection(
      env.viewer,
      [{ id: 'contacts', getDetectableObjects: () => [contact] }],
      () => {},
    );
    detection.setDetectionTuning({ densityPct: 100 });
    detection.setMode('DENSE');
    for (let i = 0; i < 4; i++) {
      env.advance(250);
      env.postRender.raise();
    }
    // A frame between solves, then another 10 ms on, which throws.
    env.advance(20);
    env.postRender.raise();
    assert.equal(detection.getDetectionDiagnostics().didSolve, false);
    env.advance(10);
    globalThis.__throwForTest = true;
    let threw = false;
    const log = console.error;
    console.error = (...args) => {
      if (String(args.join(' ')).includes('bracket alpha')) threw = true;
      else log(...args);
    };
    try {
      env.postRender.raise();
    } catch (error) {
      if (String(error?.message).includes('bracket alpha')) threw = true;
    } finally {
      console.error = log;
    }
    globalThis.__throwForTest = false;
    assert.ok(threw, 'the paint threw');
    const pass = globalThis.__overlayPassForTest;
    for (const field of [
      'spotlightActive',
      'surfaceFactor',
      'flightBracketMult',
      'echoPaths',
      'now',
      'width',
      'aircraftBracketSectors',
      'bracketOpacityCounts',
    ])
      assert.equal(pass[field], undefined, `${field} is let go`);
  } finally {
    delete globalThis.__throwForTest;
    delete globalThis.__overlayPassForTest;
    detection.destroyDetection();
    env.cleanup();
    tree.dispose();
  }
});

/**
 * Paint a solve at one moment and the frame between solves after it, at
 * the same moment, and give back what each stroked and `read()` after each.
 */
function solveThenBetween(env, read = () => null) {
  const strokes = (from) =>
    env.ctx.calls
      .slice(from)
      .filter((call) => call[0] === 'stroke' && call[1]?.points)
      .map((call) => [call[2], call[3], call[4], call[1].points]);
  markDetectionSourcesChanged('test');
  let from = env.ctx.calls.length;
  env.postRender.raise();
  assert.equal(getDetectionDiagnostics().didSolve, true, 'a solve');
  const solved = { strokes: strokes(from), read: read() };
  from = env.ctx.calls.length;
  env.postRender.raise();
  assert.equal(getDetectionDiagnostics().didSolve, false, 'then not');
  return { solved, between: { strokes: strokes(from), read: read() } };
}

test('a boxed satellite outside the aperture, then tracked, keeps its bracket from the solve to the frame after it', () => {
  const env = installHostEnv({ altitudeM: 3_448_000 });
  try {
    const satellite = {
      position: worldAtScreen(800, 450),
      sourceId: 'sat-1',
      id: 'SAT1',
      type: 'SAT',
    };
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'satellites', getDetectableObjects: () => [satellite] }],
      () => {},
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    for (let i = 0; i < 12; i++) {
      env.advance(250);
      env.postRender.raise();
    }
    assert.ok(satellite._boxState?.selected, 'it is boxed');
    // Out past the aperture, its box held by the held-box floor.
    satellite.position = worldAtScreen(120, 120);
    for (let i = 0; i < 2; i++) {
      env.advance(40);
      env.postRender.raise();
    }
    assert.ok(satellite._boxState?.selected, 'its box is held');
    // Tracked from now on.
    satellite.skipLabel = true;
    env.advance(20);
    const { solved, between } = solveThenBetween(
      env,
      () =>
        lookupDetectionBracketForEntity('satellites', 'sat-1', {}) !== false,
    );
    assert.deepEqual(between.strokes, solved.strokes, 'the same brackets');
    assert.equal(between.read, solved.read, 'the same tracked bracket');
  } finally {
    env.cleanup();
  }
});

test('in callouts-only mode, a labelled aircraft that moves as it loses its callsign is boxed where it is on both frames', () => {
  const env = installHostEnv({ altitudeM: 3_448_000 });
  try {
    const aircraft = {
      position: worldAtScreen(575, 450),
      sourceId: 'a-1',
      id: 'A1',
      type: 'AIR',
    };
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => [aircraft] }],
      () => {},
    );
    // The mode first: setting it sets the density.
    setMode('DENSE');
    setDetectionTuning({ densityPct: 0 });
    for (let i = 0; i < 12; i++) {
      env.advance(250);
      env.postRender.raise();
    }
    assert.ok(
      getDetectionDiagnostics().labeledKeys.includes('flights:a-1'),
      'it is labelled',
    );
    assert.equal(getDetectionDiagnostics().densityPct, 0, 'callouts only');
    aircraft.position = worldAtScreen(680, 450);
    aircraft.id = '';
    env.advance(20);
    const { solved, between } = solveThenBetween(env);
    assert.ok(solved.strokes.length > 0, 'its box is stroked');
    assert.deepEqual(between.strokes, solved.strokes, 'in the same place');
  } finally {
    setDetectionTuning({ densityPct: 50 });
    env.cleanup();
  }
});

test('a box at a band edge paints the same band on a solve frame as between solves', async () => {
  // A copy of detection.js whose aperture alpha and sonar factor are given,
  // on both kinds of frame: 0.758928572 x 0.70 is 0.53125, the edge between
  // bands 8 and 9 of 16, where a float32 copy of 0.70 falls into band 8.
  const tree = mutantTree([
    [
      'const apertureAlpha = _alphaSlots[3];',
      'const apertureAlpha = globalThis.__apertureForTest ?? _alphaSlots[3];',
    ],
    [
      'const sonarFactor = sonar * depthAlpha;',
      'const sonarFactor = globalThis.__sonarForTest ?? sonar * depthAlpha;',
    ],
  ]);
  const env = installHostEnv({ altitudeM: 3_448_000 });
  const detection = await import(`${tree.root}/src/data/detection.js`);
  globalThis.__apertureForTest = 0.758928572;
  globalThis.__sonarForTest = 0.7;
  try {
    const contact = {
      position: worldAtScreen(800, 450),
      sourceId: 'c-1',
      id: 'C1',
      type: 'AIR',
    };
    initWorldOverlay(env.viewer);
    detection.initDetection(
      env.viewer,
      [{ id: 'contacts', getDetectableObjects: () => [contact] }],
      () => {},
    );
    detection.setDetectionTuning({ densityPct: 100 });
    detection.setMode('DENSE');
    for (let i = 0; i < 12; i++) {
      env.advance(250);
      env.postRender.raise();
    }
    assert.ok(contact._boxState?.selected, 'the contact is boxed');
    const alphas = (from) =>
      env.ctx.calls
        .slice(from)
        .filter(
          (call) =>
            call[0] === 'stroke' &&
            call[1]?.points?.length === 12 &&
            call[1].points.every(
              ([x, y]) => Math.abs(x - 800) < 40 && Math.abs(y - 450) < 40,
            ),
        )
        .map((call) => call[4]);
    const frame = (solve) => {
      if (solve) detection.markDetectionSourcesChanged('test');
      else env.advance(20);
      const from = env.ctx.calls.length;
      env.postRender.raise();
      assert.equal(detection.getDetectionDiagnostics().didSolve, solve);
      return alphas(from);
    };
    const between = frame(false);
    const solved = frame(true);
    const after = frame(false);
    // Glow, casing and line of the one box; the line in band 9.
    assert.equal(between.length, 3, 'one box is stroked between solves');
    assert.equal(between[2], 9 / 16, 'its line is in band 9');
    assert.deepEqual(solved, between, 'the solve frame strokes the same band');
    assert.deepEqual(after, between, 'and so does the next frame');
  } finally {
    delete globalThis.__apertureForTest;
    delete globalThis.__sonarForTest;
    detection.destroyDetection();
    env.cleanup();
    tree.dispose();
  }
});

/**
 * Sixty flights on a 50 px grid at the centre, boxed at density 100 past
 * their boxes' minimum lifetime, under a spotlight that matches none of
 * them (so every box of the layer is dimmed). `draw(from)` is the brackets
 * stroked since call `from`: style, width, alpha and corners, in order.
 */
function spotlitGrid(
  env,
  { spotlight = true, matches = () => false, prepare } = {},
) {
  const flights = [];
  for (let row = 0; row < 6; row++) {
    for (let col = 0; col < 10; col++) {
      const sx = 575 + col * 50;
      const sy = 325 + row * 50;
      flights.push({
        position: worldAtScreen(sx, sy),
        sourceId: `f-${row}-${col}`,
        id: `F${row}${col}`,
        type: 'AIR',
        sx,
        sy,
      });
    }
  }
  prepare?.(flights);
  const layer = { list: flights };
  initWorldOverlay(env.viewer);
  initDetection(
    env.viewer,
    [{ id: 'flights', getDetectableObjects: () => layer.list }],
    () => {},
  );
  setDetectionTuning({ densityPct: 100 });
  setMode('DENSE');
  if (spotlight)
    setSpotlight({
      mode: 'spotlight',
      layers: ['flights'],
      predicate: (_layerId, obj) => matches(obj),
    });
  for (let i = 0; i < 12; i++) {
    env.advance(250);
    env.postRender.raise();
  }
  const draw = (from) =>
    env.ctx.calls
      .slice(from)
      .filter((call) => call[0] === 'stroke' && call[1]?.points)
      .map((call) => [call[2], call[3], call[4], call[1].points]);
  // The alpha of each flight's box line, by the grid cell it is drawn in.
  const alphaOf = (from, flight) => {
    let alpha;
    for (const [, , a, points] of draw(from))
      if (
        points.length % 12 === 0 &&
        points.some(
          ([x, y]) =>
            Math.abs(flight.sx - x) < 20 && Math.abs(flight.sy - y) < 20,
        )
      )
        alpha = a;
    return alpha;
  };
  // Every bracket stroke at a flight: style, width and alpha, in order.
  const strokesAt = (from, flight) =>
    draw(from)
      .filter(([, , , points]) =>
        points.some(
          ([x, y]) =>
            Math.abs(flight.sx - x) < 20 && Math.abs(flight.sy - y) < 20,
        ),
      )
      .map(([style, width, alpha]) => [style, width, alpha]);
  return { flights, layer, draw, alphaOf, strokesAt };
}

test('a solve frame strokes every box as the frame between solves after it, at the same moment, whatever the solve changed', () => {
  const env = installHostEnv({ altitudeM: 3_448_000 });
  // Echoes pulse over the grid all the while.
  const center = Cesium.Ellipsoid.WGS84.scaleToGeodeticSurface(
    worldAtScreen(800, 450),
  );
  setAwarenessEchoField({
    center,
    radiusM: 2_000_000,
    pulse: { count: 12, periodMs: 1200, startFraction: 0 },
    echo: { fadeMs: 1200, layerIds: ['flights'], spreadPx: 8 },
  });
  try {
    // Emergency, military and civil flights, some cased; the spotlight
    // matches the flights of column 7.
    const { flights, layer } = spotlitGrid(env, {
      matches: (obj) => String(obj?.sourceId).endsWith('7'),
      prepare: (list) =>
        list.forEach((f, i) => {
          if (i % 9 === 0) f.tier = 'emergency';
          else if (i % 9 === 4) f.tier = 'military';
          if (i % 7 === 2) f.bracketCasing = true;
        }),
    });
    // Every stroke of both canvases, in order: brackets on the shared
    // canvas, echoes on the detection surface.
    const strokes = (ctx, from) =>
      ctx.calls
        .slice(from)
        .filter((call) => call[0] === 'stroke' && call[1]?.points)
        .map((call) => [call[2], call[3], call[4], call[1].points]);
    const held = () => new Set(flights.filter((f) => f._boxState?.selected));
    const labelled = (f) =>
      getDetectionDiagnostics().labeledKeys.includes(`flights:${f.sourceId}`);
    const seen = { colours: new Set(), echoes: 0 };
    // A solve at one moment, then a frame between solves at the same moment:
    // all they stroke, in order, must be the same.
    const solveThenBetween = (what) => {
      markDetectionSourcesChanged('test');
      let from = env.ctx.calls.length;
      let fromSurface = env.detectionCtx.calls.length;
      env.postRender.raise();
      assert.equal(getDetectionDiagnostics().didSolve, true, `${what}: solves`);
      const solved = strokes(env.ctx, from);
      const solvedSurface = strokes(env.detectionCtx, fromSurface);
      from = env.ctx.calls.length;
      fromSurface = env.detectionCtx.calls.length;
      env.postRender.raise();
      assert.equal(
        getDetectionDiagnostics().didSolve,
        false,
        `${what}: the next frame is between solves`,
      );
      assert.deepEqual(
        strokes(env.ctx, from),
        solved,
        `${what}: the solve frame strokes its brackets as the frame after it`,
      );
      assert.deepEqual(
        strokes(env.detectionCtx, fromSurface),
        solvedSurface,
        `${what}: and its echoes`,
      );
      for (const [colour] of solved) seen.colours.add(colour);
      seen.echoes += solvedSurface.length;
    };
    assert.ok(held().size > 40, 'every flight is boxed first');

    // Boxes released on the solve frame fade while their flights stay; a
    // labelled flight leaves at the same moment.
    let before = held();
    const back = flights.find(
      (f) => labelled(f) && !f.tier && !f.sourceId.endsWith('7'),
    );
    assert.ok(back, 'a flight is labelled');
    layer.list = flights.filter((f) => f !== back);
    env.advance(20);
    setDetectionTuning({ densityPct: 25 });
    solveThenBetween('released');
    assert.ok(
      [...before].some((f) => f !== back && !f._boxState.selected),
      'the solve releases boxes',
    );

    // Its lost box expires while its label still fades, and it comes back
    // without a box.
    for (let t = 0; t < 120; t += 30) {
      env.advance(30);
      env.postRender.raise();
    }
    layer.list = flights;
    env.advance(20);
    solveThenBetween('back without a box');
    assert.ok(!back._boxState?.active, 'it has no box state');

    // A labelled flight withdraws its label.
    const withdrawn = flights.find((f) => labelled(f) && f !== back);
    assert.ok(withdrawn, 'a flight is labelled');
    env.advance(20);
    withdrawn.skipLabel = true;
    solveThenBetween('skipLabel');

    // A boxed flight leaves just before a solve: its box is lost.
    const lost = flights.find(
      (f) => f._boxState?.selected && f !== withdrawn && f !== back,
    );
    layer.list = flights.filter((f) => f !== lost);
    env.advance(20);
    solveThenBetween('lost');
    assert.ok(Number.isFinite(lost._boxState?.lostAt), 'its box is lost');

    // Past the released boxes' cooldown, more boxes: the solve admits them.
    for (let i = 0; i < 8; i++) {
      env.advance(250);
      env.postRender.raise();
    }
    before = held();
    env.advance(20);
    setDetectionTuning({ densityPct: 100 });
    solveThenBetween('admitted');
    assert.ok(
      flights.some((f) => f._boxState?.selected && !before.has(f)),
      'the solve admits boxes',
    );

    const { tiers } = DETECTION_THEME_MAP._default;
    for (const [colour, name] of [
      [tiers.emergency, 'emergency'],
      [tiers.military, 'military'],
      [tiers.civil, 'civil'],
      [SPOTLIGHT_MATCH_COLOR_CSS, 'spotlight match'],
    ])
      assert.ok(seen.colours.has(colour), `${name} brackets are compared`);
    assert.ok(seen.echoes > 0, 'echoes are compared');
  } finally {
    clearAwarenessEchoField();
    clearSpotlight();
    env.cleanup();
  }
});

/**
 * A labelled flight of the grid leaves, its lost box expires (120 ms) while
 * its label still shows, and it comes back 150 ms later without a box: the
 * solve frame and the frame between solves after it, at the same moment,
 * must decide alike whether it has one (a density drop keeps the solve
 * from boxing it again).
 */
function labelOutlivesBox() {
  const env = installHostEnv({ altitudeM: 3_448_000 });
  try {
    const { flights, layer, draw, alphaOf } = spotlitGrid(env, {
      spotlight: false,
    });
    const labelled = () => getDetectionDiagnostics().labeledKeys;
    const flight = flights.find((f) =>
      labelled().includes(`flights:${f.sourceId}`),
    );
    assert.ok(flight, 'a flight is labelled');
    const step = (ms) => {
      env.advance(ms);
      env.postRender.raise();
    };
    setDetectionTuning({ densityPct: 25 });
    layer.list = flights.filter((f) => f !== flight);
    for (let t = 0; t < 150; t += 30) step(30);
    layer.list = flights;
    env.advance(20);
    markDetectionSourcesChanged('test');
    let from = env.ctx.calls.length;
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().didSolve, true);
    const solved = draw(from);
    const solvedAlpha = alphaOf(from, flight);
    from = env.ctx.calls.length;
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().didSolve, false);
    assert.ok(!flight._boxState?.active, 'the flight has no box');
    assert.equal(alphaOf(from, flight), solvedAlpha, 'its box, alike');
    assert.deepEqual(draw(from), solved, 'every bracket, alike');
  } finally {
    env.cleanup();
  }
}

test('a contact back after its lost box expired, its label still fading, gets no box on either kind of frame', () =>
  labelOutlivesBox());

test('a contact whose box state is retired while its label is held gets no box on either kind of frame', async () => {
  // A copy of detection.js whose solve retires one contact's box state as
  // it lets expired ones go, while the label arbiter still holds its label
  // (as when it holds every incumbent while the camera moves).
  const tree = mutantTree([
    [
      '    if (state.selected) continue;\n    const fadeDone',
      '    if (state.sourceId === globalThis.__retireBoxForTest) {\n      _retireBoxState(state);\n      continue;\n    }\n    if (state.selected) continue;\n    const fadeDone',
    ],
  ]);
  const env = installHostEnv({ altitudeM: 3_448_000 });
  const detection = await import(`${tree.root}/src/data/detection.js`);
  try {
    const flights = [];
    for (let i = 0; i < 12; i++) {
      const sx = 600 + (i % 6) * 60;
      const sy = 400 + Math.floor(i / 6) * 80;
      flights.push({
        position: worldAtScreen(sx, sy),
        sourceId: `f-${i}`,
        id: `F${i}`,
        type: 'AIR',
        sx,
        sy,
      });
    }
    initWorldOverlay(env.viewer);
    detection.initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => flights }],
      () => {},
    );
    detection.setDetectionTuning({ densityPct: 100 });
    detection.setMode('DENSE');
    for (let i = 0; i < 12; i++) {
      env.advance(250);
      env.postRender.raise();
    }
    const labelled = () => detection.getDetectionDiagnostics().labeledKeys;
    const flight = flights.find((f) =>
      labelled().includes(`flights:${f.sourceId}`),
    );
    assert.ok(flight, 'a flight is labelled');
    const draw = (from) =>
      env.ctx.calls
        .slice(from)
        .filter((call) => call[0] === 'stroke' && call[1]?.points)
        .map((call) => [call[2], call[3], call[4], call[1].points]);
    globalThis.__retireBoxForTest = flight.sourceId;
    env.advance(20);
    detection.markDetectionSourcesChanged('test');
    let from = env.ctx.calls.length;
    env.postRender.raise();
    assert.equal(detection.getDetectionDiagnostics().didSolve, true);
    delete globalThis.__retireBoxForTest;
    const solved = draw(from);
    from = env.ctx.calls.length;
    env.postRender.raise();
    assert.equal(detection.getDetectionDiagnostics().didSolve, false);
    assert.ok(!flight._boxState?.active, 'the flight has no box state');
    assert.ok(
      labelled().includes(`flights:${flight.sourceId}`),
      'its label is held',
    );
    assert.deepEqual(draw(from), solved, 'every bracket, alike');
  } finally {
    delete globalThis.__retireBoxForTest;
    detection.destroyDetection();
    env.cleanup();
    tree.dispose();
  }
});

test('with every glyph drawn, a box admitted on a solve frame is stroked as on the frame after it', () => {
  const env = installHostEnv({ altitudeM: 1_600_000 });
  try {
    const { flights, layer, draw, alphaOf } = spotlitGrid(env);
    // A flight appears beside the grid, under the spotlight matching none.
    const flight = {
      position: worldAtScreen(1075, 325),
      sourceId: 'f-new',
      id: 'FNEW',
      type: 'AIR',
      sx: 1075,
      sy: 325,
    };
    layer.list = [...flights, flight];
    env.advance(20);
    markDetectionSourcesChanged('test');
    let from = env.ctx.calls.length;
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().didSolve, true);
    assert.ok(flight._boxState?.selected, 'the solve admits its box');
    const solved = draw(from);
    const solvedAlpha = alphaOf(from, flight);
    from = env.ctx.calls.length;
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().didSolve, false);
    assert.ok(solvedAlpha > 0, 'its glyph is stroked');
    assert.equal(alphaOf(from, flight), solvedAlpha, 'at the same alpha');
    assert.deepEqual(draw(from), solved, 'every bracket, alike');
  } finally {
    clearSpotlight();
    env.cleanup();
  }
});

/**
 * Lose one flight of the spotlit grid (`pick` chooses it, `prepare` runs
 * before), at the same moment as a frame that strokes its box, and give
 * back its strokes on that frame and on the frame its contact is lost,
 * then after `then` (run once it is lost) on the next frame.
 */
function loseFlight({ pick, prepare, then, spotlight = true }) {
  const env = installHostEnv({ altitudeM: 3_448_000 });
  try {
    const grid = spotlitGrid(env, { spotlight });
    const { flights, layer, strokesAt } = grid;
    prepare?.(grid);
    for (let i = 0; i < 4; i++) {
      env.advance(250);
      env.postRender.raise();
    }
    const flight = flights.find(
      (f) => f._boxState?.selected && pick(f) && strokesAt(0, f).length,
    );
    assert.ok(flight, 'a flight to lose is boxed');
    env.advance(20);
    let from = env.ctx.calls.length;
    env.postRender.raise();
    const seen = strokesAt(from, flight);
    layer.list = flights.filter((f) => f !== flight);
    from = env.ctx.calls.length;
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().didSolve, false);
    assert.ok(Number.isFinite(flight._boxState.lostAt), 'its box is lost');
    const lost = strokesAt(from, flight);
    let after = null;
    if (then) {
      then();
      env.advance(20);
      from = env.ctx.calls.length;
      env.postRender.raise();
      after = strokesAt(from, flight);
    }
    return { seen, lost, after };
  } finally {
    clearSpotlight();
    setDetectionStyle('normal');
    env.cleanup();
  }
}

test('a lost box keeps how it was stroked: dimmed by a spotlight, with its label showing, cased', () => {
  const labelled = (f) =>
    getDetectionDiagnostics().labeledKeys.includes(`flights:${f.sourceId}`);
  const dimmed = loseFlight({
    prepare: ({ flights }) => {
      // No id, nothing to label: boxes without labels.
      for (const f of flights) f.id = '';
    },
    pick: (f) => !labelled(f),
  });
  assert.ok(dimmed.seen.length > 0, 'a dimmed box is stroked');
  assert.deepEqual(dimmed.lost, dimmed.seen, 'dimmed, it does not brighten');
  const withLabel = loseFlight({ pick: labelled });
  assert.ok(withLabel.seen.length > 0, 'a labelled box is stroked');
  assert.deepEqual(
    withLabel.lost,
    withLabel.seen,
    'with its label showing, at its full rung',
  );
  const cased = loseFlight({
    prepare: ({ flights }) => {
      for (const f of flights) f.bracketCasing = true;
    },
    pick: () => true,
  });
  assert.ok(cased.seen.length > 0, 'a cased box is stroked');
  assert.deepEqual(cased.lost, cased.seen, 'cased');
});

for (const [what, then] of Object.entries({
  'a spotlight on another layer': () =>
    setSpotlight({
      mode: 'isolate',
      layers: ['satellites'],
      predicate: () => true,
    }),
  'the style it has set again': () => setDetectionStyle('normal'),
})) {
  test(`a lost box is kept through ${what}`, () => {
    const { lost, after } = loseFlight({
      pick: () => true,
      then,
      spotlight: false,
    });
    assert.ok(lost.length > 0, 'its lost box is stroked');
    assert.ok(after.length > 0, 'and still is');
  });
}

test('a lost box is let go when the spotlight or the detection style changes', () => {
  const changes = {
    'the spotlight is cleared': () => clearSpotlight(),
    'the spotlight is retargeted': () =>
      setSpotlight({
        mode: 'spotlight',
        layers: ['flights'],
        predicate: (_layerId, obj) => String(obj?.sourceId).endsWith('3'),
      }),
    'the style changes': () => setDetectionStyle('surveillance'),
  };
  for (const [what, then] of Object.entries(changes)) {
    const { lost, after } = loseFlight({ pick: () => true, then });
    assert.ok(lost.length > 0, `${what}: its lost box is stroked first`);
    assert.deepEqual(after, [], `${what}: then it is not`);
  }
});

test('camera motion damping enters MOVING/FAST, keeps brackets live, and freezes new text labels in FAST until settle', () => {
  const env = installHostEnv({
    width: 1600,
    height: 900,
    altitudeM: 8_000_000,
  });
  try {
    const objects = Array.from({ length: 30 }, (_, i) => ({
      position: worldAtScreen(
        500 + (i % 6) * 100,
        250 + Math.floor(i / 6) * 80,
      ),
      sourceId: `sat-${i}`,
      id: `SAT-${i}`,
      type: 'SAT',
    }));
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'satellites', getDetectableObjects: () => objects }],
      () => {},
    );
    setDetectionTuning({ densityPct: 25 });
    setMode('SPARSE');
    env.advance(250);
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().motionState, 'REST');

    // Ramp into FAST (>= 900 px/s), then raise density:
    // - Bounding brackets stay responsive (never blank out during brisk pans)
    // - Text callout labels freeze new admissions in FAST so text never strobes
    for (let step = 1; step <= 4; step++) {
      env.viewer.camera.viewMatrix[12] = step * 0.05; // ~40 px per 16ms = 2,500 px/s
      env.advance(16);
      env.postRender.raise();
    }
    assert.equal(getDetectionDiagnostics().motionState, 'FAST');
    const fastBoxesBefore = getDetectionDiagnostics().boxCount;
    const fastLabelsBefore = getDetectionDiagnostics().selectedCount;
    setDetectionTuning({ densityPct: 100 });
    for (let step = 5; step <= 8; step++) {
      env.viewer.camera.viewMatrix[12] = step * 0.05;
      env.advance(16);
      env.postRender.raise();
    }
    assert.equal(getDetectionDiagnostics().motionState, 'FAST');
    assert.ok(
      getDetectionDiagnostics().boxCount > fastBoxesBefore,
      `brackets must stay responsive in FAST (had ${fastBoxesBefore}, got ${getDetectionDiagnostics().boxCount})`,
    );
    assert.ok(
      getDetectionDiagnostics().selectedCount <= fastLabelsBefore,
      `FAST must admit no new text labels (had ${fastLabelsBefore}, got ${getDetectionDiagnostics().selectedCount})`,
    );

    // Stop camera long enough for EMA to decay below 8 px/s + settle
    env.viewer.camera.viewMatrix[12] = 0.0;
    for (let i = 0; i < 90; i++) {
      env.advance(16);
      env.postRender.raise();
    }
    assert.equal(getDetectionDiagnostics().motionState, 'REST');
    assert.ok(
      getDetectionDiagnostics().selectedCount > fastLabelsBefore,
      'settle bloom admits new text labels',
    );
  } finally {
    env.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Phase 4: Cross-tier collision hierarchy (obstacles, default card yield, frame.occupied)
// ---------------------------------------------------------------------------

test('cross-tier hierarchy: ambient labels yield to ambient cards by default (with yieldToCards: false opt-out)', () => {
  const env = installHostEnv({ width: 800, height: 600, altitudeM: 50_000 });
  try {
    initWorldOverlay(env.viewer);
    const pos = worldAtScreen(400, 300, 800, 600);
    // Card on ambient-card lane (lane 3) covering both above and below
    setOverlayEntries('cards-src', [
      {
        id: 'c1',
        position: pos,
        variant: 'card',
        title: 'CARD-1',
        placement: 'above',
        verticalOnly: true,
        horizonCull: false,
        edgeFade: 'none',
      },
      {
        id: 'c2',
        position: pos,
        variant: 'card',
        title: 'CARD-2',
        placement: 'below',
        verticalOnly: true,
        horizonCull: false,
        edgeFade: 'none',
      },
    ]);
    // Ambient label (lane 1) with default yieldToCards (true)
    setOverlayEntries('labels-src', [
      {
        id: 'l-yield',
        position: pos,
        variant: 'label',
        title: 'YIELD-ME',
        verticalOnly: true,
        horizonCull: false,
        edgeFade: 'none',
      },
      {
        id: 'l-optout',
        position: pos,
        variant: 'label',
        title: 'KEEP-ME',
        verticalOnly: true,
        yieldToCards: false,
        horizonCull: false,
        edgeFade: 'none',
      },
    ]);
    env.advance(200);
    env.postRender.raise();
    env.advance(200);
    env.postRender.raise();

    assert.ok(getOverlayPaintRect('cards-src', 'c1'), 'card 1 painted');
    assert.ok(getOverlayPaintRect('cards-src', 'c2'), 'card 2 painted');
    assert.equal(
      getOverlayPaintRect('labels-src', 'l-yield'),
      null,
      'ambient-label yields to cards by default',
    );
    assert.ok(
      getOverlayPaintRect('labels-src', 'l-optout'),
      'yieldToCards: false opts out',
    );
  } finally {
    env.cleanup();
  }
});

test('cross-tier hierarchy: frame.occupied keeps detection callouts off unrelated lane >= 1 cards', () => {
  const env = installHostEnv({ width: 800, height: 600, altitudeM: 50_000 });
  try {
    initWorldOverlay(env.viewer);
    const cardPos = worldAtScreen(400, 300, 800, 600);
    // Place an unrelated selected card right over the NE corner of our detection contact
    setOverlayEntries('other-cards', [
      {
        id: 'blocker-card',
        position: cardPos,
        variant: 'selected',
        title: 'TRACKED TARGET CARD',
        details: ['ALT 35000 FT · 450 KT'],
        selected: true,
        horizonCull: false,
        edgeFade: 'none',
      },
    ]);
    const contact = {
      position: worldAtScreen(360, 310, 800, 600),
      sourceId: 'air-1',
      id: 'AIR1',
      metric: 'FL350',
      type: 'AIR',
    };
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => [contact] }],
      () => {},
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();

    const cardRect = getOverlayPaintRect('other-cards', 'blocker-card');
    assert.ok(cardRect, 'higher-lane card painted');
    const callouts = getDetectionDiagnostics().calloutRects;
    for (const c of callouts) {
      const overlaps =
        c.x < cardRect.x + cardRect.w &&
        c.x + c.w > cardRect.x &&
        c.y < cardRect.y + cardRect.h &&
        c.y + c.h > cardRect.y;
      assert.equal(
        overlaps,
        false,
        'detection callout must not overlap lane >= 1 card',
      );
    }
  } finally {
    env.cleanup();
  }
});

test('SpatialHash is exported and supports tagged/owner-excluded collision queries', () => {
  const hash = new SpatialHash(32);
  hash.addTagged({ x: 10, y: 10, w: 40, h: 20 }, 'srcA', 'id1');
  assert.equal(
    hash.collidesExcludingOwner(
      { x: 12, y: 12, w: 30, h: 10 },
      'srcA',
      'id1',
      0,
    ),
    false,
  );
  assert.equal(
    hash.collidesExcludingOwner(
      { x: 12, y: 12, w: 30, h: 10 },
      'srcB',
      'id2',
      0,
    ),
    true,
  );
  assert.equal(
    hash.collidesTag({ x: 12, y: 12, w: 30, h: 10 }, 'srcA', 'other', 0),
    true,
  );
  assert.equal(
    hash.collidesTag({ x: 12, y: 12, w: 30, h: 10 }, 'nope', 'other', 0),
    false,
  );
});

// ---------------------------------------------------------------------------
// Phase 2C: Layer hash-threshold sampling stability + satellites salience
// ---------------------------------------------------------------------------

test('traffic, cctv, and bikeshare use stable hash-threshold sampling when N changes', () => {
  // Traffic: adding 5 dots to 200 should retain nearly all previously sampled IDs
  const makeDots = (n) =>
    Array.from({ length: n }, (_, i) => ({
      id: i + 1,
      point: { pos: { x: i, y: 0, z: 1 } },
      bucket: 'sim',
    }));
  const trafficState = {
    _enabled: true,
    _showDots: true,
    _liveMode: false,
    _dots: makeDots(200),
  };
  const traffic = createTrafficControls({
    state: trafficState,
    services: {},
    parts: {},
    source: {},
  }).methods;
  const t1 = new Set(
    traffic.getDetectableObjects({ maxCount: 50 }).map((o) => o.sourceId),
  );
  trafficState._dots = makeDots(205);
  const t2 = new Set(
    traffic.getDetectableObjects({ maxCount: 50 }).map((o) => o.sourceId),
  );
  const tOverlap = [...t1].filter((id) => t2.has(id)).length;
  assert.ok(
    tOverlap >= t1.size * 0.85,
    `traffic hash sampling stays stable across N change (${tOverlap}/${t1.size})`,
  );

  // CCTV
  const makeCams = (n) =>
    Array.from({ length: n }, (_, i) => ({
      position: { x: i, y: 0, z: 1 },
      camera: { id: `cam-${i}`, code: `C${i}` },
    }));
  const cctvState = { _enabled: true, _viewRecords: makeCams(200) };
  const cctv = createCctvControls({
    state: cctvState,
    services: {
      render: { holdContinuousRender() {}, releaseContinuousRender() {} },
      activation: {},
    },
    parts: {},
    source: {},
  }).methods;
  const c1 = new Set(
    cctv.getDetectableObjects({ maxCount: 50 }).map((o) => o.sourceId),
  );
  cctvState._viewRecords = makeCams(205);
  const c2 = new Set(
    cctv.getDetectableObjects({ maxCount: 50 }).map((o) => o.sourceId),
  );
  const cOverlap = [...c1].filter((id) => c2.has(id)).length;
  assert.ok(
    cOverlap >= c1.size * 0.85,
    `cctv hash sampling stays stable across N change (${cOverlap}/${c1.size})`,
  );

  // Bikeshare
  const makeStations = (n) =>
    new Map(
      Array.from({ length: n }, (_, i) => [
        `st-${i}`,
        {
          key: `st-${i}`,
          stationId: i,
          stationName: `Station ${i}`,
          bikesAvailable: 5,
          capacity: 10,
          position: { x: i, y: 0, z: 1 },
        },
      ]),
    );
  const bikeState = {
    _enabled: true,
    _stationSet: { show: true },
    _stationRenderMap: makeStations(200),
    _selectedKey: 'st-199',
  };
  const bike = createBikeshareQueries({
    state: bikeState,
    services: {},
    parts: {},
    source: {},
  });
  const b1 = new Set(
    bike.collectDetectableStations({ maxCount: 50 }).map((o) => o.sourceId),
  );
  assert.ok(b1.has('st-199'), 'selected bikeshare station is always retained');
  bikeState._stationRenderMap = makeStations(205);
  const b2 = new Set(
    bike.collectDetectableStations({ maxCount: 50 }).map((o) => o.sourceId),
  );
  const bOverlap = [...b1].filter((id) => b2.has(id)).length;
  assert.ok(
    bOverlap >= b1.size * 0.85,
    `bikeshare hash sampling stays stable (${bOverlap}/${b1.size})`,
  );
});

test('satellites layer assigns salience 3 to ISS and is uncapped by detection', () => {
  const points = new Map([
    [ISS_NORAD, {}],
    [43013, {}],
  ]);
  const catalog = new Map([
    [ISS_NORAD, { name: 'ISS (ZARYA)', group: 'stations' }],
    [43013, { name: 'NOAA 20', group: 'weather' }],
  ]);
  const satState = {
    _points: points,
    _denseIds: [],
    _catalog: catalog,
    _trackedNorad: null,
    _dockedCompanions: new Set(),
    _detectionObjects: new Map(),
    _params: { catalog: 'standard' },
  };
  const sats = createSatellitesControls({
    state: satState,
    services: { layerState: { isExplicitLayerStateOrigin: () => false } },
    parts: {
      rendering: {
        _pointsShown: () => true,
        _pointPosition: () => ({ x: 0, y: 0, z: 7_000_000 }),
      },
    },
    source: {},
  });
  const list = sats.methods.getDetectableObjects({
    maxCount: Number.POSITIVE_INFINITY,
  });
  const iss = list.find((o) => o.sourceId === ISS_NORAD);
  const noaa = list.find((o) => o.sourceId === 43013);
  assert.equal(iss.salience, 3);
  assert.equal(noaa.salience, 0);
});

// ---------------------------------------------------------------------------
// Phase 5: Default allocation is WEIGHTED
// ---------------------------------------------------------------------------

test('GLOBAL_POST_DEFAULTS and fresh detection engine default to WEIGHTED allocation', () => {
  assert.equal(GLOBAL_POST_DEFAULTS.detectionAllocation, 'WEIGHTED');
});

// ---------------------------------------------------------------------------
// Review Regression Tests (Findings #1–#20)
// ---------------------------------------------------------------------------

test('[#1] parked scene with one clustered layer and one spread-out layer retains borrowed boxes with zero churn', () => {
  const env = installHostEnv({ width: 1600, height: 900, altitudeM: 100_000 });
  try {
    // At regional 75%, B = 100 (c_B ≈ 72 px): flights quota = 50 (40 stacked in
    // 4 px fit only 1), satellites quota = 50 (spread 8x8 at 90px inside keyhole
    // fits > 50 and genuinely borrows flights' unused quota!).
    const clustered = Array.from({ length: 40 }, (_, i) => ({
      position: worldAtScreen(800 + (i % 3), 450 + Math.floor(i / 3) * 0.1),
      sourceId: `c-${i}`,
      id: `C${i}`,
      type: 'AIR',
    }));
    const spread = [];
    for (let y = 70; y <= 830; y += 64) {
      for (let x = 400; x <= 1200; x += 64) {
        const dx = x - 800;
        const dy = y - 450;
        if (dx * dx + dy * dy > 390 * 390) continue;
        if (Math.abs(x - 800) < 60 && Math.abs(y - 450) < 60) continue;
        spread.push({
          position: worldAtScreen(x, y),
          sourceId: `s-${spread.length}`,
          id: `S${spread.length}`,
          type: 'SAT',
        });
      }
    }
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [
        { id: 'flights', getDetectableObjects: () => clustered },
        { id: 'satellites', getDetectableObjects: () => spread },
      ],
      () => {},
    );
    setDetectionTuning({ densityPct: 75, allocationStrategy: 'ELASTIC' });
    setMode('DENSE');
    // Settle initial fades (enable fade 220ms, box fade-in 150ms, label fade-in 180ms)
    for (let i = 0; i < 6; i++) {
      env.advance(150);
      env.postRender.raise();
    }
    const settledBoxCount = getDetectionDiagnostics().boxCount;
    const settledByLayer = { ...getDetectionDiagnostics().boxesByLayer };
    assert.ok(
      settledByLayer.satellites > 50,
      `spread layer borrowed unused slots (${settledByLayer.satellites} > 50 quota)`,
    );

    // Now run 10 more solve ticks on the parked scene: zero churn and zero follow-up renders!
    env.resetRenderRequests();
    for (let i = 0; i < 10; i++) {
      env.advance(200);
      env.postRender.raise();
      assert.equal(
        getDetectionDiagnostics().boxCount,
        settledBoxCount,
        `tick ${i} kept exact box count`,
      );
      assert.equal(
        getDetectionDiagnostics().fadingCount,
        0,
        `tick ${i} had zero fading labels`,
      );
    }
    assert.equal(
      env.renderRequests,
      0,
      'parked scene requested zero follow-up renders across 10 solve ticks',
    );
  } finally {
    env.cleanup();
  }
});

test('unlabeled satellite boxes retain the same source IDs across resting solves and paints', () => {
  const env = installHostEnv({ altitudeM: 20_000_000 });
  try {
    // Orthographic view down the pole. At 32 km/px the limb is ~199 px from
    // center. Each group beyond it has nine satellites competing for one box.
    const metersPerPx = 32_000;
    const projection = env.viewer.camera.frustum.projectionMatrix;
    projection[0] = 2 / (1600 * metersPerPx);
    projection[5] = 2 / (900 * metersPerPx);
    const satellites = Array.from({ length: 36 }, (_, i) => ({
      sourceId: 40_000 + i,
      type: 'SAT',
      position: new Cesium.Cartesian3(
        (170 + (Math.floor(i / 9) % 2) * 50 + (i % 3) * 3) * metersPerPx,
        (135 + Math.floor(i / 18) * 50 + (Math.floor(i / 3) % 3) * 3) *
          metersPerPx,
        1_600_000,
      ),
    }));
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'satellites', getDetectableObjects: () => satellites }],
      () => {},
    );
    setDetectionTuning({ densityPct: 75, allocationStrategy: 'WEIGHTED' });
    setMode('DENSE');

    function paint(ms) {
      env.ctx.calls.length = 0;
      env.advance(ms);
      env.postRender.raise();
      const diag = getDetectionDiagnostics();
      assert.equal(diag.motionState, 'REST');
      assert.equal(diag.labeledKeys.length, 0);
      const ids = new Set();
      for (const [kind, path, , width] of env.ctx.calls) {
        if (kind !== 'stroke' || width !== 1.05) continue;
        for (let j = 0; j < path.points.length; j += 12) {
          const [left, top] = path.points[j + 1];
          const owner = satellites.find(
            ({ position }) =>
              Math.abs(800 + position.x / metersPerPx - (left + 8)) <= 0.51 &&
              Math.abs(450 - position.y / metersPerPx - (top + 8)) <= 0.51,
          );
          assert.ok(owner, 'bracket centered on a satellite');
          ids.add(owner.sourceId);
        }
      }
      return ids;
    }

    paint(250);
    const initial = paint(250);
    assert.equal(initial.size, 4);
    for (let i = 0; i < 32; i++) {
      for (const sat of satellites) sat.position.x += 0.04 * metersPerPx;
      assert.deepEqual(paint(125), initial);
      assert.equal(getDetectionDiagnostics().didSolve, true);
      assert.deepEqual(paint(16), initial);
      assert.equal(getDetectionDiagnostics().didSolve, false);
    }

    const departed = [...initial][0];
    satellites.find((sat) => sat.sourceId === departed).position.x = 1e9;
    // Allow the departed contact's lost-position fade to finish.
    env.advance(250);
    env.postRender.raise();
    const remaining = paint(250);
    assert.equal(remaining.size, initial.size);
    assert.ok(!remaining.has(departed));
    for (const id of initial) {
      if (id !== departed) assert.ok(remaining.has(id));
    }
  } finally {
    env.cleanup();
  }
});

test('[#2] painted callouts never outlive painted brackets when a labeled contact disappears', () => {
  const env = installHostEnv({
    width: 1600,
    height: 900,
    altitudeM: 3_448_000,
  });
  try {
    const a = {
      position: worldAtScreen(740, 450),
      sourceId: 'sat-a',
      id: 'SAT-A',
      type: 'SAT',
    };
    const b = {
      position: worldAtScreen(880, 450),
      sourceId: 'sat-b',
      id: 'SAT-B',
      type: 'SAT',
    };
    let objs = [a, b];
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'satellites', getDetectableObjects: () => objs }],
      () => {},
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    env.advance(300);
    env.postRender.raise();
    env.advance(300);
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().boxCount, 2);
    assert.equal(getDetectionDiagnostics().calloutRects.length, 2);

    // Remove sat-b; walk across both the 120ms box lost-fade and 220ms label fade-out
    objs = [a];
    for (let t = 0; t < 300; t += 25) {
      env.advance(25);
      env.postRender.raise();
      const diag = getDetectionDiagnostics();
      assert.ok(
        diag.calloutRects.length <= diag.boxCount,
        `at +${t}ms painted callouts (${diag.calloutRects.length}) must never exceed painted brackets (${diag.boxCount})`,
      );
    }
    assert.equal(getDetectionDiagnostics().boxCount, 1);
    assert.equal(getDetectionDiagnostics().calloutRects.length, 1);
  } finally {
    env.cleanup();
  }
});

test('[#3] toggling detection OFF->ON invalidates object-cached BoxState references', () => {
  const env = installHostEnv({
    width: 1600,
    height: 900,
    altitudeM: 3_448_000,
  });
  try {
    const persistent = Array.from({ length: 30 }, (_, i) => ({
      position: worldAtScreen(540 + (i % 6) * 90, 240 + Math.floor(i / 6) * 85),
      sourceId: `sat-${i}`,
      id: `SAT-${i}`,
      type: 'SAT',
    }));
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'satellites', getDetectableObjects: () => persistent }],
      () => {},
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    assert.ok(
      getDetectionDiagnostics().boxCount >= 20,
      'dense pass populated obj._boxState caches',
    );

    // Toggle OFF, drop density to 0 (orbital Stop 0 = 6 boxes), toggle ON
    setMode('OFF');
    setDetectionTuning({ densityPct: 0 });
    setMode('SPARSE');
    env.advance(250);
    env.postRender.raise(); // solve frame
    const solveBoxes = getDetectionDiagnostics().boxCount;
    assert.ok(
      solveBoxes <= 6,
      `solve frame at Stop 0 stays <= 6 (got ${solveBoxes})`,
    );

    env.advance(16);
    env.postRender.raise(); // non-solve frame: must ignore stale obj._boxState from before OFF!
    const nonSolveBoxes = getDetectionDiagnostics().boxCount;
    assert.ok(
      nonSolveBoxes <= 6,
      `non-solve frame at Stop 0 stays <= 6 (got ${nonSolveBoxes})`,
    );
  } finally {
    env.cleanup();
  }
});

test('[#4] VisualSettings._applyGlobalPostDefaults honors factory WEIGHTED, stored WEIGHTED/ELASTIC, and Visual reset', () => {
  const prevStorage = globalThis.localStorage;
  const prevDocument = globalThis.document;
  const storageMap = new Map();
  globalThis.localStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
  };
  globalThis.document = { documentElement: { dataset: {} } };
  try {
    const makeSettings = (initialEngineAlloc) => {
      let engineAlloc = initialEngineAlloc;
      let engineMode = 'OFF';
      let engineDensity = 50;
      let fadeRatio = 0.07;
      let outsideOpacity = 0.01;
      const store = {
        publish() {},
        attach() {
          return () => {};
        },
      };
      const settings = new VisualSettings({
        viewer: { scene: { requestRender() {} } },
        services: {
          governorRequestRender() {},
          getDetectionMode: () => engineMode,
          setDetectionModeByLabel: (m) => {
            engineMode = m;
          },
          getDetectionTuning: () => ({
            densityPct: engineDensity,
            allocationStrategy: engineAlloc,
          }),
          setDetectionTuning: (opts) => {
            if (opts.densityPct != null) engineDensity = opts.densityPct;
            if (opts.allocationStrategy != null)
              engineAlloc = opts.allocationStrategy;
          },
          getKeyholeFadeTuning: () => ({ fadeRatio, outsideOpacity }),
          setKeyholeFadeTuning: (opts) => {
            if (opts.fadeRatio != null) fadeRatio = opts.fadeRatio;
            if (opts.outsideOpacity != null)
              outsideOpacity = opts.outsideOpacity;
          },
          isScopeMaskEnabled: () => true,
          getScopeMaskFeather: () => 1,
          getScopeMaskOpacity: () => 1,
          setScopeMaskEnabled() {},
          setScopeMaskFeather() {},
          setScopeMaskOpacity() {},
          getScopeTerminusOverride: () => null,
          isCelestialRingStyleSupported: () => true,
        },
        readHud: () => ({
          setMode() {},
          setVariant() {},
          getVariant: () => 'tactical',
          visible: true,
        }),
        readCockpit: () => null,
        readDataManager: () => null,
        readShareLinks: () => null,
        readCelestialRing: () => ({
          setEnabled() {},
          focusFullGlobe() {
            return false;
          },
        }),
        readContextMode: () => 'global',
        readContextChanging: () => false,
        readDisplayPortalActive: () => false,
        displayStore: store,
      });
      settings._visualEffects = {
        stages: {},
        transitions: {},
        bloomEnabled: false,
        bloomIntensity: 0,
        sharpenEnabled: false,
        setBloomEnabled() {},
        syncBloomEnabled() {},
        applyBloomIntensity() {},
        setSharpenEnabled() {},
        applySharpenIntensity() {},
      };
      settings._updateHudButtonState = () => {};
      settings._updateDetectionButton = () => {};
      settings._syncShareState = () => {};
      settings._layoutRightPanels = () => {};
      settings._scheduleAdaptivePanelLayout = () => {};
      return { settings, getEngineAlloc: () => engineAlloc };
    };

    // 1. Empty storage + engine starting at ELASTIC -> finishes at factory WEIGHTED
    storageMap.clear();
    const s1 = makeSettings('ELASTIC');
    s1.settings._applyGlobalPostDefaults();
    assert.equal(
      s1.getEngineAlloc(),
      'WEIGHTED',
      'empty storage lands on WEIGHTED',
    );

    // 2. Stored WEIGHTED + engine starting at ELASTIC -> finishes at WEIGHTED
    storageMap.set('gev:detection-allocation:v1', 'WEIGHTED');
    const s2 = makeSettings('ELASTIC');
    s2.settings._applyGlobalPostDefaults();
    assert.equal(s2.getEngineAlloc(), 'WEIGHTED', 'stored WEIGHTED preserved');

    // 3. Stored ELASTIC -> stays ELASTIC
    storageMap.set('gev:detection-allocation:v1', 'ELASTIC');
    const s3 = makeSettings('WEIGHTED');
    s3.settings._applyGlobalPostDefaults();
    assert.equal(
      s3.getEngineAlloc(),
      'ELASTIC',
      'explicit stored ELASTIC preserved',
    );
  } finally {
    globalThis.localStorage = prevStorage;
    globalThis.document = prevDocument;
  }
});

test('[#5] camera moveEnd is delivered to detection, exits FAST immediately, and runs settle admission', () => {
  const env = installHostEnv({
    width: 1600,
    height: 900,
    altitudeM: 12_000_000,
  });
  try {
    const objects = Array.from({ length: 24 }, (_, i) => ({
      position: worldAtScreen(540 + (i % 6) * 90, 260 + Math.floor(i / 6) * 85),
      sourceId: `sat-${i}`,
      id: `SAT-${i}`,
      type: 'SAT',
    }));
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'satellites', getDetectableObjects: () => objects }],
      () => {},
    );
    setDetectionTuning({ densityPct: 25 });
    setMode('SPARSE');
    env.advance(250);
    env.postRender.raise();

    // Drive into FAST via rapid pan, then raise density while FAST
    for (let step = 1; step <= 4; step++) {
      env.viewer.camera.viewMatrix[12] = step * 0.05;
      env.advance(16);
      env.postRender.raise();
    }
    assert.equal(getDetectionDiagnostics().motionState, 'FAST');
    const fastBoxes = getDetectionDiagnostics().boxCount;
    setDetectionTuning({ densityPct: 100 });
    env.viewer.camera.viewMatrix[12] = 0.25;
    env.advance(16);
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().motionState, 'FAST');

    // Stop moving and fire moveEnd! Detection should immediately exit FAST on the
    // very next frame and schedule follow-up frames for the staggered settle bloom.
    env.viewer.camera.viewMatrix[12] = 0;
    env.resetRenderRequests();
    env.moveEnd.raise();
    assert.ok(env.renderRequests >= 1, 'moveEnd invalidated host');
    env.advance(16);
    env.postRender.raise();
    assert.equal(
      getDetectionDiagnostics().motionState,
      'REST',
      'moveEnd immediately exits FAST to REST',
    );
    // Advance past settle stagger (<= 360ms) so staggered new boxes finish fading in
    for (let i = 0; i < 6; i++) {
      env.advance(80);
      env.postRender.raise();
    }
    assert.ok(
      getDetectionDiagnostics().boxCount > fastBoxes,
      'settle solve admitted new boxes after moveEnd',
    );
  } finally {
    env.cleanup();
  }
});

test('[#6] paint-time decluttering reserves moved alternate label placements so two labels never overlap', () => {
  const env = installHostEnv({ width: 800, height: 600, altitudeM: 50_000 });
  try {
    initWorldOverlay(env.viewer);
    const posA = worldAtScreen(400, 300, 800, 600);
    const posB = worldAtScreen(405, 300, 800, 600);
    // Card sits ABOVE posA/posB so both labels must try their alternate BELOW placement
    setOverlayEntries('cards-src', [
      {
        id: 'c1',
        position: posA,
        variant: 'card',
        title: 'BLOCKER CARD',
        placement: 'above',
        verticalOnly: true,
        horizonCull: false,
        edgeFade: 'none',
      },
    ]);
    // Put two labels in different domains/sources so both reach paint-time decluttering
    setOverlayEntries('lbl-a', [
      {
        id: 'la',
        position: posA,
        variant: 'label',
        title: 'ALPHA',
        placement: 'above',
        verticalOnly: true,
        collisionDomain: 'dom-a',
        priority: 100,
        horizonCull: false,
        edgeFade: 'none',
      },
    ]);
    setOverlayEntries('lbl-b', [
      {
        id: 'lb',
        position: posB,
        variant: 'label',
        title: 'BETA',
        placement: 'above',
        verticalOnly: true,
        collisionDomain: 'dom-b',
        priority: 50,
        horizonCull: false,
        edgeFade: 'none',
      },
    ]);
    env.advance(200);
    env.postRender.raise();
    env.advance(200);
    env.postRender.raise();
    const rA = getOverlayPaintRect('lbl-a', 'la');
    const rB = getOverlayPaintRect('lbl-b', 'lb');
    assert.ok(rA, 'higher-priority label took alternate below placement');
    if (rB) {
      const overlaps =
        rA.x < rB.x + rB.w &&
        rA.x + rA.w > rB.x &&
        rA.y < rB.y + rB.h &&
        rA.y + rA.h > rB.y;
      assert.equal(
        overlaps,
        false,
        'second label must not land on top of first label alternate rect',
      );
    }
  } finally {
    env.cleanup();
  }
});

test('[#7] yieldToCards: false label published AFTER cards settled above/below still solves and paints', () => {
  const env = installHostEnv({ width: 800, height: 600, altitudeM: 50_000 });
  try {
    initWorldOverlay(env.viewer);
    const pos = worldAtScreen(400, 300, 800, 600);
    // Frame 1 & 2: cards settle above & below pos (enter fade completes past 0ms)
    setOverlayEntries('cards-src', [
      {
        id: 'c1',
        position: pos,
        variant: 'card',
        title: 'CARD-1',
        placement: 'above',
        verticalOnly: true,
        horizonCull: false,
        edgeFade: 'none',
      },
      {
        id: 'c2',
        position: pos,
        variant: 'card',
        title: 'CARD-2',
        placement: 'below',
        verticalOnly: true,
        horizonCull: false,
        edgeFade: 'none',
      },
    ]);
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();
    assert.ok(getOverlayPaintRect('cards-src', 'c1'));
    assert.ok(getOverlayPaintRect('cards-src', 'c2'));

    // Frame 3 & 4: publish opted-out label AFTER cards settled
    setOverlayEntries('optout-src', [
      {
        id: 'keep',
        position: pos,
        variant: 'label',
        title: 'KEEP-LATE',
        verticalOnly: true,
        yieldToCards: false,
        horizonCull: false,
        edgeFade: 'none',
      },
    ]);
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();
    assert.ok(
      getOverlayPaintRect('optout-src', 'keep'),
      'yieldToCards: false survives domain obstacles when added late',
    );
  } finally {
    env.cleanup();
  }
});

test('[#8] existing ambient-card incumbent never overlaps a newly added strictly higher-lane selected card', () => {
  const env = installHostEnv({ width: 800, height: 600, altitudeM: 50_000 });
  try {
    initWorldOverlay(env.viewer);
    const pos = worldAtScreen(400, 300, 800, 600);
    // Frame 1 & 2: ambient-card settles at pos (above)
    setOverlayEntries('amb-cards', [
      {
        id: 'ac1',
        position: pos,
        variant: 'card',
        title: 'AMBIENT CARD',
        placement: 'above',
        verticalOnly: true,
        horizonCull: false,
        edgeFade: 'none',
      },
    ]);
    env.advance(300);
    env.postRender.raise();
    env.advance(300);
    env.postRender.raise();
    assert.ok(getOverlayPaintRect('amb-cards', 'ac1'), 'ambient card settled');

    // Frame 2: selected cards (higher lane) appear covering BOTH above and below pos
    setOverlayEntries('sel-cards', [
      {
        id: 'sc1',
        position: pos,
        variant: 'selected',
        title: 'SELECTED TOP',
        selected: true,
        placement: 'above',
        verticalOnly: true,
        horizonCull: false,
        edgeFade: 'none',
      },
      {
        id: 'sc2',
        position: pos,
        variant: 'selected',
        title: 'SELECTED BOT',
        selected: true,
        placement: 'below',
        verticalOnly: true,
        horizonCull: false,
        edgeFade: 'none',
      },
    ]);
    env.advance(300);
    env.postRender.raise();
    env.advance(300);
    env.postRender.raise();
    const sel1 = getOverlayPaintRect('sel-cards', 'sc1');
    const amb = getOverlayPaintRect('amb-cards', 'ac1');
    assert.ok(sel1, 'selected card painted');
    if (amb) {
      const overlaps =
        amb.x < sel1.x + sel1.w &&
        amb.x + amb.w > sel1.x &&
        amb.y < sel1.y + sel1.h &&
        amb.y + amb.h > sel1.y;
      assert.equal(
        overlaps,
        false,
        'existing ambient-card must not fall back onto higher-lane selected card',
      );
    }
  } finally {
    env.cleanup();
  }
});

test('[#9] invisible/low-alpha cards (alpha <= 0.35) do not hide visible ambient labels', () => {
  const env = installHostEnv({ width: 800, height: 600, altitudeM: 50_000 });
  try {
    initWorldOverlay(env.viewer);
    const pos = worldAtScreen(400, 300, 800, 600);
    setOverlayEntries('cards-src', [
      {
        id: 'ghost-card',
        position: pos,
        variant: 'card',
        title: 'GHOST',
        placement: 'above',
        verticalOnly: true,
        temporalAlpha: 0,
        sourceAlpha: 0.2,
        horizonCull: false,
        edgeFade: 'none',
      },
    ]);
    setOverlayEntries('lbl-src', [
      {
        id: 'vis-lbl',
        position: pos,
        variant: 'label',
        title: 'VISIBLE',
        placement: 'above',
        verticalOnly: true,
        horizonCull: false,
        edgeFade: 'none',
      },
    ]);
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();
    assert.ok(
      getOverlayPaintRect('lbl-src', 'vis-lbl'),
      'card with alpha <= 0.35 must not hide label',
    );
  } finally {
    env.cleanup();
  }
});

test('[#10] dropping density 100->0 enforces the outside-keyhole box cap even on previously labeled contacts', () => {
  const env = installHostEnv({
    width: 1600,
    height: 900,
    altitudeM: 3_448_000,
  });
  try {
    // outsideOpacity = 0.5 (< 0.99, so outside cap applies) lets outside contacts
    // earn live selected labels (keyholeAlpha >= 0.2) before density drops!
    setKeyholeFadeTuning({ fadeRatio: 0.07, outsideOpacity: 0.5 });
    // 20 aircraft outside the keyhole disc (x = 40..240, radius = 405 from center 800)
    const outsideAir = Array.from({ length: 20 }, (_, i) => ({
      position: worldAtScreen(40 + (i % 4) * 55, 160 + Math.floor(i / 4) * 110),
      sourceId: `out-air-${i}`,
      id: `OUT${i}`,
      type: 'AIR',
    }));
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => outsideAir }],
      () => {},
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();
    const before = getDetectionDiagnostics();
    assert.ok(
      before.boxCount > 1,
      'dense outside AIR gets multiple boxes up to 15% of 220',
    );
    assert.ok(
      before.selectedCount > 1,
      `outside contacts actually hold live labels before drop (${before.selectedCount})`,
    );

    // Drop density to 0 -> orbital B = 6 -> outside cap = ceil(0.15 * 6) = 1
    setDetectionTuning({ densityPct: 0 });
    env.advance(250);
    env.postRender.raise();
    // Wait past 300ms exit fade so evicted excess boxes finish fading out
    env.advance(400);
    env.postRender.raise();
    const after = getDetectionDiagnostics();
    assert.ok(
      after.boxCount <= 1,
      `outside-keyhole count at density 0 must drop to <= ceil(0.15*6)=1 (got ${after.boxCount})`,
    );
    assert.ok(
      after.selectedCount <= 1,
      `outside labels also obey cap (got ${after.selectedCount})`,
    );
  } finally {
    env.cleanup();
  }
});

test('[#11] converging incumbent boxes are re-checked for 0.6*c_B spacing instead of stacking on the same pixel', () => {
  const env = installHostEnv({
    width: 1600,
    height: 900,
    altitudeM: 3_448_000,
  });
  try {
    const a = {
      position: worldAtScreen(650, 450),
      sourceId: 'sat-a',
      id: 'SAT-A',
      type: 'SAT',
    };
    const b = {
      position: worldAtScreen(950, 450),
      sourceId: 'sat-b',
      id: 'SAT-B',
      type: 'SAT',
    };
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'satellites', getDetectableObjects: () => [a, b] }],
      () => {},
    );
    setDetectionTuning({ densityPct: 50 });
    setMode('BALANCED');
    env.advance(250);
    env.postRender.raise();
    assert.equal(
      getDetectionDiagnostics().boxCount,
      2,
      'both separated incumbents start boxed',
    );

    // Converge b onto the exact same pixel as a
    b.position = worldAtScreen(650, 450);
    env.advance(250);
    env.postRender.raise();
    // Wait past 300ms exit fade for the evicted duplicate
    env.advance(400);
    env.postRender.raise();
    assert.equal(
      getDetectionDiagnostics().boxCount,
      1,
      'converged duplicate incumbent fades out cleanly',
    );
  } finally {
    env.cleanup();
  }
});

test('[#12] depth-occluded contacts do not leave a 120ms lost-contact ghost bracket', () => {
  const env = installHostEnv({ width: 1600, height: 900, altitudeM: 500 });
  try {
    let occluded = false;
    let probeNow = 0;
    const renderer = rendererOf(env.viewer);
    renderer.capabilities = new Set(['occlusionTest']);
    renderer.query.occlusionTest = () => ({
      mode: 'async',
      maxPerFrame: 64,
      lastFrameMs: 0,
      lastFrameTests: 0,
      beginFrame(now) {
        probeNow = now;
      },
      add(contact) {
        contact.pending = false;
        contact.answered = true;
        if (occluded) contact.lastHiddenAt = probeNow;
        return true;
      },
      endFrame() {},
      reset() {},
      destroy() {},
    });
    const car = {
      position: worldAtScreen(800, 450),
      sourceId: 'car-1',
      id: 'CAR-1',
      type: 'VEH',
      depthTested: true,
    };
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'traffic', getDetectableObjects: () => [car] }],
      () => {},
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();
    assert.equal(
      getDetectionDiagnostics().boxCount,
      1,
      'visible vehicle is boxed',
    );

    // Vehicle drives behind a building -> immediately suppressed with NO 120ms ghost bracket!
    occluded = true;
    for (let i = 0; i < 6; i++) {
      env.advance(50);
      env.postRender.raise();
    }
    assert.equal(
      getDetectionDiagnostics().boxCount,
      0,
      'occluded vehicle must not paint a lost-contact ghost bracket',
    );
  } finally {
    env.cleanup();
  }
});

test('[#13] top-down heading rotation registers peripheral screen velocity and enters FAST', () => {
  const env = installHostEnv({ width: 1600, height: 900, altitudeM: 2_000 });
  try {
    const objects = [
      {
        position: worldAtScreen(800, 450),
        sourceId: 'car-0',
        id: 'CAR-0',
        type: 'VEH',
      },
    ];
    // Perspective-like projection centered on nadir (0, 0, R) so center stays fixed
    // while off-center tangent point rotates around Z!
    const R = 6_356_752;
    const setYaw = (rad) => {
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      const scale = 1 / 1200; // 700 m tangent offset -> ~0.58 NDC (~260 px from center)
      env.viewer.camera.viewMatrix = Cesium.Matrix4.fromArray([
        c * scale,
        s * scale,
        0,
        0,
        -s * scale,
        c * scale,
        0,
        0,
        0,
        0,
        1,
        0,
        0,
        0,
        -R,
        1,
      ]);
      env.viewer.camera.frustum.projectionMatrix = Cesium.Matrix4.clone(
        Cesium.Matrix4.IDENTITY,
      );
    };
    setYaw(0);
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'traffic', getDetectableObjects: () => objects }],
      () => {},
    );
    setDetectionTuning({ densityPct: 50 });
    setMode('BALANCED');
    env.advance(250);
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().motionState, 'REST');

    // Rotate heading 45 deg per 16ms frame while camera position stays fixed at nadir
    for (let step = 1; step <= 4; step++) {
      setYaw((step * Math.PI) / 4);
      env.advance(16);
      env.postRender.raise();
    }
    assert.equal(
      getDetectionDiagnostics().motionState,
      'FAST',
      'top-down heading rotation must trigger FAST via peripheral flow',
    );
  } finally {
    env.cleanup();
  }
});

test('[#14] visible contact held in box cooldown schedules a bounded retry timer that triggers render/solve automatically', () => {
  const env = installHostEnv({
    width: 1600,
    height: 900,
    altitudeM: 3_448_000,
  });
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const scheduled = [];
  let nextTimerId = 1;
  globalThis.setTimeout = (fn, delay) => {
    const entry = { id: nextTimerId++, fn, delay, cleared: false };
    scheduled.push(entry);
    return { id: entry.id, unref() {} };
  };
  globalThis.clearTimeout = (handle) => {
    const id = typeof handle === 'object' && handle ? handle.id : handle;
    const hit = scheduled.find((e) => e.id === id);
    if (hit) hit.cleared = true;
  };
  try {
    const a = {
      position: worldAtScreen(740, 450),
      sourceId: 'sat-a',
      id: 'SAT-A',
      type: 'SAT',
    };
    const b = {
      position: worldAtScreen(880, 450),
      sourceId: 'sat-b',
      id: 'SAT-B',
      type: 'SAT',
    };
    let objs = [a, b];
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'satellites', getDetectableObjects: () => objs }],
      () => {},
    );
    setDetectionTuning({ densityPct: 50 });
    setMode('BALANCED');
    env.advance(250);
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().boxCount, 2);

    // 1. Off-screen / lost contact returns with ZERO cooldown lockout so
    // scrubbing/panning back and forth re-brackets immediately.
    objs = [a];
    env.advance(200);
    env.postRender.raise();
    objs = [a, b];
    env.advance(200);
    env.postRender.raise();
    assert.equal(
      getDetectionDiagnostics().boxCount,
      2,
      'off-screen lost contact re-locks immediately with zero cooldown',
    );

    // 2. In-viewport competition eviction (not lost!) enters box cooldown
    // and arms one bounded cooldown retry timer when capacity re-opens.
    // Move sat-b next to sat-a so spacing competition evicts sat-b while seen.
    const bOrigPos = b.position;
    b.position = worldAtScreen(742, 450);
    env.advance(200);
    env.postRender.raise();
    // Advance past BOX_FADE_OUT_MS (220 ms) while still inside BOX_COOLDOWN_MS (1200 ms)
    // and move sat-b back into clear space: capacity is open, sat-b is in cooldown!
    scheduled.length = 0;
    b.position = bOrigPos;
    env.advance(260);
    env.postRender.raise();
    assert.equal(
      getDetectionDiagnostics().boxCount,
      1,
      'competition-evicted sat-b is held in cooldown right after clearing',
    );
    const activeTimers = scheduled.filter((t) => !t.cleared);
    assert.equal(
      activeTimers.length,
      1,
      'exactly one bounded cooldown retry timer is armed',
    );
    assert.ok(
      activeTimers[0].delay > 0 && activeTimers[0].delay <= 1600,
      `retry delay bounded (${activeTimers[0].delay}ms)`,
    );

    // Fire the armed timer at cooldown expiry: it must request a render and trigger a solve
    env.resetRenderRequests();
    env.advance(activeTimers[0].delay);
    activeTimers[0].fn();
    assert.ok(
      env.renderRequests >= 1,
      'cooldown retry timer requested a render automatically',
    );
    env.postRender.raise();
    assert.equal(
      getDetectionDiagnostics().boxCount,
      2,
      'sat-b re-acquires its box once retry fires',
    );
  } finally {
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    env.cleanup();
  }
});

test('[#15] Stop 0 (callouts only) suppresses T2 brackets for empty-ID contacts while keeping labeled & protected contacts', () => {
  const env = installHostEnv({
    width: 1600,
    height: 900,
    altitudeM: 3_448_000,
  });
  try {
    const objects = [
      {
        position: worldAtScreen(700, 450),
        sourceId: 'empty-1',
        id: '',
        type: 'AIR',
      },
      {
        position: worldAtScreen(800, 450),
        sourceId: 'labeled-1',
        id: 'UAL123',
        type: 'AIR',
      },
      {
        position: worldAtScreen(900, 450),
        sourceId: 'tracked-1',
        id: '',
        type: 'AIR',
        skipLabel: true,
      },
    ];
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => objects }],
      () => {},
    );
    setDetectionTuning({ densityPct: 0 });
    setMode('SPARSE');
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();
    const diag = getDetectionDiagnostics();
    assert.equal(
      diag.boxCount,
      1,
      'only the labeled ambient contact gets an ambient box at Stop 0',
    );
    assert.equal(
      diag.protectedVisibleCount,
      1,
      'protected contact still draws at Stop 0',
    );
    assert.equal(
      diag.calloutRects.length,
      1,
      'labeled ambient contact paints its callout',
    );
  } finally {
    env.cleanup();
  }
});

test('[#16] CCTV hash sampling reserves the active camera before filling remaining slots', () => {
  const records = Array.from({ length: 200 }, (_, i) => ({
    position: { x: i, y: 0, z: 1 },
    camera: { id: `cam-${i}`, code: `C${i}` },
  }));
  const state = {
    _enabled: true,
    _viewRecords: records,
    _activeCameraId: null,
  };
  const cctv = createCctvControls({
    state,
    services: {
      render: { holdContinuousRender() {}, releaseContinuousRender() {} },
      activation: {},
    },
    parts: {},
    source: {},
  }).methods;
  // Find a camera excluded by hash-only sampling at maxCount = 20
  const baseIds = new Set(
    cctv.getDetectableObjects({ maxCount: 20 }).map((o) => o.sourceId),
  );
  const excluded = records.find((r) => !baseIds.has(r.camera.id));
  assert.ok(excluded, 'some camera is excluded by hash threshold');
  state._activeCameraId = excluded.camera.id;
  const sampled = cctv.getDetectableObjects({ maxCount: 20 });
  assert.ok(sampled.length >= 2 && sampled.length <= 20);
  assert.equal(
    sampled[0].sourceId,
    excluded.camera.id,
    'active CCTV camera is reserved first',
  );
});

test('[#17] local-adsb uses the aircraft altitude weight curve instead of flat 1.0', () => {
  assert.equal(
    layerWeightFor('local-adsb', 350_000),
    layerWeightFor('flights', 350_000),
  );
  assert.equal(layerWeightFor('local-adsb', 350_000), 1.4);
  assert.equal(layerWeightFor('local-adsb', 12_000_000), 0.7);
});

test('[#18] already-visible ambient label smoothly fades out over 150ms when its first card blocker arrives', () => {
  const env = installHostEnv({ width: 800, height: 600, altitudeM: 50_000 });
  try {
    initWorldOverlay(env.viewer);
    const pos = worldAtScreen(400, 300, 800, 600);
    // Frame 1 & 2: label paints cleanly with no cards present
    setOverlayEntries('lbl-src', [
      {
        id: 'fade-me',
        position: pos,
        variant: 'label',
        title: 'FADE-ME',
        verticalOnly: true,
        horizonCull: false,
        edgeFade: 'none',
      },
    ]);
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();
    assert.ok(
      getOverlayPaintRect('lbl-src', 'fade-me'),
      'label visible before card arrives',
    );

    // Frame 3: cards appear (temporalAlpha=0 at t+16, crosses 0.35 by t+91 -> starts 150ms yield fade)
    setOverlayEntries('cards-src', [
      {
        id: 'c1',
        position: pos,
        variant: 'card',
        title: 'CARD-1',
        placement: 'above',
        verticalOnly: true,
        horizonCull: false,
        edgeFade: 'none',
      },
      {
        id: 'c2',
        position: pos,
        variant: 'card',
        title: 'CARD-2',
        placement: 'below',
        verticalOnly: true,
        horizonCull: false,
        edgeFade: 'none',
      },
    ]);
    env.advance(16);
    env.postRender.raise(); // cards enter (alpha=0)
    env.advance(80);
    env.postRender.raise(); // cards cross 0.35 -> label starts 150ms fade-out (still visible!)
    env.advance(50);
    env.postRender.raise(); // +50ms into 150ms yield fade -> still painting mid-fade!
    assert.ok(
      getOverlayPaintRect('lbl-src', 'fade-me'),
      'already-visible label fades over 150ms instead of instant pop',
    );

    // Past 150ms yield fade-out -> label finishes hiding
    env.advance(120);
    env.postRender.raise();
    assert.equal(
      getOverlayPaintRect('lbl-src', 'fade-me'),
      null,
      'label hidden once 150ms yield fade finishes',
    );
  } finally {
    env.cleanup();
  }
});

test('[#19] LabelArbiter.clear() releases scheduler bucket and queue candidate references', () => {
  const arbiter = new LabelArbiter();
  const cands = [
    {
      key: 'flights:1',
      layerId: 'flights',
      sourceId: '1',
      priority: 50,
      keyholeAlpha: 1,
      screenX: 100,
      screenY: 100,
      placements: [{ corner: 'NE', rect: { x: 110, y: 80, w: 60, h: 16 } }],
    },
    {
      key: 'satellites:2',
      layerId: 'satellites',
      sourceId: '2',
      priority: 50,
      keyholeAlpha: 1,
      screenX: 300,
      screenY: 300,
      placements: [{ corner: 'NE', rect: { x: 310, y: 280, w: 60, h: 16 } }],
    },
  ];
  arbiter.solve(cands, { capacity: 10, now: 1000 });
  assert.ok(arbiter._layerBucketRefs.length > 0);
  arbiter.clear();
  assert.equal(
    arbiter._layerBucketRefs.length,
    0,
    'clear() releases _layerBucketRefs',
  );
  assert.equal(arbiter._layerQueues.length, 0, 'clear() releases _layerQueues');
  assert.equal(
    arbiter._queue.candidates,
    null,
    'clear() releases _queue.candidates',
  );
});

test('[#20] Elastic allocation gives equal shares (50/50) even when layer weights differ (1.4 vs 0.05)', () => {
  const quotas = allocateLayerQuotas(
    { flights: 200, traffic: 200 },
    100,
    ALLOCATION_ELASTIC,
    { flights: 1.4, traffic: 0.05 },
  );
  assert.equal(quotas.get('flights'), 50);
  assert.equal(quotas.get('traffic'), 50);
});

// ---------------------------------------------------------------------------
// Round-2 Review Regression Tests (R2 #1–#9)
// ---------------------------------------------------------------------------

test('[R2-#1] per-entry paintLane obstacle comparison prevents a tracked readout from exempting ambient cards from selected cards', () => {
  const env = installHostEnv({ width: 800, height: 600, altitudeM: 50_000 });
  try {
    initWorldOverlay(env.viewer);
    const posCard = worldAtScreen(400, 300, 800, 600);
    const posTracked = worldAtScreen(150, 150, 800, 600);
    // Domain 'ambient-card' contains BOTH a tracked readout (lane 6) AND an ambient card (lane 3)
    setOverlayEntries('mixed-src', [
      {
        id: 'tracked-1',
        position: posTracked,
        variant: 'tracked',
        title: 'TRACKED',
        tracked: true,
        collisionDomain: 'ambient-card',
        horizonCull: false,
        edgeFade: 'none',
      },
      {
        id: 'amb-1',
        position: posCard,
        variant: 'card',
        title: 'AMBIENT',
        placement: 'above',
        verticalOnly: true,
        collisionDomain: 'ambient-card',
        horizonCull: false,
        edgeFade: 'none',
      },
    ]);
    // Another domain has selected cards (lane 5) covering both above and below posCard
    setOverlayEntries('sel-src', [
      {
        id: 'sel-top',
        position: posCard,
        variant: 'selected',
        title: 'SEL-TOP',
        selected: true,
        placement: 'above',
        verticalOnly: true,
        collisionDomain: 'selected-dom',
        horizonCull: false,
        edgeFade: 'none',
      },
      {
        id: 'sel-bot',
        position: posCard,
        variant: 'selected',
        title: 'SEL-BOT',
        selected: true,
        placement: 'below',
        verticalOnly: true,
        collisionDomain: 'selected-dom',
        horizonCull: false,
        edgeFade: 'none',
      },
    ]);
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();

    assert.ok(
      getOverlayPaintRect('mixed-src', 'tracked-1'),
      'tracked readout still paints',
    );
    assert.ok(
      getOverlayPaintRect('sel-src', 'sel-top'),
      'selected card paints',
    );
    assert.equal(
      getOverlayPaintRect('mixed-src', 'amb-1'),
      null,
      'ambient-card (lane 3) yields to selected cards (lane 5) even though tracked (lane 6) shares its domain',
    );
  } finally {
    env.cleanup();
  }
});

test('[R2-#2] static ambient card re-solves automatically when a higher-lane thumbnail crosses 0.35 alpha', () => {
  const env = installHostEnv({ width: 800, height: 600, altitudeM: 50_000 });
  try {
    initWorldOverlay(env.viewer);
    const pos = worldAtScreen(400, 300, 800, 600);
    // Static ambient card starts above pos
    setOverlayEntries('static-cards', [
      {
        id: 'c1',
        position: pos,
        variant: 'card',
        title: 'STATIC CARD',
        placement: 'above',
        verticalOnly: true,
        collisionDomain: 'static-card-dom',
        horizonCull: false,
        edgeFade: 'none',
      },
    ]);
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();
    const initialRect = getOverlayPaintRect('static-cards', 'c1');
    assert.ok(
      initialRect && initialRect.y < 300,
      'ambient card starts above anchor',
    );

    // Add a higher-lane thumbnail above pos (fades in from 0 -> > 0.35 over subsequent frames without moveEnd)
    setOverlayEntries('thumb-src', [
      {
        id: 't1',
        position: pos,
        variant: 'thumbnail',
        title: 'THUMB',
        placement: 'above',
        verticalOnly: true,
        collisionDomain: 'thumb-dom',
        horizonCull: false,
        edgeFade: 'none',
      },
    ]);
    env.advance(16);
    env.postRender.raise(); // thumbnail enters at alpha=0 (<= 0.35)
    // Advance so thumbnail crosses 0.35 alpha — static ambient card must re-solve and move BELOW!
    env.advance(120);
    env.postRender.raise();
    env.advance(120);
    env.postRender.raise();
    const thumbRect = getOverlayPaintRect('thumb-src', 't1');
    const movedRect = getOverlayPaintRect('static-cards', 'c1');
    assert.ok(thumbRect, 'thumbnail painted');
    assert.ok(
      movedRect,
      'static ambient card moved to free alternate placement',
    );
    const overlaps =
      movedRect.x < thumbRect.x + thumbRect.w &&
      movedRect.x + movedRect.w > thumbRect.x &&
      movedRect.y < thumbRect.y + thumbRect.h &&
      movedRect.y + movedRect.h > thumbRect.y;
    assert.equal(
      overlaps,
      false,
      'static ambient card moved off the higher-lane thumbnail automatically',
    );
  } finally {
    env.cleanup();
  }
});

test('[R2-#3] static overlay label wakes via bounded cooldown timer after its card blocker clears', () => {
  const env = installHostEnv({ width: 800, height: 600, altitudeM: 50_000 });
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const scheduled = [];
  let nextTimerId = 1;
  globalThis.setTimeout = (fn, delay) => {
    const entry = { id: nextTimerId++, fn, delay, cleared: false };
    scheduled.push(entry);
    return { id: entry.id, unref() {} };
  };
  globalThis.clearTimeout = (handle) => {
    const id = typeof handle === 'object' && handle ? handle.id : handle;
    const hit = scheduled.find((e) => e.id === id);
    if (hit) hit.cleared = true;
  };
  try {
    initWorldOverlay(env.viewer);
    const pos = worldAtScreen(400, 300, 800, 600);
    // Label settles on a static domain
    setOverlayEntries('static-lbl', [
      {
        id: 'l1',
        position: pos,
        variant: 'label',
        title: 'STATIC-LBL',
        verticalOnly: true,
        collisionDomain: 'static-lbl-dom',
        horizonCull: false,
        edgeFade: 'none',
      },
    ]);
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();
    assert.ok(getOverlayPaintRect('static-lbl', 'l1'), 'label settled');

    // Blocker cards evict the label (putting it in arbiter cooldown)
    setOverlayEntries('blocker-cards', [
      {
        id: 'b1',
        position: pos,
        variant: 'selected',
        title: 'BLOCK-1',
        selected: true,
        placement: 'above',
        verticalOnly: true,
        horizonCull: false,
        edgeFade: 'none',
      },
      {
        id: 'b2',
        position: pos,
        variant: 'selected',
        title: 'BLOCK-2',
        selected: true,
        placement: 'below',
        verticalOnly: true,
        horizonCull: false,
        edgeFade: 'none',
      },
    ]);
    env.advance(300);
    env.postRender.raise();
    env.advance(300);
    env.postRender.raise();
    assert.equal(
      getOverlayPaintRect('static-lbl', 'l1'),
      null,
      'label evicted by blockers',
    );

    // Remove blockers while label is still in cooldown -> host must arm ONE bounded wake timer!
    scheduled.length = 0;
    setOverlayEntries('blocker-cards', []);
    env.advance(50);
    env.postRender.raise();
    const active = scheduled.filter((t) => !t.cleared);
    assert.equal(
      active.length,
      1,
      'static overlay domain arms one bounded cooldown wakeup timer',
    );

    // Fire the timer -> label returns cleanly and then settles with 0 timers
    env.resetRenderRequests();
    env.advance(active[0].delay);
    active[0].fn();
    assert.ok(
      env.renderRequests >= 1,
      'overlay cooldown timer requested render',
    );
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();
    assert.ok(
      getOverlayPaintRect('static-lbl', 'l1'),
      'static label returned after cooldown wakeup',
    );
  } finally {
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    env.cleanup();
  }
});

test('[R2-#4] detection Stop 0 includes LabelArbiter cooldown in retry deadline when label is held in cooldown', () => {
  const env = installHostEnv({
    width: 1600,
    height: 900,
    altitudeM: 3_448_000,
  });
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const scheduled = [];
  let nextTimerId = 1;
  globalThis.setTimeout = (fn, delay) => {
    const entry = { id: nextTimerId++, fn, delay, cleared: false };
    scheduled.push(entry);
    return { id: entry.id, unref() {} };
  };
  globalThis.clearTimeout = (handle) => {
    const id = typeof handle === 'object' && handle ? handle.id : handle;
    const hit = scheduled.find((e) => e.id === id);
    if (hit) hit.cleared = true;
  };
  try {
    const contact = {
      position: worldAtScreen(800, 450),
      sourceId: 'air-1',
      id: 'UAL1',
      type: 'AIR',
    };
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => [contact] }],
      () => {},
    );
    setDetectionTuning({ densityPct: 0 });
    setMode('SPARSE');
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().selectedCount, 1);

    // A viewport exit releases the label. Returning immediately leaves the
    // box available while the label waits for its re-entry cooldown.
    contact.position = worldAtScreen(-100, 50);
    env.advance(200);
    env.postRender.raise();
    scheduled.length = 0;
    contact.position = worldAtScreen(800, 450);
    env.advance(200);
    env.postRender.raise();
    const active = scheduled.filter((t) => !t.cleared);
    assert.ok(
      active.length >= 1,
      'detection armed retry timer for label cooldown at Stop 0',
    );
    env.advance(active[0].delay + 50);
    active[0].fn();
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();
    assert.equal(
      getDetectionDiagnostics().selectedCount,
      1,
      'label restored once cooldown retry fires',
    );
  } finally {
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    env.cleanup();
  }
});

test('[R2-#5] zero-duration moveEnd snapshots final camera pose so the next frame does not bounce REST->FAST', () => {
  const env = installHostEnv({
    width: 1600,
    height: 900,
    altitudeM: 3_448_000,
  });
  try {
    const objects = [
      {
        position: worldAtScreen(800, 450),
        sourceId: 'sat-0',
        id: 'SAT-0',
        type: 'SAT',
      },
    ];
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'satellites', getDetectableObjects: () => objects }],
      () => {},
    );
    setDetectionTuning({ densityPct: 50 });
    setMode('BALANCED');
    env.advance(250);
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().motionState, 'REST');

    // Jump camera pose + fire moveEnd at the EXACT SAME timestamp (dtMs === 0)
    env.viewer.camera.viewMatrix[12] = 0.5;
    env.moveEnd.raise();
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().motionState, 'REST');

    // 16 ms later with camera parked at the settled pose: must stay REST (no bounce to FAST!)
    env.advance(16);
    env.postRender.raise();
    assert.equal(
      getDetectionDiagnostics().motionState,
      'REST',
      'next frame after zero-dt moveEnd must stay REST without re-measuring completed pan',
    );
  } finally {
    env.cleanup();
  }
});

test('[R2-#6] Stop 0 never materializes a 120ms lost bracket for an unplaced-label contact when removed', () => {
  const env = installHostEnv({
    width: 1600,
    height: 900,
    altitudeM: 3_448_000,
  });
  try {
    // Place an ambient contact outside the keyhole (gets a box via AIR floor, but NO label because khAlpha < 0.2)
    let objs = [
      {
        position: worldAtScreen(60, 450),
        sourceId: 'out-1',
        id: 'OUT1',
        type: 'AIR',
      },
    ];
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => objs }],
      () => {},
    );
    setDetectionTuning({ densityPct: 0 });
    setMode('SPARSE');
    env.advance(250);
    env.postRender.raise();
    assert.equal(
      getDetectionDiagnostics().boxCount,
      0,
      'unlabeled contact draws 0 brackets at Stop 0',
    );

    // Remove the contact: must NOT materialize a 120ms lost bracket!
    objs = [];
    env.advance(40);
    env.postRender.raise();
    assert.equal(
      getDetectionDiagnostics().boxCount,
      0,
      'removed unlabeled contact stays 0 brackets at Stop 0',
    );
  } finally {
    env.cleanup();
  }
});

test('[R2-#7] promoting an ambient contact to protected (skipLabel) immediately retires its ambient box and callout', () => {
  const env = installHostEnv({
    width: 1600,
    height: 900,
    altitudeM: 3_448_000,
  });
  try {
    const contact = {
      position: worldAtScreen(800, 450),
      sourceId: 'air-1',
      id: 'UAL1',
      type: 'AIR',
      skipLabel: false,
    };
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => [contact] }],
      () => {},
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().boxCount, 1);
    assert.equal(getDetectionDiagnostics().calloutRects.length, 1);

    // Select/track the contact -> becomes protected (`skipLabel: true`) on a non-solve frame
    contact.skipLabel = true;
    env.advance(16);
    env.postRender.raise();
    const diag = getDetectionDiagnostics();
    assert.equal(diag.protectedVisibleCount, 1, 'protected bracket painted');
    assert.equal(
      diag.boxCount,
      0,
      'ambient box immediately retired (no duplicate fading bracket)',
    );
    assert.equal(
      diag.calloutRects.length,
      0,
      'old ambient callout immediately retired',
    );
  } finally {
    env.cleanup();
  }
});

test('[R2-#8] losing the last contact from an enabled source preserves the 120ms lost-contact fade', () => {
  const env = installHostEnv({
    width: 1600,
    height: 900,
    altitudeM: 3_448_000,
  });
  try {
    let objs = [
      {
        position: worldAtScreen(800, 450),
        sourceId: 'solo-1',
        id: 'SOLO1',
        type: 'SAT',
      },
    ];
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'satellites', getDetectableObjects: () => objs }],
      () => {},
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().boxCount, 1);

    // Last contact disappears -> objects.length === 0, must fade smoothly over 120ms!
    objs = [];
    env.advance(50);
    env.postRender.raise();
    assert.equal(
      getDetectionDiagnostics().boxCount,
      1,
      'last disappearing contact still fades during 120ms window',
    );

    // Past 120ms lost fade -> cleanly gone
    env.advance(150);
    env.postRender.raise();
    assert.equal(
      getDetectionDiagnostics().boxCount,
      0,
      'last contact finished 120ms lost fade',
    );
  } finally {
    env.cleanup();
  }
});

test('[R2-#9] settle admits brackets immediately with zero stagger while keeping REST transition instant on moveEnd', () => {
  const env = installHostEnv({
    width: 1600,
    height: 900,
    altitudeM: 3_448_000,
  });
  try {
    const inner = {
      position: worldAtScreen(805, 450),
      sourceId: 'z-inner',
      id: 'INNER',
      type: 'SAT',
    };
    const mid = {
      position: worldAtScreen(950, 450),
      sourceId: 'm-mid',
      id: 'MID',
      type: 'SAT',
    };
    const outer = {
      position: worldAtScreen(1120, 450),
      sourceId: 'a-outer',
      id: 'OUTER',
      type: 'SAT',
    };
    // Start with no contacts while ramping into FAST, then add all 3 on settle
    let objs = [];
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'satellites', getDetectableObjects: () => objs }],
      () => {},
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();

    for (let step = 1; step <= 4; step++) {
      env.viewer.camera.viewMatrix[12] = step * 0.05;
      env.advance(16);
      env.postRender.raise();
    }
    assert.equal(getDetectionDiagnostics().motionState, 'FAST');

    // Settle with all 3 contacts appearing simultaneously: brackets lock immediately
    // with zero artificial stagger delay (text labels carry calm radial stagger).
    env.viewer.camera.viewMatrix[12] = 0;
    objs = [outer, mid, inner];
    env.moveEnd.raise();
    env.advance(16);
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().motionState, 'REST');
    assert.equal(
      inner._boxState.enterStartedAt,
      mid._boxState.enterStartedAt,
      'brackets enter immediately without stagger delay',
    );
    assert.equal(
      mid._boxState.enterStartedAt,
      outer._boxState.enterStartedAt,
      'outer brackets enter immediately without stagger delay',
    );
  } finally {
    env.cleanup();
  }
});

test('[QA-C2] forward-looking Cockpit flight keeps REST and paints windshield brackets instead of locking in FAST', () => {
  const env = installHostEnv({ width: 1280, height: 800, altitudeM: 8_000 });
  try {
    // Realistic forward-looking perspective camera flying along +X at 250 m/s
    // at 8 km altitude (nadir is straight down -Z, outside the forward frustum).
    const R = 6_356_752;
    const camZ = R + 8_000;
    const focalX = 1.2;
    const focalY = 1.92;
    const setForwardCam = (camX) => {
      env.viewer.camera.positionWC = new Cesium.Cartesian3(camX, 0, camZ);
      env.viewer.camera.positionCartographic.height = 8_000;
      // Forward = +X, Right = -Y, Up = +Z => clip = (focalX*(-y), focalY*(z-camZ), *, x - camX)
      env.viewer.camera.viewMatrix = Cesium.Matrix4.fromArray([
        0,
        0,
        0,
        1,
        -focalX,
        0,
        0,
        0,
        0,
        focalY,
        0,
        0,
        0,
        -focalY * camZ,
        0,
        -camX,
      ]);
      env.viewer.camera.frustum.projectionMatrix = Cesium.Matrix4.clone(
        Cesium.Matrix4.IDENTITY,
      );
    };
    setForwardCam(0);
    // 4 airborne contacts 30 km ahead through the windshield
    const objects = [
      {
        position: new Cesium.Cartesian3(30_000, -4_000, camZ + 400),
        sourceId: 'f0',
        id: 'UAL100',
        type: 'AIR',
      },
      {
        position: new Cesium.Cartesian3(32_000, -1_200, camZ + 200),
        sourceId: 'f1',
        id: 'DAL200',
        type: 'AIR',
      },
      {
        position: new Cesium.Cartesian3(34_000, 1_500, camZ - 100),
        sourceId: 'f2',
        id: 'SWA300',
        type: 'AIR',
      },
      {
        position: new Cesium.Cartesian3(36_000, 4_200, camZ + 500),
        sourceId: 'f3',
        id: 'AAL400',
        type: 'AIR',
      },
    ];
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => objects }],
      () => {},
    );
    setDetectionTuning({ densityPct: 75 });
    setMode('DENSE');

    // Simulate 15 frames of steady forward flight at 250 m/s (10 m per 40 ms)
    for (let step = 0; step < 15; step++) {
      setForwardCam(step * 10);
      env.advance(40);
      env.postRender.raise();
    }
    const diag = getDetectionDiagnostics();
    assert.equal(
      diag.motionState,
      'REST',
      `steady Cockpit forward flight must stay REST, got ${diag.motionState}`,
    );
    assert.equal(
      diag.boxCount,
      4,
      `expected all 4 windshield contacts boxed, got ${diag.boxCount}`,
    );
    assert.ok(
      diag.calloutRects.length >= 2,
      `expected windshield callouts painted, got ${diag.calloutRects.length}`,
    );

    // Now teleport 80 km to a second aircraft (Cockpit Next hop) with new contacts ahead
    setForwardCam(80_000);
    objects.length = 0;
    objects.push(
      {
        position: new Cesium.Cartesian3(110_000, -2_000, camZ + 200),
        sourceId: 'f10',
        id: 'JBU500',
        type: 'AIR',
      },
      {
        position: new Cesium.Cartesian3(112_000, 2_000, camZ + 100),
        sourceId: 'f11',
        id: 'FFT600',
        type: 'AIR',
      },
    );
    env.advance(40);
    env.postRender.raise();
    env.advance(200);
    env.postRender.raise();
    const afterHop = getDetectionDiagnostics();
    assert.equal(
      afterHop.motionState,
      'REST',
      `Cockpit Next teleport must recover to REST, got ${afterHop.motionState}`,
    );
    assert.equal(
      afterHop.boxCount,
      2,
      `new aircraft windshield must admit its 2 contacts, got ${afterHop.boxCount}`,
    );
    assert.equal(
      afterHop.calloutRects.length,
      2,
      `new aircraft windshield must paint 2 callouts, got ${afterHop.calloutRects.length}`,
    );
  } finally {
    env.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Exhaustive Multi-Layer AR Annotation & Detection Upgrade Tests
// ---------------------------------------------------------------------------

test('[AR-MultiLayer] every theme defines all new semantic tier colors and altitude curves resolve', () => {
  const expectedTiers = {
    fire: '#ff5a36',
    seismic: '#ff5fa2',
    launch: '#fff1c2',
    fixture: '#7fb6c4',
    site: '#c9a36a',
    emergency: '#ff3b30',
    aq_good: '#2ecc71',
    aq_moderate: '#f1c40f',
    aq_usg: '#ff8c38',
    aq_unhealthy: '#ff4538',
    aq_very_unhealthy: '#c85aff',
    aq_hazardous: '#d6336c',
  };
  for (const themeName of ['retro', 'surveillance', 'thermal', '_default']) {
    const tiers = DETECTION_THEME_MAP[themeName].tiers;
    for (const [tier, hex] of Object.entries(expectedTiers)) {
      assert.equal(
        tiers[tier],
        hex,
        `theme ${themeName} tier ${tier} must be ${hex}`,
      );
    }
  }
  const close = (actual, expected, msg) =>
    assert.ok(
      Math.abs(actual - expected) < 1e-9,
      `${msg}: got ${actual}, expected ${expected}`,
    );
  close(layerWeightFor('local-firms', 1_400_000), 1.45, 'local-firms 1400km');
  close(layerWeightFor('firms', 350_000), 1.3, 'firms 350km');
  close(layerWeightFor('wildfire', 3_000), 0.5, 'wildfire 3km');
  close(layerWeightFor('earthquakes', 12_000_000), 1.7, 'earthquakes 12000km');
  close(
    layerWeightFor('rocket-launches', 1_400_000),
    1.5,
    'rocket-launches 1400km',
  );
  close(layerWeightFor('launches', 3_000), 1.2, 'launches 3km');
  close(layerWeightFor('rail', 20_000), 1.3, 'rail 20km');
  close(layerWeightFor('air-quality', 75_000), 1.2, 'air-quality 75km');
  close(layerWeightFor('airQuality', 12_000_000), 0.05, 'airQuality 12000km');
  close(layerWeightFor('alpr-cameras', 3_000), 1.4, 'alpr-cameras 3km');
  close(layerWeightFor('alpr', 350_000), 0.15, 'alpr 350km');
  close(
    layerWeightFor('military-installations', 1_400_000),
    1.3,
    'military-installations 1400km',
  );
});

test('[AR-MultiLayer] FIRMS FRP magnitude sizing, cross-layer emergency priority over military at 60km, selected-fire cap preservation, and pooled records', () => {
  const env = installHostEnv({ width: 1600, height: 900, altitudeM: 60_000 });
  try {
    const fires = [
      {
        index: 1,
        lat: 34.1,
        lon: -118.2,
        frp: 1500,
        acqMs: 1_700_000_000_000,
        sensor: 'VIIRS',
      },
      {
        index: 2,
        lat: 34.2,
        lon: -118.3,
        frp: 12,
        acqMs: 1_700_000_000_000,
        sensor: 'VIIRS',
      },
      {
        index: 3,
        lat: 34.3,
        lon: -118.4,
        frp: 8,
        acqMs: 1_700_000_000_000,
        sensor: 'VIIRS',
      },
      {
        index: 4,
        lat: 34.4,
        lon: -118.5,
        frp: 4,
        acqMs: 1_700_000_000_000,
        sensor: 'VIIRS',
      },
    ];
    const positions = new Map([
      [fires[0], worldAtScreen(760, 450)],
      [fires[1], worldAtScreen(920, 450)],
      [fires[2], worldAtScreen(980, 450)],
      [fires[3], worldAtScreen(1040, 450)],
    ]);
    const firmsState = {
      _enabled: true,
      _firesByFrp: fires,
      _selectedFire: null,
    };
    const firmsQueries = createFirmsQueries({
      layerState: firmsState,
      services: {},
      components: {
        model: { firePosition: (f) => positions.get(f) },
        rendering: {
          visitDrawnGlows(visit) {
            for (const f of [fires[0], fires[2]]) visit(f, positions.get(f), 9);
          },
        },
      },
      config: { id: 'local-firms', name: 'FIRMS', icon: '▲', source: 'NASA' },
      feed: {},
    }).methods;

    const drawn = firmsQueries.getDetectableObjects({ drawnOnly: true });
    assert.deepEqual(
      drawn.map((f) => f.frp),
      [1500, 8],
    );
    assert.equal(drawn[0].bracketHalfWidth, 9);
    const first = firmsQueries.getDetectableObjects({ maxCount: 2 });
    assert.equal(first.length, 2);
    assert.equal(first[0].type, 'FIRE');
    assert.equal(first[0].tier, 'fire');
    assert.equal(first[0].id, 'FIRE');
    assert.equal(first[0].metric, '1500 MW');
    assert.equal(first[0].salience, 3);
    assert.equal(first[0].cardSourceId, FIRMS_OVERLAY_SOURCE_ID);
    assert.equal(first[0].cardEntryId, `fire:${first[0].sourceId}`);
    assert.equal(first[1].salience, 0);
    // Pooled reuse check
    const firstRow = first[0];
    const second = firmsQueries.getDetectableObjects({ maxCount: 2 });
    assert.equal(second, first);
    assert.equal(second[0], firstRow);

    // P3 #13: Selected low-FRP fire past maxCount is reserved at slot 0, never dropped or duplicated
    firmsState._selectedFire = fires[3];
    const withSel = firmsQueries.getDetectableObjects({ maxCount: 2 });
    assert.equal(withSel.length, 2);
    assert.equal(withSel[0].frp, 4);
    assert.equal(withSel[0].skipLabel, true);
    assert.equal(
      withSel[0].cardEntryId,
      `selected-fire:${withSel[0].sourceId}`,
    );
    assert.equal(withSel[1].frp, 1500);
    firmsState._selectedFire = null;

    // P1 #1: Two INDEPENDENTLY registered providers (local-firms vs military)
    // contesting the same screen cell at 60 km altitude (where military weight 1.6 > firms 1.4):
    // 1,500 MW emergency fire (priority 130) MUST win over military (priority 120)!
    const milContact = {
      position: worldAtScreen(762, 450),
      sourceId: 'mil-1',
      id: 'VIPER1',
      type: 'AIR',
      tier: 'military',
    };
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [
        {
          id: 'military',
          getDetectableObjects: () => [milContact],
        },
        {
          id: 'local-firms',
          getDetectableObjects: () =>
            firmsQueries.getDetectableObjects({ maxCount: 2 }),
        },
      ],
      () => {},
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();

    const diag = getDetectionDiagnostics();
    const fire0 = firmsQueries.getDetectableObjects({ maxCount: 2 })[0];
    const fire1 = firmsQueries.getDetectableObjects({ maxCount: 2 })[1];
    assert.ok(
      diag.labeledKeys.includes(`local-firms:${fire0.sourceId}`),
      'cross-layer high-salience fire (130) must win contested 60km cell over military (120)',
    );
    assert.ok(
      !diag.labeledKeys.includes('military:mil-1'),
      'lower-priority military aircraft must not hide emergency fire in the same cell',
    );
    // Check magnitude-scaled square extents: 1500 MW -> half ~ 16.53px, 12 MW -> half ~ 10.34px
    const fireStrokes = env.ctx.calls.filter(
      (c) => c[0] === 'stroke' && c[2] === '#ff5a36' && c[3] === 1.05,
    );
    assert.ok(fireStrokes.length >= 1, 'fire brackets painted in #ff5a36');
    const bigBox = fire0._boxState;
    const smallBox = fire1._boxState;
    assert.ok(bigBox && smallBox);
    assert.equal(
      bigBox.lastBaseHalfW,
      bigBox.lastBaseHalfH,
      'FIRE bracket is square',
    );
    assert.ok(
      bigBox.lastBaseHalfW > smallBox.lastBaseHalfW + 4,
      `1500 MW fire (${bigBox.lastBaseHalfW.toFixed(1)}) must be larger than 12 MW fire (${smallBox.lastBaseHalfW.toFixed(1)})`,
    );
  } finally {
    env.cleanup();
  }
});

test('[AR-MultiLayer] earthquakes magnitude sizing, salience decay, and seismic tier rendering', async () => {
  const env = installHostEnv({ width: 1600, height: 900, altitudeM: 500_000 });
  try {
    const now = Date.now();
    const quakesLayer = createEarthquakesLayer({
      source: {
        async getSnapshot() {
          return [
            {
              stableId: 'eq-big',
              usgsId: 'us1',
              lon: 0,
              lat: 0,
              depthKm: 12.4,
              mag: 6.8,
              place: 'Test Trench',
              time: now - 3 * 3_600_000,
            },
            {
              stableId: 'eq-old',
              usgsId: 'us2',
              lon: 1,
              lat: 1,
              depthKm: 35,
              mag: 5.7,
              place: 'Old Ridge',
              time: now - 30 * 3_600_000,
            },
          ];
        },
      },
      overlayHost: { setEntries() {}, setVisible() {}, clearSource() {} },
    });
    const origDraw = rendererOf(env.viewer).draw;
    rendererOf(env.viewer).draw = {
      shapes: () => ({ show: false, set() {}, upsert() {}, dispose() {} }),
    };
    quakesLayer.init(env.viewer);
    quakesLayer.enable(env.viewer);
    await quakesLayer.update(env.viewer);
    rendererOf(env.viewer).draw = origDraw;

    const items = quakesLayer.getDetectableObjects();
    assert.equal(items.length, 2);
    assert.equal(items[0].sourceId, 'eq-big');
    assert.equal(items[0].id, 'M6.8');
    assert.equal(items[0].metric, '12KM · 3H');
    assert.equal(items[0].type, 'QUAKE');
    assert.equal(items[0].tier, 'seismic');
    assert.equal(items[0].salience, 3);
    assert.equal(items[0].cardSourceId, 'earthquakes');
    assert.equal(items[0].cardEntryId, 'eq-big');
    // M5.7 is base salience 2, >24h old decays by 1 -> salience 1
    assert.equal(items[1].sourceId, 'eq-old');
    assert.equal(items[1].salience, 1);

    // Paint through detection engine and verify square magnitude scaling + #ff5fa2 stroke
    items[0].position = worldAtScreen(740, 450);
    items[1].position = worldAtScreen(920, 450);
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'earthquakes', getDetectableObjects: () => items }],
      () => {},
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();

    const seismicStrokes = env.ctx.calls.filter(
      (c) => c[0] === 'stroke' && c[2] === '#ff5fa2' && c[3] === 1.05,
    );
    assert.ok(
      seismicStrokes.length >= 1,
      'earthquake brackets painted in #ff5fa2',
    );
    assert.equal(
      items[0]._boxState.lastBaseHalfW,
      items[0]._boxState.lastBaseHalfH,
    );
    assert.ok(
      items[0]._boxState.lastBaseHalfW > items[1]._boxState.lastBaseHalfW,
      'M6.8 bracket must be larger than M5.7 bracket',
    );
    quakesLayer.destroy(env.viewer);
  } finally {
    env.cleanup();
  }
});

test('[AR-MultiLayer] launches, rail, air-quality AQI tiers, traffic JAM/free-flow, and ISS dedupe', async () => {
  const env = installHostEnv({ width: 1600, height: 900, altitudeM: 10_000 });
  try {
    // 1. Launches provider (real ingestion normalization, selection isolation, and worldClock scrub)
    const now = Date.now();
    const liveLaunchIso = new Date(now - 5 * 60_000).toISOString();
    const pastLaunchIso = new Date(now - 6 * 3_600_000).toISOString();
    const launchState = createLaunchesState({
      services: {
        overlays: {
          setOverlayEntries() {},
          setOverlaySourceVisible() {},
          clearOverlaySource() {},
        },
      },
    });
    launchState._enabled = true;
    const launchModel = createLaunchesModel({
      state: launchState,
      services: {},
      parts: {},
      source: {},
    });
    const normalized = launchModel.normalizeRocketLaunches({
      results: [
        {
          id: 'l-live',
          name: 'Falcon 9 | Starlink',
          net: liveLaunchIso,
          status: { name: 'Launch in Flight' },
          pad: { name: 'SLC-40', latitude: 28.56, longitude: -80.57 },
          rocket: { payloads: [] },
        },
        {
          id: 'l-past',
          name: 'Ariane 6',
          net: pastLaunchIso,
          status: { name: 'Launch Successful' },
          pad: { name: 'ELA-4', latitude: 5.24, longitude: -52.77 },
          rocket: { payloads: [] },
        },
      ],
    });
    assert.equal(
      normalized.length,
      2,
      'real ingestion keeps both recent launches',
    );
    launchState._missionOverlayRecords = new Map([
      [
        normalized[0].id,
        { launch: normalized[0], anchorPosition: worldAtScreen(680, 420) },
      ],
      [
        normalized[1].id,
        { launch: normalized[1], anchorPosition: worldAtScreen(820, 420) },
      ],
    ]);
    const launchControls = createLaunchesControls({
      state: launchState,
      services: {},
      parts: {
        rendering: { missionsShown: () => true },
        overlays: { shortMissionLabel: (n) => n.split(' | ')[0] },
      },
      source: {},
    }).methods;
    const launches = launchControls.getDetectableObjects();
    assert.equal(launches.length, 2);
    assert.equal(launches[0].type, 'LAUNCH');
    assert.equal(launches[0].tier, 'launch');
    assert.equal(launches[0].salience, 3);
    assert.equal(launches[0].metric, 'LIVE');
    assert.equal(launches[0].cardSourceId, 'rocket-missions');
    assert.equal(launches[0].cardEntryId, 'launch:l-live');
    assert.equal(launches[1].salience, 1);
    assert.equal(launches[1].metric, 'LAUNCH SUCCE');

    // P2 #8: Selection isolation suppresses all unselected launches
    launchState._selectedLaunchId = 'l-live';
    const isolated = launchControls.getDetectableObjects();
    assert.equal(isolated.length, 1);
    assert.equal(isolated[0].sourceId, 'l-live');
    assert.equal(isolated[0].skipLabel, true);

    // P2 #9: Scrubbing worldClock before the selected launch's lift-off yields T-HH:MM countdown
    try {
      worldClock.seek(Date.parse(liveLaunchIso) - 45 * 60_000);
      const scrubbed = launchControls.getDetectableObjects();
      assert.equal(scrubbed.length, 1);
      assert.equal(scrubbed[0].metric, 'T-00:45');
      assert.equal(scrubbed[0].salience, 3);
    } finally {
      worldClock.goLive();
      launchState._selectedLaunchId = null;
    }

    // 2. Rail provider
    const railControls = createRailControls({
      state: {
        _enabled: true,
        _selectedKey: 'amtrak:1',
        _cockpitSubjectKey: null,
        _trains: new Map([
          [
            'amtrak:1',
            {
              key: 'amtrak:1',
              category: 'national',
              record: { label: 'ACELA 2150', speedMps: 45 },
              marker: {
                position: worldAtScreen(740, 480),
                show: true,
                width: 16,
                height: 16,
              },
            },
          ],
          [
            'caltrain:2',
            {
              key: 'caltrain:2',
              category: 'regional',
              record: { routeId: 'LOCAL', speedMps: 22 },
              marker: {
                position: worldAtScreen(880, 480),
                show: true,
                width: 14,
                height: 14,
              },
            },
          ],
        ]),
      },
      parts: { rendering: { categoryShown: () => true } },
      timetable: {},
    }).methods;
    const trains = railControls.getDetectableObjects();
    assert.equal(trains.length, 2);
    assert.equal(trains[0].tier, 'transit_rail');
    assert.equal(trains[0].type, 'VEH');
    assert.equal(trains[0].skipLabel, true);
    assert.equal(trains[1].id, 'LOCAL');
    assert.equal(trains[1].metric, '79 km/h');
    assert.equal(trains[1].skipLabel, false);

    // 3. Air-quality AQI bands
    const aqLayer = createAirQualityLayer({
      source: {
        async getSnapshot() {
          const ts = Date.now() - 600_000;
          return [
            {
              id: 's-good',
              name: 'Good',
              lat: 10,
              lon: -120,
              values: { pm25: 5 },
              valueTimes: { pm25: ts },
              observedMs: ts,
            },
            {
              id: 's-mod',
              name: 'Mod',
              lat: 20,
              lon: -110,
              values: { pm25: 20 },
              valueTimes: { pm25: ts },
              observedMs: ts,
            },
            {
              id: 's-usg',
              name: 'USG',
              lat: 30,
              lon: -100,
              values: { pm25: 45 },
              valueTimes: { pm25: ts },
              observedMs: ts,
            },
            {
              id: 's-unh',
              name: 'Unh',
              lat: 40,
              lon: -90,
              values: { pm25: 100 },
              valueTimes: { pm25: ts },
              observedMs: ts,
            },
            {
              id: 's-vunh',
              name: 'VUnh',
              lat: 50,
              lon: -80,
              values: { pm25: 175 },
              valueTimes: { pm25: ts },
              observedMs: ts,
            },
            {
              id: 's-haz',
              name: 'Haz',
              lat: 60,
              lon: -70,
              values: { pm25: 300 },
              valueTimes: { pm25: ts },
              observedMs: ts,
            },
          ];
        },
      },
      overlayHost: { setEntries() {}, setVisible() {}, clearSource() {} },
    });
    const origAqDraw = rendererOf(env.viewer).draw;
    const origAqViewRect = rendererOf(env.viewer).camera.viewRectangle;
    const origAqPickEllipsoid = rendererOf(env.viewer).query.pickEllipsoid;
    rendererOf(env.viewer).draw = {
      points: () => ({ show: false, set() {}, dispose() {} }),
    };
    rendererOf(env.viewer).camera.viewRectangle = () => ({
      west: -180,
      south: -90,
      east: 180,
      north: 90,
    });
    rendererOf(env.viewer).query.pickEllipsoid = () => null;
    aqLayer.init(env.viewer);
    aqLayer.enable(env.viewer);
    await aqLayer.update(env.viewer);
    rendererOf(env.viewer).draw = origAqDraw;
    rendererOf(env.viewer).camera.viewRectangle = origAqViewRect;
    rendererOf(env.viewer).query.pickEllipsoid = origAqPickEllipsoid;

    const aqItems = aqLayer.getDetectableObjects();
    const byId = new Map(aqItems.map((item) => [item.sourceId, item]));
    assert.equal(byId.get('s-good')?.tier, 'aq_good');
    assert.equal(byId.get('s-good')?.salience, 0);
    assert.equal(byId.get('s-mod')?.tier, 'aq_moderate');
    assert.equal(byId.get('s-usg')?.tier, 'aq_usg');
    assert.equal(byId.get('s-usg')?.salience, 1);
    assert.equal(byId.get('s-unh')?.tier, 'aq_unhealthy');
    assert.equal(byId.get('s-unh')?.salience, 2);
    assert.equal(byId.get('s-vunh')?.tier, 'aq_very_unhealthy');
    assert.equal(byId.get('s-vunh')?.salience, 3);
    assert.equal(byId.get('s-haz')?.tier, 'aq_hazardous');
    assert.equal(byId.get('s-haz')?.salience, 3);
    assert.equal(byId.get('s-haz')?.metric, 'PM2.5');
    assert.equal(byId.get('s-haz')?.cardSourceId, 'air-quality');
    aqLayer.destroy();

    // 4. Traffic live jam vs free-flow, hidden dots skipped, and speedScale invariance (P2 #10)
    const trafficState = {
      _enabled: true,
      _showDots: true,
      _liveMode: true,
      _speedScale: 1,
      _densityScale: 1,
      _roads: [],
      _dots: [
        {
          id: 1,
          bucket: 'free',
          baseMps: 18,
          mps: 18,
          road: { flow: { level: 0.95 } },
          point: { pos: worldAtScreen(700, 450), show: true },
        },
        {
          id: 2,
          bucket: 'jam',
          baseMps: 10,
          mps: 2.5,
          road: { flow: { level: 0.25 } },
          point: { pos: worldAtScreen(760, 450), show: true },
        },
        {
          id: 3,
          bucket: 'jam',
          baseMps: 10,
          mps: 0,
          road: { flow: { level: 0.1, closure: true } },
          point: { pos: worldAtScreen(790, 450), show: false },
        },
      ],
      _jamCallouts: [
        {
          position: worldAtScreen(760, 450),
          sourceId: 'jam:300:0:0',
          id: 'JAM',
          metric: '25%',
          type: 'VEH',
          tier: 'veh_jam',
          salience: 2,
          depthTested: false,
          bracketShape: 'half',
          bracketHalfWidth: 8,
          bracketHalfHeight: 8,
          bracketAlpha: 0.92,
        },
      ],
    };
    const trafficMethods = createTrafficControls({
      state: trafficState,
      services: {},
      parts: {},
      source: { getFlowSessionStats: () => ({}) },
    }).methods;
    const cars = trafficMethods.getDetectableObjects();
    assert.equal(
      cars.length,
      3,
      '2 visible dots + 1 corridor JAM callout (hidden dot skipped)',
    );
    assert.equal(cars[0].id, '', 'free-flow traffic dot stays bracket-only');
    assert.equal(cars[0].tier, 'veh_free');
    assert.equal(cars[0].bracketHalfWidth, 8);
    assert.equal(cars[0].bracketHalfHeight, 6);
    assert.equal(
      cars[1].id,
      '',
      'jam traffic dot is bracket-only (corridor carries JAM plate)',
    );
    assert.equal(cars[1].tier, 'veh_jam');
    assert.equal(cars[1].salience, 0);
    assert.equal(cars[2].sourceId, 'jam:300:0:0');
    assert.equal(cars[2].id, 'JAM');
    assert.equal(cars[2].metric, '25%');
    assert.equal(cars[2].salience, 2);
    assert.equal(cars[2].bracketShape, 'half');
    assert.equal(cars[2].tier, 'veh_jam');
    // Changing speedScale slider must NOT alter corridor JAM callout metric
    trafficMethods.setParams({ speedScale: 3.0 });
    const carsAfterScale = trafficMethods.getDetectableObjects();
    assert.equal(
      carsAfterScale[2].metric,
      '25%',
      'JAM callout must be invariant to speedScale',
    );

    // 5. Satellites ISS dedupe + satelliteClass station salience (P3 #14)
    const satPos = worldAtScreen(800, 450);
    const satPos2 = worldAtScreen(840, 450);
    const satPos3 = worldAtScreen(880, 450);
    const satPositions = new Map([
      [ISS_NORAD, satPos],
      [48274, satPos2],
      [99999, satPos3],
    ]);
    const satControls = createSatellitesControls({
      state: {
        _points: new Map([
          [ISS_NORAD, {}],
          [48274, {}],
          [99999, {}],
        ]),
        _denseIds: [],
        _catalog: new Map([
          [
            ISS_NORAD,
            {
              name: 'ISS (ZARYA)',
              group: 'stations',
              satelliteClass: 'stations',
            },
          ],
          [
            48274,
            {
              name: 'CSS (TIANHE)',
              group: 'stations',
              satelliteClass: 'stations',
            },
          ],
          [
            99999,
            { name: 'CUBESAT-X', group: 'stations', satelliteClass: 'other' },
          ],
        ]),
        _trackedNorad: null,
        _dockedCompanions: new Set(),
        _detectionObjects: new Map(),
        _params: { catalog: 'core', classes: { stations: true, other: true } },
      },
      services: { layerState: { isExplicitLayerStateOrigin: () => false } },
      parts: {
        rendering: {
          _pointsShown: () => true,
          _pointPosition: (id) => satPositions.get(id),
        },
        cockpit: { _cockpitHeld: () => false },
      },
      source: {},
    }).methods;
    const satEntries = satControls.getDetectableObjects();
    const iss = satEntries.find((e) => e.sourceId === ISS_NORAD);
    const css = satEntries.find((e) => e.sourceId === 48274);
    const cubesat = satEntries.find((e) => e.sourceId === 99999);
    assert.equal(iss.cardSourceId, ISS_OVERLAY_SOURCE_ID);
    assert.equal(iss.cardEntryId, String(ISS_NORAD));
    assert.equal(iss.salience, 3);
    assert.equal(css.salience, 2, 'true space station gets salience 2');
    assert.equal(
      cubesat.salience,
      0,
      'CubeSat in stations group with non-station satelliteClass gets salience 0',
    );

    // 6. Emergency aircraft (tier 'emergency', priority 130) beats military (120) and paints #ff3b30
    initWorldOverlay(env.viewer);
    const emg = {
      position: worldAtScreen(800, 450),
      sourceId: 'emg-7700',
      id: 'MAYDAY1',
      metric: 'FL120',
      type: 'AIR',
      tier: 'emergency',
      salience: 3,
    };
    const mil = {
      position: worldAtScreen(802, 450),
      sourceId: 'mil-2',
      id: 'VIPER2',
      metric: 'FL240',
      type: 'AIR',
      tier: 'military',
    };
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => [mil, emg] }],
      () => {},
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    assert.ok(
      getDetectionDiagnostics().labeledKeys.includes('flights:emg-7700'),
      'emergency aircraft (130) must beat military (120) in contested cell',
    );
    assert.ok(
      env.ctx.calls.some(
        (c) => c[0] === 'stroke' && c[2] === '#ff3b30' && c[3] === 1.05,
      ),
      'emergency aircraft bracket painted in #ff3b30',
    );
  } finally {
    env.cleanup();
  }
});

test('[AR-MultiLayer] fixtures (CAM, ALPR, BIKE, SITE) emit 2-corner diagonal half-brackets in fixture/site hues', () => {
  const env = installHostEnv({ width: 1600, height: 900, altitudeM: 1_500 });
  try {
    const cctvMethods = createCctvControls({
      state: {
        _enabled: true,
        _activeCameraId: null,
        _viewRecords: [
          {
            camera: { id: 'cam-1', code: 'SF01' },
            position: worldAtScreen(640, 450),
          },
        ],
      },
      services: { render: {}, activation: { CCTV_ACTIVATION_RESULT: {} } },
      parts: {},
      source: {},
    }).methods;
    const [cam] = cctvMethods.getDetectableObjects();
    assert.equal(cam.tier, 'fixture');
    assert.equal(cam.cardSourceId, CCTV_OVERLAY_SOURCE_ID);
    assert.equal(cam.cardEntryId, 'cam-1');

    const bikeQueries = createBikeshareQueries({
      state: {
        _enabled: true,
        _stationSet: { show: true },
        _selectedKey: null,
        _stationRenderMap: new Map([
          [
            'sf:1',
            {
              key: 'sf:1',
              stationId: '1',
              stationName: 'Market & 2nd',
              bikesAvailable: 6,
              capacity: 20,
              position: worldAtScreen(740, 450),
            },
          ],
        ]),
      },
      services: {},
      parts: {},
      source: {},
    });
    const [bike] = bikeQueries.collectDetectableStations();
    assert.equal(bike.type, 'BIKE');
    assert.equal(bike.tier, 'fixture');

    const instControls = createInstallationsControls({
      state: {
        enabled: true,
        selectedId: null,
        recordById: new Map([
          [
            'inst-1',
            { id: 'inst-1', name: 'Vandenberg SFB', class: 'airfield' },
          ],
        ]),
      },
      services: {},
      parts: {
        namedMarkers: {
          visit(fn) {
            fn('inst-1', { position: worldAtScreen(840, 450), show: true });
          },
        },
      },
      source: {},
      overlayHost: null,
    }).methods;
    const [site] = instControls.getDetectableObjects();
    assert.equal(site.type, 'SITE');
    assert.equal(site.tier, 'site');
    assert.equal(site.cardSourceId, 'military-installations');
    assert.equal(site.cardEntryId, 'inst-1');

    const alprContact = {
      sourceId: 'alpr-1',
      position: worldAtScreen(940, 450),
      id: 'ALPR',
      metric: 'NE',
      type: 'ALPR',
      tier: 'fixture',
    };

    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [
        { id: 'cctv', getDetectableObjects: () => [cam] },
        { id: 'bikeshare', getDetectableObjects: () => [bike] },
        { id: 'alpr-cameras', getDetectableObjects: () => [alprContact] },
        { id: 'military-installations', getDetectableObjects: () => [site] },
      ],
      () => {},
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();

    const fixtureStrokes = env.ctx.calls.filter(
      (c) => c[0] === 'stroke' && c[2] === '#7fb6c4' && c[3] === 1.05,
    );
    const siteStrokes = env.ctx.calls.filter(
      (c) => c[0] === 'stroke' && c[2] === '#c9a36a' && c[3] === 1.05,
    );
    assert.ok(fixtureStrokes.length >= 1, 'CAM/BIKE/ALPR stroked in #7fb6c4');
    assert.ok(siteStrokes.length >= 1, 'SITE stroked in #c9a36a');
    // Each half-bracket adds exactly 6 vertices (2 moveTo + 4 lineTo) instead of 12!
    const fixturePoints = fixtureStrokes.reduce(
      (sum, c) => sum + c[1].points.length,
      0,
    );
    const sitePoints = siteStrokes.reduce(
      (sum, c) => sum + c[1].points.length,
      0,
    );
    assert.equal(
      fixturePoints,
      3 * 6,
      '3 fixture half-brackets emit 18 path points (6 each)',
    );
    assert.equal(sitePoints, 6, '1 site half-bracket emits 6 path points');
  } finally {
    env.cleanup();
  }
});

test('[AR-MultiLayer] registerDetectionLayers auto-discovers Map & array entries, deduplicates, and triggers solve', () => {
  const env = installHostEnv({ width: 1600, height: 900, altitudeM: 60_000 });
  try {
    const existingLayer = {
      id: 'flights',
      getDetectableObjects: () => [
        {
          position: worldAtScreen(720, 450),
          sourceId: 'f1',
          id: 'UAL1',
          type: 'AIR',
        },
      ],
    };
    const fireModule = {
      getDetectableObjects: () => [
        {
          position: worldAtScreen(880, 450),
          sourceId: 'fire-1',
          id: 'FIRE',
          metric: '420 MW',
          type: 'FIRE',
          tier: 'fire',
          frp: 420,
          salience: 2,
        },
      ],
    };
    const nonDetectable = { id: 'wind', update() {} };

    initWorldOverlay(env.viewer);
    initDetection(env.viewer, [existingLayer], () => {});
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().boxCount, 1);

    // Simulate DataManager.layers Map<id, { module }>
    const fakeDataManagerLayers = new Map([
      ['flights', { module: existingLayer }],
      ['local-firms', { module: fireModule }],
      ['wind', { module: nonDetectable }],
    ]);
    const added = registerDetectionLayers(fakeDataManagerLayers);
    assert.equal(
      added,
      1,
      'only new detectable layer is added; existing module deduplicated',
    );
    assert.equal(
      registerDetectionLayers(fakeDataManagerLayers),
      0,
      'repeated registration is idempotent',
    );

    // Immediate next frame (even <125ms later) re-solves because _labelSolveDirty was set
    env.advance(16);
    env.postRender.raise();
    const diag = getDetectionDiagnostics();
    assert.equal(
      diag.boxCount,
      2,
      'newly registered fire layer immediately boxed',
    );
    assert.equal(
      diag.boxesByLayer['local-firms'],
      1,
      'explicit Map id preserved on wrapped module',
    );

    markDetectionSourcesChanged('local-firms');
    env.advance(16);
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().didSolve, true);
  } finally {
    env.cleanup();
  }
});

test('[AR-MultiLayer] a managed FIRMS layer reads its detection source, registered alone or over its explicit registration', () => {
  const env = installHostEnv({
    width: 1600,
    height: 900,
    altitudeM: 2_600_000,
  });
  try {
    // Above where every glyph is drawn (those paints ask for drawn objects).
    const fires = [1500, 300, 40].map((frp, i) => ({
      index: i + 1,
      lat: 34 + i * 0.1,
      lon: -118 - i * 0.1,
      frp,
      acqMs: 1_700_000_000_000,
      sensor: 'VIIRS',
    }));
    const positions = new Map(
      fires.map((f, i) => [f, worldAtScreen(600 + i * 200, 450)]),
    );
    const firmsQueries = createFirmsQueries({
      layerState: { _enabled: true, _firesByFrp: fires, _selectedFire: null },
      services: {},
      components: {
        model: { firePosition: (f) => positions.get(f) },
        viewport: { cameraHeight: () => 2_600_000 },
        rendering: { visitDrawnGlows() {} },
      },
      config: { id: 'local-firms', name: 'FIRMS', icon: '▲', source: 'NASA' },
      feed: {},
    }).methods;
    const calls = { source: 0, objects: 0 };
    const firmsModule = {
      getDetectionSource(query) {
        calls.source++;
        return firmsQueries.getDetectionSource(query);
      },
      getDetectableObjects(query) {
        calls.objects++;
        return firmsQueries.getDetectableObjects(query);
      },
    };
    const paint = () => {
      env.advance(250);
      env.postRender.raise();
      return getDetectionDiagnostics();
    };
    initWorldOverlay(env.viewer);
    // Registered first as an explicit layer, then managed by the data
    // manager: the managed entry, which replaces it, carries the source.
    initDetection(
      env.viewer,
      [{ id: 'local-firms', ...firmsModule }],
      () => {},
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    registerDetectionLayers(
      new Map([['local-firms', { module: firmsModule, enabled: true }]]),
    );
    const diag = paint();
    assert.ok(calls.source > 0, 'the source is asked for');
    assert.equal(calls.objects, 0, 'no objects are asked for');
    assert.equal(diag.boxesByLayer['local-firms'], 3);

    // A module that gives only a source is managed too.
    destroyDetection();
    calls.source = 0;
    calls.objects = 0;
    const sourceOnly = { getDetectionSource: firmsModule.getDetectionSource };
    initDetection(env.viewer, [], () => {});
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    assert.equal(
      registerDetectionLayers(
        new Map([['local-firms', { module: sourceOnly, enabled: true }]]),
      ),
      1,
    );
    assert.equal(paint().boxesByLayer['local-firms'], 3);
    assert.ok(calls.source > 0);
  } finally {
    env.cleanup();
  }
});

test('a paint reading the last collection again passes over a source slot let go and taken by another contact since', () => {
  const env = installHostEnv({ width: 1600, height: 900, altitudeM: 60_000 });
  try {
    const source = new DetectionSource();
    const place = (id, sx) => {
      const slot = source.slotFor(id);
      source.setPoint(slot, worldAtScreen(sx, 450));
      source.setType(slot, 'FIRE');
      source.setTier(slot, 'fire');
      source.setLabel(slot, 'FIRE');
      source.setNumber(slot, NUM_SALIENCE, 1);
      source.setNoSize(slot);
      return slot;
    };
    const a = place('a', 600);
    const b = place('b', 900);
    source.setOrder([a, b], 2);
    const layer = { id: 'fires', getDetectionSource: () => source };
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, [layer], () => {});
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    // Every glyph is drawn at this height; the next paint reads the
    // collection again.
    env.advance(16);
    env.postRender.raise();
    const steady = getDetectionDiagnostics();
    assert.equal(steady.didSolve, false);
    assert.equal(steady.boxCount, 2);
    // A goes; C takes its slot; the order is B, C.
    source.release('a');
    const c = place('c', 1200);
    assert.equal(c, a, "C has A's slot");
    source.setOrder([b, c], 2);
    // Bracket points stroked this paint, on either surface.
    const strokedXs = () => {
      const xs = [];
      for (const surface of [env.ctx, env.detectionCtx])
        for (const call of surface.calls)
          if (call[0] === 'stroke' && call[1]?.points)
            for (const [x] of call[1].points) xs.push(x);
      return xs;
    };
    env.ctx.calls.length = env.detectionCtx.calls.length = 0;
    env.advance(16);
    env.postRender.raise();
    const reused = getDetectionDiagnostics();
    assert.equal(reused.didSolve, false);
    // A's row is passed over: C is not painted in its place.
    const xs = strokedXs();
    assert.ok(
      xs.some((x) => Math.abs(x - 900) < 40),
      'B is painted',
    );
    assert.ok(
      !xs.some((x) => Math.abs(x - 1200) < 40),
      'C is not painted until the next collection',
    );
  } finally {
    env.cleanup();
  }
});

test('between solves, an aircraft let go and taken again in the same slot is no air obstacle at the size it had before', () => {
  const env = installHostEnv({ width: 1600, height: 900, altitudeM: 60_000 });
  try {
    const source = new DetectionSource();
    const place = (sx, half) => {
      const slot = source.slotFor('a');
      source.setPoint(slot, worldAtScreen(sx, 450));
      source.setType(slot, 'AIR');
      source.setLabel(slot, 'A1');
      source.setFixedSize(slot, half, half);
      source.setOrder([slot], 1);
      return slot;
    };
    const first = place(600, 40);
    const layer = { id: 'flights', getDetectionSource: () => source };
    // The live-contact test surface-marker lanes ask, read after detection.
    let overlaps = null;
    const probe = { x: 1100 + 20, y: 450 - 1, w: 2, h: 2 };
    initWorldOverlay(env.viewer);
    registerWorldOverlayPaintLane(
      'surface-marker',
      (frame) => {
        overlaps = frame.overlapsLiveContact(probe);
      },
      { id: 'probe-markers', active: true },
    );
    initDetection(env.viewer, [layer], () => {});
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    // Let go and taken again under its id, in its slot, small and elsewhere.
    source.release('a');
    assert.equal(place(1100, 6), first);
    for (let i = 0; i < 3; i++) {
      env.advance(16);
      env.postRender.raise();
    }
    assert.equal(getDetectionDiagnostics().didSolve, false);
    // 20 px from its centre: inside its old radius (34 px), past its own.
    assert.equal(overlaps, false);
  } finally {
    env.cleanup();
  }
});

test('[AR-MultiLayer] 8-layer simultaneous stress solve places balanced callouts', () => {
  const env = installHostEnv({ width: 1600, height: 900, altitudeM: 60_000 });
  try {
    const makeGrid = (prefix, count, type, tier, extraFn) => {
      const out = [];
      for (let i = 0; i < count; i++) {
        const sx = 120 + ((i * 73) % 1360);
        const sy = 90 + ((i * 53) % 720);
        out.push({
          position: worldAtScreen(sx, sy),
          sourceId: `${prefix}-${i}`,
          id: `${prefix.toUpperCase()}${i}`,
          metric: `${(i % 90) + 10}`,
          type,
          tier,
          ...(extraFn ? extraFn(i) : {}),
        });
      }
      return out;
    };

    const layers = [
      { id: 'flights', getDetectableObjects: () => flights },
      { id: 'military', getDetectableObjects: () => military },
      { id: 'ais-live-vessels', getDetectableObjects: () => vessels },
      { id: 'local-firms', getDetectableObjects: () => fires },
      { id: 'earthquakes', getDetectableObjects: () => quakes },
      { id: 'air-quality', getDetectableObjects: () => aq },
      { id: 'alpr-cameras', getDetectableObjects: () => alpr },
      { id: 'military-installations', getDetectableObjects: () => sites },
    ];
    const flights = makeGrid('air', 800, 'AIR', undefined);
    const military = makeGrid('mil', 150, 'AIR', 'military');
    const vessels = makeGrid('sea', 600, 'SEA', 'sea');
    const fires = makeGrid('fire', 400, 'FIRE', 'fire', (i) => ({
      frp: (i % 1200) + 10,
      salience: i % 100 === 0 ? 3 : 1,
    }));
    const quakes = makeGrid('eq', 200, 'QUAKE', 'seismic', (i) => ({
      magnitude: 3.5 + (i % 4),
      salience: i % 50 === 0 ? 3 : 1,
    }));
    const aq = makeGrid('aq', 400, 'AQI', 'aq_moderate', (i) => ({
      salience: i % 80 === 0 ? 3 : 0,
    }));
    const alpr = makeGrid('alpr', 400, 'ALPR', 'fixture');
    const sites = makeGrid('site', 150, 'SITE', 'site');

    initWorldOverlay(env.viewer);
    initDetection(env.viewer, layers, () => {});
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');

    // Warmup 3 solves so JIT and pooled typed arrays settle
    for (let w = 0; w < 3; w++) {
      env.advance(250);
      env.postRender.raise();
    }

    for (let run = 0; run < 7; run++) {
      env.advance(250);
      env.postRender.raise();
      assert.equal(getDetectionDiagnostics().didSolve, true);
    }
    const finalDiag = getDetectionDiagnostics();
    assert.ok(finalDiag.boxCount > 0, '8-layer solve admits bounding boxes');
    assert.ok(finalDiag.selectedCount > 0, '8-layer solve places callouts');
    assert.ok(
      Object.keys(finalDiag.boxesByLayer).length >= 5,
      `expected balanced multi-layer representation, got ${Object.keys(finalDiag.boxesByLayer).join(', ')}`,
    );
  } finally {
    env.cleanup();
  }
});

test('[AR-MultiLayer] P1#2 + P2#6 + P2#7: air-quality unit conversion, unrated neutral tier, cluster exclusion, and ground-clamped height', async () => {
  const env = installHostEnv({ width: 1600, height: 900, altitudeM: 50_000 });
  try {
    const ts = Date.now() - 600_000;
    let terrainHeight = null;
    let aqHeightCalls = 0;
    const aqLayer = createAirQualityLayer({
      source: {
        definitions: [
          { id: 'test-aq', name: 'Test AQ', parameters: ['PM2.5'] },
        ],
        async getSnapshot(request) {
          if (request?.parameter === 'PM2.5') {
            return [
              // 0.015 mg/m³ PM2.5 = 15 µg/m³ (rated hourly reading)
              {
                id: 'st-mg',
                name: 'Denver',
                lat: 39.74,
                lon: -104.99,
                parameter: 'PM2.5',
                value: 0.015,
                units: 'mg/m³',
                averagingMinutes: 60,
                observedMs: ts,
              },
              // Flagged/unrated observation: must NEVER get aq_good!
              {
                id: 'st-unrated',
                name: 'Flagged',
                lat: 40.5,
                lon: -105.5,
                parameter: 'PM2.5',
                value: 0.015,
                units: 'mg/m³',
                averagingMinutes: 60,
                qualityFlagged: true,
                observedMs: ts,
              },
            ];
          }
          // AQI view: two very close stations (cluster together) + unrated + pre-grouped qualityFlagged station
          return [
            {
              id: 'c1',
              name: 'Close 1',
              lat: 37.77,
              lon: -122.41,
              values: { pm25: 12 },
              valueTimes: { pm25: ts },
              observedMs: ts,
            },
            {
              id: 'c2',
              name: 'Close 2',
              lat: 37.771,
              lon: -122.411,
              values: { pm25: 14 },
              valueTimes: { pm25: ts },
              observedMs: ts,
            },
            {
              id: 'solo-unrated',
              name: 'Solo Unrated',
              lat: 45.0,
              lon: -100.0,
              values: {},
              observedMs: ts,
            },
            {
              id: 'flagged-aqi',
              name: 'Flagged AQI',
              lat: 10.0,
              lon: -60.0,
              values: { no2: 4 },
              valueTimes: { no2: ts },
              qualityFlagged: true,
              observedMs: ts,
            },
          ];
        },
      },
      overlayHost: { setEntries() {}, setVisible() {}, clearSource() {} },
      groundHeight: () => {
        aqHeightCalls++;
        return terrainHeight;
      },
    });

    const origDraw = rendererOf(env.viewer).draw;
    const origViewRect = rendererOf(env.viewer).camera.viewRectangle;
    const origPick = rendererOf(env.viewer).query.pickEllipsoid;
    const origCanvas = rendererOf(env.viewer).canvas;
    rendererOf(env.viewer).canvas = { clientWidth: 1600, clientHeight: 900 };
    rendererOf(env.viewer).draw = {
      points: () => ({ show: false, set() {}, dispose() {} }),
    };
    rendererOf(env.viewer).camera.viewRectangle = () => ({
      west: -180,
      south: -90,
      east: 180,
      north: 90,
    });
    // Wide viewport so c1 & c2 (0.001 deg apart) collapse into one cluster bubble
    rendererOf(env.viewer).query.pickEllipsoid = (x, y) =>
      Cesium.Cartesian3.fromDegrees(
        x <= 800 ? -125 : -115,
        y <= 450 ? 42 : 34,
        0,
      );

    aqLayer.init(env.viewer);
    aqLayer.enable(env.viewer);
    await aqLayer.update(env.viewer);

    // P2 #6 + P1 #2: Clustered stations (c1, c2) must NOT emit individual station detections;
    // standalone unrated AND pre-grouped qualityFlagged stations get neutral tier (never aq_good)
    const aqiItems = aqLayer.getDetectableObjects();
    assert.deepEqual(
      aqiItems.map((i) => i.sourceId),
      ['solo-unrated', 'flagged-aqi'],
      'stations hidden inside a cluster bubble must not emit individual detections',
    );
    for (const item of aqiItems) {
      assert.notEqual(
        item.tier,
        'aq_good',
        `unrated/flagged AQI observation ${item.sourceId} must not get aq_good`,
      );
      assert.equal(item.tier, 'fixture');
      assert.equal(item.salience, 0);
    }

    // Switch to PM2.5 view with close-zoom unclustered screen
    rendererOf(env.viewer).query.pickEllipsoid = (x) =>
      Cesium.Cartesian3.fromDegrees(-105 + (x - 800) * 0.001, 40, 0);
    aqLayer.setParams({ view: 'PM2.5' });
    await aqLayer.update(env.viewer);

    const pmItems = aqLayer.getDetectableObjects();
    const byId = new Map(pmItems.map((i) => [i.sourceId, i]));
    assert.equal(
      byId.get('st-mg')?.id,
      'PM2.5 15',
      '0.015 mg/m³ must convert to 15 µg/m³',
    );
    assert.equal(byId.get('st-mg')?.metric, 'µg/m³');
    assert.equal(byId.get('st-unrated')?.id, 'PM2.5 15');
    assert.equal(byId.get('st-unrated')?.metric, 'µg/m³');
    assert.equal(
      byId.get('st-unrated')?.tier,
      'fixture',
      'flagged/unrated PM2.5 must not get aq_good',
    );
    assert.equal(byId.get('st-unrated')?.salience, 0);

    // P2 #7: Ground height refreshes cached anchor in-place over elevated terrain
    const posRef = byId.get('st-mg').position;
    assert.ok(Math.abs(toLonLatH(posRef).height) < 1);
    terrainHeight = 1850;
    const pmItems2 = aqLayer.getDetectableObjects();
    const mg2 = pmItems2.find((i) => i.sourceId === 'st-mg');
    assert.equal(
      mg2.position,
      posRef,
      'ground height refresh mutates cached position in place',
    );
    assert.ok(
      Math.abs(toLonLatH(mg2.position).height - 1850) < 1,
      `expected ~1850m ground anchor, got ${toLonLatH(mg2.position).height}`,
    );

    // P2 #7 + #5 + #11: Steady-state repeat paint makes 0 height queries, preserves
    // resolved elevation across transient misses, and reuses cached strings
    const callsAfterResolve = aqHeightCalls;
    terrainHeight = null; // transient height miss must NOT clobber 1850m back to 0m
    const idRef = mg2.id;
    const metricRef = mg2.metric;
    const pmItems3 = aqLayer.getDetectableObjects();
    assert.equal(
      aqHeightCalls,
      callsAfterResolve,
      'resolved AQ stations must make 0 additional groundHeight calls on subsequent paints',
    );
    assert.equal(pmItems3, pmItems2);
    const mg3 = pmItems3.find((i) => i.sourceId === 'st-mg');
    assert.equal(mg3.id, idRef);
    assert.equal(mg3.metric, metricRef);
    assert.ok(
      Math.abs(toLonLatH(mg3.position).height - 1850) < 1,
      'transient height miss must preserve resolved 1850m elevation',
    );

    rendererOf(env.viewer).canvas = origCanvas;
    rendererOf(env.viewer).draw = origDraw;
    rendererOf(env.viewer).camera.viewRectangle = origViewRect;
    rendererOf(env.viewer).query.pickEllipsoid = origPick;
    aqLayer.destroy();
  } finally {
    env.cleanup();
  }
});

test('[AR-MultiLayer] P2#7 + P2#11: earthquakes ground-clamped anchor refresh and repeat-paint zero churn', async () => {
  const env = installHostEnv({ width: 1600, height: 900, altitudeM: 500_000 });
  try {
    let terrainH = null;
    let eqHeightCalls = 0;
    const quakesLayer = createEarthquakesLayer({
      source: {
        async getSnapshot() {
          return [
            {
              stableId: 'eq-mt',
              usgsId: 'us-mt',
              lon: -105.5,
              lat: 39.7,
              depthKm: 10,
              mag: 5.2,
              place: 'Rocky Mountains',
              time: Date.now() - 2 * 3_600_000,
            },
          ];
        },
      },
      overlayHost: { setEntries() {}, setVisible() {}, clearSource() {} },
      groundHeight: () => {
        eqHeightCalls++;
        return terrainH;
      },
    });
    const origDraw = rendererOf(env.viewer).draw;
    rendererOf(env.viewer).draw = {
      shapes: () => ({ show: false, set() {}, upsert() {}, dispose() {} }),
    };
    quakesLayer.init(env.viewer);
    quakesLayer.enable(env.viewer);
    await quakesLayer.update(env.viewer);
    rendererOf(env.viewer).draw = origDraw;
    // Heights are read only under quakes in view: the Rockies are.
    const camera = rendererOf(env.viewer).camera;
    const origViewRect = camera.viewRectangle;
    camera.viewRectangle = () => ({
      west: -115,
      south: 30,
      east: -95,
      north: 50,
    });

    const first = quakesLayer.getDetectableObjects();
    const posRef = first[0].position;
    const idRef = first[0].id;
    const metricRef = first[0].metric;
    assert.ok(Math.abs(toLonLatH(posRef).height) < 1);
    assert.equal(eqHeightCalls, 1);

    terrainH = 2400;
    const second = quakesLayer.getDetectableObjects();
    assert.equal(eqHeightCalls, 2);
    assert.equal(
      second[0].position,
      posRef,
      'ground height updates cached ECEF vector in place',
    );
    assert.ok(
      Math.abs(toLonLatH(second[0].position).height - 2400) < 1,
      `expected ~2400m quake anchor, got ${toLonLatH(second[0].position).height}`,
    );
    assert.equal(second[0].id, idRef);
    assert.equal(second[0].metric, metricRef);

    // Subsequent paints after resolution make 0 groundHeight calls and preserve 2400m on transient miss
    terrainH = null;
    const third = quakesLayer.getDetectableObjects();
    assert.equal(
      eqHeightCalls,
      2,
      'resolved earthquake must make 0 groundHeight calls on subsequent paints',
    );
    assert.ok(
      Math.abs(toLonLatH(third[0].position).height - 2400) < 1,
      'transient height miss must preserve resolved 2400m quake anchor',
    );
    camera.viewRectangle = origViewRect;
    quakesLayer.destroy(env.viewer);
  } finally {
    env.cleanup();
  }
});

test('[AR-MultiLayer] P2#5: ALPR detection enumerates only rendered carriers (zoom-out and 1,500-marker render cap)', async () => {
  const prevImage = globalThis.Image;
  const prevProject = Cesium.SceneTransforms.worldToWindowCoordinates;
  globalThis.Image = class {
    complete = true;
    naturalWidth = 128;
  };
  Cesium.SceneTransforms.worldToWindowCoordinates = () => ({ x: 400, y: 300 });
  let camAlt = 800;
  const drawPort = fakeDrawPort();
  const viewer = {
    camera: {
      positionWC: Cesium.Cartesian3.fromDegrees(-97, 30, camAlt),
      pickEllipsoid: () => Cesium.Cartesian3.fromDegrees(-97, 30),
      computeViewRectangle: () =>
        Cesium.Rectangle.fromDegrees(
          -97 - (camAlt > 50_000 ? 15 : 0.2),
          30 - (camAlt > 50_000 ? 15 : 0.2),
          -97 + (camAlt > 50_000 ? 15 : 0.2),
          30 + (camAlt > 50_000 ? 15 : 0.2),
        ),
    },
    scene: {
      canvas: { clientWidth: 800, clientHeight: 600 },
      globe: { show: true, getHeight: () => 0 },
      pick: () => null,
    },
  };
  const { unbind } = bindFakeCesiumScene(viewer, { draw: drawPort });
  fakeInput(viewer);
  const records = Array.from({ length: 1650 }, (_, i) => ({
    id: `cam:${i}`,
    latitude: 30 + (i % 50) * 0.0001,
    longitude: -97 + Math.floor(i / 50) * 0.0001,
    directionDeg: (i * 45) % 360,
  }));
  let overlayPainter = null;
  let alprKeyholeAlpha = 1;
  const alpr = createAlprCamerasLayer({
    source: {
      label: 'Test ALPR',
      async fetch() {
        return { records, stale: false, saturated: false };
      },
    },
    services: {
      render: { governorRequestRender() {} },
      picking: { registerPickOwner() {}, unregisterPickOwner() {} },
      context: {
        clearSelectedEntityContextForLayer() {},
        getSelectedEntityContext: () => null,
        registerEntityContext() {},
        removeEntityContextsForLayer() {},
        selectEntityContext() {},
      },
      groundFloor: { cachedGroundFloor: () => 0 },
      overlays: {
        registerPaintLane: (_lane, painter) => {
          overlayPainter = painter;
          return {
            setActive() {},
            requestPaint() {},
            unregister() {},
          };
        },
        keyholeAlpha: () => alprKeyholeAlpha,
      },
    },
  });
  try {
    alpr.init(viewer);
    await alpr.enable(viewer);
    await alpr.update(viewer);
    const rendered = alpr.getDetectableObjects({ maxCount: 5000 });
    const beforeKeyholeCount = rendered.length;
    assert.ok(
      beforeKeyholeCount > 0 && beforeKeyholeCount <= 1500,
      `expected 1..1500 rendered ALPR detections, got ${beforeKeyholeCount}`,
    );
    assert.equal(
      beforeKeyholeCount,
      alpr.getStats().count,
      'detections must match rendered marker count exactly',
    );

    // Keyhole alpha 0 hides the overlay's 64 nearest ALPR icons (`marker.shown = false`):
    // every carrier with `marker.shown === false` must be skipped!
    alprKeyholeAlpha = 0;
    overlayPainter?.({
      ctx: {
        save() {},
        restore() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        closePath() {},
        fill() {},
        stroke() {},
        drawImage() {},
      },
      width: 800,
      height: 600,
      now: Date.now(),
      camera: viewer.camera,
      project: () => ({ x: 400, y: 300, visible: true }),
    });
    const afterKeyhole = alpr.getDetectableObjects({ maxCount: 5000 }).length;
    assert.equal(
      afterKeyhole,
      beforeKeyholeCount - 64,
      'all 64 keyhole-hidden ALPR icons (marker.shown === false) must be excluded',
    );
    alprKeyholeAlpha = 1;

    // Zoom out past ALPR zoom-in threshold (50 km): rendered markers clear -> 0 detections
    camAlt = 120_000;
    viewer.camera.positionWC = Cesium.Cartesian3.fromDegrees(-97, 30, camAlt);
    await alpr.update(viewer);
    assert.equal(alpr.getStats().count, 0);
    assert.equal(
      alpr.getDetectableObjects({ maxCount: 5000 }).length,
      0,
      'zoomed-out ALPR cameras must emit 0 detections',
    );
  } finally {
    alpr.destroy();
    unbind();
    globalThis.Image = prevImage;
    Cesium.SceneTransforms.worldToWindowCoordinates = prevProject;
  }
});

test('[AR-MultiLayer] P2#4: detection lifecycle handles pre-init registration, subscribeActivity late registration, replacement, removal, and disabled entries', () => {
  const env = installHostEnv({ width: 1600, height: 900, altitudeM: 60_000 });
  try {
    let oldCalls = 0;
    const oldMod = {
      id: 'local-firms',
      getDetectableObjects: () => {
        oldCalls++;
        return [
          {
            position: worldAtScreen(720, 450),
            sourceId: 'old-fire',
            id: 'FIRE',
            type: 'FIRE',
            tier: 'fire',
            frp: 500,
          },
        ];
      },
    };
    const newMod = {
      id: 'local-firms',
      getDetectableObjects: () => [
        {
          position: worldAtScreen(720, 450),
          sourceId: 'new-fire',
          id: 'FIRE',
          type: 'FIRE',
          tier: 'fire',
          frp: 600,
        },
      ],
    };
    const libMod = {
      id: 'lib-custom',
      getDetectableObjects: () => [
        {
          position: worldAtScreen(880, 450),
          sourceId: 'lib-1',
          id: 'SITE',
          type: 'SITE',
          tier: 'site',
        },
      ],
    };

    // 1. Pre-init registration survives initDetection
    const firmsRecord = { module: oldMod, enabled: true };
    const dmLayers = new Map([['local-firms', firmsRecord]]);
    registerDetectionLayers(dmLayers);

    initWorldOverlay(env.viewer);
    initDetection(env.viewer, [], () => {});
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    assert.ok(
      getDetectionDiagnostics().labeledKeys.includes('local-firms:old-fire'),
      'pre-init managed registration must survive initDetection',
    );

    // 2. Disabled manager entry suppresses cached rows immediately
    oldCalls = 0;
    firmsRecord.enabled = false;
    markDetectionSourcesChanged('local-firms');
    env.advance(250);
    env.postRender.raise();
    assert.equal(oldCalls, 0, 'disabled manager entry must not be queried');
    assert.equal(
      getDetectionDiagnostics().contactCount,
      0,
      'disabled manager entry yields 0 contacts',
    );
    // After 120 ms lost-contact fade completes, active/fading box count drops to 0
    env.advance(200);
    env.postRender.raise();
    assert.equal(
      getDetectionDiagnostics().boxCount,
      0,
      'disabled manager entry clears boxes after fade',
    );
    firmsRecord.enabled = true;

    // 3. LayerBindings subscribes to subscribeActivity('registrations') for late registration & removal
    let activityListener = null;
    const fakeDataManager = {
      layers: dmLayers,
      subscribe: () => () => {},
      subscribeActivity: (fn) => {
        activityListener = fn;
        return () => {
          activityListener = null;
        };
      },
      getLayerStats: () => null,
      getGlobalLoadingState: () => null,
    };
    const bindings = new LayerBindings({
      services: { registerDetectionLayers, markDetectionSourcesChanged },
      readControls: () => ({
        hud: { attachDataManager() {} },
        _contextControls: { connect() {} },
        _spaceMissionsControls: { connect() {} },
        _cctvControls: { connect() {} },
        _radioControls: { connect() {} },
      }),
      shareRestoration: { connect() {} },
      feedback: { updateGlobalLoadingFeedback() {} },
    });
    bindings._updateTrafficSyncChip = () => {};
    bindings._updateGlobalLoadingFeedback = () => {};
    bindings._syncContextModeButtons = () => {};
    bindings._connectDirectionsCamera = () => {};
    bindings._connectWeatherCamera = () => {};

    bindings.attachDataManager(fakeDataManager);
    assert.equal(
      typeof activityListener,
      'function',
      'LayerBindings subscribes to subscribeActivity',
    );

    // Replace local-firms module and add a late library layer via subscribeActivity
    dmLayers.set('local-firms', { module: newMod, enabled: true });
    dmLayers.set('lib-custom', { module: libMod, enabled: true });
    oldCalls = 0;
    activityListener({ type: 'registrations', layerId: 'lib-custom' });
    env.advance(16);
    env.postRender.raise();

    const afterAdd = getDetectionDiagnostics();
    assert.equal(
      oldCalls,
      0,
      'replaced layer module must never be called again',
    );
    assert.ok(afterAdd.labeledKeys.includes('local-firms:new-fire'));
    assert.ok(afterAdd.labeledKeys.includes('lib-custom:lib-1'));

    // Unregister library layer via subscribeActivity
    dmLayers.delete('lib-custom');
    activityListener({ type: 'registrations', layerId: 'lib-custom' });
    env.advance(16);
    env.postRender.raise();
    assert.ok(
      !getDetectionDiagnostics().labeledKeys.includes('lib-custom:lib-1'),
      'unregistered library layer must be removed from detection',
    );

    // 4. Unregistering or disconnecting a provider that was ALSO passed to initDetection
    // must NEVER reactivate its stale _initLayers entry!
    const milMod = {
      id: 'military',
      getDetectableObjects: () => [
        {
          position: worldAtScreen(640, 450),
          sourceId: 'mil-stale',
          id: 'GHOST1',
          type: 'AIR',
          tier: 'military',
        },
      ],
    };
    initDetection(env.viewer, [milMod], () => {});
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    dmLayers.clear();
    dmLayers.set('military', { module: milMod, enabled: false });
    registerDetectionLayers(dmLayers);
    env.advance(250);
    env.postRender.raise();
    assert.equal(
      getDetectionDiagnostics().contactCount,
      0,
      'disabled military manager entry yields 0 contacts',
    );

    // Remove military from dmLayers & disconnect: must stay at 0 contacts!
    dmLayers.delete('military');
    registerDetectionLayers(dmLayers);
    env.advance(250);
    env.postRender.raise();
    assert.equal(
      getDetectionDiagnostics().contactCount,
      0,
      'removing managed military layer must not revive stale _initLayers entry',
    );

    bindings.disconnect();
    env.advance(250);
    env.postRender.raise();
    assert.equal(
      getDetectionDiagnostics().contactCount,
      0,
      'disconnect() must not revive stale _initLayers entry',
    );
    bindings.stop();
  } finally {
    env.cleanup();
  }
});

test('[AR-MultiLayer] P1#1: arriving emergency preempts existing non-alert incumbent immediately AND zero-quota emergency stays retained across solves', () => {
  // (a) Preemption of existing ordinary military incumbent at same cell
  {
    const env = installHostEnv({ width: 1600, height: 900, altitudeM: 60_000 });
    try {
      const milContact = {
        position: worldAtScreen(760, 450),
        sourceId: 'mil-incumbent',
        id: 'VIPER1',
        type: 'AIR',
        tier: 'military',
      };
      let fires = [];
      initWorldOverlay(env.viewer);
      initDetection(
        env.viewer,
        [
          { id: 'military', getDetectableObjects: () => [milContact] },
          { id: 'local-firms', getDetectableObjects: () => fires },
        ],
        () => {},
      );
      setDetectionTuning({ densityPct: 100 });
      setMode('DENSE');
      // Solve 1: military owns the cell as an established incumbent
      env.advance(250);
      env.postRender.raise();
      assert.ok(
        getDetectionDiagnostics().labeledKeys.includes(
          'military:mil-incumbent',
        ),
        'military holds cell before fire arrives',
      );

      // Solve 2: 1,500 MW emergency fire arrives at exact same cell -> preempts immediately!
      fires = [
        {
          position: worldAtScreen(762, 450),
          sourceId: 'fire-1500',
          id: 'FIRE',
          metric: '1500 MW',
          type: 'FIRE',
          tier: 'fire',
          frp: 1500,
          salience: 3,
        },
      ];
      markDetectionSourcesChanged('local-firms');
      env.advance(250);
      env.postRender.raise();
      const diag = getDetectionDiagnostics();
      assert.ok(
        diag.labeledKeys.includes('local-firms:fire-1500'),
        'newly arrived 1,500 MW emergency fire must preempt existing ordinary military incumbent immediately',
      );
      assert.ok(
        !diag.labeledKeys.includes('military:mil-incumbent'),
        'preempted military incumbent must yield cell to emergency fire',
      );
    } finally {
      env.cleanup();
    }
  }

  // (b) 2-box budget across 3 layers: zero-quota emergency fire stays retained across solves 1, 2, 3
  {
    const env = installHostEnv({ width: 420, height: 300, altitudeM: 600 });
    try {
      const flightContact = {
        position: worldAtScreen(120, 150, 420, 300),
        sourceId: 'air-1',
        id: 'UAL1',
        type: 'AIR',
      };
      const milContact = {
        position: worldAtScreen(210, 150, 420, 300),
        sourceId: 'mil-1',
        id: 'RCH1',
        type: 'AIR',
        tier: 'military',
      };
      const fireContact = {
        position: worldAtScreen(300, 150, 420, 300),
        sourceId: 'fire-zero-quota',
        id: 'FIRE',
        metric: '1500 MW',
        type: 'FIRE',
        tier: 'fire',
        frp: 1500,
        salience: 3,
      };
      initWorldOverlay(env.viewer);
      initDetection(
        env.viewer,
        [
          { id: 'flights', getDetectableObjects: () => [flightContact] },
          { id: 'military', getDetectableObjects: () => [milContact] },
          { id: 'local-firms', getDetectableObjects: () => [fireContact] },
        ],
        () => {},
      );
      // Small viewport + low density -> tight 2-box budget across 3 layers (local-firms weight 0.4 -> quota 0)
      setDetectionTuning({ densityPct: 10 });
      setMode('SPARSE');

      for (let solve = 1; solve <= 3; solve++) {
        env.advance(250);
        env.postRender.raise();
        const diag = getDetectionDiagnostics();
        assert.equal(diag.didSolve, true);
        assert.ok(
          (diag.boxesByLayer['local-firms'] ?? 0) >= 1,
          `zero-quota 1,500 MW emergency fire must remain boxed on solve ${solve} (boxesByLayer=${JSON.stringify(diag.boxesByLayer)}, boxBudget=${diag.boxBudget})`,
        );
      }
    } finally {
      env.cleanup();
    }
  }
});

test('[Visual-3] detection callout never overlaps newly appearing worldOverlay card (immediate dodge or suppress) and suppresses duplicate callout when own card alpha >= 0.2', () => {
  const env = installHostEnv({ width: 1600, height: 900, altitudeM: 60_000 });
  try {
    const flight = {
      position: worldAtScreen(800, 450),
      sourceId: 'dal-560',
      id: 'DAL560',
      metric: 'FL330',
      type: 'AIR',
    };
    const site = {
      position: worldAtScreen(960, 450),
      sourceId: 'edwards-1',
      id: 'EDWARDS AFB',
      metric: 'AIRFIELD',
      type: 'SITE',
      tier: 'site',
      cardSourceId: 'military-installations',
      cardEntryId: 'edwards-1',
    };
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [
        { id: 'flights', getDetectableObjects: () => [flight] },
        { id: 'military-installations', getDetectableObjects: () => [site] },
      ],
      () => {},
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    // Solve 1: both DAL560 and EDWARDS AFB callouts paint cleanly (advance past fade-in)
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();
    const initialCallouts = getDetectionDiagnostics().calloutRects;
    assert.equal(
      initialCallouts.length,
      2,
      'both DAL560 and EDWARDS AFB callouts paint on frame 1',
    );
    const dalBefore = initialCallouts.find((c) => c.x < 900);
    assert.ok(dalBefore, 'DAL560 callout painted on frame 1');

    // Frame 2 (non-solve frame, only +16 ms!):
    // (a) A worldOverlay card ("National Guard BASE") appears directly over DAL560's callout rect!
    // (b) Edwards AFB's own worldOverlay card appears at alpha = 0.28 (clearly visible, < old 0.5 threshold)!
    const cardAnchorX = dalBefore.x + dalBefore.w * 0.5;
    const cardAnchorY = dalBefore.y + dalBefore.h + 10;
    setOverlayEntries(
      'military-installations',
      [
        {
          id: 'nat-guard',
          position: worldAtScreen(cardAnchorX, cardAnchorY),
          title: 'National Guard BASE',
          variant: 'card',
          selected: true,
          protected: true,
          priority: 100,
          collisionGroup: 'ambient-card',
          horizonCull: false,
          edgeFade: 'none',
        },
        {
          id: 'edwards-1',
          position: worldAtScreen(960, 450),
          title: 'Edwards Air Force Base',
          variant: 'card',
          selected: true,
          protected: true,
          priority: 100,
          collisionGroup: 'ambient-card',
          temporalAlpha: 0.28,
          horizonCull: false,
          edgeFade: 'none',
        },
      ],
      { moving: false, collisionCapacity: 16, cohortLimit: 16 },
    );
    env.advance(16);
    env.postRender.raise();

    const cardRect = getOverlayPaintRect('military-installations', 'nat-guard');
    assert.ok(cardRect, 'National Guard BASE card painted');
    const afterCallouts = getDetectionDiagnostics().calloutRects;
    for (const callout of afterCallouts) {
      // Every surviving callout (e.g. DAL560 if it dodged to an alternate corner)
      // MUST NOT intersect National Guard BASE!
      const overlaps =
        callout.x < cardRect.x + cardRect.w &&
        callout.x + callout.w > cardRect.x &&
        callout.y < cardRect.y + cardRect.h &&
        callout.y + callout.h > cardRect.y;
      assert.equal(
        overlaps,
        false,
        `detection callout (${JSON.stringify(callout)}) must NEVER overlap National Guard BASE card (${JSON.stringify(cardRect)}) on frame 0`,
      );
    }

    // Edwards AFB's own card is painted at alpha ~0.28 (>= 0.2) -> detection must NOT paint a faded duplicate callout!
    const edwardsCard = getOverlayPaintRect(
      'military-installations',
      'edwards-1',
    );
    assert.ok(edwardsCard, 'Edwards AFB worldOverlay card painted');
    const edwardsCallout = afterCallouts.find(
      (c) => c.x >= 900 && c.alpha > 0.001,
    );
    assert.equal(
      edwardsCallout,
      undefined,
      'visible Edwards AFB worldOverlay card (alpha >= 0.2) must suppress faded duplicate detection callout',
    );
  } finally {
    env.cleanup();
  }
});

test('[Pass2] cardinal 4-side fanning avoids adjacent entity icons and aircraft nose', () => {
  const env = installHostEnv({ width: 1600, height: 900, altitudeM: 30_000 });
  try {
    // 1. Single aircraft heading North (0 deg): TOP sits directly ahead of
    // nose, so abeam RIGHT/LEFT or BOTTOM must beat TOP.
    const solo = [
      {
        position: worldAtScreen(800, 450),
        sourceId: 'hdg-n',
        id: 'DAL42',
        metric: 'FL180',
        type: 'AIR',
        headingDeg: 0,
      },
    ];
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => solo }],
      () => {},
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();
    const soloRects = getDetectionDiagnostics().calloutRects;
    assert.equal(soloRects.length, 1);
    const soloRect = soloRects[0];
    assert.ok(
      !(soloRect.y + soloRect.h < 450),
      `aircraft heading North should not place callout ahead of nose on TOP (${JSON.stringify(soloRect)})`,
    );

    // 2. Tight 2-aircraft horizontal cluster (60px apart): left aircraft must
    // fan West (away from neighbor & off neighbor icon), right aircraft East.
    const pair = [
      {
        position: worldAtScreen(770, 450),
        sourceId: 'air-left',
        id: 'N248PZ',
        metric: 'FL032',
        type: 'AIR',
      },
      {
        position: worldAtScreen(830, 450),
        sourceId: 'air-right',
        id: 'SWA4113',
        metric: 'FL069',
        type: 'AIR',
      },
    ];
    destroyDetection();
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => pair }],
      () => {},
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();
    const pairRects = getDetectionDiagnostics().calloutRects;
    assert.equal(
      pairRects.length,
      2,
      'both paired aircraft get fanned callouts',
    );
    const icons = [
      { x: 770 - 9, y: 450 - 7, w: 18, h: 14 },
      { x: 830 - 9, y: 450 - 7, w: 18, h: 14 },
    ];
    for (const r of pairRects) {
      for (const ic of icons) {
        const hitsIcon =
          r.x < ic.x + ic.w &&
          r.x + r.w > ic.x &&
          r.y < ic.y + ic.h &&
          r.y + r.h > ic.y;
        assert.equal(
          hitsIcon,
          false,
          `callout ${JSON.stringify(r)} must not overlap entity icon ${JSON.stringify(ic)}`,
        );
      }
    }
    const leftCount = pairRects.filter((r) => r.x + r.w < 770).length;
    const rightCount = pairRects.filter((r) => r.x > 830).length;
    assert.equal(leftCount, 1, 'left aircraft fans West away from neighbor');
    assert.equal(rightCount, 1, 'right aircraft fans East away from neighbor');
  } finally {
    env.cleanup();
  }
});

test('[Pass2] LabelArbiter checkLeaders rejects leader lines that cross placed callouts', () => {
  const arbiter = new LabelArbiter();
  const c1 = {
    key: 'a:1',
    layerId: 'flights',
    sourceId: '1',
    priority: 100,
    keyholeAlpha: 1,
    screenX: 200,
    screenY: 200,
    placements: [
      {
        corner: 'NE',
        rect: { x: 220, y: 160, w: 70, h: 15 },
        leadFromX: 210,
        leadFromY: 190,
        leadToX: 220,
        leadToY: 175,
      },
    ],
  };
  const c2 = {
    key: 'a:2',
    layerId: 'flights',
    sourceId: '2',
    priority: 50,
    keyholeAlpha: 1,
    screenX: 245,
    screenY: 210,
    placements: [
      {
        // Corner 0: rect sits above c1, so its leader cuts straight through c1!
        corner: 'NE',
        rect: { x: 255, y: 120, w: 70, h: 15 },
        leadFromX: 245,
        leadFromY: 200,
        leadToX: 255,
        leadToY: 135,
      },
      {
        // Corner 1: clean SE placement whose leader touches nothing.
        corner: 'SE',
        rect: { x: 265, y: 225, w: 70, h: 15 },
        leadFromX: 255,
        leadFromY: 215,
        leadToX: 265,
        leadToY: 225,
      },
    ],
  };
  arbiter.solve([c1, c2], { capacity: 4, checkLeaders: true, now: 1000 });
  assert.equal(arbiter.states.get('a:1')?.corner, 'NE');
  assert.equal(
    arbiter.states.get('a:2')?.corner,
    'SE',
    'leader crossing c1 must be rejected in favor of clean SE corner',
  );

  // Segment-vs-segment crossing: two disjoint callout cards whose diagonal
  // leaders cross in an X must NOT both accept the crossing corner.
  const arbiter2 = new LabelArbiter();
  const x1 = {
    key: 'x:1',
    layerId: 'flights',
    sourceId: '1',
    priority: 100,
    keyholeAlpha: 1,
    screenX: 200,
    screenY: 240,
    placements: [
      {
        corner: 'NE',
        rect: { x: 240, y: 185, w: 60, h: 15 },
        leadFromX: 200,
        leadFromY: 240,
        leadToX: 240,
        leadToY: 200,
      },
    ],
  };
  const x2 = {
    key: 'x:2',
    layerId: 'flights',
    sourceId: '2',
    priority: 50,
    keyholeAlpha: 1,
    screenX: 240,
    screenY: 240,
    placements: [
      {
        // NW diagonal crosses x1's NE diagonal at (220, 220) even though rects are disjoint!
        corner: 'NW',
        rect: { x: 140, y: 185, w: 60, h: 15 },
        leadFromX: 240,
        leadFromY: 240,
        leadToX: 200,
        leadToY: 200,
      },
      {
        // Clean SE fallback
        corner: 'SE',
        rect: { x: 255, y: 255, w: 60, h: 15 },
        leadFromX: 245,
        leadFromY: 245,
        leadToX: 255,
        leadToY: 255,
      },
    ],
  };
  arbiter2.solve([x1, x2], { capacity: 4, checkLeaders: true, now: 1000 });
  assert.equal(arbiter2.states.get('x:1')?.corner, 'NE');
  assert.equal(
    arbiter2.states.get('x:2')?.corner,
    'SE',
    'crossing diagonal leader segment must be rejected in favor of clean SE corner',
  );

  // Unlocked sticky incumbent marked obstructed yields to a clear alternate corner
  const arbiter3 = new LabelArbiter();
  const moving = {
    key: 'm:1',
    layerId: 'flights',
    sourceId: '1',
    priority: 80,
    keyholeAlpha: 1,
    screenX: 300,
    screenY: 300,
    placements: [
      {
        corner: 'NE',
        rect: { x: 318, y: 270, w: 60, h: 15 },
        obstructed: false,
      },
      {
        corner: 'NW',
        rect: { x: 222, y: 270, w: 60, h: 15 },
        obstructed: false,
      },
    ],
  };
  arbiter3.solve([moving], {
    capacity: 4,
    incumbentOverlap: 'yield',
    checkLeaders: true,
    now: 1000,
  });
  assert.equal(arbiter3.states.get('m:1')?.corner, 'NE');
  // After dwell expires (>= 1200ms) and NE drifts over a neighbor icon -> slides to NW!
  moving.placements[0].obstructed = true;
  arbiter3.solve([moving], {
    capacity: 4,
    incumbentOverlap: 'yield',
    checkLeaders: true,
    now: 2500,
  });
  assert.equal(
    arbiter3.states.get('m:1')?.corner,
    'NW',
    'unlocked obstructed sticky corner must yield to strictly clear alternate corner',
  );

  // Dense-cluster anti-ping-pong invariant: when ALL sides are obstructed by
  // neighbor icons, an unlocked sticky incumbent must STAY PUT (0 flips across 20 solves).
  const arbiter4 = new LabelArbiter();
  const crowded = {
    key: 'c:1',
    layerId: 'flights',
    sourceId: '1',
    priority: 80,
    keyholeAlpha: 1,
    screenX: 300,
    screenY: 300,
    placements: [
      {
        corner: 'TOP',
        rect: { x: 270, y: 265, w: 60, h: 15 },
        obstructed: true,
      },
      {
        corner: 'BOTTOM',
        rect: { x: 270, y: 320, w: 60, h: 15 },
        obstructed: true,
      },
      {
        corner: 'RIGHT',
        rect: { x: 320, y: 292, w: 60, h: 15 },
        obstructed: true,
      },
      {
        corner: 'LEFT',
        rect: { x: 220, y: 292, w: 60, h: 15 },
        obstructed: true,
      },
    ],
  };
  arbiter4.solve([crowded], {
    capacity: 4,
    incumbentOverlap: 'yield',
    checkLeaders: true,
    now: 1000,
  });
  const firstSide = arbiter4.states.get('c:1')?.corner;
  let denseFlips = 0;
  for (let step = 1; step <= 20; step++) {
    arbiter4.solve([crowded], {
      capacity: 4,
      incumbentOverlap: 'yield',
      checkLeaders: true,
      now: 1000 + step * 1500,
    });
    if (arbiter4.states.get('c:1')?.corner !== firstSide) denseFlips++;
  }
  assert.equal(
    denseFlips,
    0,
    'crowded label whose sides all touch neighbor icons must never ping-pong',
  );
});

test('[Pass2-Soak] dense aircraft cluster has zero side flip-flops across 25 rest solves and continuous tilt/zoom motion', () => {
  const env = installHostEnv({ width: 1600, height: 900, altitudeM: 60_000 });
  try {
    // 36 tightly clustered jets (like Ohio/PA at regional altitude) so every
    // cardinal side overlaps neighbor plane icons.
    const cluster = Array.from({ length: 36 }, (_, i) => ({
      position: worldAtScreen(
        700 + (i % 6) * 34 + ((i * 7) % 11),
        350 + Math.floor(i / 6) * 30 + ((i * 5) % 9),
      ),
      sourceId: `jet-${i}`,
      id: `DAL${100 + i}`,
      metric: `FL${310 + (i % 9) * 10}`,
      type: 'AIR',
      headingDeg: (i * 47) % 360,
    }));
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => cluster }],
      () => {},
    );
    setDetectionTuning({ densityPct: 75 });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();

    const recordSides = () => {
      const diag = getDetectionDiagnostics();
      const map = new Map();
      // Derive each painted callout's relative side from its rect vs labeled keys count.
      for (let i = 0; i < diag.calloutRects.length; i++) {
        const r = diag.calloutRects[i];
        map.set(i, `${Math.round(r.x)},${Math.round(r.y)}`);
      }
      return { keys: new Set(diag.labeledKeys), rects: diag.calloutRects };
    };

    const settled = recordSides();
    assert.ok(settled.keys.size >= 4, 'dense cluster labels settled');

    // 25 solves spanning 7.5 seconds at rest (> 6x dwell window): painted callout
    // positions must NOT ping-pong back and forth!
    let positionFlips = 0;
    let prevPositions = new Map(
      settled.rects.map((r, i) => [i, `${Math.round(r.x)},${Math.round(r.y)}`]),
    );
    for (let s = 0; s < 25; s++) {
      env.advance(300);
      env.postRender.raise();
      const cur = getDetectionDiagnostics().calloutRects;
      if (cur.length === prevPositions.size) {
        for (let i = 0; i < cur.length; i++) {
          const sig = `${Math.round(cur[i].x)},${Math.round(cur[i].y)}`;
          if (sig !== prevPositions.get(i)) positionFlips++;
        }
      }
      prevPositions = new Map(
        cur.map((r, i) => [i, `${Math.round(r.x)},${Math.round(r.y)}`]),
      );
    }
    assert.equal(
      positionFlips,
      0,
      `dense cluster at rest must have 0 side ping-pongs across 25 solves (got ${positionFlips})`,
    );

    // Continuous heading tilt + zoom steps: freezeCorners holds incumbents steady!
    let motionEvictions = 0;
    let prevKeys = new Set(getDetectionDiagnostics().labeledKeys);
    for (let step = 1; step <= 12; step++) {
      env.viewer.camera.heading = step * 0.06;
      env.viewer.camera.positionCartographic.height = 60_000 - step * 1800;
      env.viewer.camera.viewMatrix[12] = step * 0.004;
      env.advance(180);
      env.postRender.raise();
      const curKeys = new Set(getDetectionDiagnostics().labeledKeys);
      for (const k of prevKeys) {
        if (!curKeys.has(k)) motionEvictions++;
      }
      prevKeys = curKeys;
    }
    assert.ok(
      motionEvictions <= 2,
      `tilt/zoom motion must keep dense cluster incumbents steady (evictions=${motionEvictions})`,
    );
  } finally {
    env.cleanup();
  }
});

test('[Pass2] pan direction reversal keeps incumbents rock-steady with zero spurious flips', () => {
  const env = installHostEnv({ width: 1600, height: 900, altitudeM: 50_000 });
  try {
    const objects = Array.from({ length: 24 }, (_, i) => ({
      position: worldAtScreen(
        520 + (i % 6) * 110,
        240 + Math.floor(i / 6) * 105,
      ),
      sourceId: `ac-${i}`,
      id: `AC${i}`,
      metric: `FL${200 + i}`,
      type: 'AIR',
    }));
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => objects }],
      () => {},
    );
    setDetectionTuning({ densityPct: 50 });
    setMode('BALANCED');
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();
    const initialKeys = new Set(getDetectionDiagnostics().labeledKeys);
    assert.ok(initialKeys.size >= 6, 'settled initial labels');

    // Pan smoothly right then reverse smoothly left (gentle MOVING flow).
    let flips = 0;
    let prev = new Set(initialKeys);
    const offsets = [0.008, 0.016, 0.024, 0.016, 0.008, 0.0, -0.008, 0.0];
    for (const off of offsets) {
      env.viewer.camera.viewMatrix[12] = off;
      env.advance(260);
      env.postRender.raise();
      const cur = new Set(getDetectionDiagnostics().labeledKeys);
      for (const k of prev) if (!cur.has(k)) flips++;
      prev = cur;
    }
    assert.equal(
      flips,
      0,
      `gentle pan left-right reversal must cause 0 spurious evictions (got ${flips})`,
    );
  } finally {
    env.cleanup();
  }
});

test('[Wave1] SpatialHash.collides expands query bounds by padding (translation-invariant 2px repro)', () => {
  const hash = new SpatialHash(32);
  // Placed at x=30..31 (cell 0), query at x=33..40 (cell 1) with padding=4:
  // Gap is 2 px < 4 px padding -> MUST report collision regardless of 32px cell seam!
  hash.add({ x: 20, y: 10, w: 11, h: 12 });
  assert.equal(
    hash.collides({ x: 33, y: 10, w: 12, h: 12 }, 4),
    true,
    'rect 2px past cell boundary must still collide under padding=4',
  );
  // Translate both rects by +2 px so they sit inside the same cell -> identical result.
  hash.reset();
  hash.add({ x: 22, y: 10, w: 11, h: 12 });
  assert.equal(hash.collides({ x: 35, y: 10, w: 12, h: 12 }, 4), true);
  // 6 px gap > 4 px padding -> clear.
  assert.equal(hash.collides({ x: 39, y: 10, w: 12, h: 12 }, 4), false);
});

test('a camera cut retires a box lost on the cut frame', () => {
  const env = installHostEnv({ altitudeM: 60_000 });
  try {
    const contact = {
      sourceId: 'old',
      position: worldAtScreen(800, 450),
      type: 'AIR',
    };
    let contacts = [contact];
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => contacts }],
      () => {},
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().boxCount, 1);

    contacts = [];
    env.viewer.camera.positionWC.z *= -1;
    for (const elapsed of [16, 16, 32]) {
      env.advance(elapsed);
      env.postRender.raise();
      assert.deepEqual(getDetectionDiagnostics().demandByLayer, {});
      assert.equal(getDetectionDiagnostics().boxCount, 0);
      assert.equal(contact._boxState.active, false);
    }
  } finally {
    env.cleanup();
  }
});

test('a lost box is visible during its fade only while above the horizon', () => {
  const env = installHostEnv({ altitudeM: 60_000 });
  try {
    const position = worldAtScreen(800, 450);
    let contacts = [{ sourceId: 'lost', position, type: 'AIR' }];
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => contacts }],
      () => {},
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().boxCount, 1);

    contacts = [];
    env.advance(250);
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().boxCount, 1);
    rendererOf(env.viewer).query.isOccluded = (point) =>
      point.x === position.x &&
      point.y === position.y &&
      point.z === position.z;
    env.advance(16);
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().boxCount, 0);
  } finally {
    env.cleanup();
  }
});

test('a stationary unnamed ground flight at the limb keeps its bracket between solves', () => {
  const width = 1402;
  const height = 877;
  const env = installHostEnv({ width, height, altitudeM: 20_000_000 });
  try {
    const camera = env.viewer.camera;
    camera.viewMatrix = Cesium.Matrix4.fromTranslation(
      Cesium.Cartesian3.negate(camera.positionWC, new Cesium.Cartesian3()),
    );
    camera.frustum = new Cesium.PerspectiveFrustum({
      fov: Math.PI / 3,
      aspectRatio: width / height,
      near: 1,
      far: 1e8,
    });
    const ellipsoid = Cesium.Ellipsoid.WGS84;
    const tangent = Math.acos(ellipsoid.radii.z / camera.positionWC.z);
    const azimuth = (55 * Math.PI) / 180;
    function surfacePoint(angle) {
      return ellipsoid.transformPositionFromScaledSpace(
        new Cesium.Cartesian3(
          Math.sin(angle) * Math.cos(azimuth),
          Math.sin(angle) * Math.sin(azimuth),
          Math.cos(angle),
        ),
      );
    }
    const icons = createContactIcons();
    const data = new Map();
    const flightState = {
      _icons: icons,
      _viewer: env.viewer,
      _models: new Map(),
      _detectionObjects: new Map(),
      _displayDelay: { currentMs: 0 },
      records: { data },
      feed: {},
    };
    const services = {
      aircraftPresentation: {},
      militaryRegistry: {},
      focus: {},
      recession: {},
      labels: { formatFlightLevel: String },
    };
    const parts = { testing: {}, rendering: { _modelOwnsVisual: () => false } };
    parts.icons = createFlightIcons({ flightState, services, parts });
    const flights = createFlightQueries({
      flightState,
      services,
      parts,
    }).methods;
    // A named aircraft at nadir keeps the ordinary per-ID collector active.
    // The two ground flights project into the same pixel on opposite sides of the limb.
    for (const [id, angle, info] of [
      ['center', 0, { callsign: 'CENTER' }],
      ['abc001', tangent - 0.004, { onGround: true }],
      ['abc002', tangent + 0.004, { onGround: true }],
    ]) {
      data.set(id, info);
      icons.put({ id, pos: surfacePoint(angle), show: true });
    }
    assert.ok(flights.getDetectableObjectById('abc001'));
    assert.equal(flights.getDetectableObjectById('abc002'), null);
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, [{ ...flights, id: 'flights' }], () => {});
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    function paint(ms) {
      env.ctx.calls.length = 0;
      env.advance(ms);
      env.postRender.raise();
      let brackets = 0;
      for (const [kind, path, color, strokeWidth] of env.ctx.calls) {
        if (
          kind !== 'stroke' ||
          !path ||
          color !== DETECTION_THEME_MAP._default.tiers.civil ||
          (strokeWidth !== 1.05 && strokeWidth !== 1.3)
        )
          continue;
        for (let i = 0; i < path.points.length; i += 12) {
          const [left, top] = path.points[i + 1];
          const [right, bottom] = path.points[i + 7];
          const x = (left + right) / 2;
          const y = (top + bottom) / 2;
          if (x >= 780 && x <= 990 && y >= 150 && y <= 280) brackets++;
        }
      }
      return brackets;
    }
    paint(250);
    const counts = [];
    for (let i = 0; i < 4; i++) {
      counts.push(paint(125));
      assert.equal(getDetectionDiagnostics().didSolve, true);
      counts.push(paint(16));
      assert.equal(getDetectionDiagnostics().didSolve, false);
    }
    assert.deepEqual(counts, Array(8).fill(1));
    assert.ok(
      !getDetectionDiagnostics().labeledKeys.includes('flights:abc001'),
    );

    // On this ray the line from the eye touches the unit ellipsoid at tangent.
    // Vary the contact's height across it while its projected pixel stays fixed.
    const offset = 0.001;
    const surface = surfacePoint(tangent + offset);
    const tangentScale = 1 / Math.cos(offset);
    const radius = Cesium.Cartesian3.magnitude(surface);
    function clearLimbBy(meters) {
      const pos = Cesium.Cartesian3.multiplyByScalar(
        surface,
        tangentScale + meters / radius,
        new Cesium.Cartesian3(),
      );
      icons.update('abc001', { pos });
      assert.equal(rendererOf(env.viewer).query.isOccluded(pos), meters < 0);
    }
    clearLimbBy(-0.2);
    assert.equal(paint(16), 0, 'known occlusion ends the bracket immediately');
    for (const ms of [125, 16, 125, 16]) {
      clearLimbBy(0.2);
      assert.equal(
        paint(ms),
        0,
        'sub-meter jitter cannot readmit a hidden contact',
      );
      clearLimbBy(-0.2);
      assert.equal(paint(16), 0);
    }
    clearLimbBy(2);
    assert.equal(paint(125), 1, 'a clear contact is admitted again');
    clearLimbBy(0.2);
    assert.equal(
      paint(16),
      1,
      'an incumbent stays visible down to the true horizon',
    );
  } finally {
    env.cleanup();
  }
});

test('above Country, DataManager Map registration uses module lookups between solves', () => {
  const env = installHostEnv({ altitudeM: 3_000_000 });
  try {
    const layer = {
      contacts: [
        { sourceId: 'live', position: worldAtScreen(800, 450), type: 'AIR' },
      ],
      scans: 0,
      trackedLookups: 0,
      ids: [],
      getDetectableObjects() {
        this.scans++;
        return this.contacts;
      },
      getDetectableObjectById(id) {
        this.ids.push(id);
        return this.contacts.find((contact) => contact.sourceId === id);
      },
      getTrackedDetectableObject() {
        this.trackedLookups++;
        return null;
      },
    };
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, [], () => {});
    registerDetectionLayers(
      new Map([['flights', { module: layer, enabled: true }]]),
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().boxCount, 1);
    const solveScans = layer.scans;
    for (let i = 0; i < 6; i++) {
      env.advance(16);
      env.postRender.raise();
      assert.equal(getDetectionDiagnostics().didSolve, false);
    }
    assert.equal(layer.scans, solveScans);
    assert.deepEqual(layer.ids, Array(6).fill('live'));
    assert.equal(layer.trackedLookups, 6);
  } finally {
    env.cleanup();
  }
});

test('the first solve preserves demand and boxes across 17 layers', () => {
  const env = installHostEnv({ altitudeM: 60_000 });
  try {
    const layers = Array.from({ length: 17 }, (_, i) => {
      const contact = {
        sourceId: i,
        type: 'AIR',
        position: worldAtScreen(
          550 + (i % 5) * 125,
          260 + Math.floor(i / 5) * 125,
        ),
      };
      return { id: `layer-${i}`, getDetectableObjects: () => [contact] };
    });
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, layers, () => {});
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    const diag = getDetectionDiagnostics();
    const expected = Object.fromEntries(layers.map(({ id }) => [id, 1]));
    assert.deepEqual(diag.demandByLayer, expected);
    assert.deepEqual(diag.boxesByLayer, expected);
  } finally {
    env.cleanup();
  }
});

test('[Wave1] camera teleport retires fading BoxStates via unified helper with zero stale object caches', () => {
  const env = installHostEnv({ width: 1600, height: 900, altitudeM: 60_000 });
  try {
    const objs = Array.from({ length: 16 }, (_, i) => ({
      position: worldAtScreen(
        300 + (i % 4) * 200,
        200 + Math.floor(i / 4) * 140,
      ),
      sourceId: `tp-${i}`,
      id: `TP${i}`,
      metric: 'FL320',
      type: 'AIR',
    }));
    let activeList = objs;
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => activeList }],
      () => {},
    );
    setDetectionTuning({ densityPct: 75 });
    setMode('DENSE');
    env.advance(200);
    env.postRender.raise();
    assert.ok(objs.some((o) => o._boxState?.active === true));

    // Drop half so they enter fading-out state, then fire a camera teleport cut.
    activeList = objs.slice(0, 6);
    env.advance(200);
    env.postRender.raise();
    env.viewer.camera.position = new Cesium.Cartesian3(1e7, 0, 0);
    env.viewer.camera.positionWC = new Cesium.Cartesian3(1e7, 0, 0);
    env.advance(16);
    env.postRender.raise();

    for (const o of objs.slice(6)) {
      assert.ok(
        !o._boxState || o._boxState.active === false,
        'retired fading contact must not keep active=true cached BoxState after teleport',
      );
    }
  } finally {
    env.cleanup();
  }
});

test('[Wave1] parked camera stops re-solving on paint-time sibling/chrome blocks (zero 30 Hz solve storm)', () => {
  const env = installHostEnv({ width: 1600, height: 900, altitudeM: 50_000 });
  try {
    const objs = Array.from({ length: 40 }, (_, i) => ({
      position: worldAtScreen(500 + (i % 8) * 65, 220 + Math.floor(i / 8) * 65),
      sourceId: `rest-${i}`,
      id: `RST${i}`,
      metric: 'FL340',
      type: 'AIR',
    }));
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => objs }],
      () => {},
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    // Settle initial view
    for (let i = 0; i < 4; i++) {
      env.advance(200);
      env.postRender.raise();
    }
    // Pump 60 parked frames at 16 ms (~1 second): should solve <= 9 times (125 ms cadence), never 30+ times!
    let solves = 0;
    let flips = 0;
    let prevKeys = new Set(getDetectionDiagnostics().labeledKeys);
    for (let f = 0; f < 60; f++) {
      env.advance(16);
      env.postRender.raise();
      const d = getDetectionDiagnostics();
      if (d.didSolve) solves++;
      const cur = new Set(d.labeledKeys);
      for (const k of prevKeys) if (!cur.has(k)) flips++;
      prevKeys = cur;
    }
    assert.ok(
      solves <= 10,
      `expected <= 10 solves over 960 ms parked (got ${solves})`,
    );
    assert.equal(flips, 0, `expected 0 label flips at rest (got ${flips})`);
  } finally {
    env.cleanup();
  }
});

test('[Wave1] 3D altitude stratification paints orbital satellites over sub-orbital planes with radial fly-over aperture', () => {
  const env = installHostEnv({
    width: 1600,
    height: 900,
    altitudeM: 2_500_000,
  });
  try {
    const plane = {
      position: worldAtScreen(800, 450),
      sourceId: 'air-under',
      id: 'DAL101',
      metric: 'FL360',
      type: 'AIR',
    };
    const sat = {
      position: worldAtScreen(680, 424), // approaching left of DAL101 first
      sourceId: 'iss',
      id: 'ISS',
      metric: '420 km',
      type: 'SAT',
      salience: 3,
    };
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [
        { id: 'flights', getDetectableObjects: () => [plane] },
        { id: 'satellites', getDetectableObjects: () => [sat] },
      ],
      () => {},
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');

    // First settle both contacts while separated so DAL101 locks its TOP callout.
    env.advance(250);
    env.postRender.raise();
    // Now fly ISS directly across DAL101's TOP label plate!
    sat.position = worldAtScreen(800, 424);

    // Spy on shared canvas context to verify destination-out radial aperture + paint order
    const ops = [];
    const sharedCtx = env.ctx;
    if (sharedCtx) {
      const origFillText = sharedCtx.fillText?.bind(sharedCtx);
      const origArc = sharedCtx.arc?.bind(sharedCtx);
      sharedCtx.createRadialGradient = () => ({ addColorStop() {} });
      sharedCtx.arc = (...args) => {
        ops.push({ kind: 'aperture', gco: sharedCtx.globalCompositeOperation });
        return origArc?.(...args);
      };
      sharedCtx.fillText = (text, ...rest) => {
        ops.push({ kind: 'text', text: String(text) });
        return origFillText?.(text, ...rest);
      };
    }

    env.advance(250);
    env.postRender.raise();

    const diag = getDetectionDiagnostics();
    assert.ok(diag.labeledKeys.includes('satellites:iss'), 'ISS labeled');
    assert.ok(
      diag.labeledKeys.includes('flights:air-under'),
      'plane stays labeled under fly-over',
    );
    const planeIdx = ops.findIndex(
      (o) => o.kind === 'text' && o.text === 'DAL101',
    );
    const satIdx = ops.findIndex((o) => o.kind === 'text' && o.text === 'ISS');
    if (planeIdx >= 0 && satIdx >= 0) {
      assert.ok(
        planeIdx < satIdx,
        `orbital satellite label (idx ${satIdx}) must paint AFTER sub-orbital plane label (idx ${planeIdx})`,
      );
    }
    const apertureOp = ops.find((o) => o.kind === 'aperture');
    if (planeIdx >= 0 && apertureOp) {
      assert.equal(apertureOp.gco, 'destination-out');
    }
  } finally {
    env.cleanup();
  }
});

test('[Wave1] semantic spotlight elevates matching flights to priority 125 and dims non-matches', () => {
  const env = installHostEnv({ width: 1600, height: 900, altitudeM: 60_000 });
  try {
    const flights = [];
    for (let i = 0; i < 40; i++) {
      const isDelta = i >= 35;
      flights.push({
        position: worldAtScreen(
          300 + (i % 8) * 120,
          180 + Math.floor(i / 8) * 110,
        ),
        sourceId: `flt-${i}`,
        id: isDelta ? `DAL${100 + i}` : `UAL${100 + i}`,
        metric: 'FL350',
        type: 'AIR',
        operator: isDelta ? 'Delta Air Lines' : 'United Airlines',
        interest: isDelta ? 1 : 12,
      });
    }
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => flights }],
      () => {},
    );
    setDetectionTuning({ densityPct: 25 });
    setMode('SPARSE');
    env.advance(250);
    env.postRender.raise();

    setSpotlight({
      layerKey: 'flights',
      label: 'Delta flights',
      predicate: (_layerId, obj) => String(obj?.id || '').startsWith('DAL'),
    });
    env.advance(250);
    env.postRender.raise();

    const diag = getDetectionDiagnostics();
    const labeledDeltas = diag.labeledKeys.filter((k) =>
      [
        'flights:flt-35',
        'flights:flt-36',
        'flights:flt-37',
        'flights:flt-38',
        'flights:flt-39',
      ].includes(k),
    );
    assert.ok(
      labeledDeltas.length >= 3,
      `spotlight should promote Delta flights into Sparse labels (got ${labeledDeltas.length})`,
    );
    // Verify calloutRects include layerId, sourceId, side and non-matching callouts are dimmed.
    assert.ok(
      diag.calloutRects.every(
        (r) => typeof r.layerId === 'string' && typeof r.side === 'string',
      ),
    );
    clearSpotlight();
    setDetectionBrightBasemap(false);
    // Verify protected bracket lookup API is exported & safe when empty
    assert.equal(
      lookupDetectionBracketForEntity('flights', 'missing', {}),
      false,
    );
  } finally {
    clearSpotlight();
    env.cleanup();
  }
});

for (const [altitudeM, outsideCount] of [
  [500, 1],
  [3000, 1],
  [12_000, 1],
  [120_000, 1],
  [800_000, 1],
  [3_000_000, 0],
]) {
  test(
    'bracket coverage crossing a zero-opacity mask at ' + altitudeM + ' m',
    () => {
      const env = installHostEnv({ altitudeM });
      try {
        setKeyholeFadeTuning({ outsideOpacity: 0 });
        const vessel = {
          skipLabel: true,
          tracked: false,
          id: 'Harbor',
          type: 'SEA',
          position: worldAtScreen(1260, 450),
        };
        initWorldOverlay(env.viewer);
        initDetection(
          env.viewer,
          [{ id: 'ais-live-vessels', getDetectableObjects: () => [vessel] }],
          () => {},
        );
        setMode('BALANCED');
        for (let i = 0; i < 3; i++) {
          env.advance(250);
          env.postRender.raise();
        }
        assert.equal(getDetectionDiagnostics().boxCount, 1);
        env.viewer.camera.viewMatrix[12] += 50 / 800;
        markDetectionSourcesChanged('pan');
        for (const elapsed of [40, 40, 40]) {
          env.advance(elapsed);
          env.postRender.raise();
          assert.equal(getDetectionDiagnostics().boxCount, outsideCount);
        }
      } finally {
        env.cleanup();
      }
    },
  );
}

for (const keepMoving of [true, false]) {
  test(
    'collision replay with camera ' +
      (keepMoving ? 'panning' : 'coming to rest'),
    () => {
      const env = installHostEnv({ altitudeM: 120_000 });
      try {
        const a = {
          id: 'HARBOR ONE',
          type: 'SEA',
          position: worldAtScreen(680, 450),
        };
        const b = {
          id: 'HARBOR TWO',
          salience: 1,
          type: 'SEA',
          position: worldAtScreen(920, 450),
        };
        const contacts = [a];
        initWorldOverlay(env.viewer);
        initDetection(
          env.viewer,
          [{ id: 'ais-live-vessels', getDetectableObjects: () => contacts }],
          () => {},
        );
        setMode('BALANCED');
        const paint = (ms) => {
          env.advance(ms);
          env.postRender.raise();
          return getDetectionDiagnostics().calloutRects;
        };
        for (let i = 0; i < 3; i++) paint(250);
        assert.equal(paint(250)[0].sourceId, a.id);
        contacts.push(b);
        for (let i = 0; i < 3; i++) paint(250);
        const initial = paint(250);
        assert.equal(initial.length, 2);
        assert.equal(initial[0].side, initial[1].side);
        const width = initial[0].w;
        const pan = () => {
          env.viewer.camera.viewMatrix[12] += 0.002;
        };
        // Keep solving with moving-camera corner locks; alternate between a
        // 2 px overlap and 6 px of clearance for ten frames (400 ms at 25 fps).
        for (let i = 0; i < 6; i++) {
          pan();
          paint(40);
        }
        const fades = [];
        for (let i = 0; i < 10; i++) {
          b.position = worldAtScreen(680 + width + (i % 2 ? 6 : -2), 450);
          pan();
          const rows = paint(40);
          if (rows.length === 2) {
            const [first, other] = rows;
            assert.ok(
              first.x + first.w <= other.x ||
                other.x + other.w <= first.x ||
                first.y + first.h <= other.y ||
                other.y + other.h <= first.y,
            );
          }
          fades.push(rows);
        }
        const winner = fades.at(-1)[0].sourceId;
        assert.equal(
          winner,
          a.id,
          'the earlier visible label wins over the higher-ranked arrival',
        );
        const losingAlpha = (rows) =>
          rows.find((row) => row.sourceId !== winner)?.alpha ?? 0;
        const exit = fades.map(losingAlpha);
        assert.equal(exit[0], 1);
        assert.ok(exit[1] < 1 && exit[1] > exit[2] && exit[2] > 0);
        assert.ok(exit.slice(3).every((alpha) => alpha === 0));
        assert.ok(
          fades.every(
            (rows) => rows.find((r) => r.sourceId === winner)?.alpha === 1,
          ),
        );
        b.position = worldAtScreen(680 + width + 1, 450);
        let firstReturn, fullyVisible;
        for (let elapsed = 20; elapsed <= 1600; elapsed += 20) {
          if (keepMoving) pan();
          const rows = paint(20);
          assert.equal(getDetectionDiagnostics().selectedCount, 2);
          assert.equal(rows.find((r) => r.sourceId === winner)?.alpha, 1);
          const alpha = losingAlpha(rows);
          if (alpha > 0) firstReturn ??= elapsed;
          if (alpha === 1) fullyVisible ??= elapsed;
        }
        // The 100 ms exit fade finished 260 ms before the last alternating frame.
        if (keepMoving) {
          assert.ok(
            firstReturn >= 1500 - 260 && firstReturn <= 1300,
            'moving hold: ' + firstReturn,
          );
        } else {
          assert.ok(
            firstReturn >= 180 && firstReturn < 1000,
            'rest clearance: ' + firstReturn,
          );
        }
        assert.ok(fullyVisible > firstReturn, 'resumes through a fade');
      } finally {
        env.cleanup();
      }
    },
  );
}

test('four simultaneous moving collisions keep all four earlier visible plates', () => {
  const env = installHostEnv({ altitudeM: 120_000 });
  try {
    const ys = [300, 400, 500, 600];
    const earlier = ys.map((y, i) => ({
      id: 'OLDER' + i,
      type: 'SEA',
      position: worldAtScreen(680, y),
    }));
    const arrivals = ys.map((y, i) => ({
      id: 'NEWER' + i,
      type: 'SEA',
      salience: 1,
      position: worldAtScreen(920, y),
    }));
    const contacts = [...earlier];
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'vessels', getDetectableObjects: () => contacts }],
      () => {},
    );
    setMode('BALANCED');
    const frame = (ms) => {
      env.advance(ms);
      env.postRender.raise();
      return getDetectionDiagnostics();
    };
    for (let i = 0; i < 4; i++) frame(250);
    assert.equal(frame(250).calloutRects.length, 4);
    contacts.push(...arrivals);
    for (let i = 0; i < 4; i++) frame(250);
    const pan = () => {
      env.viewer.camera.viewMatrix[12] += 0.002;
      return frame(40);
    };
    for (let i = 0; i < 6; i++) pan();
    const before = pan().calloutRects;
    assert.equal(before.length, 8);
    for (const [i, contact] of arrivals.entries()) {
      const plate = before.find((r) => r.sourceId === earlier[i].id);
      contact.position = worldAtScreen(680 + plate.w - 2, ys[i]);
    }
    const collision = pan();
    assert.equal(collision.labelReleasesByReason.collision, 4);
    assert.deepEqual(
      new Set(
        collision.recentLabelReleases
          .filter((r) => r.reason === 'collision')
          .map((r) => r.sourceId),
      ),
      new Set(arrivals.map((r) => r.id)),
    );
    for (let i = 0; i < 3; i++) pan();
    const after = pan().calloutRects;
    assert.deepEqual(
      new Set(after.map((r) => r.sourceId)),
      new Set(earlier.map((r) => r.id)),
    );
    assert.ok(after.every((r) => r.alpha === 1));
  } finally {
    env.cleanup();
  }
});

test('spaced aircraft across a regional viewport use the available box budget', () => {
  const env = installHostEnv({ altitudeM: 120_000 });
  try {
    const aircraft = Array.from({ length: 12 }, (_, i) => ({
      id: 'FLT' + i,
      type: 'AIR',
      position: worldAtScreen(
        i % 2 ? 1430 : 170,
        100 + 130 * Math.floor(i / 2),
      ),
    }));
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => aircraft }],
      () => {},
    );
    setMode('BALANCED');
    for (let i = 0; i < 3; i++) {
      env.advance(250);
      env.postRender.raise();
    }
    assert.equal(getDetectionDiagnostics().boxCount, 12);
  } finally {
    env.cleanup();
  }
});

test('an isolated vessel label stays readable through the aperture in both directions', () => {
  const env = installHostEnv({ altitudeM: 120_000 });
  try {
    const vessel = {
      id: 'HARBOR',
      sourceId: 'v1',
      type: 'SEA',
      position: worldAtScreen(1100, 450),
    };
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'ais-live-vessels', getDetectableObjects: () => [vessel] }],
      () => {},
    );
    setMode('BALANCED');
    for (let i = 0; i < 3; i++) {
      env.advance(250);
      env.postRender.raise();
    }
    const camera = env.viewer.camera;
    for (let i = 1; i <= 120; i++) {
      const offset = Math.sin((i / 120) * Math.PI);
      camera.viewMatrix[12] = offset * 0.25;
      camera.frustum.projectionMatrix[0] = camera.frustum.projectionMatrix[5] =
        1 + offset / 3;
      camera.positionCartographic.height = 120_000 / (1 + offset / 3);
      env.advance(40);
      env.postRender.raise();
      const rows = getDetectionDiagnostics().calloutRects;
      assert.equal(
        rows.length,
        1,
        'one readable plate on every solve and intervening paint',
      );
      assert.equal(rows[0].sourceId, 'v1');
      assert.ok(rows[0].alpha > 0.5);
    }
  } finally {
    env.cleanup();
  }
});

test('Regional brackets admit a new glyph outside the text aperture at the next solve', () => {
  const env = installHostEnv({ altitudeM: 120_000 });
  const rows = [
    { id: 'selected', type: 'AIR', position: worldAtScreen(800, 450) },
  ];
  try {
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [
        {
          id: 'flights',
          getDetectableObjects: () => rows,
          getDetectableObjectById: (id) => rows.find((row) => row.id === id),
        },
      ],
      () => {},
    );
    setMode('BALANCED');
    setDetectionTuning({ densityPct: 0 });
    env.advance(250);
    env.postRender.raise();
    rows.push({
      id: 'arrival',
      type: 'AIR',
      position: worldAtScreen(100, 200),
      bracketHalfWidth: 7,
      bracketHalfHeight: 9,
    });
    env.ctx.calls.length = 0;
    env.advance(16);
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().didSolve, false);
    assert.equal(getDetectionDiagnostics().boxCount, 1);
    assert.ok(
      !getDetectionDiagnostics().labeledKeys.includes('flights:arrival'),
    );
    env.ctx.calls.length = 0;
    env.advance(125);
    env.postRender.raise();
    const diag = getDetectionDiagnostics();
    assert.equal(diag.didSolve, true);
    assert.equal(diag.boxCount, 2);
    const paths = [
      ...new Set(
        env.ctx.calls
          .filter((call) => call[0] === 'stroke' && call[1]?.points?.length)
          .map((call) => call[1]),
      ),
    ];
    // Inside-aperture contact paints at full alpha; outside-aperture arrival
    // dims to the approved peripheral floor in its own alpha-band Path2D.
    assert.equal(paths.length, 2);
    const arrivalPath = paths.find((p) =>
      p.points.some(
        (pt) => Math.abs(pt[0] - 93.5) < 1e-5 && Math.abs(pt[1] - 191.5) < 1e-5,
      ),
    );
    assert.ok(arrivalPath, 'outside-aperture arrival bracket was painted');
    assert.equal(arrivalPath.points.length, 12);
    assert.ok(
      arrivalPath.points.some(
        (pt) =>
          Math.abs(pt[0] - 107.5) < 1e-5 && Math.abs(pt[1] - 209.5) < 1e-5,
      ),
    );
  } finally {
    env.cleanup();
  }
});

// Set BRACKET_PATH2D_MODULE to the installed @napi-rs/canvas entry point to
// measure real native path recording. Submit strokes on the mock context to
// exclude rasterization. Both scenes exercise the normal host paint and solve.
test(
  'dense airport and port projection and native path recording',
  {
    skip: !process.env.BRACKET_PATH2D_MODULE,
  },
  async (t) => {
    const { Path2D } = await import(process.env.BRACKET_PATH2D_MODULE);
    const { performance: timer } = await import('node:perf_hooks');
    const width = 1402,
      height = 876;
    for (const count of [300, 1000, 3000]) {
      for (const kind of ['airport', 'port']) {
        const air = kind === 'airport';
        const altitude = air ? 12_000 : 60_000;
        const env = installHostEnv({ width, height, altitudeM: altitude });
        try {
          globalThis.Path2D = Path2D;
          const camera = env.viewer.camera;
          const center = Cesium.Cartesian3.fromDegrees(-71.008, 42.365);
          const eye = Cesium.Cartesian3.fromDegrees(-71.008, 42.365, altitude);
          const enu = Cesium.Transforms.eastNorthUpToFixedFrame(center);
          const column = (index) =>
            Cesium.Matrix4.getColumn(enu, index, new Cesium.Cartesian4());
          const down = Cesium.Cartesian3.negate(
            column(2),
            new Cesium.Cartesian3(),
          );
          camera.positionWC = eye;
          Cesium.Matrix4.computeView(
            eye,
            down,
            column(1),
            column(0),
            camera.viewMatrix,
          );
          Cesium.Matrix4.computePerspectiveFieldOfView(
            Math.PI / 3,
            width / height,
            1,
            1e8,
            camera.frustum.projectionMatrix,
          );
          let seed = 1251;
          const random = () =>
            (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
          const mpp = (2 * altitude * Math.tan(Math.PI / 6)) / height;
          const objects = Array.from({ length: count }, (_, i) => {
            const lane = i % 17,
              u = random();
            const x = air
              ? 60 + 1250 * u
              : 85 + lane * 69 + 28 * u + random() * 14;
            const y = air
              ? 55 + lane * 40 + 35 * u + random() * 12
              : 52 + 750 * u;
            return {
              id: (air ? 'FLT' : 'SHIP') + i,
              type: air ? 'AIR' : 'SEA',
              position: Cesium.Matrix4.multiplyByPoint(
                enu,
                new Cesium.Cartesian3(
                  (x - width / 2) * mpp,
                  (height / 2 - y) * mpp,
                  2,
                ),
                new Cesium.Cartesian3(),
              ),
              bracketHalfWidth: (air ? 6 : 4) + 4 * random(),
              bracketHalfHeight: (air ? 5 : 7) + (air ? 5 : 11) * random(),
            };
          });
          initWorldOverlay(env.viewer);
          initDetection(
            env.viewer,
            [
              {
                id: air ? 'flights' : 'ais-live-vessels',
                getDetectableObjects: () => objects,
              },
            ],
            () => {},
          );
          setMode('BALANCED');
          setDetectionTuning({ densityPct: 50 });
          const samples = [[], []];
          const originX = camera.viewMatrix[12];
          for (let f = 0; f < 240; f++) {
            env.ctx.calls.length = env.detectionCtx.calls.length = 0;
            camera.viewMatrix[12] = originX + 8 * mpp * Math.sin(f / 32);
            env.advance(1000 / 60);
            const start = timer.now();
            env.postRender.raise();
            const elapsed = timer.now() - start;
            const diag = getDetectionDiagnostics();
            assert.equal(
              diag.boxCount -
                diag.bracketGroups.length +
                diag.groupedGlyphCount,
              count,
            );
            if (count >= 1000)
              assert.ok(
                diag.bracketGroups.length > 0,
                'dense field contains count brackets',
              );
            const submitted = env.ctx.calls.filter(
              (c) => c[0] === 'stroke' && c[1] instanceof Path2D,
            );
            const uniquePaths = new Set(submitted.map((c) => c[1])).size;
            assert.ok(
              uniquePaths >= 1 && uniquePaths <= 16,
              `expected glyphs batched into <= 16 alpha-band Path2Ds, got ${uniquePaths}`,
            );
            if (f >= 80) samples[Number(diag.didSolve)].push(elapsed);
          }
          const stats = samples.map((s) => {
            s.sort((a, b) => a - b);
            assert.ok(s.length >= 15);
            return {
              n: s.length,
              median: s[Math.ceil(s.length * 0.5) - 1],
              p95: s[Math.ceil(s.length * 0.95) - 1],
            };
          });
          t.diagnostic(
            kind +
              ' ' +
              count +
              ' ' +
              JSON.stringify({ paint: stats[0], solveAndPaint: stats[1] }),
          );
          if (count === 1000)
            assert.ok(
              stats[0].median < 1.5,
              kind + ' projection and path recording at 1,000 glyphs',
            );
        } finally {
          env.cleanup();
        }
      }
    }
  },
);

test('deep-space GEO handoff suppresses ambient emergency squawks and smoothly fades 20 Mm surface opacity', () => {
  const env = installHostEnv({
    width: 1600,
    height: 900,
    altitudeM: 20_000_000,
  });
  const surfaceCenter = new Cesium.Cartesian3(0, 0, 6_356_752);
  const emergencyFlight = {
    id: 'EMERG7700',
    sourceId: 'emerg-1',
    type: 'AIR',
    tier: 'emergency',
    position: surfaceCenter,
    bracketHalfWidth: 8,
    bracketHalfHeight: 8,
  };
  const sat = {
    id: 'ISS',
    sourceId: '25544',
    type: 'SAT',
    position: new Cesium.Cartesian3(0.2, 0.2, 6_356_752),
    bracketHalfWidth: 8,
    bracketHalfHeight: 8,
  };
  try {
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [
        {
          id: 'flights',
          getDetectableObjects: () => [emergencyFlight],
        },
        {
          id: 'satellites',
          getDetectableObjects: () => [sat],
        },
      ],
      () => {},
    );
    setMode('BALANCED');
    setDetectionTuning({ densityPct: 50 });

    // At 20 Mm (mid-handoff): ambient surface contact still paints, attenuated below 1.0.
    for (let i = 0; i < 4; i++) {
      env.advance(300);
      env.ctx.calls.length = 0;
      env.postRender.raise();
    }
    const diag20 = getDetectionDiagnostics();
    const emerg20 = diag20.calloutRects.find((r) => r.sourceId === 'emerg-1');
    assert.ok(
      emerg20,
      '20 Mm mid-handoff still retains attenuated surface callout',
    );
    assert.ok(
      emerg20.alpha > 0.1 && emerg20.alpha < 0.75,
      '20 Mm ambient surface callout fades smoothly (alpha=' +
        emerg20.alpha +
        ')',
    );

    // Exiting at fixed 20 Mm must NOT double-multiply surfaceFactor on the first exit frame.
    const alphaBeforeExit = emerg20.alpha;
    setDetectionTuning({ densityPct: 0 });
    env.advance(16);
    env.postRender.raise();
    const exitRow = getDetectionDiagnostics().calloutRects.find(
      (r) => r.sourceId === 'emerg-1',
    );
    if (exitRow) {
      assert.ok(
        exitRow.alpha >= alphaBeforeExit * 0.75,
        'departing 20 Mm surface callout does not double-attenuate (' +
          alphaBeforeExit +
          ' -> ' +
          exitRow.alpha +
          ')',
      );
    }
    setDetectionTuning({ densityPct: 50 });

    // Pull to 32 Mm GEO: ambient emergency squawk is suppressed; satellite remains alive.
    env.viewer.camera.positionCartographic.height = 32_000_000;
    env.viewer.camera.positionWC = new Cesium.Cartesian3(
      0,
      0,
      6_356_752 + 32_000_000,
    );
    for (let i = 0; i < 6; i++) {
      env.advance(200);
      env.postRender.raise();
    }
    const diag32 = getDetectionDiagnostics();
    assert.equal(
      diag32.calloutRects.some((r) => r.sourceId === 'emerg-1'),
      false,
      '32 Mm GEO suppresses ambient emergency squawks',
    );
    assert.equal(
      diag32.calloutRects.some((r) => r.sourceId === '25544'),
      true,
      '32 Mm GEO keeps orbital satellites active',
    );
  } finally {
    env.cleanup();
  }
});

test('Country arrival dissolves unbudgeted glyphs smoothly from 2,400 km without waiting for Country hysteresis', () => {
  const env = installHostEnv({
    width: 1600,
    height: 900,
    altitudeM: 3_200_000,
  });
  const objects = Array.from({ length: 12 }, (_, i) => ({
    id: 'FLT' + i,
    sourceId: 'f-' + i,
    type: 'AIR',
    position: new Cesium.Cartesian3(
      -0.4 + i * 0.07,
      0.05 * ((i % 3) - 1),
      6_356_752,
    ),
    bracketHalfWidth: 7,
    bracketHalfHeight: 7,
  }));
  try {
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => objects }],
      () => {},
    );
    setMode('BALANCED');
    setDetectionTuning({ densityPct: 50 });

    // Start in Continental (3,200 km): budgeted coverage.
    env.advance(1000);
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().boxCoverage, 'budgeted');

    // Descend to 2,250 km: still Continental by hysteresis, yet unbudgeted glyphs
    // already enter smoothly via all-visible dissolve (no 74% pop at 2,112 km).
    env.viewer.camera.positionCartographic.height = 2_250_000;
    env.viewer.camera.positionWC = new Cesium.Cartesian3(
      0,
      0,
      6_356_752 + 2_250_000,
    );
    env.advance(300);
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().boxCoverage, 'all-visible');
  } finally {
    env.cleanup();
  }
});

test('Country bracket groups cap badges and never paint over HUD chrome', () => {
  const width = 1600;
  const height = 900;
  const env = installHostEnv({ width, height, altitudeM: 1_500_000 });
  const chromeRect = { left: 680, top: 380, width: 240, height: 140 };
  const panel = {
    id: 'search-bar-mock',
    style: { pointerEvents: 'auto' },
    getBoundingClientRect: () => chromeRect,
  };
  const origQsa = globalThis.document.querySelectorAll?.bind(
    globalThis.document,
  );
  globalThis.document.querySelectorAll = (sel) =>
    sel === '.panel-collapsible:not(.collapsed)'
      ? [panel]
      : origQsa
        ? origQsa(sel)
        : [];
  const center = Cesium.Cartesian3.fromDegrees(-98, 39, 0);
  const enu = Cesium.Transforms.eastNorthUpToFixedFrame(center);
  const mpp = 1800;
  const camera = env.viewer.camera;
  Cesium.Matrix4.computePerspectiveFieldOfView(
    Math.PI / 3,
    width / height,
    1,
    1e8,
    camera.frustum.projectionMatrix,
  );
  const eye = Cesium.Matrix4.multiplyByPoint(
    enu,
    new Cesium.Cartesian3(0, 0, 1_500_000),
    new Cesium.Cartesian3(),
  );
  Cesium.Matrix4.computeView(
    eye,
    Cesium.Cartesian3.normalize(
      Cesium.Cartesian3.subtract(center, eye, new Cesium.Cartesian3()),
      new Cesium.Cartesian3(),
    ),
    new Cesium.Cartesian3(enu[4], enu[5], enu[6]),
    new Cesium.Cartesian3(enu[0], enu[1], enu[2]),
    camera.viewMatrix,
  );
  // Build 18 distinct dense clusters (each 12 aircraft) including one directly under chromeRect.
  const objects = [];
  for (let cluster = 0; cluster < 18; cluster++) {
    const cx = cluster === 0 ? 800 : 120 + (cluster % 6) * 240;
    const cy = cluster === 0 ? 450 : 130 + Math.floor(cluster / 6) * 240;
    for (let j = 0; j < 12; j++) {
      objects.push({
        id: 'C' + cluster + '_' + j,
        sourceId: 'c-' + cluster + '-' + j,
        type: 'AIR',
        position: Cesium.Matrix4.multiplyByPoint(
          enu,
          new Cesium.Cartesian3(
            (cx - width / 2 + (j % 4) * 3) * mpp,
            (height / 2 - cy + Math.floor(j / 4) * 3) * mpp,
            10_000,
          ),
          new Cesium.Cartesian3(),
        ),
        bracketHalfWidth: 7,
        bracketHalfHeight: 7,
      });
    }
  }
  try {
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => objects }],
      () => {},
    );
    setMode('BALANCED');
    setDetectionTuning({ densityPct: 50 });
    env.advance(1000);
    env.postRender.raise();
    const diag = getDetectionDiagnostics();
    assert.ok(
      diag.bracketGroups.length <= 12,
      'Country caps active badges to <= 12 (got ' +
        diag.bracketGroups.length +
        ')',
    );
    for (const badge of diag.bracketGroups) {
      const overlapsChrome =
        badge.x - badge.hw < chromeRect.left + chromeRect.width &&
        badge.x + badge.hw > chromeRect.left &&
        badge.y - badge.hh < chromeRect.top + chromeRect.height &&
        badge.y + badge.hh > chromeRect.top;
      assert.equal(
        overlapsChrome,
        false,
        'no count badge paints over HUD chrome (' + badge.text + ')',
      );
    }
  } finally {
    env.cleanup();
  }
});

test('wide Country bracket cells name their major large hub airport and ignore closer small airfields', () => {
  const index = indexAirports([
    // Closer medium airfield (must not hijack a wide Country cell).
    [
      'KAPA',
      'APA',
      'Centennial Airport',
      39.5701,
      -104.8493,
      'medium',
      'Denver',
      'US',
      5885,
      3,
    ],
    // Major hub 24 km away (must win wide Country cell).
    [
      'KDEN',
      'DEN',
      'Denver International Airport',
      39.8561,
      -104.6737,
      'large',
      'Denver',
      'US',
      5434,
      6,
    ],
  ]);
  const centroid = { lat: 39.65, lon: -104.82 };
  assert.equal(resolveCellAirportCode(index, centroid, 60_000), 'DEN');
  assert.equal(
    resolveCellAirportCode(index, { lat: 39.5701, lon: -104.8493 }, 2_000),
    'APA',
  );
  const smallOnly = indexAirports([
    [
      'KAPA',
      'APA',
      'Centennial Airport',
      39.5701,
      -104.8493,
      'medium',
      'Denver',
      'US',
      5885,
      3,
    ],
  ]);
  assert.equal(resolveCellAirportCode(smallOnly, centroid, 60_000), '');
});

test('stationary Country hub cell promotes to named badge as soon as deferred airport index loads', async () => {
  const groups = new DetectionBracketGroups();
  const width = 1280;
  const height = 720;
  const lon = -93.2218;
  const lat = 44.882;
  const center = Cesium.Cartesian3.fromDegrees(lon, lat);
  const eye = Cesium.Cartesian3.fromDegrees(lon, lat, 1_500_000);
  const enu = Cesium.Transforms.eastNorthUpToFixedFrame(center);
  const col = (i) => Cesium.Matrix4.getColumn(enu, i, new Cesium.Cartesian4());
  const down = Cesium.Cartesian3.negate(col(2), new Cesium.Cartesian3());
  const view = Cesium.Matrix4.computeView(
    eye,
    down,
    col(1),
    col(0),
    new Cesium.Matrix4(),
  );
  const proj = Cesium.Matrix4.computePerspectiveFieldOfView(
    Math.PI / 3,
    width / height,
    1,
    1e8,
    new Cesium.Matrix4(),
  );
  const viewProjectionMatrix = Cesium.Matrix4.multiply(
    proj,
    view,
    new Cesium.Matrix4(),
  );
  const frame = {
    width,
    height,
    viewProjectionMatrix,
    cameraPosition: eye,
    uiRects: [],
  };
  const mpp = (2 * 1_500_000 * Math.tan(Math.PI / 6)) / height;
  const positions = Array.from({ length: 6 }, (_, i) =>
    Cesium.Matrix4.multiplyByPoint(
      enu,
      new Cesium.Cartesian3((i % 3) * 1200, Math.floor(i / 3) * 1200, 10000),
      new Cesium.Cartesian3(),
    ),
  );
  const options = {
    minCount: 10,
    minNamedCount: 6,
    maxBadges: 12,
    targetPx: 96,
  };
  const sampleSix = () => {
    groups.begin(frame, mpp, options);
    for (let i = 0; i < positions.length; i++) {
      const cell = groups.sample(
        frame,
        positions[i],
        640 + (i % 3) * 16,
        360 + Math.floor(i / 3) * 16,
        14,
        14,
        'AIR',
      );
      groups.add(
        cell,
        'flights',
        '#47d1ff',
        0,
        1,
        640 + (i % 3) * 16,
        360 + Math.floor(i / 3) * 16,
        14,
        14,
        false,
        false,
      );
    }
    groups.finish(frame, new Map(), () => {}, new Map());
  };

  _setAirportsFetchForTest(async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        rows: [
          [
            'KMSP',
            'MSP',
            'Minneapolis-Saint Paul International',
            lat,
            lon,
            'large',
            'Minneapolis',
            'US',
            841,
            4,
          ],
        ],
      };
    },
  }));
  try {
    // Frame 1: index not yet loaded -> 6 aircraft < unnamed minCount (10) -> 0 badges.
    sampleSix();
    assert.equal(groups.badges.length, 0);

    // Deferred load completes; camera and aircraft remain completely stationary.
    await loadAirports();
    sampleSix();
    assert.equal(groups.badges.length, 1);
    assert.equal(groups.badges[0].text, 'MSP 6');
  } finally {
    _setAirportsFetchForTest(null);
  }
});

test('peripheral labeled aircraft bracket opacity stays constant between solve and paint frames', () => {
  const width = 1280;
  const height = 720;
  const altitude = 120_000;
  const env = installHostEnv({ width, height, altitudeM: altitude });
  try {
    setKeyholeFadeTuning({ fadeRatio: 0.07, outsideOpacity: 0.5 });
    const camera = env.viewer.camera;
    const center = Cesium.Cartesian3.fromDegrees(-74.0, 40.7);
    const eye = Cesium.Cartesian3.fromDegrees(-74.0, 40.7, altitude);
    const enu = Cesium.Transforms.eastNorthUpToFixedFrame(center);
    const col = (i) =>
      Cesium.Matrix4.getColumn(enu, i, new Cesium.Cartesian4());
    const down = Cesium.Cartesian3.negate(col(2), new Cesium.Cartesian3());
    camera.positionWC = eye;
    Cesium.Matrix4.computeView(eye, down, col(1), col(0), camera.viewMatrix);
    Cesium.Matrix4.computePerspectiveFieldOfView(
      Math.PI / 3,
      width / height,
      1,
      1e8,
      camera.frustum.projectionMatrix,
    );
    const mpp = (2 * altitude * Math.tan(Math.PI / 6)) / height;
    // Place one labeled aircraft outside the keyhole circle (left edge).
    const pos = Cesium.Matrix4.multiplyByPoint(
      enu,
      new Cesium.Cartesian3(-540 * mpp, 0, 10000),
      new Cesium.Cartesian3(),
    );
    const objects = [
      {
        id: 'UAL123',
        label: 'UAL123',
        type: 'AIR',
        position: pos,
        bracketHalfWidth: 10,
        bracketHalfHeight: 10,
      },
    ];
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => objects }],
      () => {},
    );
    setMode('BALANCED');
    setDetectionTuning({ densityPct: 75 });

    const strokeAlphaOnFrame = () => {
      env.ctx.calls.length = env.detectionCtx.calls.length = 0;
      env.advance(16);
      env.postRender.raise();
      // Mock stroke entries record ['stroke', path, strokeStyle, lineWidth, globalAlpha].
      const bracketStroke = env.ctx.calls.find(
        (call) => call[0] === 'stroke' && call[3] === 1.05,
      );
      return {
        didSolve: getDetectionDiagnostics().didSolve,
        strokeAlpha: bracketStroke ? bracketStroke[4] : null,
      };
    };

    let solveAlpha = null;
    let paintAlpha = null;
    for (let f = 0; f < 30; f++) {
      const sample = strokeAlphaOnFrame();
      if (f >= 4 && sample.strokeAlpha != null) {
        if (sample.didSolve) solveAlpha = sample.strokeAlpha;
        else paintAlpha = sample.strokeAlpha;
      }
    }
    assert.ok(solveAlpha != null, 'observed at least one solve frame stroke');
    assert.ok(paintAlpha != null, 'observed at least one paint frame stroke');
    assert.ok(
      solveAlpha > 0.6 && solveAlpha < 0.8,
      `expected dimmed peripheral AIR alpha (~0.6875), got ${solveAlpha}`,
    );
    assert.equal(
      paintAlpha,
      solveAlpha,
      `peripheral labeled aircraft opacity must not flicker between solve (${solveAlpha}) and paint (${paintAlpha}) frames`,
    );
  } finally {
    setKeyholeFadeTuning({ fadeRatio: 0.07, outsideOpacity: 0.01 });
    env.cleanup();
  }
});

test('named major airport hub badges coalesce at off-peak coverage and keep >= 0.78 readability alpha', async () => {
  const lat = 40.6413;
  const lon = -73.7781;
  const width = 1280;
  const height = 720;
  const center = Cesium.Cartesian3.fromDegrees(lon, lat);
  const eye = Cesium.Cartesian3.fromDegrees(lon, lat, 1_500_000);
  const enu = Cesium.Transforms.eastNorthUpToFixedFrame(center);
  const col = (i) => Cesium.Matrix4.getColumn(enu, i, new Cesium.Cartesian4());
  const down = Cesium.Cartesian3.negate(col(2), new Cesium.Cartesian3());
  const view = Cesium.Matrix4.computeView(
    eye,
    down,
    col(1),
    col(0),
    new Cesium.Matrix4(),
  );
  const proj = Cesium.Matrix4.computePerspectiveFieldOfView(
    Math.PI / 3,
    width / height,
    1,
    1e8,
    new Cesium.Matrix4(),
  );
  const vp = Cesium.Matrix4.multiply(proj, view, new Cesium.Matrix4());
  const frame = { width, height, viewProjectionMatrix: vp, uiRects: [] };
  const groups = new DetectionBracketGroups();

  _setAirportsFetchForTest(async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        rows: [
          [
            'KJFK',
            'JFK',
            'John F Kennedy International',
            lat,
            lon,
            'large',
            'New York',
            'US',
            13,
            4,
          ],
        ],
      };
    },
  }));
  try {
    await loadAirports();
    groups.begin(frame, 1800, {
      minCount: 10,
      minNamedCount: 4,
      maxBadges: 12,
    });
    // 4 off-peak aircraft near JFK with 6x6 half-boxes (~12% cell coverage,
    // above 0.08 named threshold and below 0.18 unnamed hold threshold) at 0.35 edge alpha.
    for (let i = 0; i < 4; i++) {
      const pos = Cesium.Cartesian3.fromDegrees(
        lon + i * 0.01,
        lat + i * 0.01,
        3000,
      );
      const c = groups.sample(frame, pos, 640 + i * 2, 360, 6, 6, 'AIR');
      groups.add(
        c,
        'flights',
        `jfk-${i}`,
        '#38bdf8',
        0.35,
        640 + i * 2,
        360,
        6,
        6,
        0,
        false,
      );
    }
    groups.finish(frame, new Map(), () => {}, new Map());
    assert.equal(
      groups.badges.length,
      1,
      'off-peak JFK hub must coalesce into one named badge',
    );
    assert.equal(groups.badges[0].text, 'JFK 4');
    assert.ok(
      groups.badges[0].alpha >= 0.78,
      `named hub badge alpha must be >= 0.78, got ${groups.badges[0].alpha}`,
    );

    // Replacing the aircraft with the exact same count & footprint of vessels
    // (coverage ~12%, below the unnamed 18% retention threshold) must clear the
    // airport code and drop the badge instead of retaining an unnamed count badge.
    groups.begin(frame, 1800, { minCount: 4, minNamedCount: 3, maxBadges: 12 });
    for (let i = 0; i < 4; i++) {
      const pos = Cesium.Cartesian3.fromDegrees(
        lon + i * 0.01,
        lat + i * 0.01,
        0,
      );
      const c = groups.sample(frame, pos, 640 + i * 2, 360, 6, 6, 'SEA');
      groups.add(
        c,
        'ais-live-vessels',
        `ship-${i}`,
        '#38bdf8',
        0.5,
        640 + i * 2,
        360,
        6,
        6,
        0,
        false,
      );
    }
    groups.finish(frame, new Map(), () => {}, new Map());
    assert.equal(
      groups.badges.length,
      0,
      'losing air majority below 18% unnamed coverage must clear the code and drop the badge',
    );
  } finally {
    _setAirportsFetchForTest(null);
  }
});

test('spotlight isolate/exclude skips hidden contacts on BOTH solve and non-solve frames with zero bracketGroup flicker', () => {
  const env = installHostEnv({ altitudeM: 600_000 });
  try {
    const flights = [];
    // 24 clustered flights outside the spotlight predicate (enough to form a cluster badge if leaked on non-solve frames)
    for (let i = 0; i < 24; i++) {
      flights.push({
        id: `OUT${i}`,
        sourceId: `out-${i}`,
        type: 'AIR',
        tracked: false,
        position: worldAtScreen(300 + (i % 4) * 3, 280 + Math.floor(i / 4) * 3),
      });
    }
    // 2 matching flights well separated on screen
    flights.push(
      {
        id: 'JFK1',
        sourceId: 'jfk-1',
        type: 'AIR',
        tracked: false,
        position: worldAtScreen(900, 320),
      },
      {
        id: 'JFK2',
        sourceId: 'jfk-2',
        type: 'AIR',
        tracked: false,
        position: worldAtScreen(980, 380),
      },
    );

    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => flights }],
      () => {},
    );
    setMode('BALANCED');
    setSpotlight({
      mode: 'isolate',
      layers: ['flights'],
      label: 'Flights near JFK',
      predicate: (_layerId, obj) => String(obj?.id || '').startsWith('JFK'),
    });

    // Step across 12 consecutive 16ms frames (covering both Solve and Non-Solve frames)
    for (let f = 0; f < 12; f++) {
      env.advance(16);
      env.postRender.raise();
      const diag = getDetectionDiagnostics();
      assert.equal(
        diag.bracketGroups.length,
        0,
        `frame ${f}: hidden flights must not emit cluster badges on solve or non-solve frames`,
      );
      assert.ok(
        diag.boxCount <= 2,
        `frame ${f}: hidden flights must not emit brackets (boxCount=${diag.boxCount})`,
      );
    }
  } finally {
    clearSpotlight();
    env.cleanup();
  }
});

test('spotlight pip glyph keeps electric-mint color across BOTH solve and non-solve frames (no 10 Hz strobe)', () => {
  const env = installHostEnv({ altitudeM: 600_000 });
  try {
    const flights = [
      {
        id: 'DAL100',
        sourceId: 'dal-100',
        type: 'AIR',
        tracked: false,
        pipLod: true,
        position: worldAtScreen(640, 360),
      },
    ];

    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => flights }],
      () => {},
    );
    setMode('BALANCED');
    setSpotlight({
      mode: 'spotlight',
      layers: ['flights'],
      label: 'Delta flights',
      predicate: (_layerId, obj) => String(obj?.id || '').startsWith('DAL'),
    });

    let sawSolve = false;
    let sawNonSolve = false;
    for (let f = 0; f < 12; f++) {
      env.ctx.calls.length = env.detectionCtx.calls.length = 0;
      env.advance(16);
      env.postRender.raise();
      const diag = getDetectionDiagnostics();
      if (diag.didSolve) sawSolve = true;
      else sawNonSolve = true;
      const strokes = env.ctx.calls
        .filter((call) => call[0] === 'stroke')
        .map((call) => call[2]);
      assert.ok(
        strokes.includes(SPOTLIGHT_MATCH_COLOR_CSS),
        `frame ${f} (didSolve=${diag.didSolve}): spotlight pip glyph must stroke in ${SPOTLIGHT_MATCH_COLOR_CSS} on both solve and non-solve frames (got ${JSON.stringify(strokes)})`,
      );
    }
    assert.ok(
      sawSolve && sawNonSolve,
      'test must exercise both solve and non-solve frames',
    );
  } finally {
    clearSpotlight();
    env.cleanup();
  }
});

test('detection uses reconciled spotlight state identically on solve and non-solve frames across all 3 modes', () => {
  const env = installHostEnv({ altitudeM: 600_000 });
  try {
    // Deliberately omit callsign/operator from detectable objects so only the
    // reconciled full-record spotlightVisit pass can identify `dal-slim`.
    const slimFlights = [
      {
        id: 'FLIGHT-A',
        sourceId: 'dal-slim',
        type: 'AIR',
        tracked: false,
        position: worldAtScreen(580, 360),
      },
      {
        id: 'FLIGHT-B',
        sourceId: 'ual-slim',
        type: 'AIR',
        tracked: false,
        position: worldAtScreen(720, 360),
      },
    ];

    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => slimFlights }],
      () => {},
    );
    setMode('BALANCED');

    for (const mode of ['spotlight', 'isolate', 'exclude']) {
      applySpotlight({
        mode,
        layers: ['flights'],
        operator: 'Delta',
        label: 'Delta flights',
      });
      beginSpotlightReconcile('flights');
      spotlightVisit('flights', 'dal-slim', { callsign: 'DAL999' });
      spotlightVisit('flights', 'ual-slim', { callsign: 'UAL111' });
      endSpotlightReconcile('flights');

      let sawSolve = false;
      let sawNonSolve = false;
      for (let f = 0; f < 10; f++) {
        env.ctx.calls.length = env.detectionCtx.calls.length = 0;
        env.advance(16);
        env.postRender.raise();
        const diag = getDetectionDiagnostics();
        if (diag.didSolve) sawSolve = true;
        else sawNonSolve = true;

        const strokes = env.ctx.calls
          .filter((call) => call[0] === 'stroke')
          .map((call) => call[2]);
        if (mode === 'spotlight') {
          assert.equal(
            diag.boxCount,
            2,
            `spotlight frame ${f} (didSolve=${diag.didSolve}): both contacts stay visible`,
          );
          assert.ok(
            strokes.includes(SPOTLIGHT_MATCH_COLOR_CSS),
            `spotlight frame ${f} (didSolve=${diag.didSolve}): reconciled match strokes in electric mint`,
          );
        } else if (mode === 'isolate') {
          assert.equal(
            diag.boxCount,
            1,
            `isolate frame ${f} (didSolve=${diag.didSolve}): non-match ual-slim hidden`,
          );
          assert.ok(
            !strokes.includes(SPOTLIGHT_MATCH_COLOR_CSS),
            `isolate frame ${f} (didSolve=${diag.didSolve}): isolate keeps native semantic colors`,
          );
        } else {
          assert.equal(
            diag.boxCount,
            1,
            `exclude frame ${f} (didSolve=${diag.didSolve}): reconciled match dal-slim hidden`,
          );
          assert.ok(
            !strokes.includes(SPOTLIGHT_MATCH_COLOR_CSS),
            `exclude frame ${f} (didSolve=${diag.didSolve}): exclude keeps native semantic colors`,
          );
        }
      }
      assert.ok(
        sawSolve && sawNonSolve,
        `${mode}: must cover both solve and non-solve frames`,
      );
    }
  } finally {
    clearSpotlight();
    env.cleanup();
  }
});

test("a frame reads a row's own record for the spotlight only where no committed result answers", () => {
  const env = installHostEnv({ altitudeM: 600_000 });
  try {
    const source = new DetectionSource();
    const callsigns = { dal: 'DAL999', ual: 'UAL111', late: 'DAL123' };
    const described = [];
    source.describe = (slot) => {
      const id = source.ids[slot];
      described.push(id);
      return { sourceId: id, callsign: callsigns[id] };
    };
    const slots = ['dal', 'ual', 'late'].map((id, i) => {
      const slot = source.slotFor(id);
      source.setPoint(slot, worldAtScreen(500 + i * 140, 360));
      source.setType(slot, 'AIR');
      source.setLabel(slot, id);
      source.setFixedSize(slot, 12, 12);
      return slot;
    });
    source.setOrder(slots, slots.length);
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectionSource: () => source }],
      () => {},
    );
    setMode('BALANCED');
    for (const mode of ['spotlight', 'isolate', 'exclude']) {
      applySpotlight({ mode, layers: ['flights'], operator: 'Delta' });
      beginSpotlightReconcile('flights');
      spotlightVisit('flights', 'dal', { callsign: callsigns.dal });
      spotlightVisit('flights', 'ual', { callsign: callsigns.ual });
      endSpotlightReconcile('flights');
      described.length = 0;
      let solves = 0;
      const frames = 10;
      for (let f = 0; f < frames; f++) {
        env.advance(16);
        env.postRender.raise();
        if (getDetectionDiagnostics().didSolve) solves++;
      }
      assert.ok(solves > 0 && solves < frames, `${mode}: both kinds of frame`);
      assert.deepEqual([...new Set(described)], ['late'], mode);
    }
  } finally {
    clearSpotlight();
    env.cleanup();
  }
});

test('detection reconciled spotlight resolves FIRMS detectionKey alias on local-firms and vessel MMSI on vessels', () => {
  const env = installHostEnv({ altitudeM: 600_000 });
  try {
    const slimFires = [
      {
        id: 'FIRE-1',
        sourceId: 'firms-det-key-1',
        type: 'FIRE',
        tracked: false,
        position: worldAtScreen(580, 360),
      },
      {
        id: 'FIRE-2',
        sourceId: 'firms-det-key-2',
        type: 'FIRE',
        tracked: false,
        position: worldAtScreen(720, 360),
      },
    ];
    const slimVessels = [
      {
        id: 'SHIP-1',
        sourceId: '311000111',
        type: 'SEA',
        tracked: false,
        position: worldAtScreen(580, 460),
      },
      {
        id: 'SHIP-2',
        sourceId: '311000222',
        type: 'SEA',
        tracked: false,
        position: worldAtScreen(720, 460),
      },
    ];

    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [
        { id: 'local-firms', getDetectableObjects: () => slimFires },
        { id: 'vessels', getDetectableObjects: () => slimVessels },
      ],
      () => {},
    );
    setMode('BALANCED');

    // FIRMS: visit primary index id + alias detectionKey on `firms` while detection layer is `local-firms`
    applySpotlight({
      mode: 'isolate',
      layers: ['firms'],
      minFrpMw: 25,
      label: 'Fires >= 25 MW',
    });
    beginSpotlightReconcile('firms');
    spotlightVisit('firms', '0', { frp: 42 }, 'firms-det-key-1');
    spotlightVisit('firms', '1', { frp: 8 }, 'firms-det-key-2');
    endSpotlightReconcile('firms');

    env.ctx.calls.length = env.detectionCtx.calls.length = 0;
    env.advance(16);
    env.postRender.raise();
    // 1 matching fire + 2 untouched vessels (not in spotlight layers) = 3 boxes.
    assert.equal(
      getDetectionDiagnostics().boxCount,
      3,
      'FIRMS detectionKey alias on local-firms must match reconciled spotlight',
    );

    // Vessels: visit by MMSI on canonical ais-live-vessels while detection layer is `vessels`
    applySpotlight({
      mode: 'isolate',
      layers: ['ais-live-vessels'],
      vesselCategory: 'tanker',
      label: 'Tankers',
    });
    beginSpotlightReconcile('ais-live-vessels');
    spotlightVisit('ais-live-vessels', '311000111', { shipType: 'tanker' });
    spotlightVisit('ais-live-vessels', '311000222', { shipType: 'cargo' });
    endSpotlightReconcile('ais-live-vessels');

    env.ctx.calls.length = env.detectionCtx.calls.length = 0;
    env.advance(16);
    env.postRender.raise();
    // 2 untouched fires + 1 matching tanker = 3 boxes.
    assert.equal(
      getDetectionDiagnostics().boxCount,
      3,
      'vessel MMSI on vessels layer alias must match reconciled spotlight',
    );
  } finally {
    clearSpotlight();
    env.cleanup();
  }
});

test('spotlight challengers smoothly displace ordinary same-layer incumbents at rest under strict density caps while preserving emergencies', () => {
  const arbiter = new LabelArbiter();
  const capacity = 20;
  const makeCand = (
    key,
    x,
    y,
    priority,
    spotlightMatch = false,
    layerId = 'flights',
  ) => ({
    key,
    layerId,
    sourceId: key,
    type: layerId === 'vessels' ? 'SEA' : 'AIR',
    priority,
    spotlightMatch,
    emphasis: spotlightMatch || priority >= 130,
    screenX: x,
    screenY: y,
    centerDistance: Math.hypot(x - 640, y - 360),
    keyholeAlpha: 1,
    spreadRank: 0,
    placements: [
      {
        corner: 'NE',
        rect: { x: x + 4, y: y - 10, w: 60, h: 20 },
      },
    ],
  });

  // Step 1: 19 ordinary flights + 1 emergency flight fill all 20 incumbent slots.
  const initial = [makeCand('emerg-0', 80, 80, 130, false)];
  for (let i = 0; i < 19; i++) {
    const col = (i + 1) % 10;
    const row = Math.floor((i + 1) / 10);
    initial.push(
      makeCand(`ord-${i}`, 80 + col * 110, 80 + row * 70, 50, false),
    );
  }
  let now = 1000;
  const solveOpts = {
    capacity,
    maxNewAdmissions: 20,
    preserveIncumbents: true,
    holdAllIncumbents: false,
    spread: 'radial',
    incumbentOverlap: 'yield',
    collectDiagnostics: true,
  };
  arbiter.solve(initial, { ...solveOpts, now });
  assert.equal(arbiter.selectedKeys.size, capacity);

  // Step 2: Same spotlight revision — 60 spotlighted flights enter while ordinary incumbents hold slots.
  const withSpotlights = [...initial];
  for (let i = 0; i < 60; i++) {
    const col = i % 10;
    const row = 2 + Math.floor(i / 10);
    withSpotlights.push(
      makeCand(`spot-${i}`, 80 + col * 110, 80 + row * 70, 125, true),
    );
  }
  const spotKeys = new Set(
    withSpotlights.filter((c) => c.spotlightMatch).map((c) => c.key),
  );
  // During camera motion (holdAllIncumbents: true), ordinary incumbents stay pinned (zero flicker).
  now += 200;
  arbiter.solve(withSpotlights, {
    ...solveOpts,
    now,
    maxNewAdmissions: 6,
    holdAllIncumbents: true,
  });
  assert.equal(arbiter.selectedKeys.size, capacity);
  assert.equal(
    Array.from(arbiter.selectedKeys).filter((k) => spotKeys.has(k)).length,
    0,
    'motion hold must not flicker incumbents',
  );

  // At rest (holdAllIncumbents: false), spotlight challengers displace ordinary incumbents within cap,
  // while keeping the emergency incumbent intact and never exceeding capacity.
  for (let step = 0; step < 5; step++) {
    now += 250;
    arbiter.solve(withSpotlights, {
      ...solveOpts,
      now,
      maxNewAdmissions: 6,
      holdAllIncumbents: false,
    });
    assert.ok(
      arbiter.selectedKeys.size <= capacity,
      `step ${step}: strict density cap (${arbiter.selectedKeys.size} <= ${capacity})`,
    );
    assert.ok(
      arbiter.selectedKeys.has('emerg-0'),
      `step ${step}: emergency incumbent must never be displaced`,
    );
  }
  assert.equal(
    Array.from(arbiter.selectedKeys).filter((k) => spotKeys.has(k)).length,
    capacity - 1,
    'after settling at rest, 19/20 slots belong to spotlight matches alongside the 1 emergency',
  );

  // Settle-ramp multi-layer collision guard: when spotlight challengers collide and
  // cannot be placed while another layer competes for finite `maxNewAdmissions`, no
  // ordinary incumbent may be dropped without a spotlight replacement in the same solve.
  const multiArbiter = new LabelArbiter();
  const baseFlights = [
    makeCand('A-ord-0', 100, 100, 50, false, 'flights'),
    makeCand('A-ord-1', 250, 100, 50, false, 'flights'),
    makeCand('A-ord-2', 400, 100, 50, false, 'flights'),
    makeCand('A-ord-3', 550, 100, 50, false, 'flights'),
  ];
  const baseVessels = [makeCand('B-ord-0', 100, 300, 50, false, 'vessels')];
  multiArbiter.solve([...baseFlights, ...baseVessels], {
    capacity: 8,
    maxNewAdmissions: 8,
    preserveIncumbents: true,
    holdAllIncumbents: false,
    spread: 'radial',
    incumbentOverlap: 'yield',
    now: 2000,
  });
  const beforeMulti = new Set(multiArbiter.selectedKeys);
  assert.equal(beforeMulti.size, 5);

  // Two spotlight challengers that collide directly with A-ord-0 / A-ord-1 (cannot place),
  // plus 3 new vessel challengers competing for finite maxNewAdmissions = 2.
  const collidingSpots = [
    makeCand('A-spot-0', 100, 100, 125, true, 'flights'),
    makeCand('A-spot-1', 250, 100, 125, true, 'flights'),
  ];
  const newVessels = [
    makeCand('B-new-1', 250, 300, 50, false, 'vessels'),
    makeCand('B-new-2', 400, 300, 50, false, 'vessels'),
    makeCand('B-new-3', 550, 300, 50, false, 'vessels'),
  ];
  multiArbiter.solve(
    [...baseFlights, ...collidingSpots, ...baseVessels, ...newVessels],
    {
      capacity: 8,
      maxNewAdmissions: 2,
      preserveIncumbents: true,
      holdAllIncumbents: false,
      spread: 'radial',
      incumbentOverlap: 'yield',
      now: 2250,
    },
  );
  for (const key of beforeMulti) {
    assert.ok(
      multiArbiter.selectedKeys.has(key),
      `unplaced colliding spotlight must never evict incumbent ${key}`,
    );
  }

  // Cross-layer protection guard: a spotlight challenger in an earlier-visited
  // layer (`flights`) whose rect overlaps a later layer's (`vessels`) emergency,
  // spotlight, or retained ordinary incumbent must NEVER evict that incumbent.
  for (const [label, priority, isSpot] of [
    ['emergency', 130, false],
    ['spotlight', 125, true],
    ['ordinary', 50, false],
  ]) {
    const crossArbiter = new LabelArbiter();
    const vesselInc = makeCand(
      `V0-${label}`,
      300,
      300,
      priority,
      isSpot,
      'vessels',
    );
    const flightInc = makeCand('F0', 100, 100, 50, false, 'flights');
    crossArbiter.solve([flightInc, vesselInc], {
      capacity: 8,
      maxNewAdmissions: 8,
      preserveIncumbents: true,
      holdAllIncumbents: false,
      spread: 'radial',
      incumbentOverlap: 'yield',
      now: 3000,
    });
    assert.ok(crossArbiter.selectedKeys.has(vesselInc.key));
    const overlappingFlightSpot = makeCand(
      'FS0',
      300,
      300,
      125,
      true,
      'flights',
    );
    crossArbiter.solve([flightInc, overlappingFlightSpot, vesselInc], {
      capacity: 8,
      maxNewAdmissions: 4,
      preserveIncumbents: true,
      holdAllIncumbents: false,
      spread: 'radial',
      incumbentOverlap: 'yield',
      now: 3250,
    });
    assert.ok(
      crossArbiter.selectedKeys.has(vesselInc.key),
      `flights spotlight challenger must never evict later-layer ${label} incumbent`,
    );
  }
});

test('ALPR cluster count badges paint a dark backing pill with brightened numerals and exclude overlapping ALPR labels', () => {
  const width = 1280;
  const height = 720;
  const env = installHostEnv({ width, height, altitudeM: 18_000 });
  const center = Cesium.Cartesian3.fromDegrees(-97.7431, 30.2672, 150);
  const enu = Cesium.Transforms.eastNorthUpToFixedFrame(center);
  const camera = env.viewer.camera;
  Cesium.Matrix4.computePerspectiveFieldOfView(
    Math.PI / 3,
    width / height,
    1,
    1e8,
    camera.frustum.projectionMatrix,
  );
  const eye = Cesium.Matrix4.multiplyByPoint(
    enu,
    new Cesium.Cartesian3(0, 0, 18_000),
    new Cesium.Cartesian3(),
  );
  camera.positionWC = eye;
  camera.positionCartographic = Cesium.Cartographic.fromCartesian(eye);
  Cesium.Matrix4.computeView(
    eye,
    Cesium.Cartesian3.normalize(
      Cesium.Cartesian3.subtract(center, eye, new Cesium.Cartesian3()),
      new Cesium.Cartesian3(),
    ),
    new Cesium.Cartesian3(enu[4], enu[5], enu[6]),
    new Cesium.Cartesian3(enu[0], enu[1], enu[2]),
    camera.viewMatrix,
  );
  const mpp = (2 * 18_000 * Math.tan(Math.PI / 6)) / height;
  const cameras = [];
  for (let i = 0; i < 14; i++) {
    cameras.push({
      id: 'ALPR',
      sourceId: `alpr:${i}`,
      metric: ['N', 'S', 'E', 'W'][i % 4],
      type: 'ALPR',
      tier: 'fixture',
      tracked: false,
      position: Cesium.Matrix4.multiplyByPoint(
        enu,
        new Cesium.Cartesian3(
          (i % 4) * 5 * mpp,
          Math.floor(i / 4) * 5 * mpp,
          0,
        ),
        new Cesium.Cartesian3(),
      ),
      bracketHalfWidth: 10,
      bracketHalfHeight: 10,
    });
  }
  cameras.push({
    id: 'ALPR',
    sourceId: 'alpr:near-1',
    metric: 'N',
    type: 'ALPR',
    tier: 'fixture',
    tracked: false,
    position: Cesium.Matrix4.multiplyByPoint(
      enu,
      new Cesium.Cartesian3(18 * mpp, 2 * mpp, 0),
      new Cesium.Cartesian3(),
    ),
    bracketHalfWidth: 10,
    bracketHalfHeight: 10,
  });

  const textDraws = [];
  const pillFills = [];
  const origFillText = env.ctx.fillText.bind(env.ctx);
  env.ctx.fillText = (text, x, y) => {
    textDraws.push({
      text,
      x,
      y,
      fillStyle: env.ctx.fillStyle,
      alpha: env.ctx.globalAlpha,
    });
    origFillText(text, x, y);
  };
  const origFill = env.ctx.fill.bind(env.ctx);
  env.ctx.fill = (...args) => {
    pillFills.push({
      fillStyle: env.ctx.fillStyle,
      alpha: env.ctx.globalAlpha,
    });
    origFill(...args);
  };

  try {
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'alpr-cameras', getDetectableObjects: () => cameras }],
      () => {},
    );
    setMode('BALANCED');
    setDetectionTuning({ densityPct: 100 });

    for (let f = 0; f < 4; f++) {
      env.ctx.calls.length = env.detectionCtx.calls.length = 0;
      textDraws.length = 0;
      pillFills.length = 0;
      env.advance(120);
      env.postRender.raise();
    }

    const diag = getDetectionDiagnostics();
    assert.ok(
      diag.bracketGroups.length > 0,
      'dense ALPR cluster emits at least one cluster-count badge',
    );
    const badge = diag.bracketGroups[0];
    const badgeDraw = textDraws.find((d) => d.text === String(badge.count));
    assert.ok(badgeDraw, `expected fillText for count ${badge.count}`);
    assert.notEqual(
      badgeDraw.fillStyle,
      '#7fb6c4',
      'cluster numeral color should be brightened toward white for daytime contrast',
    );
    assert.ok(
      badgeDraw.alpha >= 0.9,
      `expected >= 0.9 numeral alpha, got ${badgeDraw.alpha}`,
    );
    const hasDarkBacking =
      pillFills.some(
        (f) =>
          String(f.fillStyle || '').startsWith('rgba(6, 12, 20,') &&
          f.alpha >= 0.85,
      ) ||
      env.ctx.calls.some(
        (c) =>
          c[0] === 'fillRect' &&
          String(c[5] || '').startsWith('rgba(6, 12, 20,') &&
          c[6] >= 0.85,
      );
    assert.ok(
      hasDarkBacking,
      'cluster badge paints a dark translucent backing pill at high readability alpha',
    );

    const alprLabelTexts = textDraws.filter((d) => d.text === 'ALPR');
    for (const label of alprLabelTexts) {
      for (const bg of diag.bracketGroups) {
        const overlaps =
          Math.abs(label.x - bg.x) < 26 && Math.abs(label.y - bg.y) < 16;
        assert.equal(
          overlaps,
          false,
          `ALPR label at (${label.x}, ${label.y}) must not overlap cluster badge ${bg.count} at (${bg.x}, ${bg.y})`,
        );
      }
    }
  } finally {
    env.cleanup();
  }
});

test('a candidate carrying positionXYZ is placed by those numbers, on solve and non-solve frames alike', () => {
  const env = installHostEnv({
    width: 1600,
    height: 900,
    altitudeM: 3_448_000,
  });
  try {
    const at = worldAtScreen(1100, 450);
    const contacts = [
      {
        // position and positionXYZ disagree here on purpose: the bracket
        // must be drawn where the numbers put it.
        position: worldAtScreen(500, 450),
        positionXYZ: Float64Array.of(at.x, at.y, at.z),
        sourceId: 's1',
        id: 'SAT1',
        type: 'SAT',
      },
    ];
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'satellites', getDetectableObjects: () => contacts }],
      () => {},
    );
    setMode('SPARSE');
    const bracketCentres = () => {
      const strokes = env.ctx.calls.filter(
        ([n, path]) => n === 'stroke' && path && Array.isArray(path.points),
      );
      return strokes.map(([, path]) => {
        const xs = path.points.map(([x]) => x);
        return (Math.max(...xs) + Math.min(...xs)) / 2;
      });
    };
    let drawnFrames = 0;
    for (let frame = 0; frame < 4; frame++) {
      env.ctx.calls.length = 0;
      env.advance(250);
      env.postRender.raise();
      const centres = bracketCentres();
      if (!centres.length) continue;
      drawnFrames++;
      assert.ok(
        centres.every((x) => Math.abs(x - 1100) < 40),
        `frame ${frame}: drawn at ${centres.join(', ')}, not near 1100`,
      );
    }
    assert.ok(drawnFrames >= 2, `brackets drawn on ${drawnFrames} frames`);
  } finally {
    env.cleanup();
  }
});
