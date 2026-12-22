import test from 'node:test';
import assert from 'node:assert/strict';
import { steadyTrackAltitudes, trackHeightOffsetM } from './trailAltitude.js';

const FT = 0.3048;
const fl = (...levels) => levels.map((l) => l * 100 * FT);

test('a level flight flipping between two 1000 ft steps is drawn level', () => {
  const alts = fl(250, 240, 250, 250, 240, 250, 250);
  assert.deepEqual(steadyTrackAltitudes(alts), fl(250, 250, 250, 250, 250, 250, 250));
});

test('a climb or descent one step at a time is kept', () => {
  const climb = fl(100, 110, 120, 130, 140);
  assert.deepEqual(steadyTrackAltitudes(climb), climb);
  const descent = fl(300, 290, 280, 270);
  assert.deepEqual(steadyTrackAltitudes(descent), descent);
});

test('the newest waypoint is kept unless it turns back on the last change', () => {
  assert.deepEqual(steadyTrackAltitudes(fl(100, 110, 120)), fl(100, 110, 120));
  // A climb from the runway: one step up with nothing after it.
  assert.deepEqual(steadyTrackAltitudes([300, 600]), [300, 600]);
  // Down a step right after a confirmed climb: not trusted.
  assert.deepEqual(
    steadyTrackAltitudes(fl(100, 150, 140)),
    fl(100, 150, 150),
  );
});

test('a jump larger than one step is always kept', () => {
  assert.deepEqual(steadyTrackAltitudes(fl(100, 150, 100)), fl(100, 150, 100));
});

test('missing or ground altitudes pass through and are skipped', () => {
  const alts = [null, ...fl(250), 0, ...fl(240), undefined, ...fl(250)];
  const out = steadyTrackAltitudes(alts);
  assert.equal(out[0], null);
  assert.equal(out[2], 0);
  assert.equal(out[4], undefined);
  assert.equal(out[3], fl(250)[0]);
});

test('the history is lifted onto the aircraft\'s GPS height', () => {
  const record = { altitude: 7620, geoAltitudeM: 7900, onGround: false };
  assert.equal(trackHeightOffsetM(record, 30), 250);
});

test('no lift without both heights, on the ground, or for an implausible gap', () => {
  assert.equal(trackHeightOffsetM(undefined, 30), 0);
  assert.equal(trackHeightOffsetM({ altitude: 7620, geoAltitudeM: null }, 30), 0);
  assert.equal(trackHeightOffsetM({ altitude: 0, geoAltitudeM: 100 }, 30), 0);
  assert.equal(
    trackHeightOffsetM({ altitude: 7620, geoAltitudeM: 7900, onGround: true }, 30),
    0,
  );
  assert.equal(trackHeightOffsetM({ altitude: 7620, geoAltitudeM: 12000 }, 30), 0);
  assert.equal(trackHeightOffsetM({ altitude: 7620, geoAltitudeM: 7900 }, NaN), 280);
});
