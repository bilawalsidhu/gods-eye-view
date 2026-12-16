/**
 * A detection source's test fixtures, shared by its tests
 * (detectionSource.test.mjs) and its allocation test
 * (detectionSourceReadAllocation.test.mjs).
 */
import { DetectionSource } from '../data/detectionSource.js';

export const CURVE = Object.freeze({
  near: 100_000,
  nearValue: 1.6,
  far: 20_000_000,
  farValue: 0.6,
});
export const ORIENTED = Object.freeze({
  beam: 36,
  length: 40,
  height: 9,
  quadM: 64,
});
export const RECEDE = Object.freeze({
  active: true,
  limbM: 3_500_000,
  strength: 0.5,
  shrink: 1,
});
export const RECEDE_PARAMS = Object.freeze({
  startLimbRatio: 0.4,
  scaleFloor: 0.6,
});

/** Seeded segments of every kind, from a point near (lon 10, lat 45). */
export function segments(count) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const fx = 4_400_000 + i * 913.7;
    const fy = 776_000 + i * 411.3;
    const fz = 4_480_000 - i * 271.9;
    const t0 = 1_000_000 + i * 17;
    if (i % 3 === 0)
      out.push({
        kind: 'lerp',
        from: { x: fx, y: fy, z: fz },
        to: { x: fx + 9_000, y: fy - 4_000, z: fz + 2_000 },
        t0,
        t1: t0 + (i % 5 === 0 ? 0 : 3_000),
        ...(i % 2 === 0 ? { course0Deg: 30 + i, courseSlopeDeg: 4 } : {}),
      });
    else if (i % 3 === 1)
      out.push({
        kind: 'arc',
        fix: { x: fx, y: fy, z: fz },
        t0,
        minDtS: -2,
        maxDtS: 30,
        speedMps: 200 + i,
        trackDeg: (i * 37) % 360,
        turnRateDps: i % 4 === 0 ? 0 : (i % 7) - 3,
        climbMps: i % 5,
      });
    else out.push({ kind: 'hold', courseDeg: i * 11 });
  }
  return out;
}

/** A source with `ids` placed in order, at distinct points. */
export function placed(ids) {
  const source = new DetectionSource();
  const slots = ids.map((id, i) => {
    const slot = source.slotFor(id);
    source.setPoint(slot, { x: 6_371_000 + i, y: i * 10, z: 0 });
    source.setType(slot, 'AIR');
    return slot;
  });
  source.setOrder(slots, slots.length);
  return source;
}
