import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test from 'node:test';
import { polylineShaderCommon } from './internals.js';
import {
  blendHost,
  UNDER_BASE_SORT_DISTANCE_SQ,
  UNDER_PASS,
} from './setBlend.js';
import {
  createLineRuns,
  cutLongSegments,
  encodeLineRuns,
  FLOATS_PER_POINT,
  lineRunFloats,
} from './drawLineRuns.js';

// Node has no WebGL context to report line-width limits.
Cesium.ContextLimits._minimumAliasedLineWidth = 1;
Cesium.ContextLimits._maximumAliasedLineWidth = 10;

const { Cartesian3 } = Cesium;

/** A line of `runs`, each `[lon, lat]` points in degrees. */
function lineOf(runs) {
  const positions = [];
  const breaks = [];
  for (const run of runs) {
    if (positions.length) breaks.push(positions.length / 3);
    for (const [lon, lat, height] of run) {
      const p = Cartesian3.fromDegrees(lon, lat, height);
      positions.push(p.x, p.y, p.z);
    }
  }
  return { positions: Float64Array.from(positions), breaks };
}

const RUNS = [
  [
    [10, 45],
    [10.2, 45.1],
    [10.2, 45.1],
    [10.5, 45],
    [10.7, 45.3],
  ],
  // Drawn as nothing: one place twice.
  [
    [20, 20],
    [20, 20],
  ],
  [
    [-70, -33],
    [-70.4, -33.2],
  ],
];
const LONG = [
  [0, 0, 5000],
  [1, 1, 9000],
  [1.2, 1, 100],
];

function encoded({ positions, breaks }) {
  const out = new Float32Array(lineRunFloats(positions, breaks));
  return { out, floats: encodeLineRuns(positions, breaks, out) };
}

/** The segments drawn: the four points each reads, high plus low halves. */
function segmentsOf(line) {
  const { out, floats } = encoded(line);
  const segments = [];
  for (let i = 0; i + 3 < floats / FLOATS_PER_POINT; i += 1) {
    if (out[(i + 1) * FLOATS_PER_POINT + 6] < 0.5) continue;
    segments.push(
      [0, 1, 2, 3].map((k) => {
        const at = (i + k) * FLOATS_PER_POINT;
        return [0, 1, 2].map((axis) => out[at + axis] + out[at + 3 + axis]);
      }),
    );
  }
  return segments;
}

/** The same four points a segment, from Cesium's polyline geometry. */
function cesiumSegments(runs) {
  const segments = [];
  for (const run of runs) {
    const geometry = Cesium.PolylineGeometry.createGeometry(
      new Cesium.PolylineGeometry({
        positions: run.map((point) => Cartesian3.fromDegrees(...point)),
        width: 2,
        vertexFormat: Cesium.PolylineMaterialAppearance.VERTEX_FORMAT,
      }),
    );
    if (!geometry) continue;
    const { position, prevPosition, nextPosition } = geometry.attributes;
    const at = (attribute, vertex) =>
      Array.from(attribute.values.subarray(vertex * 3, vertex * 3 + 3));
    // Four vertices a segment: two at its start, two at its end.
    for (let v = 0; v < position.values.length / 3; v += 4)
      segments.push([
        at(prevPosition, v),
        at(position, v),
        at(position, v + 2),
        at(nextPosition, v + 2),
      ]);
  }
  return segments;
}

function assertSegments(actual, expected) {
  assert.equal(actual.length, expected.length);
  actual.forEach((segment, s) =>
    segment.forEach((point, k) =>
      point.forEach((value, axis) =>
        assert.ok(
          Math.abs(value - expected[s][k][axis]) < 0.01,
          `segment ${s} point ${k} axis ${axis}`,
        ),
      ),
    ),
  );
}

test("each segment reads the points Cesium's polyline geometry gives its corners", () => {
  const expected = cesiumSegments(RUNS);
  assert.equal(expected.length, 4);
  assertSegments(segmentsOf(lineOf(RUNS)), expected);
});

test('a segment longer than a degree is cut where Cesium cuts it, and no other line is copied', () => {
  const plain = lineOf(RUNS);
  assert.equal(
    cutLongSegments(plain.positions, plain.breaks).positions,
    plain.positions,
  );
  const runs = [RUNS[0], LONG, RUNS[2]];
  const line = lineOf(runs);
  const cut = cutLongSegments(line.positions, line.breaks);
  assert.notEqual(cut.positions, line.positions);
  assertSegments(segmentsOf(cut), cesiumSegments(runs));
});

test('a run of one point is left out of the cut, wherever that point is', () => {
  const long = lineOf([LONG]);
  const cut = cutLongSegments(long.positions, long.breaks);
  const centre = [0, 0, 0];
  for (const [positions, breaks] of [
    [[...centre, ...long.positions], [1]],
    [[...long.positions, ...centre], [LONG.length]],
  ])
    assert.deepEqual(
      cutLongSegments(Float64Array.from(positions), breaks),
      cut,
    );
});

test('a point beside the last one does not hide that the segment after it is long', () => {
  // The two steps are each a degree or less; from the point kept it is more.
  const { positions, breaks } = lineOf([
    [
      [45, 0],
      [45.000000001, 0],
      [46.0000000005, 0],
    ],
  ]);
  assert.notEqual(cutLongSegments(positions, breaks).positions, positions);
});

test("a point's halves are Cesium's own, on both sides of zero", () => {
  const line = lineOf([RUNS[2]]);
  const { out } = encoded(line);
  for (let i = 0; i < 2; i += 1)
    for (let axis = 0; axis < 3; axis += 1) {
      const { high, low } = Cesium.EncodedCartesian3.encode(
        line.positions[i * 3 + axis],
      );
      const at = (i + 1) * FLOATS_PER_POINT + axis;
      assert.equal(out[at], Math.fround(high));
      assert.equal(out[at + 3], Math.fround(low));
    }
});

test('Cesium still ships the shader code the corners are placed with', () => {
  const source = polylineShaderCommon(Cesium);
  assert.match(source, /vec4 getPolylineWindowCoordinates\(/);
  assert.match(source, /void clipLineSegmentToNearPlane\(/);
});

const RENDER = { render: true, pick: false };

/** A line drawn with a graphics card that only notes what it is given. */
function drawn(overrides = {}) {
  const arrays = [];
  const color = (alpha) => ({
    uniforms: { color: new Cesium.Color(1, 1, 1, alpha) },
    isTranslucent() {
      return this.uniforms.color.alpha < 1;
    },
  });
  const materials = { front: color(0.5), behind: color(0.5) };
  const scene = { context: { instancedArrays: true }, scene3DOnly: true };
  const options = {
    scene,
    ...lineOf(RUNS),
    widthPx: 3,
    materials,
    horizon: '',
    gpu: {
      createShared: () => ({ front: 'front', behind: 'behind' }),
      createVertexArray: (_context, _shared, points) => {
        const array = { points: points.slice(), destroyed: 0 };
        array.destroy = () => (array.destroyed += 1);
        arrays.push(array);
        return array;
      },
    },
    ...overrides,
  };
  const line = createLineRuns(options);
  const frame = (passes = RENDER) => {
    const commandList = [];
    line.update({ passes, commandList });
    return commandList;
  };
  return { arrays, frame, line, materials, options };
}

test('a line draws in front of the surface and behind it, in its materials’ colours', () => {
  const { arrays, frame, line, materials } = drawn();
  const [front, behind] = frame();
  assert.deepEqual(
    [front.shaderProgram, behind.shaderProgram],
    ['front', 'behind'],
  );
  assert.deepEqual(
    [front, behind].map((c) => c.renderState.depthTest.func),
    [Cesium.DepthFunction.LESS, Cesium.DepthFunction.GREATER],
  );
  assert.equal(front.uniformMap.u_lineWidth(), 3);
  // Every window of four points; the shader drops those between runs.
  assert.equal(
    front.instanceCount,
    arrays[0].points.length / FLOATS_PER_POINT - 3,
  );
  assert.equal(front.pass, Cesium.Pass.TRANSLUCENT);
  assert.equal(front.renderState.depthMask, false);

  materials.front.uniforms.color = new Cesium.Color(1, 0, 0, 1);
  const [opaque, stillBehind] = frame();
  assert.equal(opaque, front, 'recoloured in place');
  assert.equal(stillBehind.pass, Cesium.Pass.OPAQUE, 'one pass for both');
  assert.equal(stillBehind.renderState.depthMask, false);
  assert.equal(opaque.uniformMap.u_lineColor().green, 0);
  assert.equal(opaque.pass, Cesium.Pass.OPAQUE);
  assert.equal(opaque.renderState.depthMask, true);

  assert.equal(frame({ render: false, pick: true }).length, 0, 'never picked');
  line.show = false;
  assert.equal(frame().length, 0);
});

test('a set’s blend orders the line as it orders any other, frame after frame', () => {
  const { frame, line, materials } = drawn();
  blendHost(line, () => 'under-base');
  for (let i = 0; i < 2; i += 1)
    for (const command of frame()) {
      assert.equal(command.pass, UNDER_PASS);
      assert.equal(
        command.boundingVolume.distanceSquaredTo(),
        UNDER_BASE_SORT_DISTANCE_SQ,
      );
    }
  materials.front.uniforms.color = new Cesium.Color(1, 1, 1, 1);
  const [front] = frame();
  assert.equal(front.pass, UNDER_PASS);
  assert.equal(front.renderState.depthMask, false);
});

test('a line let go frees its points once', () => {
  const { arrays, line } = drawn();
  assert.equal(line.isDestroyed(), false);
  line.destroy();
  line.destroy();
  assert.equal(arrays[0].destroyed, 1);
  assert.equal(line.isDestroyed(), true);
});

test('Cesium’s polylines draw the line where this cannot', (t) => {
  t.mock.method(console, 'warn', () => {});
  const context = { instancedArrays: true };
  for (const scene of [
    {},
    { context: {}, scene3DOnly: true },
    { context, scene3DOnly: false },
  ])
    assert.equal(drawn({ scene }).line, null);
  assert.equal(drawn(lineOf([RUNS[1]])).line, null, 'nothing to draw');
  assert.equal(drawn({ widthPx: 0 }).line, null, 'no width');
  assert.equal(console.warn.mock.callCount(), 0);

  const refusing = {
    scene: { context, scene3DOnly: true },
    gpu: {
      createShared() {
        throw new Error('shader');
      },
    },
  };
  assert.equal(drawn(refusing).line, null);
  assert.equal(drawn(refusing).line, null);
  assert.equal(console.warn.mock.callCount(), 1, 'told once');
});
