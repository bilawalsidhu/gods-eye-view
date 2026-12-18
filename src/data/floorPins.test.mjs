// Pins on the ground floor: clamped items given their floor, read from the
// floor's cache (the renderer stands them on it while the eye is far), none
// until it is read; without a ground floor, clamped with no floor.
//
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFloorPins } from './floorPins.js';
import {
  fakeGroundFloor,
  settleFloors,
} from '../testSupport/fakeGroundFloor.mjs';

function pinsOn(groundFloor, { live = () => true } = {}) {
  let redraws = 0;
  const pins = createFloorPins({
    groundFloor,
    redraw: () => {
      redraws++;
    },
    live,
  });
  return { pins, redraws: () => redraws };
}

test('a pin is given its floor, to stand on while the eye is far', () => {
  const floor = fakeGroundFloor();
  const { pins } = pinsOn(floor);
  assert.equal(pins.grounded, true);
  pins.begin();
  assert.deepEqual(pins.place(12, 30), {
    height: floor.heightAt(12),
    clamp: 'clampGround',
    floor: floor.heightAt(12),
  });
  pins.warm();
  assert.equal(floor.resolves.length, 0, 'a warm floor is not asked for');
});

test('without a ground floor a pin clamps to the ground', () => {
  const { pins } = pinsOn(null);
  assert.equal(pins.grounded, false);
  pins.begin();
  assert.deepEqual(pins.place(12, 30), { height: 0, clamp: 'clampGround' });
  pins.warm();
});

test('a pin waits for its floor, then is drawn again once it is read', async () => {
  const floor = fakeGroundFloor({ warm: false });
  const { pins, redraws } = pinsOn(floor);
  pins.begin();
  assert.equal(pins.place(12, 30), null, 'not at sea level');
  pins.warm();
  await settleFloors();
  assert.deepEqual(floor.resolves, [[{ lat: 12, lon: 30 }]]);
  // One read at a time: a render made meanwhile asks nothing yet.
  pins.begin();
  assert.equal(pins.place(13, 31), null);
  pins.warm();
  await settleFloors();
  assert.equal(floor.resolves.length, 1);
  floor.release();
  await settleFloors();
  assert.equal(redraws(), 1, 'drawn again once the floor is read');
  pins.begin();
  assert.equal(pins.place(12, 30).height, floor.heightAt(12));
});

test('a read that brings no floor is not asked again in a loop', async () => {
  const floor = fakeGroundFloor({ warm: false, fails: true });
  const { pins, redraws } = pinsOn(floor);
  pins.begin();
  pins.place(12, 30);
  pins.warm();
  await settleFloors();
  // A render made while the read runs is asked for once the read is over.
  pins.begin();
  pins.place(13, 31);
  pins.warm();
  floor.release();
  await settleFloors();
  assert.equal(floor.resolves.length, 2);
  assert.deepEqual(floor.resolves[1], [{ lat: 13, lon: 31 }]);
  // Nothing rendered meanwhile: no read after this one.
  floor.release();
  await settleFloors();
  assert.equal(floor.resolves.length, 2, 'no loop of reads');
  assert.equal(redraws(), 0, 'nothing to draw again');
});

test('pins no longer drawn are not drawn again when their floor lands', async () => {
  const floor = fakeGroundFloor({ warm: false });
  let live = true;
  const { pins, redraws } = pinsOn(floor, { live: () => live });
  pins.begin();
  pins.place(12, 30);
  pins.warm();
  await settleFloors();
  assert.equal(floor.resolves.length, 1, 'the read is under way');
  live = false;
  floor.release();
  await settleFloors();
  assert.equal(floor.warm, true, 'the floor landed');
  assert.equal(redraws(), 0);
});

test('a peek places a pin as place does, but asks for no floor', async () => {
  const floor = fakeGroundFloor({ warm: false });
  floor.floorRevision = () => (floor.warm ? 1 : 0);
  const { pins } = pinsOn(floor);
  pins.begin();
  assert.equal(pins.peek(12, 30), null);
  pins.warm();
  await settleFloors();
  assert.equal(floor.resolves.length, 0, 'nothing asked');
  assert.equal(pins.revision(), 0);
  floor.warm = true;
  assert.equal(pins.revision(), 1);
  assert.deepEqual(pins.peek(12, 30), {
    height: floor.heightAt(12),
    clamp: 'clampGround',
    floor: floor.heightAt(12),
  });
  assert.deepEqual(pinsOn(null).pins.peek(12, 30), {
    height: 0,
    clamp: 'clampGround',
  });
});

test('floors asked for meanwhile are asked for after a read that brought one, whatever the redraw reads', async () => {
  // Cells that warm one by one: each read warms the points it asked for.
  const warmCells = new Set();
  const key = (lat, lon) => `${lat},${lon}`;
  const resolves = [];
  let release = () => {};
  const floor = {
    cachedGroundFloor: (lat, lon) =>
      warmCells.has(key(lat, lon)) ? 1_000 + lat : null,
    resolveGroundFloorCells: (points) => {
      resolves.push(points);
      return new Promise((resolve) => {
        release = () => {
          for (const p of points) warmCells.add(key(p.lat, p.lon));
          resolve();
        };
      });
    },
  };
  // A redraw that only reads the cache, as a caller drawing every frame does.
  const pins = createFloorPins({
    groundFloor: floor,
    redraw: () => pins.peek(12, 30),
    live: () => true,
  });
  pins.begin();
  pins.place(12, 30);
  pins.warm();
  await settleFloors();
  // Another frame, the same place and another, while the first read runs.
  pins.begin();
  pins.place(12, 30);
  pins.place(13, 31);
  pins.warm();
  release();
  await settleFloors();
  // Only the one the first read did not bring.
  assert.deepEqual(resolves, [[{ lat: 12, lon: 30 }], [{ lat: 13, lon: 31 }]]);
});
