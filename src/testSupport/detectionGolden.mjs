/**
 * Goldens of the detection overlay: seeded scenes run through the real
 * `detection.js` and `worldOverlay.js`, frame by frame, on a fake clock, with
 * everything each frame produced recorded in one plain record:
 *
 * - `draw`: every call made on the overlay's 2D contexts (method names and
 *   arguments, numbers rounded to hundredths; property writes such as
 *   `fillStyle` as `name=value`; a `Path2D` by its own commands);
 * - `boxes`: the contacts holding a box, in the scenes' candidate order, each
 *   with whether it is selected, its admission alpha, its fade and whether it
 *   painted on the pass that last saw it;
 * - `labels`: the label arbiter's render entries of the frame, in paint
 *   order: key, corner, solve rank, admitted (selected) or leaving, alpha;
 * - `releases`: the frame's label releases by reason and its new evictions;
 * - `diagnostics`: `getDetectionDiagnostics()`, less the measured durations;
 * - `requests`: the renders the frame asked for, the timers it fired and
 *   the mode changes it announced.
 *
 * A scene runs alone in its own process (`detectionGoldenRun.mjs`), so the
 * module state a run leaves behind (counters, pools) never reaches another.
 * `compareRuns` finds the first frame two runs differ at and says how.
 *
 * Renderers: detection's horizon test goes through the renderer's query
 * port, `isOccludedAt` (numbers) where the port has it, as Cesium's does,
 * else `isOccluded` (a point), as the stub renderer's: a run takes either
 * (`RENDERERS`), and both give the same frames.
 *
 * Code paths: a run takes a variant, a module whose default export may have
 * `beforeInit(ctx)`, `afterInit(ctx)` and `afterFrame(ctx)` (each may return
 * a promise, awaited) and `probe` (in place of `defaultProbe`, to read boxes
 * and labels where the variant keeps them). `ctx` is
 * `{viewer, env, scene, renderer, frame}`.
 */
import { createHash } from 'node:crypto';
import * as Cesium from 'cesium';
import { createCesiumQuery } from '../render/cesium/query.js';
import { bindRenderer } from '../render/rendererOf.js';
import { horizonFrom } from '../geo/horizon.js';
import { fakeSceneFrame } from './fakeCesiumScene.mjs';
import { rng } from './rng.mjs';
import { LabelArbiter } from '../data/labelArbiter.js';
import {
  destroyDetection,
  getDetectionDiagnostics,
  initDetection,
  setDetectionTuning,
  setMode,
} from '../data/detection.js';
import {
  destroyWorldOverlay,
  initWorldOverlay,
} from '../overlays/worldOverlay.js';
import { setKeyholeFadeTuning } from '../celestialRing.js';

/** The renderers whose horizon test detection is run against. */
export const RENDERERS = Object.freeze({
  /** Cesium's query port: `isOccluded` and the numeric `isOccludedAt`. */
  cesium: 'cesium',
  /** A query port with `isOccluded` only (the stub renderer's test). */
  isOccluded: 'isOccluded',
});

/** The polar radius: a point `(x, y, POLE)` sits on the surface. */
const POLE = 6_356_752;
/** First reading of the fake clock, in ms. */
const CLOCK_START_MS = 10_000;
/** The scene clock's epoch (`viewer.clock.currentTime` at `CLOCK_START_MS`). */
const EPOCH = Cesium.JulianDate.fromIso8601('2026-01-01T00:00:00Z');

// ---------------------------------------------------------------------------
// Recording contexts
// ---------------------------------------------------------------------------

/** A number to hundredths, with `-0` as `0`; other values as they are. */
function round(value) {
  if (typeof value !== 'number') return value;
  if (!Number.isFinite(value)) return String(value);
  const r = Math.round(value * 100) / 100;
  return r === 0 ? 0 : r;
}

/** A canvas argument in text: numbers rounded, paths by their commands. */
function argText(value) {
  if (value instanceof RecordingPath2D) return `path[${value.ops.join(' ')}]`;
  if (value && typeof value === 'object') {
    if (value.__gradient) return value.__gradient;
    if (Array.isArray(value)) return `[${value.map(argText).join(',')}]`;
    if (value.width !== undefined && value.height !== undefined)
      return `canvas(${round(value.width)}x${round(value.height)})`;
    return 'object';
  }
  return String(round(value));
}

/** `Path2D` that keeps its commands, so a stroked path is recorded whole. */
export class RecordingPath2D {
  constructor(from) {
    this.ops = from instanceof RecordingPath2D ? [...from.ops] : [];
  }
}
for (const name of [
  'moveTo',
  'lineTo',
  'rect',
  'roundRect',
  'arc',
  'arcTo',
  'ellipse',
  'quadraticCurveTo',
  'bezierCurveTo',
  'closePath',
]) {
  RecordingPath2D.prototype[name] = function (...args) {
    this.ops.push(`${name}(${args.map(argText).join(',')})`);
  };
}
RecordingPath2D.prototype.addPath = function (path) {
  this.ops.push(`addPath(${argText(path)})`);
};

/**
 * A 2D context that draws nothing and writes each call and property write,
 * as text, to `log` under `name`. `measureText` measures 6 px a character.
 */
function recordingContext(name, log, counter) {
  const props = {
    font: '10px monospace',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    lineCap: 'butt',
    lineJoin: 'miter',
    shadowBlur: 0,
    shadowColor: 'transparent',
    filter: 'none',
  };
  const gradient = (kind, args) => {
    const id = `${kind}#${counter.gradients++}(${args.map(argText).join(',')})`;
    log.push(`${name}.${id}`);
    return {
      __gradient: id,
      addColorStop(offset, color) {
        log.push(`${name}.${id}.stop(${argText(offset)},${color})`);
      },
    };
  };
  const methods = {
    measureText(text) {
      return {
        width: String(text).length * 6,
        actualBoundingBoxAscent: 8,
        actualBoundingBoxDescent: 2,
      };
    },
    createLinearGradient: (...args) => gradient('linear', args),
    createRadialGradient: (...args) => gradient('radial', args),
    createConicGradient: (...args) => gradient('conic', args),
    createPattern: () => ({ __gradient: 'pattern' }),
    getLineDash: () => [],
    getTransform: () => new Cesium.Matrix3(),
    isPointInPath: () => false,
  };
  return new Proxy(props, {
    get(target, key) {
      if (typeof key !== 'string') return undefined;
      if (key in methods) return methods[key];
      if (key in target) return target[key];
      if (key === 'canvas') return undefined;
      return (...args) => {
        log.push(`${name}.${key}(${args.map(argText).join(',')})`);
      };
    },
    set(target, key, value) {
      target[key] = value;
      log.push(`${name}.${String(key)}=${argText(value)}`);
      return true;
    },
  });
}

// ---------------------------------------------------------------------------
// Host
// ---------------------------------------------------------------------------

/**
 * Install the page the overlay paints into, a Cesium-shaped viewer double,
 * the fake clock and fake timers. Process-wide: one host a process.
 */
export function installHost({ width, height, altitudeM }) {
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    performance: globalThis.performance,
    Path2D: globalThis.Path2D,
    getComputedStyle: globalThis.getComputedStyle,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    dateNow: Date.now,
    random: Math.random,
  };
  let now = CLOCK_START_MS;
  const log = [];
  const counter = { gradients: 0, canvases: 0 };
  const makeCanvas = (ctxName) => {
    const ctx = recordingContext(ctxName, log, counter);
    return {
      width,
      height,
      clientWidth: width,
      clientHeight: height,
      style: {},
      dataset: {},
      getContext: () => ctx,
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
      addEventListener() {},
      removeEventListener() {},
    };
  };
  const sharedCanvas = makeCanvas('overlay');
  const detectionSurface = makeCanvas('detection');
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
  const event = () => {
    const listeners = new Set();
    return {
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
  };
  const postRender = event();
  const moveEnd = event();
  let renderRequests = 0;
  const viewer = {
    container,
    clock: { currentTime: Cesium.JulianDate.clone(EPOCH) },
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
      positionWC: new Cesium.Cartesian3(0, 0, POLE + altitudeM),
      positionCartographic: { latitude: 0, longitude: 0, height: altitudeM },
      heading: 0,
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

  // Timers run on the fake clock, in order, when a frame steps past them.
  const timers = new Map();
  let timerSeq = 1;
  globalThis.setTimeout = (fn, delay = 0) => {
    const id = timerSeq++;
    timers.set(id, { id, at: now + Math.max(0, Number(delay) || 0), fn });
    return id;
  };
  globalThis.clearTimeout = (id) => {
    timers.delete(id);
  };
  const random = rng(0x5eed);
  Math.random = random;
  Date.now = () => EPOCH_UNIX_MS + now;

  globalThis.Path2D = RecordingPath2D;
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
      if (tag === 'canvas') return makeCanvas(`canvas${counter.canvases++}`);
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
    postRender,
    moveEnd,
    log,
    width,
    height,
    now: () => now,
    /** Step the clock by `ms`, firing the timers due by then; their count. */
    advance(ms) {
      const until = now + ms;
      let fired = 0;
      for (;;) {
        let next = null;
        for (const t of timers.values())
          if (t.at <= until && (!next || t.at < next.at)) next = t;
        if (!next) break;
        timers.delete(next.id);
        now = Math.max(now, next.at);
        Cesium.JulianDate.addSeconds(
          EPOCH,
          (now - CLOCK_START_MS) / 1000,
          viewer.clock.currentTime,
        );
        next.fn();
        fired++;
      }
      now = until;
      Cesium.JulianDate.addSeconds(
        EPOCH,
        (now - CLOCK_START_MS) / 1000,
        viewer.clock.currentTime,
      );
      return fired;
    },
    takeRenderRequests() {
      const n = renderRequests;
      renderRequests = 0;
      return n;
    },
    restore() {
      globalThis.window = prev.window;
      globalThis.document = prev.document;
      globalThis.performance = prev.performance;
      globalThis.Path2D = prev.Path2D;
      globalThis.getComputedStyle = prev.getComputedStyle;
      globalThis.setTimeout = prev.setTimeout;
      globalThis.clearTimeout = prev.clearTimeout;
      Date.now = prev.dateNow;
      Math.random = prev.random;
    },
  };
}
const EPOCH_UNIX_MS = Cesium.JulianDate.toDate(EPOCH).getTime();

/**
 * Bind camera, frame and query ports over the double. `renderer` picks the
 * query port's horizon test (see `RENDERERS`); `calls` counts its use.
 */
export function bindPorts(viewer, renderer) {
  const pose = { position: { x: 0, y: 0, z: 0 }, height: Number.NaN };
  const matrices = {
    view: new Float64Array(16),
    projection: new Float64Array(16),
  };
  const camera = {
    pose() {
      const c = viewer.camera;
      pose.position.x = c.positionWC.x;
      pose.position.y = c.positionWC.y;
      pose.position.z = c.positionWC.z;
      pose.height = c.positionCartographic?.height ?? Number.NaN;
      return pose;
    },
    matrices() {
      Cesium.Matrix4.toArray(viewer.camera.viewMatrix, matrices.view);
      Cesium.Matrix4.toArray(
        viewer.camera.frustum.projectionMatrix,
        matrices.projection,
      );
      return matrices;
    },
    on(name, cb) {
      const source = viewer.camera?.[name];
      const off = source?.addEventListener?.(cb);
      return typeof off === 'function'
        ? off
        : () => source?.removeEventListener?.(cb);
    },
  };
  const calls = { isOccluded: 0, isOccludedAt: 0 };
  let query;
  if (renderer === RENDERERS.cesium) {
    const cesium = createCesiumQuery({
      scene: viewer.scene,
      camera: {
        get positionWC() {
          return viewer.camera.positionWC;
        },
      },
      draw: { sets: new Map() },
      capabilities: new Set(),
    });
    query = {
      isOccluded(position) {
        calls.isOccluded++;
        return cesium.isOccluded(position);
      },
      isOccludedAt(xyz) {
        calls.isOccludedAt++;
        return cesium.isOccludedAt(xyz);
      },
    };
  } else if (renderer === RENDERERS.isOccluded) {
    query = {
      isOccluded(position) {
        calls.isOccluded++;
        return !horizonFrom(viewer.camera.positionWC).isPointVisible(position);
      },
    };
  } else {
    throw new Error(`Unknown renderer ${renderer}`);
  }
  const unbind = bindRenderer(viewer, {
    camera,
    frame: fakeSceneFrame(viewer),
    query,
  });
  return { calls, unbind };
}

// ---------------------------------------------------------------------------
// Scenes
// ---------------------------------------------------------------------------

/** A world point drawn at CSS pixel (sx, sy) under the identity camera. */
function screenPoint(sx, sy, width, height, z = POLE) {
  return new Cesium.Cartesian3((sx / width) * 2 - 1, 1 - (sy / height) * 2, z);
}

/** Move a contact to (sx, sy), in place, keeping its `positionXYZ` equal. */
function moveTo(obj, sx, sy, width, height, z = obj.position.z) {
  obj.position.x = (sx / width) * 2 - 1;
  obj.position.y = 1 - (sy / height) * 2;
  obj.position.z = z;
  if (obj.positionXYZ) {
    obj.positionXYZ[0] = obj.position.x;
    obj.positionXYZ[1] = obj.position.y;
    obj.positionXYZ[2] = obj.position.z;
  }
}

/** Callsigns and metrics of seeded aircraft. */
function aircraft(random, count, prefix, place, { xyzEvery = 3 } = {}) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const [sx, sy, z] = place(i, random);
    const obj = {
      position: null,
      sourceId: `${prefix}-${i}`,
      id: `${prefix.toUpperCase()}${100 + i}`,
      metric: `FL${200 + Math.floor(random() * 200)}`,
      type: 'AIR',
      headingDeg: Math.floor(random() * 360),
      altitudeM: 6_000 + Math.floor(random() * 6_000),
      _sx: sx,
      _sy: sy,
      _vx: (random() - 0.5) * 6,
      _vy: (random() - 0.5) * 6,
    };
    obj.position = new Cesium.Cartesian3(0, 0, 0);
    if (xyzEvery > 0 && i % xyzEvery === 0)
      obj.positionXYZ = new Float64Array(3);
    out.push(obj);
    obj._z = z ?? POLE;
  }
  return out;
}

/** Place every contact at its own `_sx, _sy, _z`. */
function placeAll(objects, width, height) {
  for (const obj of objects)
    moveTo(obj, obj._sx, obj._sy, width, height, obj._z);
}

/** Drift every contact by its velocity. */
function drift(objects, width, height) {
  for (const obj of objects) {
    obj._sx += obj._vx;
    obj._sy += obj._vy;
    moveTo(obj, obj._sx, obj._sy, width, height, obj._z);
  }
}

/** Set the identity camera's 2D rotation (radians), zoom and pan (clip units). */
function setView(viewer, { angle = 0, zoom = 1, panX = 0, panY = 0 } = {}) {
  const m = viewer.camera.viewMatrix;
  const c = Math.cos(angle) * zoom;
  const s = Math.sin(angle) * zoom;
  m[0] = c;
  m[1] = s;
  m[4] = -s;
  m[5] = c;
  m[12] = panX;
  m[13] = panY;
  viewer.camera.heading = angle;
}

/**
 * The scenes, on a 1600 × 900 view. Each: the camera's `altitudeM`, the
 * `density` and `mode` to start in, `frames` and `dtMs` per frame,
 * `build(random, size)` its layers (`{id, objects}`, plain candidates of its
 * own rather than layer modules'), `after(world)` once they are placed, and
 * `step(f, world)` the changes before frame `f`.
 */
export const SCENES = Object.freeze({
  /** A parked camera over drifting traffic, many solves at rest. */
  still: {
    altitudeM: 60_000,
    density: 75,
    mode: 'DENSE',
    frames: 48,
    dtMs: 50,
    build(random, { width, height }) {
      const flights = aircraft(random, 40, 'air', () => [
        200 + random() * (width - 400),
        150 + random() * (height - 300),
      ]);
      const vessels = aircraft(random, 12, 'sea', () => [
        150 + random() * (width - 300),
        120 + random() * (height - 240),
      ]).map((o) => ({ ...o, type: 'SEA', metric: '12 kn' }));
      for (const v of vessels) v.position = new Cesium.Cartesian3(0, 0, 0);
      return [
        { id: 'flights', objects: flights },
        { id: 'ais-live-vessels', objects: vessels },
      ];
    },
    step(f, world) {
      if (f > 0) drift(world.all, world.width, world.height);
    },
  },

  /** Pan, rotate and zoom in, then a moveEnd and rest. */
  moving: {
    altitudeM: 50_000,
    density: 50,
    mode: 'BALANCED',
    frames: 56,
    dtMs: 33,
    build(random, { width, height }) {
      const flights = aircraft(random, 36, 'mv', (i) => [
        500 + (i % 6) * 90 + random() * 20,
        200 + Math.floor(i / 6) * 80 + random() * 20,
      ]);
      return [{ id: 'flights', objects: flights }];
    },
    step(f, world) {
      const { viewer } = world;
      if (f >= 6 && f < 36) {
        const t = (f - 6) / 30;
        setView(viewer, {
          angle: t * 0.5,
          zoom: 1 + t * 0.6,
          panX: Math.sin(t * Math.PI) * 0.12,
          panY: t * 0.04,
        });
        viewer.camera.positionCartographic.height = 50_000 - t * 20_000;
        viewer.camera.positionWC.z =
          POLE + viewer.camera.positionCartographic.height;
      }
      if (f === 36) world.moveEnd.raise();
    },
  },

  /** Rest, then a cut to the far side of the world and back. */
  teleport: {
    altitudeM: 60_000,
    density: 75,
    mode: 'DENSE',
    frames: 40,
    dtMs: 40,
    build(random, { width, height }) {
      const flights = aircraft(random, 24, 'tp', (i) => [
        300 + (i % 6) * 170,
        200 + Math.floor(i / 6) * 140,
      ]);
      return [{ id: 'flights', objects: flights }];
    },
    step(f, world) {
      const { viewer } = world;
      if (f === 10) world.layers[0].objects.length = 10;
      if (f === 14) {
        viewer.camera.positionWC = new Cesium.Cartesian3(1e7, 0, 0);
        viewer.camera.positionCartographic.height = 3_600_000;
      }
      if (f === 24) {
        viewer.camera.positionWC = new Cesium.Cartesian3(0, 0, POLE + 60_000);
        viewer.camera.positionCartographic.height = 60_000;
        world.layers[0].objects.push(...world.removed);
      }
      if (f === 25) world.moveEnd.raise();
    },
    after(world) {
      world.removed = world.layers[0].objects.slice(10);
    },
  },

  /** Density stops and modes in turn, off and on again. */
  modeDensity: {
    altitudeM: 120_000,
    density: 100,
    mode: 'DENSE',
    frames: 48,
    dtMs: 60,
    build(random, { width, height }) {
      const flights = aircraft(random, 60, 'md', () => [
        100 + random() * (width - 200),
        80 + random() * (height - 160),
      ]);
      flights[0].tier = 'emergency';
      flights[1].tier = 'military';
      flights[2].id = '';
      flights[2].metric = '';
      return [{ id: 'flights', objects: flights }];
    },
    step(f) {
      const plan = {
        6: () => setDetectionTuning({ densityPct: 50 }),
        12: () => setDetectionTuning({ densityPct: 0 }),
        18: () => setDetectionTuning({ densityPct: 25 }),
        24: () => setMode('SPARSE'),
        28: () => setMode('OFF'),
        32: () => setMode('DENSE'),
        36: () => setDetectionTuning({ densityPct: 75 }),
        42: () => setDetectionTuning({ allocationStrategy: 'ELASTIC' }),
      };
      plan[f]?.();
    },
  },

  /** Tracked and selected contacts leaving and re-entering the view. */
  trackedOffscreen: {
    altitudeM: 60_000,
    density: 75,
    mode: 'DENSE',
    frames: 44,
    dtMs: 40,
    build(random, { width, height }) {
      const ambient = aircraft(random, 20, 'amb', () => [
        200 + random() * (width - 400),
        150 + random() * (height - 300),
      ]);
      const tracked = aircraft(random, 1, 'trk', () => [width + 120, 300]);
      tracked[0].skipLabel = true;
      tracked[0]._vx = -12;
      tracked[0]._vy = 0;
      const selected = aircraft(random, 2, 'sel', (i) => [
        -80 - i * 60,
        500 + i * 40,
      ]);
      for (const s of selected) {
        s.skipLabel = true;
        s.tracked = false;
        s.selected = true;
        s._vx = 14;
        s._vy = -1;
      }
      return [
        { id: 'flights', objects: [...ambient, ...tracked, ...selected] },
      ];
    },
    step(f, world) {
      if (f === 0) return;
      for (const obj of world.all) {
        if (!obj.skipLabel) continue;
        if (f === 26) {
          obj._vx = -obj._vx * 2;
          obj._vy = -obj._vy;
        }
        obj._sx += obj._vx;
        obj._sy += obj._vy;
        moveTo(obj, obj._sx, obj._sy, world.width, world.height, obj._z);
      }
    },
  },

  /** Hundreds of candidates, most of them off the screen, slowly panned. */
  offscreenCrowd: {
    altitudeM: 800_000,
    density: 100,
    mode: 'DENSE',
    frames: 40,
    dtMs: 50,
    build(random, { width, height }) {
      const flights = aircraft(random, 360, 'oc', () => [
        -2 * width + random() * 5 * width,
        -2 * height + random() * 5 * height,
      ]);
      const military = aircraft(random, 40, 'mil', () => [
        -width + random() * 3 * width,
        -height + random() * 3 * height,
      ]);
      for (const m of military) m.tier = 'military';
      return [
        { id: 'flights', objects: flights },
        { id: 'military', objects: military },
      ];
    },
    step(f, world) {
      if (f >= 8 && f < 32)
        setView(world.viewer, { panX: -((f - 8) / 24) * 0.6 });
      if (f === 32) world.moveEnd.raise();
    },
  },

  /** Orbital view: satellites (the ISS among them), some past the limb. */
  orbital: {
    altitudeM: 6_000_000,
    density: 100,
    mode: 'DENSE',
    frames: 44,
    dtMs: 50,
    build(random, { width, height }) {
      const satellites = aircraft(random, 30, 'sat', (i) => [
        100 + random() * (width - 200),
        80 + random() * (height - 160),
        i % 5 === 4 ? -POLE - 400_000 : POLE + 400_000 + i * 20_000,
      ]).map((o, i) => ({
        ...o,
        type: 'SAT',
        metric: `${400 + i * 20} km`,
        salience: i === 0 ? 3 : 0,
        id: i === 0 ? 'ISS' : `SAT${i}`,
      }));
      for (const s of satellites) {
        s.position = new Cesium.Cartesian3(0, 0, 0);
        if (s.positionXYZ) s.positionXYZ = new Float64Array(3);
      }
      const flights = aircraft(random, 30, 'orb', (i) => [
        150 + random() * (width - 300),
        100 + random() * (height - 200),
        i % 3 === 0 ? -POLE : POLE,
      ]);
      return [
        { id: 'flights', objects: flights },
        { id: 'satellites', objects: satellites },
      ];
    },
    step(f, world) {
      if (f === 0) return;
      drift(world.all, world.width, world.height);
      // Contacts past the limb rise over it, a few a frame.
      for (const obj of world.all) {
        if (obj._z < 0 && f % 4 === 0 && obj.sourceId.endsWith(String(f % 10)))
          obj._z = -obj._z;
      }
      if (f === 30) {
        world.viewer.camera.positionCartographic.height = 2_500_000;
        world.viewer.camera.positionWC.z = POLE + 2_500_000;
      }
    },
  },

  /** Fires by radiative power, beside an emergency and military traffic. */
  fires: {
    altitudeM: 60_000,
    density: 50,
    mode: 'BALANCED',
    frames: 40,
    dtMs: 50,
    build(random, { width, height }) {
      const fires = [];
      for (let i = 0; i < 24; i++) {
        const sx = 300 + random() * (width - 600);
        const sy = 200 + random() * (height - 400);
        const frp = Math.round(Math.pow(10, random() * 3.5) * 10) / 10;
        fires.push({
          position: screenPoint(sx, sy, width, height),
          positionXYZ: i % 2 === 0 ? new Float64Array(3) : undefined,
          sourceId: `fire-${i}`,
          id: '',
          metric: `${frp} MW`,
          type: 'FIRE',
          frp,
          tier: frp > 500 ? 'emergency' : undefined,
          _sx: sx,
          _sy: sy,
          _z: POLE,
          _vx: 0,
          _vy: 0,
        });
      }
      const flights = aircraft(random, 16, 'fx', () => [
        250 + random() * (width - 500),
        180 + random() * (height - 360),
      ]);
      flights[0].tier = 'emergency';
      flights[1].tier = 'military';
      flights[2].tier = 'military';
      return [
        { id: 'local-firms', objects: fires },
        { id: 'flights', objects: flights },
      ];
    },
    step(f, world) {
      if (f > 0) drift(world.layers[1].objects, world.width, world.height);
      if (f === 20) world.layers[0].objects.splice(0, 6);
    },
  },
});

// ---------------------------------------------------------------------------
// Probe: boxes and labels
// ---------------------------------------------------------------------------

const round3 = (v) => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : v);

/**
 * Read boxes and labels where `detection.js` keeps them today: the box state
 * it caches on each candidate (`obj._boxState`) and its label arbiter's
 * render entries (`LabelArbiter#renderEntries`, wrapped while a run lasts).
 */
export const defaultProbe = {
  install() {
    const original = LabelArbiter.prototype.renderEntries;
    const seen = [];
    LabelArbiter.prototype.renderEntries = function (...args) {
      const out = original.apply(this, args);
      seen.push(
        out.map((entry) => ({
          key: entry.candidate?.key,
          corner: entry.placement?.corner ?? null,
          rank: entry.solveRank,
          admitted: entry.selected === true,
          alpha: round3(entry.temporalAlpha),
          slide: round3(entry.slideT),
        })),
      );
      return out;
    };
    return {
      labels() {
        const frame = seen.splice(0);
        return frame;
      },
      uninstall() {
        LabelArbiter.prototype.renderEntries = original;
      },
    };
  },
  boxes(layers) {
    const out = [];
    for (const layer of layers) {
      for (const obj of layer.objects) {
        const s = obj._boxState;
        if (
          !s ||
          !s.active ||
          s.layerId !== layer.id ||
          s.sourceId !== obj.sourceId
        )
          continue;
        out.push({
          key: `${layer.id}:${obj.sourceId}`,
          selected: s.selected === true,
          admission: round3(s.lastAdmissionAlpha),
          fading: Number.isFinite(s.exitStartedAt),
          lost: Number.isFinite(s.lostAt),
          outside: round3(s.outside),
          painted: s.paintedStamp !== 0 && s.paintedStamp === s.seenStamp,
        });
      }
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

/** Diagnostics fields that are measured durations, not output. */
const DURATIONS = new Set([
  'solveMs',
  'paintMs',
  'frameTotalMs',
  'surfaceProbeMs',
  'renderMs',
]);

/** Diagnostics as recorded: durations dropped, numbers to 1/10,000. */
function cleanDiagnostics(value) {
  if (Array.isArray(value)) return value.map(cleanDiagnostics);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (DURATIONS.has(key)) continue;
      out[key] = cleanDiagnostics(value[key]);
    }
    return out;
  }
  if (typeof value === 'number')
    return Number.isFinite(value)
      ? Math.round(value * 10_000) / 10_000 || 0
      : String(value);
  return value;
}

/**
 * Run scene `name` on `renderer` and return its frames' records. One run a
 * process: detection's module state is the process's.
 * @param {string} name
 * @param {{renderer?: string, variant?: object, size?: {width: number, height: number}}} [options]
 * @returns {Promise<{frames: object[], horizonCalls: {isOccluded: number, isOccludedAt: number}}>}
 */
export async function runScene(
  name,
  { renderer = RENDERERS.cesium, variant = {}, size } = {},
) {
  const scene = SCENES[name];
  if (!scene) throw new Error(`Unknown scene ${name}`);
  const width = size?.width ?? 1600;
  const height = size?.height ?? 900;
  const env = installHost({ width, height, altitudeM: scene.altitudeM });
  const { viewer } = env;
  const ports = bindPorts(viewer, renderer);
  const probe = variant.probe ?? defaultProbe;
  const probeRun = probe.install();
  const random = rng(hashSeed(name));
  const layers = scene.build(random, { width, height });
  const world = {
    viewer,
    width,
    height,
    layers,
    moveEnd: env.moveEnd,
    get all() {
      return layers.flatMap((l) => l.objects);
    },
  };
  for (const layer of layers) placeAll(layer.objects, width, height);
  scene.after?.(world);
  const modeChanges = [];
  const ctx = { viewer, env, scene: name, renderer, frame: -1 };
  const frames = [];
  try {
    await variant.beforeInit?.(ctx);
    initWorldOverlay(viewer);
    initDetection(
      viewer,
      layers.map((layer) => ({
        id: layer.id,
        getDetectableObjects: () => layer.objects,
      })),
      (label) => modeChanges.push(label),
    );
    setDetectionTuning({ densityPct: scene.density });
    setMode(scene.mode);
    await variant.afterInit?.(ctx);
    env.log.length = 0;
    probeRun.labels();
    let lastEvictionFrame = -Infinity;
    for (let f = 0; f < scene.frames; f++) {
      ctx.frame = f;
      scene.step?.(f, world);
      const timersFired = env.advance(scene.dtMs);
      env.postRender.raise();
      await variant.afterFrame?.(ctx);
      const draw = env.log.splice(0);
      const diag = getDetectionDiagnostics();
      const evictions = (diag?.evictions?.recent ?? []).filter(
        (e) => e.frame > lastEvictionFrame,
      );
      if (evictions.length)
        lastEvictionFrame = evictions[evictions.length - 1].frame;
      const releasesByReason = {};
      for (const [reason, n] of Object.entries(
        diag?.labelReleasesByReason ?? {},
      ))
        if (n) releasesByReason[reason] = n;
      frames.push({
        frame: f,
        draw,
        boxes: probe.boxes(layers),
        labels: probeRun.labels(),
        releases: {
          byReason: releasesByReason,
          evictions: evictions.map(({ key, stage, reason, path }) => ({
            key,
            stage,
            reason,
            path,
          })),
        },
        diagnostics: cleanDiagnostics(diag),
        requests: {
          renders: env.takeRenderRequests(),
          timersFired,
          modeChanges: modeChanges.splice(0),
        },
      });
    }
  } finally {
    destroyDetection();
    destroyWorldOverlay();
    probeRun.uninstall();
    ports.unbind();
    env.restore();
  }
  return { frames, horizonCalls: { ...ports.calls } };
}

/** A scene's seed from its name. */
function hashSeed(name) {
  return createHash('sha256').update(name).digest().readUInt32LE(0);
}

// ---------------------------------------------------------------------------
// Goldens and comparison
// ---------------------------------------------------------------------------

/** The parts of a record, each hashed on its own. */
export const PARTS = Object.freeze([
  'draw',
  'boxes',
  'labels',
  'releases',
  'diagnostics',
  'requests',
]);

const digest = (value) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 12);

/**
 * A frame's hash line: the whole record's hash, then each part's in `PARTS`
 * order, joined by `:`.
 */
export function frameHash(record) {
  return [digest(record), ...PARTS.map((p) => digest(record[p]))].join(':');
}

/** How many leading frames a golden keeps whole. */
export const FULL_FRAMES = 1;

/** A run's golden: every frame's hash line, the first frames whole. */
export function goldenOf(frames) {
  return {
    frames: frames.length,
    hashes: frames.map(frameHash),
    first: frames.slice(0, FULL_FRAMES),
  };
}

/** The first path in `a` and `b` that differs, with both values; else null. */
function firstDifference(a, b, path = '') {
  if (Object.is(a, b)) return null;
  if (
    a &&
    b &&
    typeof a === 'object' &&
    typeof b === 'object' &&
    Array.isArray(a) === Array.isArray(b)
  ) {
    const keys = Array.isArray(a)
      ? Array.from({ length: Math.max(a.length, b.length) }, (_, i) => i)
      : [...new Set([...Object.keys(a), ...Object.keys(b)])];
    for (const key of keys) {
      const next = Array.isArray(a) ? `${path}[${key}]` : `${path}.${key}`;
      if (!(key in a))
        return { path: next, expected: undefined, actual: b[key] };
      if (!(key in b))
        return { path: next, expected: a[key], actual: undefined };
      const d = firstDifference(a[key], b[key], next);
      if (d) return d;
    }
    return null;
  }
  return { path, expected: a, actual: b };
}

/** At most `max` characters of `text`, around character `at`. */
function clip(text, at = 0, max = 160) {
  if (text.length <= max) return text;
  const from = Math.max(0, Math.min(at - max / 2, text.length - max));
  return `${from > 0 ? '…' : ''}${text.slice(from, from + max)}${from + max < text.length ? '…' : ''}`;
}

/** Where two strings first differ. */
function firstUnequal(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

/** The expected and actual values in text, clipped around where they differ. */
function showPair(expected, actual) {
  const a = JSON.stringify(expected) ?? 'undefined';
  const b = JSON.stringify(actual) ?? 'undefined';
  const at = firstUnequal(a, b);
  return [clip(a, at), clip(b, at)];
}

/**
 * Compare two runs' frames, the expected first. Returns null when every
 * frame matches, else the first frame that differs: `{frame, parts, path,
 * expected, actual, text}`, `parts` the parts that differ there and `text` a
 * readable account of the first field that differs (of boxes, labels,
 * releases and requests before diagnostics and the draw), with the draw
 * calls around the first that differs when the draw does.
 */
export function compareRuns(expected, actual) {
  const n = Math.max(expected.length, actual.length);
  for (let f = 0; f < n; f++) {
    const a = expected[f];
    const b = actual[f];
    if (!a || !b)
      return {
        frame: f,
        parts: PARTS,
        text: `frame ${f}: only the ${a ? 'expected' : 'actual'} run has it (${expected.length} expected frames, ${actual.length} actual)`,
      };
    const parts = PARTS.filter(
      (p) => JSON.stringify(a[p]) !== JSON.stringify(b[p]),
    );
    if (!parts.length) continue;
    return describe(f, parts, a, b);
  }
  return null;
}

/** The order a difference is told in: what was decided, then how it drew. */
const TELL_ORDER = [
  'boxes',
  'labels',
  'releases',
  'requests',
  'diagnostics',
  'draw',
];

function describe(f, parts, a, b) {
  const part = TELL_ORDER.find((p) => parts.includes(p));
  const d = firstDifference(a[part], b[part], part);
  const [expectedText, actualText] = showPair(d.expected, d.actual);
  const lines = [
    `first difference at frame ${f}, in ${parts.join(', ')}`,
    `  at ${d.path}`,
    `  expected: ${expectedText}`,
    `  actual:   ${actualText}`,
  ];
  if (parts.includes('draw')) {
    const draw = firstDifference(a.draw, b.draw, 'draw');
    const i = Number(/^draw\[(\d+)\]/.exec(draw.path)?.[1] ?? 0);
    lines.push(
      `  draw calls ${Math.max(0, i - 2)}..${i + 2} (expected, then actual):`,
    );
    for (let k = Math.max(0, i - 2); k <= i + 2; k++) {
      const x = a.draw[k] ?? '-';
      const y = b.draw[k] ?? '-';
      const at = firstUnequal(x, y);
      lines.push(`  ${k === i ? '>' : ' '} ${clip(x, at)}`);
      if (x !== y) lines.push(`  ${k === i ? '>' : ' '} ${clip(y, at)}`);
    }
    lines.push(`  draw call counts: ${a.draw.length}, ${b.draw.length}`);
  }
  return {
    frame: f,
    parts,
    path: d.path,
    expected: d.expected,
    actual: d.actual,
    text: lines.join('\n'),
  };
}

/**
 * Compare a run with its golden. Returns null on a match, else the first
 * frame that differs, as `compareRuns` does: in full where the golden kept
 * the frame whole, else by which parts' hashes differ.
 */
export function compareWithGolden(golden, frames) {
  const whole = compareRuns(golden.first, frames.slice(0, golden.first.length));
  if (whole) return whole;
  const n = Math.max(golden.hashes.length, frames.length);
  for (let f = 0; f < n; f++) {
    const want = golden.hashes[f];
    const record = frames[f];
    if (!want || !record)
      return {
        frame: f,
        parts: PARTS,
        text: `frame ${f}: only the ${want ? 'golden' : 'run'} has it (${golden.hashes.length} golden frames, ${frames.length} run)`,
      };
    const got = frameHash(record);
    if (got === want) continue;
    const w = want.split(':').slice(1);
    const g = got.split(':').slice(1);
    const parts = PARTS.filter((_, i) => w[i] !== g[i]);
    const part = TELL_ORDER.find((p) => parts.includes(p));
    return {
      frame: f,
      parts,
      text: [
        `first difference at frame ${f}, in ${parts.join(', ')} (by hash; the golden keeps frames ${FULL_FRAMES} and on as hashes)`,
        `  this run's frame ${f}, ${part}: ${clip(JSON.stringify(record[part]) ?? 'undefined', 0, 400)}`,
        '  For a field-by-field diff, run both code paths with',
        '  `node src/testSupport/detectionGoldenRun.mjs --compare <variantA> <variantB>`.',
      ].join('\n'),
    };
  }
  return null;
}
