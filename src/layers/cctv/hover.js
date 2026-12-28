import {
  CCTV_CARD_FETCH_BURST_LIMIT,
  CCTV_HOVER_CARD_FADE_END_M,
  frameFetchDue,
} from '../../data/cctvCards.js';
import { staticFrameRefreshMs } from '../../data/cctvLod.js';
import { HOVER_PICK_THROTTLE_MS, HOVER_RELEASE_MS } from './policy.js';

export function createHover({
  state: layerState,
  services,
  parts,
  source,
  presentation = null,
}) {
  /**
   * Throttled MOUSE_MOVE hover pass: pointing at a camera icon that has no card
   * summons its card immediately. This is EVENT-DRIVEN picking on a user
   * gesture, not steady-state work — the ≥120 ms throttle caps it at ~8 scene
   * picks/s while the pointer is actually moving (a still pointer costs
   * nothing), so it can never approach per-frame cost. Skipped while the camera
   * is in motion, while ADJUST mode owns the pointer (gizmo drags), and while
   * the layer is disabled.
   * @param {Cesium.Cartesian2} position - Pointer position (CSS px).
   */

  function handleHoverMove(position) {
    if (
      !layerState._enabled ||
      layerState._cameraMoving ||
      layerState._calibrationMode ||
      !position
    )
      return;
    if (!layerState._viewer || layerState._viewer.isDestroyed()) return;
    const glowMode = presentation?.markerMode === 'glow';
    // Skip hover-card fetches above the pinned card's altitude fade ceiling
    // in Open Core mode so hovering an ungrouped camera at high altitude never
    // fetches a 0-alpha card. Glow-dot mode keeps hover active at all altitudes
    // so thinned cluster dots show live count summaries ("148 cameras · 61 video").
    const eyeHeight = parts.model.eyePose?.()?.height;
    if (
      !glowMode &&
      Number.isFinite(eyeHeight) &&
      eyeHeight > CCTV_HOVER_CARD_FADE_END_M
    ) {
      if (layerState._hoverCardId) scheduleHoverRelease();
      return;
    }
    const now = Date.now();
    if (now - layerState._hoverLastPickAt < HOVER_PICK_THROTTLE_MS) return;
    layerState._hoverLastPickAt = now;
    const cameraId = parts.rendering.pickCameraIdAt(position);
    if (cameraId && cameraId === layerState._hoverCardId) {
      // Still on the hovered camera — keep the card alive.
      cancelHoverRelease();
      return;
    }
    const record = cameraId ? layerState._recordById.get(cameraId) : null;
    const cluster = glowMode ? layerState._glowClusters?.get(cameraId) : null;
    const isClusterSummary = Boolean(cluster && cluster.count > 1);
    const isStillEligible =
      !!record &&
      cameraId !== layerState._activeCameraId &&
      !layerState._cardIds.has(cameraId) &&
      !parts.model.isBrowserOverlayCamera(record.camera) &&
      !parts.model.isVideoFeedCamera(record.camera) &&
      // No hover card for a location-only camera.
      !parts.model.isNoFeedType(record.camera.feedType);
    const isGlowSingleInfo =
      glowMode &&
      !!record &&
      cameraId !== layerState._activeCameraId &&
      !layerState._cardIds.has(cameraId);
    const eligible = isClusterSummary || isStillEligible || isGlowSingleInfo;
    if (eligible) {
      cancelHoverRelease();
      layerState._hoverCardId = cameraId;
      // Immediacy: the pinned entry publishes now — chrome may paint before
      // the first frame arrives (documented exception in cctvCards.js).
      parts.cards.pushAmbientCardEntries();
      const belowThumbCeiling =
        !Number.isFinite(eyeHeight) || eyeHeight <= CCTV_HOVER_CARD_FADE_END_M;
      if (!isClusterSummary && isStillEligible && belowThumbCeiling) {
        hoverFetchCardFrame(record);
      }
    } else if (layerState._hoverCardId) {
      // Pointer left the hovered icon: linger ~1 s, then release.
      scheduleHoverRelease();
    }
  }

  /** Cancels a pending hover-card release. */

  function cancelHoverRelease() {
    if (layerState._hoverReleaseTimer) {
      clearTimeout(layerState._hoverReleaseTimer);
      layerState._hoverReleaseTimer = 0;
    }
  }

  /**
   * Schedules the hover card's release ~1 s after unhover. On release the pin
   * drops; the card stays only if the LOD selection has adopted the camera
   * (it is then a normal budgeted entry in `_cardIds`).
   */

  function scheduleHoverRelease() {
    if (layerState._hoverReleaseTimer) return;
    layerState._hoverReleaseTimer = setTimeout(() => {
      layerState._hoverReleaseTimer = 0;
      layerState._hoverCardId = null;
      parts.cards.pushAmbientCardEntries();
    }, HOVER_RELEASE_MS);
  }

  /** Clears the hover-card state (teardown / activation of the hovered camera). */

  function clearHoverCard() {
    cancelHoverRelease();
    layerState._hoverCardId = null;
    layerState._hoverLastPickAt = 0;
  }

  /**
   * Fast-tracked frame fetch for the hover-summoned card: launches
   * immediately, bypassing the pacer's launch-spacing gate (a single
   * user-gesture fetch is fine even during the geometry drain), but still
   * respecting the per-camera failure backoff / freshness check
   * (frameFetchDue), the no-double-fetch pending set, and the burst in-flight
   * cap of 4.
   * @param {Object} record - The hovered camera's record.
   */

  function hoverFetchCardFrame(record) {
    const cameraId = record.camera.id;
    if (layerState._cardFetchPendingIds.has(cameraId)) return;
    if (layerState._cardFetchInFlightCount >= CCTV_CARD_FETCH_BURST_LIMIT)
      return;
    const slot = parts.cards.ensureCardFrameSlot(cameraId);
    const refreshMs = staticFrameRefreshMs(record.camera);
    if (!frameFetchDue(slot, refreshMs, Date.now())) return;
    parts.cards.fetchCardFrame(record, slot, refreshMs, { userGesture: true });
  }
  return {
    handleHoverMove,
    clearHoverCard,
  };
}
