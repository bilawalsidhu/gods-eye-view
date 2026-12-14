import test from 'node:test';
import assert from 'node:assert/strict';
import { featureReference } from './geometry.js';
import { rhumbLine } from '../../geo/rhumb.js';

const RADIANS = Math.PI / 180;

/** The line's middle as it was worked out before: a rhumb line per leg. */
function referenceMiddle(lines) {
  let best = null;
  let bestLength = 0;
  for (const line of lines) {
    const points = [];
    for (const c of line) {
      if (!Array.isArray(c) || c.length < 2) continue;
      const lon = Number(c[0]);
      const lat = Number(c[1]);
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      points.push({ lon: lon * RADIANS, lat: lat * RADIANS });
    }
    const legs = [];
    let length = 0;
    for (let i = 1; i < points.length; i++) {
      const leg = rhumbLine(points[i - 1], points[i]);
      legs.push(leg);
      length += leg.distance;
    }
    if (length > bestLength) {
      bestLength = length;
      best = legs;
    }
  }
  if (!best) return null;
  let left = bestLength / 2;
  for (const leg of best) {
    if (left <= leg.distance) {
      const p = leg.at(left);
      return { lon: p.lon / RADIANS, lat: p.lat / RADIANS };
    }
    left -= leg.distance;
  }
  const last = best[best.length - 1];
  const p = last.at(last.distance);
  return { lon: p.lon / RADIANS, lat: p.lat / RADIANS };
}

test("a cable's reference is halfway along its longest part, bit for bit as each leg's rhumb line puts it", () => {
  let seed = 11;
  const random = () =>
    (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const lineOf = (n) => {
    const out = [];
    let lon = -180 + 360 * random();
    let lat = -70 + 140 * random();
    for (let i = 0; i < n; i++) {
      const r = random();
      if (r < 0.15)
        lat += 0; // due east or west: along a parallel
      else lat = Math.max(-85, Math.min(85, lat + (random() - 0.5) * 6));
      lon += (random() - 0.4) * 8;
      if (lon > 180) lon -= 360; // across the antimeridian
      out.push(r < 0.03 ? ['x', 'y'] : r < 0.05 ? [lon] : [lon, lat]);
    }
    return out;
  };
  let checked = 0;
  for (let k = 0; k < 400; k++) {
    const multi = k % 3 === 0;
    const coordinates = multi
      ? [lineOf(2 + (k % 9)), lineOf(3 + (k % 40)), lineOf(1)]
      : lineOf(2 + (k % 60));
    const feature = {
      type: 'Feature',
      properties: {},
      geometry: { type: multi ? 'MultiLineString' : 'LineString', coordinates },
    };
    const want = referenceMiddle(multi ? coordinates : [coordinates]);
    const got = featureReference(feature);
    if (!want) continue;
    assert.ok(
      Object.is(got.lon, want.lon) && Object.is(got.lat, want.lat),
      `case ${k}`,
    );
    // Asked again, even of a new feature sharing its geometry (each load
    // makes its features anew), the same answer, worked out once.
    assert.equal(featureReference({ ...feature }), got);
    checked++;
  }
  assert.ok(checked > 300, `${checked} lines checked`);
  // A line with no length has none of its own: the mean of its coordinates.
  const still = {
    geometry: {
      type: 'LineString',
      coordinates: [
        [10, 20],
        [10, 20],
      ],
    },
  };
  assert.deepEqual(featureReference(still), { lon: 10, lat: 20 });
});
