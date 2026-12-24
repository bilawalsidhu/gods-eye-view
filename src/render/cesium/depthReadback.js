/**
 * @module render/cesium/depthReadback
 * @description `scene.pickPosition` for several points without the main
 * thread waiting on the GPU: the query port's `pickPositionsAsync`.
 *
 * A depth pick reads one texel of the depth the scene keeps for picking with
 * `readPixels`, which waits for the GPU to finish the frame. Here the texels
 * are copied into a pixel buffer after a frame is drawn (`postRender`), which
 * the GPU does in order with its other work, a fence follows them, and later
 * frames look at the fence without waiting. Once it has passed, the bytes are
 * read and decoded exactly as `Picking.pickPositionWorldCoordinates` and
 * `PickDepth.getDepth` would have decoded them, with the camera, frustums and
 * viewport of the frame they came from: the answer is the one a synchronous
 * depth pick in that frame's `postRender` would have given, a frame or two
 * later.
 *
 * Renderer members used, besides the private fields `internals.js` names:
 * `scene.defaultView` (`frustumCommandsList[i].near/far`, `pickDepths[i]`
 * and its `framebuffer`, `passState.viewport`), `scene.updateFrameState`,
 * `scene.updateEnvironment`, `scene.context.uniformState`
 * (`update`, `updateFrustum`, `currentFrustum`,
 * `log2FarDepthFromNearPlusOne`, `inverseView`, `inverseViewProjection`) and
 * `SceneTransforms.drawingBufferToWorldCoordinates`: the members Cesium's
 * own depth pick uses. Checked against cesium 1.138.0 (@cesium/engine
 * 22.3.0).
 */
import * as Cesium from 'cesium';
import { holdFrameCredits, releaseFrameCredits } from './heights.js';
import { rawFramebuffer, webglContext } from './internals.js';

/** Frames to wait for the GPU before giving up on a read. */
const MAX_WAIT_FRAMES = 30;

// `PickDepth.getDepth`'s constants.
const PACKED_DEPTH_SCALE = new Cesium.Cartesian4(
  1.0,
  1.0 / 255.0,
  1.0 / 65025.0,
  1.0 / 16581375.0,
);
const scratchPackedDepth = new Cesium.Cartesian4();

/**
 * One packed depth texel decoded, step for step as `PickDepth.getDepth`
 * decodes the texel it reads.
 * @param {Uint8Array} bytes
 * @param {number} offset The texel's first byte.
 * @returns {number} Window-space depth.
 */
export function unpackPickDepth(bytes, offset) {
  const packed = Cesium.Cartesian4.unpack(bytes, offset, scratchPackedDepth);
  Cesium.Cartesian4.divideByScalar(packed, 255.0, packed);
  return Cesium.Cartesian4.dot(packed, PACKED_DEPTH_SCALE);
}

/**
 * Whether `scene` can read depth this way now: WebGL 2, depth textures and
 * depth picking on, in 3D, picking opaque depth only. Elsewhere callers pick
 * synchronously, as before.
 * @param {object} scene Cesium Scene.
 * @returns {boolean}
 */
export function depthReadbackSupported(scene) {
  const context = scene?.context;
  return Boolean(
    context?.webgl2 === true &&
    context.depthTexture === true &&
    scene.useDepthPicking === true &&
    scene.pickTranslucentDepth !== true &&
    scene.mode === Cesium.SceneMode.SCENE3D &&
    webglContext(scene),
  );
}

/**
 * The frame's state a depth pick converts with, taken as
 * `pickPositionWorldCoordinates` takes it: the view set to the default one,
 * the frame state and uniforms updated, then per depth range the working
 * frustum's near and far set and given to the uniforms. Each range keeps
 * what `SceneTransforms.drawingBufferToWorldCoordinates` reads; a range with
 * no pick framebuffer yet is null, as Cesium skips it.
 * @param {object} scene
 * @returns {{ranges: Array<object|null>, useLogDepth: boolean,
 *   viewport: object, cameraFrustum: object}}
 */
export function captureDepthFrame(scene) {
  const { context, frameState, camera, defaultView } = scene;
  const { uniformState } = context;
  scene.view = defaultView;
  scene.updateFrameState();
  uniformState.update(frameState);
  scene.updateEnvironment();
  // The working frustum, of the camera frustum's own kind.
  const frustum = camera.frustum.clone();
  const { frustumCommandsList, pickDepths } = defaultView;
  const ranges = [];
  for (let i = 0; i < frustumCommandsList.length; ++i) {
    const framebuffer = pickDepths[i]?.framebuffer;
    if (!framebuffer) {
      ranges.push(null);
      continue;
    }
    const rendered = frustumCommandsList[i];
    frustum.near =
      rendered.near * (i !== 0 ? scene.opaqueFrustumNearOffset : 1.0);
    frustum.far = rendered.far;
    uniformState.updateFrustum(frustum);
    ranges.push({
      framebuffer,
      currentFrustum: Cesium.Cartesian2.clone(uniformState.currentFrustum),
      log2FarDepthFromNearPlusOne: uniformState.log2FarDepthFromNearPlusOne,
      inverseView: Cesium.Matrix4.clone(uniformState.inverseView),
      inverseViewProjection: Cesium.Matrix4.clone(
        uniformState.inverseViewProjection,
      ),
    });
  }
  return {
    ranges,
    useLogDepth: frameState.useLogDepth,
    viewport: Cesium.BoundingRectangle.clone(scene.view.passState.viewport),
    cameraFrustum: camera.frustum.clone(),
  };
}

/**
 * Where a decoded depth puts a drawing-buffer point, by Cesium's own
 * `drawingBufferToWorldCoordinates` over the range's captured state.
 * @param {object} frame From `captureDepthFrame`.
 * @param {object} range One of `frame.ranges`.
 * @param {{x: number, y: number}} position Drawing-buffer position, y up.
 * @param {number} depth
 * @returns {object} Cesium Cartesian3.
 */
export function depthToWorld(frame, range, position, depth) {
  const captured = {
    context: {
      uniformState: {
        currentFrustum: range.currentFrustum,
        log2FarDepthFromNearPlusOne: range.log2FarDepthFromNearPlusOne,
        inverseView: range.inverseView,
        inverseViewProjection: range.inverseViewProjection,
      },
    },
    frameState: { useLogDepth: frame.useLogDepth },
    view: { passState: { viewport: frame.viewport } },
    camera: { frustum: frame.cameraFrustum },
  };
  return Cesium.SceneTransforms.drawingBufferToWorldCoordinates(
    captured,
    position,
    depth,
    new Cesium.Cartesian3(),
  );
}

/**
 * The first range's depth strictly between 0 and 1 at texel `point`, in
 * range order, converted as `pickPositionWorldCoordinates` converts it; or
 * undefined where no range has one.
 * @param {object} frame
 * @param {Uint8Array} bytes Texels, `frame.ranges.length` per point.
 * @param {number} point The point's index.
 * @param {{x: number, y: number}} position
 * @returns {object|undefined}
 */
export function decodePoint(frame, bytes, point, position) {
  const { ranges } = frame;
  for (let i = 0; i < ranges.length; ++i) {
    if (!ranges[i]) continue;
    const depth = unpackPickDepth(bytes, (point * ranges.length + i) * 4);
    if (depth > 0.0 && depth < 1.0)
      return depthToWorld(frame, ranges[i], position, depth);
  }
  return undefined;
}

/**
 * A scene's asynchronous depth picks. `read(points, surfaces)` answers, per
 * window point, `{position, ...surfaces(x, y)}` with `position` the depth
 * pick (a Cesium Cartesian3, or undefined on a miss) and `surfaces` called
 * in the same `postRender` the depth is taken in. It resolves null once
 * `destroy()` has run (the reads are dropped, not answered), and rejects
 * when the GPU
 * never answers or the context is lost.
 * @param {object} scene Cesium Scene.
 * @returns {{read: (points: Array<{x: number, y: number}>,
 *   surfaces: (x: number, y: number) => object) => Promise<object[]>,
 *   destroy: () => void}}
 */
export function createDepthReadback(scene) {
  /** Reads waiting for the next frame. */
  let queued = [];
  /** Reads whose copies are on the GPU, oldest first. */
  const inFlight = [];
  let stopListening = null;

  const fail = (reads, error) => {
    for (const { reject } of reads) reject(error);
  };

  function issue(reads) {
    const gl = webglContext(scene);
    holdFrameCredits(scene);
    let frame;
    let buffer = null;
    const previousPack = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
    const previousRead = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
    try {
      frame = captureDepthFrame(scene);
      const { ranges } = frame;
      for (const range of ranges) {
        if (!range) continue;
        const texture = range.framebuffer.getColorTexture?.(0);
        if (
          !rawFramebuffer(range.framebuffer) ||
          (texture &&
            texture.pixelDatatype !== Cesium.PixelDatatype.UNSIGNED_BYTE)
        )
          throw new Error('pick depth is not packed RGBA8');
      }
      const answers = [];
      let count = 0;
      for (const read of reads) {
        read.first = count;
        read.positions = read.points.map(({ x, y }) => {
          // As `pickPositionWorldCoordinates` places the point.
          const position =
            Cesium.SceneTransforms.transformWindowToDrawingBuffer(
              scene,
              new Cesium.Cartesian2(x, y),
              new Cesium.Cartesian2(),
            );
          position.y = scene.drawingBufferHeight - position.y;
          return position;
        });
        read.surfaces = read.points.map(({ x, y }) => read.surfacesAt(x, y));
        count += read.points.length;
        answers.push(read);
      }
      // A new buffer starts zeroed: a texel outside the framebuffer, which
      // readPixels leaves alone, reads as 0, as in Cesium's fresh array.
      buffer = gl.createBuffer();
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
      gl.bufferData(
        gl.PIXEL_PACK_BUFFER,
        Math.max(1, count * ranges.length * 4),
        gl.STREAM_READ,
      );
      for (let i = 0; i < ranges.length; ++i) {
        if (!ranges[i]) continue;
        gl.bindFramebuffer(
          gl.READ_FRAMEBUFFER,
          rawFramebuffer(ranges[i].framebuffer),
        );
        for (const read of reads) {
          read.positions.forEach((position, k) => {
            // `Context.readPixels`' own clamp of the corner.
            gl.readPixels(
              Math.max(position.x, 0),
              Math.max(position.y, 0),
              1,
              1,
              gl.RGBA,
              gl.UNSIGNED_BYTE,
              ((read.first + k) * ranges.length + i) * 4,
            );
          });
        }
      }
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!sync) throw new Error('no fence');
      inFlight.push({
        gl,
        buffer,
        sync,
        frame,
        reads: answers,
        bytes: count * ranges.length * 4,
        frames: 0,
      });
      buffer = null;
    } catch (error) {
      if (buffer) gl.deleteBuffer(buffer);
      fail(reads, error);
    } finally {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previousRead);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, previousPack);
      releaseFrameCredits(scene);
    }
  }

  function finish(entry) {
    const { gl, buffer, sync, frame, reads } = entry;
    const bytes = new Uint8Array(entry.bytes);
    const previousPack = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
    try {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, bytes);
    } finally {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, previousPack);
      gl.deleteBuffer(buffer);
      gl.deleteSync(sync);
    }
    for (const read of reads) {
      read.resolve(
        read.positions.map((position, k) => ({
          position: decodePoint(frame, bytes, read.first + k, position),
          ...read.surfaces[k],
        })),
      );
    }
  }

  function drop(entry, error) {
    entry.gl.deleteBuffer(entry.buffer);
    entry.gl.deleteSync(entry.sync);
    fail(entry.reads, error);
  }

  function poll() {
    while (inFlight.length) {
      const entry = inFlight[0];
      const { gl } = entry;
      if (gl.isContextLost()) {
        inFlight.shift();
        fail(entry.reads, new Error('context lost'));
        continue;
      }
      const status = gl.clientWaitSync(entry.sync, 0, 0);
      if (status === gl.TIMEOUT_EXPIRED) {
        if (++entry.frames <= MAX_WAIT_FRAMES) return;
        inFlight.shift();
        drop(entry, new Error('depth read timed out'));
        continue;
      }
      inFlight.shift();
      if (status === gl.WAIT_FAILED) {
        drop(entry, new Error('depth read failed'));
        continue;
      }
      try {
        finish(entry);
      } catch (error) {
        fail(entry.reads, error);
      }
    }
  }

  function onPostRender() {
    poll();
    if (queued.length) {
      const reads = queued;
      queued = [];
      if (depthReadbackSupported(scene)) issue(reads);
      else fail(reads, new Error('depth reads unsupported'));
    }
    if (inFlight.length || queued.length) {
      // A scene drawn on demand draws the frames the reads wait for.
      scene.requestRender();
    } else {
      stopListening?.();
      stopListening = null;
    }
  }

  let destroyed = false;
  return {
    read(points, surfacesAt) {
      if (destroyed) return Promise.resolve(null);
      // Reads are taken and answered in `postRender`: while the render loop
      // is suspended (a hidden tab, a stopped widget) a read waits, and it
      // settles once frames resume.
      return new Promise((resolve, reject) => {
        queued.push({ points, surfacesAt, resolve, reject });
        stopListening ??= scene.postRender.addEventListener(onPostRender);
        scene.requestRender();
      });
    },
    /** Stop: every pending read resolves null, and its buffer and fence go. */
    destroy() {
      destroyed = true;
      stopListening?.();
      stopListening = null;
      for (const { resolve } of queued) resolve(null);
      queued = [];
      for (const entry of inFlight.splice(0)) {
        if (!entry.gl.isContextLost()) {
          entry.gl.deleteBuffer(entry.buffer);
          entry.gl.deleteSync(entry.sync);
        }
        for (const { resolve } of entry.reads) resolve(null);
      }
    },
  };
}
