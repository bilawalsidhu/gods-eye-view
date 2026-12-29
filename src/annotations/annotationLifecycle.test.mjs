import '../testSupport/registerDom.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { until } from '../testSupport/until.mjs';
import * as Cesium from 'cesium';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import {
  ANNOTATION_COLORS,
  ANNOTATION_COLOR_CSS,
  ANNOTATION_CASING_CSS,
  HIGHLIGHT_COLOR,
  annotationColorCss,
} from './annotationPalette.js';
import { SPOTLIGHT_MATCH_COLOR_CSS } from '../data/spotlight.js';
import { DRAW_COLORS, DRAW_COLOR_CSS } from './drawMarks.js';
import { createAnnotationEngine } from './annotationEngine.js';
import { createScreenAnnotationRenderer } from './screenAnnotationRenderer.js';
import { useScreenAnnotationsStore } from '../ui/stores/screenAnnotations.js';
import { useVoiceStore } from '../ui/stores/voice.js';
import ScreenAnnotations from '../ui/views/panels/ScreenAnnotations.vue';
import { bindFakeCesiumScene } from '../testSupport/fakeCesiumScene.mjs';
import {
  DETECTION_THEME_MAP,
  nativeCardPlateForTheme,
} from '../overlays/worldOverlayTokens.js';

for (const type of [globalThis.SVGElement, globalThis.SVGGraphicsElement]) {
  if (type)
    type.prototype.getBBox = () => ({ x: 0, y: 0, width: 48, height: 14 });
}

const settle = async () => {
  for (let i = 0; i < 4; i++) await nextTick();
};

function stubRenderer() {
  const live = new Map();
  let syncCalls = 0;
  return {
    live,
    get syncCalls() {
      return syncCalls;
    },
    add(anno) {
      live.set(anno.id, anno);
    },
    update(anno) {
      live.set(anno.id, anno);
    },
    remove(anno) {
      live.delete(anno.id);
    },
    sync() {
      syncCalls += 1;
    },
    destroy() {
      live.clear();
    },
  };
}

function mountScreenView(t) {
  document.body.replaceChildren();
  const pinia = createPinia();
  const store = useScreenAnnotationsStore(pinia);
  const app = createApp(ScreenAnnotations).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  const origRaf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (cb) => {
    cb();
    return 1;
  };
  t.after(() => {
    globalThis.requestAnimationFrame = origRaf;
    app.unmount();
  });
  return { store, voiceStore: useVoiceStore(pinia) };
}

function makeViewer() {
  const positionWC = Cesium.Cartesian3.fromDegrees(0, 0, 1000);
  const directionWC = Cesium.Cartesian3.normalize(
    Cesium.Cartesian3.negate(positionWC, new Cesium.Cartesian3()),
    new Cesium.Cartesian3(),
  );
  const camera = {
    positionWC,
    directionWC,
    positionCartographic: { height: 500 },
  };
  const scene = {
    camera,
    canvas: { clientWidth: 800, clientHeight: 600, width: 800, height: 600 },
    sampleHeightSupported: false,
    postRender: { addEventListener() {}, removeEventListener() {} },
  };
  const viewer = { scene, camera, canvas: scene.canvas, trackedEntity: null };
  bindFakeCesiumScene(viewer);
  return viewer;
}

test('the highlight colour is the Spotlight green, and not a Draw swatch', () => {
  assert.equal(annotationColorCss(HIGHLIGHT_COLOR), SPOTLIGHT_MATCH_COLOR_CSS);
  assert.equal(DRAW_COLORS.includes(HIGHLIGHT_COLOR), false);
});

test('annotationPalette exports five distinct hues shared with drawMarks', () => {
  assert.deepEqual(
    [...ANNOTATION_COLORS],
    ['primary', 'amber', 'cyan', 'green', 'red'],
  );
  assert.deepEqual([...DRAW_COLORS], [...ANNOTATION_COLORS]);
  assert.equal(DRAW_COLOR_CSS, ANNOTATION_COLOR_CSS);
  const hexes = ANNOTATION_COLORS.map((k) => ANNOTATION_COLOR_CSS[k]);
  assert.equal(new Set(hexes).size, 5, 'all five palette entries are distinct');
  assert.notEqual(
    ANNOTATION_COLOR_CSS.primary,
    ANNOTATION_COLOR_CSS.cyan,
    'primary and cyan no longer collide',
  );
  assert.equal(ANNOTATION_CASING_CSS, '#05080c');
  assert.equal(annotationColorCss('unknown'), ANNOTATION_COLOR_CSS.primary);
});

test('annotationEngine selection, keep promotion, and clear+undo lifecycle', async (t) => {
  const renderer = stubRenderer();
  const engine = createAnnotationEngine({
    viewer: {},
    renderer,
    resolveTarget: async (req) => ({
      lon: req.longitude ?? -120.03,
      lat: req.latitude ?? 39.09,
      height: 0,
      label: req.target || 'Lake Tahoe',
      source: 'test',
    }),
  });
  t.after(() => engine.destroy());

  const events = [];
  const onSelected = (e) => events.push(['selected', e.detail.id]);
  const onDeselected = (e) => events.push(['deselected', e.detail.id]);
  const onKept = (e) => events.push(['kept', e.detail.id]);
  window.addEventListener('gev:annotation-selected', onSelected);
  window.addEventListener('gev:annotation-deselected', onDeselected);
  window.addEventListener('gev:annotation-kept', onKept);
  t.after(() => {
    window.removeEventListener('gev:annotation-selected', onSelected);
    window.removeEventListener('gev:annotation-deselected', onDeselected);
    window.removeEventListener('gev:annotation-kept', onKept);
  });

  // Add a transient search mark and a persistent manual/voice mark.
  const transientRes = await engine.annotate(
    [
      {
        type: 'pin',
        target: 'Lake Tahoe',
        label: 'Lake Tahoe',
        transient: true,
      },
    ],
    { persist: true },
  );
  const persistentRes = await engine.annotate(
    [
      {
        type: 'pin',
        target: 'The Presidio',
        label: 'The Presidio',
        latitude: 37.7989,
        longitude: -122.4662,
      },
    ],
    { persist: true },
  );
  const [transientId] = transientRes.ids;
  const [persistentId] = persistentRes.ids;
  assert.equal(engine.count(), 2);
  assert.equal(engine.list().find((m) => m.id === transientId).transient, true);
  assert.equal(
    engine.list().find((m) => m.id === persistentId).transient,
    false,
  );

  // Selection toggles cleanly without deleting marks.
  assert.equal(engine.select(transientId), true);
  assert.equal(engine.getSelectedId(), transientId);
  assert.equal(engine.list().find((m) => m.id === transientId).selected, true);
  assert.equal(engine.deselect(), true);
  assert.equal(engine.getSelectedId(), null);
  assert.equal(engine.list().find((m) => m.id === transientId).selected, false);
  assert.equal(engine.count(), 2, 'deselect never deletes marks');

  // Keep promotes transient -> persistent in place.
  assert.equal(engine.keep(transientId), true);
  assert.equal(engine.keep(transientId), false, 'already persistent');
  assert.equal(
    engine.list().find((m) => m.id === transientId).transient,
    false,
  );

  // Re-searching the kept mark as transient must NEVER downgrade it to transient.
  const dupRes = await engine.annotate(
    [
      {
        type: 'pin',
        target: 'Lake Tahoe',
        label: 'Lake Tahoe',
        transient: true,
      },
    ],
    { persist: true },
  );
  assert.equal(dupRes.results[0].duplicate, true);
  assert.equal(
    engine.list().find((m) => m.id === transientId).transient,
    false,
    'kept mark stays persistent on duplicate search',
  );

  // Clear captures an undo snapshot and drops active selection.
  engine.select(persistentId);
  engine.clear();
  assert.equal(engine.count(), 0);
  assert.equal(engine.getSelectedId(), null);
  assert.equal(engine.undoCount(), 2);

  // Undo restores both marks cleanly without re-fetching.
  assert.equal(engine.undoClear(), true);
  assert.equal(engine.count(), 2);
  assert.equal(engine.undoCount(), 0);
  assert.equal(engine.undoClear(), false, 'undo is one-shot');

  // clear({ recordUndo: false }) does not leave an undo snapshot.
  engine.clear({ recordUndo: false });
  assert.equal(engine.count(), 0);
  assert.equal(engine.undoCount(), 0);

  assert.deepEqual(events, [
    ['selected', transientId],
    ['deselected', transientId],
    ['kept', transientId],
    ['selected', persistentId],
    ['deselected', persistentId],
  ]);
});

test('screenAnnotationRenderer adapts to visual themes, transient cue, pooled rects, and HUD visibility', async (t) => {
  const { store, voiceStore } = mountScreenView(t);
  const origProject = Cesium.SceneTransforms.worldToWindowCoordinates;
  Cesium.SceneTransforms.worldToWindowCoordinates = () => ({ x: 240, y: 200 });
  t.after(() => {
    Cesium.SceneTransforms.worldToWindowCoordinates = origProject;
    delete document.documentElement.dataset.gevStyle;
  });

  const publishedRects = [];
  const viewer = makeViewer();
  const renderer = createScreenAnnotationRenderer(viewer, {
    store,
    activeTrackedReadoutId: () => null,
    publishCalloutRects: (_v, rects, count) => {
      publishedRects.push({
        count,
        first: count > 0 ? { ...rects[0] } : null,
      });
    },
  });
  t.after(() => renderer.destroy());

  // Zero marks -> HUD bar is not in DOM and zero collision rects published.
  store.publishHud({
    totalCount: 0,
    keptCount: 0,
    transientMark: null,
    undoCount: 0,
  });
  await settle();
  assert.equal(
    document.querySelector('.gev-anno-hud-bar'),
    null,
    'HUD bar is absent from DOM when board is empty',
  );

  // Transient mark shows hollow circle cue and publishes padded collision rect.
  const mark = {
    id: 'search-1',
    type: 'label',
    color: 'cyan',
    label: 'Lake Tahoe',
    alpha: 1,
    transient: true,
    selected: false,
    anchor: { lon: 0, lat: 0, height: 0 },
  };
  renderer.add(mark);
  await settle();

  assert.ok(
    document.querySelector(
      '.gev-anno-callout.is-transient .gev-anno-transient-dot',
    ),
    'transient mark renders hollow circle indicator',
  );
  assert.equal(
    document.querySelector('.gev-anno-callout .gev-anno-accent'),
    null,
  );
  assert.ok(
    publishedRects.at(-1).count === 1,
    'published 1 padded callout rect',
  );

  // Promoting mark (keep) + selecting it switches hollow circle to bar + halo.
  mark.transient = false;
  mark.selected = true;
  renderer.sync();
  await settle();
  assert.equal(document.querySelector('.gev-anno-transient-dot'), null);
  assert.ok(
    document.querySelector('.gev-anno-callout.is-selected .gev-anno-accent'),
  );
  assert.notEqual(
    document.querySelector('.gev-anno-select-halo').style.display,
    'none',
  );

  // Switching visual style updates SVG theme CSS variables live.
  for (const style of ['thermal', 'surveillance', 'retro', 'noir', 'normal']) {
    document.documentElement.dataset.gevStyle = style;
    window.dispatchEvent(
      new CustomEvent('gev:style-change', { detail: { style } }),
    );
    await settle();
    const boardEl = document.querySelector('.gev-screen-whiteboard');
    const key = style === 'normal' ? '_default' : style;
    assert.equal(
      boardEl.style.getPropertyValue('--gev-anno-plate'),
      nativeCardPlateForTheme(key),
      `plate matches ${style} theme`,
    );
    const expectedText =
      key === 'noir'
        ? 'rgba(232, 232, 236, 0.96)'
        : DETECTION_THEME_MAP[key].label;
    assert.equal(
      boardEl.style.getPropertyValue('--gev-anno-text'),
      expectedText,
      `text matches ${style} theme`,
    );
  }

  // HUD bar appears only when marks or undo snapshot exist.
  store.publishHud({
    totalCount: 1,
    keptCount: 0,
    keptColorCss: ANNOTATION_COLOR_CSS.primary,
    transientMark: {
      id: 'search-1',
      label: 'Lake Tahoe',
      colorCss: ANNOTATION_COLOR_CSS.cyan,
    },
    undoCount: 0,
  });
  await settle();
  assert.ok(
    document.querySelector('#gev-anno-keep'),
    'Keep button visible for transient mark',
  );
  assert.ok(
    document.querySelector('#gev-anno-dismiss'),
    'Dismiss button visible for transient-only board',
  );

  // After Clear, HUD shows Undo.
  store.publishHud({
    totalCount: 0,
    keptCount: 0,
    transientMark: null,
    undoCount: 2,
  });
  await settle();
  assert.ok(
    document.querySelector('#gev-anno-undo'),
    'Undo button visible after clear',
  );

  // HUD bar steps aside whenever VoiceCard, VoicePanel, Voice mode, or Chat is open.
  const hudBar = document.querySelector('.gev-anno-hud-bar');
  assert.equal(hudBar.classList.contains('is-assistant-open'), false);
  voiceStore.publish({
    root: { assistantMode: 'idle', chatOpen: false },
    card: { visible: true },
    voicePanel: { hidden: true },
    chat: { open: false },
  });
  await settle();
  assert.equal(
    hudBar.classList.contains('is-assistant-open'),
    true,
    'steps aside for VoiceCard',
  );
  voiceStore.publish({
    root: { assistantMode: 'idle', chatOpen: true },
    card: { visible: false },
    voicePanel: { hidden: true },
    chat: { open: true },
  });
  await settle();
  assert.equal(
    hudBar.classList.contains('is-assistant-open'),
    true,
    'steps aside for Chat',
  );
  voiceStore.publish({
    root: { assistantMode: 'idle', chatOpen: false },
    card: { visible: false },
    voicePanel: { hidden: false },
    chat: { open: false },
  });
  await settle();
  assert.equal(
    hudBar.classList.contains('is-assistant-open'),
    true,
    'steps aside for VoicePanel',
  );
  voiceStore.publish({
    root: { assistantMode: 'idle', chatOpen: false },
    card: { visible: false },
    voicePanel: { hidden: true },
    chat: { open: false },
  });
  await settle();
  assert.equal(
    hudBar.classList.contains('is-assistant-open'),
    false,
    'returns when assistant closes',
  );

  renderer.destroy();
  assert.equal(
    publishedRects.at(-1).count,
    0,
    'destroy zeroes collision rects',
  );
});

test('manual route labels with an existing distance are never duplicated', async (t) => {
  const renderer = stubRenderer();
  const engine = createAnnotationEngine({
    viewer: {},
    renderer,
  });
  t.after(() => engine.destroy());

  await engine.annotate(
    [
      {
        type: 'route',
        manual: true,
        label: 'Bay Corridor · 6.4 km',
        path: [
          { lon: -122.466, lat: 37.803 },
          { lon: -122.406, lat: 37.795 },
        ],
      },
      {
        type: 'route',
        manual: true,
        label: 'Bay Corridor',
        path: [
          { lon: -122.466, lat: 37.803 },
          { lon: -122.406, lat: 37.795 },
        ],
      },
    ],
    { persist: true },
  );
  const labels = engine.list().map((m) => m.label);
  assert.equal(labels[0], 'Bay Corridor · 6.4 km');
  assert.match(labels[1], /^Bay Corridor — \d/);
});

test('sampleGroundHeight rejects coarse orbital chord depths below Earth surface bounds', async () => {
  const { sampleGroundHeight } = await import('./annotationResolver.js');
  const fakeViewer = {
    scene: {
      clampToHeightSupported: true,
      clampToHeight: () => Cesium.Cartesian3.fromDegrees(-120.04, 39.1, -24208),
      globe: { getHeight: () => 1897 },
    },
    camera: {},
  };
  bindFakeCesiumScene(fakeViewer);
  const h = sampleGroundHeight(fakeViewer, -120.04, 39.1);
  assert.equal(
    h,
    1897,
    'implausible -24208m chord falls back to terrain height rather than aiming underground',
  );
});

test('kept annotation keeps ttlMs null when re-searched transiently with persist: false', async (t) => {
  const renderer = stubRenderer();
  const engine = createAnnotationEngine({
    viewer: {},
    renderer,
    resolveTarget: async (req) => ({
      lon: req.longitude ?? -120.03,
      lat: req.latitude ?? 39.09,
      height: 0,
      label: req.target || 'Lake Tahoe',
      source: 'test',
    }),
  });
  t.after(() => engine.destroy());

  const initial = await engine.annotate(
    [
      {
        type: 'pin',
        target: 'Lake Tahoe',
        label: 'Lake Tahoe',
        transient: true,
      },
    ],
    { persist: false },
  );
  const [id] = initial.ids;
  assert.equal(engine.keep(id), true);
  assert.equal(engine.list()[0].transient, false);
  assert.equal(engine.list()[0].ttlMs, null);

  // Identical re-search with transient: true and persist: false must NOT reinstate a TTL.
  const sameRes = await engine.annotate(
    [
      {
        type: 'pin',
        target: 'Lake Tahoe',
        label: 'Lake Tahoe',
        transient: true,
      },
    ],
    { persist: false },
  );
  assert.equal(sameRes.results[0].duplicate, true);
  assert.equal(engine.list()[0].transient, false);
  assert.equal(
    engine.list()[0].ttlMs,
    null,
    'kept mark preserves ttlMs: null on identical transient persist:false re-search',
  );

  // Recolored re-search (visual-swap replacement path) with transient: true and persist: false
  // must also preserve transient: false and ttlMs: null.
  const recoloredRes = await engine.annotate(
    [
      {
        type: 'pin',
        target: 'Lake Tahoe',
        label: 'Lake Tahoe',
        color: 'amber',
        transient: true,
      },
    ],
    { persist: false },
  );
  assert.equal(recoloredRes.results[0].duplicate, true);
  assert.equal(engine.count(), 1);
  assert.equal(engine.list()[0].transient, false);
  assert.equal(
    engine.list()[0].ttlMs,
    null,
    'kept mark preserves ttlMs: null on recolored transient persist:false re-search',
  );
});

test('undoClear handles async building-install rejection, cancellation, and timeout cleanly', async (t) => {
  let mode = 'sync';
  const removedIds = [];
  const updatedIds = [];
  const base = stubRenderer();
  const renderer = {
    ...base,
    add(anno, opts) {
      base.add(anno);
      if (mode === 'sync') return undefined;
      assert.equal(
        typeof opts?.isCurrent,
        'function',
        'ownership passed to renderer.add',
      );
      if (mode === 'reject') {
        return Promise.reject(new Error('tile install failed'));
      }
      if (mode === 'timeout') {
        return Promise.resolve({ status: 'timeout' });
      }
      if (mode === 'cancelled') {
        return Promise.resolve({ status: 'cancelled' });
      }
      return Promise.resolve({ status: 'installed' });
    },
    update(anno) {
      updatedIds.push(anno.id);
      base.update(anno);
    },
    remove(anno) {
      removedIds.push(anno.id);
      base.remove(anno);
    },
  };
  const engine = createAnnotationEngine({ viewer: {}, renderer });
  t.after(() => engine.destroy());

  const buildingSpec = {
    type: 'area',
    manual: true,
    label: 'The Pentagon',
    ring: [
      { lon: -77.057, lat: 38.87 },
      { lon: -77.055, lat: 38.87 },
      { lon: -77.055, lat: 38.872 },
      { lon: -77.057, lat: 38.872 },
    ],
  };

  // Case 1: async rejection during undoClear rolls back the mark and notifies listeners.
  const added1 = await engine.annotate([buildingSpec], { persist: true });
  const [id1] = added1.ids;
  engine.clear();
  let changeCalls = 0;
  const off = engine.onChange(() => {
    changeCalls += 1;
  });
  t.after(off);
  mode = 'reject';
  assert.equal(engine.undoClear(), true);
  await until(() => engine.count() === 0);
  assert.equal(
    engine.count(),
    0,
    'rejected async undoClear install rolls back mark',
  );
  assert.equal(base.live.has(id1), false, 'renderer cleaned up on rejection');
  assert.ok(removedIds.includes(id1));
  assert.ok(changeCalls >= 2, 'onChange fires on rollback');

  // Case 2: async timeout downgrades outline cleanly via installedOutcome.
  mode = 'sync';
  const added2 = await engine.annotate([buildingSpec], { persist: true });
  const [id2] = added2.ids;
  engine.clear();
  mode = 'timeout';
  assert.equal(engine.undoClear(), true);
  await until(() => engine.list()[0]?.outlineUnavailable === true);
  assert.equal(engine.count(), 1, 'timed-out outline retains caption fallback');
  assert.equal(engine.list()[0].outlineUnavailable, true);
  assert.equal(engine.list()[0].pendingOutline, false);
  assert.equal(engine.list()[0].ring, null);
  assert.ok(
    updatedIds.includes(id2),
    'renderer.update called on timeout fallback',
  );

  // Case 3: async cancelled status rolls back cleanly.
  mode = 'sync';
  engine.clear({ recordUndo: false });
  await engine.annotate([buildingSpec], { persist: true });
  engine.clear();
  mode = 'cancelled';
  assert.equal(engine.undoClear(), true);
  await until(() => engine.count() === 0);
  assert.equal(
    engine.count(),
    0,
    'cancelled async undoClear install rolls back mark',
  );
});
