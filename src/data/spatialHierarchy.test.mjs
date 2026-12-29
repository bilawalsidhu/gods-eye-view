import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SPATIAL_FACILITY_LOD_SWITCH_PX,
  SPATIAL_FACILITY_MARKER_SIZE_PX,
  SPATIAL_FACILITY_SCALE_BY_DISTANCE,
  SPATIAL_STEM_DEFAULTS,
  attenuatedStemMetrics,
  attenuatedStemPx,
  overlayGlassWeight,
  spatialMarkerTier,
} from './spatialHierarchy.js';

test('attenuatedStemPx is 0 px flush at deep street zoom and far orbit zoom', () => {
  assert.equal(attenuatedStemPx(0), 0);
  assert.equal(attenuatedStemPx(500), 0);
  assert.equal(attenuatedStemPx(SPATIAL_STEM_DEFAULTS.streetFlushM), 0);
  assert.equal(attenuatedStemPx(SPATIAL_STEM_DEFAULTS.orbitFlushM), 0);
  assert.equal(attenuatedStemPx(10_000_000), 0);
  assert.equal(attenuatedStemPx(NaN), 0);
  assert.equal(attenuatedStemPx(-100), 0);
});

test('attenuatedStemPx rises smoothly to the city plateau, steps down to regional, and tapers to orbit', () => {
  assert.equal(
    attenuatedStemPx(12_000),
    0,
    '12 km and below keeps badges flush (0 px stem)',
  );
  const streetMid = attenuatedStemPx(16_000);
  assert.ok(
    streetMid > 0 && streetMid < SPATIAL_STEM_DEFAULTS.cityPeakPx,
    `expected smooth rise at 16 km, got ${streetMid}`,
  );
  assert.equal(attenuatedStemPx(22_000), SPATIAL_STEM_DEFAULTS.cityPeakPx);
  assert.equal(attenuatedStemPx(35_000), SPATIAL_STEM_DEFAULTS.cityPeakPx);

  const crossfade = attenuatedStemPx(42_000);
  assert.ok(
    crossfade > SPATIAL_STEM_DEFAULTS.regionalPeakPx &&
      crossfade < SPATIAL_STEM_DEFAULTS.cityPeakPx,
    `expected crossfade at 42 km, got ${crossfade}`,
  );

  assert.equal(
    attenuatedStemPx(120_000),
    SPATIAL_STEM_DEFAULTS.regionalPeakPx,
  );
  assert.equal(
    attenuatedStemPx(600_000),
    SPATIAL_STEM_DEFAULTS.regionalPeakPx,
  );

  const taper = attenuatedStemPx(1_200_000);
  assert.ok(
    taper > 0 && taper < SPATIAL_STEM_DEFAULTS.regionalPeakPx,
    `expected orbit taper at 1200 km, got ${taper}`,
  );
});

test('attenuatedStemPx is strictly monotonic within each transition band', () => {
  const rise = [12_500, 14_500, 17_000, 19_500, 22_000].map((d) =>
    attenuatedStemPx(d),
  );
  for (let i = 1; i < rise.length; i++) {
    assert.ok(rise[i] > rise[i - 1], `rise[${i}] must increase`);
  }
  const taper = [600_000, 900_000, 1_300_000, 1_800_000, 2_200_000].map((d) =>
    attenuatedStemPx(d),
  );
  for (let i = 1; i < taper.length; i++) {
    assert.ok(taper[i] < taper[i - 1], `taper[${i}] must decrease`);
  }
});

test('attenuatedStemMetrics collapses flush below epsilon and scales in metres on plateaus', () => {
  const flushStreet = attenuatedStemMetrics(1_000, Math.PI / 3, 1080);
  assert.deepEqual(flushStreet, { targetPx: 0, heightM: 0, flush: true });

  const flushOrbit = attenuatedStemMetrics(5_000_000, Math.PI / 3, 1080);
  assert.deepEqual(flushOrbit, { targetPx: 0, heightM: 0, flush: true });

  const regional = attenuatedStemMetrics(100_000, Math.PI / 3, 1080);
  assert.equal(regional.flush, false);
  assert.equal(regional.targetPx, SPATIAL_STEM_DEFAULTS.regionalPeakPx);
  assert.ok(regional.heightM > 0 && regional.heightM < 5_000);
});

test('spatialMarkerTier classifies badge, regional, and orbit cleanly', () => {
  assert.equal(spatialMarkerTier(500), 'badge');
  assert.equal(spatialMarkerTier(35_000), 'badge');
  assert.equal(spatialMarkerTier(100_000), 'regional');
  assert.equal(spatialMarkerTier(2_200_000), 'orbit');
});

test('overlayGlassWeight deepens smoothly from wide orbit (0) to city/street (1)', () => {
  assert.equal(overlayGlassWeight(500_000, 900), 0);
  assert.equal(overlayGlassWeight(5_000, 900), 1);
  const mid = overlayGlassWeight(40_000, 900);
  assert.ok(mid > 0 && mid < 1, `expected smooth midpoint, got ${mid}`);
  assert.equal(overlayGlassWeight(NaN, 900), 0);
});

test('facility imageLod switch lands around ~200 km regional approach under Cesium pow(t, 0.2)', () => {
  const { near, nearValue, far, farValue } = SPATIAL_FACILITY_SCALE_BY_DISTANCE;
  const drawnPxAt = (d) => {
    const t = Math.max(
      0,
      Math.min(1, (d * d - near * near) / (far * far - near * near)),
    );
    return (
      SPATIAL_FACILITY_MARKER_SIZE_PX *
      (nearValue + (farValue - nearValue) * Math.pow(t, 0.2))
    );
  };
  assert.equal(
    drawnPxAt(35_000),
    24,
    'full 24 px badge across entire city plateau',
  );
  assert.ok(
    drawnPxAt(150_000) > SPATIAL_FACILITY_LOD_SWITCH_PX,
    'unified circular badge active inside 150 km regional view',
  );
  assert.ok(
    drawnPxAt(300_000) < SPATIAL_FACILITY_LOD_SWITCH_PX,
    'crisp micro-dot active from 300 km outward',
  );
});
