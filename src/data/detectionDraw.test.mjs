// Unit tests for the pure drawing/format helpers behind the detection overlay.
// These are renderer-agnostic (no Cesium, no DOM) so they pin the Phase-1 label
// + batching behavior and carry straight into the Phase-2 GPU renderer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatFlightLevel,
  formatKnots,
  monoTextWidth,
  composeLabel,
  acquireAlpha,
  appendCornerBracket,
  appendHalfBracket,
  resolveTier,
  measureLabelCard,
  measureTrackLabel,
  nearFarScale,
  rectIntersectsAny,
} from './detectionDraw.js';

test('formatFlightLevel converts metres to a 3-digit flight level', () => {
  assert.equal(formatFlightLevel(10363), 'FL340'); // 34,000 ft
  assert.equal(formatFlightLevel(1524), 'FL050'); // 5,000 ft, zero-padded
});

test('formatFlightLevel returns empty string for missing/zero/negative altitude', () => {
  assert.equal(formatFlightLevel(0), '');
  assert.equal(formatFlightLevel(-50), '');
  assert.equal(formatFlightLevel(null), '');
  assert.equal(formatFlightLevel(undefined), '');
  assert.equal(formatFlightLevel(NaN), '');
});

test('formatKnots rounds and suffixes; omits non-positive/non-finite', () => {
  assert.equal(formatKnots(14), '14 kn');
  assert.equal(formatKnots(14.6), '15 kn');
  assert.equal(formatKnots(0), '');
  assert.equal(formatKnots(null), '');
  assert.equal(formatKnots(NaN), '');
});

test('monoTextWidth multiplies length by advance, 0 for empty', () => {
  assert.equal(monoTextWidth('ABCD', 6), 24);
  assert.equal(monoTextWidth('', 6), 0);
  assert.equal(monoTextWidth(null, 6), 0);
});

test('composeLabel: id only -> empty secondary (degrades to today)', () => {
  assert.deepEqual(composeLabel({ id: 'VEH-0001' }), {
    primary: 'VEH-0001',
    secondary: '',
  });
});

test('composeLabel: id + metric -> secondary is the metric', () => {
  assert.deepEqual(composeLabel({ id: 'UAL2476', metric: 'FL340' }), {
    primary: 'UAL2476',
    secondary: 'FL340',
  });
});

test('composeLabel: id + class + metric -> class · metric secondary', () => {
  assert.deepEqual(
    composeLabel({ id: 'VIPER11', klass: 'MIL', metric: 'FL280' }),
    {
      primary: 'VIPER11',
      secondary: 'MIL · FL280',
    },
  );
});

test('composeLabel truncates an over-long primary and is defensive about empties', () => {
  assert.equal(
    composeLabel({ id: 'SUPERLONGVESSELNAME12345' }).primary,
    'SUPERLONGVESSELNAM',
  ); // 18
  assert.deepEqual(composeLabel({}), { primary: '', secondary: '' });
});

test('acquireAlpha ramps 0->1 across the fade window', () => {
  assert.equal(acquireAlpha(1000, 1000, 200), 0);
  assert.equal(acquireAlpha(1000, 1100, 200), 0.5);
  assert.equal(acquireAlpha(1000, 1300, 200), 1);
});

test('acquireAlpha clamps and defaults safely', () => {
  assert.equal(acquireAlpha(1000, 900, 200), 0); // before first-seen
  assert.equal(acquireAlpha(1000, 5000, 200), 1); // long after
  assert.equal(acquireAlpha(NaN, 5000, 200), 1); // no timestamp -> visible
  assert.equal(acquireAlpha(1000, 1100, 0), 1); // no fade -> visible
});

test('appendCornerBracket emits 4 L-shaped corners (4 moveTo + 8 lineTo)', () => {
  const calls = [];
  const sink = {
    moveTo: (x, y) => calls.push(['m', x, y]),
    lineTo: (x, y) => calls.push(['l', x, y]),
  };
  appendCornerBracket(sink, 100, 100, 20, 10);

  assert.equal(calls.length, 12);
  assert.equal(calls.filter((c) => c[0] === 'm').length, 4);
  assert.equal(calls.filter((c) => c[0] === 'l').length, 8);
  // top-left corner of box (x0=80, y0=90), tightened 30% corner arm: seg = clamp(round(10*0.3), 3, 7) = 3
  assert.deepEqual(calls.slice(0, 3), [
    ['m', 80, 93],
    ['l', 80, 90],
    ['l', 83, 90],
  ]);
});

test('resolveTier maps type to a threat tier, with explicit override winning', () => {
  assert.equal(resolveTier({ type: 'AIR' }), 'civil');
  assert.equal(resolveTier({ type: 'AIR', tier: 'military' }), 'military'); // layer-supplied override
  assert.equal(resolveTier({ type: 'SEA' }), 'sea');
  assert.equal(resolveTier({ type: 'SAT' }), 'space');
  assert.equal(resolveTier({ type: 'VEH' }), 'vehicle');
  assert.equal(resolveTier({}), 'civil');
  assert.equal(resolveTier(null), 'civil');
  // Live-traffic congestion tiers ride the same override: keyless VEH
  // contacts carry no tier and keep the stock 'vehicle' color.
  assert.equal(resolveTier({ type: 'VEH', tier: 'veh_jam' }), 'veh_jam');
  assert.equal(resolveTier({ type: 'VEH', tier: 'veh_nodata' }), 'veh_nodata');
});

test('measureLabelCard sizes a two-line card so the second line never clips', () => {
  const card = measureLabelCard('UAL2476', 'B738 · FL340', 6);
  // bottom of the last baseline + descender must fit inside the card height
  assert.ok(
    card.subBase + 3 <= card.h,
    `subBase+desc ${card.subBase + 3} must fit in h ${card.h}`,
  );
  assert.ok(card.idBase < card.subBase, 'id line sits above sub line');
  assert.ok(card.w >= 12 * 6, 'width covers the wider (sub) text');
  assert.equal(card.hasSec, true);
});

test('measureLabelCard collapses to a single line when there is no secondary', () => {
  const card = measureLabelCard('VEH-0001', '', 6);
  assert.equal(card.hasSec, false);
  assert.equal(card.subBase, 0);
  assert.ok(card.idBase + 3 <= card.h, 'single line + descender fits');
  const two = measureLabelCard('VEH-0001', 'VEH · 38mph', 6);
  assert.ok(two.h > card.h, 'two-line card is taller than one-line');
});

test('measureTrackLabel lays out callsign + altitude on one line', () => {
  const c = measureTrackLabel('WOLF21', '270', 6);
  assert.equal(c.hasMicro, true);
  assert.ok(
    c.microX > c.primaryX,
    'altitude sits to the right of the callsign',
  );
  assert.ok(
    c.baseline + 3 <= c.h,
    'single line + descender fits inside height',
  );
  assert.ok(c.w >= 6 * 6, 'width covers the callsign');
});

test('measureTrackLabel handles a missing altitude (callsign only)', () => {
  const c = measureTrackLabel('SAT-12345', '', 6);
  assert.equal(c.hasMicro, false);
  assert.ok(c.w >= 9 * 6, 'width covers the longer callsign');
});

test('callout cards avoid live HUD rectangles without rejecting edge-adjacent space', () => {
  const hud = [{ x: 100, y: 100, w: 80, h: 60 }];
  assert.equal(rectIntersectsAny({ x: 120, y: 80, w: 40, h: 40 }, hud), true);
  assert.equal(rectIntersectsAny({ x: 60, y: 100, w: 40, h: 20 }, hud), false);
  assert.equal(
    rectIntersectsAny({ x: 60, y: 100, w: 40, h: 20 }, hud, 1),
    true,
  );
});

test('nearFarScale interpolates by distance and clamps to the near/far values', () => {
  // mirrors Cesium NearFarScalar(1000, 3.0, 8000000, 0.5) used by the flight billboards
  assert.equal(nearFarScale(1000, 1000, 3.0, 8000000, 0.5), 3.0);
  assert.equal(nearFarScale(8000000, 1000, 3.0, 8000000, 0.5), 0.5);
  assert.equal(nearFarScale(500, 1000, 3.0, 8000000, 0.5), 3.0); // below near -> clamp
  assert.equal(nearFarScale(9e6, 1000, 3.0, 8000000, 0.5), 0.5); // beyond far -> clamp
  const mid = nearFarScale((1000 + 8000000) / 2, 1000, 3.0, 8000000, 0.5);
  assert.ok(Math.abs(mid - 1.75) < 1e-6, `midpoint ~1.75, got ${mid}`);
});

test('unified brackets paint a 3-pass Light-Casing stroke (feather, light dark casing, crisp core)', async () => {
  const { paintDetectionBracket, paintTransitBracket } =
    await import('./detectionDraw.js');
  const strokes = [];
  const ctx = {
    stroke(path) {
      strokes.push([path, this.lineWidth, this.strokeStyle, this.globalAlpha]);
    },
  };
  const path = {};
  paintTransitBracket(ctx, path, '#FF4538', 0.75);
  assert.deepEqual(strokes, [
    [path, 4, '#FF4538', 0.75 * 0.09],
    [path, 2.15, '#05080C', 0.75 * 0.27],
    [path, 1.05, '#FF4538', 0.75],
  ]);

  strokes.length = 0;
  paintDetectionBracket(ctx, path, '#22E0FF', 0.8, 1.3);
  assert.deepEqual(strokes, [
    [path, 4, '#22E0FF', 0.8 * 0.09],
    [path, 2.15, '#05080C', 0.8 * 0.27],
    [path, 1.3, '#22E0FF', 0.8],
  ]);
});

test('unified bracket passes force source-over under every inherited sensor theme', async () => {
  const { paintTransitBracket } = await import('./detectionDraw.js');
  for (const theme of ['normal', 'thermal', 'surveillance', 'noir', 'retro']) {
    const strokes = [];
    const ctx = {
      globalCompositeOperation: 'screen',
      globalAlpha: 0.3,
      stroke(p) {
        strokes.push([
          this.globalCompositeOperation,
          this.lineWidth,
          this.strokeStyle,
        ]);
      },
      save() {
        this.saved = [this.globalCompositeOperation, this.globalAlpha];
      },
      restore() {
        [this.globalCompositeOperation, this.globalAlpha] = this.saved;
      },
    };
    paintTransitBracket(ctx, {}, '#FF4538', 1);
    assert.deepEqual(
      strokes,
      [
        ['source-over', 4, '#FF4538'],
        ['source-over', 2.15, '#05080C'],
        ['source-over', 1.05, '#FF4538'],
      ],
      theme,
    );
    assert.equal(ctx.globalCompositeOperation, 'screen');
  }
});

test('transit bracket stroke centres have full pixel coverage at the failing fractional positions', async () => {
  const { appendTransitBracket } = await import('./detectionDraw.js');
  for (const sy of [305.076, 490.54, 279.56]) {
    const points = [],
      sink = {
        moveTo: (x, y) => points.push([x, y]),
        lineTo: (x, y) => points.push([x, y]),
      };
    appendTransitBracket(sink, 759.016, sy, 11, 7);
    assert.equal(points.length, 12);
    for (const [x, y] of points) {
      assert.equal(x % 1, 0.5);
      assert.equal(y % 1, 0.5);
    }
  }
});

test('formatKnots writes the unit in the UI language', async () => {
  const { setLocale } = await import('../i18n/index.js');
  setLocale('ru');
  try {
    assert.equal(formatKnots(9.5), '10 уз');
  } finally {
    setLocale('en');
  }
  assert.equal(formatKnots(9.5), '10 kn');
});

test('appendHalfBracket emits 2 diagonal L-corners (2 moveTo + 4 lineTo)', () => {
  const calls = [];
  const sink = {
    moveTo: (x, y) => calls.push(['m', x, y]),
    lineTo: (x, y) => calls.push(['l', x, y]),
  };
  appendHalfBracket(sink, 100, 100, 12, 12);

  assert.equal(calls.length, 6);
  assert.equal(calls.filter((c) => c[0] === 'm').length, 2);
  assert.equal(calls.filter((c) => c[0] === 'l').length, 4);
  // tightened 30% corner arm: seg = clamp(round(12 * 0.3), 3, 7) = 4; x0=88, y0=88, x1=112, y1=112
  assert.deepEqual(calls, [
    ['m', 88, 92],
    ['l', 88, 88],
    ['l', 92, 88],
    ['m', 112, 108],
    ['l', 112, 112],
    ['l', 108, 112],
  ]);
});

test('resolveTier maps new hazard, launch, air quality, and fixture types without civil fallback', () => {
  assert.equal(resolveTier({ type: 'FIRE' }), 'fire');
  assert.equal(resolveTier({ type: 'QUAKE' }), 'seismic');
  assert.equal(resolveTier({ type: 'LAUNCH' }), 'launch');
  assert.equal(resolveTier({ type: 'SITE' }), 'site');
  assert.equal(resolveTier({ type: 'AQI' }), 'aq_good');
  assert.equal(resolveTier({ type: 'CAM' }), 'fixture');
  assert.equal(resolveTier({ type: 'ALPR' }), 'fixture');
  assert.equal(resolveTier({ type: 'BIKE' }), 'fixture');
  assert.equal(
    resolveTier({ type: 'AQI', tier: 'aq_hazardous' }),
    'aq_hazardous',
  );
  assert.equal(resolveTier({ type: 'AIR', tier: 'emergency' }), 'emergency');
});
