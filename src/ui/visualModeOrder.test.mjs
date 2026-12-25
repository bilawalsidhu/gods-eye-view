import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import {
  STYLES,
  STYLE_KEYS,
  STYLE_ORDER,
  STYLE_PRESET_BUTTONS,
  STYLE_PRESET_DEFAULTS,
  STYLE_STATUS_LABELS,
  canonicalStyleParams,
  resolveStyleParams,
} from './visualPresets.js';
import { bindApplicationShortcuts } from './applicationShortcuts.js';
import {
  COCKPIT_VISION_MODES,
  cockpitVisionModeForStyle,
  cockpitVisionTargetStyle,
} from '../cockpitVisionPolicy.js';
import { cycleVisionMode, setVisionMode } from './cockpitInstruments.js';
import { createVisionState } from './cockpitInstrumentState.js';
import { GEV_ACTION_SCHEMAS } from '../voice/actionSchemas.js';
import {
  SHARE_VIEW_ENUMS,
  SHARE_VIEW_STYLE_DEFAULTS,
  decodeShareView,
  encodeShareView,
} from '../share/viewCodec.js';

const ORDER = ['normal', 'thermal', 'surveillance', 'retro', 'noir', 'anime'];

test('one mode order: Normal, FLIR, NVG, CRT, Noir, Anime', () => {
  assert.deepEqual(STYLE_ORDER, ORDER);
  assert.deepEqual(
    STYLE_ORDER.map((name) => STYLE_STATUS_LABELS[name]),
    ['NORMAL', 'FLIR', 'NVG', 'CRT', 'NOIR', 'ANIME'],
  );
});

test('the Look panel buttons follow the order and show their 1-6 key', () => {
  assert.deepEqual(
    STYLE_PRESET_BUTTONS.map((b) => [b.key, b.name]),
    ORDER.map((name, i) => [String(i + 1), name]),
  );
  assert.equal(
    STYLE_PRESET_BUTTONS.find((b) => b.name === 'noir').label,
    'Noir',
  );
  const vue = fs.readFileSync(
    new URL('./views/panels/VisualPresets.vue', import.meta.url),
    'utf8',
  );
  assert.match(vue, /const STYLES = STYLE_PRESET_BUTTONS;/);
});

test('keys 1-6 select the styles in the same order', () => {
  assert.deepEqual(STYLE_KEYS, {
    1: 'normal',
    2: 'thermal',
    3: 'surveillance',
    4: 'retro',
    5: 'noir',
    6: 'anime',
  });
  let listener = null;
  const picked = [];
  const binding = bindApplicationShortcuts({
    documentRef: {
      addEventListener: (_type, cb) => (listener = cb),
      removeEventListener: () => (listener = null),
    },
    actions: {
      setStyle: (name) => picked.push(name),
      toggleHud() {},
      toggleOrbit() {},
      toggleCleanView() {},
      toggleLayers() {},
      cycleDetection() {},
      toggleCctv() {},
    },
  });
  for (const key of ['1', '2', '3', '4', '5', '6'])
    listener({ key, target: { matches: () => false } });
  assert.deepEqual(picked, ORDER);
  binding.destroy();
});

test('Cockpit < PREV | NEXT > steps through the same order', () => {
  assert.deepEqual(
    COCKPIT_VISION_MODES.map(
      (mode) => cockpitVisionTargetStyle(mode) ?? 'normal',
    ),
    ORDER,
  );
  for (const style of ORDER)
    assert.equal(
      cockpitVisionTargetStyle(cockpitVisionModeForStyle(style)) ?? 'normal',
      style,
    );
  const seen = [];
  const cockpit = {
    visionMode: 'optical',
    setVisionMode(mode) {
      this.visionMode = mode;
      seen.push(mode);
    },
  };
  for (let i = 0; i < 6; i++) cycleVisionMode.call(cockpit, 1);
  assert.deepEqual(seen, [...COCKPIT_VISION_MODES.slice(1), 'optical']);
  seen.length = 0;
  cycleVisionMode.call(cockpit, -1);
  assert.deepEqual(seen, ['anime'], 'PREV from Normal wraps to the last');
  assert.equal(createVisionState('noir').label, 'NOIR');
});

test("the serialized ids stay as they were: 'noir' links and voice keep working", () => {
  const schema = GEV_ACTION_SCHEMAS.find((s) => s.name === 'set_visual_style');
  assert.deepEqual(schema.parameters.properties.style.enum, [
    'normal',
    'retro',
    'surveillance',
    'thermal',
    'anime',
    'noir',
  ]);
  // Share links encode the style by its permanent code: 'noir' is still 5.
  assert.equal(SHARE_VIEW_ENUMS.style.indexOf('noir'), 5);
  assert.equal(SHARE_VIEW_ENUMS.style.indexOf('retro'), 1);
  assert.deepEqual(
    [...ORDER].sort(),
    ['normal', ...Object.keys(STYLES)].sort(),
  );
});

test('share links: new canonical values round-trip, old links keep their meaning', () => {
  for (const style of Object.keys(STYLES)) {
    const params = canonicalStyleParams(style);
    const decoded = decodeShareView(
      encodeShareView({ style, styleParams: params }),
    );
    assert.equal(decoded.ok, true, style);
    assert.deepEqual(decoded.state.styleParams, params, style);
    // A link that carried no parameters decodes to what it was written
    // against (format v1), not to today's canonical values.
    const bare = decodeShareView(encodeShareView({ style }));
    assert.deepEqual(
      bare.state.styleParams,
      SHARE_VIEW_STYLE_DEFAULTS[style].styleParams,
    );
  }
  assert.equal(
    SHARE_VIEW_STYLE_DEFAULTS.surveillance.styleParams.scanlineStr,
    0.65,
  );
  assert.equal(SHARE_VIEW_STYLE_DEFAULTS.noir.styleParams.contrastAmt, 1.2);
  const maxGrain = STYLES.noir.uniforms.grainAmt.max;
  assert.equal(maxGrain, 2);
  const shared = encodeShareView({
    style: 'noir',
    styleParams: { grainAmt: maxGrain },
  });
  assert.equal(decodeShareView(shared).state.styleParams.grainAmt, maxGrain);
});

test('canonical parameters are the shaders own defaults, presets included', () => {
  for (const [name, shader] of Object.entries(STYLES)) {
    const params = canonicalStyleParams(name);
    for (const [key, meta] of Object.entries(shader.uniforms))
      assert.equal(params[key], meta.default, `${name}.${key}`);
    const preset = STYLE_PRESET_DEFAULTS[name]?.styleParams?.[name];
    if (preset) assert.deepEqual(preset, params, `${name} preset`);
  }
  assert.deepEqual(
    resolveStyleParams('surveillance', { gain: 0.9, nope: 3, bloom: NaN }),
    { ...canonicalStyleParams('surveillance'), gain: 0.9 },
  );
});

test('the shader looks ship with crisp, modern defaults', () => {
  const nvg = canonicalStyleParams('surveillance');
  assert.ok(nvg.scanlineStr >= 0.12 && nvg.scanlineStr <= 0.2);
  assert.ok(nvg.pixelation >= 1 && nvg.pixelation <= 1.25);
  const crt = canonicalStyleParams('retro');
  assert.equal(crt.pixelation, 1.8);
  assert.equal(crt.distortion, 0.12);
  assert.equal(crt.instability, 0.64);
  assert.equal(canonicalStyleParams('noir').grainAmt, 0.42);
  // Noir's grain moves, so it reads the style clock.
  assert.match(STYLES.noir.fragmentShader, /uniform float time;/);
  for (const name of ['retro', 'surveillance', 'thermal', 'noir'])
    assert.equal(STYLES[name].timeHz, 15, `${name} idles at 15 Hz`);
  assert.equal(STYLES.anime.timeHz, undefined);
  assert.doesNotMatch(STYLES.anime.fragmentShader, /uniform float time/);
});

async function visualSettings(t, { cockpit = null } = {}) {
  const { VisualSettings } = await import('./visualSettings.js');
  const priorDocument = globalThis.document;
  const priorWindow = globalThis.window;
  globalThis.document = {
    documentElement: { dataset: {} },
    getElementById: () => null,
  };
  globalThis.window = { dispatchEvent() {} };
  t.after(() => {
    globalThis.document = priorDocument;
    globalThis.window = priorWindow;
  });
  const hud = {
    visible: true,
    onStyleChange() {},
    setMode() {},
    setVariant() {},
    getVariant: () => 'tactical',
  };
  const claimedLanes = [];
  const detectionStyles = [];
  const owner = new VisualSettings({
    viewer: { scene: { fog: { enabled: false } } },
    elements: {},
    operations: {},
    services: {
      governorRequestRender() {},
      holdContinuousRender() {},
      releaseContinuousRender() {},
      setDetectionStyle(style) {
        detectionStyles.push(style);
      },
      setKeyholeFadeTuning() {},
    },
    readHud: () => hud,
    readCockpit: () => cockpit,
    readDataManager: () => ({ setLayerParams() {} }),
    readShareLinks: () => ({
      onStyleChange() {},
      claimRestoreLane: (lane) => claimedLanes.push(lane),
    }),
    readCelestialRing: () => null,
    readContextMode: () => null,
    readContextChanging: () => false,
    readDisplayPortalActive: () => false,
  });
  // The panel, share link and post-processing are not under test here.
  owner._publishDisplay = () => {};
  owner._syncShareState = () => {};
  owner._layoutRightPanels = () => {};
  owner._scheduleRightPanelLayout = () => {};
  owner._revealStyleParameters = () => {};
  owner._updateHudButtonState = () => {};
  owner._setBloomIntensity = () => {};
  owner._setBloomEnabled = () => {};
  owner._setSharpenIntensity = () => {};
  owner._setSharpenEnabled = () => {};
  owner._setHudVariant = () => {};
  owner._applyDetectionPreset = () => {};
  owner.setCelestialRingEnabled = () => {};
  // Crossfades step on frames nobody draws here.
  owner._visualEffects.requestFrame = () => 0;
  owner._visualEffects.cancelFrame = () => {};
  owner._initStages();
  owner._claimedLanes = claimedLanes;
  owner._detectionStyles = detectionStyles;
  t.after(() => owner.destroy());
  return owner;
}

const paramsOf = (owner, style) =>
  Object.fromEntries(
    Object.keys(STYLES[style].uniforms).map((key) => [
      key,
      owner.stages[style].uniforms[key],
    ]),
  );

async function cockpitSettings(t) {
  const cockpit = {
    active: true,
    visionMode: 'optical',
    published: [],
    publishVision(state) {
      this.published.push(state);
    },
    setVisionMode,
  };
  const owner = await visualSettings(t, { cockpit });
  cockpit.onVisionChange = (mode, active, options) =>
    owner._setCockpitVision(mode, active, options);
  return { owner, cockpit };
}

test('Cockpit vision follows style keys 1–6', async (t) => {
  const { owner, cockpit } = await cockpitSettings(t);
  let displayOpen = false;
  owner._cockpitDisclosureOpen = () => displayOpen;
  owner._setCockpitDisclosure = (name, open) => {
    if (name === 'display') displayOpen = open;
  };

  function press(key) {
    displayOpen = false;
    const style = ORDER[Number(key) - 1];
    const before = owner._detectionStyles.length;
    owner.setStyle(style);
    assert.deepEqual(
      owner._detectionStyles.slice(before),
      [style],
      `${style} detection`,
    );
    assert.deepEqual(
      cockpit.published.at(-1),
      createVisionState(cockpitVisionModeForStyle(style)),
      style,
    );
    for (const name of Object.keys(STYLES))
      assert.equal(
        owner.stages[name].uniforms.intensity,
        name === style ? 1 : 0,
        name,
      );
  }

  // Try FLIR both from Normal and while FLIR is already the map style.
  for (let i = 0; i < 2; i++) {
    press('2');
    assert.equal(displayOpen, true, 'key 2 opens Cockpit Display');
    assert.equal(owner.store.parameters.style, 'thermal');
    assert.ok(
      owner.store.parameters.rows.some((row) => row.name === 'sensitivity'),
    );
  }
  for (const key of ['3', '4', '5', '6', '1']) press(key);
  // NEXT changes Cockpit vision while the map stays on Normal.
  cycleVisionMode.call(cockpit, 1);
  assert.equal(cockpit.visionMode, 'thermal');
  assert.equal(owner.activeStyle, 'normal');
  press('1');
});

for (const mapStyle of ['thermal', 'normal']) {
  test(`a FLIR share over ${mapStyle} leaves Cockpit on NVG until exit`, async (t) => {
    const { owner, cockpit } = await cockpitSettings(t);
    owner.setStyle(mapStyle);
    if (mapStyle === 'normal') cycleVisionMode.call(cockpit, 1);
    cycleVisionMode.call(cockpit, 1);
    assert.equal(cockpit.visionMode, 'nvg');
    const beforeShare = owner._detectionStyles.length;
    await owner.restoreShareState({
      style: 'thermal',
      styleParams: { sensitivity: 0.43 },
    });
    assert.equal(owner._detectionStyles.length, beforeShare);
    assert.equal(cockpit.visionMode, 'nvg');
    assert.equal(owner.stages.surveillance.uniforms.intensity, 1);
    assert.equal(owner.stages.thermal.uniforms.intensity, 0);
    assert.equal(owner.store.parameters.style, 'surveillance');
    assert.ok(owner.store.parameters.rows.some((row) => row.name === 'gain'));
    assert.equal(owner.transitions.size, 0);
    cockpit.active = false;
    owner._setCockpitVision('optical', false);
    assert.equal(owner._detectionStyles.at(-1), 'thermal');
    assert.equal(owner.stages.surveillance.uniforms.intensity, 0);
    assert.equal(owner.stages.thermal.uniforms.intensity, 1);
    assert.equal(owner.store.parameters.style, 'thermal');
    assert.equal(
      owner.store.parameters.rows.find((row) => row.name === 'sensitivity')
        .value,
      0.43,
    );
  });
}

test('a scene shot changes the map style without replacing active Cockpit vision', async (t) => {
  const { owner, cockpit } = await cockpitSettings(t);
  cycleVisionMode.call(cockpit, 1);
  cycleVisionMode.call(cockpit, 1);
  assert.equal(cockpit.visionMode, 'nvg');
  const beforeScene = owner._detectionStyles.length;

  await owner.applyVisualState({
    style: 'thermal',
    styleParams: { thermal: { sensitivity: 0.43 } },
  });

  assert.equal(owner._detectionStyles.length, beforeScene);
  assert.deepEqual(owner._claimedLanes, ['visual']);
  assert.equal(owner.activeStyle, 'thermal');
  assert.equal(cockpit.visionMode, 'nvg');
  assert.equal(owner.stages.surveillance.uniforms.intensity, 1);
  assert.equal(owner.stages.thermal.uniforms.intensity, 0);
  assert.equal(owner.store.parameters.style, 'surveillance');

  cockpit.active = false;
  owner._setCockpitVision('optical', false);
  assert.equal(owner._detectionStyles.at(-1), 'thermal');
  assert.equal(owner.stages.surveillance.uniforms.intensity, 0);
  assert.equal(owner.stages.thermal.uniforms.intensity, 1);
  assert.equal(owner.store.parameters.style, 'thermal');
  assert.equal(owner.stages.thermal.uniforms.sensitivity, 0.43);
});

test('pressing the matching key after a deferred scene shot updates Cockpit vision and detection style', async (t) => {
  const { owner, cockpit } = await cockpitSettings(t);
  cycleVisionMode.call(cockpit, 1);
  cycleVisionMode.call(cockpit, 1);
  assert.equal(cockpit.visionMode, 'nvg');

  const beforeScene = owner._detectionStyles.length;
  await owner.applyVisualState({ style: 'thermal' });
  assert.equal(owner.activeStyle, 'thermal');
  assert.equal(cockpit.visionMode, 'nvg');
  assert.equal(owner._detectionStyles.length, beforeScene);

  owner.setStyle('thermal');
  assert.equal(cockpit.visionMode, 'thermal');
  assert.equal(owner._detectionStyles.at(-1), 'thermal');
  assert.deepEqual(owner._detectionStyles.slice(beforeScene), ['thermal']);
});

test('a panel click, a 1-6 key and Cockpit all enter a style on the same values', async (t) => {
  const cockpit = { active: true, visionMode: 'optical', setVisionMode() {} };
  const owner = await visualSettings(t, { cockpit });
  // Fresh stages already hold the canonical values: Cockpit has no raw
  // shader defaults to drift to.
  for (const style of Object.keys(STYLES))
    assert.deepEqual(paramsOf(owner, style), canonicalStyleParams(style));

  for (const style of ['thermal', 'surveillance', 'retro', 'noir', 'anime']) {
    // Something left the stage off its canonical values without the user
    // (an older build's raw write, a crossfade's leftovers).
    const [firstKey] = Object.keys(STYLES[style].uniforms);
    owner.stages[style].uniforms[firstKey] = 0.987;
    // The Look panel and the 1-6 keys both call setStyle.
    owner.setStyle(style);
    const viaPanel = paramsOf(owner, style);
    assert.deepEqual(viaPanel, canonicalStyleParams(style), `${style} panel`);
    owner.setStyle('normal');
    owner.stages[style].uniforms[firstKey] = 0.987;
    // Cockpit's < PREV | NEXT > goes through its vision mode.
    owner._setCockpitVision(cockpitVisionModeForStyle(style), true);
    assert.deepEqual(paramsOf(owner, style), viaPanel, `${style} cockpit`);
    owner._setCockpitVision('optical', false);
  }
});

test('a value the user set by hand survives every way back into the style', async (t) => {
  const { owner } = await cockpitSettings(t);
  owner.setStyle('surveillance');
  owner.setStyleParameter('gain', 0.83);
  owner.setStyle('normal');
  owner.setStyle('surveillance');
  assert.equal(owner.stages.surveillance.uniforms.gain, 0.83, 'panel / key');
  owner.setStyle('normal');
  owner._setCockpitVision('nvg', true);
  assert.equal(owner.stages.surveillance.uniforms.gain, 0.83, 'cockpit');
  assert.equal(
    owner.stages.surveillance.uniforms.bloom,
    canonicalStyleParams('surveillance').bloom,
  );
  owner._setCockpitVision('optical', false);
  // Visual's reset puts every style back on its canonical values.
  owner._resetStyleParams();
  assert.deepEqual(
    paramsOf(owner, 'surveillance'),
    canonicalStyleParams('surveillance'),
  );
  owner.setStyle('normal');
  owner.setStyle('surveillance');
  assert.equal(
    owner.stages.surveillance.uniforms.gain,
    canonicalStyleParams('surveillance').gain,
  );
});

test('setStyle skips revealing the standard Display panel while Cockpit is active on the same style', async (t) => {
  const cockpit = {
    active: true,
    visionMode: 'optical',
    setVisionMode(mode) {
      this.visionMode = mode;
    },
  };
  const owner = await visualSettings(t, { cockpit });
  owner.setStyle('thermal');
  const reveal = t.mock.method(owner, '_revealStyleParameters', () => {});
  owner.setStyle('thermal');
  assert.equal(reveal.mock.callCount(), 0);
  cockpit.active = false;
  owner.setStyle('thermal');
  assert.equal(reveal.mock.callCount(), 1);
});
