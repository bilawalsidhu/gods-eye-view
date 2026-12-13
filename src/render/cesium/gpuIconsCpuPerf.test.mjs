import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test from 'node:test';
import { createCesiumDraw } from './draw.js';
import { svgRasterPx } from './gpuIcons.js';
import { iconAtlas } from '../../data/iconAtlas.js';
import { fakeDrawScene } from '../../testSupport/fakeDrawScene.mjs';

const AT = Cesium.Cartesian3.fromDegrees(4.1, 51.95, 2);
const ecef = (c) => ({ x: c.x, y: c.y, z: c.z });

function drawOver(options = {}) {
  const scene = fakeDrawScene();
  const part = createCesiumDraw({
    scene,
    report: (error) => assert.fail(error),
    ...options,
  });
  return { scene, part, draw: part.port };
}

const icon = (id, extra = {}) => ({
  id,
  pos: ecef(AT),
  image: 'ship.png',
  size: [32, 32],
  ...extra,
});

test('svgRasterPx LRU avoids 128-entry clear cliff across 129+ SVGs and handles base64, raw, and malformed URLs', () => {
  const origDecode = globalThis.decodeURIComponent;
  const origAtob = globalThis.atob;
  let decodes = 0;
  let atobs = 0;
  globalThis.decodeURIComponent = (s) => {
    decodes += 1;
    return origDecode(s);
  };
  globalThis.atob = (s) => {
    atobs += 1;
    return origAtob(s);
  };
  try {
    // 150 percent-encoded + 50 base64 = 200 distinct SVGs (well past the old 128 cliff).
    const urls = [];
    for (let i = 0; i < 150; i++) {
      const px = 20 + (i % 60);
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" data-i="${i}"/>`;
      urls.push({
        url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
        px,
      });
    }
    for (let i = 0; i < 50; i++) {
      const px = 30 + (i % 60);
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" data-b64="${i}"/>`;
      urls.push({
        url: `data:image/svg+xml;base64,${btoa(svg)}`,
        px,
      });
    }

    for (const { url, px } of urls) assert.equal(svgRasterPx(url), px);
    assert.equal(decodes, 150);
    assert.equal(atobs, 50);

    // Repeating all 200 URLs twice hits the LRU every single time (0 extra decodes).
    for (let pass = 0; pass < 2; pass++)
      for (const { url, px } of urls) assert.equal(svgRasterPx(url), px);
    assert.equal(decodes, 150, 'no decode thrash past 128 SVGs');
    assert.equal(atobs, 50, 'no atob thrash past 128 SVGs');

    // Malformed & raw unencoded SVG data URLs are handled safely and cached.
    assert.equal(svgRasterPx('data:image/svg+xml;charset=utf-8'), null);
    assert.equal(svgRasterPx('data:image/svg+xml;charset=utf-8,%ZZ'), null);
    assert.equal(svgRasterPx('data:image/svg+xml;base64,@@@'), null);
    assert.equal(
      svgRasterPx('data:image/svg+xml,<svg width="48" height="24"/>'),
      48,
    );
    const afterSpecial = decodes + atobs;
    assert.equal(svgRasterPx('data:image/svg+xml;charset=utf-8,%ZZ'), null);
    assert.equal(svgRasterPx('data:image/svg+xml;base64,@@@'), null);
    assert.equal(
      svgRasterPx('data:image/svg+xml,<svg width="48" height="24"/>'),
      48,
    );
    assert.equal(
      decodes + atobs,
      afterSpecial,
      'malformed and raw URLs stay cached',
    );

    // Even past the 512-entry LRU bound, a hot working set stays cached (true LRU, no .clear()).
    const hot = urls.slice(0, 64);
    const cold = Array.from({ length: 500 }, (_, i) => {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" data-cold="${i}"/>`;
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    });
    for (let i = 0; i < cold.length; i++) {
      svgRasterPx(cold[i]);
      // Keep the hot set recently used as cold entries roll through.
      if (i % 50 === 0) for (const { url } of hot) svgRasterPx(url);
    }
    const beforeHot = decodes + atobs;
    for (const { url, px } of hot) assert.equal(svgRasterPx(url), px);
    assert.equal(
      decodes + atobs,
      beforeHot,
      'hot working set stays cached under LRU churn',
    );
  } finally {
    globalThis.decodeURIComponent = origDecode;
    globalThis.atob = origAtob;
  }
});

test('{ svg } wrappers encode once across check() and slotOf(), skip decode, and detect in-place mutation', () => {
  const origEncode = globalThis.encodeURIComponent;
  const origDecode = globalThis.decodeURIComponent;
  let encodes = 0;
  let decodes = 0;
  globalThis.encodeURIComponent = (s) => {
    encodes += 1;
    return origEncode(s);
  };
  globalThis.decodeURIComponent = (s) => {
    decodes += 1;
    return origDecode(s);
  };
  try {
    const { part, draw } = drawOver();
    const set = draw.icons({ id: 'gpu:svg-memo' });
    const svgA =
      '<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" data-memo="a"/>';
    const svgB =
      '<svg xmlns="http://www.w3.org/2000/svg" width="88" height="88" data-memo="b"/>';
    const wrapper = { svg: svgA };

    set.set([icon('a', { image: wrapper, motion: { kind: 'hold' } })]);
    assert.equal(
      encodes,
      1,
      'encoded once across check() and slotOf() (shared via WeakMap)',
    );
    assert.equal(
      decodes,
      0,
      'intrinsic size parsed from raw SVG without decoding',
    );

    const rowsOf = part.sets.get('gpu:svg-memo').gpu.set;
    const slotA = rowsOf.imageFar(rowsOf.row('a'));
    assert.ok(
      iconAtlas.has(`data:image/svg+xml;charset=utf-8,${origEncode(svgA)}`, 44),
    );

    // A fresh wrapper with the same SVG string also hits the source LRU.
    set.upsert([icon('b', { image: { svg: svgA }, motion: { kind: 'hold' } })]);
    assert.equal(encodes, 1, 'same SVG text hits source LRU');
    assert.equal(decodes, 0);
    assert.equal(rowsOf.imageFar(rowsOf.row('b')), slotA);

    // Mutating wrapper.svg in place is detected safely and updates the slot.
    wrapper.svg = svgB;
    set.upsert([icon('a', { image: wrapper, motion: { kind: 'hold' } })]);
    assert.equal(encodes, 2, 'mutated wrapper re-encoded once');
    assert.equal(decodes, 0);
    const slotB = rowsOf.imageFar(rowsOf.row('a'));
    assert.notEqual(slotB, slotA);
    assert.ok(
      iconAtlas.has(`data:image/svg+xml;charset=utf-8,${origEncode(svgB)}`, 88),
    );
    set.dispose();
  } finally {
    globalThis.encodeURIComponent = origEncode;
    globalThis.decodeURIComponent = origDecode;
  }
});

test('renderTime reuses scratch JulianDate across injected, live UTC/TAI, and scene clocks; motionOf detects nested mutations', () => {
  let now = Date.UTC(2017, 0, 1, 0, 0, 1, 500); // 1.5 s after 2016 leap second
  const { part, draw } = drawOver({ date: () => now });
  const live = draw.icons({
    id: 'gpu:clock-live',
    motionClock: { kind: 'live', delayMs: 2000 },
  });
  const from = new Cesium.Cartesian3(AT.x, AT.y, AT.z);
  const to = new Cesium.Cartesian3(AT.x + 500, AT.y, AT.z);
  const lerp = { kind: 'lerp', from, to, t0: now, t1: now + 10_000 };
  live.set([icon('a', { pos: from, motion: lerp })]);

  const host = part.sets.get('gpu:clock-live').host;
  const r1 = host.renderTime({});
  assert.equal(r1 instanceof Cesium.JulianDate, true);
  // Check exact TAI subtraction across the leap-second boundary.
  const expected1 = Cesium.JulianDate.addSeconds(
    Cesium.JulianDate.fromDate(new Date(now)),
    -2,
    new Cesium.JulianDate(),
  );
  assert.equal(Cesium.JulianDate.secondsDifference(r1, expected1), 0);

  now += 3500;
  const r2 = host.renderTime({});
  assert.equal(r2, r1, 'renderTime reuses its scratch JulianDate');
  const expected2 = Cesium.JulianDate.addSeconds(
    Cesium.JulianDate.fromDate(new Date(now)),
    -2,
    new Cesium.JulianDate(),
  );
  assert.equal(Cesium.JulianDate.secondsDifference(r2, expected2), 0);

  // Scene clock preserves TAI JulianDate without mutating frameState.time.
  const sceneSet = draw.icons({
    id: 'gpu:clock-scene',
    motionClock: { kind: 'scene' },
  });
  sceneSet.set([icon('s', { motion: { kind: 'hold' } })]);
  const sceneHost = part.sets.get('gpu:clock-scene').host;
  const frameTime1 = Cesium.JulianDate.fromDate(new Date(Date.UTC(2025, 2, 1)));
  const frameTime2 = Cesium.JulianDate.fromDate(new Date(Date.UTC(2025, 2, 2)));
  const s1 = sceneHost.renderTime({ time: frameTime1 });
  const s2 = sceneHost.renderTime({ time: frameTime2 });
  assert.equal(s1, s2, 'scene clock renderTime reuses scratch JulianDate');
  assert.notEqual(s1, frameTime2, 'does not alias frameState.time');
  assert.equal(Cesium.JulianDate.equals(s2, frameTime2), true);
  assert.equal(
    Cesium.JulianDate.toDate(frameTime1).getTime(),
    Date.UTC(2025, 2, 1),
  );

  // motionOf field comparison skips unchanged Cartesian3/lerp writes and catches in-place mutation.
  const rowsOf = part.sets.get('gpu:clock-live').gpu.set;
  rowsOf.dirty.segments.clear();
  live.upsert([
    icon('a', {
      pos: new Cesium.Cartesian3(from.x, from.y, from.z),
      motion: { ...lerp, from: new Cesium.Cartesian3(from.x, from.y, from.z) },
      focus: 0.4,
    }),
  ]);
  assert.equal(
    rowsOf.dirty.segments.empty,
    true,
    'unchanged Cartesian3 + lerp skips segment rewrite',
  );
  // Mutating `from.x` in place must be detected because snapshot deep-copied `from`.
  from.x += 200;
  live.upsert([icon('a', { pos: from, motion: lerp, focus: 0.4 })]);
  assert.equal(
    rowsOf.dirty.segments.empty,
    false,
    'in-place mutation of motion.from rewrites segment',
  );

  live.dispose();
  sceneSet.dispose();
});

test('gpuIcons.ground() avoids tail scan past 8-sample cap over 125 draws and rotates cursor on 2-end skips', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2024, 5, 1, 12) });
  const { part, draw, scene } = drawOver();
  let surfaceHeight = 30;
  let surfaceCalls = 0;
  scene.globe = { tilesLoaded: false, getHeight: () => 10 };
  scene.sampleHeightSupported = true;
  scene.sampleHeight = () => {
    surfaceCalls += 1;
    return surfaceHeight;
  };

  const n = 1000;
  const set = draw.icons({ id: 'gpu:ground-tail' });
  set.set(
    Array.from({ length: n }, (_, i) =>
      icon(`r${i}`, { height: 'clampGround', motion: { kind: 'hold' } }),
    ),
  );

  const rowsOf = part.sets.get('gpu:ground-tail').gpu.set;
  let spanLookups = 0;
  const origSpan = rowsOf.groundSpan;
  rowsOf.groundSpan = (...args) => {
    spanLookups += 1;
    return origSpan(...args);
  };

  // 4 draws drain initialQueue (256/draw: 8 surface + 248 terrain -> refreshQueue).
  for (let i = 0; i < 4; i++) part.afterRender();
  assert.equal(spanLookups, n, 'initial queue visits each row once');

  // Trigger a 5 s periodic refresh (requeues all 1000 rows), then drain over 125 draws.
  surfaceHeight = 42;
  t.mock.timers.tick(5000);
  spanLookups = 0;
  surfaceCalls = 0;
  let maxLookupsInOneDraw = 0;
  for (let i = 0; i < 125; i++) {
    const before = spanLookups;
    part.afterRender();
    const delta = spanLookups - before;
    if (delta > maxLookupsInOneDraw) maxLookupsInOneDraw = delta;
  }
  assert.ok(
    maxLookupsInOneDraw <= 8,
    `each draw visits at most 8 refresh rows, got ${maxLookupsInOneDraw}`,
  );
  assert.equal(
    spanLookups,
    n,
    `125 draws visit each row once (1000 total, not 63k+), got ${spanLookups}`,
  );
  assert.equal(surfaceCalls, n);
  for (let i = 0; i < n; i++)
    assert.equal(rowsOf.groundHeights(rowsOf.row(`r${i}`))[0], 42);

  // Cursor rotation & visit cap when 2-end moving rows hit an odd surface budget.
  const moving = draw.icons({ id: 'gpu:ground-2end' });
  const to = ecef(Cesium.Cartesian3.fromDegrees(4.2, 51.95, 2));
  const now = Date.now();
  const count2 = 200;
  moving.set(
    Array.from({ length: count2 }, (_, i) =>
      icon(`m${i}`, {
        height: 'clampGround',
        motion: { kind: 'lerp', from: ecef(AT), to, t0: now, t1: now + 5000 },
      }),
    ),
  );
  const movingGpu = part.sets.get('gpu:ground-2end').gpu;
  const movingRows = movingGpu.set;
  // Drain initialQueue onto terrain/surface first.
  for (let i = 0; i < 4; i++)
    movingGpu.ground({ ends: 256, surface: 0, visits: 256, surfaceVisits: 0 });
  let movingLookups = 0;
  const origMovingSpan = movingRows.groundSpan;
  movingRows.groundSpan = (...args) => {
    movingLookups += 1;
    return origMovingSpan(...args);
  };
  // With surface = 1, no 2-end row fits: must stop after bounded skips, not walk all 200!
  movingGpu.ground({ ends: 256, surface: 1, visits: 256, surfaceVisits: 16 });
  assert.ok(
    movingLookups <= 16,
    `2-end rows stop after bounded visits on surface=1, got ${movingLookups}`,
  );
  // With surface = 7 across frames, cursor rotates and all 200 rows get refreshed.
  surfaceHeight = 77;
  for (let f = 0; f < 80; f++) {
    const before = movingLookups;
    movingGpu.ground({ ends: 256, surface: 7, visits: 256, surfaceVisits: 16 });
    assert.ok(
      movingLookups - before <= 16,
      `bounded visits per frame with surface=7, got ${movingLookups - before}`,
    );
  }
  for (let i = 0; i < count2; i++)
    assert.equal(movingRows.groundHeights(movingRows.row(`m${i}`))[0], 77);

  set.dispose();
  moving.dispose();
});

test('gpuIcons.ground() suspends hidden sets and invalidates on reveal, refinement, and motion', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2024, 5, 1, 12) });
  const { part, draw, scene } = drawOver();
  let surfaceHeight = 30;
  let terrainHeight = 10;
  let surfaceCalls = 0;
  let terrainCalls = 0;
  scene.globe = {
    tilesLoaded: false,
    getHeight: () => {
      terrainCalls += 1;
      return terrainHeight;
    },
  };
  scene.sampleHeightSupported = true;
  scene.sampleHeight = () => {
    surfaceCalls += 1;
    return surfaceHeight;
  };

  const hidden = draw.icons({ id: 'gpu:ground-hidden', show: false });
  hidden.set(
    Array.from({ length: 16 }, (_, i) =>
      icon(`h${i}`, { height: 'clampGround', motion: { kind: 'hold' } }),
    ),
  );
  const visible = draw.icons({ id: 'gpu:ground-visible' });
  visible.set(
    Array.from({ length: 8 }, (_, i) =>
      icon(`v${i}`, { height: 'clampGround', motion: { kind: 'hold' } }),
    ),
  );

  // Hidden set takes 0 samples; visible set receives all 8 surface samples.
  part.afterRender();
  assert.equal(surfaceCalls, 8);
  assert.equal(terrainCalls, 0);
  const hiddenRows = part.sets.get('gpu:ground-hidden').gpu.set;
  const visibleRows = part.sets.get('gpu:ground-visible').gpu.set;
  assert.equal(hiddenRows.groundHeights(hiddenRows.row('h0'))[0], 0);
  assert.equal(visibleRows.groundHeights(visibleRows.row('v0'))[0], 30);

  // Advancing 5 s while hidden still does 0 work for the hidden set.
  t.mock.timers.tick(5000);
  surfaceCalls = 0;
  terrainCalls = 0;
  part.afterRender(); // refreshes visible (8 surface) only
  assert.equal(surfaceCalls, 8);
  assert.equal(terrainCalls, 0);
  assert.equal(hiddenRows.groundHeights(hiddenRows.row('h0'))[0], 0);

  // Revealing the hidden set immediately schedules and samples it.
  hidden.show = true;
  part.afterRender();
  assert.equal(hiddenRows.groundHeights(hiddenRows.row('h0'))[0], 30);
  part.afterRender();
  for (let i = 0; i < 16; i++)
    assert.equal(hiddenRows.groundHeights(hiddenRows.row(`h${i}`))[0], 30);

  // Hide again, change surface height, confirm 0 work while hidden, then reveal (< 5 s!).
  hidden.show = false;
  surfaceHeight = 55;
  surfaceCalls = 0;
  for (let i = 0; i < 5; i++) part.afterRender();
  assert.equal(surfaceCalls, 0, 'no sampling while hidden');
  hidden.show = true;
  part.afterRender();
  part.afterRender();
  for (let i = 0; i < 16; i++)
    assert.equal(
      hiddenRows.groundHeights(hiddenRows.row(`h${i}`))[0],
      55,
      'reveal invalidates stale ground heights immediately',
    );

  // Motion invalidation: moving a single row re-samples it immediately.
  surfaceHeight = 91;
  const movedPos = ecef(Cesium.Cartesian3.fromDegrees(4.5, 52.1, 2));
  visible.upsert([
    icon('v0', {
      pos: movedPos,
      height: 'clampGround',
      motion: { kind: 'hold' },
    }),
  ]);
  part.afterRender();
  assert.equal(visibleRows.groundHeights(visibleRows.row('v0'))[0], 91);
  assert.equal(visibleRows.groundHeights(visibleRows.row('v1'))[0], 30);

  // Refinement invalidation: tilesLoaded false -> true refreshes terrain-clamped rows.
  const terrainOnly = draw.icons({
    id: 'gpu:ground-terrain-refine',
    clampTo: 'terrain',
  });
  terrainOnly.set([
    icon('t0', { height: 'clampGround', motion: { kind: 'hold' } }),
  ]);
  part.afterRender();
  const terrainRows = part.sets.get('gpu:ground-terrain-refine').gpu.set;
  assert.equal(terrainRows.groundHeights(terrainRows.row('t0'))[0], 10);
  terrainHeight = 25;
  scene.globe.tilesLoaded = true;
  part.afterRender();
  assert.equal(terrainRows.groundHeights(terrainRows.row('t0'))[0], 25);

  hidden.dispose();
  visible.dispose();
  terrainOnly.dispose();
});
