import { satelliteClassText } from '../../data/satelliteClass.js';
import { decodeSatelliteClassMask } from '../../data/satelliteClassMask.js';
import { getSpotlightState, isSpotlightHidden } from '../../data/spotlight.js';
import {
  fromDegrees,
  LonLat,
  toLonLatH,
  toLonLatInto,
} from '../../geo/ellipsoid.js';
import {
  formatNumber,
  getLocale,
  onLocaleChange,
  t,
  tn,
} from '../../i18n/index.js';
import {
  DEFAULT_SATELLITE_CLASSES,
  SATELLITE_CLASS_CHIP,
  SATELLITE_CLASS_DISPLAY,
  SATELLITE_CLASS_IDS,
  mergeClassVisibility,
} from './classes.js';
import {
  AMATEUR_TRACKING_SOURCE,
  ISS_NORAD,
  ISS_OVERLAY_SOURCE_ID,
  POINT_STYLES,
  classPointStyle,
} from './policy.js';
import { modelFor, trackedStation } from './stationModels.js';
import { pointInto } from './pointInto.js';
import { vec } from '../../geo/vector.js';
import { declareDetectionFields } from '../../data/detectionFields.js';

/** satelliteClassText's options, made once rather than per satellite per paint. */
const ISS_CLASS_TEXT = Object.freeze({ isIss: true });
const OTHER_CLASS_TEXT = Object.freeze({ isIss: false });

// A mark's degrees, worked out into this one kept LonLat and copied to it
// (see LonLat).
const markLonLat = new LonLat();

/**
 * A satellite's detection mark, kept across calls. Made with every field a
 * call writes on it, then detection's own (`declareDetectionFields`), so
 * every mark is one shape and its numbers are stored in place rather than
 * allocated. The station's card fields start undefined, as on any other
 * satellite.
 */
class DetectionMark {
  constructor(sourceId, id) {
    this.sourceId = sourceId;
    this.id = id;
    this.type = 'SAT';
    this.lon = Number.NaN;
    this.lat = Number.NaN;
    this.altitudeM = Number.NaN;
    this.klass = '';
    this.salience = 0;
    this.cardSourceId = undefined;
    this.cardEntryId = undefined;
    this.position = null;
    this.noradId = sourceId;
    this.name = '';
    this.group = '';
    this.groups = null;
    this.satelliteClass = '';
    this.constellation = '';
    this.category = '';
    this.orbitClass = '';
    this.countryCode = '';
    this.skipLabel = false;
    declareDetectionFields(this);
  }
}

// Counts the times the language or its wording changed: a host replacing a
// translation in the language shown tells the locale's listeners too.
let wordingRevision = 0;
onLocaleChange(() => {
  wordingRevision++;
});

export function createControls({ state: layerState, services, parts, source }) {
  const { isExplicitLayerStateOrigin } = services.layerState;

  /**
   * Resolve the canonical point style for a satellite.
   * @param {number} noradId NORAD catalog number.
   * @param {string|undefined} group Catalog group tag (see CATALOG_GROUPS / 'dense').
   * @returns {{ pixelSize: number, color: number[], outlineColor: number[], outlineWidth: number }}
   */

  function _pointStyleFor(noradId, group) {
    if (noradId === ISS_NORAD) return POINT_STYLES.iss;
    const sat = layerState._catalog.get(noradId);
    return classPointStyle(group, sat?.satelliteClass, {
      constellation: sat?.constellation ?? null,
    });
  }

  /** The class-visibility choice, defaults filled in. */
  function _classes() {
    return layerState._params.classes || DEFAULT_SATELLITE_CLASSES;
  }

  /**
   * Whether a satellite's class is shown. Starlink follows the catalog mode:
   * its points exist only in dense mode. An unclassed entry shows.
   * @param {number} noradId NORAD catalog number.
   */
  function _classVisible(noradId) {
    const satelliteClass = layerState._catalog.get(noradId)?.satelliteClass;
    if (!satelliteClass) return true;
    if (satelliteClass === 'starlink')
      return layerState._params.catalog === 'dense';
    return _classes()[satelliteClass] === true;
  }

  const _spotlightGeo = new LonLat();
  /** The nearest list's dot, read into a copy of its own (`pointInto`). */
  const nearAt = vec();

  /**
   * Return the catalog record for spotlight evaluation, attaching propagated
   * `lat`/`lon`/`latitude`/`longitude` only when the active spotlight carries
   * a spatial region so global spotlights allocate nothing.
   * @param {number} noradId
   * @param {{x: number, y: number, z: number}|null} [posOverride]
   */
  function _spotlightRecord(noradId, posOverride = null) {
    const sat = layerState._catalog?.get(noradId) ?? null;
    if (!sat) return null;
    const region = getSpotlightState()?.spec?.region;
    if (!region) return sat;
    const pos =
      posOverride || parts.rendering?._pointPosition?.(noradId) || null;
    if (!pos) return sat;
    _spotlightGeo.x = pos.x;
    _spotlightGeo.y = pos.y;
    _spotlightGeo.z = pos.z;
    toLonLatInto(_spotlightGeo, _spotlightGeo);
    return {
      ...sat,
      lat: _spotlightGeo.lat,
      lon: _spotlightGeo.lon,
      latitude: _spotlightGeo.lat,
      longitude: _spotlightGeo.lon,
      ...(region.frame ? { altitudeM: toLonLatH(pos)?.height } : {}),
    };
  }

  /** Whether an untracked satellite should draw given class + Spotlight visibility. */
  function _pointVisible(noradId, posOverride = null) {
    if (!_classVisible(noradId)) return false;
    return !isSpotlightHidden(
      'satellites',
      noradId,
      _spotlightRecord(noradId, posOverride),
    );
  }

  /**
   * Show or hide every point by its class and active Spotlight hide mask. The
   * tracked satellite's point stays hidden (its entity draws the dot), as do
   * points a Cockpit hold hid. The ISS's label goes with its visibility.
   */
  function _applyClassVisibility() {
    for (const noradId of layerState._points.keys()) {
      if (noradId === layerState._trackedNorad) continue;
      if (layerState._cockpitHiddenPoints?.has(noradId)) continue;
      parts.rendering._setPointShown(noradId, _pointVisible(noradId));
    }
    parts.labels._syncIssOverlay();
    layerState._detectionObjects.clear();
    parts.rendering?._syncSpotlight?.();
  }

  /**
   * The row's info line for a partial CelesTrak outage or old/missing SATCAT
   * evidence (`_satcatState`), and an empty one otherwise.
   * @returns {{info: string, infoTitle: string}}
   */
  function classEvidenceNotice() {
    const partial = Number(layerState._partialFailedCount) || 0;
    if (partial > 0) {
      return {
        info: layerState._lastError
          ? t(layerState._lastError)
          : tn(
              partial,
              '{count} CelesTrak group unavailable',
              '{count} CelesTrak groups unavailable',
              { count: formatNumber(partial) },
            ),
        infoTitle: '',
      };
    }
    const evidence = layerState._satcatState;
    if (evidence !== 'stale' && evidence !== 'unavailable')
      return { info: '', infoTitle: '' };
    return {
      info:
        evidence === 'stale'
          ? t('Classes may lag: SATCAT is a cached copy')
          : t('Classes may lag: SATCAT unavailable'),
      infoTitle: t(
        "CelesTrak SATCAT gives each object's type and status. Without a current copy the classes rest on the UCS database, names and CelesTrak groups, so a satellite that has died since may still show as working.",
      ),
    };
  }

  /** Tell the manager to re-render this layer's row (chip state and counts). */

  function _notifyRowControls() {
    try {
      layerState._panel?.invalidate();
    } catch (error) {
      console.warn('[Data:Satellites] row-controls listener failed:', error);
    }
  }

  /**
   * Per-class tally for the row's class chips, cached against the catalog revision.
   * Without the cache this scans ~10.7k entries in dense mode on every panel
   * refresh, and any layer polling on the 1s stats timer refreshes the panel.
   * @returns {Record<string, number>} Class key → count.
   */

  function _classTally() {
    if (
      layerState._classTallyCache.counts &&
      layerState._classTallyCache.revision === layerState._catalogRevision
    ) {
      return layerState._classTallyCache.counts;
    }
    const counts = Object.create(null);
    for (const sat of layerState._catalog.values()) {
      const satelliteClass = sat.satelliteClass || 'probes';
      counts[satelliteClass] = (counts[satelliteClass] || 0) + 1;
    }
    layerState._classTallyCache = {
      revision: layerState._catalogRevision,
      counts,
    };
    return counts;
  }

  /**
   * Satellite preferences may be restored while the layer is disabled (for
   * example, when Space Missions releases its dependency). Preferences must not
   * revive render primitives until the layer is explicitly enabled again.
   * @param {boolean} layerEnabled Whether the Satellite layer is enabled.
   * @param {boolean} requestedVisible Whether the current presentation requests visibility.
   * @returns {boolean} Whether a primitive should be visible now.
   */

  function satelliteVisualsVisible(layerEnabled, requestedVisible) {
    return Boolean(layerEnabled) && Boolean(requestedVisible);
  }

  /**
   * Decide whether a valid catalog request represents a real mode transition.
   * Reapplying an already-active mode must not restart the dense TLE load.
   * @param {'core'|'dense'} currentCatalog Current catalog mode.
   * @param {string|undefined} requestedCatalog Requested catalog mode.
   * @returns {boolean} Whether the catalog mode should change.
   */

  function satelliteCatalogModeChanged(currentCatalog, requestedCatalog) {
    return (
      (requestedCatalog === 'core' || requestedCatalog === 'dense') &&
      requestedCatalog !== currentCatalog
    );
  }
  /**
   * The STARLINK chip: the dense catalog, with its load state. A failed load
   * has already turned Starlink off, so the chip keeps the off look and only
   * marks the failure, with the reason on hover; a click tries again.
   */
  function _starlinkChip() {
    const loading = layerState._denseStatus === 'loading';
    const failed = layerState._denseStatus === 'failed';
    const active =
      layerState._params.catalog === 'dense' &&
      layerState._denseStatus === 'ready';
    let title = t(
      'Add the full Starlink broadband shell (thousands of extra points)',
    );
    if (loading) title = t('Loading the Starlink shell…');
    else if (failed)
      title = t("Starlink didn't load: {detail}. Click to try again", {
        detail: layerState._denseError || t('load failed'),
      });
    else if (active)
      title = t(
        'Showing the full Starlink shell — click for the core catalog only',
      );
    return {
      id: 'catalog',
      label: loading
        ? t('Starlink ···')
        : failed
          ? t('Starlink ⚠')
          : SATELLITE_CLASS_CHIP.starlink(),
      active,
      busy: loading,
      disabled: loading,
      state: loading ? 'loading' : active ? 'active' : 'idle',
      title,
      params: { catalog: active ? 'core' : 'dense' },
    };
  }

  /** Whether a station model takes a docked companion's mark. */
  function _stationSuppresses(noradId) {
    const models = parts.stationModels;
    if (!Array.isArray(models)) return false;
    for (let i = 0; i < models.length; i++)
      if (models[i]._suppressesCompanion?.(noradId)) return true;
    return false;
  }

  // Each detection object's class text as last worked out, and what from:
  // it is worked out again when its class, group or constellation changed
  // (SATCAT can reclassify a satellite), or the language or its wording did
  // (`wordingRevision`). Kept as long as the object is.
  const classTexts = new WeakMap();
  function _classTextOf(object, noradId, cat) {
    const satelliteClass = cat?.satelliteClass;
    const group = cat?.group;
    const constellation = cat?.constellation;
    const locale = getLocale();
    let kept = classTexts.get(object);
    if (
      kept &&
      kept.satelliteClass === satelliteClass &&
      kept.group === group &&
      kept.constellation === constellation &&
      kept.locale === locale &&
      kept.wording === wordingRevision
    )
      return kept.text;
    const text = satelliteClassText(
      satelliteClass,
      group,
      constellation
        ? { isIss: noradId === ISS_NORAD, constellation }
        : noradId === ISS_NORAD
          ? ISS_CLASS_TEXT
          : OTHER_CLASS_TEXT,
    );
    if (!kept) classTexts.set(object, (kept = {}));
    kept.satelliteClass = satelliteClass;
    kept.group = group;
    kept.constellation = constellation;
    kept.locale = locale;
    kept.wording = wordingRevision;
    kept.text = text;
    return text;
  }

  const methods = {
    id: 'satellites',

    name: 'Satellites',

    icon: 'satellite_alt',

    source: 'CelesTrak',

    // Positions move every frame in preRender; this interval only refetches
    // the catalog.
    updateInterval: 5 * 60 * 1000,

    getDetectableObjects(options = {}) {
      // Read on every detection paint: one result array and each satellite's
      // own object, so a paint allocates nothing here. The result is valid
      // until the next call.
      const result = (layerState._detectionResult ??= []);
      // Filled in place and its length set after: emptied and pushed again,
      // an array gives up its storage and grows it anew.
      let count = 0;
      if (!parts.rendering._pointsShown()) {
        result.length = 0;
        return result;
      }
      const activeConstellation = layerState._constellationHighlight ?? null;
      // Dense extras are points-only: excluded from the detection overlay.
      // When a GNSS constellation highlight is active, only the tracked craft,
      // live same-constellation siblings, and Spotlight highlights emit
      // detection marks/labels so unrelated background labels/brackets do not
      // compete with the highlighted constellation.
      const eligibleCount = Math.max(
        1,
        layerState._points.size - layerState._denseIds.length,
      );
      const maxCount = Number.isFinite(options.maxCount)
        ? Math.max(1, Math.floor(options.maxCount))
        : eligibleCount;
      const seed = Number.isFinite(options.seed) ? Math.floor(options.seed) : 0;
      const stride = activeConstellation
        ? 1
        : Math.max(1, Math.ceil(eligibleCount / maxCount));
      const start = seed % stride;

      const inFrame = Boolean(getSpotlightState()?.spec?.region?.frame);
      let idx = 0;
      for (const noradId of layerState._points.keys()) {
        let cat = layerState._catalog.get(noradId);
        if (layerState._denseIds.length > 0 && cat?.group === 'dense') continue;
        const isTracked = noradId === layerState._trackedNorad;
        if (activeConstellation && !isTracked) {
          const isSibling =
            cat?.satelliteClass !== 'debris' &&
            cat?.constellation === activeConstellation;
          const isSpotlit = Boolean(
            parts.rendering._isPointSpotlightHighlighted?.(noradId),
          );
          if (!isSibling && !isSpotlit) continue;
        }
        const shouldTake = (idx - start) % stride === 0;
        idx++;
        if (!shouldTake) continue;
        const position = parts.rendering._pointPosition(noradId);
        if (!position) continue;
        // A hidden class is not on screen, so nothing is bracketed on it.
        if (!isTracked && !_classVisible(noradId)) continue;
        // A docked companion sits at the tracked subject's own position, so its
        // mark and label would stack underneath the tracked card. It is listed on
        // that card instead. Only members of the tracked cluster are affected —
        // unrelated nearby satellites are never suppressed.
        if (!isTracked && layerState._dockedCompanions.has(noradId)) continue;
        // Up close a station is its 3D model, and at every altitude docked
        // companions are consolidated onto the station itself: no duplicate
        // detection mark on an untracked docked companion. A tracked docked
        // companion outside Cockpit stays detectable even while the station GLB
        // is visible.
        const stationModel = modelFor(parts, noradId);
        if (
          stationModel?._visualPosition?.() &&
          (!isTracked || stationModel.norad === noradId)
        )
          continue;
        if (!isTracked && _stationSuppresses(noradId)) continue;
        // The Cockpit camera rides a held subject; a bracket on it would sit
        // on the lens.
        if (isTracked && parts.cockpit._cockpitHeld()) continue;
        // Read again: the checks above read other entries.
        cat = layerState._catalog.get(noradId);
        let object = layerState._detectionObjects.get(noradId);
        if (!object) {
          object = new DetectionMark(noradId, cat?.name || `SAT-${noradId}`);
          layerState._detectionObjects.set(noradId, object);
        }
        // Human class ("TELECOM · GPS"), not the raw CelesTrak tag
        // ("GPS-OPS"). The detection canvas composites ABOVE the post-FX
        // chain, so this is how class survives NVG/FLIR once the dot colors
        // are collapsed. Read each time: SATCAT can reclassify a satellite.
        object.klass = _classTextOf(object, noradId, cat);
        object.salience =
          noradId === ISS_NORAD
            ? 3
            : cat?.satelliteClass === 'stations' ||
                (activeConstellation &&
                  cat?.constellation === activeConstellation)
              ? 2
              : 0;
        if (noradId === ISS_NORAD) {
          object.cardSourceId = ISS_OVERLAY_SOURCE_ID;
          object.cardEntryId = String(ISS_NORAD);
        }
        object.position = position;
        object.noradId = noradId;
        object.name = cat?.name || object.id;
        object.group = cat?.group || '';
        object.groups = cat?.groups || null;
        object.satelliteClass = cat?.satelliteClass || '';
        object.constellation = cat?.constellation || '';
        object.category = cat?.category || cat?.satelliteClass || '';
        object.orbitClass = cat?.orbitClass || '';
        object.countryCode = cat?.countryCode || cat?.country || '';
        markLonLat.x = position.x;
        markLonLat.y = position.y;
        markLonLat.z = position.z;
        toLonLatInto(markLonLat, markLonLat);
        object.lon = markLonLat.lon;
        object.lat = markLonLat.lat;
        object.altitudeM =
          (inFrame ? toLonLatH(position)?.height : null) ?? Number.NaN;
        object.skipLabel = isTracked;
        result[count++] = object;
        if (count >= maxCount) break;
      }
      result.length = count;
      return result;
    },

    /**
     * Find a satellite by exact NORAD id (numeric string) or case-insensitive
     * name substring. Position is freshly propagated via SGP4.
     * @param {string|number} query NORAD id or partial name.
     * @returns {{ noradId: number, name: string, position: {x: number, y: number, z: number}, latitude: number, longitude: number, altitudeM: number }|null}
     */
    findByQuery(query) {
      if (
        query === null ||
        query === undefined ||
        !layerState._catalog ||
        layerState._catalog.size === 0
      )
        return null;
      const q = String(query).trim();
      if (!q) return null;

      let noradId = null;
      if (/^\d+$/.test(q) && layerState._catalog.has(Number(q))) {
        noradId = Number(q);
      } else {
        const lower = q.toLowerCase();
        for (const [id, sat] of layerState._catalog) {
          if (sat.name.toLowerCase().includes(lower)) {
            noradId = id;
            break;
          }
        }
      }
      if (noradId === null) return null;

      const sat = layerState._catalog.get(noradId);
      const pos = parts.orbits.propagatePosition(
        sat.satrec,
        new Date(layerState.now()),
      );
      if (!pos) return null;

      return {
        noradId,
        name: sat.name.trim(),
        position: fromDegrees(pos.longitude, pos.latitude, pos.altitude),
        latitude: pos.latitude,
        longitude: pos.longitude,
        altitudeM: pos.altitude,
      };
    },

    /**
     * Get positions of currently rendered satellites from per-point state
     * (no SGP4 re-propagation).
     * @param {number} [maxCount=300] Maximum entries to return.
     * @returns {Array<{ id: number, label: string, position: {x: number, y: number, z: number}, latitude: number, longitude: number, altitudeM: number }>}
     */
    getAllPositions(maxCount = 300) {
      const result = [];
      if (!layerState._points || layerState._points.size === 0) return result;
      const cap =
        Number.isFinite(maxCount) && maxCount > 0 ? Math.floor(maxCount) : 300;

      for (const noradId of layerState._points.keys()) {
        if (result.length >= cap) break;
        const position = parts.rendering._pointPosition(noradId);
        if (!position) continue;
        if (!_classVisible(noradId)) continue;
        // Dense extras are points-only — keep voice/framing lists to the core catalog.
        if (
          layerState._denseIds.length > 0 &&
          layerState._catalog.get(noradId)?.group === 'dense'
        )
          continue;
        const carto = toLonLatH(position);
        if (!carto) continue;
        const sat = layerState._catalog.get(noradId);
        result.push({
          id: noradId,
          label: sat ? sat.name.trim() : String(noradId),
          position,
          latitude: carto.lat,
          longitude: carto.lon,
          altitudeM: carto.height,
        });
      }
      return result;
    },

    /**
     * The shown satellites nearest a position, nearest first, from per-point
     * state (no SGP4 re-propagation): a bounded pass that keeps only the
     * nearest `maxCount`, and reads latitude and longitude for those alone.
     * Dense extras are left out, as in `getAllPositions`.
     * @param {{x: number, y: number, z: number}} center Earth-fixed position.
     * @param {number} [maxCount=8] Most entries to return.
     * @param {{excludeIds?: Array<number|string>,
     *   excludeClasses?: Array<string>}} [options] Satellites, and classes
     *   (e.g. 'debris'), to leave out.
     * @returns {Array<{ id: number, label: string, position: {x: number, y: number, z: number}, latitude: number, longitude: number, altitudeM: number, satelliteClass: string|null, distanceM: number }>}
     */
    getNearestPositions(
      center,
      maxCount = 8,
      { excludeIds = [], excludeClasses = [] } = {},
    ) {
      const nearest = [];
      const cap = Number.isFinite(maxCount) ? Math.floor(maxCount) : 8;
      if (
        cap < 1 ||
        !center ||
        !layerState._points ||
        layerState._points.size === 0
      )
        return nearest;
      const excluded = new Set(excludeIds.map(String));
      const classes = new Set(excludeClasses);
      const dense = layerState._denseIds.length > 0;
      for (const noradId of layerState._points.keys()) {
        const p = pointInto(parts.rendering, noradId, nearAt) ? nearAt : null;
        if (!p || excluded.has(String(noradId))) continue;
        if (!_classVisible(noradId)) continue;
        const sat = layerState._catalog.get(noradId);
        if (dense && sat?.group === 'dense') continue;
        if (classes.size && classes.has(sat?.satelliteClass)) continue;
        const dx = p.x - center.x;
        const dy = p.y - center.y;
        const dz = p.z - center.z;
        const distanceSq = dx * dx + dy * dy + dz * dz;
        if (nearest.length === cap && distanceSq >= nearest[cap - 1].distanceSq)
          continue;
        // Insertion into a short sorted list: no copy or sort of the rest.
        let at = nearest.length;
        while (at > 0 && nearest[at - 1].distanceSq > distanceSq) at -= 1;
        // Its own copy: the next dot is read into `nearAt`.
        nearest.splice(at, 0, {
          noradId,
          p: vec(p.x, p.y, p.z),
          distanceSq,
        });
        if (nearest.length > cap) nearest.pop();
      }
      const result = [];
      for (const { noradId, p, distanceSq } of nearest) {
        const geo = toLonLatH(p);
        if (!geo) continue;
        // Its entry read again: one kept from the pass would be stale.
        const sat = layerState._catalog.get(noradId);
        result.push({
          id: noradId,
          label: sat ? sat.name.trim() : String(noradId),
          position: { x: p.x, y: p.y, z: p.z },
          latitude: geo.lat,
          longitude: geo.lon,
          altitudeM: geo.height,
          satelliteClass: sat?.satelliteClass ?? null,
          distanceM: Math.sqrt(distanceSq),
        });
      }
      return result;
    },

    /**
     * The keys the LIVE section matches streams by for the tracked
     * satellite: a station is `station:<key>` (`station:iss`,
     * `station:tiangong`) whichever of its entries is tracked (the station,
     * a module, a docked vehicle).
     * @returns {string[]}
     */
    getLiveSubjectKeys() {
      const station = trackedStation(layerState, parts);
      return station ? [`station:${station.key}`] : [];
    },

    /**
     * Select a satellite by NORAD id as a click on its dot does: selected
     * with its orbit and card, centred once, not followed
     * (src/data/clickSelect.js).
     * @param {string|number} noradId NORAD catalog number.
     * @param {{origin?: string, center?: boolean}} [options] `center: false`
     *   selects it and leaves the camera to the caller (a pick from a list
     *   frames it).
     * @returns {boolean} True if the satellite was selected.
     */
    pickById(noradId, { origin = 'user', center = true } = {}) {
      const id = Number(noradId);
      if (
        !Number.isFinite(id) ||
        !layerState._viewer ||
        !layerState._catalog.has(id) ||
        !layerState._points.has(id)
      )
        return false;
      parts.tracking._cancelPendingTrackingRestore();
      if (layerState._trackedNorad === id) {
        if (center && !parts.tracking._trackedIsFollowed())
          parts.tracking._centerTracked();
        return true;
      }
      parts.tracking._trackSatellite(id, { origin, follow: false, center });
      return layerState._trackedNorad === id;
    },

    /**
     * Track a satellite by NORAD id (camera follow + orbit path + highlight),
     * same path as clicking its point.
     * @param {string|number} noradId NORAD catalog number.
     * @returns {boolean} True if tracking started.
     */
    trackById(noradId, { origin = 'programmatic' } = {}) {
      const id = Number(noradId);
      if (
        !Number.isFinite(id) ||
        !layerState._viewer ||
        !layerState._catalog.has(id) ||
        !layerState._points.has(id)
      )
        return false;
      parts.tracking._cancelPendingTrackingRestore();
      parts.tracking._trackSatellite(id, { origin });
      return layerState._trackedNorad === id;
    },

    /**
     * Resolve a shared Follow target only after the applicable CelesTrak
     * catalog has settled. A partial catalog can prove presence, never absence.
     */
    async resolveTrackingRestoreTarget(
      noradId,
      { signal = null, origin = 'share-restore' } = {},
    ) {
      if (signal?.aborted)
        return {
          status: 'cancelled',
          reason: String(signal.reason || 'aborted'),
        };
      const id = parts.tracking._normalizeTrackedNorad(noradId);
      if (id === null) return { status: 'missing', reason: 'invalid-target' };
      const outcome = layerState._lastTrackingRefreshOutcome;
      const found = () =>
        layerState._catalog.has(id) && layerState._points.has(id);
      const follow = () => {
        if (signal?.aborted)
          return {
            status: 'cancelled',
            reason: String(signal.reason || 'aborted'),
          };
        return this.trackById(id, { origin })
          ? { status: 'found', refreshEpoch: outcome.epoch }
          : {
              status: 'source-unavailable',
              reason: 'target-not-renderable',
              refreshEpoch: outcome.epoch,
            };
      };

      if (found()) return follow();
      if (outcome.status !== 'accepted' && outcome.status !== 'partial') {
        return {
          status: 'source-unavailable',
          reason: 'CelesTrak catalog unavailable',
          refreshEpoch: outcome.epoch,
        };
      }

      if (layerState._params.catalog === 'dense') {
        const dense = await (layerState._denseLoadPromise ||
          Promise.resolve({ status: 'source-unavailable' }));
        if (signal?.aborted)
          return {
            status: 'cancelled',
            reason: String(signal.reason || 'aborted'),
          };
        if (layerState._lastTrackingRefreshOutcome.epoch !== outcome.epoch) {
          return { status: 'superseded', reason: 'newer-catalog-refresh' };
        }
        if (found()) return follow();
        if (dense?.status !== 'ready') {
          return {
            status: 'source-unavailable',
            reason: dense?.reason || 'dense catalog unavailable',
            refreshEpoch: outcome.epoch,
          };
        }
      }

      if (outcome.status === 'partial') {
        return {
          status: 'source-unavailable',
          // Only the amateur observers' group missing is not a CelesTrak outage.
          reason: outcome.failedGroups.every((group) => group === 'classified')
            ? `partial catalog (${AMATEUR_TRACKING_SOURCE} unavailable) cannot prove absence`
            : 'partial CelesTrak catalog cannot prove absence',
          refreshEpoch: outcome.epoch,
          failedGroups: [...outcome.failedGroups],
        };
      }
      return {
        status: 'missing',
        reason: 'target-absent-from-catalog',
        refreshEpoch: outcome.epoch,
      };
    },

    /**
     * Stop tracking the currently tracked satellite (no-op if none). With
     * `globeView` (a person letting go of it), a camera that was following
     * it flies to the globe view over its ground point.
     * @param {{origin?: string, globeView?: boolean}} [options]
     * @returns {boolean} Always true.
     */
    stopTracking({ origin = 'programmatic', globeView = false } = {}) {
      parts.tracking._cancelPendingTrackingRestore();
      parts.tracking._clearTracking(false, { origin, globeView });
      return true;
    },

    /**
     * Release follow-camera ownership without clearing the selected satellite,
     * its orbit path, or its Context subject.
     * @returns {boolean} Whether a satellite remains selected.
     */
    releaseCameraOwnership() {
      return parts.tracking._releaseCameraOwnership();
    },

    cancelPendingTrackingRestore() {
      parts.tracking._cancelPendingTrackingRestore();
    },

    /**
     * Get info about the currently tracked satellite.
     * @returns {{ noradId: number, name: string, latitude: number, longitude: number, altitudeM: number, groundTrackDeg: ?number }|null}
     */
    getTrackedInfo() {
      if (
        layerState._trackedNorad === null ||
        !layerState._catalog.has(layerState._trackedNorad)
      )
        return null;
      const trackedNorad = layerState._trackedNorad;
      // Per-frame cache (WS-D2) — same epoch as the dot/label/camera this frame.
      const pos = parts.tracking._getTrackedFramePosition();
      if (!pos) return null;
      // Read after the frame's sample, which reads the catalog itself.
      const sat = layerState._catalog.get(trackedNorad);
      return {
        noradId: layerState._trackedNorad,
        name: sat.name.trim(),
        latitude: pos.latitude,
        longitude: pos.longitude,
        altitudeM: pos.altitude,
        // Degrees clockwise from north, or null (orbits.js).
        groundTrackDeg: pos.groundTrackDeg ?? null,
      };
    },

    /**
     * Runtime params (DataLayerManager.setLayerParams path).
     * catalog: 'core' (default, about 1,300 satellites from the CelesTrak
     * groups) | 'dense' (adds the Starlink shell as points-only extras on a
     * relaxed propagation budget). classes: which of the seven classes show
     * (src/layers/satellites/classes.js); Starlink's toggle is the dense catalog.
     * @param {{ catalog?: 'core'|'dense', classes?: Record<string, boolean>, showPoints?: boolean, showOrbits?: boolean, selectedSatTrackingId?: number|null }} [params]
     */
    setParams(params = {}, { origin = 'programmatic' } = {}) {
      if (
        isExplicitLayerStateOrigin(origin) &&
        !Object.hasOwn(params, 'selectedSatTrackingId')
      ) {
        parts.tracking._cancelPendingTrackingRestore();
      }
      let catalog = params.catalog;
      if (catalog !== undefined && catalog !== 'core' && catalog !== 'dense')
        return false;
      // A saved or shared choice arrives as class letters (layerState.js).
      const requestedClasses =
        typeof params.classes === 'string'
          ? decodeSatelliteClassMask(params.classes)
          : params.classes;
      if (params.classes !== undefined) {
        if (!requestedClasses || typeof requestedClasses !== 'object')
          return false;
        // Starlink's toggle is the dense catalog: its points load on demand.
        if (
          typeof requestedClasses.starlink === 'boolean' &&
          catalog === undefined
        )
          catalog = requestedClasses.starlink ? 'dense' : 'core';
        layerState._params.classes = mergeClassVisibility(
          requestedClasses,
          _classes(),
        );
      }
      const catalogChanged = satelliteCatalogModeChanged(
        layerState._params.catalog,
        catalog,
      );
      if (catalogChanged) {
        layerState._params.catalog = catalog;
      }
      if (params.showPoints !== undefined) {
        layerState._params.showPoints = params.showPoints !== false;
        parts.rendering._setPointsShown(
          satelliteVisualsVisible(
            layerState._enabled,
            layerState._params.showPoints,
          ),
        );
      }
      if (params.showOrbits !== undefined) {
        layerState._params.showOrbits = params.showOrbits !== false;
        for (const noradId of layerState._orbitPaths.keys())
          parts.rendering._setOrbitPathShown(
            noradId,
            satelliteVisualsVisible(
              layerState._enabled,
              layerState._params.showOrbits,
            ),
          );
        parts.labels._syncIssOverlay();
      }
      if (catalogChanged && catalog === 'dense') {
        layerState._denseLoadPromise = parts.catalog._loadDenseCatalog();
      } else if (catalog === 'core') {
        if (catalogChanged) {
          if (layerState._denseStatus === 'ready')
            layerState._countCompletedAt = Date.now();
          parts.catalog._removeDenseCatalog();
        }
        // Any explicit request for core clears the error, even when the mode did
        // NOT change: a failed dense load already reverted the param to core, so
        // a Space Missions restore of an already-core snapshot would otherwise
        // leave the user with a failure warning they never caused.
        layerState._denseStatus = 'idle';
        layerState._denseError = null;
        layerState._denseFallback = false;
      }
      if (catalogChanged)
        console.log(`[Data:Satellites] Catalog mode: ${catalog}`);
      if (params.classes !== undefined || catalogChanged) {
        layerState._params.classes = {
          ..._classes(),
          starlink: layerState._params.catalog === 'dense',
        };
        _applyClassVisibility();
      }
      if (Object.hasOwn(params, 'selectedSatTrackingId')) {
        const requested = parts.tracking._normalizeTrackedNorad(
          params.selectedSatTrackingId,
        );
        if (requested === layerState._trackedNorad) {
          layerState._pendingTrackingRestore = null;
        } else if (requested === null) {
          parts.tracking._cancelPendingTrackingRestore();
          if (layerState._trackedNorad !== null)
            parts.tracking._clearTracking(false, { origin });
        } else {
          const generation = ++layerState._trackingIntentGeneration;
          layerState._pendingTrackingRestore = {
            id: requested,
            generation,
            origin,
          };
          if (layerState._trackedNorad !== null)
            parts.tracking._clearTracking(false, { origin });
          parts.tracking._applyPendingTrackingRestore();
        }
      }
      return true;
    },

    /** @returns {{ catalog: string }} Current runtime params. */
    getParams() {
      return {
        catalog: layerState._params.catalog,
        showPoints: layerState._params.showPoints,
        showOrbits: layerState._params.showOrbits,
        classes: { ..._classes() },
        selectedSatTrackingId: layerState._trackedNorad,
      };
    },

    /**
     * Layer-row sub-controls (DataLayerManager row-controls contract): one
     * toggle chip per satellite class (src/layers/satellites/classes.js). A
     * class that is on carries its point colour (`swatch`) and, once any of
     * it is loaded, its count, so the point colours are learnable; a class
     * that is off carries only its name.
     *
     * Chips are stateless — each declares the params to apply and the manager
     * owns the write, so the Space Missions snapshot/restore path (which drives
     * the same `catalog` param) stays the single source of truth and a chip
     * always renders whatever the layer actually has.
     *
     * STARLINK is the dense catalog (chip id `catalog`) and reports the dense
     * LOAD state, not the param: the param flips synchronously while the shell
     * takes seconds to arrive and frequently 502s, so ACTIVE means "Starlink
     * points are on screen" and nothing less. The class tally is cached
     * against the catalog revision. While SATCAT is stale or unavailable the
     * info line says the classes may lag (see `classEvidenceNotice`).
     * @returns {{ chips: Array<object>, info: string, infoTitle: string }}
     *   Row controls.
     */
    getRowControls() {
      // With its points hidden nothing is rendered, so a count would describe
      // an empty sky. Surrender the row rather than lie about it.
      if (!layerState._params.showPoints) return { chips: [] };

      const classes = _classes();
      const counts = _classTally();
      const chips = SATELLITE_CLASS_IDS.map((id) => {
        const chip =
          id === 'starlink'
            ? _starlinkChip()
            : {
                id: `class-${id}`,
                label: SATELLITE_CLASS_CHIP[id](),
                active: classes[id] === true,
                state: classes[id] === true ? 'active' : 'idle',
                title: t(SATELLITE_CLASS_DISPLAY[id].blurb),
                params: { classes: { [id]: classes[id] !== true } },
              };
        // The colour key and count ride on a class that is on; an off
        // class is its name alone.
        if (!chip.active) return chip;
        chip.swatch = SATELLITE_CLASS_DISPLAY[id].color;
        if (counts[id] > 0) chip.count = counts[id];
        return chip;
      });
      return { chips, ...classEvidenceNotice() };
    },

    getStats() {
      const stale = Boolean(layerState._coreStale || layerState._denseStale);
      const partial = (Number(layerState._partialFailedCount) || 0) > 0;
      const unreachable = layerState._lastError === 'CelesTrak unreachable';
      const degraded =
        !unreachable && (partial || Boolean(layerState._lastError));
      const countPending =
        layerState._coreCountIncomplete ||
        layerState._denseFallback ||
        (layerState._params.catalog === 'dense' &&
          layerState._denseStatus !== 'ready');
      return {
        count: layerState._count,
        ...(countPending && { countPending: true }),
        // Completion time orders complete catalogs across tabs (dense loads and
        // Starlink removal can finish after another tab's core poll).
        countCompletedAt: layerState._countCompletedAt,
        // Core keeps its original load time after Starlink is removed, so age
        // and expiry still measure from the core load.
        countLoadedAt:
          layerState._params.catalog === 'core'
            ? layerState._lastUpdate
            : layerState._countCompletedAt,
        lastUpdate: layerState._lastUpdate,
        stale,
        // A copy the proxy served past its life carries no time of its own,
        // and lastUpdate is when it arrived: its age is unknown (Cached).
        ...(stale && { dataAt: null }),
        degraded,
        status: unreachable
          ? 'unavailable'
          : degraded
            ? 'degraded'
            : stale
              ? 'stale'
              : 'nominal',
        error: unreachable ? layerState._lastError : null,
        // SATCAT refines the classes; when it is stale or unavailable the
        // classes rest on UCS, names and groups alone.
        classEvidence: layerState._satcatState,
        // Nearby's records come later from the positions worker; this moves
        // when they arrive (records.js getNearbyRecords).
        nearbyRevision: layerState._nearbyRevision,
      };
    },
  };

  return {
    _pointStyleFor,
    _notifyRowControls,
    _classVisible,
    _spotlightRecord,
    _pointVisible,
    _applyClassVisibility,
    satelliteVisualsVisible,
    satelliteCatalogModeChanged,
    methods,
  };
}
