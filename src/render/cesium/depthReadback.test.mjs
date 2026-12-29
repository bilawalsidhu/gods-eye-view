import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import {
  createDepthReadback,
  depthReadbackSupported,
  unpackPickDepth,
} from './depthReadback.js';
import { createCesiumQuery, disposeCesiumQuery } from './query.js';

const {
  BoundingRectangle,
  Cartesian2,
  Cartesian3,
  Ellipsoid,
  Matrix4,
  PerspectiveFrustum,
  PickDepth,
  Picking,
  PixelDatatype,
  SceneMode,
  Transforms,
  UniformState,
} = Cesium;

/** A seeded generator, so each run decodes the same texels. */
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

test('a texel decodes to the bits PickDepth.getDepth decodes it to', () => {
  const next = random(7);
  const bytes = new Uint8Array(4);
  const context = { readPixels: () => bytes };
  const pickDepth = { framebuffer: {} };
  const samples = [
    [0, 0, 0, 0],
    [255, 255, 255, 255],
    [254, 255, 255, 255],
    [128, 0, 0, 1],
  ];
  for (let i = 0; i < 2000; i++)
    samples.push([0, 1, 2, 3].map(() => Math.floor(next() * 256)));
  for (const sample of samples) {
    bytes.set(sample);
    const expected = PickDepth.prototype.getDepth.call(
      pickDepth,
      context,
      0,
      0,
    );
    assert.ok(Object.is(unpackPickDepth(bytes, 0), expected), `${sample}`);
  }
  const packed = new Uint8Array([9, 9, 9, 9, ...samples[4]]);
  bytes.set(samples[4]);
  assert.ok(
    Object.is(
      unpackPickDepth(packed, 4),
      PickDepth.prototype.getDepth.call(pickDepth, context, 0, 0),
    ),
  );
});

const GL = Object.freeze({
  PIXEL_PACK_BUFFER: 0x88eb,
  PIXEL_PACK_BUFFER_BINDING: 0x88ed,
  READ_FRAMEBUFFER: 0x8ca8,
  READ_FRAMEBUFFER_BINDING: 0x8caa,
  STREAM_READ: 0x88e1,
  RGBA: 0x1908,
  UNSIGNED_BYTE: 0x1401,
  SYNC_GPU_COMMANDS_COMPLETE: 0x9117,
  ALREADY_SIGNALED: 0x911a,
  TIMEOUT_EXPIRED: 0x911b,
  CONDITION_SATISFIED: 0x911c,
  WAIT_FAILED: 0x911d,
});

/**
 * A scene drawn in three depth ranges whose pick textures hold `texel(range,
 * x, y)`, with a WebGL 2 context that copies into pixel buffers and a
 * camera over Seattle looking north and down.
 */
function fakeScene({ useLogDepth, texel }) {
  const width = 400;
  const height = 200;
  const position = Cartesian3.fromDegrees(-122.3, 47.6, 3000);
  const enu = Transforms.eastNorthUpToFixedFrame(position);
  const east = Cartesian3.fromCartesian4(Matrix4.getColumn(enu, 0, {}));
  const north = Cartesian3.fromCartesian4(Matrix4.getColumn(enu, 1, {}));
  const up = Cartesian3.fromCartesian4(Matrix4.getColumn(enu, 2, {}));
  const pitch = Cesium.Math.toRadians(-35);
  const direction = Cartesian3.normalize(
    Cartesian3.add(
      Cartesian3.multiplyByScalar(north, Math.cos(pitch), new Cartesian3()),
      Cartesian3.multiplyByScalar(up, Math.sin(pitch), new Cartesian3()),
      new Cartesian3(),
    ),
    new Cartesian3(),
  );
  const right = Cartesian3.normalize(east, new Cartesian3());
  const cameraUp = Cartesian3.cross(right, direction, new Cartesian3());
  const viewMatrix = Matrix4.computeView(
    position,
    direction,
    cameraUp,
    right,
    new Matrix4(),
  );
  const camera = {
    frustum: new PerspectiveFrustum({
      fov: Cesium.Math.toRadians(60),
      aspectRatio: width / height,
      near: 1,
      far: 5e8,
    }),
    viewMatrix,
    inverseViewMatrix: Matrix4.inverseTransformation(viewMatrix, new Matrix4()),
    position,
    positionWC: position,
    directionWC: direction,
    rightWC: right,
    upWC: cameraUp,
    positionCartographic: Ellipsoid.WGS84.cartesianToCartographic(position),
  };
  const uniformState = new UniformState();
  // Set by the frame's update, which the fake frame does not run.
  uniformState._ellipsoid = Ellipsoid.WGS84;
  uniformState.updateCamera(camera);
  // The frame's own uniforms stand; both picks ask for them again.
  uniformState.update = () => {};
  const ranges = [
    { near: 1, far: 1000 },
    { near: 950, far: 1e6 },
    { near: 9.5e5, far: 5e8 },
  ];
  const raws = ranges.map((_, i) => ({ range: i }));
  const framebuffers = raws.map((raw) => ({
    _framebuffer: raw,
    getColorTexture: () => ({ pixelDatatype: PixelDatatype.UNSIGNED_BYTE }),
  }));
  const pickDepths = framebuffers.map((framebuffer) =>
    Object.assign(Object.create(PickDepth.prototype), {
      _framebuffer: { framebuffer },
    }),
  );
  // A drawing buffer twice the canvas, as on a high-density screen.
  const bufferWidth = width * 2;
  const bufferHeight = height * 2;
  const texelAt = (raw, x, y) => {
    const ix = x | 0;
    const iy = y | 0;
    if (ix < 0 || iy < 0 || ix >= bufferWidth || iy >= bufferHeight)
      return null;
    return texel(raw.range, ix, iy);
  };
  const view = {
    frustumCommandsList: ranges,
    pickDepths,
    passState: {
      viewport: new BoundingRectangle(0, 0, bufferWidth, bufferHeight),
    },
  };
  const state = { pack: null, read: null, signalAfter: 1, polls: 0 };
  const gl = {
    ...GL,
    state,
    getParameter: (name) =>
      name === GL.PIXEL_PACK_BUFFER_BINDING ? state.pack : state.read,
    createBuffer: () => ({ bytes: null }),
    bindBuffer(target, buffer) {
      assert.equal(target, GL.PIXEL_PACK_BUFFER);
      state.pack = buffer;
    },
    bufferData(target, size, usage) {
      assert.equal(usage, GL.STREAM_READ);
      state.pack.bytes = new Uint8Array(size);
    },
    bindFramebuffer(target, framebuffer) {
      assert.equal(target, GL.READ_FRAMEBUFFER);
      state.read = framebuffer;
    },
    readPixels(x, y, w, h, format, type, offset) {
      assert.deepEqual([w, h, format, type], [1, 1, GL.RGBA, GL.UNSIGNED_BYTE]);
      assert.equal(typeof offset, 'number', 'into the bound pixel buffer');
      const bytes = texelAt(state.read, x, y);
      if (bytes) state.pack.bytes.set(bytes, offset);
    },
    fenceSync: () => ({}),
    clientWaitSync: () =>
      ++state.polls > state.signalAfter
        ? GL.CONDITION_SATISFIED
        : GL.TIMEOUT_EXPIRED,
    getBufferSubData(target, offset, out) {
      out.set(state.pack.bytes.subarray(offset, offset + out.length));
    },
    deleteBuffer() {},
    deleteSync() {},
    isContextLost: () => false,
  };
  const context = {
    webgl2: true,
    depthTexture: true,
    uniformState,
    _gl: gl,
    // `Context.readPixels` for the synchronous pick: a fresh array, the
    // corner clamped at 0.
    readPixels({ x, y, framebuffer }) {
      const out = new Uint8Array(4);
      const bytes = texelAt(
        framebuffer._framebuffer,
        Math.max(x ?? 0, 0),
        Math.max(y ?? 0, 0),
      );
      if (bytes) out.set(bytes);
      return out;
    },
  };
  let renders = 0;
  const scene = {
    mode: SceneMode.SCENE3D,
    useDepthPicking: true,
    pickTranslucentDepth: false,
    opaqueFrustumNearOffset: 0.9999,
    canvas: { clientWidth: width, clientHeight: height },
    drawingBufferWidth: bufferWidth,
    drawingBufferHeight: bufferHeight,
    camera,
    frameState: { useLogDepth },
    context,
    defaultView: view,
    view,
    updateFrameState() {},
    updateEnvironment() {},
    postRender: new Cesium.Event(),
    requestRender: () => renders++,
    get renders() {
      return renders;
    },
  };
  return { scene, gl };
}

/** Cesium's own synchronous depth pick of the same frame. */
function syncPick(scene, x, y) {
  const picking = Object.assign(Object.create(Picking.prototype), {
    _pickPositionCache: {},
    _pickPositionCacheDirty: true,
  });
  return picking.pickPositionWorldCoordinates(scene, new Cartesian2(x, y));
}

const sameBits = (a, b) =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    Object.is(a.x, b.x) &&
    Object.is(a.y, b.y) &&
    Object.is(a.z, b.z));

for (const useLogDepth of [false, true]) {
  test(`depth read after the frame lands on the bits of Cesium's own pick (${useLogDepth ? 'log' : 'standard'} depth)`, async () => {
    const next = random(useLogDepth ? 11 : 13);
    const memo = new Map();
    // Range 0 misses at some texels (0 or 1 and past), range 1 at others;
    // elsewhere a depth inside (0, 1).
    const texel = (range, x, y) => {
      const key = `${range},${x},${y}`;
      if (!memo.has(key)) {
        const kind = (x * 7 + y * 3 + range) % 5;
        memo.set(
          key,
          kind === 0
            ? [0, 0, 0, 0]
            : kind === 1
              ? [255, 255, 255, 255]
              : [
                  Math.floor(next() * 255),
                  Math.floor(next() * 256),
                  Math.floor(next() * 256),
                  Math.floor(next() * 256),
                ],
        );
      }
      return memo.get(key);
    };
    const { scene, gl } = fakeScene({ useLogDepth, texel });
    const points = [
      { x: 0, y: 0 },
      { x: 400, y: 0 },
      { x: 400, y: 200 },
      { x: 0, y: 200 },
      { x: 200, y: 100 },
      { x: 0, y: 50 },
      { x: 400, y: 150 },
    ];
    for (let i = 0; i < 40; i++)
      points.push({ x: next() * 400, y: next() * 200 });
    const surfaces = [];
    const readback = createDepthReadback(scene);
    const answer = readback.read(points, (x, y) => {
      surfaces.push([x, y]);
      return { ellipsoid: `e${x},${y}` };
    });
    assert.equal(scene.renders, 1, 'a frame is asked for');
    const previous = { pack: gl.state.pack, read: gl.state.read };
    scene.postRender.raiseEvent(scene);
    assert.deepEqual(
      surfaces,
      points.map(({ x, y }) => [x, y]),
      'surfaces are taken in the frame the depth is copied in',
    );
    assert.deepEqual(
      { pack: gl.state.pack, read: gl.state.read },
      previous,
      'bindings are put back',
    );
    let settled = false;
    answer.then(() => (settled = true));
    await null;
    assert.equal(settled, false, 'nothing is answered before the fence');
    scene.postRender.raiseEvent(scene);
    scene.postRender.raiseEvent(scene);
    const answers = await answer;
    let hits = 0;
    points.forEach(({ x, y }, i) => {
      const expected = syncPick(scene, x, y);
      if (expected) hits++;
      assert.ok(
        sameBits(answers[i].position, expected),
        `point ${x},${y}: ${answers[i].position} vs ${expected}`,
      );
      assert.equal(answers[i].ellipsoid, `e${x},${y}`);
    });
    assert.ok(hits > 10 && hits < points.length, `${hits} hits`);
    const renders = scene.renders;
    scene.postRender.raiseEvent(scene);
    assert.equal(scene.renders, renders, 'idle: no more frames asked for');
  });
}

test('a read the GPU never answers, or on a lost context, rejects', async () => {
  const { scene, gl } = fakeScene({
    useLogDepth: false,
    texel: () => [1, 2, 3, 4],
  });
  gl.state.signalAfter = Infinity;
  const readback = createDepthReadback(scene);
  const timedOut = readback.read([{ x: 1, y: 1 }], () => ({}));
  for (let i = 0; i < 40; i++) scene.postRender.raiseEvent(scene);
  await assert.rejects(timedOut, /timed out/);
  const lost = readback.read([{ x: 1, y: 1 }], () => ({}));
  scene.postRender.raiseEvent(scene);
  gl.isContextLost = () => true;
  scene.postRender.raiseEvent(scene);
  await assert.rejects(lost, /context lost/);
});

test('destroying the reads drops them: each resolves null, frees its buffer and fence, and the frame listener goes', async () => {
  const { scene, gl } = fakeScene({
    useLogDepth: false,
    texel: () => [1, 2, 3, 4],
  });
  gl.state.signalAfter = Infinity;
  const freed = [];
  gl.deleteBuffer = (buffer) => freed.push(['buffer', buffer]);
  gl.deleteSync = (sync) => freed.push(['sync', sync]);
  const readback = createDepthReadback(scene);
  const inFlight = readback.read([{ x: 1, y: 1 }], () => ({}));
  scene.postRender.raiseEvent(scene);
  const queued = readback.read([{ x: 2, y: 2 }], () => ({}));
  assert.equal(scene.postRender.numberOfListeners, 1);
  readback.destroy();
  assert.equal(await inFlight, null);
  assert.equal(await queued, null);
  assert.deepEqual(
    freed.map(([kind]) => kind),
    ['buffer', 'sync'],
  );
  assert.equal(scene.postRender.numberOfListeners, 0);
  assert.equal(await readback.read([{ x: 1, y: 1 }], () => ({})), null);
  assert.equal(scene.postRender.numberOfListeners, 0);
});

test('disposing the query port drops its pending asynchronous picks and answers null after', async () => {
  const { scene } = fakeScene({
    useLogDepth: false,
    texel: () => [1, 2, 3, 4],
  });
  const query = createCesiumQuery({
    scene,
    draw: { sets: new Map(), version: () => 0 },
    capabilities: new Set(['pickPosition']),
  });
  const pending = query.pickPositionsAsync([{ x: 3, y: 4 }]);
  assert.ok(pending);
  assert.equal(scene.postRender.numberOfListeners, 1);
  disposeCesiumQuery(query);
  assert.equal(await pending, null);
  assert.equal(scene.postRender.numberOfListeners, 0);
  assert.equal(query.pickPositionsAsync([{ x: 3, y: 4 }]), null);
});

test('only WebGL 2 depth picking of opaque depth in 3D reads this way', () => {
  const { scene } = fakeScene({ useLogDepth: false, texel: () => null });
  assert.equal(depthReadbackSupported(scene), true);
  for (const change of [
    { context: { ...scene.context, webgl2: false } },
    { context: { ...scene.context, depthTexture: false } },
    { useDepthPicking: false },
    { pickTranslucentDepth: true },
    { mode: SceneMode.COLUMBUS_VIEW },
  ])
    assert.equal(depthReadbackSupported({ ...scene, ...change }), false);
});
