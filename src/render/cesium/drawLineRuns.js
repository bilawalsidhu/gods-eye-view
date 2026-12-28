/**
 * @module render/cesium/drawLineRuns
 * @description A solid line in many runs, drawn over the surface from one
 * copy of each point.
 *
 * As Cesium polyline geometry such a line costs an object a point, then four
 * vertices a point copied several times over while they are built, all thrown
 * away at each new line. Here each point is written once (`BYTES_PER_POINT`)
 * and sent to the graphics card. Each segment is an instance of one quad which
 * reads four points in a row: the one before it, its two ends and the one after.
 *
 * It looks the same: Cesium's own polyline shader places the quad's corners,
 * from the same high and low halves of each coordinate, and the line draws once
 * where it is in front of the surface and once where it is behind, as a
 * primitive with a depth-fail appearance does.
 */
import * as Cesium from 'cesium';
import { polylineShaderCommon } from './internals.js';

/** A point: its high half, its low half, and whether a segment starts at it. */
export const FLOATS_PER_POINT = 7;
const BYTES_PER_POINT = FLOATS_PER_POINT * 4;
/** Points a segment reads: before it, its start, its end, after it. */
const POINTS_PER_SEGMENT = 4;
/** Cesium leaves out a point this close to the last one it kept (relative). */
const SAME_POINT_EPSILON = Cesium.Math.EPSILON10;
/** Cesium cuts a longer segment along the Earth's curve. */
const LONGEST_SEGMENT_M = Cesium.Math.chordLength(
  Cesium.Math.RADIANS_PER_DEGREE,
  Cesium.Ellipsoid.WGS84.maximumRadius,
);
/** Floats kept from line to line to write points in: a longer line's are not. */
const KEPT_FLOATS = 262_144;

const sameCoordinate = (a, b) =>
  Math.abs(a - b) <= SAME_POINT_EPSILON * Math.max(1, Math.abs(a), Math.abs(b));

const samePoint = (p, i, j) =>
  sameCoordinate(p[i], p[j]) &&
  sameCoordinate(p[i + 1], p[j + 1]) &&
  sameCoordinate(p[i + 2], p[j + 2]);

/** Whether a run holds a segment Cesium cuts along the Earth's curve. */
function hasLongSegment(p, breaks) {
  const points = p.length / 3;
  let next = 0;
  let last = 0;
  for (let i = 1; i < points; i += 1) {
    const at = i * 3;
    if (next < breaks.length && i === breaks[next]) {
      next += 1;
      last = at;
      continue;
    }
    if (samePoint(p, at, last)) continue;
    const dx = p[at] - p[last];
    const dy = p[at + 1] - p[last + 1];
    const dz = p[at + 2] - p[last + 2];
    if (Math.sqrt(dx * dx + dy * dy + dz * dz) > LONGEST_SEGMENT_M) return true;
    last = at;
  }
  return false;
}

/**
 * The line with every segment too long to draw straight cut along the Earth's
 * curve, by Cesium's own code for its polylines; the same arrays with none.
 * @param {Float64Array} positions x, y, z a point.
 * @param {ArrayLike<number>} breaks The points that start a run but the first.
 * @returns {{ positions: Float64Array, breaks: ArrayLike<number> }}
 */
export function cutLongSegments(positions, breaks) {
  if (!hasLongSegment(positions, breaks)) return { positions, breaks };
  const cut = [];
  const cutBreaks = [];
  for (let r = 0; r <= breaks.length; r += 1) {
    const from = r === 0 ? 0 : breaks[r - 1];
    const to = r < breaks.length ? breaks[r] : positions.length / 3;
    const run = [];
    for (let i = from; i < to; i += 1) {
      const point = Cesium.Cartesian3.unpack(positions, i * 3);
      // Cesium leaves out repeated points first: it cannot cut between them.
      if (
        !Cesium.Cartesian3.equalsEpsilon(point, run.at(-1), SAME_POINT_EPSILON)
      )
        run.push(point);
    }
    // One point draws nothing.
    if (run.length < 2) continue;
    if (cut.length > 0) cutBreaks.push(cut.length / 3);
    const arc = Cesium.PolylinePipeline.generateArc({
      positions: run,
      minDistance: LONGEST_SEGMENT_M,
      height: Cesium.PolylinePipeline.extractHeights(
        run,
        Cesium.Ellipsoid.WGS84,
      ),
    });
    for (const value of arc) cut.push(value);
  }
  return { positions: Float64Array.from(cut), breaks: cutBreaks };
}

/** Floats `encodeLineRuns` may write. */
export const lineRunFloats = (positions, breaks) =>
  (positions.length / 3 + 2 * (breaks.length + 1)) * FLOATS_PER_POINT;

/** Writes the point (`x`, `y`, `z`) at `at`, halved as Cesium's `EncodedCartesian3`. */
function writePoint(out, at, x, y, z, starts) {
  const hx = Math.trunc(x / 65536) * 65536;
  const hy = Math.trunc(y / 65536) * 65536;
  const hz = Math.trunc(z / 65536) * 65536;
  out[at] = hx;
  out[at + 1] = hy;
  out[at + 2] = hz;
  out[at + 3] = x - hx;
  out[at + 4] = y - hy;
  out[at + 5] = z - hz;
  out[at + 6] = starts;
}

/**
 * Writes a line's runs into `out`, one point after another: each run between
 * two points of its own, its first segment run on backwards and its last one
 * forwards, as Cesium's polylines end.
 * @param {Float64Array} p x, y, z a point.
 * @param {ArrayLike<number>} breaks The points that start a run but the first.
 * @param {Float32Array} out At least `lineRunFloats` long.
 * @returns {number} The floats written: 0 for a line with nothing to draw.
 */
export function encodeLineRuns(p, breaks, out) {
  let at = 0;
  for (let r = 0; r <= breaks.length; r += 1) {
    const first = (r === 0 ? 0 : breaks[r - 1]) * 3;
    const end = r < breaks.length ? breaks[r] * 3 : p.length;
    if (end - first < 6) continue;
    const runAt = at;
    // The run's first point goes in after the one before it, written below.
    at += FLOATS_PER_POINT;
    let second = -1;
    let beforeLast = -1;
    let last = first;
    writePoint(out, at, p[first], p[first + 1], p[first + 2], 1);
    at += FLOATS_PER_POINT;
    for (let i = first + 3; i < end; i += 3) {
      if (samePoint(p, i, last)) continue;
      if (second < 0) second = i;
      beforeLast = last;
      last = i;
      writePoint(out, at, p[i], p[i + 1], p[i + 2], 1);
      at += FLOATS_PER_POINT;
    }
    if (second < 0) {
      at = runAt;
      continue;
    }
    writePoint(
      out,
      runAt,
      p[first] + (p[first] - p[second]),
      p[first + 1] + (p[first + 1] - p[second + 1]),
      p[first + 2] + (p[first + 2] - p[second + 2]),
      0,
    );
    // No segment starts at the run's last point.
    out[at - 1] = 0;
    writePoint(
      out,
      at,
      p[last] + (p[last] - p[beforeLast]),
      p[last + 1] + (p[last + 1] - p[beforeLast + 1]),
      p[last + 2] + (p[last + 2] - p[beforeLast + 2]),
      0,
    );
    at += FLOATS_PER_POINT;
  }
  return at;
}

const ATTRIBUTE_LOCATIONS = Object.freeze({
  corner: 0,
  prevHigh: 1,
  prevLow: 2,
  startHigh: 3,
  startLow: 4,
  endHigh: 5,
  endLow: 6,
  nextHigh: 7,
  nextLow: 8,
  starts: 9,
});

/** `corner`: 0 at the segment's start or 1 at its end, and -1 or 1 across it. */
const VERTEX_MAIN = `
in vec2 corner;
in vec3 prevHigh;
in vec3 prevLow;
in vec3 startHigh;
in vec3 startLow;
in vec3 endHigh;
in vec3 endLow;
in vec3 nextHigh;
in vec3 nextLow;
in float starts;

uniform float u_lineWidth;

out vec3 v_overlayRte;

void main()
{
    if (starts < 0.5)
    {
        // Between two runs: all four corners at one place out of view.
        v_overlayRte = vec3(0.0);
        gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
        return;
    }
    bool atEnd = corner.x > 0.5;
    vec4 start = czm_translateRelativeToEye(startHigh, startLow);
    vec4 end = czm_translateRelativeToEye(endHigh, endLow);
    vec4 p = atEnd ? end : start;
    vec4 prev = atEnd ? start : czm_translateRelativeToEye(prevHigh, prevLow);
    vec4 next = atEnd ? czm_translateRelativeToEye(nextHigh, nextLow) : end;

    float angle;
    vec4 positionWC = getPolylineWindowCoordinates(p, prev, next, corner.y, u_lineWidth + 0.5, atEnd, angle);

    vec4 fromEC = czm_modelViewRelativeToEye * p;
    vec4 toEC = czm_modelViewRelativeToEye * (atEnd ? prev : next);
    vec4 clippedWC, clippedEC;
    bool clipped, culled;
    clipLineSegmentToNearPlane(fromEC.xyz, toEC.xyz, clippedWC, clipped, culled, clippedEC);
    v_overlayRte = mat3(czm_inverseView) * clippedEC.xyz;

    gl_Position = czm_viewportOrthographic * positionWC;
#ifdef BEHIND_SURFACE
    gl_Position = czm_depthClamp(gl_Position);
#endif
}
`;

const fragmentSource = (horizon) => `
uniform vec4 u_lineColor;
in vec3 v_overlayRte;
${horizon}
void main()
{
    if (overlayPastHorizon(v_overlayRte)) discard;
    out_FragColor = vec4(czm_gammaCorrect(u_lineColor.rgb), u_lineColor.a);
    czm_writeLogDepth();
#if defined(BEHIND_SURFACE) && !defined(LOG_DEPTH)
    czm_writeDepthClamp();
#endif
}
`;

function createProgram(context, horizon, defines) {
  const program = Cesium.ShaderProgram.fromCache({
    context,
    vertexShaderSource: new Cesium.ShaderSource({
      defines: ['CLIP_POLYLINE', ...defines],
      sources: [polylineShaderCommon(Cesium), VERTEX_MAIN],
    }),
    fragmentShaderSource: new Cesium.ShaderSource({
      defines,
      sources: [fragmentSource(horizon)],
    }),
    attributeLocations: ATTRIBUTE_LOCATIONS,
  });
  // Compiled here, so that shaders the device refuses leave the line to
  // Cesium's polylines rather than stop its render.
  try {
    void program.allUniforms;
  } catch (error) {
    program.destroy();
    throw error;
  }
  return program;
}

/** What every such line of a context shares: the quad and the shaders. */
function createShared(context, horizon) {
  const made = [];
  const keep = (resource) => {
    made.push(resource);
    return resource;
  };
  try {
    const corners = keep(
      Cesium.Buffer.createVertexBuffer({
        context,
        typedArray: new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]),
        usage: Cesium.BufferUsage.STATIC_DRAW,
      }),
    );
    corners.vertexArrayDestroyable = false;
    const indices = keep(
      Cesium.Buffer.createIndexBuffer({
        context,
        typedArray: new Uint16Array([0, 2, 1, 1, 2, 3]),
        usage: Cesium.BufferUsage.STATIC_DRAW,
        indexDatatype: Cesium.IndexDatatype.UNSIGNED_SHORT,
      }),
    );
    indices.vertexArrayDestroyable = false;
    return {
      corners,
      indices,
      front: keep(createProgram(context, horizon, [])),
      behind: keep(createProgram(context, horizon, ['BEHIND_SURFACE'])),
    };
  } catch (error) {
    for (const resource of made) resource.destroy();
    throw error;
  }
}

function createVertexArray(context, shared, points) {
  const vertexBuffer = Cesium.Buffer.createVertexBuffer({
    context,
    typedArray: points,
    usage: Cesium.BufferUsage.STATIC_DRAW,
  });
  const attribute = (index, point, float, componentsPerAttribute) => ({
    index,
    vertexBuffer,
    componentsPerAttribute,
    componentDatatype: Cesium.ComponentDatatype.FLOAT,
    offsetInBytes: point * BYTES_PER_POINT + float * 4,
    strideInBytes: BYTES_PER_POINT,
    instanceDivisor: 1,
  });
  const at = ATTRIBUTE_LOCATIONS;
  try {
    return new Cesium.VertexArray({
      context,
      attributes: [
        {
          index: at.corner,
          vertexBuffer: shared.corners,
          componentsPerAttribute: 2,
          componentDatatype: Cesium.ComponentDatatype.FLOAT,
        },
        attribute(at.prevHigh, 0, 0, 3),
        attribute(at.prevLow, 0, 3, 3),
        attribute(at.startHigh, 1, 0, 3),
        attribute(at.startLow, 1, 3, 3),
        attribute(at.endHigh, 2, 0, 3),
        attribute(at.endLow, 2, 3, 3),
        attribute(at.nextHigh, 3, 0, 3),
        attribute(at.nextLow, 3, 3, 3),
        attribute(at.starts, 1, 6, 1),
      ],
      indexBuffer: shared.indices,
    });
  } catch (error) {
    vertexBuffer.destroy();
    throw error;
  }
}

const GPU = Object.freeze({ createShared, createVertexArray });

/**
 * The state a side of the line draws in, as `Appearance.getRenderState` and a
 * primitive's depth-fail pass give it: without depth writes when translucent.
 */
const renderStateOf = (translucent, func) =>
  Cesium.RenderState.fromCache({
    depthTest: { enabled: true, func },
    depthMask: !translucent,
    blending: Cesium.BlendingState.ALPHA_BLEND,
  });

/** What each context's lines share, null once it failed: kept while the
 *  context lives, so the shaders compile once. */
const sharedOf = new WeakMap();
/** Every line's points are written here, then sent to the graphics card. */
let scratch = new Float32Array(0);

/**
 * A line drawn over the surface, in place of a `Cesium.Primitive`: it holds
 * its colours in the materials of `appearance` and `depthFailAppearance`, and
 * never picks.
 */
class LineRuns {
  constructor({ vertexArray, count, sphere, shared, widthPx, materials }) {
    this.show = true;
    this.ready = true;
    this.appearance = { material: materials.front };
    this.depthFailAppearance = { material: materials.behind };
    this._vertexArray = vertexArray;
    this._sides = [
      [shared.front, this.appearance, Cesium.DepthFunction.LESS],
      [shared.behind, this.depthFailAppearance, Cesium.DepthFunction.GREATER],
    ].map(([shaderProgram, appearance, func]) => ({
      appearance,
      func,
      translucent: null,
      pass: null,
      command: new Cesium.DrawCommand({
        owner: this,
        vertexArray,
        primitiveType: Cesium.PrimitiveType.TRIANGLES,
        count: 6,
        instanceCount: count,
        modelMatrix: Cesium.Matrix4.IDENTITY,
        boundingVolume: sphere,
        shaderProgram,
        uniformMap: {
          u_lineColor: () => appearance.material.uniforms.color,
          u_lineWidth: () => widthPx,
        },
      }),
    }));
  }

  update(frameState) {
    const { passes, commandList } = frameState;
    if (!this.show || !passes.render || passes.pick) return;
    // Both sides draw in the front's pass, as a primitive's do.
    const pass = this.appearance.material.isTranslucent()
      ? Cesium.Pass.TRANSLUCENT
      : Cesium.Pass.OPAQUE;
    for (let i = 0; i < 2; i += 1) {
      const side = this._sides[i];
      const translucent = side.appearance.material.isTranslucent();
      // Only when it changes: a set's blend keeps its own state and pass on
      // the command from frame to frame (`setBlend.js`).
      if (translucent !== side.translucent || pass !== side.pass) {
        side.translucent = translucent;
        side.pass = pass;
        side.command.renderState = renderStateOf(translucent, side.func);
        side.command.pass = pass;
      }
      commandList.push(side.command);
    }
  }

  isDestroyed() {
    return this._vertexArray === null;
  }

  destroy() {
    this._vertexArray?.destroy();
    this._vertexArray = null;
    this._sides.length = 0;
  }
}

/**
 * A solid line in runs over the surface, from one copy of each point. Null
 * where this cannot draw it (no instancing, a scene that can leave 3D, shaders
 * the device refuses) or it has nothing to draw: the caller then builds
 * Cesium's polylines.
 * @param {object} options
 * @param {object} options.scene Cesium Scene.
 * @param {Float64Array} options.positions x, y, z a point.
 * @param {ArrayLike<number>} options.breaks The points that start a run but the first.
 * @param {number} options.widthPx
 * @param {{ front: object, behind: object }} options.materials Its colour
 *   materials where it is in front of the surface and behind it.
 * @param {string} options.horizon GLSL for `overlayPastHorizon(vec3 rte)`.
 * @param {typeof GPU} [options.gpu]
 * @returns {LineRuns|null}
 */
export function createLineRuns({
  scene,
  positions,
  breaks,
  widthPx,
  materials,
  horizon,
  gpu = GPU,
}) {
  const context = scene.context;
  if (!context?.instancedArrays || scene.scene3DOnly !== true) return null;
  // Cesium draws no line of no width.
  if (!(widthPx > 0)) return null;
  let shared = sharedOf.get(context);
  if (shared === null) return null;
  try {
    if (!shared) {
      shared = gpu.createShared(context, horizon);
      sharedOf.set(context, shared);
    }
    const line = cutLongSegments(positions, breaks);
    const size = lineRunFloats(line.positions, line.breaks);
    let out = scratch;
    if (out.length < size) {
      out = new Float32Array(
        size > KEPT_FLOATS
          ? size
          : Math.min(KEPT_FLOATS, Math.max(size, scratch.length * 2)),
      );
      if (size <= KEPT_FLOATS) scratch = out;
    }
    const floats = encodeLineRuns(line.positions, line.breaks, out);
    if (floats === 0) return null;
    return new LineRuns({
      vertexArray: gpu.createVertexArray(
        context,
        shared,
        out.subarray(0, floats),
      ),
      count: floats / FLOATS_PER_POINT - POINTS_PER_SEGMENT + 1,
      sphere: Cesium.BoundingSphere.fromVertices(
        line.positions,
        Cesium.Cartesian3.ZERO,
        3,
      ),
      shared,
      widthPx,
      materials,
    });
  } catch (error) {
    // Cesium's polylines draw such lines in this context from here on.
    sharedOf.set(context, null);
    console.warn('[Render] Lines in runs drawn as polylines:', error);
    return null;
  }
}
