// Unit tests for the pure drawing/format helpers behind the detection overlay.
// These are renderer-agnostic (no Cesium, no DOM) so they pin the Phase-1 label
// + batching behavior and carry straight into the Phase-2 GPU renderer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatFlightLevel,
  formatKnots,
  monoTextWidth,
  acquireAlpha,
  appendCornerBracket,
  appendDetectionFrame,
  appendHalfBracket,
  paintDetectionFrame,
  resolveTier,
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

test('formatKnots rounds and suffixes; omits speeds under half a knot and non-finite ones', () => {
  assert.equal(formatKnots(14), '14 kt');
  assert.equal(formatKnots(14.6), '15 kt');
  assert.equal(formatKnots(0.4), '');
  assert.equal(formatKnots(0), '');
  assert.equal(formatKnots(null), '');
  assert.equal(formatKnots(NaN), '');
});

test('monoTextWidth multiplies length by advance, 0 for empty', () => {
  assert.equal(monoTextWidth('ABCD', 6), 24);
  assert.equal(monoTextWidth('', 6), 0);
  assert.equal(monoTextWidth(null, 6), 0);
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

  strokes.length = 0;
  paintDetectionBracket(ctx, path, '#2ecc71', 0.9, 1.2, 0.56, 2.6);
  assert.deepEqual(strokes, [
    [path, 4, '#2ecc71', 0.9 * 0.09],
    [path, 2.6, '#05080C', 0.9 * 0.56],
    [path, 1.2, '#2ecc71', 0.9],
  ]);
});

test('a bracket or frame stroked on its own saves nothing; painted, it leaves the context as it was', async () => {
  const draw = await import('./detectionDraw.js');
  const calls = [];
  const ctx = {
    save: () => calls.push('save'),
    restore: () => calls.push('restore'),
    stroke: () => calls.push('stroke'),
  };
  draw.strokeDetectionBracket(ctx, {}, '#22E0FF', 0.8);
  draw.strokeDetectionFrame(ctx, {}, '#22E0FF', 0.8);
  assert.deepEqual([...new Set(calls)], ['stroke']);
  for (const paint of [draw.paintDetectionBracket, draw.paintDetectionFrame]) {
    calls.length = 0;
    paint(ctx, {}, '#22E0FF', 0.8);
    assert.deepEqual(calls, ['save', 'stroke', 'stroke', 'stroke', 'restore']);
  }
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

test('transit brackets follow both axes continuously at fractional positions', async () => {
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
      assert.ok(Math.abs(x - 759.516 - Math.round(x - 759.516)) < 1e-8);
      assert.ok(Math.abs(y - sy - 0.5 - Math.round(y - sy - 0.5)) < 1e-8);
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
  assert.equal(formatKnots(9.5), '10 kt');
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

test('paintDetectionFrame paints thin hairline rect + additive corner glow + strong corners with zero #05080C dark casing', () => {
  const strokes = [];
  const ctx = {
    globalCompositeOperation: 'screen',
    globalAlpha: 0.4,
    lineCap: 'round',
    lineJoin: 'round',
    save() {
      this.saved = [
        this.globalCompositeOperation,
        this.globalAlpha,
        this.lineCap,
        this.lineJoin,
      ];
    },
    restore() {
      [
        this.globalCompositeOperation,
        this.globalAlpha,
        this.lineCap,
        this.lineJoin,
      ] = this.saved;
    },
    stroke(path) {
      strokes.push({
        path,
        op: this.globalCompositeOperation,
        cap: this.lineCap,
        join: this.lineJoin,
        width: this.lineWidth,
        color: this.strokeStyle,
        alpha: this.globalAlpha,
      });
    },
  };
  const rectPath = { kind: 'rect' };
  const cornerPath = { kind: 'corners' };
  paintDetectionFrame(ctx, rectPath, '#2ecc71', 0.75, cornerPath, 1.05);
  assert.equal(strokes.length, 3, 'frame painter executes 3 batched strokes');
  assert.equal(
    strokes.some((s) => s.color === '#05080C'),
    false,
    'frame painter emits zero #05080C dark shadow casing',
  );
  assert.deepEqual(strokes, [
    {
      path: rectPath,
      op: 'source-over',
      cap: 'butt',
      join: 'miter',
      width: 0.8,
      color: '#2ecc71',
      alpha: 0.75 * 0.34,
    },
    {
      path: cornerPath,
      op: 'lighter',
      cap: 'butt',
      join: 'miter',
      width: 2.4,
      color: '#2ecc71',
      alpha: 0.75 * 0.16,
    },
    {
      path: cornerPath,
      op: 'source-over',
      cap: 'butt',
      join: 'miter',
      width: 1.2,
      color: '#2ecc71',
      alpha: 0.75 * 0.96,
    },
  ]);
  assert.equal(ctx.globalCompositeOperation, 'screen');
});

test('appendDetectionFrame emits a pixel-snapped closed rect and exact-aligned L-corners', () => {
  const rects = [];
  const moves = [];
  const lines = [];
  const sink = {
    rect: (x, y, w, h) => rects.push([x, y, w, h]),
  };
  const cornerSink = {
    moveTo: (x, y) => moves.push([x, y]),
    lineTo: (x, y) => lines.push([x, y]),
  };
  appendDetectionFrame(sink, 100, 200, 14, 5, cornerSink);
  assert.deepEqual(rects, [[86.5, 195.5, 28, 10]]);
  // 4 L-shaped corners = 4 moveTo + 8 lineTo anchored on the exact same snapped edges
  assert.equal(moves.length, 4);
  assert.equal(lines.length, 8);
  assert.deepEqual(lines[0], [86.5, 195.5]);
  assert.deepEqual(lines[2], [114.5, 195.5]);
  assert.deepEqual(lines[4], [114.5, 205.5]);
  assert.deepEqual(lines[6], [86.5, 205.5]);
});
