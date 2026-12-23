import assert from 'node:assert/strict';
import test from 'node:test';
import { createStubRenderer } from '../render/stub/index.js';
import { bindRenderer } from '../render/rendererOf.js';
import { createFollowAboveSheet, followLiftFor } from './followAboveSheet.js';

function phone({ capabilities } = {}) {
  const renderer = createStubRenderer({
    viewport: { width: 390, height: 844 },
    ...(capabilities ? { capabilities } : {}),
  });
  const viewer = {};
  bindRenderer(viewer, renderer);
  const { camera, testing } = renderer;
  return {
    renderer,
    camera,
    testing,
    above: createFollowAboveSheet(viewer),
    follow: () =>
      camera.follow({
        key: 'flights:a',
        position: () => ({ x: 6_388_137, y: 0, z: 0 }),
        frame: 'enu',
        viewFrom: { x: 0, y: -8000, z: 5500 },
      }),
  };
}

test('the lift is the middle of the map a sheet leaves, none for a sheet that leaves too little', () => {
  assert.equal(followLiftFor(0), 0);
  // 55% covered: the middle of the 45% left is 22.5% down, 27.5% above 50%.
  assert.equal(followLiftFor(0.55), 0.275);
  assert.equal(followLiftFor(0.75), 0.375);
  assert.equal(followLiftFor(0.9), 0);
  assert.equal(followLiftFor(Number.NaN), 0);
});

test('a followed target glides above a sheet that opens, and back', () => {
  const { camera, testing, above, follow } = phone();
  follow();
  testing.tick();
  for (const [cover, goal] of [
    [0.55, 0.275],
    [0, 0],
  ]) {
    above.setCover(cover);
    let last = camera.followLift;
    const from = last;
    for (let i = 0; i < 120 && camera.followLift !== goal; i++) {
      testing.tick();
      const step = Math.abs(camera.followLift - last);
      assert.ok(step < 0.06, `no jump: ${last} to ${camera.followLift}`);
      last = camera.followLift;
    }
    assert.notEqual(from, goal);
    assert.equal(camera.followLift, goal);
  }
});

test('with nothing followed, a follow that starts later finds the lift ready', () => {
  const { camera, above } = phone();
  above.setCover(0.55);
  assert.equal(camera.followLift, 0.275);
});

test('a renderer that cannot lift a follow is left alone', () => {
  const { camera, above } = phone({ capabilities: [] });
  above.setCover(0.55);
  assert.equal('followLift' in camera, false);
});
