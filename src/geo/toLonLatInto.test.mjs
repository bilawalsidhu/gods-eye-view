import test from 'node:test';
import assert from 'node:assert/strict';
import { fromDegrees, LonLat, toLonLatInto } from './ellipsoid.js';
import { hypot2 } from './vector.js';

// Bowring's closed form as toLonLatInto had it, through hypot2.
const A = 6378137;
const B = 6356752.3142451793;
function throughHypot2(p, out) {
  const e2 = 1 - (B * B) / (A * A);
  const ep2 = (A * A) / (B * B) - 1;
  const r = hypot2(p.x, p.y);
  if (r === 0 && p.z === 0) {
    out.lon = Number.NaN;
    out.lat = Number.NaN;
    return;
  }
  out.lon = Math.atan2(p.y, p.x) * (180 / Math.PI);
  const theta = Math.atan2(p.z * A, r * B);
  const s = Math.sin(theta);
  const c = Math.cos(theta);
  out.lat =
    Math.atan2(p.z + ep2 * B * s * s * s, r - e2 * A * c * c * c) *
    (180 / Math.PI);
}

test('toLonLatInto reads every point bit for bit as through hypot2', () => {
  const points = [
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: 6356752 },
    { x: -0, y: 0, z: -6356752 },
    { x: Infinity, y: 1, z: 0 },
    { x: Number.NaN, y: 1, z: 2 },
    { x: 1e-300, y: 1e-300, z: 5 },
  ];
  for (let lon = -180; lon <= 180; lon += 7.3)
    for (let lat = -90; lat <= 90; lat += 4.1)
      for (const h of [-400, 0, 11_000, 420_000, 35_786_000])
        points.push(fromDegrees(lon, lat, h));
  const got = new LonLat();
  const want = { lon: 0, lat: 0 };
  for (const p of points) {
    toLonLatInto(p, got);
    throughHypot2(p, want);
    assert.ok(Object.is(got.lon, want.lon), `lon at ${JSON.stringify(p)}`);
    assert.ok(Object.is(got.lat, want.lat), `lat at ${JSON.stringify(p)}`);
  }
});
