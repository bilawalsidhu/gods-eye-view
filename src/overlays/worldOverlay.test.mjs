import { bindOverlayPorts } from '../testSupport/fakeOverlayPorts.mjs';
import { createNamedMarkers } from '../layers/installations/namedMarkers.js';
import { bindFakeCesiumScene } from '../testSupport/fakeCesiumScene.mjs';
import { renderApplicationHtml } from '../testSupport/applicationHtml.mjs';
import { readStylesheet } from '../testSupport/readStylesheet.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as Cesium from 'cesium';
import {
  getKeyholeGeometry,
  keyholeLabelAlphaFromGeometry,
  setKeyholeFadeTuning,
} from '../celestialRing.js';
import {
  createCctvThumbnailOverlayEntry,
  createFrameSlot,
} from '../data/cctvCards.js';
import { combinedOverlayAlpha } from './worldOverlayDraw.js';
import {
  buildWildlifeLabelEntry,
  buildWildlifeThumbnailEntry,
  buildWildlifeSelectedLabel,
  WILDLIFE_OVERLAY_SOURCE_ID,
  WILDLIFE_OVERLAY_SOURCE_OPTIONS,
  WILDLIFE_LABEL_SOURCE_ID,
  WILDLIFE_LABEL_SOURCE_OPTIONS,
} from '../layers/wildlifeSightings/cards.js';
import {
  AMBIENT_CARD_COLLISION_CAPACITY,
  WORLD_OVERLAY_OCCLUDER_SELECTORS,
  WORLD_OVERLAY_PAINT_LANES,
  clearOverlaySource,
  destroyWorldOverlay,
  getOverlayPaintRect,
  getWorldOverlayDiagnostics,
  hitTestWorldOverlay,
  activateWorldOverlayAction,
  initWorldOverlay,
  subscribeWorldOverlayActions,
  getOverlayProjectedAnchor,
  getQueuedOverlayEntryAlpha,
  isOverlayPointVisible,
  normalizeOverlayEntry,
  paintLaneForOverlayEntry,
  registerWorldOverlayPaintLane,
  selectBoundedOverlayCohort,
  setOverlayEntries,
  setOverlayMarkerObstacles,
  setOverlaySourceAlpha,
  setOverlaySourceVisible,
  setOverlayTheme,
  setLiveContactLookup,
  setProtectedBracketLookup,
  setAnnotationCalloutRects,
  subscribeAnnotationCalloutRects,
} from './worldOverlay.js';
import { getWorldOverlayDrawTheme } from './worldOverlayDraw.js';
import { NATIVE_CARD_THEME_PLATES } from './worldOverlayTokens.js';
import { registerStyleStages } from '../styles/styleStages.js';

class MockEvent {
  constructor() {
    this.listeners = new Set();
  }

  addEventListener(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  raise(...args) {
    for (const listener of [...this.listeners]) listener(...args);
  }
}

function mockContext(target, trace) {
  const calls = [];
  const record = (...call) => {
    calls.push(call);
    trace.push([target, ...call]);
  };
  let strokeStyle = '';
  let lineWidth = 1;
  return {
    calls,
    font: '',
    globalAlpha: 1,
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(value) {
      strokeStyle = value;
      record('strokeStyle', value);
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(value) {
      lineWidth = value;
      record('lineWidth', value);
    },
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
    roundRect(...args) {
      record('roundRect', ...args);
    },
    moveTo(...args) {
      record('moveTo', ...args);
    },
    lineTo(...args) {
      record('lineTo', ...args);
    },
    arcTo(...args) {
      record('arcTo', ...args);
    },
    closePath() {
      record('closePath');
    },
    arc(...args) {
      record('arc', ...args);
    },
    fill() {
      record('fill');
    },
    stroke() {
      record('stroke');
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

function installMockEnvironment({
  width = 400,
  height = 300,
  dpr = 2,
  occluderRect = null,
  occluders = [],
} = {}) {
  const byId = new Map();
  const paintTrace = [];
  const contextRequests = [];
  const ctx = mockContext('shared', paintTrace);
  const detectionCtx = mockContext('detection', paintTrace);
  const surfaceCtx = mockContext('surface', paintTrace);
  const layoutReads = {
    canvasWidth: 0,
    canvasHeight: 0,
    boundingClientRect: 0,
  };
  const selectorQueries = { matches: 0, querySelector: 0, querySelectorAll: 0 };
  const originalPerformance = Object.getOwnPropertyDescriptor(
    globalThis,
    'performance',
  );
  let currentTime = 0;
  Object.defineProperty(globalThis, 'performance', {
    configurable: true,
    value: { now: () => currentTime },
  });

  class MockElement {
    constructor(tagName) {
      this.tagName = tagName.toUpperCase();
      this.id = '';
      this.children = [];
      this.parentElement = null;
      this.style = {};
      this.dataset = {};
      this._listeners = new Map();
      this._classes = new Set();
      this.hidden = false;
      // A browser's new canvas is 300x150 until something sizes it.
      this.width = this.tagName === 'CANVAS' ? 300 : 0;
      this.height = this.tagName === 'CANVAS' ? 150 : 0;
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

    addEventListener(name, listener) {
      if (!this._listeners.has(name)) this._listeners.set(name, new Set());
      this._listeners.get(name).add(listener);
    }

    click() {
      for (const listener of [...(this._listeners.get('click') || [])])
        listener({ target: this });
    }

    replaceChildren(...children) {
      for (const child of this.children) {
        unregister(child);
        child.parentElement = null;
      }
      this.children = [];
      for (const child of children) this.appendChild(child);
    }

    getBoundingClientRect() {
      layoutReads.boundingClientRect++;
      return this._rect;
    }

    getContext(type, options) {
      if (this.tagName !== 'CANVAS') return null;
      contextRequests.push({ id: this.id, type, options });
      if (this.id === 'world-overlay-detection-surface') return detectionCtx;
      if (this.id === 'world-overlay-surface-canvas') return surfaceCtx;
      return ctx;
    }

    querySelector(selector) {
      selectorQueries.querySelector++;
      if (!selector.startsWith('#')) return null;
      const wanted = selector.slice(1);
      const queue = [...this.children];
      while (queue.length) {
        const item = queue.shift();
        if (item.id === wanted) return item;
        queue.push(...item.children);
      }
      return null;
    }

    matches(selector) {
      selectorQueries.matches++;
      if (selector.startsWith('#')) return this.id === selector.slice(1);
      if (selector.startsWith('.')) return this._classes.has(selector.slice(1));
      return false;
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
      if (!this.parentElement) return null;
      const index = this.parentElement.children.indexOf(this);
      return this.parentElement.children[index + 1] || null;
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
    values: new Set(),
    contains(name) {
      return this.values.has(name);
    },
    add(name) {
      this.values.add(name);
    },
    remove(name) {
      this.values.delete(name);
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
      selectorQueries.querySelector++;
      return this.querySelectorAll(selector)[0] || null;
    },
    querySelectorAll(selector) {
      selectorQueries.querySelectorAll++;
      if (selector.startsWith('#')) {
        const element = byId.get(selector.slice(1));
        return element ? [element] : [];
      }
      const matches = [];
      const visit = (node) => {
        if (node.matches?.(selector)) matches.push(node);
        for (const child of node.children) visit(child);
      };
      visit(body);
      return matches;
    },
  };

  const listenerMap = new Map();
  const window = {
    devicePixelRatio: dpr,
    addEventListener(name, listener) {
      if (!listenerMap.has(name)) listenerMap.set(name, new Set());
      listenerMap.get(name).add(listener);
    },
    removeEventListener(name, listener) {
      listenerMap.get(name)?.delete(listener);
    },
    dispatch(name, event = {}) {
      for (const listener of [...(listenerMap.get(name) || [])])
        listener(event);
    },
    listenerCount(name) {
      return listenerMap.get(name)?.size || 0;
    },
    getComputedStyle(element) {
      const style = element?.style || {};
      return {
        display: style.display || 'block',
        visibility: style.visibility || 'visible',
        opacity: style.opacity ?? '1',
        position: style.position || 'static',
        zIndex: style.zIndex || 'auto',
        isolation: style.isolation || 'auto',
        filter: style.filter || 'none',
        transform: style.transform || 'none',
        mixBlendMode: style.mixBlendMode || 'normal',
      };
    },
  };

  const resizeObservers = [];
  const mutationObservers = [];
  globalThis.ResizeObserver = class {
    constructor(callback) {
      this.callback = callback;
      this.disconnected = false;
      resizeObservers.push(this);
    }
    observe() {}
    disconnect() {
      this.disconnected = true;
    }
  };
  globalThis.MutationObserver = class {
    constructor(callback) {
      this.callback = callback;
      this.observations = [];
      this.disconnected = false;
      mutationObservers.push(this);
    }

    observe(target, options) {
      this.observations.push({ target, options });
    }
    disconnect() {
      this.disconnected = true;
    }
  };
  globalThis.document = document;
  globalThis.window = window;

  const viewerContainer = new MockElement('div');
  viewerContainer.id = 'cesiumContainer';
  body.appendChild(viewerContainer);
  const root = new MockElement('div');
  root.id = 'world-overlay-root';
  body.appendChild(root);
  const canvas = new MockElement('canvas');
  canvas.id = 'world-overlay-canvas';
  root.appendChild(canvas);
  if (occluderRect) {
    const title = new MockElement('div');
    title.id = 'title-bar';
    title._rect = occluderRect;
    Object.assign(title.style, shippedStacking('#title-bar'));
    body.appendChild(title);
  }
  // Named chrome fixtures. Every fixture declares whether its selector is
  // supposed to be in the shipped inventory and that claim is verified here,
  // so a fixture can neither exclude on a selector the host does not carry nor
  // silently start excluding if someone re-adds a dropped selector.
  for (const spec of occluders) {
    const selector = spec.selector || `#${spec.id}`;
    assert.equal(
      WORLD_OVERLAY_OCCLUDER_SELECTORS.includes(selector),
      spec.inInventory !== false,
      `${selector} inventory membership does not match what this fixture assumes`,
    );
    const element = new MockElement('div');
    if (selector.startsWith('#')) element.id = selector.slice(1);
    else element._classes.add(selector.slice(1));
    element._rect = spec.rect;
    if (spec.hidden) element.hidden = true;
    // Fixtures stack exactly as the shipped stylesheet says they do.
    Object.assign(element.style, shippedStacking(selector));
    if (spec.style) Object.assign(element.style, spec.style);
    // Chrome nested inside another stacking context (HUD corners live inside
    // #intel-hud) must be parented so the classifier walks the real chain.
    let parent = body;
    if (spec.parent) {
      parent = new MockElement('div');
      parent.id = spec.parent.slice(1);
      Object.assign(parent.style, shippedStacking(spec.parent));
      body.appendChild(parent);
    }
    parent.appendChild(element);
  }

  const postRender = new MockEvent();
  const moveEnd = new MockEvent();
  let viewerCanvasWidth = width;
  let viewerCanvasHeight = height;
  const viewerCanvas = {};
  Object.defineProperties(viewerCanvas, {
    clientWidth: {
      get() {
        layoutReads.canvasWidth++;
        return viewerCanvasWidth;
      },
      set(value) {
        viewerCanvasWidth = value;
      },
    },
    clientHeight: {
      get() {
        layoutReads.canvasHeight++;
        return viewerCanvasHeight;
      },
      set(value) {
        viewerCanvasHeight = value;
      },
    },
  });
  const viewer = {
    container: viewerContainer,
    canvas: viewerCanvas,
    camera: {
      positionWC: new Cesium.Cartesian3(0, 0, 10_000_000),
      positionCartographic: { height: 1000 },
      viewMatrix: Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY),
      frustum: {
        projectionMatrix: Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY),
      },
      moveEnd,
    },
    scene: {
      postRender,
      requestRenderCount: 0,
      requestRender() {
        this.requestRenderCount++;
      },
    },
  };
  const ports = bindOverlayPorts(viewer);

  return {
    viewer,
    ports,
    ctx,
    detectionCtx,
    surfaceCtx,
    paintTrace,
    contextRequests,
    document,
    window,
    postRender,
    moveEnd,
    resizeObservers,
    mutationObservers,
    layoutReads,
    selectorQueries,
    advanceTime(ms) {
      currentTime += ms;
    },
    cleanup() {
      destroyWorldOverlay();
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

function position() {
  return new Cesium.Cartesian3(0, 0, 0);
}

function selectedEntry(id, overrides = {}) {
  return {
    id,
    position: overrides.position || position(),
    variant: overrides.variant || 'label',
    title: overrides.title || id,
    selected: overrides.selected ?? true,
    protected: overrides.protected ?? true,
    horizonCull: false,
    edgeFade: 'none',
    collisionGroup: overrides.collisionGroup || id,
    interactive: overrides.interactive === true,
    paintLane: overrides.paintLane,
    zIndex: overrides.zIndex,
    ...overrides,
  };
}

// MUST STAY FIRST in this file: it asserts the module's never-initialized
// state, which every later test destroys.
test('destroying before the first init leaves pre-init buffering intact', () => {
  const env = installMockEnvironment();
  destroyWorldOverlay();
  setOverlayEntries('pre-init', [selectedEntry('buffered')]);
  assert.equal(getWorldOverlayDiagnostics().entryCount, 1);

  initWorldOverlay(env.viewer);
  env.postRender.raise();
  assert.equal(getWorldOverlayDiagnostics().paintedCount, 1);

  // A real teardown does arm the guard, and repeating it must not disarm it.
  destroyWorldOverlay();
  destroyWorldOverlay();
  setOverlayEntries('pre-init', [selectedEntry('rejected')]);
  assert.equal(getWorldOverlayDiagnostics().entryCount, 0);
  env.cleanup();
});

test('lifecycle is idempotent and teardown removes listeners, observers, and DOM', async () => {
  const env = installMockEnvironment();
  assert.equal(
    env.document.getElementById('world-overlay-detection-surface'),
    null,
  );
  initWorldOverlay(env.viewer);
  initWorldOverlay(env.viewer);
  assert.equal(env.postRender.listeners.size, 1);
  assert.equal(env.moveEnd.listeners.size, 1);
  assert.equal(env.window.listenerCount('gev:cockpit-mode-changed'), 1);
  assert.equal(
    env.document.getElementById('world-overlay-root') !== null,
    true,
  );
  const root = env.document.getElementById('world-overlay-root');
  const surface = env.document.getElementById(
    'world-overlay-detection-surface',
  );
  const canvas = env.document.getElementById('world-overlay-canvas');
  assert.ok(surface, 'the host creates the detection blend surface');
  assert.equal(
    surface.parentElement,
    env.viewer.container,
    'the detection surface is parented into the Cesium container, not the overlay root',
  );
  assert.deepEqual(
    root.children,
    [canvas],
    'the overlay root carries only the shared card canvas',
  );
  assert.doesNotMatch(
    await renderApplicationHtml(
      readFileSync(new URL('../../index.html', import.meta.url), 'utf8'),
    ),
    /world-overlay-detection-surface/,
    'the surface is runtime host-owned, not static markup',
  );
  assert.match(
    readStylesheet(new URL('../../style.css', import.meta.url)),
    /#world-overlay-detection-surface,\n#world-overlay-canvas \{\n  position: absolute;\n  inset: 0;[\s\S]*?pointer-events: none;/,
    'both host surfaces share absolute positioning and pointer passthrough',
  );

  destroyWorldOverlay();
  assert.equal(env.postRender.listeners.size, 0);
  assert.equal(env.moveEnd.listeners.size, 0);
  assert.equal(env.window.listenerCount('gev:cockpit-mode-changed'), 0);
  assert.equal(env.document.getElementById('world-overlay-root'), null);
  assert.equal(
    env.document.getElementById('world-overlay-detection-surface'),
    null,
  );
  assert.ok(env.resizeObservers.every((observer) => observer.disconnected));
  assert.ok(env.mutationObservers.every((observer) => observer.disconnected));
  env.cleanup();
});

/** The shipped stylesheet, read once — fixtures must stack as production does. */
const SHIPPED_CSS = readStylesheet(new URL('../../style.css', import.meta.url));

/**
 * Position + z-index the SHIPPED stylesheet gives a selector. Fixtures are built
 * from this rather than from invented numbers, so a stacking change in style.css
 * moves these tests instead of silently invalidating them.
 */
function shippedStacking(selector) {
  const declarations = cssDeclarationsFor(SHIPPED_CSS, selector);
  return {
    position: declarations.position || 'static',
    zIndex: declarations['z-index'] || 'auto',
  };
}

/** Collect every declaration the shipped stylesheet applies to a selector. */
function cssDeclarationsFor(css, selector) {
  const declarations = {};
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rulePattern = /([^{}]+)\{([^{}]*)\}/g;
  let match = rulePattern.exec(withoutComments);
  while (match !== null) {
    const selectors = match[1].split(',').map((selector) => selector.trim());
    if (selectors.includes(selector)) {
      for (const declaration of match[2].split(';')) {
        const split = declaration.indexOf(':');
        if (split < 0) continue;
        declarations[declaration.slice(0, split).trim()] = declaration
          .slice(split + 1)
          .trim();
      }
    }
    match = rulePattern.exec(withoutComments);
  }
  return declarations;
}

/**
 * The exact predicate the live browser probe used: does this element form a
 * stacking context? A stacking context is an isolated blending group, so any
 * such ancestor makes the browser discard a descendant canvas's
 * `mix-blend-mode: screen` while the CSS string itself stays `'screen'` —
 * which is why every string-level pin stayed green through the regression.
 */
function formsStackingContext(declarations = {}) {
  const position = declarations.position || 'static';
  const zIndex = declarations['z-index'] || 'auto';
  const opacity =
    declarations.opacity === undefined ? 1 : Number(declarations.opacity);
  const isSet = (name) =>
    declarations[name] !== undefined && declarations[name] !== 'none';
  return (
    position === 'fixed' ||
    position === 'sticky' ||
    (position !== 'static' && zIndex !== 'auto') ||
    declarations.isolation === 'isolate' ||
    isSet('filter') ||
    isSet('backdrop-filter') ||
    isSet('transform') ||
    isSet('perspective') ||
    isSet('will-change') ||
    isSet('contain') ||
    (declarations['mix-blend-mode'] !== undefined &&
      declarations['mix-blend-mode'] !== 'normal') ||
    (Number.isFinite(opacity) && opacity < 1)
  );
}

test('no ancestor isolates the detection surface, so `screen` reaches the scene', () => {
  // MECHANISM PIN. The candidate regression was invisible to every existing
  // assertion because they check the blend *string*, which never changed; what
  // changed was containment. This walks the ancestor chain the host actually
  // builds and evaluates each node against the shipped stylesheet.
  const env = installMockEnvironment();
  initWorldOverlay(env.viewer);
  const css = readStylesheet(new URL('../../style.css', import.meta.url));
  const surface = env.document.getElementById(
    'world-overlay-detection-surface',
  );
  assert.ok(surface, 'the host owns a detection surface');

  const chain = [];
  for (
    let node = surface.parentElement;
    node && node !== env.document.body;
    node = node.parentElement
  ) {
    chain.push(node);
  }
  assert.ok(
    chain.length > 0,
    'the detection surface is attached to the document',
  );
  assert.equal(
    chain[0],
    env.viewer.container,
    'the detection surface hangs off the Cesium container that holds the WebGL canvas',
  );

  const isolating = chain
    .filter((node) =>
      formsStackingContext(cssDeclarationsFor(css, `#${node.id}`)),
    )
    .map((node) => node.id);
  assert.deepEqual(
    isolating,
    [],
    'an ancestor forming a stacking context would silently discard the screen blend',
  );

  // Negative control: the predicate has teeth. The former parent DOES isolate,
  // so this test would have failed on the regression it exists to catch.
  assert.equal(
    formsStackingContext(cssDeclarationsFor(css, '#world-overlay-root')),
    true,
    '#world-overlay-root is a stacking context and must never parent the detection surface',
  );
  // Paint order is carried by z-index alone now that the two surfaces are not
  // siblings: detection z5 under the shared card canvas root at z6.
  assert.equal(
    cssDeclarationsFor(css, '#world-overlay-detection-surface')['z-index'],
    '5',
  );
  assert.equal(cssDeclarationsFor(css, '#world-overlay-root')['z-index'], '6');
  env.cleanup();
});

test('canvas backing store tracks CSS size and live DPR', () => {
  const env = installMockEnvironment({ width: 400, height: 300, dpr: 2 });
  initWorldOverlay(env.viewer);
  let canvas = env.document.getElementById('world-overlay-canvas');
  let detectionSurface = env.document.getElementById(
    'world-overlay-detection-surface',
  );
  assert.equal(canvas.width, 0);
  assert.equal(canvas.height, 0);
  assert.equal(detectionSurface.width, 0);
  assert.equal(detectionSurface.height, 0);
  env.viewer.canvas.clientWidth = 500;
  env.viewer.canvas.clientHeight = 200;
  env.window.devicePixelRatio = 1.5;
  env.window.dispatch('resize');
  setOverlayEntries('resize-probe', [selectedEntry('probe')]);
  env.postRender.raise();
  canvas = env.document.getElementById('world-overlay-canvas');
  detectionSurface = env.document.getElementById(
    'world-overlay-detection-surface',
  );
  assert.equal(canvas.width, 750);
  assert.equal(canvas.height, 300);
  // Cards alone never paint the detection surface, so it holds no pixels.
  assert.equal(detectionSurface.width, 0);
  assert.equal(detectionSurface.height, 0);
  assert.ok(
    env.ctx.calls.some((call) => call[0] === 'setTransform' && call[1] === 1.5),
  );
  const lane = registerWorldOverlayPaintLane('detection', () => {}, {
    id: 'dpr-detection',
    active: true,
    target: 'detection',
  });
  env.postRender.raise();
  assert.equal(detectionSurface.width, 750);
  assert.equal(detectionSurface.height, 300);
  assert.ok(
    env.detectionCtx.calls.some(
      (call) => call[0] === 'setTransform' && call[1] === 1.5,
    ),
  );
  lane.unregister?.();
  env.cleanup();
});

test('a touch-only device holds the overlay canvases at CSS pixels', () => {
  const env = installMockEnvironment({ width: 390, height: 844, dpr: 3 });
  env.window.matchMedia = (query) => ({
    matches: query === '(pointer: coarse)',
  });
  initWorldOverlay(env.viewer);
  setOverlayEntries('phone', [selectedEntry('probe')]);
  env.postRender.raise();
  const canvas = env.document.getElementById('world-overlay-canvas');
  assert.equal(canvas.width, 390);
  assert.equal(canvas.height, 844);
  assert.equal(canvas.style.width, '390px');
  assert.ok(
    env.ctx.calls.some((call) => call[0] === 'setTransform' && call[1] === 1),
  );
  // The same tablet with a trackpad, mouse or pencil keeps the display's ratio:
  // its primary pointer is still coarse.
  env.window.matchMedia = (query) => ({
    matches: query === '(pointer: coarse)' || query === '(any-pointer: fine)',
  });
  env.window.dispatch('resize');
  env.postRender.raise();
  assert.equal(canvas.width, 1170);
  assert.equal(canvas.height, 2532);
  env.cleanup();
});

test('the detection surface gives its backing store back when its lanes go inactive', () => {
  const env = installMockEnvironment({ width: 400, height: 300, dpr: 2 });
  initWorldOverlay(env.viewer);
  const surface = env.document.getElementById(
    'world-overlay-detection-surface',
  );
  const lane = registerWorldOverlayPaintLane('detection', () => {}, {
    id: 'release-detection',
    active: true,
    target: 'detection',
  });
  env.postRender.raise();
  assert.equal(surface.width, 800);
  assert.equal(surface.height, 600);
  lane.setActive(false);
  env.postRender.raise();
  assert.equal(surface.width, 0);
  assert.equal(surface.height, 0);
  lane.setActive(true);
  env.postRender.raise();
  assert.equal(surface.width, 800);
  env.cleanup();
});

test('shared fade tuning reaches a host-painted card on the next rendered frame', () => {
  const env = installMockEnvironment({ width: 400, height: 300, dpr: 1 });
  const paintedAlphas = [];
  Object.defineProperty(env.ctx, 'globalAlpha', {
    configurable: true,
    get() {
      return paintedAlphas.at(-1) ?? 1;
    },
    set(value) {
      paintedAlphas.push(value);
    },
  });
  try {
    setKeyholeFadeTuning({ fadeRatio: 0.16, outsideOpacity: 0.05 });
    initWorldOverlay(env.viewer);
    setOverlayEntries('fade-host', [
      selectedEntry('CARD', {
        position: new Cesium.Cartesian3(0.85, 0, 0),
        variant: 'card',
        edgeFade: 'keyhole',
        placement: 'above',
      }),
    ]);
    env.postRender.raise();
    const firstAlpha = paintedAlphas.at(-1);

    setKeyholeFadeTuning({ fadeRatio: 0.4, outsideOpacity: 0.05 });
    env.postRender.raise();
    const nextAlpha = paintedAlphas.at(-1);

    assert.ok(
      firstAlpha > 0 && firstAlpha < 1,
      `expected feathered first alpha, got ${firstAlpha}`,
    );
    assert.ok(
      nextAlpha > firstAlpha,
      `${firstAlpha} should change on the next frame, got ${nextAlpha}`,
    );
  } finally {
    setKeyholeFadeTuning({ fadeRatio: 0.16, outsideOpacity: 0.05 });
    env.cleanup();
  }
});

test('inlined host alpha binding matches combinedOverlayAlpha across channel ranges', () => {
  const env = installMockEnvironment({ width: 400, height: 300, dpr: 1 });
  const paintedAlphas = [];
  Object.defineProperty(env.ctx, 'globalAlpha', {
    configurable: true,
    get() {
      return paintedAlphas.at(-1) ?? 1;
    },
    set(value) {
      paintedAlphas.push(value);
    },
  });
  initWorldOverlay(env.viewer);
  const cases = [
    { source: 1, entry: 0.9, temporal: 0.8, distance: 0.25, altitude: 0.25 },
    { source: 0.8, entry: 0.75, temporal: 0.7, distance: 0.5, altitude: 0.5 },
    { source: 0.5, entry: 0.5, temporal: 0.4, distance: 0.75, altitude: 0.75 },
  ];
  try {
    for (let index = 0; index < cases.length; index++) {
      const channels = cases[index];
      env.viewer.camera.positionCartographic.height =
        9500 - channels.altitude * 2000;
      setOverlayEntries(
        'alpha-binding',
        [
          {
            id: `alpha-${index}`,
            position: new Cesium.Cartesian3(
              0,
              0,
              channels.distance * 10_000_000,
            ),
            variant: 'label',
            title: 'ALPHA',
            protected: true,
            horizonCull: false,
            edgeFade: 'none',
            sourceAlpha: channels.entry,
            temporalAlpha: channels.temporal,
            maxDistance: 10_000_000,
            distanceFadeStartRatio: 0,
            altitudeFadeStart: 7500,
            altitudeFadeEnd: 9500,
          },
        ],
        { alpha: channels.source, cohortLimit: 1, collisionCapacity: 0 },
      );
      paintedAlphas.length = 0;
      env.postRender.raise();
      const expected = combinedOverlayAlpha({
        sourceAlpha: channels.source * channels.entry,
        temporalFade: channels.temporal,
        distanceFade: channels.distance,
        altitudeFade: channels.altitude,
        keyholeEdgeFade: 1,
      });
      assert.ok(
        Math.abs(paintedAlphas.at(-1) - expected) < 1e-12,
        `case ${index}: expected ${expected}, painted ${paintedAlphas.at(-1)}`,
      );
    }
  } finally {
    env.cleanup();
  }
});

test('a host dormant since init holds no canvas backing store', () => {
  const env = installMockEnvironment({ width: 1600, height: 900, dpr: 2 });
  initWorldOverlay(env.viewer);
  const canvas = env.document.getElementById('world-overlay-canvas');
  const detectionSurface = env.document.getElementById(
    'world-overlay-detection-surface',
  );
  assert.equal(canvas.width, 0);
  assert.equal(canvas.height, 0);
  assert.equal(detectionSurface.width, 0);
  assert.equal(detectionSurface.height, 0);

  env.window.dispatch('resize');
  for (let frame = 0; frame < 4; frame++) {
    env.advanceTime(120);
    env.postRender.raise();
  }
  assert.equal(canvas.width, 0);
  assert.equal(canvas.height, 0);
  assert.equal(detectionSurface.width, 0);
  assert.equal(detectionSurface.height, 0);

  setOverlayEntries('lazy-canvas', [selectedEntry('first-paint')]);
  env.advanceTime(120);
  env.postRender.raise();
  assert.equal(canvas.width, 3200);
  assert.equal(canvas.height, 1800);
  // No detection lane: the detection surface stays 0x0.
  assert.equal(detectionSurface.width, 0);
  assert.equal(detectionSurface.height, 0);
  assert.equal(getWorldOverlayDiagnostics().paintedCount, 1);

  // Emptying a source that already painted may keep the sized backing store;
  // only the dormant-since-init host is required to stay at 0x0.
  assert.equal(clearOverlaySource('lazy-canvas'), true);
  env.advanceTime(600);
  env.postRender.raise();
  assert.equal(getWorldOverlayDiagnostics().paintedCount, 0);
  env.cleanup();
});

test('a dormant host empties 300x150 surfaces without sizing them to the scene', () => {
  const env = installMockEnvironment({ width: 1600, height: 900, dpr: 2 });
  // Surfaces already in the page, as a browser makes them: 300x150.
  const canvas = env.document.getElementById('world-overlay-canvas');
  assert.equal(canvas.width, 300);
  const detectionSurface = env.document.createElement('canvas');
  detectionSurface.id = 'world-overlay-detection-surface';
  env.viewer.container.appendChild(detectionSurface);
  initWorldOverlay(env.viewer);
  for (let frame = 0; frame < 3; frame++) {
    env.advanceTime(120);
    env.postRender.raise();
  }
  assert.equal(
    env.document.getElementById('world-overlay-detection-surface'),
    detectionSurface,
  );
  assert.equal(detectionSurface.width, 0);
  assert.equal(detectionSurface.height, 0);
  // Never sized to the scene (3200x1800) while nothing paints.
  assert.equal(canvas.width, 0);
  assert.equal(canvas.height, 0);
  // A detection lane that paints and goes inactive gives back only its surface.
  const lane = registerWorldOverlayPaintLane('detection', () => {}, {
    id: 'dormant-detection',
    active: true,
    target: 'detection',
  });
  env.postRender.raise();
  assert.equal(detectionSurface.width, 3200);
  const sharedWidth = canvas.width;
  lane.setActive(false);
  env.postRender.raise();
  assert.equal(detectionSurface.width, 0);
  assert.equal(canvas.width, sharedWidth);
  env.cleanup();
});

test('a fine pointer attached or taken away resizes the overlay at the new ratio', () => {
  const env = installMockEnvironment({ width: 390, height: 844, dpr: 3 });
  let anyFine = false;
  const queries = new Map();
  env.window.matchMedia = (query) => {
    if (!queries.has(query)) {
      const listeners = new Set();
      queries.set(query, {
        get matches() {
          if (query === '(pointer: coarse)') return true;
          if (query === '(any-pointer: fine)') return anyFine;
          return false;
        },
        addEventListener: (_type, listener) => listeners.add(listener),
        removeEventListener: (_type, listener) => listeners.delete(listener),
        listeners,
      });
    }
    return queries.get(query);
  };
  initWorldOverlay(env.viewer);
  setOverlayEntries('pointer', [selectedEntry('probe')]);
  env.postRender.raise();
  const canvas = env.document.getElementById('world-overlay-canvas');
  assert.equal(canvas.width, 390);
  // A trackpad attached to the tablet: no resize event, the ratio changes.
  anyFine = true;
  for (const listener of queries.get('(any-pointer: fine)').listeners)
    listener();
  env.postRender.raise();
  assert.equal(canvas.width, 1170);
  assert.equal(canvas.height, 2532);
  env.cleanup();
  assert.equal(
    queries.get('(any-pointer: fine)').listeners.size,
    0,
    'teardown stops watching',
  );
});

test('empty postRender stays inert through production mutation, resize, and clock noise', () => {
  const env = installMockEnvironment();
  initWorldOverlay(env.viewer);
  env.postRender.raise();
  const settledCallCount = env.ctx.calls.length;
  const settledLayoutReads = { ...env.layoutReads };
  for (let frame = 0; frame < 6; frame++) {
    env.advanceTime(250);
    for (const observer of env.mutationObservers) observer.callback();
    for (const observer of env.resizeObservers) observer.callback();
    env.window.dispatch('resize');
    env.postRender.raise();
  }
  assert.equal(env.ctx.calls.length, settledCallCount);
  assert.deepEqual(env.layoutReads, settledLayoutReads);
  assert.equal(getWorldOverlayDiagnostics().entryCount, 0);
  env.cleanup();
});

test('HUD mutations defer occluder selector scans until overlay paint work exists', () => {
  const env = installMockEnvironment();
  initWorldOverlay(env.viewer);
  const settledQueries = { ...env.selectorQueries };
  const hudMutation = {
    type: 'childList',
    target: env.document.body,
    addedNodes: [env.document.createElement('div')],
    removedNodes: [],
  };
  for (const observer of env.mutationObservers)
    observer.callback([hudMutation]);
  assert.deepEqual(env.selectorQueries, settledQueries);

  env.advanceTime(101);
  setOverlayEntries('lazy-occluders', [selectedEntry('paint-work')]);
  env.postRender.raise();
  assert.ok(
    env.selectorQueries.querySelectorAll > settledQueries.querySelectorAll,
  );
  env.cleanup();
});

test('ticking chrome churn (text swaps, non-chrome nodes) never invalidates a live host', () => {
  const env = installMockEnvironment({
    occluders: [
      {
        selector: '.hud-top-left',
        rect: { left: 0, top: 0, width: 140, height: 44 },
      },
      {
        id: 'traffic-sync-chip',
        rect: { left: 200, top: 0, width: 90, height: 24 },
      },
    ],
  });
  initWorldOverlay(env.viewer);
  setOverlayEntries('ticker-noise', [selectedEntry('live-entry')]);
  env.postRender.raise();

  // A HUD clock tick: `textContent = ...` swaps TEXT nodes deep inside chrome.
  // (Built before the settled counters: the mock's querySelector delegates to
  // querySelectorAll, and this fixture lookup must not pollute the baseline.)
  const textNode = { nodeType: 3 };
  const clockTick = {
    type: 'childList',
    target: env.document.querySelector('.hud-top-left'),
    addedNodes: [textNode],
    removedNodes: [textNode],
  };
  const settledRenders = env.viewer.scene.requestRenderCount;
  const settledScans = env.selectorQueries.querySelectorAll;
  // Element churn that neither is nor contains inventory chrome (stream lines,
  // toast rows, typing spans) anywhere else under body.
  const streamLine = {
    type: 'childList',
    target: env.document.body,
    addedNodes: [env.document.createElement('div')],
    removedNodes: [],
  };
  for (let tick = 0; tick < 25; tick++) {
    for (const observer of env.mutationObservers)
      observer.callback([clockTick, streamLine]);
  }
  assert.equal(
    env.viewer.scene.requestRenderCount,
    settledRenders,
    'ticking chrome must not request renders while the camera is parked',
  );
  env.advanceTime(150);
  env.postRender.raise();
  assert.equal(
    env.selectorQueries.querySelectorAll,
    settledScans,
    'ticking chrome must not re-scan the occluder inventory',
  );
  env.cleanup();
});

test('genuine chrome changes still invalidate: add, remove, and own-attribute flips', () => {
  const env = installMockEnvironment({
    occluders: [
      {
        id: 'pp-toggles',
        rect: { left: 300, top: 40, width: 60, height: 200 },
      },
    ],
  });
  initWorldOverlay(env.viewer);
  setOverlayEntries('chrome-changes', [selectedEntry('live-entry')]);
  env.postRender.raise();
  const observer = env.mutationObservers[0];

  // A panel flipping its own class/style/hidden (collapse, drag, show/hide).
  let renders = env.viewer.scene.requestRenderCount;
  observer.callback([
    {
      type: 'attributes',
      target: env.document.getElementById('pp-toggles'),
      attributeName: 'class',
    },
  ]);
  assert.equal(
    env.viewer.scene.requestRenderCount,
    renders + 1,
    'own-attribute flip invalidates',
  );

  // Chrome appearing later, nested: an added subtree CONTAINING inventory chrome.
  const wrapper = env.document.createElement('div');
  const eventPanel = env.document.createElement('div');
  eventPanel.id = 'bhote-koshi-event-panel';
  wrapper.appendChild(eventPanel);
  renders = env.viewer.scene.requestRenderCount;
  observer.callback([
    {
      type: 'childList',
      target: env.document.body,
      addedNodes: [wrapper],
      removedNodes: [],
    },
  ]);
  assert.equal(
    env.viewer.scene.requestRenderCount,
    renders + 1,
    'added chrome invalidates',
  );

  // Chrome disappearing: a removed node that IS inventory chrome.
  renders = env.viewer.scene.requestRenderCount;
  observer.callback([
    {
      type: 'childList',
      target: env.document.body,
      addedNodes: [],
      removedNodes: [eventPanel],
    },
  ]);
  assert.equal(
    env.viewer.scene.requestRenderCount,
    renders + 1,
    'removed chrome invalidates',
  );
  env.cleanup();
});

test('chrome observers scope: body is childList discovery; occluder attributes are element-only', () => {
  const env = installMockEnvironment({
    occluders: [
      {
        selector: '.hud-top-left',
        rect: { left: 0, top: 0, width: 140, height: 44 },
      },
    ],
  });
  initWorldOverlay(env.viewer);
  setOverlayEntries('observer-scope', [selectedEntry('live-entry')]);
  env.postRender.raise();

  // Chrome discovered LATE goes through the refresh-time observe site too.
  const late = env.document.createElement('div');
  late.id = 'bhote-koshi-event-panel';
  late._rect = { left: 10, top: 10, width: 100, height: 80 };
  Object.assign(late.style, shippedStacking('#bhote-koshi-event-panel'));
  env.document.body.appendChild(late);
  env.mutationObservers[0].callback([
    {
      type: 'childList',
      target: env.document.body,
      addedNodes: [late],
      removedNodes: [],
    },
  ]);
  env.advanceTime(150);
  env.postRender.raise();

  const observations = env.mutationObservers.flatMap(
    (observer) => observer.observations,
  );
  const bodyObservations = observations.filter(
    ({ target }) => target === env.document.body,
  );
  const chromeObservations = observations.filter(
    ({ target }) => target !== env.document.body,
  );
  assert.equal(bodyObservations.length, 1, 'body is observed exactly once');
  assert.equal(bodyObservations[0].options.childList, true);
  assert.equal(bodyObservations[0].options.subtree, true);
  assert.notEqual(
    bodyObservations[0].options.attributes,
    true,
    'body carries no attribute churn',
  );
  const chromeTargets = new Set(chromeObservations.map(({ target }) => target));
  assert.ok(
    chromeTargets.has(late),
    'late chrome is attribute-observed after discovery',
  );
  assert.ok(
    chromeObservations.length >= 2,
    'both observe sites covered (init-time and refresh-time)',
  );
  for (const { options } of chromeObservations) {
    assert.equal(options.attributes, true);
    for (const name of ['class', 'style', 'hidden']) {
      assert.ok(
        options.attributeFilter.includes(name),
        `attributeFilter carries ${name}`,
      );
    }
    assert.notEqual(
      options.subtree,
      true,
      'descendant churn (REC-dot blink, chip internals) must not reach the observer',
    );
  }
  env.cleanup();
});

test('projection records never retain keys for entries that are no longer live', () => {
  const originalSet = Map.prototype.set;
  let recordMap = null;
  Map.prototype.set = function captureProjectionRecordMap(key, value) {
    if (
      typeof key === 'string' &&
      key.includes('\u0000') &&
      value?.key === key &&
      value?.candidate?._record === value
    ) {
      recordMap = this;
    }
    return originalSet.call(this, key, value);
  };

  const env = installMockEnvironment();
  try {
    initWorldOverlay(env.viewer);
    for (let batch = 0; batch < 4; batch++) {
      const entries = Array.from({ length: 320 }, (_, index) =>
        selectedEntry(`batch-${batch}-${index}`, {
          selected: false,
          protected: false,
          collisionGroup: 'churn',
        }),
      );
      const liveKeys = new Set(
        entries.map((entry) => `churn\u0000${entry.id}`),
      );
      const assertNoStaleKeys = () => {
        for (const key of recordMap.keys()) {
          assert.ok(liveKeys.has(key), `stale projection record: ${key}`);
        }
      };
      setOverlayEntries('churn', entries, {
        cohortLimit: 8,
        collisionCapacity: 4,
      });
      env.postRender.raise();
      assert.ok(recordMap);
      assert.ok(recordMap.size < getWorldOverlayDiagnostics().entryCount);
      assertNoStaleKeys();
      setOverlayEntries('churn', entries.slice(1), {
        cohortLimit: 8,
        collisionCapacity: 4,
      });
      liveKeys.delete(`churn\u0000${entries[0].id}`);
      assertNoStaleKeys();
      assert.equal(clearOverlaySource('churn'), true);
      liveKeys.clear();
      assertNoStaleKeys();
    }
  } finally {
    Map.prototype.set = originalSet;
    env.cleanup();
  }
});

test('the per-domain candidate index stays bounded while identities churn', () => {
  const env = installMockEnvironment();
  initWorldOverlay(env.viewer);
  const COHORT = 40;
  const BATCHES = 60;
  const batchEntries = (batch) =>
    Array.from({ length: COHORT }, (_, index) =>
      selectedEntry(`batch-${batch}-${index}`, {
        selected: false,
        protected: false,
        collisionGroup: 'churn',
      }),
    );

  let peakIndexSize = 0;
  for (let batch = 0; batch < BATCHES; batch++) {
    setOverlayEntries('churn', batchEntries(batch), {
      cohortLimit: COHORT,
      collisionCapacity: COHORT,
    });
    env.advanceTime(16);
    env.postRender.raise();
    peakIndexSize = Math.max(
      peakIndexSize,
      getWorldOverlayDiagnostics().candidateIndexSize,
    );
  }

  // `resetFrameDomains` prunes at `live * 4 + 64` and the frame then republishes
  // the live cohort, so the index can never exceed that plus one cohort — no
  // matter how many distinct identities passed through it.
  const publishedIdentities = COHORT * BATCHES;
  const bound = COHORT * 4 + 64 + COHORT;
  assert.ok(peakIndexSize > 0, 'the candidate index was never populated');
  assert.ok(
    peakIndexSize <= bound,
    `candidate index grew to ${peakIndexSize} after ${publishedIdentities} identities (bound ${bound})`,
  );
  assert.ok(
    publishedIdentities > bound * 4,
    'churn workload was too small to prove the bound',
  );
  env.cleanup();
});

test('entry normalization validates required fields and source lifecycle is stable', () => {
  const activate = () => true;
  const normalized = normalizeOverlayEntry('fires', {
    id: 'a',
    position: position(),
    title: 42,
    interactive: true,
    accessibilityLabel: 'Focus fire detection 42',
    activate,
  });
  assert.equal(normalized.source, 'fires');
  assert.equal(normalized.variant, 'label');
  assert.equal(normalized.title, '42');
  assert.equal(normalized.edgeFade, 'keyhole');
  assert.equal(normalized.horizonCull, true);
  assert.equal(normalized.accessibilityLabel, 'Focus fire detection 42');
  assert.equal(normalized.activate, activate);
  assert.throws(
    () => normalizeOverlayEntry('', { id: 'a', position: position() }),
    /sourceId/,
  );
  assert.throws(
    () => normalizeOverlayEntry('fires', { id: '', position: position() }),
    /entry.id/,
  );
  assert.throws(
    () => normalizeOverlayEntry('fires', { id: 'a', position: null }),
    /position/,
  );
  assert.throws(
    () =>
      normalizeOverlayEntry('fires', {
        id: 'a',
        position: position(),
        variant: 'table',
      }),
    /variant/,
  );

  const env = installMockEnvironment();
  initWorldOverlay(env.viewer);
  setOverlayEntries('fires', [
    normalized,
    { id: 'b', position: position(), variant: 'card' },
  ]);
  assert.deepEqual(getWorldOverlayDiagnostics().entriesBySource, { fires: 2 });
  setOverlayEntries('fires', [
    { id: 'b', position: position(), variant: 'card' },
  ]);
  assert.deepEqual(getWorldOverlayDiagnostics().entriesBySource, { fires: 1 });
  setOverlaySourceVisible('fires', false);
  assert.equal(clearOverlaySource('fires'), true);
  assert.deepEqual(getWorldOverlayDiagnostics().entriesBySource, { fires: 0 });
  env.cleanup();
});

test('accessible actions announce only accepted focus and expose selected state', () => {
  const env = installMockEnvironment();
  let acceptedActivations = 0;
  let staleActivations = 0;
  let actions = null;
  const unsubscribe = subscribeWorldOverlayActions((view) => {
    actions = view;
  });
  initWorldOverlay(env.viewer);
  assert.deepEqual(actions.items, []);
  assert.equal(actions.status, '');
  assert.equal(actions.announced, 0);
  setOverlayEntries('accessible-actions', [
    selectedEntry('vessel:123', {
      interactive: true,
      accessibilityLabel: 'Focus vessel TEST, MMSI 123',
      activate: () => {
        acceptedActivations++;
        return true;
      },
    }),
  ]);
  env.postRender.raise();

  assert.equal(actions.items.length, 1);
  const [item] = actions.items;
  assert.equal(item.label, 'Focus vessel TEST, MMSI 123');
  assert.equal(item.selected, true);
  const owner = actions.owner;
  activateWorldOverlayAction({}, item.key);
  assert.equal(
    acceptedActivations,
    0,
    'a list from another host cannot activate',
  );
  activateWorldOverlayAction(owner, item.key);
  assert.equal(acceptedActivations, 1);
  assert.equal(actions.status, 'Focusing Focus vessel TEST, MMSI 123');
  assert.equal(actions.announced, 1);
  activateWorldOverlayAction(owner, item.key);
  assert.equal(actions.announced, 2, 'a repeated focus is a new announcement');

  setOverlayEntries('accessible-actions', [
    selectedEntry('vessel:123', {
      selected: false,
      interactive: true,
      accessibilityLabel: 'Focus vessel TEST, MMSI 123',
      activate: () => {
        staleActivations++;
        return false;
      },
    }),
  ]);
  env.postRender.raise();
  assert.equal(actions.items.length, 1);
  assert.equal(actions.items[0].selected, false);
  assert.equal(
    actions.status,
    'Focusing Focus vessel TEST, MMSI 123',
    'the list keeps its last announcement',
  );
  activateWorldOverlayAction(owner, actions.items[0].key);
  assert.equal(staleActivations, 1);
  assert.equal(
    actions.status,
    'Focusing Focus vessel TEST, MMSI 123',
    'a refused focus announces nothing',
  );
  assert.equal(actions.announced, 2);
  // An entry with its own status announces that instead.
  setOverlayEntries('accessible-actions', [
    selectedEntry('tracked:1', {
      interactive: true,
      accessibilityLabel: 'Open card for UAL123',
      activationStatus: 'Opening card for UAL123',
      activate: () => true,
    }),
  ]);
  env.postRender.raise();
  activateWorldOverlayAction(owner, actions.items[0].key);
  assert.equal(actions.status, 'Opening card for UAL123');
  env.cleanup();
  assert.equal(actions, null, 'teardown withdraws the list');
  unsubscribe();
});

test('viewport and horizon culling obey explicit policy inputs', () => {
  const point = position();
  const hiddenOccluder = { isPointVisible: () => false };
  assert.equal(
    isOverlayPointVisible(
      { horizonCull: true, viewportPadding: 0 },
      point,
      { x: 50, y: 50 },
      { width: 100, height: 100 },
      hiddenOccluder,
    ),
    false,
  );
  assert.equal(
    isOverlayPointVisible(
      { horizonCull: false, viewportPadding: 0 },
      point,
      { x: 50, y: 50 },
      { width: 100, height: 100 },
      hiddenOccluder,
    ),
    true,
  );
  assert.equal(
    isOverlayPointVisible(
      { horizonCull: false, viewportPadding: 5 },
      point,
      { x: -6, y: 50 },
      { width: 100, height: 100 },
      hiddenOccluder,
    ),
    false,
  );
  assert.equal(
    isOverlayPointVisible(
      { horizonCull: false, viewportPadding: 5 },
      point,
      { x: -5, y: 105 },
      { width: 100, height: 100 },
      hiddenOccluder,
    ),
    true,
  );
});

test('paint lanes are deterministic across all eight binding lanes', () => {
  const env = installMockEnvironment();
  initWorldOverlay(env.viewer);
  assert.deepEqual(
    WORLD_OVERLAY_PAINT_LANES,
    [
      'surface-marker',
      'detection',
      'ambient-label',
      'ambient-track',
      'ambient-card',
      'thumbnail',
      'selected',
      'tracked',
    ],
    'the exported lane array order is the binding contract',
  );
  const laneEntries = [
    selectedEntry('SURFACE', { variant: 'label', paintLane: 'surface-marker' }),
    selectedEntry('DETECTION', { variant: 'label', paintLane: 'detection' }),
    selectedEntry('LABEL', { variant: 'label', paintLane: 'ambient-label' }),
    selectedEntry('TRACK', { variant: 'track', paintLane: 'ambient-track' }),
    selectedEntry('CARD', { variant: 'card', paintLane: 'ambient-card' }),
    selectedEntry('THUMBNAIL', {
      variant: 'thumbnail',
      paintLane: 'thumbnail',
    }),
    selectedEntry('SELECTED', { variant: 'selected', paintLane: 'selected' }),
    selectedEntry('TRACKED', { variant: 'tracked', paintLane: 'tracked' }),
  ].reverse();
  setOverlayEntries('lanes', laneEntries);
  env.postRender.raise();
  // Surface-marker entries paint on the z4 surface canvas (below z5 detection
  // brackets and z6 shared callouts); the remaining seven paint in order on z6.
  const textOrder = env.ctx.calls
    .filter(([name]) => name === 'fillText')
    .map(([, value]) => value);
  assert.deepEqual(textOrder.slice(-7), [
    'DETECTION',
    'LABEL',
    'TRACK',
    'CARD',
    'THUMBNAIL',
    'SELECTED',
    'TRACKED',
  ]);
  assert.deepEqual(
    laneEntries.map(paintLaneForOverlayEntry).sort((a, b) => a - b),
    [0, 1, 2, 3, 4, 5, 6, 7],
  );
  env.cleanup();
});

test('custom detection lane receives the shared host frame and paints below ordinary entries', () => {
  const env = installMockEnvironment({
    width: 400,
    height: 300,
    dpr: 2,
    occluderRect: { left: 10, top: 20, width: 80, height: 40 },
  });
  initWorldOverlay(env.viewer);
  let capturedFrame = null;
  let paintCount = 0;
  const lane = registerWorldOverlayPaintLane(
    'detection',
    (frame) => {
      capturedFrame = frame;
      paintCount++;
      frame.ctx.fillText('CUSTOM-DETECTION', 20, 20);
    },
    { id: 'detection', active: true, target: 'detection' },
  );
  setOverlayEntries('cards', [
    selectedEntry('HOST-CARD', {
      variant: 'label',
      paintLane: 'ambient-label',
    }),
  ]);

  env.postRender.raise();
  assert.equal(
    env.postRender.listeners.size,
    1,
    'the host remains the sole postRender owner',
  );
  assert.equal(
    capturedFrame.canvas,
    env.document.getElementById('world-overlay-canvas'),
  );
  assert.equal(
    capturedFrame.surface,
    env.document.getElementById('world-overlay-detection-surface'),
  );
  assert.equal(capturedFrame.ctx, env.detectionCtx);
  assert.equal(capturedFrame.width, 400);
  assert.equal(capturedFrame.height, 300);
  assert.equal(capturedFrame.dpr, 2);
  assert.equal(capturedFrame.viewProjectionMatrix[0], 1);
  assert.equal(capturedFrame.viewProjection.m0, 1);
  assert.deepEqual(
    { ...capturedFrame.cameraPosition },
    {
      x: env.viewer.camera.positionWC.x,
      y: env.viewer.camera.positionWC.y,
      z: env.viewer.camera.positionWC.z,
    },
  );
  assert.ok(capturedFrame.occluder);
  assert.equal(capturedFrame.uiRects.length, capturedFrame.uiRectCount);
  assert.ok(capturedFrame.uiRectCount > 0);

  const paintOrder = env.paintTrace
    .filter(
      ([, name, value]) =>
        name === 'fillText' &&
        (value === 'CUSTOM-DETECTION' || value === 'HOST-CARD'),
    )
    .map(([, , value]) => value);
  assert.deepEqual(paintOrder, ['CUSTOM-DETECTION', 'HOST-CARD']);
  assert.ok(
    env.detectionCtx.calls.some(([name]) => name === 'clearRect'),
    'the host clear routine clears the detection target before paint',
  );

  // Phase-6 keyhole parity probe: the host-supplied geometry evaluates to the
  // exact legacy helper result at the center, all four edges, and two corners.
  const legacy = getKeyholeGeometry(400, 300);
  const points = [
    [200, 150],
    [0, 150],
    [400, 150],
    [200, 0],
    [200, 300],
    [0, 0],
    [400, 300],
  ];
  assert.deepEqual(
    points.map(([x, y]) =>
      keyholeLabelAlphaFromGeometry(x, y, capturedFrame.keyhole),
    ),
    points.map(([x, y]) => keyholeLabelAlphaFromGeometry(x, y, legacy)),
  );

  lane.setActive(false);
  env.postRender.raise();
  assert.equal(paintCount, 1);
  destroyWorldOverlay();
  lane.setActive(true);
  lane.requestPaint();
  assert.equal(env.document.getElementById('world-overlay-canvas'), null);
  assert.equal(
    env.document.getElementById('world-overlay-detection-surface'),
    null,
  );
  assert.equal(env.postRender.listeners.size, 0);
  env.cleanup();
});

test('a detection lane sees which cards this frame will paint before they publish paint rects', () => {
  // The detection lane paints before the cards publish this frame's paint
  // rects, so it reads the queued alpha instead.
  const env = installMockEnvironment({ width: 400, height: 300, dpr: 1 });
  initWorldOverlay(env.viewer);
  const seen = [];
  const at = positionAtScreen(200, 150);
  registerWorldOverlayPaintLane(
    'detection',
    () => {
      seen.push({
        screen: getOverlayProjectedAnchor('cards', 'SHOWN', at),
        shown: getQueuedOverlayEntryAlpha('cards', 'SHOWN'),
        hidden: getQueuedOverlayEntryAlpha('hidden-cards', 'HIDDEN'),
        unknown: getQueuedOverlayEntryAlpha('cards', 'NOT-PUBLISHED'),
        rect: getOverlayPaintRect('cards', 'SHOWN'),
      });
    },
    { id: 'detection', active: true, target: 'detection' },
  );
  setOverlayEntries('cards', [
    selectedEntry('SHOWN', {
      position: at,
    }),
  ]);
  setOverlayEntries('hidden-cards', [
    selectedEntry('HIDDEN', {
      position: positionAtScreen(100, 100),
    }),
  ]);
  setOverlaySourceVisible('hidden-cards', false);

  env.postRender.raise();
  assert.deepEqual(
    { ...seen[0], screen: [seen[0].screen.x, seen[0].screen.y] },
    { screen: [200, 150], shown: 1, hidden: 0, unknown: 0, rect: null },
    'the card is queued while its paint rect is still unpublished',
  );
  assert.ok(
    getOverlayPaintRect('cards', 'SHOWN'),
    'the card did paint after the lane',
  );
  assert.equal(getOverlayPaintRect('hidden-cards', 'HIDDEN'), null);

  assert.equal(
    getOverlayProjectedAnchor('cards', 'SHOWN', positionAtScreen(201, 150)),
    null,
  );
  clearOverlaySource('cards');
  env.postRender.raise();
  assert.equal(seen[1].screen, null);
  assert.equal(
    seen[1].shown,
    0,
    'a card cleared since the last frame is no longer queued',
  );
  destroyWorldOverlay();
  assert.equal(getQueuedOverlayEntryAlpha('cards', 'SHOWN'), 0);
  env.cleanup();
});

test('a detection lane reads zero for a yielding entry the declutter pass hid this frame', () => {
  // Declutter runs before custom lanes, so a yielding entry it hid must not
  // report its full queued alpha to them.
  const env = installMockEnvironment({ width: 400, height: 300, dpr: 1 });
  initWorldOverlay(env.viewer);
  const seen = [];
  registerWorldOverlayPaintLane(
    'detection',
    () => {
      seen.push({
        winner: getQueuedOverlayEntryAlpha('cards', 'ABOVE'),
        yielder: getQueuedOverlayEntryAlpha('labels', 'YIELDER'),
      });
    },
    { id: 'detection', active: true, target: 'detection' },
  );
  // Two cards take both vertical slots, so a vertical-only yielder has none.
  const at = positionAtScreen(200, 150);
  const card = (id, placement) =>
    selectedEntry(id, {
      position: at,
      placement,
      verticalOnly: true,
      collisionGroup: 'shared-card',
    });
  setOverlayEntries('cards', [card('ABOVE', 'above'), card('BELOW', 'below')]);
  setOverlayEntries('labels', [
    selectedEntry('YIELDER', {
      position: at,
      verticalOnly: true,
      collisionGroup: 'yielding-label',
      yieldToCollisionGroup: 'shared-card',
    }),
  ]);

  env.postRender.raise();
  assert.ok(getOverlayPaintRect('cards', 'ABOVE'), 'the winner painted');
  assert.equal(
    getOverlayPaintRect('labels', 'YIELDER'),
    null,
    'the yielder was hidden',
  );
  assert.ok(seen[0].winner > 0, 'the winner reads its queued alpha');
  assert.equal(seen[0].yielder, 0, 'the yielder hidden this frame reads zero');
  destroyWorldOverlay();
  env.cleanup();
});

test('custom-lane painter state is bracketed by host save/restore', () => {
  // A painter that leaks a clip or alpha must not corrupt later frames: the
  // host wraps every custom-lane painter in save/try/finally-restore. Pin the
  // bracketing structurally (the mock ctx records call order, not state).
  const env = installMockEnvironment({ width: 400, height: 300, dpr: 1 });
  initWorldOverlay(env.viewer);
  const lane = registerWorldOverlayPaintLane(
    'detection',
    (frame) => {
      frame.ctx.beginPath();
      frame.ctx.rect(0, 0, 1, 1);
      frame.ctx.clip();
      frame.ctx.fillText('H5-MARKER', 1, 1);
    },
    { id: 'detection', active: true, target: 'detection' },
  );
  env.postRender.raise();
  const calls = env.detectionCtx.calls;
  const marker = calls.findIndex(
    ([name, text]) => name === 'fillText' && text === 'H5-MARKER',
  );
  assert.ok(marker >= 0, 'custom painter ran against the detection target');
  const saveBefore = calls
    .slice(0, marker)
    .map(([name]) => name)
    .lastIndexOf('save');
  assert.ok(
    saveBefore >= 0,
    'host saves ctx state before invoking the painter',
  );
  assert.ok(
    !calls.slice(saveBefore + 1, marker).some(([name]) => name === 'restore'),
    'the save bracketing the painter is still open when the painter runs',
  );
  assert.ok(
    calls.slice(marker + 1).some(([name]) => name === 'restore'),
    'host restores ctx state after the painter returns',
  );
  lane.unregister();
  env.cleanup();
});

test('custom lanes without the detection target paint on the shared canvas', () => {
  const env = installMockEnvironment();
  initWorldOverlay(env.viewer);
  let target = null;
  registerWorldOverlayPaintLane(
    'ambient-label',
    (frame) => {
      target = { surface: frame.surface, ctx: frame.ctx };
    },
    { id: 'shared-custom', active: true },
  );
  env.postRender.raise();
  assert.equal(
    target.surface,
    env.document.getElementById('world-overlay-canvas'),
  );
  assert.equal(target.ctx, env.ctx);
  env.cleanup();
});

// ── UI exclusion contract ───────────────────────────────────────────────────
// These replace a single earlier test that fed a FULL-VIEWPORT occluder and
// asserted `paintedCount === 0` plus a `clip('evenodd')` call. That contract
// pinned the defect as correct: it is exactly the cockpit failure mode (the
// coalesced chrome union reached 94-98 % of the viewport, deleting every card
// and clipping detection to nothing), and it blessed the even-odd clip that
// punched hard-edged voids through the detection field in map view. The
// exclusion inventory is now a per-rect PLACEMENT PREFERENCE over visible
// chrome only, and it clips nothing.

/** Screen-space (x, y) -> the world position that projects there in the mock. */
function positionAtScreen(x, y, width = 400, height = 300) {
  return new Cesium.Cartesian3(x / (width / 2) - 1, 1 - y / (height / 2), 0);
}

function rectsIntersect(a, b) {
  return (
    a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
  );
}

function inflatedRect({ left, top, width, height }, padding = 6) {
  return {
    x: left - padding,
    y: top - padding,
    w: width + padding * 2,
    h: height + padding * 2,
  };
}

test('UI exclusions stay per-rect: overlapping chrome never merges into a bounding union', () => {
  // Two overlapping panels. Their transitive bounding UNION would sweep almost
  // the whole viewport, including a large region neither panel occupies — that
  // union is what produced the moving oversized voids and the size jumps as
  // panels expanded. An entry anchored in that empty region must be unaffected.
  const chrome = {
    left: { left: 0, top: 0, width: 60, height: 220 },
    bottom: { left: 40, top: 200, width: 200, height: 60 },
  };
  const env = installMockEnvironment({
    width: 400,
    height: 300,
    dpr: 1,
    occluders: [
      { id: 'left-panel-stack', rect: chrome.left },
      { id: 'command-dock', rect: chrome.bottom },
    ],
  });
  initWorldOverlay(env.viewer);
  let uiRects = null;
  registerWorldOverlayPaintLane(
    'detection',
    (frame) => {
      uiRects = frame.uiRects
        .slice(0, frame.uiRectCount)
        .map(({ x, y, w, h }) => ({ x, y, w, h }));
    },
    { id: 'detection', active: true, target: 'detection' },
  );
  // Anchored just clear of the left panel, close enough that its default
  // above-the-anchor placement would collide with it.
  setOverlayEntries('ambient', [
    selectedEntry('CLEAR-OF-BOTH', {
      position: positionAtScreen(80, 100),
    }),
  ]);
  env.postRender.raise();

  // Mechanism: two elements, two rectangles, each its own inflated box.
  assert.deepEqual(
    uiRects,
    [
      { x: -6, y: -6, w: 72, h: 232 },
      { x: 34, y: 194, w: 212, h: 72 },
    ],
    'each occluder keeps its own rectangle',
  );

  assert.equal(getWorldOverlayDiagnostics().paintedCount, 1);
  const painted = getOverlayPaintRect('ambient', 'CLEAR-OF-BOTH');
  assert.ok(Number.isFinite(painted.anchorX));
  assert.ok(Number.isFinite(painted.anchorY));
  assert.ok(painted, 'the entry published a paint rectangle');
  for (const [name, rect] of Object.entries(chrome)) {
    assert.equal(
      rectsIntersect(painted, inflatedRect(rect)),
      false,
      `the chosen placement steps clear of the ${name} panel`,
    );
  }
  // The two inflated rects overlap, so the old coalescer merged them into one
  // box spanning x -6..246, y -6..266. Inside that union NO placement is clear,
  // so the card would have fallen back to its colliding default — which is why
  // asserting the card sits inside the union keeps this test honest.
  assert.equal(
    rectsIntersect(painted, { x: -6, y: -6, w: 252, h: 272 }),
    true,
    'the card sits inside the union the old coalescer would have produced',
  );
  env.cleanup();
});

test('floating Context chrome moves a card to a clear placement on either edge', () => {
  // The corner stretches to its visible dock or mini-player. When both leave
  // the corner its width remains but its height collapses to zero.
  for (const x of [100, 300]) {
    const env = installMockEnvironment({ width: 400, height: 300, dpr: 1 });
    try {
      const corner = env.document.createElement('div');
      corner._classes.add('context-corner');
      Object.assign(corner.style, shippedStacking('.context-corner'));
      corner._rect = { left: x, top: 200, width: 100, height: 0 };
      env.document.body.appendChild(corner);
      initWorldOverlay(env.viewer);
      setOverlayEntries('fixture', [
        selectedEntry('A', { position: positionAtScreen(x, 200) }),
      ]);
      env.postRender.raise();
      const rect = () => getOverlayPaintRect('fixture', 'A');
      const first = { ...rect() };
      assert.ok(first.w > 0);
      corner._rect = {
        left: first.x,
        top: first.y,
        width: first.w,
        height: first.h,
      };
      const refresh = () => {
        for (const observer of env.mutationObservers) {
          if (
            observer.observations.some(
              ({ target, options }) => target === corner && options.attributes,
            )
          )
            observer.callback([{ type: 'attributes', target: corner }]);
        }
        env.advanceTime(150);
        env.postRender.raise();
      };
      refresh();
      assert.ok(rect(), 'the card still has a placement');
      assert.equal(rectsIntersect(rect(), inflatedRect(corner._rect)), false);
      corner.hidden = true;
      refresh();
      assert.equal(rect().x, first.x);
      assert.equal(rect().y, first.y);
    } finally {
      env.cleanup();
    }
  }
});

test('UI exclusions ignore chrome the user cannot see', () => {
  const env = installMockEnvironment({
    width: 400,
    height: 300,
    dpr: 1,
    occluders: [
      {
        id: 'left-panel-stack',
        rect: { left: 0, top: 0, width: 400, height: 300 },
        hidden: true,
      },
      {
        id: 'command-dock',
        rect: { left: 0, top: 0, width: 400, height: 300 },
        style: { display: 'none' },
      },
      {
        id: 'right-context-rail',
        rect: { left: 0, top: 0, width: 400, height: 300 },
        style: { visibility: 'hidden' },
      },
      { id: 'pp-toggles', rect: { left: 0, top: 0, width: 0, height: 0 } },
    ],
  });
  initWorldOverlay(env.viewer);
  let uiRectCount = -1;
  registerWorldOverlayPaintLane(
    'detection',
    (frame) => {
      uiRectCount = frame.uiRectCount;
    },
    {
      id: 'detection',
      active: true,
      target: 'detection',
    },
  );
  setOverlayEntries('ambient', [selectedEntry('VISIBLE-WORLD')]);
  env.postRender.raise();
  assert.equal(
    uiRectCount,
    0,
    'hidden, display:none, visibility:hidden and collapsed chrome contribute nothing',
  );
  assert.equal(getWorldOverlayDiagnostics().paintedCount, 1);
  env.cleanup();
});

test('chrome that fills the viewport suppresses neither cards nor the detection lane', () => {
  // The former contract asserted the opposite (paintedCount === 0). No
  // exclusion set may ever delete the whole world: when no placement is clear,
  // the entry keeps its variants and renders beneath chrome that already
  // composites above this host.
  const env = installMockEnvironment({
    width: 400,
    height: 300,
    dpr: 1,
    occluderRect: { left: 0, top: 0, width: 400, height: 300 },
  });
  initWorldOverlay(env.viewer);
  let detectionPaints = 0;
  registerWorldOverlayPaintLane(
    'detection',
    (frame) => {
      detectionPaints++;
      frame.ctx.fillText('DETECTION-ALIVE', 10, 10);
    },
    { id: 'detection', active: true, target: 'detection' },
  );
  setOverlayEntries('blocked', [selectedEntry('behind-ui')]);
  env.postRender.raise();

  assert.equal(
    getWorldOverlayDiagnostics().paintedCount,
    1,
    'the card survives a viewport-filling exclusion instead of being deleted',
  );
  assert.equal(detectionPaints, 1);
  assert.ok(
    env.detectionCtx.calls.some(
      ([name, text]) => name === 'fillText' && text === 'DETECTION-ALIVE',
    ),
    'detection paints its full field',
  );
  for (const [surface, calls] of [
    ['shared', env.ctx.calls],
    ['detection', env.detectionCtx.calls],
  ]) {
    assert.equal(
      calls.some(([name]) => name === 'clip'),
      false,
      `the host applies no UI clip to the ${surface} surface`,
    );
  }
  env.cleanup();
});

test('a placement is only ever kept under chrome that composites ABOVE the host', () => {
  // The soft-preference fallback is justified by "the chrome paints over the
  // card anyway". That is true of map panels (z90+) and false of #intel-hud,
  // which the shipped stylesheet puts at z2 — BELOW both host surfaces (z5/z6).
  // A card kept under a HUD corner would render ON TOP of its text, breaking the
  // absolute rule that labels never cover the UI. Read from the real stylesheet,
  // so a z-index change in style.css moves this test rather than fooling it.
  const hostTopZ = Number(
    cssDeclarationsFor(SHIPPED_CSS, '#world-overlay-root')['z-index'],
  );
  const hudZ = Number(cssDeclarationsFor(SHIPPED_CSS, '#intel-hud')['z-index']);
  const panelZ = Number(
    cssDeclarationsFor(SHIPPED_CSS, '#left-panel-stack')['z-index'],
  );
  assert.ok(
    Number.isFinite(hostTopZ) &&
      Number.isFinite(hudZ) &&
      Number.isFinite(panelZ),
  );
  assert.ok(
    hudZ < hostTopZ,
    `#intel-hud (${hudZ}) must stack below the host (${hostTopZ})`,
  );
  assert.ok(
    panelZ > hostTopZ,
    `#left-panel-stack (${panelZ}) must stack above the host`,
  );

  const paintedUnder = (occluders) => {
    const env = installMockEnvironment({
      width: 400,
      height: 300,
      dpr: 1,
      occluders,
    });
    initWorldOverlay(env.viewer);
    let hardUi;
    registerWorldOverlayPaintLane(
      'ambient-label',
      (frame) => {
        hardUi = frame.overlapsHardUi({ x: 180, y: 130, w: 40, h: 40 });
      },
      { id: 'anchored-label', active: true },
    );
    setOverlayEntries('ambient', [selectedEntry('CONTACT')]);
    env.postRender.raise();
    const { paintedCount } = getWorldOverlayDiagnostics();
    assert.equal(hardUi, paintedCount === 0);
    env.cleanup();
    return paintedCount;
  };

  const viewport = { left: 0, top: 0, width: 400, height: 300 };
  // Above the host: unplaceable is still safe, so the card is kept and the panel
  // simply covers it — the behaviour that fixed the cockpit blackout.
  assert.equal(
    paintedUnder([{ id: 'left-panel-stack', rect: viewport }]),
    1,
    'chrome above the host keeps the soft preference',
  );
  // Below the host: no placement may overlap it, so the entry is vetoed instead
  // of painting over HUD text. `.hud-top-left` is nested in #intel-hud, so this
  // also proves the classifier walks the ancestor chain rather than reading the
  // element's own (auto) z-index.
  assert.equal(
    paintedUnder([
      { selector: '.hud-top-left', parent: '#intel-hud', rect: viewport },
    ]),
    0,
    'chrome below the host keeps an absolute veto',
  );
});

test('cockpit keeps its cards and its detection lane, and hides only the tracked readout', () => {
  // Cockpit-shaped fixture: the two solid cockpit windows at their shipped
  // bounded geometry (min(340px, 28vw) wide, min(42vh, 410px) tall), bottom
  // left and bottom right. Previously the twelve cockpit selectors coalesced
  // into one near-fullscreen rectangle that took every card and all of
  // Panoptic with it.
  const env = installMockEnvironment({
    width: 400,
    height: 300,
    dpr: 1,
    occluders: [
      {
        id: 'cockpit-context',
        rect: { left: 12, top: 174, width: 112, height: 114 },
      },
      {
        id: 'cockpit-signal-stream',
        rect: { left: 276, top: 174, width: 112, height: 114 },
      },
      // The dropped line art, at the geometry that used to swallow the screen:
      // a viewport-wide topline and a keyhole-tall rim on each side. Present in
      // the DOM, absent from the inventory, therefore inert. Under the old
      // 12-selector list these three coalesced with everything else into one
      // near-fullscreen rectangle.
      {
        selector: '.cockpit-topline',
        inInventory: false,
        rect: { left: 13, top: 4, width: 374, height: 26 },
      },
      {
        selector: '.cockpit-altitude-rim',
        inInventory: false,
        rect: { left: 253, top: 0, width: 57, height: 299 },
      },
      {
        selector: '.cockpit-roll-arc',
        inInventory: false,
        rect: { left: 88, top: 2, width: 224, height: 32 },
      },
    ],
  });
  initWorldOverlay(env.viewer);
  let uiRectCount = -1;
  let detectionPaints = 0;
  registerWorldOverlayPaintLane(
    'detection',
    (frame) => {
      detectionPaints++;
      uiRectCount = frame.uiRectCount;
    },
    {
      id: 'detection',
      active: true,
      target: 'detection',
    },
  );
  setOverlayEntries('vessels', [
    selectedEntry('VESSEL-A', { position: positionAtScreen(200, 90) }),
    selectedEntry('VESSEL-B', { position: positionAtScreen(120, 130) }),
  ]);
  setOverlayEntries('trackedReadout', [selectedEntry('TRACKED')], {
    hideInCockpit: true,
  });

  env.window.dispatch('gev:cockpit-mode-changed', { detail: { active: true } });
  env.postRender.raise();

  assert.equal(
    getWorldOverlayDiagnostics().paintedCount,
    2,
    'both ambient cards survive cockpit entry',
  );
  assert.ok(getOverlayPaintRect('vessels', 'VESSEL-A'));
  assert.ok(getOverlayPaintRect('vessels', 'VESSEL-B'));
  assert.equal(
    getOverlayPaintRect('trackedReadout', 'TRACKED'),
    null,
    'the source-level hideInCockpit rule still hides the tracked readout',
  );
  assert.equal(detectionPaints, 1, 'Panoptic keeps painting in cockpit');
  assert.equal(
    uiRectCount,
    2,
    'only the two solid cockpit windows exclude; the line art contributes nothing',
  );
  env.cleanup();
});

test('opt-in anchor separation thins a co-located cohort before the arbiter sees it', () => {
  // Rectangle overlap alone is not the shipped CCTV density: the leader gap does
  // not shrink with the card, so stacked thumbnails clear each other's rects at
  // anchor spacings the shipped anchor-separation pass rejected — about twice the
  // card count down a dense corridor ("card soup").
  //
  // The pass runs at candidate collection, BEFORE selection, which is where the
  // shipped code filtered too. Rejecting inside the arbiter instead leaves the
  // source's quota permanently unfillable, so it rebuilds its spatial queue every
  // solve. `projectedCount` is therefore the exact observable.
  const anchors = [500, 540, 580, 620, 660, 700];
  const project = (separation) => {
    const env = installMockEnvironment({ width: 400, height: 800, dpr: 1 });
    initWorldOverlay(env.viewer);
    setOverlayEntries(
      'cctv',
      anchors.map((y, index) =>
        selectedEntry(`cam-${index}`, {
          position: positionAtScreen(200, y, 400, 800),
          protected: false,
          selected: false,
          priority: 100 - index,
          collisionGroup: 'ambient-card',
          minAnchorSeparationPx: separation,
        }),
      ),
      { collisionCapacity: 16, cohortLimit: 16 },
    );
    env.postRender.raise();
    const { projectedCount } = getWorldOverlayDiagnostics();
    env.cleanup();
    return projectedCount;
  };

  assert.equal(
    project(0),
    anchors.length,
    'without separation every anchor is a candidate',
  );
  // 40 px apart against a 112 px requirement: the greedy accept keeps the first
  // anchor and then the next one at least 112 px away (500, then 620).
  assert.equal(
    project(112),
    2,
    'separation keeps only anchors at least 112 px apart',
  );
  assert.ok(
    project(112) > 0,
    'separation thins the cohort without emptying it',
  );
});

test('the occluder inventory carries no cockpit line-art chrome', () => {
  // Source-level disposition pin. Cockpit chrome renders ABOVE the overlay
  // (#cockpit-hud is z145 against this host's z5/z6), so under the AR-HUD model
  // world content simply passes beneath it. The rim/topline/arc/rail elements
  // are also viewport-scale, which is what made them catastrophic as
  // exclusions. Only the two solid backdrop-filled windows may remain.
  const cockpitSelectors = WORLD_OVERLAY_OCCLUDER_SELECTORS.filter((selector) =>
    selector.includes('cockpit'),
  );
  assert.deepEqual(cockpitSelectors, [
    '#cockpit-context',
    '#cockpit-signal-stream',
    '#cockpit-orbital-over',
    '#cockpit-orbital-optics',
  ]);
  for (const selector of WORLD_OVERLAY_OCCLUDER_SELECTORS) {
    assert.equal(
      selector.startsWith('.cockpit-'),
      false,
      `${selector} is cockpit line art and must not exclude anything`,
    );
  }
});

test('position getters snapshot once per frame and cockpit-gated sources disappear', () => {
  const env = installMockEnvironment();
  let getterCalls = 0;
  initWorldOverlay(env.viewer);
  setOverlayEntries(
    'tracked',
    [
      selectedEntry('flight', {
        position: () => {
          getterCalls++;
          return position();
        },
        interactive: true,
      }),
    ],
    { hideInCockpit: true },
  );
  env.postRender.raise();
  assert.equal(getterCalls, 1);
  assert.equal(getWorldOverlayDiagnostics().paintedCount, 1);
  env.postRender.raise();
  assert.equal(getterCalls, 2);
  env.window.dispatch('gev:cockpit-mode-changed', { detail: { active: true } });
  env.postRender.raise();
  assert.equal(getterCalls, 2);
  assert.equal(getWorldOverlayDiagnostics().paintedCount, 0);
  assert.equal(hitTestWorldOverlay(200, 120), null);
  env.cleanup();
});

test('bounded per-source cohorts feed the domain arbiter without universal selection', () => {
  const normalized = Array.from({ length: 10 }, (_, index) =>
    normalizeOverlayEntry('bulk', {
      id: `item-${index}`,
      position: position(),
      priority: index,
    }),
  );
  const bounded = selectBoundedOverlayCohort(normalized, 3);
  assert.equal(bounded.length, 3);
  assert.deepEqual(
    bounded.map((entry) => entry.priority).sort((a, b) => b - a),
    [9, 8, 7],
  );
  const protectedEntry = normalizeOverlayEntry('bulk', {
    id: 'selected',
    position: position(),
    selected: true,
    priority: -1,
  });
  assert.equal(
    selectBoundedOverlayCohort([...normalized, protectedEntry], 3).length,
    4,
  );

  const env = installMockEnvironment();
  initWorldOverlay(env.viewer);
  setOverlayEntries('bulk', normalized, {
    cohortLimit: 3,
    collisionCapacity: 2,
  });
  env.postRender.raise();
  const diagnostics = getWorldOverlayDiagnostics();
  assert.equal(diagnostics.entryCount, 10);
  assert.equal(diagnostics.candidateCount, 3);
  assert.ok(diagnostics.selectedCount <= 2);
  env.cleanup();
});

test('wildlife common names use the host ambient collision domain and never paint overlapping labels', (t) => {
  const env = installMockEnvironment({ width: 1000, height: 600, dpr: 1 });
  t.after(() => env.cleanup());
  initWorldOverlay(env.viewer);
  const entries = [
    ['hawk', 'Red-tailed Hawk', position()],
    ['maple', 'Red Maple', position()],
    ['butterfly', 'Monarch', new Cesium.Cartesian3(-0.6, 0.6, 0)],
    ['unknown', null, position()],
  ]
    .map(([stableId, commonName, anchor]) => {
      const entry = buildWildlifeLabelEntry({
        stableId,
        commonName,
        iconic: 'Aves',
      });
      return (
        entry && {
          ...entry,
          position: anchor,
          horizonCull: false,
          edgeFade: 'none',
        }
      );
    })
    .filter(Boolean);
  assert.equal(
    entries.length,
    3,
    'unidentified icons never enter the overlay host',
  );
  setOverlayEntries(
    WILDLIFE_LABEL_SOURCE_ID,
    entries,
    WILDLIFE_LABEL_SOURCE_OPTIONS,
  );
  env.postRender.raise();
  env.advanceTime(200);
  env.postRender.raise();
  const rects = entries
    .map((entry) => getOverlayPaintRect(WILDLIFE_LABEL_SOURCE_ID, entry.id))
    .filter(Boolean);
  assert.ok(
    rects.length >= 2 && rects.length <= 3,
    'the host places separated names and relocates or drops coincident names',
  );
  for (let i = 0; i < rects.length; i++) {
    assert.equal(rects[i].entry.collisionGroup, 'ambient-label');
    assert.equal(rects[i].entry.protected, false);
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i],
        b = rects[j];
      assert.ok(
        a.x + a.w <= b.x ||
          b.x + b.w <= a.x ||
          a.y + a.h <= b.y ||
          b.y + b.h <= a.y,
      );
    }
  }
});

const CITY_NOW = Date.parse('2026-11-04T18:00:00Z');
function citySighting(id, overrides = {}) {
  return {
    stableId: id,
    commonName: `Synthetic city species ${id}`,
    iconic: 'Aves',
    observedAt: CITY_NOW - 60_000,
    quality: 'research',
    favesCount: 1,
    photo: {
      square:
        'https://inaturalist-open-data.s3.amazonaws.com/photos/1/square.jpg',
      licence: 'cc-by',
      attribution: 'Synthetic Photographer',
    },
    ...overrides,
  };
}
function cityLabel(row, x, y, width = 1000, height = 600) {
  return {
    ...buildWildlifeLabelEntry(row, { nowMs: CITY_NOW }),
    position: positionAtScreen(x, y, width, height),
    horizonCull: false,
    edgeFade: 'none',
  };
}
function cityCard(
  row,
  x,
  y,
  width = 1000,
  height = 600,
  image = { width: 75, height: 75 },
) {
  return {
    ...buildWildlifeThumbnailEntry(row, CITY_NOW, { image }),
    position: positionAtScreen(x, y, width, height),
    horizonCull: false,
    edgeFade: 'none',
    maxDistance: Infinity,
  };
}
function assertDisjointPaint(entries) {
  const rects = entries
    .map(([source, entry]) => getOverlayPaintRect(source, entry.id))
    .filter(Boolean);
  for (let i = 0; i < rects.length; i++)
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i],
        b = rects[j];
      assert.ok(
        a.x + a.w <= b.x ||
          b.x + b.w <= a.x ||
          a.y + a.h <= b.y ||
          b.y + b.h <= a.y,
        `${a.entryId} overlaps ${b.entryId}`,
      );
    }
  return rects;
}

test('close-range dense city labels and photo cards never overlap, including frames between camera solves', (t) => {
  const env = installMockEnvironment({ width: 1000, height: 600, dpr: 1 });
  t.after(() => env.cleanup());
  env.viewer.camera.positionCartographic.height = 9000;
  initWorldOverlay(env.viewer);
  const labels = Array.from({ length: 150 }, (_, i) =>
    cityLabel(
      citySighting(`city:${i}`, { favesCount: 150 - i }),
      65 + (i % 30) * 28,
      150 + Math.floor(i / 30) * 62,
    ),
  );
  const cards = Array.from({ length: 8 }, (_, i) =>
    cityCard(
      citySighting(`photo:${i}`),
      140 + (i % 4) * 210,
      180 + Math.floor(i / 4) * 240,
    ),
  );
  const all = [
    ...labels.map((e) => [WILDLIFE_LABEL_SOURCE_ID, e]),
    ...cards.map((e) => [WILDLIFE_OVERLAY_SOURCE_ID, e]),
  ];
  setOverlayEntries(
    WILDLIFE_LABEL_SOURCE_ID,
    labels,
    WILDLIFE_LABEL_SOURCE_OPTIONS,
  );
  setOverlayEntries(
    WILDLIFE_OVERLAY_SOURCE_ID,
    cards,
    WILDLIFE_OVERLAY_SOURCE_OPTIONS,
  );
  for (const ms of [0, 75, 125]) {
    env.advanceTime(ms);
    env.postRender.raise();
    assertDisjointPaint(all);
  }
  assert.equal(
    cards.filter((e) => getOverlayPaintRect(WILDLIFE_OVERLAY_SOURCE_ID, e.id))
      .length,
    8,
  );
  const placedLabels = labels.filter((e) =>
    getOverlayPaintRect(WILDLIFE_LABEL_SOURCE_ID, e.id),
  );
  assert.ok(
    placedLabels.length > 5 && placedLabels.length < labels.length,
    'label count is capped by the remaining space',
  );
  // A pan/zoom reprojects sticky placements on every frame before moveEnd.
  env.viewer.camera.frustum.projectionMatrix[0] = 0.7;
  env.viewer.camera.frustum.projectionMatrix[5] = 0.8;
  env.advanceTime(16);
  env.postRender.raise();
  assertDisjointPaint(all);
  env.moveEnd.raise();
  env.advanceTime(75);
  env.postRender.raise();
  assertDisjointPaint(all);
});

test('labels yield immediately to photo cards, then compete by ambientScore without disturbing the card', (t) => {
  const env = installMockEnvironment({ width: 400, height: 350, dpr: 1 });
  t.after(() => env.cleanup());
  initWorldOverlay(env.viewer);
  const low = cityLabel(citySighting('low'), 200, 210, 400, 350);
  const high = cityLabel(
    citySighting('high', { favesCount: 1000 }),
    200,
    210,
    400,
    350,
  );
  const card = cityCard(
    citySighting('card', { quality: 'needs_id' }),
    200,
    210,
    400,
    350,
  );
  const all = [
    [WILDLIFE_LABEL_SOURCE_ID, low],
    [WILDLIFE_LABEL_SOURCE_ID, high],
    [WILDLIFE_OVERLAY_SOURCE_ID, card],
  ];
  setOverlayEntries(
    WILDLIFE_LABEL_SOURCE_ID,
    [low, high],
    WILDLIFE_LABEL_SOURCE_OPTIONS,
  );
  env.postRender.raise();
  env.advanceTime(200);
  env.postRender.raise();
  assert.equal(
    assertDisjointPaint(all).length,
    2,
    'both label slots are initially free',
  );
  setOverlayEntries(
    WILDLIFE_OVERLAY_SOURCE_ID,
    [card],
    WILDLIFE_OVERLAY_SOURCE_OPTIONS,
  );
  env.postRender.raise();
  for (const ms of [1, 74, 125]) {
    env.advanceTime(ms);
    env.postRender.raise();
    assertDisjointPaint(all);
    assert.ok(getOverlayPaintRect(WILDLIFE_OVERLAY_SOURCE_ID, card.id));
    assert.ok(getOverlayPaintRect(WILDLIFE_LABEL_SOURCE_ID, high.id));
    assert.equal(getOverlayPaintRect(WILDLIFE_LABEL_SOURCE_ID, low.id), null);
  }
  const before = {
    ...getOverlayPaintRect(WILDLIFE_OVERLAY_SOURCE_ID, card.id),
  };
  const promoted = cityLabel(
    citySighting('low', { favesCount: 1_000_000 }),
    200,
    210,
    400,
    350,
  );
  setOverlayEntries(
    WILDLIFE_LABEL_SOURCE_ID,
    [promoted, high],
    WILDLIFE_LABEL_SOURCE_OPTIONS,
  );
  env.postRender.raise();
  assertDisjointPaint(all);
  assert.ok(getOverlayPaintRect(WILDLIFE_LABEL_SOURCE_ID, low.id));
  assert.equal(getOverlayPaintRect(WILDLIFE_LABEL_SOURCE_ID, high.id), null);
  const after = getOverlayPaintRect(WILDLIFE_OVERLAY_SOURCE_ID, card.id);
  assert.deepEqual(
    [after.x, after.y, after.w, after.h],
    [before.x, before.y, before.w, before.h],
    'the card retains its sticky placement',
  );
  const selected = {
    ...buildWildlifeSelectedLabel(citySighting('selected')),
    position: card.position,
    horizonCull: false,
    edgeFade: 'none',
  };
  setOverlayEntries('wildlife-sightings-selected', [selected]);
  env.postRender.raise();
  assertDisjointPaint([...all, ['wildlife-sightings-selected', selected]]);
  // Exit fades still occupy space; labels must wait until the card is gone.
  setOverlayEntries(
    WILDLIFE_OVERLAY_SOURCE_ID,
    [],
    WILDLIFE_OVERLAY_SOURCE_OPTIONS,
  );
  for (const ms of [1, 149, 151]) {
    env.advanceTime(ms);
    env.postRender.raise();
    assertDisjointPaint([...all, ['wildlife-sightings-selected', selected]]);
  }
});

test('photo visibility reports only painted membership changes, ignoring loading cards and idle frames', (t) => {
  const env = installMockEnvironment({ width: 400, height: 350, dpr: 1 });
  t.after(() => env.cleanup());
  initWorldOverlay(env.viewer);
  const changes = [];
  const options = {
    ...WILDLIFE_OVERLAY_SOURCE_OPTIONS,
    onVisibilityChange: (ids) => changes.push([...ids]),
  };
  const r = citySighting('anchor');
  setOverlayEntries(
    WILDLIFE_OVERLAY_SOURCE_ID,
    [cityCard(r, 200, 210, 400, 350, null)],
    options,
  );
  env.postRender.raise();
  assert.deepEqual(changes, []);
  setOverlayEntries(
    WILDLIFE_OVERLAY_SOURCE_ID,
    [cityCard(r, 200, 210, 400, 350)],
    options,
  );
  env.postRender.raise();
  env.advanceTime(200);
  env.postRender.raise();
  assert.deepEqual(changes, [['sighting:anchor']]);
  for (let i = 0; i < 10; i++) env.postRender.raise();
  assert.equal(changes.length, 1, 'unchanged visibility emits nothing');
  setOverlaySourceVisible(WILDLIFE_OVERLAY_SOURCE_ID, false);
  env.postRender.raise();
  assert.deepEqual(changes, [['sighting:anchor'], []]);
});

test('FIRMS and vessels enlarge the ambient-card lane under an explicit aggregate budget', () => {
  const env = installMockEnvironment({ width: 1600, height: 900, dpr: 1 });
  initWorldOverlay(env.viewer);
  const makeEntries = (sourceOffset, count = 200) =>
    Array.from({ length: count }, (_, index) => {
      const slot = index % 160;
      const column = slot % 16;
      const row = Math.floor(slot / 16);
      return {
        id: `${sourceOffset}-${index}`,
        position: new Cesium.Cartesian3(
          -0.9 + column * (1.8 / 15),
          0.82 - row * (1.64 / 9),
          0,
        ),
        variant: 'card',
        title: 'X',
        selected: false,
        protected: false,
        horizonCull: false,
        edgeFade: 'none',
        collisionGroup: 'ambient-card',
      };
    });
  setOverlayEntries('local-datacenters', makeEntries('dc'), {
    cohortLimit: 160,
    collisionCapacity: 96,
  });
  setOverlayEntries('local-dams', makeEntries('dam'), {
    cohortLimit: 160,
    collisionCapacity: 96,
  });
  setOverlayEntries('firms', makeEntries('fire').slice(0, 18), {
    cohortLimit: 18,
    collisionCapacity: 18,
  });
  setOverlayEntries('ais-live-vessels', makeEntries('vessel', 900), {
    cohortLimit: 900,
    collisionCapacity: 900,
  });
  setOverlayEntries('cctv', makeEntries('cctv', 40), {
    cohortLimit: 40,
    collisionCapacity: 40,
  });
  env.postRender.raise();
  env.advanceTime(200);
  env.postRender.raise();
  const diagnostics = getWorldOverlayDiagnostics();
  assert.equal(
    diagnostics.candidateCount,
    1278,
    'the complete configured cohorts join one bounded domain',
  );
  assert.ok(
    diagnostics.selectedCount > 96,
    'the second source must enlarge the shared lane budget',
  );
  assert.ok(
    diagnostics.selectedCount <= AMBIENT_CARD_COLLISION_CAPACITY,
    'the ambient-card lane must remain globally bounded',
  );
  env.cleanup();
});

test('paint rectangles publish from a pool and topmost interactive lookup wins', () => {
  const env = installMockEnvironment();
  initWorldOverlay(env.viewer);
  setOverlayEntries('hits', [
    selectedEntry('under', {
      interactive: true,
      zIndex: 1,
      collisionGroup: 'under',
    }),
    selectedEntry('over', {
      interactive: true,
      zIndex: 2,
      collisionGroup: 'over',
    }),
  ]);
  env.postRender.raise();
  const under = getOverlayPaintRect('hits', 'under');
  const over = getOverlayPaintRect('hits', 'over');
  assert.ok(under && over);
  assert.ok(under.x < over.x + over.w && under.x + under.w > over.x);
  assert.ok(under.y < over.y + over.h && under.y + under.h > over.y);
  assert.deepEqual(
    env.ctx.calls
      .filter(([name]) => name === 'fillText')
      .map(([, title]) => title)
      .slice(-2),
    ['under', 'over'],
    'higher-z entry is the last painted card',
  );
  const hit = hitTestWorldOverlay(200, 120);
  assert.equal(
    hit.entryId,
    'over',
    'hit test walks painted entries from last to first',
  );
  assert.equal(hit.sourceId, 'hits');
  assert.equal(getWorldOverlayDiagnostics().hitRectCount, 2);
  env.cleanup();
});

test('hit rectangles stay what is painted until the next paint, through a republish in the same click', () => {
  const env = installMockEnvironment();
  initWorldOverlay(env.viewer);
  setOverlayEntries('cards', [selectedEntry('card', { interactive: true })]);
  env.postRender.raise();
  assert.equal(hitTestWorldOverlay(200, 120)?.entryId, 'card');
  // An earlier click subscriber publishes its own selection card: later
  // subscribers in the same click still see what the user clicked on.
  setOverlayEntries('other', [
    selectedEntry('elsewhere', { interactive: true }),
  ]);
  clearOverlaySource('cards');
  assert.equal(hitTestWorldOverlay(200, 120)?.entryId, 'card');
  assert.equal(
    hitTestWorldOverlay(200, 120, { sourceId: 'cards' })?.entryId,
    'card',
  );
  // The next paint shows the change, and the hit test follows it.
  env.postRender.raise();
  assert.equal(hitTestWorldOverlay(200, 120, { sourceId: 'cards' }), null);
  assert.equal(hitTestWorldOverlay(200, 120)?.entryId, 'elsewhere');
  env.cleanup();
});

test('CCTV stable frame slots gate ambient chrome and wire the exact host hit rectangle', () => {
  const env = installMockEnvironment({ width: 500, height: 400, dpr: 1 });
  initWorldOverlay(env.viewer);
  const slot = createFrameSlot();
  const entry = createCctvThumbnailOverlayEntry({
    id: 'cam-a',
    position: position(),
    title: 'Main & Fifth',
    frameSlot: slot,
  });
  entry.horizonCull = false;
  entry.maxDistance = Number.POSITIVE_INFINITY;
  setOverlayEntries('cctv', [entry], {
    cohortLimit: 40,
    collisionCapacity: 40,
    moving: true,
    solveIntervalMs: 125,
  });
  env.postRender.raise();
  assert.equal(
    getWorldOverlayDiagnostics().paintedCount,
    0,
    'no ambient placeholder before frame one',
  );
  assert.equal(hitTestWorldOverlay(250, 150, { sourceId: 'cctv' }), null);

  const firstFrame = { name: 'frame-one' };
  slot.frame = firstFrame;
  slot.stamp = 1;
  env.advanceTime(130);
  env.postRender.raise();
  env.advanceTime(16);
  env.postRender.raise();
  const rect = getOverlayPaintRect('cctv', 'cam-a');
  assert.ok(rect);
  assert.deepEqual({ w: rect.w, h: rect.h }, { w: 104, h: 77 });
  const hit = hitTestWorldOverlay(rect.x + 1, rect.y + 1, { sourceId: 'cctv' });
  assert.equal(hit?.entryId, 'cam-a');
  assert.equal(hit?.entry.interactive, true);
  assert.ok(
    env.ctx.calls.some(
      (call) => call[0] === 'drawImage' && call[1] === firstFrame,
    ),
    'ambient CCTV thumbnail paints on the z6 shared canvas above z5 traffic/detection brackets',
  );
  assert.equal(
    env.surfaceCtx.calls.some(
      (call) => call[0] === 'drawImage' && call[1] === firstFrame,
    ),
    false,
    'ambient CCTV thumbnail does not paint under z5 on the z4 surface canvas',
  );

  const secondFrame = { name: 'frame-two' };
  slot.frame = secondFrame;
  slot.stamp = 2;
  env.advanceTime(16);
  env.postRender.raise();
  assert.ok(
    env.ctx.calls.some(
      (call) => call[0] === 'drawImage' && call[1] === secondFrame,
    ),
    'slot mutation reaches paint without republishing the entry',
  );

  // When a genuine z4 surface-marker entry fades to alpha 0 while its source
  // remains active, the z4 surface canvas must still clear the prior frame's pixels.
  setOverlayEntries('surface-labels', [
    {
      id: 'dc-1',
      position: position(12, 0),
      variant: 'label',
      paintLane: 'surface-marker',
      title: 'US-EAST-1',
      priority: 10,
      horizonCull: false,
      maxDistance: Number.POSITIVE_INFINITY,
      stateless: true,
    },
  ]);
  env.advanceTime(130);
  env.postRender.raise();
  env.advanceTime(16);
  env.postRender.raise();
  env.surfaceCtx.calls.length = 0;
  setOverlaySourceAlpha('cctv', 0);
  setOverlaySourceAlpha('surface-labels', 0);
  env.advanceTime(16);
  env.postRender.raise();
  assert.equal(getWorldOverlayDiagnostics().hitRectCount, 0);
  assert.ok(
    env.surfaceCtx.calls.some((call) => call[0] === 'clearRect'),
    'z4 surface clears stale pixels when all surface entries are transparent',
  );
  env.cleanup();
});

test('ambient CCTV thumbnail paints above z5 brackets yet below z6 detection callouts with live-contact dimming and zero occupied-rect theft', () => {
  const env = installMockEnvironment({ width: 500, height: 400, dpr: 1 });
  initWorldOverlay(env.viewer);
  const frame = { name: 'cctv-live' };
  const entry = createCctvThumbnailOverlayEntry({
    id: 'cam-i80',
    position: position(),
    title: 'TV304 -- I-80',
    frameSlot: { frame, stamp: 1 },
  });
  entry.horizonCull = false;
  entry.maxDistance = Number.POSITIVE_INFINITY;
  setOverlayEntries('cctv', [entry], {
    cohortLimit: 8,
    collisionCapacity: 8,
    moving: true,
    solveIntervalMs: 125,
  });

  const paintOrder = [];
  let calloutOccupied = null;
  let lastHasSurfaceMarkers = null;
  const bracketLane = registerWorldOverlayPaintLane(
    'detection',
    (paintFrame) => {
      paintOrder.push('z5-detection-sensor');
      lastHasSurfaceMarkers = paintFrame.hasSurfaceMarkers;
    },
    { id: 'test-brackets', active: true, target: 'detection' },
  );
  const surfaceBracketLane = registerWorldOverlayPaintLane(
    'detection',
    (paintFrame) => {
      paintOrder.push('z6-surface-brackets');
      paintFrame.ctx.fillText('TRAFFIC_BRACKET', 180, 110);
    },
    { id: 'test-surface-brackets', active: true, target: 'shared' },
  );
  const calloutLane = registerWorldOverlayPaintLane(
    'ambient-label',
    (paintFrame) => {
      paintOrder.push('z6-detection-callouts');
      calloutOccupied = paintFrame.occupied;
      paintFrame.ctx.fillText('UAL123', 200, 120);
    },
    { id: 'test-callouts', active: true, target: 'shared' },
  );

  // Capture globalAlpha at the exact moment drawImage(frame) paints the thumbnail.
  let dimmedDrawAlpha = null;
  let normalDrawAlpha = null;
  const origDrawImage = env.ctx.drawImage.bind(env.ctx);
  env.ctx.drawImage = (...args) => {
    if (args[0] === frame) {
      if (dimmedDrawAlpha === null) dimmedDrawAlpha = env.ctx.globalAlpha;
      else normalDrawAlpha = env.ctx.globalAlpha;
    }
    return origDrawImage(...args);
  };

  // Overlap with a live moving aircraft contact triggers 0.35x dimming.
  setLiveContactLookup(() => true);
  env.advanceTime(130);
  env.postRender.raise();
  env.ctx.calls.length = 0;
  env.advanceTime(16);
  env.postRender.raise();

  const trafficBracketIdx = env.ctx.calls.findIndex(
    (call) => call[0] === 'fillText' && call[1] === 'TRAFFIC_BRACKET',
  );
  const thumbDrawIdx = env.ctx.calls.findIndex(
    (call) => call[0] === 'drawImage' && call[1] === frame,
  );
  const calloutDrawIdx = env.ctx.calls.findIndex(
    (call) => call[0] === 'fillText' && call[1] === 'UAL123',
  );
  assert.ok(
    trafficBracketIdx >= 0,
    'surface traffic brackets paint on z6 shared canvas',
  );
  assert.ok(
    thumbDrawIdx >= 0,
    'ambient CCTV thumbnail paints on z6 shared canvas',
  );
  assert.ok(
    calloutDrawIdx >= 0,
    'detection callout paints on z6 shared canvas',
  );
  assert.ok(
    trafficBracketIdx < thumbDrawIdx && thumbDrawIdx < calloutDrawIdx,
    `expected traffic brackets (${trafficBracketIdx}) < ambient CCTV thumbnail (${thumbDrawIdx}) < detection callouts (${calloutDrawIdx})`,
  );
  assert.equal(
    env.surfaceCtx.calls.some((call) => call[0] === 'drawImage'),
    false,
    'ambient CCTV thumbnail stays off z4 so z5 traffic brackets cannot paint over it',
  );
  assert.equal(
    lastHasSurfaceMarkers,
    true,
    'detection still receives hasSurfaceMarkers=true when only ambient CCTV thumbnails are active',
  );
  const surfaceCanvas = document.getElementById('world-overlay-surface-canvas');
  assert.equal(
    surfaceCanvas.width === 0 && surfaceCanvas.height === 0,
    true,
    'lazy z4 surface canvas stays unallocated (0x0) when only ambient CCTV thumbnails are active',
  );

  // Verify the ambient CCTV thumbnail does NOT claim an occupied rect against
  // detection callouts.
  const rect = getOverlayPaintRect('cctv', 'cam-i80');
  assert.ok(rect);
  assert.equal(
    calloutOccupied?.collidesExcludingOwner?.(rect, 'flights', 'UAL123', 4) ??
      false,
    false,
    'ambient CCTV thumbnail does not block live detection callout placement',
  );

  // Re-paint without live-contact overlap and compare exact drawImage alpha.
  setLiveContactLookup(() => false);
  env.advanceTime(16);
  env.postRender.raise();
  assert.ok(
    dimmedDrawAlpha > 0 &&
      dimmedDrawAlpha <= 0.36 &&
      normalDrawAlpha > dimmedDrawAlpha * 2,
    `ambient CCTV thumbnail preserves 0.35x live-contact dimming (dimmed=${dimmedDrawAlpha}, normal=${normalDrawAlpha})`,
  );

  clearOverlaySource('cctv');
  env.advanceTime(16);
  env.postRender.raise();
  assert.equal(
    lastHasSurfaceMarkers,
    false,
    'hasSurfaceMarkers drops back to false once ambient CCTV thumbnails are cleared',
  );

  bracketLane.unregister();
  surfaceBracketLane.unregister();
  calloutLane.unregister();
  setLiveContactLookup(null);
  env.cleanup();
});

test('pinned CCTV chrome may paint before frame one while ordinary safe-top policy still yields', () => {
  const env = installMockEnvironment({ width: 500, height: 400, dpr: 1 });
  initWorldOverlay(env.viewer);
  const ambient = createCctvThumbnailOverlayEntry({
    id: 'ambient-top',
    position: new Cesium.Cartesian3(0, 0.9, 0),
    title: 'AMBIENT',
    frameSlot: { frame: { id: 'ready' }, stamp: 1 },
  });
  ambient.horizonCull = false;
  ambient.maxDistance = Number.POSITIVE_INFINITY;
  const pinned = createCctvThumbnailOverlayEntry({
    id: 'pinned-top',
    position: new Cesium.Cartesian3(0.5, 0.9, 0),
    title: 'PINNED',
    frameSlot: createFrameSlot(),
    pinned: true,
  });
  pinned.horizonCull = false;
  pinned.maxDistance = Number.POSITIVE_INFINITY;
  setOverlayEntries('cctv', [ambient, pinned], {
    cohortLimit: 40,
    collisionCapacity: 40,
  });
  env.postRender.raise();
  assert.equal(
    getOverlayPaintRect('cctv', 'ambient-top'),
    null,
    'ambient anchor yields to top HUD band',
  );
  assert.ok(
    getOverlayPaintRect('cctv', 'pinned-top'),
    'explicit hover pin paints chrome immediately',
  );
  env.cleanup();
});

test('safe-top yield culls an uncontested ambient entry at projection, with a below-band control', () => {
  // Non-vacuous form of the yield guard: the entry above the band has no
  // pinned neighbor to arbiter-collide with, so only the projection gate can
  // null it; the below-band twin proves the paint path itself is live.
  const env = installMockEnvironment({ width: 500, height: 400, dpr: 1 });
  initWorldOverlay(env.viewer);
  const above = createCctvThumbnailOverlayEntry({
    id: 'yield-above',
    position: new Cesium.Cartesian3(-0.5, 0.9, 0),
    title: 'ABOVE',
    frameSlot: { frame: { id: 'ready' }, stamp: 1 },
  });
  above.horizonCull = false;
  above.maxDistance = Number.POSITIVE_INFINITY;
  const below = createCctvThumbnailOverlayEntry({
    id: 'yield-below',
    position: new Cesium.Cartesian3(0.5, 0, 0),
    title: 'BELOW',
    frameSlot: { frame: { id: 'ready' }, stamp: 1 },
  });
  below.horizonCull = false;
  below.maxDistance = Number.POSITIVE_INFINITY;
  setOverlayEntries('cctv', [above, below], {
    cohortLimit: 40,
    collisionCapacity: 40,
  });
  env.postRender.raise();
  env.advanceTime(130);
  env.postRender.raise();
  env.advanceTime(16);
  env.postRender.raise();
  const diagnostics = getWorldOverlayDiagnostics();
  assert.equal(
    diagnostics.projectedCount,
    1,
    'the above-band anchor is culled at projection, not by collision',
  );
  assert.equal(
    getOverlayPaintRect('cctv', 'yield-above'),
    null,
    'anchor above the HUD safe band must yield',
  );
  assert.ok(
    getOverlayPaintRect('cctv', 'yield-below'),
    'below-band control paints (guard is non-vacuous)',
  );
  env.cleanup();
});

test('CCTV host binding preserves the smoothstep scale and 0.45/0.35 fade curve', () => {
  const env = installMockEnvironment({ width: 500, height: 400, dpr: 1 });
  const paintedAlphas = [];
  Object.defineProperty(env.ctx, 'globalAlpha', {
    configurable: true,
    get() {
      return paintedAlphas.at(-1) ?? 1;
    },
    set(value) {
      paintedAlphas.push(value);
    },
  });
  initWorldOverlay(env.viewer);
  const entry = createCctvThumbnailOverlayEntry({
    id: 'altitude-curve',
    position: position(),
    title: 'ALTITUDE',
    frameSlot: { frame: { ready: true }, stamp: 1 },
    active: true,
  });
  entry.horizonCull = false;
  entry.maxDistance = Number.POSITIVE_INFINITY;
  entry.edgeFade = 'none';
  assert.deepEqual(entry.altitudeScale, {
    fullEnd: 1800,
    midEnd: 6000,
    end: 9500,
    midValue: 0.45,
    endValue: 0.35,
    smoothToMid: true,
  });
  setOverlayEntries('cctv-altitude', [entry], {
    cohortLimit: 1,
    collisionCapacity: 0,
  });

  const cases = [
    { altitude: 2850, scale: 0.9140625, alpha: 1 },
    { altitude: 6000, scale: 0.45, alpha: 1 },
    { altitude: 9490, scale: 0.35028571428571426, alpha: 0.005 },
  ];
  try {
    for (const expected of cases) {
      env.viewer.camera.positionCartographic.height = expected.altitude;
      env.ctx.calls.length = 0;
      paintedAlphas.length = 0;
      env.postRender.raise();
      const scaleCall = env.ctx.calls.find(([name]) => name === 'scale');
      assert.ok(
        scaleCall,
        `altitude ${expected.altitude} should paint in scaled space`,
      );
      assert.ok(Math.abs(scaleCall[1] - expected.scale) < 1e-12);
      assert.ok(Math.abs(scaleCall[2] - expected.scale) < 1e-12);
      assert.ok(Math.abs(paintedAlphas.at(-1) - expected.alpha) < 1e-12);
    }
  } finally {
    env.cleanup();
  }
});

test('scene presentation samples once per frame and recovers after a callback failure', () => {
  const env = installMockEnvironment({ width: 500, height: 400, dpr: 1 });
  const alphas = [];
  Object.defineProperty(env.ctx, 'globalAlpha', {
    configurable: true,
    get() {
      return alphas.at(-1) ?? 1;
    },
    set(value) {
      alphas.push(value);
    },
  });
  initWorldOverlay(env.viewer);
  const entry = createCctvThumbnailOverlayEntry({
    id: 'scene-presentation',
    position: position(),
    title: 'SCENE',
    frameSlot: { frame: { ready: true }, stamp: 1 },
    active: true,
  });
  Object.assign(entry, {
    horizonCull: false,
    maxDistance: Number.POSITIVE_INFINITY,
    edgeFade: 'none',
    altitudeScale: null,
    altitudeFadeEnd: Number.POSITIVE_INFINITY,
  });
  let scale = 0.5;
  let alpha = 0.8;
  let leader = 0.5;
  let content = 0.25;
  let fail = false;
  const sampled = { scale: 0, alpha: 0, leader: 0, content: 0 };
  entry.presentationScale = () => {
    sampled.scale++;
    return scale;
  };
  entry.sourceAlpha = () => {
    sampled.alpha++;
    if (fail) throw new Error('presentation unavailable');
    return alpha;
  };
  entry.leaderProgress = () => {
    sampled.leader++;
    return leader;
  };
  entry.contentAlpha = () => {
    sampled.content++;
    return content;
  };
  const publish = () =>
    setOverlayEntries('scene-presentation', [entry], {
      cohortLimit: 1,
      collisionCapacity: 0,
    });
  const frame = () => {
    env.ctx.calls.length = 0;
    alphas.length = 0;
    env.postRender.raise();
  };
  try {
    publish();
    frame();
    assert.deepEqual(sampled, { scale: 1, alpha: 1, leader: 1, content: 1 });
    assert.equal(env.ctx.calls.find(([name]) => name === 'scale')?.[1], 0.5);
    assert.ok(Math.abs(alphas.at(-1) - 0.2) < 1e-12);
    assert.ok(env.ctx.calls.some(([name]) => name === 'drawImage'));

    fail = true;
    assert.doesNotThrow(frame);
    assert.equal(
      env.ctx.calls.some(([name]) => name === 'drawImage'),
      false,
    );
    assert.deepEqual(sampled, { scale: 2, alpha: 2, leader: 1, content: 1 });

    fail = false;
    scale = Number.NaN;
    alpha = 2;
    leader = Number.NaN;
    content = 2;
    frame();
    assert.equal(
      env.ctx.calls.some(([name]) => name === 'scale'),
      false,
    );
    assert.equal(alphas.at(-1), 1);
    assert.ok(env.ctx.calls.some(([name]) => name === 'drawImage'));

    scale = 0;
    frame();
    assert.equal(
      env.ctx.calls.some(([name]) => name === 'drawImage'),
      false,
    );

    // Reusing the record for an ordinary card must not retain animated values.
    Object.assign(entry, {
      presentationScale: 1,
      sourceAlpha: 1,
      leaderProgress: 1,
      contentAlpha: 1,
    });
    publish();
    frame();
    assert.equal(alphas.at(-1), 1);
    assert.ok(env.ctx.calls.some(([name]) => name === 'drawImage'));
  } finally {
    env.cleanup();
  }
});

test('CCTV leader remains one CSS pixel at the 0.35 altitude scale point', () => {
  const env = installMockEnvironment({ width: 500, height: 400, dpr: 1 });
  env.viewer.camera.positionCartographic.height = 9500;
  initWorldOverlay(env.viewer);
  const entry = createCctvThumbnailOverlayEntry({
    id: 'scaled-leader',
    position: position(),
    title: 'SCALED',
    frameSlot: { frame: { ready: true }, stamp: 1 },
    active: true,
  });
  entry.horizonCull = false;
  entry.maxDistance = Number.POSITIVE_INFINITY;
  entry.edgeFade = 'none';
  entry.altitudeFadeStart = Number.POSITIVE_INFINITY;
  entry.altitudeFadeEnd = Number.POSITIVE_INFINITY;
  setOverlayEntries('cctv-scaled-leader', [entry], {
    cohortLimit: 1,
    collisionCapacity: 0,
  });
  env.postRender.raise();

  const scale = env.ctx.calls.find(([name]) => name === 'scale')?.[1];
  const canvasLineWidth = env.ctx.calls.find(
    ([name]) => name === 'lineWidth',
  )?.[1];
  assert.ok(Math.abs(scale - 0.35) < 1e-12);
  assert.ok(Math.abs(canvasLineWidth - 1 / 0.35) < 1e-12);
  assert.ok(
    Math.abs(scale * canvasLineWidth - 1) < 1e-12,
    'painted leader is one CSS pixel',
  );
  env.cleanup();
});

test('active CCTV thumbnail is protected outside the ambient quota and excludes ambient footprint', () => {
  const env = installMockEnvironment({ width: 800, height: 600, dpr: 1 });
  initWorldOverlay(env.viewer);
  const readySlot = () => ({ frame: { ready: true }, stamp: 1 });
  const active = createCctvThumbnailOverlayEntry({
    id: 'active',
    position: position(),
    title: 'ACTIVE',
    frameSlot: readySlot(),
    active: true,
  });
  active.horizonCull = false;
  active.maxDistance = Number.POSITIVE_INFINITY;
  const ambient = createCctvThumbnailOverlayEntry({
    id: 'ambient',
    position: position(),
    title: 'AMBIENT',
    frameSlot: readySlot(),
  });
  ambient.horizonCull = false;
  ambient.maxDistance = Number.POSITIVE_INFINITY;
  setOverlayEntries('cctv-active', [active], {
    cohortLimit: 1,
    collisionCapacity: 0,
  });
  setOverlayEntries('cctv-ambient', [ambient], {
    cohortLimit: 1,
    collisionCapacity: 1,
  });
  env.postRender.raise();
  const activeRect = getOverlayPaintRect('cctv-active', 'active');
  const ambientRect = getOverlayPaintRect('cctv-ambient', 'ambient');
  assert.ok(activeRect, 'active card bypasses a zero ambient quota');
  if (ambientRect) {
    const intersects =
      ambientRect.x < activeRect.x + activeRect.w &&
      ambientRect.x + ambientRect.w > activeRect.x &&
      ambientRect.y < activeRect.y + activeRect.h &&
      ambientRect.y + ambientRect.h > activeRect.y;
    assert.equal(
      intersects,
      false,
      'ambient placement yields to the active protected footprint',
    );
  }
  env.cleanup();
});

test('protected tracked entry bypasses ambient quota and excludes its paint footprint', () => {
  const env = installMockEnvironment({ width: 800, height: 600, dpr: 1 });
  initWorldOverlay(env.viewer);
  const position = new Cesium.Cartesian3(0, 0, 0);
  setOverlayEntries(
    'ambient-source',
    [
      {
        id: 'ambient',
        position,
        variant: 'card',
        title: 'AMBIENT',
        details: ['CARD'],
        collisionGroup: 'ambient-card',
        verticalOnly: true,
        horizonCull: false,
        edgeFade: 'none',
      },
    ],
    { cohortLimit: 1, collisionCapacity: 1 },
  );
  setOverlayEntries(
    'tracked',
    [
      {
        id: 'flights:test',
        position,
        variant: 'tracked',
        tracked: true,
        protected: true,
        paintLane: 'tracked',
        title: 'TRACKED',
        details: ['FL350'],
        collisionGroup: 'ambient-card',
        verticalOnly: true,
        horizonCull: false,
        edgeFade: 'none',
      },
    ],
    { cohortLimit: 1, collisionCapacity: 0 },
  );
  env.postRender.raise();
  const trackedRect = getOverlayPaintRect('tracked', 'flights:test');
  const ambientRect = getOverlayPaintRect('ambient-source', 'ambient');
  assert.ok(
    trackedRect,
    'protected tracked card paints with a zero ambient quota',
  );
  if (ambientRect) {
    const intersects =
      ambientRect.x < trackedRect.x + trackedRect.w &&
      ambientRect.x + ambientRect.w > trackedRect.x &&
      ambientRect.y < trackedRect.y + trackedRect.h &&
      ambientRect.y + ambientRect.h > trackedRect.y;
    assert.equal(
      intersects,
      false,
      'ambient placement avoids the protected tracked rectangle',
    );
  }
  env.cleanup();
});

test('three clustered protected cards fall back to the least-overlapping placement', () => {
  const env = installMockEnvironment({ width: 800, height: 600, dpr: 1 });
  initWorldOverlay(env.viewer);
  const anchor = new Cesium.Cartesian3(0, 0, 0);
  setOverlayEntries(
    'protected-cluster',
    [
      selectedEntry('wide-first', {
        position: anchor,
        title: 'WIDE FIRST PROTECTED CARD',
        priority: 3,
        collisionGroup: 'protected-cluster',
        verticalOnly: true,
      }),
      selectedEntry('short-second', {
        position: anchor,
        title: 'S',
        priority: 2,
        collisionGroup: 'protected-cluster',
        verticalOnly: true,
      }),
      selectedEntry('medium-third', {
        position: anchor,
        title: 'MEDIUM THIRD',
        priority: 1,
        collisionGroup: 'protected-cluster',
        verticalOnly: true,
      }),
    ],
    { cohortLimit: 3, collisionCapacity: 0 },
  );
  env.postRender.raise();

  const first = getOverlayPaintRect('protected-cluster', 'wide-first');
  const second = getOverlayPaintRect('protected-cluster', 'short-second');
  const third = getOverlayPaintRect('protected-cluster', 'medium-third');
  const overlapArea = (a, b) =>
    Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  assert.ok(first && second && third);
  assert.equal(
    overlapArea(first, second),
    0,
    'the two-entry separation remains intact',
  );
  assert.equal(
    overlapArea(first, third),
    0,
    'the third card no longer stacks on placements[0]',
  );
  assert.ok(
    overlapArea(second, third) < third.w * third.h,
    'fallback minimizes overlap area',
  );
  env.cleanup();
});

test('steady frames reuse paint-item and paint-rectangle pool identities', () => {
  const env = installMockEnvironment();
  initWorldOverlay(env.viewer);
  setOverlayEntries('pool-reuse', [
    selectedEntry('ambient', {
      selected: false,
      protected: false,
      collisionGroup: 'pool-reuse',
    }),
  ]);
  env.postRender.raise();
  env.advanceTime(200);
  env.postRender.raise();
  const firstRect = getOverlayPaintRect('pool-reuse', 'ambient');
  const settled = getWorldOverlayDiagnostics();
  for (let frame = 0; frame < 12; frame++) {
    env.advanceTime(16);
    env.postRender.raise();
  }
  const secondRect = getOverlayPaintRect('pool-reuse', 'ambient');
  const steady = getWorldOverlayDiagnostics();
  assert.ok(firstRect && secondRect);
  assert.equal(secondRect, firstRect);
  assert.equal(steady.paintedCount, settled.paintedCount);
  assert.equal(steady.paintItemPoolSize, settled.paintItemPoolSize);
  assert.equal(steady.paintRectPoolSize, settled.paintRectPoolSize);
  env.cleanup();
});

test('destroy empties paint pools and releases pooled record and entry payloads', () => {
  const env = installMockEnvironment();
  initWorldOverlay(env.viewer);
  setOverlayEntries('pool-release', [
    selectedEntry('payload', {
      metadata: { retainedProbe: new Uint8Array(1024) },
    }),
  ]);
  env.postRender.raise();
  const firstRect = getOverlayPaintRect('pool-release', 'payload');
  const painting = getWorldOverlayDiagnostics();
  assert.ok(firstRect?.entry);
  assert.ok(painting.paintItemPoolSize >= 1);
  assert.ok(painting.paintRectPoolSize >= 1);

  destroyWorldOverlay();
  const released = getWorldOverlayDiagnostics();
  assert.equal(firstRect.entry, null);
  assert.equal(released.paintItemPoolSize, 0);
  assert.equal(released.paintRectPoolSize, 0);

  initWorldOverlay(env.viewer);
  setOverlayEntries('pool-release', [selectedEntry('next-payload')]);
  env.postRender.raise();
  assert.notEqual(
    getOverlayPaintRect('pool-release', 'next-payload'),
    firstRect,
  );
  env.cleanup();
});

/** A position getter whose visibility can be toggled without touching the host. */
function togglablePosition(box) {
  return () =>
    box.hidden ? new Cesium.Cartesian3(0, 0, Number.NaN) : position();
}

test('a candidate that is not projected this frame stops painting immediately', () => {
  const env = installMockEnvironment();
  initWorldOverlay(env.viewer);
  const box = { hidden: false };
  setOverlayEntries('stamp', [
    selectedEntry('ambient', {
      selected: false,
      protected: false,
      collisionGroup: 'stamp',
      position: togglablePosition(box),
    }),
  ]);
  env.postRender.raise();
  env.advanceTime(200);
  env.postRender.raise();
  assert.equal(getWorldOverlayDiagnostics().paintedCount, 1);
  const solveRevision = getWorldOverlayDiagnostics().solveRevision;

  box.hidden = true;
  env.advanceTime(16);
  env.postRender.raise();
  const after = getWorldOverlayDiagnostics();
  // The arbiter has NOT re-solved, so its state still reports this identity as
  // selected. Only the per-frame stamp can suppress the stale placement.
  assert.equal(after.solveRevision, solveRevision);
  assert.equal(after.paintedCount, 0);
  env.cleanup();
});

test('published paint rectangles are scoped to the publishing key and frame', () => {
  const env = installMockEnvironment();
  initWorldOverlay(env.viewer);
  const first = { hidden: false };
  const second = { hidden: false };
  setOverlayEntries('rects', [
    selectedEntry('aaa', {
      interactive: true,
      position: togglablePosition(first),
    }),
    selectedEntry('bbb', {
      interactive: true,
      position: togglablePosition(second),
    }),
  ]);
  env.postRender.raise();
  const rectA = getOverlayPaintRect('rects', 'aaa');
  const rectB = getOverlayPaintRect('rects', 'bbb');
  assert.ok(rectA && rectB);
  assert.notEqual(rectA, rectB);

  // 'aaa' drops out, so 'bbb' inherits the pooled slot 'aaa' used to own. The
  // index still maps 'aaa' to that slot, so identity must be re-checked.
  first.hidden = true;
  env.advanceTime(16);
  env.postRender.raise();
  assert.equal(getWorldOverlayDiagnostics().paintedCount, 1);
  assert.equal(getOverlayPaintRect('rects', 'bbb'), rectA);
  assert.equal(getOverlayPaintRect('rects', 'aaa'), null);

  // Nothing paints: the slot still carries 'bbb' as its key, so only the frame
  // stamp keeps last frame's box from being handed back.
  second.hidden = true;
  env.advanceTime(16);
  env.postRender.raise();
  assert.equal(getWorldOverlayDiagnostics().paintedCount, 0);
  assert.equal(getOverlayPaintRect('rects', 'bbb'), null);
  assert.equal(getOverlayPaintRect('rects', 'aaa'), null);
  env.cleanup();
});

test('every exported entry point is inert after destroy', () => {
  const env = installMockEnvironment();
  initWorldOverlay(env.viewer);
  setOverlayEntries('post-destroy', [
    selectedEntry('live', { interactive: true }),
  ]);
  env.postRender.raise();
  assert.equal(getWorldOverlayDiagnostics().paintedCount, 1);

  destroyWorldOverlay();
  assert.equal(env.document.getElementById('world-overlay-root'), null);

  assert.doesNotThrow(() =>
    setOverlayEntries('post-destroy', [selectedEntry('zombie')]),
  );
  assert.doesNotThrow(() => setOverlayEntries('post-destroy', 'not-an-array'));
  assert.equal(clearOverlaySource('post-destroy'), false);
  assert.doesNotThrow(() => setOverlaySourceVisible('post-destroy', false));
  assert.equal(hitTestWorldOverlay(200, 120), null);
  assert.equal(getOverlayPaintRect('post-destroy', 'live'), null);
  assert.doesNotThrow(() => env.postRender.raise());

  const diagnostics = getWorldOverlayDiagnostics();
  assert.equal(diagnostics.sourceCount, 0);
  assert.equal(diagnostics.entryCount, 0);
  assert.equal(diagnostics.paintedCount, 0);
  assert.deepEqual(diagnostics.entriesBySource, {});
  assert.deepEqual(diagnostics.paintedBySource, {});

  // No DOM resurrection and no listener or observer re-registration.
  assert.equal(env.document.getElementById('world-overlay-root'), null);
  assert.equal(env.document.getElementById('world-overlay-canvas'), null);
  assert.equal(
    env.document.getElementById('world-overlay-detection-surface'),
    null,
  );
  assert.equal(env.postRender.listeners.size, 0);
  assert.equal(env.moveEnd.listeners.size, 0);
  assert.equal(env.window.listenerCount('gev:cockpit-mode-changed'), 0);
  assert.equal(env.window.listenerCount('resize'), 0);

  // A later init still produces a fully working host.
  initWorldOverlay(env.viewer);
  setOverlayEntries('post-destroy', [
    selectedEntry('revived', { interactive: true }),
  ]);
  env.postRender.raise();
  assert.equal(getWorldOverlayDiagnostics().paintedCount, 1);
  assert.equal(hitTestWorldOverlay(200, 120).entryId, 'revived');
  env.cleanup();
});

test('diagnostics facade preserves the complete binding shape', () => {
  const diagnostics = getWorldOverlayDiagnostics();
  const fields = [
    'sourceCount',
    'entryCount',
    'candidateCount',
    'projectedCount',
    'selectedCount',
    'fadingCount',
    'paintedCount',
    'hitRectCount',
    'projectionMs',
    'solveMs',
    'paintMs',
    'solveRevision',
    'paintItemPoolSize',
    'paintRectPoolSize',
    'candidateIndexSize',
    'entriesBySource',
    'paintedBySource',
  ];
  assert.deepEqual(Object.keys(diagnostics).sort(), fields.sort());
});

test('installation titles share persistent card arbitration and retain a bounded Contacts cohort', (t) => {
  const env = installMockEnvironment({ width: 1600, height: 1000 });
  t.after(() => env.cleanup());
  const scene = env.viewer.scene;
  scene.canvas = env.viewer.canvas;
  scene.preRender = new Cesium.Event();
  scene.primitives = { add: (value) => value, remove() {} };
  env.viewer.camera.changed = new Cesium.Event();
  t.mock.method(
    Cesium.Cartesian3,
    'fromDegrees',
    (lon, lat) => new Cesium.Cartesian3(lon, lat, 0),
  );
  t.mock.method(
    Cesium.EllipsoidalOccluder.prototype,
    'isPointVisible',
    () => true,
  );
  t.mock.method(
    Cesium.SceneTransforms,
    'worldToWindowCoordinates',
    (_scene, _point, scratch = new Cesium.Cartesian2()) => {
      scratch.x = scratch.y = 100;
      return scratch;
    },
  );
  const state = { enabled: true, viewer: env.viewer, contextAnchor: {} };
  env.ports.unbind();
  bindFakeCesiumScene(env.viewer);
  const markers = createNamedMarkers({
    state,
    services: { render: { governorRequestRender() {} } },
    parts: { rendering: { installationSurfaceHeightM: () => 0 } },
    // The markers place titles in ECEF; this camera looks at degrees, as the
    // mocked fromDegrees above makes them.
    overlayHost: {
      setEntries: (id, entries, policy) =>
        setOverlayEntries(
          id,
          entries.map((entry) => {
            const { longitude, latitude } = Cesium.Cartographic.fromCartesian(
              entry.position,
            );
            return {
              ...entry,
              position: new Cesium.Cartesian3(
                Cesium.Math.toDegrees(longitude),
                Cesium.Math.toDegrees(latitude),
                0,
              ),
            };
          }),
          policy,
        ),
      clearSource: clearOverlaySource,
      setVisible: setOverlaySourceVisible,
      getDiagnostics: getWorldOverlayDiagnostics,
    },
  });
  initWorldOverlay(env.viewer);
  markers.enable();
  const records = Array.from({ length: 40 }, (_, i) => ({
    id: `site:${i}`,
    name: `Base ${i}`,
    namedArea: true,
    pointOnly: i % 2 === 0,
    areaM2: 1000 - i,
    longitude: -0.8 + (i % 8) * 0.22,
    latitude: -0.7 + Math.floor(i / 8) * 0.32,
  }));
  // The smaller coincident title must lose to the larger installation.
  records.push({ ...records[0], id: 'small', areaM2: 1 });
  records[1].longitude = records[0].longitude + 0.03;
  records[1].latitude = records[0].latitude;
  markers.sync(records);
  env.postRender.raise();
  const source = 'military-installations';
  env.advanceTime(250);
  env.postRender.raise();
  assert.equal(markers.stats().labelsOnScreen, 24);
  assert.ok(getOverlayPaintRect(source, 'site:0'));
  assert.equal(getOverlayPaintRect(source, 'small'), null);
  for (let i = 0; i < 30; i++) {
    env.viewer.camera.viewMatrix[12] -= 0.003;
    if (i > 15)
      env.viewer.camera.viewMatrix[0] = env.viewer.camera.viewMatrix[5] = 0.03;
    scene.preRender.raiseEvent();
    env.advanceTime(16);
    env.postRender.raise();
    assert.ok(
      markers.stats().labelsOnScreen > 0 &&
        markers.stats().labelsOnScreen <= 24,
    );
    // Incumbents persist through collisions during a pan, as for Data Centers.
    if (i < 10) assert.ok(getOverlayPaintRect(source, 'site:0'));
  }
  state.enabled = false;
  markers.hide();
  env.postRender.raise();
  assert.equal(getWorldOverlayDiagnostics().entriesBySource[source], 0);
  assert.equal(markers.stats().labelsOnScreen, 0);
  state.enabled = true;
  markers.enable();
  env.postRender.raise();
  env.advanceTime(250);
  env.postRender.raise();
  assert.ok(markers.stats().labelsOnScreen > 0);
  markers.destroy();
  env.postRender.raise();
  assert.equal(getWorldOverlayDiagnostics().entriesBySource[source], 0);
});

test('promoting an ambient entry to selected paints it once with no fading duplicate', () => {
  const env = installMockEnvironment();
  try {
    initWorldOverlay(env.viewer);
    const entry = {
      id: 'site',
      position: position(),
      title: 'One site',
      variant: 'card',
      collisionGroup: 'ambient-card',
      horizonCull: false,
      edgeFade: false,
    };
    const paint = () => {
      env.ctx.calls.length = 0;
      env.postRender.raise();
      return env.ctx.calls.filter(
        ([op, text]) => op === 'fillText' && text === 'One site',
      ).length;
    };
    setOverlayEntries('military-installations', [entry]);
    paint();
    env.advanceTime(200);
    assert.equal(paint(), 1);
    setOverlayEntries('military-installations', [
      { ...entry, variant: 'selected', selected: true },
    ]);
    assert.equal(paint(), 1, 'no ambient exit tail in the selected paint lane');
    env.advanceTime(100);
    assert.equal(paint(), 1);
    setOverlayEntries('military-installations', [entry]);
    paint();
    env.advanceTime(200);
    assert.equal(
      paint(),
      1,
      'deselect restores the ambient card without re-entry cooldown',
    );
  } finally {
    env.cleanup();
  }
});

test('the queued-card index stays bounded while card identities churn', () => {
  // The index is internal: capture it through Map.prototype.set, like the
  // projection-record test.
  const originalSet = Map.prototype.set;
  let queuedIndex = null;
  Map.prototype.set = function captureQueuedIndex(key, value) {
    if (
      typeof key === 'string' &&
      key.startsWith('churn-card-') &&
      value &&
      typeof value === 'object' &&
      'temporalAlpha' in value &&
      'placement' in value &&
      'stamp' in value
    ) {
      queuedIndex = this;
    }
    return originalSet.call(this, key, value);
  };
  const env = installMockEnvironment({ width: 400, height: 300, dpr: 1 });
  try {
    initWorldOverlay(env.viewer);
    const FRAMES = 1300;
    for (let frame = 0; frame < FRAMES; frame++) {
      // One card whose id changes every frame reuses one pooled paint item,
      // like a vessel cohort republished as the camera moves.
      setOverlayEntries('cards', [
        selectedEntry(`churn-card-${frame}`, {
          position: positionAtScreen(200, 150),
        }),
      ]);
      env.advanceTime(16);
      env.postRender.raise();
      assert.equal(
        getQueuedOverlayEntryAlpha('cards', `churn-card-${frame}`),
        1,
        'the live card is queued in the frame just painted',
      );
      if (frame > 0) {
        assert.equal(
          getQueuedOverlayEntryAlpha('cards', `churn-card-${frame - 1}`),
          0,
          'a stale row never reports the previous card as queued',
        );
      }
    }
    assert.ok(queuedIndex, 'the queued-card index was never populated');
    // Rows are pruned every 600 painted frames, so with one new id per frame
    // the index holds at most one prune window of ids plus the live card.
    const bound = 600 + 1;
    assert.ok(
      queuedIndex.size <= bound,
      `queued-card index holds ${queuedIndex.size} rows after ${FRAMES} identities (bound ${bound})`,
    );
  } finally {
    Map.prototype.set = originalSet;
    env.cleanup();
  }
});

test('all overlay surfaces draw on synchronized 2D contexts', () => {
  // A desynchronized context can show an earlier buffer after a frame that
  // only clears: a card removed from its source stayed on screen until
  // something painted over it.
  const env = installMockEnvironment();
  try {
    initWorldOverlay(env.viewer);
    const ids = env.contextRequests.map((request) => request.id).sort();
    assert.deepEqual(ids, [
      'world-overlay-canvas',
      'world-overlay-detection-surface',
      'world-overlay-surface-canvas',
    ]);
    for (const request of env.contextRequests) {
      assert.equal(request.type, '2d');
      assert.notEqual(request.options?.desynchronized, true, request.id);
    }
  } finally {
    env.cleanup();
  }
});

test('surface-marker lane paints on the lazy z4 surface canvas and releases its backing store when inactive', () => {
  const env = installMockEnvironment({ width: 400, height: 300, dpr: 2 });
  try {
    initWorldOverlay(env.viewer);
    const calls = [];
    const lane = registerWorldOverlayPaintLane(
      'surface-marker',
      (frame) => {
        calls.push(frame.surface.id);
      },
      { id: 'cctv:counts', active: false, target: 'surface' },
    );
    assert.equal(lane.surface.id, 'world-overlay-surface-canvas');
    assert.equal(lane.surface.width, 0);
    assert.equal(lane.surface.height, 0);

    lane.setActive(true);
    env.postRender.raise();
    assert.deepEqual(calls, ['world-overlay-surface-canvas']);
    assert.equal(lane.surface.width, 800);
    assert.equal(lane.surface.height, 600);

    lane.setActive(false);
    env.postRender.raise();
    assert.equal(lane.surface.width, 0);
    assert.equal(lane.surface.height, 0);
    lane.unregister();
  } finally {
    env.cleanup();
  }
});

test('[Visual-1] cross-continent 6,000 km camera teleport immediately flushes fading ambient cards on frame 0', () => {
  const env = installMockEnvironment({ width: 800, height: 600, dpr: 1 });
  try {
    initWorldOverlay(env.viewer);
    // Mid-Atlantic camera with an ambient military-installations card (moving: false)
    const azoresPos = positionAtScreen(400, 300, 800, 600);
    setOverlayEntries(
      'military-installations',
      [
        {
          id: 'azores-1',
          position: azoresPos,
          title: 'Bateria Antiaérea do Monte Carneiro',
          variant: 'card',
          selected: false,
          protected: false,
          priority: 50,
          collisionGroup: 'ambient-card',
          horizonCull: false,
          edgeFade: 'none',
        },
      ],
      { moving: false, collisionCapacity: 16, cohortLimit: 16 },
    );
    env.advanceTime(250);
    env.postRender.raise();
    env.advanceTime(250);
    env.postRender.raise();
    assert.ok(
      getOverlayPaintRect('military-installations', 'azores-1'),
      'Azores card paints cleanly before teleport',
    );

    // Teleport camera 6,000 km instantaneously (Mid-Atlantic -> Western North America)
    // and move the Azores world position far off-screen.
    env.viewer.camera.positionWC = new Cesium.Cartesian3(
      env.viewer.camera.positionWC.x + 6_000_000,
      env.viewer.camera.positionWC.y,
      env.viewer.camera.positionWC.z,
    );
    setOverlayEntries(
      'military-installations',
      [
        {
          id: 'azores-1',
          position: positionAtScreen(-2000, -2000, 800, 600),
          title: 'Bateria Antiaérea do Monte Carneiro',
          variant: 'card',
          selected: false,
          protected: false,
          priority: 50,
          collisionGroup: 'ambient-card',
          horizonCull: false,
          edgeFade: 'none',
        },
      ],
      { moving: false, collisionCapacity: 16, cohortLimit: 16 },
    );
    // Frame 0 after teleport cut: MUST vanish immediately with zero fading ghost frames!
    env.advanceTime(16);
    env.postRender.raise();
    assert.equal(
      getOverlayPaintRect('military-installations', 'azores-1'),
      null,
      'off-continent ambient card must vanish on frame 0 after a 6,000 km teleport',
    );
    assert.equal(
      getWorldOverlayDiagnostics().fadingCount,
      0,
      'teleport cut must flush fading ambient states immediately',
    );
  } finally {
    env.cleanup();
  }
});

test('the timeline occluder is the element the World Timeline renders', () => {
  const view = readFileSync(
    new URL('../ui/views/panels/WorldTimeline.vue', import.meta.url),
    'utf8',
  );
  assert.ok(view.includes('id="world-timeline"'));
  assert.ok(WORLD_OVERLAY_OCCLUDER_SELECTORS.includes('#world-timeline'));
});

test('[Visual-2] ambient cards treat timeline bar, corner actions, command dock, and open drawers as hard exclusions', () => {
  for (const selector of [
    '#world-timeline',
    '#corner-actions',
    '#key-setup-chip',
    '.panel-collapsible:not(.collapsed)',
  ]) {
    assert.ok(
      WORLD_OVERLAY_OCCLUDER_SELECTORS.includes(selector),
      `WORLD_OVERLAY_OCCLUDER_SELECTORS must include ${selector}`,
    );
  }

  const env = installMockEnvironment({
    width: 800,
    height: 600,
    dpr: 1,
    occluders: [
      {
        id: 'world-timeline',
        rect: { left: 100, top: 520, width: 600, height: 56 },
      },
      {
        id: 'corner-actions',
        rect: { left: 680, top: 500, width: 110, height: 80 },
      },
      {
        id: 'command-dock',
        rect: { left: 220, top: 12, width: 360, height: 52 },
      },
      {
        selector: '.panel-collapsible:not(.collapsed)',
        rect: { left: 0, top: 0, width: 280, height: 600 },
      },
    ],
  });
  try {
    initWorldOverlay(env.viewer);
    // Place ambient cards directly behind the open left drawer and timeline bar
    setOverlayEntries(
      'military-installations',
      [
        {
          id: 'behind-drawer',
          position: positionAtScreen(120, 300, 800, 600),
          title: 'Fort Hunter Liggett',
          variant: 'card',
          selected: false,
          protected: false,
          priority: 50,
          collisionGroup: 'ambient-card',
          horizonCull: false,
          edgeFade: 'none',
        },
        {
          id: 'behind-timeline',
          position: positionAtScreen(400, 548, 800, 600),
          title: 'Fort Macarthur',
          variant: 'card',
          selected: false,
          protected: false,
          priority: 50,
          collisionGroup: 'ambient-card',
          horizonCull: false,
          edgeFade: 'none',
        },
        {
          id: 'clear-center',
          position: positionAtScreen(500, 300, 800, 600),
          title: 'Clear Base',
          variant: 'card',
          selected: false,
          protected: false,
          priority: 50,
          collisionGroup: 'ambient-card',
          horizonCull: false,
          edgeFade: 'none',
        },
      ],
      { moving: false, collisionCapacity: 16, cohortLimit: 16 },
    );
    env.advanceTime(250);
    env.postRender.raise();
    env.advanceTime(250);
    env.postRender.raise();

    assert.equal(
      getOverlayPaintRect('military-installations', 'behind-drawer'),
      null,
      'ambient card must never slice behind an open left drawer',
    );
    const timelineRect = getOverlayPaintRect(
      'military-installations',
      'behind-timeline',
    );
    if (timelineRect) {
      assert.ok(
        timelineRect.y + timelineRect.h <= 520,
        `ambient card near timeline must either stay above y=520 or suppress (got y=${timelineRect.y}, h=${timelineRect.h})`,
      );
    }
    assert.ok(
      getOverlayPaintRect('military-installations', 'clear-center'),
      'unobstructed ambient card still paints cleanly',
    );
  } finally {
    env.cleanup();
  }
});

test('setOverlaySourceAlpha clamps alpha, repaints in O(1) without re-solving mid-fade, and solves across zero', () => {
  const env = installMockEnvironment({ width: 640, height: 480, dpr: 1 });
  try {
    initWorldOverlay(env.viewer);
    setOverlayEntries(
      'fade-source',
      [
        {
          id: 'item-1',
          position: new Cesium.Cartesian3(0, 0, 0),
          variant: 'card',
          title: 'FADE CARD',
          collisionGroup: 'ambient-card',
          horizonCull: false,
          edgeFade: 'none',
        },
      ],
      { moving: false, collisionCapacity: 8 },
    );
    env.advanceTime(250);
    env.postRender.raise();
    env.advanceTime(250);
    env.postRender.raise();
    assert.ok(getOverlayPaintRect('fade-source', 'item-1'));
    const revisionBefore = getWorldOverlayDiagnostics().solveRevision;
    const rendersBefore = env.viewer.scene.requestRenderCount;

    // Clamping > 1 is a no-op when already 1.
    setOverlaySourceAlpha('fade-source', 2.5);
    assert.equal(env.viewer.scene.requestRenderCount, rendersBefore);

    // Mid-fade update repaints without re-solving the domain arbiter.
    setOverlaySourceAlpha('fade-source', 0.45);
    assert.equal(env.viewer.scene.requestRenderCount, rendersBefore + 1);
    env.postRender.raise();
    assert.equal(getWorldOverlayDiagnostics().solveRevision, revisionBefore);
    assert.ok(getOverlayPaintRect('fade-source', 'item-1'));

    // Crossing to 0 hides the source and suppresses paint cleanly.
    setOverlaySourceAlpha('fade-source', -0.2);
    env.postRender.raise();
    assert.equal(getOverlayPaintRect('fade-source', 'item-1'), null);

    // Restoring above 0 brings the card back.
    setOverlaySourceAlpha('fade-source', 0.8);
    env.postRender.raise();
    assert.ok(getOverlayPaintRect('fade-source', 'item-1'));
  } finally {
    env.cleanup();
  }
});

test('setProtectedBracketLookup derives exact bracket-edge clearance and morphs smoothly from prior callout rect', () => {
  const env = installMockEnvironment({ width: 800, height: 600, dpr: 1 });
  try {
    initWorldOverlay(env.viewer);
    const priorRect = { x: 360, y: 240, w: 72, h: 16 };
    setProtectedBracketLookup((sourceId, entryId, out) => {
      if (sourceId !== 'tracked' || entryId !== 'flights:abc123') return null;
      out.halfW = 18;
      out.halfH = 14;
      out.side = 'TOP';
      out.rect.x = priorRect.x;
      out.rect.y = priorRect.y;
      out.rect.w = priorRect.w;
      out.rect.h = priorRect.h;
      return out;
    });
    setOverlayEntries(
      'tracked',
      [
        {
          id: 'flights:abc123',
          position: new Cesium.Cartesian3(0, 0, 0),
          variant: 'tracked',
          tracked: true,
          protected: true,
          paintLane: 'tracked',
          title: 'UAL123 · FL350',
          details: ['United · B738', 'SFO → JFK'],
          accent: '#39d0ff',
          anchorRadiusPx: 10,
          minAnchorGapPx: 10,
          anchorGapPaddingPx: 10,
          verticalOnly: true,
          horizonCull: false,
          edgeFade: 'none',
        },
      ],
      { cohortLimit: 1, collisionCapacity: 0 },
    );

    // Frame 0 (elapsed = 0 ms): morph starts, detail rows deferred (fade starts at 80 ms), render requested.
    env.ctx.calls.length = 0;
    env.postRender.raise();
    const rect = getOverlayPaintRect('tracked', 'flights:abc123');
    assert.ok(rect);
    // Anchor projects to (400, 300). Bracket clearance = halfH (14) + tick (10) = 24 px above anchor.
    assert.equal(
      Math.round(rect.anchorY - (rect.y + rect.h)),
      24,
      'card bottom sits exactly halfH + 10 px from target center',
    );
    const frame0Texts = env.ctx.calls
      .filter(([op]) => op === 'fillText')
      .map(([, text]) => text);
    assert.ok(frame0Texts.includes('UAL123'));
    assert.equal(
      frame0Texts.includes('United · B738'),
      false,
      'detail rows fade in between 80 and 200 ms',
    );

    // Frame at +120 ms: detail rows visible, morph still animating.
    const rendersAt120Before = env.viewer.scene.requestRenderCount;
    env.advanceTime(120);
    env.ctx.calls.length = 0;
    env.postRender.raise();
    const frame120Texts = env.ctx.calls
      .filter(([op]) => op === 'fillText')
      .map(([, text]) => text);
    assert.ok(frame120Texts.includes('United · B738'));
    assert.equal(env.viewer.scene.requestRenderCount, rendersAt120Before + 1);

    // Frame at +240 ms: morph and detail fade settled; no extra render requested.
    const rendersAt240Before = env.viewer.scene.requestRenderCount;
    env.advanceTime(120);
    env.postRender.raise();
    assert.equal(
      env.viewer.scene.requestRenderCount,
      rendersAt240Before,
      'morph render demand settles cleanly after 200 ms',
    );

    // Without detection bracket lookup, falls back to tightened anchorRadius + 10 px tick.
    setProtectedBracketLookup(null);
    setOverlayEntries(
      'tracked',
      [
        {
          id: 'flights:fallback',
          position: new Cesium.Cartesian3(0, 0, 0),
          variant: 'tracked',
          tracked: true,
          protected: true,
          paintLane: 'tracked',
          title: 'DAL200',
          details: ['Delta · A321'],
          accent: '#39d0ff',
          anchorRadiusPx: 10,
          anchorRadiusScale: null,
          minAnchorGapPx: 10,
          anchorGapPaddingPx: 10,
          verticalOnly: true,
          horizonCull: false,
          edgeFade: 'none',
        },
      ],
      { cohortLimit: 1, collisionCapacity: 0 },
    );
    env.advanceTime(250);
    env.postRender.raise();
    const fallbackRect = getOverlayPaintRect('tracked', 'flights:fallback');
    assert.ok(fallbackRect);
    assert.equal(
      Math.round(fallbackRect.anchorY - (fallbackRect.y + fallbackRect.h)),
      20,
      'fallback clearance uses anchorRadius (10) + tick (10) instead of legacy 2*radius+padding',
    );
  } finally {
    setProtectedBracketLookup(null);
    env.cleanup();
  }
});

test('setOverlayTheme and style/vision events keep native card plates aligned with active visual preset', () => {
  const env = installMockEnvironment({ width: 640, height: 480, dpr: 1 });
  const fillStyles = [];
  Object.defineProperty(env.ctx, 'fillStyle', {
    configurable: true,
    get() {
      return fillStyles.at(-1) ?? '';
    },
    set(value) {
      fillStyles.push(value);
    },
  });
  try {
    initWorldOverlay(env.viewer);
    setOverlayEntries('theme-card', [
      selectedEntry('NVG-CHECK', {
        variant: 'selected',
        details: ['ALT 12000 ft'],
      }),
    ]);

    setOverlayTheme('nvg');
    assert.equal(getWorldOverlayDrawTheme(), 'nvg');
    fillStyles.length = 0;
    env.postRender.raise();
    assert.equal(fillStyles[0], NATIVE_CARD_THEME_PLATES.surveillance);

    // Window style-change updates overlay theme when cockpit vision is inactive.
    env.window.dispatch('gev:style-change', { detail: { style: 'flir' } });
    assert.equal(getWorldOverlayDrawTheme(), 'flir');

    // Cockpit vision override takes precedence over map style events until released.
    env.window.dispatch('gev:vision-change', {
      detail: { style: 'noir', cockpit: true },
    });
    assert.equal(getWorldOverlayDrawTheme(), 'noir');
    env.window.dispatch('gev:style-change', { detail: { style: 'crt' } });
    assert.equal(getWorldOverlayDrawTheme(), 'noir');

    env.window.dispatch('gev:vision-change', {
      detail: { style: 'crt', cockpit: false },
    });
    assert.equal(getWorldOverlayDrawTheme(), 'crt');

    destroyWorldOverlay();
    assert.equal(env.window.listenerCount('gev:style-change'), 0);
    assert.equal(env.window.listenerCount('gev:vision-change'), 0);
    assert.equal(getWorldOverlayDrawTheme(), 'normal');
  } finally {
    env.cleanup();
  }
});

test('under an NVG or FLIR tube cards show, paint and hit only inside the aperture', () => {
  for (const style of ['surveillance', 'thermal']) {
    const env = installMockEnvironment({ width: 600, height: 300, dpr: 1 });
    initWorldOverlay(env.viewer);
    const forget = registerStyleStages(env.viewer, {
      [style]: { enabled: true, uniforms: { intensity: 1, distortion: 0 } },
    });
    let laneFrame = null;
    const lane = registerWorldOverlayPaintLane(
      'detection',
      (frame) => {
        laneFrame = frame;
      },
      { id: 'detection', active: true, target: 'detection' },
    );
    setOverlayEntries('tube', [
      selectedEntry('centre', {
        interactive: true,
        position: positionAtScreen(300, 150, 600, 300),
      }),
      selectedEntry('band', {
        interactive: true,
        title: 'I',
        position: positionAtScreen(
          style === 'thermal' ? 467 : 483,
          150,
          600,
          300,
        ),
      }),
      // The corner falls beyond the overlay anchor radius in both lenses.
      selectedEntry('corner', {
        interactive: true,
        edgeFade: 'none',
        position: positionAtScreen(3, 3, 600, 300),
      }),
    ]);
    env.postRender.raise();
    assert.ok(getOverlayPaintRect('tube', 'centre'), `${style}: inside paints`);
    assert.equal(
      getOverlayPaintRect('tube', 'corner'),
      null,
      `${style}: outside is gone`,
    );
    assert.equal(hitTestWorldOverlay(3, 3), null);
    const band = getOverlayPaintRect('tube', 'band');
    assert.ok(band, `${style}: card in the widened band paints`);
    const x = band.x + band.w / 2;
    const y = band.y + band.h / 2;
    assert.ok(
      Math.hypot(x - 300, y - 150) > 157.5,
      'card centre is past the old keyhole',
    );
    assert.equal(hitTestWorldOverlay(x, y)?.entryId, 'band');
    assert.equal(getWorldOverlayDiagnostics().hitRectCount, 2);
    // Both surfaces are clipped to the visible tube aperture circle (1.31 half-heights).
    for (const ctx of [env.ctx, env.detectionCtx]) {
      const arc = ctx.calls.find(([name]) => name === 'arc');
      assert.deepEqual(arc.slice(1, 4), [300, 150, 196.5], style);
      assert.ok(ctx.calls.some(([name]) => name === 'clip'));
    }
    assert.equal(laneFrame.sensor.tube, true);
    lane.unregister?.();
    forget();
    env.cleanup();
  }
});

test('with no sensor tube the same corner card paints and is hit', () => {
  const env = installMockEnvironment({ width: 400, height: 300, dpr: 1 });
  initWorldOverlay(env.viewer);
  setOverlayEntries('plain', [
    selectedEntry('corner', {
      interactive: true,
      edgeFade: 'none',
      position: positionAtScreen(60, 40),
    }),
  ]);
  env.postRender.raise();
  assert.ok(getOverlayPaintRect('plain', 'corner'));
  assert.equal(
    env.ctx.calls.some(([name]) => name === 'arc'),
    false,
    'no aperture clip',
  );
  env.cleanup();
});

test('under the CRT lens an anchor is drawn where the curved glass shows it', () => {
  const env = installMockEnvironment({ width: 400, height: 300, dpr: 1 });
  initWorldOverlay(env.viewer);
  const at = positionAtScreen(360, 40);
  setOverlayEntries('crt', [selectedEntry('edge', { position: at })]);
  env.postRender.raise();
  const straight = { ...getOverlayProjectedAnchor('crt', 'edge', at) };
  assert.ok(Math.abs(straight.x - 360) < 1e-6);
  const forget = registerStyleStages(env.viewer, {
    retro: { enabled: true, uniforms: { intensity: 1, distortion: 1 } },
  });
  setOverlayEntries('crt', [selectedEntry('edge', { position: at })]);
  env.postRender.raise();
  const warped = getOverlayProjectedAnchor('crt', 'edge', at);
  // Barrel glass draws the scene's edge closer to the centre.
  assert.ok(warped.x < straight.x - 5 && warped.y > straight.y + 5);
  // And the click there maps back onto the same scene point.
  const cx = (warped.x / 400) * 2 - 1;
  const cy = (warped.y / 300) * 2 - 1;
  const gain = 1 + 0.4 * (cx * cx + cy * cy);
  assert.ok(Math.abs(((cx * gain + 1) / 2) * 400 - 360) < 0.01);
  assert.ok(Math.abs(((cy * gain + 1) / 2) * 300 - 40) < 0.01);
  forget();
  env.cleanup();
});

test('setLiveContactLookup dims ambient z4 surface-marker labels to 0.35 alpha instead of punching holes', () => {
  const env = installMockEnvironment({ width: 400, height: 300, dpr: 1 });
  let customSawOverlap = false;
  try {
    initWorldOverlay(env.viewer);
    const lane = registerWorldOverlayPaintLane(
      'surface-marker',
      (frame) => {
        customSawOverlap = Boolean(
          frame.overlapsLiveContact?.({ x: 180, y: 120, w: 30, h: 30 }),
        );
      },
      { id: 'test-counts', active: true, target: 'surface' },
    );
    setLiveContactLookup(() => true);
    setOverlayEntries('infra-z4', [
      {
        id: 'dc-1',
        position: positionAtScreen(200, 150),
        variant: 'label',
        paintLane: 'surface-marker',
        title: '360 Spear',
        accent: '#c9a36a',
        edgeFade: 'none',
        horizonCull: false,
        stateless: true,
      },
    ]);
    env.advanceTime(250);
    env.postRender.raise();
    assert.equal(customSawOverlap, true);
    assert.ok(
      getOverlayPaintRect('infra-z4', 'dc-1'),
      'ambient z4 surface label remains painted (dimmed to 0.35 alpha) instead of hard-vanishing',
    );
    setLiveContactLookup(() => false);
    env.advanceTime(250);
    env.postRender.raise();
    assert.equal(customSawOverlap, false);
    assert.ok(getOverlayPaintRect('infra-z4', 'dc-1'));
    lane.unregister();
  } finally {
    setLiveContactLookup(null);
    env.cleanup();
  }
});

for (const dpr of [1, 2]) {
  test(`static ambient labels glide smoothly with zero stop pop (DPR ${dpr})`, () => {
    const env = installMockEnvironment({ width: 800, height: 600, dpr });
    try {
      initWorldOverlay(env.viewer);
      const pos = positionAtScreen(300.13, 240.29, 800, 600);
      setOverlayEntries(
        'static-subpixel',
        [
          {
            id: 'dc-ashburn',
            position: pos,
            variant: 'label',
            cardStyle: 'glass',
            paintLane: 'ambient-label',
            title: 'ASHBURN DC-01',
            accent: '#c9a36a',
            edgeFade: 'none',
            horizonCull: false,
            gapPx: 12,
            leaderOffsetPx: 5.5,
            verticalOnly: true,
            placement: 'above',
            stateless: true,
          },
        ],
        { moving: false, cohortLimit: 8, collisionCapacity: 8 },
      );

      let prev = null;
      const dx = 0.21;
      const dy = -0.17;
      for (let i = 0; i < 10; i++) {
        const nextPos = positionAtScreen(
          300.13 + i * dx,
          240.29 + i * dy,
          800,
          600,
        );
        pos.x = nextPos.x;
        pos.y = nextPos.y;
        pos.z = nextPos.z;
        env.advanceTime(16);
        env.ctx.calls.length = 0;
        env.postRender.raise();
        const rect = getOverlayPaintRect('static-subpixel', 'dc-ashburn');
        assert.ok(rect, `frame ${i}: static label painted`);
        const textCall = env.ctx.calls.find(
          ([op, text]) => op === 'fillText' && text === 'ASHBURN DC-01',
        );
        assert.ok(textCall, `frame ${i}: fillText emitted`);
        if (prev) {
          assert.ok(
            Math.abs(rect.x - prev.x - dx) < 1e-6,
            `frame ${i}: rect.x delta ${rect.x - prev.x} matches ${dx}`,
          );
          assert.ok(
            Math.abs(rect.y - prev.y - dy) < 1e-6,
            `frame ${i}: rect.y delta ${rect.y - prev.y} matches ${dy}`,
          );
          assert.ok(
            Math.abs(textCall[2] - prev.textX - dx) < 1e-6,
            `frame ${i}: text x delta ${textCall[2] - prev.textX} matches ${dx}`,
          );
          assert.ok(
            Math.abs(textCall[3] - prev.textY - dy) < 1e-6,
            `frame ${i}: text y delta ${textCall[3] - prev.textY} matches ${dy}`,
          );
        }
        prev = {
          x: rect.x,
          y: rect.y,
          textX: textCall[2],
          textY: textCall[3],
        };
      }

      // Stopping the camera must produce ZERO pop/jump across subsequent frames.
      env.advanceTime(300);
      env.ctx.calls.length = 0;
      env.postRender.raise();
      const stoppedRect = getOverlayPaintRect('static-subpixel', 'dc-ashburn');
      const stoppedText = env.ctx.calls.find(
        ([op, text]) => op === 'fillText' && text === 'ASHBURN DC-01',
      );
      assert.ok(Math.abs(stoppedRect.x - prev.x) < 1e-9);
      assert.ok(Math.abs(stoppedRect.y - prev.y) < 1e-9);
      assert.ok(Math.abs(stoppedText[2] - prev.textX) < 1e-9);
      assert.ok(Math.abs(stoppedText[3] - prev.textY) < 1e-9);
    } finally {
      env.cleanup();
    }
  });
}
test('a surface-target painter in the surface-marker lane paints under that lane and every card above it', () => {
  // As the ALPR street overlay (src/layers/alpr/overlay.js) and CCTV count
  // markers register: their badges and wedges are map furniture, under
  // ambient camera thumbnails (z4 entries) and the selected callout.
  const env = installMockEnvironment({ width: 400, height: 300, dpr: 1 });
  try {
    initWorldOverlay(env.viewer);
    const lane = registerWorldOverlayPaintLane(
      'surface-marker',
      (frame) => frame.ctx.fillText('ALPR-BADGE', 200, 150),
      { id: 'alpr-test', active: true, target: 'surface' },
    );
    setOverlayEntries('cctv-thumbs', [
      {
        id: 'cam-124',
        position: positionAtScreen(200, 150),
        variant: 'label',
        paintLane: 'surface-marker',
        title: 'MEMPHIS CAM 124',
        edgeFade: 'none',
        horizonCull: false,
        stateless: true,
      },
    ]);
    setOverlayEntries('alpr-callout', [
      selectedEntry('ALPR-0362', { position: positionAtScreen(200, 150) }),
    ]);
    env.advanceTime(250);
    env.postRender.raise();
    const at = (target, text) =>
      env.paintTrace.findIndex(
        ([t, call, value]) =>
          t === target && call === 'fillText' && String(value) === text,
      );
    const badge = at('surface', 'ALPR-BADGE');
    const thumb = at('surface', 'MEMPHIS CAM 124');
    assert.ok(badge >= 0, 'the badge paints on the z4 surface canvas');
    assert.ok(
      thumb > badge,
      'the thumbnail paints over it, on the same canvas',
    );
    // The selected callout paints on the shared canvas, above the surface
    // canvas in the page, so above the badge whatever the order.
    assert.ok(at('shared', 'ALPR-0362') >= 0);
    assert.equal(at('shared', 'ALPR-BADGE'), -1);
    lane.unregister();
  } finally {
    env.cleanup();
  }
});

/** A badge label as the facility layers publish it: 12 px badge, 8 px gap. */
function badgeLabel(id, x, y, overrides = {}) {
  return {
    id,
    position: positionAtScreen(x, y),
    variant: 'label',
    paintLane: 'surface-marker',
    title: id,
    edgeFade: 'none',
    horizonCull: false,
    placement: 'above',
    anchorRadiusPx: 12,
    minAnchorGapPx: 8,
    ...overrides,
  };
}

/** The square a drawn badge at (x, y) keeps clear, as the host builds it. */
const badgeSquare = (x, y, half = 16) => ({
  x: x - half,
  y: y - half,
  w: half * 2,
  h: half * 2,
});

/** Paint frames until the arbiter's fades and cooldowns have settled. */
function settle(env) {
  for (let i = 0; i < 8; i++) {
    env.advanceTime(700);
    env.postRender.raise();
  }
}

test('a surface-marker label takes another side to clear a neighbouring badge, and is not shown when boxed in on every side', () => {
  const env = installMockEnvironment({ width: 400, height: 300, dpr: 1 });
  try {
    initWorldOverlay(env.viewer);
    setOverlayEntries('facilities', [badgeLabel('SITE', 200, 150)]);
    settle(env);
    const above = { ...getOverlayPaintRect('facilities', 'SITE') };
    assert.ok(above.y + above.h <= 150 - 12 - 8, 'above, clear of its badge');

    // Its own badge, and a neighbour's where the label stood.
    const own = [200, 150];
    const neighbour = [above.x + above.w / 2, above.y + above.h / 2];
    setOverlayMarkerObstacles(
      'facilities',
      new Float32Array([...own, ...neighbour]),
      2,
      16,
    );
    settle(env);
    const moved = getOverlayPaintRect('facilities', 'SITE');
    assert.ok(moved, 'the label is still shown, on another side');
    assert.equal(rectsIntersect(moved, badgeSquare(...neighbour)), false);
    assert.equal(rectsIntersect(moved, badgeSquare(...own)), false);
    assert.equal(rectsIntersect(moved, above), false, 'it left the taken side');

    // A neighbour on each side: no side is clear, so the badge stands unnamed.
    const ring = new Float32Array([
      ...own,
      200,
      150 - 31,
      200,
      150 + 31,
      200 - 34,
      150,
      200 + 34,
      150,
    ]);
    setOverlayMarkerObstacles('facilities', ring, 5, 16);
    settle(env);
    assert.equal(getOverlayPaintRect('facilities', 'SITE'), null);

    // The neighbours gone, the label comes back.
    setOverlayMarkerObstacles('facilities', ring, 1, 16);
    settle(env);
    assert.ok(getOverlayPaintRect('facilities', 'SITE'));
  } finally {
    env.cleanup();
  }
});

test("drawn badges of one source keep another source's surface-marker labels off them, but not selected cards or other lanes", () => {
  const env = installMockEnvironment({ width: 400, height: 300, dpr: 1 });
  try {
    initWorldOverlay(env.viewer);
    // A badge on each side of (200, 150) and of (90, 220).
    const ring = new Float32Array(
      [
        [200, 150],
        [90, 220],
      ].flatMap(([x, y]) => [x, y - 31, x, y + 31, x - 34, y, x + 34, y]),
    );
    setOverlayMarkerObstacles('data-centers', ring, 8, 16);
    setOverlayEntries('bases', [badgeLabel('BASE', 200, 150)]);
    setOverlayEntries('cards', [
      badgeLabel('CARD', 200, 150, {
        variant: 'card',
        paintLane: 'ambient-card',
        collisionGroup: 'ambient-card',
      }),
    ]);
    setOverlayEntries('picked', [
      selectedEntry('PICKED', {
        position: positionAtScreen(90, 220),
        paintLane: 'selected',
      }),
    ]);
    settle(env);
    assert.equal(getOverlayPaintRect('bases', 'BASE'), null, 'boxed in');
    assert.ok(
      getOverlayPaintRect('cards', 'CARD'),
      'a card lane ignores badges',
    );
    assert.ok(getOverlayPaintRect('picked', 'PICKED'), 'a selected card wins');

    // Clearing the source that drew the badges lifts them.
    clearOverlaySource('data-centers');
    setOverlayMarkerObstacles('data-centers', ring, 0, 16);
    settle(env);
    assert.ok(getOverlayPaintRect('bases', 'BASE'));
  } finally {
    env.cleanup();
  }
});

test('an installation label avoids a Data Centers badge whose own labels have faded out (100 km)', () => {
  // Between 74.75 km and 200 km Data Centers publish no label entry, only
  // their drawn badges; Mapped Installations publish badge labels.
  const env = installMockEnvironment({ width: 400, height: 300, dpr: 1 });
  try {
    initWorldOverlay(env.viewer);
    setOverlayEntries('local-datacenters', []);
    setOverlayEntries('military-installations', [badgeLabel('BASE', 200, 150)]);
    settle(env);
    const above = { ...getOverlayPaintRect('military-installations', 'BASE') };

    const badge = [above.x + above.w / 2, above.y + above.h / 2];
    setOverlayMarkerObstacles(
      'local-datacenters',
      new Float32Array(badge),
      1,
      16,
    );
    settle(env);
    const moved = getOverlayPaintRect('military-installations', 'BASE');
    assert.ok(moved, 'the base is still named');
    assert.equal(rectsIntersect(moved, badgeSquare(...badge)), false);

    // The badge pans 60 px away on the next frame: the label may go back.
    setOverlayMarkerObstacles(
      'local-datacenters',
      new Float32Array([badge[0] + 60, badge[1] - 60]),
      1,
      16,
    );
    settle(env);
    const after = getOverlayPaintRect('military-installations', 'BASE');
    assert.equal(
      rectsIntersect(after, badgeSquare(badge[0] + 60, badge[1] - 60)),
      false,
    );
  } finally {
    env.cleanup();
  }
});

test('badges that have not moved solve and paint nothing again', () => {
  const env = installMockEnvironment({ width: 400, height: 300, dpr: 1 });
  try {
    initWorldOverlay(env.viewer);
    setOverlayEntries('facilities', [badgeLabel('SITE', 200, 150)]);
    const discs = new Float32Array([200, 150, 90, 60, Number.NaN, Number.NaN]);
    setOverlayMarkerObstacles('facilities', discs, 3, 16);
    settle(env);
    const solved = getWorldOverlayDiagnostics().solveRevision;
    // The same discs again, and a quarter-pixel of jitter: nothing to solve.
    setOverlayMarkerObstacles('facilities', discs, 3, 16);
    discs[2] += 0.25;
    setOverlayMarkerObstacles('facilities', discs, 3, 16);
    env.postRender.raise();
    assert.equal(getWorldOverlayDiagnostics().solveRevision, solved);
    // A badge that moved is solved against.
    discs[2] += 40;
    setOverlayMarkerObstacles('facilities', discs, 3, 16);
    env.postRender.raise();
    assert.ok(getWorldOverlayDiagnostics().solveRevision > solved);
  } finally {
    env.cleanup();
  }
});

test('subscribeAnnotationCalloutRects notifies synchronously without waking a dormant canvas and survives destroy/re-init cleanly', () => {
  const env = installMockEnvironment({ width: 800, height: 600, dpr: 2 });
  initWorldOverlay(env.viewer);
  const snapshots = [];
  const stop = subscribeAnnotationCalloutRects((bounds) => {
    snapshots.push(bounds.count);
  });
  try {
    setAnnotationCalloutRects(
      env.viewer,
      [{ x: 100, y: 120, w: 140, h: 42 }],
      1,
    );
    env.postRender.raise();
    const canvas = env.document.getElementById('world-overlay-canvas');
    assert.deepEqual(snapshots, [0, 1]);
    assert.equal(canvas.width, 0, 'dormant canvas stays unsized');
    assert.equal(
      env.ctx.calls.filter((c) => c[0] === 'clearRect').length,
      0,
      'zero full-canvas clears when only annotation observer is active',
    );
    // Destroy clears bounds immediately without detaching observer; re-init resumes delivery.
    destroyWorldOverlay();
    assert.equal(snapshots[snapshots.length - 1], 0);
    initWorldOverlay(env.viewer);
    setAnnotationCalloutRects(
      env.viewer,
      [{ x: 500, y: 400, w: 120, h: 36 }],
      1,
    );
    assert.equal(snapshots[snapshots.length - 1], 1);
    // A subscriber that throws on initial sync is never retained to poison
    // subsequent publications or destroy.
    assert.throws(() => {
      subscribeAnnotationCalloutRects(() => {
        throw new Error('boom');
      });
    }, /boom/);
    assert.doesNotThrow(() => {
      setAnnotationCalloutRects(
        env.viewer,
        [{ x: 120, y: 140, w: 80, h: 24 }],
        1,
      );
      destroyWorldOverlay();
    });
  } finally {
    stop();
    env.cleanup();
  }
});

// ── Empty canvases are display:none ─────────────────────────────────────────
// A displayed full-screen canvas costs the compositor a layer even when it
// holds nothing. The host hides the shared canvas and the detection surface
// while they hold no ink and shows each in the same frame, before, the draw
// that inks it, writing `style.display` only on a change.

/** Count `style.display` writes on an element, keeping its other styles. */
function watchDisplay(element) {
  const watch = { writes: 0 };
  const style = element.style;
  element.style = new Proxy(style, {
    set(target, key, value) {
      if (key === 'display') watch.writes++;
      target[key] = value;
      return true;
    },
  });
  return watch;
}

test('the shared canvas is hidden while empty and shown in the frame that paints an entry', () => {
  const env = installMockEnvironment({ width: 400, height: 300, dpr: 1 });
  const canvas = env.document.getElementById('world-overlay-canvas');
  const watch = watchDisplay(canvas);
  try {
    initWorldOverlay(env.viewer);
    assert.equal(canvas.style.display, 'none', 'hidden until its first ink');
    const atInit = watch.writes;
    for (let frame = 0; frame < 3; frame++) {
      env.advanceTime(120);
      env.postRender.raise();
    }
    assert.equal(watch.writes, atInit, 'dormant frames write nothing');

    setOverlayEntries('shown-on-ink', [selectedEntry('first-ink')]);
    env.advanceTime(120);
    env.postRender.raise();
    assert.equal(getWorldOverlayDiagnostics().paintedCount, 1);
    assert.equal(
      canvas.style.display,
      'block',
      'shown in the frame that inks it',
    );
    assert.equal(watch.writes, atInit + 1);
    for (let frame = 0; frame < 3; frame++) {
      env.advanceTime(120);
      env.postRender.raise();
    }
    assert.equal(
      watch.writes,
      atInit + 1,
      'steady painted frames write nothing',
    );

    clearOverlaySource('shown-on-ink');
    for (let frame = 0; frame < 6; frame++) {
      env.advanceTime(200);
      env.postRender.raise();
    }
    assert.equal(getWorldOverlayDiagnostics().paintedCount, 0);
    assert.equal(
      canvas.style.display,
      'none',
      'hidden once a frame draws nothing',
    );
    assert.equal(watch.writes, atInit + 2);
    env.postRender.raise();
    assert.equal(watch.writes, atInit + 2, 'and stays so without writes');
  } finally {
    env.cleanup();
  }
});

test('a paint that draws only surface-canvas or no entries hides the shared canvas in that frame', () => {
  const env = installMockEnvironment({ width: 400, height: 300, dpr: 1 });
  const canvas = env.document.getElementById('world-overlay-canvas');
  initWorldOverlay(env.viewer);
  // A lane that keeps the host painting but draws on the detection surface.
  const lane = registerWorldOverlayPaintLane('detection', () => {}, {
    id: 'keeps-host-awake',
    active: true,
    target: 'detection',
  });
  try {
    setOverlayEntries('one-frame', [selectedEntry('ink')]);
    env.postRender.raise();
    assert.equal(canvas.style.display, 'block');
    // The entry is gone; the detection lane keeps the paint pipeline running.
    setOverlaySourceVisible('one-frame', false);
    for (let frame = 0; frame < 6; frame++) {
      env.advanceTime(200);
      env.postRender.raise();
    }
    assert.equal(getWorldOverlayDiagnostics().paintedCount, 0);
    assert.equal(canvas.style.display, 'none');
  } finally {
    lane.unregister();
    env.cleanup();
  }
});

test('a shared custom lane shows the canvas before its painter runs', () => {
  const env = installMockEnvironment({ width: 400, height: 300, dpr: 1 });
  const canvas = env.document.getElementById('world-overlay-canvas');
  const seen = [];
  try {
    initWorldOverlay(env.viewer);
    const watch = watchDisplay(canvas);
    const lane = registerWorldOverlayPaintLane(
      'ambient-label',
      (frame) => seen.push(frame.surface.style.display),
      { id: 'shared-ink', active: true },
    );
    env.postRender.raise();
    env.postRender.raise();
    assert.deepEqual(seen, ['block', 'block'], 'shown before every paint');
    assert.equal(watch.writes, 1, 'with one write');
    lane.setActive(false);
    env.postRender.raise();
    assert.equal(canvas.style.display, 'none');
    assert.equal(watch.writes, 2);
    lane.unregister();
  } finally {
    env.cleanup();
  }
});

test('the detection surface shows before its painter, keeps a held frame, and hides when its lanes stop', () => {
  const env = installMockEnvironment({ width: 400, height: 300, dpr: 2 });
  let paint = true;
  const seen = [];
  try {
    initWorldOverlay(env.viewer);
    const surface = env.document.getElementById(
      'world-overlay-detection-surface',
    );
    assert.equal(surface.style.display, 'none', 'hidden until its first ink');
    const watch = watchDisplay(surface);
    const lane = registerWorldOverlayPaintLane(
      'detection',
      (frame) => seen.push(frame.surface.style.display),
      {
        id: 'detection-ink',
        active: true,
        target: 'detection',
        shouldPaint: () => paint,
      },
    );
    env.postRender.raise();
    assert.deepEqual(seen, ['block'], 'shown before the painter inks it');
    assert.equal(watch.writes, 1);

    // Held frames keep the pixels on screen and write nothing.
    paint = false;
    env.postRender.raise();
    env.postRender.raise();
    assert.equal(surface.style.display, 'block');
    assert.equal(watch.writes, 1);

    // The last detection lane switching off hides it at once, before a frame.
    lane.setActive(false);
    assert.equal(surface.style.display, 'none');
    assert.equal(watch.writes, 2);
    env.postRender.raise();
    assert.equal(surface.width, 0);
    assert.equal(
      watch.writes,
      2,
      'the frame that empties it writes nothing more',
    );

    // Switched back on, a held frame shows nothing (the surface is empty)...
    lane.setActive(true);
    env.postRender.raise();
    assert.equal(surface.style.display, 'none');
    // ...and the next paint shows it again.
    paint = true;
    env.postRender.raise();
    assert.equal(surface.style.display, 'block');
    assert.equal(watch.writes, 3);

    lane.unregister();
    assert.equal(surface.style.display, 'none', 'unregistering hides it');
  } finally {
    env.cleanup();
  }
});

test('a detection lane switched off and on before a frame shows the pixels it still holds', () => {
  const env = installMockEnvironment({ width: 400, height: 300, dpr: 1 });
  let paint = true;
  try {
    initWorldOverlay(env.viewer);
    const surface = env.document.getElementById(
      'world-overlay-detection-surface',
    );
    const lane = registerWorldOverlayPaintLane('detection', () => {}, {
      id: 'detection-held',
      active: true,
      target: 'detection',
      shouldPaint: () => paint,
    });
    env.postRender.raise();
    assert.equal(surface.style.display, 'block');
    lane.setActive(false);
    assert.equal(surface.style.display, 'none');
    lane.setActive(true);
    paint = false;
    env.postRender.raise();
    assert.equal(surface.style.display, 'block', 'held pixels are shown again');
    lane.unregister();
  } finally {
    env.cleanup();
  }
});

test('held detection pixels are shown again when only the surface-marker canvas resized', () => {
  const env = installMockEnvironment({ width: 400, height: 300, dpr: 1 });
  let paint = true;
  try {
    initWorldOverlay(env.viewer);
    const surface = env.document.getElementById(
      'world-overlay-detection-surface',
    );
    const markers = env.document.getElementById('world-overlay-surface-canvas');
    const lane = registerWorldOverlayPaintLane('detection', () => {}, {
      id: 'detection-held-resize',
      active: true,
      target: 'detection',
      shouldPaint: () => paint,
    });
    env.postRender.raise();
    assert.equal(surface.style.display, 'block');
    assert.equal(markers.width, 0);
    const detectionWidth = surface.width;

    // Off and on again before a frame; meanwhile a surface-marker lane wakes,
    // so the next frame resizes the marker canvas and nothing else.
    lane.setActive(false);
    assert.equal(surface.style.display, 'none');
    lane.setActive(true);
    const markerLane = registerWorldOverlayPaintLane('detection', () => {}, {
      id: 'marker-wake',
      active: true,
      target: 'surface',
    });
    paint = false;
    env.postRender.raise();
    assert.equal(markers.width, 400, 'the marker canvas was sized');
    assert.equal(
      surface.width,
      detectionWidth,
      'the detection surface was not',
    );
    assert.equal(
      surface.style.display,
      'block',
      'the pixels it still holds are shown on the held frame',
    );
    markerLane.unregister();
    lane.unregister();
  } finally {
    env.cleanup();
  }
});
