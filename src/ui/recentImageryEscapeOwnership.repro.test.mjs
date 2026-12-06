import * as Cesium from 'cesium';
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import { nextTick } from 'vue';
import assert from 'node:assert/strict';
import { assertSameNode } from '../testSupport/domAssert.mjs';
import { readFileSync } from 'node:fs';
import { createRecentImageryPanel } from './recentImagery.js';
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
  fakeThumbnails,
  manualTimers,
  response,
  settle,
} from '../layers/recentImagery/testDoubles.mjs';
import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';
import { fakeGlobePort } from '../testSupport/fakeGlobePort.mjs';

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
function fixture(t, { fetchImpl, controller = fakeController() } = {}) {
  const dom = fakeDocument();
  const renderer = fakeRenderer();
  const thumbnails = fakeThumbnails();
  const catalog = fakeCatalog();
  const timers = manualTimers();
  const layer = createRecentImageryLayer({
    catalog,
    renderer,
    thumbnails,
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => new Date('2026-09-21T15:00:00Z'),
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
  });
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
  let queued = false;
  layer.init(viewer, {
    panel: {
      invalidate: () => {
        if (queued) return;
        queued = true;
        setTimeout(() => {
          queued = false;
          readout?.update();
        }, 0);
      },
    },
  });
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
    await new Promise((r) => setTimeout(r, 5));
    await settle();
  };
  const settleLease = async () => {
    controller.lease?.settle();
    await settle();
    await new Promise((r) => setTimeout(r, 5));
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

const V15 = 'VIIRS:2026-09-15';

const owns = (f) => f.root.hasAttribute('data-owns-escape');

test('Escape drops a pending show and the readout no longer claims Escape', async (t) => {
  const f = fixture(t);
  await f.ready();
  f.thumbnails.setStatus(S18, 'present');
  f.layer.setVisibleRange(0, 4);
  f.part(f.card(S18), 'ri-card-open').click();
  assert.equal(f.snap().pins.a.key, S18);
  f.part(f.card(V21), 'ri-card-open').click();
  await settle();
  await new Promise((r) => setTimeout(r, 5));
  await settle();
  assert.equal(owns(f), true, 'pending show claims Escape');
  const ev = f
    .part(f.card(V21), 'ri-card-open')
    .dispatch('keydown', { key: 'Escape' });
  assert.equal(ev.defaultPrevented, true);
  await settle();
  await new Promise((r) => setTimeout(r, 5));
  await settle();
  await nextTick();
  // A second Escape: the readout has nothing to do now.
  const ev2 = f
    .part(f.card(V21), 'ri-card-open')
    .dispatch('keydown', { key: 'Escape' });
  assert.equal(
    ev2.defaultPrevented,
    false,
    'second Escape not handled by the readout',
  );
  assert.equal(
    owns(f),
    false,
    'after the pending show is dropped, Context gets Escape back',
  );
});

test('a failed probe drops the pending show and data-owns-escape with it', async (t) => {
  const f = fixture(t);
  await f.ready();
  f.thumbnails.setStatus(S18, 'present');
  f.layer.setVisibleRange(0, 4);
  f.part(f.card(S18), 'ri-card-open').click();
  f.part(f.card(V21), 'ri-card-open').click();
  await settle();
  await new Promise((r) => setTimeout(r, 5));
  await settle();
  assert.equal(owns(f), true);
  f.thumbnails.probe(V21, 'error');
  await settle();
  await new Promise((r) => setTimeout(r, 5));
  await settle();
  await nextTick();
  assert.equal(f.snap().pins.a.key, S18);
  assert.equal(owns(f), false, 'nothing pending, so Context should get Escape');
});
