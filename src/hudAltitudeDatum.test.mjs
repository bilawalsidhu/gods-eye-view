// The HUD's ALT readout datum. Field report (2026-08-22, cockpit parked at
// SFO): the bottom-right OSD read "ALT: -15M" — and JFK, earlier, "ALT: -18M".
// Cesium reports the camera's height against the WGS84 ELLIPSOID, and San
// Francisco's geoid sits ~32 m BELOW it, so a camera 17 m over the SFO deck
// reads 32 m too low. The number a viewer reads as "ALT" is MSL.
//
// The arithmetic itself is pinned in src/data/geoid.test.mjs
// (ellipsoidalToMslDisplayM, including the no-geoid fallback). This file pins
// the PRODUCTION wiring two ways: source probes that hud.js routes both of its
// on-screen altitude strings through that correction, and a live IntelHUD
// driven across the real cold → resolved geoid transition.
//
// hud.js imports `mgrs`, a CommonJS package whose named exports Node's ESM
// loader cannot see, so the live half installs a module hook that swaps that
// one specifier for a stub. The import also has to happen BEFORE any DOM
// globals exist: Cesium's widget bundle probes for a real `document` at module
// scope and a partial stub sends it down the browser path. Hence hook →
// import → install DOM, in that order.
//
// The same hook is why the live AI-summary test lives here too: this is the
// one file that can construct a real IntelHUD.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hudReadouts } from './testSupport/hudReadouts.mjs';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { ensureGeoidReady, geoidHeight } from './data/geoid.js';
import { fakeCameraPort } from './testSupport/fakeCameraPort.mjs';
import { toDegrees as deg } from './geo/index.js';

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

const { IntelHUD } = await import('./hud.js');
const { worldClock } = await import('./time/worldClock.js');

const source = readFileSync(new URL('./hud.js', import.meta.url), 'utf8');
// Boolean probes, not assert.match on the whole file — a failure here should
// name the missing wiring, not print all of hud.js.
const has = (pattern) => pattern.test(source);

/** SFO runway 28R touchdown area — the field report's coordinates. */
const SFO = { latDeg: 37.616, lonDeg: -122.368 };
/** The ellipsoidal camera height the owner's screenshot reported. */
const SFO_ELLIPSOIDAL_M = -15;

/**
 * Minimal DOM + viewer the HUD's telemetry tick actually touches. `intel-hud`
 * is deliberately absent so `_buildDOM` bails and the readouts stay the plain
 * text sinks this test reads.
 */
function installHudEnvironment() {
  const { elements, publish, view } = hudReadouts();
  const previousDocument = globalThis.document;
  const camera = fakeCameraPort({
    pose: {
      pitch: -Math.PI / 2,
      lat: deg((SFO.latDeg * Math.PI) / 180),
      lon: deg((SFO.lonDeg * Math.PI) / 180),
      height: SFO_ELLIPSOIDAL_M,
    },
  });
  globalThis.document = {
    getElementById: (id) => elements.get(id) ?? null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  };
  const viewer = {};
  const cameraListeners = {
    moveStart: () => camera.emit('moveStart'),
    moveEnd: () => camera.emit('moveEnd'),
  };
  return {
    elements,
    viewer,
    camera,
    publish,
    view,
    cameraListeners,
    restore() {
      if (previousDocument === undefined) delete globalThis.document;
      else globalThis.document = previousDocument;
    },
  };
}

test('hud.js corrects the camera height to MSL through the geoid module', () => {
  assert.equal(
    has(
      /import \{[^}]*\bellipsoidalToMslDisplayM\b[^}]*\} from '\.\/data\/geoid\.js';/s,
    ),
    true,
    'hud.js must take the datum correction from ./data/geoid.js, not re-derive one',
  );
  assert.equal(
    has(/ensureGeoidReady\(\)\s*\n\s*\.then\(/),
    true,
    'the geoid grid must be loaded opportunistically, never awaited on a readout tick',
  );
  assert.equal(
    has(/this\._geoidRequested = true;/),
    true,
    'the ~2.7 MB grid must be requested once, on demand — not at HUD construction',
  );
  assert.equal(
    has(
      /\.catch\(\(\) => \{\s*\/\* readout falls back to the uncorrected height \*\/\s*\}\)/,
    ),
    true,
    'a failed geoid load must leave the readout uncorrected, not unhandled',
  );
});

test('the corner ALT readout prints the MSL height, never the ellipsoidal one', () => {
  assert.equal(
    has(/const geoidN = this\._geoidUndulationM\(latDeg, lonDeg\);/),
    true,
    'the telemetry tick must look N up once and reuse it',
  );
  assert.equal(
    has(/const altMslM = ellipsoidalToMslDisplayM\(altM, geoidN\);/),
    true,
    'the ALT readout must convert the camera height before printing it',
  );
  assert.equal(
    has(/`ALT: \$\{Math\.round\(altMslM\)\}m/),
    true,
    'the #hud-alt line must print altMslM',
  );
  assert.equal(
    has(/`ALT: \$\{Math\.round\(altM\)\}m/),
    false,
    'the #hud-alt line must not regress to the raw ellipsoidal camera height',
  );
});

test('the summary ALT tag agrees with the corner readout', () => {
  // Both are on screen together; a viewer reading "ALT -15M" in one corner and
  // "ALT: 17m" in the other has found a bug, not a distinction.
  assert.equal(
    has(
      /const altDisplayM = Number\.isFinite\(m\.altMslM\) \? m\.altMslM : m\.altM;/,
    ),
    true,
    'the summary altitude tag must prefer the MSL datum and fall back to the raw height',
  );
  assert.equal(
    has(/const altTag = m\.altM >= 1000/),
    false,
    'the summary altitude tag must not regress to the raw ellipsoidal height',
  );
});

test('the sensor model keeps the ellipsoidal height it was tuned against', () => {
  // GSD/NIIRS and the STREET/CITY/METRO view band are camera-geometry math,
  // not readouts. Re-datuming them would silently move their thresholds, so
  // altM stays and altMslM is purely additive.
  assert.equal(
    has(/const gsd = Math\.max\(0\.01, altM \* 0\.000375\);/),
    true,
    'GSD must keep reading the raw camera height',
  );
  assert.equal(
    has(/const band = this\._viewBand\(m\.altM\);/),
    true,
    'the view band must keep reading the raw camera height',
  );
});

// ── The cold → resolved transition, driven live ─────────────────────────────
//
// The grid is a lazy ~2.7 MB chunk, so the first telemetry ticks of a session
// paint UNCORRECTED. The corner readout picks the correction up on the very
// next tick once it lands; the summary line has no such cadence — it repaints
// on camera settle or its own 15 s retry. That left a window at SFO where the
// corner read `ALT: 17m` beside a summary still reading `ALT -15M`, for up to
// fifteen seconds. Both must move in the SAME tick.

test('a cold tick paints both readouts uncorrected, and resolving flips both in one tick', async () => {
  const env = installHudEnvironment();
  let hud;
  try {
    hud = new IntelHUD(env.viewer, { camera: env.camera.port, publish: env.publish });
    const alt = () => env.elements.get('hud-alt').textContent;
    const summary = () => env.elements.get('hud-summary').textContent;

    // Tick 1 — cold. This is also the tick that requests the grid.
    hud._updateCameraData();
    assert.match(alt(), /^ALT: -15m/, `cold corner readout, got ${alt()}`);
    assert.match(
      summary(),
      /\| ALT -15M \|/,
      `cold summary tag, got ${summary()}`,
    );

    // The HUD registered its own continuation on this same shared promise
    // during tick 1, and it registered first, so awaiting here means its
    // readiness flag is already set. No timers, no 15 s retry.
    await ensureGeoidReady();
    await Promise.resolve();

    // Tick 2 — resolved. ONE tick has to move both.
    hud._updateCameraData();
    assert.match(alt(), /^ALT: 17m/, `corrected corner readout, got ${alt()}`);
    assert.match(
      summary(),
      /\| ALT 17M \|/,
      `the summary must repaint in the same tick the corner does, got ${summary()}`,
    );

    // Tick 3 — steady state. The repaint is a transition, not a per-tick cost.
    const summaryRevisionAfterFlip = hud._summaryRevision;
    hud._updateCameraData();
    assert.match(alt(), /^ALT: 17m/);
    assert.match(summary(), /\| ALT 17M \|/);
    assert.equal(
      hud._summaryRevision,
      summaryRevisionAfterFlip,
      'a settled geoid must not re-dirty the summary on every telemetry tick',
    );
  } finally {
    hud?.destroy();
    env.restore();
  }
});

test('the corrected readouts are the MSL datum, not a coincidence of the SFO sign', async () => {
  await ensureGeoidReady();
  const env = installHudEnvironment();
  // London: N is +46 m, so the correction moves the readout DOWN. A sign flip
  // that happens to look right at SFO fails here.
  env.camera.setPose({
    lat: deg((51.5072 * Math.PI) / 180),
    lon: deg((-0.1275 * Math.PI) / 180),
    height: 100,
  });
  let hud;
  try {
    hud = new IntelHUD(env.viewer, { camera: env.camera.port, publish: env.publish });
    hud._updateCameraData(); // cold: requests the grid, paints uncorrected
    assert.match(env.elements.get('hud-alt').textContent, /^ALT: 100m/);
    await ensureGeoidReady();
    await Promise.resolve();
    hud._updateCameraData();
    assert.match(
      env.elements.get('hud-alt').textContent,
      /^ALT: 54m/,
      `100 m ellipsoidal over London is 54 m MSL, got ${env.elements.get('hud-alt').textContent}`,
    );
    assert.match(env.elements.get('hud-summary').textContent, /\| ALT 54M \|/);
  } finally {
    hud?.destroy();
    env.restore();
  }
});

test('the summary ALT tag reads a 999.6 m MSL height as 1.0KM, not 1000M', async () => {
  await ensureGeoidReady();
  const env = installHudEnvironment();
  const geoidN = geoidHeight(SFO.latDeg, SFO.lonDeg);
  let hud;
  try {
    hud = new IntelHUD(env.viewer, { camera: env.camera.port, publish: env.publish });
    hud._updateCameraData(); // cold: requests the grid
    await ensureGeoidReady();
    await Promise.resolve();
    env.camera.setPose({ height: 999.6 + geoidN });
    hud._updateCameraData();
    assert.match(env.elements.get('hud-alt').textContent, /^ALT: 1000m/);
    assert.match(hud._composeSummary(), /\| ALT 1\.0KM \|/);
    env.camera.setPose({ height: 999.4 + geoidN });
    hud._updateCameraData();
    assert.match(hud._composeSummary(), /\| ALT 999M \|/);
  } finally {
    hud?.destroy();
    env.restore();
  }
});

function readoutsWithSun(sunEl) {
  const env = installHudEnvironment();
  let hud;
  try {
    hud = new IntelHUD(env.viewer, { camera: env.camera?.port, publish: env.publish });
    hud._estimateSunElevation = () => sunEl;
    hud._updateCameraData();
    return {
      alt: env.elements.get('hud-alt').textContent,
      summary: env.elements.get('hud-summary').textContent,
    };
  } finally {
    hud?.destroy();
    env.restore();
  }
}

test('the summary reads a sun 0.3° below the horizon as SUN 0°, not -0°', () => {
  // Math.round(-0.3) is -0, which Intl.NumberFormat prints as "-0".
  assert.match(readoutsWithSun(-0.3).summary, /\| SUN 0° \|/);
  assert.match(readoutsWithSun(-0.6).summary, /\| SUN -1° \|/);
});

test('the corner readout reads a sun 0.04° below the horizon as 0.0, not -0.0', () => {
  // (-0.04).toFixed(1) is "-0.0".
  assert.match(readoutsWithSun(-0.04).alt, /SUN: 0\.0° EL$/);
  // Values that are not -0 keep toFixed's rounding.
  assert.match(readoutsWithSun(-0.25).alt, /SUN: -0\.3° EL$/);
});

test('a far world time keeps a SUN reading', () => {
  const env = installHudEnvironment();
  let hud;
  try {
    hud = new IntelHUD(env.viewer, { camera: env.camera.port, publish: env.publish });
    // 48,000 years after J2000.
    worldClock.seek(Date.UTC(2000, 0, 1) + 48_000 * 365.25 * 86_400_000);
    assert.doesNotThrow(() => hud._updateCameraData());
    assert.match(env.elements.get('hud-latlon').textContent, /N/);
    assert.match(env.elements.get('hud-alt').textContent, /SUN: -?\d+\.\d° EL$/);
  } finally {
    worldClock.goLive();
    hud?.destroy();
    env.restore();
  }
});

test('a summary asked for one view is dropped once the camera moves', async () => {
  const env = installHudEnvironment();
  const previousWindow = globalThis.window;
  globalThis.window = globalThis;
  const pending = [];
  const summaryService = {
    summarize: (context) =>
      new Promise((resolve) => {
        pending.push({
          context,
          reply: (summary) =>
            resolve({ ok: true, status: 200, data: { summary, error: null } }),
        });
      }),
  };
  let hud;
  try {
    hud = new IntelHUD(env.viewer, { camera: env.camera.port, summaryService, publish: env.publish });
    let place = 'Yellowstone';
    hud._summaryContext = async () => ({ placeLabels: [place] });
    const summary = () => env.elements.get('hud-summary').textContent;
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    hud._updateCameraData();

    // The periodic tick's call (force=false): it asks only for a dirty
    // summary. Asked over Yellowstone; the camera leaves before the reply
    // lands.
    const first = hud._updateSummary(false);
    await settle();
    assert.equal(pending.length, 1);
    env.cameraListeners.moveStart();
    pending[0].reply('Canyon Junction Wyoming');
    await first;
    assert.doesNotMatch(
      summary(),
      /Canyon Junction/,
      'a reply for the old view is dropped',
    );

    // The next tick, with the camera still moving (a follow camera or an
    // orbit emits no moveEnd), asks about where it is now and paints it.
    place = 'Atlantic';
    const moving = hud._updateSummary(false);
    await settle();
    assert.equal(pending.length, 2, 'the move marked the summary dirty');
    assert.deepEqual(pending[1].context, { placeLabels: ['Atlantic'] });
    pending[1].reply('North Atlantic Ocean');
    await moving;
    assert.equal(summary(), 'North Atlantic Ocean');
  } finally {
    for (const request of pending) request.reply('');
    hud?.destroy();
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    env.restore();
  }
});

test('a request the camera leaves paints nothing: aborted, failed, or its context build throws', async () => {
  const env = installHudEnvironment();
  const previousWindow = globalThis.window;
  globalThis.window = globalThis;
  const pending = [];
  // Like fetch: an abort rejects with an AbortError, unless `ignoreAbort`.
  let ignoreAbort = false;
  const summaryService = {
    summarize: (context, { signal }) =>
      new Promise((resolve, reject) => {
        pending.push({ signal, reject });
        if (!ignoreAbort)
          signal.addEventListener('abort', () =>
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
          );
      }),
  };
  let hud;
  try {
    hud = new IntelHUD(env.viewer, { camera: env.camera.port, summaryService, publish: env.publish });
    hud._summaryContext = async () => ({ placeLabels: ['Yellowstone'] });
    const element = env.elements.get('hud-summary');
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    hud._updateCameraData();

    // The move aborts the request in flight, and the abort paints nothing.
    let update = hud._updateSummary(false, true);
    await settle();
    hud._present({ summary: 'shown before the move' });
    env.cameraListeners.moveStart();
    assert.equal(pending[0].signal.aborted, true, 'the request is aborted');
    await update;
    assert.equal(element.textContent, 'shown before the move');

    // A request that fails after the move (an error, the 5 s timeout) does
    // not paint the old view's fallback line either.
    ignoreAbort = true;
    update = hud._updateSummary(false, true);
    await settle();
    hud._present({ summary: 'shown before the move' });
    env.cameraListeners.moveStart();
    pending[1].reject(new Error('network'));
    await update;
    assert.equal(element.textContent, 'shown before the move');

    // Nor does a context build that throws once the camera has moved.
    hud._summaryContext = async () => {
      env.cameraListeners.moveStart();
      throw new Error('view target unavailable');
    };
    hud._present({ summary: 'shown before the move' });
    await hud._updateSummary(false, true);
    assert.equal(element.textContent, 'shown before the move');
  } finally {
    hud?.destroy();
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    env.restore();
  }
});

test('a cancelled summary retries the same context but completed answers stay reusable', async () => {
  const env = installHudEnvironment();
  const previousWindow = globalThis.window;
  globalThis.window = globalThis;
  const pending = [];
  const summaryService = {
    summarize: (context, { signal }) =>
      new Promise((resolve, reject) => {
        pending.push({
          context,
          reply: (summary) =>
            resolve({ ok: true, status: 200, data: { summary } }),
        });
        signal.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        );
      }),
  };
  let hud;
  try {
    hud = new IntelHUD(env.viewer, { camera: env.camera.port, summaryService, publish: env.publish });
    hud._summaryContext = async () => ({ placeLabels: ['San Francisco'] });
    hud._updateCameraData();
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    const first = hud._updateSummary(false);
    await settle();
    assert.equal(pending.length, 1);
    env.cameraListeners.moveStart();
    await first;

    // An orbit can leave all semantic place/layer labels unchanged. The next
    // periodic tick must retry even though its context equals the aborted one.
    const retry = hud._updateSummary(false);
    await settle();
    assert.equal(
      pending.length,
      2,
      'the cancelled signature cannot suppress a retry',
    );
    assert.deepEqual(pending[1].context, pending[0].context);
    pending[1].reply('San Francisco Bay Urban Landscape');
    await retry;
    assert.equal(
      env.elements.get('hud-summary').textContent,
      'San Francisco Bay Urban Landscape',
    );

    // Movement without an active request must not discard a completed answer.
    env.cameraListeners.moveStart();
    await hud._updateSummary(false);
    assert.equal(pending.length, 2, 'completed context still deduplicates');
  } finally {
    for (const request of pending) request.reply('');
    hud?.destroy();
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    env.restore();
  }
});

test('after a dropped or timed-out request the next tick asks again, and a move stops typing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const env = installHudEnvironment();
  const previousWindow = globalThis.window;
  globalThis.window = globalThis;
  const pending = [];
  const summaryService = {
    summarize: (context, { signal }) =>
      new Promise((resolve, reject) => {
        pending.push({ resolve });
        signal.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        );
      }),
  };
  let hud;
  try {
    hud = new IntelHUD(env.viewer, { camera: env.camera.port, summaryService, publish: env.publish });
    // The same place before and after: a slow follow camera, a small pan.
    hud._summaryContext = async () => ({ placeLabels: ['Lisboa'] });
    const element = env.elements.get('hud-summary');
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    hud._updateCameraData();

    // A move aborts the request; the next tick over the same place asks again.
    let update = hud._updateSummary(false);
    await settle();
    env.cameraListeners.moveStart();
    await update;
    update = hud._updateSummary(false);
    await settle();
    assert.equal(pending.length, 2, 'asked again after the abort');

    // That one times out at 5 s: retried like any failure.
    t.mock.timers.tick(5_000);
    await update;
    update = hud._updateSummary(false);
    await settle();
    assert.equal(pending.length, 3, 'asked again after the timeout');
    pending[2].resolve({
      ok: true,
      status: 200,
      data: { summary: 'Lisboa Rua Augusta', error: null },
    });
    await update;

    // A reply still typing stops when the camera starts moving, and the
    // plain line replaces the fragment.
    hud._typeSummary('Canyon Junction Wyoming Yellowstone National Park');
    t.mock.timers.tick(48);
    env.cameraListeners.moveStart();
    const plain = element.textContent;
    assert.equal(plain, hud._composeSummary());
    t.mock.timers.tick(2_000);
    assert.equal(
      element.textContent,
      plain,
      'no more characters after the move',
    );
  } finally {
    hud?.destroy();
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    env.restore();
  }
});

test('a summary interrupted while typing can retry unchanged context', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const env = installHudEnvironment();
  const previousWindow = globalThis.window;
  globalThis.window = globalThis;
  let calls = 0;
  const text = 'San Francisco Bay Urban Landscape';
  const summaryService = {
    summarize: async () => {
      calls++;
      return { ok: true, status: 200, data: { summary: text } };
    },
  };
  let hud;
  try {
    hud = new IntelHUD(env.viewer, { camera: env.camera.port, summaryService, publish: env.publish });
    hud._summaryContext = async () => ({ placeLabels: ['San Francisco'] });
    hud._updateCameraData();
    await hud._updateSummary(true);
    t.mock.timers.tick(48);
    const element = env.elements.get('hud-summary');
    assert.notEqual(element.textContent, text, 'the answer is still typing');
    assert.equal(
      hud._summaryRequest,
      null,
      'the network request already finished',
    );
    env.cameraListeners.moveStart();
    assert.equal(hud._summaryTypingInterval, null);
    await hud._updateSummary(false);
    assert.equal(
      calls,
      2,
      'a partially displayed answer must not suppress retry',
    );
    assert.equal(element.textContent, text);
    env.cameraListeners.moveStart();
    await hud._updateSummary(false);
    assert.equal(calls, 2, 'the fully displayed answer remains reusable');
  } finally {
    hud?.destroy();
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    env.restore();
  }
});

// ── Retired layouts ─────────────────────────────────────────────────────────
//
// Share links keep the retired Operator code, so old links still name it. The
// real HUD, not a caller, is what turns it into the default Tactical layout.

test('a retired Operator layout falls back to Tactical in the live HUD', () => {
  const env = installHudEnvironment();
  let hud;
  try {
    hud = new IntelHUD(env.viewer, { camera: env.camera.port, publish: env.publish });
    hud.setVariant('minimal');
    assert.equal(hud.getVariant(), 'minimal');
    hud.setVariant('operator');
    assert.equal(hud.getVariant(), 'tactical');
    assert.equal(env.view().variant, 'tactical');
  } finally {
    hud?.destroy();
    env.restore();
  }
});

test('a camera with no position leaves the readouts as they were', () => {
  const env = installHudEnvironment();
  let hud;
  try {
    hud = new IntelHUD(env.viewer, { camera: env.camera.port, publish: env.publish });
    hud._updateCameraData();
    const alt = env.elements.get('hud-alt').textContent;
    const metrics = hud._latestMetrics;
    env.camera.setPose({ lon: NaN, lat: NaN, height: NaN });
    hud._updateCameraData();
    assert.equal(env.elements.get('hud-alt').textContent, alt);
    assert.equal(hud._latestMetrics, metrics);
    assert.doesNotMatch(alt, /NaN/);
  } finally {
    hud?.destroy();
    env.restore();
  }
});

test('the view window is measured from the camera’s rectangle in degrees', () => {
  const env = installHudEnvironment();
  let hud;
  try {
    hud = new IntelHUD(env.viewer, { camera: env.camera.port, publish: env.publish });
    assert.equal(hud._viewWindowKm(0), null, 'no rectangle, no window');
    env.camera.setViewRectangle({ west: -1, south: -0.5, east: 1, north: 0.5 });
    assert.deepEqual(hud._viewWindowKm(0), { widthKm: 222, heightKm: 111 });
    // Across the antimeridian: the short way round.
    env.camera.setViewRectangle({ west: 179, south: 0, east: -179, north: 1 });
    assert.equal(Math.round(hud._viewWindowKm(60).widthKm), 111);
  } finally {
    hud?.destroy();
    env.restore();
  }
});

test('summary stays synced live across band ascents and uses SECTOR over Helsinki at District scale', () => {
  const env = installHudEnvironment();
  let hud;
  try {
    // Downtown Helsinki (77 km north of Port of Tallinn) at District (2.2 km).
    env.camera.setPose({ lon: 24.95, lat: 60.16, height: 2_200 });
    hud = new IntelHUD(env.viewer, { camera: env.camera.port, publish: env.publish });
    hud._updateCameraData();
    const districtSummary = env.elements.get('hud-summary').textContent;
    assert.match(districtSummary, /DISTRICT/);
    assert.match(districtSummary, /SECTOR 60\.16N 24\.95E/);
    assert.doesNotMatch(districtSummary, /TALLINN/);

    // Ascend to Globe (20,000 km) without firing moveEnd — summary updates live.
    env.camera.setPose({ lon: 24.95, lat: 60.16, height: 20_000_000 });
    hud._updateCameraData();
    const globeSummary = env.elements.get('hud-summary').textContent;
    assert.match(globeSummary, /GLOBE/);
    assert.match(globeSummary, /SECTOR 60\.16N 24\.95E/);
    assert.doesNotMatch(globeSummary, /TALLINN/);
    assert.match(globeSummary, /ALT 20,?000(?:\.0)?KM/);

    // Small altitude step (200 m -> 250 m) updates the printed ALT tag immediately.
    env.camera.setPose({ lon: 24.95, lat: 60.16, height: 200 });
    hud._updateCameraData();
    assert.match(env.elements.get('hud-summary').textContent, /ALT 200M/);
    env.camera.setPose({ lon: 24.95, lat: 60.16, height: 250 });
    hud._updateCameraData();
    assert.match(env.elements.get('hud-summary').textContent, /ALT 250M/);

    // Stationary feed provenance change (nominal -> unavailable) repaints on next tick.
    let flightsState = {
      id: 'flights',
      name: 'Live Flights',
      enabled: true,
      stats: { count: 10, lastUpdate: Date.now() },
    };
    hud._dataManager = { getAll: () => [flightsState] };
    hud._updateCameraData();
    assert.doesNotMatch(
      env.elements.get('hud-summary').textContent,
      /UNAVAILABLE/,
    );
    flightsState = {
      id: 'flights',
      name: 'Live Flights',
      enabled: true,
      stats: { count: 0, unavailable: true, error: 'down' },
    };
    hud._updateCameraData();
    assert.match(env.elements.get('hud-summary').textContent, /UNAVAILABLE/);

    // Interrupting a typing AI reply clears cached _lastSummaryReply so subsequent ascents keep syncing.
    env.camera.setPose({ lon: 24.95, lat: 60.16, height: 2_200 });
    hud._updateCameraData();
    hud._lastSummaryReply = 'Midtown traffic active';
    hud._typeSummary('Midtown traffic active');
    hud._onCameraMoveStart();
    assert.equal(hud._lastSummaryReply, null);
    env.camera.setPose({ lon: 24.95, lat: 60.16, height: 3_000 });
    hud._updateCameraData();
    assert.match(env.elements.get('hud-summary').textContent, /ALT 3\.0KM/);
  } finally {
    hud?.destroy();
    env.restore();
  }
});

test('moveEnd fallback after a cached AI reply and a failed pending summary both keep live altitude current', async () => {
  const env = installHudEnvironment();
  const previousWindow = globalThis.window;
  globalThis.window = globalThis;
  let hud;
  try {
    let failRequest;
    const pendingSummarize = new Promise((resolve) => {
      failRequest = resolve;
    });
    env.camera.setPose({ lon: 24.95, lat: 60.16, height: 2_500 });
    hud = new IntelHUD(env.viewer, {
      camera: env.camera.port,
      publish: env.publish,
      summaryService: {
        configured: async () => true,
        summarize: () => pendingSummarize,
      },
    });
    hud._summaryContext = async () => ({
      locale: 'en',
      placeLabels: ['Helsinki'],
      streetLabels: [],
      nearbyPlaceLabels: [],
      enabledLayerLabels: [],
      enabledLayers: [],
      feedProvenance: { overall: null, layers: [] },
    });

    // Case 1: cached AI reply is replaced by moveEnd fallback at 2.5KM; next
    // same-band ascent to 3.0KM must repaint 3.0KM instead of freezing at 2.5KM.
    hud._summaryDirty = false;
    hud._firstSummaryKicked = true;
    hud.show();
    hud._updateCameraData();
    hud._lastSummaryReply = 'Helsinki harbor view';
    hud._setSummaryText('Helsinki harbor view', false, true);
    assert.equal(
      env.elements.get('hud-summary').textContent,
      'Helsinki harbor view',
    );
    // Same-band stationary tick keeps the displayed AI reply.
    hud._updateCameraData();
    assert.equal(
      env.elements.get('hud-summary').textContent,
      'Helsinki harbor view',
    );
    // moveEnd paints deterministic fallback at 2.5KM (leaving cached _lastSummaryReply intact).
    hud._settle();
    assert.match(env.elements.get('hud-summary').textContent, /ALT 2\.5KM/);
    // Ascend to 3.0KM within the same District band -> live altitude repaints.
    env.camera.setPose({ lon: 24.95, lat: 60.16, height: 3_000 });
    hud._updateCameraData();
    assert.match(env.elements.get('hud-summary').textContent, /ALT 3\.0KM/);

    // Case 2: periodic summary request starts at 3.0KM; camera ascends to 3.4KM
    // while pending; HTTP 503 failure must keep 3.4KM instead of rewinding to 3.0KM.
    hud._summaryDirty = true;
    const req = hud._updateSummary(false, false);
    await new Promise((resolve) => setImmediate(resolve));
    env.camera.setPose({ lon: 24.95, lat: 60.16, height: 3_400 });
    hud._updateCameraData();
    assert.match(env.elements.get('hud-summary').textContent, /ALT 3\.4KM/);
    failRequest({ ok: false, status: 503, data: { error: 'busy' } });
    await req;
    assert.match(
      env.elements.get('hud-summary').textContent,
      /ALT 3\.4KM/,
      'failed summary request must compose fallback from current 3.4KM metrics',
    );
  } finally {
    hud?.destroy();
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    env.restore();
  }
});
