import test from 'node:test';
import assert from 'node:assert/strict';

import { lonLatToUtm, utmFromEpsg, utmToLonLat } from './utm.js';

/** Small seeded generator so the random points repeat run to run. */
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const angleGap = (a, b) =>
  Math.abs(((((a - b + 180) % 360) + 360) % 360) - 180);

test('utmFromEpsg reads WGS84 UTM codes only', () => {
  assert.deepEqual(utmFromEpsg(32639), { zone: 39, south: false });
  assert.deepEqual(utmFromEpsg(32601), { zone: 1, south: false });
  assert.deepEqual(utmFromEpsg(32760), { zone: 60, south: true });
  assert.deepEqual(utmFromEpsg('32701'), { zone: 1, south: true });
  for (const other of [4326, 3857, 32600, 32661, 32700, 32761, null, 'x'])
    assert.equal(utmFromEpsg(other), null, String(other));
});

test('round trip within 1 mm', () => {
  const random = seeded(20261202);
  for (let i = 0; i < 500; i++) {
    const zone = 1 + Math.floor(random() * 60);
    const south = random() < 0.5;
    const lon = -183 + 6 * zone + (random() * 2 - 1) * 3;
    const lat = (south ? -1 : 1) * random() * 84;
    const [x, y] = lonLatToUtm(lon, lat, { zone, south });
    const [lon2, lat2] = utmToLonLat(x, y, { zone, south });
    assert.ok(
      angleGap(lon2, lon) < 1e-8 && Math.abs(lat2 - lat) < 1e-8,
      `zone ${zone}${south ? 'S' : 'N'} ${lon},${lat} -> ${lon2},${lat2}`,
    );
  }
});

// Reference values from pyproj (EPSG:4326 -> EPSG:32639 and EPSG:32760).
const KNOWN = [
  {
    utm: { zone: 39, south: false },
    lonLat: [51.5, 25.3],
    xy: [550332.062, 2798260.848],
  },
  {
    utm: { zone: 60, south: true },
    lonLat: [178.25, -17.8],
    xy: [632485.252, 8031499.616],
  },
];

test('known point', () => {
  for (const { utm, lonLat, xy } of KNOWN) {
    const [x, y] = lonLatToUtm(lonLat[0], lonLat[1], utm);
    assert.ok(Math.abs(x - xy[0]) <= 0.01, `x ${x} vs ${xy[0]}`);
    assert.ok(Math.abs(y - xy[1]) <= 0.01, `y ${y} vs ${xy[1]}`);
    const [lon, lat] = utmToLonLat(xy[0], xy[1], utm);
    assert.ok(Math.abs(lon - lonLat[0]) < 1e-8, `lon ${lon}`);
    assert.ok(Math.abs(lat - lonLat[1]) < 1e-8, `lat ${lat}`);
  }
});

test('a point across 180° projects into the neighbouring zone', () => {
  // Zone 1's central meridian is -177°, so 179.5° lies 3.5° west of it.
  const [x, y] = lonLatToUtm(179.5, -17.8, { zone: 1, south: true });
  assert.ok(x < 500000 && x > 100000, String(x));
  const [lon, lat] = utmToLonLat(x, y, { zone: 1, south: true });
  assert.ok(angleGap(lon, 179.5) < 1e-8, String(lon));
  assert.ok(Math.abs(lat + 17.8) < 1e-8, String(lat));
});
