import { bytesKey } from '../../data/bytesKey.js';
import { allowsCctvFramePrefetch } from '../../data/cctvCards.js';
import { findCamera } from '../../render/rendererOf.js';
import { eyeHeightOf } from './model.js';
import {
  FRAME_SIGNATURE_W,
  FRAME_SIGNATURE_H,
  PROJECTION_CANVAS_WIDTH,
  PROJECTION_CANVAS_HEIGHT,
  PROJECTION_MATTE_COLOR,
  PROJECTION_TEXTURE_SWAP_MS,
  PROJECTION_ACTIVE_REFRESH_MS,
  PROJECTION_IDLE_REFRESH_MS,
  PLACEHOLDER_REPAINT_MS,
} from './policy.js';

/**
 * Whether a frame URL is on the page's own origin, read the way a browser
 * reads it (`/\\host` is another host). Outside a page (no `location`), a
 * path is.
 * @param {string} url
 * @returns {boolean}
 */
function sameOrigin(url) {
  const here = globalThis.location?.href || 'http://page.invalid/';
  try {
    return new URL(url, here).origin === new URL(here).origin;
  } catch {
    return false;
  }
}

/**
 * Contain-fits a source frame into the projection canvas: scaled to the
 * largest size that fits, centered, with the margins left for the matte fill.
 * Falls back to the full canvas when either dimension is missing or zero.
 *
 * @param {number} sourceW - Source width in pixels.
 * @param {number} sourceH - Source height in pixels.
 * @returns {{x:number,y:number,w:number,h:number}} Draw rectangle in canvas pixels.
 */
export function fitToProjection(sourceW, sourceH) {
  if (!sourceW || !sourceH)
    return {
      x: 0,
      y: 0,
      w: PROJECTION_CANVAS_WIDTH,
      h: PROJECTION_CANVAS_HEIGHT,
    };
  const scale = Math.min(
    PROJECTION_CANVAS_WIDTH / sourceW,
    PROJECTION_CANVAS_HEIGHT / sourceH,
  );
  const w = Math.round(sourceW * scale);
  const h = Math.round(sourceH * scale);
  return {
    x: Math.round((PROJECTION_CANVAS_WIDTH - w) / 2),
    y: Math.round((PROJECTION_CANVAS_HEIGHT - h) / 2),
    w,
    h,
  };
}

const PLANE_POINTS = ['mount', 'tl', 'tr', 'br', 'bl'];
const _scratchPoints = [];
// Keep the occluding surface below common negative geoid undulations.
const HORIZON_MARGIN_M = 200;

/**
 * The sooner of `due` and `time`, counting `time` only once it is after
 * `now` (work at or before `now` was the service pass's to do).
 * @param {number} due
 * @param {number} time
 * @param {number} now
 * @returns {number}
 */
function soonerDue(due, time, now) {
  return time > now && time < due ? time : due;
}

export function createFrames({ state: layerState, services, parts, source }) {
  /**
   * FNV-1a over the RGB channels of a downsampled frame. Pure (takes the raw
   * pixel buffer, no DOM) so it is unit-testable.
   *
   * Alpha is skipped deliberately — CCTV stills are opaque, so hashing it would
   * cost a third more work to mix in a constant.
   *
   * @param {Uint8ClampedArray|number[]} data - RGBA pixels, 4 bytes per pixel.
   * @returns {number|null} Unsigned 32-bit signature, or null for empty input.
   */

  function frameSignatureFromPixels(data) {
    if (!data || typeof data.length !== 'number' || data.length < 4)
      return null;
    let hash = 0x811c9dc5;
    for (let i = 0; i < data.length; i += 4) {
      hash = Math.imul(hash ^ data[i], 0x01000193);
      hash = Math.imul(hash ^ data[i + 1], 0x01000193);
      hash = Math.imul(hash ^ data[i + 2], 0x01000193);
    }
    return hash >>> 0;
  }

  /**
   * Signature of the runtime's freshly decoded frame, via a reused 64x36
   * scratch canvas.
   *
   * @param {Object} runtime - Projection runtime holding the decoded `.image`.
   * @returns {number|null} Signature, or null when it cannot be computed (the
   *   caller then treats the frame as changed).
   */

  function projectionFrameSignature(runtime) {
    const image = runtime?.image;
    if (!image) return null;
    if (!runtime.signatureCtx) {
      const canvas = document.createElement('canvas');
      canvas.width = FRAME_SIGNATURE_W;
      canvas.height = FRAME_SIGNATURE_H;
      runtime.signatureCanvas = canvas;
      runtime.signatureCtx = canvas.getContext('2d', {
        willReadFrequently: true,
      });
    }
    const ctx = runtime.signatureCtx;
    if (!ctx) return null;
    try {
      ctx.clearRect(0, 0, FRAME_SIGNATURE_W, FRAME_SIGNATURE_H);
      ctx.drawImage(image, 0, 0, FRAME_SIGNATURE_W, FRAME_SIGNATURE_H);
      return frameSignatureFromPixels(
        ctx.getImageData(0, 0, FRAME_SIGNATURE_W, FRAME_SIGNATURE_H).data,
      );
    } catch {
      // Tainted canvas (a cross-origin source served without CORS) or a decode
      // race. Returning null means "assume changed", so behavior degrades to
      // the unconditional redraw this optimization replaced.
      return null;
    }
  }

  /**
   * Blits the latest projection canvas into the next of two alternating
   * offscreen buffer canvases and returns it.
   *
   * Two buffers are required because the plane re-uploads a canvas texture
   * only when it is given a NEW canvas — redrawing the same canvas in place
   * is invisible to the GPU. Alternating
   * references forces a texture recreate, which at <=1Hz and 1080p is cheap.
   *
   * @param {Object} runtime - Projection runtime with `.canvas`.
   * @returns {HTMLCanvasElement|null} The freshly painted buffer, or null.
   */

  function paintNextProjectionBuffer(runtime) {
    if (!runtime?.canvas) return null;
    if (!runtime.buffers) {
      runtime.buffers = [0, 1].map(() => {
        const buffer = document.createElement('canvas');
        buffer.width = PROJECTION_CANVAS_WIDTH;
        buffer.height = PROJECTION_CANVAS_HEIGHT;
        return buffer;
      });
      runtime.bufferIndex = 0;
    }
    runtime.bufferIndex = (runtime.bufferIndex + 1) % 2;
    const buffer = runtime.buffers[runtime.bufferIndex];
    const ctx = buffer.getContext('2d');
    if (!ctx) return null;
    ctx.clearRect(0, 0, buffer.width, buffer.height);
    ctx.drawImage(runtime.canvas, 0, 0);
    return buffer;
  }

  /**
   * Pushes fresh pixels into the monitor plane material. Called every
   * projection tick.
   *
   * Video feeds are skipped entirely — the renderer reads their
   * HTMLVideoElement every frame. Image/webcam-frame feeds swap
   * the double-buffer canvas reference, throttled to PROJECTION_TEXTURE_SWAP_MS.
   *
   * The swap cooldown is checked against the clock as it is called, after
   * the pass's drawing, so a swap that falls due while drawing is made.
   *
   * @param {Object} record - Camera record with an initialized projection runtime.
   */

  function refreshProjectionTextures(record) {
    const runtime = record?.projection;
    if (!runtime || runtime.disposed || runtime.mode === 'video') return;
    const now = Date.now();
    if (
      now - parts.model.safeNumber(runtime.lastTextureSwapAt, 0) <
      PROJECTION_TEXTURE_SWAP_MS
    )
      return;

    const planeShowing = !!runtime.plane?.show;
    if (!planeShowing) return;

    // Only swap when the canvas content actually changed since the last swap.
    // Frames land every ~10 s but this runs at 1 Hz — swapping an UNCHANGED
    // canvas re-uploads the texture for nothing, and each material image
    // reassignment can flash on the live plane.
    if (runtime.canvasStamp === runtime.lastSwappedCanvasStamp) return;

    const buffer = paintNextProjectionBuffer(runtime);
    if (!buffer) return;
    runtime.lastTextureSwapAt = now;
    runtime.lastSwappedCanvasStamp = runtime.canvasStamp;
    parts.projection.setPlaneSource(runtime, { canvas: buffer });
  }

  /**
   * Builds the URL for fetching a camera frame image from the backend.
   * Includes a tick parameter to control cache invalidation cadence.
   * @param {Object} camera - Camera object.
   * @param {number} [refreshMs=ACTIVE_FRAME_REFRESH_MS] - Refresh interval used for tick bucketing.
   * @returns {string} Frame URL.
   */

  function frameUrlFor(...args) {
    return source.getFrameUrl(...args);
  }

  /**
   * Builds the URL for fetching a camera's video/media stream.
   * @param {Object} camera - Camera object.
   * @returns {string} Media URL.
   */

  function mediaUrlFor(...args) {
    return source.getMediaUrl(...args);
  }

  /** A fresh media URL after the server rejected the cached grant, or null. */
  function refreshMediaUrlFor(camera) {
    return typeof source.refreshMediaUrl === 'function'
      ? () => source.refreshMediaUrl(camera)
      : null;
  }

  /**
   * Paints a placeholder frame onto the projection canvas when no live feed
   * image or video is available. Shows camera name, city, and status text
   * over a dark gradient with tactical border lines.
   * @param {CanvasRenderingContext2D} ctx - 2D context for the projection canvas.
   * @param {Object} camera - Camera object for label info.
   * @param {Object|null} [health=null] - Health state for status message.
   */

  function paintProjectionPlaceholder(ctx, camera, health = null) {
    if (!ctx) return;
    const w = PROJECTION_CANVAS_WIDTH;
    const h = PROJECTION_CANVAS_HEIGHT;
    ctx.clearRect(0, 0, w, h);
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, '#05111a');
    g.addColorStop(1, PROJECTION_MATTE_COLOR);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);

    const label = String(camera?.name || 'CCTV');
    const city = String(camera?.city || 'GLOBAL');
    const status = String(
      health?.message || health?.status || camera?.feedType || 'NO FEED',
    ).toUpperCase();

    ctx.strokeStyle = 'rgba(0, 220, 255, 0.24)';
    ctx.lineWidth = 2;
    ctx.strokeRect(18, 18, w - 36, h - 36);
    ctx.strokeRect(36, 36, w - 72, h - 72);

    ctx.fillStyle = 'rgba(170, 242, 255, 0.95)';
    ctx.font = '600 32px "JetBrains Mono", monospace';
    ctx.fillText(label.slice(0, 42), 46, 74);
    ctx.fillStyle = 'rgba(127, 216, 231, 0.8)';
    ctx.font = '500 24px "JetBrains Mono", monospace';
    ctx.fillText(city.toUpperCase(), 46, 112);
    ctx.font = '500 21px "JetBrains Mono", monospace';
    ctx.fillText(status.slice(0, 58), 46, h - 42);
  }

  /**
   * Whether a camera's monitor plane may be on screen; what cannot be judged counts as visible.
   * @param {Object} record - Camera record.
   * @returns {boolean}
   */
  function projectionInView(record) {
    const camera = findCamera(layerState._viewer);
    if (typeof camera?.visiblePoints !== 'function') return true;
    const placed = record.frustumPositions;
    if (!placed) return true;
    const points = _scratchPoints;
    points.length = 0;
    for (const key of PLANE_POINTS) points.push(placed[key]);
    return camera.visiblePoints(points, HORIZON_MARGIN_M) !== false;
  }

  /**
   * Whether a projection image fetch is allowed at the current camera altitude.
   * Above the regional/metro card-visibility ceiling, background/provisional
   * projection prefetches are skipped so orbital and continental views perform
   * zero unrequested frame fetches; an explicitly user-selected camera still
   * loads its frame even if the user zooms out.
   * @param {Object} record - Camera record.
   * @param {number} [eyeHeightM] - The eye's height when the caller has read
   *   it; read here, if needed, otherwise.
   * @returns {boolean}
   */
  function projectionPrefetchAllowed(record, eyeHeightM) {
    if (
      Boolean(record?.camera?.id) &&
      record.camera.id === layerState._activeCameraId &&
      !layerState._openingCameraProvisional
    )
      return true;
    return allowsCctvFramePrefetch(
      eyeHeightM === undefined ? eyeHeightOf(layerState._viewer) : eyeHeightM,
    );
  }

  /**
   * How long a projection's frame is kept before it is asked for again:
   * active cameras sooner than idle ones, never sooner than the provider
   * allows.
   * @param {Object} record - Camera record.
   * @returns {number} Milliseconds.
   */
  function projectionRefreshMs(record) {
    const defaultRefreshMs =
      record.camera.id === layerState._activeCameraId
        ? PROJECTION_ACTIVE_REFRESH_MS
        : PROJECTION_IDLE_REFRESH_MS;
    return Math.max(
      defaultRefreshMs,
      parts.model.safeNumber(record.camera.frameRefreshMs, 0),
    );
  }

  /**
   * Triggers a new frame fetch for an image-mode projection if the refresh
   * interval has elapsed. Active cameras refresh more frequently than idle ones.
   * @param {Object} record - Camera record.
   * @param {boolean} [force=false] - Bypass the interval check.
   * @param {number} [now] - The time (ms).
   * @param {number} [eyeHeightM] - The eye's height, when the caller has
   *   read it for its pass.
   */

  function refreshProjectionImage(
    record,
    force = false,
    now = Date.now(),
    eyeHeightM = undefined,
  ) {
    const runtime = record?.projection;
    if (
      !runtime ||
      runtime.disposed ||
      runtime.mode !== 'image' ||
      !runtime.image
    )
      return;
    // Hidden-state gate: no new frame fetch/decode for a canvas nobody can see.
    // The refresh interval re-fills naturally on return.
    if (typeof document !== 'undefined' && document.hidden && !force) return;
    // Altitude gate: skip before stamping lastImageRefreshAt so descending
    // below the ceiling resumes fetching on the very next tick.
    if (!projectionPrefetchAllowed(record, eyeHeightM)) return;
    // Do not replace an in-flight URL on the 10-second refresh boundary. Slow
    // providers otherwise leave cancelled server requests behind and the plane
    // can remain permanently pending. The proxy bounds each attempt; load/error
    // clears this latch so the next normal tick can refresh.
    if (runtime.imageLoading) return;
    const sourceRefreshMs = parts.model.safeNumber(
      record.camera.frameRefreshMs,
      0,
    );
    const refreshMs = projectionRefreshMs(record);
    const sinceLastRefresh = now - runtime.lastImageRefreshAt;
    // Forced activation may skip the normal active interval, but it cannot
    // bypass a provider's explicit minimum between image requests.
    if (sourceRefreshMs > 0 && sinceLastRefresh < sourceRefreshMs) return;
    if (!force && sinceLastRefresh < refreshMs) return;
    // Skip before stamping lastImageRefreshAt, so the first tick back in view fetches.
    if (!force && !projectionInView(record)) return;
    runtime.lastImageRefreshAt = now;

    const frameUrl = frameUrlFor(record.camera, refreshMs);
    const sep = frameUrl.includes('?') ? '&' : '?';
    runtime.imageLoading = true;
    loadProjectionImage(
      runtime,
      `${frameUrl}${sep}projTs=${Math.floor(now / refreshMs)}`,
    );
  }

  /**
   * Fetches a projection frame and decodes it only when its bytes differ from
   * the frame already shown. The URL's refresh tick asks again every 10 s
   * whether or not the camera published a new picture, and most answers are
   * the same picture: decoding each one again cost a 1080p image decode for
   * nothing.
   * A frame from another origin loads as before, straight into the image: it
   * may be served without CORS, which an image accepts and a fetch does not.
   * @param {Object} runtime - Projection runtime holding the `.image`.
   * @param {string} url - The frame request.
   */
  async function loadProjectionImage(runtime, url) {
    const image = runtime.image;
    // Each request owns the runtime's loading state only while it is the
    // latest: one a newer request or a teardown replaced changes nothing.
    const generation = (runtime.frameGeneration || 0) + 1;
    runtime.frameGeneration = generation;
    const current = () =>
      runtime.frameGeneration === generation &&
      runtime.image === image &&
      !runtime.disposed;
    if (!sameOrigin(url)) {
      runtime.imageReady = false;
      runtime.frameBytesKey = null;
      image.src = url;
      if (runtime.frameObjectUrl) URL.revokeObjectURL(runtime.frameObjectUrl);
      runtime.frameObjectUrl = null;
      return;
    }
    // Closing the plane cancels the request, as clearing the image's src did.
    const request = new AbortController();
    runtime.frameRequest = request;
    let bytes;
    let type;
    try {
      const response = await fetch(url, { signal: request.signal });
      if (!response.ok) throw new Error(`frame ${response.status}`);
      type = response.headers.get('content-type');
      bytes = new Uint8Array(await response.arrayBuffer());
    } catch {
      if (runtime.frameRequest === request) runtime.frameRequest = null;
      if (!current()) return;
      runtime.imageLoading = false;
      runtime.imageReady = false;
      parts.projection?.stillSettled?.(runtime);
      return;
    }
    if (runtime.frameRequest === request) runtime.frameRequest = null;
    if (!current()) return;
    const key = bytesKey(bytes);
    if (runtime.imageReady && key === runtime.frameBytesKey) {
      runtime.imageLoading = false;
      parts.projection?.stillSettled?.(runtime);
      return;
    }
    runtime.frameBytesKey = key;
    runtime.imageReady = false;
    const previous = runtime.frameObjectUrl;
    runtime.frameObjectUrl = URL.createObjectURL(
      new Blob([bytes], type ? { type } : {}),
    );
    image.src = runtime.frameObjectUrl;
    if (previous) URL.revokeObjectURL(previous);
  }

  /**
   * Repaints the projection placeholder at most once per PLACEHOLDER_REPAINT_MS.
   * The projection loop runs at RAF cadence — unthrottled, a pending feed would
   * re-fill the 1080p canvas (gradient + text) on every single frame.
   * @param {Object} record - Camera record.
   * @param {Object} runtime - Projection runtime.
   * @param {Object|null} health - Health state for status text.
   */

  function paintPlaceholderThrottled(record, runtime, health) {
    // Its own clock, read after any refresh this pass started, as the tick did.
    const now = Date.now();
    if (
      now - parts.model.safeNumber(runtime.lastPlaceholderPaintAt, 0) <
      PLACEHOLDER_REPAINT_MS
    )
      return;
    runtime.lastPlaceholderPaintAt = now;
    runtime.drawnImageStamp = -1;
    // The placeholder overwrites the canvas, so the last real frame is no longer
    // on it. Drop the signature or an identical frame returning after an outage
    // would be skipped as "unchanged" and leave the placeholder on the plane.
    runtime.lastFrameSignature = null;
    runtime.canvasStamp = (runtime.canvasStamp || 0) + 1;
    paintProjectionPlaceholder(runtime.ctx, record.camera, health);
  }

  /**
   * When the active still next has work with nothing else happening: its
   * next refresh, a drawn frame's texture swap once the swap cooldown ends,
   * or the placeholder's next repaint (its status text) while nothing has
   * been drawn. Work already due waits for what lets it run: a refresh held
   * back off screen or above the prefetch ceiling runs when the view
   * changes (`stillRefreshOverdue`), one in flight when it lands. `now`
   * must be the time the service pass checked its work at: a deadline that
   * passes after those checks is still ahead of it, so it is timed, not
   * taken for work the pass declined.
   * @param {Object} record - Camera record.
   * @param {number} [now] - The time (ms).
   * @returns {number} The time (ms), or Infinity when nothing is pending.
   */
  function nextStillWorkAt(record, now = Date.now()) {
    const runtime = record?.projection;
    if (!runtime || runtime.disposed) return Infinity;
    const safe = parts.model.safeNumber;
    let due = Infinity;
    if (runtime.mode === 'image' && runtime.image && !runtime.imageLoading)
      due = soonerDue(
        due,
        safe(runtime.lastImageRefreshAt, 0) + projectionRefreshMs(record),
        now,
      );
    if (
      runtime.plane?.show &&
      runtime.canvasStamp !== runtime.lastSwappedCanvasStamp
    )
      due = soonerDue(
        due,
        safe(runtime.lastTextureSwapAt, 0) + PROJECTION_TEXTURE_SWAP_MS,
        now,
      );
    if (
      runtime.drawnImageStamp === -1 &&
      !(runtime.image && runtime.imageReady)
    )
      due = soonerDue(
        due,
        safe(runtime.lastPlaceholderPaintAt, 0) + PLACEHOLDER_REPAINT_MS,
        now,
      );
    return due;
  }

  /**
   * Whether the active still's refresh is due but was held back (off
   * screen, above the prefetch ceiling): a change of view may let it run.
   * @param {Object} record - Camera record.
   * @param {number} [now] - The time (ms).
   * @returns {boolean}
   */
  function stillRefreshOverdue(record, now = Date.now()) {
    const runtime = record?.projection;
    return Boolean(
      runtime &&
      !runtime.disposed &&
      runtime.mode === 'image' &&
      runtime.image &&
      !runtime.imageLoading &&
      now - parts.model.safeNumber(runtime.lastImageRefreshAt, 0) >=
        projectionRefreshMs(record),
    );
  }

  /**
   * Draws the current frame (video or image) onto the projection canvas.
   * Falls back to the placeholder if the media source is not yet ready.
   * Image feeds only repaint when a NEW image finished loading (stamp check):
   * re-blitting an unchanged 1080p image every RAF tick is pure waste since
   * texture uploads are already throttled to 1Hz buffer swaps.
   * @param {Object} record - Camera record with an initialized projection runtime.
   * @param {number} [now] - The time (ms).
   * @param {number} [eyeHeightM] - The eye's height, when the caller has
   *   read it for its pass.
   */

  function drawProjectionFrame(record, now = Date.now(), eyeHeightM) {
    const runtime = record?.projection;
    if (!runtime || runtime.disposed || !runtime.ctx) return;

    const health = layerState._healthById.get(record.camera.id) || null;

    if (runtime.mode === 'video' && runtime.video) {
      const video = runtime.video;
      if (
        video.readyState >= 2 &&
        video.videoWidth > 0 &&
        video.videoHeight > 0
      ) {
        runtime.ctx.clearRect(
          0,
          0,
          PROJECTION_CANVAS_WIDTH,
          PROJECTION_CANVAS_HEIGHT,
        );
        runtime.ctx.drawImage(
          video,
          0,
          0,
          PROJECTION_CANVAS_WIDTH,
          PROJECTION_CANVAS_HEIGHT,
        );
        runtime.canvasStamp = (runtime.canvasStamp || 0) + 1;
        return;
      }
      paintPlaceholderThrottled(record, runtime, health);
      return;
    }

    refreshProjectionImage(record, false, now, eyeHeightM);
    if (runtime.image && runtime.imageReady) {
      if (runtime.drawnImageStamp !== runtime.imageStamp) {
        // The frame URL carries a 10s cache-buster tick, so a frame arrives
        // every PROJECTION_ACTIVE_REFRESH_MS whether or not the provider
        // actually published a new picture — measured 2026-07-30: a London
        // camera republished once in 5 minutes, an Austin one not at all.
        // Identical bytes are never decoded (`loadProjectionImage`); a
        // re-encoded identical picture still is, and is caught here by its
        // pixels. Redrawing regardless bumped canvasStamp, which forced a
        // buffer swap and a fresh 1920x1080 texture upload; the plane renders
        // its white base color (white, alpha .95) for the frame or two Cesium
        // needs to rebind, which shows as a periodic white flash.
        const fit = fitToProjection(
          runtime.image.naturalWidth,
          runtime.image.naturalHeight,
        );
        // Pixels are hashed at a fixed size, so the fit carries the aspect.
        const pixels = projectionFrameSignature(runtime);
        const signature =
          pixels === null ? null : `${pixels}:${fit.w}x${fit.h}`;
        runtime.drawnImageStamp = runtime.imageStamp;
        if (signature !== null && signature === runtime.lastFrameSignature) {
          // Identical pixels — leave the canvas, and therefore the bound
          // texture, completely alone. No canvasStamp bump, no swap, no flash.
          return;
        }
        runtime.lastFrameSignature = signature;
        runtime.ctx.fillStyle = PROJECTION_MATTE_COLOR;
        runtime.ctx.fillRect(
          0,
          0,
          PROJECTION_CANVAS_WIDTH,
          PROJECTION_CANVAS_HEIGHT,
        );
        runtime.ctx.drawImage(runtime.image, fit.x, fit.y, fit.w, fit.h);
        runtime.canvasStamp = (runtime.canvasStamp || 0) + 1;
        runtime.lastPlaceholderPaintAt = 0;
      }
      return;
    }
    // A refresh is in flight (imageReady=false): keep the last good frame on
    // the canvas instead of flashing the placeholder. Placeholder only paints
    // when nothing has ever been drawn for this camera.
    if (runtime.drawnImageStamp === -1) {
      paintPlaceholderThrottled(record, runtime, health);
    }
  }
  return {
    frameSignatureFromPixels,
    refreshProjectionTextures,
    frameUrlFor,
    mediaUrlFor,
    refreshMediaUrlFor,
    paintProjectionPlaceholder,
    refreshProjectionImage,
    drawProjectionFrame,
    nextStillWorkAt,
    stillRefreshOverdue,
  };
}
