// Supplied trajectory fixes meet the orbit without a sharp hook: no turn over
// 20 degrees between ascent samples and none over 15 degrees at the junction.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPaths } from './paths.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import {
  acosClamped,
  dot,
  magnitude,
  normalize,
  sub,
} from '../../geo/vector.js';

const D = Math.PI / 180;
const angle = (a, b) =>
  acosClamped(dot(a, b) / (magnitude(a) * magnitude(b))) / D;
function dest(lat, lon, azDeg, km) {
  const d = km / 6371,
    az = azDeg * D,
    p1 = lat * D,
    l1 = lon * D;
  const p2 = Math.asin(
    Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(az),
  );
  const l2 =
    l1 +
    Math.atan2(
      Math.sin(az) * Math.sin(d) * Math.cos(p1),
      Math.cos(d) - Math.sin(p1) * Math.sin(p2),
    );
  return [p2 / D, l2 / D];
}
const pad = [28.573, -80.649];
const AZ = 44;
const fix = (km, hKm) => {
  const [la, lo] = dest(pad[0], pad[1], AZ, km);
  return fromDegrees(lo, la, hKm * 1000);
};
// A circular 400 km orbit along the same great circle as the ascent.
const u = normalize(fix(1000, 0));
let t = sub(normalize(fix(1100, 0)), u);
const k = dot(t, u);
t = normalize({ x: t.x - k * u.x, y: t.y - k * u.y, z: t.z - k * u.z });
const r = 6_771_000;
const orbit = [];
for (let i = 0; i <= 360; i++) {
  const th = (i - 20) * D;
  orbit.push({
    x: r * (Math.cos(th) * u.x + Math.sin(th) * t.x),
    y: r * (Math.cos(th) * u.y + Math.sin(th) * t.y),
    z: r * (Math.cos(th) * u.z + Math.sin(th) * t.z),
  });
}

for (const [label, fixes] of [
  [
    'five fixes',
    [fix(60, 40), fix(180, 100), fix(400, 160), fix(700, 195), fix(1000, 215)],
  ],
  ['one fix', [fix(1000, 215)]],
]) {
  test(`supplied trajectory (${label}) meets the orbit without a hook`, () => {
    const { ascentPath, animatedOrbitPath } = createPaths().buildMissionPaths(
      fromDegrees(pad[1], pad[0], 0),
      fixes,
      orbit,
      null,
    );
    const n = ascentPath.length;
    let maxTurn = 0;
    for (let i = 1; i < n - 1; i++)
      maxTurn = Math.max(
        maxTurn,
        angle(
          sub(ascentPath[i], ascentPath[i - 1]),
          sub(ascentPath[i + 1], ascentPath[i]),
        ),
      );
    const junction = angle(
      sub(ascentPath[n - 1], ascentPath[n - 2]),
      sub(animatedOrbitPath[1], animatedOrbitPath[0]),
    );
    assert.ok(
      maxTurn < 20,
      `max turn between samples ${maxTurn.toFixed(1)} deg`,
    );
    assert.ok(
      junction < 15,
      `junction with the orbit ${junction.toFixed(1)} deg`,
    );
  });
}
