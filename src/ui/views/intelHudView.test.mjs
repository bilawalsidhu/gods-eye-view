// src/ui/views/intelHudView.test.mjs — the Intel HUD view renders what
// IntelHUD publishes: strictly 2 top-left lines (clearance + telemetry),
// visibility, layout variant, visual styles, replay state, and colors.
import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { registerHooks } from 'node:module';
import { presentSelectedVessel } from '../../hudReadouts.js';
import { useHudStore } from '../stores/hud.js';
import { setLocale } from '../../i18n/index.js';
import IntelHudView from './IntelHudView.vue';
import {
  bindFakeCesiumCamera,
  fakeCameraPort,
  followEntity,
} from '../../testSupport/fakeCameraPort.mjs';
import { toDegrees as deg } from '../../geo/index.js';
import { assertSameNode } from '../../testSupport/domAssert.mjs';
import { worldClock } from '../../time/worldClock.js';
import { entityRecord } from '../../data/entityRecords.js';
import {
  DEFAULT_HUD_STYLE,
  HUD_STYLES,
  HUD_STYLE_STORAGE_KEY,
  normalizeHudStyle,
  readSavedHudStyle,
  saveHudStyle,
} from '../../hudLayouts.js';

const MGRS_STUB_URL = 'gev-test-stub:mgrs';
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'mgrs') return { url: MGRS_STUB_URL, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === MGRS_STUB_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source:
          'export function forward() { return "10SEG55776339"; }\nexport default { forward };\n',
      };
    }
    return next(url, context);
  },
});

const { IntelHUD } = await import('../../hud.js');

function mount(t, options = {}) {
  document.body.replaceChildren();
  const pinia = createPinia();
  const store = useHudStore(pinia);
  const app = createApp(IntelHudView).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  const camera = fakeCameraPort({
    pose: { lat: deg(0.7), lon: deg(-1.2), height: 500 },
  });
  const hud = new IntelHUD(
    {},
    {
      camera: camera.port,
      publish: (view) => store.publish(view),
      ...options,
    },
  );
  t.after(() => {
    hud.destroy();
    presentSelectedVessel(null);
    app.unmount();
  });
  return { hud, camera, store, root: document.getElementById('intel-hud') };
}

test('the corners are in the document from mount, before IntelHUD presents them', (t) => {
  document.body.replaceChildren();
  const pinia = createPinia();
  const app = createApp(IntelHudView).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  // The panel layout controllers query these synchronously at registration.
  const root = document.getElementById('intel-hud');
  assert.equal(root.querySelectorAll('.hud-corner').length, 4);
  assert.equal(root.querySelectorAll('.hud-edge').length, 2);
  assert.equal(root.className, '');
  assert.equal(root.hasAttribute('data-variant'), false);
  assert.equal(root.getAttribute('style'), null);
  assert.equal(document.getElementById('hud-summary').textContent, '');
  assert.equal(root.querySelector('.hud-rec').textContent, '●');
});

test('the first view renders strictly 2 top-left lines with universal amber clearance and zero fake props', async (t) => {
  const { root } = mount(t);
  await nextTick();
  assert.equal(root.className, '');
  assert.equal(root.dataset.variant, 'tactical');
  assert.deepEqual(
    [...root.children].map((child) => child.className),
    [
      'hud-sonar',
      'hud-corner hud-top-left',
      'hud-corner hud-top-right',
      'hud-corner hud-bottom-left',
      'hud-corner hud-bottom-right',
      'hud-edge hud-left-edge',
      'hud-edge hud-right-edge',
      'hud-bottom-bar',
    ],
  );
  // Two-tone single-line header + 2-line telemetry body (.hud-where + #hud-summary).
  const topLeft = root.querySelector('.hud-top-left');
  assert.equal(topLeft.querySelector('.hud-system'), null);
  assert.equal(topLeft.querySelector('#hud-mode'), null);
  assert.equal(topLeft.querySelector('.hud-summary-label'), null);
  assert.equal(
    topLeft.querySelector('.hud-clearance-tier').textContent,
    'ALL-SOURCE',
  );
  assert.equal(
    topLeft.querySelector('.hud-clearance-handle').textContent,
    'OSINT',
  );
  assert.equal(
    topLeft.querySelector('.hud-classification').textContent.trim(),
    'ALL-SOURCE // OSINT',
  );
  assert.equal(
    document.getElementById('hud-summary').textContent,
    '▸ BUS: 3D-TILES EO · PASSIVE COLLECT',
  );
  // Universal amber accent is ON by default for Open Core OSS.
  assert.equal(root.dataset.identityAccent, 'on');

  assert.equal(document.getElementById('hud-mgrs').textContent, 'MGRS: ---');
  assert.equal(document.getElementById('hud-gsd').textContent, 'VIEW: ---');
  assert.equal(
    document.getElementById('hud-ais-vessel').textContent,
    'AIS: --',
  );
  assert.equal(
    root.querySelector('.hud-rec').textContent,
    '● LIVE  2026-01-01 00:00:00Z',
  );
  // No fake ORB: 47xxx or BAND: PAN / BITS: 11 / LVL: 1A props.
  assert.equal(root.querySelector('.hud-orbital'), null);
  assert.equal(root.querySelectorAll('.hud-right-edge .hud-readout').length, 0);
  assert.equal(root.dataset.hudStyle, DEFAULT_HUD_STYLE);
  assert.equal(root.dataset.timeState, 'live');
  assert.equal(root.hasAttribute('data-recording'), false);
  assert.equal(
    document.getElementById('hud-rec-dot').getAttribute('style'),
    null,
  );
});

test('visibility, variant, style colors and readouts follow IntelHUD', async (t) => {
  const { hud, root } = mount(t);
  hud.onStyleChange('surveillance');
  hud.setVariant('minimal');
  hud.setMode('on');
  await nextTick();
  assert.equal(root.classList.contains('active'), true);
  assert.equal(root.dataset.variant, 'minimal');
  assert.notEqual(root.style.getPropertyValue('--hud-color'), '');
  assert.equal(
    document.getElementById('hud-summary').textContent,
    '▸ BUS: 3D-TILES NVG · PASSIVE COLLECT',
  );
  assert.match(document.getElementById('hud-alt').textContent, /^ALT: \d+m/);
  hud._present({ recShown: false });
  await nextTick();
  assert.equal(
    document.getElementById('hud-rec-dot').style.visibility,
    'hidden',
  );
  hud.setMode('off');
  await nextTick();
  assert.equal(root.classList.contains('active'), false);
});

test('the HUD corner reserves fixed compact 2-line space for short and 44-char text', async (t) => {
  const { hud, root } = mount(t);
  const sheet = document.createElement('style');
  sheet.textContent = readFileSync(
    new URL('../styles/overlays.css', import.meta.url),
    'utf8',
  );
  document.head.append(sheet);
  t.after(() => sheet.remove());
  for (const variant of ['tactical', 'minimal']) {
    hud.setVariant(variant);
    hud._present({ summary: '▸ FUSION: SYNCING…' });
    await nextTick();

    const corner = root.querySelector('.hud-top-left');
    const size = () => {
      const style = getComputedStyle(corner);
      return [style.inlineSize, style.blockSize];
    };
    const short = size();
    assert.ok(short.every((value) => value && value !== 'auto'));

    hud._present({
      summary: '▸ EO-3D · SLEW 31°/S · AZM 284° · RNG 14.2KM',
    });
    await nextTick();
    assert.deepEqual(size(), short);
  }
});

test('the selected vessel readout shows while a vessel is selected', async (t) => {
  mount(t);
  presentSelectedVessel({ text: 'AIS: TEST\nCARGO' });
  await nextTick();
  const vessel = document.getElementById('hud-ais-vessel');
  assert.equal(vessel.className, 'hud-ais-vessel active');
  assert.equal(vessel.textContent, 'AIS: TEST\nCARGO');
  presentSelectedVessel(null);
  await nextTick();
  assert.equal(vessel.className, 'hud-ais-vessel');
  assert.equal(vessel.textContent, 'AIS: --');
});

/**
 * IntelHUD over a fake camera, with every publish counted. Mock timers are
 * on, so the cadences run when the test ticks them.
 */
function countedHud(t, options = {}) {
  t.mock.timers.enable({
    apis: ['setInterval', 'setTimeout', 'Date'],
    now: 1_760_000_000_000,
  });
  const camera = fakeCameraPort({
    pose: { lat: deg(0.7), lon: deg(-1.2), height: 500 },
  });
  const published = [];
  const hud = new IntelHUD(
    {},
    {
      camera: camera.port,
      publish: (view) => published.push(view),
      ...options,
    },
  );
  t.after(() => hud.destroy());
  return { hud, camera, published };
}

/** Count IntelHUD's view changes: every timer and readout goes through one. */
function countPresents(hud) {
  const present = hud._present.bind(hud);
  const counted = { calls: 0 };
  hud._present = (patch) => {
    counted.calls += 1;
    present(patch);
  };
  return counted;
}

const TIMERS = ['_timestampInterval', '_recBlinkInterval', '_updateInterval'];

test('a HUD that is not displayed works out and publishes no readouts', (t) => {
  const { hud, camera, published } = countedHud(t);
  hud.setMode('on');
  hud.setDisplayed(false);
  const pose = hud._camera.pose;
  let poses = 0;
  hud._camera.pose = () => {
    poses += 1;
    return pose();
  };
  const before = published.length;
  // Every cadence: the clock, the REC blink, and telemetry.
  t.mock.timers.tick(60_000);
  camera.setPose({ height: 900 });
  camera.emit('moveStart');
  camera.emit('moveEnd');
  t.mock.timers.tick(60_000);
  assert.equal(published.length, before, 'nothing is published');
  assert.equal(poses, 0, 'the camera is not read');
});

test('a HUD displayed again shows current readouts at once', (t) => {
  const { hud, camera, published } = countedHud(t);
  hud.setMode('on');
  hud.setDisplayed(false);
  t.mock.timers.tick(5_000);
  camera.setPose({ height: 900 });
  camera.emit('moveStart');
  camera.emit('moveEnd');
  hud.setDisplayed(true);
  const view = published.at(-1);
  assert.match(view.alt, /^ALT: 900m/, 'the altitude the camera has now');
  assert.equal(view.timestamp, hud._formatUTC(), 'the clock reads now');
  // And the cadences run again.
  const count = published.length;
  t.mock.timers.tick(1_000);
  assert.ok(published.length > count);
});

test('a HUD shown while not displayed refreshes when it is displayed', (t) => {
  const { hud, camera, published } = countedHud(t);
  hud.setDisplayed(false);
  camera.setPose({ height: 700 });
  hud.setMode('on');
  assert.equal(published.at(-1).active, true, 'visibility is still published');
  assert.equal(published.at(-1).alt, 'ALT: --m   SUN: --° EL');
  hud.setDisplayed(true);
  assert.match(published.at(-1).alt, /^ALT: 700m/);
});

test('a HUD not displayed stops all timers and resumes cleanly when displayed again', (t) => {
  const { hud, published } = countedHud(t);
  hud.setMode('on');
  hud.setDisplayed(false);
  for (const timer of TIMERS)
    assert.equal(hud[timer], null, `${timer} stopped`);
  assert.equal(hud._caretTimeout, null, '_caretTimeout stopped');
  const counted = countPresents(hud);
  const before = published.length;
  t.mock.timers.tick(60_000);
  assert.equal(counted.calls, 0, 'no timer works out a readout');
  assert.equal(published.length, before, 'nothing is published');
  hud.setDisplayed(true);
  const after = published.length;
  t.mock.timers.tick(1_000);
  assert.ok(published.length > after, 'the timers run again');
});

test('the vessel and language wait while the HUD is not displayed', (t) => {
  const { hud, published } = countedHud(t);
  t.after(() => setLocale('en'));
  hud.setMode('on');
  hud.setDisplayed(false);
  const before = published.length;
  presentSelectedVessel({ text: 'AIS: TEST' });
  setLocale('fr');
  assert.equal(published.length, before, 'nothing is published');
  hud.setVariant('minimal');
  assert.equal(published.length, before + 1, 'its own attributes still are');
  assert.equal(published.at(-1).variant, 'minimal');
  assert.equal(
    published.at(-1).vessel.text,
    published[before - 1].vessel.text,
    'the readouts as they were',
  );
  hud.setDisplayed(true);
  const view = published.at(-1);
  assert.equal(view.vessel.text, 'AIS: TEST');
  presentSelectedVessel(null);
});

test('a view unmounted leaves the HUD at rest until a mounted view says', async (t) => {
  const observers = [];
  const previous = globalThis.window.ResizeObserver;
  class FakeObserver {
    constructor(callback) {
      this.callback = callback;
      observers.push(this);
    }
    observe(target) {
      this.target = target;
    }
    disconnect() {}
  }
  globalThis.window.ResizeObserver = FakeObserver;
  t.after(() => {
    globalThis.window.ResizeObserver = previous;
  });
  document.body.replaceChildren();
  const pinia = createPinia();
  const store = useHudStore(pinia);
  const apps = [];
  const view = () => {
    const app = createApp(IntelHudView).use(pinia);
    app.mount(document.body.appendChild(document.createElement('div')));
    apps.push(app);
    return app;
  };
  const report = (boxes) => {
    const observer = observers.at(-1);
    observer.target.getClientRects = () => Array.from({ length: boxes });
    observer.callback([]);
  };
  const first = view();
  const hud = new IntelHUD(
    {},
    {
      camera: fakeCameraPort({ pose: { lat: 0.1, lon: 0.1, height: 500 } })
        .port,
      publish: (next) => store.publish(next),
    },
  );
  t.after(() => {
    hud.destroy();
    for (const app of apps.splice(0)) app.unmount();
  });
  store.connect(hud);
  report(0);
  assert.equal(hud._displayed, false);
  first.unmount();
  apps.splice(apps.indexOf(first), 1);
  assert.equal(
    hud._displayed,
    false,
    'a hidden HUD whose view goes stays at rest',
  );
  view();
  assert.equal(hud._displayed, false, 'until the new view reports');
  report(1);
  assert.equal(hud._displayed, true);
  apps.pop().unmount();
  assert.equal(hud._displayed, false, 'a displayed HUD whose view goes rests');
  // A window that cannot tell: the mounted view says displayed.
  globalThis.window.ResizeObserver = undefined;
  view();
  assert.equal(hud._displayed, true);
});

test('the HUD store accepts a supplied HUD without visibility notifications', () => {
  const store = useHudStore(createPinia());
  const originalHud = {};
  store.connect(originalHud);
  store.setDisplayed(false);
  assert.equal(store.owner, originalHud);
  assert.equal(store.displayed, false);

  const nextHud = {
    seen: [],
    setDisplayed(displayed) {
      this.seen.push(displayed);
    },
  };
  store.connect(nextHud);
  store.setDisplayed(true);
  store.setDisplayed(true);
  assert.deepEqual(nextHud.seen, [false, true]);
});

test('the view reports whether #intel-hud is displayed, and IntelHUD follows', async (t) => {
  const observers = [];
  const previous = globalThis.window.ResizeObserver;
  globalThis.window.ResizeObserver = class {
    constructor(callback) {
      this.callback = callback;
      this.targets = [];
      observers.push(this);
    }
    observe(target) {
      this.targets.push(target);
    }
    disconnect() {
      this.targets = [];
    }
  };
  t.after(() => {
    globalThis.window.ResizeObserver = previous;
  });
  const { hud, store, root } = mount(t);
  let boxes = 1;
  root.getClientRects = () => Array.from({ length: boxes });
  const report = () => observers.at(-1).callback([]);
  assert.deepEqual(observers.at(-1).targets, [root]);
  const calls = [];
  const setDisplayed = hud.setDisplayed.bind(hud);
  hud.setDisplayed = (displayed) => {
    calls.push(displayed);
    setDisplayed(displayed);
  };
  store.connect(hud);
  assert.deepEqual(calls, [true], 'connecting tells IntelHUD the view state');
  boxes = 0;
  report();
  report();
  assert.equal(store.displayed, false);
  assert.equal(hud._displayed, false);
  boxes = 1;
  report();
  assert.equal(hud._displayed, true);
  assert.deepEqual(calls, [true, false, true]);
});

test('a readout keeps its text node and changes its text', async (t) => {
  const { hud } = mount(t);
  hud._present({ alt: 'ALT: 1m', timestamp: '2026-01-01 00:00:01Z' });
  await nextTick();
  const alt = document.getElementById('hud-alt');
  const stamp = document.getElementById('hud-timestamp');
  const [altText, stampText] = [alt.firstChild, stamp.firstChild];
  hud._present({ alt: 'ALT: 2m', timestamp: '2026-01-01 00:00:02Z' });
  await nextTick();
  assert.equal(alt.textContent, 'ALT: 2m');
  assert.equal(stamp.textContent, '2026-01-01 00:00:02Z');
  assertSameNode(alt.firstChild, altText, 'the same text node');
  assertSameNode(stamp.firstChild, stampText, 'the same text node');
  assert.equal(alt.childNodes.length, 1);
  // An empty readout has no text node, as before.
  hud._present({ summary: '' });
  await nextTick();
  assert.equal(document.getElementById('hud-summary').childNodes.length, 0);
});

test('HUD visual styles normalize, persist and update #intel-hud[data-hud-style]', async (t) => {
  assert.deepEqual(HUD_STYLES, ['dual-reg', 'vault', 'dual-bezel', 'classic']);
  assert.equal(normalizeHudStyle('VAULT'), 'vault');
  assert.equal(normalizeHudStyle('unknown'), DEFAULT_HUD_STYLE);

  const mem = new Map();
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
  };
  assert.equal(readSavedHudStyle(storage), DEFAULT_HUD_STYLE);
  assert.equal(saveHudStyle('dual-bezel', storage), 'dual-bezel');
  assert.equal(mem.get(HUD_STYLE_STORAGE_KEY), 'dual-bezel');
  assert.equal(readSavedHudStyle(storage), 'dual-bezel');

  const { hud, root } = mount(t);
  await nextTick();
  assert.equal(hud.getHudStyle(), DEFAULT_HUD_STYLE);
  assert.equal(root.dataset.hudStyle, DEFAULT_HUD_STYLE);
  hud.setHudStyle('vault');
  await nextTick();
  assert.equal(hud.getHudStyle(), 'vault');
  assert.equal(root.dataset.hudStyle, 'vault');
  hud.setHudStyle('invalid-style');
  await nextTick();
  assert.equal(hud.getHudStyle(), DEFAULT_HUD_STYLE);
  assert.equal(root.dataset.hudStyle, DEFAULT_HUD_STYLE);
});

test('setIdentity overrides and restores two-tone header and $0 local geography line', async (t) => {
  const { hud, root } = mount(t, {
    cityLookup: async () => ({
      name: 'San Francisco',
      country: 'US',
      distanceKm: 1.5,
      latitude: 37.79,
      longitude: -122.39,
    }),
  });
  await nextTick();
  assert.equal(
    root.querySelector('.hud-classification').textContent.trim(),
    'ALL-SOURCE // OSINT',
  );
  assert.equal(root.dataset.identityAccent, 'on');

  hud.setIdentity({
    classification: 'FRONTIER',
    system: '@OPERATOR',
    accent: true,
  });
  await nextTick();
  assert.equal(
    root.querySelector('.hud-clearance-tier').textContent,
    'FRONTIER',
  );
  assert.equal(
    root.querySelector('.hud-clearance-handle').textContent,
    '@OPERATOR',
  );
  assert.equal(
    root.querySelector('.hud-classification').textContent.trim(),
    'FRONTIER // @OPERATOR',
  );
  assert.equal(root.dataset.identityAccent, 'on');

  hud.setMode('on');
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
  assert.equal(
    root.querySelector('.hud-where-primary')?.textContent,
    'SAN FRANCISCO, US',
  );
  assert.equal(
    root.querySelector('.hud-where-secondary')?.textContent,
    ' · NORTH AMERICA',
  );

  hud.setIdentity(null);
  await nextTick();
  assert.equal(
    root.querySelector('.hud-classification').textContent.trim(),
    'ALL-SOURCE // OSINT',
  );
  assert.equal(root.dataset.identityAccent, 'on');
});

test('Line 2 transitions cleanly between Fusion Bus (with 1 Hz Δ tick), Kinetic Turret slew, and Target Lock', async (t) => {
  let monoMs = 10_000;
  let listener = null;
  const { hud, camera, published } = countedHud(t, {
    monotonicNow: () => monoMs,
  });
  let lastRefreshAt = Date.now();
  const dataManager = {
    getAll: () => [
      {
        id: 'flights',
        name: 'Live Flights',
        enabled: true,
        stats: { count: 42, lastUpdate: lastRefreshAt },
      },
      {
        id: 'ais-live-vessels',
        name: 'Live AIS Vessels',
        enabled: true,
        stats: { count: 12, lastUpdate: lastRefreshAt - 4_000 },
      },
    ],
    subscribe(fn) {
      listener = fn;
      return () => {
        listener = null;
      };
    },
  };

  hud.attachDataManager(dataManager);
  hud.setMode('on');
  assert.equal(published.at(-1).summary, '▸ FUSION: ADS-B · AIS · Δ 00S');

  // 1 Hz tick advances Δ 00S -> Δ 01S -> Δ 02S, then refresh snaps back to Δ 00S.
  t.mock.timers.tick(2_000);
  assert.equal(published.at(-1).summary, '▸ FUSION: ADS-B · AIS · Δ 02S');
  lastRefreshAt = Date.now();
  listener({ type: 'refresh', layerId: 'flights' });
  assert.equal(published.at(-1).summary, '▸ FUSION: ADS-B · AIS · Δ 00S');

  // Panning (moveStart -> camera slew -> moveEnd) switches to Kinetic Turret then settles back.
  camera.setPose({
    heading: (284 * Math.PI) / 180,
    direction: { x: 1, y: 0, z: 0 },
  });
  camera.emit('moveStart');
  monoMs += 500;
  const rad15 = (15 * Math.PI) / 180;
  camera.setPose({
    heading: (284 * Math.PI) / 180,
    direction: { x: Math.cos(rad15), y: Math.sin(rad15), z: 0 },
  });
  hud._updateCameraData();
  assert.match(
    published.at(-1).summary,
    /^▸ EO-3D · SLEW 30°\/S · AZM 284° · RNG —$/,
  );

  camera.emit('moveEnd');
  assert.match(published.at(-1).summary, /^▸ FUSION: ADS-B · AIS · Δ \d{2}S$/);
});

test('Target Lock takes top priority when camera follows an entity', () => {
  const viewer = {
    canvas: { clientWidth: 1000, clientHeight: 800 },
    entities: { contains: () => false },
    trackedEntityChanged: { addEventListener: () => () => {} },
    camera: {
      heading: (42 * Math.PI) / 180,
      pitch: -0.5,
      positionCartographic: { latitude: 0.65, longitude: -2.1, height: 1500 },
      positionWC: { x: 6_378_000, y: 0, z: 0 },
      directionWC: { x: 0, y: 0, z: -1 },
    },
  };
  bindFakeCesiumCamera(viewer);
  const entity = {
    id: 'flights:a1b2c3',
    position: { getValue: () => ({ x: 6_379_800, y: 0, z: 0 }) },
  };
  entityRecord(entity).labelModel = { title: 'UAL863 · FL350', details: [] };
  entityRecord(entity).displayPosition = () => ({ x: 6_379_800, y: 0, z: 0 });
  followEntity(viewer, entity);

  let latest = null;
  const hud = new IntelHUD(viewer, { publish: (v) => (latest = v) });
  try {
    hud.setMode('on');
    assert.equal(latest.summary, '▲ LOCK UAL863 · AZM 042° · RNG 1.8KM');
  } finally {
    hud.destroy();
  }
});

test('worldClock replay and recording shift the HUD between LIVE, REPLAY and REC without fake ORB props', async (t) => {
  const { hud, root } = mount(t);
  t.after(() => worldClock.goLive());
  await nextTick();
  assert.equal(root.dataset.timeState, 'live');
  assert.equal(root.querySelector('.hud-rec-label').textContent, 'LIVE');
  assert.equal(root.querySelector('.hud-orbital'), null);

  const twoHoursAgo = Date.now() - 2 * 3600 * 1000 - 14 * 60 * 1000;
  worldClock.seek(twoHoursAgo);
  await nextTick();
  assert.equal(root.dataset.timeState, 'replay');
  assert.equal(root.querySelector('.hud-rec-label').textContent, 'REPLAY');
  assert.match(
    root.querySelector('.hud-orbital').textContent,
    /^HIST −02:1[345]$/,
  );

  hud.setRecording(true);
  await nextTick();
  assert.equal(root.dataset.recording, 'on');
  assert.equal(
    root.querySelector('.hud-rec-label').textContent,
    'REPLAY · REC',
  );

  worldClock.goLive();
  await nextTick();
  assert.equal(root.dataset.timeState, 'live');
  assert.equal(root.querySelector('.hud-rec-label').textContent, 'REC');
  assert.equal(root.querySelector('.hud-orbital'), null);

  hud.setRecording(false);
  await nextTick();
  assert.equal(root.hasAttribute('data-recording'), false);
  assert.equal(root.querySelector('.hud-rec-label').textContent, 'LIVE');
});

test('HUD drops a cached city carrying latitude/longitude once panning beyond 0.5 degrees before lookup settles', async (t) => {
  let monoMs = 0;
  let pending = null;
  let calls = 0;
  const { hud, camera, root } = mount(t, {
    monotonicNow: () => monoMs,
    cityLookup: () => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve({
          name: 'Uppsala',
          country: 'SE',
          latitude: 59.85,
          longitude: 17.639,
          distanceKm: 1,
        });
      }
      return new Promise((resolve, reject) => {
        pending = { resolve, reject };
      });
    },
  });
  camera.setPose({ lat: 59.8586, lon: 17.6389, height: 15_000 });
  hud.setMode('on');
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
  assert.equal(
    root.querySelector('.hud-where-primary')?.textContent,
    'UPPSALA, SE',
  );

  // Immediately after panning > 0.5 deg while the second lookup is still pending,
  // the cached city carrying latitude/longitude must already be evicted.
  camera.setPose({ lat: 59.3293, lon: 18.0686, height: 15_000 });
  hud._updateCameraData();
  await nextTick();
  assert.equal(calls, 2);
  assert.equal(root.querySelector('.hud-where-primary')?.textContent, 'EUROPE');

  pending.reject(new Error('place lookup failed'));
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
  assert.equal(root.querySelector('.hud-where-primary')?.textContent, 'EUROPE');
});

test('HUD keeps a cached city within 0.5 degrees across the antimeridian while next lookup is pending', async (t) => {
  let monoMs = 0;
  let calls = 0;
  const { hud, camera, root } = mount(t, {
    monotonicNow: () => monoMs,
    cityLookup: () => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve({
          name: 'Savusavu',
          country: 'FJ',
          latitude: -16.8,
          longitude: 179.9,
          distanceKm: 12,
        });
      }
      return new Promise(() => {});
    },
  });
  camera.setPose({ lat: -16.8, lon: 179.9, height: 15_000 });
  hud.setMode('on');
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
  assert.equal(
    root.querySelector('.hud-where-primary')?.textContent,
    'SAVUSAVU, FJ',
  );

  camera.setPose({ lat: -16.8, lon: -179.95, height: 15_000 });
  hud._updateCameraData();
  await nextTick();
  assert.equal(calls, 2);
  assert.equal(
    root.querySelector('.hud-where-primary')?.textContent,
    'SAVUSAVU, FJ',
  );
});

test('in-flight sub-orbital cityLookup rejection or resolution does not overwrite an orbital region readout', async (t) => {
  for (const outcome of ['reject', 'resolve']) {
    let monoMs = 0;
    let pending = null;
    const { hud, camera, root } = mount(t, {
      monotonicNow: () => monoMs,
      cityLookup: () =>
        new Promise((resolve, reject) => {
          pending = { resolve, reject };
        }),
    });

    camera.setPose({ lat: 59.8586, lon: 17.6389, height: 15_000 });
    hud.setMode('on');
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
    assert.equal(
      root.querySelector('.hud-where-primary')?.textContent,
      'EUROPE',
    );
    assert.ok(pending, `expected pending sub-orbital lookup (${outcome})`);

    // Zoom to orbital altitude over North America before the Europe lookup settles.
    camera.setPose({ lat: 40, lon: -100, height: 3_000_000 });
    hud._updateCameraData();
    await nextTick();
    assert.equal(
      root.querySelector('.hud-where-primary')?.textContent,
      'NORTH AMERICA',
    );

    if (outcome === 'reject') {
      pending.reject(new Error('place lookup failed'));
    } else {
      pending.resolve({
        name: 'Uppsala',
        country: 'SE',
        latitude: 59.85,
        longitude: 17.639,
        distanceKm: 1,
      });
    }
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
    assert.equal(
      root.querySelector('.hud-where-primary')?.textContent,
      'NORTH AMERICA',
    );
    hud.destroy();
  }
});

test('HUD clears a nearby cached city on lookup failure within 0.5 degrees and retries after 15s cooldown', async (t) => {
  let monoMs = 0;
  let calls = 0;
  let mode = 'uppsala';
  const { hud, camera, root } = mount(t, {
    monotonicNow: () => monoMs,
    cityLookup: async () => {
      calls += 1;
      if (mode === 'fail') throw new Error('place lookup failed');
      if (mode === 'uppsala') {
        return {
          name: 'Uppsala',
          country: 'SE',
          latitude: 59.85,
          longitude: 17.639,
          distanceKm: 1,
        };
      }
      return {
        name: 'Stockholm urban area',
        country: 'SE',
        latitude: 59.31,
        longitude: 18.046,
        distanceKm: 6.65,
      };
    },
  });
  camera.setPose({ lat: 59.8586, lon: 17.6389, height: 15_000 });
  hud.setMode('on');
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
  assert.equal(calls, 1);
  assert.equal(
    root.querySelector('.hud-where-primary')?.textContent,
    'UPPSALA, SE',
  );

  // Within 0.5 degrees of Uppsala: failure must clear stale Uppsala rather than keep it.
  mode = 'fail';
  camera.setPose({ lat: 59.365, lon: 18.0, height: 15_000 });
  hud._updateCameraData();
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
  assert.equal(calls, 2);
  assert.equal(root.querySelector('.hud-where-primary')?.textContent, 'EUROPE');

  // Retries are suppressed inside the 15s cooldown window.
  monoMs += 5_000;
  hud._updateCameraData();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls, 2);

  // After 15s cooldown expires, subsequent tick retries and recovers the new city.
  monoMs += 10_000;
  mode = 'stockholm';
  hud._updateCameraData();
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
  assert.equal(calls, 3);
  assert.equal(
    root.querySelector('.hud-where-primary')?.textContent,
    'STOCKHOLM URBAN AREA, SE',
  );
});
