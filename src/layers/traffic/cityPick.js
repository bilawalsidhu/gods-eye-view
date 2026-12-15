import { cockpitHoldsCamera } from '../../data/inputOwnership.js';
import {
  claimSelection,
  currentSelection,
  releaseSelection,
  yieldSelectionToOthers,
} from '../../data/clickSelect.js';
import {
  isTrackingClickGesture,
  isTrackingSelectionGesture,
} from '../../data/trackingClickGesture.js';
import { fromDegrees, toLonLatH } from '../../geo/ellipsoid.js';
import { wrapLongitude } from '../../geo/vector.js';
import { findQuery } from '../../render/rendererOf.js';
import { CITY_PICK_MIN_ALPHA, CITY_PICK_RADIUS_PX } from './policy.js';
import { citySegmentToRecord } from './records.js';

const TRAFFIC_LAYER_ID = 'traffic';
const METERS_PER_DEG_LAT = 111_319.49;
const BUCKET_PRIORITY = Object.freeze({ jam: 0, slow: 1, free: 2 });

/**
 * Squared distance from point `(px, py)` to line segment `(ax, ay)–(bx, by)`.
 * Pure scalar arithmetic — zero allocations inside the hot hit-test loop.
 */
function pointToSegmentDistSq(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const cx = ax + dx * t;
  const cy = ay + dy * t;
  const ex = px - cx;
  const ey = py - cy;
  return ex * ex + ey * ey;
}

/**
 * Pure CPU hit-test against currently rendered city arterial segments.
 * Runs in <0.15 ms for 750 segments with fast bbox pre-rejection and zero
 * WebGL pick-pass overhead.
 *
 * When two overlapping corridors both lie within 25% of `radiusM`, prefers the
 * more congested bucket (`jam` > `slow` > `free`), matching the visual draw order.
 *
 * @param {Array<object>} segments Drawn city overview segments.
 * @param {{lat: number, lon: number}} ground Click position in degrees.
 * @param {number} radiusM Hit radius in metres around `ground`.
 * @returns {object|null} Best matching segment, or null.
 */
export function hitTestCitySegments(
  segments,
  ground,
  radiusM,
  { screenPoint = null, project = null, radiusPx = CITY_PICK_RADIUS_PX } = {},
) {
  if (
    !Array.isArray(segments) ||
    !segments.length ||
    !ground ||
    !Number.isFinite(ground.lat) ||
    !Number.isFinite(ground.lon) ||
    !(radiusM > 0)
  )
    return null;

  const lat0 = ground.lat;
  const lon0 = ground.lon;
  const cosLat = Math.max(0.05, Math.cos((lat0 * Math.PI) / 180));
  const mPerDegLon = METERS_PER_DEG_LAT * cosLat;
  const padLat = radiusM / METERS_PER_DEG_LAT;
  const padLon = radiusM / mPerDegLon;
  const useScreen =
    Boolean(screenPoint) &&
    Number.isFinite(screenPoint.x) &&
    Number.isFinite(screenPoint.y) &&
    typeof project === 'function' &&
    radiusPx > 0;
  const maxDistSq = useScreen ? radiusPx * radiusPx : radiusM * radiusM;
  const tieBand = (useScreen ? radiusPx : radiusM) * 0.25;

  let best = null;
  let bestDistSq = maxDistSq;
  let bestBucketRank = 9;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const bbox = seg?.bbox;
    if (!bbox) continue;
    if (lat0 < bbox.south - padLat || lat0 > bbox.north + padLat) continue;
    // Antimeridian-safe longitude bbox rejection.
    const dWest = wrapLongitude(lon0 - bbox.west);
    const dEast = wrapLongitude(lon0 - bbox.east);
    const span = bbox.east - bbox.west;
    if (span >= 0 && span < 180) {
      if (dWest < -padLon || dEast > padLon) continue;
    }

    const coords = seg.coords;
    if (!Array.isArray(coords) || coords.length < 2) continue;

    let segMinSq = Infinity;
    if (useScreen) {
      let prev = null;
      for (let j = 0; j < coords.length; j++) {
        const pt = project(fromDegrees(coords[j][0], coords[j][1], 0));
        if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
          if (prev) {
            const dSq = pointToSegmentDistSq(
              screenPoint.x,
              screenPoint.y,
              prev.x,
              prev.y,
              pt.x,
              pt.y,
            );
            if (dSq < segMinSq) segMinSq = dSq;
          }
          prev = pt;
        } else {
          prev = null;
        }
      }
    } else {
      let ax = wrapLongitude(coords[0][0] - lon0) * mPerDegLon;
      let ay = (coords[0][1] - lat0) * METERS_PER_DEG_LAT;
      for (let j = 1; j < coords.length; j++) {
        const bx = wrapLongitude(coords[j][0] - lon0) * mPerDegLon;
        const by = (coords[j][1] - lat0) * METERS_PER_DEG_LAT;
        const dSq = pointToSegmentDistSq(0, 0, ax, ay, bx, by);
        if (dSq < segMinSq) segMinSq = dSq;
        ax = bx;
        ay = by;
      }
    }
    if (segMinSq > maxDistSq) continue;

    const rank = BUCKET_PRIORITY[seg.bucket] ?? 2;
    if (!best) {
      best = seg;
      bestDistSq = segMinSq;
      bestBucketRank = rank;
      continue;
    }
    const diff = Math.sqrt(segMinSq) - Math.sqrt(bestDistSq);
    if (
      (Math.abs(diff) <= tieBand && rank < bestBucketRank) ||
      diff < -tieBand ||
      (Math.abs(diff) <= tieBand &&
        rank === bestBucketRank &&
        segMinSq < bestDistSq)
    ) {
      best = seg;
      bestDistSq = segMinSq;
      bestBucketRank = rank;
    }
  }
  return best;
}

/**
 * Compute click ground point and ground hit radius (metres) for a CSS pixel
 * tolerance, normalizing longitude differences across the antimeridian.
 */
function clickGroundAndRadius(viewer, event, radiusPx = CITY_PICK_RADIUS_PX) {
  const at = event?.position ?? event?.screenPosition;
  const query = findQuery(viewer);
  if (!at || typeof query?.pickEllipsoid !== 'function') return null;
  const centerEcef = query.pickEllipsoid(at.x, at.y);
  if (!centerEcef) return null;
  const center = toLonLatH(centerEcef);
  if (!center || !Number.isFinite(center.lat) || !Number.isFinite(center.lon))
    return null;

  const sideX = query.pickEllipsoid(at.x + radiusPx, at.y);
  const sideY = query.pickEllipsoid(at.x, at.y + radiusPx);
  const cosLat = Math.max(0.05, Math.cos((center.lat * Math.PI) / 180));
  const distM = (ecef) => {
    if (!ecef) return 0;
    const p = toLonLatH(ecef);
    if (!p) return 0;
    const dx = wrapLongitude(p.lon - center.lon) * METERS_PER_DEG_LAT * cosLat;
    const dy = (p.lat - center.lat) * METERS_PER_DEG_LAT;
    return Math.hypot(dx, dy);
  };
  const rX = distM(sideX);
  const rY = distM(sideY);
  const radiusM = Math.max(rX, Math.min(rY, rX > 0 ? rX * 2.5 : rY));
  if (!(radiusM > 0)) return null;
  return {
    ground: { lat: center.lat, lon: center.lon },
    radiusM,
    screenPoint: { x: at.x, y: at.y },
    project:
      typeof query.project === 'function' ? (p) => query.project(p) : null,
  };
}

/**
 * Click-claim interaction controller for city-scale arterial road segments.
 *
 * Uses `picking.registerClickClaim('traffic', ...)` so `_citySet` remains a
 * 3-bucket `UnpickablePrimitive` (zero GPU pick-pass overhead, O(1) uniform
 * cross-fade alpha) and so `entityContextBridge` cleanly yields claimed hits
 * without handler-order races.
 */
export function createCityPick({ state: layerState, services = {}, parts }) {
  const claimedHits = new WeakMap();

  function canPickCity() {
    const composedAlpha =
      (layerState._layerOpacity ?? 1) * (layerState._cityEffAlpha ?? 0);
    return (
      layerState._enabled === true &&
      layerState._cityActive === true &&
      layerState._cityDrawnSegments.length > 0 &&
      layerState._citySet?.show !== false &&
      composedAlpha >= CITY_PICK_MIN_ALPHA &&
      !cockpitHoldsCamera()
    );
  }

  function matchClick(event) {
    if (!event || !canPickCity()) return null;
    if (claimedHits.has(event)) return claimedHits.get(event);
    const probe = clickGroundAndRadius(layerState._viewer, event);
    const hit = probe
      ? hitTestCitySegments(
          layerState._cityDrawnSegments,
          probe.ground,
          probe.radiusM,
          {
            screenPoint: probe.screenPoint,
            project: probe.project,
            radiusPx: CITY_PICK_RADIUS_PX,
          },
        )
      : null;
    claimedHits.set(event, hit);
    return hit;
  }

  /**
   * Claim clicks on bare surface within `CITY_PICK_RADIUS_PX` of a drawn city
   * road segment. Direct hits on other layers' items (`event.surface === false`)
   * are never intercepted.
   */
  function claimCitySegment(click) {
    if (!click?.surface || !canPickCity()) return null;
    if (!isTrackingSelectionGesture(click.gesture)) return null;
    const seg = matchClick(click);
    return seg ? { sourceId: TRAFFIC_LAYER_ID, entryId: seg.id } : null;
  }

  function scheduleCloseIfUnreplaced(prevId) {
    if (!prevId || typeof services.closeContextCard !== 'function') return;
    Promise.resolve().then(() => {
      if (layerState._citySelectedId !== prevId) {
        services.closeContextCard({
          layerId: TRAFFIC_LAYER_ID,
          id: prevId,
          ifMatchOnly: true,
        });
      }
    });
  }

  function clearSelection(id = null, { closeCard = false } = {}) {
    if (
      id !== null &&
      id !== undefined &&
      layerState._citySelectedId !== String(id)
    )
      return;
    const hadSelection = Boolean(layerState._citySelectedId);
    const prevId = layerState._citySelectedId;
    layerState._citySelectedId = null;
    layerState._citySelectedSegment = null;
    parts.rendering?.paintCitySelection?.(null);
    if (hadSelection) {
      const sel = currentSelection();
      const ownsSelection =
        sel?.layerId === TRAFFIC_LAYER_ID && sel.id === prevId;
      if (ownsSelection) {
        releaseSelection(TRAFFIC_LAYER_ID);
        if (closeCard) {
          services.closeContextCard?.({
            layerId: TRAFFIC_LAYER_ID,
            id: prevId,
          });
        }
      }
    }
  }

  function selectSegment(segment, { openCard = true } = {}) {
    if (!segment?.id) {
      clearSelection();
      return false;
    }
    const record = citySegmentToRecord(segment, layerState);
    if (!record) {
      clearSelection();
      return false;
    }
    layerState._citySelectedId = segment.id;
    layerState._citySelectedSegment = segment;
    parts.rendering?.paintCitySelection?.(segment);
    claimSelection(TRAFFIC_LAYER_ID, segment.id);
    if (openCard) {
      services.openContextCard?.({
        layerId: TRAFFIC_LAYER_ID,
        id: segment.id,
        label: record.name,
        lat: segment.lat,
        lon: segment.lon,
        record,
      });
    }
    return true;
  }

  function isSelected(id = null) {
    if (!layerState._citySelectedId) return false;
    if (id === null || id === undefined) return true;
    return layerState._citySelectedId === String(id);
  }

  /**
   * After a city tile refresh or altitude rebuild, keep the selection if the
   * exact canonical segment id is still drawn; otherwise dismiss cleanly.
   */
  function reconcileSelection() {
    const id = layerState._citySelectedId;
    if (!id) return;
    const updated = layerState._cityDrawnById.get(id) ?? null;
    if (!updated) {
      clearSelection(null, { closeCard: true });
      return;
    }
    layerState._citySelectedSegment = updated;
    parts.rendering?.paintCitySelection?.(updated);
  }

  function onClick(event) {
    if (!layerState._enabled || cockpitHoldsCamera()) return;
    if (!isTrackingSelectionGesture(event?.gesture)) return;
    const card = services.picking?.clickCard?.(event) ?? null;
    if (card && card.sourceId !== TRAFFIC_LAYER_ID) {
      const prevId = layerState._citySelectedId;
      if (prevId) {
        clearSelection(null, { closeCard: false });
        scheduleCloseIfUnreplaced(prevId);
      }
      return;
    }
    if (card && card.sourceId === TRAFFIC_LAYER_ID) {
      const seg =
        (claimedHits.has(event) ? claimedHits.get(event) : null) ??
        layerState._cityDrawnById.get(card.entryId) ??
        null;
      if (seg) selectSegment(seg, { openCard: true });
      return;
    }
    if (!services.picking?.clickCard && event?.surface && canPickCity()) {
      const seg = matchClick(event);
      if (seg) {
        selectSegment(seg, { openCard: true });
        return;
      }
    }
    // An unclaimed direct hit on another layer's entity (surface === false)
    // replaces our highlight without closing the replacement's Context card.
    if (event?.surface === false && layerState._citySelectedId) {
      clearSelection(null, { closeCard: false });
      return;
    }
    if (
      event?.surface &&
      layerState._citySelectedId &&
      isTrackingClickGesture(event.gesture)
    ) {
      clearSelection();
    }
  }

  function beginInteraction(viewer) {
    if (!viewer) return;
    services.picking?.registerClickClaim?.(TRAFFIC_LAYER_ID, claimCitySegment, {
      fallback: true,
    });
    if (
      !layerState._clickSubscription &&
      typeof services.inputFor === 'function'
    ) {
      try {
        layerState._clickSubscription = services
          .inputFor(viewer)
          .onClick(onClick);
      } catch {
        // Headless or test viewers without an input port skip click wiring.
      }
    }
    layerState._selectionYield ??= yieldSelectionToOthers(
      TRAFFIC_LAYER_ID,
      () => Boolean(layerState._citySelectedId),
      () => {
        const prevId = layerState._citySelectedId;
        clearSelection(null, { closeCard: false });
        scheduleCloseIfUnreplaced(prevId);
      },
    );
  }

  function endInteraction() {
    services.picking?.unregisterClickClaim?.(TRAFFIC_LAYER_ID);
    layerState._clickSubscription?.();
    layerState._clickSubscription = null;
    layerState._selectionYield?.();
    layerState._selectionYield = null;
    clearSelection(null, { closeCard: true });
  }

  return {
    claimCitySegment,
    selectSegment,
    clearSelection,
    isSelected,
    reconcileSelection,
    beginInteraction,
    endInteraction,
    onClick,
  };
}
