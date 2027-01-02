import { DetectionSource } from './detectionSource.js';
import { bindOverlayPorts } from '../testSupport/fakeOverlayPorts.mjs';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import {
  destroyDetection,
  detectionDebugRequested,
  getDetectionDiagnostics,
  getMode,
  initDetection,
  resumeDetection,
  setDetectionStyle,
  setDetectionTuning,
  setMode,
  suspendDetection,
} from './detection.js';
import {
  clearOverlaySource,
  destroyWorldOverlay,
  getOverlayPaintRect,
  initWorldOverlay,
  setOverlayEntries,
  setOverlaySourceAlpha,
  setSurfaceBracketMaskQuad,
} from '../overlays/worldOverlay.js';
import {
  worldCellKey,
  worldLevelForResolution,
  worldCellWidthMeters,
} from './worldHierarchy.js';
import { fakeInput } from '../input/testDoubles.mjs';
import { applyVesselOverlayPolicy } from './vesselLabels.js';
import { createCctvThumbnailOverlayEntry } from './cctvCards.js';
import {
  getKeyholeFadeTuning,
  getKeyholeGeometry,
  setKeyholeFadeTuning,
  keyholeLabelAlphaFromGeometry,
} from '../celestialRing.js';
import { DETECTION_THEME_MAP } from '../overlays/worldOverlayTokens.js';
import {
  clearAwarenessEchoField,
  setAwarenessEchoField,
} from '../awarenessEcho.js';
import { resolveTier } from './detectionDraw.js';
import { holdOpening } from '../app/openingState.js';
import { registerStyleStages } from '../styles/styleStages.js';
import {
  createFakeDepthScene,
  createFakeGl,
  depthImage,
  viewDistanceToDepth,
} from '../render/cesium/fixtures/fakeDepthScene.mjs';
import { createSceneOcclusionTest } from '../render/cesium/sceneOcclusionProbe.js';
import { rendererOf } from '../render/rendererOf.js';
import {
  installRenderGovernor,
  _resetRenderGovernorForTest,
} from '../renderGovernor.js';
import { framePortFor } from '../testSupport/fakeFramePort.mjs';

class MockEvent {
  constructor() {
    this.listeners = new Set();
  }

  addEventListener(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  raise() {
    for (const listener of [...this.listeners]) listener();
  }
}

class MockPath2D {
  constructor() {
    this.points = [];
    this.rects = [];
  }
  moveTo(x, y) {
    this.points.push([x, y]);
  }
  lineTo(x, y) {
    this.points.push([x, y]);
  }
  rect(x, y, w, h) {
    this.rects.push([x, y, w, h]);
  }
  roundRect() {}
  arcTo() {}
  closePath() {}
}

function mockContext(target, trace) {
  const calls = [];
  const record = (...call) => {
    calls.push(call);
    trace.push([target, ...call]);
  };
  let filter = 'none';
  let strokeStyle = '';
  let globalCompositeOperation = 'source-over';
  return {
    calls,
    font: '',
    get filter() {
      return filter;
    },
    set filter(value) {
      filter = value;
      record('filter', value);
    },
    fillStyle: '',
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(value) {
      strokeStyle = value;
      record('strokeStyle', value);
    },
    globalAlpha: 1,
    get globalCompositeOperation() {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(value) {
      globalCompositeOperation = value;
      record('globalCompositeOperation', value);
    },
    lineWidth: 1,
    measureText(text) {
      return { width: String(text).length * 6 };
    },
    setTransform(...args) {
      record('setTransform', ...args);
    },
    clearRect(...args) {
      record('clearRect', ...args);
    },
    save() {
      record('save');
    },
    restore() {
      record('restore');
    },
    translate(...args) {
      record('translate', ...args);
    },
    scale(...args) {
      record('scale', ...args);
    },
    beginPath() {
      record('beginPath');
    },
    rect(...args) {
      record('rect', ...args);
    },
    clip(...args) {
      record('clip', ...args);
    },
    moveTo(...args) {
      record('moveTo', ...args);
    },
    lineTo(...args) {
      record('lineTo', ...args);
    },
    arc(...args) {
      record('arc', ...args);
    },
    arcTo(...args) {
      record('arcTo', ...args);
    },
    closePath() {
      record('closePath');
    },
    // The style is recorded AT fill time, not on assignment, so a pin can prove
    // which plate token actually reached the canvas rather than which one was
    // set at some point during the frame. globalAlpha rides along for the same
    // reason: the backdrop feather is an alpha, not a colour.
    fill(path) {
      record('fill', path, this.fillStyle, this.globalAlpha);
    },
    stroke(path) {
      record(
        'stroke',
        path,
        this.strokeStyle,
        this.lineWidth,
        this.globalAlpha,
      );
    },
    fillRect(...args) {
      record('fillRect', ...args);
    },
    fillText(...args) {
      record('fillText', ...args);
    },
    drawImage(...args) {
      record('drawImage', ...args);
    },
  };
}

// `search` seeds window.location.search. The detection mode banner is developer
// telemetry gated behind ?detectDebug=1, so any test that uses the banner as its
// "did this frame repaint" probe must opt in explicitly.
function installEnvironment({
  width = 800,
  height = 600,
  dpr = 2,
  search = '',
} = {}) {
  const byId = new Map();
  const paintTrace = [];
  const ctx = mockContext('shared', paintTrace);
  const detectionCtx = mockContext('detection', paintTrace);
  const originalPerformance = Object.getOwnPropertyDescriptor(
    globalThis,
    'performance',
  );
  const originalDateNow = Date.now;
  const originalPath2D = globalThis.Path2D;
  let currentTime = 1_000;
  let performanceStep = 0;
  Object.defineProperty(globalThis, 'performance', {
    configurable: true,
    value: {
      now: () => {
        const value = currentTime;
        currentTime += performanceStep;
        return value;
      },
    },
  });
  Date.now = () => currentTime;
  globalThis.Path2D = MockPath2D;

  class MockElement {
    constructor(tagName) {
      this.tagName = tagName.toUpperCase();
      this.id = '';
      this.children = [];
      this.parentElement = null;
      this.style = {};
      this.dataset = {};
      this.hidden = false;
      this.width = 0;
      this.height = 0;
      this.clientWidth = width;
      this.clientHeight = height;
      this._rect = { left: 0, top: 0, width, height };
    }

    appendChild(child) {
      child.parentElement = this;
      this.children.push(child);
      register(child);
      return child;
    }

    insertBefore(child, before) {
      child.parentElement = this;
      const index = this.children.indexOf(before);
      if (index < 0) this.children.push(child);
      else this.children.splice(index, 0, child);
      register(child);
      return child;
    }

    setAttribute(name, value) {
      if (name === 'id') this.id = String(value);
      else this[name] = String(value);
      register(this);
    }

    getBoundingClientRect() {
      return this._rect;
    }
    getContext() {
      if (this.tagName !== 'CANVAS') return null;
      return this.id === 'world-overlay-detection-surface' ? detectionCtx : ctx;
    }

    querySelector(selector) {
      const wanted = selector.slice(1);
      return this.children.find((child) => child.id === wanted) || null;
    }

    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter(
          (child) => child !== this,
        );
      }
      unregister(this);
      this.parentElement = null;
    }

    get nextSibling() {
      return null;
    }
  }

  function register(element) {
    if (element.id) byId.set(element.id, element);
    for (const child of element.children) register(child);
  }

  function unregister(element) {
    if (element.id) byId.delete(element.id);
    for (const child of element.children) unregister(child);
  }

  const body = new MockElement('body');
  body.classList = {
    contains() {
      return false;
    },
  };
  const document = {
    body,
    createElement(tagName) {
      return new MockElement(tagName);
    },
    getElementById(id) {
      return byId.get(id) || null;
    },
    querySelector(selector) {
      return byId.get(selector.slice(1)) || null;
    },
    querySelectorAll(selector) {
      const element = selector.startsWith('#')
        ? byId.get(selector.slice(1))
        : null;
      return element ? [element] : [];
    },
  };
  const window = {
    devicePixelRatio: dpr,
    location: { search },
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle() {
      return { display: 'block', visibility: 'visible', opacity: '1' };
    },
  };
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.document = document;
  globalThis.window = window;

  const container = new MockElement('div');
  container.id = 'cesiumContainer';
  body.appendChild(container);
  const root = new MockElement('div');
  root.id = 'world-overlay-root';
  body.appendChild(root);
  const canvas = new MockElement('canvas');
  canvas.id = 'world-overlay-canvas';
  root.appendChild(canvas);

  const postRender = new MockEvent();
  const viewer = {
    container,
    canvas: { clientWidth: width, clientHeight: height },
    camera: {
      positionWC: new Cesium.Cartesian3(0, 0, 10_000_000),
      positionCartographic: { height: 1_000_000 },
      viewMatrix: Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY),
      frustum: {
        projectionMatrix: Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY),
      },
      moveEnd: new MockEvent(),
    },
    scene: { postRender, requestRender() {} },
  };
  bindOverlayPorts(viewer);

  return {
    viewer,
    postRender,
    document,
    ctx,
    detectionCtx,
    paintTrace,
    advance(ms) {
      currentTime += ms;
    },
    setPerformanceStep(ms) {
      performanceStep = ms;
    },
    cleanup() {
      destroyDetection();
      destroyWorldOverlay();
      Date.now = originalDateNow;
      if (originalPath2D === undefined) delete globalThis.Path2D;
      else globalThis.Path2D = originalPath2D;
      delete globalThis.document;
      delete globalThis.window;
      delete globalThis.ResizeObserver;
      delete globalThis.MutationObserver;
      if (originalPerformance)
        Object.defineProperty(globalThis, 'performance', originalPerformance);
      else delete globalThis.performance;
    },
  };
}

function detectableLayer() {
  const positions = [
    new Cesium.Cartesian3(0, 0, 6_356_752),
    new Cesium.Cartesian3(10_000, 0, 6_356_740),
  ];
  return {
    id: 'flights',
    getDetectableObjects() {
      return positions.map((position, index) => ({
        position,
        sourceId: `flight-${index}`,
        id: `TEST${index}`,
        metric: `FL${300 + index}`,
        type: 'AIR',
      }));
    },
  };
}

function militaryLayer() {
  return {
    id: 'military',
    getDetectableObjects() {
      return [
        {
          position: new Cesium.Cartesian3(0, 0, 6_356_752),
          sourceId: 'military-pin',
          id: 'MIL-PIN',
          metric: 'FL450',
          type: 'AIR',
          tier: 'military',
        },
      ];
    },
  };
}

// One air contact and one space contact, both on screen. The mock camera
// projects through an identity view-projection, so a position's x/y ARE its
// normalized device coordinates; these two land ~320px apart and both survive
// the declutter.
function mixedTierLayer() {
  return {
    id: 'mixed',
    getDetectableObjects() {
      return [
        {
          position: new Cesium.Cartesian3(-0.4, 0.2, 6_356_752),
          sourceId: 'air-1',
          id: 'AIRONE',
          metric: 'FL350',
          type: 'AIR',
        },
        {
          position: new Cesium.Cartesian3(0.4, -0.2, 6_356_752),
          sourceId: 'sat-1',
          id: 'SATONE',
          metric: '412KM',
          type: 'SAT',
        },
      ];
    },
  };
}

/** Fill styles that actually reached the shared normal-blend canvas. */
function sharedFillStyles(env) {
  return env.ctx.calls
    .filter(([name]) => name === 'fill')
    .map(([, , fillStyle]) => fillStyle);
}

/** Settle a frame so the arbiter has promoted its identities to render entries. */
function settleFrame(env) {
  env.advance(250);
  env.postRender.raise();
}

test('detection lifecycle re-hosts unchanged painters behind the sole host listener', () => {
  // Opts into the telemetry banner: this test reads it as the repaint probe.
  const env = installEnvironment({ search: '?detectDebug=1' });
  const modes = [];
  try {
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, [detectableLayer()], (mode) => modes.push(mode));
    assert.equal(env.postRender.listeners.size, 1);
    assert.equal(env.document.getElementById('detection-overlay'), null);
    assert.ok(env.document.getElementById('world-overlay-canvas'));
    const surface = env.document.getElementById(
      'world-overlay-detection-surface',
    );
    const root = env.document.getElementById('world-overlay-root');
    const mainCanvas = env.document.getElementById('world-overlay-canvas');
    assert.ok(surface);
    // The surface must sit in the Cesium container (no stacking context
    // between it and the WebGL canvas) or its `screen` blend is discarded;
    // ordering under the card canvas is carried by z-index, not siblinghood.
    assert.equal(surface.parentElement, env.viewer.container);
    assert.deepEqual(root.children, [mainCanvas]);
    assert.equal(surface.style.mixBlendMode, 'screen');
    assert.equal(
      surface.style.filter,
      'contrast(1.05) saturate(1.05) drop-shadow(0 0 3px rgba(0, 244, 255, 0.4))',
    );
    assert.equal(surface.style.display, 'none');

    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    const first = getDetectionDiagnostics();
    assert.equal(first.profile, 'DENSE');
    assert.ok(Array.isArray(first.calloutRects));
    if (first.calloutRects.length) {
      const x = first.calloutRects[0].x;
      first.calloutRects[0].x = NaN;
      assert.equal(
        getDetectionDiagnostics().calloutRects[0].x,
        x,
        'QA owns a copy, never a live plate',
      );
    }
    assert.equal(first.observationCount, 2);
    assert.equal(first.didSolve, true);
    assert.ok(first.solveRevision > 0);
    assert.ok(first.collectiveLabelBudget > 0);
    assert.ok(
      first.bracketOpacityCounts.full + first.bracketOpacityCounts.partial > 0,
    );
    assert.ok(
      env.detectionCtx.calls.some(
        ([name, text]) =>
          name === 'fillText' && String(text).startsWith('DENSE  VIS:'),
      ),
    );
    assert.ok(
      env.ctx.calls.some(
        ([name, path]) => name === 'stroke' && path instanceof MockPath2D,
      ),
    );
    assert.ok(
      env.detectionCtx.calls.some(([name]) => name === 'fillRect'),
      'scanlines and banner still paint',
    );
    assert.equal(env.detectionCtx.globalCompositeOperation, 'source-over');
    assert.equal(env.detectionCtx.filter, 'none');
    assert.equal(surface.style.display, 'block');

    // The existing 125 ms arbiter cadence remains authoritative.
    env.advance(124);
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().solveRevision, first.solveRevision);
    // Callsigns paint on the SHARED normal-blend canvas, never on the
    // screen-blended sensor surface: `screen` can only lighten, so a callout's
    // dark backing plate is a no-op over sunlit ground and the text dissolves
    // into it. Brackets, banner and scanlines stay on the sensor surface.
    assert.ok(
      env.ctx.calls.some(
        ([name, text]) => name === 'fillText' && text === 'TEST0',
      ),
    );
    assert.ok(
      !env.detectionCtx.calls.some(
        ([name, text]) => name === 'fillText' && text === 'TEST0',
      ),
    );
    env.advance(1);
    env.postRender.raise();
    assert.ok(getDetectionDiagnostics().solveRevision > first.solveRevision);

    setDetectionTuning({ densityPct: 25, allocationStrategy: 'WEIGHTED' });
    env.postRender.raise();
    assert.equal(getMode(), 'SPARSE');
    assert.equal(getDetectionDiagnostics().profile, 'SPARSE');
    assert.equal(getDetectionDiagnostics().allocationStrategy, 'WEIGHTED');
    assert.ok(
      !env.detectionCtx.calls.some(([name]) => name === 'arc'),
      'decorative sparse focus ring is removed from normal paint',
    );

    setMode('BALANCED');
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().profile, 'BALANCED');
    setMode('DENSE');
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().profile, 'DENSE');

    const bannerCount = () =>
      env.detectionCtx.calls.filter(
        ([name, text]) =>
          name === 'fillText' &&
          /^(SPARSE|BALANCED|DENSE)  VIS:/.test(String(text)),
      ).length;
    const beforeSuspend = bannerCount();
    suspendDetection('intercity');
    assert.equal(surface.style.opacity, '0');
    env.postRender.raise();
    assert.equal(bannerCount(), beforeSuspend);
    assert.equal(env.postRender.listeners.size, 1);
    resumeDetection('intercity');
    env.postRender.raise();
    assert.equal(surface.style.opacity, '1');
    assert.ok(bannerCount() > beforeSuspend);

    // These are the exact engine calls made by military style presets after
    // their production UI gate chooses CRT/NVG/FLIR defaults.
    const expectedThemes = {
      retro:
        'contrast(1.08) saturate(1.04) drop-shadow(0 0 3px rgba(255, 176, 56, 0.45))',
      surveillance:
        'contrast(1.12) saturate(1.12) drop-shadow(0 0 3px rgba(120, 255, 120, 0.42))',
      thermal:
        'contrast(1.1) saturate(1.08) drop-shadow(0 0 3px rgba(255, 224, 170, 0.42))',
    };
    for (const style of ['retro', 'surveillance', 'thermal']) {
      setMode('OFF');
      setDetectionStyle(style);
      assert.equal(surface.style.mixBlendMode, 'screen');
      assert.equal(surface.style.filter, expectedThemes[style]);
      setDetectionTuning({ densityPct: 75 });
      setMode('DENSE');
      env.postRender.raise();
      assert.equal(getDetectionDiagnostics().profile, 'DENSE');
      assert.equal(env.postRender.listeners.size, 1);
    }

    setMode('OFF');
    setDetectionStyle('normal');
    assert.equal(surface.style.mixBlendMode, 'screen');
    assert.equal(
      surface.style.filter,
      'contrast(1.05) saturate(1.05) drop-shadow(0 0 3px rgba(0, 244, 255, 0.4))',
    );
    env.postRender.raise();
    assert.equal(getMode(), 'OFF');
    assert.equal(surface.style.display, 'none');
    assert.equal(env.postRender.listeners.size, 1);
    assert.ok(
      modes.includes('SPARSE') &&
        modes.includes('BALANCED') &&
        modes.includes('DENSE'),
    );

    destroyDetection();
    assert.equal(
      env.postRender.listeners.size,
      1,
      'detection never owns the listener',
    );
    setMode('DENSE');
    env.postRender.raise();
    assert.equal(env.document.getElementById('detection-overlay'), null);
    destroyWorldOverlay();
    assert.equal(env.postRender.listeners.size, 0);
    assert.equal(env.document.getElementById('world-overlay-canvas'), null);
    assert.equal(
      env.document.getElementById('world-overlay-detection-surface'),
      null,
    );
  } finally {
    env.cleanup();
  }
});

test('callouts stop painting the moment the last detectable object goes away', () => {
  // The callout lane replays the previous solve on frames the sensor lane
  // skips under load, which is what keeps plates from strobing against
  // persistent brackets. The cost of that design is that an empty field MUST
  // clear the replay buffer, or the final callsigns stay stranded on the
  // shared canvas after the last data layer is switched off.
  const env = installEnvironment();
  let objects = [
    {
      position: new Cesium.Cartesian3(0, 0, 6_356_752),
      sourceId: 'lonely-1',
      id: 'LASTONE',
      metric: 'FL120',
      type: 'AIR',
    },
    {
      position: new Cesium.Cartesian3(0.3, 0, 6_356_752),
      sourceId: 'leaving-1',
      id: 'LEAVING',
      metric: 'FL200',
      type: 'AIR',
    },
  ];
  try {
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => objects }],
      () => {},
    );
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    // The first frame solves; the arbiter hands the identity back as a render
    // entry on the frame after that.
    env.advance(250);
    env.postRender.raise();
    assert.ok(
      env.ctx.calls.some(
        ([name, text]) => name === 'fillText' && text === 'LASTONE',
      ),
      'the callout paints on the shared canvas while the contact exists',
    );

    // One contact goes first. Its row fades out of the selection, and the
    // diagnostics count that rendered row until its fade ends.
    objects = objects.slice(0, 1);
    for (const expected of [1, 1, 0]) {
      env.advance(250);
      env.postRender.raise();
      assert.equal(getDetectionDiagnostics().selectedCount, 1);
      assert.equal(getDetectionDiagnostics().fadingCount, expected);
    }

    objects = [];
    env.ctx.calls.length = 0;
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();
    assert.ok(
      !env.ctx.calls.some(
        ([name, text]) => name === 'fillText' && text === 'LASTONE',
      ),
      'an empty field must drop the replay buffer, not strand the last callsign',
    );
  } finally {
    env.cleanup();
  }
});

test('no callouts while the opening plays; they paint on the frame after it ends', () => {
  const env = installEnvironment();
  const objects = [
    {
      position: new Cesium.Cartesian3(0, 0, 6_356_752),
      sourceId: 'opening-1',
      id: 'OPENING1',
      metric: 'FL120',
      type: 'AIR',
    },
  ];
  const painted = () =>
    env.ctx.calls.some(
      ([name, text]) => name === 'fillText' && text === 'OPENING1',
    );
  const release = holdOpening();
  try {
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => objects }],
      () => {},
    );
    setMode('DENSE');
    for (let i = 0; i < 4; i += 1) {
      env.advance(250);
      env.postRender.raise();
    }
    assert.equal(painted(), false, 'nothing is painted during the opening');

    release();
    // The first frame after the opening solves, and a newly chosen callout
    // fades in from zero, so it paints on the frame after that (as any new
    // callout does).
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();
    assert.equal(painted(), true, 'the callout shows once the opening ends');

    // An opening that starts after callouts were painted hides them too.
    const again = holdOpening();
    env.ctx.calls.length = 0;
    for (let i = 0; i < 3; i += 1) {
      env.advance(250);
      env.postRender.raise();
    }
    assert.equal(painted(), false, 'nothing is painted during a later opening');
    again();
    for (let i = 0; i < 2; i += 1) {
      env.advance(250);
      env.postRender.raise();
    }
    assert.equal(painted(), true, 'and the callout comes back after it');
  } finally {
    release();
    env.cleanup();
  }
});

test('the view scale reads the camera height the overlay host gives each paint', () => {
  const env = installEnvironment();
  try {
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => [] }],
      () => {},
    );
    setMode('DENSE');
    const scaleAt = (height) => {
      env.viewer.camera.positionCartographic.height = height;
      env.advance(250);
      env.postRender.raise();
      return getDetectionDiagnostics().viewScale;
    };
    assert.equal(scaleAt(1000), 'street');
    assert.equal(scaleAt(10000), 'metro');
  } finally {
    env.cleanup();
  }
});

test('every style paints its OWN plate token through the production callout path', () => {
  // The token table and the direct painter are both pinned elsewhere, but a
  // pin on either one still passes if the runtime stops consulting the active
  // theme and freezes on a single plate. This drives the real stash → replay
  // path once per style and reads the fill style the shared canvas received.
  const env = installEnvironment();
  try {
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, [mixedTierLayer()], () => {});
    setMode('DENSE');
    settleFrame(env);
    settleFrame(env);

    for (const style of ['surveillance', 'retro', 'thermal', 'normal']) {
      setDetectionStyle(style);
      settleFrame(env);
      env.ctx.calls.length = 0;
      settleFrame(env);

      const theme = DETECTION_THEME_MAP[style] || DETECTION_THEME_MAP._default;
      const fills = sharedFillStyles(env);
      assert.ok(
        fills.includes(theme.calloutPlate),
        `${style} must paint its own callout plate (${theme.calloutPlate})`,
      );
      for (const [otherName, other] of Object.entries(DETECTION_THEME_MAP)) {
        if (other.calloutPlate === theme.calloutPlate) continue;
        assert.ok(
          !fills.includes(other.calloutPlate),
          `${style} must not paint the ${otherName} plate`,
        );
      }
    }
  } finally {
    env.cleanup();
  }
});

/** A vessel detection contact that names its ambient card, like the AIS layer does. */
function shipWithCard(mmsi, position) {
  return {
    position,
    sourceId: mmsi,
    id: `SHIP-${mmsi}`,
    metric: '6 kn',
    type: 'SEA',
    cardSourceId: 'ais-live-vessels',
    cardEntryId: `vessel:${mmsi}`,
  };
}

/** The production ambient vessel card (not protected: it goes through the arbiter). */
function ambientVesselCard(mmsi, position) {
  return applyVesselOverlayPolicy({
    id: `vessel:${mmsi}`,
    position,
    title: `CARD-${mmsi}`,
    details: ['CARGO · 6KT · 80°'],
    gapPx: 10,
  });
}

test('a callout stays readable when its own card is faded out at the keyhole rim', () => {
  // Default keyhole tuning: 7% feather, 1% outside opacity.
  assert.deepEqual(getKeyholeFadeTuning(), {
    fadeRatio: 0.07,
    outsideOpacity: 0.01,
  });
  const width = 1600;
  const height = 900;
  const keyhole = getKeyholeGeometry(width, height);
  const env = installEnvironment({ width, height, dpr: 1 });
  // Right at the keyhole's left feather rim: the bracket stays paintable
  // (>= 1/32), the card sits above or below the anchor (outside, <= 5% alpha),
  // and the callout sits to its right (inside the keyhole).
  const position = new Cesium.Cartesian3(
    296 / (width / 2) - 1,
    1 - 460 / (height / 2),
    6_356_752,
  );
  const ship = shipWithCard('200', position);
  try {
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'ais-live-vessels', getDetectableObjects: () => [ship] }],
      () => {},
    );
    setMode('DENSE');
    for (let i = 0; i < 4; i++) settleFrame(env);
    const [alone] = getDetectionDiagnostics().calloutRects;
    assert.ok(
      alone && alone.alpha >= 0.5,
      'without a card the callout is clearly visible',
    );

    setOverlayEntries('ais-live-vessels', [ambientVesselCard('200', position)]);
    for (let i = 0; i < 4; i++) settleFrame(env);
    const rect = getOverlayPaintRect('ais-live-vessels', 'vessel:200');
    assert.ok(rect, 'the host paints the card (at the outside opacity)');
    const cardAlpha = keyholeLabelAlphaFromGeometry(
      rect.x + rect.w / 2,
      rect.y + rect.h / 2,
      keyhole,
    );
    assert.ok(
      cardAlpha <= 0.05,
      `the card is invisible at the rim (keyhole alpha ${cardAlpha})`,
    );

    const callouts = getDetectionDiagnostics().calloutRects;
    assert.equal(
      callouts.length,
      1,
      'the callout keeps painting while its card is faded out',
    );
    assert.ok(callouts[0].alpha >= 0.4, 'and stays readable');
  } finally {
    destroyDetection();
    destroyWorldOverlay();
    env.cleanup();
  }
});

test('a callout stays hidden while its card fades out after leaving the published cohort', () => {
  const env = installEnvironment({ width: 1600, height: 900, dpr: 1 });
  const at = (x, y) => new Cesium.Cartesian3(x, y, 6_356_752);
  const ship = shipWithCard('200', at(0.1, 0.1));
  const painted = (text) =>
    env.ctx.calls.some(
      ([name, value]) => name === 'fillText' && value === text,
    );
  const frame = (ms) => {
    env.ctx.calls.length = 0;
    env.advance(ms);
    env.postRender.raise();
  };
  try {
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'ais-live-vessels', getDetectableObjects: () => [ship] }],
      () => {},
    );
    setMode('DENSE');
    setOverlayEntries('ais-live-vessels', [
      ambientVesselCard('200', ship.position),
    ]);
    for (let i = 0; i < 6; i++) frame(250);
    frame(16);
    assert.ok(
      painted('CARD-200') && !painted('SHIP-200'),
      'steady state: card only',
    );

    // The vessel layer republishes its screen-grid cohort after a camera move:
    // this vessel's card is replaced by another one, the vessel stays detectable.
    setOverlayEntries('ais-live-vessels', [
      ambientVesselCard('300', at(-0.5, -0.4)),
    ]);
    frame(16);
    assert.ok(
      getOverlayPaintRect('ais-live-vessels', 'vessel:200'),
      'the dropped card is still fading out',
    );
    assert.ok(painted('CARD-200'), 'and its text still paints');
    assert.ok(!painted('SHIP-200'), 'no full callout under the fading card');

    for (let i = 0; i < 4; i++) frame(250);
    assert.ok(!painted('CARD-200'), 'the card has faded out');
    assert.ok(painted('SHIP-200'), 'and the callout is back');
  } finally {
    destroyDetection();
    destroyWorldOverlay();
    env.cleanup();
  }
});

test('a vessel whose ambient card loses the collision keeps its callout', () => {
  const env = installEnvironment({ width: 900, height: 600, dpr: 1 });
  // Four vessels spaced enough for distinct boxes (~68 px apart) while their
  // wider ambient cards (~140 px) still collide (a card goes only above or
  // below its anchor), so the arbiter paints only some of them.
  const ships = [0, 1, 2, 3].map((i) =>
    shipWithCard(
      String(100 + i),
      new Cesium.Cartesian3(-0.3 + i * 0.16, 0.05 * (i % 2), 6_356_752),
    ),
  );
  const painted = (text) =>
    env.ctx.calls.some(
      ([name, value]) => name === 'fillText' && value === text,
    );
  try {
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'ais-live-vessels', getDetectableObjects: () => ships }],
      () => {},
    );
    setOverlayEntries(
      'ais-live-vessels',
      ships.map((ship) => ambientVesselCard(ship.sourceId, ship.position)),
    );
    setMode('DENSE');
    for (let i = 0; i < 4; i++) settleFrame(env);
    env.ctx.calls.length = 0;
    settleFrame(env);

    const winners = ships.filter((ship) =>
      getOverlayPaintRect('ais-live-vessels', ship.cardEntryId),
    );
    assert.ok(
      winners.length >= 1 && winners.length < ships.length,
      `the colliding cards leave some unpainted (${winners.length} of ${ships.length} painted)`,
    );
    for (const ship of ships) {
      const carded = winners.includes(ship);
      assert.equal(
        painted(ship.id),
        !carded,
        carded
          ? `${ship.id} draws no callout under its card`
          : `${ship.id} keeps its callout`,
      );
    }
    assert.equal(
      getDetectionDiagnostics().calloutRects.length,
      ships.length - winners.length,
      'only the callouts that painted are reported',
    );
  } finally {
    destroyDetection();
    destroyWorldOverlay();
    env.cleanup();
  }
});

test('a callout fades out while its card fades in instead of vanishing at once', () => {
  const env = installEnvironment({ width: 1600, height: 900, dpr: 1 });
  const ship = shipWithCard('200', new Cesium.Cartesian3(0.1, 0.1, 6_356_752));
  try {
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'ais-live-vessels', getDetectableObjects: () => [ship] }],
      () => {},
    );
    setMode('DENSE');
    for (let i = 0; i < 4; i++) settleFrame(env);
    const [alone] = getDetectionDiagnostics().calloutRects;
    assert.ok(alone.alpha >= 0.9, 'the callout starts fully visible');

    setOverlayEntries('ais-live-vessels', [
      ambientVesselCard('200', ship.position),
    ]);
    const alphas = [];
    for (let i = 0; i < 30; i++) {
      env.advance(16);
      env.postRender.raise();
      alphas.push(getDetectionDiagnostics().calloutRects[0]?.alpha ?? 0);
    }
    assert.ok(
      alphas.some((alpha) => alpha > 0.1 && alpha < alone.alpha - 0.1),
      `the callout passes through partial opacity: ${alphas.map((a) => a.toFixed(2)).join(' ')}`,
    );
    assert.equal(alphas.at(-1), 0, 'and is gone once the card is fully in');
  } finally {
    destroyDetection();
    destroyWorldOverlay();
    env.cleanup();
  }
});

test('space-tier callouts take the heavier plate while air contacts keep the light one', () => {
  // Satellites sit over the high-albedo lit Earth disc far more often than
  // aircraft do, so the space tier carries the heavier backing. Losing the
  // tier split is invisible to the token table — only a frame carrying BOTH
  // tiers at once can show it.
  const env = installEnvironment();
  try {
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, [mixedTierLayer()], () => {});
    setDetectionStyle('surveillance');
    setMode('DENSE');
    settleFrame(env);
    env.ctx.calls.length = 0;
    settleFrame(env);

    const theme = DETECTION_THEME_MAP.surveillance;
    assert.notEqual(
      theme.calloutPlate,
      theme.calloutPlateSpace,
      'the fixture is only meaningful while the two tiers differ',
    );
    const painted = (text) =>
      env.ctx.calls.some(
        ([name, value]) => name === 'fillText' && value === text,
      );
    assert.ok(
      painted('AIRONE') && painted('SATONE'),
      'both tiers reached the frame under test',
    );

    const fills = sharedFillStyles(env);
    assert.ok(
      fills.includes(theme.calloutPlate),
      'the air contact keeps the light plate',
    );
    assert.ok(
      fills.includes(theme.calloutPlateSpace),
      'the space contact takes the heavier plate',
    );
  } finally {
    env.cleanup();
  }
});

test('surveillance military tier reaches the shared render target as shipped red', () => {
  const env = installEnvironment();
  try {
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, [militaryLayer()], () => {});
    setDetectionStyle('surveillance');
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();

    assert.ok(
      env.ctx.calls.some(
        ([name, value]) => name === 'strokeStyle' && value === '#ff5a47',
      ),
      'the production projection/tier/batched-bracket paint path emits surveillance military red',
    );
    assert.ok(
      env.ctx.calls.some(
        ([name, path]) => name === 'stroke' && path instanceof MockPath2D,
      ),
    );
  } finally {
    env.cleanup();
  }
});

test('Global Context echo brackets reach the canvas in the detection style colour', () => {
  const env = installEnvironment();
  // Fronts every millisecond with a long fade, so the contact is lit on
  // whatever frame paints; a distinctive width picks the echo stroke out.
  const echo = {
    layerIds: ['military'],
    fadeMs: 60_000,
    color: 'rgb(1, 2, 3)',
    spreadPx: 8,
    lineWidth: 3.25,
  };
  const echoStrokes = () =>
    env.detectionCtx.calls
      .filter(
        ([name, , , width]) => name === 'stroke' && width === echo.lineWidth,
      )
      .map(([, , style]) => style);
  try {
    setAwarenessEchoField({
      center: Cesium.Cartesian3.fromDegrees(0, 89, 0),
      radiusM: 250_000,
      pulse: { count: 1000, periodMs: 1000, startFraction: 0 },
      echo,
    });
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, [militaryLayer()], () => {});
    setMode('DENSE');
    setDetectionStyle('normal');
    settleFrame(env);
    assert.ok(echoStrokes().length > 0, 'the echo bracket is painted');
    assert.ok(echoStrokes().every((style) => style === echo.color));

    // CRT, NVG and FLIR keep their own palettes.
    for (const style of ['retro', 'surveillance', 'thermal']) {
      env.detectionCtx.calls.length = 0;
      setDetectionStyle(style);
      settleFrame(env);
      const strokes = echoStrokes();
      assert.ok(strokes.length > 0, style);
      assert.ok(
        strokes.every((stroke) => stroke === DETECTION_THEME_MAP[style].line),
        `${style} echoes take the style line colour, got ${strokes}`,
      );
    }
  } finally {
    clearAwarenessEchoField();
    env.cleanup();
  }
});

test('a Global Context echo bracket is drawn outside its contact bracket and dimmer than it', () => {
  const env = installEnvironment();
  const echo = {
    layerIds: ['military'],
    fadeMs: 60_000,
    color: 'rgb(1, 2, 3)',
    spreadPx: 8,
    lineWidth: 3.25,
  };
  // Fronts every millisecond keep the echo at full strength; a level of 0.5
  // halves it, so it sits 4 px out and draws at half the bracket's alpha.
  try {
    setAwarenessEchoField({
      center: Cesium.Cartesian3.fromDegrees(0, 89, 0),
      radiusM: 250_000,
      pulse: { count: 1000, periodMs: 1000, startFraction: 0 },
      echo,
      level: () => 0.5,
    });
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, [militaryLayer()], () => {});
    setMode('DENSE');
    setDetectionStyle('normal');
    settleFrame(env);
    env.detectionCtx.calls.length = 0;
    env.ctx.calls.length = 0;
    settleFrame(env);
    const echoStrokes = env.detectionCtx.calls.filter(
      ([name]) => name === 'stroke',
    );
    const echoStroke = echoStrokes.find(
      ([, , style, width]) => style === echo.color && width === echo.lineWidth,
    );
    assert.ok(echoStroke, 'the echo bracket is painted');
    const bracketStroke = env.ctx.calls.find(
      ([name, path, style, width]) =>
        name === 'stroke' &&
        path instanceof MockPath2D &&
        path.points.length &&
        (width === 1.05 || width === 1.3) &&
        style !== '#05080C',
    );
    assert.ok(
      bracketStroke,
      'the contact bracket is painted on the shared canvas',
    );
    const extent = (path) => {
      const xs = path.points.map(([x]) => x);
      const ys = path.points.map(([, y]) => y);
      return {
        halfW: (Math.max(...xs) - Math.min(...xs)) / 2,
        halfH: (Math.max(...ys) - Math.min(...ys)) / 2,
      };
    };
    const echoBox = extent(echoStroke[1]);
    const bracketBox = extent(bracketStroke[1]);
    assert.ok(
      Math.abs(echoBox.halfW - bracketBox.halfW - echo.spreadPx / 2) <= 0.51,
      `echo ${echoBox.halfW} vs bracket ${bracketBox.halfW}`,
    );
    assert.ok(
      Math.abs(echoBox.halfH - bracketBox.halfH - echo.spreadPx / 2) <= 0.51,
    );
    const echoAlpha = echoStroke[4];
    const bracketAlpha = bracketStroke[4];
    assert.ok(
      echoAlpha > 0 && echoAlpha < bracketAlpha,
      `${echoAlpha} vs ${bracketAlpha}`,
    );
    assert.ok(
      Math.abs(echoAlpha - bracketAlpha / 2) < 1e-6,
      `${echoAlpha} vs ${bracketAlpha}`,
    );
  } finally {
    clearAwarenessEchoField();
    env.cleanup();
  }
});

test('under the sonar sweep an echo is never brighter than its own bracket', () => {
  const env = installEnvironment();
  // Sonar on with its HUD open turns the contact sonar on; its sweep dims
  // brackets it is not passing over.
  env.document.documentElement = {
    // The lowest sweep floor, so dimmed brackets drop a whole alpha band.
    dataset: { cyberSonar: 'on', cyberSonarOpacity: '35' },
    style: { setProperty() {}, removeProperty() {} },
  };
  const hud = env.document.createElement('div');
  hud.id = 'intel-hud';
  hud.classList = { contains: (name) => name === 'active' };
  env.document.body.appendChild(hud);
  const echo = {
    layerIds: ['military'],
    fadeMs: 60_000,
    color: 'rgb(1, 2, 3)',
    spreadPx: 8,
    lineWidth: 3.25,
  };
  const pin = {
    position: new Cesium.Cartesian3(0.5, 0.3, 6_356_752),
    sourceId: 'sonar-pin',
    id: 'SONAR',
    metric: 'FL300',
    type: 'AIR',
    tier: 'military',
  };
  const contact = {
    id: 'military',
    getDetectableObjects: () => [pin],
  };
  try {
    setAwarenessEchoField({
      center: Cesium.Cartesian3.fromDegrees(0, 89, 0),
      radiusM: 250_000,
      pulse: { count: 1000, periodMs: 1000, startFraction: 0 },
      echo,
      level: () => 1,
    });
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, [contact], () => {});
    setMode('DENSE');
    setDetectionStyle('normal');
    settleFrame(env);
    let dimmed = 0;
    const bands = new Set();
    let compared = 0;
    for (let frame = 0; frame < 40; frame++) {
      env.detectionCtx.calls.length = 0;
      env.ctx.calls.length = 0;
      settleFrame(env);
      const echoStroke = env.detectionCtx.calls.find(
        ([name, , style, width]) =>
          name === 'stroke' && style === echo.color && width === echo.lineWidth,
      );
      const bracketStroke = env.ctx.calls.find(
        ([name, path, style, width]) =>
          name === 'stroke' &&
          path instanceof MockPath2D &&
          path.points.length &&
          (width === 1.05 || width === 1.3) &&
          style !== '#05080C',
      );
      if (!bracketStroke) continue;
      const bracketAlpha = bracketStroke[4];
      bands.add(pin._cohortBand);
      if (bracketAlpha < 0.99) dimmed++;
      if (!echoStroke) continue;
      compared++;
      assert.ok(
        echoStroke[4] <= bracketAlpha + 1e-9,
        `echo ${echoStroke[4]} over bracket ${bracketAlpha} on frame ${frame}`,
      );
    }
    assert.ok(dimmed > 0, 'the sweep dimmed the bracket on some frame');
    assert.deepEqual(
      [...bands],
      [8],
      'the sweep dims paint, not cohort admission',
    );
    assert.ok(compared > 0, 'an echo was painted');
  } finally {
    clearAwarenessEchoField();
    env.cleanup();
  }
});

test('resting Global Context pulses skip echo work for the whole frame, not per contact', () => {
  const env = installEnvironment();
  // Six echo-eligible flights on screen; the identity camera maps x/y
  // straight to device coordinates.
  const flights = Array.from({ length: 6 }, (_, index) => ({
    position: new Cesium.Cartesian3(-0.5 + index * 0.2, 0, 6_356_752),
    sourceId: `flight-${index}`,
    id: `ECHO${index}`,
    metric: `FL${300 + index}`,
    type: 'AIR',
  }));
  const layer = { id: 'flights', getDetectableObjects: () => flights };
  let levelCalls = 0;
  try {
    setAwarenessEchoField({
      center: Cesium.Cartesian3.fromDegrees(0, 89, 0),
      radiusM: 250_000,
      pulse: { count: 1000, periodMs: 1000, startFraction: 0 },
      echo: {
        layerIds: ['flights'],
        fadeMs: 60_000,
        color: 'rgb(1, 2, 3)',
        spreadPx: 8,
        lineWidth: 3.25,
      },
      level: () => {
        levelCalls++;
        return 0;
      },
    });
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, [layer], () => {});
    setMode('DENSE');
    settleFrame(env);
    levelCalls = 0;
    settleFrame(env);
    const painted = getDetectionDiagnostics().visibleCount;
    assert.equal(painted, flights.length, 'every flight is on screen');
    // One check per painted frame, however many contacts are on screen.
    assert.ok(levelCalls >= 1, 'the frame asks whether echoes are live');
    assert.ok(
      levelCalls < painted,
      `${levelCalls} level checks for ${painted} contacts`,
    );
    assert.ok(
      !env.detectionCtx.calls.some(
        ([name, , style]) => name === 'stroke' && style === 'rgb(1, 2, 3)',
      ),
      'no echoes while the pulses rest',
    );
  } finally {
    clearAwarenessEchoField();
    env.cleanup();
  }
});

test('pathological detection paint holds alternate frames without freezing shared lanes', () => {
  // Opts into the telemetry banner: the held-frame assertions count banner paints.
  const env = installEnvironment({ search: '?detectDebug=1' });
  try {
    initWorldOverlay(env.viewer);
    const layer = {
      id: 'fixtures',
      getDetectableObjects: () => [
        {
          type: 'SITE',
          position: new Cesium.Cartesian3(0, 0, 6_356_752),
          id: 'FIXED',
        },
      ],
    };
    initDetection(env.viewer, [layer], () => {});
    setOverlayEntries('valve-card', [
      {
        id: 'ambient-card',
        position: new Cesium.Cartesian3(0, 0, 0),
        variant: 'label',
        title: 'AMBIENT-CONTINUES',
        selected: true,
        protected: true,
        horizonCull: false,
        edgeFade: 'none',
      },
    ]);
    setMode('DENSE');
    env.advance(250);
    env.setPerformanceStep(30);

    env.postRender.raise();
    env.postRender.raise();
    const detectionClears = env.detectionCtx.calls.filter(
      ([name]) => name === 'clearRect',
    ).length;
    const detectionBanners = env.detectionCtx.calls.filter(
      ([name, text]) =>
        name === 'fillText' && String(text).startsWith('DENSE  VIS:'),
    ).length;
    const sharedClears = env.ctx.calls.filter(
      ([name]) => name === 'clearRect',
    ).length;
    const sharedCards = env.ctx.calls.filter(
      ([name, text]) => name === 'fillText' && text === 'AMBIENT-CONTINUES',
    ).length;

    const reasons = [];
    const port = framePortFor(env.viewer.scene);
    installRenderGovernor({
      ...port,
      requestRender(reason) {
        reasons.push(reason);
        port.requestRender(reason);
      },
    });
    env.postRender.raise();
    assert.ok(
      reasons.includes('detection-paint-skipped'),
      'the skipped frame asks for the next one',
    );
    assert.equal(
      env.detectionCtx.calls.filter(([name]) => name === 'clearRect').length,
      detectionClears,
      'the host preserves detection pixels on the held odd frame',
    );
    assert.equal(
      env.detectionCtx.calls.filter(
        ([name, text]) =>
          name === 'fillText' && String(text).startsWith('DENSE  VIS:'),
      ).length,
      detectionBanners,
    );
    assert.equal(
      env.ctx.calls.filter(([name]) => name === 'clearRect').length,
      sharedClears + 1,
      'the shared surface still clears',
    );
    assert.equal(
      env.ctx.calls.filter(
        ([name, text]) => name === 'fillText' && text === 'AMBIENT-CONTINUES',
      ).length,
      sharedCards + 1,
      'the shared lane still repaints',
    );
    assert.equal(getDetectionDiagnostics().throttleSkipCount, 1);

    env.postRender.raise();
    assert.equal(
      env.detectionCtx.calls.filter(([name]) => name === 'clearRect').length,
      detectionClears + 1,
      'the next even frame repaints detection',
    );
    assert.equal(getDetectionDiagnostics().throttleSkipCount, 1);
  } finally {
    _resetRenderGovernorForTest();
    env.cleanup();
  }
});

// ── Developer telemetry gate (2026-08-20 QA hunt) ───────────────────────────
// The orange mode banner ("DENSE  VIS:15  SRC:1036  DENS:100%  ELASTIC  0.4ms")
// painted for every user: CRT/NVG/FLIR auto-enable detection, so engine
// telemetry was the first thing a visitor saw, overlapping the cockpit callsign
// block. It is kept as a debug affordance, but must default OFF.
test('detectionDebugRequested parses the query-string gate and nothing else', () => {
  assert.equal(detectionDebugRequested('?detectDebug=1'), true);
  assert.equal(detectionDebugRequested('?foo=bar&detectDebug=1'), true);
  assert.equal(detectionDebugRequested(''), false);
  assert.equal(detectionDebugRequested('?detectDebug=0'), false);
  assert.equal(detectionDebugRequested('?detectDebug'), false);
  assert.equal(
    detectionDebugRequested('?detectdebug=1'),
    false,
    'the flag is case-sensitive',
  );
  assert.equal(detectionDebugRequested(undefined), false);
  assert.equal(detectionDebugRequested(null), false);
});

test('the mode banner is absent by default and present behind the flag', () => {
  const bannerPaints = (env) =>
    env.detectionCtx.calls.filter(
      ([name, text]) =>
        name === 'fillText' &&
        /^(SPARSE|BALANCED|DENSE)  VIS:/.test(String(text)),
    ).length;

  const painted = (search) => {
    const env = installEnvironment({ search });
    try {
      initWorldOverlay(env.viewer);
      initDetection(env.viewer, [detectableLayer()], () => {});
      setMode('DENSE');
      env.advance(250);
      env.postRender.raise();
      // The overlay is alive either way — brackets still stroke on the shared canvas.
      assert.ok(
        env.ctx.calls.some(
          ([name, path]) => name === 'stroke' && path instanceof MockPath2D,
        ),
        'detection still paints its contacts regardless of the debug gate',
      );
      return bannerPaints(env);
    } finally {
      destroyDetection();
      destroyWorldOverlay();
      env.cleanup();
    }
  };

  assert.equal(
    painted(''),
    0,
    'users must never see the engine telemetry banner',
  );
  assert.ok(
    painted('?detectDebug=1') > 0,
    'the flag brings the telemetry back',
  );
});

test('detection telemetry stays reachable programmatically with the banner hidden', () => {
  // Hiding the banner must not remove the numbers — getDetectionDiagnostics()
  // is the supported way to read them, and is what the QA harnesses use.
  const env = installEnvironment();
  try {
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, [detectableLayer()], () => {});
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    const diagnostics = getDetectionDiagnostics();
    assert.equal(diagnostics.profile, 'DENSE');
    assert.equal(typeof diagnostics.observationCount, 'number');
    assert.equal(typeof diagnostics.visibleCount, 'number');
    assert.equal(typeof diagnostics.densityPct, 'number');
  } finally {
    destroyDetection();
    destroyWorldOverlay();
    env.cleanup();
  }
});

test('civilian and military AIR brackets cover front, left, and right at Sparse density', () => {
  for (const layerId of ['flights', 'military']) {
    const env = installEnvironment({ width: 900, height: 600, dpr: 1 });
    try {
      const objects = [-0.82, 0, 0.82].map((x, index) => ({
        position: new Cesium.Cartesian3(x, 0, 6_356_752),
        sourceId: `${layerId}-${index}`,
        id: `${layerId.toUpperCase()}-${index}`,
        metric: 'FL120',
        type: 'AIR',
      }));
      initWorldOverlay(env.viewer);
      initDetection(
        env.viewer,
        [{ id: layerId, getDetectableObjects: () => objects }],
        () => {},
      );
      setDetectionTuning({ densityPct: 25 });
      setMode('SPARSE');
      settleFrame(env);
      const diagnostics = getDetectionDiagnostics();
      assert.deepEqual(
        diagnostics.aircraftBracketSectors,
        { left: 1, front: 1, right: 1 },
        `${layerId} side brackets must not be starved by the central keyhole`,
      );
      assert.equal(diagnostics.visibleCount, 3);
      assert.equal(diagnostics.densityPct, 25);
      assert.equal(diagnostics.profile, 'SPARSE');
      assert.ok(
        diagnostics.selectedCount <= diagnostics.collectiveLabelBudget,
        'Sparse keeps its documented budget instead of silently becoming Dense',
      );
    } finally {
      destroyDetection();
      destroyWorldOverlay();
      env.cleanup();
    }
  }
});

test('vessels, like aircraft, are asked for every contact they draw', () => {
  const env = installEnvironment({ width: 900, height: 600, dpr: 1 });
  env.viewer.camera.positionCartographic.height = 3_000_000;
  const asked = new Map();
  const layer = (id) => ({
    id,
    getDetectableObjects(options) {
      asked.set(id, options.maxCount);
      return [];
    },
  });
  try {
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      ['flights', 'military', 'ais-live-vessels', 'traffic'].map(layer),
      () => {},
    );
    setMode('DENSE');
    settleFrame(env);
    assert.equal(asked.get('flights'), Number.POSITIVE_INFINITY);
    assert.equal(asked.get('military'), Number.POSITIVE_INFINITY);
    assert.equal(
      asked.get('ais-live-vessels'),
      Number.POSITIVE_INFINITY,
      'a sample of a worldwide vessel list leaves most ships in view unbracketed',
    );
    assert.ok(
      Number.isFinite(asked.get('traffic')),
      'other layers keep the cap',
    );
  } finally {
    destroyDetection();
    destroyWorldOverlay();
    env.cleanup();
  }
});

/**
 * Two air contacts at the same screen radius, one with the planet behind it and
 * one with sky. The mock camera sits at (0, 0, 10 000 km) and projects through
 * an identity view-projection, so a position's x/y ARE its NDC and z is free:
 * the pole-surface contact looks straight down the axis into the planet, while
 * its mirror sits 10 000 km FURTHER out, so the view ray through it escapes.
 * Equal screen radius keeps the keyhole's radial fade identical for both, which
 * makes the two painted plate alphas directly comparable.
 */
function backdropLayer() {
  return {
    id: 'flights',
    getDetectableObjects() {
      return [
        {
          position: new Cesium.Cartesian3(-0.4, 0.2, 6_356_752),
          sourceId: 'ground-1',
          id: 'GROUNDED',
          metric: 'FL100',
          type: 'AIR',
        },
        {
          position: new Cesium.Cartesian3(0.4, -0.2, 20_000_000),
          sourceId: 'sky-1',
          id: 'SKYBACK',
          metric: 'FL400',
          type: 'AIR',
        },
      ];
    },
  };
}

test('the backdrop feather reaches the canvas as a lighter plate against sky', () => {
  // The discriminator and the painter are pinned in their own modules, but both
  // pins still pass if detection stops carrying the factor between them. This
  // drives the real collect → solve → stash → replay path and reads the alpha
  // the shared canvas actually received for each plate.
  const env = installEnvironment();
  try {
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, [backdropLayer()], () => {});
    setDetectionStyle('normal');
    setMode('DENSE');
    settleFrame(env);
    env.ctx.calls.length = 0;
    settleFrame(env);

    const painted = (text) =>
      env.ctx.calls.some(
        ([name, value]) => name === 'fillText' && value === text,
      );
    assert.ok(
      painted('GROUNDED') && painted('SKYBACK'),
      'both backdrops reached the frame under test',
    );

    const plate = DETECTION_THEME_MAP._default.calloutPlate;
    const plateAlphas = env.ctx.calls
      .filter(([name, , fillStyle]) => name === 'fill' && fillStyle === plate)
      .map(([, , , globalAlpha]) => globalAlpha);
    assert.equal(plateAlphas.length, 2, 'exactly one plate per contact');

    const heaviest = Math.max(...plateAlphas);
    const lightest = Math.min(...plateAlphas);
    assert.ok(heaviest > 0, 'the grounded contact still gets a plate');
    assert.ok(
      lightest > 0,
      'the sky contact keeps a whisper rather than vanishing',
    );
    // Reverting the feature makes both plates equal, which fails here first.
    assert.ok(
      lightest < heaviest * 0.5,
      `sky plate ${lightest} must be markedly lighter than ground plate ${heaviest}`,
    );
  } finally {
    env.cleanup();
  }
});

test('a transit vehicle is a contact: box, route, mode and operator on the shared canvas', () => {
  // The owner's finding was that buses were "green dots moving around
  // clumsily" — the layer rendered them and the detection overlay ignored
  // them, because transit published no detectable objects at all. This drives
  // the real host with the shape the layer now returns.
  const env = installEnvironment();
  const objects = [
    {
      position: new Cesium.Cartesian3(0, 0, 6_356_752),
      sourceId: 'mbta:y1276',
      tier: 'transit_bus',
      id: '111',
      type: 'VEH',
      klass: 'MBTA',
      metric: 'BUS 34 KM/H',
    },
    {
      position: new Cesium.Cartesian3(0, 900, 6_356_752),
      sourceId: 'mbta:R-548BBB14',
      id: 'RED',
      type: 'VEH',
      klass: 'MBTA',
      metric: 'METRO STOPPED',
      skipLabel: true,
    },
  ];
  try {
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'transit', getDetectableObjects: () => objects }],
      () => {},
    );
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    env.advance(250);
    env.postRender.raise();
    const painted = env.ctx.calls
      .filter(([name]) => name === 'fillText')
      .map(([, text]) => text);
    assert.ok(
      painted.includes('111'),
      `the route is the bright line; painted ${JSON.stringify(painted)}`,
    );
    // The host paints a single-line track label — bright id, one dim micro
    // field — so the mode and what the vehicle is doing share that field.
    assert.ok(
      painted.some((text) => String(text).includes('BUS')),
      `the mode rides along on the micro line; painted ${JSON.stringify(painted)}`,
    );
    assert.ok(
      painted.some((text) => String(text).includes('34 KM/H')),
      'and so does what the vehicle is doing',
    );
    assert.ok(
      env.ctx.calls.some(
        ([name, , color, width]) =>
          name === 'stroke' && color === '#5EF08A' && width === 1.05,
      ),
    );
    assert.ok(
      env.ctx.calls.some(
        ([name, , color, width]) =>
          name === 'stroke' && color === '#05080C' && width === 2.15,
      ),
    );
    assert.ok(
      env.ctx.calls.some(
        ([name, , color, width]) =>
          name === 'stroke' && color === '#5EF08A' && width === 4,
      ),
    );
    assert.ok(
      !env.detectionCtx.calls.some(
        ([name, , color]) => name === 'stroke' && color === '#5EF08A',
      ),
    );
    // The selected vehicle carries its own fuller card, so detection must not
    // label it a second time.
    assert.equal(
      painted.includes('RED'),
      false,
      'skipLabel keeps the selected vehicle from being labelled twice',
    );
  } finally {
    env.cleanup();
  }
});

test('transit contacts take the vehicle tier, not the civil-air one', () => {
  assert.equal(resolveTier({ type: 'VEH' }), 'vehicle');
  assert.equal(resolveTier({ type: 'AIR' }), 'civil');
  assert.equal(resolveTier({ type: 'SEA' }), 'sea');
});

/**
 * Give the host environment a scene that keeps frame depth: the camera 10,000
 * km up the +Z axis looking down it, and one depth range in which the whole
 * frame is a surface `surfaceDistance()` metres in front of the camera.
 */
function installDepthScene(env, surfaceDistance, { webgl2 = true } = {}) {
  const near = 1;
  const far = 100_000_000;
  const gl = createFakeGl({ webgl2 });
  const camera = env.viewer.camera;
  camera.viewMatrix = Cesium.Matrix4.fromTranslation(
    new Cesium.Cartesian3(0, 0, -10_000_000),
  );
  camera.frustum.fovy = Math.PI / 2;
  camera.frustum.aspectRatio = 800 / 600;
  const paint = () =>
    depthImage(8, 6, () =>
      viewDistanceToDepth(surfaceDistance(), near, far, true),
    );
  const image = paint();
  const scene = createFakeDepthScene({ gl, ranges: [{ near, far, image }] });
  Object.assign(env.viewer.scene, scene, { camera });
  // The renderer's occlusion test, as the Cesium query port gives it.
  const renderer = rendererOf(env.viewer);
  renderer.capabilities = new Set(['occlusionTest']);
  renderer.query.occlusionTest = () =>
    createSceneOcclusionTest(env.viewer.scene);
  return {
    gl,
    /** Draw the next frame's depth. */
    redraw() {
      image.data.set(paint().data);
    },
  };
}

/** Street contacts 3,643 km and 2,000 km below the camera, and a flight. */
function occlusionLayers() {
  return [
    {
      id: 'traffic',
      getDetectableObjects: () => [
        {
          position: new Cesium.Cartesian3(-0.4, 0, 6_356_752),
          id: 'VEH-0001',
          type: 'VEH',
          depthTested: true,
        },
        {
          position: new Cesium.Cartesian3(0.4, 0, 8_000_000),
          id: 'VEH-0002',
          type: 'VEH',
          depthTested: true,
        },
      ],
    },
    {
      id: 'flights',
      // The same nearer surface is in front of it, but it is not depth-tested.
      getDetectableObjects: () => [
        {
          position: new Cesium.Cartesian3(-0.4, 0.3, 6_356_752),
          sourceId: 'f1',
          id: 'AIR1',
          metric: 'FL300',
          type: 'AIR',
        },
      ],
    },
  ];
}

function paintedText(env) {
  return env.ctx.calls
    .filter(([name]) => name === 'fillText')
    .map(([, text]) => text);
}

/** One rendered frame 16 ms on; `settleFrame` is one 250 ms on (a solve). */
function nextFrame(env) {
  env.advance(16);
  env.postRender.raise();
}

test('orbital nadir bypasses street depth for ordinary and depth-tested contacts', () => {
  const env = installEnvironment();
  const depth = installDepthScene(env, () => 3_000_000);
  let changeCockpitMode;
  window.addEventListener = (type, handler) => {
    if (type === 'gev:cockpit-mode-changed') changeCockpitMode = handler;
  };
  try {
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, occlusionLayers(), () => {});
    setMode('DENSE');
    settleFrame(env);
    assert.equal(getDetectionDiagnostics().surfaceTestedCount, 2);
    changeCockpitMode({ detail: { active: true, layerId: 'satellites' } });
    for (let i = 0; i < 1800; i++) {
      depth.gl.finishGpu();
      // Thirty simulated seconds of orbital drift, traversing the normal
      // moving/at-rest threshold at 6–18 CSS pixels per second.
      env.viewer.camera.viewMatrix[12] +=
        (12 + 6 * Math.sin(i / 120)) / (60 * 400);
      env.ctx.calls.length =
        env.detectionCtx.calls.length =
        env.paintTrace.length =
          0;
      env.advance(1000 / 60);
      env.postRender.raise();
      if (i >= 120 && i % 60 === 0)
        assert.equal(getDetectionDiagnostics().motionState, 'MOVING');
      assert.ok(
        paintedText(env).includes('AIR1'),
        'bracket and label remain visible at frame ' + i,
      );
    }
    assert.equal(getDetectionDiagnostics().surfaceTestedCount, 0);
    assert.equal(getDetectionDiagnostics().surfaceHiddenCount, 0);
    assert.ok(getDetectionDiagnostics().labeledKeys.includes('flights:f1'));
  } finally {
    env.cleanup();
  }
});

test('a depth-tested contact behind drawn geometry loses its bracket and callout, tested on the GPU without anything read back', () => {
  const env = installEnvironment();
  // A roof 3,000 km below the camera: in front of VEH-0001, behind VEH-0002.
  let surface = 3_000_000;
  const depth = installDepthScene(env, () => surface);
  try {
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, occlusionLayers(), () => {});
    setMode('DENSE');
    settleFrame(env);
    let diagnostics = getDetectionDiagnostics();
    assert.equal(diagnostics.surfaceDepthMode, 'async');
    assert.equal(
      diagnostics.surfaceTestedCount,
      2,
      'only the depth-tested contacts',
    );
    assert.equal(diagnostics.surfaceProbeTests, 2);
    // New to the view, so held back for the frame or two the first answer
    // takes: neither is drawn yet. The flight is.
    assert.equal(
      diagnostics.surfaceHiddenCount,
      2,
      'no answer has arrived yet',
    );
    assert.equal(diagnostics.visibleCount, 1);
    assert.equal(
      depth.gl.counts.queries,
      3,
      'a control point and one query per contact',
    );

    // Frames before the GPU answers start nothing new and wait for nothing.
    nextFrame(env);
    nextFrame(env);
    assert.equal(depth.gl.counts.queries, 3);
    assert.equal(depth.gl.counts.resultReads, 0);

    // The answers land. The contact above the roof is drawn from then on; the
    // one under it never is.
    depth.gl.finishGpu();
    nextFrame(env);
    depth.gl.finishGpu();
    settleFrame(env);
    env.ctx.calls.length = 0;
    nextFrame(env);
    assert.ok(!paintedText(env).includes('VEH-0001'));
    assert.ok(paintedText(env).includes('VEH-0002'));

    // It stays gone, frame after frame and solve after solve.
    for (let i = 0; i < 40; i++) {
      depth.gl.finishGpu();
      env.ctx.calls.length = 0;
      nextFrame(env);
      assert.ok(!paintedText(env).includes('VEH-0001'), `frame ${i}`);
    }
    depth.gl.finishGpu();
    settleFrame(env);
    diagnostics = getDetectionDiagnostics();
    assert.equal(diagnostics.surfaceHiddenCount, 1);
    assert.equal(
      diagnostics.visibleCount,
      2,
      'the hidden contact has no bracket',
    );
    assert.ok(diagnostics.labeledKeys.includes('traffic:VEH-0002'));
    assert.ok(!diagnostics.labeledKeys.includes('traffic:VEH-0001'));
    assert.ok(diagnostics.labeledKeys.includes('flights:f1'));
    assert.ok(paintedText(env).includes('AIR1'));
    assert.equal(depth.gl.counts.readPixels, 0, 'depth never left the GPU');

    // The roof goes away: the bracket returns once visible answers have kept
    // coming for the reappear time, and the callout once a solve re-admits it.
    surface = 5_000_000;
    depth.redraw();
    for (let i = 0; i < 80; i++) {
      depth.gl.finishGpu();
      nextFrame(env);
    }
    for (let i = 0; i < 8; i++) {
      depth.gl.finishGpu();
      settleFrame(env);
    }
    diagnostics = getDetectionDiagnostics();
    assert.equal(diagnostics.surfaceHiddenCount, 0);
    assert.equal(diagnostics.visibleCount, 3);
    assert.ok(diagnostics.labeledKeys.includes('traffic:VEH-0001'));
  } finally {
    env.cleanup();
  }
});

test('a labelled contact that goes behind something loses its callout at once, and does not get it back by leaving the view', () => {
  const env = installEnvironment();
  // To begin with the drawn surface is below both vehicles.
  let surface = 5_000_000;
  const depth = installDepthScene(env, () => surface);
  const layers = occlusionLayers();
  const everyVehicle = layers[0].getDetectableObjects;
  const answerAndSolve = (count) => {
    for (let i = 0; i < count; i++) {
      depth.gl.finishGpu();
      settleFrame(env);
    }
  };
  try {
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, layers, () => {});
    setMode('DENSE');
    answerAndSolve(6);
    assert.ok(
      getDetectionDiagnostics().labeledKeys.includes('traffic:VEH-0001'),
    );
    env.ctx.calls.length = 0;
    nextFrame(env);
    assert.ok(paintedText(env).includes('VEH-0001'));

    // A roof is drawn over VEH-0001. Its callout goes on the frame the answer
    // lands, which is not a solve: no carry-over, no fade.
    surface = 3_000_000;
    depth.redraw();
    let gone = -1;
    for (let i = 0; i < 30 && gone < 0; i++) {
      depth.gl.finishGpu();
      env.ctx.calls.length = 0;
      nextFrame(env);
      if (!paintedText(env).includes('VEH-0001')) gone = i;
    }
    assert.ok(gone >= 0, 'the callout went');
    // The layer stops reporting it (it drove out of view). The arbiter still
    // remembers where its callout was; it must not paint it there again.
    layers[0].getDetectableObjects = () => everyVehicle().slice(1);
    for (let i = 0; i < 12; i++) {
      depth.gl.finishGpu();
      env.ctx.calls.length = 0;
      nextFrame(env);
      assert.ok(!paintedText(env).includes('VEH-0001'), `frame ${i}`);
    }
  } finally {
    env.cleanup();
  }
});

test('without scene depth every contact keeps its bracket and callout', () => {
  const env = installEnvironment();
  try {
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, occlusionLayers(), () => {});
    setMode('DENSE');
    settleFrame(env);
    settleFrame(env);
    const diagnostics = getDetectionDiagnostics();
    assert.equal(diagnostics.surfaceDepthMode, 'off');
    assert.equal(diagnostics.surfaceTestedCount, 2);
    assert.equal(diagnostics.surfaceProbeTests, 0);
    assert.equal(diagnostics.surfaceHiddenCount, 0);
    assert.equal(diagnostics.visibleCount, 3);
    assert.ok(diagnostics.labeledKeys.includes('traffic:VEH-0001'));
  } finally {
    env.cleanup();
  }
});

test('scene depth that goes away puts hidden contacts back', () => {
  const env = installEnvironment();
  const depth = installDepthScene(env, () => 3_000_000);
  try {
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, occlusionLayers(), () => {});
    setMode('DENSE');
    settleFrame(env);
    depth.gl.finishGpu();
    settleFrame(env);
    assert.equal(getDetectionDiagnostics().surfaceHiddenCount, 1);
    // The scene stops keeping pick depth (a 2D view, depth picking turned off).
    depth.gl.finishGpu();
    env.viewer.scene.useDepthPicking = false;
    // The hidden time runs on painted frames, so paint a second's worth.
    for (let i = 0; i < 70; i++) nextFrame(env);
    settleFrame(env);
    const diagnostics = getDetectionDiagnostics();
    assert.equal(diagnostics.surfaceDepthMode, 'off');
    assert.equal(diagnostics.surfaceHiddenCount, 0);
    assert.equal(diagnostics.visibleCount, 3);
  } finally {
    env.cleanup();
  }
});

test('turning detection off drops every test in flight; tearing it down frees the GPU objects', () => {
  const env = installEnvironment();
  const depth = installDepthScene(env, () => 3_000_000);
  try {
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, occlusionLayers(), () => {});
    setMode('DENSE');
    settleFrame(env);
    assert.equal(depth.gl.liveQueries.size, 3);
    // Off keeps the GPU objects (the shader is not compiled again on the next
    // on) but the answers in flight are no longer wanted.
    setMode('OFF');
    assert.equal(depth.gl.counts.deleted, 0);
    depth.gl.finishGpu();
    setMode('DENSE');
    settleFrame(env);
    assert.equal(depth.gl.counts.queries, 6, 'both contacts are tested afresh');
    assert.equal(depth.gl.liveQueries.size, 3, 'on the same queries, reused');
    depth.gl.finishGpu();
    nextFrame(env);
    settleFrame(env);
    assert.equal(getDetectionDiagnostics().surfaceHiddenCount, 1);
    assert.equal(getDetectionDiagnostics().visibleCount, 2);
  } finally {
    env.cleanup();
  }
  // Tearing detection down releases everything.
  assert.equal(depth.gl.liveQueries.size, 0);
  assert.equal(depth.gl.counts.deleted, 5);
});

test('a WebGL 1 scene reads depth synchronously and reports it once', () => {
  const env = installEnvironment();
  const depth = installDepthScene(env, () => 3_000_000, { webgl2: false });
  const originalInfo = console.info;
  const reported = [];
  console.info = (...args) => reported.push(args.join(' '));
  try {
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, occlusionLayers(), () => {});
    setMode('DENSE');
    for (let i = 0; i < 30; i++) nextFrame(env);
    settleFrame(env);
    const diagnostics = getDetectionDiagnostics();
    assert.equal(diagnostics.surfaceDepthMode, 'sync');
    assert.equal(diagnostics.surfaceHiddenCount, 1);
    assert.equal(diagnostics.visibleCount, 2);
    // Half a second of frames: a read about every eighth of one, not one per
    // frame and not one per contact.
    assert.ok(
      depth.gl.counts.readPixels >= 3 && depth.gl.counts.readPixels <= 6,
      `${depth.gl.counts.readPixels} reads`,
    );
    assert.equal(reported.length, 1);
    assert.match(reported[0], /synchronously/);
  } finally {
    console.info = originalInfo;
    env.cleanup();
  }
});

test('OFF at boot and after disabling detection performs zero source queries', () => {
  const env = installEnvironment();
  let scans = 0,
    lookups = 0;
  const layer = {
    id: 'flights',
    getDetectableObjects() {
      scans++;
      return [];
    },
    getDetectableObjectById() {
      lookups++;
      return null;
    },
  };
  try {
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, [layer], () => {});
    const paint = () => {
      for (let i = 0; i < 10; i++) {
        env.advance(32);
        env.viewer.camera.viewMatrix[12] += 0.001;
        env.postRender.raise();
      }
    };
    assert.equal(getMode(), 'OFF');
    paint();
    assert.equal(scans, 0);
    setMode('BALANCED');
    paint();
    assert.ok(scans > 0);
    setMode('OFF');
    const before = scans;
    setDetectionTuning({ densityPct: 75 });
    paint();
    setMode('OFF');
    paint();
    assert.equal(scans, before);
    assert.equal(lookups, 0);
  } finally {
    env.cleanup();
  }
});

for (const dpr of [1, 2])
  test(`cached regional glyph, tick, plate and text glide together at DPR ${dpr}`, () => {
    const env = installEnvironment({ width: 800, height: 600, dpr });
    env.viewer.camera.positionCartographic.height = 120_000;
    const row = {
      sourceId: 'moving',
      id: 'MOVING',
      type: 'AIR',
      position: new Cesium.Cartesian3(0, 0, 6_356_752),
      bracketHalfWidth: 9,
      bracketHalfHeight: 9,
    };
    let scans = 0,
      lookups = 0,
      currentX = 0;
    const layer = {
      id: 'flights',
      getDetectableObjects() {
        scans++;
        row.position.x = currentX;
        return [row];
      },
      getDetectableObjectById(id) {
        assert.equal(id, row.sourceId);
        lookups++;
        row.position.x = currentX;
        return row;
      },
    };
    try {
      initWorldOverlay(env.viewer);
      initDetection(env.viewer, [layer], () => {});
      setMode('DENSE');
      settleFrame(env);
      settleFrame(env);
      const before = scans;
      let previous = null;
      const revision = getDetectionDiagnostics().solveRevision;
      for (let i = 1; i <= 4; i++) {
        currentX = i * 0.0005;
        env.ctx.calls.length = 0;
        nextFrame(env);
        const diag = getDetectionDiagnostics();
        assert.equal(scans, before);
        assert.equal(lookups, i);
        assert.equal(diag.solveRevision, revision);
        const expected = (1 + currentX) * 400 + 0.5;
        const plate = diag.calloutRects.find(
          (rect) => rect.sourceId === 'moving',
        );
        const ink = env.ctx.calls.find(
          ([op, text]) => op === 'fillText' && text === 'MOVING',
        );
        assert.ok(plate && ink, 'visible callout is painted');
        assert.ok(
          env.ctx.calls.some(
            ([op, x]) => op === 'moveTo' && Math.abs(x - expected) < 1e-6,
          ),
          'tick shares the bracket centre',
        );
        if (previous) {
          const dx = currentX * 400 - previous.origin;
          assert.ok(Math.abs(plate.x - previous.plate - dx) < 1e-6);
          assert.ok(Math.abs(ink[2] - previous.ink - dx) < 1e-6);
        }
        previous = { origin: currentX * 400, plate: plate.x, ink: ink[2] };
        const paths = env.ctx.calls.filter(
          ([op, path]) => op === 'stroke' && path?.points?.length,
        );
        assert.ok(
          paths.some(
            ([, path]) =>
              Math.abs((path.points[1][0] + path.points[7][0]) / 2 - expected) <
              1e-6,
          ),
        );
      }
    } finally {
      env.cleanup();
    }
  });

test('budgeted globe paints reuse the query and refresh layers without a by-id lookup', () => {
  const env = installEnvironment();
  env.viewer.camera.positionCartographic.height = 3_000_000;
  const position = new Cesium.Cartesian3(0, 0, 6_356_752);
  const objects = [
    {
      position,
      sourceId: 'kept-1',
      id: 'KEPT1',
      metric: 'FL300',
      type: 'AIR',
    },
  ];
  const queries = [];
  const layer = {
    id: 'flights',
    getDetectableObjects(options) {
      queries.push(options);
      return objects;
    },
  };
  const bracketXs = () =>
    env.ctx.calls
      .filter(([name, path]) => name === 'stroke' && path instanceof MockPath2D)
      .flatMap(([, path]) => path.points.map(([x]) => x));
  try {
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, [layer], () => {});
    setMode('DENSE');
    env.advance(250);
    env.postRender.raise();
    const solved = getDetectionDiagnostics().solveRevision;
    assert.equal(queries.length, 1);
    // Paints between solves: the solve keeps its 125 ms cadence, the layer is
    // asked once per paint, and the bracket moves with its contact each time.
    for (let i = 1; i <= 4; i++) {
      position.x = i * 0.05;
      env.detectionCtx.calls.length = 0;
      env.ctx.calls.length = 0;
      env.advance(20);
      env.postRender.raise();
      assert.equal(queries.length, 1 + i, 'one collection per paint');
      assert.equal(
        getDetectionDiagnostics().solveRevision,
        solved,
        'no solve between ticks',
      );
      const expected = (position.x * 0.5 + 0.5) * 800;
      assert.ok(
        bracketXs().some((x) => Math.abs(x - expected) <= 12),
        `the bracket follows the contact to x≈${expected}: ${bracketXs()}`,
      );
      assert.ok(
        env.ctx.calls.some(
          ([name, text]) => name === 'fillText' && text === 'KEPT1',
        ),
        'the held label repaints between solves',
      );
    }
    // One query object, kept: nothing is made per layer per paint.
    assert.ok(queries.every((query) => query === queries[0]));
    // Flights is uncapped; every other layer is asked for at most 2600.
    assert.deepEqual(
      { ...queries[0] },
      { mode: 'DENSE', maxCount: Number.POSITIVE_INFINITY, seed: 0 },
    );
    // The layer's own objects are what detection paints: no copies.
    assert.equal(objects[0]._layerId, 'flights');
  } finally {
    env.cleanup();
  }
});

/** A full collection, for proving what detection no longer keeps alive. */
function collectGarbage() {
  setFlagsFromString('--expose-gc');
  runInNewContext('gc')();
}

/**
 * Paint one contact through detection, keeping only a weak reference to it,
 * then hand back that reference once the frame's job has ended (a WeakRef
 * holds its target until then).
 */
async function paintOneContact(env, layer) {
  let contact = {
    position: new Cesium.Cartesian3(0, 0, 6_356_752),
    sourceId: 'weak-1',
    id: 'WEAK1',
    metric: 'FL300',
    type: 'AIR',
  };
  layer.objects = [contact];
  const held = new WeakRef(contact);
  contact = null;
  env.advance(250);
  env.postRender.raise();
  env.advance(250);
  env.postRender.raise();
  assert.ok(
    env.ctx.calls.some(
      ([name, text]) => name === 'fillText' && text === 'WEAK1',
    ),
    'the contact was painted and labelled',
  );
  await new Promise((resolve) => setImmediate(resolve));
  return held;
}

for (const [name, release] of [
  ['detection is switched off', (layer) => setMode('OFF')],
  [
    'its layer is disabled and the next paint finds nothing',
    (layer, env) => {
      layer.objects = [];
      env.advance(250);
      env.postRender.raise();
    },
  ],
]) {
  test(`nothing from the last paint stays reachable once ${name}`, async () => {
    const env = installEnvironment();
    const layer = {
      id: 'flights',
      objects: [],
      getDetectableObjects() {
        return this.objects;
      },
    };
    try {
      initWorldOverlay(env.viewer);
      initDetection(env.viewer, [layer], () => {});
      setMode('DENSE');
      const held = await paintOneContact(env, layer);
      // The layer lets go of it; detection alone would keep it alive.
      layer.objects = [];
      release(layer, env);
      env.ctx.calls.length = 0;
      env.detectionCtx.calls.length = 0;
      await new Promise((resolve) => setImmediate(resolve));
      collectGarbage();
      assert.equal(held.deref(), undefined, 'the contact was collected');
    } finally {
      env.cleanup();
    }
  });
}

test('leaving a grazing orbital view releases a callout hidden by foreground terrain', () => {
  const env = installEnvironment();
  const depth = installDepthScene(env, () => 3_000_000);
  let changeCockpitMode;
  window.addEventListener = (type, handler) => {
    if (type === 'gev:cockpit-mode-changed') changeCockpitMode = handler;
  };
  try {
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, occlusionLayers(), () => {});
    setMode('DENSE');
    for (let i = 0; i < 4; i++) {
      depth.gl.finishGpu();
      settleFrame(env);
    }
    assert.ok(
      getDetectionDiagnostics().labeledKeys.includes('flights:f1'),
      'precondition: f1 labelled',
    );
    env.ctx.calls.length = 0;
    nextFrame(env);
    const before = paintedText(env).join('|');
    assert.ok(
      before.includes('AIR1'),
      `precondition: callout painted (${before})`,
    );
    // The camera is now near the horizon as seen from f1. The test scene
    // draws a substantially nearer surface, modelling a terrain silhouette.
    env.viewer.camera.positionWC = new Cesium.Cartesian3(
      3_500_000,
      0,
      6_756_752,
    );
    changeCockpitMode({ detail: { active: true, layerId: 'satellites' } });
    for (let i = 0; i < 80; i++) {
      depth.gl.finishGpu();
      env.ctx.calls.length = 0;
      nextFrame(env);
    }
    const inOrbit = paintedText(env).join('|');
    assert.ok(
      !inOrbit.includes('AIR1'),
      `callout painted while in orbit (${inOrbit})`,
    );
    const hiddenInOrbit = getDetectionDiagnostics().surfaceHiddenCount;
    changeCockpitMode({ detail: { active: false, layerId: 'satellites' } });
    for (let i = 0; i < 12; i++) {
      depth.gl.finishGpu();
      settleFrame(env);
    }
    const diag = getDetectionDiagnostics();
    env.ctx.calls.length = 0;
    nextFrame(env);
    const after = paintedText(env).join('|');
    assert.ok(
      after.includes('AIR1'),
      `callout still missing after exit; hiddenInOrbit=${hiddenInOrbit} held=${diag.labeledKeys.includes('flights:f1')} visible=${diag.visibleCount} painted=${after}`,
    );
  } finally {
    env.cleanup();
  }
});

// Deterministic detection replay. Use canvas operations common to both renderers:
// four L corners identify one bracket, even when its casing is stroked twice.
test('deterministic detection replay of a globe pan and an airport approach', (t) => {
  const width = 1600;
  const height = 900;
  const results = [];
  for (const [scene, startHeight] of [
    ['globe', 8_000_000],
    ['airport', 6500],
    ['coast', 120_000],
  ]) {
    const env = installEnvironment({ width, height, dpr: 1 });
    try {
      const camera = env.viewer.camera;
      const contacts = [];
      const layers = ['flights', 'ais-live-vessels'].map((id) => {
        const byId = new Map();
        return {
          id,
          byId,
          getDetectableObjects() {
            return [...byId.values()];
          },
          getDetectableObjectById(key) {
            return byId.get(key);
          },
        };
      });
      // Fixed surface points on WGS84, placed on a jittered grid with unique
      // projected anchors. Include a cluster and both edges of the keyhole.
      const initialMpp = (startHeight * 1.1547) / height;
      const coast = scene === 'coast';
      for (let i = 0; i < (coast ? 216 : 180); i++) {
        const layer = layers[i % 3 === 0 ? 1 : 0];
        let x = (((i % 18) - 8.5) * 53 + 9 * Math.sin(i * 7)) * initialMpp;
        let y =
          ((Math.floor(i / 18) - 4.5) * 40 + 8 * Math.cos(i * 3)) * initialMpp;
        if (coast && i < 180) {
          // Sparse air and sea contacts from horizon to horizon.
          x *= 1.9;
          y *= 1.6;
        } else if (coast) {
          // Inner harbor and apron stay populated through the 40x zoom.
          x = (((i % 6) - 2.5) * 5 + Math.sin(i)) * initialMpp;
          y =
            ((Math.floor((i - 180) / 6) - 2.5) * 4 + Math.cos(i)) * initialMpp;
        }
        const z =
          6_356_752.314 * Math.sqrt(1 - (x * x + y * y) / 6_378_137 ** 2);
        const id = 'R' + String(i).padStart(3, '0');
        const contact = {
          id,
          sourceId: id,
          position: new Cesium.Cartesian3(x, y, z + 3),
          metric: layer === layers[0] ? 'GND' : '8KT',
          type: layer === layers[0] ? 'AIR' : 'SEA',
        };
        layer.byId.set(id, contact);
        contacts.push(contact);
      }
      initWorldOverlay(env.viewer);
      initDetection(env.viewer, layers, () => {});
      setMode('BALANCED');
      setDetectionTuning({ densityPct: 50, allocationStrategy: 'WEIGHTED' });

      function paint(panPx, scale) {
        const mpp = initialMpp / scale;
        const altitude = startHeight / scale;
        camera.positionCartographic.height = altitude;
        camera.positionWC.z = 6_356_752.314 + altitude;
        camera.positionWC.x = -panPx * mpp;
        camera.viewMatrix[12] = -camera.positionWC.x;
        camera.frustum.projectionMatrix[0] = 2 / (width * mpp);
        camera.frustum.projectionMatrix[5] = 2 / (height * mpp);
        env.ctx.calls.length =
          env.detectionCtx.calls.length =
          env.paintTrace.length =
            0;
        env.advance(coast ? 40 : 32);
        env.postRender.raise();
        const boxes = new Set();
        const labels = new Set();
        const groups = getDetectionDiagnostics().bracketGroups;
        for (const [, op, value] of env.paintTrace) {
          if (op === 'fillText' && /^R\d{3}$/.test(value)) labels.add(value);
          if (op !== 'stroke' || !value?.points?.length) continue;
          const pts = value.points;
          assert.equal(pts.length % 12, 0, 'only four-corner contact paths');
          for (let i = 0; i < pts.length; i += 12) {
            const sx = (pts[i + 1][0] + pts[i + 7][0]) / 2;
            const sy = (pts[i + 1][1] + pts[i + 7][1]) / 2;
            if (
              groups.some(
                (g) =>
                  Math.abs(g.x - sx) <= 0.500001 &&
                  Math.abs(g.y - sy) <= 0.500001,
              )
            )
              continue;
            const contact = contacts.find(
              ({ position: p }) =>
                Math.abs(width / 2 + panPx + p.x / mpp - sx) <= 0.51 &&
                Math.abs(height / 2 - p.y / mpp - sy) <= 0.51,
            );
            assert.ok(contact, `unmatched bracket at ${sx}, ${sy}`);
            boxes.add(contact.id);
          }
        }
        const onScreen = new Set();
        for (const { id, position } of contacts) {
          const sx = width / 2 + panPx + position.x / mpp;
          const sy = height / 2 - position.y / mpp;
          if (sx >= 0 && sx < width && sy >= 0 && sy < height) onScreen.add(id);
        }
        return { labels, boxes, onScreen };
      }

      let last;
      for (let f = 0; f < 80; f++) last = paint(0, 1);
      assert.ok(
        last.labels.size > 3 && last.boxes.size > 10,
        'settled scene is populated',
      );
      for (const phase of scene === 'globe' ? ['pan'] : ['pan', 'zoom']) {
        const changes = [];
        const frames = coast ? 300 : 96;
        const removed = { labels: new Set(), boxes: new Set() };
        const returns = { labels: 0, boxes: 0 };
        for (let f = 1; f <= frames; f++) {
          const scale = phase === 'zoom' ? (coast ? 40 : 2) ** (f / frames) : 1;
          const pan =
            phase === 'pan'
              ? (coast ? 170 : 18) * Math.sin((f * Math.PI * 2) / frames)
              : 0;
          const next = paint(pan, scale);
          const changesThisFrame = [];
          for (const key of ['labels', 'boxes']) {
            let count = 0;
            for (const { id } of contacts) {
              if (!last.onScreen.has(id) || !next.onScreen.has(id)) {
                removed[key].delete(id);
                continue;
              }
              const wasShown = last[key].has(id);
              const shown = next[key].has(id);
              if (wasShown === shown) continue;
              count++;
              if (!shown) removed[key].add(id);
              else if (removed[key].delete(id)) returns[key]++;
            }
            changesThisFrame.push(count);
          }
          changes.push(changesThisFrame);
          last = next;
        }
        const totals = changes.reduce(
          ([l, b], [dl, db]) => [l + dl, b + db],
          [0, 0],
        );
        t.diagnostic(
          `REPLAY ${scene}/${phase} label,box changes ${totals} in ${changes.length} frames; returns ${returns.labels},${returns.boxes}; end counts ${last.labels.size},${last.boxes.size}`,
        );
        assert.ok(last.labels.size && last.boxes.size);
        results.push({
          scene,
          phase,
          totals,
          returns,
          labelCount: last.labels.size,
          boxCount: last.boxes.size,
        });
      }
    } finally {
      env.cleanup();
    }
  }
  // Report every phase before checking the fixed behaviour so the identical
  // fixture can collect all five historical baselines in one invocation.
  for (const {
    scene,
    phase,
    totals,
    returns,
    labelCount,
    boxCount,
  } of results) {
    assert.equal(returns.labels, 0, scene + '/' + phase + ' label re-entry');
    if (phase === 'pan') assert.deepEqual(totals, [0, 0], scene + ' pan');
    if (scene === 'coast' && phase === 'pan') {
      assert.ok(labelCount >= 22 && boxCount >= 55, 'pan retains coverage');
    }
  }
});

test('an isolated aircraft keeps its painted label during an interior pan across the aperture', () => {
  const env = installEnvironment({ width: 1920, height: 900, dpr: 1 });
  const tuning = getKeyholeFadeTuning();
  const plane = {
    id: 'ISOLATED',
    sourceId: 'a01',
    type: 'AIR',
    position: new Cesium.Cartesian3(0, 0.54, 6356752),
  };
  try {
    setKeyholeFadeTuning({ outsideOpacity: 0 });
    env.viewer.camera.positionCartographic.height = 120000;
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => [plane] }],
      () => {},
    );
    setMode('BALANCED');
    for (let f = 0; f < 4; f++) settleFrame(env);
    for (let f = 1; f <= 180; f++) {
      // The projected anchor ends at (346, 207), with all four corners clear.
      env.viewer.camera.viewMatrix[12] = (-0.64 * f) / 180;
      env.advance(1000 / 60);
      env.postRender.raise();
      const d = getDetectionDiagnostics();
      assert.equal(
        d.calloutRects[0]?.alpha,
        1,
        'isolated aircraft, frame ' + f,
      );
    }
  } finally {
    setKeyholeFadeTuning(tuning);
    env.cleanup();
  }
});

test('label release counts drain on read and keep the last twenty contact positions', () => {
  const env = installEnvironment();
  let contacts = [];
  try {
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => contacts }],
      () => {},
    );
    setMode('BALANCED');
    for (let i = 0; i < 22; i++) {
      contacts = [
        {
          id: 'PLANE',
          sourceId: 'flight-' + i,
          type: 'AIR',
          position: new Cesium.Cartesian3(0, 0, 6356752),
        },
      ];
      settleFrame(env);
      settleFrame(env);
      contacts = [];
      settleFrame(env);
      settleFrame(env);
    }
    const d = getDetectionDiagnostics();
    assert.equal(d.labelReleasesByReason.stale, 22);
    assert.equal(d.recentLabelReleases.length, 20);
    assert.deepEqual(d.recentLabelReleases[0], {
      sourceId: 'flight-2',
      reason: 'stale',
      x: 400,
      y: 300,
    });
    assert.equal(d.recentLabelReleases.at(-1).sourceId, 'flight-21');
    const again = getDetectionDiagnostics();
    assert.ok(Object.values(again.labelReleasesByReason).every((n) => n === 0));
    assert.deepEqual(again.recentLabelReleases, d.recentLabelReleases);
  } finally {
    env.cleanup();
  }
});

test('HUD readout children exclude plates and erase brackets using cached layout bounds', () => {
  const env = installEnvironment();
  env.viewer.camera.positionCartographic.height = 120000;
  const selector = '#intel-hud .hud-readout > *';
  const select = env.document.querySelectorAll.bind(env.document);
  const text = env.document.createElement('div');
  let reads = 0;
  text.getBoundingClientRect = () => {
    reads++;
    return { left: 390, top: 290, width: 32, height: 20 };
  };
  env.document.querySelectorAll = (s) => (s === selector ? [text] : select(s));
  try {
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, [detectableLayer()], () => {});
    setMode('BALANCED');
    settleFrame(env);
    assert.ok(reads > 0);
    const firstReads = reads;
    for (let i = 0; i < 8; i++) {
      env.ctx.calls.length = 0;
      env.viewer.camera.viewMatrix[12] += 0.0001;
      settleFrame(env);
      const d = getDetectionDiagnostics();
      assert.equal(d.calloutRects.length, 0);
      const strokes = env.ctx.calls.flatMap(([op, path], at) =>
        op === 'stroke' && path?.points?.length ? [at] : [],
      );
      const erase = env.ctx.calls.findIndex(
        ([op, mode]) =>
          op === 'globalCompositeOperation' && mode === 'destination-out',
      );
      const cut = env.ctx.calls.findIndex(
        ([op, x, y, w, h]) =>
          op === 'fillRect' && x === 384 && y === 284 && w === 44 && h === 32,
      );
      const drawOn = env.ctx.calls.findIndex(
        ([op, mode], at) =>
          at > cut &&
          op === 'globalCompositeOperation' &&
          mode === 'source-over',
      );
      assert.ok(strokes.length > 0 && erase > strokes.at(-1));
      assert.ok(cut > erase && drawOn > cut);
      assert.ok(
        !env.ctx.calls.some(([op]) => op === 'clip'),
        'no clip on the canvas the labels are drawn through',
      );
    }
    assert.equal(reads, firstReads, 'camera motion never measures the HUD');
  } finally {
    env.cleanup();
  }
});

test('desktop stack bounds never hide a plate in the clear Boston map corridor', () => {
  const width = 1280,
    height = 800;
  const env = installEnvironment({ width, height, dpr: 1 });
  const panels = [];
  const select = env.document.querySelectorAll.bind(env.document);
  env.document.querySelectorAll = (s) =>
    s === '.panel-collapsible:not(.collapsed)' ? panels : select(s);
  const style = window.getComputedStyle;
  window.getComputedStyle = (el) => ({
    ...style(el),
    pointerEvents: el.style.pointerEvents,
  });
  for (const [id, left, stackWidth, panelLeft, panelWidth] of [
    ['left-panel-stack', 100, 360, 100, 170],
    ['right-context-rail', 850, 330, 980, 200],
  ]) {
    const stack = env.document.createElement('div');
    stack.id = id;
    stack.style.pointerEvents = 'none';
    stack._rect = { left, top: 180, width: stackWidth, height: 390 };
    env.document.body.appendChild(stack);
    const panel = env.document.createElement('div');
    panel._rect = { ...stack._rect, left: panelLeft, width: panelWidth };
    stack.appendChild(panel);
    panels.push(panel);
  }
  // Two thin obstacles leave the anchor free but intersect all four plate
  // choices at (640, 260). Neither reaches the y=400 corridor used below.
  for (const left of [590, 690]) {
    const panel = env.document.createElement('div');
    panel._rect = { left, top: 210, width: 3, height: 100 };
    env.document.body.appendChild(panel);
    panels.push(panel);
  }
  try {
    const obj = {
      id: 'BOSTON HARBOR LONG LABEL',
      type: 'SEA',
      position: new Cesium.Cartesian3(0, 0, 6356752),
    };
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'vessels', getDetectableObjects: () => [obj] }],
      () => {},
    );
    setMode('BALANCED');
    for (let i = 0; i < 4; i++) settleFrame(env);
    // Cross both padded stack boundaries and approach the real left panel
    // until only the RIGHT corner has room. Include its six-pixel margin.
    for (const x of [465, 455, 845, 855, 300, 272]) {
      obj.position.x = (x * 2) / width - 1;
      settleFrame(env);
      const d = getDetectionDiagnostics();
      assert.equal(d.calloutOcclusionCount, 4);
      assert.equal(d.labelReleasesByReason.panel, 0);
      assert.equal(d.calloutRects[0]?.alpha, 1, 'retained at x=' + x);
      const row = d.calloutRects[0];
      assert.ok(row.x >= 270 && row.x + row.w <= 980);
      if (x === 272) assert.equal(row.side, 'RIGHT');
    }
    obj.position.x = 0;
    obj.position.y = 1 - (260 * 2) / height;
    settleFrame(env);
    const blocked = getDetectionDiagnostics();
    assert.equal(blocked.labelReleasesByReason.panel, 1);
    assert.equal(blocked.recentLabelReleases.at(-1).reason, 'panel');
    obj.position.x = (260 * 2) / width - 1;
    for (let i = 0; i < 3; i++) settleFrame(env);
    assert.equal(getDetectionDiagnostics().calloutRects.length, 0);
  } finally {
    env.cleanup();
  }
});

test('dense cell counts use 25/18 percent hysteresis and a count click zooms through navigation', () => {
  const width = 1600,
    height = 900,
    altitude = 80000;
  const env = installEnvironment({ width, height });
  const pointer = fakeInput(env.viewer);
  const camera = env.viewer.camera;
  const mpp = (altitude * 1.1547005383792515) / height;
  camera.positionCartographic.height = altitude;
  camera.frustum.projectionMatrix[0] = 2 / (width * mpp);
  camera.frustum.projectionMatrix[5] = 2 / (height * mpp);
  const level = worldLevelForResolution(mpp, 72);
  const cellPx = worldCellWidthMeters(level) / mpp;
  const contacts = Array.from({ length: 9 }, (_, i) => ({
    id: 'P' + i,
    type: 'SEA',
    skipLabel: true,
    tracked: false,
    position: new Cesium.Cartesian3(40 + i, 50, 6356752),
  }));
  const fly = [];
  rendererOf(env.viewer).camera.flyTo = (destination) => fly.push(destination);
  let navigations = 0;
  try {
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'vessels', getDetectableObjects: () => contacts }],
      () => {},
      (go) => {
        navigations++;
        go();
      },
    );
    setMode('BALANCED');
    function paint(coverage) {
      for (const c of contacts) {
        c.bracketHalfWidth = c.bracketHalfHeight =
          (cellPx * Math.sqrt(coverage / contacts.length)) / 2;
      }
      settleFrame(env);
      return getDetectionDiagnostics();
    }
    assert.equal(paint(0.22).boxCount, 9);
    const merged = paint(0.26);
    assert.equal(merged.boxCount, 1);
    const badge = merged.bracketGroups[0];
    assert.equal(badge.count, 9);
    pointer.tap({ x: badge.x, y: badge.y });
    assert.equal(navigations, 1);
    assert.equal(fly[0].height, altitude / 3);
    assert.equal(paint(0.19).boxCount, 1);
    assert.equal(paint(0.17).boxCount, 9);
    pointer.tap({ x: badge.x, y: badge.y });
    assert.equal(navigations, 1, 'split group has no hit target');
    camera.positionCartographic.height = 3000;
    assert.equal(
      paint(0.8).boxCount,
      9,
      'city and street keep individual brackets',
    );
  } finally {
    pointer.destroy();
    env.cleanup();
  }
});

test('Boston panel pan and pitched Logan approach at 60 fps', (t) => {
  const width = 1402;
  const height = 876;
  const env = installEnvironment({ width, height, dpr: 1 });
  try {
    for (const [id, left, w] of [
      ['left-panel-stack', 0, 390],
      ['right-context-rail', 1030, width - 1030],
    ]) {
      const panel = env.document.createElement('div');
      panel.id = id;
      panel._rect = { left, top: 0, width: w, height };
      env.document.body.appendChild(panel);
    }
    // Repeatable positions spread across the visible coast, harbor and apron.
    let seed = 371;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const contacts = [];
    const layers = ['flights', 'ais-live-vessels'].map((layerId, k) => {
      const byId = new Map();
      for (let i = 0; i < 150; i++) {
        const span = i < 80 ? 1.7 : i < 120 ? 0.28 : 0.055;
        const id = (k ? 'SHIP' : 'BOS') + i;
        const obj = {
          id,
          sourceId: id,
          type: k ? 'SEA' : 'AIR',
          metric: k ? '8KT' : 'GND',
          position: Cesium.Cartesian3.fromDegrees(
            -71.008 + span * (random() - 0.5),
            42.365 + span * (random() - 0.5),
            !k && i < 80 ? random() * 2400 : 2,
          ),
        };
        byId.set(id, obj);
        contacts.push(obj);
      }
      const objects = [...byId.values()];
      return {
        id: layerId,
        getDetectableObjects: () => objects,
        getDetectableObjectById: (id) => byId.get(id),
      };
    });
    initWorldOverlay(env.viewer);
    initDetection(env.viewer, layers, () => {});
    setMode('BALANCED');
    setDetectionTuning({ densityPct: 50, allocationStrategy: 'WEIGHTED' });
    const { Matrix4, Cartesian3, Cartesian4 } = Cesium;
    const camera = env.viewer.camera;
    const proj = camera.frustum.projectionMatrix;
    Matrix4.computePerspectiveFieldOfView(
      Math.PI / 3,
      width / height,
      1,
      1e8,
      proj,
    );
    const vp = new Matrix4();
    function paint(pan, zoom) {
      const lon = (-71.25 + 0.48 * pan) * (1 - zoom) - 71.008 * zoom;
      const lat = 42.36 + 0.005 * zoom;
      const altitude = 120000 / 40 ** zoom;
      const tilt = (zoom * Math.PI) / 4;
      const center = Cartesian3.fromDegrees(lon, lat);
      const eye = Cartesian3.fromDegrees(
        lon,
        lat - (altitude * Math.tan(tilt)) / 111111,
        altitude,
      );
      const right = new Cartesian3(
        -Math.sin((lon * Math.PI) / 180),
        Math.cos((lon * Math.PI) / 180),
        0,
      );
      const direction = Cartesian3.normalize(
        Cartesian3.subtract(center, eye, new Cartesian3()),
        new Cartesian3(),
      );
      const up = Cartesian3.cross(right, direction, new Cartesian3());
      Matrix4.computeView(eye, direction, up, right, camera.viewMatrix);
      camera.positionWC = eye;
      camera.positionCartographic.height = altitude;
      Matrix4.multiply(proj, camera.viewMatrix, vp);
      env.ctx.calls.length =
        env.detectionCtx.calls.length =
        env.paintTrace.length =
          0;
      env.advance(1000 / 60);
      env.postRender.raise();
      const d = getDetectionDiagnostics();
      assert.equal(d.calloutOcclusionCount, 2);
      const visible = new Set();
      const behindPanel = new Set();
      const anchors = [];
      for (const obj of contacts) {
        const { x, y, z } = obj.position;
        const p = Matrix4.multiplyByVector(
          vp,
          new Cartesian4(x, y, z, 1),
          new Cartesian4(),
        );
        if (p.w <= 0) continue;
        const sx = (0.5 + (0.5 * p.x) / p.w) * width;
        const sy = (0.5 - (0.5 * p.y) / p.w) * height;
        anchors.push([sx, sy, obj.id]);
        // A hidden anchor must be inside the physical panel.
        if (sx <= 390 || sx >= 1030) behindPanel.add(obj.id);
        if (sx >= 0 && sx < width && sy >= 0 && sy < height)
          visible.add(obj.id);
      }
      const boxes = new Set();
      const groups = new Map(d.bracketGroups.map((g) => [g.key, g]));
      const groupKeys = new Set(
        d.bracketGroups.map((g) => g.level + '/' + g.key),
      );
      const groupStrokes = new Set();
      const groupText = new Set();
      const primaries = [];
      const strokedPaths = new Set();
      for (const [, op, value, tx, ty] of env.paintTrace) {
        if (op === 'fillText' && /^\d+$/.test(value)) {
          const group = d.bracketGroups.find(
            (g) => g.x === tx && g.y === ty && g.count === Number(value),
          );
          assert.ok(group, 'count was painted at the group anchor');
          groupText.add(group.key);
        }
        if (op === 'fillText' && /^(SHIP|BOS)\d+$/.test(value))
          primaries.push([value, tx, ty]);
        if (
          op !== 'stroke' ||
          !value?.points?.length ||
          strokedPaths.has(value)
        )
          continue;
        // Edge, glow and ink submit the same path. Count its geometry once.
        strokedPaths.add(value);
        const pts = value.points;
        assert.equal(pts.length % 12, 0);
        for (let i = 0; i < pts.length; i += 12) {
          const x = (pts[i + 1][0] + pts[i + 7][0]) / 2;
          const y = (pts[i + 1][1] + pts[i + 7][1]) / 2;
          const group = d.bracketGroups.find(
            (g) =>
              !groupStrokes.has(g.key) &&
              Math.abs(g.x - x) <= 0.500001 &&
              Math.abs(g.y - y) <= 0.500001,
          );
          if (group) {
            groupStrokes.add(group.key);
            continue;
          }
          let closest = null;
          let distance = Infinity;
          for (const anchor of anchors) {
            const dx = anchor[0] - x,
              dy = anchor[1] - y;
            if (
              !boxes.has(anchor[2]) &&
              Math.abs(dx) <= 0.500001 &&
              Math.abs(dy) <= 0.500001 &&
              dx * dx + dy * dy < distance
            ) {
              closest = anchor[2];
              distance = dx * dx + dy * dy;
            }
          }
          assert.ok(closest, 'bracket belongs to a projected contact');
          boxes.add(closest);
        }
      }
      assert.equal(d.boxCoverage, 'all-visible');
      assert.deepEqual(groupStrokes, groupText);
      assert.equal(groupStrokes.size, groups.size);
      assert.equal(boxes.size + groups.size, d.boxCount);
      for (const obj of contacts) {
        if (!visible.has(obj.id) || boxes.has(obj.id)) continue;
        const p = obj.position;
        const key = worldCellKey(p.x, p.y, p.z, d.bracketGroups[0]?.level);
        assert.ok(groups.has(key), 'missing bracket or group for ' + obj.id);
      }
      const plates = new Map();
      const labels = new Set();
      // origin/main has no sourceId in calloutRects. Its canvas text and
      // thresholded diagnostic rows are emitted in the same paint order.
      assert.equal(primaries.length, d.calloutRects.length);
      for (const [i, row] of d.calloutRects.entries()) {
        const id = row.sourceId ?? primaries[i][0];
        assert.equal(id, primaries[i][0]);
        plates.set(id, row);
        if (
          row.alpha > 0.5 &&
          row.x >= 390 &&
          row.x + row.w <= 1030 &&
          row.y >= 0 &&
          row.y + row.h <= height
        )
          labels.add(id);
      }
      return {
        visible,
        labels,
        boxes,
        plates,
        behindPanel,
        groupKeys,
        releases: d.recentLabelReleases,
        solve: d.didSolve,
        selected: new Set(d.labeledKeys),
        selectedCount: d.selectedCount,
        full: [...labels].filter((id) => plates.get(id).alpha >= 0.999).length,
        candidates: d.candidateCount,
        contacts: d.contactCount,
        radius: d.keyholeRadius,
        outsideBoxes: anchors.filter(
          ([x, y, id]) =>
            boxes.has(id) &&
            Math.hypot(x - width / 2, y - height / 2) > d.keyholeRadius,
        ).length,
      };
    }
    let last;
    for (let f = 0; f < 100; f++) last = paint(0, 0);
    assert.ok(last.labels.size >= 4);
    t.diagnostic(
      'Boston rest ' +
        JSON.stringify({
          contacts: last.contacts,
          boxes: last.boxes.size,
          onScreen: last.visible.size,
          outsideBoxes: last.outsideBoxes,
          candidates: last.candidates,
          selected: last.selectedCount,
          radius: last.radius,
        }),
    );
    const lostAt = new Map();
    let panEvictions = 0;
    const panEvictedKeys = [];
    let evictedBlinks = 0;
    let abrupt = 0;
    let biggestExitStep = 0;
    let vesselYields = 0;
    // A vessel plate under an aircraft as a solve finds it yields there at
    // once: vessel labels yield to aircraft as each solve places them, not
    // between solves.
    const yieldsAtSolve = (next, id) =>
      next.solve &&
      id.startsWith('SHIP') &&
      next.releases.findLast((r) => r.sourceId === id)?.reason === 'collision';
    for (const [phase, frames] of [
      ['pan', 480],
      ['zoom', 750],
    ]) {
      const count = {
        labelChanges: 0,
        boxChanges: 0,
        groupChanges: 0,
        losses: 0,
        blinks: 0,
        abrupt: 0,
      };
      let insideEvictions = 0;
      let selectedBelowHalf = 0;
      let selectedSum = 0,
        fullSum = 0,
        admissions = 0;
      let viewportExits = 0,
        panelLosses = 0,
        interiorLosses = 0,
        clipped = 0;
      let example;
      for (let f = 1; f <= frames; f++) {
        const now = phase === 'pan' ? f : 480 + f;
        const next =
          phase === 'pan' ? paint(f / frames, 0) : paint(1, f / frames);
        for (const key of last.groupKeys)
          if (!next.groupKeys.has(key)) count.groupChanges++;
        for (const key of next.groupKeys)
          if (!last.groupKeys.has(key)) count.groupChanges++;
        selectedSum += next.selectedCount;
        fullSum += next.full;
        for (const key of next.selected) {
          const id = key.slice(key.lastIndexOf(':') + 1);
          if ((next.plates.get(id)?.alpha ?? 0) < 0.5) selectedBelowHalf++;
        }
        for (const key of last.selected) {
          const id = key.slice(key.lastIndexOf(':') + 1);
          if (
            !next.selected.has(key) &&
            next.visible.has(id) &&
            !next.behindPanel.has(id)
          ) {
            insideEvictions++;
            if (phase === 'pan') panEvictedKeys.push(key);
          }
        }
        for (const key of next.selected)
          if (!last.selected.has(key)) admissions++;
        for (const { id } of contacts) {
          if (
            last.labels.has(id) &&
            !next.labels.has(id) &&
            !next.visible.has(id)
          )
            viewportExits++;
          if (!last.visible.has(id) || !next.visible.has(id)) {
            lostAt.delete(id);
            continue;
          }
          const pending = lostAt.get(id);
          if (pending && !next.selected.has(pending.key))
            pending.evicted = true;
          const previous = last.plates.get(id);
          if (
            previous &&
            previous.x >= 390 &&
            previous.x + previous.w <= 1030 &&
            previous.y >= 0 &&
            previous.y + previous.h <= height
          ) {
            const step = previous.alpha - (next.plates.get(id)?.alpha ?? 0);
            if (!(step > 1 / 6 + 1e-6 && yieldsAtSolve(next, id)))
              biggestExitStep = Math.max(biggestExitStep, step);
          }
          if (last.boxes.has(id) !== next.boxes.has(id)) count.boxChanges++;
          if (last.labels.has(id) === next.labels.has(id)) continue;
          count.labelChanges++;
          if (!next.labels.has(id)) {
            count.losses++;
            const plate = next.plates.get(id);
            if (next.behindPanel.has(id)) panelLosses++;
            else if (
              plate &&
              (plate.x < 390 ||
                plate.x + plate.w > 1030 ||
                plate.y < 0 ||
                plate.y + plate.h > height)
            )
              clipped++;
            else {
              interiorLosses++;
              const release = next.releases.findLast((r) => r.sourceId === id);
              assert.ok(
                ['panel', 'edge', 'collision', 'budget'].includes(
                  release?.reason,
                ),
                id +
                  ' needs a geometric or capacity reason for an interior release',
              );
            }
            const key = last.plates.get(id).layerId + ':' + id;
            lostAt.set(id, {
              key,
              frame: now,
              evicted: !next.selected.has(key),
            });
            if (last.plates.get(id).alpha > 0.9 && !next.plates.has(id)) {
              if (yieldsAtSolve(next, id)) vesselYields++;
              else count.abrupt++;
            }
          } else if (lostAt.has(id)) {
            if (now - lostAt.get(id).frame <= 120) {
              if (lostAt.get(id).evicted) evictedBlinks++;
              count.blinks++;
              example ??= {
                id,
                lost: lostAt.get(id).frame,
                back: now,
                solve: next.solve,
              };
            }
            lostAt.delete(id);
          }
        }
        last = next;
      }
      t.diagnostic(
        'Boston ' +
          phase +
          ' ' +
          JSON.stringify({
            ...count,
            admissions,
            avgSelected: selectedSum / frames,
            avgFull: fullSum / frames,
            viewportExits,
            panelLosses,
            interiorLosses,
            insideEvictions,
            selectedBelowHalf,
            clipped,
            endLabels: last.labels.size,
            example,
          }),
      );
      assert.ok(
        last.labels.size >= 4 && last.boxes.size >= last.labels.size,
        'coverage at end of ' + phase,
      );
      // The first patch averaged 19.79 full-alpha plates on the pan and 13.85
      // on the approach. Suppressing labels wholesale also suppresses blinks.
      assert.ok(
        fullSum / frames > (phase === 'pan' ? 18 : 12),
        'readable coverage during ' + phase,
      );
      assert.equal(
        count.blinks,
        0,
        phase + ' has no returning label loss within two seconds',
      );
      if (phase === 'pan') {
        assert.equal(
          count.groupChanges,
          0,
          'fixed-altitude pan keeps the same dense cells',
        );
        panEvictions = insideEvictions;
      }
      abrupt += count.abrupt;
    }
    const lostWhileParked = new Set();
    for (let f = 0; f < 180; f++) {
      const next = paint(1, 1);
      for (const id of last.labels) {
        if (!next.labels.has(id)) lostWhileParked.add(id);
      }
      for (const id of next.labels)
        assert.ok(
          !lostWhileParked.has(id),
          id + ' blinked while parked at 3 km',
        );
      last = next;
    }
    // Under the 7-band Metro regime (120 km), two left-edge harbor ships in
    // seed 371 lose TOP to the left panel while RIGHT collides with a neighbor
    // incumbent, and two additional harbor ships yield when Logan approach
    // aircraft sprites overlap their label slots (zero non-vessel evictions,
    // zero blinks).
    assert.ok(
      panEvictedKeys.every((k) => k.startsWith('ais-live-vessels:')),
      `unexpected non-vessel pan evictions: ${panEvictedKeys.join(', ')}`,
    );
    assert.ok(panEvictions <= 4, 'retain an incumbent with a clear alternate');
    assert.ok(
      biggestExitStep <= 1 / 6 + 1e-6,
      'a 60 fps frame advances at most one step of the 100 ms fade: ' +
        biggestExitStep,
    );
    t.diagnostic(
      `vessel plates yielding to aircraft at a solve: ${vesselYields}`,
    );
    assert.equal(abrupt, 0, 'a readable plate fades before disappearing');
    assert.equal(
      evictedBlinks,
      0,
      'a released plate cannot blink back within two seconds',
    );
  } finally {
    env.cleanup();
  }
});

test('a held plate slides to a clear side at the panel and viewport edges', () => {
  for (const boundary of ['panel', 'viewport']) {
    const width = 1000;
    const height = 700;
    const env = installEnvironment({ width, height, dpr: 1 });
    try {
      if (boundary === 'panel') {
        const panel = env.document.createElement('div');
        panel.id = 'left-panel-stack';
        panel._rect = { left: 0, top: 0, width: 390, height };
        env.document.body.appendChild(panel);
      }
      const obj = {
        id: 'HARBOR ONE',
        metric: '8KT',
        type: 'SEA',
        position: new Cesium.Cartesian3(0, 0, 6356752),
      };
      initWorldOverlay(env.viewer);
      initDetection(
        env.viewer,
        [{ id: 'ais-live-vessels', getDetectableObjects: () => [obj] }],
        () => {},
      );
      setMode('BALANCED');
      const paint = () => {
        env.advance(1000 / 60);
        env.postRender.raise();
        return getDetectionDiagnostics().calloutRects[0];
      };
      for (let i = 0; i < 60; i++) paint();
      let last = paint();
      assert.equal(last.side, 'TOP');
      let sideChanged = false,
        movingFrames = 0;
      const camera = env.viewer.camera;
      for (let i = 1; i <= (boundary === 'panel' ? 100 : 345); i++) {
        const dx = boundary === 'panel' ? -1 : 0;
        const dy = boundary === 'viewport' ? -1 : 0;
        camera.viewMatrix[12] = (dx * i * 2) / width;
        camera.viewMatrix[13] = (-dy * i * 2) / height;
        const row = paint();
        assert.equal(row?.alpha, 1);
        assert.ok(row.x >= (boundary === 'panel' ? 390 : 0) && row.y >= 0);
        if (row.side !== last.side) sideChanged = true;
        const step = Math.hypot(row.x - last.x - dx, row.y - last.y - dy);
        if (step > 0.5) movingFrames++;
        assert.ok(
          step < 25,
          boundary + ' corner changed in a single step of ' + step,
        );
        last = row;
      }
      assert.ok(
        sideChanged && movingFrames >= 3,
        boundary + ' changed side gradually',
      );
    } finally {
      env.cleanup();
    }
  }
});

test('under an NVG or FLIR tube only contacts inside the aperture are drawn or labelled', () => {
  for (const style of ['surveillance', 'thermal', null]) {
    const env = installEnvironment({ width: 900, height: 600, dpr: 1 });
    try {
      // Both side anchors remain past the cull radius after the NVG lens warp.
      const objects = [-0.98, 0, 0.98].map((x, index) => ({
        position: new Cesium.Cartesian3(x, 0, 6_356_752),
        sourceId: `flight-${index}`,
        id: `TUBE-${index}`,
        metric: 'FL120',
        type: 'AIR',
      }));
      initWorldOverlay(env.viewer);
      const forget = style
        ? registerStyleStages(env.viewer, {
            [style]: { enabled: true, uniforms: { intensity: 1 } },
          })
        : () => {};
      initDetection(
        env.viewer,
        [{ id: 'flights', getDetectableObjects: () => objects }],
        () => {},
      );
      setDetectionTuning({ densityPct: 25 });
      setMode('SPARSE');
      settleFrame(env);
      settleFrame(env);
      const diagnostics = getDetectionDiagnostics();
      if (!style) {
        // Outside a tube the floors keep the side aircraft on the map.
        assert.deepEqual(diagnostics.aircraftBracketSectors, {
          left: 1,
          front: 1,
          right: 1,
        });
      } else {
        assert.deepEqual(
          diagnostics.aircraftBracketSectors,
          { left: 0, front: 1, right: 0 },
          `${style}: nothing past the rim, whatever the outside floors say`,
        );
        assert.equal(diagnostics.visibleCount, 1);
        for (const rect of diagnostics.calloutRects ?? []) {
          const dx = Math.max(
            Math.abs(rect.x - 450),
            Math.abs(rect.x + rect.w - 450),
          );
          const dy = Math.max(
            Math.abs(rect.y - 300),
            Math.abs(rect.y + rect.h - 300),
          );
          assert.ok(
            Math.hypot(dx, dy) / 300 < 1.31,
            `${style} callout fits inside the clip`,
          );
        }
        assert.ok(
          env.detectionCtx.calls.some(([name]) => name === 'clip'),
          'the detection surface is clipped to the aperture',
        );
      }
      forget();
    } finally {
      destroyDetection();
      destroyWorldOverlay();
      env.cleanup();
    }
  }
});

test('under the NVG lens a contact is bracketed where the tube draws it', () => {
  const env = installEnvironment({ width: 900, height: 600, dpr: 1 });
  try {
    const objects = [
      {
        position: new Cesium.Cartesian3(0.5, 0.4, 6_356_752),
        sourceId: 'flight-lens',
        id: 'LENS',
        metric: 'FL120',
        type: 'AIR',
      },
    ];
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'flights', getDetectableObjects: () => objects }],
      () => {},
    );
    setDetectionTuning({ densityPct: 25 });
    setMode('SPARSE');
    for (let i = 0; i < 4; i++) settleFrame(env);
    const straight = getDetectionDiagnostics().calloutRects?.[0];
    const forget = registerStyleStages(env.viewer, {
      surveillance: { enabled: true, uniforms: { intensity: 1 } },
    });
    for (let i = 0; i < 4; i++) settleFrame(env);
    const warped = getDetectionDiagnostics().calloutRects?.[0];
    assert.ok(straight && warped, 'the contact is labelled both times');
    // The lens pulls the scene's off-centre point toward the centre.
    assert.ok(warped.x + warped.w / 2 < straight.x + straight.w / 2);
    forget();
  } finally {
    destroyDetection();
    destroyWorldOverlay();
    env.cleanup();
  }
});

test('street traffic brackets paint strictly behind ambient CCTV thumbnails while live aircraft brackets and callouts stay on top', () => {
  const env = installEnvironment({ width: 900, height: 600, dpr: 1 });
  const frame = { id: 'cam-frame-i80', width: 160, height: 90 };
  try {
    // Low altitude (1,500 m) matches street-level San Francisco I-80/I-280.
    env.viewer.camera.positionCartographic.height = 1500;
    const trafficObjects = [
      {
        position: new Cesium.Cartesian3(0.0, 0.0, 6_356_752),
        sourceId: 'veh-i80',
        id: '',
        metric: '',
        type: 'VEH',
        color: '#ef4444',
      },
    ];
    const flightObjects = [
      {
        position: new Cesium.Cartesian3(0.25, 0.2, 6_356_752),
        sourceId: 'flight-sfo',
        id: 'UAL123',
        metric: 'FL120',
        type: 'AIR',
      },
    ];
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [
        { id: 'traffic', getDetectableObjects: () => trafficObjects },
        { id: 'flights', getDetectableObjects: () => flightObjects },
      ],
      () => {},
    );
    const camEntry = createCctvThumbnailOverlayEntry({
      id: 'cam-i80',
      position: new Cesium.Cartesian3(0.02, 0.02, 6_356_752),
      title: 'TV304 -- I-80',
      frameSlot: { frame, stamp: 1 },
    });
    camEntry.horizonCull = false;
    camEntry.maxDistance = Number.POSITIVE_INFINITY;
    setOverlayEntries('cctv', [camEntry], {
      cohortLimit: 8,
      collisionCapacity: 8,
      moving: true,
      solveIntervalMs: 125,
    });

    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    // Settle detection + overlay fade-in, then record one clean single frame.
    for (let i = 0; i < 4; i++) settleFrame(env);
    env.ctx.calls.length = 0;
    env.advance(16);
    env.postRender.raise();

    const calls = env.ctx.calls;
    const strokeIndices = [];
    let thumbIdx = -1;
    let flightCalloutIdx = -1;
    for (let i = 0; i < calls.length; i++) {
      const c = calls[i];
      if (c[0] === 'stroke' && c[1] instanceof MockPath2D)
        strokeIndices.push(i);
      if (c[0] === 'drawImage' && c[1] === frame && thumbIdx < 0) thumbIdx = i;
      if (c[0] === 'fillText' && c[1] === 'UAL123' && flightCalloutIdx < 0)
        flightCalloutIdx = i;
    }
    assert.ok(thumbIdx >= 0, 'ambient CCTV thumbnail drew on z6 shared canvas');
    assert.ok(
      flightCalloutIdx >= 0,
      'live aircraft detection callout drew on z6 shared canvas',
    );
    assert.ok(
      strokeIndices.some((idx) => idx < thumbIdx),
      `street traffic VEH bracket must stroke BEFORE ambient CCTV thumbnail (strokes=${JSON.stringify(strokeIndices)}, thumb=${thumbIdx})`,
    );
    assert.ok(
      strokeIndices.some((idx) => idx > thumbIdx),
      `live aircraft AIR bracket must stroke AFTER ambient CCTV thumbnail (strokes=${JSON.stringify(strokeIndices)}, thumb=${thumbIdx})`,
    );
    assert.ok(
      thumbIdx < flightCalloutIdx,
      `ambient CCTV thumbnail (${thumbIdx}) must paint BEFORE live aircraft callout (${flightCalloutIdx})`,
    );
  } finally {
    destroyDetection();
    destroyWorldOverlay();
    env.cleanup();
  }
});

test('active 3D CCTV monitor plane clips all unselected street-traffic brackets while keeping live aircraft unclipped', () => {
  const env = installEnvironment({ width: 900, height: 600, dpr: 1 });
  try {
    // Default test camera sits at (0, 0, 6_356_752 + 1500) looking along -Z.
    // Place the 3D monitor plane at z = 6_356_752 + 20 (horizontal slab facing camera).
    env.viewer.camera.positionCartographic.height = 1500;
    env.viewer.camera.positionWC = new Cesium.Cartesian3(
      0,
      0,
      6_356_752 + 1500,
    );
    env.viewer.camera.position = env.viewer.camera.positionWC;
    const planeZ = 6_356_752 + 20;
    const monitorCorners = {
      tl: { x: -0.2, y: 0.2, z: planeZ },
      tr: { x: 0.2, y: 0.2, z: planeZ },
      br: { x: 0.2, y: -0.2, z: planeZ },
      bl: { x: -0.2, y: -0.2, z: planeZ },
    };
    const trafficObjects = [
      {
        // Background vehicle strictly behind the 3D monitor plane (z < planeZ)
        position: new Cesium.Cartesian3(0.0, 0.0, 6_356_752),
        sourceId: 'veh-bg',
        id: '',
        metric: '',
        type: 'VEH',
        color: '#22c55e',
      },
      {
        // Nearby vehicle on the camera-facing side of the infinite monitor plane
        // (WebGL draws the translucent 3D monitor quad above traffic:gpu:dots, so
        // its unselected street-traffic bracket must also clip against the quad).
        position: new Cesium.Cartesian3(0.05, 0.05, planeZ + 5),
        sourceId: 'veh-near',
        id: '',
        metric: '',
        type: 'VEH',
        color: '#ef4444',
      },
    ];
    const flightObjects = [
      {
        position: new Cesium.Cartesian3(0.25, 0.2, 6_356_752 + 500),
        sourceId: 'flight-top',
        id: 'UAL123',
        metric: 'FL120',
        type: 'AIR',
      },
    ];
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [
        { id: 'traffic', getDetectableObjects: () => trafficObjects },
        { id: 'flights', getDetectableObjects: () => flightObjects },
      ],
      () => {},
    );
    setSurfaceBracketMaskQuad('cctv-projection', monitorCorners);
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');
    for (let i = 0; i < 4; i++) settleFrame(env);

    // Record one clean single frame with the 3D monitor plane active.
    env.ctx.calls.length = 0;
    env.advance(16);
    env.postRender.raise();

    const calls = env.ctx.calls;
    const clipIdx = calls.findIndex(
      (c) => c[0] === 'clip' && c[1] === 'evenodd',
    );
    assert.ok(
      clipIdx >= 0,
      'background street-traffic brackets must apply evenodd clip around active 3D monitor plane',
    );
    const restoreAfterClipIdx = calls.findIndex(
      (c, i) => i > clipIdx && c[0] === 'restore',
    );
    assert.ok(restoreAfterClipIdx > clipIdx);
    const clippedStrokes = calls
      .map((c, i) => ({ c, i }))
      .filter(
        ({ c, i }) =>
          i > clipIdx &&
          i < restoreAfterClipIdx &&
          c[0] === 'stroke' &&
          c[1] instanceof MockPath2D,
      );
    const unclippedStrokesAfterRestore = calls
      .map((c, i) => ({ c, i }))
      .filter(
        ({ c, i }) =>
          i > restoreAfterClipIdx &&
          c[0] === 'stroke' &&
          c[1] instanceof MockPath2D,
      );
    const flightCalloutIdx = calls.findIndex(
      (c) => c[0] === 'fillText' && c[1] === 'UAL123',
    );
    const pathAvgX = (path) =>
      path.points.reduce((sum, [x]) => sum + x, 0) /
      Math.max(1, path.points.length);
    const clippedUniquePaths = [
      ...new Set(clippedStrokes.map(({ c }) => c[1])),
    ];
    const unclippedUniquePaths = [
      ...new Set(unclippedStrokesAfterRestore.map(({ c }) => c[1])),
    ];
    assert.ok(
      clippedUniquePaths.length >= 1,
      `unselected street-traffic brackets must paint inside the evenodd monitor clip (got ${clippedUniquePaths.length})`,
    );
    const clippedAllXs = clippedUniquePaths.flatMap((p) =>
      p.points.map(([x]) => x),
    );
    const hasNearX = (xs, target) => xs.some((x) => Math.abs(x - target) < 20);
    assert.ok(
      hasNearX(clippedAllXs, 450),
      'background traffic vehicle at x≈450 paints inside the evenodd clip',
    );
    assert.ok(
      hasNearX(clippedAllXs, 472.5),
      'nearby traffic vehicle at x≈472.5 also paints inside the evenodd clip (matching WebGL translucent quad over traffic:gpu:dots)',
    );
    assert.ok(
      unclippedUniquePaths.some((p) => Math.abs(pathAvgX(p) - 562.5) < 2),
      'live aircraft bracket at x≈562.5 must paint unclipped after restore',
    );
    assert.ok(
      !unclippedUniquePaths.some((p) => Math.abs(pathAvgX(p) - 472.5) < 2),
      'unselected traffic vehicles must never paint unclipped over the 3D monitor plane',
    );
    assert.ok(
      flightCalloutIdx > restoreAfterClipIdx,
      'live aircraft callout paints unclipped after monitor clip restore',
    );

    // Clearing the monitor plane on a stationary camera must immediately drop
    // the evenodd clip on the very next frame.
    setSurfaceBracketMaskQuad('cctv-projection', null);
    env.ctx.calls.length = 0;
    env.advance(16);
    env.postRender.raise();
    assert.equal(
      env.ctx.calls.some((c) => c[0] === 'clip' && c[1] === 'evenodd'),
      false,
      'clearing the 3D monitor plane removes the evenodd clip immediately',
    );

    // Re-registering and clearing via clearOverlaySource on a quad-only source
    // (never registered with setOverlayEntries) also clears the mask.
    setSurfaceBracketMaskQuad('cctv-quad-only', monitorCorners);
    clearOverlaySource('cctv-quad-only');
    env.ctx.calls.length = 0;
    env.advance(16);
    env.postRender.raise();
    assert.equal(
      env.ctx.calls.some((c) => c[0] === 'clip' && c[1] === 'evenodd'),
      false,
      'clearOverlaySource clears a quad-only unregistered source mask immediately',
    );

    // Setting a registered source alpha to 0 suspends its clip immediately.
    setOverlayEntries('cctv-projection', []);
    setSurfaceBracketMaskQuad('cctv-projection', monitorCorners);
    setOverlaySourceAlpha('cctv-projection', 0);
    env.ctx.calls.length = 0;
    env.advance(16);
    env.postRender.raise();
    assert.equal(
      env.ctx.calls.some((c) => c[0] === 'clip' && c[1] === 'evenodd'),
      false,
      'setOverlaySourceAlpha(id, 0) suspends the 3D monitor plane mask clip',
    );
  } finally {
    destroyDetection();
    destroyWorldOverlay();
    env.cleanup();
  }
});

test('3D monitor plane clip rejects fully near-clipped monitors, clips partially near-clipped monitors, and subdivides curved edges under lens warp', () => {
  const env = installEnvironment({ width: 1000, height: 1000, dpr: 1 });
  try {
    // Standard right-handed perspective matrix looking down -Z from eyeZ
    // above Earth's north pole with near = 1 m, far = 1000 m, 90° FOV.
    const near = 1;
    const far = 1000;
    const eyeZ = 6_356_752 + 100;
    const persp = Cesium.Matrix4.fromArray([
      1,
      0,
      0,
      0,
      0,
      1,
      0,
      0,
      0,
      0,
      -(far + near) / (far - near),
      -1,
      0,
      0,
      -(2 * far * near) / (far - near),
      0,
    ]);
    env.viewer.camera.positionCartographic.height = 100;
    env.viewer.camera.positionWC = new Cesium.Cartesian3(0, 0, eyeZ);
    env.viewer.camera.position = env.viewer.camera.positionWC;
    env.viewer.camera.viewMatrix = Cesium.Matrix4.fromTranslation(
      new Cesium.Cartesian3(0, 0, -eyeZ),
    );
    env.viewer.camera.frustum.projectionMatrix = persp;
    // Place one background traffic vehicle at z = eyeZ - 10 (center of viewport).
    const trafficObjects = [
      {
        position: new Cesium.Cartesian3(0, 0, eyeZ - 10),
        sourceId: 'veh-bg-near',
        id: '',
        metric: '',
        type: 'VEH',
      },
    ];
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'traffic', getDetectableObjects: () => trafficObjects }],
      () => {},
    );
    setDetectionTuning({ densityPct: 100 });
    setMode('DENSE');

    // 1. Fully between eye (z=eyeZ) and near plane (z=eyeZ-1): z = eyeZ - 0.5
    // -> z + w < 0. Must NOT clip background brackets.
    setSurfaceBracketMaskQuad('cctv-projection', {
      tl: { x: -2, y: 2, z: eyeZ - 0.5 },
      tr: { x: 2, y: 2, z: eyeZ - 0.5 },
      br: { x: 2, y: -2, z: eyeZ - 0.5 },
      bl: { x: -2, y: -2, z: eyeZ - 0.5 },
    });
    for (let i = 0; i < 4; i++) settleFrame(env);
    env.ctx.calls.length = 0;
    env.advance(16);
    env.postRender.raise();
    assert.equal(
      env.ctx.calls.some((c) => c[0] === 'clip' && c[1] === 'evenodd'),
      false,
      'monitor strictly closer than camera near plane must not emit an evenodd clip',
    );

    // 2. Partially near-clipped monitor straddling z = eyeZ - 0.5 .. eyeZ - 4.0:
    // Must emit a valid clip polygon with all vertices inside [0, 1000].
    setSurfaceBracketMaskQuad('cctv-projection', {
      tl: { x: -1, y: 1, z: eyeZ - 4 },
      tr: { x: 1, y: 1, z: eyeZ - 4 },
      br: { x: 1, y: -1, z: eyeZ - 0.5 },
      bl: { x: -1, y: -1, z: eyeZ - 0.5 },
    });
    env.ctx.calls.length = 0;
    env.advance(16);
    env.postRender.raise();
    const partialClipIdx = env.ctx.calls.findIndex(
      (c) => c[0] === 'clip' && c[1] === 'evenodd',
    );
    assert.ok(
      partialClipIdx >= 0,
      'partially near-clipped monitor still clips its visible portion',
    );
    const partialVerts = env.ctx.calls
      .slice(0, partialClipIdx)
      .filter((c) => c[0] === 'moveTo' || c[0] === 'lineTo');
    assert.ok(partialVerts.length >= 3);
    for (const [, vx, vy] of partialVerts) {
      assert.ok(
        vx >= -1e-6 && vx <= 1000 + 1e-6 && vy >= -1e-6 && vy <= 1000 + 1e-6,
        `clipped vertex (${vx}, ${vy}) stays inside viewport`,
      );
    }

    // 3. Under surveillance barrel lens distortion, wide monitor edges must
    // subdivide so the curved top edge follows the warped monitor (covering
    // midpoint y=280 instead of chord y=294.6).
    const forget = registerStyleStages(env.viewer, {
      surveillance: { enabled: true, uniforms: { intensity: 1 } },
    });
    setSurfaceBracketMaskQuad('cctv-projection', {
      tl: { x: -3.5, y: 2.5, z: eyeZ - 5 },
      tr: { x: 3.5, y: 2.5, z: eyeZ - 5 },
      br: { x: 3.5, y: -2.5, z: eyeZ - 5 },
      bl: { x: -3.5, y: -2.5, z: eyeZ - 5 },
    });
    env.ctx.calls.length = 0;
    env.advance(16);
    env.postRender.raise();
    const warpClipIdx = env.ctx.calls.findIndex(
      (c) => c[0] === 'clip' && c[1] === 'evenodd',
    );
    assert.ok(warpClipIdx >= 0, 'warped monitor emits evenodd clip');
    const warpVerts = env.ctx.calls
      .slice(0, warpClipIdx)
      .filter((c) => c[0] === 'moveTo' || c[0] === 'lineTo');
    assert.ok(
      warpVerts.length > 12,
      `surveillance lens warp subdivides monitor edges (got ${warpVerts.length} vertices)`,
    );
    const topMid = warpVerts.find(
      ([, vx, vy]) => Math.abs(vx - 500) < 30 && vy < 500,
    );
    assert.ok(
      topMid && topMid[2] < 270,
      `subdivided top edge bows outward to follow lens distortion (topMid=${JSON.stringify(topMid)})`,
    );
    forget();
  } finally {
    destroyDetection();
    destroyWorldOverlay();
    env.cleanup();
  }
});

test('traffic frame shape paints thin hairline rect + strong additive corners using unified theme colors in free->slow->jam order with zero dark casing', () => {
  const env = installEnvironment({ width: 1000, height: 800, dpr: 1 });
  // Set street altitude (200 m) so allGlyphs is active and groupBrackets is false.
  env.viewer.camera.positionCartographic.height = 200;
  env.viewer.camera.positionWC = new Cesium.Cartesian3(0, 0, 6356752 + 200);
  try {
    const posAt = (sx, sy) =>
      new Cesium.Cartesian3(
        (sx / 1000 - 0.5) * 2,
        (0.5 - sy / 800) * 2,
        6356752,
      );
    const items = [
      // Emit jam before free/slow to prove draw order is free -> slow -> jam regardless of input order.
      {
        sourceId: 'v-jam',
        id: '',
        type: 'VEH',
        tier: 'veh_jam',
        position: posAt(420, 400),
        bracketShape: 'frame',
        bracketHalfWidth: 10,
        bracketHalfHeight: 4, // below legacy min 6 -> must stay 4 (min 3 for frames)
        bracketAlpha: 1,
        bracketCasing: false,
      },
      {
        sourceId: 'v-slow',
        id: '',
        type: 'VEH',
        tier: 'veh_slow',
        position: posAt(460, 400),
        bracketShape: 'frame',
        bracketHalfWidth: 10,
        bracketHalfHeight: 4,
        bracketAlpha: 1,
        bracketCasing: false,
      },
      {
        sourceId: 'v-free',
        id: '',
        type: 'VEH',
        tier: 'veh_free',
        position: posAt(500, 400),
        bracketShape: 'frame',
        bracketHalfWidth: 10,
        bracketHalfHeight: 4,
        bracketAlpha: 0.75,
        bracketCasing: false,
      },
      // Corridor JAM callout uses half-bracket and keeps default theme #e05252.
      {
        sourceId: 'jam:1',
        id: 'JAM',
        metric: '20%',
        type: 'VEH',
        tier: 'veh_jam',
        salience: 2,
        position: posAt(580, 400),
        bracketShape: 'half',
        bracketHalfWidth: 8,
        bracketHalfHeight: 8,
        bracketAlpha: 0.92,
      },
    ];
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [{ id: 'traffic', getDetectableObjects: () => items }],
      () => {},
    );
    setDetectionStyle('normal');
    setMode('DENSE');

    env.ctx.calls.length = 0;
    env.advance(150);
    env.postRender.raise();

    const strokeCalls = env.ctx.calls.filter((c) => c[0] === 'stroke');
    const rectStrokes = strokeCalls.filter(
      ([, path]) => path?.rects?.length > 0,
    );
    assert.equal(
      rectStrokes.length,
      3,
      `expected 3 thin-rect frame passes (free/slow/jam), got ${rectStrokes.length}`,
    );

    // Every frame color emits 3 consecutive strokes: thin rect (0.8) + corner bloom (2.4) + strong corners (1.2), zero #05080C.
    const frameColorOrder = [];
    for (const rectStroke of rectStrokes) {
      const idx = strokeCalls.indexOf(rectStroke);
      const [thin, bloom, strong] = [
        strokeCalls[idx],
        strokeCalls[idx + 1],
        strokeCalls[idx + 2],
      ];
      assert.equal(thin[2], bloom[2]);
      assert.equal(thin[2], strong[2]);
      assert.notEqual(thin[2], '#05080C');
      assert.equal(thin[3], 0.8, 'pass 1 thin hairline rect width is 0.8');
      assert.equal(bloom[3], 2.4, 'pass 2 additive corner glow width is 2.4');
      assert.equal(strong[3], 1.2, 'pass 3 strong corner core width is 1.2');
      assert.equal(bloom[1], strong[1], 'passes 2 and 3 share the corner path');
      assert.ok(bloom[1].points.length === 12, 'corner path holds 4 L-corners');
      const [, , rw, rh] = thin[1].rects[0];
      assert.equal(rw, 20, 'frame rect width matches 2 * halfW');
      assert.equal(rh, 8, 'frame rect height respects min half-size 3 (not 6)');
      frameColorOrder.push(thin[2]);
    }
    assert.deepEqual(frameColorOrder, [
      DETECTION_THEME_MAP._default.tiers.veh_free,
      DETECTION_THEME_MAP._default.tiers.veh_slow,
      DETECTION_THEME_MAP._default.tiers.veh_jam,
    ]);

    // Under non-default presets (e.g. surveillance), frames use the preset palette.
    setDetectionStyle('surveillance');
    env.ctx.calls.length = 0;
    env.advance(150);
    env.postRender.raise();
    const survFrameColors = [
      ...new Set(
        env.ctx.calls
          .filter((c) => c[0] === 'stroke' && c[1]?.rects?.length > 0)
          .map((c) => c[2]),
      ),
    ];
    assert.deepEqual(survFrameColors, [
      DETECTION_THEME_MAP.surveillance.tiers.veh_free,
      DETECTION_THEME_MAP.surveillance.tiers.veh_slow,
      DETECTION_THEME_MAP.surveillance.tiers.veh_jam,
    ]);
  } finally {
    destroyDetection();
    destroyWorldOverlay();
    env.cleanup();
  }
});

test('unselected vessel labels are hard-blocked over aircraft sprites as each solve places them, unchanged between solves, while emphasized vessels stay preserved', () => {
  const env = installEnvironment({ width: 1000, height: 800, dpr: 1 });
  // District/street altitude (500 m): groupBrackets is false and hasSurfaceMarkers is false,
  // proving vessel-vs-aircraft protection works in ALL regimes.
  env.viewer.camera.positionCartographic.height = 500;
  env.viewer.camera.positionWC = new Cesium.Cartesian3(0, 0, 6356752 + 500);
  try {
    const posAt = (sx, sy) =>
      new Cesium.Cartesian3(
        (sx / 1000 - 0.5) * 2,
        (0.5 - sy / 800) * 2,
        6356752,
      );
    const vesselNormal = {
      sourceId: 'v-normal',
      id: 'MV HARBOR',
      metric: '12 kt',
      type: 'SEA',
      position: posAt(500, 400),
      bracketHalfWidth: 10,
      bracketHalfHeight: 10,
    };
    const vesselEmphasized = {
      sourceId: 'v-em',
      id: 'MV MAYDAY',
      metric: '9 kt',
      type: 'SEA',
      tier: 'emergency',
      position: posAt(260, 400),
      bracketHalfWidth: 10,
      bracketHalfHeight: 10,
    };

    // Place aircraft initially far away so both vessel labels settle cleanly.
    let planePos = posAt(900, 120);
    let planeEmPos = posAt(900, 160);
    const flights = [
      {
        sourceId: 'air-1',
        id: 'UAL123',
        metric: 'FL050',
        type: 'AIR',
        position: planePos,
        bracketHalfWidth: 90,
        bracketHalfHeight: 45,
      },
      {
        sourceId: 'air-2',
        id: 'DAL456',
        metric: 'FL050',
        type: 'AIR',
        position: planeEmPos,
        bracketHalfWidth: 90,
        bracketHalfHeight: 45,
      },
    ];

    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [
        {
          id: 'ais-live-vessels',
          getDetectableObjects: () => [vesselNormal, vesselEmphasized],
        },
        { id: 'flights', getDetectableObjects: () => flights },
      ],
      () => {},
    );
    setMode('DENSE');

    const paint = (dt = 16) => {
      env.advance(dt);
      env.postRender.raise();
      return getDetectionDiagnostics();
    };

    const hasCallout = (d, sourceId) =>
      d.calloutRects.some(
        (r) => r.layerId === 'ais-live-vessels' && r.sourceId === sourceId,
      );

    // Warm up on fresh solve frames until both vessel boxes and labels settle cleanly.
    paint(16);
    let diag = paint(200);
    assert.equal(diag.didSolve, true);
    assert.ok(
      hasCallout(diag, 'v-normal'),
      `unselected vessel label paints when clear of aircraft (got ${JSON.stringify(diag.calloutRects)})`,
    );
    assert.ok(
      hasCallout(diag, 'v-em'),
      'emphasized vessel label paints when clear of aircraft',
    );

    // 1. Between solves: move aircraft directly onto BOTH vessels so all 4
    // candidate label corners overlap the aircraft sprite. No aircraft is
    // read for vessel labels between solves: both stay as the solve left
    // them until the next solve.
    flights[0].position.x = vesselNormal.position.x;
    flights[0].position.y = vesselNormal.position.y;
    flights[1].position.x = vesselEmphasized.position.x;
    flights[1].position.y = vesselEmphasized.position.y;

    diag = paint(16);
    assert.equal(
      diag.didSolve,
      false,
      'this frame must be a cached non-solve frame',
    );
    assert.ok(
      hasCallout(diag, 'v-normal'),
      'unselected vessel label stays as of the solve between solves',
    );
    assert.ok(
      hasCallout(diag, 'v-em'),
      'emphasized vessel label stays preserved on cached frame',
    );

    // 2. The next solve decides again with aircraft covering both vessels:
    // the unselected vessel is hard-rejected, the emphasized one stays.
    diag = paint(200);
    assert.equal(diag.didSolve, true, 'this frame must be a fresh solve frame');
    assert.equal(
      hasCallout(diag, 'v-normal'),
      false,
      'unselected vessel label is hard-rejected at the solve when all sides overlap aircraft',
    );
    assert.ok(
      hasCallout(diag, 'v-em'),
      'emphasized vessel label stays preserved on fresh-solve frame',
    );

    // 3. Between solves it stays rejected, the aircraft still there or gone.
    diag = paint(16);
    assert.equal(diag.didSolve, false);
    assert.equal(
      hasCallout(diag, 'v-normal'),
      false,
      'rejected as of the solve, unchanged between solves',
    );
    flights[0].position.x = posAt(900, 120).x;
    flights[0].position.y = posAt(900, 120).y;
    diag = paint(16);
    assert.equal(diag.didSolve, false);
    assert.equal(
      hasCallout(diag, 'v-normal'),
      false,
      'the aircraft gone, still rejected until the next solve',
    );
  } finally {
    destroyDetection();
    destroyWorldOverlay();
    env.cleanup();
  }
});

test('aircraft entering the viewport between solves suppress an overlapping unselected vessel label from the next solve, across street, continental, and globe altitudes with getDetectableObjectById', () => {
  for (const altitudeM of [500, 3_000_000, 12_000_000]) {
    const env = installEnvironment({ width: 1000, height: 800, dpr: 1 });
    env.viewer.camera.positionCartographic.height = altitudeM;
    env.viewer.camera.positionWC = new Cesium.Cartesian3(
      0,
      0,
      6356752 + altitudeM,
    );
    try {
      const posAt = (sx, sy) =>
        new Cesium.Cartesian3(
          (sx / 1000 - 0.5) * 2,
          (0.5 - sy / 800) * 2,
          6356752,
        );
      const vessel = {
        sourceId: 'v-normal',
        id: 'MV HARBOR',
        metric: '12 kt',
        type: 'SEA',
        position: posAt(500, 400),
        bracketHalfWidth: 10,
        bracketHalfHeight: 10,
      };
      const aircraft = {
        sourceId: 'air-entry',
        id: 'UAL789',
        metric: 'FL050',
        type: 'AIR',
        // Starts just outside the viewport on the initial solve so it has no
        // prior box state or screen-space footprint.
        position: posAt(-160, 400),
        bracketHalfWidth: 90,
        bracketHalfHeight: 45,
      };

      initWorldOverlay(env.viewer);
      initDetection(
        env.viewer,
        [
          {
            id: 'ais-live-vessels',
            getDetectableObjects: () => [vessel],
            getDetectableObjectById: (id) =>
              id === 'v-normal' ? vessel : null,
          },
          {
            id: 'flights',
            getDetectableObjects: () => [aircraft],
            getDetectableObjectById: (id) =>
              id === 'air-entry' ? aircraft : null,
          },
        ],
        () => {},
      );
      setMode('DENSE');

      const paint = (dt = 16) => {
        env.advance(dt);
        env.postRender.raise();
        return getDetectionDiagnostics();
      };
      const hasCallout = (d) =>
        d.calloutRects.some(
          (r) => r.layerId === 'ais-live-vessels' && r.sourceId === 'v-normal',
        );

      // Solve while aircraft is offscreen: vessel callout paints cleanly.
      paint(16);
      let diag = paint(200);
      assert.equal(diag.didSolve, true);
      assert.equal(
        hasCallout(diag),
        true,
        `vessel label paints while aircraft is offscreen (alt=${altitudeM})`,
      );

      // Fly aircraft directly from offscreen onto the vessel on non-solve
      // frames: the label stays as the solve placed it.
      aircraft.position.x = vessel.position.x;
      aircraft.position.y = vessel.position.y;
      for (const stepMs of [16, 32, 48]) {
        diag = paint(stepMs);
        assert.equal(
          diag.didSolve,
          false,
          `expected cached non-solve frame (+${stepMs} ms, alt=${altitudeM})`,
        );
        assert.equal(
          hasCallout(diag),
          true,
          `the vessel label stays until the next solve (+${stepMs} ms, alt=${altitudeM})`,
        );
      }
      // The next solve places it against the aircraft: suppressed.
      diag = paint(200);
      assert.equal(diag.didSolve, true);
      assert.equal(
        hasCallout(diag),
        false,
        `viewport-entry aircraft suppresses the overlapping vessel label at the next solve (alt=${altitudeM})`,
      );
    } finally {
      destroyDetection();
      destroyWorldOverlay();
      env.cleanup();
    }
  }
});

test('viewport-clipped aircraft edge sliver preserves narrow horizontal extent without squaring', () => {
  const env = installEnvironment({ width: 1000, height: 800, dpr: 1 });
  env.viewer.camera.positionCartographic.height = 500;
  env.viewer.camera.positionWC = new Cesium.Cartesian3(0, 0, 6356752 + 500);
  try {
    const posAt = (sx, sy) =>
      new Cesium.Cartesian3(
        (sx / 1000 - 0.5) * 2,
        (0.5 - sy / 800) * 2,
        6356752,
      );
    // Aircraft halfW=90 centered at sx=-85 -> only 5 px visible at [0..5] on screen.
    // A vessel at sx=60 (label left around ~74) must stay completely unblocked.
    const aircraft = {
      sourceId: 'air-edge',
      id: 'EDGE1',
      metric: 'FL050',
      type: 'AIR',
      position: posAt(-85, 400),
      bracketHalfWidth: 90,
      bracketHalfHeight: 90,
    };
    const vessel = {
      sourceId: 'v-clear',
      id: 'MV CLEAR',
      metric: '10 kt',
      type: 'SEA',
      position: posAt(60, 400),
      bracketHalfWidth: 10,
      bracketHalfHeight: 10,
    };
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [
        { id: 'ais-live-vessels', getDetectableObjects: () => [vessel] },
        { id: 'flights', getDetectableObjects: () => [aircraft] },
      ],
      () => {},
    );
    setMode('DENSE');
    env.advance(16);
    env.postRender.raise();
    env.advance(200);
    env.postRender.raise();
    const diag = getDetectionDiagnostics();
    assert.ok(
      diag.calloutRects.some(
        (r) => r.layerId === 'ais-live-vessels' && r.sourceId === 'v-clear',
      ),
      'narrow 5 px aircraft sliver at left edge must not expand horizontally to block vessel at x=60',
    );
  } finally {
    destroyDetection();
    destroyWorldOverlay();
    env.cleanup();
  }
});

test('non-square aircraft exclusion footprint preserves vertically clear vessel labels', () => {
  const env = installEnvironment({ width: 1000, height: 800, dpr: 1 });
  env.viewer.camera.positionCartographic.height = 500;
  env.viewer.camera.positionWC = new Cesium.Cartesian3(0, 0, 6356752 + 500);
  try {
    const posAt = (sx, sy) =>
      new Cesium.Cartesian3(
        (sx / 1000 - 0.5) * 2,
        (0.5 - sy / 800) * 2,
        6356752,
      );
    // Aircraft 162x92 centered at (500, 400): vertical footprint ends at y=492 (+6 pad = 498).
    // Vessel at (500, 540) has its label safely below y=507 (>15 px vertical clearance).
    const aircraft = {
      sourceId: 'air-rect',
      id: 'RECT1',
      metric: 'FL050',
      type: 'AIR',
      position: posAt(500, 400),
      bracketHalfWidth: 162,
      bracketHalfHeight: 92,
    };
    const vessel = {
      sourceId: 'v-below',
      id: 'MV BELOW',
      metric: '12 kt',
      type: 'SEA',
      position: posAt(500, 540),
      bracketHalfWidth: 10,
      bracketHalfHeight: 10,
    };
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [
        { id: 'ais-live-vessels', getDetectableObjects: () => [vessel] },
        { id: 'flights', getDetectableObjects: () => [aircraft] },
      ],
      () => {},
    );
    setMode('DENSE');
    env.advance(16);
    env.postRender.raise();
    env.advance(200);
    env.postRender.raise();
    assert.ok(
      getDetectionDiagnostics().calloutRects.some(
        (r) => r.layerId === 'ais-live-vessels' && r.sourceId === 'v-below',
      ),
      'rectangular 162x92 aircraft must not square its vertical extent to suppress vessel label below it',
    );
    // Also verify cached non-solve frame preserves the rectangular exclusion bounds.
    env.advance(16);
    env.postRender.raise();
    assert.equal(getDetectionDiagnostics().didSolve, false);
    assert.ok(
      getDetectionDiagnostics().calloutRects.some(
        (r) => r.layerId === 'ais-live-vessels' && r.sourceId === 'v-below',
      ),
      'non-solve cached frame must also preserve rectangular aircraft exclusion bounds',
    );
  } finally {
    destroyDetection();
    destroyWorldOverlay();
    env.cleanup();
  }
});

test('labels are picked anew once a source that was still listing has listed all, with nothing else asking', () => {
  const env = installEnvironment();
  const source = new DetectionSource();
  const place = (id, x) => {
    const slot = source.slotFor(id);
    source.setPoint(slot, new Cesium.Cartesian3(x, 0, 6_356_752));
    source.setType(slot, 'FIRE');
    source.setTier(slot, 'fire');
    source.setLabel(slot, id);
    source.setFlags(slot, 0);
    source.setNoSize(slot);
    return slot;
  };
  const paint = (ms) => {
    env.advance(ms);
    env.postRender.raise();
    return getDetectionDiagnostics();
  };
  try {
    initWorldOverlay(env.viewer);
    source.setOrder([place('FIRST', 0)], 1);
    initDetection(
      env.viewer,
      [{ id: 'local-firms', getDetectionSource: () => source }],
      () => {},
    );
    setMode('DENSE');
    paint(250);
    paint(250);
    const { solveRevision } = getDetectionDiagnostics();
    source.listing = true;
    assert.equal(paint(5).solveRevision, solveRevision);
    source.setOrder([source.slotOf('FIRST'), place('SECOND', 10_000)], 2);
    source.listing = false;
    assert.equal(paint(5).solveRevision, solveRevision);
    // Its next paint, too soon for the regular one, picks them.
    assert.equal(paint(5).solveRevision, solveRevision + 1);
    assert.equal(getDetectionDiagnostics().observationCount, 2);
    assert.equal(paint(5).solveRevision, solveRevision + 1);
  } finally {
    env.cleanup();
  }
});

test('a source still listing with every contact past the horizon is asked each paint, and forces no solve', () => {
  const env = installEnvironment();
  const source = new DetectionSource();
  source.setHorizonCulls(true, 0, true);
  const slot = source.slotFor('FAR');
  source.setPoint(slot, new Cesium.Cartesian3(0, 0, -6_356_752));
  source.setType(slot, 'FIRE');
  source.setTier(slot, 'fire');
  source.setLabel(slot, 'FAR');
  source.setNoSize(slot);
  source.setOrder([slot], 1);
  source.listing = true;
  let asked = 0;
  const seen = detectableLayer();
  try {
    initWorldOverlay(env.viewer);
    initDetection(
      env.viewer,
      [
        seen,
        {
          id: 'local-firms',
          getDetectionSource: () => {
            asked++;
            return source;
          },
        },
      ],
      () => {},
    );
    setMode('DENSE');
    for (let i = 0; i < 2; i++) {
      env.advance(250);
      env.postRender.raise();
    }
    const { solveRevision } = getDetectionDiagnostics();
    asked = 0;
    for (let i = 0; i < 6; i++) {
      env.advance(5);
      env.postRender.raise();
    }
    assert.equal(asked, 6);
    assert.equal(getDetectionDiagnostics().solveRevision, solveRevision);
  } finally {
    env.cleanup();
  }
});
