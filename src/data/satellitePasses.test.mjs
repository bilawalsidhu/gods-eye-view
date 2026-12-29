// src/data/satellitePasses.test.mjs — every pass over a place in a window,
// found with steps that cannot skip one, checked against a 5 s brute scan.
import assert from 'node:assert/strict';
import test from 'node:test';
import { twoline2satrec } from 'satellite.js';
import {
  compassOf,
  coverageOf,
  crossTrackKm,
  elevationAtGroundKm,
  findPasses,
  groundRangeAtIncidenceKm,
  groundRangeAtOffNadirKm,
  incidenceAtGroundKm,
  meanAltitudeKm,
  offNadirAtGroundKm,
  passCoverage,
  passTrack,
  trackSpan,
  placeAcrossKm,
  riseRadiusKm,
  satelliteStateAt,
  sensorField,
  sideOfTrack,
} from './satellitePasses.js';

// Element sets published for 1 January 2024 (as space.test.mjs).
const ISS = twoline2satrec(
  '1 25544U 98067A   24001.50000000  .00016717  00000-0  30270-3 0  9994',
  '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.50377579432414',
);
// A Sentinel-2-like sun-synchronous orbit, RAAN and anomaly varied.
const SSO = (raan, anomaly) =>
  twoline2satrec(
    '1 40697U 15028A   24001.50000000  .00000100  00000-0  50000-4 0  9990',
    `2 40697  98.5700 ${raan.toFixed(4).padStart(8)} 0001200  90.0000 ${anomaly.toFixed(4).padStart(8)} 14.30818200    10`,
  );
const GEO = twoline2satrec(
  '1 26824U 01024A   24001.50000000 -.00000300  00000-0  00000-0 0  9990',
  '2 26824   0.0100 100.0000 0002000 200.0000 160.0000  1.00270000    10',
);
const NOON = Date.UTC(2024, 0, 1, 12);
const KYIV = { lat: 50.45, lon: 30.52 };

/** Rises seen by sampling every 5 s: the slow way, for comparison. */
function bruteRises(satrec, { lat, lon }, fromMs, toMs, minElevDeg) {
  const up = (ms) =>
    (satelliteStateAt(satrec, ms, lat, lon)?.elevDeg ?? -90) >= minElevDeg;
  let rises = up(fromMs) ? 1 : 0;
  let was = up(fromMs);
  for (let ms = fromMs + 5000; ms <= toMs; ms += 5000) {
    const is = up(ms);
    if (is && !was) rises += 1;
    was = is;
  }
  return rises;
}

test('every pass in the window is found, the same as a 5 s scan finds', () => {
  for (const satrec of [ISS, SSO(10, 40), SSO(200, 300), SSO(300, 120)]) {
    const passes = findPasses({
      satrec,
      ...KYIV,
      fromMs: NOON,
      toMs: NOON + 86_400_000,
      minElevDeg: 10,
    });
    assert.equal(
      passes.length,
      bruteRises(satrec, KYIV, NOON, NOON + 86_400_000, 10),
    );
    for (const pass of passes) {
      assert.ok(pass.riseMs < pass.peakMs && pass.peakMs < pass.setMs);
      assert.ok(pass.maxElevDeg >= 10 && pass.maxElevDeg <= 90);
      const atRise = satelliteStateAt(
        satrec,
        pass.riseMs,
        KYIV.lat,
        KYIV.lon,
      ).elevDeg;
      assert.ok(Math.abs(atRise - 10) < 0.5, `rise at 10°, was ${atRise}`);
      assert.ok(pass.closestKm < riseRadiusKm(pass.altKm, 10));
      assert.ok(Array.isArray(pass.track) && pass.track.length > 10);
    }
  }
});

test('a pass already up when the window opens is followed back to its rise', () => {
  const [first] = findPasses({
    satrec: ISS,
    ...KYIV,
    fromMs: NOON,
    toMs: NOON + 86_400_000,
  });
  const midway = (first.riseMs + first.setMs) / 2;
  const [again] = findPasses({
    satrec: ISS,
    ...KYIV,
    fromMs: midway,
    toMs: midway + 3_600_000,
  });
  assert.ok(Math.abs(again.riseMs - first.riseMs) <= 2000);
  assert.ok(Math.abs(again.setMs - first.setMs) <= 2000);
});

test('without a track a pass is the same pass; passTrack draws it later, longitudes continuous', () => {
  const [withTrack] = findPasses({
    satrec: ISS,
    ...KYIV,
    fromMs: NOON,
    toMs: NOON + 86_400_000,
  });
  const [bare] = findPasses({
    satrec: ISS,
    ...KYIV,
    fromMs: NOON,
    toMs: NOON + 86_400_000,
    withTrack: false,
  });
  assert.equal('track' in bare, false);
  assert.equal(bare.riseMs, withTrack.riseMs);
  const track = passTrack(ISS, KYIV.lat, KYIV.lon, bare);
  assert.deepEqual(track, withTrack.track);
  // The stretch in view ends at the rise and the set themselves.
  const [enters, leaves] = trackSpan(track, bare.riseMs, bare.setMs);
  assert.equal(track[enters].ms, bare.riseMs);
  assert.equal(track[leaves].ms, bare.setMs);
  for (let i = 1; i < track.length; i += 1)
    assert.ok(
      Math.abs(track[i].lon - track[i - 1].lon) < 180,
      'no jump across ±180°',
    );
});

test('a geostationary satellite has no passes to list; it never rises or sets', () => {
  assert.deepEqual(
    findPasses({ satrec: GEO, ...KYIV, fromMs: NOON, toMs: NOON + 86_400_000 })
      .length <= 1,
    true,
  );
});

test('the rise radius grows with height and shrinks with the elevation asked for', () => {
  assert.ok(riseRadiusKm(700, 10) > riseRadiusKm(400, 10));
  assert.ok(riseRadiusKm(700, 30) < riseRadiusKm(700, 10));
  assert.ok(Math.abs(riseRadiusKm(700, 90)) < 1);
  assert.equal(compassOf(0), 'N');
  assert.equal(compassOf(359), 'N');
  assert.equal(compassOf(100), 'E');
});

test('ground range, off-nadir angle, incidence and elevation agree with each other', () => {
  for (const altKm of [400, 786])
    for (const elevDeg of [0, 10, 45, 80])
      assert.ok(
        Math.abs(
          elevationAtGroundKm(altKm, riseRadiusKm(altKm, elevDeg)) - elevDeg,
        ) < 1e-6,
        `${altKm} km, ${elevDeg}°`,
      );
  // Sentinel-2's 290 km swath, seen from 786 km, is about 10.5° either side.
  assert.ok(Math.abs(groundRangeAtOffNadirKm(786, 10.5) - 145.7) < 1);
  assert.equal(groundRangeAtOffNadirKm(786, 0), 0);
  assert.ok(
    Math.abs(offNadirAtGroundKm(786, groundRangeAtOffNadirKm(786, 30)) - 30) <
      1e-6,
  );
  // Incidence at the ground is the off-nadir angle seen from the other end.
  const ground = groundRangeAtIncidenceKm(693, 46);
  const offNadir =
    Math.asin(
      (6371.0088 / (6371.0088 + 693)) * Math.sin((46 * Math.PI) / 180),
    ) *
    (180 / Math.PI);
  assert.ok(Math.abs(offNadirAtGroundKm(693, ground) - offNadir) < 1e-6);
  assert.ok(ground > groundRangeAtIncidenceKm(693, 29));
  // Past the horizon there is no ground to see.
  assert.equal(groundRangeAtOffNadirKm(786, 80), null);
  // Sentinel-2's mean motion puts it near its 786 km.
  assert.ok(Math.abs(meanAltitudeKm(SSO(10, 40)) - 786) < 15);
});

const PUSHBROOM = {
  imagingMode: 'continuous_pushbroom',
  modes: [{ swathKm: 290 }],
  standardMode: 0,
  narrowestSwathKm: 290,
  needsDaylight: true,
};
const AGILE = {
  imagingMode: 'tasked_agile',
  modes: [{ swathKm: 13 }],
  standardMode: 0,
  narrowestSwathKm: 13,
  maxOffNadirDeg: 45,
  tasked: true,
  needsDaylight: true,
};
const RADAR = {
  imagingMode: 'side_looking_sar',
  modes: [{ swathKm: 250 }],
  standardMode: 0,
  narrowestSwathKm: 250,
  incidenceDeg: [29, 46],
  lookSide: 'right',
  needsDaylight: false,
};

test('a sensor’s field: half its swath, how far it can point, or a radar’s ring on its side', () => {
  assert.deepEqual(sensorField(PUSHBROOM, 786), {
    kind: 'swath',
    innerKm: 0,
    outerKm: 145,
    side: null,
  });
  const agile = sensorField(AGILE, 500);
  assert.equal(agile.kind, 'reach');
  assert.ok(Math.abs(agile.outerKm - groundRangeAtOffNadirKm(500, 45)) < 1e-9);
  const radar = sensorField(RADAR, 693);
  assert.equal(radar.kind, 'reach');
  assert.equal(radar.side, 'right');
  assert.ok(radar.innerKm > 250 && radar.outerKm > radar.innerKm + 200);
  assert.equal(sensorField(null, 700), null);
  assert.equal(
    sensorField({ imagingMode: 'geostationary', modes: [] }, 35786),
    null,
  );
  assert.equal(
    sensorField({ imagingMode: 'continuous_pushbroom', modes: [] }, 700),
    null,
  );
});

test('what a pass can do for the place: in its swath, in reach, the same in the dark, or only overhead', () => {
  const swath = sensorField(PUSHBROOM, 786);
  const day = { sunDeg: 30, side: 'right' };
  assert.equal(
    coverageOf({
      field: swath,
      sensor: PUSHBROOM,
      closestKm: 100,
      radiusKm: 0,
      ...day,
    }),
    'swath',
  );
  assert.equal(
    coverageOf({
      field: swath,
      sensor: PUSHBROOM,
      closestKm: 200,
      radiusKm: 0,
      ...day,
    }),
    null,
  );
  assert.equal(
    coverageOf({
      field: swath,
      sensor: PUSHBROOM,
      closestKm: 200,
      radiusKm: 60,
      ...day,
    }),
    'swath',
    'a shape reaching into the swath counts',
  );
  assert.equal(
    coverageOf({
      field: swath,
      sensor: PUSHBROOM,
      closestKm: 100,
      radiusKm: 0,
      sunDeg: 2,
      side: 'right',
    }),
    'swath-dark',
  );
  const agile = sensorField(AGILE, 500);
  assert.equal(
    coverageOf({
      field: agile,
      sensor: AGILE,
      closestKm: 300,
      radiusKm: 0,
      ...day,
    }),
    'reach',
  );
  assert.equal(
    coverageOf({
      field: agile,
      sensor: AGILE,
      closestKm: 300,
      radiusKm: 0,
      sunDeg: -20,
      side: 'left',
    }),
    'reach-dark',
  );
  const radar = sensorField(RADAR, 693);
  const ringKm = (radar.innerKm + radar.outerKm) / 2;
  assert.equal(
    coverageOf({
      field: radar,
      sensor: RADAR,
      closestKm: ringKm,
      radiusKm: 0,
      sunDeg: -30,
      side: 'right',
    }),
    'reach',
    'radar sees at night',
  );
  assert.equal(
    coverageOf({
      field: radar,
      sensor: RADAR,
      closestKm: ringKm,
      radiusKm: 0,
      sunDeg: 30,
      side: 'left',
    }),
    null,
    'not on the side it looks to',
  );
  assert.equal(
    coverageOf({
      field: sensorField({ ...RADAR, lookSide: 'both' }, 693),
      sensor: RADAR,
      closestKm: ringKm,
      radiusKm: 0,
      sunDeg: 30,
      side: 'left',
    }),
    'reach',
  );
  assert.equal(
    coverageOf({
      field: radar,
      sensor: RADAR,
      closestKm: 20,
      radiusKm: 0,
      ...day,
    }),
    null,
    'under the track, inside its ring',
  );
  assert.equal(
    coverageOf({
      field: radar,
      sensor: RADAR,
      closestKm: 20,
      radiusKm: 400,
      sunDeg: 30,
      side: 'left',
    }),
    'reach',
    'a shape across the track reaches the ring on either side',
  );
  assert.equal(
    coverageOf({
      field: null,
      sensor: null,
      closestKm: 900,
      radiusKm: 0,
      ...day,
    }),
    'overhead',
  );
});

test('past the angles operators usually keep to, a pass is at the edge of its reach', () => {
  const day = { radiusKm: 0, sunDeg: 30, side: 'right' };
  // An agile camera that can point to 45° but usually stays within 30°.
  const agile = sensorField({ ...AGILE, usualOffNadirDeg: 30 }, 500);
  assert.ok(
    Math.abs(agile.usual.outerKm - groundRangeAtOffNadirKm(500, 30)) < 1e-9,
  );
  const at = (field, sensor, closestKm, extra = {}) =>
    coverageOf({ field, sensor, closestKm, ...day, ...extra });
  assert.equal(at(agile, AGILE, groundRangeAtOffNadirKm(500, 25)), 'reach');
  assert.equal(at(agile, AGILE, groundRangeAtOffNadirKm(500, 40)), 'edge');
  assert.equal(
    at(agile, AGILE, groundRangeAtOffNadirKm(500, 40), { sunDeg: -10 }),
    'edge-dark',
  );
  // A shape that reaches back inside the usual limit is in reach.
  assert.equal(
    at(agile, AGILE, groundRangeAtOffNadirKm(500, 40), { radiusKm: 150 }),
    'reach',
  );
  // A radar's usual range, inside the whole range it can use.
  const sar = { ...RADAR, incidenceDeg: [20, 60], usualIncidenceDeg: [25, 45] };
  const radar = sensorField(sar, 600);
  assert.ok(
    Math.abs(radar.outerKm - groundRangeAtIncidenceKm(600, 60)) < 1e-9 &&
      Math.abs(radar.usual.outerKm - groundRangeAtIncidenceKm(600, 45)) < 1e-9,
  );
  assert.equal(at(radar, sar, groundRangeAtIncidenceKm(600, 35)), 'reach');
  assert.equal(at(radar, sar, groundRangeAtIncidenceKm(600, 55)), 'edge');
  assert.equal(at(radar, sar, groundRangeAtIncidenceKm(600, 22)), 'edge');
  // With no usual range, a radar's standard mode is its usual ring.
  const moded = {
    ...RADAR,
    incidenceDeg: [15, 60],
    modes: [{ swathKm: 100, incidenceDeg: [20, 45] }],
  };
  assert.ok(
    Math.abs(
      sensorField(moded, 600).usual.outerKm - groundRangeAtIncidenceKm(600, 45),
    ) < 1e-9,
  );
  // No usual limit, or one as wide as the field: no edge.
  assert.equal('usual' in sensorField(AGILE, 500), false);
  assert.equal('usual' in sensorField(RADAR, 693), false);
  assert.equal(
    'usual' in sensorField({ ...AGILE, usualOffNadirDeg: 45 }, 500),
    false,
  );
});

test('the side of its track the place is on, as the satellite moves', () => {
  const at = { lat: 0, lon: 0 };
  const south = { lat: -0.1, lon: 0 };
  const north = { lat: 0.1, lon: 0 };
  assert.equal(sideOfTrack(at, south, { lat: 0, lon: 1 }), 'left');
  assert.equal(sideOfTrack(at, south, { lat: 0, lon: -1 }), 'right');
  assert.equal(sideOfTrack(at, north, { lat: 0, lon: 1 }), 'right');
  assert.equal(
    sideOfTrack(
      { lat: 0, lon: 179.95 },
      { lat: 0.1, lon: -179.95 },
      { lat: 0, lon: -179.9 },
    ),
    'right',
  );
});

test('a narrow field is never stepped over, and each pass knows its closest approach to a tenth of a second', () => {
  const fromMs = NOON;
  const toMs = NOON + 2 * 86_400_000;
  for (const [satrec, fieldKm] of [
    [ISS, 150],
    [SSO(10, 40), 250],
  ]) {
    const minElevDeg = elevationAtGroundKm(meanAltitudeKm(satrec), fieldKm);
    const passes = findPasses({
      satrec,
      ...KYIV,
      fromMs,
      toMs,
      minElevDeg,
      withTrack: false,
    });
    // Sampled every second: the slow way.
    const up = (ms) =>
      (satelliteStateAt(satrec, ms, KYIV.lat, KYIV.lon)?.elevDeg ?? -90) >=
      minElevDeg;
    let rises = 0;
    let was = up(fromMs);
    for (let ms = fromMs + 1000; ms <= toMs; ms += 1000) {
      const is = up(ms);
      if (is && !was) rises += 1;
      was = is;
    }
    assert.ok(rises > 0, `the orbit comes within ${fieldKm} km in two days`);
    assert.equal(passes.length, rises);
    for (const pass of passes) {
      let bestKm = Infinity;
      for (
        let ms = pass.closestMs - 3000;
        ms <= pass.closestMs + 3000;
        ms += 100
      )
        bestKm = Math.min(
          bestKm,
          satelliteStateAt(satrec, ms, KYIV.lat, KYIV.lon).groundKm,
        );
      assert.ok(
        pass.closestKm <= bestKm + 0.05,
        `${pass.closestKm} against ${bestKm}`,
      );
      assert.ok(pass.closestKm <= fieldKm + 5);
      assert.ok(pass.side === 'left' || pass.side === 'right');
    }
  }
});

test('passTrack takes a coarser step for a long pass', () => {
  const pass = { riseMs: NOON, setMs: NOON + 3_600_000 };
  assert.equal(passTrack(ISS, KYIV.lat, KYIV.lon, pass, 600).length, 7);
  assert.equal(passTrack(ISS, KYIV.lat, KYIV.lon, pass).length, 193);
});

test('across a track: right of the way it moves is positive, left negative', () => {
  const northbound = { lat: 0, lon: 0, headingDeg: 0 };
  const east = { lat: 0, lon: 1 };
  assert.ok(Math.abs(crossTrackKm(northbound, east) - 111.2) < 0.5);
  assert.ok(
    Math.abs(crossTrackKm({ ...northbound, headingDeg: 180 }, east) + 111.2) <
      0.5,
  );
  // Along the track itself is no distance across it.
  assert.ok(Math.abs(crossTrackKm(northbound, { lat: 5, lon: 0 })) < 1e-6);
  // Each pass knows its ground point and heading at its closest approach,
  // and the place lies its closest distance across, on its side.
  const passes = findPasses({
    satrec: ISS,
    ...KYIV,
    fromMs: NOON,
    toMs: NOON + 24 * 3_600_000,
    withTrack: false,
  });
  assert.ok(passes.length > 0);
  for (const pass of passes) {
    const across = crossTrackKm(pass.ground, KYIV);
    assert.ok(
      Math.abs(Math.abs(across) - pass.closestKm) < 2,
      `${across} vs ${pass.closestKm}`,
    );
    assert.equal(across > 0 ? 'right' : 'left', pass.side);
  }
});

test('a long shape is judged by the ground it covers across the track, not by a circle round its centre', () => {
  const field = sensorField(PUSHBROOM, 786);
  const ground = { lat: 0, lon: 0, headingDeg: 0 };
  // A line 900 km long running beside the track, 400 km to its right: its
  // farthest point is 980 km from its centre.
  const beside = [
    { lat: -4, lon: 3.6 },
    { lat: 4, lon: 3.6 },
  ];
  const day = { field, sensor: PUSHBROOM, sunDeg: 30 };
  assert.equal(
    coverageOf({ ...day, closestKm: 400, radiusKm: 980, side: 'right' }),
    'swath',
    'a circle that big takes in the whole swath',
  );
  assert.equal(
    passCoverage({
      ...day,
      acrossKm: placeAcrossKm({
        closestKm: 400,
        side: 'right',
        radiusKm: 980,
        ground,
        points: beside,
      }),
    }),
    null,
    'the line itself never comes within 145 km of the track',
  );
  // A line across the track is in the swath, right under it.
  const across = passCoverage({
    ...day,
    acrossKm: placeAcrossKm({
      closestKm: 0,
      side: 'right',
      ground,
      points: [
        { lat: 0, lon: -2 },
        { lat: 0, lon: 2 },
      ],
    }),
  });
  assert.equal(across.coverage, 'swath');
  assert.equal(across.aimKm, 0);
  // Without points (or a ground point), the circle stands in.
  assert.deepEqual(
    placeAcrossKm({ closestKm: 100, side: 'left', radiusKm: 30 }),
    [-130, -70],
  );
});

test('where a pass would look: the place’s ground nearest the track inside the ring it is judged by', () => {
  const radar = sensorField(RADAR, 693);
  const at = (field, acrossKm) =>
    passCoverage({ field, sensor: RADAR, sunDeg: 30, acrossKm });
  // From 200 to 400 km right of a right-looking radar: it looks at the
  // ring's near edge, not at the place's.
  const right = at(radar, [200, 400]);
  assert.equal(right.coverage, 'reach');
  assert.ok(Math.abs(right.aimKm - radar.innerKm) < 1e-9);
  assert.deepEqual(right.ring, {
    innerKm: radar.innerKm,
    outerKm: radar.outerKm,
  });
  assert.equal(at(radar, [-500, -300]), null, 'on the side it never looks to');
  const both = sensorField({ ...RADAR, lookSide: 'both' }, 693);
  assert.ok(Math.abs(at(both, [-500, -300]).aimKm + both.innerKm) < 1e-9);
  // In reach of the usual ring: the angle is taken there, not at the edge.
  const usual = sensorField(
    { ...RADAR, incidenceDeg: [20, 60], usualIncidenceDeg: [25, 45] },
    600,
  );
  const wide = at(usual, [100, 900]);
  assert.equal(wide.coverage, 'reach');
  assert.ok(Math.abs(wide.aimKm - usual.usual.innerKm) < 1e-9);
  assert.equal(wide.ring.outerKm, usual.usual.outerKm);
  const edge = at(usual, [usual.usual.outerKm + 20, usual.outerKm]);
  assert.equal(edge.coverage, 'edge');
  assert.ok(Math.abs(edge.aimKm - (usual.usual.outerKm + 20)) < 1e-9);
  assert.equal(edge.ring.outerKm, usual.outerKm, 'the whole ring at the edge');
  // The incidence there is the off-nadir angle plus the earth's curve.
  assert.ok(
    Math.abs(incidenceAtGroundKm(693, groundRangeAtIncidenceKm(693, 35)) - 35) <
      1e-9,
  );
});

test('a radar on a standing plan has a swath: its standard ring on the side it usually looks to', () => {
  const standing = {
    ...RADAR,
    incidenceDeg: [18.3, 47],
    usualIncidenceDeg: [29.1, 46],
    modes: [{ swathKm: 80 }, { swathKm: 250, incidenceDeg: [29.1, 46] }],
    standardMode: 1,
    tasked: false,
  };
  const field = sensorField(standing, 693);
  assert.equal(field.kind, 'swath');
  assert.equal(field.side, 'right');
  assert.ok(
    Math.abs(field.innerKm - groundRangeAtIncidenceKm(693, 29.1)) < 1e-9,
  );
  assert.ok(Math.abs(field.outerKm - groundRangeAtIncidenceKm(693, 46)) < 1e-9);
  assert.equal('usual' in field, false, 'a standing plan has no edge');
  // Able to look both ways, it keeps to the side it usually looks to.
  assert.equal(
    sensorField({ ...standing, lookSide: 'both', usualLookSide: 'right' }, 693)
      .side,
    'right',
  );
  // A radar that is pointed where it is tasked still has a reach.
  assert.equal(sensorField({ ...standing, tasked: true }, 693).kind, 'reach');
});
