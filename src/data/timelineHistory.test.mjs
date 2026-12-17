import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import {
  historyAfterTrail,
  historyBracketIndex,
  historyUnseenAt,
  liftGroundedHistory,
  mergeAircraftTimelineFixes,
} from './timelineHistory.js';

const META = { renderAltitudeM: 3_000 };
const fix = (atMs, lat, altitudeM = null, lon = 0) => ({
  atMs,
  lat,
  lon,
  altitudeM,
});
const julian = (ms) => Cesium.JulianDate.fromDate(new Date(ms));

test('an aircraft with no fixes merges nothing', () => {
  assert.equal(
    mergeAircraftTimelineFixes([], { fixes: null }, META, 100, 0),
    null,
  );
});

test("an aircraft's fixes join its history in order, each at the render height moved by its own climb", () => {
  const history = mergeAircraftTimelineFixes(
    [],
    {
      baroAltitudeM: 1_000,
      fixes: [fix(120_000, 1, 1_200), fix(60_000, 0, 1_000), fix(180_000, 2)],
    },
    META,
    100,
    120_000,
  );
  assert.deepEqual(
    history.map((entry) => entry.epochMs),
    [60_000, 120_000, 180_000],
  );
  const height = (entry) =>
    Cesium.Cartographic.fromCartesian(entry.position).height;
  assert.ok(Math.abs(height(history[0]) - 3_000) < 1e-3);
  assert.ok(Math.abs(height(history[1]) - 3_200) < 1e-3);
  assert.ok(
    Math.abs(height(history[2]) - 3_000) < 1e-3,
    'no altitude: the render height',
  );
  // A later snapshot's fixes add to the earlier ones.
  const more = mergeAircraftTimelineFixes(
    history,
    { baroAltitudeM: 1_000, fixes: [fix(180_000, 2), fix(240_000, 3)] },
    META,
    100,
    180_000,
  );
  assert.deepEqual(
    more.map((entry) => entry.epochMs),
    [60_000, 120_000, 180_000, 240_000],
  );
});

test("in the air, a fix is moved by the geoid's change from the record's place to its own", () => {
  // Sea level 30 m over the ellipsoid at latitude 0, 70 m at latitude 1.
  const geoidHeight = (lat) => 30 + lat * 40;
  const height = (entry) =>
    Cesium.Cartographic.fromCartesian(entry.position).height;
  const observation = {
    baroAltitudeM: 1_000,
    fixes: [fix(60_000, 0, 1_000), fix(120_000, 1, 1_000)],
  };
  const history = mergeAircraftTimelineFixes(
    [],
    observation,
    { ...META, rawLat: 0, rawLon: 0 },
    100,
    60_000,
    { geoidHeight },
  );
  assert.ok(Math.abs(height(history[0]) - 3_000) < 1e-3);
  assert.ok(Math.abs(height(history[1]) - 3_040) < 1e-3);
  // Without the record's place, or the geoid, the fixes keep its sea level.
  for (const [meta, options] of [
    [META, { geoidHeight }],
    [{ ...META, rawLat: 0, rawLon: 0 }, {}],
  ]) {
    const kept = mergeAircraftTimelineFixes(
      [],
      observation,
      meta,
      100,
      60_000,
      options,
    );
    assert.ok(Math.abs(height(kept[1]) - 3_000) < 1e-3);
  }
});

test('the bracketing entry is the first at or after the time, else the last', () => {
  const history = [1_000, 2_000, 3_000].map((ms) => ({
    time: Cesium.JulianDate.fromDate(new Date(ms)),
  }));
  const at = (ms) =>
    historyBracketIndex(history, Cesium.JulianDate.fromDate(new Date(ms)));
  assert.equal(at(500), 0);
  assert.equal(at(1_000), 0);
  assert.equal(at(1_500), 1);
  assert.equal(at(3_000), 2);
  assert.equal(at(9_000), 2);
});

test('each fix heads where the track goes next, the last where it came from', () => {
  const history = mergeAircraftTimelineFixes(
    [],
    {
      fixes: [
        fix(0, 0, null, 0),
        fix(60_000, 0, null, 0.01),
        fix(120_000, 0.01, null, 0.01),
        fix(180_000, 0.01, null, 0.01),
      ],
    },
    META,
    100,
    0,
  );
  const tracks = history.map((entry) => entry.track);
  assert.ok(Math.abs(tracks[0] - 90) < 0.5, 'east');
  assert.ok(Math.abs(tracks[1]) < 0.5, 'north');
  assert.equal(tracks[2], undefined, 'no move to read');
  assert.equal(tracks[3], undefined);
  assert.ok(history.every((entry) => entry.timeline === true));
});

test('a contact is unseen only well before the first of its own fixes', () => {
  const history = mergeAircraftTimelineFixes(
    [],
    { fixes: [fix(600_000, 0), fix(660_000, 1)] },
    META,
    100,
    600_000,
  );
  assert.equal(historyUnseenAt(history, julian(0)), true);
  assert.equal(historyUnseenAt(history, julian(560_000)), false);
  const live = [{ time: julian(600_000) }];
  assert.equal(historyUnseenAt(live, julian(0)), false, 'not on its fixes');
  assert.equal(historyUnseenAt(undefined, julian(0)), false);
});

test('a grounded contact on its own fixes is lifted whole; else its newest fix', () => {
  const height = (entry) =>
    Cesium.Cartographic.fromCartesian(entry.position).height;
  const history = mergeAircraftTimelineFixes(
    [],
    { fixes: [fix(0, 0), fix(60_000, 0.001)] },
    { renderAltitudeM: 5 },
    0,
    0,
  );
  const lifted = Cesium.Cartesian3.fromDegrees(0, 0.001, 30);
  liftGroundedHistory(history, lifted, 5, 30);
  assert.ok(history.every((entry) => Math.abs(height(entry) - 30) < 1e-3));
  const live = [
    { position: Cesium.Cartesian3.fromDegrees(0, 0, 5) },
    { position: Cesium.Cartesian3.fromDegrees(0, 0.001, 5) },
  ];
  liftGroundedHistory(live, lifted, 5, 30);
  assert.ok(Math.abs(height(live[0]) - 5) < 1e-3);
  assert.ok(Math.abs(height(live[1]) - 30) < 1e-3);
});

test("a tracked trail takes the fixes after its newest point, up to the snapshot's time", () => {
  const history = [0, 60_000, 120_000, 180_000].map((epochMs) => ({ epochMs }));
  assert.deepEqual(
    historyAfterTrail(history, [{ timeMs: 60_000 }], 120_000).map(
      (entry) => entry.epochMs,
    ),
    [120_000],
  );
  assert.equal(historyAfterTrail(history, [], 120_000).length, 3);
});

test('playing on, the fixes a contact holds stay as they are and only the seam and newer ones are made', () => {
  const held = mergeAircraftTimelineFixes(
    [],
    { fixes: [fix(0, 0), fix(60_000, 1), fix(120_000, 2)] },
    META,
    100,
    60_000,
  );
  const kept = held.map((entry) => entry);
  // The next snapshot's run reaches back into the held fixes, a little
  // differently picked: those held stay, the newer are added after them.
  const next = mergeAircraftTimelineFixes(
    held,
    {
      fixes: [
        fix(30_000, 0.6),
        fix(90_000, 1.6),
        fix(120_000, 2.1),
        fix(180_000, 3),
        fix(240_000, 4),
      ],
    },
    META,
    100,
    120_000,
  );
  assert.deepEqual(
    next.map((entry) => entry.epochMs),
    [0, 60_000, 120_000, 180_000, 240_000],
  );
  for (const [k, entry] of kept.slice(0, -1).entries())
    assert.equal(next[k], entry, 'a held entry is kept, not made again');
  // The seam is made again from the new run: its course heads where the
  // new run goes, so the course and height do not step there.
  assert.notEqual(next[2], kept[2]);
  const lat = (entry) =>
    Cesium.Math.toDegrees(
      Cesium.Cartographic.fromCartesian(entry.position).latitude,
    );
  assert.ok(Math.abs(lat(next[2]) - 2.1) < 1e-9);
  assert.ok(Math.abs(lat(next[3]) - 3) < 1e-9);
  // Each new fix heads where the track goes next, read from the new run.
  assert.ok(
    Math.abs(next[3].track) < 1e-6 || Math.abs(next[3].track - 360) < 1e-6,
  );
});

test('a run that starts after the held fixes, or a history not of its own fixes, is merged whole', () => {
  const held = mergeAircraftTimelineFixes(
    [],
    { fixes: [fix(0, 0), fix(60_000, 1)] },
    META,
    100,
    0,
  );
  const later = mergeAircraftTimelineFixes(
    held,
    { fixes: [fix(120_000, 2), fix(180_000, 3)] },
    META,
    100,
    120_000,
  );
  assert.deepEqual(
    later.map((entry) => entry.epochMs),
    [0, 60_000, 120_000, 180_000],
  );
  // A run reaching back over the held fixes replaces them, as before, when
  // the history holds a live report.
  const report = { ...held[1], timeline: undefined };
  const mixed = mergeAircraftTimelineFixes(
    [held[0], report],
    { fixes: [fix(30_000, 0.5), fix(90_000, 1.5)] },
    META,
    100,
    60_000,
  );
  assert.deepEqual(
    mixed.map((entry) => entry.epochMs),
    [0, 30_000, 90_000],
  );
});

test('a circling helicopter keeps fixes at least 5 s apart, on its own reported track and speed', () => {
  // An AS350's real reports: seconds, lat, lon, track, speed (kt).
  const reports = [
    [0, 36.16026, -115.08425, 205.4, 65.3],
    [2, 36.15964, -115.0843, 186.1, 66.4],
    [6, 36.15848, -115.08385, 154.2, 68.9],
    [15, 36.15788, -115.0807, 78, 67.5],
    [19, 36.15884, -115.07933, 38.9, 73.2],
    [24, 36.16049, -115.07875, 358.6, 80],
    [29, 36.16215, -115.07986, 315.5, 84.2],
    [34, 36.16262, -115.08196, 276, 76.4],
    [39, 36.16187, -115.08372, 230.5, 73.9],
    [44, 36.16034, -115.08453, 188.8, 71.9],
    [49, 36.1588, -115.08407, 152.4, 73.4],
    [55, 36.15764, -115.08208, 110.9, 72.8],
    [56, 36.15754, -115.0815, 100.2, 73.2],
    [61, 36.15765, -115.07961, 72.3, 72.4],
  ];
  const fixes = reports.map(([s, lat, lon, courseDeg, kt]) => ({
    atMs: s * 1000,
    lat,
    lon,
    altitudeM: 650,
    courseDeg,
    speedMps: kt * 0.514444,
  }));
  const history = mergeAircraftTimelineFixes(
    [],
    { baroAltitudeM: 650, fixes },
    META,
    35,
    fixes[0].atMs,
  );
  const kept = history.map((entry) =>
    fixes.find((f) => f.atMs === entry.epochMs),
  );
  assert.deepEqual(
    kept.map((f) => f.atMs / 1000),
    [0, 6, 15, 24, 29, 34, 39, 44, 49, 55, 61],
  );
  assert.deepEqual(
    history.map((entry) => entry.track),
    kept.map((f) => f.courseDeg),
  );
  assert.equal(history[1].velocity, kept[1].speedMps);
});

test('snapshots loaded well ahead of fast play keep the fixes at the time drawn, however dense', () => {
  const spanMs = 15 * 60_000;
  const base = 1_700_000_040_000;
  let history = [];
  for (let step = 0; step <= 14; step++) {
    const at = base + step * 60_000;
    const fixes = Array.from({ length: 1_801 }, (_, k) =>
      fix(at - spanMs + k * 1_000, 35, 1_000, -115 + k * 0.0001),
    );
    history = mergeAircraftTimelineFixes(
      history,
      { baroAltitudeM: 1_000, fixes },
      META,
      10,
      at,
    );
  }
  assert.equal(historyUnseenAt(history, julian(base)), false);
  assert.ok(history[0].epochMs <= base);
});
