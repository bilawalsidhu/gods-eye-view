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

test('a read that brings no floor is not asked again in a loop, and its pins clamp to the ground', async () => {
  const floor = fakeGroundFloor({ warm: false, fails: true });
  const clamped = { height: 0, clamp: 'clampGround' };
  let redraws = 0;
  // A render places every pin shown again, as a layer's does.
  let shown = [[12, 30]];
  const render = () => {
    pins.begin();
    const placed = shown.map(([lat, lon]) => pins.place(lat, lon));
    pins.warm();
    return placed;
  };
  const pins = createFloorPins({
    groundFloor: floor,
    redraw: () => {
      redraws++;
      render();
    },
    live: () => true,
  });
  assert.deepEqual(render(), [null], 'none before its first read');
  await settleFloors();
  // A render made while the read runs is asked for once the read is over.
  shown = [
    [12, 30],
    [13, 31],
  ];
  render();
  floor.release();
  await settleFloors();
  assert.equal(redraws, 1, 'drawn again, clamped');
  assert.deepEqual(pins.peek(12, 30), clamped);
  assert.equal(pins.peek(13, 31), null, 'not asked for yet');
  // The redraw asks again for both: the clamped pin once more, and the one
  // rendered meanwhile.
  assert.equal(floor.resolves.length, 2);
  assert.deepEqual(floor.resolves[1], [
    { lat: 12, lon: 30 },
    { lat: 13, lon: 31 },
  ]);
  floor.release();
  await settleFloors();
  assert.equal(redraws, 2);
  // Nothing new clamped: the redraw's read is the last.
  floor.release();
  await settleFloors();
  assert.equal(floor.resolves.length, 3, 'no loop of reads');
  floor.release();
  await settleFloors();
  assert.equal(floor.resolves.length, 3, 'no loop of reads');
  // A later render places them clamped and asks again; the floor that read
  // brings takes the pins over.
  assert.deepEqual(render(), [clamped, clamped]);
  await settleFloors();
  assert.deepEqual(floor.resolves[3], [
    { lat: 12, lon: 30 },
    { lat: 13, lon: 31 },
  ]);
  floor.warm = true;
  floor.release();
  await settleFloors();
  assert.equal(redraws, 3, 'drawn again on their floors');
  assert.equal(pins.place(12, 30).floor, floor.heightAt(12));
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

test('placed tells where a peek places a pin, asking for nothing', async () => {
  const floor = fakeGroundFloor({ warm: false });
  const { pins } = pinsOn(floor);
  pins.begin();
  assert.equal(pins.placed(12, 30), false);
  assert.equal(pins.peek(12, 30), null);
  pins.warm();
  await settleFloors();
  assert.equal(floor.resolves.length, 0, 'nothing asked');
  floor.warm = true;
  assert.equal(pins.placed(12, 30), true);
  assert.notEqual(pins.peek(12, 30), null);
  assert.equal(pinsOn(null).pins.placed(12, 30), true, 'no ground floor');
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

test("a pin's anchor follows the height its set draws it at, else stands at its own", async () => {
  const { pinAnchor, pinHeight } = await import('./floorPins.js');
  const { fromDegrees } = await import('../geo/ellipsoid.js');
  let drawnAt = null;
  const set = { flooredHeight: (id) => (id === 'pin' ? drawnAt : null) };
  const anchor = pinAnchor(() => set, 'pin', 30, 12, 1_012);
  const height = pinHeight(() => set, 'pin', 1_012);
  const at = (h) => fromDegrees(30, 12, h);
  const near = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 1e-6;
  assert.ok(near(anchor(), at(1_012)), 'its own height, untold');
  assert.equal(height(), 1_012);
  drawnAt = 1_003.5;
  const first = anchor();
  assert.ok(near(first, at(1_003.5)), 'as drawn, mid-switch');
  assert.equal(height(), 1_003.5);
  drawnAt = 998;
  assert.equal(anchor(), first, 'one object, written again: nothing allocated');
  assert.ok(near(first, at(998)));
  assert.ok(near(pinAnchor(() => null, 'pin', 30, 12, 5)(), at(5)), 'no set');
});

test('a read that brings one pin its floor and not another draws both, and asks again for the other only', async () => {
  const cache = new Map();
  const resolves = [];
  let release = () => {};
  const floor = {
    cachedGroundFloor: (lat, lon) => cache.get(`${lat},${lon}`) ?? null,
    resolveGroundFloorCells: (points) => {
      resolves.push(points);
      return new Promise((resolve) => {
        // The terrain service answers for one point of the two.
        release = () => {
          cache.set('12,30', 1_012);
          resolve();
        };
      });
    },
  };
  const render = () => {
    pins.begin();
    const placed = [pins.place(12, 30), pins.place(13, 31)];
    pins.warm();
    return placed;
  };
  const pins = createFloorPins({
    groundFloor: floor,
    redraw: () => render(),
    live: () => true,
  });
  assert.deepEqual(render(), [null, null]);
  await settleFloors();
  release();
  await settleFloors();
  assert.deepEqual(render(), [
    { height: 1_012, clamp: 'clampGround', floor: 1_012 },
    { height: 0, clamp: 'clampGround' },
  ]);
  assert.deepEqual(resolves, [
    [
      { lat: 12, lon: 30 },
      { lat: 13, lon: 31 },
    ],
    [{ lat: 13, lon: 31 }],
  ]);
});
