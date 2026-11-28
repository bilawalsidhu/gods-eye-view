// node --test src/render/webgpu/cameraBridge.test.mjs
import assert from 'node:assert/strict';
import {
  createCameraBridge,
  placementOf,
  samePlacement,
} from './cameraBridge.js';

const pose = (x) => ({
  position: { x, y: 0, z: 0 },
  direction: { x: -1, y: 0, z: 0 },
  up: { x: 0, y: 0, z: 1 },
});

assert.ok(samePlacement(placementOf(pose(7e6)), placementOf(pose(7e6))));
assert.ok(!samePlacement(placementOf(pose(7e6)), placementOf(pose(7e6 + 1))));
assert.ok(!samePlacement(null, placementOf(pose(1))));

// A minimal three-like camera: matrixWorld built from position/lookAt along -X.
function fakeCamera() {
  const cam = {
    position: {
      set(x, y, z) {
        Object.assign(this, { x, y, z });
      },
    },
    up: { set() {} },
    matrixWorld: { elements: new Array(16).fill(0) },
    lookAt() {},
    updateMatrixWorld() {
      const e = cam.matrixWorld.elements;
      // looking toward -X with Z up: camera -Z = (-1,0,0), +Y = (0,0,1)
      e[8] = 1;
      e[9] = 0;
      e[10] = 0;
      e[4] = 0;
      e[5] = 0;
      e[6] = 1;
      e[12] = cam.position.x;
      e[13] = cam.position.y;
      e[14] = cam.position.z;
    },
  };
  return cam;
}

let stubPose = pose(7e6);
const views = [];
const port = {
  controls: { enabled: true },
  pose: () => stubPose,
  setView(v) {
    views.push(v);
    stubPose = {
      position: v.destination,
      direction: v.orientation.direction,
      up: v.orientation.up,
    };
  },
};
const camera = fakeCamera();
let userMove = 0;
const controls = {
  enabled: true,
  update() {
    if (userMove) camera.position.x += userMove;
  },
};
const bridge = createCameraBridge({ port, camera, controls });

// 1. First frame: the three camera takes the stub's pose; nothing is pushed back.
bridge.sync();
assert.equal(camera.position.x, 7e6);
assert.equal(views.length, 0);

// 2. The user drags: the new placement is pushed to the stub exactly.
userMove = -1000;
bridge.sync();
assert.equal(views.length, 1);
assert.equal(stubPose.position.x, 7e6 - 1000);

// 3. A flight moves the stub: the three camera follows, no push.
userMove = 0;
stubPose = pose(9e6);
bridge.sync();
assert.equal(camera.position.x, 9e6);
assert.equal(views.length, 1);

// 4. Without user input the gestures do not run: their own adjustments
// (here a drift) never reach the stub, so a flight is not cancelled.
userMove = -5;
stubPose = pose(9.5e6);
bridge.sync({ userActive: false });
assert.equal(camera.position.x, 9.5e6);
assert.equal(views.length, 1);
userMove = 0;

// 5. A suspended controller is disabled on the gestures.
port.controls.enabled = false;
bridge.sync();
assert.equal(controls.enabled, false);
console.log(
  'ok: stub wins on its moves, user moves are pushed, idle gestures never push, holds disable gestures',
);
