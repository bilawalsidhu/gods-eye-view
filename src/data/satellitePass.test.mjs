// src/data/satellitePass.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { json2satrec, twoline2satrec, propagate } from 'satellite.js';
import {
  findNextSatellitePass,
  hasVisibleInterval,
  visibleSpan,
  lookAnglesAt,
  solarPositionECI,
  isSatelliteSunlit,
  observerSolarElevation,
  isObserverDark,
} from './satellitePass.js';

// Canonical archived ISS TLE (epoch 2008-09-20 ~12:25 UTC).
const L1 =
  '1 25544U 98067A   08264.51782528 -.00002182  00000-0 -11606-4 0  2927';
const L2 =
  '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.72125391563537';
const AUSTIN = { latDeg: 30.2672, lonDeg: -97.7431 };
const FROM_MS = Date.UTC(2008, 8, 20, 12, 30, 0);

test('solarPositionECI matches the Sun at J2000.0', () => {
  // Reference: Cesium Simon1994PlanetaryPositions at 2000-01-01 12:00 UTC
  // gives RA 281.289°, Dec -23.033°.
  const j2000 = solarPositionECI(Date.UTC(2000, 0, 1, 12, 0, 0));
  assert.ok(
    Math.abs(j2000.raDeg - 281.289) < 0.05,
    `RA ${j2000.raDeg}° within 0.05°`,
  );
  assert.ok(
    Math.abs(j2000.decDeg - -23.033) < 0.05,
    `Dec ${j2000.decDeg}° within 0.05°`,
  );
});

test('solarPositionECI calculates reasonable solar coordinates across seasons', () => {
  // Near Autumnal Equinox (Sept 22, 2020): declination ≈ 0°
  const equinox = solarPositionECI(Date.UTC(2020, 8, 22, 12, 0, 0));
  assert.ok(
    Math.abs(equinox.decDeg) < 1.0,
    'declination near equinox must be close to 0°',
  );

  // Near Summer Solstice (June 21, 2020): declination ≈ +23.44°
  const solsticeSummer = solarPositionECI(Date.UTC(2020, 5, 21, 12, 0, 0));
  assert.ok(
    Math.abs(solsticeSummer.decDeg - 23.44) < 0.5,
    'summer declination ≈ 23.44°',
  );

  // Near Winter Solstice (Dec 21, 2020): declination ≈ -23.44°
  const solsticeWinter = solarPositionECI(Date.UTC(2020, 11, 21, 12, 0, 0));
  assert.ok(
    Math.abs(solsticeWinter.decDeg - -23.44) < 0.5,
    'winter declination ≈ -23.44°',
  );
});

test('observerSolarElevation distinguishes local noon from local midnight', () => {
  // Greenwich noon on equinox: solar elevation should be close to 90 - lat
  const greenwichNoon = observerSolarElevation(
    51.5,
    0,
    Date.UTC(2020, 8, 22, 12, 0, 0),
  );
  assert.ok(greenwichNoon > 30, 'sun must be well above horizon at local noon');

  // Greenwich midnight: solar elevation must be deeply negative
  const greenwichMidnight = observerSolarElevation(
    51.5,
    0,
    Date.UTC(2020, 8, 22, 0, 0, 0),
  );
  assert.ok(
    greenwichMidnight < -20,
    'sun must be well below horizon at midnight',
  );
  assert.ok(isObserverDark(51.5, 0, Date.UTC(2020, 8, 22, 0, 0, 0), -6));
});

test('isSatelliteSunlit accurately computes cylindrical umbra shadow', () => {
  const summerDate = Date.UTC(2020, 5, 21, 12, 0, 0);
  const sun = solarPositionECI(summerDate);
  const sunLen = Math.hypot(sun.x, sun.y, sun.z);
  const sx = sun.x / sunLen;
  const sy = sun.y / sunLen;
  const sz = sun.z / sunLen;

  // Point toward the Sun: must be sunlit
  const daysideSat = { x: 7000 * sx, y: 7000 * sy, z: 7000 * sz };
  assert.equal(isSatelliteSunlit(daysideSat, summerDate), true);

  // Point directly in Earth shadow (opposite Sun, r = 6700 km, < Earth radius offset): must be eclipsed
  const shadowedSat = { x: -6700 * sx, y: -6700 * sy, z: -6700 * sz };
  assert.equal(isSatelliteSunlit(shadowedSat, summerDate), false);

  // Point on night side but high altitude / far perpendicular to shadow axis (> 6371 km): must be sunlit
  const highAltSat = { x: -6700 * sx + 10000, y: -6700 * sy, z: -6700 * sz };
  assert.equal(isSatelliteSunlit(highAltSat, summerDate), true);
});

test('isSatelliteSunlit accurately identifies SGP4 orbital shadow entry and exit', () => {
  const satrec = twoline2satrec(L1, L2);
  // Minute 17 after FROM_MS (1221914820000): ISS is inside Earth umbra shadow cone
  const tShadowed = FROM_MS + 17 * 60_000;
  const pvShadowed = propagate(satrec, new Date(tShadowed));
  assert.equal(
    isSatelliteSunlit(pvShadowed.position, tShadowed),
    false,
    'ISS must be eclipsed in Earth umbra during orbital night',
  );

  // Minute 18 after FROM_MS (1221914880000): ISS emerges from umbra into sunlight
  const tSunlit = FROM_MS + 18 * 60_000;
  const pvSunlit = propagate(satrec, new Date(tSunlit));
  assert.equal(
    isSatelliteSunlit(pvSunlit.position, tSunlit),
    true,
    'ISS must be illuminated upon orbital sunrise',
  );
});

test('findNextSatellitePass resolves pass boundaries with sub-second precision', () => {
  const satrec = twoline2satrec(L1, L2);
  const pass = findNextSatellitePass({
    satrec,
    ...AUSTIN,
    fromMs: FROM_MS,
    minElevDeg: 10,
  });
  assert.ok(pass, 'expected a pass within 24h at Austin for ISS');
  assert.ok(pass.riseMs > FROM_MS);
  assert.ok(pass.riseMs < pass.maxElevMs && pass.maxElevMs < pass.setMs);
  assert.ok(pass.maxElevDeg >= 10);
  assert.ok(pass.riseAzDeg >= 0 && pass.riseAzDeg < 360);

  // Verify bisection accuracy at rise time:
  const beforeRise = lookAnglesAt(
    satrec,
    pass.riseMs - 1000,
    AUSTIN.latDeg,
    AUSTIN.lonDeg,
  );
  const atRise = lookAnglesAt(
    satrec,
    pass.riseMs,
    AUSTIN.latDeg,
    AUSTIN.lonDeg,
  );
  const afterRise = lookAnglesAt(
    satrec,
    pass.riseMs + 1000,
    AUSTIN.latDeg,
    AUSTIN.lonDeg,
  );
  assert.ok(
    beforeRise && beforeRise.elevDeg < 10.05,
    'elevation before riseMs must be below threshold',
  );
  assert.ok(
    atRise && Math.abs(atRise.elevDeg - 10) < 0.2,
    'elevation at riseMs must be within 0.2° of 10°',
  );
  assert.ok(
    afterRise && afterRise.elevDeg > 9.95,
    'elevation after riseMs must be rising above threshold',
  );

  // Verify bisection accuracy at set time:
  const beforeSet = lookAnglesAt(
    satrec,
    pass.setMs - 1000,
    AUSTIN.latDeg,
    AUSTIN.lonDeg,
  );
  const atSet = lookAnglesAt(satrec, pass.setMs, AUSTIN.latDeg, AUSTIN.lonDeg);
  const afterSet = lookAnglesAt(
    satrec,
    pass.setMs + 1000,
    AUSTIN.latDeg,
    AUSTIN.lonDeg,
  );
  assert.ok(
    beforeSet && beforeSet.elevDeg > 9.95,
    'elevation before setMs must be above threshold',
  );
  assert.ok(
    atSet && Math.abs(atSet.elevDeg - 10) < 0.2,
    'elevation at setMs must be within 0.2° of 10°',
  );
  assert.ok(
    afterSet && afterSet.elevDeg < 10.05,
    'elevation after setMs must be below threshold',
  );

  // Parabolic culmination accuracy: max elevation must be peak
  assert.ok(pass.maxElevDeg >= atRise.elevDeg);
  assert.ok(pass.maxElevDeg >= atSet.elevDeg);
});

test('findNextSatellitePass skips non-visible passes when requireVisible is true', () => {
  const satrec = twoline2satrec(L1, L2);
  const geometricPass = findNextSatellitePass({
    satrec,
    ...AUSTIN,
    fromMs: FROM_MS,
    minElevDeg: 10,
    requireVisible: false,
  });
  assert.ok(geometricPass);

  const visiblePass = findNextSatellitePass({
    satrec,
    ...AUSTIN,
    fromMs: FROM_MS,
    minElevDeg: 10,
    horizonHours: 72,
    requireVisible: true,
  });

  assert.ok(visiblePass, 'expected at least one visible pass within horizon');
  assert.equal(visiblePass.visible, true);
  assert.ok(visiblePass.riseMs >= geometricPass.riseMs);
});

test('findNextSatellitePass samples the peak at fineStepSec', () => {
  const satrec = twoline2satrec(L1, L2);
  const opts = { satrec, ...AUSTIN, fromMs: FROM_MS, minElevDeg: 10 };
  const fine = findNextSatellitePass({ ...opts, fineStepSec: 1 });
  const coarse = findNextSatellitePass({ ...opts, fineStepSec: 10 });
  assert.ok(fine && coarse);
  // The step is used: peak samples differ.
  assert.notEqual(fine.maxElevMs, coarse.maxElevMs);
  // Rise comes from bisection, so it does not depend on the step.
  assert.ok(Math.abs(fine.riseMs - coarse.riseMs) < 1000);
  // Parabolic refinement keeps 10s sampling close to the 1s peak.
  assert.ok(Math.abs(fine.maxElevMs - coarse.maxElevMs) < 1000);
  assert.ok(Math.abs(fine.maxElevDeg - coarse.maxElevDeg) < 0.01);
});

test('invalid numerical search options return promptly without unbounded scans', () => {
  const satrec = twoline2satrec(L1, L2);
  const options = { satrec, ...AUSTIN, fromMs: FROM_MS };
  for (const change of [
    { coarseStepSec: 0 },
    { coarseStepSec: -1 },
    { horizonHours: Infinity },
    { horizonHours: 86 },
    { fineStepSec: NaN },
    { latDeg: 91 },
    { fromMs: NaN },
  ]) {
    assert.equal(findNextSatellitePass({ ...options, ...change }), null);
  }
});

test('visibility catches a short overlap between shadow exit and dawn', () => {
  assert.equal(
    hasVisibleInterval(0, 5000, (t) => [t >= 2400, t <= 2500]),
    true,
  );
  assert.equal(
    hasVisibleInterval(0, 5000, (t) => [t >= 2500, t <= 2400]),
    false,
  );
});

test('a slow orbit keeps its long pass exact: rise, set and peak (navigation-like, about 2 orbits a day)', () => {
  // GPS-like elements for the same 2008 epoch as the ISS above.
  const satrec = twoline2satrec(
    '1 24876U 97035A   08264.20231936  .00000024  00000-0  10000-3 0  4392',
    '2 24876  55.4542 182.2364 0039437 115.0428 245.4086  2.00563208 81375',
  );
  const elevAt = (ms) =>
    lookAnglesAt(satrec, ms, AUSTIN.latDeg, AUSTIN.lonDeg).elevDeg;
  let pass = findNextSatellitePass({ satrec, ...AUSTIN, fromMs: FROM_MS });
  // A pass already up at the start is clipped there: take the next whole one.
  if (pass && pass.riseMs === FROM_MS)
    pass = findNextSatellitePass({
      satrec,
      ...AUSTIN,
      fromMs: pass.setMs + 1000,
    });
  assert.ok(pass && pass.setMs - pass.riseMs > 3_600_000, 'a pass of hours');
  assert.ok(
    elevAt(pass.riseMs - 2000) < 10 && elevAt(pass.riseMs + 2000) >= 10,
  );
  assert.ok(elevAt(pass.setMs - 2000) >= 10 && elevAt(pass.setMs + 2000) < 10);
  let best = { ms: pass.riseMs, deg: -90 };
  for (let ms = pass.riseMs; ms <= pass.setMs; ms += 1000) {
    const deg = elevAt(ms);
    if (deg > best.deg) best = { ms, deg };
  }
  assert.ok(
    Math.abs(pass.maxElevDeg - best.deg) < 0.02,
    `peak ${pass.maxElevDeg}° against ${best.deg}°`,
  );
  assert.ok(Math.abs(pass.maxElevMs - best.ms) < 120_000);
});

test('a slow but eccentric orbit keeps its fast perigee pass exact (Molniya-like, about 2 orbits a day)', () => {
  const satrec = twoline2satrec(
    '1 24876U 97035A   08264.20231936  .00000024  00000-0  10000-3 0  4392',
    '2 24876  63.4000 182.2364 7400000 270.0000 245.4086  2.00600000 81375',
  );
  const latDeg = -62;
  let short = 0;
  let worst = 0;
  for (let lonDeg = -180; lonDeg < 180; lonDeg += 20) {
    const pass = findNextSatellitePass({
      satrec,
      latDeg,
      lonDeg,
      fromMs: FROM_MS,
      horizonHours: 48,
    });
    if (!pass || pass.setMs - pass.riseMs > 20 * 60_000) continue;
    short += 1;
    let best = -90;
    for (let ms = pass.riseMs; ms <= pass.setMs; ms += 1000)
      best = Math.max(best, lookAnglesAt(satrec, ms, latDeg, lonDeg).elevDeg);
    worst = Math.max(worst, Math.abs(pass.maxElevDeg - best));
  }
  assert.ok(short >= 3, `${short} perigee passes`);
  // The 5 s walk is within about 0.05° here; a 30 s one was 6.7° off.
  assert.ok(worst < 0.1, `peak off by ${worst.toFixed(3)}°`);
});

test('a slow pass still climbing when the window ends peaks at the window end, not at the last step before it', () => {
  const satrec = twoline2satrec(
    '1 24876U 97035A   08264.20231936  .00000024  00000-0  10000-3 0  4392',
    '2 24876  55.4542 182.2364 0039437 115.0428 245.4086  2.00563208 81375',
  );
  let whole = findNextSatellitePass({ satrec, ...AUSTIN, fromMs: FROM_MS });
  if (whole && whole.riseMs === FROM_MS)
    whole = findNextSatellitePass({
      satrec,
      ...AUSTIN,
      fromMs: whole.setMs + 1000,
    });
  assert.ok(whole && whole.maxElevMs - whole.riseMs > 30 * 60_000);
  // The window ends 20 min 13 s after the rise, well before the peak.
  const fromMs = whole.riseMs - 60_000;
  const endMs = whole.riseMs + 20 * 60_000 + 13_000;
  const cut = findNextSatellitePass({
    satrec,
    ...AUSTIN,
    fromMs,
    horizonHours: (endMs - fromMs) / 3_600_000,
  });
  const atEnd = lookAnglesAt(satrec, endMs, AUSTIN.latDeg, AUSTIN.lonDeg);
  assert.equal(cut.setMs, endMs);
  assert.ok(
    Math.abs(cut.maxElevMs - endMs) <= 1000,
    `peak ${Math.round((endMs - cut.maxElevMs) / 1000)} s before the window end`,
  );
  assert.ok(Math.abs(cut.maxElevDeg - atEnd.elevDeg) < 0.01);
});

test('visibility looks at each sampled moment once, every 5 s on a pass of up to an hour', () => {
  let calls = 0;
  const never = () => {
    calls += 1;
    return [true, false];
  };
  assert.equal(hasVisibleInterval(0, 600_000, never), false);
  assert.equal(calls, 121);
});

test('visibility on a long pass samples at a step that grows with it, and still finds a short overlap', () => {
  const hours5 = 5 * 3_600_000;
  let calls = 0;
  assert.equal(
    hasVisibleInterval(0, hours5, () => {
      calls += 1;
      return [true, false];
    }),
    false,
  );
  assert.ok(calls <= 721, `${calls} looks at a 5 h pass`);
  // Sunlit until the middle, dark from 3 s before it: 3 s of overlap.
  const middle = hours5 / 2 + 7_000;
  assert.equal(
    hasVisibleInterval(0, hours5, (t) => [t <= middle, t >= middle - 3000]),
    true,
  );
  assert.equal(
    hasVisibleInterval(0, hours5, (t) => [t <= middle - 3000, t >= middle]),
    false,
  );
});

test('a pass already underway clips rise to the requested start', () => {
  const satrec = twoline2satrec(L1, L2);
  const first = findNextSatellitePass({ satrec, ...AUSTIN, fromMs: FROM_MS });
  const clipped = findNextSatellitePass({
    satrec,
    ...AUSTIN,
    fromMs: first.maxElevMs,
  });
  assert.equal(clipped.riseMs, first.maxElevMs);
  assert.ok(clipped.setMs >= clipped.riseMs);
  assert.ok(
    clipped.maxElevMs >= clipped.riseMs && clipped.maxElevMs <= clipped.setMs,
  );
});

test('an ISS pass in shadow at its peak counts as visible for its sunlit last half minute (Strait of Hormuz, 14 Dec 2026)', () => {
  // ISS TLE of epoch 2026-12-14 13:09 UTC. Reference values from Skyfield
  // 1.55 (SGP4, DE421 Sun, WGS84 observer): rise 00:52:08, peak 86.6° at
  // 00:55:28, set 00:58:48; in Earth's shadow until 00:58:07, sunlit from
  // 00:58:17 at 14° in the north-east; the Sun at -25.9° at the peak.
  const satrec = twoline2satrec(
    '1 25544U 98067A   26348.54818617  .00005443  00000-0  10372-3 0  9995',
    '2 25544  51.6313 127.4454 0007106 128.3373 231.8255 15.49873516599715',
  );
  const hormuz = { latDeg: 26.5667, lonDeg: 56.25 };
  const at = (hms) => Date.parse(`2026-12-14T${hms}Z`);
  const pass = findNextSatellitePass({
    satrec,
    ...hormuz,
    fromMs: at('00:30:00'),
    minElevDeg: 10,
    horizonHours: 24,
  });
  assert.ok(Math.abs(pass.riseMs - at('00:52:08')) < 2000);
  assert.ok(Math.abs(pass.maxElevMs - at('00:55:28')) < 2000);
  assert.ok(Math.abs(pass.setMs - at('00:58:48')) < 2000);
  assert.ok(Math.abs(pass.maxElevDeg - 86.6) < 0.2);
  assert.ok(
    Math.abs(observerSolarElevation(26.5667, 56.25, pass.maxElevMs) - -25.9) <
      0.1,
  );
  assert.equal(pass.sunlit, false, 'in shadow at the peak');
  assert.equal(pass.observerDark, true);
  const sunlitAt = (ms) =>
    isSatelliteSunlit(lookAnglesAt(satrec, ms, 26.5667, 56.25).satECI, ms);
  for (let ms = pass.riseMs; ms <= at('00:57:50'); ms += 10_000) {
    assert.equal(sunlitAt(ms), false, new Date(ms).toISOString());
  }
  for (const hms of ['00:58:25', '00:58:35', '00:58:45']) {
    assert.equal(sunlitAt(at(hms)), true, hms);
  }
  assert.equal(pass.visible, true, 'sunlit under a dark sky before it sets');
  // The stretch that can be seen: from leaving the shadow until it sets,
  // low in the north-east, under a sky dark all pass.
  assert.ok(
    pass.visibleFromMs > at('00:57:55') && pass.visibleFromMs < at('00:58:20'),
    new Date(pass.visibleFromMs).toISOString(),
  );
  assert.ok(Math.abs(pass.visibleToMs - pass.setMs) < 1000);
  assert.ok(
    pass.visibleFromAzDeg > 30 && pass.visibleFromAzDeg < 60,
    String(pass.visibleFromAzDeg),
  );
  assert.ok(
    pass.visibleMaxElevDeg > 12 && pass.visibleMaxElevDeg < 16,
    String(pass.visibleMaxElevDeg),
  );
  assert.equal(pass.everDark, true);
});

test('the visible stretch of a pass: all of it, none, a late or early part, or a middle part', () => {
  const span = (sunlit, dark) =>
    visibleSpan(0, 600_000, (t) => [sunlit(t), dark(t)]);
  const always = () => true;
  assert.deepEqual(span(always, always), {
    from: 0,
    to: 600_000,
    again: false,
  });
  assert.equal(
    span(() => false, always),
    null,
    'in shadow throughout',
  );
  assert.equal(
    span(always, () => false),
    null,
    'in daylight throughout',
  );
  const late = span((t) => t >= 512_345, always);
  assert.ok(
    Math.abs(late.from - 512_345) <= 20 && late.to === 600_000,
    JSON.stringify(late),
  );
  const early = span((t) => t <= 87_654, always);
  assert.ok(
    early.from === 0 && Math.abs(early.to - 87_654) <= 20,
    JSON.stringify(early),
  );
  // Dark from 200 s (dusk), in shadow from 300 s.
  const middle = span(
    (t) => t <= 300_000,
    (t) => t >= 200_000,
  );
  assert.ok(
    Math.abs(middle.from - 200_000) <= 20 &&
      Math.abs(middle.to - 300_000) <= 20,
    JSON.stringify(middle),
  );
  // A 3 s overlap between two samples is still found.
  const short = span(
    (t) => t >= 2400,
    (t) => t <= 2500,
  );
  assert.ok(short && short.to - short.from < 200, JSON.stringify(short));
});

test('a pass that cannot be seen says whether the sky was dark at any point of it', () => {
  const satrec = twoline2satrec(
    '1 25544U 98067A   26348.54818617  .00005443  00000-0  10372-3 0  9995',
    '2 25544  51.6313 127.4454 0007106 128.3373 231.8255 15.49873516599715',
  );
  const passFrom = (iso) =>
    findNextSatellitePass({
      satrec,
      latDeg: 26.5667,
      lonDeg: 56.25,
      fromMs: Date.parse(iso),
      minElevDeg: 10,
      horizonHours: 24,
    });
  const day = passFrom('2026-12-14T08:00:00Z'); // rises 09:03Z, 13:03 local
  assert.equal(day.visible, false);
  assert.equal(day.everDark, false, 'daylight all pass');
  assert.equal(day.visibleFromMs, null);
  assert.equal(day.visibleToMs, null);
  const night = passFrom('2026-12-14T23:30:00Z'); // rises 00:04Z, 04:04 local
  assert.equal(night.visible, false);
  assert.equal(night.everDark, true, "dark sky, in Earth's shadow");
  assert.equal(night.visibleFromMs, null);
});

test("a pass with Earth's shadow inside its visible part reports the first stretch and that it is seen again", () => {
  const MIN = 60_000;
  const span = visibleSpan(0, 240 * MIN, (t) => [
    t < 90 * MIN || t >= 150 * MIN,
    true,
  ]);
  assert.ok(
    span.from === 0 && Math.abs(span.to - 90 * MIN) <= 20 && span.again,
    JSON.stringify(span),
  );
});

// Public elements (OMM), epochs 13 and 14 Dec 2026.
const GPS_PRN19 = {
  OBJECT_NAME: 'GPS BIIR-11 (PRN 19)',
  OBJECT_ID: '2004-009A',
  EPOCH: '2026-12-13T06:10:03.130752',
  MEAN_MOTION: 2.00570235,
  ECCENTRICITY: 0.0119401,
  INCLINATION: 54.6908,
  RA_OF_ASC_NODE: 268.4352,
  ARG_OF_PERICENTER: 178.3947,
  MEAN_ANOMALY: 93.5974,
  EPHEMERIS_TYPE: 0,
  CLASSIFICATION_TYPE: 'U',
  NORAD_CAT_ID: 28190,
  ELEMENT_SET_NO: 999,
  REV_AT_EPOCH: 16653,
  BSTAR: 0,
  MEAN_MOTION_DOT: -2.6e-7,
  MEAN_MOTION_DDOT: 0,
};
const NSS10 = {
  OBJECT_NAME: 'NSS-10',
  OBJECT_ID: '2005-003A',
  EPOCH: '2026-12-14T01:59:48.848064',
  MEAN_MOTION: 1.00272386,
  ECCENTRICITY: 0.0004363,
  INCLINATION: 6.8917,
  RA_OF_ASC_NODE: 68.2331,
  ARG_OF_PERICENTER: 196.8,
  MEAN_ANOMALY: 170.2395,
  EPHEMERIS_TYPE: 0,
  CLASSIFICATION_TYPE: 'U',
  NORAD_CAT_ID: 28526,
  ELEMENT_SET_NO: 999,
  REV_AT_EPOCH: 5496,
  BSTAR: 0,
  MEAN_MOTION_DOT: -0.00000234,
  MEAN_MOTION_DDOT: 0,
};
const LONDON = { latDeg: 51.5, lonDeg: -0.13 };
// Crossings are resolved to 20 ms, so the stretch's own ends may sit a few
// milliseconds outside it; look from a second in.
const hiddenMsInside = (satrec, pass) => {
  let hidden = 0;
  const last = pass.visibleToMs - 1000;
  for (let t = pass.visibleFromMs + 1000; t <= last; t += 15_000) {
    const look = lookAnglesAt(satrec, t, LONDON.latDeg, LONDON.lonDeg);
    const seen =
      Boolean(look && isSatelliteSunlit(look.satECI, t)) &&
      isObserverDark(LONDON.latDeg, LONDON.lonDeg, t);
    if (!seen) hidden += 15_000;
  }
  return hidden;
};

test("a navigation satellite that passes through Earth's shadow mid-pass is not visible throughout (GPS over London, 15 Dec 2026)", () => {
  const satrec = json2satrec(GPS_PRN19);
  const pass = findNextSatellitePass({
    satrec,
    ...LONDON,
    fromMs: Date.UTC(2026, 11, 15, 20),
    horizonHours: 24,
  });
  assert.equal(pass.visible, true);
  assert.equal(hiddenMsInside(satrec, pass), 0, 'no shadow inside the stretch');
  assert.ok(pass.visibleToMs < pass.setMs - 600_000, 'ends well before set');
  assert.equal(pass.visibleAgain, true);
});

test('a geostationary window that starts and ends in daylight still knows the night came (NSS-10 over London)', () => {
  const satrec = json2satrec(NSS10);
  const pass = findNextSatellitePass({
    satrec,
    ...LONDON,
    fromMs: Date.UTC(2026, 11, 15, 12),
    horizonHours: 24,
  });
  assert.equal(pass.visible, true);
  assert.equal(pass.everDark, true);
  assert.equal(hiddenMsInside(satrec, pass), 0, 'the stretch is one night');
});
