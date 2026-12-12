// src/ui/cockpitOrbitalGeo.test.mjs — the orbital view's map overlay as
// data: outlines split at Natural Earth's seams, culled to the view and
// traced at screen resolution; callouts chosen for the scale and kept apart;
// and the land ahead on the ground track, from the bundled packs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadBundledJson } from '../data/bundledJson.js';
import { placePolygons, populatedPlaces } from '../data/placeBelow.js';
import { fromDegrees } from '../geo/ellipsoid.js';
import { pointInRing } from '../geoDistance.js';
import {
  readSensorOptics,
  unwarpScreenPixel,
  warpScenePixel,
} from '../styles/sensorWarp.js';
import {
  COARSE_MPP_M,
  FAR_MPP_M,
  LABEL_LIMIT,
  boundingCap,
  buildGeoPack,
  capInView,
  cityRankLimit,
  decimatePacked,
  facesEye,
  formatEta,
  geoViewOf,
  isSeamEdge,
  labelBox,
  labelPoint,
  landAt,
  landfallAhead,
  landfallLabel,
  ringPolylines,
  selectGeoLabels,
  traceGeoPaths,
} from './cockpitOrbitalGeo.js';

const WIDTH = 1280;
const HEIGHT = 720;

const optics = (style) =>
  readSensorOptics({
    [style]: { enabled: true, uniforms: { intensity: 1, distortion: 1 } },
  });

const norm = (v) => {
  const m = Math.hypot(v.x, v.y, v.z);
  return { x: v.x / m, y: v.y / m, z: v.z / m };
};
const cross = (a, b) => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;

/**
 * A pinhole camera straight down over a point, north up: its pose as the
 * camera port gives it and its projections as the query port does.
 */
function nadirCamera(lat, lon, heightM, fovy, { lookAway = false } = {}) {
  const eye = fromDegrees(lon, lat, heightM);
  const down = norm({ x: -eye.x, y: -eye.y, z: -eye.z });
  const direction = lookAway ? { x: -down.x, y: -down.y, z: -down.z } : down;
  const p = (lat * Math.PI) / 180;
  const l = (lon * Math.PI) / 180;
  const up = {
    x: -Math.sin(p) * Math.cos(l),
    y: -Math.sin(p) * Math.sin(l),
    z: Math.cos(p),
  };
  const right = norm(cross(direction, up));
  const aspect = WIDTH / HEIGHT;
  const tan = Math.tan(fovy / 2);
  const project = (point) => {
    const v = { x: point.x - eye.x, y: point.y - eye.y, z: point.z - eye.z };
    const z = dot(v, direction);
    if (z <= 0) return null;
    return {
      x: WIDTH / 2 + (dot(v, right) / z / (tan * aspect)) * (WIDTH / 2),
      y: HEIGHT / 2 - (dot(v, up) / z / tan) * (HEIGHT / 2),
    };
  };
  const projectMany = (source, out) => {
    for (let i = 0; i < source.length / 3; i += 1) {
      const s = project({
        x: source[i * 3],
        y: source[i * 3 + 1],
        z: source[i * 3 + 2],
      });
      out[i * 2] = s ? s.x : Number.NaN;
      out[i * 2 + 1] = s ? s.y : Number.NaN;
    }
  };
  const pose = { position: eye, direction, up, fovy, aspectRatio: aspect };
  return { pose, project, projectMany, view: geoViewOf(pose, WIDTH, HEIGHT) };
}

/** A sink that records the polylines traced into it. */
function recorder() {
  const lines = [];
  return {
    lines,
    moveTo(x, y) {
      lines.push([[x, y]]);
    },
    lineTo(x, y) {
      lines.at(-1).push([x, y]);
    },
  };
}

// The real packs, built once for the file.
const packPromise = (async () => {
  const [{ land, water }, places, regions] = await Promise.all([
    placePolygons(),
    populatedPlaces(),
    loadBundledJson(
      new URL('../data/local_data/natural_earth/regions.json', import.meta.url),
    ).then((pack) => pack.features),
  ]);
  return buildGeoPack({ land, water, places, regions });
})();

test('a ring is one closed polyline, or the runs between its seams', () => {
  const square = [
    [10, 10],
    [11, 10],
    [11, 11],
    [10, 11],
  ];
  assert.deepEqual(ringPolylines(square), [[...square, [10, 10]]]);
  // A part cut along the antimeridian: its edge on 180 is not a coast.
  const cut = [
    [178, 60],
    [180, 60],
    [180, 62],
    [178, 62],
  ];
  const lines = ringPolylines(cut);
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0], [
    [180, 62],
    [178, 62],
    [178, 60],
    [180, 60],
  ]);
  for (const line of lines)
    for (let i = 1; i < line.length; i += 1)
      assert.equal(isSeamEdge(line[i - 1], line[i]), false);
  // Antarctica closes along the pole.
  assert.equal(isSeamEdge([-180, -90], [180, -90]), true);
  assert.equal(isSeamEdge([179.9, 10], [-179.9, 10]), false, 'a real crossing');
});

test('the coarse copy keeps both ends, and the cap holds every point', () => {
  const points = [];
  for (let i = 0; i <= 100; i += 1) {
    const p = fromDegrees(40 + i * 0.05, 10 + Math.sin(i / 7));
    points.push(p.x, p.y, p.z);
  }
  const positions = Float64Array.from(points);
  const coarse = decimatePacked(positions, 20_000);
  assert.ok(coarse.length < positions.length / 2, 'fewer points');
  assert.deepEqual([...coarse.slice(0, 3)], [...positions.slice(0, 3)]);
  assert.deepEqual([...coarse.slice(-3)], [...positions.slice(-3)]);
  const cap = boundingCap(positions);
  for (let i = 0; i < positions.length / 3; i += 1) {
    const p = norm({
      x: positions[i * 3],
      y: positions[i * 3 + 1],
      z: positions[i * 3 + 2],
    });
    assert.ok(Math.acos(Math.min(1, dot(p, cap))) <= cap.radius + 1e-9);
  }
});

test('a name sits inside its outline, even a crescent or one across 180°', () => {
  // A C open to the east: its centroid is in the gap.
  const crescent = [
    [0, 0],
    [10, 0],
    [10, 2],
    [2, 2],
    [2, 8],
    [10, 8],
    [10, 10],
    [0, 10],
  ];
  const point = labelPoint(crescent);
  assert.ok(pointInRing(crescent, point.lat, point.lon), JSON.stringify(point));
  const across = [
    [178, -18],
    [-178, -18],
    [-178, -16],
    [178, -16],
  ];
  const middle = labelPoint(across);
  assert.ok(
    Math.abs(Math.abs(middle.lon) - 180) < 0.01,
    JSON.stringify(middle),
  );
  assert.ok(middle.lat > -18 && middle.lat < -16);
});

test('the view culls by the cone and the horizon', () => {
  const { view } = nadirCamera(11, 50, 500_000, 1);
  const under = norm(fromDegrees(50, 11));
  const far = norm(fromDegrees(-130, -11));
  assert.equal(capInView({ ...under, radius: 0.001 }, view), true);
  assert.equal(capInView({ ...far, radius: 0.01 }, view), false, 'other side');
  const beside = norm(fromDegrees(80, 11));
  assert.equal(
    capInView({ ...beside, radius: 0.01 }, view),
    false,
    'off the cone',
  );
  const ground = fromDegrees(50, 11);
  assert.equal(facesEye(ground.x, ground.y, ground.z, view), true);
  const behind = fromDegrees(-130, -11);
  assert.equal(facesEye(behind.x, behind.y, behind.z, view), false);
  assert.equal(geoViewOf(null, WIDTH, HEIGHT), null);
  assert.equal(geoViewOf(nadirCamera(0, 0, 500_000, 1).pose, 0, HEIGHT), null);
});

test('outlines in view are traced, and nothing over the horizon', async () => {
  const pack = await packPromise;
  // Over the Horn of Africa from a low orbit: Somalia's and Yemen's coasts.
  const low = nadirCamera(11, 50, 500_000, 1);
  const sink = recorder();
  const stats = traceGeoPaths(pack, low.view, low.projectMany, sink);
  assert.ok(stats.segments > 50, `segments ${stats.segments}`);
  assert.ok(stats.paths < pack.paths.length / 20, `culled to ${stats.paths}`);
  assert.ok(sink.lines.some((line) => line.length > 3));
  for (const line of sink.lines)
    for (const [x, y] of line)
      assert.ok(x > -WIDTH && x < 2 * WIDTH && y > -HEIGHT && y < 2 * HEIGHT);
  // Every vertex is at least a fraction of a pixel from the one before.
  for (const line of sink.lines)
    for (let i = 1; i < line.length - 1; i += 1)
      assert.ok(
        Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]) >=
          1,
      );
  // Looking at the sky, nothing.
  const sky = nadirCamera(11, 50, 500_000, 1, { lookAway: true });
  const none = recorder();
  assert.equal(
    traceGeoPaths(pack, sky.view, sky.projectMany, none).segments,
    0,
  );
  // The whole disc from geostationary orbit: only the near side, from the
  // far copy, in a bounded number of points.
  const geo = nadirCamera(0, 50, 35_786_000, 0.33);
  assert.ok(geo.view.mppM > FAR_MPP_M);
  const disc = recorder();
  const discStats = traceGeoPaths(pack, geo.view, geo.projectMany, disc, {
    offsetX: 10,
    offsetY: 20,
  });
  assert.ok(discStats.points < 15_000, `points ${discStats.points}`);
  const americas = fromDegrees(-100, 40);
  assert.equal(facesEye(americas.x, americas.y, americas.z, geo.view), false);
  const middle = disc.lines.flat();
  assert.ok(middle.every(([x, y]) => x >= 10 - WIDTH && y >= 20 - HEIGHT));
});

test('long crossing borders are clipped, sampled and then bent through the NVG and CRT lenses', () => {
  const { view } = nadirCamera(0, 0, 500_000, 1);
  const { x, y, z } = fromDegrees(0, 0);
  const positions = Float64Array.of(x, y, z, x, y, z);
  const pack = { paths: [{ positions, cap: boundingCap(positions) }] };
  const project = (_, out) => out.set([-1e6, 180, 1e6, 180]);
  for (const style of ['surveillance', 'retro', 'thermal']) {
    const sensor = optics(style);
    const sink = recorder();
    const stats = traceGeoPaths(pack, view, project, sink, {
      sensor,
      offsetX: 7,
      offsetY: -9,
    });
    assert.equal(sink.lines.length, 1);
    const [line] = sink.lines;
    if (!sensor.warp) {
      assert.equal(
        stats.segments,
        1,
        'the FLIR aperture alone does not subdivide',
      );
      assert.deepEqual(line, [
        [5, 171],
        [WIDTH + 9, 171],
      ]);
      continue;
    }
    const steps = Math.ceil(WIDTH / 28);
    assert.equal(stats.segments, steps, 'only the clipped length counts');
    assert.equal(line.length, steps + 1);
    for (let i = 0; i <= steps; i++) {
      const point = warpScenePixel(
        { x: (WIDTH * i) / steps, y: 180 },
        WIDTH,
        HEIGHT,
        sensor.k1,
        sensor.k2,
      );
      assert.ok(Math.abs(line[i][0] - (point.x + 7)) < 1e-6);
      assert.ok(Math.abs(line[i][1] - (point.y - 9)) < 1e-6);
    }
    assert.ok(
      line[0][1] - line[steps / 2][1] > 10,
      'the off-axis border bows away from its chord',
    );
  }
  const wide = recorder();
  traceGeoPaths(pack, { ...view, widthPx: 65_536 }, project, wide, {
    sensor: optics('retro'),
  });
  assert.ok(
    wide.lines[0].length <= 129,
    'one segment has bounded work at any viewport size',
  );
});

test('a frame in view stays well inside a millisecond of tracing', async (t) => {
  const pack = await packPromise;
  const low = nadirCamera(11, 50, 500_000, 1);
  const sink = { moveTo() {}, lineTo() {} };
  const scratch = { out: new Float32Array(0) };
  for (const sensor of [null, optics('surveillance')]) {
    const options = { scratch, sensor };
    for (let i = 0; i < 50; i += 1)
      traceGeoPaths(pack, low.view, low.projectMany, sink, options);
    const start = performance.now();
    for (let i = 0; i < 200; i += 1)
      traceGeoPaths(pack, low.view, low.projectMany, sink, options);
    const ms = (performance.now() - start) / 200;
    t.diagnostic(
      `${sensor?.style ?? 'optical'} trace ${ms.toFixed(3)} ms a frame (JS projection)`,
    );
    // Generous for a loaded CI runner: the point is the culling, not the clock.
    assert.ok(ms < 8, `${ms} ms`);
  }
  assert.ok(COARSE_MPP_M < FAR_MPP_M);
});

test('callouts fit the scale, stay apart and keep off the nadir cross', async () => {
  const pack = await packPromise;
  const low = nadirCamera(11, 50, 500_000, 1);
  const keepOut = { x: WIDTH / 2, y: HEIGHT / 2, r: 28 };
  const chosen = selectGeoLabels(pack, low.view, low.project, { keepOut });
  const names = chosen.map(({ label }) => label.name);
  assert.ok(names.includes('Socotra'), names.join());
  assert.ok(names.includes('Gulf of Aden'), names.join());
  assert.ok(chosen.length <= LABEL_LIMIT);
  const boxes = chosen.map(({ label, x, y }) =>
    labelBox(label.kind, label.name, x, y),
  );
  for (let i = 0; i < boxes.length; i += 1)
    for (let j = i + 1; j < boxes.length; j += 1) {
      const [a, b] = [boxes[i], boxes[j]];
      assert.ok(
        a.right <= b.left ||
          b.right <= a.left ||
          a.bottom <= b.top ||
          b.bottom <= a.top,
        `${names[i]} overlaps ${names[j]}`,
      );
    }
  for (const { x, y } of chosen)
    assert.ok(Math.hypot(x - keepOut.x, y - keepOut.y) >= keepOut.r);
  // Countries first, then seas, islands and cities.
  const order = ['landfall', 'country', 'sea', 'island', 'city'];
  const ranks = chosen.map(({ label }) => order.indexOf(label.kind));
  assert.deepEqual(
    ranks,
    [...ranks].sort((a, b) => a - b),
  );
  // From geostationary orbit, countries only, never a city.
  const geo = nadirCamera(0, 50, 35_786_000, 0.33);
  const disc = selectGeoLabels(pack, geo.view, geo.project);
  assert.ok(disc.length > 0);
  assert.ok(disc.every(({ label }) => label.kind === 'country'));
  // The land ahead comes first, wherever it is.
  const ahead = landfallLabel({ lat: 11.5, lon: 51.0 }, 'LAND AHEAD');
  const withAhead = selectGeoLabels(pack, low.view, low.project, {
    extra: [ahead],
  });
  assert.equal(withAhead[0].label.kind, 'landfall');
  assert.equal(withAhead[0].label.name, 'LAND AHEAD');
});

test('country names collide with each other and HUD chrome at their warped, localized positions', () => {
  const { view } = nadirCamera(0, 0, 500_000, 1);
  const first = {
    ...fromDegrees(0, 0),
    kind: 'country',
    sizeKm: 150,
    name: 'Boundary',
  };
  const second = { ...first, sizeKm: 140, name: 'Neighbor' };
  const pack = { labels: [first, second] };
  const raw = Object.freeze({ x: 150, y: 220 });
  const project = (label) => (label === first ? raw : { x: 260, y: raw.y });
  assert.equal(selectGeoLabels(pack, view, project).length, 2);
  const sensor = optics('retro');
  const selected = selectGeoLabels(pack, view, project, { sensor });
  const { x, y } = warpScenePixel(
    { ...raw },
    WIDTH,
    HEIGHT,
    sensor.k1,
    sensor.k2,
  );
  assert.deepEqual(selected, [{ label: first, x, y }]);

  // A panel just beyond the English name still covers the longer translation.
  const excludeRects = [
    { left: x + 60, right: x + 90, top: y - 5, bottom: y + 5 },
  ];
  const one = { labels: [first] };
  assert.equal(
    selectGeoLabels(one, view, project, { sensor, excludeRects }).length,
    1,
  );
  assert.equal(
    selectGeoLabels(one, view, project, {
      sensor,
      excludeRects,
      textOf: () => 'Longer country name',
    }).length,
    0,
  );
  assert.equal(
    selectGeoLabels(one, view, () => ({ x: -20, y: HEIGHT / 2 }), { sensor })
      .length,
    0,
    'a point outside the source texture cannot warp into the picture',
  );
});

test('NVG and FLIR admit only anchors and complete upright label boxes inside their tube', () => {
  const { view } = nadirCamera(0, 0, 500_000, 1);
  const country = {
    ...fromDegrees(0, 0),
    kind: 'country',
    sizeKm: 200,
    name: 'I',
  };
  for (const style of ['surveillance', 'thermal']) {
    const sensor = optics(style);
    const selectAt = (label, x, y) => {
      const raw = unwarpScreenPixel(
        { x, y },
        WIDTH,
        HEIGHT,
        sensor.k1,
        sensor.k2,
      );
      return selectGeoLabels({ labels: [label] }, view, () => raw, { sensor })
        .length;
    };
    assert.equal(selectAt(country, 1060, 360), 1);
    assert.equal(
      selectAt(country, 1063, 360),
      0,
      'anchor outside 1.17, even though its short name fits',
    );
    const long = { ...country, name: 'An elongated name' };
    assert.equal(selectAt(long, 270, 200), 0, 'upper left corner crosses 1.31');
    assert.equal(
      selectAt(long, 1010, 520),
      0,
      'lower right corner crosses 1.31',
    );
    assert.equal(selectAt(long, 640, 440), 1);
  }
});

test('city and landfall boxes include their offset markers and text', () => {
  const city = labelBox('city', 'City', 100, 100);
  assert.ok(city.left <= 97 && city.right >= 108 + 4 * 10.5 * 0.76);
  const landfall = labelBox('landfall', 'Land ahead', 100, 100);
  assert.ok(landfall.top <= 93 && landfall.bottom >= 108 + 10.5);
  assert.ok(
    labelBox('country', 'Country', 100, 100, true).right <
      labelBox('country', 'Country', 100, 100).right,
  );
});

test('city callouts thin out as the ground scale grows', () => {
  const scales = [100, 300, 800, 2_000, 5_000, 10_000];
  const ranks = scales.map(cityRankLimit);
  assert.deepEqual(
    ranks,
    [...ranks].sort((a, b) => b - a),
  );
  assert.equal(cityRankLimit(10_000), -1);
});

test('the land below: countries, islands, and across the antimeridian', async () => {
  const pack = await packPromise;
  assert.deepEqual(landAt(pack, 12.5, 53.9), {
    name: 'Yemen',
    countryCode: 'YE',
    island: 'Socotra',
  });
  assert.equal(landAt(pack, 15, 65), null, 'the Arabian Sea');
  assert.equal(landAt(pack, 66, -175)?.countryCode, 'RU', 'Chukotka');
  assert.equal(landAt(pack, 66, 175)?.countryCode, 'RU');
  assert.equal(landAt(pack, -80, 0)?.name, 'Antarctica');
});

test('over the Arabian Sea the track looks ahead to Somalia or Socotra', async () => {
  const pack = await packPromise;
  const subject = { altitudeM: 500_000, velocityMps: 7_600, bearingDeg: 270 };
  const somalia = landfallAhead(pack, {
    ...subject,
    latitude: 11,
    longitude: 60,
  });
  assert.equal(somalia.countryCode, 'SO');
  assert.ok(
    somalia.distanceKm > 900 && somalia.distanceKm < 1_050,
    `${somalia.distanceKm}`,
  );
  // About 7.0 km/s over the ground.
  assert.ok(Math.abs(somalia.distanceKm / somalia.etaS - 7.05) < 0.1);
  assert.ok(
    landAt(pack, somalia.lat, somalia.lon),
    'the coast point is on land',
  );
  const socotra = landfallAhead(pack, {
    ...subject,
    latitude: 12.5,
    longitude: 60,
  });
  assert.equal(socotra.island, 'Socotra');
  assert.equal(socotra.countryCode, 'YE');
  // Over land, out of range, or without a track: nothing.
  assert.equal(
    landfallAhead(pack, { ...subject, latitude: 5, longitude: 45 }),
    null,
  );
  assert.equal(
    landfallAhead(pack, {
      ...subject,
      latitude: -20,
      longitude: -100,
      bearingDeg: 90,
    }),
    null,
  );
  assert.equal(
    landfallAhead(pack, {
      ...subject,
      latitude: 11,
      longitude: 60,
      bearingDeg: Number.NaN,
    }),
    null,
  );
  // No ground speed: a distance and no countdown.
  const still = landfallAhead(pack, {
    latitude: 11,
    longitude: 60,
    bearingDeg: 270,
  });
  assert.equal(still.etaS, null);
});

test('a countdown reads T−M:SS, with hours when it runs that long', () => {
  assert.equal(formatEta(55), 'T−0:55');
  assert.equal(formatEta(137.4), 'T−2:17');
  assert.equal(formatEta(3_725), 'T−1:02:05');
  assert.equal(formatEta(Number.NaN), '');
  assert.equal(formatEta(-1), '');
});
