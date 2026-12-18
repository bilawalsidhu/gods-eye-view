// The HUD's ALT readout datum, sun elevation, view window, retired layouts, and
// zero-fake-props invariants.
//
// Field report (2026-08-22, cockpit parked at SFO): the bottom-right OSD read
// "ALT: -15M" — and JFK, earlier, "ALT: -18M". Cesium reports the camera's
// height against the WGS84 ELLIPSOID, and San Francisco's geoid sits ~32 m
// BELOW it, so a camera 17 m over the SFO deck reads 32 m too low. The number
// a viewer reads as "ALT" is MSL.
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
const has = (pattern) => pattern.test(source);

/** SFO runway 28R touchdown area — the field report's coordinates. */
const SFO = { latDeg: 37.616, lonDeg: -122.368 };
/** The ellipsoidal camera height the owner's screenshot reported. */
const SFO_ELLIPSOIDAL_M = -15;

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
  return {
    elements,
    viewer,
    camera,
    publish,
    view,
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
  // Metres or, in the imperial system, feet: both from altMslM.
  assert.equal(
    has(/`\$\{Math\.round\(altMslM\)\}m`/) &&
      has(/`\$\{Math\.round\(altMslM \* FEET_PER_METRE\)\}ft`/) &&
      has(/`ALT: \$\{altReadout\}/),
    true,
    'the #hud-alt line must print altMslM',
  );
  assert.equal(
    has(/`ALT: \$\{Math\.round\(altM\)\}m/),
    false,
    'the #hud-alt line must not regress to the raw ellipsoidal camera height',
  );
});

test('hud.js carries zero fake Keyhole props and zero passive OpenAI summary polling', () => {
  assert.equal(has(/KH11-|OPS-41|ORB: |PASS: DESC|NIIRS|BAND: PAN/), false);
  assert.equal(
    has(/summaryService|hud-summary|HUD_SUMMARY_INTERVAL_MS/),
    false,
  );
  assert.equal(has(/formatViewportScale/), true);
});

test('a cold tick paints ALT uncorrected, and resolving the geoid flips it on the next tick', async () => {
  const env = installHudEnvironment();
  let hud;
  try {
    hud = new IntelHUD(env.viewer, {
      camera: env.camera.port,
      publish: env.publish,
    });
    const alt = () => env.elements.get('hud-alt').textContent;

    hud._updateCameraData();
    assert.match(alt(), /^ALT: -15m/, `cold corner readout, got ${alt()}`);

    await ensureGeoidReady();
    await Promise.resolve();

    hud._updateCameraData();
    assert.match(alt(), /^ALT: 17m/, `corrected corner readout, got ${alt()}`);
  } finally {
    hud?.destroy();
    env.restore();
  }
});

test('the corrected readout is the MSL datum, not a coincidence of the SFO sign', async () => {
  await ensureGeoidReady();
  const env = installHudEnvironment();
  // London: N is +46 m, so the correction moves the readout DOWN.
  env.camera.setPose({
    lat: deg((51.5072 * Math.PI) / 180),
    lon: deg((-0.1275 * Math.PI) / 180),
    height: 100,
  });
  let hud;
  try {
    hud = new IntelHUD(env.viewer, {
      camera: env.camera.port,
      publish: env.publish,
    });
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
  } finally {
    hud?.destroy();
    env.restore();
  }
});

test('ALT rounds 999.6 m MSL cleanly to 1000m', async () => {
  await ensureGeoidReady();
  const env = installHudEnvironment();
  const geoidN = geoidHeight(SFO.latDeg, SFO.lonDeg);
  let hud;
  try {
    hud = new IntelHUD(env.viewer, {
      camera: env.camera.port,
      publish: env.publish,
    });
    hud._updateCameraData();
    await ensureGeoidReady();
    await Promise.resolve();
    env.camera.setPose({ height: 999.6 + geoidN });
    hud._updateCameraData();
    assert.match(env.elements.get('hud-alt').textContent, /^ALT: 1000m/);
  } finally {
    hud?.destroy();
    env.restore();
  }
});

function readoutsWithSun(sunEl) {
  const env = installHudEnvironment();
  let hud;
  try {
    hud = new IntelHUD(env.viewer, {
      camera: env.camera?.port,
      publish: env.publish,
    });
    hud._estimateSunElevation = () => sunEl;
    hud._updateCameraData();
    return {
      alt: env.elements.get('hud-alt').textContent,
    };
  } finally {
    hud?.destroy();
    env.restore();
  }
}

test('the corner readout reads a sun 0.04° below the horizon as 0.0, not -0.0', () => {
  assert.match(readoutsWithSun(-0.04).alt, /SUN: 0\.0° EL$/);
  assert.match(readoutsWithSun(-0.25).alt, /SUN: -0\.3° EL$/);
});

test('a far world time keeps a SUN reading', () => {
  const env = installHudEnvironment();
  let hud;
  try {
    hud = new IntelHUD(env.viewer, {
      camera: env.camera.port,
      publish: env.publish,
    });
    worldClock.seek(Date.UTC(2000, 0, 1) + 48_000 * 365.25 * 86_400_000);
    assert.doesNotThrow(() => hud._updateCameraData());
    assert.match(env.elements.get('hud-latlon').textContent, /N/);
    assert.match(
      env.elements.get('hud-alt').textContent,
      /SUN: -?\d+\.\d° EL$/,
    );
  } finally {
    worldClock.goLive();
    hud?.destroy();
    env.restore();
  }
});

test('a retired Operator layout falls back to Tactical in the live HUD', () => {
  const env = installHudEnvironment();
  let hud;
  try {
    hud = new IntelHUD(env.viewer, {
      camera: env.camera.port,
      publish: env.publish,
    });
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
    hud = new IntelHUD(env.viewer, {
      camera: env.camera.port,
      publish: env.publish,
    });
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

test('the view window is measured from the camera rectangle and printed in the honest VIEW readout', () => {
  const env = installHudEnvironment();
  let hud;
  try {
    hud = new IntelHUD(env.viewer, {
      camera: env.camera.port,
      publish: env.publish,
    });
    assert.equal(hud._viewWindowKm(0), null, 'no rectangle, no window');
    env.camera.setViewRectangle({ west: -1, south: -0.5, east: 1, north: 0.5 });
    assert.deepEqual(hud._viewWindowKm(0), { widthKm: 222, heightKm: 111 });
    hud._updateCameraData();
    assert.match(env.elements.get('hud-gsd').textContent, /^VIEW: \d+×111KM$/);
    // Across the antimeridian: the short way round.
    env.camera.setViewRectangle({ west: 179, south: 0, east: -179, north: 1 });
    assert.equal(Math.round(hud._viewWindowKm(60).widthKm), 111);
  } finally {
    hud?.destroy();
    env.restore();
  }
});

test('settled Fusion Bus surfaces stationary feed provenance transitions immediately on telemetry tick', () => {
  const env = installHudEnvironment();
  let hud;
  try {
    hud = new IntelHUD(env.viewer, {
      camera: env.camera.port,
      publish: env.publish,
    });
    let flightsState = {
      id: 'flights',
      name: 'Live Flights',
      enabled: true,
      stats: { count: 10, lastUpdate: Date.now() },
    };
    hud._dataManager = { getAll: () => [flightsState] };
    hud._updateCameraData();
    assert.match(
      env.elements.get('hud-summary').textContent,
      /^▸ FUSION: ADS-B · Δ 00S$/,
    );

    flightsState = {
      id: 'flights',
      name: 'Live Flights',
      enabled: true,
      stats: { count: 0, unavailable: true, error: 'down' },
    };
    hud._updateCameraData();
    assert.equal(
      env.elements.get('hud-summary').textContent,
      '▸ FUSION: ADS-B · ADS-B OFFLINE',
    );
  } finally {
    hud?.destroy();
    env.restore();
  }
});
