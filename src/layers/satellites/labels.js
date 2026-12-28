import {
  ISS_NORAD,
  DOCKED_SCAN_INTERVAL_MS,
  DOCKED_COMPANION_RADIUS_M,
  ISS_OVERLAY_SOURCE_ID,
  ISS_OVERLAY_SOURCE_OPTIONS,
} from './policy.js';
import { vec } from '../../geo/vector.js';
import { pointInto } from './pointInto.js';

export function createLabels({ state: layerState, services, parts, source }) {
  /**
   * The docked scan's copies: the tracked satellite's position, kept while
   * every other dot is read, and the dot read (`pointInto`).
   */
  const dockedTrackedAt = vec();
  const dockedAt = vec();
  /** Build the persistent ISS ambient label from the cached point position. */

  function createIssOverlayEntry(position) {
    return {
      id: String(ISS_NORAD),
      position,
      variant: 'label',
      title: 'ISS', // i18n-ignore: satellite name, as in the satellite catalog
      accent: '#ff4444',
      priority: 1000,
      collisionGroup: 'ambient-label',
      paintLane: 'ambient-label',
      interactive: false,
      distanceScale: {
        near: 1_000_000,
        nearValue: 1,
        far: 30_000_000,
        farValue: 0.4,
      },
      gapPx: (() => {
        const spritePx = parts.viewSprites?._issSpritePx?.();
        return spritePx ? Math.round(spritePx / 2 + 4) : 14;
      })(),
      verticalOnly: true,
      placement: 'above',
      edgeFade: 'keyhole',
      horizonCull: true,
      terrainOcclusion: false,
    };
  }

  /** Cached ISS point only; never performs a fresh SGP4 propagation. */

  function _issDisplayCached() {
    return parts.rendering._pointPosition(ISS_NORAD);
  }

  /**
   * Rebuild the docked-companion set for the tracked satellite.
   * @returns {boolean} true when membership changed (callers resync presentation).
   */

  function _refreshDockedCompanions(nowMs) {
    const trackedDisplay =
      layerState._trackedNorad === null
        ? null
        : parts.tracking._trackedDisplayCached();
    if (!trackedDisplay) {
      if (layerState._dockedCompanions.size === 0) return false;
      layerState._dockedCompanions = new Set();
      return true;
    }
    if (nowMs - layerState._lastDockedScanMs < DOCKED_SCAN_INTERVAL_MS)
      return false;
    layerState._lastDockedScanMs = nowMs;
    const trackedPosition = dockedTrackedAt;
    trackedPosition.x = trackedDisplay.x;
    trackedPosition.y = trackedDisplay.y;
    trackedPosition.z = trackedDisplay.z;
    const radiusSq = DOCKED_COMPANION_RADIUS_M * DOCKED_COMPANION_RADIUS_M;
    let changed = false;
    let found = 0;
    const next = new Set();
    const position = dockedAt;
    for (const noradId of layerState._points.keys()) {
      if (noradId === layerState._trackedNorad) continue;
      if (!pointInto(parts.rendering, noradId, position)) continue;
      const dx = position.x - trackedPosition.x;
      const dy = position.y - trackedPosition.y;
      const dz = position.z - trackedPosition.z;
      if (dx * dx + dy * dy + dz * dz > radiusSq) continue;
      next.add(noradId);
      found++;
      if (!layerState._dockedCompanions.has(noradId)) changed = true;
    }
    if (found !== layerState._dockedCompanions.size) changed = true;
    if (changed) layerState._dockedCompanions = next;
    return changed;
  }

  /** Names of the docked companions, stable-sorted so the card text never churns. */

  function _dockedCompanionNames() {
    const names = [];
    for (const noradId of layerState._dockedCompanions) {
      // A hidden class is not named on the tracked card either.
      if (!parts.controls._classVisible(noradId)) continue;
      names.push(
        layerState._catalog.get(noradId)?.name?.trim() || `SAT-${noradId}`,
      );
    }
    return names.sort();
  }

  /** Keep persistent ISS text mutually exclusive with the tracked host card. */

  function _syncIssOverlay() {
    // Hidden when ISS is the tracked subject, and equally when ISS is DOCKED to
    // whatever is tracked: its ambient label would otherwise sit underneath the
    // tracked card at the same position.
    const visible =
      layerState._enabled &&
      layerState._params.showOrbits &&
      layerState._trackedNorad !== ISS_NORAD &&
      !layerState._dockedCompanions.has(ISS_NORAD) &&
      layerState._catalog.has(ISS_NORAD) &&
      (typeof parts.controls._pointVisible === 'function'
        ? parts.controls._pointVisible(ISS_NORAD)
        : parts.controls._classVisible(ISS_NORAD)) &&
      _issDisplayCached();
    if (!visible) {
      layerState._overlayHost.clearSource(ISS_OVERLAY_SOURCE_ID);
      layerState._overlayHost.setVisible(ISS_OVERLAY_SOURCE_ID, false);
      return;
    }
    layerState._overlayHost.setEntries(
      ISS_OVERLAY_SOURCE_ID,
      [createIssOverlayEntry(_issDisplayCached)],
      ISS_OVERLAY_SOURCE_OPTIONS,
    );
    layerState._overlayHost.setVisible(ISS_OVERLAY_SOURCE_ID, true);
  }
  return {
    createIssOverlayEntry,
    _refreshDockedCompanions,
    _dockedCompanionNames,
    _syncIssOverlay,
  };
}
