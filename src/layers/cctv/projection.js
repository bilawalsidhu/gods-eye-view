import { attachCctvVideo } from './videoPlayback.js';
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
import { findQuery } from '../../render/rendererOf.js';

/**
 * The monitor plane's title card as the overlay host lays it out above its
 * anchor (CSS px): its gap, height, and width per character plus padding;
 * and how far past touching a title moved onto the badge stays there.
 */
const TITLE_GAP_PX = 6;
const TITLE_HEIGHT_PX = 30;
const TITLE_CHAR_PX = 8.2;
const TITLE_PAD_PX = 24;
const TITLE_HOLD_PX = 8;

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

  const titlePx = { x: 0, y: 0 };
  const badgePx = { x: 0, y: 0 };

  /**
   * Keep the monitor plane's title card off the active camera's flat Atlas
   * badge. The title stands above the plane (the frustum's far cap), which a
   * view from beyond the cap projects onto the camera itself: while the card
   * would cover the badge it is anchored on the badge instead, clear of its
   * focus brackets (`anchorRadiusPx`), and returns above the plane once the
   * two part. Two projections a frame; an entry is published only on a
   * change, and nothing happens without Atlas badges.
   * @param {Object} record - The active camera record.
   * @param {Object} runtime - Its projection runtime.
   */
  function syncTitleAnchor(record, runtime) {
    const half = parts.rendering.atlasBadgeHalfPx?.(true) ?? 0;
    if (
      !half ||
      !runtime.overlayEntry ||
      !runtime.labelPosition ||
      layerState._projectionOverlayOwnerId !== runtime.cameraId
    )
      return;
    const query = findQuery(layerState._viewer);
    const mount = record.spreadPosition ?? record.position;
    const label = query?.project(runtime.labelPosition, titlePx);
    const badge = label && mount && query.project(mount, badgePx);
    if (!badge) return;
    const hold = runtime.titleOnBadge ? TITLE_HOLD_PX : 0;
    const reach = half + hold;
    const title = runtime.overlayEntry.title;
    const halfWidth = (TITLE_CHAR_PX * title.length + TITLE_PAD_PX) / 2;
    const bottom = label.y - TITLE_GAP_PX;
    const covers =
      Math.abs(badge.x - label.x) < halfWidth + reach &&
      badge.y > bottom - TITLE_HEIGHT_PX - reach &&
      badge.y < bottom + reach;
    if (covers === Boolean(runtime.titleOnBadge)) return;
    runtime.titleOnBadge = covers;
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
      [covers ? runtime.badgeOverlayEntry : runtime.overlayEntry],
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
        // Published above the plane; `syncTitleAnchor` moves it if needed.
        runtime.titleOnBadge = false;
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
        if (!(video.videoWidth > 0 && video.videoHeight > 0)) return;
        video.width = video.videoWidth;
        video.height = video.videoHeight;
        if (runtime.planeSource?.video !== video)
          setPlaneSource(runtime, { video });
      };
      video.addEventListener('loadedmetadata', bindVideoTexture);
      video.addEventListener('resize', bindVideoTexture);
      runtime.video = video;
      runtime.playback = attachCctvVideo(
        video,
        parts.frames.mediaUrlFor(record.camera),
        feedType,
        {
          onFailure: () => {
            if (runtime.disposed) return;
            runtime.video = null;
            runtime.mode = 'image';
            runtime.image = new Image();
            runtime.image.decoding = 'async';
            runtime.image.onload = () => {
              runtime.imageLoading = false;
              runtime.imageReady = true;
              runtime.imageStamp = Date.now();
            };
            runtime.image.onerror = () => {
              runtime.imageLoading = false;
              runtime.imageReady = false;
            };
            setPlaneSource(runtime, { canvas: runtime.canvas });
            parts.frames.refreshProjectionImage(record, true);
            parts.presentation.notifyListeners();
          },
        },
      );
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
    runtime.playback?.dispose();
    runtime.playback = null;
    if (runtime.image) {
      runtime.image.onload = null;
      runtime.image.onerror = null;
      runtime.image.src = '';
    }
    if (runtime.video) {
      runtime.video.pause();
      runtime.video.removeAttribute('src');
      runtime.video.load();
    }
    if (runtime.plane) {
      parts.drawSets.removePlane(runtime.plane);
      runtime.plane = null;
    }
    if (layerState._projectionOverlayOwnerId === runtime.cameraId)
      clearProjectionOverlay();
    runtime.overlayEntry = null;
    runtime.badgeOverlayEntry = null;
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
        const video = runtime?.video;
        if (runtime && !video) {
          parts.frames.drawProjectionFrame(active);
          parts.frames.refreshProjectionTextures(active);
        }
        if (runtime?.plane?.show) syncTitleAnchor(active, runtime);
        playing =
          !!runtime?.plane?.show &&
          !!video &&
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
  };
}
