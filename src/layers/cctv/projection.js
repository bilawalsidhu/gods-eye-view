import { attachCctvVideo, mediaUrlKey } from './videoPlayback.js';
import {
  CCTV_CARD_FADE_START_M,
  CCTV_CARD_FADE_END_M,
} from '../../data/cctvCards.js';
import {
  CCTV_PROJECTION_OVERLAY_SOURCE_ID,
  CCTV_PROJECTION_OVERLAY_SOURCE_OPTIONS,
  MAX_INACTIVE_PROJECTION_RUNTIMES,
  PLANE_OUTLINE_COLOR,
  PROJECTION_ACTIVE_REFRESH_MS,
  PROJECTION_CANVAS_WIDTH,
  PROJECTION_CANVAS_HEIGHT,
  PROJECTION_TEXTURE_SWAP_MS,
} from './policy.js';
import { findFrame, findQuery } from '../../render/rendererOf.js';

/**
 * The monitor plane's title card as the overlay host lays it out above its
 * anchor (CSS px): its gap, and width per character plus padding; and how
 * far a choice of anchor is held before it changes.
 */
const TITLE_GAP_PX = 6;
const TITLE_CHAR_PX = 8.2;
const TITLE_PAD_PX = 24;
const TITLE_HOLD_PX = 8;
/** A higher plane point takes the title once it stands this far above (under
 * the gap, so the card over the kept point still clears it). */
const TITLE_POINT_HOLD_PX = 4;

/** The monitor plane's alpha over its frame, as its image material had it. */
const PLANE_ALPHA = 0.95;

/** A plain white image, for a plane with no media (tests). */
const WHITE_IMAGE =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1">' +
      '<rect width="1" height="1" fill="#fff"/></svg>',
  );

/** Video media events that can flip whether a video plane needs a render hold. */
const VIDEO_HOLD_EVENTS = Object.freeze([
  'play',
  'playing',
  'canplay',
  'canplaythrough',
  'loadeddata',
  'pause',
  'ended',
  'waiting',
  'stalled',
  'emptied',
  'abort',
  'error',
]);

/** Release a 2D canvas's backing store immediately when disposing a runtime. */
function disposeCanvas(canvas) {
  if (!canvas) return;
  try {
    canvas.width = 0;
    canvas.height = 0;
  } catch {
    // Read-only mock canvas in unit tests.
  }
}

/** Copy a position's coordinates into `out`. */
function copyPosition(from, out) {
  out.x = from.x;
  out.y = from.y;
  out.z = from.z;
  return out;
}

/**
 * Build the protected label associated with one active monitor plane.
 * @param {{cameraId: string, name: string, position: object|Function}} input
 * @returns {Object} Shared-host presentation entry.
 */

function createCctvProjectionOverlayEntry({ cameraId, name, position }) {
  return {
    id: String(cameraId),
    position,
    variant: 'selected',
    selected: true,
    protected: true,
    paintLane: 'selected',
    collisionGroup: 'ambient-card',
    priority: Number.MAX_SAFE_INTEGER - 1,
    title: String(name || cameraId || 'CAMERA'),
    details: [],
    accent: '#6be8ff',
    interactive: false,
    gapPx: 6,
    verticalOnly: true,
    placement: 'above',
    altitudeFadeStart: CCTV_CARD_FADE_START_M,
    altitudeFadeEnd: CCTV_CARD_FADE_END_M,
    edgeFade: 'keyhole',
    horizonCull: true,
    terrainOcclusion: false,
  };
}

/**
 * Where the monitor plane's title card stands so that it covers neither the
 * video quad nor the active camera's badge. The card stands `TITLE_GAP_PX`
 * above its anchor, centred on it. `choice` holds the last answer and is
 * rewritten: `index`, the plane point to anchor on (the highest on screen of
 * `points`, the label point then the four corners; the last one is kept
 * until another stands `TITLE_POINT_HOLD_PX` higher, so a turning plane does not
 * flicker between corners), and `onBadge`, whether the badge would sit in
 * that card's way, so the title anchors above the badge instead (kept until
 * the two part by `TITLE_HOLD_PX`).
 * @param {Array<{x: number, y: number}>} points The plane's label point and
 *   corners on screen.
 * @param {{x: number, y: number}} badge The badge's centre on screen.
 * @param {number} half The badge's half-extent (CSS px).
 * @param {number} width The title card's width (CSS px).
 * @param {{index: number, onBadge: boolean}} choice The last answer.
 * @returns {{index: number, onBadge: boolean}} `choice`.
 */
export function cctvTitleAnchor(points, badge, half, width, choice) {
  let top = 0;
  for (let i = 1; i < points.length; i++)
    if (points[i].y < points[top].y) top = i;
  const kept = points[choice.index];
  if (!kept || points[top].y < kept.y - TITLE_POINT_HOLD_PX) choice.index = top;
  const anchor = points[choice.index];
  const bottom = anchor.y - TITLE_GAP_PX;
  const reach = half + (choice.onBadge ? TITLE_HOLD_PX : 0);
  choice.onBadge =
    Math.abs(badge.x - anchor.x) < width / 2 + reach &&
    badge.y - reach < bottom;
  return choice;
}

export function createProjection({
  state: layerState,
  services,
  parts,
  source,
  attachVideo = attachCctvVideo,
}) {
  const videoConsumers = { card: null, dock: null };
  const projectionAllowed = (id) =>
    Boolean(parts.model.isExplicitActiveCamera?.(id)) ||
    videoConsumers.card === id ||
    videoConsumers.dock === id ||
    parts.model.isPrefetchAltitudeAllowed?.() !== false;
  const videoNeeded = (id) =>
    (layerState._showProjection && projectionAllowed(id)) ||
    videoConsumers.card === id ||
    videoConsumers.dock === id;
  const { holdContinuousRender, releaseContinuousRender } = services.render;
  /** Whether the loop holds continuous rendering for a playing video. */
  let videoHeld = false;
  let syncingVideoHold = false;
  let syncingStillProjection = false;
  /** Monotonic recency counter for LRU eviction of inactive still runtimes. */
  let projectionUseSeq = 0;
  /** Timer driving still-feed refreshes and pending texture swaps without rAF. */
  let stillRefreshTimer = 0;
  let stillTimerCameraId = null;
  /** Frame port listeners for dirty-frame title sync and external hold changes. */
  let watchedFrame = null;
  let offPreRender = null;
  let offHoldsChange = null;

  function clearStillRefreshTimer() {
    if (stillRefreshTimer) {
      clearTimeout(stillRefreshTimer);
      stillRefreshTimer = 0;
    }
    stillTimerCameraId = null;
  }

  function detachFrameListeners() {
    offPreRender?.();
    offPreRender = null;
    offHoldsChange?.();
    offHoldsChange = null;
    watchedFrame = null;
  }

  function ensureFrameListeners() {
    const frame = layerState._viewer ? findFrame(layerState._viewer) : null;
    if (!frame || !layerState._enabled) {
      detachFrameListeners();
      return;
    }
    if (frame === watchedFrame) return;
    detachFrameListeners();
    watchedFrame = frame;
    if (typeof frame.on === 'function') {
      offPreRender = frame.on('preRender', () => {
        if (!layerState._enabled) return;
        if (layerState._showProjection) {
          const active = parts.selection?.getActiveRecord?.();
          const runtime = active?.projection;
          if (runtime && !runtime.disposed && runtime.plane?.show) {
            syncTitleAnchor(active, runtime);
          }
        }
        syncVideoHold();
        if (parts.rendering?.focusNeedsWork?.()) {
          startProjectionLoop();
        }
      });
    }
    if (typeof frame.onHoldsChange === 'function') {
      offHoldsChange = frame.onHoldsChange(() => {
        if (!layerState._enabled) return;
        syncVideoHold();
      });
    }
  }

  function abortPendingFrame(runtime) {
    if (!runtime?.frameRequest) return;
    runtime.frameRequest.abort();
    runtime.frameRequest = null;
    runtime.imageLoading = false;
  }

  /**
   * Release double-buffer swap canvases and signature scratch when a still
   * plane hides so kept warm runtimes retain at most their base canvas.
   * Returns true if the plane's source was rebound onto the base canvas.
   */
  function releaseProjectionBuffers(runtime) {
    if (!runtime || runtime.disposed) return false;
    let rebound = false;
    if (Array.isArray(runtime.buffers)) {
      if (
        runtime.canvas &&
        runtime.planeSource?.canvas &&
        runtime.planeSource.canvas !== runtime.canvas
      ) {
        runtime.planeSource = { canvas: runtime.canvas };
        if (runtime.plane) {
          runtime.plane.source = runtime.planeSource;
          rebound = true;
        }
      }
      for (const buffer of runtime.buffers) disposeCanvas(buffer);
      runtime.buffers = null;
      runtime.bufferIndex = 0;
      runtime.lastSwappedCanvasStamp = 0;
    }
    if (runtime.signatureCanvas) {
      disposeCanvas(runtime.signatureCanvas);
      runtime.signatureCanvas = null;
      runtime.signatureCtx = null;
    }
    return rebound;
  }

  /**
   * Re-derives the monitor plane's placement (position, orientation,
   * dimensions) + label from the record's current frustum geometry, so the plane
   * always caps the wireframe exactly (corner rays terminate on its corners).
   * No-op when the record has no plane runtime (idle neighbors have no plane).
   * @param {Object} record - Camera record.
   */

  function updatePlanePlacement(record) {
    const runtime = record?.projection;
    const plane = runtime?.plane;
    if (!plane) return;
    const geometry =
      record.frustumGeometry ||
      parts.geometry.computeFrustumGeometry(
        record.camera,
        parts.ground.groundAltFor(record),
        record.probeClampRangeM,
      );
    const positions =
      record.frustumPositions || parts.rendering.frustumCartesians(geometry);
    placePlane(plane, record.camera, geometry, positions);
    if (runtime.labelPosition)
      copyPosition(positions.label, runtime.labelPosition);
    setTitlePoints(runtime, positions);
    parts.drawSets.writePlane(plane);
    if (
      plane.show &&
      layerState._projectionOverlayOwnerId === runtime.cameraId
    ) {
      layerState._cctvOverlayHost.setMaskQuad?.(
        CCTV_PROJECTION_OVERLAY_SOURCE_ID,
        runtime.planeCorners,
      );
      syncTitleAnchor(record, runtime);
    }
  }

  /**
   * The plane points its title may stand above: the label point over the
   * cap's top edge, then the cap's corners. The title starts on the label.
   */
  function setTitlePoints(runtime, positions) {
    runtime.titlePoints = [
      runtime.labelPosition,
      positions.tl,
      positions.tr,
      positions.br,
      positions.bl,
    ];
    runtime.planeCorners = {
      tl: positions.tl,
      tr: positions.tr,
      br: positions.br,
      bl: positions.bl,
    };
  }

  /** Pose a plane handle on the frustum's far cap. */
  function placePlane(plane, camera, geometry, positions) {
    plane.center = positions.capCenter;
    plane.orientation = parts.model.planeOrientationFor(
      camera,
      positions.capCenter,
    );
    plane.size = [geometry.halfW * 2, geometry.halfH * 2];
  }

  /**
   * Give the monitor plane another image: a canvas, or the video element.
   * @param {Object} runtime - Projection runtime.
   * @param {{canvas: HTMLCanvasElement}|{video: HTMLVideoElement}} source
   */
  function setPlaneSource(runtime, source) {
    runtime.planeSource = source;
    if (!runtime.plane) return;
    runtime.plane.source = source;
    parts.drawSets.writePlane(runtime.plane);
  }

  /**
   * Clear the active monitor-plane label source and ownership marker.
   */

  function clearProjectionOverlay() {
    layerState._cctvOverlayHost.setMaskQuad?.(
      CCTV_PROJECTION_OVERLAY_SOURCE_ID,
      null,
    );
    layerState._cctvOverlayHost.clearSource(CCTV_PROJECTION_OVERLAY_SOURCE_ID);
    layerState._cctvOverlayHost.setVisible(
      CCTV_PROJECTION_OVERLAY_SOURCE_ID,
      false,
    );
    layerState._projectionOverlayOwnerId = null;
  }

  /** The plane's label point and four corners on screen, then the badge. */
  const titlePointsPx = Array.from({ length: 5 }, () => ({ x: 0, y: 0 }));
  const badgePx = { x: 0, y: 0 };
  const titleChoice = { index: 0, onBadge: false };

  /**
   * Keep the monitor plane's title card off the video quad and off the
   * active camera's flat Atlas badge, in every view. The plane is the
   * frustum's far cap: a steep or straight-down view foreshortens it under
   * its own label point, and a view from beyond the cap projects it onto the
   * camera. So the title stands above whichever of the plane's label point
   * and four corners projects highest, or above the badge (clear of its
   * focus brackets, `anchorRadiusPx`) when the badge is in that card's way
   * (`cctvTitleAnchor`). Six projections a frame while a camera is active; an
   * entry is published only when the title moves between the plane and the
   * badge, and nothing happens without Atlas badges.
   * @param {Object} record - The active camera record.
   * @param {Object} runtime - Its projection runtime.
   */
  function syncTitleAnchor(record, runtime) {
    const half = parts.rendering.atlasBadgeHalfPx?.(true) ?? 0;
    const points = runtime.titlePoints;
    if (
      !half ||
      !points ||
      !runtime.overlayEntry ||
      layerState._projectionOverlayOwnerId !== runtime.cameraId
    )
      return;
    const query = findQuery(layerState._viewer);
    const mount = record.spreadPosition ?? record.position;
    if (!query || !mount) return;
    for (let i = 0; i < points.length; i++)
      if (!query.project(points[i], titlePointsPx[i])) return;
    if (!query.project(mount, badgePx)) return;
    const title = runtime.overlayEntry.title;
    titleChoice.index = runtime.titlePointIndex ?? 0;
    titleChoice.onBadge = Boolean(runtime.titleOnBadge);
    cctvTitleAnchor(
      titlePointsPx,
      badgePx,
      half,
      TITLE_CHAR_PX * title.length + TITLE_PAD_PX,
      titleChoice,
    );
    runtime.titlePointIndex = titleChoice.index;
    if (titleChoice.onBadge === Boolean(runtime.titleOnBadge)) return;
    runtime.titleOnBadge = titleChoice.onBadge;
    runtime.badgeOverlayEntry ??= {
      ...createCctvProjectionOverlayEntry({
        cameraId: runtime.cameraId,
        name: title,
        position: () => record.spreadPosition ?? record.position,
      }),
      anchorRadiusPx: half,
    };
    layerState._cctvOverlayHost.setEntries(
      CCTV_PROJECTION_OVERLAY_SOURCE_ID,
      [titleChoice.onBadge ? runtime.badgeOverlayEntry : runtime.overlayEntry],
      CCTV_PROJECTION_OVERLAY_SOURCE_OPTIONS,
    );
  }

  /**
   * Shows/hides the monitor plane and its associated shared-host label.
   * @param {Object} runtime - Projection runtime.
   * @param {boolean} visible
   */

  function setPlaneVisible(runtime, visible) {
    if (!runtime) return;
    const nextVisible = !!visible;
    let planeChanged = false;
    if (!nextVisible) {
      abortPendingFrame(runtime);
      if (runtime.mode === 'image' && releaseProjectionBuffers(runtime)) {
        planeChanged = true;
      }
    }
    if (runtime.plane && runtime.plane.show !== nextVisible) {
      runtime.plane.show = nextVisible;
      planeChanged = true;
    }
    if (planeChanged && runtime.plane) {
      parts.drawSets.writePlane(runtime.plane);
    }
    if (nextVisible && runtime.overlayEntry && runtime.cameraId) {
      if (layerState._projectionOverlayOwnerId !== runtime.cameraId) {
        layerState._cctvOverlayHost.setEntries(
          CCTV_PROJECTION_OVERLAY_SOURCE_ID,
          [runtime.overlayEntry],
          CCTV_PROJECTION_OVERLAY_SOURCE_OPTIONS,
        );
        layerState._cctvOverlayHost.setVisible(
          CCTV_PROJECTION_OVERLAY_SOURCE_ID,
          true,
        );
        layerState._projectionOverlayOwnerId = runtime.cameraId;
        // Published above the plane; `syncTitleAnchor` moves it if needed.
        runtime.titleOnBadge = false;
      }
      if (runtime.planeCorners) {
        layerState._cctvOverlayHost.setMaskQuad?.(
          CCTV_PROJECTION_OVERLAY_SOURCE_ID,
          runtime.planeCorners,
        );
      }
    } else if (
      !nextVisible &&
      layerState._projectionOverlayOwnerId === runtime.cameraId
    ) {
      clearProjectionOverlay();
    }
    if (nextVisible) {
      ensureFrameListeners();
      const active = parts.selection?.getActiveRecord?.();
      if (active?.projection === runtime) {
        syncTitleAnchor(active, runtime);
        if (
          runtime.mode === 'image' &&
          !runtime.video &&
          !layerState._projectionRaf
        ) {
          syncStillProjection();
        }
      }
    } else if (stillTimerCameraId === runtime.cameraId) {
      clearStillRefreshTimer();
    }
    syncVideoHold();
  }

  /** A plain white plane image, for a plane with no media (tests). */
  function plainPlaneSource() {
    return { image: WHITE_IMAGE };
  }

  /** Create the monitor plane plus its cached host-label presentation. */

  function createProjectionPlane(record, runtime, geometry, positions) {
    runtime.labelPosition ||= { x: 0, y: 0, z: 0 };
    copyPosition(positions.label, runtime.labelPosition);
    setTitlePoints(runtime, positions);
    runtime.cameraId = String(record.camera.id);
    runtime.overlayEntry = createCctvProjectionOverlayEntry({
      cameraId: runtime.cameraId,
      name: record.camera.name,
      // The plane point the title stands above (`syncTitleAnchor`): its
      // label point until a view puts a corner higher.
      position: () =>
        runtime.titlePoints?.[runtime.titlePointIndex ?? 0] ??
        runtime.labelPosition,
    });
    runtime.badgeOverlayEntry = null;
    const plane = {
      id: `cctv-${record.camera.id}-plane`,
      cameraId: record.camera.id,
      source: runtime.planeSource || plainPlaneSource(),
      alpha: PLANE_ALPHA,
      outline: { color: PLANE_OUTLINE_COLOR, widthPx: 1 },
      show: false,
    };
    placePlane(plane, record.camera, geometry, positions);
    runtime.plane = plane;
    parts.drawSets.writePlane(plane);
    return plane;
  }

  function onStillImageSettled(record, runtime) {
    if (
      !runtime ||
      runtime.disposed ||
      runtime.mode !== 'image' ||
      runtime.video ||
      !layerState._enabled ||
      !layerState._showProjection ||
      layerState._projectionRaf ||
      parts.selection?.getActiveRecord?.() !== record
    )
      return;
    parts.frames?.drawProjectionFrame?.(record);
    parts.frames?.refreshProjectionTextures?.(record);
    scheduleStillRefresh(record, runtime);
  }

  /**
   * Show a video camera's stills on its plane: after its stream failed
   * (`runtime.video` gone), while its source offers no video, or while a
   * recorded stream waits for video to start (the stream stays attached).
   * @param {Object} record
   * @param {Object} runtime
   */
  function showStills(record, runtime) {
    if (runtime.disposed) return;
    runtime.frozen = false;
    if (runtime.mode !== 'image') publishSoon();
    runtime.mode = 'image';
    if (!runtime.image) {
      const image = new Image();
      image.decoding = 'async';
      image.onload = () => {
        runtime.imageLoading = false;
        runtime.imageReady = true;
        runtime.imageStamp = Date.now();
        onStillImageSettled(record, runtime);
      };
      image.onerror = () => {
        runtime.imageLoading = false;
        runtime.imageReady = false;
        onStillImageSettled(record, runtime);
      };
      runtime.image = image;
    }
    setPlaneSource(runtime, { canvas: runtime.canvas });
    parts.frames.refreshProjectionImage(record, true);
    syncVideoHold();
    if (
      !layerState._projectionRaf &&
      layerState._enabled &&
      layerState._showProjection &&
      record.projection === runtime &&
      runtime.plane?.show &&
      parts.selection?.getActiveRecord?.() === record
    ) {
      syncStillProjection();
    }
  }

  /**
   * Publish the layer's state once the current change is done: whether a
   * plane shows video or stills is part of it (the docked camera follows).
   */
  let publishQueued = false;
  function publishSoon() {
    if (publishQueued) return;
    publishQueued = true;
    queueMicrotask(() => {
      publishQueued = false;
      parts.presentation.notifyListeners();
    });
  }

  /**
   * Keep the frame a video shows on the plane while its stream reloads (the
   * element blanks until the new source plays): it is drawn onto the plane's
   * canvas and the plane shows that until `onVideo`.
   * @param {Object} runtime
   * @param {HTMLVideoElement} video
   */
  function freezeFrame(runtime, video) {
    if (runtime.disposed || runtime.mode !== 'video') return;
    try {
      runtime.ctx?.drawImage(
        video,
        0,
        0,
        PROJECTION_CANVAS_WIDTH,
        PROJECTION_CANVAS_HEIGHT,
      );
    } catch {
      // A frame the canvas cannot take leaves the plane as it is.
      return;
    }
    runtime.frozen = true;
    runtime.canvasStamp = (runtime.canvasStamp || 0) + 1;
    // The canvas no longer holds the still it last drew: the next one draws.
    runtime.lastFrameSignature = null;
    runtime.drawnImageStamp = -1;
    setPlaneSource(runtime, { canvas: runtime.canvas });
    syncVideoHold();
  }

  /** Stop a runtime's stream and let its video element go. */
  function stopVideo(runtime) {
    runtime.waiting = false;
    runtime.frozen = false;
    runtime.unwatchVideoEvents?.();
    runtime.unwatchVideoEvents = null;
    runtime.playback?.dispose();
    runtime.playback = null;
    if (runtime.video) {
      runtime.video.pause();
      runtime.video.removeAttribute('src');
      runtime.video.load();
      runtime.video = null;
    }
    syncVideoHold();
  }

  /**
   * Play `url` on a video camera's plane; a null URL (the source offers no
   * video now) shows its stills. The URL's identity is kept to tell a new
   * source from the same one asked again (`syncMediaSources`).
   * @param {Object} record
   * @param {Object} runtime
   * @param {?string} url
   */
  function startVideo(record, runtime, url) {
    runtime.mediaKey = mediaUrlKey(url);
    if (!url) {
      showStills(record, runtime);
      return;
    }
    runtime.mode = 'video';
    if (stillTimerCameraId === runtime.cameraId) clearStillRefreshTimer();
    const feedType = parts.model.normalizeFeedType(record.camera.feedType);
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.crossOrigin = 'anonymous';
    video.preload = 'auto';
    // The plane shows the video once it knows its size (the element's
    // width/height follow the real stream dimensions); the renderer reads
    // it at a new size on any later resolution change (camera switch,
    // adaptive source).
    const bindVideoTexture = () => {
      if (runtime.video !== video || runtime.disposed) return;
      if (runtime.mode !== 'video' || runtime.frozen) return;
      if (!(video.videoWidth > 0 && video.videoHeight > 0)) return;
      video.width = video.videoWidth;
      video.height = video.videoHeight;
      if (runtime.planeSource?.video !== video)
        setPlaneSource(runtime, { video });
      syncVideoHold();
    };
    const onVideoStateChange = () => {
      if (runtime.video !== video || runtime.disposed) return;
      syncVideoHold();
    };
    video.addEventListener('loadedmetadata', bindVideoTexture);
    video.addEventListener('resize', bindVideoTexture);
    for (const eventName of VIDEO_HOLD_EVENTS) {
      video.addEventListener(eventName, onVideoStateChange);
    }
    runtime.unwatchVideoEvents = () => {
      video.removeEventListener('loadedmetadata', bindVideoTexture);
      video.removeEventListener('resize', bindVideoTexture);
      for (const eventName of VIDEO_HOLD_EVENTS) {
        video.removeEventListener(eventName, onVideoStateChange);
      }
    };
    runtime.video = video;
    const playback = trackStream(
      attachVideo(video, url, feedType, {
        paused: Boolean(layerState._streamsPaused),
        onFailure: () => {
          if (runtime.disposed || runtime.playback !== playback) return;
          runtime.unwatchVideoEvents?.();
          runtime.unwatchVideoEvents = null;
          runtime.playback = null;
          runtime.video = null;
          // No stream waits any more: a docked view may hold its own.
          runtime.waiting = false;
          showStills(record, runtime);
          parts.presentation.notifyListeners();
        },
        onStills: () => {
          if (runtime.disposed || runtime.playback !== playback) return;
          runtime.waiting = true;
          showStills(record, runtime);
        },
        onHold: () => {
          if (runtime.disposed || runtime.playback !== playback) return;
          freezeFrame(runtime, video);
        },
        onVideo: () => {
          if (runtime.disposed || runtime.playback !== playback) return;
          if (runtime.mode !== 'video' || runtime.waiting) publishSoon();
          runtime.waiting = false;
          runtime.frozen = false;
          runtime.mode = 'video';
          if (stillTimerCameraId === runtime.cameraId) clearStillRefreshTimer();
          bindVideoTexture();
          syncVideoHold();
        },
      }),
    );
    runtime.playback = playback;
    ensureFrameListeners();
    syncVideoHold();
  }

  /**
   * Keep each video plane on the URL its source gives now. The source is
   * asked again whenever the layer publishes its state; a URL that names
   * something else (ignoring the `ts` and `lease` parameters added here)
   * replaces the stream, also on a plane showing stills after a failure.
   * A null URL shows stills until the source gives one again.
   */
  function syncMediaSources() {
    for (const runtime of layerState._projectionEntities) {
      if (runtime.disposed || !('mediaKey' in runtime)) continue;
      const record = layerState._recordById?.get(runtime.cameraId);
      if (!record || record.projection !== runtime) continue;
      if (!projectionAllowed(record.camera.id)) {
        if (runtime.video || runtime.mediaKey) {
          stopVideo(runtime);
          runtime.mediaKey = null;
        }
        continue;
      }
      const url = parts.frames.mediaUrlFor(record.camera) ?? null;
      if (mediaUrlKey(url) === runtime.mediaKey) continue;
      stopVideo(runtime);
      startVideo(record, runtime, url);
    }
  }

  /**
   * Hold a stream while it is attached, so the layer can pause and resume
   * every one of them (`pauseStreams`/`resumeStreams`).
   * @template {{dispose: () => void}} T
   * @param {T} playback
   * @returns {T}
   */
  function trackStream(playback) {
    if (!playback) return playback;
    layerState._streams ??= new Set();
    layerState._streams.add(playback);
    const dispose = playback.dispose;
    playback.dispose = () => {
      layerState._streams.delete(playback);
      dispose();
    };
    return playback;
  }

  /**
   * Creates the projection runtime for a camera record: an offscreen canvas,
   * the monitor plane plus associated host label, and either an
   * <img> or <video> element depending on the feed type.
   *
   * The plane is the only projection representation: the frustum's far cap,
   * perpendicular to the view axis (never billboarded; a wall primitive can't
   * pitch, the plane can). It is textured with the live frame: video element
   * direct, canvas double-buffer otherwise.
   *
   * @param {Object} record - Camera record.
   * @returns {Object|null} Projection runtime, or null if no viewer.
   */

  function createProjectionRuntime(record) {
    if (!layerState._viewer) return null;
    // Québec 511 denies CORS pixel access; Québec map previews are native DOM
    // videos positioned over the globe, never Cesium video textures.
    if (parts.model.isBrowserOverlayCamera(record.camera)) return null;
    const canvas = document.createElement('canvas');
    canvas.width = PROJECTION_CANVAS_WIDTH;
    canvas.height = PROJECTION_CANVAS_HEIGHT;
    const ctx = canvas.getContext('2d', { alpha: true });

    const feedType = parts.model.normalizeFeedType(record.camera.feedType);
    const mode = parts.model.isVideoFeedType(feedType) ? 'video' : 'image';
    const runtime = {
      mode,
      canvas,
      ctx,
      image: null,
      video: null,
      plane: null,
      cameraId: String(record.camera.id),
      labelPosition: { x: 0, y: 0, z: 0 },
      overlayEntry: null,
      planeSource: { canvas },
      buffers: null,
      bufferIndex: 0,
      lastTextureSwapAt: 0,
      lastImageRefreshAt: 0,
      imageReady: false,
      imageLoading: false,
      imageStamp: 0,
      drawnImageStamp: -1,
      // Signature of the pixels currently ON the canvas, plus the reused 64x36
      // scratch used to compute it. null = "nothing known", which always redraws.
      lastFrameSignature: null,
      signatureCanvas: null,
      signatureCtx: null,
      lastPlaceholderPaintAt: 0,
      // canvasStamp increments on every canvas write (frame blit / placeholder
      // paint); lastSwappedCanvasStamp trails it so refreshProjectionTextures
      // only re-uploads the plane texture when there is genuinely new content.
      canvasStamp: 1,
      lastSwappedCanvasStamp: 0,
      disposed: false,
    };

    parts.frames.paintProjectionPlaceholder(ctx, record.camera);

    if (mode === 'video') {
      startVideo(record, runtime, parts.frames.mediaUrlFor(record.camera));
    } else {
      const img = new Image();
      img.decoding = 'async';
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        runtime.imageLoading = false;
        runtime.imageReady = true;
        runtime.imageStamp = Date.now();
        onStillImageSettled(record, runtime);
      };
      img.onerror = () => {
        runtime.imageLoading = false;
        runtime.imageReady = false;
        onStillImageSettled(record, runtime);
      };
      runtime.image = img;
    }

    // Monitor plane = the frustum's far cap: video feeds bind the video element
    // directly (the renderer reads it every frame); image feeds start on the
    // placeholder canvas and switch to double-buffer swaps at <=1Hz.
    const geometry =
      record.frustumGeometry ||
      parts.geometry.computeFrustumGeometry(
        record.camera,
        parts.ground.groundAltFor(record),
        record.probeClampRangeM,
      );
    const positions =
      record.frustumPositions || parts.rendering.frustumCartesians(geometry);
    createProjectionPlane(record, runtime, geometry, positions);

    return runtime;
  }

  /**
   * Lazily initializes the projection runtime for a record if it doesn't exist yet.
   * @param {Object} record - Camera record.
   * @returns {Object|null} The record's projection runtime.
   */

  function ensureProjectionRuntime(record) {
    if (!record) return null;
    if (!projectionAllowed(record.camera.id)) return null;
    if (
      parts.model.isVideoFeedCamera(record.camera) &&
      !videoNeeded(record.camera.id)
    )
      return null;
    if (record.projection && !record.projection.disposed) {
      record.projection.lastUsedSeq = ++projectionUseSeq;
      return record.projection;
    }
    const runtime = createProjectionRuntime(record);
    record.projection = runtime;
    if (runtime) {
      runtime.lastUsedSeq = ++projectionUseSeq;
      layerState._projectionEntities.push(runtime);
      pruneInactiveProjectionRuntimes(layerState._activeCameraId);
    }
    return runtime;
  }

  /**
   * Tears down a projection runtime: stops video playback, releases its 1080p
   * canvases and swap buffers, removes the monitor plane, and clears its host
   * label if it owns the active source.
   * @param {Object} runtime - Projection runtime to destroy.
   */

  function destroyProjectionRuntime(runtime) {
    if (!runtime || runtime.disposed) return;
    runtime.disposed = true;
    if (stillTimerCameraId === runtime.cameraId) clearStillRefreshTimer();
    stopVideo(runtime);
    if (runtime.image) {
      runtime.image.onload = null;
      runtime.image.onerror = null;
      runtime.image.src = '';
      runtime.image = null;
    }
    abortPendingFrame(runtime);
    if (runtime.frameObjectUrl) {
      URL.revokeObjectURL(runtime.frameObjectUrl);
      runtime.frameObjectUrl = null;
    }
    if (runtime.plane) {
      parts.drawSets.removePlane(runtime.plane);
      runtime.plane = null;
    }
    if (Array.isArray(runtime.buffers)) {
      for (const buffer of runtime.buffers) disposeCanvas(buffer);
      runtime.buffers = null;
    }
    disposeCanvas(runtime.canvas);
    runtime.canvas = null;
    runtime.ctx = null;
    disposeCanvas(runtime.signatureCanvas);
    runtime.signatureCanvas = null;
    runtime.signatureCtx = null;
    if (layerState._projectionOverlayOwnerId === runtime.cameraId)
      clearProjectionOverlay();
    runtime.overlayEntry = null;
    runtime.badgeOverlayEntry = null;
    runtime.titlePoints = null;
    runtime.planeCorners = null;
    runtime.labelPosition = null;
    runtime.planeSource = null;
    syncVideoHold();
  }

  /**
   * While the active video plays on a shown plane, its quad asks for one
   * redraw per frame it presents (the draw port's quad sets), so the scene
   * redraws at the video's own rate, not every display frame. While another
   * owner holds the scene at a rate of its own, the video holds it too,
   * uncapped, so a slower holder does not cap it (the scene is redrawn
   * continuously then anyway); and so does a video that cannot report its
   * frames. Let go once it pauses, stalls, hides or leaves.
   * @param {?HTMLVideoElement} video - The playing video, or null.
   */
  function holdForVideo(video) {
    const hold =
      !!video &&
      (typeof video.requestVideoFrameCallback !== 'function' ||
        (services.render.isHeldByOther?.('cctv-projection') ?? false));
    if (hold === videoHeld) return;
    videoHeld = hold;
    if (hold) holdContinuousRender('cctv-projection');
    else releaseContinuousRender('cctv-projection');
  }

  /** The active camera's playing video on a shown plane, or null. */
  function activePlayingVideo() {
    if (!layerState._enabled || !layerState._showProjection) return null;
    const active = parts.selection?.getActiveRecord?.();
    const runtime = active?.projection;
    if (!runtime || runtime.disposed || runtime.mode !== 'video') return null;
    const video = runtime.video;
    if (
      !runtime.plane?.show ||
      !video ||
      runtime.frozen ||
      video.paused ||
      video.ended ||
      !(video.readyState >= 3)
    )
      return null;
    return video;
  }

  /** Re-evaluate the `cctv-projection` continuous render hold from current video state. */
  function syncVideoHold() {
    if (syncingVideoHold) return;
    syncingVideoHold = true;
    try {
      holdForVideo(activePlayingVideo());
    } finally {
      syncingVideoHold = false;
    }
  }

  /** Delay (ms) before the next timer-driven still refresh or pending buffer swap. */
  function stillRefreshDelayMs(record, runtime) {
    const now = Date.now();
    const safeNum = (v, f) =>
      parts.model?.safeNumber
        ? parts.model.safeNumber(v, f)
        : Number.isFinite(v)
          ? v
          : f;
    // A newly drawn still waiting on the 1 Hz texture-swap cooldown wakes as
    // soon as the cooldown expires rather than waiting a full refresh cycle.
    if (
      runtime.plane?.show &&
      runtime.canvasStamp !== runtime.lastSwappedCanvasStamp
    ) {
      const sinceSwap = now - safeNum(runtime.lastTextureSwapAt, 0);
      return Math.max(0, PROJECTION_TEXTURE_SWAP_MS - sinceSwap);
    }
    const sourceRefreshMs = safeNum(record.camera?.frameRefreshMs, 0);
    const refreshMs = Math.max(PROJECTION_ACTIVE_REFRESH_MS, sourceRefreshMs);
    if (runtime.imageLoading) return refreshMs;
    const lastRefresh = safeNum(runtime.lastImageRefreshAt, 0);
    if (!(lastRefresh > 0)) return refreshMs;
    const remaining = refreshMs - (now - lastRefresh);
    return remaining > 0 ? remaining : refreshMs;
  }

  function scheduleStillRefresh(record, runtime) {
    clearStillRefreshTimer();
    if (
      !layerState._enabled ||
      !layerState._viewer ||
      !layerState._showProjection ||
      layerState._projectionRaf ||
      !record ||
      !runtime ||
      runtime.disposed ||
      runtime.mode !== 'image' ||
      runtime.video ||
      !runtime.plane?.show
    )
      return;
    if (typeof document !== 'undefined' && document.hidden) return;
    const delayMs = stillRefreshDelayMs(record, runtime);
    stillTimerCameraId = runtime.cameraId;
    stillRefreshTimer = setTimeout(() => {
      stillRefreshTimer = 0;
      stillTimerCameraId = null;
      if (
        !layerState._enabled ||
        !layerState._viewer ||
        !layerState._showProjection ||
        layerState._projectionRaf ||
        runtime.disposed ||
        runtime.mode !== 'image' ||
        runtime.video ||
        parts.selection?.getActiveRecord?.() !== record
      )
        return;
      parts.frames?.drawProjectionFrame?.(record);
      parts.frames?.refreshProjectionTextures?.(record);
      scheduleStillRefresh(record, runtime);
    }, delayMs);
    stillRefreshTimer?.unref?.();
  }

  /** Draw/swap the active still feed immediately and arm its refresh timer. */
  function syncStillProjection() {
    if (layerState._projectionRaf || syncingStillProjection) return;
    if (
      !layerState._enabled ||
      !layerState._viewer ||
      !layerState._showProjection
    ) {
      clearStillRefreshTimer();
      return;
    }
    const active = parts.selection?.getActiveRecord?.();
    if (!active || parts.model?.isBrowserOverlayCamera?.(active.camera)) {
      clearStillRefreshTimer();
      return;
    }
    syncingStillProjection = true;
    try {
      const runtime = ensureProjectionRuntime(active);
      if (
        !runtime ||
        runtime.disposed ||
        runtime.mode !== 'image' ||
        runtime.video
      ) {
        clearStillRefreshTimer();
        return;
      }
      // Descending below the prefetch ceiling can materialize the runtime on
      // settleView; reveal its plane so the still paints and schedules cleanly.
      if (runtime.plane && !runtime.plane.show) {
        setPlaneVisible(runtime, true);
      }
      parts.frames?.drawProjectionFrame?.(active);
      parts.frames?.refreshProjectionTextures?.(active);
      scheduleStillRefresh(active, runtime);
    } finally {
      syncingStillProjection = false;
    }
  }

  function startProjectionLoop() {
    if (layerState._enabled && layerState._viewer) {
      ensureFrameListeners();
      syncVideoHold();
      if (!layerState._projectionRaf && !parts.model.projectionLoopIsNeeded()) {
        syncStillProjection();
        return;
      }
    }
    if (layerState._projectionRaf) return;
    if (!parts.model.projectionLoopIsNeeded()) return;
    clearStillRefreshTimer();
    // The plane and icon sets request frames for their own updates, and a
    // playing video's quad one per frame it presents (holdForVideo).

    const tick = () => {
      if (!layerState._viewer || !parts.model.projectionLoopIsNeeded()) {
        layerState._projectionRaf = 0;
        syncVideoHold();
        syncStillProjection();
        return;
      }

      parts.rendering.refreshCctvFocusStyles(performance.now());

      const active = parts.selection.getActiveRecord();
      if (layerState._enabled && layerState._showProjection && active) {
        const runtime = ensureProjectionRuntime(active);
        const video = runtime?.mode === 'video' ? runtime.video : null;
        // Stills (no stream, a failed one, or one waiting for video) draw
        // here while the rAF loop is running; otherwise the still timer owns them.
        if (runtime && !video) {
          parts.frames.drawProjectionFrame(active);
          parts.frames.refreshProjectionTextures(active);
        }
        if (runtime?.plane?.show && !offPreRender)
          syncTitleAnchor(active, runtime);
      }
      syncVideoHold();

      if (layerState._viewer && parts.model.projectionLoopIsNeeded()) {
        layerState._projectionRaf = requestAnimationFrame(tick);
      } else {
        layerState._projectionRaf = 0;
        syncStillProjection();
      }
    };

    layerState._projectionRaf = requestAnimationFrame(tick);
  }

  /** Cancels the projection animation loop, still refresh timer, and frame hooks. */

  function stopProjectionLoop() {
    if (layerState._projectionRaf) {
      cancelAnimationFrame(layerState._projectionRaf);
      layerState._projectionRaf = 0;
    }
    clearStillRefreshTimer();
    detachFrameListeners();
    holdForVideo(null);
  }

  /**
   * The active camera's decoded <video>, for a second surface (the panel card)
   * to paint from. Null when the active feed is a still or not yet attached.
   * @returns {HTMLVideoElement|null}
   */
  function getActiveVideoElement() {
    if (!layerState._enabled) return null;
    return parts.selection.getActiveRecord()?.projection?.video || null;
  }

  function releaseProjectionRuntime(record, runtime = record?.projection) {
    if (!runtime) return;
    destroyProjectionRuntime(runtime);
    if (record && record.projection === runtime) {
      record.projection = null;
    }
    if (Array.isArray(layerState._projectionEntities)) {
      layerState._projectionEntities = layerState._projectionEntities.filter(
        (entry) => entry !== runtime,
      );
    }
  }

  /**
   * Enforce the inactive projection runtime cap, evicting least-recently-used
   * hidden still runtimes (and unlinking their records and planes) so hopping
   * across cameras never retains unbounded 1080p canvases or quad entries.
   * @param {string|null} activeId
   */
  function pruneInactiveProjectionRuntimes(activeId) {
    if (!Array.isArray(layerState._projectionEntities)) return;
    const inactive = [];
    const live = [];
    for (const runtime of layerState._projectionEntities) {
      if (!runtime || runtime.disposed) {
        const owner = runtime?.cameraId
          ? layerState._recordById?.get(runtime.cameraId)
          : null;
        if (owner && owner.projection === runtime) owner.projection = null;
        continue;
      }
      live.push(runtime);
      if (!layerState._enabled || runtime.cameraId !== activeId) {
        inactive.push(runtime);
      }
    }
    layerState._projectionEntities = live;

    const keepInactive = layerState._enabled
      ? MAX_INACTIVE_PROJECTION_RUNTIMES
      : 0;
    if (inactive.length <= keepInactive) return;

    inactive.sort((a, b) => (a.lastUsedSeq || 0) - (b.lastUsedSeq || 0));
    const evictCount = inactive.length - keepInactive;
    for (let i = 0; i < evictCount; i++) {
      const victim = inactive[i];
      const owner = victim.cameraId
        ? layerState._recordById?.get(victim.cameraId)
        : null;
      releaseProjectionRuntime(owner, victim);
    }
  }

  // The selected camera shares one decoder between its projection, card and dock.
  function setVideoConsumer(surface, cameraId) {
    if (videoConsumers[surface] === cameraId) return;
    videoConsumers[surface] = cameraId;
    const record = parts.selection.getActiveRecord();
    if (
      !record ||
      !layerState._enabled ||
      !parts.model.isVideoFeedCamera(record.camera)
    )
      return;
    if (videoNeeded(record.camera.id)) ensureProjectionRuntime(record);
    else if (record.projection?.video) releaseProjectionRuntime(record);
    syncVideoHold();
  }

  /**
   * Releases inactive video decoders, prunes inactive still-feed projection
   * runtimes past MAX_INACTIVE_PROJECTION_RUNTIMES, and resumes the active
   * video stream when projection or a consumer needs it.
   * @param {string|null} activeId - ID of the currently active camera.
   */
  function pauseInactiveProjectionFeeds(activeId) {
    for (const record of layerState._records) {
      if (!record.projection?.video) continue;
      if (
        record.camera.id === activeId &&
        layerState._enabled &&
        videoNeeded(activeId)
      ) {
        if (!layerState._streamsPaused)
          record.projection.video.play().catch(() => {});
      } else {
        releaseProjectionRuntime(record);
      }
    }
    pruneInactiveProjectionRuntimes(activeId);
    syncVideoHold();
    if (!layerState._projectionRaf) {
      if (
        !layerState._enabled ||
        !layerState._showProjection ||
        !activeId ||
        stillTimerCameraId !== activeId
      ) {
        syncStillProjection();
      }
    }
  }
  return {
    createCctvProjectionOverlayEntry,
    getActiveVideoElement,
    setVideoConsumer,
    updatePlanePlacement,
    clearProjectionOverlay,
    setPlaneVisible,
    setPlaneSource,
    plainPlaneSource,
    createProjectionPlane,
    ensureProjectionRuntime,
    destroyProjectionRuntime,
    pruneInactiveProjectionRuntimes,
    clearStillRefreshTimer,
    startProjectionLoop,
    stopProjectionLoop,
    pauseInactiveProjectionFeeds,
    syncMediaSources,
    trackStream,
  };
}
