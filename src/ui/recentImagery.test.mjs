import * as Cesium from 'cesium';
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import { nextTick } from 'vue';
import assert from 'node:assert/strict';
import { resolvePaletteColors } from '../testSupport/cssPalette.mjs';
import { assertSameNode } from '../testSupport/domAssert.mjs';
import { until } from '../testSupport/until.mjs';
import { readFileSync } from 'node:fs';
import {
  cloudFigure,
  cloudPercent,
  cloudText,
  createRecentImageryPanel,
  startHereTitle,
} from './recentImagery.js';
import { layerGuide, startGuide } from './omnibarGuide.js';
import { setLocale } from '../i18n/index.js';
import { nonCrossingBoxes } from '../layers/recentImagery/model.js';
import { resetListCardMemory } from './kit/ContextListCard.vue';
import { createRecentImageryLayer } from '../layers/recentImagery/index.js';
import {
  BOX,
  FIJI_BOX,
  candidate,
  fakeCatalog,
  fakeController,
  fakeRenderer,
  fakeSiteCloud,
  fakeThumbnails,
  manualTimers,
  response,
  settle,
} from '../layers/recentImagery/testDoubles.mjs';
import { setDayView } from './recentImagery/dayView.js';
import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';
import { fakeGlobePort } from '../testSupport/fakeGlobePort.mjs';
import {
  registerRecentImageryExtensions,
  resetRecentImageryExtensionsForTests,
} from '../layers/recentImagery/extensions.js';
import { initImageryBoxTool } from './imageryBoxTool.js';
import { boxToolFakes } from '../layers/recentImagery/testDoubles.mjs';
import { resetPointerOwnership } from '../data/inputOwnership.js';
import { createImageryBoxPreview } from '../layers/recentImagery/rendering.js';
import { fakeDrawPort } from '../testSupport/fakeDrawPort.mjs';

const S18 = 'S30:2026-09-18';
const L16 = 'L30:2026-09-16';
const V21 = 'VIIRS:2026-09-21';

// ---- the test document ------------------------------------------------------
// The readout renders its cards with Vue, so it runs in a real document. These
// test-only conveniences count focus, blur and listeners per element.
const elementProto = globalThis.HTMLElement.prototype;
const { focus: nativeFocus, blur: nativeBlur } = elementProto;
elementProto.focus = function (options) {
  this.focused = (this.focused || 0) + 1;
  this.focusOptions = options;
  return nativeFocus.call(this, options);
};
elementProto.blur = function () {
  this.blurred = (this.blurred || 0) + 1;
  return nativeBlur.call(this);
};
const listeners = new WeakMap();
const { addEventListener: nativeAdd, removeEventListener: nativeRemove } =
  globalThis.Element.prototype;
globalThis.Element.prototype.addEventListener = function (
  type,
  handler,
  ...rest
) {
  if (!listeners.has(this)) listeners.set(this, new Map());
  const byType = listeners.get(this);
  if (!byType.has(type)) byType.set(type, new Set());
  byType.get(type).add(handler);
  return nativeAdd.call(this, type, handler, ...rest);
};
globalThis.Element.prototype.removeEventListener = function (
  type,
  handler,
  ...rest
) {
  listeners.get(this)?.get(type)?.delete(handler);
  return nativeRemove.call(this, type, handler, ...rest);
};
Object.assign(globalThis.Element.prototype, {
  listenerCount() {
    return [...(listeners.get(this)?.values() ?? [])].reduce(
      (n, set) => n + set.size,
      0,
    );
  },
  /** The first descendant matching `predicate`, in document order. */
  find(predicate) {
    return [...this.querySelectorAll('*')].find(predicate) ?? null;
  },
  findAll(predicate) {
    return [...this.querySelectorAll('*')].filter(predicate);
  },
  /** Bubble an event of `type` carrying `init`'s fields; returns the event. */
  dispatch(type, init = {}) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    for (const [key, value] of Object.entries(init))
      Object.defineProperty(event, key, { value });
    this.dispatchEvent(event);
    return event;
  },
});

/** The list's skeleton from views/ContextView.vue: a body in Context's list. */
function fakeDocument() {
  document.body.textContent = '';
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    value: 1200,
  });
  const list = document.createElement('div');
  list.id = 'context-list-recent-imagery';
  const body = document.createElement('div');
  body.id = 'recent-imagery-panel-body';
  list.append(body);
  document.body.appendChild(list);
  // Whether the list's tab shows, and its count, as the readout reports it.
  const reports = [];
  const presence = () => reports.at(-1);
  return { document, list, body, reports, presence };
}

// ---- the real layer, with fakes for everything it injects ------------------
function fixture(
  t,
  { fetchImpl, controller = fakeController(), placeControls, siteCloud } = {},
) {
  const dom = fakeDocument();
  const renderer = fakeRenderer();
  const thumbnails = fakeThumbnails();
  const catalog = fakeCatalog();
  const timers = manualTimers();
  const layer = createRecentImageryLayer({
    catalog,
    renderer,
    thumbnails,
    ...(siteCloud && { siteCloud }),
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => new Date('2026-09-21T15:00:00Z'),
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
  });
  layer.setParams({ detail: '30m' });
  layer.setSources({ viirs: true });
  const viewer = {
    camera: {},
    scene: { canvas: { clientWidth: 1000 }, requestRender() {} },
  };
  const globe = fakeGlobePort();
  bindFakeCesiumCamera(viewer, { globe });
  // The layer panel updates the readout on the frame after the layer
  // invalidates it; here it updates at once.
  let readout = null;
  layer.init(viewer, { panel: { invalidate: () => readout?.update() } });
  layer.attachMapStackController(controller);
  let active = false;
  const tool = {
    calls: [],
    start() {
      active = true;
      this.calls.push('start');
      layer.setToolActive(true);
    },
    cancel(reason) {
      active = false;
      this.calls.push(`cancel:${reason}`);
      layer.setToolActive(false);
    },
    isActive: () => active,
  };
  const splits = [];
  const fetches = [];
  const urls = { created: [], revoked: [] };
  readout = createRecentImageryPanel({
    container: dom.body,
    onPresence: (state) => dom.reports.push(state),
    layer,
    viewer,
    tool,
    createSplit: (options) => {
      const split = {
        options,
        value: options.initialValue,
        values: [],
        destroyed: false,
        setValue(next) {
          this.value = next;
          this.values.push(next);
        },
        destroy() {
          this.destroyed = true;
        },
      };
      splits.push(split);
      return split;
    },
    fetchImpl:
      fetchImpl ||
      (async (url) => {
        fetches.push(url);
        return response();
      }),
    createObjectUrl: () => {
      urls.created.push('blob:export');
      return 'blob:export';
    },
    revokeObjectUrl: (url) => urls.revoked.push(url),
    ...(placeControls === undefined ? {} : { placeControls }),
  });
  t.after(() => {
    readout.destroy();
    layer.destroy();
    dom.list.remove();
    resetListCardMemory();
  });
  const root = readout.root;
  const byId = (id) => root.find((node) => node.id === id);
  const byAction = (id) => root.find((node) => node.dataset.actionId === id);
  const cards = () =>
    root.findAll((node) => node.classList.contains('ri-card'));
  const card = (key) => cards().find((node) => node.dataset.key === key);
  /** Click a day's tile: outside A / B it shows that day. */
  const open = (key) =>
    card(key)
      .find((node) => node.classList.contains('ri-card-open'))
      .click();
  const chip = (key, slot) =>
    card(key).find((node) => node.dataset.slot === slot);
  const part = (node, name) =>
    node.find((child) => child.classList.contains(name));
  const strip = root.find((node) => node.classList.contains('ri-strip'));
  // Keys go where the keyboard is: the focused day's row.
  const key = (name, extra = {}) =>
    card(layer.getSnapshot().focus?.key)
      .find((node) => node.classList.contains('ri-card-open'))
      .dispatch('keydown', { key: name, ...extra });
  /** Enable, select BOX and land the catalog. */
  const ready = async () => {
    layer.enable();
    layer.setBox(BOX);
    catalog.resolveLast();
    await settle();
  };
  const settleLease = async () => {
    controller.lease?.settle();
    await settle();
  };
  return {
    ...dom,
    layer,
    viewer,
    globe,
    renderer,
    thumbnails,
    catalog,
    controller,
    timers,
    tool,
    splits,
    fetches,
    urls,
    readout,
    root,
    byId,
    byAction,
    cards,
    card,
    chip,
    open,
    part,
    strip,
    key,
    ready,
    settleLease,
    snap: () => layer.getSnapshot(),
  };
}

const rowText = (f, slotId) =>
  [
    part(f, `ri-slot-${slotId}`, 'ri-slot-tag').textContent,
    part(f, `ri-slot-${slotId}`, 'ri-slot-value').textContent,
  ].join(' | ');
function part(f, id, name) {
  return f.byId(id).find((node) => node.classList.contains(name));
}

// ---- tests ---------------------------------------------------------------------
test('the readout mounts in its list body, and reports its tab only while the layer is on', async (t) => {
  const f = fixture(t);
  assertSameNode(f.root.parentNode, f.body);
  assert.equal(f.presence(), null);
  await f.ready();
  assert.deepEqual(f.presence(), { count: 4 }, 'the days found in the box');
  f.layer.disable();
  assert.equal(f.presence(), null);
  f.layer.enable();
  assert.notEqual(f.presence(), null);
});

test('the body is a fixed stack of seven blocks in a fixed order', (t) => {
  const f = fixture(t);
  assert.deepEqual(
    [...f.root.children].map((node) =>
      node === f.strip ? 'ri-strip' : node.id || node.className,
    ),
    [
      'ri-actions',
      'ri-notice',
      'ri-strip',
      'ri-hint',
      'ri-selection',
      'ri-controls',
      'ri-details',
    ],
  );
});

test('in a run, Details sits after On the map and opens the hint and details under it', async (t) => {
  const f = fixture(t, { placeControls: false });
  await f.ready();
  assert.deepEqual(
    [...f.root.children].map((node) =>
      node === f.strip ? 'ri-strip' : node.id || node.className,
    ),
    [
      'ri-actions',
      'ri-notice',
      'ri-strip',
      'ri-selection',
      'ri-controls',
      'ri-details-fold',
      'ri-hint',
      'ri-details',
    ],
  );
  const fold = f.byId('ri-details-fold');
  assert.equal(fold.textContent.trim().startsWith('Details'), true);
  assert.equal(fold.getAttribute('aria-expanded'), 'false');
  assert.equal(f.byId('ri-hint').style.display, 'none');
  assert.equal(f.byId('ri-details').style.display, 'none');
  fold.click();
  await settle();
  assert.equal(fold.getAttribute('aria-expanded'), 'true');
  assert.equal(f.byId('ri-hint').style.display, '');
  assert.equal(f.byId('ri-details').style.display, '');
});

const S2_DAY = candidate('S2', '2026-09-20', 10);
const L30_DAY = candidate('L30', '2026-09-16', 10);
const NO_CLOUD_MAP = 'Clouds can be shown on Sentinel-2 days only';

/** A run's readout showing `key`, with clouds measured by a fake loader. */
async function cloudsFixture(t, key) {
  const f = fixture(t, { placeControls: false, siteCloud: fakeSiteCloud() });
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.resolveLast([S2_DAY, L30_DAY]);
  await settle();
  f.layer.setParams({ a: key });
  await settle();
  const button = f.byId('ri-clouds');
  const state = () => button.textContent.trim();
  return { ...f, button, state };
}

test('in a run, Show clouds ends the opacity row and switches the hatching', async (t) => {
  const f = await cloudsFixture(t, S2_DAY.key);
  assertSameNode(f.button.parentNode.parentNode, f.byId('ri-controls'));
  assertSameNode(f.byId('ri-opacity').nextElementSibling, f.button.parentNode);
  assert.equal(f.state(), 'OFF');
  assert.equal(f.button.getAttribute('aria-pressed'), 'false');
  assert.equal(f.button.getAttribute('aria-disabled'), 'false');
  assert.equal(f.button.getAttribute('aria-label'), 'Show clouds');
  assert.equal(f.button.title, 'Show clouds');
  f.button.click();
  await settle();
  assert.equal(f.snap().showClouds, true);
  assert.equal(f.state(), 'ON');
  assert.equal(f.button.getAttribute('aria-pressed'), 'true');
  assert.equal(f.button.title, 'Hide clouds');
  f.button.click();
  await settle();
  assert.equal(f.snap().showClouds, false);
});

test('on a day with no cloud map Show clouds cannot be pressed and says why on hover only', async (t) => {
  const f = await cloudsFixture(t, L30_DAY.key);
  assert.equal(f.button.getAttribute('aria-disabled'), 'true');
  assert.equal(f.button.title, NO_CLOUD_MAP);
  assert.equal(f.state(), 'OFF');
  f.button.click();
  await settle();
  assert.equal(f.snap().showClouds, false);
  assert.equal(
    f.root.textContent.includes(NO_CLOUD_MAP),
    false,
    'no text on the panel, only the tooltip',
  );
});

test('clouds left on show as off on a day with no cloud map, and come back on a Sentinel-2 day', async (t) => {
  const f = await cloudsFixture(t, S2_DAY.key);
  f.button.click();
  await settle();
  f.layer.setParams({ a: L30_DAY.key });
  await settle();
  assert.equal(f.state(), 'OFF');
  assert.equal(f.button.getAttribute('aria-pressed'), 'false');
  f.layer.setParams({ a: S2_DAY.key });
  await settle();
  assert.equal(f.state(), 'ON');
});

test('outside a run the readout has no Show clouds button', async (t) => {
  const f = fixture(t);
  await f.ready();
  assert.equal(f.byId('ri-clouds'), null);
});

/*
 * A DOM-structure guard, not a layout-shift check: the fake DOM has no
 * layout, so this pins what the layout rests on (every control keeps its
 * place in the tree, nothing is hidden, and every block that must not change
 * height keeps the class the stylesheet fixes it by). The live gate
 * `scripts/qa-recent-imagery.mjs` measures the real rectangles.
 */
test('no control changes place in the tree, no block is hidden and every fixed-height block keeps its height class across every state (DOM-structure guard)', async (t) => {
  const f = fixture(t);
  const cssRule = (file, selector) => {
    const css = readFileSync(new URL(file, import.meta.url), 'utf8');
    const start = css.indexOf(`${selector} {`);
    assert.ok(start >= 0, `${file} has ${selector}`);
    return css.slice(start, css.indexOf('}', start));
  };
  const readout = (selector) =>
    cssRule(
      './styles/recent-imagery.css',
      `.recent-imagery-readout ${selector}`,
    );
  /**
   * Every block that must keep its height: the node carrying the class, that
   * class, and the rule it gets its height from. The mode row is the first
   * 26 px track of the selection grid. The details header has no height of
   * its own: it is the last block, so it moves nothing below it, and its
   * title is held to one line.
   */
  const fixedHeightBlocks = () => {
    const mode = f.byId('ri-mode');
    const header = f
      .byId('ri-details')
      .find((node) => node.classList.contains('rail-card-header'));
    return {
      'ri-actions': [
        f.byId('ri-actions'),
        'ri-actions-row',
        readout('.ri-actions-row'),
        /height: 20px/,
      ],
      'ri-notice': [
        f.byId('ri-notice'),
        'ri-line',
        readout('.ri-line'),
        /height: 14px/,
      ],
      'ri-zoom-in': [
        f.byId('ri-zoom-in')?.parentNode === f.byId('ri-notice')
          ? f.byId('ri-zoom-in')
          : null,
        'ri-zoom-in',
        readout('.ri-zoom-in'),
        /height: 14px/,
      ],
      'ri-hint': [
        f.byId('ri-hint'),
        'ri-line',
        readout('.ri-line'),
        /height: 14px/,
      ],
      'ri-mode': [
        mode.parentNode.children[0] === mode ? mode.parentNode : null,
        'ri-selection',
        readout('.ri-selection'),
        /grid-template-rows: 36px 24px 24px/,
      ],
      'ri-slot-a': [
        f.byId('ri-slot-a'),
        'ri-slot',
        readout('.ri-slot'),
        /height: 24px/,
      ],
      'ri-slot-b': [
        f.byId('ri-slot-b'),
        'ri-slot',
        readout('.ri-slot'),
        /height: 24px/,
      ],
      'ri-controls': [
        f.byId('ri-controls'),
        'ri-controls',
        readout('.ri-controls'),
        /height: 22px/,
      ],
      'ri-swap': [
        f.byId('ri-swap')?.parentNode === f.byId('ri-controls')
          ? f.byId('ri-swap')
          : null,
        'data-toggle-chip',
        readout('.data-toggle-chip'),
        /height: 20px/,
      ],
      'details header': [
        [...f.root.children].at(-1) === f.byId('ri-details')
          ? header?.find((node) => node.classList.contains('rail-card-title'))
          : null,
        'rail-card-nowrap',
        cssRule('./styles/weather.css', '.rail-card-nowrap'),
        /white-space: nowrap/,
      ],
    };
  };
  const assertFixedHeights = (label) => {
    for (const [name, [node, className, rule, fixed]] of Object.entries(
      fixedHeightBlocks(),
    )) {
      assert.ok(node, `${name} is in place (${label})`);
      assert.ok(
        node.classList.contains(className),
        `${name} carries .${className} (${label})`,
      );
      assert.match(rule, fixed, `.${className} fixes ${name}`);
    }
  };
  const controls = () => ({
    'select-box': f.byAction('select-box'),
    'use-view': f.byAction('use-view'),
    clear: f.byAction('clear'),
    notice: f.byId('ri-notice'),
    'zoom-in': f.byId('ri-zoom-in'),
    strip: f.strip,
    hint: f.byId('ri-hint'),
    'mode-image': f.root.find(
      (node) =>
        node.classList.contains('ri-mode-btn') && node.dataset.mode === 'image',
    ),
    'mode-basemap': f.root.find(
      (node) =>
        node.classList.contains('ri-mode-btn') &&
        node.dataset.mode === 'basemap',
    ),
    'mode-ab': f.root.find(
      (node) =>
        node.classList.contains('ri-mode-btn') && node.dataset.mode === 'ab',
    ),
    'row-a': f.byId('ri-slot-a'),
    'row-b': f.byId('ri-slot-b'),
    'unpin-a': f.byId('ri-unpin-a'),
    'unpin-b': f.byId('ri-unpin-b'),
    opacity: f.byId('ri-opacity'),
    swap: f.byId('ri-swap'),
    'export-a': f.byAction('export-a'),
    'export-b': f.byAction('export-b'),
    details: f
      .byId('ri-details')
      .find((node) => node.classList.contains('rail-card-header')),
  });
  /** Tag and index from the root down, plus every hidden flag on the way. */
  const layout = () => {
    const out = {};
    for (const [name, node] of Object.entries(controls())) {
      assert.ok(node, name);
      const path = [];
      for (let at = node; at && at !== f.root; at = at.parentNode) {
        assert.equal(at.hidden, false, `${name} is never hidden`);
        path.unshift(`${at.tagName}${[...at.parentNode.children].indexOf(at)}`);
      }
      out[name] = path.join('/');
    }
    return out;
  };
  const baseline = layout();
  assertFixedHeights('built');
  const states = [];
  const record = (label) => {
    assert.deepEqual(layout(), baseline, label);
    assertFixedHeights(label);
    states.push(label);
  };
  f.layer.enable();
  record('enabled, no box');
  f.layer.setBox(BOX);
  record('searching');
  f.catalog.resolveLast();
  await settle();
  await f.settleLease();
  record('preview');
  f.chip(S18, 'a').click();
  record('pinned');
  f.byId('ri-opacity').value = '40';
  f.byId('ri-opacity').dispatch('input');
  record('opacity');
  f.root
    .find(
      (node) =>
        node.classList.contains('ri-mode-btn') &&
        node.dataset.mode === 'basemap',
    )
    .click();
  record('vs basemap');
  f.root
    .find(
      (node) =>
        node.classList.contains('ri-mode-btn') && node.dataset.mode === 'ab',
    )
    .click();
  f.chip(L16, 'b').click();
  record('A / B');
  f.byId('ri-swap').click();
  record('swapped');
  f.byId('ri-unpin-b').click();
  record('B unpinned');
  f.byId('ri-unpin-a').click();
  record('A unpinned');
  f.layer.setBox({ west: 0, south: 0, east: 20, north: 20 });
  record('refused');
  f.byAction('clear').click();
  record('cleared');
  assert.equal(states.length, 12);
});

test('cards carry thumbnail, date, sensor, cloud and START HERE, no PREVIEW flag; the chips follow the mode without moving', async (t) => {
  const f = fixture(t);
  await f.ready();
  f.thumbnails.setStatus(S18, 'present');
  f.layer.setVisibleRange(0, 3);
  f.layer.focus(1);
  const s18 = f.card(S18);
  assert.equal(f.part(s18, 'ri-card-date').textContent, 'Sep 18');
  assert.equal(f.part(s18, 'ri-card-sensor').textContent, 'S-2 · 30\u00a0m');
  assert.equal(
    f.part(s18, 'ri-card-sensor').title,
    'Sentinel-2 · 30\u00a0m',
    'the full name on hover',
  );
  assert.equal(f.part(s18, 'ri-card-cloud').textContent, '12% cloud');
  assert.equal(f.part(s18, 'ri-card-start').hidden, false);
  assert.match(f.part(s18, 'ri-card-start').title, /Newest low-cloud day/);
  // Previewed: the card's outline says so; START HERE is its only badge.
  assert.equal(s18.classList.contains('preview'), true);
  assert.equal(f.part(s18, 'ri-card-flag').hidden, true, 'no PREVIEW flag');
  assert.equal(
    f.part(f.card(V21), 'ri-card-cloud').textContent,
    'cloud unknown',
  );
  assert.equal(f.part(f.card(V21), 'ri-thumb-text').textContent, 'Checking');
  assert.equal(
    f.part(f.card(V21), 'ri-card-sensor').textContent,
    'Daily overview · 250\u00a0m',
  );
  assert.equal(
    f.part(f.card(L16), 'ri-card-sensor').textContent,
    'L8/9 · 30\u00a0m',
  );
  // IMAGE: one SHOW chip; the B chip keeps its box but is invisible.
  const [a, b] = [f.chip(S18, 'a'), f.chip(S18, 'b')];
  assert.deepEqual(
    [
      a.textContent,
      a.getAttribute('aria-pressed'),
      b.classList.contains('is-reserved'),
      b.disabled,
    ],
    ['Show', 'false', true, true],
  );
  assert.equal(a.getAttribute('aria-label'), 'Show Sep 18');
  a.click();
  assert.equal(a.getAttribute('aria-pressed'), 'true');
  assert.equal(a.classList.contains('active'), true);
  assert.equal(
    f.part(s18, 'ri-card-flag').hidden,
    true,
    'pinned, not previewed',
  );
  assert.match(
    f.part(s18, 'ri-card-open').getAttribute('aria-label'),
    /· shown$/,
  );
  // A / B: the same chip slots, relabelled.
  f.root
    .find(
      (node) =>
        node.classList.contains('ri-mode-btn') && node.dataset.mode === 'ab',
    )
    .click();
  assert.deepEqual(
    [
      a.textContent,
      b.textContent,
      b.classList.contains('is-reserved'),
      b.disabled,
    ],
    ['A', 'B', false, false],
  );
  assert.equal([...a.parentNode.children].indexOf(a), 0);
  assert.equal(b.getAttribute('aria-label'), 'Pin Sep 18 as B');
  // A day is one slot only: B moves it.
  b.click();
  assert.deepEqual(
    [a.getAttribute('aria-pressed'), b.getAttribute('aria-pressed')],
    ['false', 'true'],
  );
  // An empty day cannot be pinned.
  f.thumbnails.probe(V21, 'empty');
  f.layer.setShowUnavailable(true);
  assert.equal(f.chip(V21, 'a').disabled, true);
  assert.equal(f.part(f.card(V21), 'ri-card-cloud').textContent, 'no imagery');
});

async function startDayStep(t) {
  const steps = layerGuide(
    { id: 'recent-imagery', shown: 'Recent Imagery' },
    () => true,
    { readAltitude: () => 0 },
  );
  const day = steps.at(-1);
  t.after(startGuide([day], { title: 'Recent Imagery' }));
  await settle();
  return {
    assertWaiting() {
      assert.match(
        document.querySelector('.gev-guide-text')?.textContent ?? '',
        /Pick a day/,
      );
      assert.equal(day.done(), false);
    },
    waitForEnd() {
      assert.equal(day.done(), true);
      return until(() => !document.querySelector('.gev-guide'));
    },
  };
}

test('the day step waits through an existing START HERE preview until another day is picked', async (t) => {
  const f = fixture(t);
  await f.ready();
  assert.ok(f.card(S18).classList.contains('preview'));
  const guide = await startDayStep(t);
  guide.assertWaiting();
  f.open(L16);
  assert.equal(f.snap().pins.a.key, L16);
  await guide.waitForEnd();
});

test('a late automatic preview keeps the day step open until the user pins it', async (t) => {
  const f = fixture(t);
  f.layer.setSources({ hls: false });
  await f.ready();
  assert.equal(f.snap().preview.key, null);
  const guide = await startDayStep(t);
  f.thumbnails.probe(V21, 'present');
  assert.ok(f.card(V21).classList.contains('preview'));
  guide.assertWaiting();
  f.key('s');
  assert.ok(f.chip(V21, 'a').classList.contains('active'));
  await guide.waitForEnd();
});

test('with an existing pin the day step waits for another day to be shown', async (t) => {
  const f = fixture(t);
  await f.ready();
  f.chip(S18, 'a').click();
  assert.ok(f.chip(S18, 'a').classList.contains('active'));
  const guide = await startDayStep(t);
  guide.assertWaiting();
  f.open(L16);
  assert.equal(f.snap().pins.a.key, L16);
  await guide.waitForEnd();
});

test('with an existing pin, a day clicked while being checked ends the day step once it shows as A', async (t) => {
  const f = fixture(t);
  await f.ready();
  f.chip(S18, 'a').click();
  const guide = await startDayStep(t);
  // Not yet known to have imagery: previewed until its check lands.
  f.open(V21);
  assert.equal(f.snap().pins.a.key, S18);
  guide.assertWaiting();
  f.thumbnails.probe(V21, 'present');
  assert.equal(f.snap().pins.a.key, V21);
  await guide.waitForEnd();
});

test('a day pinned before its check lands keeps the day step open until its image shows', async (t) => {
  const f = fixture(t);
  await f.ready();
  const guide = await startDayStep(t);
  f.chip(V21, 'a').click();
  assert.equal(f.snap().pins.a.key, V21);
  assert.equal(f.snap().shown.a, null);
  guide.assertWaiting();
  f.thumbnails.probe(V21, 'present');
  assert.equal(f.snap().shown.a, V21);
  await guide.waitForEnd();
});

test('the day step follows an arrow-key pick once its preview arrives', async (t) => {
  const f = fixture(t);
  await f.ready();
  const guide = await startDayStep(t);
  f.key('Home');
  assert.equal(f.snap().preview.pending, V21);
  guide.assertWaiting();
  f.thumbnails.probe(V21, 'present');
  await guide.waitForEnd();
});

test('a pending day pick from a previous search cannot finish the day step', async (t) => {
  const f = fixture(t);
  f.layer.setSources({ hls: false });
  await f.ready();
  const guide = await startDayStep(t);
  f.key('ArrowDown');
  f.key('Home');
  assert.equal(f.snap().preview.pending, V21);
  f.layer.setBox({ ...BOX, west: BOX.west - 0.1 });
  f.catalog.resolveLast();
  await settle();
  f.thumbnails.probe(V21, 'present');
  assert.ok(f.card(V21).classList.contains('preview'));
  guide.assertWaiting();
  f.open(V21);
  await guide.waitForEnd();
});

const imagerySteps = () =>
  layerGuide({ id: 'recent-imagery', shown: 'Recent Imagery' }, () => true, {
    readAltitude: () => 0,
  });

test('with the first day shown, the day step points at another day’s tile', async (t) => {
  const f = fixture(t);
  await f.ready();
  f.thumbnails.probe(V21, 'present');
  f.chip(V21, 'a').click();
  assert.equal(f.cards()[0].dataset.key, V21);
  assert.ok(f.chip(V21, 'a').classList.contains('active'));
  const [target] = imagerySteps().at(-1).targets();
  const key = target.closest('.ri-card').dataset.key;
  assert.notEqual(key, V21);
  // Outside A / B the tile shows the day as A.
  assert.ok(target.matches('.ri-card-open'));
  assert.equal(f.chip(key, 'a').disabled, false);
});

test('in A / B with both days pinned, the day step points at a third day', async (t) => {
  const f = fixture(t);
  await f.ready();
  for (const key of [V21, S18, L16]) f.thumbnails.probe(key, 'present');
  f.layer.setMode('ab');
  f.chip(V21, 'b').click();
  f.chip(L16, 'a').click();
  await settle();
  assert.deepEqual([f.snap().pins.a.key, f.snap().pins.b.key], [L16, V21]);
  assert.equal(f.cards()[0].dataset.key, V21);
  const [target] = imagerySteps().at(-1).targets();
  assert.equal(target.closest('.ri-card').dataset.key, S18);
  assert.equal(target.dataset.slot, 'a');
});

test('the selection bar reads the mode, both rows and a preview, with × reserved when empty', async (t) => {
  const f = fixture(t);
  await f.ready();
  const modes = f.root.findAll((node) =>
    node.classList.contains('ri-mode-btn'),
  );
  assert.deepEqual(
    modes.map((node) => [
      node.textContent,
      node.getAttribute('role'),
      node.getAttribute('aria-checked'),
    ]),
    [
      ['Image', 'radio', 'true'],
      ['Vs basemap', 'radio', 'false'],
      ['A / B', 'radio', 'false'],
    ],
  );
  assert.equal(
    rowText(f, 'a'),
    'IMAGE | Sep 18 · Sentinel-2 · 30\u00a0m · preview',
  );
  assert.equal(f.byId('ri-slot-a').dataset.state, 'preview');
  assert.equal(rowText(f, 'b'), 'VS | Basemap');
  assert.equal(f.byId('ri-slot-b').classList.contains('lit'), false, 'dimmed');
  const unpinA = f.byId('ri-unpin-a');
  assert.deepEqual(
    [
      unpinA.disabled,
      unpinA.classList.contains('is-reserved'),
      unpinA.textContent,
    ],
    [true, true, 'close'],
  );
  f.key('s');
  assert.equal(rowText(f, 'a'), 'IMAGE | Sep 18 · Sentinel-2 · 30\u00a0m');
  assert.equal(f.byId('ri-slot-a').dataset.state, 'pinned');
  assert.equal(unpinA.disabled, false);
  assert.equal(unpinA.getAttribute('aria-label'), 'Unpin the image');
  modes[1].click();
  assert.equal(f.snap().mode, 'basemap');
  assert.equal(modes[1].getAttribute('aria-checked'), 'true');
  assert.equal(f.byId('ri-slot-b').classList.contains('lit'), true, 'lit');
  modes[2].click();
  assert.equal(rowText(f, 'a'), 'A | Sep 18 · Sentinel-2 · 30\u00a0m');
  assert.equal(rowText(f, 'b'), 'B | Not set');
  assert.equal(f.byId('ri-slot-b').dataset.state, 'empty');
  assert.equal(f.byId('ri-unpin-b').classList.contains('is-reserved'), true);
  f.chip(L16, 'b').click();
  assert.equal(rowText(f, 'b'), 'B | Sep 16 · Landsat 8/9 · 30\u00a0m');
  f.byId('ri-unpin-b').click();
  assert.equal(f.snap().pins.b.key, null);
  unpinA.click();
  assert.equal(f.snap().pins.a.key, null);
  assert.equal(f.renderer.ownedCount(), 0, 'unpinning drops the layer');
  // Mode keys move the radio selection.
  f.byId('ri-mode').dispatch('keydown', { key: 'ArrowRight' });
  assert.equal(f.snap().mode, 'image');
});

test('row keys: arrows preview after the debounce and move focus to that row, S / A / B pin, repeats are ignored', async (t) => {
  const f = fixture(t);
  await f.ready();
  assert.equal(f.strip.getAttribute('aria-keyshortcuts'), 'A S');
  f.key('ArrowDown');
  assert.equal(f.snap().focus.key, L16);
  await nextTick();
  assertSameNode(document.activeElement, f.part(f.card(L16), 'ri-card-open'));
  f.timers.flush();
  assert.equal(f.snap().preview.key, L16);
  f.key('Home');
  assert.equal(f.snap().focus.key, V21);
  f.key('End');
  assert.equal(f.snap().focus.index, 3);
  f.key('ArrowLeft');
  f.timers.flush();
  f.key('a', { repeat: true });
  assert.equal(f.snap().pins.a.key, null, 'key repeat never pins');
  f.key('b');
  assert.equal(f.snap().pins.b.key, null, 'no B outside A / B');
  f.key('A');
  assert.equal(f.snap().pins.a.key, L16);
  f.key('a');
  assert.equal(f.snap().pins.a.key, null, 'A again unpins');
  f.layer.setMode('ab');
  assert.equal(f.strip.getAttribute('aria-keyshortcuts'), 'A B');
  f.key('a');
  f.key('ArrowLeft');
  f.key('b');
  assert.deepEqual([f.snap().pins.a.key, f.snap().pins.b.key], [L16, S18]);
  f.key('a', { metaKey: true });
  assert.equal(f.snap().pins.a.key, L16, 'modified keys are not ours');
});

test('a focused day found empty hands focus to the row in its place, and day keys still work there', async (t) => {
  const f = fixture(t);
  await f.ready();
  f.part(f.card(V21), 'ri-card-open').focus();
  f.thumbnails.probe(V21, 'empty');
  await nextTick();
  await nextTick();
  const open = document.activeElement;
  assertSameNode(open, f.part(f.card(S18), 'ri-card-open'));
  assert.equal(open.tagName, 'BUTTON');
  f.layer.clearPreview();
  assert.equal(f.snap().preview.key, null);
  assert.equal(
    open.dispatch('keydown', { key: 'Enter' }).defaultPrevented,
    false,
  );
  // happy-dom leaves native Enter activation to the browser.
  open.click();
  assert.equal(f.snap().pins.a.key, S18, 'its tile shows the day');
  const before = f.snap().focus.key;
  open.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
  );
  assert.notEqual(f.snap().focus.key, before, 'ArrowDown moves on from it');
});

test('clicks: a tile shows its day, a chip pins, SELECT BOX toggles the tool, USE VIEW and CLEAR drive the layer', async (t) => {
  const f = fixture(t);
  await f.ready();
  f.open(L16);
  assert.equal(f.snap().pins.a.key, L16);
  f.chip(S18, 'a').click();
  assert.equal(f.snap().pins.a.key, S18);
  const selectBox = f.byAction('select-box');
  selectBox.click();
  assert.deepEqual(f.tool.calls, ['start']);
  assert.equal(selectBox.getAttribute('aria-pressed'), 'true');
  selectBox.click();
  assert.deepEqual(f.tool.calls, ['start', 'cancel:toggle']);
  assert.equal(selectBox.getAttribute('aria-pressed'), 'false');
  f.byAction('use-view').click();
  assert.equal(
    f.snap().boxError,
    'Point the camera at the ground to use the view',
  );
  assert.equal(f.byAction('clear').disabled, false);
  f.byAction('clear').click();
  assert.equal(f.snap().box, null);
  assert.equal(f.byAction('clear').disabled, true);
});

test('with no box the list offers to draw one: the action starts the box tool, and the passes then list newest first with the count', async (t) => {
  const f = fixture(t);
  f.layer.enable();
  const draw = () => f.byId('ri-draw-area');
  assert.equal(draw().textContent, 'Draw an area to see recent passes ›');
  assertSameNode(draw().closest('.ri-strip'), f.strip, 'the empty list');
  assert.equal(f.strip.hasAttribute('aria-keyshortcuts'), false);
  assert.deepEqual(
    f.presence(),
    { count: null, reason: 'no area' },
    'no passes before a box, and the tab says why',
  );
  // Enter on the action is the button's own; the readout leaves it alone.
  assert.equal(
    draw().dispatch('keydown', { key: 'Enter' }).defaultPrevented,
    false,
  );
  draw().click();
  assert.deepEqual(f.tool.calls, ['start']);
  assert.equal(draw(), null);
  assert.equal(
    f.strip.find((node) => node.classList.contains('context-list-card__state'))
      .textContent,
    'Drag a box on the map (Esc cancels)',
  );
  f.tool.cancel('escape');
  assert.notEqual(draw(), null, 'a cancelled draw offers the action again');
  await f.ready();
  assert.equal(draw(), null);
  const cards = f.cards();
  const days = f.snap().candidates.map((candidate) => candidate.day);
  assert.deepEqual(
    days,
    [...days].sort((a, b) => b.localeCompare(a)),
    'newest first',
  );
  assert.deepEqual(
    cards.map((node) => node.dataset.key),
    f.snap().candidates.map((candidate) => candidate.key),
  );
  for (const node of cards) {
    assert.ok(f.part(node, 'ri-card-date').textContent);
    assert.match(f.part(node, 'ri-card-cloud').textContent, /cloud/);
  }
  assert.deepEqual(f.presence(), { count: cards.length }, 'one per pass');
  // A pass's tile shows that pass.
  f.open(L16);
  assert.equal(f.snap().pins.a.key, L16);
  // Clearing the box brings the action back.
  f.byAction('clear').click();
  assert.notEqual(draw(), null);
  assert.deepEqual(f.presence(), { count: null, reason: 'no area' });
});

test("Escape clears the preview first, then cancels the box tool, then is not the readout's", async (t) => {
  const f = fixture(t);
  await f.ready();
  f.tool.start();
  f.key('Escape');
  assert.equal(f.snap().preview.key, null);
  assert.equal(f.tool.isActive(), true);
  f.key('Escape');
  assert.equal(f.tool.isActive(), false);
  assert.equal(f.key('Escape').defaultPrevented, false);
  // From elsewhere in the panel Escape only acts when there is something to undo.
  f.layer.preview(L16);
  const escape = f.byId('ri-opacity').dispatch('keydown', { key: 'Escape' });
  assert.equal(escape.defaultPrevented, true);
  assert.equal(f.snap().preview.key, null);
  const idle = f.byId('ri-opacity').dispatch('keydown', { key: 'Escape' });
  assert.equal(idle.defaultPrevented, false);
});

test('the readout owns Escape only while it has a preview or the box tool to undo, and leaves one an outer handler took', async (t) => {
  const f = fixture(t);
  await f.ready();
  const owns = () => f.root.hasAttribute('data-owns-escape');
  f.key('Escape');
  assert.equal(owns(), false, 'idle');
  f.tool.start();
  assert.equal(owns(), true, 'drawing a box');
  // Taken on the way down (Context's capture handler): the readout does nothing.
  const taken = new Event('keydown', { bubbles: true, cancelable: true });
  Object.defineProperty(taken, 'key', { value: 'Escape' });
  taken.preventDefault();
  f.strip.dispatchEvent(taken);
  assert.equal(f.tool.isActive(), true, 'the tool stays');
  f.key('Escape');
  assert.equal(f.tool.isActive(), false);
  assert.equal(owns(), false);
  f.layer.preview(L16);
  assert.equal(owns(), true, 'previewing a day');
});

test('without place controls the Esri notes name Remove, which a run has, not CLEAR', async (t) => {
  const controller = fakeController();
  let active = 'photoreal';
  controller.getActiveId = () => active;
  const f = fixture(t, { controller, placeControls: false });
  const noticeText = f.byId('ri-notice-text');
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.resolveLast();
  await settle();
  // A swipe borrows Esri; IMAGE drapes on Google 3D.
  f.layer.setMode('basemap');
  await settle();
  active = 'esri-imagery';
  controller.lease.settle({ status: 'ready', activeId: active });
  await settle();
  assert.equal(
    noticeText.textContent,
    'Imagery on Esri · Google 3D returns on Remove',
  );
});

test('the notice line shows the refusal, then errors, then CLEAR, then the Esri note; the hint names the next step and that SWAP trades the sides', async (t) => {
  const controller = fakeController();
  let active = 'photoreal';
  controller.getActiveId = () => active;
  const f = fixture(t, { controller });
  const notice = f.byId('ri-notice');
  const noticeText = f.byId('ri-notice-text');
  const hint = f.byId('ri-hint');
  f.layer.enable();
  assert.equal(noticeText.textContent, '');
  assert.equal(
    hint.textContent,
    'Pick an area: Edit ▸ Runs on',
    'names only controls that exist',
  );
  f.layer.setBox(BOX);
  assert.equal(hint.textContent, 'Searching the last 30 days');
  f.catalog.resolveLast();
  await settle();
  assert.equal(hint.textContent, '← → preview · S shows the focused day');
  // IMAGE drapes on Google 3D; a swipe borrows Esri, and IMAGE hands it back.
  controller.lease.settle({ status: 'ready', activeId: active });
  await settle();
  assert.equal(noticeText.textContent, '');
  f.layer.setMode('basemap');
  await settle();
  active = 'esri-imagery';
  controller.lease.settle({ status: 'ready', activeId: active });
  await settle();
  assert.equal(
    noticeText.textContent,
    'Imagery on Esri · Google 3D returns when cleared',
  );
  assert.equal(notice.classList.contains('info'), true);
  f.layer.setMode('image');
  await settle();
  assert.equal(noticeText.textContent, '');
  f.layer.setBox({ west: 0, south: 0, east: 20, north: 20 });
  assert.equal(
    noticeText.textContent,
    'Box is 2,226\u00a0km wide · limit 1,000\u00a0km',
  );
  assert.equal(notice.classList.contains('warn'), true);
  assert.equal(hint.textContent, 'Zoom in or draw a smaller box');
  f.layer.setBox(BOX);
  f.chip(S18, 'a').click();
  assert.equal(hint.textContent, 'S on another day replaces it · × unpins');
  f.layer.setMode('basemap');
  assert.equal(hint.textContent, 'Drag the divider · Swap trades sides');
  f.layer.setMode('ab');
  assert.equal(hint.textContent, '← → preview the other side · A or B pins it');
  f.chip(L16, 'b').click();
  assert.equal(hint.textContent, 'Drag the divider · Swap trades sides');
  f.layer.setAssignment('b', null);
  f.layer.setAssignment('a', null);
  assert.equal(hint.textContent, '← → preview · A or B pins the focused day');
  f.byAction('clear').click();
  assert.equal(noticeText.textContent, 'Box and images cleared');
  assert.equal(notice.classList.contains('info'), true);
});

test('an oversized box offers ZOOM IN in a fixed slot at the end of the notice line; it asks the layer to fit', async (t) => {
  const f = fixture(t);
  const flights = [];
  f.viewer.scene.canvas.clientHeight = 500;
  f.viewer.scene.ellipsoid = Cesium.Ellipsoid.WGS84;
  Object.assign(f.viewer.camera, {
    frustum: { fovy: 2 * Math.atan(Math.tan(Math.PI / 6) / 2) },
    flyTo: (options) => flights.push(options),
  });
  const notice = f.byId('ri-notice');
  const zoom = f.byId('ri-zoom-in');
  assert.equal(zoom.tagName, 'BUTTON');
  assert.equal(zoom.textContent, 'Zoom in');
  assert.equal([...notice.children].at(-1), zoom, 'the right end of the line');
  const reserved = () => [
    zoom.classList.contains('is-reserved'),
    zoom.disabled,
    zoom.getAttribute('aria-hidden'),
    notice.classList.contains('has-action'),
  ];
  await f.ready();
  assert.deepEqual(reserved(), [true, true, 'true', false]);
  zoom.click();
  assert.equal(flights.length, 0);
  f.layer.setBox({ west: 0, south: 0, east: 20, north: 20 });
  assert.deepEqual(reserved(), [false, false, 'false', true]);
  assert.equal(
    f.byId('ri-notice-text').textContent,
    'Box is 2,226\u00a0km wide · limit 1,000\u00a0km',
  );
  assert.equal(f.byId('ri-hint').textContent, 'Zoom in or draw a smaller box');
  assert.equal(zoom.title, 'Fly in until the view fits the 1,000 km limit');
  zoom.click();
  assert.equal(flights.length, 1);
  assert.ok(
    Math.abs(
      Cesium.Ellipsoid.WGS84.cartesianToCartographic(flights[0].destination)
        .height -
        400_000 / (2 * Math.tan(Math.PI / 6)),
    ) < 1e-6,
  );
  // Another refusal has nothing to fit; a box that succeeds hides it again.
  f.layer.reportBoxRefusal('Select one side of the dateline');
  assert.deepEqual(reserved(), [true, true, 'true', false]);
  f.layer.setBox({ west: 0, south: 0, east: 20, north: 20 });
  f.layer.setBox(BOX);
  assert.deepEqual(reserved(), [true, true, 'true', false]);
});

test('the divider exists only while a swipe is live, labelled A / B or IMAGE / BASEMAP; SWAP trades its sides and Space does nothing', async (t) => {
  const f = fixture(t);
  const swap = f.byId('ri-swap');
  const swapState = () => [
    swap.disabled,
    swap.classList.contains('is-reserved'),
    swap.getAttribute('aria-hidden'),
    swap.getAttribute('aria-pressed'),
  ];
  const labels = () => {
    const { beforeLabel, afterLabel } = f.splits.at(-1).options;
    return [beforeLabel, afterLabel];
  };
  const directions = () => {
    const owned = f.renderer.getOwned();
    return [owned.a?.splitDirection, owned.b?.splitDirection];
  };
  assert.equal(swap.tagName, 'BUTTON');
  assert.equal(swap.textContent, 'Swap');
  assertSameNode(swap.parentNode, f.byId('ri-controls'));
  await f.ready();
  await f.settleLease();
  assert.equal(f.splits.length, 0, 'one image, no divider');
  assert.deepEqual(swapState(), [true, true, 'true', 'false']);
  swap.click();
  assert.equal(f.snap().swapped, false, 'no swipe, nothing to swap');
  f.layer.setMode('basemap');
  // The swipe takes its own lease once IMAGE's is handed back.
  await settle();
  await f.settleLease();
  assert.equal(f.splits.length, 1);
  assert.deepEqual(labels(), ['IMAGE', 'BASEMAP']);
  assert.equal(f.splits[0].options.id, 'recent-imagery-split-line');
  // The divider moves the globe's split, through the renderer's globe port.
  f.splits[0].options.scene.splitPosition = 0.3;
  assert.equal(f.globe.imagery.getSplit(), 0.3);
  assert.deepEqual(swapState(), [false, false, 'false', 'false']);
  assert.deepEqual(directions(), ['left', undefined]);
  // VS BASEMAP: SWAP puts the image right of the basemap, and back.
  swap.click();
  assert.equal(f.snap().swapped, true);
  assert.deepEqual(labels(), ['BASEMAP', 'IMAGE']);
  assert.deepEqual(directions(), ['right', undefined]);
  assert.deepEqual(swapState(), [false, false, 'false', 'true']);
  swap.click();
  assert.deepEqual(labels(), ['IMAGE', 'BASEMAP']);
  assert.deepEqual(directions(), ['left', undefined]);
  f.layer.setMode('ab');
  f.layer.setAssignment('a', S18);
  f.layer.setAssignment('b', L16);
  assert.equal(f.splits[0].destroyed, true);
  const split = f.splits.at(-1);
  assert.deepEqual(
    [split.options.beforeLabel, split.options.afterLabel],
    ['A', 'B'],
  );
  assert.equal(
    split.options.afterTitle,
    'Landsat 8/9 · 30\u00a0m · 2026-09-16',
  );
  split.options.onChange(0.3);
  assert.equal(f.snap().split, 0.3);
  assert.deepEqual(directions(), ['left', 'right']);
  // Space is push-to-talk: the panel never takes it.
  for (const target of [f.strip, f.byId('ri-opacity'), f.root]) {
    const space = target.dispatch('keydown', { key: ' ' });
    assert.equal(space.defaultPrevented, false);
  }
  assert.equal(f.splits.at(-1), split, 'the divider is untouched');
  assert.equal(f.snap().swapped, false);
  // SWAP: A moves right and B left, the labels follow; the divider stays.
  swap.click();
  assert.equal(split.destroyed, true);
  assert.deepEqual(labels(), ['B', 'A']);
  assert.equal(
    f.splits.at(-1).options.beforeTitle,
    'Landsat 8/9 · 30\u00a0m · 2026-09-16',
  );
  assert.equal(f.splits.at(-1).options.initialValue, 0.3);
  assert.deepEqual(directions(), ['right', 'left']);
  assert.equal(swap.getAttribute('aria-pressed'), 'true');
  assert.equal(f.layer.getParams().swapped, undefined, 'not in the link');
  // Again restores.
  swap.click();
  assert.deepEqual(labels(), ['A', 'B']);
  assert.deepEqual(directions(), ['left', 'right']);
  assert.equal(swap.getAttribute('aria-pressed'), 'false');
  // Unpinning B ends the swipe and SWAP goes back to its reserved slot.
  f.byId('ri-unpin-b').click();
  assert.equal(f.splits.at(-1).destroyed, true);
  assert.deepEqual(swapState(), [true, true, 'true', 'false']);
});

test('opacity drives both images; EXPORT downloads the pin or the preview and EXPORT B only exists in A / B', async (t) => {
  const f = fixture(t);
  await f.ready();
  const exportA = f.byAction('export-a');
  const exportB = f.byAction('export-b');
  assert.deepEqual(
    [
      exportA.textContent,
      exportA.disabled,
      exportB.classList.contains('is-reserved'),
      exportB.disabled,
    ],
    ['Export', false, true, true],
  );
  f.byId('ri-opacity').value = '40';
  f.byId('ri-opacity').dispatch('input');
  assert.equal(f.snap().alpha, 0.4);
  assert.equal(
    f.part(f.byId('ri-controls'), 'ri-opacity-value').textContent,
    '40%',
  );
  assert.equal(await f.readout.exportImage('a'), true);
  assert.match(f.fetches[0], /LAYERS=HLS_S30_Nadir_BRDF_Adjusted_Reflectance/);
  assert.match(f.fetches[0], /WIDTH=1024/);
  assert.deepEqual(f.urls, {
    created: ['blob:export'],
    revoked: ['blob:export'],
  });
  assert.equal(await f.readout.exportImage('b'), false, 'no B outside A / B');
  // A wide box exports wide: the longer side at the limit, degrees kept.
  f.layer.setBox({ ...BOX, east: -97.6 });
  f.catalog.resolveLast();
  await settle();
  assert.equal(await f.readout.exportImage('a'), true);
  assert.match(f.fetches.at(-1), /WIDTH=1024&HEIGHT=512/);
  // A dateline box is drawn on the map, but Worldview rejects a crossing BBOX.
  const before = f.fetches.length;
  f.layer.setBox({ west: 179, south: 0, east: -179, north: 1 });
  f.catalog.resolveLast();
  await settle();
  assert.notEqual(
    f.byId('ri-notice-text').textContent,
    'Select one side of the dateline',
    'the drawn box is not a warning until an export is tried',
  );
  const crossingExport = f.byAction('export-a');
  assert.equal(crossingExport.disabled, true, 'EXPORT is off up front');
  assert.equal(crossingExport.title, 'Select one side of the dateline');
  assert.equal(await f.readout.exportImage('a'), false);
  assert.equal(
    f.byId('ri-notice-text').textContent,
    'Export failed · A snapshot cannot cross the dateline',
  );
  assert.equal(
    f.fetches.length,
    before,
    'export does not request a crossing BBOX',
  );
  f.layer.setMode('ab');
  assert.deepEqual(
    [
      exportA.textContent,
      exportB.textContent,
      exportB.classList.contains('is-reserved'),
    ],
    ['Export A', 'Export B', false],
  );
  // A retained export after teardown neither fetches nor mounts again.
  const fetched = f.fetches.length;
  const container = f.strip.closest('.recent-imagery-readout').parentElement;
  f.readout.destroy();
  assert.equal(await f.readout.exportImage('a'), false);
  assert.equal(f.fetches.length, fetched);
  assertSameNode(container.querySelector('.recent-imagery-readout'), null);
});

test('the export notice reports a failed imagery download', async (t) => {
  const failing = fixture(t, {
    fetchImpl: async () => response({ ok: false, status: 503 }),
  });
  await failing.ready();
  assert.equal(await failing.readout.exportImage('a'), false);
  assert.equal(
    failing.byId('ri-notice-text').textContent,
    'Export failed · HTTP 503',
  );
});

test('DETAILS is a collapsed rail card holding every note, and the empty-days toggle', async (t) => {
  const f = fixture(t);
  await f.ready();
  const header = f
    .byId('ri-details')
    .find((node) => node.classList.contains('rail-card-header'));
  const article = header.parentNode;
  assert.equal(article.dataset.open, 'false');
  assert.equal(header.getAttribute('aria-expanded'), 'false');
  header.click();
  assert.equal(article.dataset.open, 'true');
  const text = f.byId('ri-details').textContent;
  assert.match(text, /Box \d+\.\d × \d+\.\d km/);
  assert.match(text, /Sep 18, 2026 17:12Z/);
  assert.match(text, /Acquired 17:12Z–17:14Z · Coverage full/);
  assert.match(text, /S30-2026-09-18 · 17:12Z · 12% cloud/);
  assert.match(text, /START HERE · newest clear day/);
  assert.match(
    text,
    /Daily overview for today may still be empty until the pass/,
  );
  assert.match(text, /Daily overview shows little detail in a box this small/);
  assert.doesNotMatch(text, /NASA GIBS/, 'credits are under All sources');
  const toggle = f.byAction('toggle-empty');
  assert.equal(toggle.disabled, true, 'nothing hidden yet');
  f.thumbnails.probe(L16, 'empty');
  assert.equal(toggle.textContent, 'Show empty days · 1');
  toggle.click();
  assert.equal(f.snap().showUnavailable, true);
  assert.equal(toggle.textContent, 'Hide empty days');
  header.click();
  assert.equal(article.dataset.open, 'false');
});

test('DETAILS shows partial coverage for a dateline day with one side empty, unknown when a side did not answer', async (t) => {
  const f = fixture(t);
  f.layer.enable();
  f.layer.setBox(FIJI_BOX);
  f.catalog.resolveLast();
  await settle();
  assert.match(f.byId('ri-details').textContent, /Coverage full/);
  const get = f.thumbnails.get;
  const [west, east] = nonCrossingBoxes(FIJI_BOX);
  f.thumbnails.get = (key) => ({
    ...get(key),
    availableBoxes: [west],
    emptyBoxes: [east],
  });
  f.thumbnails.probe(f.snap().focus.key, 'present');
  assert.match(f.byId('ri-details').textContent, /Coverage partial/);
  f.thumbnails.get = (key) => ({
    ...get(key),
    availableBoxes: [west],
    emptyBoxes: [],
  });
  f.thumbnails.probe(f.snap().focus.key, 'present');
  assert.match(f.byId('ri-details').textContent, /Coverage unknown/);
});

test('the body scroll position survives renders even when DOM mutations reset it', async (t) => {
  const f = fixture(t);
  await f.ready();
  f.body.scrollTop = 120;
  const list = f.strip.querySelector('ul');
  const insert = list.insertBefore.bind(list);
  list.insertBefore = (...args) => {
    f.body.scrollTop = 0;
    return insert(...args);
  };
  f.thumbnails.probe(L16, 'empty');
  f.layer.setShowUnavailable(true);
  assert.equal(f.body.scrollTop, 120);
});

test('opening DETAILS scrolls its card into view, and closing it does not scroll', async (t) => {
  const f = fixture(t);
  await f.ready();
  // The body is 100 px high and scrolled 40 px; the card opens 150 px down.
  f.body.scrollTop = 40;
  Object.defineProperty(f.body, 'clientHeight', { value: 100 });
  f.body.getBoundingClientRect = () => ({ top: 0 });
  const header = f
    .byId('ri-details')
    .find((node) => node.classList.contains('rail-card-header'));
  const card = header.parentNode;
  card.getBoundingClientRect = () => ({
    top: 150,
    height: card.dataset.open === 'true' ? 60 : 0,
  });
  header.click();
  assert.equal(card.dataset.open, 'true');
  assert.equal(f.body.scrollTop, 150);
  header.click();
  assert.equal(card.dataset.open, 'false');
  assert.equal(f.body.scrollTop, 150);
});

test('destroy returns every listener, the divider and the list tab', async (t) => {
  const f = fixture(t);
  await f.ready();
  await f.settleLease();
  f.layer.setMode('basemap');
  await settle();
  await f.settleLease();
  const split = f.splits.at(-1);
  f.readout.destroy();
  assert.equal(split.destroyed, true);
  assert.equal(f.root.listenerCount(), 0);
  assert.equal(f.strip.listenerCount(), 0);
  assertSameNode(f.root.parentNode, null);
  assert.equal(f.presence(), null, 'its tab goes with it');
  f.layer.setMode('ab');
  assert.equal(f.splits.length, 1, 'no renders after destroy');
  f.readout.destroy();
});

test('the Imagery list distinguishes both HLS catalogs failing from an empty search', async (t) => {
  const f = fixture(t);
  f.layer.setSources({ s2: false, hls: true, viirs: false });
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.searches.at(-1).resolve({
    candidates: [],
    errors: [
      { product: 'S30', message: 'offline' },
      { product: 'L30', message: 'offline' },
    ],
  });
  await settle();
  assert.equal(f.presence().count, null);
  assert.match(f.presence().reason, /Unavailable/i);
  assert.match(f.strip.textContent, /Unavailable/i);
  assert.match(f.byId('ri-notice-text').textContent, /catalog unavailable/i);
  assert.doesNotMatch(f.strip.textContent, /No imagery/);
  f.layer.setBox({ ...BOX, east: BOX.east + 0.1 });
  f.catalog.searches.at(-1).resolve({
    candidates: [],
    errors: [{ product: 'S30', message: 'offline' }],
  });
  await settle();
  assert.deepEqual(f.presence(), { count: 0 });
  assert.match(f.strip.textContent, /No imagery/);
});

test('keyboard navigation reveals the focused Imagery day', async (t) => {
  const f = fixture(t);
  await f.ready();
  const source = f.part(f.cards()[0], 'ri-card-open');
  const next = f.part(f.cards()[1], 'ri-card-open');
  let scrolled;
  next.scrollIntoView = (options) => {
    scrolled = options;
  };
  source.focus();
  source.dispatch('keydown', { key: 'ArrowDown' });
  await settle();
  assertSameNode(document.activeElement, next);
  assert.deepEqual(scrolled, { block: 'nearest', inline: 'nearest' });
});

test('a new Imagery box resets the page but refreshes for its current box keep it', async (t) => {
  const f = fixture(t);
  const days = Array.from({ length: 7 }, (_, i) =>
    candidate('S30', `2026-09-${21 - i}`),
  );
  const range = () =>
    f.strip.querySelector('[data-list-range]').textContent.trim();
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.resolveLast(days);
  await settle();
  f.strip.querySelector('[data-list-next]').click();
  await settle();
  assert.equal(range(), '7–7 of 7');
  f.layer.setAlpha(0.9);
  await settle();
  assert.equal(range(), '7–7 of 7');
  f.layer.setBox({ ...BOX, east: BOX.east + 0.1 });
  f.catalog.resolveLast(days);
  await settle();
  assert.equal(range(), '1–6 of 7');
  assert.equal(f.cards()[0].dataset.key, days[0].key);
});

const S2_28 = 'S2:2026-09-20';

test('a too-large box shows the narrow-the-box row and no S2 rows', async (t) => {
  const f = fixture(t);
  f.layer.enable();
  // About 330 km: inside the 1,000 km limit, over the 200 km 10 m limit.
  f.layer.setBox({ west: 0, south: 0, east: 3, north: 3 });
  f.catalog.resolveLast();
  await settle();
  assert.equal(f.snap().tenMetreAllowed, false);
  const rows = f.root.findAll((node) =>
    node.classList.contains('ri-narrow-row'),
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].textContent, 'Narrow the box to 200 km for 10 m');
  assert.equal(rows[0].getAttribute('aria-disabled'), 'true');
  assert.ok(!f.cards().some((node) => node.dataset.key.startsWith('S2:')));
  // The chip off, or a box within 200 km, removes it.
  f.layer.setSources({ s2: false });
  assert.equal(
    f.root.findAll((node) => node.classList.contains('ri-narrow-row')).length,
    0,
  );
  f.layer.setSources({ s2: true });
  f.layer.setBox(BOX);
  assert.equal(
    f.root.findAll((node) => node.classList.contains('ri-narrow-row')).length,
    0,
  );
});

test('the S2 row reads 10 m and its cloud', async (t) => {
  const f = fixture(t);
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.resolveLast([
    candidate('S2', '2026-09-20', 8),
    ...CANDIDATES_NO_VIIRS,
  ]);
  await settle();
  const row = f.card(S2_28);
  assert.match(row.querySelector('.ri-card-sensor').textContent, /S-2 · 10 m/);
  assert.equal(
    row.querySelector('.ri-card-cloud').textContent,
    '8% tile cloud',
  );
  assert.match(f.snap().readout, /Sentinel-⁠2 L2A · 10 m · 8% tile cloud$/);
});

const CANDIDATES_NO_VIIRS = [candidate('S30', '2026-09-18', 12)];

test('EXPORT of an S2 day downloads the worker PNG, named by its day, and keeps Worldview for HLS', async (t) => {
  const f = fixture(t);
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.resolveLast([
    candidate('S2', '2026-09-20', 8),
    ...CANDIDATES_NO_VIIRS,
  ]);
  await settle();
  const downloads = [];
  const click = globalThis.HTMLAnchorElement.prototype.click;
  globalThis.HTMLAnchorElement.prototype.click = function () {
    downloads.push({ name: this.download, href: this.href });
  };
  try {
    f.layer.setAssignment('a', S2_28);
    assert.equal(await f.readout.exportImage('a'), true);
    assert.deepEqual(f.fetches, [], 'no Worldview snapshot for S2');
    assert.equal(f.renderer.exports.length, 1);
    assert.equal(f.renderer.exports[0].candidate.key, S2_28);
    assert.deepEqual(downloads, [
      { name: 'recent-imagery-S2-2026-09-20.png', href: 'blob:export' },
    ]);
    assert.deepEqual(f.urls, {
      created: ['blob:export'],
      revoked: ['blob:export'],
    });
    // An HLS day still comes from Worldview.
    f.layer.setAssignment('a', 'S30:2026-09-18');
    assert.equal(await f.readout.exportImage('a'), true);
    assert.match(
      f.fetches[0],
      /LAYERS=HLS_S30_Nadir_BRDF_Adjusted_Reflectance/,
    );
    assert.equal(f.renderer.exports.length, 1);
    // A worker that drew nothing is a failed export.
    f.layer.setAssignment('a', S2_28);
    f.renderer.exportAnswer = { bytes: null, drawn: false };
    assert.equal(await f.readout.exportImage('a'), false);
    assert.equal(
      f.byId('ri-notice-text').textContent,
      'Export failed · No imagery in the box',
    );
  } finally {
    globalThis.HTMLAnchorElement.prototype.click = click;
  }
});

test('an S2 export in flight is cancelled when the panel goes', async (t) => {
  const f = fixture(t);
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.resolveLast([candidate('S2', '2026-09-20', 8)]);
  await settle();
  let signal = null;
  f.renderer.exportImage = (candidate, box, options) => {
    signal = options.signal;
    return new Promise((resolve, reject) =>
      signal.addEventListener('abort', () =>
        reject(new DOMException('aborted', 'AbortError')),
      ),
    );
  };
  const pending = f.readout.exportImage('a');
  await settle();
  assert.equal(signal.aborted, false);
  f.readout.destroy();
  assert.equal(signal.aborted, true);
  assert.equal(await pending, false);
});

test('with a too-large box and no days the list still says to narrow the box', async (t) => {
  const f = fixture(t);
  f.layer.enable();
  f.layer.setBox({ west: 0, south: 0, east: 3, north: 3 });
  f.catalog.resolveLast([]);
  await settle();
  assert.equal(f.cards().length, 0);
  const rows = f.root.findAll((node) =>
    node.classList.contains('ri-narrow-row'),
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].textContent, 'Narrow the box to 200 km for 10 m');
});

test('an S2-only empty box does not say Sources off', async (t) => {
  const f = fixture(t);
  f.layer.setParams({ detail: '10m' });
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.resolveLast([]);
  await settle();
  assert.match(f.strip.textContent, /No imagery/);
  assert.doesNotMatch(f.strip.textContent, /Sources off/);
});

test('the details list no credit lines: credits live under All sources and on the map', async (t) => {
  const f = fixture(t);
  f.layer.setParams({ detail: '10m' });
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.resolveLast([candidate('S2', '2026-09-20', 3)]);
  await settle();
  f.byId('ri-details')
    .find((n) => n.classList.contains('rail-card-header'))
    .click();
  const text = () => f.byId('ri-details').textContent;
  assert.doesNotMatch(text(), /Copernicus Sentinel data|NASA GIBS/);
  f.layer.setParams({ detail: '30m' });
  assert.doesNotMatch(text(), /Copernicus Sentinel data|NASA GIBS/);
  for (const id of ['credit', 'credit-s2'])
    assert.equal(Boolean(f.byId(id)), false, id);
});

test('START HERE credits 10 m only when it replaced a newer 30 m day', async (t) => {
  const f = fixture(t);
  f.layer.enable();
  f.layer.setBox(BOX);
  const details = () => {
    const header = f
      .byId('ri-details')
      .find((node) => node.classList.contains('rail-card-header'));
    if (header.parentNode.dataset.open !== 'true') header.click();
    return f.byId('ri-details').textContent;
  };
  // Clear sky decides: the newer HLS day is cloudy.
  f.catalog.resolveLast([
    candidate('S30', '2026-09-18', 90),
    candidate('S2', '2026-09-12', 5),
  ]);
  await settle();
  assert.equal(f.snap().recommended.key, 'S2:2026-09-12');
  assert.match(details(), /START HERE · newest clear day/);
  assert.doesNotMatch(details(), /10 m preferred/);
  // Both clear: the 10 m day one day older replaces the newer HLS day.
  f.layer.setBox({ ...BOX, west: -97.81 });
  f.catalog.resolveLast([
    candidate('S30', '2026-09-18', 5),
    candidate('S2', '2026-09-17', 5),
  ]);
  await settle();
  assert.equal(f.snap().recommended.key, 'S2:2026-09-17');
  assert.match(details(), /START HERE · 10 m preferred over a newer 30 m day/);
});

test('clicking the shown pass tile again keeps it shown', async (t) => {
  const f = fixture(t);
  await f.ready();
  f.thumbnails.setStatus(S18, 'present');
  f.layer.setVisibleRange(0, 3);
  f.part(f.card(S18), 'ri-card-open').click();
  assert.equal(f.snap().pins.a.key, S18, 'first click shows the pass');
  f.part(f.card(S18), 'ri-card-open').click();
  assert.equal(f.snap().pins.a.key, S18, 'second click keeps it shown');
});

test('in A / B a tile fills A, then B, so a satellite filter keeps both; with both full it previews', async (t) => {
  const f = fixture(t);
  await f.ready();
  for (const key of [V21, S18, L16]) f.thumbnails.setStatus(key, 'present');
  f.layer.setVisibleRange(0, 4);
  f.layer.setMode('ab');
  f.part(f.card(S18), 'ri-card-open').click();
  assert.equal(f.snap().pins.a?.key, S18, 'the first tile is A');
  f.part(f.card(L16), 'ri-card-open').click();
  assert.equal(f.snap().pins.b?.key, L16, 'the next is B');
  assert.equal(f.snap().pins.a?.key, S18);
  f.part(f.card(S18), 'ri-card-open').click();
  assert.deepEqual(
    [f.snap().pins.a?.key, f.snap().pins.b?.key],
    [S18, L16],
    'a pinned tile stays',
  );
  f.part(f.card(V21), 'ri-card-open').click();
  assert.deepEqual(
    [f.snap().pins.a?.key, f.snap().pins.b?.key],
    [S18, L16],
    'both full: the chips pick the side',
  );
});

test('a click on a day still being checked keeps the shown pass until that day proves to have imagery', async (t) => {
  const f = fixture(t);
  await f.ready();
  // VIIRS days have no catalog answer: their probe decides.
  const V15 = 'VIIRS:2026-09-15';
  f.thumbnails.setStatus(S18, 'present');
  f.layer.setVisibleRange(0, 4);
  f.part(f.card(S18), 'ri-card-open').click();
  assert.equal(f.snap().pins.a.key, S18);
  f.part(f.card(V21), 'ri-card-open').click();
  assert.equal(
    f.snap().pins.a.key,
    S18,
    'the shown pass stays while V21 is checked',
  );
  f.thumbnails.probe(V21, 'present');
  await settle();
  assert.equal(f.snap().pins.a.key, V21, 'V21 shows once it has imagery');
  f.part(f.card(V15), 'ri-card-open').click();
  assert.equal(f.snap().pins.a.key, V21);
  f.thumbnails.probe(V15, 'empty');
  await settle();
  assert.equal(
    f.snap().pins.a.key,
    V21,
    'an empty day never replaces the shown pass',
  );
});

test('when Max cloud hides every day, the list names Max cloud, not "No imagery"', async (t) => {
  const f = fixture(t);
  f.layer.setSources({ hls: true, viirs: false });
  f.layer.enable();
  f.layer.setBox(BOX);
  const c80 = candidate('S30', '2026-09-20', 80);
  const c5 = candidate('L30', '2026-09-17', 5);
  f.catalog.searches.at(-1).resolve({ candidates: [c80, c5], errors: [] });
  await settle();
  // The clear day is empty; the cloudy one has pixels.
  f.thumbnails.probe(c5.key, 'empty');
  f.thumbnails.probe(c80.key, 'present');
  f.layer.setParams({ maxCloud: '10' });
  await settle();
  assert.doesNotMatch(
    f.strip.textContent,
    /No imagery|Every day is empty here/,
  );
  assert.match(f.strip.textContent, /Max cloud · 0 of 1 days shown/);
});

test('with a satellite chosen, days Max cloud hides are named as Max cloud, not as other satellites', async (t) => {
  const f = fixture(t);
  f.layer.setSources({ hls: true, viirs: false });
  f.layer.enable();
  f.layer.setBox(BOX);
  const l9 = { ...candidate('L30', '2026-09-19', 80), satellites: ['L9'] };
  const a = { ...candidate('S30', '2026-09-20', 5), satellites: ['S2B'] };
  const b = { ...candidate('S30', '2026-09-18', 5), satellites: ['S2B'] };
  f.catalog.searches.at(-1).resolve({ candidates: [l9, a, b], errors: [] });
  await settle();
  f.layer.setParams({ satellite: 'L9', maxCloud: '10' });
  await settle();
  assert.doesNotMatch(f.strip.textContent, /Landsat 9 · 0 of 2/);
  assert.match(f.strip.textContent, /Max cloud · 0 of 1 days shown/);
});

test('the panel START HERE line says how far back the clear day is', async (t) => {
  const f = fixture(t);
  f.layer.enable();
  f.layer.setBox(BOX);
  const details = () => {
    const header = f
      .byId('ri-details')
      .find((node) => node.classList.contains('rail-card-header'));
    if (header.parentNode.dataset.open !== 'true') header.click();
    return f.byId('ri-details').textContent;
  };
  // Nothing clear in 30 days, then the look-back finds one.
  f.catalog.resolveLast([candidate('S30', '2026-09-18', 90)]);
  await settle();
  f.catalog.resolveLast([candidate('S30', '2026-08-20', 5)]);
  await settle();
  assert.equal(f.snap().recommended.key, 'S30:2026-08-20');
  assert.match(details(), /START HERE · newest clear day · 32 days ago/);
});

test('an older START HERE day turns the strip to its page', async (t) => {
  const f = fixture(t);
  f.layer.enable();
  f.layer.setBox(BOX);
  const days = [];
  for (let i = 0; i < 16; i += 1)
    days.push(
      candidate(
        'S30',
        new Date(Date.UTC(2026, 8, 20) - i * 86_400_000)
          .toISOString()
          .slice(0, 10),
        60,
      ),
    );
  f.catalog.resolveLast(days);
  await settle();
  f.catalog.resolveLast([
    candidate('S30', '2026-08-20', 5),
    candidate('S30', '2026-08-15', 5),
    candidate('S30', '2026-08-10', 5),
  ]);
  await settle();
  assert.equal(f.snap().focus.key, 'S30:2026-08-20');
  const rows = [...f.strip.querySelectorAll('.ri-card')].map(
    (card) => card.dataset.key,
  );
  assert.ok(rows.includes('S30:2026-08-20'), `rows on screen: ${rows}`);
});

test('without place controls the readout has no SELECT BOX, USE VIEW or CLEAR', async (t) => {
  const ids = ['select-box', 'use-view', 'clear'];
  const own = fixture(t);
  await own.ready();
  for (const id of ids)
    assert.equal(Boolean(own.byAction(id)), true, `${id} by default`);
  const run = fixture(t, { placeControls: false });
  await run.ready();
  for (const id of ids) assert.equal(Boolean(run.byAction(id)), false, id);
});

test('without place controls the empty actions row is hidden and takes no room', async (t) => {
  const own = fixture(t);
  await own.ready();
  assert.equal(own.byId('ri-actions').hasAttribute('hidden'), false);
  const run = fixture(t, { placeControls: false });
  await run.ready();
  assert.equal(run.byId('ri-actions').hasAttribute('hidden'), true);
});

test('each day shows its cloud figure and a bar that long', async (t) => {
  const f = fixture(t);
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.resolveLast([candidate('L30', '2026-09-20', 40)]);
  await settle();
  const [day] = f.cards();
  const figure = day.find((node) =>
    node.classList.contains('ri-card-cloudpct'),
  );
  assert.equal(figure.textContent.trim(), '40%');
  assert.equal(
    figure.title,
    '40% cloud',
    'the whole line names where it was measured',
  );
  const fill = day.find((node) =>
    node.classList.contains('ri-card-cloudbar-fill'),
  );
  assert.equal(fill.style.width, '40%');
});

test("in the list the day on the map reads '· on the map' and names its satellites in full", async (t) => {
  const KEY = 'gev.recentImagery.dayView';
  // The choice is one for the page: start on Pictures, and leave it there.
  setDayView('pictures');
  localStorage.removeItem(KEY);
  t.after(() => {
    setDayView('pictures');
    localStorage.removeItem(KEY);
  });
  const f = fixture(t, { placeControls: false });
  await f.ready();
  f.layer.setVisibleRange(0, 3);
  f.layer.focus(1);
  await settle();
  const date = (key) => f.part(f.card(key), 'ri-card-date').textContent.trim();
  const sensor = (key) =>
    f.part(f.card(key), 'ri-card-sensor').textContent.trim();
  assert.equal(date(S18), 'Sep 18', 'pictures: the date alone');
  assert.equal(sensor(S18), 'S-2 · 30 m');
  f.root.find((node) => node.dataset?.view === 'list').click();
  await settle();
  assert.equal(date(S18), 'Sep 18 · on the map', 'the previewed day');
  assert.equal(
    sensor(S18),
    'Sentinel-2 · 30 m',
    'the list has room for the full name',
  );
  assert.equal(date(L16).includes('on the map'), false, 'a day not shown');
  f.chip(S18, 'a').click();
  await settle();
  assert.equal(date(S18), 'Sep 18 · on the map', 'the shown day');
});

test('the days show as pictures or as a list, and the choice is remembered', async (t) => {
  const KEY = 'gev.recentImagery.dayView';
  // The choice is one for the page: start on Pictures, and leave it there.
  setDayView('pictures');
  localStorage.removeItem(KEY);
  t.after(() => {
    setDayView('pictures');
    localStorage.removeItem(KEY);
  });
  const f = fixture(t, { placeControls: false });
  await f.ready();
  assert.equal(f.root.dataset.dayView, 'pictures');
  const list = f.root.find((node) => node.dataset?.view === 'list');
  list.click();
  await settle();
  assert.equal(f.root.dataset.dayView, 'list');
  assert.equal(list.getAttribute('aria-checked'), 'true');
  const again = fixture(t, { placeControls: false });
  await again.ready();
  assert.equal(
    again.root.dataset.dayView,
    'list',
    'the next readout opens as a list',
  );
});

test('in a run the Days heading counts calendar days, not products', async (t) => {
  const run = fixture(t, { placeControls: false });
  run.layer.enable();
  run.layer.setBox(BOX);
  run.catalog.resolveLast([
    candidate('S30', '2026-09-20'),
    candidate('L30', '2026-09-20'),
    candidate('L30', '2026-09-19'),
  ]);
  await settle();
  const heading = run.root.find(
    (node) =>
      node.classList.contains('ri-label') &&
      node.textContent.startsWith('Days'),
  );
  assert.equal(heading.textContent.trim(), 'Days · 2');
});

test('in a run the Days heading says how many days Max cloud hides, whenever it hides any', async (t) => {
  const run = fixture(t, { placeControls: false });
  run.layer.enable();
  run.layer.setBox(BOX);
  run.catalog.resolveLast([
    candidate('S30', '2026-09-20', 5),
    candidate('L30', '2026-09-20', 10),
    candidate('L30', '2026-09-19', 80),
    candidate('S30', '2026-09-18', 60),
  ]);
  await settle();
  const heading = () =>
    run.root
      .find(
        (node) =>
          node.classList.contains('ri-label') &&
          node.textContent.startsWith('Days'),
      )
      .textContent.replace(/\s+/g, ' ')
      .trim();
  assert.equal(heading(), 'Days · 3', 'no limit: the plain count');
  assert.equal(daysHidden(run), undefined, 'no count line without a limit');
  run.layer.setParams({ maxCloud: '20' });
  await settle();
  assert.equal(heading(), 'Days', 'the count moves to its own line');
  assert.equal(daysHidden(run), '1 of 3 shown · Max cloud 20%');
  run.layer.setParams({ maxCloud: 'any' });
  await settle();
  assert.equal(heading(), 'Days · 3');
  assert.equal(daysHidden(run), undefined);
});

test('in a run the day paging sits on the Days line after the switch, with the range in the heading', async (t) => {
  const run = fixture(t, { placeControls: false });
  const days = Array.from({ length: 8 }, (_, i) =>
    candidate('S30', `2026-09-${21 - i}`),
  );
  run.layer.enable();
  run.layer.setBox(BOX);
  run.catalog.resolveLast(days);
  await settle();
  const head = run.root.find((node) => node.classList.contains('ri-days-head'));
  const text = () =>
    head.querySelector('.ri-label').textContent.replace(/\s+/g, ' ').trim();
  assert.equal(text(), 'Days · 8 · 1–6');
  const pager = head.querySelector('.ri-days-pager');
  assert.ok(pager, 'the arrows are on the Days line');
  assert.ok(
    head.querySelector('.ri-day-view').compareDocumentPosition(pager) &
      Node.DOCUMENT_POSITION_FOLLOWING,
    'after the pictures / list switch',
  );
  assert.equal(
    run.strip.querySelectorAll('.nearby-lists__layer nav').length,
    0,
    'none under the days',
  );
  const icons = [...pager.querySelectorAll('.ui-icon')].map((icon) =>
    icon.textContent.trim(),
  );
  assert.deepEqual(icons, ['chevron_left', 'chevron_right']);
  pager.querySelector('[data-list-next]').click();
  await settle();
  assert.equal(text(), 'Days · 8 · 7–8');
  assert.equal(
    pager.querySelector('[data-list-next]').getAttribute('aria-disabled'),
    'true',
  );
});

test('in a run with two pictures on one day the range names its own total', async (t) => {
  const run = fixture(t, { placeControls: false });
  const days = Array.from({ length: 6 }, (_, i) =>
    candidate('S30', `2026-09-${21 - i}`),
  );
  run.layer.enable();
  run.layer.setBox(BOX);
  run.catalog.resolveLast([...days, candidate('L30', '2026-09-21')]);
  await settle();
  const head = run.root.find((node) => node.classList.contains('ri-days-head'));
  assert.equal(
    head.querySelector('.ri-label').textContent.replace(/\s+/g, ' ').trim(),
    'Days · 6 · 1–6 of 7',
  );
});

test("the day arrows are the switch's size: 24 by 20 with 14 px icons", () => {
  const css = readFileSync(
    new URL('./styles/recent-imagery.css', import.meta.url),
    'utf8',
  );
  const rule = (selector) => {
    const at = css.indexOf(`${selector} {`);
    assert.ok(at >= 0, selector);
    return css.slice(at, css.indexOf('}', at));
  };
  const button = rule(
    '.recent-imagery-readout .ri-days-pager .context-list-card__page-button',
  );
  assert.match(button, /width: 24px;/);
  assert.match(button, /height: 20px;/);
  assert.match(
    rule('.recent-imagery-readout .ri-days-pager .ui-icon'),
    /font-size: 14px;/,
  );
  assert.match(
    rule('.recent-imagery-readout .ri-days-pager'),
    /gap: 0;/,
    'a joined pair, as the switch',
  );
});

test('Compare is a segmented tray: a track, the chosen option in the shared selected style', () => {
  const css = readFileSync(
    new URL('./styles/recent-imagery.css', import.meta.url),
    'utf8',
  );
  const rule = (selector) => {
    const at = css.indexOf(`${selector} {`);
    assert.ok(at >= 0, selector);
    return css.slice(at, css.indexOf('}', at));
  };
  const track = rule('.recent-imagery-readout .ri-mode');
  assert.match(track, /padding: 2px;/);
  assert.match(
    resolvePaletteColors(track),
    /background: rgba\(255, 255, 255, 0\.06\);/,
  );
  const option = rule('.recent-imagery-readout .ri-mode .ri-mode-btn');
  assert.match(option, /min-height: 32px;/);
  assert.match(option, /font: 600 10px var\(--font-sans\);/);
  assert.match(option, /text-transform: none;/);
  const chosen = rule(
    ".recent-imagery-readout .ri-mode .ri-mode-btn[aria-checked='true']",
  );
  assert.match(chosen, /color: var\(--selected-text\);/);
  assert.match(chosen, /background: var\(--selected-fill\);/);
  assert.match(chosen, /inset 0 0 0 1px var\(--selected-border\)/);
});

test('in a run the hidden-days count sits on its own line under Days and the switch', async (t) => {
  const run = fixture(t, { placeControls: false });
  run.layer.enable();
  run.layer.setBox(BOX);
  run.catalog.resolveLast([
    candidate('S30', '2026-09-20', 5),
    candidate('L30', '2026-09-19', 80),
  ]);
  await settle();
  run.layer.setParams({ maxCloud: '20' });
  await settle();
  const line = run.root.find((node) =>
    node.classList.contains('ri-days-hidden'),
  );
  assert.ok(line, 'a separate count line');
  const head = line.previousElementSibling;
  assert.ok(
    head?.classList.contains('ri-days-head'),
    'right under the Days row',
  );
  assert.equal(
    line.querySelectorAll('.ri-label__part').length,
    2,
    'each part stays whole; it breaks only at the dot',
  );
});

const daysHeading = (run) =>
  run.root
    .find(
      (node) =>
        node.classList.contains('ri-label') &&
        /^(Days|Dias)/.test(node.textContent),
    )
    ?.textContent.replace(/\s+/g, ' ')
    .trim();

const daysHidden = (run) =>
  run.root
    .find((node) => node.classList.contains('ri-days-hidden'))
    ?.textContent.replace(/\s+/g, ' ')
    .trim();

test('in a run the Days heading still counts the days when Max cloud hides all of them', async (t) => {
  const run = fixture(t, { placeControls: false });
  run.layer.enable();
  run.layer.setBox(BOX);
  run.catalog.resolveLast([
    candidate('S30', '2026-09-20', 60),
    candidate('L30', '2026-09-20', 70),
    candidate('L30', '2026-09-19', 80),
    candidate('S30', '2026-09-18', 60),
  ]);
  await settle();
  run.catalog.resolveLast([]); // the look-back finds nothing clear
  await settle();
  run.layer.setParams({ maxCloud: '20' });
  await settle();
  assert.equal(daysHeading(run), 'Days');
  assert.equal(daysHidden(run), '0 of 3 shown · Max cloud 20%');
  assert.doesNotMatch(
    run.strip.textContent,
    /0 of 4 days/,
    'days, not products',
  );
});

test('in a run the Days total keeps the look-back days a tighter Max cloud drops', async (t) => {
  const run = fixture(t, { placeControls: false });
  run.layer.enable();
  run.layer.setBox(BOX);
  run.catalog.resolveLast([candidate('S30', '2026-09-18', 40)]);
  await settle();
  run.catalog.resolveLast([
    candidate('S30', '2026-08-20', 5),
    candidate('S30', '2026-08-15', 15),
  ]);
  await settle();
  assert.equal(daysHeading(run), 'Days · 3');
  const searches = run.catalog.searches.length;
  run.layer.setParams({ maxCloud: '10' });
  await settle();
  assert.equal(daysHidden(run), '1 of 3 shown · Max cloud 10%');
  assert.equal(run.catalog.searches.length, searches, 'no new catalog request');
});

test('in Portuguese the Days heading does not call the days detections', async (t) => {
  await setLocale('pt');
  t.after(() => setLocale('en'));
  const run = fixture(t, { placeControls: false });
  run.layer.enable();
  run.layer.setBox(BOX);
  run.catalog.resolveLast([
    candidate('S30', '2026-09-20', 5),
    candidate('L30', '2026-09-19', 60),
    candidate('S30', '2026-09-18', 80),
  ]);
  await settle();
  run.layer.setParams({ maxCloud: '20' });
  await settle();
  const heading = daysHidden(run);
  assert.match(heading, /1 de 3/);
  assert.match(heading, /20%/);
  assert.doesNotMatch(heading, /Detecç/);
});

test('in a run the readout names its sections and drops its own heading', async (t) => {
  const labels = (f) =>
    f.root
      .findAll((node) => node.classList.contains('ri-label'))
      .map((node) => node.textContent.trim());
  const head = (f) =>
    f.strip.find((node) => node.classList.contains('context-list-card__head'));
  const days = [
    { ...candidate('S30', '2026-09-20'), satellites: ['S2B'] },
    { ...candidate('L30', '2026-09-19'), satellites: ['L9'] },
  ];
  const run = fixture(t, { placeControls: false });
  run.layer.enable();
  run.layer.setBox(BOX);
  run.catalog.resolveLast(days);
  await settle();
  assert.deepEqual(labels(run), [
    'Satellites',
    'Days · 2',
    'Compare',
    'On the map',
  ]);
  assert.equal(
    head(run).classList.contains('context-list-card__head--hidden'),
    true,
  );
  const own = fixture(t);
  own.layer.enable();
  own.layer.setBox(BOX);
  own.catalog.resolveLast(days);
  await settle();
  assert.deepEqual(labels(own), [], 'its own place keeps its heading');
  assert.equal(
    head(own).classList.contains('context-list-card__head--hidden'),
    false,
  );
});

test('the satellites are one dropdown above the days, reading Any', async (t) => {
  const f = fixture(t);
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.resolveLast([
    { ...candidate('S30', '2026-09-20'), satellites: ['S2B'] },
    { ...candidate('L30', '2026-09-19'), satellites: ['L9'] },
  ]);
  await settle();
  const filter = f.root.find((node) =>
    node.classList.contains('ri-satellites'),
  );
  assert.equal(Boolean(filter), true);
  const field = filter.find((node) =>
    node.classList.contains('run-setup__picks'),
  );
  assert.equal(picksText(field), 'Any');
  assert.equal(field.getAttribute('aria-expanded'), 'false');
  assert.equal(
    f.root.findAll((node) => node.classList.contains('city-filter__chip'))
      .length,
    0,
    'no chips',
  );
});

test('each day names its satellites, and ticks in the satellite dropdown, grouped by mission, filter the days', async (t) => {
  const f = fixture(t);
  f.layer.enable();
  f.layer.setBox(BOX);
  const took = (product, day, satellites) => ({
    ...candidate(product, day),
    satellites,
  });
  f.catalog.resolveLast([
    took('S30', '2026-09-20', ['S2B']),
    took('L30', '2026-09-19', ['L9']),
    took('S30', '2026-09-18', ['S2B', 'S2C']),
  ]);
  await settle();
  f.layer.setVisibleRange(0, 2);
  assert.equal(
    f.part(f.card('S30:2026-09-20'), 'ri-card-sensor').textContent,
    'S-2B · 30 m',
  );
  assert.equal(
    f.part(f.card('S30:2026-09-18'), 'ri-card-sensor').textContent,
    'S-2B + S-2C · 30 m',
  );
  assert.equal(
    f.part(f.card('S30:2026-09-18'), 'ri-card-sensor').title,
    'Sentinel-2B + Sentinel-2C · 30 m',
  );
  assert.equal(
    f.part(f.card('L30:2026-09-19'), 'ri-card-sensor').textContent,
    'L9 · 30 m',
  );
  assert.match(
    f.part(f.card('S30:2026-09-18'), 'ri-card-open').getAttribute('aria-label'),
    /Sentinel-2B \+ Sentinel-2C · 30 m/,
    'screen readers hear the full names',
  );
  const has = (name) => (node) => node.classList.contains(name);
  const field = () => f.root.find(has('run-setup__picks'));
  const list = () => f.root.find(has('run-setup__picks-list'));
  field().click();
  await settle();
  assert.equal(field().getAttribute('aria-expanded'), 'true');
  assert.deepEqual(
    list()
      .findAll(has('run-setup__picks-group'))
      .map((node) => node.textContent.trim()),
    ['Sentinel-2 · 30 m', 'Landsat · 30 m'],
    'missions head their satellites, with the finest resolution of their days',
  );
  const pick = (name) =>
    list()
      .findAll(has('run-setup__pick'))
      .find((node) => node.textContent.trim() === name)
      .querySelector('input');
  assert.deepEqual(
    list()
      .findAll(has('run-setup__pick'))
      .map((node) => node.textContent.trim()),
    ['Sentinel-2B', 'Sentinel-2C', 'Landsat 9'],
  );
  pick('Landsat 9').click();
  await settle();
  assert.equal(f.layer.getParams().satellite, 'L9');
  assert.equal(picksText(field()), 'Landsat 9');
  assert.deepEqual(
    f.cards().map((card) => card.dataset.key),
    ['L30:2026-09-19'],
  );
  assert.ok(list(), 'the list stays open for more ticks');
  pick('Sentinel-2C').click();
  await settle();
  assert.equal(f.layer.getParams().satellite, 'S2C,L9');
  assert.equal(picksText(field()), 'Selected: 2');
  assert.deepEqual(
    f.cards().map((card) => card.dataset.key),
    ['L30:2026-09-19', 'S30:2026-09-18'],
  );
  f.root.findAll(has('run-setup__picks-clear'))[0].click();
  await settle();
  assert.equal(f.layer.getParams().satellite, 'any');
  assert.equal(picksText(field()), 'Any');
  assert.equal(f.cards().length, 3);
  f.root.find(has('run-setup__picks-done')).click();
  await settle();
  assert.equal(list(), null, 'Done closes the list');
});

test('days from one satellite still show the dropdown, reading that satellite’s name', async (t) => {
  const f = fixture(t);
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.resolveLast([
    { ...candidate('S30', '2026-09-20'), satellites: ['S2B'] },
    { ...candidate('S30', '2026-09-19'), satellites: ['S2B'] },
  ]);
  await settle();
  const field = f.root.find((node) =>
    node.classList.contains('run-setup__picks'),
  );
  assert.equal(picksText(field), 'Sentinel-2B');
});

test('a press in the satellite list that moves focus to the panel around it keeps the list open', async (t) => {
  const f = fixture(t);
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.resolveLast([
    { ...candidate('S30', '2026-09-20'), satellites: ['S2B'] },
    { ...candidate('L30', '2026-09-19'), satellites: ['L9'] },
  ]);
  await settle();
  const has = (name) => (node) => node.classList.contains(name);
  const field = f.root.find(has('run-setup__picks'));
  field.click();
  await settle();
  // A press on a tick's label focuses the nearest focusable ancestor.
  field.dispatchEvent(
    new FocusEvent('focusout', { bubbles: true, relatedTarget: f.root }),
  );
  await settle();
  assert.ok(f.root.find(has('run-setup__picks-list')));
});

test('a mission’s tick ticks all its satellites, and unticks them', async (t) => {
  const f = fixture(t);
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.resolveLast([
    { ...candidate('S2', '2026-09-20'), satellites: ['S2B'] },
    { ...candidate('S2', '2026-09-19'), satellites: ['S2C'] },
    { ...candidate('L30', '2026-09-18'), satellites: ['L9'] },
  ]);
  await settle();
  const has = (name) => (node) => node.classList.contains(name);
  f.root.find(has('run-setup__picks')).click();
  await settle();
  const mission = (name) =>
    f.root
      .findAll(has('run-setup__picks-group'))
      .find((node) => node.textContent.trim().startsWith(name))
      .querySelector('input');
  assert.equal(
    f.root
      .findAll(has('run-setup__picks-group'))
      .map((node) => node.textContent.trim())[0],
    'Sentinel-2 · 10 m',
  );
  mission('Sentinel-2').click();
  await settle();
  assert.equal(f.layer.getParams().satellite, 'S2B,S2C');
  assert.equal(mission('Sentinel-2').checked, true);
  assert.equal(mission('Landsat').checked, false);
  assert.equal(f.cards().length, 2);
  f.layer.setParams({ satellite: 'S2B' });
  await settle();
  assert.equal(mission('Sentinel-2').indeterminate, true, 'one of its two');
  assert.equal(Boolean(mission('Landsat').indeterminate), false);
  mission('Sentinel-2').click();
  await settle();
  assert.equal(mission('Sentinel-2').checked, true);
  mission('Sentinel-2').click();
  await settle();
  assert.equal(f.layer.getParams().satellite, 'any');
});

test('a measured 10 m card reads cloud here; unmeasured, the tile figure as the tile’s', () => {
  const s2 = candidate('S2', '2026-12-05', 12);
  assert.equal(
    cloudText({ ...s2, siteCloud: { cloudPct: 31.4, snowPct: 0 } }),
    '31% cloud here',
  );
  assert.equal(cloudText(s2), '12% tile cloud');
  assert.equal(
    cloudText({ ...s2, cloud: { min: 12, max: 40 } }),
    '12–40% tile cloud',
  );
});

test('a card’s cloud bar uses the figure its text names, the higher end of a range', () => {
  const s2 = candidate('S2', '2026-12-05', 12);
  assert.equal(
    cloudPercent({ ...s2, siteCloud: { cloudPct: 31.4, snowPct: 0 } }),
    31,
  );
  assert.equal(cloudPercent(s2), 12);
  assert.equal(cloudPercent({ ...s2, cloud: { min: 12, max: 40 } }), 40);
  assert.equal(cloudPercent({ ...s2, cloud: null }), null, 'unknown: no bar');
  assert.equal(
    cloudPercent({ ...s2, thumbnail: { status: 'empty' } }),
    null,
    'no imagery: no bar',
  );
});

test('a card’s cloud figure keeps a range a range and shows an unknown figure as unknown', () => {
  const s2 = candidate('S2', '2026-12-05', 12);
  assert.equal(
    cloudFigure({ ...s2, siteCloud: { cloudPct: 31.4, snowPct: 0 } }),
    '31%',
  );
  assert.equal(cloudFigure(s2), '12%');
  assert.equal(cloudFigure({ ...s2, cloud: { min: 12, max: 80 } }), '12–80%');
  assert.equal(cloudFigure({ ...s2, cloud: null }), '?');
  assert.equal(cloudFigure({ ...s2, thumbnail: { status: 'empty' } }), null);
});

test('an HLS card keeps its cloud figure', () => {
  assert.equal(cloudText(candidate('S30', '2026-12-05', 12)), '12% cloud');
});

test('START HERE drops the scene-cloud warning for a day measured at the site', () => {
  assert.equal(
    startHereTitle({ reason: 'clear' }),
    'Newest low-cloud day for this box · scene cloud, not box cloud',
  );
  assert.equal(
    startHereTitle({ reason: 'clear', site: true }),
    'Newest low-cloud day for this box',
  );
  assert.equal(
    startHereTitle({ reason: 'cloudy', site: true }),
    'Newest day covering this box · cloudier than 20%',
  );
});

test('a retained B pin in Image mode is not labelled on the map', async (t) => {
  const KEY = 'gev.recentImagery.dayView';
  // The choice is one for the page: start on Pictures, and leave it there.
  setDayView('pictures');
  localStorage.removeItem(KEY);
  t.after(() => {
    setDayView('pictures');
    localStorage.removeItem(KEY);
  });
  const f = fixture(t, { placeControls: false });
  await f.ready();
  f.layer.setVisibleRange(0, 3);
  await settle();
  f.root.find((node) => node.dataset?.view === 'list').click();
  await settle();
  f.layer.setMode('ab');
  f.layer.setAssignment('a', S18);
  f.layer.setAssignment('b', L16);
  await settle();
  const date = (key) => f.part(f.card(key), 'ri-card-date').textContent.trim();
  assert.equal(date(L16), 'Sep 16 · on the map', 'in A / B the B day is shown');
  f.layer.setMode('image');
  await settle();
  assert.equal(
    f.snap().shown.b,
    null,
    'precondition: B is not rendered in Image mode',
  );
  assert.equal(f.snap().pins.b.key, L16, 'precondition: the B pin is retained');
  assert.equal(date(S18), 'Sep 18 · on the map', 'A is shown');
  assert.equal(date(L16), 'Sep 16', 'the retained B day is not on the map');
});

// ---- the satellite dropdown while it is open ---------------------------------
const hasClass = (name) => (node) => node.classList.contains(name);
const tookBy = (product, day, satellites) => ({
  ...candidate(product, day),
  satellites,
});
const picksField = (f) => f.root.find(hasClass('run-setup__picks'));
const picksList = (f) => f.root.find(hasClass('run-setup__picks-list'));
const pickInput = (f, name) =>
  picksList(f)
    .findAll(hasClass('run-setup__pick'))
    .find((node) => node.textContent.trim() === name)
    ?.querySelector('input');
const picksHeads = (f) =>
  picksList(f)
    .findAll(hasClass('run-setup__picks-group'))
    .map((node) => node.textContent.trim().replace(/\s+/gu, ' '));
const pressEscape = (target) =>
  target.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    }),
  );

test('unticking a ticked satellite no day names keeps its row and the focus in the open list', async (t) => {
  const f = fixture(t);
  f.layer.enable();
  f.layer.setParams({ satellite: 'L9' });
  f.layer.setBox(BOX);
  f.catalog.resolveLast([
    tookBy('S30', '2026-09-20', ['S2B']),
    tookBy('S30', '2026-09-18', ['S2C']),
  ]);
  await settle();
  picksField(f).click();
  await settle();
  const input = pickInput(f, 'Landsat 9');
  input.focus();
  input.click();
  await settle();
  assert.equal(f.layer.getParams().satellite, 'any');
  assert.equal(input.isConnected, true, 'the row stays while the list is open');
  assert.equal(document.activeElement, input);
  pressEscape(document.activeElement);
  await settle();
  assert.equal(picksList(f), null, 'Escape still closes the list');
  picksField(f).click();
  await settle();
  assert.equal(
    pickInput(f, 'Landsat 9'),
    undefined,
    'reopened, the list shows only the satellites in play',
  );
});

test('a mission heading that changes resolution keeps the focused checkbox', async (t) => {
  const f = fixture(t);
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.resolveLast([
    tookBy('S2', '2026-09-20', ['S2B']),
    tookBy('S30', '2026-09-19', ['S2C']),
  ]);
  await settle();
  picksField(f).click();
  await settle();
  const input = pickInput(f, 'Sentinel-2C');
  input.focus();
  assert.deepEqual(picksHeads(f), ['Sentinel-2 · 10 m']);
  f.thumbnails.probe('S2:2026-09-20', 'empty');
  await settle();
  assert.deepEqual(picksHeads(f), ['Sentinel-2 · 30 m']);
  assert.equal(
    input.isConnected,
    true,
    'the focused checkbox survives the heading change',
  );
  assert.equal(document.activeElement, input, 'focus stays on it');
  assert.deepEqual(
    picksList(f)
      .findAll(hasClass('run-setup__pick'))
      .map((node) => node.textContent.trim()),
    ['Sentinel-2B', 'Sentinel-2C'],
    'a row the days dropped stays in its place while open',
  );
});

async function tickThenFocusPanel(t) {
  const f = fixture(t);
  f.list.tabIndex = -1; // as the run panel's section
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.resolveLast([
    tookBy('S30', '2026-09-20', ['S2B']),
    tookBy('L30', '2026-09-19', ['L9']),
  ]);
  await settle();
  picksField(f).click();
  await settle();
  const input = pickInput(f, 'Landsat 9');
  input.focus();
  input.click();
  await settle();
  // In the browser a press on a tick's label hands focus to that panel.
  f.list.focus();
  await settle();
  return { f, input };
}

test('focus handed to the panel around the satellite list comes back, so Escape still closes it', async (t) => {
  const { f, input } = await tickThenFocusPanel(t);
  assert.ok(picksList(f), 'the list stays open');
  assert.equal(document.activeElement, input, 'focus is back on the tick');
  pressEscape(document.activeElement);
  await settle();
  assert.equal(picksList(f), null);
});

test('focus moving to an unrelated control closes the satellite list', async (t) => {
  const { f } = await tickThenFocusPanel(t);
  const other = document.createElement('button');
  document.body.appendChild(other);
  t.after(() => other.remove());
  other.focus();
  await settle();
  assert.equal(picksList(f), null);
});

test('with SELECT BOX armed, Escape in the open satellite list closes the list and leaves the tool armed', async (t) => {
  const f = fixture(t);
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.resolveLast([
    tookBy('S30', '2026-09-20', ['S2B']),
    tookBy('L30', '2026-09-19', ['L9']),
  ]);
  await settle();
  resetPointerOwnership();
  const fakes = boxToolFakes();
  const cancels = [];
  const box = initImageryBoxTool({
    viewer: fakes.viewer,
    pickWorld: fakes.pickWorld,
    createPreview: (viewer, dragBox) =>
      createImageryBoxPreview(viewer, dragBox, { draw: fakeDrawPort() }),
    documentRef: document,
    onBox() {},
    onCancel: (reason) => cancels.push(reason),
    onEscape: () => false,
  });
  t.after(() => {
    box.cancel?.();
    resetPointerOwnership();
  });
  box.start();
  picksField(f).click();
  await settle();
  const input = pickInput(f, 'Landsat 9');
  input.focus();
  pressEscape(input);
  await settle();
  assert.equal(picksList(f), null, 'the first Escape closes the list');
  assert.deepEqual(cancels, []);
  assert.equal(box.isActive(), true);
  pressEscape(document.activeElement);
  assert.equal(cancels.length, 1, 'the next Escape cancels the box');
  assert.equal(box.isActive(), false);
});

test('a satellite with no mission comes first in the list, not under another mission', async (t) => {
  registerRecentImageryExtensions({
    products: {
      X1: {
        label: 'X1 TEST',
        name: 'Test one',
        source: 'xone',
        sensor: 'Test sensor',
        resolutionM: 30,
        gibsLayer: 'TEST_LAYER',
        maxLevel: 12,
        format: 'png',
        cmrCollection: 'C1-TEST',
        kind: 'test',
        cloud: false,
        linkLetter: 'X',
        credit: 'Test credit',
      },
    },
    satellites: {
      GZ1: { name: 'Geo-1', norad: 99001, family: 'geo', code: 'z1' },
    },
  });
  t.after(() => resetRecentImageryExtensionsForTests());
  const f = fixture(t);
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.resolveLast([
    tookBy('L30', '2026-09-19', ['L9']),
    tookBy('L30', '2026-09-18', ['GZ1']),
  ]);
  await settle();
  picksField(f).click();
  await settle();
  const rows = [...picksList(f).children].map(
    (node) =>
      `${node.className.includes('picks-group') ? 'HEAD' : 'row'}:${node.textContent.trim().replace(/\s+/gu, ' ')}`,
  );
  assert.deepEqual(rows.slice(0, 3), [
    'row:Geo-1',
    'HEAD:Landsat · 30 m',
    'row:Landsat 9',
  ]);
});

test('a mission head keeps its resolution in plain case, and Done reads as an action', async (t) => {
  const css = readFileSync(
    new URL('./styles/layers.css', import.meta.url),
    'utf8',
  );
  const at = css.indexOf('.run-setup__picks-list .run-setup__picks-note {');
  assert.ok(at >= 0);
  assert.match(css.slice(at, css.indexOf('}', at)), /text-transform: none;/);
  await setLocale('de');
  t.after(() => setLocale('en'));
  const f = fixture(t);
  f.layer.enable();
  f.layer.setBox(BOX);
  f.catalog.resolveLast([
    tookBy('S30', '2026-09-20', ['S2B']),
    tookBy('L30', '2026-09-19', ['L9']),
  ]);
  await settle();
  picksField(f).click();
  await settle();
  const note = picksList(f).find(hasClass('run-setup__picks-note'));
  assert.match(note.textContent.trim(), /^· 30\s?m$/u);
  assert.equal(
    f.root.find(hasClass('run-setup__picks-done')).textContent.trim(),
    'Fertig',
  );
});

/** The words a closed list shows, without its caret glyph. */
function picksText(field) {
  return field
    .find((node) => node.classList.contains('run-setup__picks-text'))
    .textContent.trim();
}
