import test from 'node:test';
import assert from 'node:assert/strict';
import { orbitalDestination } from '../cockpitOrbital.js';
import { sunAboveHorizon } from '../cockpitSwath.js';
import { sunPositionFixed } from '../geo/celestial.js';
import { toLonLatH } from '../geo/ellipsoid.js';
import { bindFakeDraw } from '../testSupport/fakeDrawPort.mjs';
import {
  SWATH_MIN_REBUILD_MS,
  SWATH_REDRAW_MS,
  SWATH_STEP_MS,
  SWATH_WINDOW_MS,
  currentOrbitalBands,
  startOrbitalSwath,
  stopOrbitalSwath,
  tickOrbitalSwath,
} from './cockpitOrbitalSwath.js';

const SET_IDS = [
  'cockpit-swath-fill',
  'cockpit-reach-fill',
  'cockpit-swath-edge',
  'cockpit-reach-edge',
];

// Noon UTC at the March equinox: the Sun over 0°, the dusk terminator
// near 90°E.
const START_MS = Date.UTC(2026, 2, 20, 12);

const SENTINEL_2 = Object.freeze({
  id: 'sentinel-2',
  type: 'multispectral',
  imagingMode: 'continuous_pushbroom',
  modes: [{ swathKm: 290 }],
  narrowestSwathKm: 290,
  maxOffNadirDeg: null,
  tasked: false,
  needsDaylight: true,
});
const WORLDVIEW_3 = Object.freeze({
  id: 'worldview-3',
  type: 'multispectral',
  imagingMode: 'tasked_agile',
  modes: [{ swathKm: 13.1 }],
  narrowestSwathKm: 13.1,
  maxOffNadirDeg: 45,
  tasked: true,
  needsDaylight: true,
});
const SENTINEL_1 = Object.freeze({
  id: 'sentinel-1',
  type: 'SAR',
  imagingMode: 'side_looking_sar',
  modes: [{ swathKm: 80 }, { swathKm: 250, incidenceDeg: [29.1, 46] }],
  narrowestSwathKm: 80,
  standardMode: 1,
  lookSide: 'right',
  usualLookSide: null,
  incidenceDeg: [18.3, 47],
  maxOffNadirDeg: 41.3,
  tasked: false,
  needsDaylight: false,
});
const GOES = Object.freeze({
  id: 'goes-abi',
  type: 'multispectral',
  imagingMode: 'geostationary',
  modes: [{ swathKm: 1000 }],
  narrowestSwathKm: 1000,
  tasked: false,
  needsDaylight: false,
});

/** A subject over (lat, lon) at `atMs`, heading `bearingDeg`. */
function subject(sensor, overrides = {}) {
  return {
    kind: 'satellite',
    noradId: 1,
    latitude: 0,
    longitude: 60,
    altitudeM: 617e3,
    groundTrackDeg: 90,
    atMs: START_MS,
    sensor,
    ...overrides,
  };
}

/**
 * A ground track for a request: a great circle through the subject's point
 * along its heading, about 7 km/s, sampled at the window's steps.
 */
function trackFor(info, { fromMs, toMs, stepMs }) {
  const points = [];
  for (let atMs = fromMs; atMs <= toMs; atMs += stepMs) {
    const km = ((atMs - info.atMs) / 1000) * 7;
    const at = orbitalDestination(
      info.latitude,
      info.longitude,
      info.groundTrackDeg,
      km * 1000,
    );
    points.push({ latitude: at.lat, longitude: at.lon, atMs });
  }
  return points;
}

/** The Cockpit controller as the swath reads it, in an orbital session. */
function controller(t, { track } = {}) {
  const viewer = {};
  const { draw, unbind } = bindFakeDraw(viewer);
  t.after(unbind);
  const requests = [];
  const c = {
    viewer,
    draw,
    requests,
    orbital: {},
    lastSubjectInfo: null,
    // Wall time, a second a tick unless a test gives its own.
    wallMs: 0,
    services: {
      satellitesLayer: {
        getCockpitGroundTrack(window) {
          requests.push(window);
          return track ? track(window) : trackFor(c.lastSubjectInfo, window);
        },
      },
    },
    tick(info, wallMs = c.wallMs + 1000) {
      c.wallMs = wallMs;
      c.lastSubjectInfo = info;
      tickOrbitalSwath.call(c, info, wallMs);
    },
  };
  startOrbitalSwath.call(c);
  return c;
}

const items = (c, id) => [...(c.draw.set(id)?.items.values() ?? [])];
const alphaOf = (color) => color[3];

/** Whether each step of a track is lit, at the midpoint of its two points. */
const litSteps = (track) =>
  track.slice(0, -1).map((point, i) =>
    sunAboveHorizon(
      {
        latitude: (point.latitude + track[i + 1].latitude) / 2,
        longitude: (point.longitude + track[i + 1].longitude) / 2,
      },
      sunPositionFixed(point.atMs),
    ),
  );
/** How many runs of steps lit alike. */
const runCount = (steps) =>
  1 + steps.filter((lit, i) => i > 0 && lit !== steps[i - 1]).length;

test('a pushbroom subject draws a swath fill and edges, no reach', (t) => {
  const c = controller(t);
  // Noon over 0°: the whole window lit.
  c.tick(subject(SENTINEL_2, { altitudeM: 786e3, longitude: 0 }));
  assert.deepEqual(c.requests, [
    {
      fromMs: START_MS - SWATH_WINDOW_MS,
      toMs: START_MS + SWATH_WINDOW_MS,
      stepMs: SWATH_STEP_MS,
    },
  ]);
  const steps = (2 * SWATH_WINDOW_MS) / SWATH_STEP_MS;
  const fills = items(c, 'cockpit-swath-fill');
  assert.equal(c.draw.set('cockpit-swath-fill').kind, 'shapes');
  assert.equal(fills.length, 1, 'lit throughout: one polygon');
  for (const fill of fills) {
    assert.equal(fill.geometry.kind, 'polygon');
    // Along one edge and back along the other.
    assert.equal(fill.geometry.rings[0].length, 2 * (steps + 1));
    assert.equal(alphaOf(fill.fill), 0.16);
    assert.equal(fill.height, 'clampGround');
    assert.equal(fill.lit, false);
    assert.equal(fill.pickable, false);
  }
  const edges = items(c, 'cockpit-swath-edge');
  assert.equal(c.draw.set('cockpit-swath-edge').kind, 'lines');
  assert.equal(edges.length, 2, 'both edges, one run each');
  for (const edge of edges) {
    assert.equal(edge.mode, 'draped');
    assert.equal(edge.widthPx, 2);
    assert.equal(edge.style.kind, 'solid');
    assert.equal(alphaOf(edge.style.color), 0.85);
    assert.equal(edge.positions.length, steps + 1);
    assert.equal(edge.segmentColors, undefined);
    assert.equal(edge.pickable, false);
  }
  // 290 km apart, either side of the track.
  const [a, b] = edges.map((edge) => toLonLatH(edge.positions[40]));
  assert.ok(Math.abs(a.lat - b.lat) > 2.5 && Math.abs(a.lat - b.lat) < 2.7);
  assert.equal(items(c, 'cockpit-reach-fill').length, 0);
  assert.equal(items(c, 'cockpit-reach-edge').length, 0);
  for (const id of SET_IDS)
    assert.equal(c.draw.set(id)?.spec.pickable ?? false, false, id);
});

test('an agile subject draws both, the reach edges dashed', (t) => {
  const c = controller(t);
  // Over daylit ground: noon at 0°.
  c.tick(subject(WORLDVIEW_3, { longitude: 0 }));
  const swathFills = items(c, 'cockpit-swath-fill');
  const reachFills = items(c, 'cockpit-reach-fill');
  assert.equal(swathFills.length, 1, 'lit throughout: one polygon a band');
  assert.equal(reachFills.length, 1);
  for (const fill of swathFills) assert.equal(alphaOf(fill.fill), 0.16);
  for (const fill of reachFills) assert.equal(alphaOf(fill.fill), 0.05);
  const reachEdges = items(c, 'cockpit-reach-edge');
  assert.equal(reachEdges.length, 2);
  for (const edge of reachEdges) {
    assert.equal(edge.style.kind, 'dash');
    assert.equal(edge.style.length, 16);
    assert.equal(alphaOf(edge.style.color), 0.5);
    assert.equal(edge.widthPx, 2);
    assert.equal(edge.segmentColors, undefined);
  }
  for (const edge of items(c, 'cockpit-swath-edge'))
    assert.equal(edge.style.kind, 'solid');
  // The reach runs ±651 km about the track: 11.7° of latitude across.
  const [a, b] = reachEdges.map((edge) => toLonLatH(edge.positions[80]));
  assert.ok(Math.abs(Math.abs(a.lat - b.lat) - 11.7) < 0.1);

  const bands = currentOrbitalBands.call(c);
  assert.equal(bands.swathKm, 13.1);
  assert.ok(Math.abs(bands.reachKm - 651) < 2, `${bands.reachKm}`);
  assert.equal(bands.tasked, true);
});

test('a right-looking radar draws its swath to the right of the track', (t) => {
  const c = controller(t);
  // Northbound along 60°E: the right is east.
  c.tick(
    subject(SENTINEL_1, { altitudeM: 693e3, groundTrackDeg: 0, latitude: 0 }),
  );
  for (const id of ['cockpit-swath-edge', 'cockpit-reach-edge']) {
    const edges = items(c, id);
    assert.equal(edges.length, 2, id);
    for (const edge of edges)
      assert.ok(toLonLatH(edge.positions[80]).lon > 60, `${id} east`);
  }
  assert.equal(currentOrbitalBands.call(c).swathKm, 250, 'the IW swath');
});

test('a geostationary subject draws nothing', (t) => {
  const c = controller(t);
  c.tick(subject(GOES, { groundTrackDeg: null, altitudeM: 35_786e3 }));
  c.tick(subject(GOES, { altitudeM: 35_786e3 }));
  assert.deepEqual(c.requests, [], 'no track asked for');
  for (const id of SET_IDS) assert.equal(items(c, id).length, 0, id);
  assert.equal(currentOrbitalBands.call(c).reachKm, null);
});

test('a daylight sensor dims its night side, one item per run lit alike', (t) => {
  // Eastbound along the equator across the dusk terminator near 90°E.
  const c = controller(t);
  c.tick(subject(WORLDVIEW_3, { longitude: 90 }));
  const steps = litSteps(trackFor(c.lastSubjectInfo, c.requests[0]));
  const runs = runCount(steps);
  assert.ok(runs >= 2, `${runs} runs`);
  for (const [fillId, edgeId, fillAlpha, edgeAlpha] of [
    ['cockpit-swath-fill', 'cockpit-swath-edge', 0.16, 0.85],
    ['cockpit-reach-fill', 'cockpit-reach-edge', 0.05, 0.5],
  ]) {
    // One track run: at most one polygon per run lit alike in each of the
    // band's two parts either side of the day/night line.
    const fills = items(c, fillId);
    assert.ok(fills.length >= 2 && fills.length <= 2 * runs, `${fills.length}`);
    fills.forEach((fill, k) => {
      const lit = steps[Number(fill.id.split(':').at(-1))];
      const expected = lit ? fillAlpha : fillAlpha / 3;
      assert.ok(Math.abs(alphaOf(fill.fill) - expected) < 1e-12, fill.id);
      const part = (item) => item.id.split(':').slice(0, 2).join(':');
      if (k > 0 && part(fills[k - 1]) === part(fill))
        assert.notEqual(alphaOf(fill.fill), alphaOf(fills[k - 1].fill));
    });
    // Each edge: a line per run, in its own colour; no segment colours.
    const edges = items(c, edgeId);
    assert.ok(edges.length >= 4 && edges.length <= 2 * runs, `${edges.length}`);
    const alphas = new Set();
    for (const edge of edges) {
      assert.equal(edge.segmentColors, undefined, edge.id);
      alphas.add(alphaOf(edge.style.color));
    }
    assert.deepEqual([...alphas].sort(), [edgeAlpha / 3, edgeAlpha].sort());
  }
  // A radar sees in the dark: nothing dims, one polygon a band.
  const radar = controller(t);
  radar.tick(subject(SENTINEL_1, { longitude: 90, altitudeM: 693e3 }));
  for (const id of ['cockpit-swath-fill', 'cockpit-reach-fill']) {
    const fills = items(radar, id);
    assert.equal(fills.length, 1, id);
  }
  assert.equal(alphaOf(items(radar, 'cockpit-swath-fill')[0].fill), 0.16);
  for (const edge of items(radar, 'cockpit-swath-edge')) {
    assert.equal(edge.segmentColors, undefined);
    assert.equal(alphaOf(edge.style.color), 0.85);
  }
});

test('a band the day/night line cuts across its width is lit on one side, dimmed on the other', (t) => {
  // Northbound at 89°E at noon UTC on the equinox: through the window the
  // dusk line runs between 93.5°E and 89.5°E, while the Reach (±651 km, ~6°)
  // reaches 83°E to the west and 95°E to the east of the track.
  const c = controller(t);
  c.tick(subject(WORLDVIEW_3, { longitude: 89, groundTrackDeg: 0 }));
  const middle = Math.round(SWATH_WINDOW_MS / SWATH_STEP_MS);
  const fills = items(c, 'cockpit-reach-fill');
  // The fills over the satellite's own step: more than one across it.
  const over = fills.filter((fill) => {
    const start = Number(fill.id.split(':').at(-1));
    const end = start + fill.geometry.rings[0].length / 2 - 1;
    return start <= middle && middle < end;
  });
  const day = over.filter(
    (fill) => Math.abs(alphaOf(fill.fill) - 0.05) < 1e-12,
  );
  const night = over.filter(
    (fill) => Math.abs(alphaOf(fill.fill) - 0.05 / 3) < 1e-12,
  );
  assert.equal(day.length, 1, 'one lit part over the satellite');
  assert.equal(night.length, 1, 'one dimmed part over the satellite');
  const meanLon = (fill) => {
    const ring = fill.geometry.rings[0];
    return ring.reduce((sum, p) => sum + p.lon, 0) / ring.length;
  };
  assert.ok(meanLon(day[0]) < 89, 'the west side is lit');
  assert.ok(meanLon(night[0]) > 89, 'the east side is dimmed');
  // Every corner sits on its own side of the day/night line at its step's
  // time: a kilometre further out from the line (west for the lit part, east
  // for the dimmed one) is lit or dark, corners on the line included.
  const track = trackFor(c.lastSubjectInfo, c.requests[0]);
  const sideOf = (fill, bearingDeg) => {
    const ring = fill.geometry.rings[0];
    const start = Number(fill.id.split(':').at(-1));
    const n = ring.length / 2;
    return ring.map((p, j) => {
      const step = start + (j < n ? j : 2 * n - 1 - j);
      const out = orbitalDestination(p.lat, p.lon, bearingDeg, 1000);
      return sunAboveHorizon(
        { latitude: out.lat, longitude: out.lon },
        sunPositionFixed(track[step].atMs),
      );
    });
  };
  assert.ok(sideOf(day[0], 270).every(Boolean), 'the lit part is in daylight');
  assert.ok(
    sideOf(night[0], 90).every((lit) => !lit),
    'the dimmed part is in the dark',
  );
});

test('a gap in the track: at most one item per lit run in each track run', (t) => {
  // Two samples SGP4 could not propagate, on the day side of the terminator.
  const c = controller(t, {
    track: (window) =>
      trackFor(c.lastSubjectInfo, window).filter(
        (_, i) => i !== 30 && i !== 31,
      ),
  });
  c.tick(subject(WORLDVIEW_3, { longitude: 90 }));
  const track = trackFor(c.lastSubjectInfo, c.requests[0]);
  const runs = runCount(litSteps(track));
  for (const id of ['cockpit-swath-fill', 'cockpit-reach-fill'])
    assert.ok(items(c, id).length <= runs * 2, id);
  for (const id of ['cockpit-swath-edge', 'cockpit-reach-edge']) {
    const edges = items(c, id);
    assert.ok(edges.length <= 2 * runs * 2, id);
    for (const edge of edges) assert.equal(edge.segmentColors, undefined);
  }
  // Nothing bridges the gap.
  const fills = items(c, 'cockpit-swath-fill');
  assert.ok(
    fills.some((fill) => fill.id.endsWith(':30')),
    'a run starts after it',
  );
});

test('stop clears every set', (t) => {
  const c = controller(t);
  c.tick(subject(WORLDVIEW_3));
  for (const id of SET_IDS) assert.ok(c.draw.set(id), id);
  stopOrbitalSwath.call(c);
  for (const id of SET_IDS) {
    assert.equal(c.draw.set(id), undefined, `${id} disposed`);
    assert.equal(c.draw.sets.get(id).disposed, true);
  }
  assert.equal(c.orbital.swath, null);
  // A new session builds its own sets again.
  startOrbitalSwath.call(c);
  c.tick(subject(WORLDVIEW_3, { atMs: START_MS + 1 }));
  assert.ok(items(c, 'cockpit-swath-fill').length > 0);
  // Stopping twice, or with nothing built, is harmless.
  stopOrbitalSwath.call(c);
  stopOrbitalSwath.call(c);
});

test('the strip is rebuilt on the satellite clock, and not while it is paused', (t) => {
  const c = controller(t);
  const info = subject(SENTINEL_2);
  c.tick(info);
  // Paused, or running less than the redraw interval: no new build.
  c.tick(info);
  c.tick({ ...info, atMs: START_MS + SWATH_REDRAW_MS - 1 });
  assert.equal(c.requests.length, 1);
  c.tick({ ...info, atMs: START_MS + SWATH_REDRAW_MS });
  assert.equal(c.requests.length, 2);
  assert.equal(
    c.requests[1].fromMs,
    START_MS + SWATH_REDRAW_MS - SWATH_WINDOW_MS,
  );
  // Played backwards, the same.
  c.tick({ ...info, atMs: START_MS });
  assert.equal(c.requests.length, 3);
});

test('a clock jump past half the window rebuilds immediately', (t) => {
  let failing = false;
  const c = controller(t, {
    track: (window) => (failing ? null : trackFor(c.lastSubjectInfo, window)),
  });
  const info = subject(SENTINEL_2);
  c.tick(info);
  const jumpMs = START_MS + SWATH_WINDOW_MS / 2 + 1;
  c.tick({ ...info, atMs: jumpMs });
  assert.equal(c.requests.length, 2);
  assert.equal(c.requests[1].fromMs, jumpMs - SWATH_WINDOW_MS);
  c.tick({ ...info, atMs: jumpMs + 1000 });
  // Jumped past the strip shown, with the new build failing: the old strip
  // goes rather than lie off the satellite's track.
  failing = true;
  c.tick({ ...info, atMs: jumpMs + 2 * SWATH_WINDOW_MS });
  assert.equal(c.requests.length, 3);
  for (const id of SET_IDS) assert.equal(items(c, id).length, 0, id);
  // A failed build is tried again on the next interval, not every frame.
  c.tick({ ...info, atMs: jumpMs + 2 * SWATH_WINDOW_MS + 1000 });
  assert.equal(c.requests.length, 3);
});

test('switching subject mid-build draws only the new subject', (t) => {
  const c = controller(t);
  c.tick(subject(WORLDVIEW_3, { noradId: 1, latitude: 0, longitude: 0 }));
  assert.ok(items(c, 'cockpit-reach-fill').length > 0);
  // Another satellite, far away, a second later: built for it at once, not
  // left on the old track until the redraw interval.
  const next = subject(SENTINEL_2, {
    noradId: 2,
    latitude: -40,
    longitude: 150,
    atMs: START_MS + 1000,
  });
  c.tick(next);
  assert.equal(c.requests.length, 2);
  assert.equal(items(c, 'cockpit-reach-fill').length, 0, 'no reach of the old');
  for (const fill of items(c, 'cockpit-swath-fill'))
    for (const corner of fill.geometry.rings[0])
      assert.ok(corner.lat < -20, 'only the new track');
  // Switching to one whose track cannot be built leaves nothing of the old.
  const lost = subject(WORLDVIEW_3, { noradId: 4, atMs: START_MS + 1500 });
  const layer = c.services.satellitesLayer;
  const getTrack = layer.getCockpitGroundTrack;
  layer.getCockpitGroundTrack = (window) => (getTrack(window), null);
  c.tick(lost);
  layer.getCockpitGroundTrack = getTrack;
  for (const id of SET_IDS) assert.equal(items(c, id).length, 0, id);
  c.tick(next);
  assert.ok(items(c, 'cockpit-swath-fill').length > 0);
  // Switching to one that draws nothing clears what was drawn.
  c.tick(subject(GOES, { noradId: 3, atMs: START_MS + 2000 }));
  for (const id of SET_IDS) assert.equal(items(c, id).length, 0, id);
  // The session ending mid-way drops the strip with it.
  c.tick(next);
  c.orbital = null;
  tickOrbitalSwath.call(c, next);
  assert.equal(c.requests.length, 5);
});

test('rebuilds are half a second of wall time apart while the marks cover the satellite', (t) => {
  const c = controller(t);
  const info = subject(SENTINEL_2, { longitude: 0 });
  c.tick(info, 0);
  // Just under SWATH_MAX_RATE: 7.5 s a 16 ms frame, past the redraw
  // interval every fourth frame.
  let atMs = START_MS;
  let wallMs = 0;
  for (let frame = 0; frame < 30; frame += 1) {
    atMs += 7_500;
    wallMs += 16;
    c.tick({ ...info, atMs }, wallMs);
  }
  assert.ok(atMs - START_MS < SWATH_WINDOW_MS, 'still inside the marks drawn');
  assert.equal(c.requests.length, 1, 'no rebuild within the floor');
  assert.ok(items(c, 'cockpit-swath-fill').length > 0, 'the marks stay');
  atMs += 7_500;
  c.tick({ ...info, atMs }, SWATH_MIN_REBUILD_MS);
  assert.equal(c.requests.length, 2, 'rebuilt once the floor has passed');
  // Marks the satellite has left are rebuilt at once, floor or not.
  atMs += SWATH_WINDOW_MS + 1;
  c.tick({ ...info, atMs }, SWATH_MIN_REBUILD_MS + 16);
  assert.equal(c.requests.length, 3);
  assert.ok(items(c, 'cockpit-swath-fill').length > 0);
});

test('fast playback hides the marks; slower, they come back', (t) => {
  const c = controller(t);
  const info = subject(WORLDVIEW_3, { longitude: 0 });
  c.tick(info, 0);
  assert.equal(c.requests.length, 1);
  // An hour a second at 60 frames a second: a minute a frame, twice the
  // redraw interval.
  let atMs = START_MS;
  let wallMs = 0;
  const frame = (stepMs) => {
    atMs += stepMs;
    wallMs += 16;
    c.tick({ ...info, atMs }, wallMs);
  };
  for (let i = 0; i < 120; i += 1) frame(60_000);
  assert.equal(c.requests.length, 1, 'nothing built while it runs');
  for (const id of SET_IDS) assert.equal(items(c, id).length, 0, id);
  // A second a frame: drawn again at once, around the satellite.
  frame(1000);
  assert.equal(c.requests.length, 2);
  assert.equal(c.requests[1].fromMs, atMs - SWATH_WINDOW_MS);
  assert.ok(items(c, 'cockpit-swath-fill').length > 0);
  assert.ok(items(c, 'cockpit-reach-fill').length > 0);
  // One frame's jump alone is a clock jump, not playback: built at once.
  wallMs += SWATH_MIN_REBUILD_MS;
  frame(SWATH_WINDOW_MS + 1);
  assert.equal(c.requests.length, 3);
  assert.ok(items(c, 'cockpit-swath-fill').length > 0);
});

test('an hour a second hides the marks at any frame rate', (t) => {
  // At 144 frames a second an hour a second is 25 s a frame, under the
  // redraw interval: hidden all the same, rather than rebuilt every half
  // second around a satellite that has left them by then.
  const c = controller(t);
  const info = subject(WORLDVIEW_3, { longitude: 0 });
  c.tick(info, 0);
  assert.equal(c.requests.length, 1);
  let atMs = START_MS;
  let wallMs = 0;
  for (let i = 0; i < 300; i += 1) {
    wallMs += 1000 / 144;
    atMs += (1000 / 144) * 3_600;
    c.tick({ ...info, atMs }, wallMs);
  }
  assert.equal(c.requests.length, 1, 'nothing built while it runs');
  for (const id of SET_IDS) assert.equal(items(c, id).length, 0, id);
});

test('a minute a second rebuilds without a frame lacking its marks', (t) => {
  const c = controller(t);
  const info = subject(WORLDVIEW_3, { longitude: 0 });
  let atMs = START_MS;
  let wallMs = 0;
  c.tick(info, wallMs);
  // Twenty seconds at 60 frames a second, 60 s of the satellite's a second.
  for (let i = 0; i < 1200; i += 1) {
    wallMs += 1000 / 60;
    atMs += 1000;
    c.tick({ ...info, atMs }, wallMs);
    for (const id of SET_IDS)
      assert.ok(items(c, id).length > 0, `${id} at frame ${i}`);
  }
  // Every half second of wall time (30 s of the satellite's).
  assert.ok(
    c.requests.length >= 38 && c.requests.length <= 41,
    String(c.requests.length),
  );
});

test('a build that throws clears the marks and warns once', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  let throwing = false;
  const c = controller(t, {
    track: (window) => {
      if (throwing) throw new Error('no track');
      return trackFor(c.lastSubjectInfo, window);
    },
  });
  const info = subject(SENTINEL_2);
  c.tick(info);
  assert.ok(items(c, 'cockpit-swath-fill').length > 0);
  throwing = true;
  c.tick({ ...info, atMs: START_MS + SWATH_REDRAW_MS });
  for (const id of SET_IDS) assert.equal(items(c, id).length, 0, id);
  c.tick({ ...info, atMs: START_MS + 2 * SWATH_REDRAW_MS });
  assert.equal(c.requests.length, 3, 'tried again on the next interval');
  assert.equal(warn.mock.callCount(), 1, 'warned once');
  assert.match(String(warn.mock.calls[0].arguments[0]), /swath/);
});
