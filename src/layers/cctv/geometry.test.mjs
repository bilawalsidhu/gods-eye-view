// src/layers/cctv/geometry.test.mjs
// The frustum's view axis and the monitor plane's orientation are computed
// with the shared geo helpers; they must give what the renderer's own transforms
// gave, bit for bit, so frustums, probes and planes land where they did.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { fromDegrees } from '../../geo/ellipsoid.js';
import {
  createGeometry,
  MONITOR_OCCLUDE_BL,
  MONITOR_OCCLUDE_BR,
  MONITOR_OCCLUDE_TL,
  MONITOR_OCCLUDE_TR,
  MONITOR_OCCLUDE_VOLUME,
  monitorPlaneFrame,
  monitorPlaneOcclusionMask,
} from './geometry.js';
import { createModel } from './model.js';

function parts() {
  const p = {};
  const context = {
    state: {},
    services: { ground: {}, mesh: {}, focus: {} },
    parts: p,
  };
  p.model = createModel(context);
  p.geometry = createGeometry(context);
  return p;
}

/** The renderer's own frame, as the layer computed it before. */
function cesiumFrame(camera, atPos) {
  const h = Cesium.Math.toRadians(camera.headingDeg);
  const p = Cesium.Math.toRadians(camera.pitchDeg);
  const enu = Cesium.Transforms.eastNorthUpToFixedFrame(atPos);
  const rot = Cesium.Matrix4.getMatrix3(enu, new Cesium.Matrix3());
  const dirEnu = new Cesium.Cartesian3(
    Math.sin(h) * Math.cos(p),
    Math.cos(h) * Math.cos(p),
    Math.sin(p),
  );
  const upEnu = new Cesium.Cartesian3(
    -Math.sin(p) * Math.sin(h),
    -Math.sin(p) * Math.cos(h),
    Math.cos(p),
  );
  const dir = Cesium.Matrix3.multiplyByVector(
    rot,
    dirEnu,
    new Cesium.Cartesian3(),
  );
  const up = Cesium.Matrix3.multiplyByVector(
    rot,
    upEnu,
    new Cesium.Cartesian3(),
  );
  const right = Cesium.Cartesian3.cross(dir, up, new Cesium.Cartesian3());
  const normal = Cesium.Cartesian3.negate(dir, new Cesium.Cartesian3());
  const orientation = Cesium.Quaternion.fromRotationMatrix(
    new Cesium.Matrix3(
      right.x,
      up.x,
      normal.x,
      right.y,
      up.y,
      normal.y,
      right.z,
      up.z,
      normal.z,
    ),
  );
  return { dir, up, orientation };
}

const xyz = (v) => [v.x, v.y, v.z];

test('the frustum axis and plane orientation match the renderer transforms exactly', () => {
  const { geometry, model } = parts();
  let seed = 7;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let i = 0; i < 500; i++) {
    const camera = {
      headingDeg: random() * 360,
      pitchDeg: -89 + random() * 120,
    };
    const atPos = Cesium.Cartesian3.fromDegrees(
      -180 + random() * 360,
      -89 + random() * 178,
      random() * 3000,
    );
    const expected = cesiumFrame(camera, atPos);
    const frame = geometry.frustumFrameEcef(camera, atPos);
    assert.deepEqual(xyz(frame.dir), xyz(expected.dir));
    assert.deepEqual(xyz(frame.up), xyz(expected.up));
    const q = model.planeOrientationFor(camera, atPos);
    const e = expected.orientation;
    assert.deepEqual([q.x, q.y, q.z, q.w], [e.x, e.y, e.z, e.w]);
  }
});

test('the activation probe clamps the range once its ray answers, unless the camera moved on', async () => {
  const { createRendering } = await import('./rendering.js');
  const p = {};
  const state = { _activeCameraId: 'cam', _viewer: {} };
  const context = {
    state,
    services: { ground: {}, mesh: {}, focus: {} },
    parts: p,
  };
  const written = [];
  const footprints = [];
  let restyles = 0;
  let notices = 0;
  let hitAtM = 80;
  p.model = createModel(context);
  p.geometry = createGeometry(context);
  p.rendering = {
    ...createRendering(context),
    canPickFromRay: () => true,
    refreshCoverageStyles: () => (restyles += 1),
    // The first surface `hitAtM` metres along the axis.
    obstructionHit: async (origin, direction) => ({
      x: origin.x + direction.x * hitAtM,
      y: origin.y + direction.y * hitAtM,
      z: origin.z + direction.z * hitAtM,
    }),
  };
  p.calibration = { normalizeCalibration: () => ({ rangeScale: 1 }) };
  p.ground = {
    groundAltFor: () => 100,
    resolveFootprintGround: async (r) =>
      footprints.push(p.geometry.footprintPose(r)),
  };
  p.presentation = { notifyListeners: () => (notices += 1) };
  p.drawSets = { writeLines: (lines) => written.push(lines) };
  p.projection = { updatePlanePlacement() {} };
  const record = {
    camera: {
      id: 'cam',
      lon: -97.74,
      lat: 30.27,
      headingDeg: 90,
      pitchDeg: -10,
      fovDeg: 60,
      rangeM: 200,
      mountHeightM: 8,
    },
    coverageEntities: [],
  };
  state._recordById = new Map([['cam', record]]);
  p.geometry.applyFrustumGeometry(record, 100);
  assert.equal(record.frustumGeometry.rangeM, 200, 'unclamped at first');

  const landed = p.geometry.runActivationObstructionProbe(record);
  assert.equal(record.probeClampRangeM, null, 'the answer is still to come');
  await landed;
  const clamp = p.geometry.activationProbeClampRange(200, 80);
  assert.ok(Math.abs(record.probeClampRangeM - clamp) < 1e-6);
  assert.ok(
    Math.abs(record.frustumGeometry.rangeM - clamp) < 1e-6,
    'the geometry is rewritten at the clamp, from the ground it had',
  );
  assert.equal(record.frustumGeometry.mount.alt, 108);
  assert.deepEqual(
    footprints,
    [p.geometry.footprintPose(record)],
    "the clamped plane's footprint ground is asked for",
  );
  assert.ok(
    Math.abs(footprints[0].rangeM - clamp) < 1e-6,
    'at the clamped pose',
  );
  assert.deepEqual([restyles, notices], [1, 1]);

  // A probe whose camera is deactivated before it answers lands nothing.
  hitAtM = 50;
  const stale = p.geometry.runActivationObstructionProbe(record);
  p.geometry.clearProbeClampOnDeactivation(record, () => {});
  await stale;
  assert.equal(record.probeClampRangeM, null);

  // Nor does one whose record a re-init replaced for the same camera.
  const replaced = p.geometry.runActivationObstructionProbe(record);
  state._recordById = new Map([['cam', { ...record }]]);
  await replaced;
  assert.equal(record.probeClampRangeM, null);
});

/** Build a synthetic orthonormal monitor plane centered at the origin:
 *  mount at (0, -R, 0), cap at (0, 0, 0), forward = +Y, right = +X, up = +Z. */
function syntheticPlane({ rangeM = 100, halfW = 40, halfH = 22.5 } = {}) {
  return {
    capCenter: { x: 0, y: 0, z: 0 },
    mount: { x: 0, y: -rangeM, z: 0 },
    forward: { x: 0, y: 1, z: 0 },
    right: { x: 1, y: 0, z: 0 },
    up: { x: 0, y: 0, z: 1 },
    halfW,
    halfH,
  };
}

/** Whether open 2D segment from corner (sx, sy) to (u, v) enters (-1, 1)^2. */
function segmentEntersOpenMonitorQuad(sx, sy, u, v) {
  // Sample along the segment (convexity + open interior check).
  for (let i = 1; i < 64; i++) {
    const t = i / 64;
    const x = sx + t * (u - sx);
    const y = sy + t * (v - sy);
    if (Math.abs(x) < 1 - 1e-9 && Math.abs(y) < 1 - 1e-9) return true;
  }
  return false;
}

test('monitorPlaneOcclusionMask covers inside-frustum, behind-camera front, side-oblique, and rear viewpoints', () => {
  const plane = syntheticPlane();
  const ALL_RAYS =
    MONITOR_OCCLUDE_TL |
    MONITOR_OCCLUDE_TR |
    MONITOR_OCCLUDE_BR |
    MONITOR_OCCLUDE_BL;

  // Inside the front-side frustum cone: all 4 rays flare outside the monitor
  // quad and zero side faces sit between eye and video -> nothing occluded.
  assert.equal(monitorPlaneOcclusionMask({ x: 0, y: -50, z: 0 }, plane), 0);
  assert.equal(monitorPlaneOcclusionMask({ x: 5, y: -50, z: 5 }, plane), 0);

  // Behind the camera mount, elevated slightly (matching the GDOT-1379 BEFORE
  // front view): mount projects below the bottom edge (u = 0, v = -1.78), so
  // top rays TL & TR slice across the video in a V and hide, bottom rays BL &
  // BR connect cleanly below the monitor and stay visible, and viewshed hides.
  assert.equal(
    monitorPlaneOcclusionMask({ x: 0, y: -150, z: 20 }, plane),
    MONITOR_OCCLUDE_TL | MONITOR_OCCLUDE_TR | MONITOR_OCCLUDE_VOLUME,
  );

  // Directly behind the camera mount on axis: mount projects dead-center onto
  // the monitor (u = 0, v = 0) -> all 4 rays & viewshed volume hide.
  assert.equal(
    monitorPlaneOcclusionMask({ x: 0, y: -150, z: 0 }, plane),
    ALL_RAYS | MONITOR_OCCLUDE_VOLUME,
  );

  // Side-front oblique (between mount and monitor, right & elevated):
  // TR crosses in front of the video screen and hides; outer silhouette rays
  // TL, BR, BL stay visible; viewshed volume hides.
  assert.equal(
    monitorPlaneOcclusionMask({ x: 80, y: -50, z: 30 }, plane),
    MONITOR_OCCLUDE_TR | MONITOR_OCCLUDE_VOLUME,
  );
  // Symmetric front-left-above oblique: only TL crosses the video and hides.
  assert.equal(
    monitorPlaneOcclusionMask({ x: -120, y: -5, z: 60 }, plane),
    MONITOR_OCCLUDE_TL | MONITOR_OCCLUDE_VOLUME,
  );
  // Side-front level with monitor center: all 4 rays clear above/below/beside
  // the video, while the translucent right side face still crosses the video.
  assert.equal(
    monitorPlaneOcclusionMask({ x: 80, y: -20, z: 5 }, plane),
    MONITOR_OCCLUDE_VOLUME,
  );

  // Directly behind monitor plane: all 4 rays and volume occluded.
  assert.equal(
    monitorPlaneOcclusionMask({ x: 0, y: 100, z: 0 }, plane),
    ALL_RAYS | MONITOR_OCCLUDE_VOLUME,
  );
  // Slightly off-center behind monitor (mount still projects inside [-1, 1]^2):
  // eye = (40, 100, 10) -> t = 0.5 -> M_proj = (20, 0, 5) -> u = 0.5, v = 0.22.
  assert.equal(
    monitorPlaneOcclusionMask({ x: 40, y: 100, z: 10 }, plane),
    ALL_RAYS | MONITOR_OCCLUDE_VOLUME,
  );

  // Oblique-rear right: eye = (160, 100, 0) -> t = 0.5 -> M_proj = (80, 0, 0) -> u = +2, v = 0.
  // Near-side TR and BR stay visible outside the right edge; TL and BL hide.
  assert.equal(
    monitorPlaneOcclusionMask({ x: 160, y: 100, z: 0 }, plane),
    MONITOR_OCCLUDE_TL | MONITOR_OCCLUDE_BL | MONITOR_OCCLUDE_VOLUME,
  );

  // Oblique-rear left: u = -2, v = 0 -> TL and BL stay visible; TR and BR hide.
  assert.equal(
    monitorPlaneOcclusionMask({ x: -160, y: 100, z: 0 }, plane),
    MONITOR_OCCLUDE_TR | MONITOR_OCCLUDE_BR | MONITOR_OCCLUDE_VOLUME,
  );

  // Oblique-rear above: eye = (0, 100, 100) -> t = 0.5 -> M_proj = (0, 0, 50) -> u = 0, v = 2.22.
  // Top rays TL and TR stay visible above the top edge; BL and BR hide.
  assert.equal(
    monitorPlaneOcclusionMask({ x: 0, y: 100, z: 100 }, plane),
    MONITOR_OCCLUDE_BL | MONITOR_OCCLUDE_BR | MONITOR_OCCLUDE_VOLUME,
  );

  // Oblique-rear diagonal top-right: u = +2, v = +2.22 -> only BL crosses behind the screen.
  assert.equal(
    monitorPlaneOcclusionMask({ x: 160, y: 100, z: 100 }, plane),
    MONITOR_OCCLUDE_BL | MONITOR_OCCLUDE_VOLUME,
  );
});

test('monitorPlaneOcclusionMask hides only top V rays at real behind-camera front viewpoint (HAL-1738)', () => {
  const { geometry } = parts();
  const camera = {
    id: 'gdot-1379',
    lon: -84.15,
    lat: 33.43,
    headingDeg: 100,
    pitchDeg: -14,
    fovDeg: 68,
    rangeM: 150,
    mountHeightM: 14,
  };
  const geom = geometry.computeFrustumGeometry(camera, 10);
  const at = (p) => fromDegrees(p.lon, p.lat, p.alt);
  const positions = {
    mount: at(geom.mount),
    capCenter: at(geom.capCenter),
    tl: at(geom.corners.tl),
    tr: at(geom.corners.tr),
    br: at(geom.corners.br),
    bl: at(geom.corners.bl),
  };
  const plane = monitorPlaneFrame(camera, geom, positions);
  assert.ok(plane);

  // Viewer behind the CCTV camera icon and slightly elevated, looking toward
  // the unmirrored front of the monitor quad (exact BEFORE bug viewpoint).
  const beforeEye = {
    x: plane.mount.x - 50 * plane.forward.x + 20 * plane.up.x,
    y: plane.mount.y - 50 * plane.forward.y + 20 * plane.up.y,
    z: plane.mount.z - 50 * plane.forward.z + 20 * plane.up.z,
  };
  assert.equal(
    monitorPlaneOcclusionMask(beforeEye, plane, 0),
    MONITOR_OCCLUDE_TL | MONITOR_OCCLUDE_TR | MONITOR_OCCLUDE_VOLUME,
    'TL & TR rays and viewshed hide; BL & BR tether rays stay visible',
  );

  // Viewer inside the frustum pyramid along mount -> capCenter: zero occlusion.
  const insideEye = {
    x: 0.5 * (plane.mount.x + plane.capCenter.x),
    y: 0.5 * (plane.mount.y + plane.capCenter.y),
    z: 0.5 * (plane.mount.z + plane.capCenter.z),
  };
  assert.equal(monitorPlaneOcclusionMask(insideEye, plane, 0), 0);
});

test('monitorPlaneOcclusionMask never lets any visible ray cross the monitor quad over 360° orbits (front & rear)', () => {
  const { geometry } = parts();
  const camera = {
    id: 'cam-orbit',
    lon: -122.4194,
    lat: 37.7749,
    headingDeg: 42,
    pitchDeg: -17,
    fovDeg: 74,
    rangeM: 180,
    mountHeightM: 18,
  };
  const geom = geometry.computeFrustumGeometry(camera, 10);
  const at = (p) => fromDegrees(p.lon, p.lat, p.alt);
  const positions = {
    mount: at(geom.mount),
    capCenter: at(geom.capCenter),
    tl: at(geom.corners.tl),
    tr: at(geom.corners.tr),
    br: at(geom.corners.br),
    bl: at(geom.corners.bl),
  };
  const plane = monitorPlaneFrame(camera, geom, positions);
  assert.ok(plane, 'monitorPlaneFrame builds a valid ECEF frame');

  const corners = [
    [MONITOR_OCCLUDE_TL, 'tl', -1, 1],
    [MONITOR_OCCLUDE_TR, 'tr', 1, 1],
    [MONITOR_OCCLUDE_BR, 'br', 1, -1],
    [MONITOR_OCCLUDE_BL, 'bl', -1, -1],
  ];

  // Inside the oblique frustum pyramid: all 4 rays and viewshed are visible.
  const insideEye = {
    x: 0.5 * (plane.mount.x + plane.capCenter.x),
    y: 0.5 * (plane.mount.y + plane.capCenter.y),
    z: 0.5 * (plane.mount.z + plane.capCenter.z),
  };
  assert.equal(monitorPlaneOcclusionMask(insideEye, plane, 0), 0);

  // Orbit 360° around the monitor plane at street-level, elevated, and low rings.
  for (const elevM of [-15, 0, 25, 90]) {
    let prevMask = 0;
    let sawAllRaysVisible = false;
    let sawAllHidden = false;
    for (let deg = 0; deg < 360; deg++) {
      const rad = (deg * Math.PI) / 180;
      const radius = 140;
      const eye = {
        x:
          plane.capCenter.x +
          Math.cos(rad) * radius * plane.forward.x +
          Math.sin(rad) * radius * plane.right.x +
          elevM * plane.up.x,
        y:
          plane.capCenter.y +
          Math.cos(rad) * radius * plane.forward.y +
          Math.sin(rad) * radius * plane.right.y +
          elevM * plane.up.y,
        z:
          plane.capCenter.z +
          Math.cos(rad) * radius * plane.forward.z +
          Math.sin(rad) * radius * plane.right.z +
          elevM * plane.up.z,
      };
      const mask = monitorPlaneOcclusionMask(eye, plane, prevMask);
      prevMask = mask;

      const dEye =
        (eye.x - plane.capCenter.x) * plane.forward.x +
        (eye.y - plane.capCenter.y) * plane.forward.y +
        (eye.z - plane.capCenter.z) * plane.forward.z;
      const eyeDist = Math.hypot(
        eye.x - plane.capCenter.x,
        eye.y - plane.capCenter.y,
        eye.z - plane.capCenter.z,
      );

      const rayBits =
        mask &
        (MONITOR_OCCLUDE_TL |
          MONITOR_OCCLUDE_TR |
          MONITOR_OCCLUDE_BR |
          MONITOR_OCCLUDE_BL);
      if (rayBits === 0) sawAllRaysVisible = true;
      if (
        rayBits ===
        (MONITOR_OCCLUDE_TL |
          MONITOR_OCCLUDE_TR |
          MONITOR_OCCLUDE_BR |
          MONITOR_OCCLUDE_BL)
      )
        sawAllHidden = true;

      if (dEye > 1e-2) {
        assert.ok(
          (mask & MONITOR_OCCLUDE_VOLUME) !== 0,
          `elev=${elevM} deg=${deg}: rear volume must be occluded`,
        );
      }

      // On BOTH hemispheres outside the edge-on grazing band, NO visible ray
      // may project across the interior of the monitor video quad.
      if (Math.abs(dEye) / eyeDist > 0.01) {
        for (const [bit, key] of corners) {
          if ((mask & bit) === 0) {
            const corner = positions[key];
            for (let s = 1; s < 32; s++) {
              const frac = s / 32;
              const rx = plane.mount.x + frac * (corner.x - plane.mount.x);
              const ry = plane.mount.y + frac * (corner.y - plane.mount.y);
              const rz = plane.mount.z + frac * (corner.z - plane.mount.z);
              const dPt =
                (rx - plane.capCenter.x) * plane.forward.x +
                (ry - plane.capCenter.y) * plane.forward.y +
                (rz - plane.capCenter.z) * plane.forward.z;
              const denom = dEye - dPt;
              if (Math.abs(denom) < 1e-9) continue;
              const tp = dEye / denom;
              if (tp <= 0) continue;
              const qx = eye.x + tp * (rx - eye.x) - plane.capCenter.x;
              const qy = eye.y + tp * (ry - eye.y) - plane.capCenter.y;
              const qz = eye.z + tp * (rz - eye.z) - plane.capCenter.z;
              const pu =
                (qx * plane.right.x + qy * plane.right.y + qz * plane.right.z) /
                plane.halfW;
              const pv =
                (qx * plane.up.x + qy * plane.up.y + qz * plane.up.z) /
                plane.halfH;
              assert.equal(
                Math.abs(pu) < 0.99 && Math.abs(pv) < 0.99,
                false,
                `elev=${elevM} deg=${deg} key=${key} frac=${frac.toFixed(2)}: visible ray crosses monitor quad at (${pu.toFixed(3)}, ${pv.toFixed(3)})`,
              );
            }
          }
        }
      }
    }
    assert.ok(sawAllRaysVisible, `elev=${elevM}: unoccluded front sector shows all 4 rays`);
    if (Math.abs(elevM) <= 30) {
      assert.ok(
        sawAllHidden,
        `elev=${elevM}: directly behind hides all 4 rays`,
      );
    }
  }
});

test('monitorPlaneOcclusionMask applies grazing hysteresis and handles degenerate mounts safely', () => {
  const plane = syntheticPlane();
  const ALL_OCCLUDED =
    MONITOR_OCCLUDE_TL |
    MONITOR_OCCLUDE_TR |
    MONITOR_OCCLUDE_BR |
    MONITOR_OCCLUDE_BL |
    MONITOR_OCCLUDE_VOLUME;
  // Enter rear occlusion cleanly.
  const rearMask = monitorPlaneOcclusionMask({ x: 0, y: 100, z: 0 }, plane, 0);
  assert.ok((rearMask & MONITOR_OCCLUDE_VOLUME) !== 0);

  // Strictly coplanar eye (zero projected screen area) holds previousMask without flicker.
  assert.equal(
    monitorPlaneOcclusionMask({ x: 100, y: 0, z: 0 }, plane, rearMask),
    rearMask,
    'coplanar edge-on singularity holds state without flicker',
  );
  // Stepping clearly onto the side-front (level with monitor center) releases
  // the 4 corner rays while keeping the overlapping viewshed volume occluded.
  assert.equal(
    monitorPlaneOcclusionMask({ x: 100, y: -0.05, z: 0 }, plane, rearMask),
    MONITOR_OCCLUDE_VOLUME,
  );
  assert.equal(
    monitorPlaneOcclusionMask({ x: 100, y: -5, z: 0 }, plane, rearMask),
    MONITOR_OCCLUDE_VOLUME,
  );
  // Stepping inside the frustum cone releases all occlusion cleanly.
  assert.equal(
    monitorPlaneOcclusionMask({ x: 0, y: -50, z: 0 }, plane, rearMask),
    0,
  );

  // Edge-margin hysteresis on rear u = 1.03: visible stays visible, occluded stays occluded.
  // eye = (82.4, 100, 0) -> t = 0.5 -> M_proj.x = 41.2 -> u = 1.03, v = 0.
  const edgeEye = { x: 82.4, y: 100, z: 0 };
  const fromVisible = monitorPlaneOcclusionMask(edgeEye, plane, 0);
  assert.equal(
    fromVisible & MONITOR_OCCLUDE_TR,
    0,
    'TR stays visible at u=1.03 when previously visible',
  );
  const fromOccluded = monitorPlaneOcclusionMask(edgeEye, plane, rearMask);
  assert.notEqual(
    fromOccluded & MONITOR_OCCLUDE_TR,
    0,
    'TR stays occluded at u=1.03 when previously occluded',
  );

  // Front behind-mount edge-margin hysteresis on v = -1.03:
  // eye = (0, -200, 23.175) -> wMount = 100, vMount = -103 -> v = -1.03.
  const frontEdgeEye = { x: 0, y: -200, z: 23.175 };
  const frontFromVisible = monitorPlaneOcclusionMask(frontEdgeEye, plane, 0);
  assert.equal(
    frontFromVisible & MONITOR_OCCLUDE_BL,
    0,
    'BL stays visible at front v=-1.03 when previously visible',
  );
  const frontFromOccluded = monitorPlaneOcclusionMask(
    frontEdgeEye,
    plane,
    ALL_OCCLUDED,
  );
  assert.notEqual(
    frontFromOccluded & MONITOR_OCCLUDE_BL,
    0,
    'BL stays occluded at front v=-1.03 when previously occluded',
  );

  // Degenerate coplanar mount: rays lie in the monitor plane itself, so both
  // front and rear hide all 4 rays + volume without NaN.
  const coplanar = { ...plane, mount: { x: 0, y: 0, z: 0 } };
  assert.equal(
    monitorPlaneOcclusionMask({ x: 0, y: 50, z: 0 }, coplanar),
    ALL_OCCLUDED,
  );
  assert.equal(
    monitorPlaneOcclusionMask({ x: 0, y: -50, z: 0 }, coplanar),
    ALL_OCCLUDED,
  );
  assert.equal(monitorPlaneOcclusionMask(null, plane), 0);
  assert.equal(monitorPlaneOcclusionMask({ x: 0, y: 50, z: 0 }, null), 0);
});

test('monitorPlaneOcclusionMask occludes non-planar actual corner ray on steep wide-FOV frustum', () => {
  const { geometry } = parts();
  const camera = {
    id: 'cam-steep-wide',
    lon: -74,
    lat: 40.7,
    headingDeg: 90,
    pitchDeg: -45,
    fovDeg: 122,
    rangeM: 400,
    mountHeightM: 18,
  };
  const geom = geometry.computeFrustumGeometry(camera, 0);
  const at = (p) => fromDegrees(p.lon, p.lat, p.alt);
  const positions = {
    mount: at(geom.mount),
    capCenter: at(geom.capCenter),
    tl: at(geom.corners.tl),
    tr: at(geom.corners.tr),
    br: at(geom.corners.br),
    bl: at(geom.corners.bl),
  };
  const plane = monitorPlaneFrame(camera, geom, positions);
  const eye = {
    x: plane.capCenter.x + 2 * plane.forward.x + 1.5 * plane.halfH * plane.up.x,
    y: plane.capCenter.y + 2 * plane.forward.y + 1.5 * plane.halfH * plane.up.y,
    z: plane.capCenter.z + 2 * plane.forward.z + 1.5 * plane.halfH * plane.up.z,
  };
  const mask = monitorPlaneOcclusionMask(eye, plane, 0);
  assert.notEqual(
    mask & MONITOR_OCCLUDE_TR,
    0,
    'non-planar TR ray crossing behind the video quad must be occluded',
  );
  assert.notEqual(mask & MONITOR_OCCLUDE_VOLUME, 0);
});

test('monitorPlaneOcclusionMask updates newly occluded rays during lateral motion in the grazing band (HAL-1738)', () => {
  const { geometry } = parts();
  const camera = {
    id: 'gdot-1379',
    lon: -84.15,
    lat: 33.43,
    headingDeg: 100,
    pitchDeg: -14,
    fovDeg: 68,
    rangeM: 150,
    mountHeightM: 14,
  };
  const geom = geometry.computeFrustumGeometry(camera, 10);
  const at = (p) => fromDegrees(p.lon, p.lat, p.alt);
  const positions = {
    mount: at(geom.mount),
    capCenter: at(geom.capCenter),
    tl: at(geom.corners.tl),
    tr: at(geom.corners.tr),
    br: at(geom.corners.br),
    bl: at(geom.corners.bl),
  };
  const plane = monitorPlaneFrame(camera, geom, positions);
  assert.ok(plane);

  const eyeAt = (rightFactor, rearM) => ({
    x:
      plane.capCenter.x +
      rightFactor * plane.halfW * plane.right.x +
      rearM * plane.forward.x,
    y:
      plane.capCenter.y +
      rightFactor * plane.halfW * plane.right.y +
      rearM * plane.forward.y,
    z:
      plane.capCenter.z +
      rightFactor * plane.halfW * plane.right.z +
      rearM * plane.forward.z,
  });

  const LEFT_ONLY =
    MONITOR_OCCLUDE_TL | MONITOR_OCCLUDE_BL | MONITOR_OCCLUDE_VOLUME;
  const ALL_OCCLUDED =
    MONITOR_OCCLUDE_TL |
    MONITOR_OCCLUDE_TR |
    MONITOR_OCCLUDE_BR |
    MONITOR_OCCLUDE_BL |
    MONITOR_OCCLUDE_VOLUME;

  // 1. Start outside the grazing band on the rear-right side: TL & BL hide, TR & BR stay visible.
  const maskStart = monitorPlaneOcclusionMask(eyeAt(2, 2), plane, 0);
  assert.equal(maskStart, LEFT_ONLY);

  // 2. Step into the grazing band (0.1 m rearward) carrying previousMask.
  const maskGraze = monitorPlaneOcclusionMask(eyeAt(2, 0.1), plane, maskStart);
  assert.equal(maskGraze, LEFT_ONLY);

  // 3. Slide laterally parallel to the monitor to 0.6 * halfW while staying
  // 0.1 m rearward: TR & BR now cross behind the video quad and must hide.
  const maskSlide = monitorPlaneOcclusionMask(
    eyeAt(0.6, 0.1),
    plane,
    maskGraze,
  );
  assert.equal(
    maskSlide,
    ALL_OCCLUDED,
    'parallel lateral slide in the grazing band must hide newly crossing TR & BR rays',
  );

  // 4. Reverse lateral slide back to 2 * halfW at 0.1 m rearward: TR & BR must
  // become visible again rather than staying stuck hidden.
  const maskReverse = monitorPlaneOcclusionMask(
    eyeAt(2, 0.1),
    plane,
    maskSlide,
  );
  assert.equal(
    maskReverse,
    LEFT_ONLY,
    'reverse lateral slide in the grazing band must restore unoccluded TR & BR rays',
  );

  // Stationary oscillation across the monitor plane without lateral crossing
  // stays locked without flicker at both 2 * halfW and 0.6 * halfW.
  let heldOuter = maskGraze;
  let heldInner = maskSlide;
  for (let i = 0; i < 6; i++) {
    const rearM = i % 2 === 0 ? -0.05 : 0.05;
    heldOuter = monitorPlaneOcclusionMask(eyeAt(2, rearM), plane, heldOuter);
    assert.equal(
      heldOuter,
      LEFT_ONLY,
      `outer oscillation step ${i} holds grazing state without flicker`,
    );
    heldInner = monitorPlaneOcclusionMask(eyeAt(0.6, rearM), plane, heldInner);
    assert.equal(
      heldInner,
      ALL_OCCLUDED,
      `inner oscillation step ${i} at 0.6 * halfW holds occluded state without flicker`,
    );
  }
});
