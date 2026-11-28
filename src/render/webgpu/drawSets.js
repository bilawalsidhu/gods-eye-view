/**
 * @module render/webgpu/drawSets
 * @description Draws the stub's draw sets with three.js each frame.
 *
 * - icons and points: one instanced billboard mesh for all of them, placed
 *   relative to the eye (float64 split into two float32, as `dev/webgpu-poc`
 *   proved), sized in CSS pixels, images from `iconAtlas.js`, hidden where
 *   the Earth is in the way, drawn over the ground (no depth test);
 * - lines: one `THREE.Line` per item, its vertices relative to its first
 *   point (the object's float64 position, with `highPrecision`), rebuilt when
 *   the item changes, depth-tested against the globe (draped ones are not).
 *
 * shortcut: lines are 1 px (WebGPU has no wide lines), solid in their colour
 * whatever the style; `inertial` lines are drawn as fixed; models and the
 * other kinds are not drawn yet; `drawOrder`, `blend`, clustering and
 * receding are ignored. Upgrade each when a layer needs it.
 */
import * as THREE from 'three/webgpu';
import {
  Discard,
  Fn,
  If,
  attribute,
  cameraProjectionMatrix,
  clamp,
  cos,
  max,
  mix,
  normalViewGeometry,
  positionGeometry,
  sin,
  step,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { cssColor } from '../color.js';
import { CELL, PER_ROW } from './iconAtlas.js';
import { courseScreenAngle, earthHides, nearFar } from './drawMath.js';
import { shapeMesh } from './shapes.js';
import { buildLine, viewportPx } from './lines.js';
import { iconCourse, iconPosition } from '../motion/iconMotion.js';
import { positionToEcef } from '../../geo/ellipsoid.js';

const WHITE = [1, 1, 1, 1];
/**
 * A contract colour (CSS text or [r, g, b, a?]) as sRGB [r, g, b, a]. The
 * view works in sRGB values end to end (index.js), so these are drawn and
 * blended as given, as the Cesium renderer blends them.
 */
const toColor = (c) =>
  typeof c === 'string'
    ? (cssColor(c) ?? WHITE)
    : c
      ? [c[0], c[1], c[2], c[3] ?? 1]
      : WHITE;
/** A three.js colour holding sRGB values as they are (no conversion). */
const raw = (r, g, b) =>
  new THREE.Color().setRGB(r, g, b, THREE.LinearSRGBColorSpace);

const NO_LINE = [0, 0, 0, 0];

/**
 * Translucent rows first, opaque ones over them, each in the set's order:
 * the Cesium renderer draws opaque billboards in a pass before translucent
 * ones, which then lose where they overlap.
 */
const opaqueLast = (rows) =>
  rows.some((r) => r.color[3] < 1)
    ? rows
        .filter((r) => r.color[3] < 1)
        .concat(rows.filter((r) => r.color[3] >= 1))
    : rows;

const splitInto = (v, high, low, i) => {
  const h = Math.fround(v);
  high[i] = h;
  low[i] = Math.fround(v - h);
};

/** The instanced billboard mesh, growing as needed. */
function createBillboards(atlas, { depthTest = true } = {}) {
  const camHigh = uniform(new THREE.Vector3());
  const camLow = uniform(new THREE.Vector3());
  const viewRot = uniform(new THREE.Matrix4());
  const pxScale = uniform(0); // view units per CSS pixel at depth 1

  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthTest,
    depthWrite: false,
  });
  material.vertexNode = Fn(() => {
    const h = attribute('high', 'vec3');
    const l = attribute('low', 'vec3');
    const size = attribute('size', 'vec2'); // CSS px
    const rot = attribute('rot', 'float'); // radians ccw
    const offset = attribute('offset', 'vec2'); // CSS px, y down
    const view = viewRot.mul(vec4(h.sub(camHigh).add(l.sub(camLow)), 1));
    const corner = positionGeometry.xy.mul(size);
    const c = cos(rot);
    const s = sin(rot);
    const turned = vec2(
      corner.x.mul(c).sub(corner.y.mul(s)),
      corner.x.mul(s).add(corner.y.mul(c)),
    );
    const px = turned.add(vec2(offset.x, offset.y.negate()));
    const k = view.z.negate().mul(pxScale);
    return cameraProjectionMatrix.mul(view.add(vec4(px.mul(k), 0, 0)));
  })();
  material.colorNode = Fn(() => {
    const cell = attribute('cell', 'float');
    const col = cell.mod(PER_ROW);
    const row = cell.div(PER_ROW).floor();
    const inset = 0.5 / CELL; // keep samples off the neighbouring cells
    const u = col.add(uv().x.clamp(inset, 1 - inset)).div(PER_ROW);
    const v = row
      .add(
        uv()
          .y.oneMinus()
          .clamp(inset, 1 - inset),
      )
      .div(PER_ROW);
    const tint = attribute('tint', 'vec4');
    const texel = texture(atlas.texture, vec2(u, v));
    // Cell 0 is a point: a disc worked out here, its outline ring outside
    // `inner` (a fraction of the radius), its edge smoothed over a pixel.
    const r = uv().sub(0.5).length().mul(2);
    const edge = clamp(
      r.oneMinus().mul(attribute('size', 'vec2').x.mul(0.5)).add(0.5),
      0,
      1,
    );
    const disc = mix(
      tint,
      attribute('line', 'vec4'),
      step(attribute('inner', 'float'), r),
    );
    const out = cell
      .lessThan(0.5)
      .select(vec4(disc.rgb, disc.a.mul(edge)), texel.mul(tint));
    If(out.a.lessThan(0.01), () => {
      Discard();
    });
    return out;
  })();

  const geometry = new THREE.InstancedBufferGeometry().copy(
    new THREE.PlaneGeometry(1, 1),
  );
  geometry.deleteAttribute('normal');
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = depthTest ? 9 : 10;

  // One interleaved instance buffer: WebGPU allows 8 vertex buffers per
  // pipeline, and seven separate attributes plus the quad's would pass it.
  const LAYOUT = {
    high: 3,
    low: 3,
    size: 2,
    rot: 1,
    offset: 2,
    cell: 1,
    tint: 4,
    line: 4,
    inner: 1,
  };
  const STRIDE = 21;
  let capacity = 0;
  let data = null;
  let buffer = null;
  const grow = (n) => {
    capacity = Math.max(1024, 2 ** Math.ceil(Math.log2(n)));
    data = new Float32Array(capacity * STRIDE);
    buffer = new THREE.InstancedInterleavedBuffer(data, STRIDE);
    buffer.setUsage(THREE.DynamicDrawUsage);
    let offset = 0;
    for (const [name, k] of Object.entries(LAYOUT)) {
      geometry.setAttribute(
        name,
        new THREE.InterleavedBufferAttribute(buffer, k, offset),
      );
      offset += k;
    }
  };
  grow(1);

  return {
    mesh,
    /** Fill from `rows` (see drawSets' frame) and the eye. */
    update(rows, camera, heightPx) {
      if (rows.length > capacity) grow(rows.length);
      const e = camera.matrixWorld.elements;
      const ch = new Float32Array(3);
      const cl = new Float32Array(3);
      for (let k = 0; k < 3; k++) splitInto(e[12 + k], ch, cl, k);
      camHigh.value.set(ch[0], ch[1], ch[2]);
      camLow.value.set(cl[0], cl[1], cl[2]);
      viewRot.value.copy(camera.matrixWorldInverse).setPosition(0, 0, 0);
      pxScale.value = (2 * Math.tan((camera.fov * Math.PI) / 360)) / heightPx;
      rows.forEach((r, i) => {
        const o = i * STRIDE;
        const xyz = [r.p.x, r.p.y, r.p.z];
        for (let k = 0; k < 3; k++) {
          const h = Math.fround(xyz[k]);
          data[o + k] = h;
          data[o + 3 + k] = Math.fround(xyz[k] - h);
        }
        data[o + 6] = r.w;
        data[o + 7] = r.h;
        data[o + 8] = r.rot;
        data[o + 9] = r.ox;
        data[o + 10] = r.oy;
        data[o + 11] = r.cell;
        data.set(r.color, o + 12);
        data.set(r.line ?? NO_LINE, o + 16);
        data[o + 20] = r.inner ?? 1;
      });
      buffer.needsUpdate = true;
      geometry.instanceCount = rows.length;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}

/** Packed ECEF floats relative to their first point, and that point. */
function relative(packed) {
  const ox = packed[0];
  const oy = packed[1];
  const oz = packed[2];
  const local = new Float32Array(packed.length);
  for (let i = 0; i < packed.length; i += 3) {
    local[i] = packed[i] - ox;
    local[i + 1] = packed[i + 1] - oy;
    local[i + 2] = packed[i + 2] - oz;
  }
  return { local, origin: [ox, oy, oz] };
}

/**
 * One shape item as a three.js group (fill and outline), or null when it
 * has nothing to draw. Clamped shapes are drawn over the ground (no depth
 * test), the contract's `overlay` fallback; the frame hides them behind the
 * Earth by their centre.
 * shortcut: image fills are not drawn (outline only).
 */
function buildShape(item) {
  const { triangles, outlines } = shapeMesh(item);
  const clamped =
    item.extrudeHeight === undefined &&
    item.geometry.kind !== 'wall' &&
    (item.height ?? 'clampGround') === 'clampGround';
  const group = new THREE.Group();
  const materials = [];
  const fill = item.fill;
  const colorFill = fill && (typeof fill === 'string' || Array.isArray(fill));
  if (!item.outlineOnly && colorFill && triangles.length) {
    const { local, origin } = relative(triangles);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(local, 3));
    const [r, g, b, a] = toColor(fill);
    const material = new THREE.MeshBasicNodeMaterial({
      color: raw(r, g, b),
      opacity: a,
      transparent: a < 1,
      side: THREE.DoubleSide,
      depthTest: !clamped,
      // Opaque solids hide what is behind them (buildings over icons).
      depthWrite: !clamped && a >= 1 && !item.animate,
    });
    // Lit (by default when extruded) as the Cesium renderer shades it:
    // two lights fixed to the eye, from the viewer and from screen-up,
    // over half the colour as ambient (czm_phong), on sRGB values.
    if (!clamped && (item.lit ?? item.extrudeHeight !== undefined)) {
      geometry.computeVertexNormals(); // unindexed: one normal per face
      material.colorNode = Fn(() => {
        const n = normalViewGeometry.toVar();
        If(n.z.lessThan(0), () => n.assign(n.negate())); // face the eye
        const k = max(n.z, 0).add(max(n.y, 0)).mul(0.5).add(0.5);
        return vec3(r, g, b).mul(k);
      })();
    }
    material.userData.alpha = a;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(...origin);
    mesh.frustumCulled = false;
    mesh.renderOrder = clamped ? 3 : 2;
    group.add(mesh);
    materials.push(material);
  }
  if (item.outline) {
    const [r, g, b, a] = toColor(item.outline);
    for (const ring of outlines) {
      if (ring.length < 6) continue;
      // WebGPU has no line loops: close the ring, draw a strip.
      const { local, origin } = relative([...ring, ring[0], ring[1], ring[2]]);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(local, 3));
      const material = new THREE.LineBasicNodeMaterial({
        color: raw(r, g, b),
        opacity: a,
        transparent: a < 1,
        depthTest: !clamped,
        depthWrite: false,
      });
      material.userData.alpha = a;
      const line = new THREE.Line(geometry, material);
      line.position.set(...origin);
      line.frustumCulled = false;
      line.renderOrder = clamped ? 4 : 2;
      group.add(line);
      materials.push(material);
    }
  }
  if (!group.children.length) return null;
  // The centre, to hide a clamped shape behind the Earth.
  const src = triangles.length ? triangles : outlines[0];
  const centre = { x: 0, y: 0, z: 0 };
  const count = src.length / 3;
  for (let i = 0; i < src.length; i += 3) {
    centre.x += src[i] / count;
    centre.y += src[i + 1] / count;
    centre.z += src[i + 2] / count;
  }
  return {
    object: group,
    materials,
    pulse: item.animate ?? null,
    centre,
    clamped,
  };
}

/**
 * @param {object} opts
 * @param {object} opts.logic The stub renderer (its `testing` view of the sets).
 * @param {THREE.Scene} opts.scene
 * @param {ReturnType<typeof import('./iconAtlas.js').createIconAtlas>} opts.atlas
 */
export function createDrawLayer({ logic, scene, atlas }) {
  // Depth-tested, and drawn over depth (`disableDepthTest` within range).
  const billboards = createBillboards(atlas);
  const overBillboards = createBillboards(atlas, { depthTest: false });
  scene.add(billboards.mesh, overBillboards.mesh);
  const objectsGroup = new THREE.Group();
  scene.add(objectsGroup);
  // Lines and shapes, one three.js object per item:
  // `${set}|${id}` → { item, object, materials, pulse?, centre?, clamped?, kind }
  const objects = new Map();
  const rows = [];
  const overRows = [];

  const drop = (key) => {
    const entry = objects.get(key);
    if (!entry) return;
    objectsGroup.remove(entry.object);
    entry.object.traverse((o) => {
      o.geometry?.dispose();
      o.material?.dispose();
    });
    objects.delete(key);
  };

  /** Keep `key`'s object in step with `item`; the stub stores a new object per update. */
  const keep = (key, item, kind, live) => {
    live.add(key);
    const kept = objects.get(key);
    // Lines draw in the sets' order, later over earlier, as Cesium's do
    // (three.js would sort them by distance).
    if (kept?.kind === 'lines')
      kept.object.renderOrder =
        Math.floor(kept.object.renderOrder) + live.size * 1e-6;
    if (kept?.item === item) return;
    drop(key);
    let built = null;
    if (kind === 'lines') {
      const line = buildLine(item, toColor);
      if (line) {
        line.renderOrder += live.size * 1e-6;
        built = { object: line, materials: [line.material] };
      }
    } else built = buildShape(item);
    if (!built) return;
    objectsGroup.add(built.object);
    objects.set(key, { ...built, item, kind });
  };

  return {
    /** Draw this frame's items; `camera` is placed, `heightPx` the canvas' CSS height. */
    frame(camera, heightPx) {
      viewportPx.value.set(heightPx * camera.aspect, heightPx);
      const t = logic.testing;
      const c = camera.position;
      const m = camera.matrixWorldInverse.elements;
      rows.length = 0;
      overRows.length = 0;
      const live = new Set();
      for (const setId of t.sets()) {
        const record = t.setRecord(setId);
        if (!record?.show) continue;
        if (record.kind === 'icons' || record.kind === 'points') {
          for (const item of record.items.values()) {
            if (item.show === false) continue;
            // A live-clock icon moves on real time here; anything else is
            // where the stub puts it (scene clock, clamped, still).
            const live =
              record.kind === 'icons' &&
              (item.motion || item.courseGlide) &&
              record.spec.motionClock?.kind !== 'scene' &&
              item.height !== 'clampGround';
            const now = live
              ? Date.now() - (record.spec.motionClock?.delayMs ?? 0)
              : 0;
            const p =
              live && item.motion
                ? iconPosition(
                    { motion: item.motion, pos: positionToEcef(item.pos) },
                    now,
                  )
                : t.drawnPosition({ set: setId, id: item.id });
            if (!p || earthHides(c, p)) continue;
            const d = Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z);
            if (
              item.displayRange &&
              (d < item.displayRange[0] || d >= item.displayRange[1])
            )
              continue;
            const into = d < (item.disableDepthTest ?? 0) ? overRows : rows;
            const scale = (item.scale ?? 1) * nearFar(item.scaleByDistance, d);
            const fade = nearFar(item.fadeByDistance, d);
            if (record.kind === 'points') {
              const color = toColor(item.color);
              // The outline rings the point: pixelSize stays the inner disc.
              const ow =
                item.outlineWidth > 0 && item.outlineColor
                  ? item.outlineWidth
                  : 0;
              const size = (item.pixelSize + 2 * ow) * scale;
              const line = ow ? toColor(item.outlineColor) : null;
              into.push({
                p,
                w: size,
                h: size,
                inner: ow ? item.pixelSize / (item.pixelSize + 2 * ow) : 1,
                line: line && [line[0], line[1], line[2], line[3] * fade],
                rot: 0,
                ox: 0,
                oy: 0,
                cell: 0,
                color: [color[0], color[1], color[2], color[3] * fade],
              });
              continue;
            }
            const color = toColor(item.color);
            const alpha =
              color[3] * (item.alpha ?? 1) * (item.focus ?? 1) * fade;
            const [w, h] = item.size ?? [16, 16];
            const rot =
              item.rotationMode === 'course' &&
              (Number.isFinite(item.course) || live)
                ? courseScreenAngle(
                    p,
                    live ? iconCourse(item, now) : item.course,
                    m,
                  )
                : (item.rotation ?? 0);
            const oScale = item.offsetScalesByDistance ? scale : 1;
            const anchorY =
              item.anchor === 'bottom'
                ? -(h * scale) / 2
                : item.anchor === 'top'
                  ? (h * scale) / 2
                  : 0;
            into.push({
              p,
              w: w * scale,
              h: h * scale,
              rot,
              ox: (item.pixelOffset?.x ?? 0) * oScale,
              oy: (item.pixelOffset?.y ?? 0) * oScale + anchorY,
              cell: atlas.cell(item.image),
              color: [color[0], color[1], color[2], alpha],
            });
          }
        } else if (record.kind === 'lines' || record.kind === 'shapes') {
          for (const item of record.items.values()) {
            if (item.show === false) continue;
            keep(`${setId}|${item.id}`, item, record.kind, live);
          }
        }
      }
      for (const key of [...objects.keys()]) if (!live.has(key)) drop(key);
      // Per frame: clamped shapes hide behind the Earth; pulses swing alpha.
      const now = performance.now();
      let shapes = 0;
      for (const entry of objects.values()) {
        if (entry.kind !== 'shapes') continue;
        shapes += 1;
        if (entry.clamped) entry.object.visible = !earthHides(c, entry.centre);
        if (entry.pulse) {
          const { from, to, periodMs } = entry.pulse;
          const k =
            from +
            (to - from) *
              (0.5 - 0.5 * Math.cos((2 * Math.PI * now) / periodMs));
          for (const mat of entry.materials) {
            mat.opacity = mat.userData.alpha * k;
            mat.transparent = true;
          }
        }
      }
      billboards.update(opaqueLast(rows), camera, heightPx);
      overBillboards.update(opaqueLast(overRows), camera, heightPx);
      return {
        billboards: rows.length + overRows.length,
        lines: objects.size - shapes,
        shapes,
      };
    },
    dispose() {
      for (const key of [...objects.keys()]) drop(key);
      billboards.dispose();
      overBillboards.dispose();
    },
  };
}
