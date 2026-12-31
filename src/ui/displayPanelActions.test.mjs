// src/ui/displayPanelActions.test.mjs — the Display panel's controls, the
// clean-view exit and the Visual panel's presets call the Display controls'
// owner through the display store, and only while it is connected.
import '../testSupport/registerDom.mjs';
import '../testSupport/stubMgrs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApplication } from 'gods-eye-view/application';
import { createApp, h, nextTick } from 'vue';
import { createPinia, getActivePinia } from 'pinia';
import { fakeInput } from '../input/testDoubles.mjs';
import { fakeCameraPort } from '../testSupport/fakeCameraPort.mjs';
import { memoryStorage } from '../testSupport/memoryStorage.mjs';
import { shellServices } from '../testSupport/shellServices.mjs';
import {
  CYBER_SONAR_DEFAULTS,
  applyCyberSonarSettings,
  isCyberSonarEnabled,
  readCyberSonarSettings,
  setCyberSonarEnabled,
} from '../cyberSonar.js';
import { bindRenderer } from '../render/rendererOf.js';
import { createStubRenderer } from '../render/stub/index.js';
import { createViewFrameRate } from '../viewFrameRate.js';
import { createViewQuality } from '../viewQuality.js';
import { createViewSky } from '../viewSky.js';
import { useAreasStore } from './stores/areas.js';
import { useDisplayStore } from './stores/display.js';
import { useThemePickerStore } from './stores/themePicker.js';
import { getPageTheme, setPageTheme } from './pageTheme.js';
import { DisplayBindings } from './displayBindings.js';
import { VisualSettings } from './visualSettings.js';
import { applicationPinia } from './vueRuntime.js';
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

test('buttons, sliders, the layout select and the Scope toggle call their actions', async (t) => {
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
  $('scope-toggle').click();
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
  assert.equal($('draw-toggle').getAttribute('aria-checked'), 'true');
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

function resetFixture(t) {
  const store = mount(t);
  const calls = [];
  const settings = { sonarReset: 0 };
  store.connect({
    resetQualityPreset: () => calls.push(['resetQualityPreset']),
    resetFrameRate: () => calls.push(['resetFrameRate']),
    resetSky: () => calls.push(['resetSky']),
  });
  const bindings = new DisplayBindings({
    viewer: null,
    services: { isScopeMaskEnabled: () => true, cycleDetectionMode: () => {} },
    operations: {
      setStyle: (style, options) => calls.push(['style', style, options]),
      _resetStyleParams: () => calls.push(['styleParams']),
      _setHudStyle: (value) => (settings.hudStyle = value),
      _resetCyberSonar: () => {
        settings.sonarReset++;
        calls.push(['resetCyberSonar']);
      },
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
    sonarReset: 1,
  });
  assert.deepEqual(calls, [
    ['claim', 'visual'],
    ['style', 'normal', undefined],
    ['styleParams'],
    ['postDefaults'],
    ['resetCyberSonar'],
    ['resetQualityPreset'],
    ['resetFrameRate'],
    ['resetSky'],
    ['allocation', 'WEIGHTED'],
    ['scope', { enabled: true, featherPct: 100, opacityPct: 100 }],
    ['models3d', true],
    ['models3dMode', 'proximity'],
    ['models3dRow'],
    ['claimDetection'],
    ['adoptDetection'],
    ['share'],
  ]);
  // A look tile and its key ask for the same look.
  calls.length = 0;
  const order = ['normal', 'thermal', 'surveillance', 'retro', 'noir', 'anime'];
  for (const [index, style] of order.entries()) {
    document.querySelector(`#pp-toggles [data-style="${style}"]`).click();
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: String(index + 1), bubbles: true }),
    );
  }
  assert.deepEqual(
    calls,
    order.flatMap((style) => [
      ['style', style, undefined],
      ['style', style, undefined],
    ]),
  );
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

test('Visual reset restores HUD layout, style and Sonar defaults', (t) => {
  const { bindings, store } = resetFixture(t);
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
  const savedSonarEnabled = isCyberSonarEnabled();
  const savedSonarSettings = readCyberSonarSettings();
  t.after(() => {
    setCyberSonarEnabled(savedSonarEnabled);
    applyCyberSonarSettings(savedSonarSettings);
  });
  const owner = new VisualSettings({
    viewer: null,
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
  t.after(() => owner.destroy());
  bindings._applyGlobalPostDefaults = () => owner._applyGlobalPostDefaults();
  bindings._setHudStyle = (value) => owner._setHudStyle(value);
  bindings._resetCyberSonar = () => owner._resetCyberSonar();
  setCyberSonarEnabled(true);
  applyCyberSonarSettings({ ...CYBER_SONAR_DEFAULTS, rings: 12, opacity: 50 });
  owner._syncHudControls();
  owner._syncCyberSonarControl();
  assert.equal(store.view.hud.variant, 'minimal');
  assert.equal(store.view.sonar.enabled, true);
  store.act('resetVisual');
  assert.equal(hud.variant, 'tactical');
  assert.equal(hud.style, 'dual-reg');
  assert.equal(store.view.hud.variant, 'tactical');
  assert.equal(store.view.hud.style, 'dual-reg');
  assert.equal(isCyberSonarEnabled(), false);
  assert.deepEqual(readCyberSonarSettings(), CYBER_SONAR_DEFAULTS);
  assert.equal(store.view.sonar.enabled, false);
});

test('Anime fade scales the chosen Milky Way brightness across slider moves and resetSky', (t) => {
  const store = mount(t);
  const renderer = createStubRenderer();
  const host = {};
  const unbind = bindRenderer(host, renderer);
  const boot = renderer.globe.sky.get();
  const storage = memoryStorage();
  const owner = new VisualSettings({
    viewer: host,
    store,
    readHud: () => ({
      getVariant: () => 'tactical',
      setVariant() {},
      getHudStyle: () => 'dual-reg',
      setHudStyle() {},
      setMode() {},
    }),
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
  owner._initStages();
  const sky = createViewSky(host, {
    store,
    storage,
    milkyWayScale: () => 1 - (owner.stages.anime.uniforms.intensity ?? 0),
  });
  t.after(() => {
    sky.destroy();
    owner.destroy();
    unbind();
    renderer.destroy();
  });

  store.act('setSkyMilkyWay', 20);
  owner._setStageIntensity(owner.stages.anime, 0.5);
  assert.ok(Math.abs(renderer.globe.sky.get().milkyWay - 0.1) < 1e-9);
  assert.equal(store.sky.milkyWay, 20);

  owner._setStageIntensity(owner.stages.anime, 1);
  store.act('setSkyMilkyWay', 80);
  assert.equal(renderer.globe.sky.get().milkyWay, 0);
  assert.equal(store.sky.milkyWay, 80);

  owner._setStageIntensity(owner.stages.anime, 0.5);
  store.act('resetSky');
  assert.ok(
    Math.abs(renderer.globe.sky.get().milkyWay - boot.milkyWay * 0.5) < 1e-9,
  );
  assert.equal(store.sky.milkyWay, Math.round(boot.milkyWay * 100));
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
  assert.ok($('hud-short-window-note'));
  assert.equal(
    $('hud-short-window-note').textContent,
    'Hidden in windows 640px tall or less',
  );

  store.publish({
    ...base,
    hud: { visible: false, variant: 'minimal', style: 'vault' },
  });
  await nextTick();
  assert.equal($('hud-short-window-note'), null);
});

test('StyleManager DisplayBindings wires _resetCyberSonar into resetVisual and resets following controls', async (t) => {
  const storage = memoryStorage();
  const priorStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    'localStorage',
  );
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: storage,
  });
  const savedSonarEnabled = isCyberSonarEnabled();
  const savedSonarSettings = readCyberSonarSettings();
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(null, { status: 503 }),
  );
  document.body.replaceChildren();
  const renderer = createStubRenderer();
  const boot = renderer.globe.sky.get();
  const viewer = { scene: {} };
  const input = fakeInput(viewer);
  const noop = () => {};
  const { port } = fakeCameraPort({ pose: { height: 20_000_000 } });
  const unbind = bindRenderer(viewer, {
    ...renderer,
    camera: {
      ...renderer.camera,
      ...port,
      setView: noop,
      cancelFlight: noop,
      flyToBounds: noop,
    },
    globe: { ...renderer.globe, weather: {} },
  });
  const services = shellServices();
  const app = createApplication({
    createScene: () => ({
      viewer,
      renderer,
      operations: { surface: { controlServices: {} }, requests: {} },
    }),
    createControls: async ({ scene, defer }) => {
      const { createApplicationControls } =
        await import('gods-eye-view/application/controls');
      return createApplicationControls({
        scene,
        defer,
        services,
        catalog: {
          get: (id) =>
            id === 'wildlife-sightings'
              ? { subscribeSelection: () => noop }
              : { id, endTuning: noop },
        },
        loaderStatus: document.createElement('span'),
      });
    },
    createData: noop,
    createTools: noop,
  });
  t.after(async () => {
    try {
      await app.destroy();
    } finally {
      unbind();
      input.destroy();
      renderer.destroy();
      setCyberSonarEnabled(savedSonarEnabled);
      applyCyberSonarSettings(savedSonarSettings);
      setPageTheme('');
      if (priorStorage)
        Object.defineProperty(globalThis, 'localStorage', priorStorage);
      else delete globalThis.localStorage;
    }
  });
  await app.start();
  const store = useDisplayStore(applicationPinia());
  store.act('toggleSonar');
  store.act('setSonarRings', 12);
  store.act('setSonarOpacity', 50);
  store.act('setQualityPreset', 'low');
  store.act('setFrameRate', 30);
  store.act('setSkyMilkyWay', 80);
  setPageTheme('ember');
  assert.equal(isCyberSonarEnabled(), true);
  assert.equal(readCyberSonarSettings().rings, 12);
  assert.equal(readCyberSonarSettings().opacity, 50);
  assert.equal(store.quality.preset, 'low');
  assert.equal(store.frameRate.fps, 30);
  assert.equal(store.sky.milkyWay, 80);

  store.act('resetVisual');
  assert.equal(isCyberSonarEnabled(), false);
  assert.equal(store.view.sonar.enabled, false);
  assert.equal(readCyberSonarSettings().rings, CYBER_SONAR_DEFAULTS.rings);
  assert.equal(readCyberSonarSettings().opacity, CYBER_SONAR_DEFAULTS.opacity);
  assert.equal(store.quality.preset, 'auto');
  assert.equal(store.frameRate.fps, 60);
  assert.equal(store.sky.milkyWay, Math.round(boot.milkyWay * 100));
  assert.equal(getPageTheme(), '', 'the color theme is Classic again');

  // An application that offers the themes itself keeps its choice.
  useThemePickerStore(applicationPinia()).shown = false;
  setPageTheme('ember');
  store.act('resetVisual');
  assert.equal(getPageTheme(), 'ember');
});
