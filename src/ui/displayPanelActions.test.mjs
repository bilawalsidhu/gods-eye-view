// src/ui/displayPanelActions.test.mjs — the Display panel's controls, the
// clean-view exit and the Visual panel's presets call the Display controls'
// owner through the display store, and only while it is connected.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, h, nextTick } from 'vue';
import { createPinia, getActivePinia } from 'pinia';
import { bindRenderer } from '../render/rendererOf.js';
import { createStubRenderer } from '../render/stub/index.js';
import { memoryStorage } from '../testSupport/memoryStorage.mjs';
import { createViewFrameRate } from '../viewFrameRate.js';
import { createViewQuality } from '../viewQuality.js';
import { createViewSky } from '../viewSky.js';
import { TRANSITION_DURATION_MS } from './visualPresets.js';
import { useAreasStore } from './stores/areas.js';
import { useDisplayStore } from './stores/display.js';
import { DisplayBindings } from './displayBindings.js';
import { VisualSettings } from './visualSettings.js';
import CommandDockView from './views/CommandDockView.vue';
import DisplayControlsView from './views/DisplayControlsView.vue';
import { CONTEXT_SHOW_VIEW_EVENT } from './contextEvents.js';
import DrawControls from './views/panels/DrawControls.vue';
import DrawSettings from './views/panels/DrawSettings.vue';

function mount(t) {
  document.body.replaceChildren();
  const pinia = createPinia();
  const store = useDisplayStore(pinia);
  const app = createApp({
    // Draw sits in TOOLS now; it answers through the same store.
    // Its shape and colour are in Context (DrawSettings).
    render: () => [
      h(DisplayControlsView),
      h(CommandDockView),
      h(DrawControls),
      h(DrawSettings),
    ],
  }).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  return store;
}
const $ = (id) => document.getElementById(id);
function recorder(store) {
  const calls = [];
  const actions = new Proxy(
    {},
    {
      get:
        (_, name) =>
        (...args) =>
          calls.push([name, ...args]),
    },
  );
  return { calls, token: store.connect(actions) };
}
function input(el, value, type = 'input') {
  el.value = String(value);
  el.dispatchEvent(new Event(type, { bubbles: true }));
}

test('buttons, sliders, the layout select and the Scope checkbox call their actions', async (t) => {
  const store = mount(t);
  const { calls } = recorder(store);
  for (const id of [
    'hud-toggle',
    'cyber-sonar-toggle',
    'detection-toggle',
    'models3d-toggle',
    'celestial-toggle',
    'clean-view-toggle',
    'bloom-toggle',
    'sharpen-toggle',
    'clean-view-exit',
  ])
    $(id).click();
  input($('hud-layout-select'), 'minimal', 'change');
  input($('cyber-sonar-rings'), 5);
  input($('cyber-sonar-range'), 90);
  input($('cyber-sonar-intensity'), 40);
  input($('cyber-sonar-opacity'), 60);
  input($('cyber-sonar-sector'), 30);
  input($('detection-density-slider'), 75);
  input($('detection-fade-slider'), 12);
  input($('detection-opacity-slider'), 3);
  input($('scope-feather-slider'), 150);
  input($('bloom-intensity-slider'), 24);
  input($('sharpen-intensity-slider'), 37);
  $('scope-toggle').checked = false;
  $('scope-toggle').dispatchEvent(new Event('change', { bubbles: true }));
  assert.deepEqual(calls, [
    ['toggleHud'],
    ['toggleSonar'],
    ['cycleDetection'],
    ['toggleModels'],
    ['toggleCelestial'],
    ['toggleCleanView'],
    ['toggleBloom'],
    ['toggleSharpen'],
    ['exitCleanView'],
    ['setHudLayout', 'minimal'],
    ['setSonarRings', 5],
    ['setSonarRange', 90],
    ['setSonarIntensity', 40],
    ['setSonarOpacity', 60],
    ['setSonarSector', 30],
    // Density passes the slider's own value, as it always has.
    ['setDensity', 75],
    ['setFade', 12],
    ['setOutsideOpacity', 3],
    ['setScopeFeather', 150],
    ['setBloomIntensity', 24],
    ['setSharpenIntensity', 37],
    ['setScopeEnabled', false],
  ]);
});

test('the Draw controls call the draw tool and show what it publishes', async (t) => {
  const store = mount(t);
  const { calls } = recorder(store);
  const shown = [];
  const listen = (event) => shown.push(event.detail);
  globalThis.addEventListener(CONTEXT_SHOW_VIEW_EVENT, listen);
  t.after(() =>
    globalThis.removeEventListener(CONTEXT_SHOW_VIEW_EVENT, listen),
  );
  const areas = useAreasStore(getActivePinia());
  areas.openArea('drawn:anno-1');
  const revealed = areas.revealRevision;
  $('draw-toggle').click();
  assert.deepEqual(shown, [], 'Inspect is not asked for');
  assert.equal(areas.shown, true, 'turning Draw on shows Context ▸ Areas');
  assert.equal(areas.openId, null, 'on its list, where Draw’s settings are');
  assert.equal(areas.revealRevision, revealed + 1, 'brought forward');
  assert.equal(
    document.querySelector('[data-shape="rect"]').getAttribute('aria-label'),
    'Box',
    'the rectangle shape is called Box',
  );
  document.querySelector('[data-shape="pin"]').click();
  assert.equal(
    document.querySelector('#draw-colors'),
    null,
    'one circle, no row of colours',
  );
  document.querySelector('#draw-mode-row .color-bubble__circle').click();
  await nextTick();
  document.querySelector('#draw-colors [data-color="red"]').click();
  assert.deepEqual(calls, [
    ['toggleDraw'],
    ['setDrawShape', 'pin'],
    ['setDrawColor', 'red'],
  ]);
  assert.equal($('draw-clear'), null, 'the map’s own Clear clears the board');
  store.publishDraw({
    active: true,
    shape: 'line',
    color: 'green',
    hint: 'Click to add points.',
    marks: [],
  });
  await nextTick();
  const line = document.querySelector('[data-shape="line"]');
  assert.equal(line.getAttribute('aria-checked'), 'true');
  assert.ok(line.classList.contains('active'));
  assert.equal(
    document.querySelector('#draw-mode-row .color-bubble__circle').dataset
      .color,
    'green',
    'the circle shows the next shape’s colour',
  );
  assert.equal($('draw-hint').textContent, 'Click to add points.');
  assert.equal($('draw-toggle').getAttribute('aria-pressed'), 'true');
  $('draw-toggle').click();
  assert.equal(
    areas.revealRevision,
    revealed + 1,
    'turning Draw off leaves Context as it is',
  );
});

test('style, allocation and model choices keep their ids and data attributes', async (t) => {
  const store = mount(t);
  const { calls } = recorder(store);
  document
    .querySelector('#pp-toggles .visual-presets [data-style="thermal"]')
    .click();
  $('detection-allocation-weighted').click();
  $('models3d-mode-all').click();
  $('models3d-mode-proximity').click();
  assert.deepEqual(calls, [
    ['setStyle', 'thermal'],
    ['setAllocation', 'WEIGHTED'],
    ['setModelsMode', 'all'],
    ['setModelsMode', 'proximity'],
  ]);
  assert.equal(
    $('detection-allocation-weighted').dataset.allocation,
    'WEIGHTED',
  );
  assert.equal($('models3d-mode-all').dataset.mode, 'all');
  // Their selection follows what the owners present.
  assert.equal(
    $('models3d-mode-proximity').getAttribute('aria-checked'),
    'true',
  );
  store.publishModels3d({ pressed: true, mode: 'all' });
  await nextTick();
  assert.equal($('models3d-mode-all').getAttribute('aria-checked'), 'true');
  assert.ok($('models3d-mode-all').classList.contains('active'));
});

test('a detached or replaced owner hears nothing', (t) => {
  const store = mount(t);
  const first = recorder(store);
  $('bloom-toggle').click();
  store.detach(first.token);
  $('bloom-toggle').click();
  const second = recorder(store);
  store.detach(first.token);
  $('bloom-toggle').click();
  assert.deepEqual(first.calls, [['toggleBloom']]);
  assert.deepEqual(second.calls, [['toggleBloom']]);
});

test('DisplayBindings answers the controls from init until destroy', (t) => {
  const store = mount(t);
  const calls = [];
  const bindings = new DisplayBindings({
    viewer: null,
    services: { isScopeMaskEnabled: () => false, cycleDetectionMode: () => {} },
    operations: {
      _setScope: () => {},
      _setBloomEnabled: (enabled) => calls.push(['bloom', enabled]),
    },
    readState: () => ({ bloomEnabled: false }),
    claimDetection: () => {},
    displayStore: store,
  });
  bindings._initUI();
  // Initialising again replaces its own connection rather than stacking one.
  bindings._initUI();
  $('bloom-toggle').click();
  assert.deepEqual(calls, [['bloom', true]]);
  // A newer owner takes over; the old one's destroy leaves it connected.
  const next = recorder(store);
  bindings.destroy();
  $('bloom-toggle').click();
  assert.deepEqual(calls, [['bloom', true]]);
  assert.deepEqual(next.calls, [['toggleBloom']]);
  store.detach(next.token);
  bindings._initUI();
  bindings.destroy();
  $('bloom-toggle').click();
  assert.deepEqual(calls, [['bloom', true]]);
});

test('several owners answer their own actions, the newest first', (t) => {
  const store = mount(t);
  const calls = [];
  const owner = (tag, names) =>
    store.connect(
      Object.fromEntries(
        names.map((name) => [name, () => calls.push([tag, name])]),
      ),
    );
  const display = owner('display', ['toggleBloom', 'setStyle']);
  const draw = owner('draw', ['toggleDraw']);
  const newer = owner('newer', ['toggleBloom']);
  $('bloom-toggle').click();
  $('draw-toggle').click();
  store.detach(newer);
  $('bloom-toggle').click();
  store.detach(draw);
  $('draw-toggle').click();
  store.detach(display);
  $('bloom-toggle').click();
  assert.deepEqual(calls, [
    ['newer', 'toggleBloom'],
    ['draw', 'toggleDraw'],
    ['display', 'toggleBloom'],
  ]);
});

test('the Visual panel’s scope opacity, reset and presets call their actions', async (t) => {
  const store = mount(t);
  const { calls } = recorder(store);
  const selected = [];
  store.connectMapSource({ select: async (id) => selected.push(id) });
  store.publishMapSource({
    status: { text: 'OSM', warn: false },
    chips: [
      { id: 'photoreal', label: 'Google 3D', available: false },
      { id: 'osm', label: 'OSM', available: true, active: true },
    ],
  });
  await nextTick();
  input($('scope-opacity-slider'), 60);
  document.querySelector('#pp-toggles .pp-reset-btn').click();
  const presets = document.querySelector('#pp-toggles .visual-presets');
  presets.querySelector('[data-style="noir"]').click();
  const chips = presets.querySelectorAll('.visual-presets__chip');
  chips[0].click();
  chips[1].click();
  assert.deepEqual(calls, [
    ['setScopeOpacity', 60],
    ['resetVisual'],
    ['setStyle', 'noir'],
  ]);
  assert.deepEqual(selected, ['osm'], 'an unavailable source is not selected');
  // The presets follow the published style.
  assert.equal(
    presets.querySelector('[data-style="normal"]').getAttribute('aria-pressed'),
    'true',
  );
  store.publishStyle({ name: 'noir', label: 'NOIR' });
  await nextTick();
  assert.equal(
    presets.querySelector('[data-style="noir"]').getAttribute('aria-pressed'),
    'true',
  );
  assert.equal(
    presets.querySelector('[data-style="normal"]').getAttribute('aria-pressed'),
    'false',
  );
});

function resetFixture(t, readAnimeIntensity = () => 0) {
  const store = mount(t);
  const calls = [];
  const settings = { sonar: {} };
  store.connect({
    resetQualityPreset: () => calls.push(['resetQualityPreset']),
    setFrameRate: (value) => (settings.fps = value),
    resetSky: (milkyWayVisibility) =>
      calls.push(['resetSky', milkyWayVisibility]),
  });
  const bindings = new DisplayBindings({
    viewer: null,
    services: { isScopeMaskEnabled: () => true, cycleDetectionMode: () => {} },
    operations: {
      setStyle: (style, options) => calls.push(['style', style, options]),
      _resetStyleParams: () => calls.push(['styleParams']),
      _setHudStyle: (value) => (settings.hudStyle = value),
      _setCyberSonarEnabled: (value) => (settings.sonar.enabled = value),
      _setCyberSonarSetting: (key, value) => (settings.sonar[key] = value),
      _applyGlobalPostDefaults: () => calls.push(['postDefaults']),
      _setDetectionAllocation: (value) => calls.push(['allocation', value]),
      _setScope: (scope) => calls.push(['scope', scope]),
      _setModels3dEnabled: (on) => calls.push(['models3d', on]),
      _setModels3dMode: (mode) => calls.push(['models3dMode', mode]),
      _syncModels3dModeRow: () => calls.push(['models3dRow']),
      _syncShareState: () => calls.push(['share']),
      _adoptDetectionAsRestore: () => calls.push(['adoptDetection']),
    },
    readState: () => ({
      animeIntensity: readAnimeIntensity(),
      shareLinkManager: {
        claimRestoreLane: (lane) => calls.push(['claim', lane]),
      },
    }),
    claimDetection: () => calls.push(['claimDetection']),
    displayStore: store,
  });
  bindings._initUI();
  t.after(() => bindings.destroy());
  calls.length = 0;
  return { bindings, store, calls, settings };
}

test('DisplayBindings sets the scope opacity and resets Visual to its defaults', (t) => {
  const { calls, settings } = resetFixture(t);
  input($('scope-opacity-slider'), 65);
  assert.deepEqual(calls, [
    ['claim', 'visual'],
    ['scope', { opacityPct: 65 }],
    ['share'],
  ]);
  calls.length = 0;
  document.querySelector('#pp-toggles .pp-reset-btn').click();
  assert.deepEqual(settings, {
    hudStyle: 'dual-reg',
    fps: 60,
    sonar: {
      enabled: false,
      rings: 8,
      range: 100,
      intensity: 70,
      opacity: 84,
      sector: 24,
    },
  });
  assert.deepEqual(calls, [
    ['claim', 'visual'],
    ['style', 'normal', undefined],
    ['styleParams'],
    ['postDefaults'],
    ['resetQualityPreset'],
    ['resetSky', 1],
    ['allocation', 'WEIGHTED'],
    ['scope', { enabled: true, featherPct: 100, opacityPct: 100 }],
    ['models3d', true],
    ['models3dMode', 'proximity'],
    ['models3dRow'],
    ['claimDetection'],
    ['adoptDetection'],
    ['share'],
  ]);
});

test('Visual reset persists Auto and 60 even if another tab changed storage', (t) => {
  const { store } = resetFixture(t);
  const storage = memoryStorage();
  const quality = createViewQuality({ store, storage, quality: { set() {} } });
  const rate = createViewFrameRate({ store, storage, apply() {} });
  t.after(() => {
    quality.destroy();
    rate.destroy();
  });
  const keys = ['godsEyeView.qualityPreset', 'godsEyeView.frameRate'];
  storage.setItem(keys[0], 'low');
  storage.setItem(keys[1], '120');
  store.act('setQualityPreset', 'auto');
  store.act('setFrameRate', 60);
  assert.deepEqual(keys.map(storage.getItem), ['low', '120']);
  store.act('resetVisual');
  assert.deepEqual(keys.map(storage.getItem), ['auto', '60']);
});

test('Visual reset restores the HUD layout and fades the Milky Way back without a flash', (t) => {
  let owner;
  const { bindings, store } = resetFixture(
    t,
    () => owner?.stages.anime?.uniforms.intensity ?? 0,
  );
  const viewer = {};
  const renderer = createStubRenderer();
  const unbind = bindRenderer(viewer, renderer);
  const sky = renderer.globe.sky;
  const boot = sky.get().milkyWay;
  const view = createViewSky(viewer, { store, storage: memoryStorage() });
  const hud = {
    variant: 'minimal',
    style: 'vault',
    visible: false,
    getVariant() {
      return this.variant;
    },
    setVariant(value) {
      this.variant = value;
    },
    getHudStyle() {
      return this.style;
    },
    setHudStyle(value) {
      this.style = value;
    },
    setMode(value) {
      this.visible = value === 'on';
    },
  };
  owner = new VisualSettings({
    viewer,
    store,
    readHud: () => hud,
    operations: {
      _layoutRightPanels() {},
      _setDetectionAllocation() {},
      _setDetectionDensity() {},
      _setDetectionFade() {},
      _setDetectionMode() {},
      _scheduleAdaptivePanelLayout() {},
      _syncShareState() {},
      setCelestialRingEnabled() {},
    },
    services: {
      governorRequestRender() {},
      holdContinuousRender() {},
      releaseContinuousRender() {},
    },
  });
  t.after(() => {
    owner.destroy();
    view.destroy();
    unbind();
    renderer.destroy();
  });
  owner._initStages();
  const effects = owner._visualEffects;
  let now = 0;
  let frame;
  effects.now = () => now;
  effects.requestFrame = (callback) => (frame = callback);
  effects.cancelFrame = () => {};
  store.act('setSkyMilkyWay', 20);
  owner._setStageIntensity(owner.stages.anime, 1);
  bindings.setStyle = () => owner._startTransition('anime', 1, 0);
  bindings._applyGlobalPostDefaults = () => owner._applyGlobalPostDefaults();
  bindings._setHudStyle = (value) => owner._setHudStyle(value);
  owner._syncHudControls();
  assert.equal(store.view.hud.variant, 'minimal');
  store.act('resetVisual');
  assert.equal(sky.get().milkyWay, 0);
  assert.equal(hud.variant, 'tactical');
  assert.equal(hud.style, 'dual-reg');
  assert.equal(store.view.hud.variant, 'tactical');
  assert.equal(store.view.hud.style, 'dual-reg');
  now = TRANSITION_DURATION_MS / 2;
  frame();
  const halfway = sky.get().milkyWay;
  store.act('setSkySwitch', 'stars', false);
  now = TRANSITION_DURATION_MS;
  frame();
  assert.equal(sky.get().milkyWay, boot);
  assert.equal(halfway, boot / 2);
  assert.equal(store.sky.milkyWay, boot * 100);
});

test('a reset inside Contacts makes the shown detection what leaving puts back', () => {
  const adopt = VisualSettings.prototype.adoptDetectionAsRestore;
  const live = { detectionMode: 'DENSE', densityPct: 75 };
  const inContacts = {
    _contactsDetectionRestore: { mode: 'OFF', densityPct: 50 },
    getDetectionState: () => live,
  };
  adopt.call(inContacts);
  assert.deepEqual(inContacts._contactsDetectionRestore, {
    mode: 'DENSE',
    densityPct: 75,
  });
  // Outside Contacts there is no saved state to change.
  const outside = {
    _contactsDetectionRestore: null,
    getDetectionState: () => live,
  };
  adopt.call(outside);
  assert.equal(outside._contactsDetectionRestore, null);
});

test('the HUD style select is shown for Tactical HUD and dispatches setHudStyle', async (t) => {
  const store = mount(t);
  const { calls } = recorder(store);
  const base = {
    bloom: { active: false, intensity: 50 },
    sharpen: { active: false, intensity: 50 },
    detection: { mode: 'OFF', enabled: false },
    sonar: { enabled: false },
    scope: { enabled: true, featherPct: 100, opacityPct: 100 },
    celestial: false,
  };
  store.publish({
    ...base,
    hud: { visible: true, variant: 'tactical', style: 'dual-reg' },
  });
  await nextTick();
  assert.equal($('hud-style-row').classList.contains('visible'), true);
  assert.equal($('hud-style-select').value, 'dual-reg');

  input($('hud-style-select'), 'vault', 'change');
  assert.deepEqual(calls, [['setHudStyle', 'vault']]);

  store.publish({
    ...base,
    hud: { visible: true, variant: 'minimal', style: 'vault' },
  });
  await nextTick();
  assert.equal($('hud-style-row').classList.contains('visible'), false);
});
