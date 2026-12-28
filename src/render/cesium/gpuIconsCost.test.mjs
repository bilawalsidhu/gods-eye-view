import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test from 'node:test';
import { createCesiumDraw } from './draw.js';
import { svgRasterPx } from './gpuIcons.js';
import { heightsFor } from './heights.js';
import { iconAtlas } from '../../data/iconAtlas.js';
import { ICON_GROUND_NONE } from '../../data/iconSet.js';
import { fakeDrawScene } from '../../testSupport/fakeDrawScene.mjs';

function drawOver(options = {}) {
  const scene = fakeDrawScene();
  const part = createCesiumDraw({
    scene,
    report: (error) => assert.fail(error),
    ...options,
  });
  return { scene, part, draw: part.port };
}

const AT = Cesium.Cartesian3.fromDegrees(4.1, 51.95, 2);
const ecef = (c) => ({ x: c.x, y: c.y, z: c.z });

const icon = (id, extra = {}) => ({
  id,
  pos: ecef(AT),
  image: 'ship.png',
  size: [32, 32],
  ...extra,
});

/** Count calls of `globalThis[name]` while `run` runs. */
function counting(names, run) {
  const saved = names.map((name) => globalThis[name]);
  const counts = Object.fromEntries(names.map((name) => [name, 0]));
  names.forEach((name, i) => {
    globalThis[name] = (...args) => {
      counts[name] += 1;
      return saved[i](...args);
    };
  });
  try {
    run(counts);
  } finally {
    names.forEach((name, i) => {
      globalThis[name] = saved[i];
    });
  }
}

const svgText = (px, tag) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" data-tag="${tag}"/>`;
const encoded = (svg) =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

test('SVG sizes stay parsed past 128 images, the least recently used let go first', () => {
  const urls = [];
  for (let i = 0; i < 150; i++)
    urls.push({
      url: encoded(svgText(20 + (i % 60), `lru-${i}`)),
      px: 20 + (i % 60),
    });
  for (let i = 0; i < 50; i++)
    urls.push({
      url: `data:image/svg+xml;base64,${btoa(svgText(30 + i, `lru-b64-${i}`))}`,
      px: 30 + i,
    });
  counting(['decodeURIComponent', 'atob'], (counts) => {
    for (const { url, px } of urls) assert.equal(svgRasterPx(url), px);
    assert.deepEqual(counts, { decodeURIComponent: 150, atob: 50 });
    for (let pass = 0; pass < 2; pass++)
      for (const { url, px } of urls) assert.equal(svgRasterPx(url), px);
    assert.deepEqual(
      counts,
      { decodeURIComponent: 150, atob: 50 },
      'none parsed again',
    );
    // Malformed ones are kept too.
    for (const url of [
      'data:image/svg+xml;charset=utf-8,%ZZ',
      'data:image/svg+xml;base64,@@@',
    ])
      assert.equal(svgRasterPx(url), null);
    const before = counts.decodeURIComponent + counts.atob;
    assert.equal(svgRasterPx('data:image/svg+xml;charset=utf-8,%ZZ'), null);
    assert.equal(svgRasterPx('data:image/svg+xml;base64,@@@'), null);
    assert.equal(counts.decodeURIComponent + counts.atob, before);
    // Past 512, those used lately stay; the oldest go.
    const hot = urls.slice(0, 32);
    for (let i = 0; i < 600; i++) {
      svgRasterPx(encoded(svgText(32, `cold-${i}`)));
      if (i % 50 === 0) for (const { url } of hot) svgRasterPx(url);
    }
    const warm = counts.decodeURIComponent + counts.atob;
    for (const { url, px } of hot) assert.equal(svgRasterPx(url), px);
    assert.equal(counts.decodeURIComponent + counts.atob, warm, 'hot kept');
    assert.equal(svgRasterPx(urls[100].url), urls[100].px);
    assert.equal(
      counts.decodeURIComponent + counts.atob,
      warm + 1,
      'an old one parsed again',
    );
  });
});

test('an {svg} image is encoded once for its object and its text, and again when its text changes', () => {
  counting(['encodeURIComponent', 'decodeURIComponent'], (counts) => {
    const { part, draw } = drawOver();
    const set = draw.icons({ id: 'gpu:svg-once' });
    const a = svgText(44, 'once-a');
    const b = svgText(88, 'once-b');
    const image = { svg: a };
    set.set([icon('a', { image, motion: { kind: 'hold' } })]);
    assert.equal(counts.encodeURIComponent, 1, 'once for check and slot');
    assert.equal(counts.decodeURIComponent, 0, 'its size read from the text');
    const rows = part.sets.get('gpu:svg-once').gpu.set;
    const slotA = rows.imageFar(rows.row('a'));
    // The same object written again, and a new object of the same text.
    set.upsert([
      icon('a', { image, focus: 0.5, motion: { kind: 'hold' } }),
      icon('b', { image: { svg: a }, motion: { kind: 'hold' } }),
    ]);
    assert.equal(counts.encodeURIComponent, 1);
    assert.equal(rows.imageFar(rows.row('b')), slotA);
    // The object's text changed in place: encoded again, its own size.
    image.svg = b;
    set.upsert([icon('a', { image, motion: { kind: 'hold' } })]);
    assert.equal(counts.encodeURIComponent, 2);
    assert.notEqual(rows.imageFar(rows.row('a')), slotA);
    assert.ok(iconAtlas.has(encoded(b), 88), 'at its own size');
    assert.equal(counts.decodeURIComponent, 0);
    set.dispose();
  });
});

test('render time is one kept Julian date, and a set moves until the millisecond its segment ends', (t) => {
  // Just past the leap second at the end of 2016.
  let now = Date.UTC(2017, 0, 1, 0, 0, 1, 500);
  t.mock.timers.enable({ apis: ['Date'], now });
  const { part, draw } = drawOver({ date: () => now });
  const live = draw.icons({
    id: 'gpu:render-time',
    motionClock: { kind: 'live', delayMs: 2000 },
  });
  const to = ecef(Cesium.Cartesian3.fromDegrees(4.2, 51.95, 2));
  live.set([
    icon('a', {
      motion: { kind: 'lerp', from: ecef(AT), to, t0: now, t1: now + 5000 },
    }),
  ]);
  const { host, gpu } = part.sets.get('gpu:render-time');
  const first = host.renderTime({});
  assert.equal(Cesium.JulianDate.toDate(first).getTime(), now - 2000);
  // Across the leap second itself.
  now -= 2000;
  const second = host.renderTime({});
  assert.equal(second, first, 'the same Julian date, written again');
  assert.equal(Cesium.JulianDate.toDate(second).getTime(), now - 2000);
  now += 2000;
  // Moving until its end on the delayed clock, to the millisecond.
  now += 6999;
  assert.equal(gpu.moving({}), true);
  assert.equal(gpu.animating(), true);
  now += 1;
  assert.equal(gpu.moving({}), false);
  assert.equal(gpu.animating(), false);
  live.dispose();
});

/** A draw over a scene whose terrain is 10 m and drawn surface `surface.at`. */
function groundScene() {
  const { scene, part, draw } = drawOver();
  const surface = { at: 30, samples: 0, terrain: 0 };
  scene.globe = {
    tilesLoaded: false,
    getHeight: () => (surface.terrain++, 10),
  };
  scene.sampleHeightSupported = true;
  scene.sampleHeight = () => (surface.samples++, surface.at);
  return { scene, part, draw, surface };
}

/** The set's rows, and how many rows' ground spans `ground` read. */
function spans(part, id) {
  const gpu = part.sets.get(id).gpu;
  const rows = gpu.set;
  const read = { count: 0 };
  const groundSpan = rows.groundSpan;
  rows.groundSpan = (...args) => {
    read.count += 1;
    return groundSpan.apply(rows, args);
  };
  const height = (id) => rows.groundHeights(rows.row(id))[0];
  return { gpu, rows, read, height };
}

test('out of surface samples, ground reads only rows never sampled; rows sampled before keep their heights', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2024, 5, 1, 12) });
  const { part, draw, surface } = groundScene();
  const set = draw.icons({ id: 'gpu:ground-reads' });
  const ids = Array.from({ length: 40 }, (_, i) => `r${i}`);
  set.set(
    ids.map((id) =>
      icon(id, { height: 'clampGround', motion: { kind: 'hold' } }),
    ),
  );
  const { gpu, read, height } = spans(part, 'gpu:ground-reads');
  const heights = (list) => list.map(height);
  // Eight on the surface, the rest on the terrain for now.
  gpu.ground({ ends: 256, surface: 8 });
  assert.equal(read.count, 40);
  assert.deepEqual(heights(ids.slice(0, 8)), Array(8).fill(30));
  assert.deepEqual(heights(ids.slice(8)), Array(32).fill(10));
  // Those on the terrain wait for the surface, eight a frame; the rest are
  // not read (they were, every frame, each skipped).
  for (let frame = 1; frame <= 4; frame++) {
    read.count = 0;
    gpu.ground({ ends: 256, surface: 8 });
    assert.equal(read.count, 8, `frame ${frame} reads its eight`);
    assert.deepEqual(
      heights(ids.slice(0, 8 + frame * 8)),
      Array(8 + frame * 8).fill(30),
    );
  }
  // New rows queue behind; then every row is due again.
  set.upsert(
    ['n0', 'n1', 'n2', 'n3', 'n4'].map((id) =>
      icon(id, { height: 'clampGround', motion: { kind: 'hold' } }),
    ),
  );
  surface.at = 42;
  t.mock.timers.tick(5000);
  read.count = 0;
  gpu.ground({ ends: 256, surface: 4 });
  assert.deepEqual(heights(['n0', 'n1', 'n2', 'n3']), [42, 42, 42, 42]);
  assert.equal(height('n4'), 10, 'never sampled: the terrain for now');
  assert.deepEqual(
    heights(ids),
    Array(40).fill(30),
    'sampled before: their surface height, not the terrain',
  );
  assert.equal(read.count, 5);
  read.count = 0;
  gpu.ground({ ends: 256, surface: 4 });
  assert.equal(read.count, 4);
  assert.deepEqual(heights(ids.slice(0, 4)), [42, 42, 42, 42]);
  assert.deepEqual(heights(ids.slice(4)), Array(36).fill(30));
  assert.equal(height('n4'), 10);
  // With no surface samples left nothing sampled before is read.
  read.count = 0;
  gpu.ground({ ends: 256, surface: 0 });
  assert.equal(read.count, 0);
  set.dispose();
});

test('a moved row sampled before keeps its heights until the surface is sampled under it again', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2024, 5, 1, 12) });
  const { part, draw, surface } = groundScene();
  const set = draw.icons({ id: 'gpu:ground-moved' });
  const now = Date.now();
  const moving = (id, lon) =>
    icon(id, {
      height: 'clampGround',
      motion: {
        kind: 'lerp',
        from: ecef(AT),
        to: ecef(Cesium.Cartesian3.fromDegrees(lon, 51.95, 2)),
        t0: now,
        t1: now + 5000,
      },
    });
  set.set([moving('m', 4.2), moving('o', 4.2)]);
  const { gpu, height } = spans(part, 'gpu:ground-moved');
  gpu.ground({ ends: 256, surface: 8 });
  assert.equal(height('m'), 30);
  // Moved: its segment's ends are new; out of surface samples it waits as
  // it stands, over a bridge or a building as before.
  surface.at = 55;
  set.upsert([moving('m', 4.3)]);
  gpu.ground({ ends: 256, surface: 1 });
  assert.equal(height('m'), 30, 'two ends to sample, one left: it waits');
  gpu.ground({ ends: 256, surface: 0 });
  assert.equal(height('m'), 30);
  assert.equal(surface.terrain, 0, 'never the terrain');
  gpu.ground({ ends: 256, surface: 2 });
  assert.equal(height('m'), 55);
  assert.equal(height('o'), 30);
  set.dispose();
});

test('a hidden set is still sampled, so its rows stand on the ground when shown', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2024, 5, 1, 12) });
  const { part, draw } = groundScene();
  const hidden = draw.icons({ id: 'gpu:ground-hidden', show: false });
  hidden.set(
    Array.from({ length: 4 }, (_, i) =>
      icon(`h${i}`, { height: 'clampGround', motion: { kind: 'hold' } }),
    ),
  );
  part.afterRender();
  const { height } = spans(part, 'gpu:ground-hidden');
  assert.deepEqual(['h0', 'h1', 'h2', 'h3'].map(height), [30, 30, 30, 30]);
  hidden.dispose();
});

// The ground scan as origin/main had it (gpuIcons.js `ground`, before the
// scan stopped at the end of the frame's surface samples): the reference the
// scan is checked against. Its state is what main's would be, kept from the
// set's own writes (`mainGroundState`).
const GROUND_REFRESH_MS = 5000;

/** Main's `groundHeight`. */
function mainGroundHeight(scene, spec, p, surface) {
  const carto = Cesium.Cartographic.fromCartesian(
    new Cesium.Cartesian3(p.x, p.y, p.z),
  );
  if (!carto) return null;
  const heights = heightsFor(scene);
  if (surface) {
    const h = heights.now(carto);
    if (h !== null) return h;
  }
  if (spec.clampTo === 'tiles') return null;
  return heights.now(carto, { against: 'terrain' });
}

/**
 * Main's `ground(budget)`, line for line, over `ref`'s state (but for its
 * ground keys, which decide only what is queued: the state is kept from that).
 */
function mainGround(ref, budget) {
  const { set, scene, spec, state } = ref;
  const { grounded, groundQueue, unsampled } = state;
  if (grounded.size === 0) return false;
  const loaded = scene.globe?.tilesLoaded === true;
  const now = Date.now();
  const clampTo = spec.clampTo ?? 'both';
  if (
    (loaded && !state.tilesWereLoaded) ||
    (clampTo !== 'terrain' &&
      now - state.groundRefreshedAt >= GROUND_REFRESH_MS)
  ) {
    for (const id of grounded) groundQueue.add(id);
    state.groundRefreshedAt = now;
  }
  state.tilesWereLoaded = loaded;
  const surface = clampTo !== 'terrain' && scene.sampleHeightSupported === true;
  let changed = false;
  const later = [];
  for (const id of groundQueue) {
    if (budget.ends < 1) break;
    const row = set.row(id);
    if (row < 0 || set.groundMode(row) === ICON_GROUND_NONE) {
      groundQueue.delete(id);
      grounded.delete(id);
      unsampled.delete(id);
      continue;
    }
    const [from, to] = set.groundSpan(row);
    const same = from.x === to.x && from.y === to.y && from.z === to.z;
    const ends = same ? 1 : 2;
    if (budget.ends < ends) continue;
    const drawn = surface && budget.surface >= ends;
    // Out of surface samples: a row never sampled takes the terrain
    // for now and waits; the rest wait as they stand.
    if (surface && !drawn && !unsampled.has(id)) continue;
    groundQueue.delete(id);
    if (surface && !drawn) later.push(id);
    budget.ends -= ends;
    if (drawn) budget.surface -= ends;
    const h0 = mainGroundHeight(scene, spec, from, drawn) ?? 0;
    const h1 = same ? h0 : (mainGroundHeight(scene, spec, to, drawn) ?? 0);
    unsampled.delete(id);
    const [g0, g1] = set.groundHeights(row);
    if (g0 !== Math.fround(h0) || g1 !== Math.fround(h1)) {
      set.setGroundHeights(row, h0, h1);
      changed = true;
    }
  }
  for (const id of later) groundQueue.add(id);
  return changed;
}

/**
 * Main's ground state for a set's rows, kept as main's `writeGround` and
 * `removeRowState` keep it: a row given a new ground is queued (and, new to
 * the ground, never sampled); a row off the ground or removed leaves it all.
 */
function mainGroundState(set) {
  const state = {
    grounded: new Set(),
    groundQueue: new Set(),
    unsampled: new Set(),
    groundRefreshedAt: -Infinity,
    tilesWereLoaded: false,
  };
  const leave = (id) => {
    state.grounded.delete(id);
    state.groundQueue.delete(id);
    state.unsampled.delete(id);
  };
  const setGround = set.setGround;
  set.setGround = (row, mode, ...ends) => {
    const id = set.idAt(row);
    if (mode === ICON_GROUND_NONE) leave(id);
    else {
      if (!state.grounded.has(id)) {
        state.grounded.add(id);
        state.unsampled.add(id);
      }
      state.groundQueue.add(id);
    }
    return setGround.call(set, row, mode, ...ends);
  };
  const remove = set.remove;
  set.remove = (id, ...rest) => {
    leave(id);
    return remove.call(set, id, ...rest);
  };
  return state;
}

/**
 * A scene whose terrain and drawn surface are heights of where they are
 * asked (the surface missing in places), each answer logged in `asked`.
 */
function loggingGroundScene(world, asked) {
  const { scene, part, draw } = drawOver({ date: () => Date.now() });
  const at = (carto) => [
    Math.round(carto.longitude * 1e7),
    Math.round(carto.latitude * 1e7),
  ];
  scene.globe = {
    get tilesLoaded() {
      return world.tilesLoaded;
    },
    getHeight: (carto) => {
      const [lon] = at(carto);
      asked.push(`t${at(carto)}`);
      return (Math.abs(lon) % 97) + world.era;
    },
  };
  Object.defineProperty(scene, 'sampleHeightSupported', {
    get: () => world.surface,
  });
  scene.sampleHeight = (carto) => {
    const [lon, lat] = at(carto);
    asked.push(`s${at(carto)}`);
    if (Math.abs(lon + lat) % 7 === 0) return undefined;
    return (Math.abs(lat) % 89) + 1000 + world.era * 3;
  };
  return { scene, part, draw };
}

/** A seeded generator in [0, 1). */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('the ground scan gives what main gave on random frames: heights, budgets left and the ground asked, in order', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2024, 5, 1, 12) });
  const specs = [
    { id: 'gpu:scan-both' },
    { id: 'gpu:scan-tiles', clampTo: 'tiles' },
    { id: 'gpu:scan-terrain', clampTo: 'terrain' },
    { id: 'gpu:scan-both-2', clampTo: 'both' },
  ];
  const heightModes = ['clampGround', 'relativeGround', undefined];
  for (const seed of [11, 12, 13]) {
    const next = random(seed);
    const world = { tilesLoaded: false, surface: true, era: 0 };
    const askedNew = [];
    const askedMain = [];
    const scan = loggingGroundScene(world, askedNew);
    const main = loggingGroundScene(world, askedMain);
    const setsNew = specs.map((spec) => scan.draw.icons({ ...spec }));
    const setsMain = specs.map((spec) => main.draw.icons({ ...spec }));
    // Each set starts with one clamped row, so its rows are on the GPU.
    const items = specs.map(() => new Map());
    const first = () =>
      icon('first', { height: 'clampGround', motion: { kind: 'hold' } });
    specs.forEach((spec, s) => {
      items[s].set('first', first());
      setsNew[s].set([first()]);
      setsMain[s].set([first()]);
    });
    const refs = specs.map((spec) => {
      const gpu = main.part.sets.get(spec.id).gpu;
      const ref = { set: gpu.set, scene: main.scene, spec, gpu };
      ref.state = mainGroundState(gpu.set);
      // Its first row, as main's `writeGround` left it: new to the ground.
      for (const key of ['grounded', 'groundQueue', 'unsampled'])
        ref.state[key].add('first');
      return ref;
    });
    const gone = specs.map(() => []);
    let fresh = 0;
    const make = (id) => {
      const lon = 4 + next() * 2;
      const lat = 51 + next() * 2;
      const pos = ecef(Cesium.Cartesian3.fromDegrees(lon, lat, 5));
      const height = heightModes[Math.floor(next() * heightModes.length)];
      const r = next();
      let motion = { kind: 'hold' };
      if (r < 0.6) {
        // Segments of mixed lengths, some with both ends the same.
        const d = r < 0.15 ? 0 : next() * 0.05;
        const to = ecef(Cesium.Cartesian3.fromDegrees(lon + d, lat + d, 5));
        const t0 = Date.now() - Math.floor(next() * 3000);
        const t1 = t0 + Math.floor(next() * 8000);
        motion = { kind: 'lerp', from: pos, to, t0, t1 };
      }
      return { id, pos, image: 'ship.png', size: [32, 32], height, motion };
    };
    const copy = (item) => structuredClone(item);
    for (let frame = 0; frame < 200; frame++) {
      t.mock.timers.tick(Math.floor(next() * 1500));
      if (next() < 0.03) world.era += 1;
      if (next() < 0.04) world.tilesLoaded = !world.tilesLoaded;
      if (next() < 0.03) world.surface = !world.surface;
      for (let s = 0; s < specs.length; s++) {
        const ups = [];
        const removed = [];
        const n = Math.floor(next() * (next() < 0.1 ? 60 : 6));
        for (let k = 0; k < n; k++) {
          const r = next();
          const ids = [...items[s].keys()];
          if (r < 0.3 || ids.length === 0) {
            // New, or one removed before coming back.
            const back = gone[s].length > 0 && next() < 0.4;
            const id = back
              ? gone[s].splice(Math.floor(next() * gone[s].length), 1)[0]
              : `f${fresh++}`;
            const item = make(id);
            items[s].set(id, item);
            ups.push(item);
            continue;
          }
          const id = ids[Math.floor(next() * ids.length)];
          if (r < 0.45) {
            items[s].delete(id);
            gone[s].push(id);
            removed.push(id);
          } else if (r < 0.6) {
            // Only its height mode changes.
            const item = {
              ...items[s].get(id),
              height: heightModes[Math.floor(next() * heightModes.length)],
            };
            items[s].set(id, item);
            ups.push(item);
          } else {
            // Moved.
            const item = make(id);
            items[s].set(id, item);
            ups.push(item);
          }
        }
        // Removed is what is gone at the frame's end: a row updated and then
        // removed in the same frame is removed too.
        const dropped = [...new Set(removed)].filter((id) => !items[s].has(id));
        const written = ups.filter((item) => items[s].get(item.id) === item);
        if (dropped.length) {
          setsNew[s].remove(dropped);
          setsMain[s].remove(dropped);
        }
        if (written.length) {
          setsNew[s].upsert(written.map(copy));
          setsMain[s].upsert(written.map(copy));
        }
      }
      // One budget shared by the sets, as after a frame: small ones run the
      // surface samples (or every sample) out part way.
      const ends = next() < 0.3 ? 256 : Math.floor(next() * 40);
      const surface = next() < 0.3 ? 8 : Math.floor(next() * 6);
      const budgetNew = { ends, surface };
      const budgetMain = { ends, surface };
      for (let s = 0; s < specs.length; s++) {
        const gpu = scan.part.sets.get(specs[s].id).gpu;
        const ref = refs[s];
        assert.equal(main.part.sets.get(specs[s].id).gpu, ref.gpu);
        assert.equal(ref.gpu.set, ref.set);
        askedNew.length = 0;
        askedMain.length = 0;
        const changedNew = gpu.ground(budgetNew);
        const changedMain = mainGround(ref, budgetMain);
        const at = `seed ${seed} frame ${frame} set ${specs[s].id}`;
        assert.equal(changedNew, changedMain, `${at}: changed`);
        assert.deepEqual(budgetNew, budgetMain, `${at}: budget left`);
        assert.deepEqual(askedNew, askedMain, `${at}: ground asked`);
      }
      for (let s = 0; s < specs.length; s++) {
        const rowsNew = scan.part.sets.get(specs[s].id).gpu.set;
        const rowsMain = refs[s].set;
        const rowsAt = `seed ${seed} frame ${frame} ${specs[s].id}: rows`;
        assert.equal(rowsNew.count, items[s].size, rowsAt);
        assert.equal(rowsMain.count, items[s].size, rowsAt);
        for (const id of items[s].keys()) {
          const a = rowsNew.row(id);
          const b = rowsMain.row(id);
          const at = `seed ${seed} frame ${frame} ${specs[s].id} ${id}`;
          assert.equal(rowsNew.groundMode(a), rowsMain.groundMode(b), at);
          assert.deepEqual(
            rowsNew.groundHeights(a),
            rowsMain.groundHeights(b),
            at,
          );
        }
      }
    }
    for (const set of [...setsNew, ...setsMain]) set.dispose();
  }
});
