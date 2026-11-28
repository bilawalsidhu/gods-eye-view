/**
 * @module render/webgpu/lines
 * @description A `LineItem` drawn `widthPx` wide on screen: each segment is
 * a quad whose corners the vertex shader pushes out from the projected
 * segment, and each style is the Cesium renderer's polyline material on
 * the quad's `st` (s along the whole line, t across it): solid with an
 * outline, glow, dash and arrow.
 *
 * shortcut: segments are separate quads (no mitred joins), so a wide line
 * shows a notch where it turns; `pattern`, `flow`, `split`, `depthFail`,
 * `segmentColors`/`segmentShow` and `revealFraction` draw as solid lines;
 * upgrade when a layer leans on them.
 */
import * as THREE from 'three/webgpu';
import {
  Discard,
  Fn,
  If,
  abs,
  atan,
  attribute,
  cameraNear,
  clamp,
  cameraProjectionMatrix,
  cos,
  float,
  floor,
  fract,
  fwidth,
  max,
  min,
  mix,
  mod,
  modelViewMatrix,
  positionGeometry,
  pow,
  screenCoordinate,
  screenSize,
  sin,
  uniform,
  varyingProperty,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';

/**
 * Per-segment quads of a polyline, relative to its first point.
 * @param {ArrayLike<number>} packed ECEF x, y, z per point.
 * @returns {null | {origin: number[], a: Float32Array, b: Float32Array,
 *   corner: Float32Array, s: Float32Array, index: Uint32Array}}
 *   Four vertices a segment: `a`/`b` its ends, `corner` (side ±1, end 0|1),
 *   `s` the fractions of the line's length at its two ends.
 */
export function lineGeometry(packed) {
  const n = packed.length / 3;
  if (n < 2) return null;
  const [ox, oy, oz] = [packed[0], packed[1], packed[2]];
  // Cumulative length, metres, for s.
  const along = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    const k = i * 3;
    along[i] =
      along[i - 1] +
      Math.hypot(
        packed[k] - packed[k - 3],
        packed[k + 1] - packed[k - 2],
        packed[k + 2] - packed[k - 1],
      );
  }
  const total = along[n - 1] || 1;
  const segs = n - 1;
  const a = new Float32Array(segs * 12);
  const b = new Float32Array(segs * 12);
  const corner = new Float32Array(segs * 8);
  const s = new Float32Array(segs * 8);
  const index = new Uint32Array(segs * 6);
  for (let i = 0; i < segs; i++) {
    const p = i * 3;
    const q = p + 3;
    for (let v = 0; v < 4; v++) {
      const o = (i * 4 + v) * 3;
      a[o] = packed[p] - ox;
      a[o + 1] = packed[p + 1] - oy;
      a[o + 2] = packed[p + 2] - oz;
      b[o] = packed[q] - ox;
      b[o + 1] = packed[q + 1] - oy;
      b[o + 2] = packed[q + 2] - oz;
      const c = (i * 4 + v) * 2;
      corner[c] = v % 2 ? 1 : -1;
      corner[c + 1] = v < 2 ? 0 : 1;
      s[c] = along[i] / total;
      s[c + 1] = along[i + 1] / total;
    }
    const base = i * 4;
    index.set([base, base + 1, base + 2, base + 2, base + 1, base + 3], i * 6);
  }
  return { origin: [ox, oy, oz], a, b, corner, s, index };
}

/**
 * czm_antialias: within 0.1 (of the width, across) of the line between two
 * colours, fade toward their average.
 */
const antialias = (c1, c2, current, dist) =>
  mix(c1.add(c2).mul(0.5), current, clamp(dist.div(0.1), 0, 1));

/** The canvas size in CSS pixels; drawSets sets it each frame. */
export const viewportPx = uniform(new THREE.Vector2(1, 1));

/**
 * A wide-line material for `style` (colours as sRGB [r, g, b, a]).
 * @param {object} style The item's style, colours already converted.
 * @param {number} widthPx
 */
function lineMaterial(style, widthPx, { depthTest }) {
  const angle = varyingProperty('float', 'vLineAngle');
  const width = uniform(widthPx);
  // Glow and the arrow's soft edges blend; so does a translucent colour.
  const transparent =
    style.kind === 'glow' || style.kind === 'arrow' || style.color[3] < 1;
  const material = new THREE.MeshBasicNodeMaterial({
    transparent,
    depthTest,
    // Opaque lines hide what is behind them, as Cesium's do; ties go to the
    // later line (three's LessEqual depth test, drawn in the sets' order).
    depthWrite: depthTest && !transparent,
    side: THREE.DoubleSide,
  });

  material.vertexNode = Fn(() => {
    const corner = attribute('corner', 'vec2');
    const A = modelViewMatrix.mul(vec4(positionGeometry, 1)).toVar();
    const B = modelViewMatrix.mul(vec4(attribute('b', 'vec3'), 1)).toVar();
    // Clip the segment to the near plane, so neither end projects behind the eye.
    const near = cameraNear.negate();
    If(A.z.greaterThan(near), () => {
      A.assign(A.add(B.sub(A).mul(near.sub(A.z).div(B.z.sub(A.z)))));
    });
    If(B.z.greaterThan(near), () => {
      B.assign(B.add(A.sub(B).mul(near.sub(B.z).div(A.z.sub(B.z)))));
    });
    const cA = cameraProjectionMatrix.mul(A);
    const cB = cameraProjectionMatrix.mul(B);
    const half = viewportPx.mul(0.5);
    const sA = cA.xy.div(cA.w).mul(half);
    const sB = cB.xy.div(cB.w).mul(half);
    const d = sB.sub(sA);
    const dir = d.div(max(d.length(), 1e-6));
    // Cesium's dash angle: window direction, quantized to 45°.
    const q = Math.PI / 4;
    angle.assign(
      floor(
        atan(dir.x, dir.y)
          .sub(Math.PI / 2)
          .div(q)
          .add(0.5),
      ).mul(q),
    );
    const here = corner.y.lessThan(0.5).select(cA, cB);
    const normal = vec2(dir.y.negate(), dir.x);
    const offset = normal.mul(corner.x).mul(width.mul(0.5)).div(half);
    return vec4(here.xy.add(offset.mul(here.w)), here.z, here.w);
  })();

  const color = uniform(new THREE.Vector4(...style.color));
  material.colorNode = Fn(() => {
    const corner = attribute('corner', 'vec2');
    const sEnds = attribute('s', 'vec2');
    const t = corner.x.mul(0.5).add(0.5);
    const s = sEnds.x.add(sEnds.y.sub(sEnds.x).mul(corner.y));
    if (style.kind === 'glow') {
      // PolylineGlowMaterial.
      const power = float(style.power);
      const glow = power
        .div(abs(t.sub(0.5)))
        .sub(power.div(0.5))
        .toVar();
      const taper = style.taper ?? 1;
      if (taper <= 0.99999)
        glow.mulAssign(
          min(
            1,
            float(taper)
              .div(float(0.5).sub(s.mul(0.5)))
              .sub(taper / 0.5),
          ),
        );
      const a = min(1, glow).mul(color.w);
      If(a.lessThanEqual(0.005), () => Discard());
      return vec4(max(vec3(glow.sub(1)).add(color.xyz), color.xyz), a);
    }
    if (style.kind === 'dash') {
      // PolylineDashMaterial: the dash runs in window pixels (y up), along
      // the quantized angle.
      const x = screenCoordinate.x;
      const y = screenSize.y.sub(screenCoordinate.y);
      const pos = cos(angle).mul(x).sub(sin(angle).mul(y));
      const index = floor(fract(pos.div(style.length)).mul(16));
      const bit = mod(
        floor(float(style.pattern16 ?? 255).div(pow(2, index))),
        2,
      );
      If(bit.lessThan(1), () => Discard());
      return color;
    }
    if (style.kind === 'arrow') {
      // PolylineArrowMaterial: a shaft 30 % of the width, a head 10 px long.
      const base = float(1).sub(abs(fwidth(s)).mul(10));
      const upper = float(0.5).div(base.sub(1)).mul(s.sub(base)).add(1);
      const lower = float(-0.5).div(base.sub(1)).mul(s.sub(base));
      const shaft = t
        .greaterThanEqual(0.35)
        .and(t.lessThan(0.65))
        .and(s.lessThan(base));
      const head = s
        .greaterThanEqual(base)
        .and(t.lessThan(upper))
        .and(t.greaterThanEqual(lower));
      const dist = s
        .lessThan(base)
        .select(
          min(abs(t.sub(0.35)), abs(t.sub(0.65))),
          min(abs(t.sub(upper)), abs(t.sub(lower))),
        );
      const out = antialias(
        vec4(0),
        color,
        shaft.or(head).select(color, vec4(0)),
        dist,
      ).toVar();
      If(out.w.lessThan(0.005), () => Discard());
      return out;
    }
    if (style.outline) {
      // PolylineOutlineMaterial: the outline inside the width.
      const inner = (0.5 * (widthPx - style.outline.widthPx)) / widthPx;
      const edge = uniform(new THREE.Vector4(...style.outline.color));
      const dist = abs(abs(t.sub(0.5)).sub(inner));
      return antialias(
        edge,
        color,
        abs(t.sub(0.5)).lessThan(inner).select(color, edge),
        dist,
      );
    }
    return color;
  })();
  return material;
}

/**
 * One line item as a mesh, or null under two points.
 * @param {object} item The `LineItem`.
 * @param {(c: unknown) => number[]} toColor sRGB [r, g, b, a] of a contract colour.
 */
export function buildLine(item, toColor) {
  const src = item.positions;
  const packed =
    src instanceof Float64Array ? src : src.flatMap((p) => [p.x, p.y, p.z]);
  const g = lineGeometry(packed);
  if (!g) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(g.a, 3));
  geometry.setAttribute('b', new THREE.BufferAttribute(g.b, 3));
  geometry.setAttribute('corner', new THREE.BufferAttribute(g.corner, 2));
  geometry.setAttribute('s', new THREE.BufferAttribute(g.s, 2));
  geometry.setIndex(new THREE.BufferAttribute(g.index, 1));
  const st = item.style ?? { kind: 'solid' };
  const style = {
    ...st,
    // Styles not drawn yet fall back to solid in their colour.
    kind: ['solid', 'glow', 'dash', 'arrow'].includes(st.kind)
      ? st.kind
      : 'solid',
    color: toColor(st.color ?? st.behind),
    ...(st.kind === 'solid' && st.outline
      ? { outline: { ...st.outline, color: toColor(st.outline.color) } }
      : { outline: undefined }),
  };
  const draped = item.mode === 'draped';
  const material = lineMaterial(style, item.widthPx ?? 1, {
    depthTest: !draped,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(...g.origin);
  mesh.frustumCulled = false;
  mesh.renderOrder = draped ? 5 : 1;
  return mesh;
}
