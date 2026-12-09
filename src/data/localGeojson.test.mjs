import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  GROUND_SAMPLE_MAX_ARMED_RETRIES,
  LOCAL_OVERLAY_COHORT_LIMIT,
  LOCAL_STEM_TIP_EPSILON_M,
  createLocalGeoJsonLayer as createLayer,
  createLocalInfrastructureOverlayEntry,
  createLocalInfrastructureOverlayPublisher,
  localDatasetError,
  localInfrastructureOverlayCopy,
  selectLocalInfrastructureOverlayCohort,
} from './localGeojsonCore.js';
import { localGeoJsonServices } from '../app/localGeojsonServices.js';
import { layerFeedState } from './feedState.js';
import {
  INFRA_LOD_ACTIVE_MIN,
  INFRA_LOD_ACTIVE_MAX,
} from './localGeojsonLod.js';
import {
  installRenderGovernor,
  getRenderGovernorDiagnostics,
  _resetRenderGovernorForTest,
} from '../renderGovernor.js';
import { getContextStore } from './contextStore.js';
import { readEntityRecord } from './entityRecords.js';
import { framePortFor } from '../testSupport/fakeFramePort.mjs';
import { bindFakeGroundRenderer } from '../testSupport/fakeGroundRenderer.mjs';
import { fromDegrees, toLonLatH } from '../geo/ellipsoid.js';
import { frustumPlanes, sphereOutside } from '../geo/frustum.js';

/** The catalog's services, with the overlay host each test supplies. */
const createLocalGeoJsonLayer = ({ services = null, ...options }) =>
  createLayer(options, {
    ...localGeoJsonServices,
    overlayHost: options.overlayHost ?? localGeoJsonServices.overlayHost,
    ...(services || {}),
  });

/**
 * @param {object} [options]
 * @param {boolean} [options.sampleHeightSupported] The renderer's height-sampling capability.
 * @param {Function} [options.sampleHeight] Initial surface height behavior
 *   (default: nothing loaded yet, a miss).
 */
async function createRealLocalLayerHarness({
  sampleHeightSupported = false,
  sampleHeight = () => null,
  features = null,
  layerOptions = null,
  windowTarget = null,
} = {}) {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  const hostCalls = [];
  const defaultFeature = {
    type: 'Feature',
    id: 'real-dam',
    properties: {
      name: 'Runtime Dam',
      tags: { associated_river: 'Test River' },
    },
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [-97.7, 30.2],
          [-97.69, 30.2],
          [-97.69, 30.21],
          [-97.7, 30.2],
        ],
      ],
    },
  };
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () =>
      (features ?? [defaultFeature]).map((f) => JSON.stringify(f)).join('\n'),
  });
  globalThis.window = windowTarget ?? { dispatchEvent() {} };
  const overlayHost = {
    setVisible: (...args) => hostCalls.push(['visible', ...args]),
    setEntries: (...args) => hostCalls.push(['entries', ...args]),
    clearSource: (...args) => hostCalls.push(['clear', ...args]),
  };
  const viewer = {};
  const fake = bindFakeGroundRenderer(viewer, {
    sampleHeight: sampleHeightSupported,
    surface: sampleHeight,
    eye: { lon: -97.695, lat: 30.205, height: 100_000 },
  });
  const layer = createLocalGeoJsonLayer({
    id: 'local-dams',
    url: '/runtime-dam.geojsonl',
    name: 'Runtime Dams',
    color: '#0088ff',
    overlayHost,
    projectToWindow: () => ({ x: 400, y: 300 }),
    inputFor: () => ({
      onClick: () => () => {},
      suspendCamera: () => () => {},
    }),
    ...(layerOptions || {}),
  });
  try {
    await layer.enable(viewer);
  } finally {
    globalThis.fetch = originalFetch;
  }
  return {
    layer,
    viewer,
    fake,
    hostCalls,
    preRender: fake.preRender,
    moveEnd: fake.moveEnd,
    sampleCalls: fake.sampleCalls,
    /** Swap the surface heights mid-test (e.g. tiles finally arrive). */
    setSampleHeight(next) {
      fake.setSurface(next);
    },
    cleanup() {
      fake.unbind();
      if (originalWindow === undefined) delete globalThis.window;
      else globalThis.window = originalWindow;
    },
  };
}

/** The eye moved by `dx` metres along ECEF x from where it is. */
function nudgeEye(env, from, dx) {
  env.fake.setEyePosition({ x: from.x + dx, y: from.y, z: from.z });
}

test('local infrastructure card copy uses the owner-approved source fields', () => {
  assert.deepEqual(
    localInfrastructureOverlayCopy(
      {
        tags: {
          name: 'DFW-1',
          operator: 'Example Cloud',
          'capacity:it_load': '27 MW',
        },
      },
      'local-datacenters',
    ),
    {
      title: 'DFW-1',
      details: ['Example Cloud · 27 MW'],
    },
  );

  assert.deepEqual(
    localInfrastructureOverlayCopy(
      {
        name: 'Barrage Bin el Ouidane',
        tags: { associated_river: 'El Abid' },
      },
      'local-dams',
    ),
    {
      title: 'Barrage Bin el Ouidane',
      details: ['El Abid'],
    },
  );

  assert.deepEqual(
    localInfrastructureOverlayCopy(
      {
        tags: { name: 'Amazon Web Services', operator: 'Amazon Web Services' },
      },
      'local-datacenters',
    ),
    {
      title: 'Amazon Web Services',
      details: [],
    },
  );
});

test('local infrastructure entries satisfy the shared presentation contract', () => {
  const position = fromDegrees(-97.7, 30.2, 2000);
  const entry = createLocalInfrastructureOverlayEntry({
    id: 'dc-42',
    layerId: 'local-datacenters',
    position,
    properties: { tags: { name: 'AUS-1', operator: 'Example Cloud' } },
    priority: 1180,
    accent: '#00ffff',
  });

  assert.equal(entry.id, 'dc-42');
  assert.equal(entry.source, 'local-datacenters');
  assert.equal(
    entry.position,
    position,
    'entry stays attached to the mutable stem-tip Cartesian',
  );
  assert.equal(entry.variant, 'card');
  assert.equal(entry.title, 'AUS-1');
  assert.deepEqual(entry.details, ['Example Cloud']);
  assert.equal(entry.priority, 1180);
  assert.equal(entry.collisionGroup, 'ambient-card');
  assert.equal(
    entry.interactive,
    false,
    'point/stem picking remains Cesium-native',
  );
  assert.equal(entry.maxDistance, 14_000_000);
  assert.equal(entry.distanceFadeStartRatio, 250_000 / 14_000_000);
  assert.deepEqual(entry.distanceScale, {
    near: 250_000,
    nearValue: 1,
    far: 9_000_000,
    farValue: 0.62,
  });
  assert.equal(entry.edgeFade, 'keyhole');
  assert.equal(entry.horizonCull, true);
  assert.equal(entry.terrainOcclusion, false);
});

test('local infrastructure entries support single-line surface-marker glass overlay overrides', () => {
  const position = fromDegrees(-122.4, 37.79, 50);
  const entry = createLocalInfrastructureOverlayEntry({
    id: 'dc-sf-1',
    layerId: 'local-datacenters',
    position,
    properties: {
      tags: { name: '360 Spear Street', operator: 'Digital Realty' },
    },
    priority: 1200,
    accent: '#c9a36a',
    cardStyle: 'glass',
    overlayOptions: {
      variant: 'label',
      paintLane: 'surface-marker',
      maxDistance: 90_000,
      altitudeFadeStart: 38_000,
      altitudeFadeEnd: 65_000,
      minAnchorSeparationPx: 116,
      gapPx: 20,
      leaderOffsetPx: 13,
      includeDetails: false,
    },
  });
  assert.equal(entry.variant, 'label');
  assert.equal(entry.paintLane, 'surface-marker');
  assert.equal(entry.collisionGroup, 'ambient-label');
  assert.deepEqual(entry.details, []);
  assert.equal(entry.maxDistance, 90_000);
  assert.equal(entry.altitudeFadeStart, 38_000);
  assert.equal(entry.altitudeFadeEnd, 65_000);
  assert.equal(entry.minAnchorSeparationPx, 116);
  assert.equal(entry.gapPx, 20);
  assert.equal(entry.leaderOffsetPx, 13);
  assert.equal(entry.zIndex, 5);
});

test('shipped local cohorts keep one grid winner plus bounded surplus contenders', () => {
  const makeRecord = (id, priority, x, y = 20) => ({
    id,
    priority,
    screen: { x, y },
    entry: { id },
  });
  const sameCell = [
    makeRecord('low', 1, 20),
    makeRecord('high', 3, 21),
    makeRecord('mid', 2, 22),
    makeRecord('offscreen', 100, -500),
  ];
  const selected = selectLocalInfrastructureOverlayCohort(sameCell, {
    maxEntries: 700,
    cohortLimit: LOCAL_OVERLAY_COHORT_LIMIT,
    gridPx: 138,
    width: 1440,
    height: 900,
    project: (record) => record.screen,
  });
  assert.deepEqual(
    selected.map(({ id }) => id),
    ['high', 'mid'],
  );

  const field = Array.from({ length: 220 }, (_, index) =>
    makeRecord(`record-${index}`, 1000 - index, index * 140),
  );
  const datacenters = selectLocalInfrastructureOverlayCohort(field, {
    maxEntries: 700,
    cohortLimit: LOCAL_OVERLAY_COHORT_LIMIT,
    gridPx: 138,
    width: 150_000,
    height: 900,
    project: (record) => record.screen,
  });
  const dams = selectLocalInfrastructureOverlayCohort(field, {
    maxEntries: 900,
    cohortLimit: LOCAL_OVERLAY_COHORT_LIMIT,
    gridPx: 132,
    width: 150_000,
    height: 900,
    project: (record) => record.screen,
  });
  assert.equal(datacenters.length, LOCAL_OVERLAY_COHORT_LIMIT);
  assert.equal(dams.length, LOCAL_OVERLAY_COHORT_LIMIT);

  const pairedCells = Array.from({ length: 120 }, (_, index) => [
    makeRecord(`primary-${index}`, 1000, index * 140),
    makeRecord(`surplus-${index}`, 900, index * 140 + 1),
  ]).flat();
  const hostBound = selectLocalInfrastructureOverlayCohort(pairedCells, {
    maxEntries: 700,
    cohortLimit: LOCAL_OVERLAY_COHORT_LIMIT,
    gridPx: 138,
    width: 20_000,
    height: 900,
    project: (record) => record.screen,
  });
  assert.equal(hostBound.length, LOCAL_OVERLAY_COHORT_LIMIT);
  assert.equal(
    hostBound.filter(({ id }) => id.startsWith('primary-')).length,
    120,
  );
  assert.equal(
    hostBound.filter(({ id }) => id.startsWith('surplus-')).length,
    40,
  );
});

test('local overlay publisher owns add/remove/visibility lifecycle and becomes inert on destroy', () => {
  const calls = [];
  const publisher = createLocalInfrastructureOverlayPublisher({
    sourceId: 'local-datacenters',
    host: {
      setVisible: (...args) => calls.push(['visible', ...args]),
      setEntries: (...args) => calls.push(['entries', ...args]),
      clearSource: (...args) => calls.push(['clear', ...args]),
    },
  });

  publisher.publish([{ id: 'ignored-before-show' }]);
  publisher.show();
  publisher.show();
  publisher.publish([{ id: 'dc-1' }]);
  publisher.publish([]);
  publisher.hide();
  publisher.show();
  publisher.publish([{ id: 'dc-2' }]);
  publisher.destroy();
  const countAtDestroy = calls.length;
  publisher.show();
  publisher.publish([{ id: 'zombie' }]);

  assert.equal(
    calls.length,
    countAtDestroy,
    'destroyed publishers reject late source work',
  );
  assert.deepEqual(calls[0], ['visible', 'local-datacenters', true]);
  assert.deepEqual(calls[1].slice(0, 3), [
    'entries',
    'local-datacenters',
    [{ id: 'dc-1' }],
  ]);
  assert.deepEqual(calls[1][3], {
    cohortLimit: LOCAL_OVERLAY_COHORT_LIMIT,
    collisionCapacity: 96,
    moving: false,
  });
  assert.deepEqual(calls[2].slice(0, 3), ['entries', 'local-datacenters', []]);
  assert.deepEqual(calls[3], ['visible', 'local-datacenters', false]);
  assert.deepEqual(calls[4], ['visible', 'local-datacenters', true]);
  assert.deepEqual(calls[6], ['clear', 'local-datacenters']);
  assert.deepEqual(calls[7], ['visible', 'local-datacenters', false]);
});

test('slow parked frames do not keep republishing the same local overlay cohort', async (t) => {
  const env = await createRealLocalLayerHarness();
  const clock = installFakeClock(t);
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });
  const publications = () =>
    env.hostCalls.filter(([type]) => type === 'entries');
  env.preRender.raise();
  assert.equal(publications().length, 1);
  assert.ok(
    publications()[0][2].length > 0,
    'the initial cohort must be populated',
  );
  for (let i = 0; i < 6; i++) {
    clock.advance(1_000); // Every slow frame passes the 450 ms source throttle.
    env.preRender.raise();
  }
  assert.equal(
    publications().length,
    1,
    'unchanged publication invalidates the real host and requests another slow frame',
  );

  nudgeEye(env, env.fake.eyePosition(), 10_000);
  env.moveEnd.raise();
  env.preRender.raise();
  assert.equal(
    publications().length,
    2,
    'changed stem positions must still reach the host',
  );
  env.layer.disable(env.viewer);
  await env.layer.enable(env.viewer);
  env.preRender.raise();
  assert.equal(
    publications().length,
    3,
    're-enable must republish after clearing the host',
  );
});

test('real layer disable clears its published host entries and balances settle listeners', async () => {
  const env = await createRealLocalLayerHarness();
  env.preRender.raise();
  assert.ok(
    env.hostCalls.some(([type]) => type === 'entries'),
    'real preRender path did not publish',
  );

  env.layer.disable(env.viewer);
  assert.ok(
    env.hostCalls.some(
      (call) => call[0] === 'clear' && call[1] === 'local-dams',
    ),
    'real disable path must clear the host source',
  );
  assert.equal(env.moveEnd.listeners.size, 0);
  assert.equal(env.moveEnd.addCount, 1);
  assert.equal(env.moveEnd.removeCount, 1);

  await env.layer.enable(env.viewer);
  await env.layer.enable(env.viewer);
  assert.equal(
    env.moveEnd.listeners.size,
    1,
    'repeated enable must retain one settle listener',
  );
  env.layer.disable(env.viewer);
  assert.equal(env.moveEnd.addCount, 2);
  assert.equal(env.moveEnd.removeCount, 2);

  await env.layer.enable(env.viewer);
  env.layer.destroy(env.viewer);
  assert.equal(env.moveEnd.listeners.size, 0);
  assert.equal(env.moveEnd.addCount, 3);
  assert.equal(env.moveEnd.removeCount, 3);
  const addCountAtDestroy = env.moveEnd.addCount;
  await env.layer.enable(env.viewer);
  assert.equal(
    env.moveEnd.addCount,
    addCountAtDestroy,
    'destroyed layer must stay permanently inert',
  );
  env.cleanup();
});

test('unchanged moveEnds do not rewrite the stem and real tip changes write it once', async () => {
  const env = await createRealLocalLayerHarness();
  env.preRender.raise();
  const stems = env.fake.set('stems');
  const dots = env.fake.set('dots');
  const writes = () => [stems.writes, dots.writes];
  const before = writes();

  env.moveEnd.raise();
  env.preRender.raise();
  env.moveEnd.raise();
  env.preRender.raise();
  assert.deepEqual(writes(), before, 'an unchanged camera writes nothing');

  const camera = env.fake.eyePosition();
  nudgeEye(env, camera, LOCAL_STEM_TIP_EPSILON_M / 10);
  env.moveEnd.raise();
  env.preRender.raise();
  assert.deepEqual(
    writes(),
    before,
    'sub-epsilon camera noise must not move the tip',
  );

  for (const [step, dx] of [
    [1, 10_000],
    [2, 20_000],
    [3, 30_000],
  ]) {
    nudgeEye(env, camera, dx);
    env.moveEnd.raise();
    env.preRender.raise();
    assert.deepEqual(
      writes(),
      [before[0] + step, before[1] + step],
      'each real tip change writes the stem and its dot exactly once',
    );
  }
  const [stem] = stems.items.values();
  const [dot] = dots.items.values();
  assert.deepEqual(
    dot.pos,
    stem.positions[1],
    'the dot stands on the stem tip',
  );
  env.layer.destroy(env.viewer);
  env.cleanup();
});

test('a real enabled local layer has no native label graphics at runtime', async () => {
  const env = await createRealLocalLayerHarness();
  const sets = env.fake.liveSets();
  assert.ok(sets.length > 0, 'runtime guard requires populated sets');
  assert.deepEqual(
    sets.map((record) => record.kind).sort(),
    ['icons', 'lines', 'lines', 'lines', 'points', 'shapes', 'shapes'],
    'labels go through the overlay host, never a set of their own',
  );
  env.layer.destroy(env.viewer);
  env.cleanup();
});

test('local infrastructure attenuates stems flush at street & orbit zoom and lifts proportionally at city/regional zoom', async (t) => {
  const env = await createRealLocalLayerHarness();
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });
  const base = toLonLatH(targetPositionOf(env));
  const measureStem = (heightM) => {
    env.fake.setEye(base.lon, base.lat, heightM);
    env.moveEnd.raise();
    env.preRender.raise();
    const [stem] = env.fake.set('stems').items.values();
    const [from, to] = stem.positions;
    return {
      stemM: Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z),
      show: stem.show,
    };
  };

  // Street zoom (<= 12 km): stem is 0 px flush and hidden.
  const street = measureStem(8_000);
  assert.equal(street.stemM, 0, 'street zoom stem must sit flush on anchor');
  assert.equal(street.show, false, 'flush street stem hides zero-length line');

  // City plateau (25 km): smooth attenuated stem (~1,000 m, never a 65 px spike).
  const city = measureStem(25_000);
  assert.ok(
    city.stemM >= 600 && city.stemM <= 1_800,
    `city zoom stem should be gracefully attenuated: ${city.stemM.toFixed(1)} m`,
  );
  assert.equal(city.show, true);

  // Far orbit (5,000 km >= 2,200 km): stem is 0 px flush and hidden.
  const orbit = measureStem(5_000_000);
  assert.equal(orbit.stemM, 0, 'orbit zoom stem must sit flush on globe');
  assert.equal(orbit.show, false, 'flush orbit stem hides zero-length line');
});

test('badge mode decouples globe-dot breadth above 1,500 km and staggers colliding adjacent badges strictly world-vertically', async (t) => {
  const features = [
    {
      type: 'Feature',
      id: 'dc-1',
      properties: { name: '360 Spear' },
      geometry: { type: 'Point', coordinates: [-122.391, 37.79] },
    },
    {
      type: 'Feature',
      id: 'dc-2',
      properties: { name: '365 Main' },
      geometry: { type: 'Point', coordinates: [-122.3911, 37.79] },
    },
    {
      type: 'Feature',
      id: 'dc-3',
      properties: { name: '370 Main' },
      geometry: { type: 'Point', coordinates: [-122.3912, 37.79] },
    },
    {
      type: 'Feature',
      id: 'dc-4',
      properties: { name: '375 Main' },
      geometry: { type: 'Point', coordinates: [-122.3913, 37.79] },
    },
  ];
  let obliqueProjection = true;
  const env = await createRealLocalLayerHarness({
    features,
    layerOptions: {
      markerStyle: 'badge',
      badgeGlyph: 'datacenter',
      globeDotsLimit: Number.POSITIVE_INFINITY,
      globeDotColor: '#ffc857',
      globeDotMinHeightM: 1_500_000,
      // Oblique view lifts higher geodetic altitudes upward on screen; nadir
      // collapses all altitudes onto the same pixel.
      projectToWindow: (_viewer, pos) => {
        if (!obliqueProjection) return { x: 400, y: 300 };
        const ll = toLonLatH(pos);
        return { x: 400, y: 300 - ll.height * 0.04 };
      },
    },
  });
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });

  // Orbit (2,500 km > 1,500 km): all 4 features glow in globeDots as shared
  // luminous radial-glow billboard sprites while pins/stems hide.
  env.fake.setEye(-122.391, 37.79, 2_500_000);
  env.moveEnd.raise();
  env.preRender.raise();
  const globeDots = env.fake.set('globe-dots');
  assert.equal(globeDots.kind, 'icons');
  assert.equal(globeDots.show, true);
  assert.equal(globeDots.items.size, 4);
  const globeItems = [...globeDots.items.values()];
  assert.ok(
    globeItems[0].image?.svg?.includes('<radialGradient'),
    'globe-dots render soft radial-glow SVG sprites',
  );
  assert.ok(
    globeItems[0].image.svg.includes('#ffc857'),
    'globe-dots carry the layer accent hex',
  );
  assert.ok(
    globeItems.every((item) => item.image === globeItems[0].image),
    'all globe-dots share a single cached sprite reference',
  );
  assert.ok(globeItems[0].scaleByDistance, 'globe-dots use smooth GPU scaleByDistance');
  assert.equal(globeItems[0].rotationMode, undefined);
  assert.equal(env.fake.set('pins').show, false);
  assert.equal(env.fake.set('stems').show, false);

  // City zoom (25 km < 220 km, oblique): globeDots hide, badges & vertical stagger engage.
  env.fake.setEye(-122.391, 37.79, 25_000);
  env.moveEnd.raise();
  env.preRender.raise();
  assert.equal(globeDots.show, false);
  assert.equal(env.fake.set('pins').show, true);
  assert.equal(env.fake.set('stems').show, true);

  const stems = [...env.fake.set('stems').items.values()];
  const pins = [...env.fake.set('pins').items.values()];
  const shownPins = pins.filter((p) => p.show);
  const hiddenPins = pins.filter((p) => !p.show);
  assert.equal(
    shownPins.length,
    3,
    'at most 3 vertical stagger tiers draw at one screen pixel in oblique view',
  );
  assert.equal(
    hiddenPins.length,
    1,
    '4th colliding badge is suppressed cleanly',
  );

  // Every shown stem's base and tip share the EXACT same geodetic (lon, lat) — ZERO diagonal tilt!
  const heights = [];
  for (const pin of shownPins) {
    const stem = stems.find((s) => s.id === pin.id);
    const [from, to] = stem.positions;
    const baseLl = toLonLatH(from);
    const tipLl = toLonLatH(to);
    assert.ok(
      Math.abs(baseLl.lon - tipLl.lon) < 1e-7 &&
        Math.abs(baseLl.lat - tipLl.lat) < 1e-7,
      `stem ${pin.id} must stay strictly world-vertical (no lateral tilt)`,
    );
    heights.push(tipLl.height);
  }
  heights.sort((a, b) => a - b);
  assert.ok(
    heights[1] > heights[0] + 100 && heights[2] > heights[1] + 100,
    `staggered tiers must rise strictly vertically: ${heights.map((h) => h.toFixed(0)).join(', ')}`,
  );

  // Straight-down nadir view: raising altitude still projects onto (400, 300),
  // so only the highest-priority badge stays visible (zero overlapping stack).
  obliqueProjection = false;
  env.moveEnd.raise();
  env.preRender.raise();
  const nadirShown = [...env.fake.set('pins').items.values()].filter(
    (p) => p.show,
  );
  assert.equal(
    nadirShown.length,
    1,
    'nadir view suppresses colliding lower-priority badges instead of stacking them',
  );

  // Regional micro-dot altitude (400 km > 220 km): stagger disengages cleanly so
  // tiny micro-dots are never needlessly lifted or hidden.
  env.fake.setEye(-122.391, 37.79, 400_000);
  env.moveEnd.raise();
  env.preRender.raise();
  const regionalShown = [...env.fake.set('pins').items.values()].filter(
    (p) => p.show,
  );
  assert.equal(
    regionalShown.length,
    4,
    'above badge band, stagger clears so micro-dots remain visible',
  );
});

/** A badge layer of three data centres over a host that records obstacles. */
async function createBadgeObstacleHarness(t, { pan }) {
  const obstacles = [];
  const entries = [];
  const env = await createRealLocalLayerHarness({
    features: [-122.39, -122.3, -122.2].map((lon, i) => ({
      type: 'Feature',
      id: `dc-${i}`,
      properties: { name: `DC ${i}` },
      geometry: { type: 'Point', coordinates: [lon, 37.79] },
    })),
    layerOptions: {
      id: 'local-datacenters',
      markerStyle: 'badge',
      badgeGlyph: 'datacenter',
      globeDotsLimit: Number.POSITIVE_INFINITY,
      globeDotMinHeightM: 1_500_000,
      // Hosted's Data Centers labels: gone above 65 km (cut at 74.75 km).
      overlayOptions: {
        variant: 'label',
        paintLane: 'surface-marker',
        altitudeFadeStart: 38_000,
        altitudeFadeEnd: 65_000,
      },
      overlayHost: {
        setVisible() {},
        setEntries: (_id, list) => entries.push(list.length),
        clearSource() {},
        setMarkerObstacles: (id, xy, count, halfExtentPx) =>
          obstacles.push({
            id,
            xy: Array.from(xy.subarray(0, count * 2)),
            halfExtentPx,
          }),
      },
      // Badge i is 100 px right of the last, the lot shifted by the pan.
      projectToWindow: (_viewer, position) => ({
        x: 200 + (toLonLatH(position).lon + 122.39) * 1000 + pan.x,
        y: 300,
      }),
      projectManyToWindow(_viewer, worldXyz, screenXy) {
        for (let i = 0; i < worldXyz.length / 3; i++) {
          screenXy[i * 2] = 200 + i * 100 + pan.x;
          screenXy[i * 2 + 1] = 300;
        }
        return true;
      },
    },
  });
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });
  return { env, obstacles, entries };
}

test('a pan refreshes the badge obstacles on the next frame, without waiting for the 450 ms visibility walk', async (t) => {
  const pan = { x: 0 };
  const { env, obstacles, entries } = await createBadgeObstacleHarness(t, {
    pan,
  });
  env.fake.setEye(-122.3, 37.79, 30_000);
  env.moveEnd.raise();
  env.preRender.raise();
  assert.deepEqual(obstacles.at(-1), {
    id: 'local-datacenters',
    xy: [200, 300, 300, 300, 400, 300],
    halfExtentPx: 16,
  });
  const walks = entries.length;
  assert.ok(walks > 0, 'the walk published the labels');

  // The view pans 37 px and a frame is drawn at once: the walk is not due
  // for 450 ms, the badges are where the frame draws them.
  pan.x = 37;
  env.preRender.raise();
  assert.equal(entries.length, walks, 'no visibility walk ran');
  assert.deepEqual(obstacles.at(-1).xy, [237, 300, 337, 300, 437, 300]);
  pan.x = 81;
  env.preRender.raise();
  assert.deepEqual(obstacles.at(-1).xy, [281, 300, 381, 300, 481, 300]);
});

test("badges drawn above the layer's own label ceiling stay obstacles, and none are given from the globe-dot band or a layer turned off", async (t) => {
  const { env, obstacles, entries } = await createBadgeObstacleHarness(t, {
    pan: { x: 0 },
  });
  // 100 km: over the Data Centers labels' 74.75 km cut, under the 200 km at
  // which installation badge labels show. The badges are still drawn.
  env.fake.setEye(-122.3, 37.79, 100_000);
  env.moveEnd.raise();
  env.preRender.raise();
  assert.equal(entries.at(-1), 0, 'no Data Centers label at 100 km');
  assert.equal(
    [...env.fake.set('pins').items.values()].filter((pin) => pin.show).length,
    3,
    'its badges are drawn',
  );
  assert.deepEqual(obstacles.at(-1), {
    id: 'local-datacenters',
    xy: [200, 300, 300, 300, 400, 300],
    halfExtentPx: 16,
  });

  // 2,500 km: GPU globe dots, no badge drawn, nothing to keep labels off.
  env.fake.setEye(-122.3, 37.79, 2_500_000);
  env.moveEnd.raise();
  env.preRender.raise();
  assert.equal(env.fake.set('pins').show, false);
  assert.deepEqual(obstacles.at(-1).xy, []);

  // Back to drawn badges, then the layer is turned off.
  env.fake.setEye(-122.3, 37.79, 100_000);
  env.moveEnd.raise();
  env.preRender.raise();
  assert.equal(obstacles.at(-1).xy.length, 6);
  const given = obstacles.length;
  env.layer.disable(env.viewer);
  assert.deepEqual(obstacles.at(-1).xy, [], 'taken back on hide');
  env.preRender.raise();
  assert.equal(obstacles.length, given + 1, 'and none given while off');
});

test('local infrastructure draws through the renderer, with no per-frame geometry callbacks', () => {
  const source = readFileSync(
    new URL('./localGeojsonCore.js', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(source, /from 'cesium'/);
  assert.match(source, /findCamera\(viewer\)\?\.on\('moveEnd'/);
  assert.match(source, /findFrame\(viewer\)\?\.on\('preRender'/);
  assert.match(source, /if \(refreshStemGeometry \|\| terrainFloorChanged\)/);
  assert.match(source, /now - _lastVisibilityUpdate >= VISIBILITY_UPDATE_MS/);
});

// ─── Bundled-dataset failure surfacing (roadmap L7) ───────────
//
// These datasets ship with the build, so a failed load means a broken
// install. Before this contract the catch only logged: a dead layer and an
// empty one both reported {count: 0} and the manager painted a green ON chip.

/** Build the failing layer alone — the harness above owns the happy path. */
async function enableLayerWithFetch(
  fetchImpl,
  { windowStub, failDraw = false } = {},
) {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  globalThis.window = windowStub || { dispatchEvent() {} };
  const viewer = {};
  const fake = bindFakeGroundRenderer(viewer);
  if (failDraw) {
    const points = fake.draw.points;
    fake.draw.points = () => {
      fake.draw.points = points;
      throw new Error('the renderer refused a set');
    };
  }
  const layer = createLocalGeoJsonLayer({
    id: 'local-dams',
    url: '/missing.geojsonl',
    name: 'Dams',
    color: '#0088ff',
    overlayHost: { setVisible() {}, setEntries() {}, clearSource() {} },
    inputFor: () => ({
      onClick: () => () => {},
      suspendCamera: () => () => {},
    }),
  });
  const enable = async () => {
    globalThis.fetch = fetchImpl;
    try {
      await layer.enable(viewer);
    } finally {
      globalThis.fetch = originalFetch;
    }
  };
  await enable();
  const cleanup = () => {
    layer.destroy(viewer);
    fake.unbind();
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  };
  return { layer, viewer, fake, cleanup, enable };
}

test('a bundled-dataset failure reduces to a short, honest reason', () => {
  assert.equal(
    localDatasetError(
      new SyntaxError('Unexpected token < in JSON at position 0'),
    ),
    'dataset is malformed',
  );
  assert.equal(
    localDatasetError(new Error('HTTP 404')),
    'dataset unavailable (HTTP 404)',
  );
  assert.equal(localDatasetError(new Error('')), 'dataset unavailable');
  assert.equal(localDatasetError(undefined), 'dataset unavailable');
});

test('a missing dataset reports UNAVAILABLE instead of a silent empty layer', async () => {
  const { layer, cleanup } = await enableLayerWithFetch(async () => ({
    ok: false,
    status: 404,
    text: async () => '<!DOCTYPE html>',
  }));
  const stats = layer.getStats();
  assert.equal(stats.count, 0);
  assert.equal(stats.lastUpdate, null);
  assert.equal(stats.error, 'dataset unavailable (HTTP 404)');
  assert.equal(layerFeedState(stats), 'unavailable');
  cleanup();
});

test('a corrupt dataset line reports malformed rather than parsing into nothing', async () => {
  const { layer, cleanup } = await enableLayerWithFetch(async () => ({
    ok: true,
    status: 200,
    text: async () => '{"type":"Feature"\n',
  }));
  const stats = layer.getStats();
  assert.equal(stats.error, 'dataset is malformed');
  assert.equal(layerFeedState(stats), 'unavailable');
  cleanup();
});

const ONE_POLYGON_FEATURE = JSON.stringify({
  type: 'Feature',
  id: 'dam-1',
  properties: { name: 'Test Dam' },
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [-97.7, 30.2],
        [-97.69, 30.2],
        [-97.69, 30.21],
        [-97.7, 30.2],
      ],
    ],
  },
});

const serveOnePolygon = async () => ({
  ok: true,
  status: 200,
  text: async () => ONE_POLYGON_FEATURE,
});

/** A window whose context store throws once — an exception during post-processing. */
function windowThatFailsOnce() {
  let armed = true;
  let store;
  return {
    dispatchEvent() {},
    get __gevContextStore() {
      if (armed) {
        armed = false;
        throw new Error('post-processing failed');
      }
      return store;
    },
    set __gevContextStore(value) {
      store = value;
    },
  };
}

test('a post-processing failure rolls the sets back, and the retry does not double them', async () => {
  // Publishing early made every later enable() skip the loader; a failure
  // after the sets were made must let go of them, or the retry doubles up.
  const { layer, fake, cleanup, enable } = await enableLayerWithFetch(
    serveOnePolygon,
    {
      windowStub: windowThatFailsOnce(),
    },
  );

  const failed = layer.getStats();
  assert.equal(failed.error, 'dataset unavailable (post-processing failed)');
  assert.equal(failed.count, 0);
  assert.equal(failed.lastUpdate, null);
  assert.equal(layerFeedState(failed), 'unavailable');
  assert.equal(
    fake.liveSets().length,
    0,
    'rollback must dispose the sets it made',
  );

  await enable();
  const retried = layer.getStats();
  assert.equal(
    retried.error,
    null,
    'the retry must clear the error, not skip the loader',
  );
  assert.equal(retried.count, 1);
  assert.ok(Number.isFinite(retried.lastUpdate));
  assert.equal(
    fake.liveSets().length,
    7,
    'the retry must not leave two builds drawn',
  );
  cleanup();
});

test('a set the renderer refuses surfaces as an error instead of healthy stats', async () => {
  const { layer, fake, cleanup } = await enableLayerWithFetch(serveOnePolygon, {
    failDraw: true,
  });
  const stats = layer.getStats();
  assert.equal(stats.error, 'dataset unavailable (the renderer refused a set)');
  assert.equal(stats.count, 0);
  assert.equal(stats.lastUpdate, null);
  assert.equal(layerFeedState(stats), 'unavailable');
  assert.equal(
    fake.liveSets().length,
    0,
    'the sets made before the refusal are let go',
  );
  cleanup();
});

test('a loaded dataset is distinguishable from a dead one', async () => {
  const env = await createRealLocalLayerHarness();
  const stats = env.layer.getStats();
  assert.equal(stats.error, null);
  assert.ok(stats.count > 0);
  assert.ok(
    Number.isFinite(stats.lastUpdate),
    'a successful load must timestamp itself',
  );
  assert.equal(layerFeedState(stats), 'nominal');
  env.layer.destroy(env.viewer);
  env.cleanup();
});

// ── Ground-sample retry vs the idle render governor ───────────────────────────
//
// These layers take NO continuous hold and have updateInterval 0, so nothing
// else ever asks for a frame. The stem grounding retry lives in preRender: if
// the first sample fails (tiles not yet sampleable) and no frame is scheduled,
// a parked camera never produces the retry frame and the stem stays at
// ellipsoid height — buried in, or floating over, the photoreal mesh until the
// user happens to move. main retried continuously; under the governor the
// retry must schedule its own frame. (perf rebase 2026-08-17)

/** Drop the camera to `altM` above the fixture dam so retries are in range. */
function setCameraAltitude(env, altM) {
  env.fake.setEye(-97.695, 30.205, altM);
}

function governorReasons() {
  return getRenderGovernorDiagnostics().recentRequests.map(
    (entry) => entry.reason,
  );
}

test('ground sampling waits for visible globe tiles before caching a height', async (t) => {
  const env = await createRealLocalLayerHarness({
    sampleHeightSupported: true,
    sampleHeight: () => 117,
  });
  const clock = installFakeClock(t);
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });
  Object.assign(env.fake.globe, {
    show: true,
    tilesLoaded: false,
    terrain: () => 117,
  });
  setCameraAltitude(env, 20_000);
  env.preRender.raise();
  assert.equal(
    env.sampleCalls.count,
    0,
    'streaming terrain must not become a permanent coarse sample',
  );
  assert.ok(Math.abs(baseHeightM(env)) < 0.01);
  env.fake.globe.tilesLoaded = true;
  clock.advance(2_100);
  env.preRender.raise();
  assert.equal(
    env.sampleCalls.count,
    1,
    'the existing retry must sample the settled scene',
  );
  assert.ok(Math.abs(baseHeightM(env) - 117) < 0.01);
});

test('an unseen base is not sampled and arms no retry until it is in view', async (t) => {
  // Out of view the scene has no surface under the base, so the depth sample
  // would pass through the Earth (about -6,344 km) and fail on every retry.
  const env = await createRealLocalLayerHarness({
    sampleHeightSupported: true,
    sampleHeight: () => 117,
  });
  _resetRenderGovernorForTest();
  const governorScene = {
    renders: 0,
    requestRender() {
      this.renders += 1;
    },
  };
  installRenderGovernor(framePortFor(governorScene));
  governorScene.renders = 0; // discard the governor's own install settling frame
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const clock = installFakeClock(t);
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
    _resetRenderGovernorForTest();
  });
  Object.assign(env.fake.globe, {
    show: true,
    tilesLoaded: true,
    terrain: () => 117,
  });
  const base = fromDegrees(-97.695, 30.205, 0);
  setCameraAltitude(env, 20_000);
  // Above the base, looking away from it: outside the frustum.
  env.fake.lookAt(base, { away: true });
  runArmedRetryChain(env, t, clock, 5);
  assert.equal(
    env.sampleCalls.count,
    0,
    'an off-screen base must not be sampled',
  );
  assert.equal(
    governorScene.renders,
    0,
    'an off-screen base must not keep a parked camera rendering',
  );
  assert.ok(Math.abs(baseHeightM(env)) < 0.01);

  // In the frustum but over the horizon: 50 m up, about 67 km away.
  env.fake.setEye(-97.0, 30.205, 50);
  env.fake.lookAt(base);
  runArmedRetryChain(env, t, clock, 5);
  assert.equal(
    env.sampleCalls.count,
    0,
    'a base over the horizon must not be sampled',
  );
  assert.equal(governorScene.renders, 0);

  setCameraAltitude(env, 20_000);
  env.fake.lookAt(null);
  env.preRender.raise();
  assert.equal(
    env.sampleCalls.count,
    1,
    'the base is sampled on the first walk that sees it',
  );
  assert.ok(Math.abs(baseHeightM(env) - 117) < 0.01);
});

/**
 * Stand the harness camera `southM` metres south of the base at `cameraM`
 * metres above the ellipsoid, looking at the base's ground at `groundM` (or
 * directly away from it). Answers whether the ellipsoid-height base is
 * wholly outside the view.
 */
function aimCamera(
  env,
  { groundM, cameraM, southM, away = false, fov = Math.PI / 3 },
) {
  const { lon, lat } = toLonLatH(targetPositionOf(env));
  const southDeg = (southM / 6_371_000) * (180 / Math.PI);
  env.fake.setEye(lon, lat - southDeg, cameraM);
  Object.assign(env.fake.view, {
    fovy: fov,
    aspectRatio: 800 / 600,
    near: 1,
    far: 1e8,
  });
  env.fake.lookAt(fromDegrees(lon, lat, groundM), { away });
  return sphereOutside(
    frustumPlanes(env.fake.renderer.camera.pose()),
    fromDegrees(lon, lat, 0),
    1,
  );
}

const loadedTerrain = (height) => ({
  show: true,
  tilesLoaded: true,
  terrain: () => height,
});
const hiddenGlobe = {
  show: false,
  tilesLoaded: true,
  terrain: () => null,
};

for (const { label, globe, groundM, cameraM, southM, fov, baseOffScreen } of [
  // The Dead Sea (about -430 m) under a hidden globe, seen steeply down
  // through a narrow view: both 0 m and 9,000 m above it are off screen.
  {
    label: 'hidden-globe depression',
    globe: hiddenGlobe,
    groundM: -430,
    cameraM: 20,
    southM: 180,
    fov: Math.PI / 12,
    baseOffScreen: true,
  },
  // 2,500 m terrain from 3 km away at a shallow angle: the ellipsoid-height
  // base is far below the bottom of the screen.
  {
    label: 'high ground with loaded terrain',
    globe: loadedTerrain(2_500),
    groundM: 2_500,
    cameraM: 3_500,
    southM: 3_000,
    baseOffScreen: true,
  },
  {
    label: 'high ground under a hidden globe',
    globe: hiddenGlobe,
    groundM: 2_500,
    cameraM: 3_500,
    southM: 3_000,
    baseOffScreen: true,
  },
  // A low-geoid coast (about -63 m near Mumbai) from a camera 50 m above the
  // ellipsoid: the ellipsoidal horizon would hide the ground itself.
  {
    label: 'ground below the ellipsoid',
    globe: loadedTerrain(-63),
    groundM: -63,
    cameraM: 50,
    southM: 2_000,
    baseOffScreen: false,
  },
]) {
  test(`${label} in view is sampled`, async (t) => {
    const env = await createRealLocalLayerHarness({
      sampleHeightSupported: true,
      sampleHeight: () => groundM,
    });
    const clock = installFakeClock(t);
    t.after(() => {
      env.layer.destroy(env.viewer);
      env.cleanup();
    });
    Object.assign(env.fake.globe, globe);
    const baseOutside = aimCamera(env, { groundM, cameraM, southM, fov });
    if (baseOffScreen)
      assert.ok(
        baseOutside,
        'precondition: the ellipsoid-height base is off screen',
      );

    clock.advance(2_100);
    env.preRender.raise();
    assert.equal(env.sampleCalls.count, 1, 'the ground in view is sampled');
    assert.ok(Math.abs(baseHeightM(env) - groundM) < 0.01);
  });
}

test('under a hidden globe, ground behind the camera is not sampled', async (t) => {
  const env = await createRealLocalLayerHarness({
    sampleHeightSupported: true,
    sampleHeight: () => 2_500,
  });
  const clock = installFakeClock(t);
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });
  Object.assign(env.fake.globe, hiddenGlobe);
  aimCamera(env, {
    groundM: 2_500,
    cameraM: 3_500,
    southM: 3_000,
    away: true,
  });
  clock.advance(2_100);
  env.preRender.raise();
  assert.equal(env.sampleCalls.count, 0);
});

test('settled terrain refinement lifts an already sampled stem without another GPU sample', async (t) => {
  const env = await createRealLocalLayerHarness({
    sampleHeightSupported: true,
    sampleHeight: () => 117,
  });
  const clock = installFakeClock(t);
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });
  let terrain = 117;
  const globe = Object.assign(env.fake.globe, {
    show: true,
    tilesLoaded: true,
    terrain: () => terrain,
  });
  setCameraAltitude(env, 20_000);
  env.preRender.raise();
  assert.ok(Math.abs(baseHeightM(env) - 117) < 0.01);

  terrain = 120;
  globe.tilesLoaded = false;
  clock.advance(500);
  env.preRender.raise();
  assert.ok(
    Math.abs(baseHeightM(env) - 117) < 0.01,
    'wait for the refined mesh to settle',
  );
  globe.tilesLoaded = true;
  clock.advance(500);
  env.preRender.raise();
  assert.ok(
    Math.abs(baseHeightM(env) - 120) < 0.01,
    'a parked marker must follow the refined floor',
  );

  terrain = 110;
  clock.advance(500);
  env.preRender.raise();
  assert.ok(
    Math.abs(baseHeightM(env) - 120) < 0.01,
    'a lower floor must not flatten existing geometry',
  );
  terrain = 140;
  globe.show = false;
  clock.advance(500);
  env.preRender.raise();
  assert.ok(
    Math.abs(baseHeightM(env) - 120) < 0.01,
    'hidden globe terrain must not constrain geometry',
  );
  assert.equal(
    env.sampleCalls.count,
    1,
    'terrain maintenance must not repeat the GPU readback',
  );
});

for (const [terrainHeight, sampledHeight, expectedHeight, globeShown] of [
  [117, -2238, 117, true],
  [-400, -410, -400, true],
  [117, 180, 180, true],
  [117, -20, -20, false],
]) {
  test(`ground sampling respects terrain ${terrainHeight} and geometry ${sampledHeight} with globe ${globeShown}`, async (t) => {
    const env = await createRealLocalLayerHarness({
      sampleHeightSupported: true,
      sampleHeight: () => sampledHeight,
    });
    installFakeClock(t);
    t.after(() => {
      env.layer.destroy(env.viewer);
      env.cleanup();
    });
    Object.assign(env.fake.globe, {
      show: globeShown,
      terrain: () => terrainHeight,
    });
    setCameraAltitude(env, 20_000);
    env.preRender.raise();
    assert.ok(
      Math.abs(baseHeightM(env) - expectedHeight) < 0.01,
      `base ${baseHeightM(env)} must respect the visible terrain without flattening roofs or below-sea-level terrain`,
    );
  });
}

test('a failed ground sample schedules the retry frame the idle governor would never produce', async (t) => {
  const env = await createRealLocalLayerHarness({
    sampleHeightSupported: true,
  });
  _resetRenderGovernorForTest();
  installRenderGovernor(framePortFor({ requestRender() {} }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
    _resetRenderGovernorForTest();
  });

  // Close enough that a retry could succeed, on a scene that CAN sample but
  // whose tiles are not sampleable yet — a camera parked over a dam while the
  // photoreal mesh is still streaming in.
  setCameraAltitude(env, 20_000);
  env.preRender.raise();

  assert.ok(
    !governorReasons().some((reason) =>
      reason.startsWith('local-ground-retry'),
    ),
    'the request must be DEFERRED by the retry window, not fired inline',
  );
  t.mock.timers.tick(2_100); // GROUND_SAMPLE_RETRY_MS (2000) + slack
  assert.ok(
    governorReasons().includes('local-ground-retry:local-dams'),
    `expected a scheduled retry render; saw ${JSON.stringify(governorReasons())}`,
  );
});

test('a far camera arms no retry render — the governor stays fully idle', async (t) => {
  const env = await createRealLocalLayerHarness({
    sampleHeightSupported: true,
  });
  _resetRenderGovernorForTest();
  installRenderGovernor(framePortFor({ requestRender() {} }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
    _resetRenderGovernorForTest();
  });

  // 400 km up: way beyond GROUND_SAMPLE_MAX_DISTANCE_M, so no retry can ever
  // succeed and asking for frames would just spin the governor forever.
  setCameraAltitude(env, 400_000);
  env.preRender.raise();
  t.mock.timers.tick(5_000);

  assert.ok(
    !governorReasons().some((reason) =>
      reason.startsWith('local-ground-retry'),
    ),
    `a far camera must not request frames; saw ${JSON.stringify(governorReasons())}`,
  );
});

test('disable cancels a pending ground-retry render', async (t) => {
  const env = await createRealLocalLayerHarness({
    sampleHeightSupported: true,
  });
  _resetRenderGovernorForTest();
  installRenderGovernor(framePortFor({ requestRender() {} }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
    _resetRenderGovernorForTest();
  });

  setCameraAltitude(env, 20_000);
  env.preRender.raise();
  env.layer.disable(env.viewer);
  t.mock.timers.tick(5_000);

  assert.ok(
    !governorReasons().some((reason) =>
      reason.startsWith('local-ground-retry'),
    ),
    `a disabled layer must not wake the scene; saw ${JSON.stringify(governorReasons())}`,
  );
});

// ── The retry must be able to STOP (review round 2) ───────────────────────────
//
// The retry above arms itself off its own requested frame, so anything that
// makes the sample permanently impossible turns it into a perpetual-motion
// machine: every frame it asks for schedules the next 2 s timer, and the idle
// governor never gets to sleep. Two gates close that: the scene CAPABILITY
// (a scene that cannot sample heights must never arm) and a bounded budget of
// consecutive arms (a sampleable scene with no sampleable surface).

/** Draw `count` frames a 60 Hz frame apart on a fake clock. */
function runFrames(env, clock, count) {
  for (let i = 0; i < count; i++) {
    clock.advance(1000 / 60);
    env.preRender.raise();
  }
}

/** Freeze performance.now so the 450 ms visibility gate is under test control. */
function installFakeClock(t, startMs = 1_000_000) {
  const original = performance.now;
  let nowMs = startMs;
  performance.now = () => nowMs;
  t.after(() => {
    performance.now = original;
  });
  return {
    advance(ms) {
      nowMs += ms;
    },
  };
}

/**
 * Run the self-armed retry chain: each preRender walk arms a timer, the timer
 * asks the governor for a frame, and that frame is the next walk.
 */
function runArmedRetryChain(env, t, clock, cycles) {
  for (let i = 0; i < cycles; i += 1) {
    env.preRender.raise();
    clock.advance(2_100); // > GROUND_SAMPLE_RETRY_MS, in lockstep with the timers
    t.mock.timers.tick(2_100);
  }
}

/** The stem base the harness feature registered for voice targeting. */
function targetPositionOf(env) {
  const [stem] = env.fake.set('stems').items.values();
  const contextId = readEntityRecord(stem.meta)?.contextId;
  return getContextStore().entities.get(contextId)?.targetPosition;
}

/** Height of the (mutated-in-place) stem base — 0 until a sample lands. */
function baseHeightM(env) {
  // To the millimetre: back from ECEF, a height of 0 reads ~1e-9.
  return Math.round(toLonLatH(targetPositionOf(env)).height * 1000) / 1000 || 0;
}

/**
 * Count the eye reads a walk makes past its first. The retry path reads the
 * eye's distance to each ungrounded record; on a scene that cannot sample,
 * every one of them is waste (O(N) every 450 ms in a keyless scene that some
 * other layer keeps awake). Counted as surface samples asked for, the only
 * per-record retry work the renderer sees.
 */
function countRetryWork(env) {
  const start = env.sampleCalls.count;
  return {
    get count() {
      return env.sampleCalls.count - start;
    },
  };
}

test('a scene that cannot sample heights never arms a retry — not even once', async (t) => {
  // Keyless/no-sampleable-surface scene: sampleHeightSupported === false, so a
  // retry can NEVER succeed. Arming here re-armed forever (one 2 s timer per
  // requested frame) and quietly defeated the idle governor.
  const env = await createRealLocalLayerHarness({
    sampleHeightSupported: false,
  });
  _resetRenderGovernorForTest();
  const governorScene = {
    renders: 0,
    requestRender() {
      this.renders += 1;
    },
  };
  installRenderGovernor(framePortFor(governorScene));
  governorScene.renders = 0; // discard the governor's own install settling frame
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const clock = installFakeClock(t);
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
    _resetRenderGovernorForTest();
  });

  setCameraAltitude(env, 20_000); // in range: the ONLY thing missing is the capability
  // Settle the one-off geometry refresh (that walk legitimately measures the
  // camera distance to size the stem), then measure the STEADY state.
  env.preRender.raise();
  clock.advance(2_100);
  const distances = countRetryWork(env);
  runArmedRetryChain(env, t, clock, 5);

  assert.equal(
    governorScene.renders,
    0,
    'an unsampleable scene must ask for no frames at all',
  );
  assert.ok(
    !governorReasons().some((reason) =>
      reason.startsWith('local-ground-retry'),
    ),
    `no retry may be armed without the capability; saw ${JSON.stringify(governorReasons())}`,
  );
  assert.equal(
    env.sampleCalls.count,
    0,
    'and it must not even attempt the sample',
  );
  assert.equal(
    distances.count,
    0,
    'nor spend a single per-record distance on a retry that cannot succeed',
  );
  assert.equal(
    baseHeightM(env),
    0,
    'records stay at ellipsoid height — the pre-perf behavior',
  );
});

test('a sampleable scene still measures the retry distance it needs', async (t) => {
  // The mirror of the guard above: the capability check must gate the work, not
  // remove it — a scene that CAN sample still pays one distance per walk.
  const env = await createRealLocalLayerHarness({
    sampleHeightSupported: true,
  });
  _resetRenderGovernorForTest();
  installRenderGovernor(framePortFor({ requestRender() {} }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const clock = installFakeClock(t);
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
    _resetRenderGovernorForTest();
  });

  setCameraAltitude(env, 20_000);
  env.preRender.raise();
  clock.advance(2_100);
  const distances = countRetryWork(env);
  runArmedRetryChain(env, t, clock, 5);

  assert.ok(
    distances.count > 0,
    'the retry path must still measure range when it can sample',
  );
  assert.ok(env.sampleCalls.count > 0, 'and must still attempt the sample');
});

test('capability arriving late re-opens a spent budget without camera motion', async (t) => {
  // WebGL context restore / a tileset that only becomes sampleable later. A
  // parked camera has no moveEnd to re-open the budget, so the false→true edge
  // must do it — otherwise the layer stays permanently given-up.
  const env = await createRealLocalLayerHarness({
    sampleHeightSupported: true,
  });
  _resetRenderGovernorForTest();
  const governorScene = {
    renders: 0,
    requestRender() {
      this.renders += 1;
    },
  };
  installRenderGovernor(framePortFor(governorScene));
  governorScene.renders = 0;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const clock = installFakeClock(t);
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
    _resetRenderGovernorForTest();
  });

  setCameraAltitude(env, 20_000);
  runArmedRetryChain(env, t, clock, GROUND_SAMPLE_MAX_ARMED_RETRIES + 2);
  assert.equal(
    governorScene.renders,
    GROUND_SAMPLE_MAX_ARMED_RETRIES,
    'budget spent',
  );

  // Context lost, then restored — with the camera never touched.
  env.fake.capabilities.delete('sampleHeight');
  runArmedRetryChain(env, t, clock, 2);
  assert.equal(
    governorScene.renders,
    GROUND_SAMPLE_MAX_ARMED_RETRIES,
    'no arming while unsupported',
  );

  env.fake.capabilities.add('sampleHeight');
  runArmedRetryChain(env, t, clock, 3);
  assert.equal(
    governorScene.renders,
    GROUND_SAMPLE_MAX_ARMED_RETRIES + 3,
    'the false→true edge must re-open the budget on a parked camera',
  );
});

test('a sampleable scene that keeps failing gives up after a bounded run of arms', async (t) => {
  // Supported, but nothing under the feature is sampleable: every retry fails.
  const env = await createRealLocalLayerHarness({
    sampleHeightSupported: true,
  });
  _resetRenderGovernorForTest();
  const governorScene = {
    renders: 0,
    requestRender() {
      this.renders += 1;
    },
  };
  installRenderGovernor(framePortFor(governorScene));
  governorScene.renders = 0; // discard the governor's own install settling frame
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const clock = installFakeClock(t);
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
    _resetRenderGovernorForTest();
  });

  setCameraAltitude(env, 20_000);
  runArmedRetryChain(env, t, clock, GROUND_SAMPLE_MAX_ARMED_RETRIES);
  assert.equal(
    governorScene.renders,
    GROUND_SAMPLE_MAX_ARMED_RETRIES,
    'the chain must run its full budget before giving up',
  );

  // Budget spent: further parked frames retry the sample (free) but ask for
  // nothing more — the idle governor is allowed to sleep.
  runArmedRetryChain(env, t, clock, 10);
  assert.equal(
    governorScene.renders,
    GROUND_SAMPLE_MAX_ARMED_RETRIES,
    'past the cap the layer must stop arming instead of re-arming forever',
  );
});

test('after the cap a camera-motion frame still samples, and re-opens the budget', async (t) => {
  const env = await createRealLocalLayerHarness({
    sampleHeightSupported: true,
  });
  _resetRenderGovernorForTest();
  const governorScene = {
    renders: 0,
    requestRender() {
      this.renders += 1;
    },
  };
  installRenderGovernor(framePortFor(governorScene));
  governorScene.renders = 0; // discard the governor's own install settling frame
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const clock = installFakeClock(t);
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
    _resetRenderGovernorForTest();
  });

  setCameraAltitude(env, 20_000);
  runArmedRetryChain(env, t, clock, GROUND_SAMPLE_MAX_ARMED_RETRIES + 3);
  assert.equal(
    governorScene.renders,
    GROUND_SAMPLE_MAX_ARMED_RETRIES,
    'budget spent',
  );
  assert.equal(
    baseHeightM(env),
    0,
    'still ungrounded while the tiles were missing',
  );

  // The tiles finally arrive. Camera-motion frames are free (the user is
  // already paying for them), so the walk they trigger must still sample.
  env.setSampleHeight(() => 210);
  setCameraAltitude(env, 19_000);
  env.moveEnd.raise();
  clock.advance(2_100);
  env.preRender.raise();

  assert.ok(
    Math.abs(baseHeightM(env) - 210) < 1e-6,
    `the motion frame must ground the stem; base height ${baseHeightM(env)}`,
  );

  // Grounded, so there is nothing left to arm: no new frame requests either.
  runArmedRetryChain(env, t, clock, 5);
  assert.equal(
    governorScene.renders,
    GROUND_SAMPLE_MAX_ARMED_RETRIES,
    'a grounded record asks for no further frames',
  );
});

// ── Globe-LOD: bound the active-stem set by camera height ────────────────────
//
// createLocalGeoJsonLayer used to give every feature a live stem and walk all
// of them (geometry trig + Cesium property writes) on every camera move. With
// three bundled-infra layers that is ~5,700 records on a full-earth view — the
// frame-rate cliff that got the INFRASTRUCTURE first-run tile cut. The walk
// now asks src/data/localGeojsonLod.js which records may carry a stem, sized to
// the camera-height budget, and skips all per-frame cost for the rest.

/**
 * Harness with N in-view point features and a controllable camera height.
 * Even-indexed features are named (high label priority), odd ones anonymous.
 */
async function createMultiFeatureLodHarness({
  featureCount = 150,
  cameraHeightM = 9_000_000,
  footprintMinPx,
  // Each triangle's legs, in degrees, by feature index.
  sizeDeg = () => 0.004,
  // Capabilities the renderer has before the layer is built.
  capabilities = [],
  layerOptions = {},
} = {}) {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  const centerLon = -97.7;
  const centerLat = 30.2;
  // Polygons: the layer takes the polygon's bounding-sphere centre as the
  // stem anchor.
  const lines = Array.from({ length: featureCount }, (_, i) => {
    const lon = centerLon + (i % 12) * 0.02;
    const lat = centerLat + Math.floor(i / 12) * 0.02;
    const size = sizeDeg(i);
    return JSON.stringify({
      type: 'Feature',
      id: `dc-${i}`,
      properties:
        i % 2 === 0
          ? {
              name: `Datacenter ${i}`,
              tags: { name: `Datacenter ${i}`, operator: 'Example Cloud' },
            }
          : { tags: {} },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [lon, lat],
            [lon + size, lat],
            [lon + size, lat + size],
            [lon, lat],
          ],
        ],
      },
    });
  });
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () => lines.join('\n'),
  });
  globalThis.window = { dispatchEvent() {} };

  const viewer = {};
  const fake = bindFakeGroundRenderer(viewer, {
    eye: { lon: centerLon, lat: centerLat, height: cameraHeightM },
    canvas: { width: 1440, height: 900 },
  });
  for (const capability of capabilities) fake.capabilities.add(capability);
  const setPos = (m) => fake.setEye(centerLon, centerLat, m);
  setPos(cameraHeightM);
  const layer = createLocalGeoJsonLayer({
    id: 'local-datacenters',
    url: '/lod-fixture.geojsonl',
    name: 'LOD Datacenters',
    color: '#00ffff',
    ...(footprintMinPx === undefined ? {} : { footprintMinPx }),
    overlayHost: { setVisible() {}, setEntries() {}, clearSource() {} },
    projectToWindow: () => ({ x: 700, y: 450 }),
    inputFor: () => ({
      onClick: () => () => {},
      suspendCamera: () => () => {},
    }),
    ...layerOptions,
  });
  try {
    await layer.enable(viewer);
  } finally {
    globalThis.fetch = originalFetch;
  }
  return {
    layer,
    viewer,
    fake,
    preRender: fake.preRender,
    moveEnd: fake.moveEnd,
    setCameraHeight: setPos,
    centerLon,
    centerLat,
    /** The fills built, by item. */
    fills: () => [...fake.set('fills').items.values()],
    /** The stems drawn, by item. */
    stems: () => [...fake.set('stems').items.values()],
    /** The tip markers drawn, by item (remain shown when orbit stems sit flush). */
    markers: () => [...fake.set('dots').items.values()],
    shownIds() {
      return this.markers()
        .filter((marker) => marker.show !== false)
        .map((marker) => marker.id);
    },
    shownCount() {
      return this.shownIds().length;
    },
    cleanup() {
      fake.unbind();
      if (originalWindow === undefined) delete globalThis.window;
      else globalThis.window = originalWindow;
    },
  };
}

test('globe-LOD caps live stems at the camera-height budget and widens as you zoom in', async (t) => {
  const env = await createMultiFeatureLodHarness({
    featureCount: 150,
    cameraHeightM: 9_000_000,
  });
  const clock = installFakeClock(t);
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });

  // Full-earth framing: 150 in-view features, but the global band allows 80.
  env.preRender.raise();
  assert.equal(env.stems().length, 150, 'all features are materialized');
  assert.equal(
    env.shownCount(),
    INFRA_LOD_ACTIVE_MIN,
    'only the global-band budget carries a stem',
  );

  // Named features (label priority ~1240) outrank anonymous nodes (~60), so
  // every one of the 75 named features keeps a stem; the 5 remaining budget
  // slots go to unnamed ones.
  const shownIds = new Set(env.shownIds());
  const namedIds = Array.from({ length: 150 }, (_, i) => i)
    .filter((i) => i % 2 === 0)
    .map((i) => `dc-${i}`);
  assert.ok(
    namedIds.every((id) => shownIds.has(id)),
    'every named feature wins a stem before any unnamed one',
  );

  // Zoom to continental framing: the budget opens to MID (200), so all 150
  // in-view features now get a stem.
  env.setCameraHeight(1_000_000);
  env.moveEnd.raise();
  clock.advance(500); // clear the 450 ms visibility gate
  env.preRender.raise();
  assert.equal(
    env.shownCount(),
    150,
    'a closer camera lifts the cap above the in-view count',
  );
});

test('globe-LOD selection is stable between camera moves (no per-frame churn)', async (t) => {
  const env = await createMultiFeatureLodHarness({
    featureCount: 150,
    cameraHeightM: 9_000_000,
  });
  const clock = installFakeClock(t);
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });

  env.preRender.raise();
  const firstSet = env.shownIds().sort();
  assert.equal(firstSet.length, INFRA_LOD_ACTIVE_MIN);

  // A second walk with no intervening moveEnd must not re-select.
  clock.advance(500);
  env.preRender.raise();
  const secondSet = env.shownIds().sort();
  assert.deepEqual(
    secondSet,
    firstSet,
    'the active set only changes on camera moves',
  );
});

test('getLodDiagnostics reports the active/total split and the band budget', async (t) => {
  const env = await createMultiFeatureLodHarness({
    featureCount: 150,
    cameraHeightM: 9_000_000,
  });
  const clock = installFakeClock(t);
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });

  assert.deepEqual(
    env.layer.getLodDiagnostics(),
    {
      total: 150,
      active: 0,
      budgetLimit: 0,
      computed: false,
      footprints: 150,
      footprintsMeasured: 0,
    },
    'before the first walk: materialized but not yet selected',
  );

  env.preRender.raise();
  const global = env.layer.getLodDiagnostics();
  assert.equal(global.total, 150);
  assert.equal(global.active, INFRA_LOD_ACTIVE_MIN);
  assert.equal(global.budgetLimit, INFRA_LOD_ACTIVE_MIN);
  assert.equal(global.computed, true);
  assert.ok(
    global.active < global.total,
    'active < total means the declutter is engaged',
  );

  env.setCameraHeight(60_000);
  env.moveEnd.raise();
  clock.advance(500);
  env.preRender.raise();
  const regional = env.layer.getLodDiagnostics();
  assert.equal(
    regional.active,
    150,
    'regional band lifts the cap above the in-view count',
  );
  assert.ok(
    regional.budgetLimit >= 150,
    `regional budget widened (${regional.budgetLimit})`,
  );
});

test('a footprint-gated layer builds fills only for halls in frame and big enough on screen, and lets them go on the way out', async (t) => {
  const env = await createMultiFeatureLodHarness({
    featureCount: 150,
    cameraHeightM: 5_000_000,
    footprintMinPx: 6,
  });
  env.fake.globe.terrain = () => 0; // Known ground, so the frame test is exact.
  const ids = () => new Set(env.fills().map((item) => item.id));
  const clock = installFakeClock(t);
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });
  const walk = () => {
    env.moveEnd.raise();
    clock.advance(500);
    env.preRender.raise();
  };

  assert.equal(env.fills().length, 0, 'no fill is built before a walk');
  env.preRender.raise();
  assert.equal(env.fills().length, 0, 'from 5,000 km: markers only');
  assert.ok(env.shownCount() > 0, 'the markers still draw');
  assert.equal(env.layer.getLodDiagnostics().footprints, 0);

  // 8 km straight down, about 5 km inside the grid's south-west corner.
  // A 60 degree view spans about 9 km, so only nearby halls are in frame.
  env.fake.setEye(env.centerLon + 0.05, env.centerLat + 0.05, 8_000);
  walk();
  const near = env.fills();
  assert.ok(near.length > 0, 'near the ground the halls in frame get fills');
  assert.ok(
    near.length < 150,
    `the rest of the grid is out of frame (${near.length} built)`,
  );
  assert.ok(near.every((item) => item.show === true));
  assert.ok(ids().has('dc-26'), 'the hall below the eye is built');
  assert.ok(!ids().has('dc-149'), 'the hall far to the north is outside');
  assert.equal(env.layer.getLodDiagnostics().footprints, near.length);

  // A still camera rebuilds nothing.
  const writes = env.fake.set('fills').writes;
  clock.advance(500);
  env.preRender.raise();
  assert.equal(env.fake.set('fills').writes, writes, 'no rebuild when still');

  env.fake.setEye(env.centerLon + 0.19, env.centerLat + 0.19, 8_000);
  walk();
  assert.ok(ids().has('dc-117'), 'panning builds the hall now below the eye');
  assert.ok(!ids().has('dc-26'), 'the old hall is past the hold margin');

  // Counted as at the frame's corner (cosine 0.775 in this 60 degree
  // square view over 900 px), these 587 m halls are 6 px across from about
  // 98 km and held to about 113 km. At 105 km (5.6 px) a new hall is not
  // built, but the one already built is kept.
  env.fake.setEye(env.centerLon + 0.19, env.centerLat + 0.19, 105_000);
  walk();
  assert.ok(ids().has('dc-117'), 'held while still 5.2 px or more');
  assert.ok(!ids().has('dc-26'), 'a hall not built is not built at 5.6 px');
  env.fake.setEye(env.centerLon + 0.19, env.centerLat + 0.19, 125_000);
  walk();
  assert.equal(env.fills().length, 0, 'under 5.2 px every fill is let go');
  env.fake.setEye(env.centerLon + 0.19, env.centerLat + 0.19, 5_000_000);
  walk();
  assert.equal(env.fills().length, 0, 'zoomed out: every fill is let go');
  assert.equal(env.layer.getLodDiagnostics().footprints, 0);
});

/** A 1440 x 900 canvas seen with a 60 degree horizontal field of view. */
function desktopView(fake) {
  fake.view.fovy = 2 * Math.atan(Math.tan(Math.PI / 6) / 1.6);
  fake.view.aspectRatio = 1.6;
}

/**
 * Two halls 2 km apart: a median one (132 m corner to corner) and a large
 * one (441 m), seen straight down on a desktop canvas from above the point
 * between them.
 */
async function twoHalls(t) {
  const env = await createMultiFeatureLodHarness({
    featureCount: 2,
    cameraHeightM: 5_000_000,
    footprintMinPx: 0.5,
    sizeDeg: (i) => (i === 0 ? 0.0009 : 0.003),
  });
  env.fake.globe.terrain = () => 0;
  desktopView(env.fake);
  const clock = installFakeClock(t);
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });
  const at = (heightM) => {
    env.fake.setEye(env.centerLon + 0.01, env.centerLat + 0.001, heightM);
    env.moveEnd.raise();
    clock.advance(500);
    env.preRender.raise();
  };
  const ids = () =>
    env
      .fills()
      .map((item) => item.id)
      .sort();
  /** Walk twice where the eye is: the stems stand from the first. */
  const walk = () => {
    for (let i = 0; i < 2; i++) {
      env.moveEnd.raise();
      clock.advance(500);
      env.preRender.raise();
    }
  };
  return { env, at, ids, walk };
}

test('a footprint-gated layer builds a large hall from far higher than a median one', async (t) => {
  const { env, at, ids } = await twoHalls(t);
  env.preRender.raise();
  // Sizes count as large as at the frame's corner (cosine 0.83). From
  // 1,000 km the large hall is 0.67 px across and the median one 0.2 px.
  at(1_000_000);
  assert.deepEqual(ids(), ['dc-1'], 'only the large hall from 1,000 km');
  // The median hall is half a pixel across from about 398 km.
  at(420_000);
  assert.deepEqual(ids(), ['dc-1'], 'the median hall is 0.47 px: not yet');
  at(370_000);
  assert.deepEqual(ids(), ['dc-0', 'dc-1'], 'from 370 km both');
  // The large one stays to about 1,530 km (0.43 px).
  at(1_450_000);
  assert.deepEqual(ids(), ['dc-1']);
  at(1_600_000);
  assert.deepEqual(ids(), [], 'past its hold the large one goes too');
});

test('a tilted view measures a hall below the eye that the height alone would skip', async (t) => {
  const { env, walk } = await twoHalls(t);
  // A 90 degree square view, tilted 40 degrees: the ground straight below
  // is near the frame's lower edge, 0.77 times the height deep.
  env.fake.view.fovy = Math.PI / 2;
  env.fake.view.aspectRatio = 1;
  env.preRender.raise();
  const heightM = 1_000_000;
  const lon = env.centerLon + 0.0215;
  const lat = env.centerLat + 0.0015;
  env.fake.setEye(lon, lat, heightM);
  env.fake.lookAt(
    fromDegrees(
      lon,
      lat + (heightM * Math.tan((40 * Math.PI) / 180)) / 110_850,
      0,
    ),
  );
  walk();
  // Nothing in frame is nearer than 990.8 km, nor less deep than that
  // times the corner's cosine (0.58), where it draws up to 1 / 0.58 times
  // larger: the 441 m hall can be 0.6 px there, over the 0.43 px hold, so
  // the plan must measure it. Counting only the depth, it would be 0.34 px.
  assert.equal(env.layer.getLodDiagnostics().footprintsMeasured, 2);
});

test('a hall is measured by its depth along the view, not its range', async (t) => {
  const { env, ids, walk } = await twoHalls(t);
  // A 90 degree square view straight down: a hall 40 degrees off the axis
  // is as deep as the camera is high, and 1.3 times as far.
  env.fake.view.fovy = Math.PI / 2;
  env.fake.view.aspectRatio = 1;
  env.preRender.raise();
  const heightM = 600_000;
  const offM = heightM * Math.tan((40 * Math.PI) / 180);
  env.fake.setEye(
    env.centerLon + 0.0215,
    env.centerLat + 0.0015 - offM / 110_850,
    heightM,
  );
  walk();
  // Both counted as at the corner: 0.57 px by depth, built; by range it
  // would be 0.44 px, under half a pixel.
  assert.ok(ids().includes('dc-1'));
});

test('a clamped hall on high ground the walk has not sampled is measured where it stands', async (t) => {
  const { env, ids, walk } = await twoHalls(t);
  // A 90 degree square view: half a pixel is nearer, so the 9 km plateau
  // counts for more.
  env.fake.view.fovy = Math.PI / 2;
  env.fake.view.aspectRatio = 1;
  let reads = 0;
  env.fake.globe.terrain = () => {
    reads += 1;
    return 9_000;
  };
  const over = (heightM) => {
    env.fake.setEye(env.centerLon + 0.00045, env.centerLat + 0.00045, heightM);
    walk();
  };
  env.preRender.raise();
  // The globe hidden, the fill drapes the ellipsoid: from 210 km straight
  // above, the 132 m hall is 0.49 px.
  env.fake.globe.show = false;
  over(210_000);
  assert.ok(!ids().includes('dc-0'));
  assert.equal(reads, 0, 'no terrain to read');
  // Shown, on its 9 km plateau it is 201 km deep: 0.51 px.
  env.fake.globe.show = true;
  over(210_000);
  assert.ok(reads > 0, 'the terrain under it is read');
  assert.ok(ids().includes('dc-0'), 'built where it stands');
  // Hidden again, its kept height no longer counts: 0.41 px from 250 km.
  env.fake.globe.show = false;
  over(250_000);
  assert.ok(!ids().includes('dc-0'));
});

test('a built footprint is held until it shrinks to the minimum over 1.15', async (t) => {
  const { env, at, ids } = await twoHalls(t);
  env.preRender.raise();
  at(420_000);
  assert.ok(!ids().includes('dc-0'), 'coming down: 0.47 px is not enough');
  at(300_000);
  assert.ok(ids().includes('dc-0'));
  at(420_000);
  assert.ok(ids().includes('dc-0'), 'once built, 0.47 px holds it');
  at(440_000);
  assert.ok(ids().includes('dc-0'), 'and 0.45 px');
  at(480_000);
  assert.ok(!ids().includes('dc-0'), 'under 0.43 px it goes');
});

test('a footprint-gated layer measures no hall from where even its largest is too small', async (t) => {
  const { env, at } = await twoHalls(t);
  env.preRender.raise();
  assert.equal(env.layer.getLodDiagnostics().footprintsMeasured, 0);
  at(40_000);
  assert.equal(env.layer.getLodDiagnostics().footprintsMeasured, 2);
  // Held to 0.43 px, the 441 m hall 9 km up, at the frame's corner
  // (cosine 0.83) and drawn as large as there, is measured only from
  // below 1,860 km.
  at(1_700_000);
  assert.equal(env.layer.getLodDiagnostics().footprintsMeasured, 2);
  at(2_000_000);
  assert.equal(env.layer.getLodDiagnostics().footprintsMeasured, 0);
  assert.equal(env.fills().length, 0);
  at(5_000_000);
  assert.equal(env.layer.getLodDiagnostics().footprintsMeasured, 0);
});

for (const [
  name,
  { terrainM, eyeHeightM, pitchDeg, aheadM, globeShown = true, sampleM },
] of [
  [
    'mid-frame over a 1.6 km plateau',
    { terrainM: 1_600, eyeHeightM: 2_600, pitchDeg: -35, aheadM: 1_400 },
  ],
  [
    'near the lower edge over a 1.5 km plateau',
    { terrainM: 1_500, eyeHeightM: 8_000, pitchDeg: -40, aheadM: 4_062 },
  ],
  [
    'on a 4.5 km plateau, beyond any frame margin at 0 m',
    { terrainM: 4_500, eyeHeightM: 5_000, pitchDeg: -15, aheadM: 1_866 },
  ],
  [
    'on a 4.5 km plateau with the globe hidden (ground unknown)',
    {
      terrainM: 4_500,
      eyeHeightM: 5_000,
      pitchDeg: -15,
      aheadM: 1_866,
      globeShown: false,
    },
  ],
  [
    'on a sampled plateau above the loaded terrain',
    {
      terrainM: 0,
      sampleM: 4_500,
      eyeHeightM: 5_000,
      pitchDeg: -15,
      aheadM: 1_866,
    },
  ],
]) {
  test(`a footprint-gated layer frames a hall where it drapes: ${name}`, async (t) => {
    const env = await createMultiFeatureLodHarness({
      featureCount: 150,
      cameraHeightM: 5_000_000,
      footprintMinPx: 6,
    });
    const clock = installFakeClock(t);
    t.after(() => {
      env.layer.destroy(env.viewer);
      env.cleanup();
    });
    env.fake.globe.terrain = () => terrainM;
    env.fake.globe.show = globeShown;
    env.fake.view.fovy = (40 * Math.PI) / 180;
    env.fake.view.aspectRatio = 1.6;
    env.preRender.raise();

    // The first hall's bounding sphere is centred on this point.
    const lon = env.centerLon + 0.002;
    const lat = env.centerLat + 0.002;
    if (sampleM !== undefined) {
      // Sample the hall from above. Its fill, 23 px across there, is built
      // at once; the tilted view below must
      // keep it, framed at the sampled height.
      env.fake.capabilities.add('sampleHeight');
      env.fake.setSurface(() => sampleM);
      env.fake.setEye(lon, lat, 31_000);
      env.moveEnd.raise();
      clock.advance(500);
      env.preRender.raise();
      assert.ok(env.fake.sampleCalls.count > 0, 'the surface was sampled');
    }
    const eyeLat = lat - aheadM / 110_850;
    env.fake.setEye(lon, eyeLat, eyeHeightM);
    const pitch = (pitchDeg * Math.PI) / 180;
    env.fake.lookAt(
      fromDegrees(
        lon,
        eyeLat + (1_000 * Math.cos(pitch)) / 110_850,
        eyeHeightM + 1_000 * Math.sin(pitch),
      ),
    );
    env.moveEnd.raise();
    clock.advance(500);
    env.preRender.raise();
    assert.ok(
      env.fills().some((item) => item.id === 'dc-0'),
      'the hall in view gets its fill',
    );
  });
}

/**
 * The 150-hall grid on a renderer whose sets say when they are drawn, with
 * a walk to a point over it from 8 km straight down.
 */
async function drawnGrid(t, { layerOptions = {}, services = {} } = {}) {
  const requests = [];
  const env = await createMultiFeatureLodHarness({
    featureCount: 150,
    cameraHeightM: 5_000_000,
    footprintMinPx: 6,
    capabilities: ['setDrawn'],
    layerOptions: {
      ...layerOptions,
      services: {
        governorRequestRender: (reason) => requests.push(reason),
        ...services,
      },
    },
  });
  env.fake.globe.terrain = () => 0;
  const clock = installFakeClock(t);
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });
  const fills = () => env.fake.set('fills');
  const over = (offsetDeg, heightM = 8_000) => {
    env.fake.setEye(
      env.centerLon + offsetDeg,
      env.centerLat + offsetDeg,
      heightM,
    );
    env.moveEnd.raise();
    clock.advance(500);
    env.preRender.raise();
  };
  const ids = () => new Set(fills().items.keys());
  return { env, requests, fills, over, ids };
}

test('a fill rebuild still building is not replaced; the changes made meanwhile come in one rebuild once it is drawn', async (t) => {
  const { env, requests, fills, over, ids } = await drawnGrid(t);
  env.preRender.raise();
  assert.equal(fills().replaced, 0, 'nothing to build from 5,000 km');

  over(0.05);
  assert.equal(fills().replaced, 1, 'one rebuild');
  assert.ok(ids().has('dc-26'));

  // Two pans while that rebuild is still building: neither starts another.
  over(0.21);
  over(0.13);
  assert.equal(fills().replaced, 1, 'the rebuild under way is left alone');
  assert.ok(ids().has('dc-26'), 'the set keeps the fills it is building');
  assert.equal(env.layer.getLodDiagnostics().footprints, ids().size);

  // Drawn: the next frame plans again and rebuilds once, for where the
  // camera is now.
  env.fake.draw.drawn(fills().spec.id);
  assert.ok(requests.includes('local-footprints:local-datacenters'));
  env.preRender.raise();
  assert.equal(fills().replaced, 2, 'one rebuild for both pans');
  assert.ok(ids().has('dc-78'), 'the hall below the eye now');
  assert.ok(!ids().has('dc-130'), 'the pan in between never built its own');
  assert.ok(!ids().has('dc-26'));

  // That one too holds the next back until it is drawn.
  over(0.05);
  assert.equal(fills().replaced, 2);
  env.fake.draw.drawn(fills().spec.id);
  env.preRender.raise();
  assert.equal(fills().replaced, 3);
  assert.ok(ids().has('dc-26'));

  // Drawn with no change waiting: nothing is rebuilt.
  env.fake.draw.drawn(fills().spec.id);
  env.preRender.raise();
  assert.equal(fills().replaced, 3);
});

test('a hall selected while a fill rebuild is building waits for the next rebuild; selected when none is, it is added at once', async (t) => {
  let selected = null;
  const { env, fills, over, ids } = await drawnGrid(t, {
    services: { getSelectedEntityContext: () => selected },
  });
  const select = (hall) => {
    selected = {
      layerId: 'local-datacenters',
      id: `local-datacenters:${hall}`,
    };
  };
  env.preRender.raise();
  over(0.05);
  assert.equal(fills().rebuilds, 1);
  assert.ok(!ids().has('dc-140'), 'a hall far out of frame has no fill');

  // Adding a clamped fill rebuilds the set, which would drop the rebuild
  // still building: the selected hall waits for the next.
  select('dc-140');
  env.preRender.raise();
  assert.ok(!ids().has('dc-140'), 'not added while the rebuild builds');
  assert.equal(fills().rebuilds, 1, 'the rebuild under way is left alone');
  env.fake.draw.drawn(fills().spec.id);
  env.preRender.raise();
  assert.ok(ids().has('dc-140'), 'the next rebuild, once drawn, has it');
  assert.ok(ids().has('dc-26'));
  assert.equal(fills().rebuilds, 2, 'exactly one rebuild later');

  // Nothing building: a newly selected hall is added at once.
  env.fake.draw.drawn(fills().spec.id);
  env.preRender.raise();
  select('dc-141');
  env.preRender.raise();
  assert.ok(ids().has('dc-141'), 'added on the next frame');
  assert.equal(fills().rebuilds, 3, 'by an upsert, which rebuilds the set');
  assert.equal(fills().replaced, 2, 'not a new set');
});

test('a fill set hidden among the globe dots no longer holds the next rebuild back', async (t) => {
  const { env, fills, over, ids } = await drawnGrid(t, {
    layerOptions: { globeDotsLimit: 100 },
  });
  env.preRender.raise();
  over(0.05);
  assert.equal(fills().show, true);
  assert.ok(ids().has('dc-26'), 'built, and not yet drawn');

  // Up among the globe dots the set is hidden, so it never says drawn.
  over(0.05, 5_000_000);
  assert.equal(fills().show, false);
  assert.equal(ids().size, 0, 'nothing is big enough from there');

  // Back down elsewhere, with no drawn heard: the set follows at once.
  over(0.13);
  assert.equal(fills().show, true);
  assert.ok(ids().has('dc-78'), 'the hall below the eye is built');
  assert.ok(!ids().has('dc-26'));
});

test('a footprint plan reads the terrain only for halls that may be in frame, once each', async (t) => {
  const env = await createMultiFeatureLodHarness({
    featureCount: 150,
    cameraHeightM: 5_000_000,
    footprintMinPx: 6,
  });
  const clock = installFakeClock(t);
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });
  let reads = 0;
  env.fake.globe.terrain = () => {
    reads += 1;
    return 0;
  };
  env.fake.view.fovy = (40 * Math.PI) / 180;
  env.fake.view.aspectRatio = 1.6;
  env.preRender.raise();

  // Straight down over the grid's west edge: the eastern columns, 12-19 km
  // away, are out of frame at any height a sample accepts.
  env.fake.setEye(env.centerLon, env.centerLat + 0.12, 8_000);
  env.moveEnd.raise();
  clock.advance(500);
  env.preRender.raise();
  assert.ok(env.fills().length > 0, 'halls in frame get fills');
  assert.ok(reads > 0, 'the terrain under halls that may be in frame is read');
  assert.ok(reads < 100, `only those are read, not all 150 in reach: ${reads}`);

  // A later plan over the same halls reads nothing again.
  const before = reads;
  clock.advance(500);
  env.preRender.raise();
  assert.equal(reads, before, 'found heights are kept');

  // Once the globe is hidden its terrain no longer narrows the test.
  const shown = env.fills().length;
  env.fake.globe.show = false;
  clock.advance(500);
  env.preRender.raise();
  assert.ok(env.fills().length > shown, 'the whole range counts again');
});

test('an ungated layer builds every fill once and keeps them at any height', async (t) => {
  const env = await createMultiFeatureLodHarness({
    featureCount: 40,
    cameraHeightM: 5_000_000,
  });
  const clock = installFakeClock(t);
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });
  assert.equal(env.fills().length, 40, 'built with the layer');
  const replaced = env.fake.set('fills').replaced;
  assert.equal(replaced, 1, 'built once');
  env.preRender.raise();
  env.setCameraHeight(8_000);
  env.moveEnd.raise();
  clock.advance(500);
  env.preRender.raise();
  assert.equal(env.fills().length, 40, 'none dropped near the ground');
  assert.equal(env.fake.set('fills').replaced, replaced, 'and never rebuilt');
});

test('globe-LOD releases every stem when the layer is disabled', async (t) => {
  const env = await createMultiFeatureLodHarness({
    featureCount: 40,
    cameraHeightM: 9_000_000,
  });
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });

  env.preRender.raise();
  assert.equal(env.shownCount(), 40, 'under-budget: all 40 show');

  env.layer.disable(env.viewer);
  // The data source is hidden wholesale on disable; re-enabling starts from a
  // fresh (empty) LOD selection rather than inheriting the old active set.
  await env.layer.enable(env.viewer);
  env.preRender.raise();
  assert.equal(
    env.shownCount(),
    40,
    're-enable rebuilds the selection cleanly',
  );
});

test('globe-LOD re-selects during continuous motion, without ever seeing a moveEnd', async (t) => {
  // A tracked-entity follow, Cockpit view, route flight, or continuous orbit
  // moves the camera indefinitely without emitting moveEnd. Before the motion
  // fallback the active set stayed pinned to the region the camera left, and
  // the walk hid those records as they passed behind the globe while admitting
  // nothing newly visible — the layer bled down to sparse-or-empty until the
  // motion stopped.
  const env = await createMultiFeatureLodHarness({
    featureCount: 150,
    cameraHeightM: 9_000_000,
  });
  const clock = installFakeClock(t);
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });

  env.preRender.raise();
  assert.equal(env.layer.getLodDiagnostics().budgetLimit, INFRA_LOD_ACTIVE_MIN);
  assert.equal(
    env.shownCount(),
    INFRA_LOD_ACTIVE_MIN,
    'global band caps the first selection',
  );

  // The camera travels; NO moveEnd is raised, here or anywhere below.
  env.setCameraHeight(60_000);

  // Inside the probe window the selection deliberately stays put: the fallback
  // is rate-limited so continuous motion cannot recompute on every walk.
  clock.advance(500); // > the 450 ms visibility gate, < the 1 s probe window
  env.preRender.raise();
  assert.equal(
    env.layer.getLodDiagnostics().budgetLimit,
    INFRA_LOD_ACTIVE_MIN,
    'the probe window rate-limits the recompute',
  );

  // Past the window, the travelled camera re-selects on its own.
  clock.advance(600);
  env.preRender.raise();
  const moved = env.layer.getLodDiagnostics();
  assert.equal(
    moved.budgetLimit,
    INFRA_LOD_ACTIVE_MAX,
    'the new camera height re-banded the budget',
  );
  assert.equal(moved.active, 150, 'every in-view record is admitted again');
  assert.equal(env.shownCount(), 150, 'and actually carries a stem');

  // A parked camera past the same window costs nothing: travel is measured
  // from the last selection, so there is none to report.
  const parked = env.layer.getLodDiagnostics();
  clock.advance(2_000);
  env.preRender.raise();
  assert.deepEqual(
    env.layer.getLodDiagnostics(),
    parked,
    'a parked camera never re-selects',
  );
});

test('gossamer stems are a finer, fainter solid hairline that still batches', async (t) => {
  const features = [
    {
      type: 'Feature',
      id: 'dc-1',
      properties: { name: 'Colossus 2' },
      geometry: { type: 'Point', coordinates: [-90.03, 34.98] },
    },
  ];
  const env = await createRealLocalLayerHarness({
    features,
    layerOptions: {
      color: '#f2b84b',
      markerStyle: 'badge',
      badgeGlyph: 'datacenter',
      stemStyle: 'gossamer',
    },
  });
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });
  env.fake.setEye(-90.03, 34.98, 25_000);
  env.moveEnd.raise();
  env.preRender.raise();
  const [stem] = env.fake.set('stems').items.values();
  // Solid, so it settles into the renderer's static line batch.
  assert.equal(stem.style.kind, 'solid');
  assert.ok(stem.widthPx < 1.25 && stem.widthPx >= 0.5);
  assert.ok(stem.style.color[3] < 0.72);
  const [base, tip] = stem.positions;
  assert.ok(toLonLatH(tip).height > toLonLatH(base).height);
});

test('atlasTiers: the dot above 25 km, a metro stem, a flat badge below 2.5 km, each as the view passes', async (t) => {
  const lon = -90.03;
  const lat = 34.98;
  const env = await createRealLocalLayerHarness({
    features: [
      {
        type: 'Feature',
        id: 'dc-1',
        properties: { name: 'Colossus 2' },
        geometry: { type: 'Point', coordinates: [lon, lat] },
      },
    ],
    layerOptions: {
      color: '#f2b84b',
      markerStyle: 'badge',
      badgeGlyph: 'datacenter',
      stemStyle: 'gossamer',
      atlasTiers: { metroStemPx: 30 },
    },
  });
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });
  const clock = installFakeClock(t);
  // An oblique view (35 degrees below the horizon) at `heightM`, while the
  // camera is still moving: no `moveEnd`, only the frames that follow, until
  // the eased stem has arrived.
  const view = (heightM) => {
    const back = heightM / Math.tan((35 * Math.PI) / 180) / 111_320;
    env.fake.setEye(lon, lat - back, heightM);
    env.fake.lookAt(fromDegrees(lon, lat, 0));
    runFrames(env, clock, 60);
    const [stem] = env.fake.set('stems').items.values();
    const [pin] = env.fake.set('pins').items.values();
    return { stem, pin };
  };
  const globe = view(32_000);
  assert.equal(globe.stem.show, false, 'no stem above the metro tier');
  assert.equal(globe.pin.imageLod, undefined, 'never the badge up there');
  assert.ok(
    globe.pin.image.svg.includes('<radialGradient') &&
      globe.pin.image.svg.includes('fill="#ffffff"'),
    'luminous radial-glow orb with bright inner pip',
  );
  const dot = globe.pin.image;
  const metro = view(10_000);
  assert.equal(metro.stem.show, true, 'a metro stem');
  assert.equal(metro.pin.image, dot, 'still the dot in the metro tier');
  const street = view(1_500);
  assert.equal(street.stem.show, false, 'flat on the ground at street level');
  assert.notEqual(street.pin.image, dot, 'the badge in the street tier');
  assert.equal(street.pin.imageLod, undefined);
});

/** Three datacenters on one spot, on the Atlas tiers, viewed obliquely. */
async function atlasDatacenters(extraOptions = {}) {
  const lon = -90.03;
  const lat = 34.98;
  const features = [0, 1, 2].map((i) => ({
    type: 'Feature',
    id: `dc-${i}`,
    properties: { name: `Hall ${i}` },
    geometry: { type: 'Point', coordinates: [lon + i * 1e-5, lat] },
  }));
  const env = await createRealLocalLayerHarness({
    features,
    layerOptions: {
      color: '#f2b84b',
      markerStyle: 'badge',
      badgeGlyph: 'datacenter',
      stemStyle: 'gossamer',
      atlasTiers: { metroStemPx: 30 },
      // Oblique: height lifts a point up the screen, so the badge stagger
      // would lift colliding records rather than hide them.
      projectToWindow: (_viewer, pos) => ({
        x: 400,
        y: 300 - toLonLatH(pos).height * 0.04,
      }),
      ...extraOptions,
    },
  });
  const original = performance.now;
  let nowMs = 2_000_000;
  performance.now = () => nowMs;
  const clock = {
    advance(ms) {
      nowMs += ms;
    },
  };
  const cleanup = env.cleanup;
  env.cleanup = () => {
    performance.now = original;
    cleanup();
  };
  // The view at `heightM`, settled: the frames that follow until the eased
  // stem has arrived.
  const view = (heightM) => {
    const back = heightM / Math.tan((35 * Math.PI) / 180) / 111_320;
    env.fake.setEye(lon, lat - back, heightM);
    env.fake.lookAt(fromDegrees(lon, lat, 0));
    env.moveEnd.raise();
    runFrames(env, clock, 60);
  };
  return { env, features, view, clock };
}

test('atlasTiers: overlapping datacenters stay stemless above 25 km', async (t) => {
  const { env, view } = await atlasDatacenters();
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });
  // The three collide on screen: the badge stagger would lift two of them,
  // revealing stems the tier flushed.
  view(32_000);
  const stems = [...env.fake.set('stems').items.values()];
  assert.equal(stems.length, 3);
  for (const stem of stems) assert.equal(stem.show, false, stem.id);
});

test('atlasTiers: overlapping datacenters keep one metro stem height; badges stagger at street level', async (t) => {
  const { env, view } = await atlasDatacenters();
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });
  const stems = () => [...env.fake.set('stems').items.values()];
  const tipHeight = (stem) => toLonLatH(stem.positions[1]).height;
  // 12 km (metro tier): dots on uniform stems, no +28 px badge stagger.
  view(12_000);
  const metro = stems();
  assert.equal(metro.length, 3);
  for (const stem of metro) assert.equal(stem.show, true, stem.id);
  const heights = metro.map(tipHeight);
  assert.ok(
    Math.max(...heights) - Math.min(...heights) < 1,
    `uniform metro stems: ${heights.map((h) => h.toFixed(1)).join(', ')}`,
  );
  // 1.5 km (street tier): the badges collide and the stagger engages,
  // lifting a badge clear or hiding a lower-priority one.
  view(1_500);
  const pins = [...env.fake.set('pins').items.values()];
  const shownHeights = stems()
    .filter((stem) => stem.show)
    .map(tipHeight);
  const lifted =
    shownHeights.length > 1 &&
    Math.max(...shownHeights) - Math.min(...shownHeights) > 1;
  const hidden = pins.some((pin) => pin.show === false);
  assert.ok(lifted || hidden, 'street badges stagger');
});

test('atlasTiers: records rebuilt at a steady 32 km pose take the tier', async (t) => {
  const { env, features, view } = await atlasDatacenters();
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });
  const pins = () => [...env.fake.set('pins').items.values()];
  view(32_000);
  for (const pin of pins()) assert.equal(pin.imageLod, undefined);
  // Disabled and enabled again at the same pose.
  env.layer.disable(env.viewer);
  await env.layer.enable(env.viewer);
  view(32_000);
  assert.ok(pins().length > 0);
  for (const pin of pins())
    assert.equal(pin.imageLod, undefined, 'no legacy badge switch');
  // Replaced features at the same pose.
  await env.layer.replaceFeatures(env.viewer, [
    ...features,
    {
      type: 'Feature',
      id: 'dc-3',
      properties: { name: 'Hall 3' },
      geometry: { type: 'Point', coordinates: [-90.0, 34.98] },
    },
  ]);
  view(32_000);
  assert.equal(pins().length, 4);
  for (const pin of pins())
    assert.equal(pin.imageLod, undefined, 'no legacy badge switch');
});

test('atlasTiers: a jump from the globe dots straight to the metro line keeps datacenters stemless', async (t) => {
  const { env, view } = await atlasDatacenters({
    globeDotsLimit: Number.POSITIVE_INFINITY,
    globeDotMinHeightM: 1_500_000,
  });
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });
  // Straight down from 8,500 km: the globe dots draw and the walk returns
  // early, recording the flat tier on its way.
  env.fake.setEye(-90.03, 34.98, 8_500_000);
  env.fake.lookAt(null);
  env.moveEnd.raise();
  env.preRender.raise();
  assert.equal(env.fake.set('globe-dots').show, true);
  // Then obliquely just inside the metro line (24 km): flat by hysteresis,
  // as the camera layers hold it, because the walk remembers the flat tier.
  view(24_000);
  for (const stem of env.fake.set('stems').items.values())
    assert.equal(stem.show, false, stem.id);
});

/** A datacenter campus: one building footprint and one point site, on the Atlas tiers. */
const ATLAS_CAMPUS = Object.freeze({ lon: -77.46, lat: 39.02 });
const atlasCampusFeatures = () => [
  {
    type: 'Feature',
    id: 'dc-hall',
    properties: { name: 'Ashburn Hall' },
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [ATLAS_CAMPUS.lon - 0.001, ATLAS_CAMPUS.lat - 0.001],
          [ATLAS_CAMPUS.lon + 0.001, ATLAS_CAMPUS.lat - 0.001],
          [ATLAS_CAMPUS.lon + 0.001, ATLAS_CAMPUS.lat + 0.001],
          [ATLAS_CAMPUS.lon - 0.001, ATLAS_CAMPUS.lat + 0.001],
          [ATLAS_CAMPUS.lon - 0.001, ATLAS_CAMPUS.lat - 0.001],
        ],
      ],
    },
  },
  {
    type: 'Feature',
    id: 'dc-site',
    properties: { name: 'Ashburn Site' },
    geometry: {
      type: 'Point',
      coordinates: [ATLAS_CAMPUS.lon + 0.02, ATLAS_CAMPUS.lat],
    },
  },
];

/**
 * The campus drawn by a real layer on a fake clock: `view(heightM)` moves
 * the eye (35 degrees below the horizon) without drawing a frame, `frames(n)`
 * draws n frames 1/60 s apart, `click(id)` clicks one of its items (or empty
 * map with no id), and `requests` lists every frame the layer asked for.
 */
async function atlasCampus(t, { windowTarget = null, layerOptions = {} } = {}) {
  const clock = installFakeClock(t);
  const requests = [];
  let onClick = null;
  const env = await createRealLocalLayerHarness({
    features: atlasCampusFeatures(),
    windowTarget,
    layerOptions: {
      id: 'local-datacenters',
      color: '#f2b84b',
      markerStyle: 'badge',
      badgeGlyph: 'datacenter',
      stemStyle: 'gossamer',
      atlasTiers: { metroStemPx: 30 },
      inputFor: () => ({
        onClick: (handler) => {
          onClick = handler;
          return () => {};
        },
        suspendCamera: () => () => {},
      }),
      services: {
        governorRequestRender: (reason) => requests.push(reason),
      },
      ...layerOptions,
    },
  });
  t.after(() => {
    env.layer.destroy(env.viewer);
    getContextStore().selectedEntityId = null;
    env.cleanup();
  });
  const { lon, lat } = ATLAS_CAMPUS;
  const view = (heightM) => {
    const back = heightM / Math.tan((35 * Math.PI) / 180) / 111_320;
    env.fake.setEye(lon, lat - back, heightM);
    env.fake.lookAt(fromDegrees(lon, lat, 0));
  };
  const frames = (count) => runFrames(env, clock, count);
  const item = (role, id) => env.fake.set(role).items.get(id);
  /** A record's drawn stem length as a fraction of its eye distance. */
  const stemRatio = (id) => {
    const stem = item('stems', id);
    if (!stem.show) return 0;
    const [base, tip] = stem.positions;
    const eye = env.fake.eyePosition();
    return (
      Math.hypot(tip.x - base.x, tip.y - base.y, tip.z - base.z) /
      Math.hypot(eye.x - base.x, eye.y - base.y, eye.z - base.z)
    );
  };
  const click = (id = null, role = 'pins') =>
    onClick({
      drawHit: id ? { set: env.fake.set(role).spec.id, id } : null,
    });
  return { env, clock, requests, view, frames, item, stemRatio, click };
}

test('atlasTiers: a stem grows out of the ground over time and asks for no frame once it has arrived', async (t) => {
  const h = await atlasCampus(t);
  // Switched on straight into the metro tier: nothing stands yet.
  h.view(8_000);
  h.frames(1);
  const first = h.stemRatio('dc-hall');
  const ratios = [first];
  for (let i = 0; i < 40; i++) {
    h.frames(1);
    ratios.push(h.stemRatio('dc-hall'));
  }
  const full = ratios.at(-1);
  assert.ok(full > 0, 'the stem arrives');
  assert.ok(first < full * 0.3, `it starts near the ground: ${first / full}`);
  for (let i = 1; i < ratios.length; i++) {
    assert.ok(ratios[i] >= ratios[i - 1] - 1e-12, `frame ${i} never shrinks`);
    assert.ok(
      ratios[i] - ratios[i - 1] < full * 0.25,
      `frame ${i} never jumps: ${(ratios[i] - ratios[i - 1]) / full}`,
    );
  }
  // About a quarter of a second in, it is all but there.
  assert.ok(ratios[15] > full * 0.9, `eased in 250 ms: ${ratios[15] / full}`);
  assert.ok(
    h.requests.some((reason) => reason.startsWith('local-stems:')),
    'it asked for frames while it grew',
  );
  // Settled in a still view: no frame asked for, nothing written.
  h.frames(30);
  h.requests.length = 0;
  const writes = () =>
    h.env.fake.set('stems').writes + h.env.fake.set('pins').writes;
  const settled = writes();
  // Short of the 450 ms walk, which redraws nothing either.
  h.frames(20);
  assert.deepEqual(h.requests, [], 'a settled stem asks for nothing');
  assert.equal(writes(), settled, 'and writes nothing');
});

test('atlasTiers: a stem sinks into the ground before the street badge takes over, in either direction', async (t) => {
  const h = await atlasCampus(t);
  h.view(8_000);
  h.frames(60);
  const full = h.stemRatio('dc-hall');
  const dot = h.item('pins', 'dc-hall').image;
  // A slow zoom in, a frame every 25 m, and back out.
  const sweep = [];
  for (let height = 8_000; height >= 1_200; height -= 25) sweep.push(height);
  for (let height = 1_200; height <= 8_000; height += 25) sweep.push(height);
  let previous = full;
  let wasBadge = false;
  let sawBadge = false;
  for (const height of sweep) {
    h.view(height);
    h.frames(1);
    const ratio = h.stemRatio('dc-hall');
    const badge = h.item('pins', 'dc-hall').image !== dot;
    assert.ok(
      Math.abs(ratio - previous) < full * 0.12,
      `no jump at ${height} m: ${previous / full} -> ${ratio / full}`,
    );
    if (badge !== wasBadge) {
      assert.equal(
        previous,
        0,
        `the badge changes on a flat stem (${height} m)`,
      );
      assert.equal(ratio, 0, `and leaves it flat that frame (${height} m)`);
    }
    if (badge) {
      assert.equal(ratio, 0, 'a street badge has no stem');
      sawBadge = true;
    }
    wasBadge = badge;
    previous = ratio;
  }
  assert.equal(sawBadge, true, 'the sweep reached the street tier');
  h.frames(60);
  assert.ok(
    Math.abs(h.stemRatio('dc-hall') - full) < full * 0.02,
    'and the stem stands full again',
  );
});

test('atlasTiers: a wheel jump from the metro tier to the street tier sinks the stem before the badge appears', async (t) => {
  const h = await atlasCampus(t);
  h.view(8_000);
  h.frames(60);
  const full = h.stemRatio('dc-site');
  const dot = h.item('pins', 'dc-site').image;
  // One frame later the eye is in the street tier.
  h.view(1_500);
  // The same stem length as a fraction of the eye distance stands for more
  // pixels up close, so the drawn length in pixels is what must not jump:
  // the layer sizes it from `metroStemPx`.
  const seen = [];
  for (let i = 0; i < 40; i++) {
    h.frames(1);
    seen.push({
      stem: h.item('stems', 'dc-site').show,
      badge: h.item('pins', 'dc-site').image !== dot,
    });
  }
  assert.equal(seen[0].stem, true, 'the stem is still sinking after a frame');
  assert.equal(seen[0].badge, false, 'so the badge waits');
  const badgeAt = seen.findIndex((frame) => frame.badge);
  assert.ok(badgeAt > 3, `the badge follows the stem down (frame ${badgeAt})`);
  for (const frame of seen.slice(badgeAt))
    assert.deepEqual(frame, { stem: false, badge: true });
  assert.ok(full > 0);
});

test('a footprint-gated layer keeps the selected footprint from far out and drops it once let go', async (t) => {
  const h = await atlasCampus(t, {
    layerOptions: { footprintMinPx: 6 },
  });
  h.view(8_000);
  h.frames(60);
  assert.ok(h.item('fills', 'dc-hall'), 'near: the hall has its fill');
  h.click('dc-hall', 'fills');
  h.frames(35);

  h.view(5_000_000);
  h.frames(60);
  const fills = [...h.env.fake.set('fills').items.keys()];
  assert.deepEqual(fills, ['dc-hall'], 'far out only the selected one stays');

  h.click();
  h.frames(60);
  assert.equal(h.env.layer.isSelected('local-datacenters:dc-hall'), false);
  assert.equal(h.env.fake.set('fills').items.size, 0, 'let go, it goes too');
});

test("a footprint-gated layer builds the selected hall's fill at once from far out", async (t) => {
  const h = await atlasCampus(t, {
    layerOptions: { footprintMinPx: 6 },
  });
  h.view(5_000_000);
  h.frames(60);
  assert.equal(h.env.fake.set('fills').items.size, 0);
  h.click('dc-hall');
  assert.ok(h.item('fills', 'dc-hall'), 'the click builds the fill before the next frame');
});

test('a clicked datacenter draws selected: bracket badge, brighter footprint, outline, and LOD retention', async (t) => {
  const h = await atlasCampus(t);
  h.view(8_000);
  h.frames(60);
  const pinBefore = h.item('pins', 'dc-hall');
  const fillBefore = h.item('fills', 'dc-hall');
  assert.equal(h.env.fake.set('selection').items.size, 0);
  assert.equal(h.env.layer.isSelected('local-datacenters:dc-hall'), false);

  h.click('dc-hall', 'fills');
  assert.equal(
    getContextStore().selectedEntityId,
    'local-datacenters:dc-hall',
    'the click still selects through the shared store',
  );
  assert.equal(h.env.layer.isSelected('local-datacenters:dc-hall'), true);
  // While collapsing (240 ms), the orb stays on its shortening stem and never
  // snaps to the flat badge until the stem reaches the ground.
  assert.equal(h.item('pins', 'dc-hall').image, pinBefore.image);
  assert.equal(h.item('stems', 'dc-hall').show, true);
  assert.ok(
    h.requests.includes('atlas-select'),
    'collapse asks for frames while descending',
  );
  // Step through collapse (240 ms) + bloom (220 ms) -> settled flat bracket badge.
  h.frames(35);
  const pin = h.item('pins', 'dc-hall');
  const selectedStem = h.item('stems', 'dc-hall');
  assert.notEqual(pin.image, pinBefore.image, 'the bracket badge');
  assert.match(decodeURIComponent(pin.image.svg), /stroke="#fff1c2"/);
  assert.equal(pin.imageLod, undefined);
  assert.equal(pin.scale, 1.18);
  assert.ok(pin.size[0] > pinBefore.size[0], 'room for the brackets');
  assert.equal(pin.size[0], pin.size[1], 'flat: no baked stem');
  assert.equal(selectedStem.show, false, 'selected badge hides its stem');
  assert.deepEqual(
    pin.pos,
    selectedStem.positions[0],
    'selected focus badge anchors flat at the ground site',
  );
  const fill = h.item('fills', 'dc-hall');
  assert.ok(fill.fill[3] > fillBefore.fill[3], 'a brighter footprint');
  assert.ok(fill.fill[3] <= 0.55, 'still translucent');
  const outlines = [...h.env.fake.set('selection').items.values()];
  assert.equal(outlines.length, 1);
  assert.equal(
    outlines[0].id,
    'dc-hall',
    'a click on it is a click on the hall',
  );
  assert.equal(outlines[0].mode, 'draped');
  assert.equal(outlines[0].positions.length, 5);
  assert.ok(outlines[0].widthPx >= 2);
  assert.equal(outlines[0].style.color[3], 1);
  // The other site is untouched.
  assert.equal(h.item('pins', 'dc-site').scale, 1);

  // Through the tiers it stays the bracket badge, grounded with no stem, in the LOD set.
  for (const height of [8_000, 1_500, 40_000, 400_000]) {
    h.view(height);
    h.env.moveEnd.raise();
    h.frames(60);
    const drawn = h.item('pins', 'dc-hall');
    const stem = h.item('stems', 'dc-hall');
    assert.equal(drawn.image, pin.image, `bracket badge at ${height} m`);
    assert.equal(drawn.show, true, `shown at ${height} m`);
    assert.equal(drawn.scale, 1.18);
    assert.equal(stem.show, false, `stem stays hidden at ${height} m`);
    assert.deepEqual(
      drawn.pos,
      stem.positions[0],
      `stays grounded at ${height} m`,
    );
    assert.equal(h.env.layer.isSelected('local-datacenters:dc-hall'), true);
  }
});

test('a datacenter selection lets go on empty map, the card close, another entity and another datacenter', async (t) => {
  const h = await atlasCampus(t);
  h.view(8_000);
  h.frames(60);
  const plainPin = h.item('pins', 'dc-hall').image;
  const plainFill = h.item('fills', 'dc-hall').fill[3];
  const assertPlain = (why) => {
    assert.equal(h.item('pins', 'dc-hall').image, plainPin, why);
    assert.equal(h.item('pins', 'dc-hall').scale, 1, why);
    assert.equal(h.item('fills', 'dc-hall').fill[3], plainFill, why);
    assert.equal(h.env.fake.set('selection').items.size, 0, why);
    assert.equal(h.env.layer.isSelected('local-datacenters:dc-hall'), false);
  };
  const assertSelected = () => {
    h.frames(35);
    assert.notEqual(h.item('pins', 'dc-hall').image, plainPin);
    assert.equal(h.env.fake.set('selection').items.size, 1);
  };

  // Empty map.
  h.click('dc-hall');
  assertSelected();
  h.click(null);
  assertPlain('a click on empty map');
  assert.equal(getContextStore().selectedEntityId, null);

  // The card's close (the bridge asks isSelected, then clearSelection).
  h.click('dc-hall');
  assertSelected();
  h.env.layer.clearSelection('local-datacenters:dc-site');
  assertSelected();
  h.env.layer.clearSelection('local-datacenters:dc-hall');
  assertPlain("the card's close");
  assert.equal(getContextStore().selectedEntityId, null);
  // The card names the feature by its Context record's key.
  h.click('dc-hall');
  assertSelected();
  assert.equal(h.env.layer.isSelected('geojson:id:dc-site'), false);
  assert.equal(h.env.layer.isSelected('geojson:id:dc-hall'), true);
  h.env.layer.clearSelection('geojson:id:dc-hall');
  assertPlain("the card's close, by the card's own id");
  assert.equal(getContextStore().selectedEntityId, null);

  // Another entity takes the shared selection: the next frame clears it.
  h.click('dc-hall');
  assertSelected();
  getContextStore().selectedEntityId = 'some-other-layer:thing';
  h.frames(1);
  assertPlain('another entity selected');

  // Another datacenter: the highlight moves, and the card asking about the
  // old one while the store already holds the new one clears nothing.
  h.click('dc-hall');
  h.click('dc-site');
  h.frames(35);
  assert.equal(h.env.layer.isSelected('local-datacenters:dc-hall'), false);
  h.env.layer.clearSelection('local-datacenters:dc-hall');
  assertPlain('the selection moved on');
  assert.equal(h.env.layer.isSelected('local-datacenters:dc-site'), true);
  assert.equal(h.item('pins', 'dc-site').scale, 1.18);
  assert.equal(
    h.env.fake.set('selection').items.size,
    0,
    'a point has no footprint to outline',
  );
  assert.equal(getContextStore().selectedEntityId, 'local-datacenters:dc-site');
});

test('a datacenter selected or cleared elsewhere is drawn on the selection event, without waiting for a frame', async (t) => {
  const target = new EventTarget();
  const h = await atlasCampus(t, { windowTarget: target });
  h.view(8_000);
  h.frames(60);
  const plainPin = h.item('pins', 'dc-hall').image;
  // Search selects the hall through the shared store: footprint outline draws
  // immediately on the event and the stemmed orb collapses smoothly to the badge.
  const store = getContextStore();
  const carrier = store.entities.get('local-datacenters:dc-hall').entity;
  localGeoJsonServices.selectEntityContext(carrier);
  assert.equal(h.env.fake.set('selection').items.size, 1);
  h.frames(35);
  assert.notEqual(h.item('pins', 'dc-hall').image, plainPin);
  // A deliberate clear from anywhere.
  localGeoJsonServices.clearSelectedEntityContextForLayer('local-datacenters');
  assert.equal(h.item('pins', 'dc-hall').image, plainPin);
  assert.equal(h.env.fake.set('selection').items.size, 0);
  // A tracked aircraft announces itself before it replaces the selection.
  localGeoJsonServices.selectEntityContext(carrier);
  assert.equal(h.env.fake.set('selection').items.size, 1);
  target.dispatchEvent(
    new CustomEvent('gev:awareness-subject-selected', {
      detail: { layerId: 'flights', id: 'abc123' },
    }),
  );
  assert.equal(h.item('pins', 'dc-hall').image, plainPin);
  assert.equal(h.env.fake.set('selection').items.size, 0);
  // Switched off, it stops listening.
  h.env.layer.disable(h.env.viewer);
  store.selectedEntityId = null;
});

test('without badges the selected feature draws a larger ringed dot', async (t) => {
  const h = await atlasCampus(t, {
    layerOptions: { markerStyle: 'pin', atlasTiers: null },
  });
  h.view(8_000);
  h.env.moveEnd.raise();
  h.frames(2);
  const before = h.env.fake.set('dots').items.get('dc-hall');
  h.click('dc-hall', 'dots');
  const dot = h.env.fake.set('dots').items.get('dc-hall');
  assert.ok(dot.pixelSize > before.pixelSize);
  assert.deepEqual([...dot.outlineColor], [1, 1, 1, 1]);
  assert.equal(h.env.fake.set('selection').items.size, 1);
  h.click(null);
  assert.equal(
    h.env.fake.set('dots').items.get('dc-hall').pixelSize,
    before.pixelSize,
  );
  assert.equal(h.env.fake.set('selection').items.size, 0);
});

test('clicking a visible globe dot retains and highlights the selection even after a prior LOD pass hid its pin', async (t) => {
  const h = await atlasCampus(t, {
    layerOptions: { globeDotsLimit: 100, globeDotMinHeightM: 1_500_000 },
  });
  const store = getContextStore();
  // Start below globe-dot band and hide dc-hall's pin (as a prior LOD pass does).
  h.view(8_000);
  h.env.moveEnd.raise();
  h.frames(2);
  const carrier = store.entities.get('local-datacenters:dc-hall').entity;
  carrier.record.visible = false;
  assert.equal(carrier.show, false);

  // Zoom up into the globe-dot band where globe dots are visible.
  h.view(2_000_000);
  h.env.moveEnd.raise();
  h.frames(2);
  assert.equal(h.env.fake.set('globe-dots').show, true);
  assert.equal(
    carrier.show,
    true,
    'visible globe dot stays active for context',
  );

  // Click the visible globe dot: selection must stick and highlight badge + footprint.
  const plainPin = h.item('pins', 'dc-hall').image;
  h.click('dc-hall', 'globe-dots');
  assert.equal(
    localGeoJsonServices.getSelectedEntityContext()?.id,
    'local-datacenters:dc-hall',
  );
  assert.notEqual(h.item('pins', 'dc-hall').image, plainPin);
  assert.equal(h.env.fake.set('selection').items.size, 1);
  h.env.layer.disable(h.env.viewer);
  store.selectedEntityId = null;
});

test('a layer Smart Layers has on never draws its globe dots; one the person has on does', async (t) => {
  const features = ['dc-1', 'dc-2', 'dc-3'].map((id, index) => ({
    type: 'Feature',
    id,
    properties: { name: id },
    geometry: { type: 'Point', coordinates: [-77.49 + index * 0.05, 39.04] },
  }));
  const env = await createRealLocalLayerHarness({
    features,
    layerOptions: {
      markerStyle: 'badge',
      badgeGlyph: 'datacenter',
      globeDotsLimit: Number.POSITIVE_INFINITY,
      globeDotColor: '#ffc857',
      globeDotMinHeightM: 1_500_000,
    },
  });
  t.after(() => {
    env.layer.destroy(env.viewer);
    env.cleanup();
  });
  const settleAt = (heightM) => {
    env.fake.setEye(-77.49, 39.04, heightM);
    env.moveEnd.raise();
    env.preRender.raise();
  };
  const globeDots = () => env.fake.set('globe-dots');
  const shown = () => ({
    dots: globeDots().show,
    pins: env.fake.set('pins').show,
    stems: env.fake.set('stems').show,
  });

  // Smart Layers switched it on at Metro: badges, no dots.
  env.layer.setAutoManaged(true);
  settleAt(70_000);
  assert.deepEqual(shown(), { dots: false, pins: true, stems: true });

  // A fast climb past 1,500 km before the layer is retired: nothing is drawn.
  for (const heightM of [1_400_000, 1_700_000, 2_500_000, 12_000_000]) {
    settleAt(heightM);
    assert.equal(globeDots().show, false, `${heightM} m`);
  }
  assert.deepEqual(shown(), { dots: false, pins: false, stems: false });

  // The person pins it at orbit: the dots appear at once, with no camera move.
  env.layer.setAutoManaged(false);
  assert.deepEqual(shown(), { dots: true, pins: false, stems: false });
  assert.equal(globeDots().items.size, 3);

  // Handed back to Smart Layers at orbit: the dots go at once.
  env.layer.setAutoManaged(true);
  assert.deepEqual(shown(), { dots: false, pins: false, stems: false });

  // Back down at City the badges return whoever has the layer on.
  settleAt(22_000);
  assert.deepEqual(shown(), { dots: false, pins: true, stems: true });
});
