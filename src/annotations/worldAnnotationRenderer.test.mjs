// The world renderer draws each mark through the draw port, in sets of its
// own: a hidden mark has its sets hidden on sync and shown again; a fading
// mark takes its new colours in place; every kind draws what it drew as
// entities, draped and clamped to terrain and tiles alike.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bindRenderer } from '../render/rendererOf.js';
import { fakeDrawPort } from '../testSupport/fakeDrawPort.mjs';
import { createWorldAnnotationRenderer } from './worldAnnotationRenderer.js';
import { updateFrameNow } from '../renderGovernor.js';
import { reachPolygons } from '../data/reachArea.js';

/**
 * A viewer with a fake draw port, frame and query bound; `emit()` runs the
 * frame's postRender listeners.
 */
function viewer(t, { heights = () => null } = {}) {
  const draw = fakeDrawPort();
  const frames = new Set();
  const v = { requests: 0 };
  const frame = {
    on(phase, cb) {
      if (phase !== 'postRender') return () => {};
      frames.add(cb);
      return () => frames.delete(cb);
    },
    requestRender() {
      v.requests += 1;
    },
  };
  const query = { sampleHeightNow: (point) => heights(point) };
  const unbind = bindRenderer(v, { draw, frame, query });
  t.after(unbind);
  return {
    v,
    draw,
    frames,
    emit: () => [...frames].forEach((cb) => cb()),
  };
}

const marks = () => [
  {
    id: 'route',
    type: 'route',
    color: 'amber',
    alpha: 1,
    anchor: { lat: 0, lon: 0 },
    path: [
      { lat: 0, lon: 0 },
      { lat: 0.01, lon: 0.01 },
    ],
  },
  {
    id: 'area',
    type: 'area',
    color: 'green',
    alpha: 1,
    anchor: { lat: 0.005, lon: 0.005 },
    ring: [
      [0, 0],
      [0.01, 0],
      [0.01, 0.01],
      [0, 0],
    ],
  },
];

/** The live sets a mark draws into. */
const setsOf = (draw, anno) =>
  [...draw.sets.values()].filter(
    (record) =>
      !record.disposed && record.spec.id.startsWith(`${anno._draw.prefix}:`),
  );

test('each mark draws in sets of its own; a hidden one has them hidden on sync, and back when shown', (t) => {
  const { v, draw } = viewer(t);
  const renderer = createWorldAnnotationRenderer(v);
  const [route, area] = marks();
  const other = {
    ...area,
    id: 'other',
    anchor: { lat: 0.025, lon: 0.025 },
    ring: [
      [0.02, 0.02],
      [0.03, 0.02],
      [0.03, 0.03],
      [0.02, 0.02],
    ],
  };
  for (const anno of [route, area, other]) renderer.add(anno);
  for (const anno of [route, area, other])
    assert.ok(setsOf(draw, anno).length > 0, anno.id);
  const shown = (anno) => setsOf(draw, anno).map((record) => record.show);

  route.hidden = true;
  area.hidden = true;
  renderer.sync();
  assert.ok(
    shown(route).every((show) => show === false),
    'the line is off',
  );
  assert.ok(
    shown(area).every((show) => show === false),
    'the area is off',
  );
  assert.ok(
    shown(other).every((show) => show === true),
    'a visible mark stays',
  );

  route.hidden = false;
  renderer.sync();
  assert.ok(
    shown(route).every((show) => show === true),
    'the line is back',
  );
  const areaSets = setsOf(draw, area);
  renderer.remove(area);
  assert.ok(
    areaSets.every((record) => record.disposed),
    'a removed mark lets its sets go',
  );
  renderer.sync();
  renderer.destroy();
  assert.equal(
    [...draw.sets.values()].filter((record) => !record.disposed).length,
    0,
  );
});

test("a route's dashes flow at the render governor's last update frame", (t) => {
  const { v, draw } = viewer(t);
  const renderer = createWorldAnnotationRenderer(v);
  const [route] = marks();
  renderer.add(route);
  const lines = setsOf(draw, route).find((record) => record.kind === 'lines');
  assert.equal(typeof lines.spec.flowClock, 'function');
  assert.ok(
    Number.isNaN(lines.spec.flowClock()),
    "no governor: the renderer's own clock",
  );
  assert.ok(Number.isNaN(updateFrameNow('annotations')));
});

test('a fading or selected mark takes its new colours in place without pulsing', (t) => {
  const { v, draw } = viewer(t);
  const renderer = createWorldAnnotationRenderer(v);
  const [route, area] = marks();
  renderer.add(route);
  renderer.add(area);
  const routeCore = () => setsOf(draw, route)[0].items.get('route');
  const routeCasing = () => setsOf(draw, route)[0].items.get('route-casing');
  const fill = () =>
    setsOf(draw, area)
      .find((r) => r.kind === 'shapes')
      .items.get('fill:0');
  const core = () =>
    setsOf(draw, area)
      .find((r) => r.kind === 'lines')
      .items.get('outline:0:0');
  assert.ok(Math.abs(routeCore().style.color[3] - 0.94) < 1e-9);
  assert.ok(Math.abs(routeCasing().style.color[3] - 0.5) < 1e-9);
  assert.ok(Math.abs(fill().fill[3] - 0.08) < 1e-9);
  assert.equal(fill().animate, undefined, 'calm static fill (no pulse)');
  assert.equal(core().widthPx, 2.25);
  route.alpha = 0.5;
  area.alpha = 0.5;
  area.selected = true;
  renderer.sync();
  assert.ok(Math.abs(routeCore().style.color[3] - 0.47) < 1e-9, 'fading');
  assert.ok(
    Math.abs(fill().fill[3] - 0.07) < 1e-9,
    'selected fill elevates to 0.14 * alpha',
  );
  assert.equal(core().widthPx, 3.25, 'selected core widens to 3.25px');
  route.alpha = 0;
  renderer.sync();
  assert.equal(routeCore().style.color[3], 0, 'faded out: nothing painted');
  renderer.destroy();
});

test('every kind draws draped, unpickable, and cased without glow or pulse', (t) => {
  const { v, draw } = viewer(t);
  const renderer = createWorldAnnotationRenderer(v);
  const [route, area] = marks();
  const synth = { ...area, id: 'synth', synthesized: true };
  for (const anno of [route, area, synth]) renderer.add(anno);
  const items = (anno, kind) => [
    ...(setsOf(draw, anno)
      .find((r) => r.kind === kind)
      ?.items.values() ?? []),
  ];
  for (const record of [...draw.sets.values()]) {
    assert.equal(record.spec.clampTo, 'both');
    assert.equal(
      record.spec.pickable,
      false,
      'world annotation primitives never swallow entity or click-away surface picks',
    );
  }

  const routeLines = items(route, 'lines');
  const casing = routeLines.find((l) => l.id === 'route-casing');
  const flow = routeLines.find((l) => l.id === 'route');
  assert.equal(casing.mode, 'draped');
  assert.equal(casing.widthPx, 5.5);
  assert.equal(flow.mode, 'draped');
  assert.equal(flow.widthPx, 3.5);
  assert.deepEqual(
    { ...flow.style, color: undefined },
    { kind: 'flow', color: undefined, repeat: 40, duty: 0.62, speed: 0.25 },
  );

  const [areaFill] = items(area, 'shapes');
  assert.equal(areaFill.height, 'clampGround');
  assert.equal(areaFill.animate, undefined);
  const areaLines = items(area, 'lines');
  const areaCasing = areaLines.find((l) => l.id === 'casing:0:0');
  const areaCore = areaLines.find((l) => l.id === 'outline:0:0');
  assert.deepEqual([areaCasing.widthPx, areaCasing.style.kind], [4.5, 'solid']);
  assert.deepEqual([areaCore.widthPx, areaCore.style.kind], [2.25, 'solid']);

  // A drawn line that asks to be dashed (a pass's in-view stretch): thicker,
  // cased, dashed.
  const dashedRoute = {
    ...route,
    id: 'dashed-route',
    manual: true,
    dashed: true,
  };
  renderer.add(dashedRoute);
  const dashedLines = items(dashedRoute, 'lines');
  const dashedCasing = dashedLines.find((l) => l.id === 'route-casing');
  const dashedCore = dashedLines.find((l) => l.id === 'route');
  assert.deepEqual(
    [dashedCasing.widthPx, dashedCasing.style.kind],
    [6, 'solid'],
  );
  assert.deepEqual(
    [dashedCore.widthPx, dashedCore.style.kind, dashedCore.style.length],
    [4, 'dash', 16],
  );

  const synthCore = items(synth, 'lines').find((l) => l.id === 'outline:0:0');
  assert.deepEqual(
    [synthCore.style.kind, synthCore.style.length],
    ['dash', 14],
  );
  assert.ok(
    Math.abs(items(synth, 'shapes')[0].fill[3] - 0.04) < 1e-9,
    'an approximate area is fainter',
  );
  renderer.destroy();
});

test('a building waits for its ground probes, then draws a calm translucent column, crisp cage and cased base', async (t) => {
  const { v, draw, emit, frames } = viewer(t, { heights: () => 150 });
  const renderer = createWorldAnnotationRenderer(v);
  const ring = [
    [0, 0],
    [0.001, 0],
    [0.001, 0.001],
    [0, 0.001],
    [0, 0],
  ];
  const anno = {
    id: 'b',
    type: 'area',
    color: 'amber',
    alpha: 1,
    footprintKind: 'building',
    buildingHeight: 40,
    anchor: { lon: 0.0005, lat: 0.0005, height: 200 },
    ring,
  };
  const done = renderer.add(anno);
  assert.equal(frames.size, 1, 'probing on the frames');
  assert.equal(
    setsOf(draw, anno).length,
    0,
    'nothing until its ground is known',
  );
  for (let i = 0; i < 8; i++) emit();
  assert.equal((await done).status, 'installed');
  assert.equal(frames.size, 0, 'done probing');
  const shapes = [
    ...setsOf(draw, anno)
      .find((r) => r.kind === 'shapes')
      .items.values(),
  ];
  const volume = shapes.find((s) => s.id === 'volume:0');
  assert.equal(volume.extrudeHeight, 150 + 40 + 10);
  assert.equal(volume.geometry.rings[0][0].height, 147);
  assert.equal(volume.height, 'absolute');
  const cage = shapes.find((s) => s.id === 'cage:0');
  assert.equal(cage.outlineOnly, true);
  assert.ok(cage.geometry.rings[0].length <= 14);
  const baseLines = [
    ...setsOf(draw, anno)
      .find((r) => r.kind === 'lines')
      .items.values(),
  ];
  const base = baseLines.find((l) => l.id === 'base:0:0');
  const baseCasing = baseLines.find((l) => l.id === 'base-casing:0:0');
  assert.deepEqual(
    [base.mode, base.widthPx, base.style.kind],
    ['draped', 2.5, 'solid'],
  );
  assert.deepEqual(
    [baseCasing.mode, baseCasing.widthPx, baseCasing.style.kind],
    ['draped', 4.5, 'solid'],
  );
  renderer.destroy();
});

test('each kind paints the unified tactical alphas at full alpha', (t) => {
  const { v, draw } = viewer(t, { heights: () => 150 });
  const renderer = createWorldAnnotationRenderer(v);
  const [route, area] = marks();
  const synth = { ...area, id: 'synth', synthesized: true };
  const ring = Array.from({ length: 40 }, (_, i) => [
    0.0005 + 0.0004 * Math.cos((i / 40) * 2 * Math.PI),
    0.0005 + 0.0004 * Math.sin((i / 40) * 2 * Math.PI),
  ]);
  const building = {
    id: 'b',
    type: 'area',
    color: 'amber',
    alpha: 1,
    footprintKind: 'building',
    buildingHeight: 40,
    anchor: { lon: 0.0005, lat: 0.0005, height: 200 },
    ring,
  };
  for (const anno of [route, area, synth]) renderer.add(anno);
  renderer.add(building, { sampledGroundHeight: 150 });
  const items = (anno, kind) => [
    ...(setsOf(draw, anno)
      .find((r) => r.kind === kind)
      ?.items.values() ?? []),
  ];
  const alpha = (c) => Math.round(c[3] * 1000) / 1000;
  assert.equal(
    alpha(items(route, 'lines').find((l) => l.id === 'route').style.color),
    0.94,
  );
  assert.equal(
    alpha(items(area, 'lines').find((l) => l.id === 'outline:0:0').style.color),
    0.92,
  );
  assert.equal(
    alpha(
      items(synth, 'lines').find((l) => l.id === 'outline:0:0').style.color,
    ),
    0.85,
  );
  const [volume, cage] = items(building, 'shapes');
  assert.equal(alpha(volume.fill), 0.14);
  assert.equal(alpha(cage.outline), 0.32);
  assert.equal(cage.animate, undefined, 'calm static cage without pulse');
  assert.equal(cage.geometry.rings[0].length, 14, 'decimated to 14');
  assert.equal(
    alpha(
      items(building, 'lines').find((l) => l.id === 'base:0:0').style.color,
    ),
    0.9,
  );
  renderer.destroy();
});

test('a mark removed and added again draws afresh; two renderers on one viewer keep apart', (t) => {
  const { v, draw } = viewer(t);
  const first = createWorldAnnotationRenderer(v);
  const second = createWorldAnnotationRenderer(v);
  const [route, area] = marks();
  first.add(route);
  const prefix = route._draw.prefix;
  first.remove(route);
  assert.doesNotThrow(() => first.add(route));
  assert.notEqual(route._draw.prefix, prefix, 'fresh sets');
  assert.doesNotThrow(() => second.add(area));
  assert.ok(
    !area._draw.prefix.startsWith(
      route._draw.prefix.split(':').slice(0, 2).join(':') + ':',
    ),
  );
  // Added again as another kind, its old sets go.
  const kinds = () =>
    setsOf(draw, route)
      .map((r) => r.kind)
      .sort();
  assert.deepEqual(kinds(), ['lines']);
  Object.assign(route, {
    type: 'area',
    path: undefined,
    ring: [
      [0, 0],
      [0.01, 0],
      [0.01, 0.01],
      [0, 0],
    ],
  });
  first.add(route);
  assert.deepEqual(kinds(), ['lines', 'shapes']);
  assert.doesNotThrow(() => first.remove(null));
  first.destroy();
  second.destroy();
  assert.equal(route._draw, null);
  first.add(route);
  assert.equal(route._draw, null, 'a destroyed renderer draws nothing more');
  assert.equal([...draw.sets.values()].filter((r) => !r.disposed).length, 0);
});

test('sync updates existing directional route flow speed when reduced-motion preference changes', (t) => {
  let reduced = false;
  const prevWindow = globalThis.window;
  globalThis.window = {
    matchMedia: (q) => ({
      matches: q === '(prefers-reduced-motion: reduce)' && reduced,
    }),
  };
  t.after(() => {
    globalThis.window = prevWindow;
  });
  const { v, draw } = viewer(t);
  const renderer = createWorldAnnotationRenderer(v);
  const [route] = marks();
  renderer.add(route);
  const speedOf = () =>
    setsOf(draw, route)
      .find((r) => r.kind === 'lines')
      .items.get('route').style.speed;
  assert.equal(speedOf(), 0.25);

  reduced = true;
  renderer.sync();
  assert.equal(speedOf(), 0, 'enabling reduced motion stops flow in place');

  reduced = false;
  renderer.sync();
  assert.equal(speedOf(), 0.25, 'disabling reduced motion resumes flow');
  renderer.destroy();
});

test('a flight-time area over the date line is one dashed circle', (t) => {
  const { v, draw } = viewer(t);
  const renderer = createWorldAnnotationRenderer(v);
  const reach = {
    place: 'Nadi',
    lat: -17.8,
    lon: 177.4,
    minutes: 60,
    by: 'jetliner',
  };
  const polygons = reachPolygons(reach);
  assert.equal(polygons.length, 2);
  const anno = {
    ...marks()[1],
    synthesized: true,
    reach,
    ring: polygons[0][0],
    polygons,
  };
  renderer.add(anno);
  const items = (kind) =>
    setsOf(draw, anno)
      .filter((r) => r.kind === kind)
      .flatMap((r) => [...r.items.values()]);
  assert.equal(items('shapes').length, 1, 'one fill');
  const lines = items('lines');
  assert.equal(new Set(lines.map((l) => l.positions.length)).size, 1);
  assert.ok(
    lines.some((l) => l.style?.kind === 'dash'),
    'dashed',
  );
  assert.ok(lines.length <= 2, 'one outline and its casing');
});
