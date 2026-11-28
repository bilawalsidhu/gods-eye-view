/**
 * @module render/webgpu/cameraBridge
 * @description Two drivers share one eye: the stub camera (the contract's:
 * flights, follows, `setView` from the application) and the user's gestures
 * (`GlobeControls` on the three.js camera). Each frame the bridge decides
 * which one moved and copies that one onto the other.
 */

/** A pose's placement: position, direction and up, as numbers. */
export function placementOf(pose) {
  const { position: p, direction: d, up: u } = pose;
  return [p.x, p.y, p.z, d.x, d.y, d.z, u.x, u.y, u.z];
}

/** Whether two placements match, within `eps` (metres for position, unit vectors otherwise). */
export function samePlacement(a, b, eps = 1e-6) {
  if (!a || !b) return false;
  for (let i = 0; i < 9; i++) {
    const tol = i < 3 ? Math.max(eps, Math.abs(a[i]) * 1e-12) : eps;
    if (Math.abs(a[i] - b[i]) > tol) return false;
  }
  return true;
}

/**
 * @param {object} opts
 * @param {import('../contract/camera').CameraPort} opts.port The stub camera.
 * @param {import('three').PerspectiveCamera} opts.camera The three.js camera the gestures move.
 * @param {{ update(): void, enabled: boolean }} opts.controls GlobeControls.
 */
export function createCameraBridge({ port, camera, controls }) {
  let last = null; // the placement both cameras agreed on after the last frame

  const fromThree = () => {
    const e = camera.matrixWorld.elements;
    // Camera looks down its -Z; up is +Y.
    return [e[12], e[13], e[14], -e[8], -e[9], -e[10], e[4], e[5], e[6]];
  };

  const placeThree = (pose) => {
    const { position: p, direction: d, up: u } = pose;
    camera.position.set(p.x, p.y, p.z);
    camera.up.set(u.x, u.y, u.z);
    camera.lookAt(p.x + d.x, p.y + d.y, p.z + d.z);
    camera.updateMatrixWorld();
  };

  return {
    /**
     * Run after the stub's frame and before drawing. `userActive`: the user
     * is touching the canvas or the motion is still coasting. Outside it the
     * gestures never run, so their own per-frame camera adjustments cannot
     * cancel a flight with a `setView`.
     */
    sync({ userActive = true } = {}) {
      const pose = port.pose();
      const stub = placementOf(pose);
      // The contract moved the eye (a flight, a follow, a setView): it wins.
      if (!samePlacement(stub, last)) {
        placeThree(pose);
        last = stub;
      }
      controls.enabled = port.controls.enabled;
      if (!userActive || !controls.enabled) return pose;
      controls.update();
      camera.updateMatrixWorld();
      const user = fromThree();
      if (!samePlacement(user, last)) {
        // The user moved it: hand the pose to the contract, exactly as given.
        port.setView({
          destination: { x: user[0], y: user[1], z: user[2] },
          orientation: {
            direction: { x: user[3], y: user[4], z: user[5] },
            up: { x: user[6], y: user[7], z: user[8] },
          },
        });
        last = placementOf(port.pose());
      }
      return pose;
    },
  };
}
