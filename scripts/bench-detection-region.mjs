/**
 * Detection at a region view (1,500 km over the US east coast, the camera
 * turning) over six layers as many as the globe has: aircraft on arcs over
 * the globe, military near the view, vessels the world over (some in view,
 * most still), satellites in low and high orbits gliding, fires and a few
 * storms. Each layer gives a detection source. Prints detection's own time
 * per frame (its modules' self time, from a CPU profile of the frames after
 * a warm-up), that of its sweeps (the paint's and the solve's, with what the
 * engine inlines in them) and of placing rows' records, and the functions
 * that cost most. With `HOT_LINES=<function>[,...]`, their hottest lines.
 *
 *   node scripts/bench-detection-region.mjs [frames] [top]
 */
import { Session } from 'node:inspector/promises';
import * as Cesium from 'cesium';
import { runScene } from '../src/testSupport/detectionGolden.mjs';

const frames = Number(process.argv[2] ?? 80);
const top = Number(process.argv[3] ?? 30);
const WARM = 20;
const T0 = Date.UTC(2026, 0, 1);

let seed = 17;
const random = () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};

/** Contacts of one layer, at `place(i)` = [lon, lat, h], with `fields`. */
function contacts(count, prefix, place, fields, motion) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const [lon, lat, h] = place(i);
    const truth = Cesium.Cartesian3.fromDegrees(lon, lat, h);
    const obj = {
      position: Cesium.Cartesian3.clone(truth),
      sourceId: `${prefix}-${i}`,
      id: `${prefix.toUpperCase()}${100 + i}`,
      metric: `${Math.floor(random() * 400)}`,
      type: 'AIR',
      headingDeg: Math.floor(random() * 360),
      altitudeM: h,
      _lon: lon,
      _lat: lat,
      _h: h,
      _vlon: 0,
      _vlat: 0,
      _truth: Cesium.Cartesian3.clone(truth),
      _pos: Cesium.Cartesian3.clone(truth),
      ...fields,
    };
    const seg = motion?.(obj, i);
    if (seg) obj._seg = seg;
    out.push(obj);
  }
  return out;
}

const arc = (obj, speedMps, trackDeg, turnRateDps) => ({
  kind: 'arc',
  fix: Cesium.Cartesian3.fromDegrees(obj._lon, obj._lat, obj._h),
  t0: T0,
  minDtS: -2,
  maxDtS: 30,
  speedMps,
  trackDeg,
  turnRateDps,
  climbMps: 0,
});
const lerp = (obj, dLon, dLat, ms) => ({
  kind: 'lerp',
  from: Cesium.Cartesian3.fromDegrees(obj._lon, obj._lat, obj._h),
  to: Cesium.Cartesian3.fromDegrees(obj._lon + dLon, obj._lat + dLat, obj._h),
  t0: T0,
  t1: T0 + ms,
});
const AIRCRAFT_ICON = Object.freeze({
  symPx: 20,
  trueSizeM: 60,
  curve: Object.freeze({
    near: 100_000,
    nearValue: 1.6,
    far: 20_000_000,
    farValue: 0.6,
  }),
});

const scene = {
  camera: { lon: -74, lat: 41, height: 1_500_000 },
  posed: true,
  density: 100,
  mode: 'DENSE',
  frames,
  dtMs: 16,
  build() {
    const flights = contacts(
      8_000,
      'f',
      (i) =>
        i % 4 === 0
          ? [-84 + random() * 20, 34 + random() * 14, 10_000]
          : [-180 + random() * 360, -60 + random() * 120, 10_000],
      {},
      (obj) =>
        arc(obj, 200 + random() * 300, random() * 360, (random() - 0.5) * 2),
    );
    for (const obj of flights) obj._icon = AIRCRAFT_ICON;
    const military = contacts(
      300,
      'm',
      () => [-84 + random() * 20, 34 + random() * 14, 8_000],
      { tier: 'military' },
      (obj) => arc(obj, 200 + random() * 300, random() * 360, 0),
    );
    for (const obj of military) obj._icon = AIRCRAFT_ICON;
    const vessels = contacts(
      20_000,
      'v',
      (i) =>
        i % 4 === 0
          ? [-77 + random() * 6, 36 + random() * 8, 0]
          : [-180 + random() * 360, -60 + random() * 120, 0],
      { type: 'SEA', metric: '12 kn' },
      (obj, i) =>
        i % 3 === 0
          ? null
          : lerp(obj, (random() - 0.5) * 0.01, (random() - 0.5) * 0.01, 60_000),
    );
    const satellites = contacts(
      3_161,
      's',
      (i) => [
        -180 + random() * 360,
        -70 + random() * 140,
        i % 6 === 5 ? 20_000_000 : 400_000 + random() * 1_000_000,
      ],
      { type: 'SAT' },
      (obj) =>
        lerp(obj, 0.05 + random() * 0.06, (random() - 0.5) * 0.04, 1_000),
    );
    const fires = contacts(
      25_000,
      'w',
      (i) =>
        i % 10 === 0
          ? [-84 + random() * 20, 34 + random() * 14, 0]
          : [-180 + random() * 360, -50 + random() * 110, 0],
      { type: 'FIRE', metric: '12 MW' },
    );
    const storms = contacts(
      6,
      'c',
      () => [-80 + random() * 20, 20 + random() * 20, 0],
      { type: 'STORM' },
    );
    return [
      { id: 'flights', port: true, objects: flights },
      { id: 'military', port: true, objects: military },
      { id: 'ais-live-vessels', port: true, objects: vessels },
      { id: 'satellites', port: true, objects: satellites },
      { id: 'wildfires', port: true, objects: fires },
      { id: 'cyclones', port: true, objects: storms },
    ];
  },
  step(f, world) {
    world.aim({
      lon: -74 + f * 0.02,
      lat: 41,
      height: 1_500_000,
      heading: f * 0.004,
    });
  },
};

const session = new Session();
session.connect();
await session.post('Profiler.enable');
await session.post('Profiler.setSamplingInterval', { interval: 100 });
let profile = null;
await runScene('region', {
  scene,
  variant: {
    beforeInit(ctx) {
      // As the layers keep their sources: written once (their segments
      // hold), then only made current; detection moves them.
      ctx.world.placePorts = false;
      ctx.world.portWritesOnce = true;
    },
    async afterFrame({ frame }) {
      if (frame === WARM - 1) await session.post('Profiler.start');
      if (frame === frames - 1)
        ({ profile } = await session.post('Profiler.stop'));
    },
  },
});
session.disconnect();
const measured = frames - WARM;
const byId = new Map(profile.nodes.map((n) => [n.id, n]));
const self = new Map();
let detectionMs = 0;
// The sweeps: the paint and the solve, with what the engine inlines in them.
let sweepMs = 0;
// A row's record placed where it was read.
let placeMs = 0;
for (let i = 0; i < profile.samples.length; i++) {
  const { functionName, url, lineNumber } = byId.get(
    profile.samples[i],
  ).callFrame;
  const file = url.split('/').pop();
  const ms = (profile.timeDeltas[i] ?? 0) / 1000;
  const key = `${functionName || '(anon)'} ${file}:${lineNumber + 1}`;
  self.set(key, (self.get(key) ?? 0) + ms);
  if (
    /^(detection[A-Za-z]*|labelArbiter|worldHierarchy|iconMotion|iconTrueSize|keyholeFade)\.js$/.test(
      file,
    )
  )
    detectionMs += ms;
  if (/^(_drawOverlay|_paintDetectionLane|_solveOverlay)$/.test(functionName))
    sweepMs += ms;
  if (/^(_placeRecord|_rowRecord)$/.test(functionName)) placeMs += ms;
}
console.log(
  `region, ${measured} frames: detection ${(detectionMs / measured).toFixed(2)} ms a frame (self time of its modules), its sweeps ${(sweepMs / measured).toFixed(2)} ms, placing records ${(placeMs / measured).toFixed(3)} ms`,
);
for (const [key, ms] of [...self].sort((a, b) => b[1] - a[1]).slice(0, top))
  console.log(`${(ms / measured).toFixed(3).padStart(8)}  ${key}`);

// With HOT_LINES=<function>[,<function>...]: its hottest lines (sampled ticks).
if (process.env.HOT_LINES) {
  const wanted = new Set(process.env.HOT_LINES.split(','));
  const lines = new Map();
  for (const node of profile.nodes) {
    if (!wanted.has(node.callFrame.functionName)) continue;
    for (const { line, ticks } of node.positionTicks ?? []) {
      const key = `${node.callFrame.functionName}:${line}`;
      lines.set(key, (lines.get(key) ?? 0) + ticks);
    }
  }
  for (const [key, ticks] of [...lines]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 40))
    console.log(`${String(ticks).padStart(7)}  ${key}`);
}
