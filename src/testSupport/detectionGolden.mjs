/**
 * Goldens of the detection overlay: seeded scenes run through the real
 * `detection.js` and `worldOverlay.js`, frame by frame, on a fake clock and
 * fake timers, each frame's output recorded in one plain record (`PARTS`):
 *
 * - `draw`: every call made on the overlay's canvases and their 2D contexts:
 *   method names and arguments (coordinates to hundredths), property writes
 *   as `name=value` (numbers to millionths, so an opacity is exact), a
 *   `Path2D` by its own commands, a canvas's width or height write followed
 *   by `name.reset()` (the clear and context reset the platform does) and
 *   its style writes;
 * - `boxes`: every live box state, those still fading after their contact
 *   left included, in the order the scene first gave their contacts: key,
 *   selected, admission alpha, fade, lost, outside, painted, world position;
 * - `labels`: the label arbiter's render entries of each call in the frame,
 *   in paint order: key, corner, solve rank, admitted (selected), alpha;
 * - `protected`: the tracked and selected contacts painted on the protected
 *   path this frame;
 * - `tracking`: `lookupDetectionBracketForEntity` for each tracked, selected
 *   or card-anchored contact and for the tracked readout (`'tracked'`);
 * - `releases`: the frame's label releases by reason and its new evictions;
 * - `overlay`: the scene's overlay cards' paint rectangles and anchors and, in scenes
 *   with a probe lane, what a paint lane is handed: the live-contact test
 *   (`overlapsLiveContact`, the lookup detection registers) over a grid,
 *   the hard-chrome test, and the chrome and annotation rectangles;
 * - `queries`: what detection asked each layer for (`getDetectableObjects`'
 *   query, every field of it);
 * - `diagnostics`: `getDetectionDiagnostics()`, less measured durations,
 *   with `labeledKeys` and `calloutRects` sorted;
 * - `requests`: the scene's render requests, the render governor's requests
 *   with their reasons, its holds and frame rates, the timers fired and the
 *   mode changes.
 *
 * Values are encoded so that `NaN`, `null`, `undefined` and the infinities
 * stay distinct (`'$NaN'`, `null`, `'$undefined'`, `'$Infinity'`).
 *
 * Layers are fakes of the real ones' interface: `getDetectableObjects(query)`
 * honours `maxCount`, `seed` and `drawnOnly` as the flights layer does, and
 * the flights, military and vessel layers have `getDetectableObjectById` and
 * `getTrackedDetectableObject`. A contact's position there is a snapshot,
 * written when the layer hands the contact over, as theirs is; other layers'
 * positions are live, as satellites' are.
 *
 * Renderers: detection's horizon test goes through the renderer's query
 * port, `isOccludedAt` (numbers) where the port has it, as Cesium's does,
 * else `isOccluded` (a point), as the stub renderer's: a run takes either
 * (`RENDERERS`), and both give the same frames. Each gives its horizon in
 * numbers too (`horizonNumbers`), as its renderer does, which the sweep of
 * the sources' rows tests against (`detectionSweep.js`).
 *
 * Code paths: a run takes a variant, an object (a module's default export)
 * with any of `root` (a Core checkout whose `src/` modules the run loads, in
 * place of this one's), `beforeInit(ctx)`, `afterInit(ctx)` and
 * `afterFrame(ctx)` (each may return a promise, awaited) and `probe` (in
 * place of `defaultProbe`, to read boxes, labels and protected contacts
 * where the variant keeps them, in the same format). `ctx` is
 * `{core, viewer, env, world, scene, renderer, frame}`.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as Cesium from 'cesium';
import { rng } from './rng.mjs';
import * as Transports from './detectionTransport.mjs';

/** This checkout's root: where a run loads `src/` from by default. */
export const CORE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);

/** The modules a run drives, by name, under a checkout's `src/`. */
const CORE_MODULES = Object.freeze({
  detection: 'data/detection.js',
  labelArbiter: 'data/labelArbiter.js',
  detectionPolicy: 'data/detectionPolicy.js',
  worldOverlay: 'overlays/worldOverlay.js',
  celestialRing: 'celestialRing.js',
  cesiumQuery: 'render/cesium/query.js',
  rendererOf: 'render/rendererOf.js',
  renderGovernor: 'renderGovernor.js',
  horizon: 'geo/horizon.js',
  spotlight: 'data/spotlight.js',
  styleStages: 'styles/styleStages.js',
  iconMotion: 'render/motion/iconMotion.js',
  iconTrueSize: 'data/iconTrueSize.js',
  modelRecord: 'data/modelRecord.js',
});

/**
 * Modules a run drives where the checkout has them: an older checkout has
 * none, and its layers hand objects only (`portLayer`).
 */
const OPTIONAL_CORE_MODULES = Object.freeze({
  detectionSource: 'data/detectionSource.js',
  pickRegistry: 'data/pickRegistry.js',
  dispatcher: 'input/dispatcher.js',
  inputDoubles: 'input/testDoubles.mjs',
});

/**
 * Load the modules a run drives from the Core checkout at `root`.
 * @param {string} [root]
 */
export async function loadCore(root = CORE_ROOT) {
  const core = { root };
  for (const [name, file] of Object.entries(CORE_MODULES))
    core[name] = await import(pathToFileURL(path.join(root, 'src', file)).href);
  for (const [name, file] of Object.entries(OPTIONAL_CORE_MODULES)) {
    const at = path.join(root, 'src', file);
    core[name] = existsSync(at) ? await import(pathToFileURL(at).href) : null;
  }
  return core;
}

/** The renderers whose horizon test detection is run against. */
export const RENDERERS = Object.freeze({
  /**
   * Cesium's query port: `isOccluded`, the numeric `isOccludedAt` and
   * `horizonNumbers`.
   */
  cesium: 'cesium',
  /**
   * A query port with `isOccluded` and `horizonNumbers` only (the stub
   * renderer's test).
   */
  isOccluded: 'isOccluded',
});

/** The polar radius: a point `(x, y, POLE)` sits on the surface. */
const POLE = 6_356_752;
/** First reading of the fake clock, in ms. */
const CLOCK_START_MS = 10_000;
/** The scene clock's epoch (`viewer.clock.currentTime` at `CLOCK_START_MS`). */
const EPOCH = Cesium.JulianDate.fromIso8601('2026-01-01T00:00:00Z');
const EPOCH_UNIX_MS = Cesium.JulianDate.toDate(EPOCH).getTime();

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

/** A number to hundredths, with `-0` as `0`; other values as they are. */
function round(value) {
  if (typeof value !== 'number') return value;
  if (!Number.isFinite(value)) return String(value);
  const r = Math.round(value * 100) / 100;
  return r === 0 ? 0 : r;
}

/** A number to millionths, with `-0` as `0`. */
function round6(value) {
  const r = Math.round(value * 1e6) / 1e6;
  return r === 0 ? 0 : r;
}

/**
 * A value as recorded: numbers to millionths, `NaN`, the infinities and
 * `undefined` as strings of their own (`'$NaN'`, `'$Infinity'`,
 * `'$-Infinity'`, `'$undefined'`), objects with their keys sorted.
 */
export function encode(value) {
  if (value === undefined) return '$undefined';
  if (value === null) return null;
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return '$NaN';
    if (!Number.isFinite(value)) return value > 0 ? '$Infinity' : '$-Infinity';
    return round6(value);
  }
  if (typeof value === 'function') return '$function';
  if (ArrayBuffer.isView(value)) return Array.from(value, encode);
  if (Array.isArray(value)) return value.map(encode);
  if (typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = encode(value[key]);
    return out;
  }
  return value;
}

/** A context property's value in text: numbers to millionths. */
function propertyText(value) {
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return 'NaN';
    return Number.isFinite(value) ? String(round6(value)) : String(value);
  }
  return argText(value);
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

// ---------------------------------------------------------------------------
// Recording contexts
// ---------------------------------------------------------------------------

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
RecordingPath2D.prototype.addPath = function (other) {
  this.ops.push(`addPath(${argText(other)})`);
};

/** A 2D context's properties as a new context (or a reset one) has them. */
const CONTEXT_DEFAULTS = Object.freeze({
  font: '10px sans-serif',
  fillStyle: '#000000',
  strokeStyle: '#000000',
  lineWidth: 1,
  globalAlpha: 1,
  globalCompositeOperation: 'source-over',
  textAlign: 'start',
  textBaseline: 'alphabetic',
  direction: 'inherit',
  lineCap: 'butt',
  lineJoin: 'miter',
  shadowBlur: 0,
  shadowColor: 'rgba(0, 0, 0, 0)',
  filter: 'none',
});

/**
 * A character's advance in `font`: 0.6 of its pixel size, plus a part of a
 * pixel that follows the whole font string, so text measured in another
 * font (another weight or family as well as size) measures differently.
 */
export function charAdvance(font) {
  const text = String(font);
  const px = Number(/(\d+(?:\.\d+)?)px/.exec(text)?.[1] ?? 10);
  let h = 0;
  for (let i = 0; i < text.length; i++)
    h = (Math.imul(h, 31) + text.charCodeAt(i)) >>> 0;
  return px * 0.6 + (h % 97) / 1000;
}

/**
 * A canvas that is not on the page (an `OffscreenCanvas`), whose 2D
 * context records into a log of its own. `transferToImageBitmap()` hands
 * over what was drawn since the last one as a bitmap token, and starts the
 * canvas afresh (cleared, its context as it was): a recording context that
 * draws the token whole at the origin (`drawImage(bitmap, 0, 0)`) records
 * the token's calls inline, as its own. A token is `close()`d once; one
 * drawn after that, or one drawn other than whole at the origin, throws.
 * @param {number} width
 * @param {number} height
 * @param {{gradients: number, bitmaps?: number}} counter
 */
export function recordingOffscreenCanvas(width, height, counter = {}) {
  counter.gradients ??= 0;
  counter.bitmaps ??= 0;
  const own = [];
  const { ctx, reset } = recordingContext('', own, counter);
  const backing = { width, height };
  const canvas = {
    getContext: (kind) => (kind === '2d' ? ctx : null),
    transferToImageBitmap() {
      // The calls were recorded as '.call': the drawing context's name goes
      // before each when drawn.
      const calls = own.map((call) => call.slice(1));
      own.length = 0;
      reset();
      return {
        __bitmap: counter.bitmaps++,
        width: backing.width,
        height: backing.height,
        calls,
        closed: false,
        close() {
          this.closed = true;
        },
      };
    },
  };
  for (const key of ['width', 'height']) {
    Object.defineProperty(canvas, key, {
      enumerable: true,
      get: () => backing[key],
      set(value) {
        backing[key] = value;
        own.length = 0;
        reset();
      },
    });
  }
  return canvas;
}

/**
 * A 2D context that draws nothing and writes each call and property write,
 * as text, to `log` under `name`. `measureText` measures `charAdvance` of
 * the current font a character. `reset()` puts its properties back as a
 * canvas's width or height write does.
 * @returns {{ctx: CanvasRenderingContext2D, reset: () => void}}
 */
function recordingContext(name, log, counter) {
  const props = { ...CONTEXT_DEFAULTS };
  const gradient = (kind, args) => {
    const id = `${kind}#${counter.gradients++}(${args.map(argText).join(',')})`;
    log.push(`${name}.${id}`);
    return {
      __gradient: id,
      addColorStop(offset, color) {
        log.push(`${name}.${id}.stop(${propertyText(offset)},${color})`);
      },
    };
  };
  const methods = {
    // A bitmap an offscreen canvas made (`transferToImageBitmap`) drawn
    // whole at the origin: its calls, recorded here as if made here.
    drawImage(image, ...args) {
      if (image?.__bitmap === undefined) {
        log.push(
          `${name}.drawImage(${[image, ...args].map(argText).join(',')})`,
        );
        return;
      }
      if (image.closed) throw new Error(`bitmap#${image.__bitmap} is closed`);
      const [dx = 0, dy = 0, dw = image.width, dh = image.height] = args;
      if (
        args.length > 4 ||
        dx !== 0 ||
        dy !== 0 ||
        dw !== image.width ||
        dh !== image.height
      )
        throw new Error(
          `bitmap#${image.__bitmap} drawn other than whole at the origin`,
        );
      for (const call of image.calls) log.push(`${name}.${call}`);
    },
    measureText(text) {
      const size = Number(/(\d+(?:\.\d+)?)px/.exec(props.font)?.[1] ?? 10);
      return {
        width: String(text).length * charAdvance(props.font),
        actualBoundingBoxAscent: size * 0.8,
        actualBoundingBoxDescent: size * 0.2,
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
  const ctx = new Proxy(props, {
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
      log.push(`${name}.${String(key)}=${propertyText(value)}`);
      return true;
    },
  });
  return {
    ctx,
    reset() {
      for (const key of Object.keys(props)) delete props[key];
      Object.assign(props, CONTEXT_DEFAULTS);
    },
  };
}

// ---------------------------------------------------------------------------
// Host
// ---------------------------------------------------------------------------

/** A minimal event target: listeners by type, called in the order added. */
function eventTarget(target = {}) {
  const listeners = new Map();
  target.addEventListener = (type, fn) => {
    if (typeof fn !== 'function') return;
    if (!listeners.has(type)) listeners.set(type, []);
    const list = listeners.get(type);
    if (!list.includes(fn)) list.push(fn);
  };
  target.removeEventListener = (type, fn) => {
    const list = listeners.get(type);
    const i = list ? list.indexOf(fn) : -1;
    if (i >= 0) list.splice(i, 1);
  };
  target.dispatchEvent = (event) => {
    for (const fn of [...(listeners.get(event.type) ?? [])]) fn(event);
    return true;
  };
  return target;
}

/**
 * A page element of the chrome (`hud`): `selector` it is found by and its
 * client rectangle.
 */
function chromeElement({ selector, rect }) {
  const selectors = selector.split(',').map((s) => s.trim());
  return {
    id: selector.startsWith('#') ? selector.slice(1) : '',
    hidden: false,
    parentElement: null,
    getBoundingClientRect: () => ({
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
    }),
    matches: (query) =>
      query
        .split(',')
        .map((s) => s.trim())
        .some((s) => selectors.includes(s)),
    closest: () => null,
  };
}

/**
 * Install the page the overlay paints into, a Cesium-shaped viewer double,
 * the fake clock and fake timers. Process-wide: one host a process.
 * `hud`: chrome elements (`{selector, rect}`) the page shows.
 */
export function installHost({ width, height, altitudeM, hud = [] }) {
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
  // The viewport, resizable (`resize`); every size the page reports reads it.
  const view = { width, height };
  const rect = () => ({
    left: 0,
    top: 0,
    width: view.width,
    height: view.height,
    right: view.width,
    bottom: view.height,
  });
  /**
   * A canvas whose writes are recorded: its width and height (each a clear
   * of the canvas and a reset of its context, as the platform does, recorded
   * as `name.width=…` then `name.reset()`) and its style.
   */
  const makeCanvas = (ctxName) => {
    const { ctx, reset } = recordingContext(ctxName, log, counter);
    const backing = { width: view.width, height: view.height };
    const style = new Proxy(
      {},
      {
        set(target, key, value) {
          target[key] = value;
          log.push(`${ctxName}.style.${String(key)}=${propertyText(value)}`);
          return true;
        },
      },
    );
    const canvas = {
      style,
      dataset: {},
      getContext: () => ctx,
      // Drawing moved off the page: the offscreen canvas draws into this
      // one's log under its name, and the page may no longer draw here.
      transferControlToOffscreen() {
        canvas.getContext = () => {
          throw new Error(`${ctxName}: control was transferred`);
        };
        const offscreen = {
          getContext: (kind) => (kind === '2d' ? ctx : null),
        };
        for (const key of ['width', 'height'])
          Object.defineProperty(offscreen, key, {
            enumerable: true,
            get: () => backing[key],
            set(value) {
              backing[key] = value;
              log.push(`${ctxName}.${key}=${propertyText(value)}`);
              log.push(`${ctxName}.reset()`);
              reset();
            },
          });
        return offscreen;
      },
      getBoundingClientRect: rect,
      remove() {},
      setAttribute() {},
      addEventListener() {},
      removeEventListener() {},
    };
    for (const key of ['width', 'height']) {
      Object.defineProperty(canvas, key, {
        enumerable: true,
        get: () => backing[key],
        set(value) {
          backing[key] = value;
          log.push(`${ctxName}.${key}=${propertyText(value)}`);
          log.push(`${ctxName}.reset()`);
          reset();
        },
      });
    }
    Object.defineProperty(canvas, 'clientWidth', { get: () => view.width });
    Object.defineProperty(canvas, 'clientHeight', { get: () => view.height });
    return canvas;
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
    getBoundingClientRect: rect,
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
      get clientWidth() {
        return view.width;
      },
      get clientHeight() {
        return view.height;
      },
      getBoundingClientRect: rect,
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
  Math.random = rng(0x5eed);
  Date.now = () => EPOCH_UNIX_MS + now;

  const chrome = new Map();
  for (const item of hud) {
    if (!chrome.has(item.selector)) chrome.set(item.selector, []);
    chrome.get(item.selector).push(chromeElement(item));
  }

  globalThis.Path2D = RecordingPath2D;
  globalThis.performance = { now: () => now };
  globalThis.window = eventTarget({
    devicePixelRatio: 1,
    get innerWidth() {
      return view.width;
    },
    get innerHeight() {
      return view.height;
    },
    location: { search: '' },
    matchMedia: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
    getComputedStyle: () => ({
      display: 'block',
      visibility: 'visible',
      opacity: '1',
      position: 'static',
      zIndex: 'auto',
      pointerEvents: 'auto',
    }),
  });
  globalThis.getComputedStyle = globalThis.window.getComputedStyle;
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
      return chrome.get(`#${id}`)?.[0] ?? null;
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
    querySelector: (selector) => chrome.get(selector)?.[0] ?? null,
    querySelectorAll: (selector) => chrome.get(selector) ?? [],
  };

  return {
    viewer,
    postRender,
    moveEnd,
    log,
    view,
    /** An offscreen canvas (`recordingOffscreenCanvas`) of this page's. */
    offscreenCanvas: (w, h) => recordingOffscreenCanvas(w, h, counter),
    /**
     * Resize the viewport (the page's size, not the canvases' own) and tell
     * the page, as a browser does (`resize` on the window).
     */
    resize(w, h) {
      view.width = w;
      view.height = h;
      globalThis.window.dispatchEvent({ type: 'resize' });
    },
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

/**
 * Bind camera, frame and query ports over the double, with `core`'s
 * `bindRenderer`. `renderer` picks the query port's horizon test (see
 * `RENDERERS`); `calls` counts its use.
 */
export function bindPorts(core, viewer, renderer, now, { posed = false } = {}) {
  const pose = {
    position: { x: 0, y: 0, z: 0 },
    height: Number.NaN,
    heading: 0,
    pitch: 0,
    roll: 0,
  };
  // A posed scene's pose says where the camera looks too (`aimCamera`).
  if (posed) {
    pose.direction = { x: 0, y: 0, z: -1 };
    pose.right = { x: 1, y: 0, z: 0 };
    pose.up = { x: 0, y: 1, z: 0 };
    pose.fovy = Math.PI / 3;
  }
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
      pose.heading = c.heading ?? 0;
      pose.pitch = c.pitch ?? 0;
      pose.roll = c.roll ?? 0;
      if (posed && c._pose) {
        for (const key of ['direction', 'right', 'up']) {
          pose[key].x = c._pose[key].x;
          pose[key].y = c._pose[key].y;
          pose[key].z = c._pose[key].z;
        }
        pose.fovy = c._pose.fovy;
      }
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
  const frame = {
    on(phase, cb) {
      const source = viewer.scene?.[phase];
      const off = source?.addEventListener?.(cb);
      return typeof off === 'function'
        ? off
        : () => source?.removeEventListener?.(cb);
    },
    requestRender: () => viewer.scene.requestRender(),
    time: () => EPOCH_UNIX_MS + now(),
  };
  const calls = { isOccluded: 0, isOccludedAt: 0, horizonNumbers: 0 };
  let query;
  if (renderer === RENDERERS.cesium) {
    const cesium = core.cesiumQuery.createCesiumQuery({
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
    };
    if (typeof cesium.isOccludedAt === 'function')
      query.isOccludedAt = (xyz) => {
        calls.isOccludedAt++;
        return cesium.isOccludedAt(xyz);
      };
    // The horizon in numbers, where the checkout's port has it.
    if (typeof cesium.horizonNumbers === 'function')
      query.horizonNumbers = (out) => {
        calls.horizonNumbers++;
        return cesium.horizonNumbers(out);
      };
  } else if (renderer === RENDERERS.isOccluded) {
    const { horizonFrom, horizonNumbersInto } = core.horizon;
    query = {
      isOccluded(position) {
        calls.isOccluded++;
        return !horizonFrom(viewer.camera.positionWC).isPointVisible(position);
      },
    };
    // As the stub renderer gives it, where the checkout has it.
    if (typeof horizonNumbersInto === 'function')
      query.horizonNumbers = (out) => {
        calls.horizonNumbers++;
        return horizonNumbersInto(viewer.camera.positionWC, out);
      };
  } else {
    throw new Error(`Unknown renderer ${renderer}`);
  }
  const unbind = core.rendererOf.bindRenderer(viewer, {
    camera,
    frame,
    query,
  });
  return { calls, unbind };
}

/**
 * Install `core`'s render governor over a frame port that records what it is
 * asked: each request with its reason, each hold taken and released and each
 * target frame rate set (`loop`).
 */
function installGovernor(core) {
  const governor = core.renderGovernor;
  const seen = { requests: [], loop: [] };
  if (typeof governor?.installRenderGovernor !== 'function')
    return { take: () => ({ requests: [], loop: [] }), uninstall() {} };
  const holds = new Set();
  const port = {
    holdContinuous(owner) {
      holds.add(owner);
      seen.loop.push(`hold ${owner}`);
      return () => {
        holds.delete(owner);
        seen.loop.push(`release ${owner}`);
      };
    },
    onHeldChange: () => () => {},
    onHoldsChange: () => () => {},
    diagnostics: () => ({ holds: [...holds] }),
    setTargetFps(fps) {
      seen.loop.push(`fps ${fps}`);
    },
    requestRender(reason) {
      seen.requests.push(String(reason));
    },
  };
  governor.installRenderGovernor(port, { camera: null });
  return {
    take() {
      const out = { requests: seen.requests, loop: seen.loop };
      seen.requests = [];
      seen.loop = [];
      return out;
    },
    uninstall() {
      governor.uninstallRenderGovernor?.(port);
    },
  };
}

// ---------------------------------------------------------------------------
// Cameras
// ---------------------------------------------------------------------------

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

const _enu = new Cesium.Matrix4();
/** `(x, y, z)` in the east-north-up frame of `_enu`, in the world frame. */
function enuVector(x, y, z) {
  const v = Cesium.Matrix4.multiplyByPointAsVector(
    _enu,
    new Cesium.Cartesian3(x, y, z),
    new Cesium.Cartesian3(),
  );
  return Cesium.Cartesian3.normalize(v, v);
}

/**
 * Aim the camera as a real perspective camera: at `lon`, `lat` (degrees) and
 * `height` (m), looking along `heading` (radians clockwise from north) and
 * `pitch` (radians, -π/2 straight down), with vertical field of view `fovy`
 * on a `view` of its width and height.
 */
function aimCamera(
  viewer,
  view,
  { lon, lat, height, heading = 0, pitch = -Math.PI / 2, fovy = Math.PI / 3 },
) {
  const cam = viewer.camera;
  const position = Cesium.Cartesian3.fromDegrees(lon, lat, height);
  Cesium.Transforms.eastNorthUpToFixedFrame(
    position,
    Cesium.Ellipsoid.WGS84,
    _enu,
  );
  const ch = Math.cos(heading);
  const sh = Math.sin(heading);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const direction = enuVector(sh * cp, ch * cp, sp);
  const right = enuVector(ch, -sh, 0);
  const up = Cesium.Cartesian3.normalize(
    Cesium.Cartesian3.cross(right, direction, new Cesium.Cartesian3()),
    new Cesium.Cartesian3(),
  );
  cam.positionWC = position;
  // For a scene whose pose has them (`posed`): where it looks, and how wide.
  cam._pose = { direction, right, up, fovy };
  cam.positionCartographic = {
    longitude: Cesium.Math.toRadians(lon),
    latitude: Cesium.Math.toRadians(lat),
    height,
  };
  cam.heading = heading;
  cam.pitch = pitch;
  cam.roll = 0;
  cam.viewMatrix = Cesium.Matrix4.computeView(
    position,
    direction,
    up,
    right,
    new Cesium.Matrix4(),
  );
  cam.frustum.projectionMatrix = Cesium.Matrix4.computePerspectiveFieldOfView(
    fovy,
    view.width / view.height,
    1,
    1e9,
    new Cesium.Matrix4(),
  );
}

/** `a` to `b` at `t` in 0..1, along a log scale (heights). */
function logLerp(a, b, t) {
  const k = Math.min(1, Math.max(0, t));
  return Math.exp(Math.log(a) + (Math.log(b) - Math.log(a)) * k);
}

// ---------------------------------------------------------------------------
// Contacts
// ---------------------------------------------------------------------------

/**
 * Write a contact's handed-over position from its true one (`_truth`): what
 * a layer does when it hands the contact to detection.
 */
function sync(obj) {
  const t = obj._truth;
  obj.position.x = t.x;
  obj.position.y = t.y;
  obj.position.z = t.z;
  if (obj.positionXYZ) {
    obj.positionXYZ[0] = t.x;
    obj.positionXYZ[1] = t.y;
    obj.positionXYZ[2] = t.z;
  }
}

/** A world point drawn at CSS pixel (sx, sy) under the identity camera. */
function screenPoint(sx, sy, width, height, z = POLE) {
  return new Cesium.Cartesian3((sx / width) * 2 - 1, 1 - (sy / height) * 2, z);
}

/**
 * Move a contact to (sx, sy) under the identity camera: its true position,
 * and the one detection holds too where that one is live.
 */
function moveTo(obj, sx, sy, width, height, z = obj._truth.z) {
  obj._truth.x = (sx / width) * 2 - 1;
  obj._truth.y = 1 - (sy / height) * 2;
  obj._truth.z = z;
  if (obj._live) sync(obj);
}

/** Callsigns and metrics of seeded aircraft. */
function aircraft(random, count, prefix, place, { xyzEvery = 3 } = {}) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const [sx, sy, z] = place(i, random);
    const obj = {
      position: new Cesium.Cartesian3(0, 0, 0),
      sourceId: `${prefix}-${i}`,
      id: `${prefix.toUpperCase()}${100 + i}`,
      metric: `FL${200 + Math.floor(random() * 200)}`,
      type: 'AIR',
      headingDeg: Math.floor(random() * 360),
      altitudeM: 6_000 + Math.floor(random() * 6_000),
      _sx: sx,
      _sy: sy,
      _z: z ?? POLE,
      _vx: (random() - 0.5) * 6,
      _vy: (random() - 0.5) * 6,
      _truth: new Cesium.Cartesian3(0, 0, 0),
    };
    if (xyzEvery > 0 && i % xyzEvery === 0)
      obj.positionXYZ = new Float64Array(3);
    out.push(obj);
  }
  return out;
}

/** Drift every contact by its velocity. */
function drift(objects, width, height) {
  for (const obj of objects) {
    obj._sx += obj._vx;
    obj._sy += obj._vy;
    moveTo(obj, obj._sx, obj._sy, width, height, obj._z);
  }
}

/**
 * Seeded contacts on the globe: `place(i)` gives `[lon, lat, height]`.
 * Each drifts by `_vlon`, `_vlat` degrees a frame (`geoDrift`).
 */
function geoContacts(random, count, prefix, place, fields = {}) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const [lon, lat, h] = place(i, random);
    const obj = {
      position: new Cesium.Cartesian3(0, 0, 0),
      sourceId: `${prefix}-${i}`,
      id: `${prefix.toUpperCase()}${100 + i}`,
      metric: `FL${200 + Math.floor(random() * 200)}`,
      type: 'AIR',
      headingDeg: Math.floor(random() * 360),
      altitudeM: h,
      _lon: lon,
      _lat: lat,
      _h: h,
      _vlon: (random() - 0.5) * 0.04,
      _vlat: (random() - 0.5) * 0.04,
      _truth: new Cesium.Cartesian3(0, 0, 0),
      ...fields,
    };
    if (i % 3 === 0) obj.positionXYZ = new Float64Array(3);
    geoPlace(obj);
    out.push(obj);
  }
  return out;
}

/** Write a globe contact's true position from its `_lon`, `_lat`, `_h`. */
function geoPlace(obj) {
  Cesium.Cartesian3.fromDegrees(
    obj._lon,
    obj._lat,
    obj._h,
    Cesium.Ellipsoid.WGS84,
    obj._truth,
  );
  if (obj._live) sync(obj);
}

/** Drift globe contacts by their velocities. */
function geoDrift(objects) {
  for (const obj of objects) {
    obj._lon += obj._vlon;
    obj._lat += obj._vlat;
    geoPlace(obj);
  }
}

// ---------------------------------------------------------------------------
// Layers
// ---------------------------------------------------------------------------

/** Layers whose real ones look contacts up by id between solves. */
const BY_ID_LAYERS = new Set(['flights', 'military', 'ais-live-vessels']);

/**
 * A query as recorded: every field, sorted, values encoded; but `view`, a
 * paint's detection view (`detectableView.js`) where detection hands one,
 * which the fake answers by (see `fakeLayer`) and the run counts apart.
 */
function queryText(query) {
  if (query && typeof query === 'object' && 'view' in query) {
    const { view: _view, ...rest } = query;
    return JSON.stringify(encode(rest));
  }
  return JSON.stringify(encode(query ?? null));
}

/** A contact's margin off the screen for a view: its bracket's half size. */
function viewMargin(obj) {
  const w = Number(obj.bracketHalfWidth) || 0;
  const h = Number(obj.bracketHalfHeight) || 0;
  return w > h ? w : h;
}

/**
 * A fake of a real layer's detection interface over `layer.objects`.
 *
 * For the flights, military and vessel layers (`BY_ID_LAYERS`), as the
 * flights layer does:
 *
 * - a contact is handed over (`hand`) only if its layer draws it
 *   (`_drawn !== false`) and it is above the horizon from the camera, or
 *   it is the tracked contact; its position is written then, and for
 *   flights `tracked` (true for the tracked contact, false for the rest);
 * - `getDetectableObjects(query)` reads the camera once a call and strides
 *   over every contact: `ceil(n / maxCount)` from `seed % stride`, skipping
 *   those not handed over, at most `maxCount`, into one kept array;
 * - `getDetectableObjectById(sourceId, pass)` and
 *   `getTrackedDetectableObject(pass)` (the contact marked
 *   `_trackedSubject`) read the camera once a detection pass, kept by
 *   `pass` as the flights layer keeps it: a pass number that does not
 *   change keeps the horizon of the camera it was first asked with.
 *
 * Other layers hand over every contact (`drawnOnly` leaves out those with
 * `_drawn === false`, as the fires layer does), positions live.
 *
 * Every query is noted in `seen.queries`, each id lookup and tracked lookup
 * counted in `seen.byId` and `seen.tracked`.
 */
function fakeLayer(layer, seen, world) {
  const result = [];
  const byId = BY_ID_LAYERS.has(layer.id);
  const isFlights = layer.id === 'flights';
  const horizonNow = () =>
    world.core.horizon.horizonFrom(
      Cesium.Cartesian3.clone(world.viewer.camera.positionWC),
    );
  // The flights layer's per-pass view (`_passView`): the camera read once a
  // pass, kept while the pass number stays the same.
  const passView = { pass: Number.NaN, horizon: null };
  const viewFor = (pass) => {
    if (!Number.isInteger(pass) || passView.pass !== pass) {
      passView.horizon = horizonNow();
      passView.pass = Number.isInteger(pass) ? pass : Number.NaN;
    }
    return passView.horizon;
  };
  const hand = (obj, horizon) => {
    const isTracked = obj._trackedSubject === true;
    // Hidden by what the camera sees: not handed, as a layer leaves it out.
    if (obj._hiddenByView === true) return null;
    // One a model draws (`_modelDrawn`) is handed whatever the horizon, as
    // the flights layer hands it.
    if (byId && !isTracked && obj._modelDrawn !== true) {
      if (obj._drawn === false) return null;
      if (!horizon.isPointVisible(obj._truth)) return null;
    }
    sync(obj);
    if (isFlights) obj.tracked = isTracked;
    return obj;
  };
  const adapter = {
    id: layer.id,
    getDetectableObjects(query = {}) {
      seen.queries.push(`${layer.id} ${queryText(query)}`);
      const list = byId
        ? layer.objects
        : layer.objects.filter(
            (o) => query?.drawnOnly !== true || o._drawn !== false,
          );
      const horizon = byId ? horizonNow() : null;
      const maxCount = Number.isFinite(query?.maxCount)
        ? Math.max(1, Math.floor(query.maxCount))
        : list.length;
      const seed = Number.isFinite(query?.seed) ? Math.floor(query.seed) : 0;
      let count = 0;
      if (layer.ranked) {
        // A `ranked` layer's walk, as the fires layer walks its list: in
        // order, every contact, until `maxCount`.
        for (let i = 0; i < list.length; i++) {
          if (count >= maxCount) {
            seen.capped++;
            break;
          }
          const obj = hand(list[i], horizon);
          if (!obj) continue;
          result[count++] = obj;
        }
      } else {
        const stride = Math.max(1, Math.ceil(list.length / maxCount));
        for (let i = seed % stride; i < list.length; i += stride) {
          const obj = hand(list[i], horizon);
          if (!obj) continue;
          result[count++] = obj;
          if (count >= maxCount) break;
        }
      }
      // A view where detection hands one: what it leaves out is not handed
      // over, as a real layer leaves it out before making it (after the
      // sample, so one left out still counts against `maxCount`).
      const view = query?.view;
      if (view) {
        seen.viewGiven++;
        let kept = 0;
        for (let i = 0; i < count; i++) {
          const obj = result[i];
          if (view.keepsCandidate(obj, viewMargin(obj))) result[kept++] = obj;
          else seen.viewLeft++;
        }
        count = kept;
      }
      result.length = count;
      return result;
    },
  };
  if (layer.port) portAdapter(adapter, layer, seen, world, byId, isFlights);
  // A scene's own hold of what detection reads (to switch the layer off,
  // `_record`).
  layer.adapter = adapter;
  if (byId) {
    adapter.getDetectableObjectById = (sourceId, pass) => {
      seen.byId++;
      const obj = layer.objects.find((o) => o.sourceId === sourceId);
      return obj ? hand(obj, viewFor(pass)) : null;
    };
    adapter.getTrackedDetectableObject = (pass) => {
      seen.tracked++;
      const obj = layer.objects.find((o) => o._trackedSubject === true);
      return obj ? hand(obj, viewFor(pass)) : null;
    };
  }
  return adapter;
}

// ---------------------------------------------------------------------------
// Detection sources
// ---------------------------------------------------------------------------

/**
 * How a port layer's icons are sized: an aircraft's bracket half extent is
 * `ceil(drawnPx * 20 / 23) + 2`, turned from 16 drawn px.
 */
const PORT_HALF = Object.freeze({ num: 20, den: 23, pad: 2, orientMinPx: 16 });

/**
 * Place a port layer's contacts for the frame (`portLayer`), as a layer
 * moves its own: each on its motion segment (`_seg` from `_pos`, with
 * `iconMotion.js`) at the scene's clock, or where it was moved (`_cpu`),
 * and each icon (`_icon`) bracketed as the renderer sizes it, by
 * `IconSizer` against the camera: what a layer handing objects writes on
 * them, and what a detection source has detection work out.
 */
function placePortLayer(layer, world) {
  const { iconMotion, iconTrueSize, modelRecord } = world.core;
  const t = world.clockMs();
  const pose = world.core.rendererOf.findCamera(world.viewer).pose();
  const sizer = (layer._sizer ??= new iconTrueSize.IconSizer());
  sizer.view(pose, pose.position, world.height);
  if (layer.recede) sizer.recedeBy(layer.recede, layer.recedeParams);
  const frame = (layer._frame ??= new Float64Array(16));
  let oriented = 0;
  for (const obj of layer.objects) {
    if (!obj._cpu && (obj._seg || obj._pos))
      iconMotion.motionPosition(obj._seg, obj._pos, t, obj._truth);
    sync(obj);
    const icon = obj._icon;
    if (!icon) continue;
    sizer.posX = obj._truth.x;
    sizer.posY = obj._truth.y;
    sizer.posZ = obj._truth.z;
    sizer.measure(icon.curve ?? null);
    let limbScale = 1;
    if (obj._trackedSubject !== true) {
      sizer.measureRecede();
      limbScale = sizer.recedeScale;
    }
    sizer.symPx = icon.symPx * sizer.nearFarScale * limbScale;
    sizer.trueSizeM = icon.trueSizeM > 0 ? icon.trueSizeM : 0;
    sizer.drawn();
    const drawnPx = sizer.drawnPx;
    const bracket = layer.bracket ?? PORT_HALF;
    const half = Math.ceil((drawnPx * bracket.num) / bracket.den) + bracket.pad;
    obj.bracketHalfWidth = obj.bracketHalfHeight = half;
    if (!icon.oriented || !pose.right || !pose.up) continue;
    // When it turns: as a model always, at its true size once that reaches
    // its symbol (a vessel's hull), or from a drawn size.
    const mpp = sizer.metersPerPixel;
    let units = Number.NaN;
    if (icon.turn === 'model') {
      if (mpp > 0) units = mpp;
    } else if (icon.turn === 'true') {
      const trueSizeM = sizer.trueSizeM;
      if (mpp > 0 && trueSizeM > 0 && !(trueSizeM / mpp < sizer.symPx))
        units = icon.oriented.quadM / drawnPx;
    } else if (drawnPx >= (bracket.orientMinPx ?? Number.POSITIVE_INFINITY))
      units = icon.oriented.quadM / drawnPx;
    if (!(units === units)) continue;
    // By its own heading (degrees, as given), else its motion's course.
    const heading =
      obj._heading !== undefined
        ? obj._heading * (Math.PI / 180)
        : ((iconMotion.motionCourse(obj._seg, obj._course, t, obj._glide) ||
            0) *
            Math.PI) /
          180;
    modelRecord.headingFrame(obj._truth, heading, frame);
    iconTrueSize.sizeOrientedBracket(
      obj,
      pose,
      frame,
      icon.oriented.beam,
      icon.oriented.length,
      icon.oriented.height,
      units,
    );
    oriented++;
  }
  return oriented;
}

/**
 * Give a port layer's fake (`fakeLayer`) a detection source
 * (`getDetectionSource`), on a checkout that has them and unless the run
 * hands objects (`world.handObjects`): the same contacts, written into a
 * `DetectionSource` as a layer keeps one. Each contact's motion segment
 * (or a point), its icon's size model (or its bracket), labels, card and
 * numbers; a contact moved on the CPU (`_cpu`) is given its place and
 * bracket for the frame (an override). A by-id layer leaves out contacts
 * past the horizon (`setHorizonCulls`) and hidden ones (`_drawn === false`),
 * but for the tracked one and one a model draws (`_modelDrawn`, given
 * `FLAG_UNCULLED`); another hides those only on `drawnOnly` asks.
 * A query is noted as `getDetectableObjects` notes it; a paint that asks
 * for none (a source read by its slots) is not noted.
 *
 * Through `world.portTransport` (`'loopback'` with a `lag`), the source is
 * sent to a mirror (`detectionTransport.mjs`) and detection reads that,
 * on the page's clock.
 */
function portAdapter(adapter, layer, seen, world, byId, isFlights) {
  const D = world.core.detectionSource;
  if (!D || world.handObjects === true) return;
  let source = null;
  let link = null;
  let transport = null;
  let drawnOnly = false;
  const bySlot = [];
  const slots = [];
  adapter.getDetectionSource = (query) => {
    seen.sourced++;
    if (!query) seen.bySlot++;
    if (query) {
      seen.queries.push(`${layer.id} ${queryText(query)}`);
      drawnOnly = query.drawnOnly === true;
    }
    const t = world.clockMs();
    if (!source) {
      source = new D.DetectionSource();
      source.describe = (slot) => {
        seen.described++;
        return bySlot[slot] ?? null;
      };
      if (world.portTransport) {
        transport =
          world.portTransport.kind === 'loopback'
            ? world.transports.loopbackTransport(world.portTransport.lag)
            : world.transports.inProcessTransport();
        const mirror = new D.DetectionSourceMirror();
        mirror.describe = source.describe;
        link = world.transports.linkSource(source, mirror, transport);
        world.portLinks.push(transport);
      }
    }
    if (world.portWritesOnce && source.count > 0) {
      source.beginFrame(world.clockMs());
      return source;
    }
    source.setHorizonCulls(byId);
    source.setRecede(layer.recede ?? null, layer.recedeParams ?? null);
    source.setBracket(layer.bracket ?? PORT_HALF);
    // A ranked layer walks to its cap (`rankedWalk`): its first rows.
    source.setTakeFirst(layer.ranked === true);
    source.beginFrame(t);
    let n = 0;
    for (const obj of layer.objects) {
      const slot = source.slotFor(obj.sourceId);
      bySlot[slot] = obj;
      obj._detected ??= () => {
        const read = link ? link.mirror : source;
        const at = read.slotOf(obj.sourceId);
        return at < 0 ? undefined : read.records[at];
      };
      slots[n++] = slot;
      const isTracked = isFlights
        ? obj.skipLabel === true && obj._trackedSubject === true
        : obj.skipLabel === true && obj.tracked !== false;
      let flags = 0;
      if (obj.skipLabel) flags |= D.FLAG_SKIP_LABEL;
      if (isTracked) flags |= D.FLAG_TRACKED;
      if (isFlights && !obj._trackedSubject) flags |= D.FLAG_NOT_TRACKED;
      if (obj.pipLod === true) flags |= D.FLAG_PIP_LOD;
      if (obj.depthTested === true) flags |= D.FLAG_DEPTH_TESTED;
      if (obj.alert) flags |= D.FLAG_ALERT;
      if (obj.metricDim === true) flags |= D.FLAG_METRIC_DIM;
      if (obj.bracketCasing) flags |= D.FLAG_CASING;
      if (obj.bracketShape === 'half') flags |= D.FLAG_HALF_SHAPE;
      if (obj._modelDrawn === true) flags |= D.FLAG_UNCULLED;
      if (obj._hiddenByView === true) flags |= D.FLAG_HIDDEN;
      if (obj._icon?.turn === 'true') flags |= D.FLAG_TURN_AT_TRUE_SIZE;
      if (obj._icon?.turn === 'model') flags |= D.FLAG_TURN_AS_MODEL;
      if (obj._heading !== undefined) flags |= D.FLAG_TURN_BY_HEADING;
      const tracked = isFlights ? obj._trackedSubject === true : isTracked;
      if (obj._drawn === false && (byId ? !tracked : drawnOnly))
        flags |= D.FLAG_HIDDEN;
      source.setFlags(slot, flags);
      source.setType(slot, obj.type);
      source.setTier(slot, obj.tier);
      source.setLabel(slot, obj.id);
      source.setMetric(slot, obj.metric);
      source.setCard(slot, obj.cardSourceId, obj.cardEntryId);
      source.setNumber(slot, D.NUM_SALIENCE, obj.salience);
      source.setNumber(slot, D.NUM_INTEREST, obj.interest);
      source.setNumber(slot, D.NUM_HEADING, obj.headingDeg);
      source.setNumber(slot, D.NUM_FRP, obj.frp);
      source.setNumber(slot, D.NUM_MAGNITUDE, obj.magnitude);
      source.setNumber(slot, D.NUM_BRACKET_ALPHA, obj.bracketAlpha);
      if (obj._cpu) {
        seen.overrides++;
        source.setPoint(slot, PORT_ORIGIN);
        source.setNoSize(slot);
        source.setOverride(
          slot,
          obj._truth,
          obj.bracketHalfWidth > 0 ? obj.bracketHalfWidth : 0,
          obj.bracketHalfHeight > 0 ? obj.bracketHalfHeight : 0,
        );
        continue;
      }
      if (obj._seg || obj._pos) {
        source.setMotion(slot, obj._seg, obj._pos);
        source.setCourse(
          slot,
          obj._heading !== undefined ? obj._heading : obj._course,
          obj._glide ?? null,
        );
      } else source.setPoint(slot, obj._truth);
      const icon = obj._icon;
      if (icon)
        source.setIconSize(
          slot,
          icon.symPx,
          icon.trueSizeM,
          icon.curve ?? null,
          icon.oriented ?? null,
        );
      else if (obj.bracketHalfWidth > 0 && obj.bracketHalfHeight > 0)
        source.setFixedSize(slot, obj.bracketHalfWidth, obj.bracketHalfHeight);
      else source.setNoSize(slot);
    }
    source.setOrder(slots, n);
    if (!link) return source;
    link.send();
    // The page's clock: the engine reads segments at the frame's time.
    link.mirror.clock = t;
    return link.mirror;
  };
}

// ---------------------------------------------------------------------------
// Scenes
// ---------------------------------------------------------------------------

/** Where a contact moved on the CPU is kept: its place is its override. */
const PORT_ORIGIN = Object.freeze({ x: 0, y: 0, z: 0 });

/** The scene clock's start, epoch ms: when a port contact's motion begins. */
const PORT_T0 = EPOCH_UNIX_MS + CLOCK_START_MS;

/** An aircraft icon as the port scenes size it (`_icon`). */
const PORT_AIRCRAFT_ICON = Object.freeze({
  symPx: 20,
  trueSizeM: 60,
  curve: Object.freeze({
    near: 100_000,
    nearValue: 1.6,
    far: 20_000_000,
    farValue: 0.6,
  }),
});

/** A turned aircraft (a view sheet's airframe), above 16 drawn px. */
const PORT_ORIENTED = Object.freeze({
  beam: 36,
  length: 40,
  height: 9,
  quadM: 64,
});

/**
 * Port contacts (`portLayer`) on the globe, placed as `geoContacts` places
 * them, each then on a motion segment of `motion(obj, i)` (none: still) from
 * where it starts; none drifts.
 */
function portContacts(random, count, prefix, place, motion, fields = {}) {
  const out = geoContacts(random, count, prefix, place, fields);
  out.forEach((obj, i) => {
    obj._vlon = 0;
    obj._vlat = 0;
    obj._pos = Cesium.Cartesian3.clone(obj._truth);
    const seg = motion?.(obj, i, random);
    if (seg) obj._seg = seg;
  });
  return out;
}

/** A lerp from where `obj` starts, `dLon` and `dLat` degrees over `ms`. */
function portLerp(obj, dLon, dLat, ms, t0 = PORT_T0, course0Deg) {
  const seg = {
    kind: 'lerp',
    from: Cesium.Cartesian3.fromDegrees(obj._lon, obj._lat, obj._h),
    to: Cesium.Cartesian3.fromDegrees(obj._lon + dLon, obj._lat + dLat, obj._h),
    t0,
    t1: t0 + ms,
  };
  if (course0Deg !== undefined) {
    seg.course0Deg = course0Deg;
    seg.courseSlopeDeg = 5;
  }
  return seg;
}

/** An arc from where `obj` starts. */
function portArc(obj, speedMps, trackDeg, turnRateDps, climbMps = 0) {
  return {
    kind: 'arc',
    fix: Cesium.Cartesian3.fromDegrees(obj._lon, obj._lat, obj._h),
    t0: PORT_T0,
    minDtS: -2,
    maxDtS: 30,
    speedMps,
    trackDeg,
    turnRateDps,
    climbMps,
  };
}

/** Chrome of the `cards` scene: the title bar, a rail and the timeline. */
const CARDS_HUD = Object.freeze([
  {
    selector: '#title-bar',
    rect: { left: 520, top: 0, width: 560, height: 44 },
  },
  {
    selector: '.gev-panel-rail--left',
    rect: { left: 0, top: 90, width: 64, height: 700 },
  },
  {
    selector: '#world-timeline',
    rect: { left: 300, top: 846, width: 1000, height: 40 },
  },
]);

/**
 * The scenes, on a 1600 × 900 view. Each: the camera's `altitudeM` (an
 * identity camera, screen x and y from world x and y, unless `camera` aims a
 * perspective one: `{lon, lat, height, heading, pitch}`), the `density` and
 * `mode` to start in, `frames` and `dtMs` per frame, `build(random, size)`
 * its layers (`{id, objects}`, plain contacts of its own rather than layer
 * modules'), `after(world)` once they are placed, `step(f, world)` the
 * changes before frame `f`, `hud` chrome on the page, `cards` overlay
 * entries (`{sourceId, entries}`), `probeLane` to record what a paint lane
 * is handed, and `expect` the coverage it must reach (`checkCoverage`).
 */
/**
 * A scene for measuring (`scripts/bench-detection-source.mjs`), not a
 * golden: `count` aircraft over the globe on arcs (a source by id, their
 * icons sized by the camera), viewed at a continental height while the
 * camera turns, for `frames` frames.
 */
export function portBenchScene(count, frames = 60) {
  return {
    camera: { lon: -95, lat: 38, height: 3_000_000 },
    posed: true,
    density: 100,
    mode: 'DENSE',
    frames,
    dtMs: 16,
    build(random) {
      const flights = portContacts(
        random,
        count,
        'b',
        () => [-180 + random() * 360, -60 + random() * 120, 10_000],
        (obj, i, r) =>
          portArc(obj, 200 + r() * 300, r() * 360, (r() - 0.5) * 2),
      );
      for (const obj of flights) obj._icon = PORT_AIRCRAFT_ICON;
      return [{ id: 'flights', port: true, objects: flights }];
    },
    step(f, world) {
      world.aim({
        lon: -95 + f * 0.05,
        lat: 38,
        height: 3_000_000,
        heading: f * 0.002,
      });
    },
  };
}

/**
 * A scene for measuring the overlay at a regional view (every glyph drawn),
 * not a golden: `count` aircraft on arcs, `nearShare` of them (a quarter
 * unless given) within about 1,000 km of the view's centre and the rest over
 * the globe, the camera 1,500 km over (-74, 41) panning and turning, for
 * `frames` frames.
 */
export function portRegionBenchScene(count, frames = 60, nearShare = 0.25) {
  const near = Math.floor(count * nearShare);
  return {
    camera: { lon: -74, lat: 41, height: 1_500_000 },
    posed: true,
    density: 100,
    mode: 'DENSE',
    frames,
    dtMs: 16,
    build(random) {
      const flights = portContacts(
        random,
        count,
        'b',
        (i) =>
          i < near
            ? [-74 + (random() - 0.5) * 24, 41 + (random() - 0.5) * 16, 10_000]
            : [-180 + random() * 360, -60 + random() * 120, 10_000],
        (obj, i, r) =>
          portArc(obj, 200 + r() * 300, r() * 360, (r() - 0.5) * 2),
      );
      for (const obj of flights) obj._icon = PORT_AIRCRAFT_ICON;
      return [{ id: 'flights', port: true, objects: flights }];
    },
    step(f, world) {
      world.aim({
        lon: -74 + f * 0.02,
        lat: 41,
        height: 1_500_000,
        heading: f * 0.002,
      });
    },
  };
}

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
      for (const v of vessels) {
        v.position = new Cesium.Cartesian3(0, 0, 0);
        v._truth = new Cesium.Cartesian3(0, 0, 0);
      }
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
    build(random) {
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

  /** Rest, a source dropping most contacts, a cut far away and back. */
  teleport: {
    altitudeM: 60_000,
    density: 75,
    mode: 'DENSE',
    frames: 40,
    dtMs: 40,
    build(random) {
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
    step(f, world) {
      const { setDetectionTuning, setMode } = world.core.detection;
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
      tracked[0]._trackedSubject = true;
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
        s._truth = new Cesium.Cartesian3(0, 0, 0);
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
          _truth: new Cesium.Cartesian3(0, 0, 0),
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

  /**
   * A perspective globe view from 9,000 km, above where every glyph is drawn
   * (2.4 Mm): contacts all over the world, most off the screen, past the
   * limb or (high satellites) behind the camera, some not drawn by their
   * layer; a tracked aircraft past the limb. The camera turns and tilts.
   */
  globeCull: {
    camera: { lon: -40, lat: 20, height: 9_000_000, pitch: -1.4 },
    density: 100,
    mode: 'DENSE',
    frames: 48,
    dtMs: 50,
    build(random) {
      const flights = geoContacts(random, 300, 'gc', () => [
        -180 + random() * 360,
        -70 + random() * 140,
        10_000,
      ]);
      for (let i = 0; i < flights.length; i += 10) flights[i]._drawn = false;
      const tracked = flights[1];
      tracked._lon = 140;
      tracked._lat = 5;
      tracked.skipLabel = true;
      tracked._trackedSubject = true;
      geoPlace(tracked);
      const military = geoContacts(
        random,
        40,
        'gm',
        () => [-180 + random() * 360, -60 + random() * 120, 9_000],
        { tier: 'military' },
      );
      const satellites = geoContacts(
        random,
        60,
        'gs',
        (i) =>
          i < 40
            ? [
                -180 + random() * 360,
                -60 + random() * 120,
                500_000 + i * 20_000,
              ]
            : [
                -60 + random() * 40,
                10 + random() * 20,
                20_000_000 + i * 200_000,
              ],
        { type: 'SAT', _live: true },
      );
      satellites[0].salience = 3;
      satellites[0].id = 'ISS';
      return [
        { id: 'flights', objects: flights },
        { id: 'military', objects: military },
        { id: 'satellites', objects: satellites },
      ];
    },
    step(f, world) {
      if (f > 0) geoDrift(world.all);
      const t = Math.min(1, Math.max(0, (f - 8) / 22));
      const tilt = Math.min(1, Math.max(0, (f - 30) / 10));
      world.aim({
        lon: -40 + t * 20,
        lat: 20,
        height: 9_000_000,
        heading: t * 1.0,
        pitch: -1.4 + tilt * 0.6,
      });
      if (f === 41) world.moveEnd.raise();
    },
    expect: { cullFrames: 40, behindCamera: 20 },
  },

  /**
   * Descend from 4,000 km through 2.4 Mm, rest in the fade band (1.1 to
   * 2.4 Mm) where glyphs dissolve, go on to 600 km, resize the page and
   * tilt so that contacts fall behind the camera. A tracked aircraft stays
   * off the screen and must keep refreshing between solves.
   */
  descentFade: {
    camera: { lon: -100, lat: 35, height: 4_000_000 },
    density: 75,
    mode: 'DENSE',
    frames: 60,
    dtMs: 50,
    build(random) {
      const flights = geoContacts(random, 260, 'df', (i) =>
        i < 200
          ? [-130 + random() * 60, 17 + random() * 36, 10_000]
          : [-180 + random() * 360, -60 + random() * 120, 10_000],
      );
      const tracked = flights[0];
      tracked._lon = -76;
      tracked._lat = 40;
      tracked._vlon = 0.05;
      tracked._vlat = 0;
      tracked.skipLabel = true;
      tracked._trackedSubject = true;
      geoPlace(tracked);
      const military = geoContacts(
        random,
        30,
        'dm',
        () => [-120 + random() * 40, 25 + random() * 20, 9_000],
        { tier: 'military' },
      );
      const satellites = geoContacts(
        random,
        20,
        'ds',
        () => [-104 + random() * 8, 32 + random() * 6, 2_000_000],
        { type: 'SAT', _live: true },
      );
      return [
        { id: 'flights', objects: flights },
        { id: 'military', objects: military },
        { id: 'satellites', objects: satellites },
      ];
    },
    step(f, world) {
      if (f > 0) geoDrift(world.all);
      let height = 4_000_000;
      if (f >= 10 && f < 20)
        height = logLerp(4_000_000, 1_700_000, (f - 9) / 10);
      else if (f >= 20 && f < 40) height = 1_700_000;
      else if (f >= 40 && f < 50)
        height = logLerp(1_700_000, 600_000, (f - 39) / 10);
      else if (f >= 50) height = 600_000;
      if (f === 30) world.resize(1280, 800);
      const pitch =
        f >= 52 ? -Math.PI / 2 + Math.min(1, (f - 51) / 6) * 1.0 : -Math.PI / 2;
      world.aim({ lon: -100, lat: 35, height, pitch });
      if (f === 20 || f === 40 || f === 58) world.moveEnd.raise();
    },
    expect: {
      cullFrames: 10,
      fadeBandFrames: 15,
      refreshFrames: 20,
      trackedRefresh: 8,
      behindCamera: 10,
    },
  },

  /**
   * Bracket groups at a regional height (all glyphs drawn, groups on):
   * tight clusters of aircraft, one across the screen's edge, one coming
   * apart and one coming together, then a zoom and a pan.
   */
  groups: {
    camera: { lon: 10, lat: 50, height: 250_000 },
    density: 100,
    mode: 'DENSE',
    frames: 56,
    dtMs: 50,
    build(random) {
      const cluster = (prefix, n, lon, lat, spread) =>
        geoContacts(random, n, prefix, () => [
          lon + (random() - 0.5) * spread,
          lat + (random() - 0.5) * spread * 0.6,
          10_000,
        ]).map((o) => Object.assign(o, { _vlon: 0, _vlat: 0 }));
      const a = cluster('ga', 12, 8.5, 50.5, 0.08);
      const b = cluster('gb', 8, 11.0, 49.6, 0.06);
      const edge = cluster('ge', 10, 13.55, 50.0, 0.1);
      const apart = cluster('gp', 9, 9.5, 49.2, 0.05);
      for (const o of apart) {
        o._vlon = (o._lon - 9.5) * 0.12;
        o._vlat = (o._lat - 49.2) * 0.12;
        o._moveFrom = 15;
      }
      const together = cluster('gt', 9, 12.0, 50.7, 0.7);
      for (const o of together) {
        o._vlon = (12.0 - o._lon) / 20;
        o._vlat = (50.7 - o._lat) / 20;
        o._moveFrom = 10;
        o._moveUntil = 30;
      }
      const background = geoContacts(random, 40, 'gx', () => [
        6 + random() * 8,
        48.6 + random() * 2.8,
        10_000,
      ]);
      return [
        {
          id: 'flights',
          objects: [...a, ...b, ...edge, ...apart, ...together, ...background],
        },
      ];
    },
    step(f, world) {
      for (const o of world.all) {
        if (o._moveFrom !== undefined) {
          if (f < o._moveFrom || f >= (o._moveUntil ?? Infinity)) continue;
          o._lon += o._vlon;
          o._lat += o._vlat;
          geoPlace(o);
        } else if (f > 0) {
          o._lon += o._vlon * 0.2;
          o._lat += o._vlat * 0.2;
          geoPlace(o);
        }
      }
      let height = 250_000;
      let lon = 10;
      if (f >= 36 && f < 46) height = logLerp(250_000, 120_000, (f - 35) / 10);
      if (f >= 46) height = 120_000;
      if (f >= 46) lon = 10 + ((f - 45) / 10) * 1.5;
      world.aim({ lon, lat: 50, height });
      if (f === 46 || f === 55) world.moveEnd.raise();
    },
    expect: { groupFrames: 20 },
    expectNone: ['viewFrames'],
  },

  /**
   * Callouts around page chrome (the title bar, a rail, the timeline),
   * overlay cards that come and go (an ambient card, a selected card a
   * contact is anchored to) and annotation callouts; a probe lane records
   * the live-contact test detection hands the overlay.
   */
  cards: {
    altitudeM: 60_000,
    density: 100,
    mode: 'DENSE',
    frames: 44,
    dtMs: 50,
    hud: CARDS_HUD,
    probeLane: true,
    build(random, { width, height }) {
      const nearChrome = aircraft(random, 18, 'cc', (i) =>
        i < 6
          ? [560 + i * 90, 60 + random() * 20]
          : i < 12
            ? [80 + random() * 20, 150 + (i - 6) * 100]
            : [340 + (i - 12) * 150, 820 + random() * 10],
      );
      const open = aircraft(random, 20, 'co', () => [
        300 + random() * (width - 600),
        200 + random() * (height - 400),
      ]);
      const anchored = open[0];
      anchored.skipLabel = true;
      anchored._trackedSubject = true;
      anchored.selected = true;
      anchored.cardSourceId = 'scene-cards';
      anchored.cardEntryId = 'card-sel';
      return [{ id: 'flights', objects: [...nearChrome, ...open] }];
    },
    cards(world) {
      const anchored = world.layers[0].objects.find(
        (o) => o.cardEntryId === 'card-sel',
      );
      return {
        sourceId: 'scene-cards',
        entries: (f) => [
          {
            id: 'card-sel',
            position: anchored._truth,
            variant: 'selected',
            title: 'SELECTED',
            selected: true,
            placement: 'above',
            collisionDomain: 'selected-dom',
            horizonCull: false,
            edgeFade: 'none',
          },
          ...(f >= 10 && f < 30
            ? [
                {
                  id: 'card-amb',
                  position: screenPoint(820, 430, world.width, world.height),
                  variant: 'card',
                  title: 'AMBIENT CARD',
                  placement: 'above',
                  verticalOnly: true,
                  collisionDomain: 'ambient-card',
                  horizonCull: false,
                  edgeFade: 'none',
                },
              ]
            : []),
        ],
      };
    },
    step(f, world) {
      if (f > 0)
        drift(world.layers[0].objects.slice(18), world.width, world.height);
      const rects =
        f >= 16 && f < 36
          ? [
              { x: 700, y: 380, w: 220, h: 90 },
              { x: 1100, y: 520, w: 180, h: 70 },
            ]
          : [];
      world.core.worldOverlay.setAnnotationCalloutRects?.(
        world.viewer,
        rects,
        rects.length,
      );
    },
    expect: { cardFrames: 20, obstacleFrames: 30, dodgeFrames: 20 },
    expectNone: ['viewFrames'],
  },

  /**
   * Cockpit: the camera rides behind a tracked aircraft, Cockpit opens on
   * it, hops to a satellite subject and closes again
   * (`gev:cockpit-mode-changed`, dispatched on the page).
   */
  cockpit: {
    camera: { lon: -0.2, lat: 51.4, height: 10_300, pitch: -0.08 },
    density: 75,
    mode: 'DENSE',
    frames: 48,
    dtMs: 50,
    build(random) {
      const subject = geoContacts(
        random,
        1,
        'ck',
        () => [-0.2, 51.42, 10_000],
        {
          skipLabel: true,
          _trackedSubject: true,
        },
      );
      subject[0]._vlon = 0;
      subject[0]._vlat = 0.002;
      const traffic = geoContacts(random, 40, 'ct', () => [
        -0.6 + random() * 0.8,
        51.0 + random() * 1.2,
        6_000 + random() * 6_000,
      ]);
      const satellites = geoContacts(
        random,
        6,
        'cs',
        () => [-0.4 + random() * 0.4, 51.6 + random() * 0.6, 420_000],
        { type: 'SAT', _live: true },
      );
      return [
        { id: 'flights', objects: [...subject, ...traffic] },
        { id: 'satellites', objects: satellites },
      ];
    },
    step(f, world) {
      if (f > 0) geoDrift(world.all);
      const subject = world.layers[0].objects[0];
      world.aim({
        lon: subject._lon,
        lat: subject._lat - 0.02,
        height: 10_300,
        heading: Math.min(0.3, f * 0.01),
        pitch: -0.08,
      });
      const cockpit = (detail) =>
        world.window.dispatchEvent(
          new CustomEvent('gev:cockpit-mode-changed', { detail }),
        );
      if (f === 6)
        cockpit({ active: true, subjectId: 'ck-0', layerId: 'flights' });
      if (f === 24)
        cockpit({ active: true, subjectId: 'cs-0', layerId: 'satellites' });
      if (f === 38) cockpit({ active: false, subjectId: null, layerId: null });
    },
    expect: { behindCamera: 20 },
  },

  /**
   * Satellites crossing the screen's right edge and coming back, from
   * 1,000 km (where every glyph is drawn, so each satellite has a box).
   */
  satEdge: {
    camera: { lon: 20, lat: 0, height: 1_000_000 },
    density: 100,
    mode: 'DENSE',
    frames: 40,
    dtMs: 50,
    build(random) {
      const satellites = geoContacts(
        random,
        8,
        'se',
        (i) => [23.6 + i * 0.1, -1.5 + i * 0.4, 500_000],
        { type: 'SAT', _live: true },
      );
      for (const s of satellites) {
        s._vlon = 0.08;
        s._vlat = 0;
      }
      const flights = geoContacts(random, 30, 'sf', () => [
        15 + random() * 10,
        -3 + random() * 6,
        10_000,
      ]);
      return [
        { id: 'flights', objects: flights },
        { id: 'satellites', objects: satellites },
      ];
    },
    step(f, world) {
      for (const s of world.layers[1].objects) {
        if (f === 20) s._vlon = -s._vlon;
        if (f > 0) {
          s._lon += s._vlon;
          geoPlace(s);
        }
      }
      world.aim({ lon: 20, lat: 0, height: 1_000_000 });
    },
    expect: { satOffscreenFrames: 10, satOnscreenFrames: 10 },
    expectNone: ['viewFrames'],
  },

  /**
   * Every kind of contact under a view at a continental height (2,600 km),
   * panned east, turned and tilted: aircraft (some with a sized bracket),
   * satellites low and high (the ISS by its card), vessels and fires placed
   * by their cards (none registered, so each at its own point), a tracked
   * aircraft and a selected fire beside the screen, a selected vessel, an
   * aircraft past the limb.
   */
  viewLayers: {
    camera: { lon: -100, lat: 40, height: 2_600_000 },
    density: 100,
    mode: 'DENSE',
    frames: 48,
    dtMs: 40,
    build(random) {
      const flights = geoContacts(random, 220, 'vl', (i) =>
        i < 150
          ? [-125 + random() * 50, 25 + random() * 30, 10_000]
          : [-180 + random() * 360, -60 + random() * 120, 10_000],
      );
      for (let i = 0; i < flights.length; i += 4) {
        flights[i].bracketHalfWidth = 10 + (i % 9);
        flights[i].bracketHalfHeight = 8 + (i % 7);
      }
      const tracked = flights[1];
      Object.assign(tracked, {
        _lon: -70,
        _lat: 40,
        _vlon: -0.6,
        _vlat: 0,
        skipLabel: true,
        tracked: true,
        _trackedSubject: true,
      });
      geoPlace(tracked);
      Object.assign(flights[2], { _lon: 80, _lat: -40, _vlon: 0, _vlat: 0 });
      geoPlace(flights[2]);
      const satellites = geoContacts(
        random,
        80,
        'vs',
        (i) => [
          -180 + random() * 360,
          -60 + random() * 120,
          i % 5 === 4 ? 20_000_000 + i * 100_000 : 450_000 + i * 5_000,
        ],
        { type: 'SAT', _live: true },
      );
      Object.assign(satellites[0], {
        id: 'ISS',
        salience: 3,
        cardSourceId: 'iss-card',
        cardEntryId: '25544',
      });
      const vessels = geoContacts(
        random,
        120,
        'vv',
        () => [-130 + random() * 70, 20 + random() * 30, 0],
        { type: 'SEA', metric: '12 kn', cardSourceId: 'vessel-cards' },
      );
      for (const v of vessels) {
        v.cardEntryId = v.sourceId;
        v._vlon *= 0.1;
        v._vlat *= 0.1;
      }
      Object.assign(vessels[3], { skipLabel: true, selected: true });
      const fires = geoContacts(
        random,
        200,
        'vf',
        () => [-125 + random() * 60, 25 + random() * 25, 5],
        { type: 'FIRE', tier: 'fire', id: 'FIRE', cardSourceId: 'fire-cards' },
      );
      for (const fire of fires) {
        fire.frp = Math.round(Math.pow(10, random() * 3.5) * 10) / 10;
        fire.metric = `${fire.frp} MW`;
        fire.cardEntryId = `fire:${fire.sourceId}`;
        fire._vlon = 0;
        fire._vlat = 0;
      }
      Object.assign(fires[0], {
        _lon: -60,
        _lat: 40,
        skipLabel: true,
        cardEntryId: 'selected-fire:vf-0',
      });
      geoPlace(fires[0]);
      return [
        { id: 'flights', objects: flights },
        { id: 'satellites', objects: satellites },
        { id: 'ais-live-vessels', objects: vessels },
        { id: 'firms', objects: fires },
      ];
    },
    step(f, world) {
      if (f > 0) geoDrift(world.all);
      const t = Math.min(1, Math.max(0, (f - 6) / 28));
      world.aim({
        lon: -100 + 12 * t,
        lat: 40 + 2 * t,
        height: 2_600_000 + 100_000 * t,
        heading: 0.26 * t,
        pitch: -Math.PI / 2 + 0.26 * t,
      });
      if (f === 35) world.moveEnd.raise();
    },
    expect: { cullFrames: 40, refreshFrames: 10 },
  },

  /**
   * A pan that crosses 2.4 Mm down and up again: paints with a view, then
   * paints that draw every glyph (and keep their collection), then a view
   * again, all while the camera moves.
   */
  viewBand: {
    camera: { lon: -30, lat: 45, height: 3_200_000 },
    density: 100,
    mode: 'DENSE',
    frames: 60,
    dtMs: 40,
    build(random) {
      const flights = geoContacts(random, 260, 'vb', (i) =>
        i < 200
          ? [-40 + random() * 60, 30 + random() * 30, 10_000]
          : [-180 + random() * 360, -60 + random() * 120, 10_000],
      );
      const tracked = flights[0];
      Object.assign(tracked, {
        _lon: -45,
        _lat: 45,
        _vlon: 0.4,
        _vlat: 0,
        skipLabel: true,
        tracked: true,
        _trackedSubject: true,
      });
      geoPlace(tracked);
      const military = geoContacts(
        random,
        30,
        'vbm',
        () => [-35 + random() * 50, 35 + random() * 20, 9_000],
        { tier: 'military' },
      );
      const satellites = geoContacts(
        random,
        30,
        'vbs',
        () => [-40 + random() * 60, 30 + random() * 30, 600_000],
        { type: 'SAT', _live: true },
      );
      return [
        { id: 'flights', objects: flights },
        { id: 'military', objects: military },
        { id: 'satellites', objects: satellites },
      ];
    },
    step(f, world) {
      if (f > 0) geoDrift(world.all);
      const t = Math.min(1, Math.max(0, (f - 4) / 46));
      let height = 3_200_000;
      if (f >= 4 && f < 24)
        height = logLerp(3_200_000, 1_800_000, (f - 4) / 20);
      else if (f >= 24 && f < 44)
        height = logLerp(1_800_000, 3_000_000, (f - 24) / 20);
      else if (f >= 44) height = 3_000_000;
      world.aim({ lon: -30 + 40 * t, lat: 45, height });
      if (f === 51 || f === 58) world.moveEnd.raise();
    },
    expect: { cullFrames: 15, fadeBandFrames: 10 },
  },

  /** A camera cut far away and back, on paints with a view. */
  viewTeleport: {
    camera: { lon: -40, lat: 20, height: 6_000_000 },
    density: 100,
    mode: 'DENSE',
    frames: 44,
    dtMs: 50,
    build(random) {
      const flights = geoContacts(random, 300, 'vt', () => [
        -180 + random() * 360,
        -60 + random() * 120,
        10_000,
      ]);
      const satellites = geoContacts(
        random,
        40,
        'vts',
        () => [-180 + random() * 360, -60 + random() * 120, 700_000],
        { type: 'SAT', _live: true },
      );
      return [
        { id: 'flights', objects: flights },
        { id: 'satellites', objects: satellites },
      ];
    },
    step(f, world) {
      if (f > 0) geoDrift(world.all);
      const far = f >= 14 && f < 28;
      world.aim({
        lon: (far ? 120 : -40) + (f % 14) * 0.3,
        lat: far ? -10 : 20,
        height: 6_000_000,
      });
      if (f === 15 || f === 29) world.moveEnd.raise();
    },
    expect: { cullFrames: 30 },
  },

  /**
   * A sensor's lens, then lens and tube, then neither, on paints with a
   * view: through a lens nothing is left out off the screen.
   */
  viewSensor: {
    camera: { lon: 10, lat: 30, height: 5_000_000 },
    density: 100,
    mode: 'DENSE',
    frames: 48,
    dtMs: 50,
    build(random) {
      const flights = geoContacts(random, 260, 'vn', (i) =>
        i < 180
          ? [-20 + random() * 60, 5 + random() * 50, 10_000]
          : [-180 + random() * 360, -60 + random() * 120, 10_000],
      );
      const satellites = geoContacts(
        random,
        30,
        'vns',
        () => [-20 + random() * 60, 5 + random() * 50, 800_000],
        { type: 'SAT', _live: true },
      );
      return [
        { id: 'flights', objects: flights },
        { id: 'satellites', objects: satellites },
      ];
    },
    step(f, world) {
      if (f > 0) geoDrift(world.all);
      const stages = world.core.styleStages;
      if (f === 0)
        stages.registerStyleStages(world.viewer, {
          retro: { enabled: true, uniforms: { intensity: 1 } },
        });
      if (f === 16)
        stages.registerStyleStages(world.viewer, {
          surveillance: { enabled: true, uniforms: { intensity: 1 } },
        });
      if (f === 32) stages.registerStyleStages(world.viewer, {});
      world.aim({ lon: 10 + f * 0.2, lat: 30, height: 5_000_000 });
    },
    expect: { cullFrames: 30 },
  },

  /**
   * A capped layer far past its cap (sampled), on paints with a view: fires
   * by power, half placed by their cards, one selected.
   */
  viewCap: {
    camera: { lon: 20, lat: 0, height: 2_800_000 },
    density: 100,
    mode: 'DENSE',
    frames: 32,
    dtMs: 50,
    build(random) {
      const fires = geoContacts(
        random,
        5_400,
        'vc',
        (i) =>
          i < 3_000
            ? [5 + random() * 30, -15 + random() * 30, 5]
            : [-180 + random() * 360, -60 + random() * 120, 5],
        { type: 'FIRE', tier: 'fire', id: 'FIRE' },
      );
      for (const [i, fire] of fires.entries()) {
        fire.frp = Math.round(Math.pow(10, random() * 3.5) * 10) / 10;
        fire.metric = `${fire.frp} MW`;
        fire._vlon = 0;
        fire._vlat = 0;
        if (i % 2 === 0) {
          fire.cardSourceId = 'fire-cards';
          fire.cardEntryId = `fire:${fire.sourceId}`;
        }
      }
      fires[0].skipLabel = true;
      return [{ id: 'firms', objects: fires }];
    },
    step(f, world) {
      world.aim({ lon: 20 + f * 0.25, lat: 0, height: 2_800_000 });
    },
    expect: { cullFrames: 25 },
  },

  /**
   * Brackets far wider than the least margin (50 to 160 px), crossing the
   * screen's edges on paints with a view.
   */
  viewWide: {
    camera: { lon: 0, lat: 45, height: 3_000_000 },
    density: 100,
    mode: 'DENSE',
    frames: 40,
    dtMs: 50,
    build(random) {
      const flights = geoContacts(random, 160, 'vw', () => [
        -30 + random() * 60,
        25 + random() * 40,
        10_000,
      ]);
      for (const [i, obj] of flights.entries()) {
        if (i % 3 === 2) continue;
        obj.bracketHalfWidth = 50 + ((i * 37) % 110);
        obj.bracketHalfHeight = 40 + ((i * 53) % 90);
      }
      return [{ id: 'flights', objects: flights }];
    },
    step(f, world) {
      if (f > 0) geoDrift(world.all);
      world.aim({
        lon: Math.sin(f / 6) * 12,
        lat: 45 + Math.cos(f / 7) * 6,
        height: 3_000_000,
      });
      if (f === 36) world.moveEnd.raise();
    },
    expect: { cullFrames: 30 },
  },

  /**
   * Contacts anchored to overlay cards (half of those cards registered), on
   * screen, off it and past the limb, beside contacts placed at their own
   * points, on paints with a view; a tracked one among them.
   */
  viewCards: {
    camera: { lon: 10, lat: 48, height: 3_500_000 },
    density: 100,
    mode: 'DENSE',
    frames: 40,
    dtMs: 50,
    build(random) {
      const flights = geoContacts(random, 80, 'vk', (i) =>
        i < 60
          ? [-50 + random() * 110, 15 + random() * 55, 10_000]
          : [-180 + random() * 360, -60 + random() * 120, 10_000],
      );
      // Half placed by their cards, half at their own points.
      for (const [i, obj] of flights.entries()) {
        if (i % 2 === 1) continue;
        obj.cardSourceId = 'view-cards';
        obj.cardEntryId = `card-${obj.sourceId}`;
      }
      Object.assign(flights[0], {
        skipLabel: true,
        tracked: true,
        _trackedSubject: true,
      });
      return [{ id: 'flights', objects: flights }];
    },
    cards(world) {
      const anchored = world.layers[0].objects.filter((_, i) => i % 4 === 0);
      return {
        sourceId: 'view-cards',
        entries: () =>
          anchored.map((obj) => ({
            id: obj.cardEntryId,
            position: obj._truth,
            variant: 'card',
            title: obj.id,
            placement: 'above',
            collisionDomain: 'ambient-card',
            edgeFade: 'none',
          })),
      };
    },
    step(f, world) {
      if (f > 0) geoDrift(world.all);
      world.aim({ lon: 10 + f * 0.6, lat: 48, height: 3_500_000 });
      if (f === 36) world.moveEnd.raise();
    },
    expect: { cullFrames: 25, cardFrames: 25 },
  },

  /** A spotlight, then isolate, then none, on paints with a view. */
  viewSpotlight: {
    camera: { lon: -90, lat: 38, height: 4_000_000 },
    density: 100,
    mode: 'DENSE',
    frames: 44,
    dtMs: 50,
    build(random) {
      const flights = geoContacts(random, 240, 'vp', (i) =>
        i < 180
          ? [-120 + random() * 60, 20 + random() * 35, 10_000]
          : [-180 + random() * 360, -60 + random() * 120, 10_000],
      );
      const military = geoContacts(
        random,
        30,
        'vpm',
        () => [-120 + random() * 60, 20 + random() * 35, 9_000],
        { tier: 'military' },
      );
      return [
        { id: 'flights', objects: flights },
        { id: 'military', objects: military },
      ];
    },
    step(f, world) {
      if (f > 0) geoDrift(world.all);
      const spot = world.core.spotlight;
      const predicate = (_layerId, record) =>
        String(record?.sourceId ?? '').endsWith('7');
      if (f === 8)
        spot.setSpotlight({
          mode: 'spotlight',
          layers: ['flights'],
          predicate,
        });
      if (f === 22)
        spot.setSpotlight({ mode: 'isolate', layers: ['flights'], predicate });
      if (f === 36) spot.clearSpotlight();
      world.aim({ lon: -90 + f * 0.3, lat: 38, height: 4_000_000 });
    },
    expect: { cullFrames: 30 },
  },

  /**
   * Emergency flights at 4,000 km, satellites drawn over six of them, while
   * the camera pans (a solve every few frames): an emergency contact's
   * bracket lane, and so which box is drawn over which.
   */
  emergencyLane: {
    camera: { lon: -95, lat: 38, height: 4_000_000 },
    density: 100,
    mode: 'DENSE',
    frames: 44,
    dtMs: 50,
    build(random) {
      const flights = geoContacts(random, 200, 've', (i) =>
        i < 160
          ? [-120 + random() * 50, 25 + random() * 25, 10_000]
          : [-180 + random() * 360, -60 + random() * 120, 10_000],
      );
      for (let i = 0; i < 12; i++) flights[i * 7].tier = 'emergency';
      const satellites = geoContacts(
        random,
        20,
        'ves',
        (i) =>
          i < 6
            ? [flights[i * 7]._lon, flights[i * 7]._lat, 800_000]
            : [-120 + random() * 50, 25 + random() * 25, 800_000],
        { type: 'SAT', _live: true },
      );
      return [
        { id: 'flights', objects: flights },
        { id: 'satellites', objects: satellites },
      ];
    },
    step(f, world) {
      if (f > 0) geoDrift(world.all);
      world.aim({ lon: -95 + f * 0.25, lat: 38, height: 4_000_000 });
    },
    expect: { cullFrames: 30 },
  },

  /**
   * At 18,000 km, in the deep-space handoff, a spotlight on the flights
   * matching a few, then a density drop that releases most boxes while
   * their contacts stay in view: fading boxes on solve frames and between
   * them, some with a bracket alpha of their own, some cased.
   */
  spotlightFade: {
    camera: { lon: -90, lat: 38, height: 18_000_000 },
    density: 100,
    mode: 'DENSE',
    frames: 64,
    dtMs: 50,
    build(random) {
      const flights = geoContacts(random, 240, 'sf', (i) =>
        i < 180
          ? [-130 + random() * 80, 10 + random() * 50, 10_000]
          : [-180 + random() * 360, -60 + random() * 120, 10_000],
      );
      flights.forEach((o, i) => {
        if (i % 5 === 1) o.bracketAlpha = 0.6;
        if (i % 7 === 2) o.bracketCasing = true;
      });
      const satellites = geoContacts(
        random,
        20,
        'sfs',
        () => [-130 + random() * 80, 10 + random() * 50, 800_000],
        { type: 'SAT', _live: true },
      );
      return [
        { id: 'flights', objects: flights },
        { id: 'satellites', objects: satellites },
      ];
    },
    step(f, world) {
      if (f > 0) geoDrift(world.all);
      const { setDetectionTuning } = world.core.detection;
      if (f === 4)
        world.core.spotlight.setSpotlight({
          mode: 'spotlight',
          layers: ['flights'],
          predicate: (_layerId, record) =>
            String(record?.sourceId ?? '').endsWith('7'),
        });
      // Past a box's minimum lifetime (2 s), so the solves may let boxes go.
      if (f === 44) setDetectionTuning({ densityPct: 50 });
      if (f === 52) setDetectionTuning({ densityPct: 25 });
      world.aim({ lon: -90 + f * 0.05, lat: 38, height: 18_000_000 });
    },
  },

  /**
   * Under a sensor tube (the aperture's floors suspended): boxes admitted
   * as the camera pans contacts into view, then, at rest, released by a
   * density drop.
   */
  suspendedFloors: {
    camera: { lon: 0, lat: 30, height: 5_000_000 },
    density: 100,
    mode: 'DENSE',
    frames: 64,
    dtMs: 50,
    build(random) {
      const flights = geoContacts(random, 260, 'sp', (i) =>
        i < 200
          ? [-30 + random() * 80, 5 + random() * 50, 10_000]
          : [-180 + random() * 360, -60 + random() * 120, 10_000],
      );
      return [{ id: 'flights', objects: flights }];
    },
    step(f, world) {
      if (f > 0) geoDrift(world.all);
      if (f === 0)
        world.core.styleStages.registerStyleStages(world.viewer, {
          surveillance: { enabled: true, uniforms: { intensity: 1 } },
        });
      // The pan stops at frame 36; boxes are held while the camera moves.
      if (f === 36) world.moveEnd.raise();
      if (f === 44) world.core.detection.setDetectionTuning({ densityPct: 25 });
      world.aim({ lon: Math.min(f, 36) * 0.3, lat: 30, height: 5_000_000 });
    },
    expect: { cullFrames: 30 },
  },

  /**
   * Contacts lost while a box or a fading label holds them, at rest at
   * 4,000 km: after a density drop some leave and come back 150 ms later
   * (a fading label outlives a lost box by then); others leave just before
   * the spotlight is retargeted, before it is cleared and before the
   * detection style changes.
   */
  lostReturn: {
    camera: { lon: -95, lat: 38, height: 4_000_000 },
    density: 100,
    mode: 'DENSE',
    frames: 72,
    dtMs: 50,
    build(random) {
      const flights = geoContacts(random, 200, 'lr', (i) =>
        i < 160
          ? [-120 + random() * 50, 25 + random() * 25, 10_000]
          : [-180 + random() * 360, -60 + random() * 120, 10_000],
      );
      for (let i = 0; i < 8; i++) flights[i * 11].tier = 'emergency';
      flights.forEach((o, i) => {
        if (i % 9 === 4) o.bracketCasing = true;
      });
      return [{ id: 'flights', objects: flights }];
    },
    step(f, world) {
      if (f > 0) geoDrift(world.all);
      const { detection, spotlight } = world.core;
      const hide = (rest, drawn) => {
        for (const [i, obj] of world.layers[0].objects.entries())
          if (i % 20 === rest) obj._drawn = drawn;
      };
      const endsWith = (digit) => (_layerId, record) =>
        String(record?.sourceId ?? '').endsWith(digit);
      if (f === 4)
        spotlight.setSpotlight({
          mode: 'spotlight',
          layers: ['flights'],
          predicate: endsWith('7'),
        });
      // Past a box's minimum lifetime (2 s).
      if (f === 44) {
        detection.setDetectionTuning({ densityPct: 25 });
        hide(3, false);
      }
      if (f === 47) hide(3, true);
      if (f === 52) hide(7, false);
      if (f === 53)
        spotlight.setSpotlight({
          mode: 'spotlight',
          layers: ['flights'],
          predicate: endsWith('3'),
        });
      if (f === 58) hide(13, false);
      if (f === 59) spotlight.clearSpotlight();
      if (f === 64) hide(11, false);
      if (f === 65) detection.setDetectionStyle('surveillance');
    },
    expect: { cullFrames: 30 },
  },

  /**
   * Every glyph drawn at 1,600 km under a spotlight matching none of the
   * flights, as hidden flights appear in three waves: a box admitted on a
   * solve frame.
   */
  glyphAdmit: {
    camera: { lon: -95, lat: 38, height: 1_600_000 },
    density: 75,
    mode: 'DENSE',
    frames: 40,
    dtMs: 50,
    build(random) {
      const flights = geoContacts(random, 160, 'ga', () => [
        -104 + random() * 18,
        32 + random() * 12,
        10_000,
      ]);
      flights.forEach((o, i) => {
        if (i % 4 === 1) o._drawn = false;
      });
      return [{ id: 'flights', objects: flights }];
    },
    step(f, world) {
      if (f > 0) geoDrift(world.all);
      if (f === 2)
        world.core.spotlight.setSpotlight({
          mode: 'spotlight',
          layers: ['flights'],
          predicate: () => false,
        });
      const wave = { 10: 0, 20: 1, 30: 2 }[f];
      if (wave !== undefined)
        for (const [i, obj] of world.layers[0].objects.entries())
          if (i % 4 === 1 && Math.floor(i / 4) % 3 === wave) obj._drawn = true;
    },
  },
  /**
   * Layers handing detection sources (`getDetectionSource`), at a
   * continental height, panned and turned: aircraft on lerps and arcs (by
   * id, their icons sized as the renderer sizes them, a few turned, some
   * receding toward the limb, one hidden, one past the limb), the tracked
   * aircraft and a moved one carried on the CPU (overrides), vessels on
   * lerps with brackets of their own, satellites on one-second glides made
   * anew every 25 frames, beside fires handing objects.
   */
  portTraffic: {
    camera: { lon: -100, lat: 40, height: 3_000_000 },
    posed: true,
    density: 100,
    mode: 'DENSE',
    frames: 52,
    dtMs: 40,
    build(random) {
      const flights = portContacts(
        random,
        180,
        'pf',
        (i) =>
          i < 150
            ? [-125 + random() * 50, 25 + random() * 30, 10_000]
            : [-180 + random() * 360, -60 + random() * 120, 10_000],
        (obj, i, r) =>
          i % 2 === 0
            ? portLerp(
                obj,
                (r() - 0.5) * 2,
                (r() - 0.5) * 2,
                3_000,
                PORT_T0,
                i % 4 === 0 ? 90 : undefined,
              )
            : portArc(
                obj,
                3_000 + r() * 6_000,
                r() * 360,
                (r() - 0.5) * 6,
                i % 3 === 0 ? 40 : 0,
              ),
      );
      flights.forEach((obj, i) => {
        obj._icon =
          i % 5 === 0
            ? { ...PORT_AIRCRAFT_ICON, oriented: PORT_ORIENTED }
            : PORT_AIRCRAFT_ICON;
        if (i % 7 === 0) obj.interest = i % 15;
      });
      Object.assign(flights[1], {
        skipLabel: true,
        tracked: true,
        _trackedSubject: true,
        _cpu: true,
        _lon: -70,
        _lat: 40,
        _vlon: -0.6,
      });
      geoPlace(flights[1]);
      Object.assign(flights[3], { _cpu: true, _vlon: 0.3, _vlat: -0.1 });
      flights[3].bracketHalfWidth = 14;
      flights[3].bracketHalfHeight = 12;
      flights[5]._drawn = false;
      Object.assign(flights[9], { tier: 'emergency', salience: 3 });
      const vessels = portContacts(
        random,
        60,
        'pv',
        () => [-130 + random() * 70, 20 + random() * 30, 0],
        (obj, i, r) =>
          i % 4 === 3
            ? null
            : portLerp(obj, (r() - 0.5) * 0.4, (r() - 0.5) * 0.4, 6_000),
        { type: 'SEA', metric: '12 kn' },
      );
      vessels.forEach((v, i) => {
        if (i % 2 === 0) {
          v.bracketHalfWidth = 9 + (i % 5);
          v.bracketHalfHeight = 6 + (i % 4);
        }
      });
      const satellites = portContacts(
        random,
        90,
        'ps',
        (i) => [
          -180 + random() * 360,
          -60 + random() * 120,
          i % 5 === 4 ? 20_000_000 + i * 100_000 : 450_000 + i * 5_000,
        ],
        (obj, i, r) => portLerp(obj, 0.6 + r(), (r() - 0.5) * 0.5, 1_000),
        { type: 'SAT' },
      );
      Object.assign(satellites[0], {
        id: 'ISS',
        salience: 3,
        cardSourceId: 'iss-card',
        cardEntryId: '25544',
      });
      const fires = geoContacts(
        random,
        80,
        'pk',
        () => [-125 + random() * 60, 25 + random() * 25, 5],
        { type: 'FIRE', tier: 'fire', id: 'FIRE' },
      );
      for (const fire of fires) {
        fire.frp = Math.round(Math.pow(10, random() * 3.5) * 10) / 10;
        fire.metric = `${fire.frp} MW`;
        fire._vlon = 0;
        fire._vlat = 0;
      }
      return [
        {
          id: 'flights',
          port: true,
          objects: flights,
          recede: { active: true, limbM: 3_500_000, strength: 0.5, shrink: 1 },
          recedeParams: { startLimbRatio: 0.4, scaleFloor: 0.6 },
        },
        { id: 'ais-live-vessels', port: true, objects: vessels },
        { id: 'satellites', port: true, objects: satellites },
        { id: 'firms', objects: fires },
      ];
    },
    step(f, world) {
      if (f > 0) geoDrift(world.all);
      // The satellites glide a second at a time: a new lerp every 25 frames.
      if (f > 0 && f % 25 === 0) {
        const t0 = world.clockMs();
        for (const sat of world.layers[2].objects) {
          const p = Cesium.Cartographic.fromCartesian(sat._truth);
          sat._lon = Cesium.Math.toDegrees(p.longitude);
          sat._lat = Cesium.Math.toDegrees(p.latitude);
          sat._seg = portLerp(sat, 0.8, 0.1, 1_000, t0);
        }
      }
      const t = Math.min(1, Math.max(0, (f - 6) / 30));
      world.aim({
        lon: -100 + 14 * t,
        lat: 40 + 3 * t,
        height: 3_000_000 - 200_000 * t,
        heading: 0.3 * t,
        pitch: -Math.PI / 2 + 0.3 * t,
      });
      if (f === 38) world.moveEnd.raise();
    },
    expect: {
      cullFrames: 40,
      behindCamera: 20,
      sourceFrames: 52,
      slotFrames: 10,
      overrideFrames: 52,
      orientedFrames: 52,
    },
  },

  /**
   * Sources at a regional height, where every glyph is drawn and the
   * collection is read again between solves: aircraft and military on arcs
   * (by id), some military moved on the CPU, bracket groups, a pan and
   * moveEnds.
   */
  portRegional: {
    camera: { lon: 10, lat: 48, height: 500_000 },
    posed: true,
    density: 75,
    mode: 'DENSE',
    frames: 48,
    dtMs: 40,
    build(random) {
      const flights = portContacts(
        random,
        260,
        'pr',
        () => [4 + random() * 12, 44 + random() * 8, 9_000],
        (obj, i, r) =>
          i % 3 === 0
            ? portLerp(obj, (r() - 0.5) * 0.3, (r() - 0.5) * 0.3, 4_000)
            : portArc(obj, 200 + r() * 600, r() * 360, (r() - 0.5) * 4),
      );
      for (const obj of flights) obj._icon = PORT_AIRCRAFT_ICON;
      const military = portContacts(
        random,
        40,
        'pm',
        () => [5 + random() * 10, 45 + random() * 6, 8_000],
        (obj, i, r) => portArc(obj, 300 + r() * 300, r() * 360, 0),
        { tier: 'military' },
      );
      military.forEach((m, i) => {
        if (i % 4 === 0)
          Object.assign(m, { _cpu: true, _vlon: 0.02, _vlat: 0.01 });
      });
      return [
        { id: 'flights', port: true, objects: flights },
        { id: 'military', port: true, objects: military },
      ];
    },
    step(f, world) {
      if (f > 0) geoDrift(world.all);
      world.aim({ lon: 10 + f * 0.05, lat: 48, height: 500_000 - f * 2_000 });
      if (f === 20 || f === 40) world.moveEnd.raise();
    },
    expect: { sourceFrames: 48, slotFrames: 20, overrideFrames: 48 },
  },

  /**
   * By the limb from a continental height, aircraft handing a source (by
   * id) whose layer leaves out those past the horizon, but for two a model
   * draws (`_modelDrawn`, carried on the CPU), one just past the limb and
   * one crossing it, and the tracked one past it: the layer hands those
   * whatever the horizon, as before sources.
   */
  portLimb: {
    camera: { lon: 0, lat: 0, height: 3_000_000, pitch: -0.6 },
    posed: true,
    density: 100,
    mode: 'DENSE',
    frames: 40,
    dtMs: 50,
    build(random) {
      const flights = portContacts(
        random,
        120,
        'pl',
        () => [-25 + random() * 50, 5 + random() * 40, 10_000],
        (obj, i, r) => portArc(obj, 4_000 + r() * 4_000, r() * 360, 0),
      );
      for (const obj of flights) obj._icon = PORT_AIRCRAFT_ICON;
      // The limb from 3,000 km is about 49 degrees of arc away: past it.
      Object.assign(flights[0], {
        _modelDrawn: true,
        _cpu: true,
        _lon: 0,
        _lat: 49.6,
        _vlon: 0,
        _vlat: 0,
        bracketHalfWidth: 18,
        bracketHalfHeight: 12,
      });
      Object.assign(flights[1], {
        _modelDrawn: true,
        _cpu: true,
        _lon: 3,
        _lat: 47.5,
        _vlon: 0,
        _vlat: 0.08,
        bracketHalfWidth: 16,
        bracketHalfHeight: 16,
      });
      Object.assign(flights[2], {
        skipLabel: true,
        tracked: true,
        _trackedSubject: true,
        _cpu: true,
        _lon: -3,
        _lat: 50,
        _vlon: 0,
        _vlat: 0,
      });
      for (const obj of flights.slice(0, 3)) geoPlace(obj);
      return [{ id: 'flights', port: true, objects: flights }];
    },
    step(f, world) {
      if (f > 0) geoDrift(world.all);
      world.aim({ lon: 0, lat: 0, height: 3_000_000, pitch: -0.6 });
      if (f === 20) world.moveEnd.raise();
    },
    expect: { sourceFrames: 40, overrideFrames: 40, cullFrames: 40 },
  },

  /**
   * Vessels handing a source (by id) close in, where their hulls reach
   * their true size: turned by their own heading once a hull's true size
   * on screen reaches its symbol, and as a model always for those a model
   * draws; brackets of their own fill (`ceil(drawnPx * 0.8 / 2) + 2`);
   * some placed by their cards (none registered, so each at its own point);
   * some hidden and shown again by what the camera sees; still, then
   * moving on lerps, under a descending, turning camera.
   */
  portVessels: {
    camera: { lon: 4.3, lat: 51.9, height: 12_000, pitch: -1.1 },
    posed: true,
    density: 100,
    mode: 'DENSE',
    frames: 44,
    dtMs: 50,
    build(random) {
      const vessels = portContacts(
        random,
        90,
        'pv',
        () => [4.1 + random() * 0.4, 51.85 + random() * 0.2, 0],
        (obj, i, r) =>
          i % 3 === 0
            ? null
            : portLerp(obj, (r() - 0.5) * 0.01, (r() - 0.5) * 0.01, 8_000),
        { type: 'SEA', metric: '12 kn' },
      );
      vessels.forEach((v, i) => {
        const length = 60 + (i % 7) * 50;
        v._heading = (i * 37) % 360;
        v._icon = {
          symPx: 22 * (0.8 + (i % 4) * 0.15),
          trueSizeM: length,
          curve: { near: 1_000, nearValue: 1.4, far: 2_000_000, farValue: 0.6 },
          turn: i % 9 === 0 ? 'model' : 'true',
          oriented: {
            beam: length / 6,
            length,
            height: i % 9 === 0 ? 12 : 0,
            quadM: i % 9 === 0 ? Number.NaN : length,
          },
        };
        if (i % 5 === 0) {
          v.cardSourceId = 'vessel-cards';
          v.cardEntryId = v.sourceId;
        }
      });
      return [
        {
          id: 'ais-live-vessels',
          port: true,
          objects: vessels,
          bracket: { num: 0.8, den: 2, pad: 2 },
        },
      ];
    },
    step(f, world) {
      for (const [i, v] of world.layers[0].objects.entries())
        v._hiddenByView = i % 11 === 3 && f >= 12 && f < 30;
      world.aim({
        lon: 4.3 + f * 0.001,
        lat: 51.9,
        height: 12_000 - f * 120,
        heading: f * 0.01,
        pitch: -1.1,
      });
      if (f === 24) world.moveEnd.raise();
    },
    expect: { sourceFrames: 44, orientedFrames: 30 },
  },

  /**
   * Satellites handing a source, on one-second glides made anew from where
   * each is every 20 frames, the ISS placed by its card, some hidden by
   * what the camera sees (a model shown in its place, a class hidden) and
   * shown again; from orbit, the camera turning: a capped layer, its rows
   * sampled as objects are.
   */
  portSatellites: {
    camera: { lon: 20, lat: 10, height: 12_000_000 },
    posed: true,
    density: 100,
    mode: 'DENSE',
    frames: 44,
    dtMs: 50,
    build(random) {
      const satellites = portContacts(
        random,
        260,
        'ps',
        (i) => [
          -180 + random() * 360,
          -70 + random() * 140,
          i % 6 === 5 ? 20_000_000 + i * 50_000 : 400_000 + i * 3_000,
        ],
        (obj, i, r) =>
          portLerp(obj, 0.05 + r() * 0.06, (r() - 0.5) * 0.04, 1_000),
        { type: 'SAT' },
      );
      Object.assign(satellites[0], {
        id: 'ISS',
        salience: 3,
        cardSourceId: 'iss-card',
        cardEntryId: '25544',
        _lon: 20,
        _lat: 12,
      });
      geoPlace(satellites[0]);
      satellites[0]._pos = Cesium.Cartesian3.clone(satellites[0]._truth);
      satellites[0]._seg = portLerp(satellites[0], 0.06, 0.01, 1_000);
      for (const [i, sat] of satellites.entries())
        if (i % 13 === 0 && i > 0) sat.salience = 2;
      return [{ id: 'satellites', port: true, objects: satellites }];
    },
    step(f, world) {
      const satellites = world.layers[0].objects;
      if (f > 0 && f % 20 === 0) {
        const t0 = world.clockMs();
        for (const sat of satellites) {
          const p = Cesium.Cartographic.fromCartesian(sat._truth);
          sat._lon = Cesium.Math.toDegrees(p.longitude);
          sat._lat = Cesium.Math.toDegrees(p.latitude);
          sat._seg = portLerp(sat, 0.06, 0.01, 1_000, t0);
        }
      }
      for (const [i, sat] of satellites.entries())
        sat._hiddenByView = i % 17 === 4 && f >= 10 && f < 32;
      world.aim({ lon: 20 + f * 0.4, lat: 10, height: 12_000_000 });
      if (f === 30) world.moveEnd.raise();
    },
    expect: { sourceFrames: 44, satOnscreenFrames: 40 },
  },

  /**
   * Bracket groups over aircraft handing a source, the camera panning:
   * clusters in view, one across the screen's edge and one off it that the
   * pan brings in, more aircraft off the screen but this side of the horizon
   * (the groups count them as they are off it) and more past the horizon.
   */
  portGroups: {
    camera: { lon: 10, lat: 50, height: 250_000 },
    posed: true,
    density: 100,
    mode: 'DENSE',
    frames: 48,
    dtMs: 50,
    build(random) {
      const cluster = (prefix, n, lon, lat, spread) =>
        portContacts(
          random,
          n,
          prefix,
          () => [
            lon + (random() - 0.5) * spread,
            lat + (random() - 0.5) * spread * 0.6,
            10_000,
          ],
          (obj, i, r) => portArc(obj, 150 + r() * 100, r() * 360, 0),
        );
      const flights = [
        ...cluster('qa', 12, 8.5, 50.5, 0.08),
        ...cluster('qe', 10, 13.55, 50.0, 0.1),
        ...cluster('qo', 14, 15.2, 50.1, 0.1),
        ...cluster('qf', 16, 18.5, 49.5, 0.2),
        ...portContacts(
          random,
          60,
          'qx',
          () => [-20 + random() * 60, 35 + random() * 30, 10_000],
          (obj, i, r) => portArc(obj, 200 + r() * 300, r() * 360, 0),
        ),
      ];
      for (const obj of flights) obj._icon = PORT_AIRCRAFT_ICON;
      return [{ id: 'flights', port: true, objects: flights }];
    },
    step(f, world) {
      world.aim({ lon: 10 + f * 0.08, lat: 50, height: 250_000 });
      if (f === 24 || f === 47) world.moveEnd.raise();
    },
    expect: { sourceFrames: 48, groupFrames: 20 },
  },

  /**
   * Bracket groups over aircraft handing a source (whose layer leaves out
   * those past the horizon), the camera at rest, then zooming out at once
   * (frame 8): rows a sweep answered for the camera at rest must not be
   * lost. An aircraft off the screen moved to the centre (frame 12): the
   * same contact, written again. A camera cut (frame 20), then a pan. Fires
   * handed as objects with no id of their own (named by their row), after
   * a layer of aircraft most of which are off the screen.
   */
  portZoom: {
    camera: { lon: 10, lat: 50, height: 250_000 },
    posed: true,
    density: 100,
    mode: 'DENSE',
    frames: 40,
    dtMs: 50,
    build(random) {
      const cluster = (prefix, n, lon, lat, spread) =>
        portContacts(
          random,
          n,
          prefix,
          () => [
            lon + (random() - 0.5) * spread,
            lat + (random() - 0.5) * spread * 0.6,
            10_000,
          ],
          (obj, i, r) => portArc(obj, 150 + r() * 100, r() * 360, 0),
        );
      const flights = [
        ...cluster('za', 12, 8.5, 50.5, 0.08),
        ...cluster('ze', 10, 12.2, 50.0, 0.1),
        ...cluster('zo', 14, 13.6, 50.1, 0.1),
        ...cluster('zj', 3, 21.0, 52.0, 0.1),
        ...cluster('zt', 20, 16.0, 50.0, 1.0),
        ...portContacts(
          random,
          60,
          'zx',
          () => [-20 + random() * 60, 35 + random() * 30, 10_000],
          (obj, i, r) => portArc(obj, 200 + r() * 300, r() * 360, 0),
        ),
      ];
      for (const obj of flights) obj._icon = PORT_AIRCRAFT_ICON;
      // Fires with no id of their own: detection names each by its row.
      const fires = geoContacts(random, 6, 'zf', () => [
        9.5 + random() * 1.2,
        49.8 + random() * 0.6,
        0,
      ]).map((fire) =>
        Object.assign(fire, {
          type: 'FIRE',
          tier: 'fire',
          sourceId: undefined,
          id: undefined,
          metric: undefined,
          frp: 40,
          _vlon: 0,
          _vlat: 0,
        }),
      );
      // A layer keeping every row whatever the horizon, most off the
      // screen, before the fires: what precedes them is the same rows each
      // paint, those the sweep leaves out included.
      const local = portContacts(
        random,
        80,
        'zl',
        (i) =>
          i < 8
            ? [9 + random() * 2, 49.7 + random() * 0.8, 3_000]
            : [-60 + random() * 120, -30 + random() * 80, 3_000],
        (obj, i, r) => portArc(obj, 100 + r() * 100, r() * 360, 0),
      );
      for (const obj of local) obj._icon = PORT_AIRCRAFT_ICON;
      return [
        { id: 'local-adsb', port: true, objects: local },
        { id: 'fires', objects: fires },
        { id: 'flights', port: true, objects: flights },
      ];
    },
    step(f, world) {
      if (f === 12) {
        // The same aircraft, from far off the screen to its centre.
        const jumper = world.registry.find((o) => o.sourceId === 'zj-0');
        jumper._seg = portArc(
          Object.assign(jumper, { _lon: 10, _lat: 50, _h: 10_000 }),
          150,
          90,
          0,
        );
      }
      const height = f < 8 ? 250_000 : 350_000;
      const lon = f < 20 ? 10 : 16 + (f - 20) * 0.03;
      world.aim({ lon, lat: 50, height });
      if (f === 9 || f === 30) world.moveEnd.raise();
    },
    expect: { sourceFrames: 40, groupFrames: 20 },
  },

  /**
   * Aircraft handing sources through everything a camera and a feed do: at
   * rest, a fast pan, a turn, a camera cut, a sensor's lens, a layer
   * switched off and on again, aircraft leaving and arriving every few
   * frames, a tracked aircraft anchored to a selected card, a probe lane
   * reading the live-contact lookup.
   */
  portWorld: {
    camera: { lon: 10, lat: 50, height: 250_000 },
    posed: true,
    density: 100,
    mode: 'DENSE',
    frames: 40,
    dtMs: 50,
    probeLane: true,
    build(random) {
      const near = (prefix, n, lon, lat, spread) =>
        portContacts(
          random,
          n,
          prefix,
          () => [
            lon + (random() - 0.5) * spread,
            lat + (random() - 0.5) * spread * 0.6,
            10_000,
          ],
          (obj, i, r) => portArc(obj, 150 + r() * 150, r() * 360, 0),
        );
      const flights = [
        ...near('wa', 30, 10, 50, 6),
        ...near('wb', 30, 14, 50, 6),
        ...near('wc', 30, 20, 50, 6),
        // Tight clusters, grouped into badges, at both places the view is.
        ...near('wg', 14, 10.2, 50.1, 0.08),
        ...near('wh', 14, 20.1, 50.0, 0.08),
        ...portContacts(
          random,
          60,
          'wx',
          () => [-30 + random() * 80, 30 + random() * 35, 10_000],
          (obj, i, r) => portArc(obj, 200 + r() * 300, r() * 360, 0),
        ),
      ];
      for (const obj of flights) obj._icon = PORT_AIRCRAFT_ICON;
      const anchored = flights[3];
      anchored.skipLabel = true;
      anchored._trackedSubject = true;
      anchored.selected = true;
      anchored.cardSourceId = 'world-cards';
      anchored.cardEntryId = 'card-sel';
      const local = near('wl', 50, 15, 50, 14);
      for (const obj of local) obj._icon = PORT_AIRCRAFT_ICON;
      this._arrivals = near('wn', 12, 14, 50, 4);
      for (const obj of this._arrivals) obj._icon = PORT_AIRCRAFT_ICON;
      return [
        { id: 'flights', port: true, objects: flights },
        { id: 'local-adsb', port: true, objects: local },
      ];
    },
    cards(world) {
      const anchored = world.registry.find((o) => o.cardEntryId === 'card-sel');
      return {
        sourceId: 'world-cards',
        entries: () => [
          {
            id: 'card-sel',
            position: anchored._truth,
            variant: 'selected',
            title: 'SELECTED',
            selected: true,
            placement: 'above',
            collisionDomain: 'selected-dom',
            horizonCull: false,
            edgeFade: 'none',
          },
        ],
      };
    },
    step(f, world) {
      const flights = world.layers.find((l) => l.id === 'flights');
      // Aircraft leave and arrive.
      if (f > 0 && f % 3 === 0) {
        flights.objects.splice(10 + (f % 7), 1);
        const arriving = this._arrivals[(f / 3) % this._arrivals.length];
        if (!flights.objects.includes(arriving)) {
          arriving._sceneLayer = 'flights';
          if (!world.registry.includes(arriving)) world.registry.push(arriving);
          flights.objects.push(arriving);
        }
      }
      // The local layer off for four frames.
      const local = world.layers.find((l) => l.id === 'local-adsb').adapter;
      local._record = { enabled: !(f >= 29 && f < 33) };
      const stages = world.core.styleStages;
      if (f === 23)
        stages.registerStyleStages(world.viewer, {
          surveillance: { enabled: true, uniforms: { intensity: 1 } },
        });
      if (f === 28) stages.registerStyleStages(world.viewer, {});
      let lon = 10;
      let heading = 0;
      if (f >= 6) lon = 10 + Math.min(f - 5, 8) * 0.4;
      if (f >= 14) heading = Math.min(f - 13, 8) * 0.12;
      if (f >= 22) lon = 20 + (f - 22) * 0.02;
      world.aim({ lon, lat: 50, height: 250_000, heading });
      if (f === 5 || f === 35) world.moveEnd.raise();
    },
    expect: { sourceFrames: 40, cardFrames: 8, groupFrames: 30 },
  },

  /**
   * Bracket groups over aircraft standing still (points), many off the
   * screen this side of the horizon, the camera panning to frame 19 and at
   * rest from 20 (a move end at 21): through a worker, groups count those
   * off the screen from its samples, a paint late while the camera moves
   * and the very samples of a paint at rest after (`groupRestFrame`).
   */
  portGroupsRest: {
    camera: { lon: 10, lat: 50, height: 250_000 },
    posed: true,
    density: 100,
    mode: 'DENSE',
    frames: 40,
    dtMs: 50,
    groupRestFrame: 20,
    build(random) {
      const cluster = (prefix, n, lon, lat, spread) =>
        portContacts(random, n, prefix, () => [
          lon + (random() - 0.5) * spread,
          lat + (random() - 0.5) * spread * 0.6,
          10_000,
        ]);
      const flights = [
        ...cluster('ra', 12, 8.5, 50.5, 0.08),
        ...cluster('re', 10, 11.6, 50.0, 0.1),
        ...cluster('ro', 14, 12.4, 50.1, 0.1),
        ...cluster('rf', 16, 14.5, 49.5, 0.2),
        ...cluster('rw', 30, 6.5, 50.2, 0.3),
        ...portContacts(random, 80, 'rx', () => [
          -20 + random() * 60,
          35 + random() * 30,
          10_000,
        ]),
      ];
      for (const obj of flights) obj._icon = PORT_AIRCRAFT_ICON;
      return [{ id: 'flights', port: true, objects: flights }];
    },
    step(f, world) {
      world.aim({ lon: 10 + Math.min(f, 19) * 0.1, lat: 50, height: 250_000 });
      if (f === 21) world.moveEnd.raise();
    },
    expect: { sourceFrames: 40, groupFrames: 20 },
  },

  /**
   * `portGroups` under a spotlight from frame 4, then isolating: off-screen
   * aircraft the spotlight does not hide still count for their groups.
   */
  portGroupsSpot: {
    camera: { lon: 10, lat: 50, height: 250_000 },
    posed: true,
    density: 100,
    mode: 'DENSE',
    frames: 40,
    dtMs: 50,
    build(random) {
      return SCENES.portGroups.build(random);
    },
    step(f, world) {
      const spot = world.core.spotlight;
      const predicate = (_layerId, record) =>
        String(record?.sourceId ?? '').endsWith('3');
      if (f === 4)
        spot.setSpotlight({
          mode: 'spotlight',
          layers: ['flights'],
          predicate,
        });
      if (f === 24)
        spot.setSpotlight({ mode: 'isolate', layers: ['flights'], predicate });
      if (f === 36) spot.clearSpotlight();
      world.aim({ lon: 10 + f * 0.08, lat: 50, height: 250_000 });
      if (f === 20) world.moveEnd.raise();
    },
    expect: { sourceFrames: 40, groupFrames: 20 },
  },

  /**
   * A timeline played far faster than the frames (10 then 36,000 times),
   * then sought back an hour and forward a day: aircraft on arcs that run
   * on past their windows, across many cells a frame.
   */
  portReplay: {
    camera: { lon: 10, lat: 50, height: 400_000 },
    posed: true,
    density: 100,
    mode: 'DENSE',
    frames: 40,
    dtMs: 50,
    build(random) {
      const flights = portContacts(
        random,
        200,
        'rp',
        () => [4 + random() * 12, 46 + random() * 8, 10_000],
        (obj, i, r) => ({
          ...portArc(obj, 150 + r() * 200, r() * 360, (r() - 0.5) * 2),
          minDtS: -1e6,
          maxDtS: 1e6,
        }),
      );
      for (const obj of flights) obj._icon = PORT_AIRCRAFT_ICON;
      return [{ id: 'flights', port: true, objects: flights }];
    },
    step(f, world) {
      if (f === 6) world.clockRate = 10;
      if (f === 14) world.clockRate = 36_000;
      if (f === 22) world.clockShift -= 3_600_000;
      if (f === 26) world.clockRate = 1;
      if (f === 30) world.clockShift += 86_400_000;
      world.aim({ lon: 10, lat: 50, height: 400_000 });
    },
    expect: { sourceFrames: 40 },
  },

  /**
   * Cells at their edges, from a globe height turning: aircraft on the
   * cells' edges crossing them, satellites at orbital speed, cells across
   * the horizon as the view turns, aircraft moved by their layer
   * (overrides).
   */
  portCells: {
    camera: { lon: 0, lat: 20, height: 9_000_000 },
    posed: true,
    density: 100,
    mode: 'DENSE',
    frames: 40,
    dtMs: 50,
    build(random) {
      const edges = portContacts(
        random,
        300,
        'ce',
        (i) => [
          -60 + 2 * Math.floor(random() * 60) + (random() - 0.5) * 0.02,
          -20 + 2 * Math.floor(random() * 40),
          10_000,
        ],
        (obj, i, r) => portArc(obj, 250 + r() * 300, r() < 0.5 ? 90 : 0, 0),
      );
      const sats = portContacts(
        random,
        200,
        'cs',
        () => [random() * 360 - 180, -70 + random() * 140, 500_000],
        (obj, i, r) => ({
          ...portArc(obj, 7_600, r() * 360, 0),
          minDtS: -1e6,
          maxDtS: 1e6,
        }),
        { type: 'SAT' },
      );
      const moved = portContacts(
        random,
        40,
        'cm',
        () => [-40 + random() * 80, -10 + random() * 50, 9_000],
        null,
      );
      moved.forEach((m) =>
        Object.assign(m, { _cpu: true, _vlon: 0.3, _vlat: 0.1 }),
      );
      for (const obj of [...edges, ...moved]) obj._icon = PORT_AIRCRAFT_ICON;
      return [
        { id: 'flights', port: true, objects: [...edges, ...moved] },
        { id: 'satellites', port: true, objects: sats },
      ];
    },
    step(f, world) {
      if (f > 0) geoDrift(world.all.filter((o) => o._cpu));
      world.aim({ lon: f * 3, lat: 20, height: 9_000_000, heading: f * 0.02 });
    },
    expect: { sourceFrames: 40 },
  },

  /**
   * A globe: zoomed in at once (20,000 to 3,000 km, frame 10), then cut to
   * the far side (frame 20), then out again (frame 30).
   */
  portGlobe: {
    camera: { lon: 0, lat: 10, height: 20_000_000 },
    posed: true,
    density: 100,
    mode: 'DENSE',
    frames: 40,
    dtMs: 50,
    build(random) {
      const flights = portContacts(
        random,
        1_500,
        'gl',
        () => [random() * 360 - 180, -60 + random() * 120, 10_000],
        (obj, i, r) => portArc(obj, 200 + r() * 300, r() * 360, 0),
      );
      for (const obj of flights) obj._icon = PORT_AIRCRAFT_ICON;
      return [{ id: 'flights', port: true, objects: flights }];
    },
    step(f, world) {
      const height = f < 10 ? 20_000_000 : f < 30 ? 3_000_000 : 20_000_000;
      const lon = f < 20 ? 0 : 180;
      world.aim({ lon, lat: 10, height });
    },
    expect: { sourceFrames: 40 },
  },

  /**
   * A crowd holding boxes panned off the screen fast (frames 10 to 16):
   * boxes leaving, held off it and lost.
   */
  portCrowd: {
    camera: { lon: 10, lat: 50, height: 300_000 },
    posed: true,
    density: 100,
    mode: 'DENSE',
    frames: 36,
    dtMs: 50,
    build(random) {
      const flights = portContacts(
        random,
        240,
        'cr',
        () => [10 + (random() - 0.5) * 3, 50 + (random() - 0.5) * 2, 10_000],
        (obj, i, r) => portArc(obj, 150 + r() * 100, r() * 360, 0),
      );
      for (const obj of flights) obj._icon = PORT_AIRCRAFT_ICON;
      return [{ id: 'flights', port: true, objects: flights }];
    },
    step(f, world) {
      const lon = f < 10 ? 10 : 10 + Math.min(f - 9, 7) * 1.5;
      world.aim({ lon, lat: 50, height: 300_000 });
      if (f === 9 || f === 30) world.moveEnd.raise();
    },
    expect: { sourceFrames: 36 },
  },

  /**
   * A layer off for longer than a source may go unread (frames 5 to 330):
   * its worker forgets it, and it sends itself whole when it is back.
   */
  portIdle: {
    camera: { lon: 10, lat: 50, height: 400_000 },
    posed: true,
    density: 100,
    mode: 'DENSE',
    frames: 340,
    dtMs: 16,
    build(random) {
      const near = (prefix, n) =>
        portContacts(
          random,
          n,
          prefix,
          () => [10 + (random() - 0.5) * 6, 50 + (random() - 0.5) * 4, 10_000],
          (obj, i, r) => portArc(obj, 150 + r() * 100, r() * 360, 0),
        );
      const flights = near('if', 30);
      const local = near('il', 30);
      for (const obj of [...flights, ...local]) obj._icon = PORT_AIRCRAFT_ICON;
      return [
        { id: 'flights', port: true, objects: flights },
        { id: 'local-adsb', port: true, objects: local },
      ];
    },
    step(f, world) {
      const local = world.layers.find((l) => l.id === 'local-adsb').adapter;
      local._record = { enabled: !(f >= 5 && f < 330) };
      world.aim({ lon: 10 + f * 0.001, lat: 50, height: 400_000 });
    },
    expect: { sourceFrames: 340 },
  },

  /**
   * A source at its paint's cap (2,600) taken by a stride from a globe
   * height (a layer the cap applies to), growing past it (frame 10: the stride goes from 1 to 2) and
   * then given a row at its front (frame 20: every other row moves).
   */
  portCapGrow: {
    camera: { lon: 20, lat: 10, height: 9_000_000 },
    posed: true,
    density: 100,
    mode: 'DENSE',
    frames: 30,
    dtMs: 50,
    build(random) {
      const make = (prefix, n) =>
        portContacts(
          random,
          n,
          prefix,
          () => [random() * 40, -10 + random() * 40, 9_000],
          (obj, i, r) => portArc(obj, 200 + r() * 300, r() * 360, 0),
        );
      const flights = make('cg', 2_600);
      for (const obj of flights) obj._icon = PORT_AIRCRAFT_ICON;
      const later = make('cl', 2);
      for (const obj of later) obj._icon = PORT_AIRCRAFT_ICON;
      this._later = later;
      return [{ id: 'local-adsb', port: true, objects: flights }];
    },
    step(f, world) {
      const add = (obj, front) => {
        obj._sceneLayer = 'local-adsb';
        world.registry.push(obj);
        const layer = world.layers.find((l) => l.id === 'local-adsb');
        if (front) layer.objects.unshift(obj);
        else layer.objects.push(obj);
      };
      if (f === 10) add(this._later[0], false);
      if (f === 20) add(this._later[1], true);
      world.aim({ lon: 20 + f * 0.05, lat: 10, height: 9_000_000 });
    },
    expect: { sourceFrames: 30 },
  },

  /**
   * A source past its paint's cap (2,600) taking its first rows, as a
   * ranked layer walks to its cap: fires, a few hidden by the view, the
   * first rows out of view and the last in it.
   */
  portCap: {
    camera: { lon: 20, lat: 0, height: 2_800_000 },
    posed: true,
    density: 100,
    mode: 'DENSE',
    frames: 16,
    dtMs: 50,
    build(random) {
      // The first 2,700 out of view, the rest in it: the first rows to the
      // cap show none of those in view, a stride some.
      const fires = portContacts(
        random,
        3_000,
        'pc',
        (i) =>
          i < 2_700
            ? [-170 + random() * 40, -40 + random() * 80, 5]
            : [10 + random() * 20, -8 + random() * 16, 5],
        null,
        { type: 'FIRE', tier: 'fire', id: 'FIRE' },
      );
      fires.forEach((fire, i) => {
        fire.frp = 10 + (i % 300);
        fire.metric = `${fire.frp} MW`;
        if (i % 97 === 3) fire._hiddenByView = true;
      });
      return [{ id: 'firms', port: true, ranked: true, objects: fires }];
    },
    step(f, world) {
      world.aim({ lon: 20 + f * 0.2, lat: 0, height: 2_800_000 });
    },
    expect: { sourceFrames: 16 },
  },

  /**
   * A spotlight, then isolate, then none, over aircraft handing a source
   * (its spotlight tests read the layer's own records, `describe`), some
   * anchored to overlay cards (none registered, so each at its own point).
   */
  portSpotlight: {
    camera: { lon: -90, lat: 38, height: 4_000_000 },
    posed: true,
    density: 100,
    mode: 'DENSE',
    frames: 44,
    dtMs: 50,
    build(random) {
      const flights = portContacts(
        random,
        200,
        'pp',
        () => [-120 + random() * 60, 20 + random() * 35, 10_000],
        (obj, i, r) => portArc(obj, 2_000 + r() * 4_000, r() * 360, 0),
      );
      flights.forEach((obj, i) => {
        obj._icon = PORT_AIRCRAFT_ICON;
        if (i % 6 === 0) {
          obj.cardSourceId = 'port-cards';
          obj.cardEntryId = obj.sourceId;
        }
      });
      return [{ id: 'flights', port: true, objects: flights }];
    },
    step(f, world) {
      const spot = world.core.spotlight;
      const predicate = (_layerId, record) =>
        String(record?.sourceId ?? '').endsWith('7');
      if (f === 8)
        spot.setSpotlight({
          mode: 'spotlight',
          layers: ['flights'],
          predicate,
        });
      if (f === 22)
        spot.setSpotlight({ mode: 'isolate', layers: ['flights'], predicate });
      if (f === 36) spot.clearSpotlight();
      world.aim({ lon: -90 + f * 0.3, lat: 38, height: 4_000_000 });
    },
    expect: { sourceFrames: 44, slotFrames: 10, describeFrames: 20 },
  },
});

// ---------------------------------------------------------------------------
// Probe: boxes, labels and protected contacts
// ---------------------------------------------------------------------------

/**
 * Read boxes, labels and protected contacts where `detection.js` keeps them
 * today: the box state it caches on each contact (`obj._boxState`, every
 * contact the scene ever gave, so a fading box whose contact has left is
 * still listed), its label arbiter's render entries
 * (`LabelArbiter#renderEntries`, wrapped while a run lasts) and the paint
 * stamp it writes on a contact painted on the protected path
 * (`_protectedPaintStamp`).
 *
 * A probe is `install(core, world)` returning `{boxes(), labels(),
 * protected(), uninstall()}`, each read once a frame after the frame:
 * `boxes()` a list of `{key, selected, admission, fading, lost, outside,
 * painted, at}`, `labels()` a list per render-entries call of `{key,
 * corner, rank, admitted, alpha, slide}`, `protected()` a list of `{key,
 * painted}`. A variant that keeps these elsewhere brings a probe that reads
 * them there in this format, so its runs compare with these goldens.
 */
/**
 * The object detection read a contact as, where it keeps the contact's box
 * and when it last protected it: the contact itself, or, for one a
 * detection source gave (`portAdapter`), the record detection keeps for
 * its slot (none until it made one).
 */
function detectedOf(obj) {
  return obj._detected ? obj._detected() : obj;
}

export const defaultProbe = {
  install(core, world) {
    const { LabelArbiter } = core.labelArbiter;
    const original = LabelArbiter.prototype.renderEntries;
    const seen = [];
    LabelArbiter.prototype.renderEntries = function (...args) {
      const out = original.apply(this, args);
      seen.push(
        out.map((entry) => ({
          key: entry.candidate?.key,
          corner: entry.placement?.corner,
          rank: entry.solveRank,
          admitted: entry.selected === true,
          alpha: entry.temporalAlpha,
          slide: entry.slideT,
        })),
      );
      return out;
    };
    const stamps = new Map();
    return {
      labels: () => seen.splice(0),
      boxes() {
        const out = [];
        const listed = new Set();
        for (const obj of world.registry) {
          const s = detectedOf(obj)?._boxState;
          // A contact's own box only: detection updates the box it caches on
          // a contact when it reads the contact, so one it was not handed
          // this paint can still point at a box since reused for another.
          if (
            !s ||
            !s.active ||
            listed.has(s) ||
            s.layerId !== obj._sceneLayer ||
            s.sourceId !== obj.sourceId
          )
            continue;
          listed.add(s);
          out.push({
            key: `${s.layerId}:${String(s.sourceId)}`,
            selected: s.selected === true,
            admission: s.lastAdmissionAlpha,
            fading: Number.isFinite(s.exitStartedAt),
            lost: Number.isFinite(s.lostAt),
            outside: s.outside,
            painted: s.paintedStamp !== 0 && s.paintedStamp === s.seenStamp,
            at: [s.lastX, s.lastY, s.lastZ].map(
              (v) => Math.round(v * 1000) / 1000,
            ),
          });
        }
        return out;
      },
      protected() {
        const out = [];
        for (const obj of world.registry) {
          if (!obj.skipLabel) continue;
          const stamp = detectedOf(obj)?._protectedPaintStamp;
          const key = `${obj._layerId ?? obj._sceneLayer}:${obj.sourceId}`;
          out.push({
            key,
            painted: stamp !== undefined && stamp !== stamps.get(obj),
          });
          stamps.set(obj, stamp);
        }
        return out;
      },
      uninstall() {
        LabelArbiter.prototype.renderEntries = original;
      },
    };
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

/**
 * Diagnostics as recorded: durations dropped, `labeledKeys` and
 * `calloutRects` sorted (their order is not what they say), encoded.
 */
function cleanDiagnostics(diag) {
  if (!diag) return encode(diag);
  const out = {};
  for (const key of Object.keys(diag))
    if (!DURATIONS.has(key)) out[key] = diag[key];
  if (Array.isArray(out.labeledKeys))
    out.labeledKeys = [...out.labeledKeys].sort();
  if (Array.isArray(out.calloutRects))
    out.calloutRects = [...out.calloutRects].sort((a, b) =>
      calloutKey(a) < calloutKey(b)
        ? -1
        : calloutKey(a) > calloutKey(b)
          ? 1
          : 0,
    );
  return encode(out);
}

const calloutKey = (r) =>
  `${r.layerId}|${r.sourceId}|${r.side}|${r.x}|${r.y}|${r.w}|${r.h}`;

/** An overlay card's paint rectangle and anchor; `null` when unpainted. */
function paintRect(rect) {
  if (!rect) return null;
  const { x, y, w, h, anchorX, anchorY } = rect;
  return encode({ x, y, w, h, anchorX, anchorY });
}

/** Every lookup result field, encoded; `false` when there is none. */
function lookupBracket(core, sourceId, entryId) {
  const out = { rect: { x: 0, y: 0, w: 0, h: 0 } };
  const found = core.detection.lookupDetectionBracketForEntity(
    sourceId,
    entryId,
    out,
  );
  return found ? encode(out) : false;
}

/** The grid a probe lane asks the live-contact test over: 100 × 100 px. */
const PROBE_CELL_PX = 100;

/**
 * A paint lane that paints nothing and notes what a lane is handed: the
 * live-contact test detection registers (`frame.overlapsLiveContact`) and
 * the hard-chrome test over a grid of cells, as bit strings, and the chrome
 * and annotation rectangles.
 */
function installProbeLane(core, env) {
  let last = null;
  const handle = core.worldOverlay.registerWorldOverlayPaintLane(
    'tracked',
    (frame) => {
      const cols = Math.ceil(env.view.width / PROBE_CELL_PX);
      const rows = Math.ceil(env.view.height / PROBE_CELL_PX);
      let live = '';
      let hard = '';
      const rect = { x: 0, y: 0, w: PROBE_CELL_PX, h: PROBE_CELL_PX };
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          rect.x = c * PROBE_CELL_PX;
          rect.y = r * PROBE_CELL_PX;
          live += frame.overlapsLiveContact?.(rect) ? '1' : '0';
          hard += frame.overlapsHardUi?.(rect) ? '1' : '0';
        }
        live += '/';
        hard += '/';
      }
      const annotations = frame.annotationCalloutRects;
      last = encode({
        live,
        hard,
        uiRects: (frame.uiRects ?? []).map(({ x, y, w, h, hard: isHard }) => ({
          x,
          y,
          w,
          h,
          hard: isHard,
        })),
        annotations: (annotations?.rects ?? [])
          .slice(0, annotations?.count ?? 0)
          .map(({ x, y, w, h }) => ({ x, y, w, h })),
      });
    },
    { id: 'golden-probe', active: true, target: 'shared' },
  );
  return {
    take() {
      const out = last;
      last = null;
      return out;
    },
    unregister: () => handle.unregister(),
  };
}

/**
 * Coverage of one frame (not recorded in the goldens): candidates off the
 * screen, past the limb and behind the camera; whether every glyph is
 * drawn (`allGlyphs`, as detection decides it); bracket groups; id and
 * tracked lookups; chrome, annotation and card obstacles; card paint rects.
 */
function frameCoverage(core, world, diag, seen, overlay) {
  const cam = world.viewer.camera;
  const vp = Cesium.Matrix4.multiply(
    cam.frustum.projectionMatrix,
    cam.viewMatrix,
    new Cesium.Matrix4(),
  );
  const horizon = core.horizon.horizonFrom(cam.positionWC);
  let offscreen = 0;
  let behindCamera = 0;
  let pastLimb = 0;
  let satOffscreen = 0;
  let satOnscreen = 0;
  for (const layer of world.layers) {
    for (const obj of layer.objects) {
      const p = obj._truth;
      const w = vp[3] * p.x + vp[7] * p.y + vp[11] * p.z + vp[15];
      if (w <= 0) {
        behindCamera++;
        continue;
      }
      if (!horizon.isPointVisible(p)) pastLimb++;
      const x = (vp[0] * p.x + vp[4] * p.y + vp[8] * p.z + vp[12]) / w;
      const y = (vp[1] * p.x + vp[5] * p.y + vp[9] * p.z + vp[13]) / w;
      const out = Math.abs(x) > 1 || Math.abs(y) > 1;
      if (out) offscreen++;
      if (obj.type === 'SAT') {
        if (out) satOffscreen++;
        else satOnscreen++;
      }
    }
  }
  const height = cam.positionCartographic?.height;
  const regime = diag?.viewRegime;
  const fade = core.detectionPolicy.unbudgetedGlyphAlphaFor?.(height) ?? 0;
  const allGlyphs =
    (regime !== 'globe' && regime !== 'continental') || fade > 0.001;
  return {
    height,
    allGlyphs,
    fadeBand: height > 1_100_000 && height < 2_400_000,
    offscreen,
    pastLimb,
    behindCamera,
    satOffscreen,
    satOnscreen,
    grouped:
      (diag?.groupedGlyphCount ?? 0) > 0 || diag?.bracketGroups?.length > 0,
    byId: seen.byId,
    tracked: seen.tracked,
    viewGiven: seen.viewGiven,
    viewLeft: seen.viewLeft,
    capped: seen.capped,
    sourced: seen.sourced,
    bySlot: seen.bySlot,
    described: seen.described,
    overrides: seen.overrides,
    oriented: seen.oriented,
    obstacles:
      (overlay?.probe?.uiRects?.length ?? 0) +
      (overlay?.probe?.annotations?.length ?? 0),
    dodges: dodgeCount(diag, overlay),
    cards: Object.values(overlay?.cards ?? {}).filter(Boolean).length,
  };
}

/**
 * Callouts painted next to an obstacle (within `DODGE_GAP_PX` of chrome, an
 * annotation or an overlay card) without overlapping it: placements that
 * had the obstacle to get around.
 */
function dodgeCount(diag, overlay) {
  const obstacles = [
    ...(overlay?.probe?.uiRects ?? []),
    ...(overlay?.probe?.annotations ?? []),
    ...Object.values(overlay?.cards ?? {}).filter(Boolean),
  ];
  const overlaps = (a, b, pad) =>
    a.x - pad < b.x + b.w &&
    b.x - pad < a.x + a.w &&
    a.y - pad < b.y + b.h &&
    b.y - pad < a.y + a.h;
  let count = 0;
  for (const r of diag?.calloutRects ?? []) {
    if (obstacles.some((o) => overlaps(r, o, 0))) continue;
    if (obstacles.some((o) => overlaps(r, o, DODGE_GAP_PX))) count++;
  }
  return count;
}
const DODGE_GAP_PX = 16;

/** Wait for a variant hook, if it has it. */
async function hook(variant, name, ctx) {
  if (typeof variant[name] === 'function') await variant[name](ctx);
}

/**
 * Run scene `name` on `renderer` and return its frames' records and each
 * frame's coverage. One run a process: detection's module state is the
 * process's.
 * @param {string} name
 * @param {{renderer?: string, variant?: object}} [options]
 * @returns {Promise<{frames: object[], coverage: object[], horizonCalls: {isOccluded: number, isOccludedAt: number, horizonNumbers: number}}>}
 */
export async function runScene(
  name,
  {
    renderer = RENDERERS.cesium,
    variant = {},
    scene: given = null,
    record = true,
  } = {},
) {
  // A scene of the caller's (a bench's) in place of the named one.
  const scene = given ?? SCENES[name];
  if (!scene) throw new Error(`Unknown scene ${name}`);
  const core = await loadCore(variant.root ?? CORE_ROOT);
  const { detection, worldOverlay, celestialRing } = core;
  const width = 1600;
  const height = 900;
  const env = installHost({
    width,
    height,
    altitudeM: scene.altitudeM ?? scene.camera?.height ?? 0,
    hud: scene.hud,
  });
  const { viewer } = env;
  celestialRing.setKeyholeFadeTuning?.({
    fadeRatio: 0.07,
    outsideOpacity: 0.01,
  });
  const ports = bindPorts(core, viewer, renderer, env.now, {
    posed: scene.posed === true,
  });
  const governor = installGovernor(core);
  const random = rng(hashSeed(name));
  const layers = scene.build(random, { width, height });
  const seen = {
    queries: [],
    byId: 0,
    tracked: 0,
    viewGiven: 0,
    viewLeft: 0,
    capped: 0,
    sourced: 0,
    bySlot: 0,
    described: 0,
    overrides: 0,
    oriented: 0,
  };
  const world = {
    core,
    viewer,
    window: globalThis.window,
    width,
    height,
    layers,
    registry: [],
    moveEnd: env.moveEnd,
    resize(w, h) {
      env.resize(w, h);
    },
    aim(spec) {
      aimCamera(viewer, env.view, spec);
    },
    get all() {
      return layers.flatMap((l) => l.objects);
    },
    /** The motion clock (epoch ms): the frame port's time. */
    clockMs: () =>
      EPOCH_UNIX_MS + world.clockShift + env.now() * world.clockRate,
    // A scene's own clock, as a timeline plays it: how fast it runs against
    // the frames' time, and how far it was sought (ms).
    clockRate: 1,
    clockShift: 0,
    // Port layers (`portAdapter`): hand objects instead (a variant's), the
    // transport sources cross (a variant's), and the transports made.
    handObjects: false,
    // A bench's: port layers not moved by the harness (`placePortLayer`),
    // and sources written once, then only made current (`beginFrame`), as
    // a layer whose contacts' segments hold writes them.
    placePorts: true,
    portWritesOnce: false,
    portTransport: null,
    transports: Transports,
    portLinks: [],
  };
  for (const layer of layers) {
    for (const obj of layer.objects) {
      obj._sceneLayer = layer.id;
      if (!obj._truth) obj._truth = Cesium.Cartesian3.clone(obj.position);
      if (!BY_ID_LAYERS.has(layer.id)) obj._live = true;
      if (obj._sx !== undefined) {
        obj._truth.x = (obj._sx / width) * 2 - 1;
        obj._truth.y = 1 - (obj._sy / height) * 2;
        obj._truth.z = obj._z;
      }
      sync(obj);
      world.registry.push(obj);
    }
  }
  if (scene.camera) world.aim(scene.camera);
  scene.after?.(world);
  const probe = variant.probe ?? defaultProbe;
  const probeRun = probe.install(core, world);
  const cards = scene.cards?.(world) ?? null;
  const modeChanges = [];
  const ctx = { core, viewer, env, world, scene: name, renderer, frame: -1 };
  const frames = [];
  const coverage = [];
  const presence = [];
  let probeLane = null;
  try {
    await hook(variant, 'beforeInit', ctx);
    worldOverlay.initWorldOverlay(viewer);
    // What each paint draws, by contact (`presenceDifference`); not for
    // a bench (`record: false`), whose paints a page's are.
    detection.recordDetectionPaints?.(record);
    // Input over stand-in handlers, so group badges take clicks
    // (`clicksOf`).
    if (core.dispatcher && core.inputDoubles)
      core.dispatcher.inputFor(viewer, {
        createHandler: () =>
          new core.inputDoubles.FakeScreenSpaceEventHandler(),
        eventTypes: core.inputDoubles.FAKE_EVENT_TYPES,
      });
    detection.initDetection(
      viewer,
      layers.map((layer) => fakeLayer(layer, seen, world)),
      (label) => modeChanges.push(label),
      // A group badge's click goes nowhere here: what it claims is read
      // (`clicksOf`).
      () => {},
    );
    detection.setDetectionTuning({ densityPct: scene.density });
    detection.setMode(scene.mode);
    if (scene.probeLane) probeLane = installProbeLane(core, env);
    await hook(variant, 'afterInit', ctx);
    probeRun.labels();
    let lastEvictionFrame = -Infinity;
    const watched = () => {
      const out = [];
      for (const obj of world.registry) {
        if (obj.skipLabel || obj.selected)
          out.push([obj._sceneLayer, obj.sourceId]);
        if (obj.cardSourceId) out.push([obj.cardSourceId, obj.cardEntryId]);
      }
      out.push(['tracked', '']);
      return out;
    };
    for (let f = 0; f < scene.frames; f++) {
      ctx.frame = f;
      scene.step?.(f, world);
      for (const transport of world.portLinks) transport.tick();
      if (cards)
        worldOverlay.setOverlayEntries(cards.sourceId, cards.entries(f));
      seen.queries = [];
      seen.byId = 0;
      seen.tracked = 0;
      seen.viewGiven = 0;
      seen.viewLeft = 0;
      seen.capped = 0;
      seen.sourced = 0;
      seen.bySlot = 0;
      seen.described = 0;
      seen.overrides = 0;
      seen.oriented = 0;
      const timersFired = env.advance(scene.dtMs);
      // Port layers move their contacts to the paint's time, as layers do
      // before a frame is drawn.
      for (const layer of layers)
        if (layer.port && world.placePorts)
          seen.oriented += placePortLayer(layer, world);
      env.postRender.raise();
      await hook(variant, 'afterFrame', ctx);
      const draw = env.log.splice(0);
      const diag = detection.getDetectionDiagnostics();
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
      const tracking = {};
      for (const [sourceId, entryId] of watched())
        tracking[`${sourceId}:${entryId}`] = lookupBracket(
          core,
          sourceId,
          entryId,
        );
      const overlay = {};
      if (cards) {
        overlay.cards = {};
        for (const entry of cards.entries(f))
          overlay.cards[entry.id] = paintRect(
            worldOverlay.getOverlayPaintRect(cards.sourceId, entry.id),
          );
      }
      if (probeLane) overlay.probe = probeLane.take();
      const queries = {};
      for (const q of seen.queries) queries[q] = (queries[q] ?? 0) + 1;
      const governed = governor.take();
      frames.push({
        frame: f,
        draw,
        boxes: encode(probeRun.boxes()),
        labels: encode(probeRun.labels()),
        protected: encode(probeRun.protected()),
        tracking,
        releases: encode({
          byReason: releasesByReason,
          evictions: evictions.map(({ key, stage, reason, path: p }) => ({
            key,
            stage,
            reason,
            path: p,
          })),
        }),
        overlay,
        queries,
        diagnostics: cleanDiagnostics(diag),
        requests: encode({
          renders: env.takeRenderRequests(),
          governor: governed.requests,
          loop: governed.loop,
          timersFired,
          modeChanges: modeChanges.splice(0),
        }),
      });
      coverage.push(frameCoverage(core, world, diag, seen, overlay));
      // What the frame drew, by contact: kept beside the records, not in
      // them (the goldens hash the records), for `presenceDifference`.
      // (None from a Core that does not keep it: the check is skipped.)
      const painted = detection.getDetectionPaintedKeys?.() ?? null;
      presence.push(
        painted && { ...painted, clicks: clicksOf(core, width, height) },
      );
    }
  } finally {
    probeLane?.unregister();
    detection.destroyDetection();
    worldOverlay.destroyWorldOverlay();
    governor.uninstall();
    probeRun.uninstall();
    ports.unbind();
    env.restore();
  }
  return { frames, coverage, presence, horizonCalls: { ...ports.calls } };
}

/**
 * What a click claims at each point of a grid over the paint (a group
 * badge, an overlay card): `x,y source entry` each, for a frame.
 */
function clicksOf(core, width, height) {
  const out = [];
  const clickCard = core.pickRegistry?.clickCard;
  if (typeof clickCard !== 'function') return out;
  for (let y = 24; y < height; y += 48)
    for (let x = 24; x < width; x += 48) {
      const card = clickCard({
        screenPosition: { x, y },
        gesture: { travelPx: 0 },
      });
      if (card) out.push(`${x},${y} ${card.sourceId} ${card.entryId}`);
    }
  return out;
}

/** A scene's seed from its name. */
function hashSeed(name) {
  return createHash('sha256').update(name).digest().readUInt32LE(0);
}

// ---------------------------------------------------------------------------
// Coverage
// ---------------------------------------------------------------------------

/**
 * A run's coverage, in frames: with every glyph drawn off (`allGlyphs`
 * false) and candidates off the screen, past the limb or behind the camera
 * (`cullFrames`); in the fade band (`fadeBandFrames`); with bracket groups
 * (`groupFrames`); with candidates behind the camera (`behindCamera`); with
 * a satellite off and on the screen (`satOffscreenFrames`,
 * `satOnscreenFrames`); with
 * id lookups between solves (`refreshFrames`) and tracked lookups
 * (`trackedRefresh`); with chrome or annotation obstacles
 * (`obstacleFrames`); with a callout painted within 16 px of such an
 * obstacle or a card without overlapping it (`dodgeFrames`); with an
 * overlay card painted (`cardFrames`); with a ranked walk stopped at its
 * cap (`capFrames`); with a detection source read (`sourceFrames`), one
 * read by its slots between solves (`slotFrames`), the layer's own records
 * read for the spotlight (`describeFrames`), contacts moved on the CPU
 * (`overrideFrames`) and brackets turned with their contacts
 * (`orientedFrames`).
 */
export function summarizeCoverage(coverage) {
  const count = (fn) => coverage.filter(fn).length;
  return {
    frames: coverage.length,
    cullFrames: count(
      (c) => !c.allGlyphs && c.offscreen + c.pastLimb + c.behindCamera > 0,
    ),
    fadeBandFrames: count((c) => c.fadeBand),
    groupFrames: count((c) => c.grouped),
    behindCamera: count((c) => c.behindCamera > 0),
    satOffscreenFrames: count((c) => c.satOffscreen > 0),
    satOnscreenFrames: count((c) => c.satOnscreen > 0),
    refreshFrames: count((c) => c.byId > 0),
    trackedRefresh: count((c) => c.tracked > 0),
    obstacleFrames: count((c) => c.obstacles > 0),
    dodgeFrames: count((c) => c.dodges > 0),
    cardFrames: count((c) => c.cards > 0),
    viewFrames: count((c) => c.viewGiven > 0),
    viewLeftFrames: count((c) => c.viewLeft > 0),
    capFrames: count((c) => c.capped > 0),
    sourceFrames: count((c) => c.sourced > 0),
    slotFrames: count((c) => c.bySlot > 0),
    describeFrames: count((c) => c.described > 0),
    overrideFrames: count((c) => c.overrides > 0),
    orientedFrames: count((c) => c.oriented > 0),
  };
}

/**
 * The coverage a scene's `expect` asks for that its run did not reach, as
 * text; empty when it reached all of it.
 */
export function checkCoverage(name, coverage) {
  const summary = summarizeCoverage(coverage);
  const misses = [];
  for (const [key, min] of Object.entries(SCENES[name].expect ?? {}))
    if (!(summary[key] >= min))
      misses.push(`${name}: ${key} ${summary[key]} < ${min}`);
  for (const key of SCENES[name].expectNone ?? [])
    if (summary[key] !== 0)
      misses.push(`${name}: ${key} ${summary[key]}, none expected`);
  return misses;
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

/** How many leading frames a golden keeps whole. */
export const FULL_FRAMES_KEPT = 1;

const digest = (value) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);

/**
 * A frame's hash line: the whole record's hash, then each part's in `PARTS`
 * order, joined by `:`.
 */
export function frameHash(record) {
  return [digest(record), ...PARTS.map((p) => digest(record[p]))].join(':');
}

/**
 * A run's golden as committed: every frame's hash line and the first frame
 * whole. Full records of the rest are made on demand (`--check` runs the
 * golden's own code again to show a difference field by field).
 */
export function goldenOf(frames) {
  return {
    version: 3,
    frames: frames.length,
    hashes: frames.map(frameHash),
    first: frames.slice(0, FULL_FRAMES_KEPT),
  };
}

/**
 * Compare a run with its golden. Returns null on a match, else the first
 * frame that differs: field by field on the first frame, by which parts'
 * hashes differ after it (`byHash: true`).
 */
export function compareWithGolden(golden, frames) {
  const whole = compareRuns(golden.first, frames.slice(0, golden.first.length));
  if (whole) return whole;
  if (golden.hashes.length !== frames.length)
    return {
      frame: Math.min(golden.hashes.length, frames.length),
      parts: PARTS,
      byHash: true,
      text: `${golden.hashes.length} golden frames, ${frames.length} in this run`,
    };
  for (let f = 0; f < frames.length; f++) {
    const got = frameHash(frames[f]);
    if (got === golden.hashes[f]) continue;
    const want = golden.hashes[f].split(':').slice(1);
    const have = got.split(':').slice(1);
    const parts = PARTS.filter((_, i) => want[i] !== have[i]);
    return {
      frame: f,
      parts,
      byHash: true,
      text: `first difference at frame ${f}, in ${parts.join(', ')} (by hash)`,
    };
  }
  return null;
}

/** The parts of a record. */
export const PARTS = Object.freeze([
  'draw',
  'boxes',
  'labels',
  'protected',
  'tracking',
  'releases',
  'overlay',
  'queries',
  'diagnostics',
  'requests',
]);

/** The order a difference is told in: what was decided, then how it drew. */
const TELL_ORDER = Object.freeze([
  'boxes',
  'labels',
  'protected',
  'tracking',
  'releases',
  'queries',
  'requests',
  'overlay',
  'diagnostics',
  'draw',
]);

/** The first path in `a` and `b` that differs, with both values; else null. */
function firstDifference(a, b, at = '') {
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
      const next = Array.isArray(a) ? `${at}[${key}]` : `${at}.${key}`;
      if (!(key in a))
        return { path: next, expected: undefined, actual: b[key] };
      if (!(key in b))
        return { path: next, expected: a[key], actual: undefined };
      const d = firstDifference(a[key], b[key], next);
      if (d) return d;
    }
    return null;
  }
  return { path: at, expected: a, actual: b };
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

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Frames a contact's state is excused for after its selection shifted. */
export const LAG_SETTLE_FRAMES = 8;

/**
 * Compare two runs' frames, the expected first.
 *
 * With `lag` 0 (the default) every part of every frame must be equal.
 *
 * With `lag` k > 0, for a change that may make selection decisions late or
 * early (a solve in a worker):
 *
 * - Selection decisions are events: a box starting or ending, a label
 *   starting or ending on a corner with an admission, a release
 *   (`selectionEvents`). Each event of one run must be matched by the same
 *   event of the other at most k frames away, each event used once (but
 *   for one in the last k frames, whose match may come after the last).
 * - A contact whose events matched at an offset is shifted: its box and
 *   label state is excused from the frame of the earlier event to
 *   `settle` frames after the later one (its fades run that long), and on
 *   those frames the draw and the overlay, which are not told apart by
 *   contact, are excused too, as are label ranks, release counts and the
 *   diagnostics fields that count or list the boxes and labels held
 *   (`SHIFT_DERIVED_DIAGNOSTICS`).
 * - Everything else is compared on every frame: the boxes and labels of
 *   every other contact, positions wherever both runs have the contact
 *   (a box's world position, a callout's rectangle on the same corner),
 *   the protected path, tracking lookups, layer queries, requests and
 *   every other diagnostics field; and the draw and overlay on every frame
 *   with no shifted contact, the draw with each stroked, filled or clipped
 *   path's subpaths in any order (a path is drawn at once, and boxes
 *   admitted at solves a frame apart are added to it in another order,
 *   `subpathsSorted`).
 *
 * With `presence` (each run's `runScene` presence), on a frame where the
 * actual run counted off-screen rows for bracket groups from a worker's
 * samples (`groupSamples`, an answer old), the group badges alone are
 * excused (`groupExcused`): `diagnostics.bracketGroups`, and the draw atoms
 * anchored in either run's badges (`badges`). Every other part, the draw's
 * other atoms among them, is compared as always.
 *
 * Returns null when they match, else the first frame that does not:
 * `{frame, parts, path, expected, actual, text}`, `text` a readable account
 * of the first field that differs, with the draw calls around the first
 * that differs when the draw does.
 */
export function compareRuns(
  expected,
  actual,
  { lag = 0, settle = LAG_SETTLE_FRAMES, presence = null } = {},
) {
  if (presence) [expected, actual] = groupExcused(expected, actual, presence);
  const n = Math.max(expected.length, actual.length);
  if (expected.length !== actual.length) {
    const f = Math.min(expected.length, actual.length);
    return {
      frame: f,
      parts: PARTS,
      text: `frame ${f}: only the ${expected.length > f ? 'expected' : 'actual'} run has it (${expected.length} expected frames, ${actual.length} actual)`,
    };
  }
  if (!lag) {
    for (let f = 0; f < n; f++) {
      const parts = PARTS.filter((p) => !same(expected[f][p], actual[f][p]));
      if (parts.length) return describe(f, parts, expected[f], actual[f]);
    }
    return null;
  }
  const { miss, excused } = matchSelection(expected, actual, lag, settle);
  for (let f = 0; f < n; f++) {
    if (miss && miss.frame <= f) return miss;
    const a = expected[f];
    const b = actual[f];
    const skip = excused[f];
    const parts = ['protected', 'tracking', 'queries', 'requests'].filter(
      (p) => !same(a[p], b[p]),
    );
    if (diagnosticsDiffer(a, b, skip.size > 0)) parts.push('diagnostics');
    const pos = positionDifference(a, b);
    if (pos)
      return {
        frame: f,
        parts: ['positions', ...parts],
        ...pos,
        text: `frame ${f}: ${pos.text}`,
      };
    if (parts.length) return describe(f, parts, a, b);
    const state = stateDifference(a, b, skip);
    if (state)
      return {
        frame: f,
        parts: [state.part],
        ...state,
        text: `frame ${f}: ${state.text}`,
      };
    if (skip.size === 0) {
      const rest = ['overlay', 'releases'].filter((p) => !same(a[p], b[p]));
      if (!same(subpathsSorted(a.draw), subpathsSorted(b.draw)))
        rest.unshift('draw');
      if (rest.length) return describe(f, rest, a, b);
    } else if (presence?.expected?.[f] && presence?.actual?.[f]) {
      // A shifted contact excuses what it drew and nothing else: the draw
      // and the overlay cards but where they are its own.
      const where = shiftedRects(
        skip,
        presence.expected[f],
        presence.actual[f],
        a,
        b,
      );
      const atomsA = unshiftedAtoms(a.draw, where);
      const atomsB = unshiftedAtoms(b.draw, where);
      const rest = [];
      if (!same(atomsA, atomsB)) rest.push('draw');
      if (
        !same(
          unshiftedCards(a.overlay, where),
          unshiftedCards(b.overlay, where),
        )
      )
        rest.push('overlay');
      if (!same(a.overlay?.probe, b.overlay?.probe)) rest.push('overlay');
      if (rest.length)
        return {
          frame: f,
          parts: rest,
          text: `frame ${f}: ${rest.join(', ')} differ${rest.includes('draw') ? ` beyond what the shifted contacts drew (${firstAtomDifference(atomsA, atomsB)})` : ''}`,
        };
    }
  }
  return miss;
}

/**
 * The diagnostics fields a contact's shifted selection changes, and only
 * that: each counts or lists the boxes or labels held or painted, so a box
 * or label a frame late changes it on the frames that contact is excused,
 * as it changes the draw there.
 *
 * - `boxCount`, `boxesByLayer`, `visibleCount`: the boxes painted.
 * - `bracketOpacityCounts`, `aircraftBracketSectors`: those boxes by alpha
 *   band and by screen sector.
 * - `groupedGlyphCount`, `bracketGroups`: glyphs grouped into badges, a
 *   glyph's alpha (and so whether it is added) following its box.
 * - `selectedCount`, `labeledKeys`, `labelAlphaByKey`, `labelFill`,
 *   `labelLimit`, `labelsByLayer`, `fadingCount`, `calloutRects`: the
 *   labels held, their fades and their plates.
 * - `cohortByLayer`, `cohortCount`, `candidateCount`, `candidatesByLayer`,
 *   `placementBuildCount`, `entitlementByLayer`: the label cohort, drawn
 *   from the boxes held, and the label quotas it gives.
 * - `evictions`, `labelReleasesByReason`, `recentLabelReleases`: the
 *   releases, counted as they happen (matched as events).
 *
 * Every other field (whether the frame solved, its revision, the rows the
 * collection took, the candidates and demand the sweep found) is compared
 * on every frame.
 */
const SHIFT_DERIVED_DIAGNOSTICS = Object.freeze(
  new Set([
    'boxCount',
    'boxesByLayer',
    'visibleCount',
    'bracketOpacityCounts',
    'aircraftBracketSectors',
    'groupedGlyphCount',
    'bracketGroups',
    'selectedCount',
    'labeledKeys',
    'labelAlphaByKey',
    'labelFill',
    'labelLimit',
    'labelsByLayer',
    'fadingCount',
    'calloutRects',
    'cohortByLayer',
    'cohortCount',
    'candidateCount',
    'candidatesByLayer',
    'placementBuildCount',
    'entitlementByLayer',
    'evictions',
    'labelReleasesByReason',
    'recentLabelReleases',
  ]),
);

/**
 * Whether two records' diagnostics differ: wholly, or on a frame where a
 * contact's shift is excused (`shifted`), but for the fields that shift
 * changes (`SHIFT_DERIVED_DIAGNOSTICS`).
 */
function diagnosticsDiffer(a, b, shifted) {
  const da = a.diagnostics;
  const db = b.diagnostics;
  if (same(da, db)) return false;
  if (!shifted || !da || !db) return true;
  const kept = (d) => {
    const out = {};
    for (const key of Object.keys(d))
      if (!SHIFT_DERIVED_DIAGNOSTICS.has(key)) out[key] = d[key];
    return out;
  };
  return !same(kept(da), kept(db));
}

/** Pixels around a group badge its drawing may reach (its plate, its text). */
const BADGE_REACH_PX = 4;

/**
 * Both runs' frames with the group badges taken out where the actual run's
 * groups counted a worker's samples (`presence.actual[f].groupSamples`): the
 * draw as atoms (`unshiftedAtoms`) less those anchored in either run's
 * badges, and no `diagnostics.bracketGroups`. Other frames as they are.
 */
export function groupExcused(expected, actual, presence) {
  const pe = presence.expected ?? [];
  const pa = presence.actual ?? [];
  if (!pa.some((p) => p?.groupSamples > 0)) return [expected, actual];
  const out = [expected.slice(), actual.slice()];
  for (let f = 0; f < actual.length; f++) {
    if (!(pa[f]?.groupSamples > 0)) continue;
    const where = [];
    for (const p of [pe[f], pa[f]]) {
      const b = p?.badges ?? [];
      for (let i = 0; i + 3 < b.length; i += 4)
        where.push(
          b[i] - b[i + 2] - BADGE_REACH_PX,
          b[i + 1] - b[i + 3] - BADGE_REACH_PX,
          b[i] + b[i + 2] + BADGE_REACH_PX,
          b[i + 1] + b[i + 3] + BADGE_REACH_PX,
        );
    }
    for (const run of out) {
      const record = run[f];
      if (!record) continue;
      const diagnostics = { ...record.diagnostics };
      delete diagnostics.bracketGroups;
      run[f] = {
        ...record,
        draw: unshiftedAtoms(record.draw, where),
        diagnostics,
      };
    }
  }
  return out;
}

/** Pixels around a shifted contact's rectangles its drawing may reach. */
const SHIFT_REACH_PX = 14;

/**
 * The rectangles (x0, y0, x1, y1, four numbers each) a frame's shifted
 * contacts (`skip`, by key) drew in either run: their brackets and glyphs
 * (`presence[f].rects`) and their label plates (`calloutRects`), widened
 * by `SHIFT_REACH_PX` for echoes, casings and leaders.
 */
function shiftedRects(skip, pe, pa, a, b) {
  const out = [];
  const add = (x0, y0, x1, y1) =>
    out.push(
      x0 - SHIFT_REACH_PX,
      y0 - SHIFT_REACH_PX,
      x1 + SHIFT_REACH_PX,
      y1 + SHIFT_REACH_PX,
    );
  for (const p of [pe, pa])
    for (const key of skip) {
      const list = p.rects?.[key] ?? [];
      for (let i = 0; i + 3 < list.length; i += 4)
        add(
          list[i] - list[i + 2],
          list[i + 1] - list[i + 3],
          list[i] + list[i + 2],
          list[i + 1] + list[i + 3],
        );
    }
  for (const record of [a, b])
    for (const r of record.diagnostics?.calloutRects ?? [])
      if (skip.has(`${r.layerId}:${r.sourceId}`))
        add(r.x, r.y, r.x + r.w, r.y + r.h);
  return out;
}

function within(where, x, y) {
  for (let i = 0; i < where.length; i += 4)
    if (
      x >= where[i] &&
      x <= where[i + 2] &&
      y >= where[i + 1] &&
      y <= where[i + 3]
    )
      return true;
  return false;
}

/** The numbers of a call's arguments, in order. */
function callNumbers(text) {
  const open = text.indexOf('(');
  if (open < 0) return [];
  return text
    .slice(open + 1, -1)
    .split(',')
    .map(Number)
    .filter((v) => Number.isFinite(v));
}

/**
 * A draw as a sorted list of atoms, each drawn under the style written
 * before it (property writes, `name=value`, kept per canvas): every
 * subpath of a stroked, filled or clipped path, and every other call that
 * places something (its first two numbers its anchor); calls placing
 * nothing (save, restore, a path begun) are no atoms. An atom anchored in
 * one of `where` (a shifted contact's own) is left out.
 */
function unshiftedAtoms(draw, where) {
  if (!Array.isArray(draw)) return draw;
  const style = new Map();
  const atoms = [];
  for (const call of draw) {
    if (typeof call !== 'string') continue;
    const dot = call.indexOf('.');
    const canvas = call.slice(0, dot);
    const rest = call.slice(dot + 1);
    const eq = rest.indexOf('=');
    const paren = rest.indexOf('(');
    if (eq > 0 && (paren < 0 || eq < paren)) {
      const styles = style.get(canvas) ?? {};
      styles[rest.slice(0, eq)] = rest.slice(eq + 1);
      style.set(canvas, styles);
      continue;
    }
    const context = `${canvas}|${JSON.stringify(style.get(canvas) ?? {})}`;
    const m = PATH_CALL.exec(call);
    if (m && !call.includes('addPath(')) {
      for (const sub of m[2].split(/ (?=moveTo\()/)) {
        const [x, y] = callNumbers(sub.slice(0, sub.indexOf(')') + 1));
        if (x !== undefined && within(where, x, y)) continue;
        atoms.push(`${context}|${m[1]}${sub}`);
      }
      continue;
    }
    // Text is drawn at the point after it (`fillText(text, x, y)`).
    const text = /^(?:fill|stroke)Text\(/.test(rest);
    const [x, y] = callNumbers(
      text
        ? `(${rest
            .slice(rest.indexOf('(') + 1)
            .split(',')
            .slice(1)
            .join(',')}`
        : rest,
    );
    if (y === undefined) continue;
    if (within(where, x, y)) continue;
    atoms.push(`${context}|${rest}`);
  }
  return atoms.sort();
}

/** The overlay's cards but those meeting a shifted contact's rectangles. */
function unshiftedCards(overlay, where) {
  const out = {};
  for (const [id, rect] of Object.entries(overlay?.cards ?? {})) {
    if (
      rect &&
      (within(where, rect.x, rect.y) ||
        within(where, rect.x + rect.w, rect.y + rect.h))
    )
      continue;
    out[id] = rect;
  }
  return out;
}

/** The first atom one list has that the other lacks. */
function firstAtomDifference(a, b) {
  const counts = new Map();
  for (const x of b) counts.set(x, (counts.get(x) ?? 0) + 1);
  for (const x of a) {
    const n = counts.get(x) ?? 0;
    if (n === 0) return `expected ${x.slice(0, 160)}`;
    counts.set(x, n - 1);
  }
  for (const [x, n] of counts) if (n > 0) return `actual ${x.slice(0, 160)}`;
  return 'none';
}

/**
 * Whether a run drew what another drew, contact by contact, the expected
 * first: `presence` as `runScene` gives it (each frame's `glyphs`, `boxes`
 * and where each was drawn, from `getDetectionPaintedKeys`, and what clicks
 * claim, `clicksOf`), and each frame's labels shown. Every glyph on the
 * same frames, none lost and none added; with no lag, every box and label
 * on the same frames too, and a click over the grid claiming the same; with
 * a lag of k, each box or label shown for a stretch of frames in one run is
 * shown for a stretch in the other whose start and end are each at most k
 * frames away (a box missing, flickering or flashing in for any number of
 * frames is caught), and clicks are the same wherever the draw is. A run
 * with no record of what it drew, or a different number of frames, is a
 * difference: the check never passes by having nothing to check.
 * Null when they agree; else `{frame, text}`.
 */
export function presenceDifference(expected, actual, { lag = 0 } = {}) {
  const pe = expected.presence;
  const pa = actual.presence;
  if (
    !Array.isArray(pe) ||
    !Array.isArray(pa) ||
    !pe.every(Boolean) ||
    !pa.every(Boolean)
  )
    return { frame: 0, text: 'a run kept no record of what it drew' };
  if (pe.length !== pa.length)
    return {
      frame: Math.min(pe.length, pa.length),
      text: `${pe.length} frames drawn in the expected run, ${pa.length} in the actual`,
    };
  for (let f = 0; f < pe.length; f++) {
    const drawnAlike =
      lag === 0 ||
      same(
        subpathsSorted(expected.frames[f]?.draw),
        subpathsSorted(actual.frames[f]?.draw),
      );
    const [ce, ca] =
      pa[f].groupSamples > 0
        ? withoutBadgeClicks(pe[f].clicks ?? [], pa[f].clicks ?? [])
        : [pe[f].clicks ?? [], pa[f].clicks ?? []];
    if (drawnAlike && !same(ce, ca))
      return {
        frame: f,
        text: `frame ${f}: a click claims ${JSON.stringify(ca)}, expected ${JSON.stringify(ce)}`,
      };
    const a = new Set(pa[f].glyphs);
    const lost = pe[f].glyphs.find((key) => !a.has(key));
    if (lost) return { frame: f, text: `frame ${f}: glyph ${lost} not drawn` };
    const e = new Set(pe[f].glyphs);
    const added = pa[f].glyphs.find((key) => !e.has(key));
    if (added)
      return {
        frame: f,
        text: `frame ${f}: glyph ${added} drawn, not expected`,
      };
  }
  const labelsOf = (frames) =>
    frames.map((record) => {
      const shown = new Set();
      for (const call of record.labels ?? [])
        for (const label of call) if (label.alpha > 0) shown.add(label.key);
      return shown;
    });
  const checks = [
    ['box', pe.map((p) => new Set(p.boxes)), pa.map((p) => new Set(p.boxes))],
    ['label', labelsOf(expected.frames), labelsOf(actual.frames)],
  ];
  for (const [what, e, a] of checks) {
    const keys = new Set();
    for (const set of [...e, ...a]) for (const key of set) keys.add(key);
    for (const key of keys) {
      const se = stretches(e, key);
      const sa = stretches(a, key);
      const miss =
        unmatchedStretch(se, sa, lag, e.length) ??
        unmatchedStretch(sa, se, lag, e.length);
      if (miss)
        return {
          frame: miss[0],
          text: `frame ${miss[0]}: ${what} ${key} shown frames ${miss[0]} to ${miss[1]} in one run with no match within ${lag} frames in the other`,
        };
    }
  }
  return null;
}

/** The click source of a bracket group's badge (`detection.js`). */
const GROUP_CLICK_SOURCE = 'detection-bracket-group';

/**
 * Two runs' clicks (`clicksOf`) but at the points where either claims a
 * group badge: on a frame whose groups counted a worker's samples, a badge
 * may stand elsewhere, and what a click there claims with it.
 */
function withoutBadgeClicks(e, a) {
  const at = (click) => click.slice(0, click.indexOf(' '));
  const badge = new Set();
  for (const click of [...e, ...a])
    if (click.split(' ')[1] === GROUP_CLICK_SOURCE) badge.add(at(click));
  return [
    e.filter((click) => !badge.has(at(click))),
    a.filter((click) => !badge.has(at(click))),
  ];
}

/** The stretches of frames `key` is in `sets`, as [first, last] each. */
function stretches(sets, key) {
  const out = [];
  let from = -1;
  for (let f = 0; f <= sets.length; f++) {
    const on = f < sets.length && sets[f].has(key);
    if (on && from < 0) from = f;
    if (!on && from >= 0) {
      out.push([from, f - 1]);
      from = -1;
    }
  }
  return out;
}

/**
 * The first stretch of `a` with none in `b` starting and ending each at
 * most `lag` frames away (an end at the last frame matching any end past
 * it, as the other run's may come after the last frame recorded).
 */
function unmatchedStretch(a, b, lag, frames) {
  for (const [from, to] of a) {
    const matched = b.some(
      ([f2, t2]) =>
        Math.abs(from - f2) <= lag &&
        (Math.abs(to - t2) <= lag ||
          (to >= frames - 1 - lag && t2 >= frames - 1 - lag)),
    );
    if (!matched) return [from, to];
  }
  return null;
}

/**
 * Each run's selection events, by event: `enter`/`exit` of a box or of a
 * label on a corner with an admission, between one frame and the next (the
 * frame before the first having none), and each release; each with the
 * frames it happens at and the contact it is of.
 */
export function selectionEvents(frames) {
  const events = new Map();
  const add = (event, contact, f) => {
    if (!events.has(event)) events.set(event, { contact, frames: [] });
    events.get(event).frames.push(f);
  };
  let prev = new Map();
  frames.forEach((record, f) => {
    const now = new Map();
    for (const box of record.boxes ?? []) now.set(`box ${box.key}`, box.key);
    for (const call of record.labels ?? [])
      for (const label of call)
        now.set(
          `label ${label.key} ${label.corner} ${label.admitted}`,
          label.key,
        );
    for (const [item, contact] of now)
      if (!prev.has(item)) add(`enter ${item}`, contact, f);
    for (const [item, contact] of prev)
      if (!now.has(item)) add(`exit ${item}`, contact, f);
    for (const e of record.releases?.evictions ?? [])
      add(`release ${e.key} ${e.reason} ${e.stage}`, e.key, f);
    prev = now;
  });
  return events;
}

/**
 * Match the two runs' selection events, each used once, at most `lag`
 * frames apart (in frame order, each event takes the earliest unused one
 * in reach). Returns the first event left unmatched (`miss`) and, per
 * frame, the contacts excused there (`excused`) for having shifted.
 */
function matchSelection(expected, actual, lag, settle) {
  const n = expected.length;
  const excused = Array.from({ length: n }, () => new Set());
  const ea = selectionEvents(expected);
  const eb = selectionEvents(actual);

  let miss = null;
  const note = (frame, event, run) => {
    // Within `lag` frames of the end, the other run's match may come after
    // the last frame recorded.
    if (frame > n - 1 - lag) return;
    if (!miss || frame < miss.frame)
      miss = {
        frame,
        parts: ['selection'],
        path: event,
        text: `frame ${frame}: ${event} happens in the ${run} run with no match within ${lag} frames in the other`,
      };
  };
  for (const event of new Set([...ea.keys(), ...eb.keys()])) {
    const fa = ea.get(event)?.frames ?? [];
    const fb = eb.get(event)?.frames ?? [];
    const contact = (ea.get(event) ?? eb.get(event)).contact;
    let i = 0;
    let j = 0;
    while (i < fa.length && j < fb.length) {
      if (Math.abs(fa[i] - fb[j]) <= lag) {
        if (fa[i] !== fb[j]) {
          const from = Math.min(fa[i], fb[j]);
          const to = Math.min(n - 1, Math.max(fa[i], fb[j]) + settle);
          for (let f = from; f <= to; f++) excused[f].add(contact);
        }
        i++;
        j++;
      } else if (fa[i] < fb[j]) note(fa[i++], event, 'expected');
      else note(fb[j++], event, 'actual');
    }
    while (i < fa.length) note(fa[i++], event, 'expected');
    while (j < fb.length) note(fb[j++], event, 'actual');
  }
  return { miss, excused };
}

/**
 * A frame's draw with each path's subpaths (from each `moveTo`) in sorted
 * order: a path stroked or filled at once draws the same pixels whatever
 * order its subpaths were added in, and boxes held since solves a frame
 * apart are added in the order they were admitted. Paths holding another
 * path (`addPath`) are kept as they are.
 */
function subpathsSorted(draw) {
  if (!Array.isArray(draw)) return draw;
  return draw.map((call) => {
    if (typeof call !== 'string' || call.includes('addPath(')) return call;
    const m = PATH_CALL.exec(call);
    if (!m) return call;
    const subpaths = m[2].split(/ (?=moveTo\()/);
    return `${m[1]}path[${subpaths.sort().join(' ')}])`;
  });
}

/** A stroke, fill or clip of one path: its call, and the path's commands. */
const PATH_CALL = /^(\w+\.(?:stroke|fill|clip)\()path\[([^\]]*)\]\)$/;

/**
 * The first box or label state that differs between two records of a
 * frame, among contacts not excused: a box's whole record, and each label
 * call's entries in order (ranks too, unless a contact is excused, as one
 * shifted label renumbers the rest).
 */
function stateDifference(a, b, skip) {
  const kept = (list) => (list ?? []).filter((x) => !skip.has(x.key));
  const boxA = kept(a.boxes);
  const boxB = kept(b.boxes);
  const d = keyDifference('boxes', boxA, boxB);
  if (d)
    return {
      part: 'boxes',
      ...d,
      text: `${d.path}: ${JSON.stringify(d.expected)} expected, ${JSON.stringify(d.actual)} actual`,
    };
  const calls = Math.max(a.labels?.length ?? 0, b.labels?.length ?? 0);
  const unranked = (x) => {
    const { rank, ...rest } = x;
    return skip.size ? rest : x;
  };
  for (let c = 0; c < calls; c++) {
    const la = kept(a.labels?.[c]).map(unranked);
    const lb = kept(b.labels?.[c]).map(unranked);
    const l = firstDifference(la, lb, `labels[${c}]`);
    if (l)
      return {
        part: 'labels',
        ...l,
        text: `${l.path}: ${JSON.stringify(l.expected)} expected, ${JSON.stringify(l.actual)} actual`,
      };
  }
  return null;
}

/**
 * A frame's selection decisions, as strings: each box's membership, each
 * label's corner and admission, each release.
 */
export function selectionOf(record) {
  const out = new Set();
  for (const box of record.boxes ?? []) out.add(`box ${box.key}`);
  for (const call of record.labels ?? [])
    for (const label of call)
      out.add(`label ${label.key} ${label.corner} ${label.admitted}`);
  for (const e of record.releases?.evictions ?? [])
    out.add(`release ${e.key} ${e.reason} ${e.stage}`);
  return out;
}

/** Positions that differ between two records of a frame, for keys in both. */
function positionDifference(a, b) {
  const boxesB = new Map((b.boxes ?? []).map((x) => [x.key, x]));
  for (const box of a.boxes ?? []) {
    const other = boxesB.get(box.key);
    if (other && !same(box.at, other.at))
      return {
        path: `boxes ${box.key}.at`,
        expected: box.at,
        actual: other.at,
        text: `box ${box.key} at ${JSON.stringify(box.at)} expected, ${JSON.stringify(other.at)} actual`,
      };
  }
  const rect = (r) => `${r.layerId}:${r.sourceId} ${r.side}`;
  const rectsB = new Map(
    (b.diagnostics?.calloutRects ?? []).map((r) => [rect(r), r]),
  );
  for (const r of a.diagnostics?.calloutRects ?? []) {
    const other = rectsB.get(rect(r));
    if (!other) continue;
    const pick = ({ x, y, w, h }) => [x, y, w, h];
    if (!same(pick(r), pick(other)))
      return {
        path: `callout ${rect(r)}`,
        expected: pick(r),
        actual: pick(other),
        text: `callout ${rect(r)} at ${JSON.stringify(pick(r))} expected, ${JSON.stringify(pick(other))} actual`,
      };
  }
  return null;
}

/**
 * For lists of keyed items (boxes), the first key in one run and not the
 * other, so a box gained or lost reads as such rather than as every later
 * index shifted.
 */
function keyDifference(part, a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return null;
  if (!a.every((x) => x?.key !== undefined)) return null;
  if (!b.every((x) => x?.key !== undefined)) return null;
  const inB = new Set(b.map((x) => x.key));
  const inA = new Set(a.map((x) => x.key));
  const lost = a.find((x) => !inB.has(x.key));
  if (lost)
    return { path: `${part} ${lost.key}`, expected: lost, actual: undefined };
  const gained = b.find((x) => !inA.has(x.key));
  if (gained)
    return {
      path: `${part} ${gained.key}`,
      expected: undefined,
      actual: gained,
    };
  const byKey = new Map(b.map((x) => [x.key, x]));
  for (const x of a) {
    const d = firstDifference(x, byKey.get(x.key), `${part} ${x.key}`);
    if (d) return d;
  }
  return null;
}

function describe(f, parts, a, b) {
  const part = TELL_ORDER.find((p) => parts.includes(p));
  const d =
    keyDifference(part, a[part], b[part]) ??
    firstDifference(a[part], b[part], part);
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
