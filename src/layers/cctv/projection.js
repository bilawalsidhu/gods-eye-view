import { attachCctvVideo, mediaUrlKey } from './videoPlayback.js';
import {
  CCTV_CARD_FADE_START_M,
  CCTV_CARD_FADE_END_M,
} from '../../data/cctvCards.js';
import {
  CCTV_PROJECTION_OVERLAY_SOURCE_ID,
  CCTV_PROJECTION_OVERLAY_SOURCE_OPTIONS,
  PLANE_OUTLINE_COLOR,
  PROJECTION_CANVAS_WIDTH,
  PROJECTION_CANVAS_HEIGHT,
} from './policy.js';

/** The monitor plane's alpha over its frame, as its image material had it. */
const PLANE_ALPHA = 0.95;

/** A plain white image, for a plane with no media (tests). */
const WHITE_IMAGE =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1">' +
      '<rect width="1" height="1" fill="#fff"/></svg>',
  );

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

export function createProjection({
  state: layerState,
  services,
  parts,
  source,
  attachVideo = attachCctvVideo,
}) {
  const videoConsumers = { card: null, dock: null };
  const videoNeeded = (id) =>
    layerState._showProjection ||
    videoConsumers.card === id ||
    videoConsumers.dock === id;
  const { holdContinuousRender, releaseContinuousRender } = services.render;
  /** Whether the loop holds continuous rendering for a playing video. */
  let videoHeld = false;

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
    parts.drawSets.writePlane(plane);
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
    layerState._cctvOverlayHost.clearSource(CCTV_PROJECTION_OVERLAY_SOURCE_ID);
    layerState._cctvOverlayHost.setVisible(
      CCTV_PROJECTION_OVERLAY_SOURCE_ID,
      false,
    );
    layerState._projectionOverlayOwnerId = null;
  }

  /**
   * Shows/hides the monitor plane and its associated shared-host label.
   * @param {Object} runtime - Projection runtime.
   * @param {boolean} visible
   */

  function setPlaneVisible(runtime, visible) {
    if (!runtime) return;
    if (runtime.plane && runtime.plane.show !== !!visible) {
      runtime.plane.show = !!visible;
      parts.drawSets.writePlane(runtime.plane);
    }
    if (visible && runtime.overlayEntry && runtime.cameraId) {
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
      }
    } else if (layerState._projectionOverlayOwnerId === runtime.cameraId) {
      clearProjectionOverlay();
    }
  }

  /** A plain white plane image, for a plane with no media (tests). */
  function plainPlaneSource() {
    return { image: WHITE_IMAGE };
  }

  /** Create the monitor plane plus its cached host-label presentation. */

  function createProjectionPlane(record, runtime, geometry, positions) {
    runtime.labelPosition ||= { x: 0, y: 0, z: 0 };
    copyPosition(positions.label, runtime.labelPosition);
    runtime.cameraId = String(record.camera.id);
    runtime.overlayEntry = createCctvProjectionOverlayEntry({
      cameraId: runtime.cameraId,
      name: record.camera.name,
      position: () => runtime.labelPosition,
    });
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
      };
      image.onerror = () => {
        runtime.imageLoading = false;
        runtime.imageReady = false;
      };
      runtime.image = image;
    }
    setPlaneSource(runtime, { canvas: runtime.canvas });
    parts.frames.refreshProjectionImage(record, true);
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
  }

  /** Stop a runtime's stream and let its video element go. */
  function stopVideo(runtime) {
    runtime.waiting = false;
    runtime.frozen = false;
    runtime.playback?.dispose();
    runtime.playback = null;
    if (runtime.video) {
      runtime.video.pause();
      runtime.video.removeAttribute('src');
      runtime.video.load();
      runtime.video = null;
    }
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
    };
    video.addEventListener('loadedmetadata', bindVideoTexture);
    video.addEventListener('resize', bindVideoTexture);
    runtime.video = video;
    const playback = trackStream(
      attachVideo(video, url, feedType, {
        paused: Boolean(layerState._streamsPaused),
        onFailure: () => {
          if (runtime.disposed || runtime.playback !== playback) return;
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
          bindVideoTexture();
        },
      }),
    );
    runtime.playback = playback;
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
      };
      img.onerror = () => {
        runtime.imageLoading = false;
        runtime.imageReady = false;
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
    if (
      parts.model.isVideoFeedCamera(record.camera) &&
      !videoNeeded(record.camera.id)
    )
      return null;
    if (record.projection && !record.projection.disposed)
      return record.projection;
    const runtime = createProjectionRuntime(record);
    record.projection = runtime;
    if (runtime) {
      layerState._projectionEntities.push(runtime);
    }
    return runtime;
  }

  /**
   * Tears down a projection runtime: stops video playback, removes the monitor
   * plane, and clears its host label if it owns the active source.
   * @param {Object} runtime - Projection runtime to destroy.
   */

  function destroyProjectionRuntime(runtime) {
    if (!runtime || runtime.disposed) return;
    runtime.disposed = true;
    stopVideo(runtime);
    if (runtime.image) {
      runtime.image.onload = null;
      runtime.image.onerror = null;
      runtime.image.src = '';
    }
    runtime.frameRequest?.abort();
    runtime.frameRequest = null;
    if (runtime.frameObjectUrl) {
      URL.revokeObjectURL(runtime.frameObjectUrl);
      runtime.frameObjectUrl = null;
    }
    if (runtime.plane) {
      parts.drawSets.removePlane(runtime.plane);
      runtime.plane = null;
    }
    if (layerState._projectionOverlayOwnerId === runtime.cameraId)
      clearProjectionOverlay();
    runtime.overlayEntry = null;
    runtime.labelPosition = null;
    runtime.planeSource = null;
  }

  /**
   * Hold continuous rendering while the active video plays on a shown plane,
   * so another holder's lower rate does not cap it; let go once it pauses,
   * stalls, hides or leaves.
   * @param {boolean} playing
   */
  function holdForVideo(playing) {
    if (playing === videoHeld) return;
    videoHeld = playing;
    if (playing) holdContinuousRender('cctv-projection');
    else releaseContinuousRender('cctv-projection');
  }

  function startProjectionLoop() {
    if (layerState._projectionRaf) return;
    if (!parts.model.projectionLoopIsNeeded()) return;
    // The plane and icon sets request frames for their own updates, and the
    // video quad the next frame while it plays; a playing video also holds
    // continuous rendering (holdForVideo).

    const tick = () => {
      if (!layerState._viewer || !parts.model.projectionLoopIsNeeded()) {
        layerState._projectionRaf = 0;
        holdForVideo(false);
        return;
      }

      parts.rendering.refreshCctvFocusStyles(performance.now());

      const active = parts.selection.getActiveRecord();
      let playing = false;
      if (layerState._enabled && layerState._showProjection && active) {
        const runtime = ensureProjectionRuntime(active);
        const video = runtime?.mode === 'video' ? runtime.video : null;
        // Stills (no stream, a failed one, or one waiting for video) draw
        // here; a playing video is the plane's own texture.
        if (runtime && !video) {
          parts.frames.drawProjectionFrame(active);
          parts.frames.refreshProjectionTextures(active);
        }
        playing =
          !!runtime?.plane?.show &&
          !!video &&
          !runtime.frozen &&
          !video.paused &&
          !video.ended &&
          video.readyState >= 3;
      }
      holdForVideo(playing);

      layerState._projectionRaf = requestAnimationFrame(tick);
    };

    layerState._projectionRaf = requestAnimationFrame(tick);
  }

  /** Cancels the projection animation loop. */

  function stopProjectionLoop() {
    if (layerState._projectionRaf) {
      cancelAnimationFrame(layerState._projectionRaf);
      layerState._projectionRaf = 0;
    }
    holdForVideo(false);
  }

  /**
   * Pauses video playback on all non-active camera projections and resumes
   * the active one (if projection is enabled).
   * @param {string|null} activeId - ID of the currently active camera.
   */

  /**
   * The active camera's decoded <video>, for a second surface (the panel card)
   * to paint from. Null when the active feed is a still or not yet attached.
   * @returns {HTMLVideoElement|null}
   */
  function getActiveVideoElement() {
    if (!layerState._enabled) return null;
    return parts.selection.getActiveRecord()?.projection?.video || null;
  }

  function releaseVideo(record) {
    const runtime = record.projection;
    destroyProjectionRuntime(runtime);
    record.projection = null;
    layerState._projectionEntities = layerState._projectionEntities.filter(
      (entry) => entry !== runtime,
    );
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
    else if (record.projection?.video) releaseVideo(record);
  }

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
        releaseVideo(record);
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
    startProjectionLoop,
    stopProjectionLoop,
    pauseInactiveProjectionFeeds,
    syncMediaSources,
    trackStream,
  };
}
