/**
 * @module render/webgpu/shapes
 * @description A `ShapeItem`'s geometry as ECEF triangles and outline rings,
 * independent of three.js drawing: rings in degrees and metres, densified so
 * long edges follow the Earth, triangulated in the plane tangent at the
 * shape's centre (earcut, through three's ShapeUtils), with the extruded
 * sides and walls as quads.
 */
import { ShapeUtils, Vector2 } from 'three';
import { fromDegrees, positionToEcef, toLonLatH } from '../../geo/ellipsoid.js';

/** Longest edge, degrees, before it is split (so chords stay near the surface). */
const MAX_STEP_DEG = 0.25;
const ELLIPSE_STEPS = 72;
const D2R = Math.PI / 180;

/** Split each edge of a closed ring of `{lon, lat, height}` into steps of at most `maxDeg`. */
export function densify(ring, maxDeg = MAX_STEP_DEG) {
  const out = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    let dLon = b.lon - a.lon;
    if (dLon > 180) dLon -= 360; // the short way across the antimeridian
    if (dLon < -180) dLon += 360;
    const n = Math.max(
      1,
      Math.ceil(Math.max(Math.abs(dLon), Math.abs(b.lat - a.lat)) / maxDeg),
    );
    for (let k = 0; k < n; k++) {
      const t = k / n;
      out.push({
        lon: a.lon + dLon * t,
        lat: a.lat + (b.lat - a.lat) * t,
        height: a.height + (b.height - a.height) * t,
      });
    }
  }
  return out;
}

const llh = (pos, keepHeight) => {
  const c = toLonLatH(positionToEcef(pos));
  return { lon: c.lon, lat: c.lat, height: keepHeight ? c.height : 0 };
};

/** The East and North unit vectors at ECEF `p`. */
function enuAt(p) {
  const c = toLonLatH(p);
  const lon = c.lon * D2R;
  const lat = c.lat * D2R;
  return {
    e: { x: -Math.sin(lon), y: Math.cos(lon), z: 0 },
    n: {
      x: -Math.sin(lat) * Math.cos(lon),
      y: -Math.sin(lat) * Math.sin(lon),
      z: Math.cos(lat),
    },
  };
}

/**
 * A shape's closed rings (outer first, holes after) in degrees and metres,
 * or null for a wall (which has no area).
 */
export function shapeRings(g) {
  if (g.kind === 'polygon') {
    return g.rings
      .filter((r) => r.length >= 3)
      .map((r) => r.map((p) => llh(p, g.perPositionHeight)));
  }
  if (g.kind === 'rectangle') {
    const { west, south, east, north } = g.rect;
    const h = g.height ?? 0;
    const span = (((east - west) % 360) + 360) % 360 || 360;
    const cx = west + span / 2;
    const cy = (south + north) / 2;
    const r = g.rotation ?? 0;
    const corner = (dx, dy) => ({
      lon: cx + dx * Math.cos(r) - dy * Math.sin(r),
      lat: cy + dx * Math.sin(r) + dy * Math.cos(r),
      height: h,
    });
    const hx = span / 2;
    const hy = (north - south) / 2;
    return [
      [corner(-hx, -hy), corner(hx, -hy), corner(hx, hy), corner(-hx, hy)],
    ];
  }
  if (g.kind === 'ellipse') {
    const c = positionToEcef(g.center);
    const centre = toLonLatH(c);
    const { e, n } = enuAt(c);
    const r = g.rotation ?? 0;
    // Major axis: east turned counter-clockwise by r, as the Cesium renderer's
    // EllipseGeometry draws it (its references); the contract text says north.
    const major = { e: Math.cos(r), n: Math.sin(r) };
    const minor = { e: -Math.sin(r), n: Math.cos(r) };
    const ring = [];
    for (let k = 0; k < ELLIPSE_STEPS; k++) {
      const t = (2 * Math.PI * k) / ELLIPSE_STEPS;
      const de =
        g.semiMajor * Math.cos(t) * major.e +
        g.semiMinor * Math.sin(t) * minor.e;
      const dn =
        g.semiMajor * Math.cos(t) * major.n +
        g.semiMinor * Math.sin(t) * minor.n;
      const p = {
        x: c.x + de * e.x + dn * n.x,
        y: c.y + de * e.y + dn * n.y,
        z: c.z + de * e.z + dn * n.z,
      };
      const q = toLonLatH(p);
      ring.push({ lon: q.lon, lat: q.lat, height: centre.height });
    }
    return [ring];
  }
  return null;
}

/**
 * Triangles and outline rings of a shape, in ECEF.
 * @returns {{ triangles: number[], outlines: number[][] }} `triangles`:
 *   packed x, y, z per vertex, three vertices a triangle; each outline a
 *   packed closed ring.
 */
export function shapeMesh(item) {
  const g = item.geometry;
  const triangles = [];
  const outlines = [];
  const push = (arr, p) => arr.push(p.x, p.y, p.z);
  const at = (q, h) => fromDegrees(q.lon, q.lat, h ?? q.height);

  if (g.kind === 'wall') {
    const pts = g.positions.map((p) => llh(p, true));
    for (let i = 0; i + 1 < pts.length; i++) {
      const lo = (k) => g.minimumHeights?.[k] ?? 0;
      const hi = (k) => g.maximumHeights?.[k] ?? pts[k].height;
      const a0 = at(pts[i], lo(i));
      const a1 = at(pts[i], hi(i));
      const b0 = at(pts[i + 1], lo(i + 1));
      const b1 = at(pts[i + 1], hi(i + 1));
      for (const p of [a0, b0, b1, a0, b1, a1]) push(triangles, p);
    }
    const top = [];
    pts.forEach((q, k) => push(top, at(q, g.maximumHeights?.[k] ?? q.height)));
    outlines.push(top);
    return { triangles, outlines };
  }

  const rings = shapeRings(g)?.map((r) => densify(r));
  if (!rings?.length || rings[0].length < 3) return { triangles, outlines };
  const top = item.extrudeHeight;

  // Triangulate in the plane tangent at the outer ring's first point.
  const origin = at(rings[0][0], 0);
  const { e, n } = enuAt(origin);
  const flat = (q) => {
    const p = at(q, 0);
    const d = { x: p.x - origin.x, y: p.y - origin.y, z: p.z - origin.z };
    return new Vector2(
      d.x * e.x + d.y * e.y + d.z * e.z,
      d.x * n.x + d.y * n.y + d.z * n.z,
    );
  };
  const all = rings.flat();
  const faces = ShapeUtils.triangulateShape(
    rings[0].map(flat),
    rings.slice(1).map((r) => r.map(flat)),
  );
  for (const face of faces)
    for (const k of face) push(triangles, at(all[k], top));

  for (const ring of rings) {
    const loop = [];
    for (const q of ring) push(loop, at(q, top));
    outlines.push(loop);
    if (top !== undefined) {
      // Sides from the ring's own height up to the extruded face.
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        const a0 = at(a);
        const a1 = at(a, top);
        const b0 = at(b);
        const b1 = at(b, top);
        for (const p of [a0, b0, b1, a0, b1, a1]) push(triangles, p);
      }
    }
  }
  return { triangles, outlines };
}
