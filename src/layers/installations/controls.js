import { installationFeedback } from '../../data/installationFeedback.js';
import {
  installationClassLabel,
  installationDisplayName,
} from './classLabel.js';
import { upperFirst } from '../../data/sentenceCase.js';
import {
  LAYER_ID,
  COLOR_BY_CLASS,
  DISTANCE_PREFILTER_MARGIN_M,
  ANCHOR_REFRESH_M,
} from './policy.js';
import { getLocale, t } from '../../i18n/index.js';
import { fromDegrees, toCartographicRadians } from '../../geo/ellipsoid.js';
import { surfaceDistance } from '../../geo/geodesic.js';
import { toDegrees, toRadians } from '../../geo/vector.js';
import { cameraOf } from '../../render/rendererOf.js';
import { analystRecordLimit } from '../../data/analystRecordLimit.js';
import { militaryOsmKey } from '../../data/militaryNames.js';
import { rememberedKey } from './ingestion.js';
import { approximateSurfaceDistanceM } from './model.js';

/** The type the map label shows (BASE, AIRFIELD) as a card reads it: Base. */
const typeLabel = (klass) =>
  upperFirst(installationClassLabel(klass).toLocaleLowerCase(getLocale()));

/** The classes the mapped data has; `places_candidate` comes only of a search. */
const SWATCH_CLASSES = ['airfield', 'naval_base', 'range', 'military_land'];

export function createControls({
  state: layerState,
  services,
  parts,
  source,
  overlayHost,
  presentation = null,
}) {
  async function searchNearbyFromRow() {
    if (
      layerState.nearbySearchBusy ||
      !layerState.enabled ||
      layerState.contextAnchor
    )
      return;
    layerState.nearbySearchBusy = true;
    layerState.panel?.invalidate();
    try {
      await methods.searchNearby();
    } catch (error) {
      console.warn('[Installations] nearby search failed:', error);
    } finally {
      layerState.nearbySearchBusy = false;
      layerState.panel?.invalidate();
    }
  }

  /** The shared row for analyst queries and remembered lists. */
  const analystRow = (record) => ({
    id: record.id || record.name,
    name: record.name || null,
    class: record.class || null,
    installationType: typeLabel(record.class),
    kind: record.kind || null,
    lat: record.latitude,
    lon: record.longitude,
    originalName: record.originalName ?? null,
    ...(record.localNames && { localNames: record.localNames }),
  });

  const detectResult = [];
  const detectPool = [];

  const methods = {
    id: LAYER_ID,

    name: 'Mapped Installations',

    icon: 'fort',

    /** The row's swatch: presentation accent when set, else mapped classes. */
    getMapSwatch: () =>
      presentation?.badgeAccent
        ? [{ color: presentation.badgeAccent }]
        : SWATCH_CLASSES.map((klass) => ({
            color: COLOR_BY_CLASS[klass],
            label: typeLabel(klass),
          })),

    source: 'OpenStreetMap + optional Google Maps Places',

    updateInterval: 0,

    visitNamedMarkers(visitor) {
      parts.namedMarkers.visit(visitor);
    },

    /** Whether `id` is the site selected on the map. */
    isSelected(id) {
      return Boolean(id) && layerState.selectedId === String(id);
    },

    /**
     * Let the map's selected site go, as closing its Context card does. With
     * an `id`, only when that site is the selected one.
     * @param {string} [id]
     * @returns {boolean} Whether a selection was cleared.
     */
    clearSelection(id) {
      if (id != null && layerState.selectedId !== String(id)) return false;
      return parts.selection?.clearSelection() ?? false;
    },

    /** Request a one-shot Google Maps Places search around the current map view. */
    searchNearby() {
      if (!layerState.enabled || layerState.contextAnchor) return;
      return parts.ingestion.loadInstallations({ searchPlaces: true });
    },

    /**
     * The Data Layers row offers the one-shot nearby search while the layer
     * is on. One search runs at a time; the row repaints when it settles.
     */
    getRowControls() {
      if (!layerState.enabled) return null;
      return {
        chips: [
          {
            id: 'search-nearby',
            label: t('Search nearby sites'),
            title: t('Search for mapped sites around the current view'),
            icon: 'travel_explore',
            action: true,
            disabled: Boolean(
              layerState.nearbySearchBusy || layerState.contextAnchor,
            ),
            onClick: () => void searchNearbyFromRow(),
          },
        ],
      };
    },

    /**
     * Load sites around a Contacts subject instead of the camera viewport.
     *
     * A follow or Cockpit camera moves every frame, so `moveEnd` never fires and
     * its view rectangle often reaches the horizon; a subject window is the
     * only area that answers "what is near this contact". The window moves
     * only after the subject travels ANCHOR_REFRESH_M, and cached tiles make
     * that cheap. Passing null returns the layer to viewport loading.
     * @param {{x:number, y:number, z:number}|{latitude:number, longitude:number}|null} position
     *   Subject position.
     * @returns {boolean} Whether a new load was scheduled.
     */
    setContextAnchor(position) {
      let next = null;
      if (position) {
        if (
          Number.isFinite(position.latitude) &&
          Number.isFinite(position.longitude)
        )
          next = { latitude: position.latitude, longitude: position.longitude };
        else {
          const carto = toCartographicRadians(position);
          if (carto)
            next = {
              latitude: toDegrees(carto.lat),
              longitude: toDegrees(carto.lon),
            };
        }
      }
      // Keep the live centre even when the coarse fetch anchor has not moved.
      layerState.contextPosition = next
        ? fromDegrees(next.longitude, next.latitude)
        : null;
      const previous = layerState.contextAnchor;
      if (!next) {
        if (!previous) return false;
        layerState.contextAnchor = null;
        layerState.panel?.invalidate();
        parts.viewport.scheduleLoad();
        return true;
      }
      if (
        previous &&
        approximateSurfaceDistanceM(
          toRadians(previous.latitude),
          toRadians(previous.longitude),
          next.latitude,
          next.longitude,
        ) < ANCHOR_REFRESH_M
      )
        return false;
      layerState.contextAnchor = next;
      if (!previous) layerState.panel?.invalidate();
      parts.viewport.scheduleLoad();
      return true;
    },

    getNearby(center, rangeM, maxCount = 50) {
      if (!center) return [];
      const range = Number.isFinite(rangeM) ? rangeM : Infinity;
      const centerCartographic = toCartographicRadians(center);
      if (!centerCartographic) return [];
      const nearby = [];
      const approximateLimit = Number.isFinite(range)
        ? range * 1.03 + DISTANCE_PREFILTER_MARGIN_M
        : Infinity;
      for (const record of layerState.records) {
        if (record.kind !== 'installation') continue;
        if (
          approximateSurfaceDistanceM(
            centerCartographic.lat,
            centerCartographic.lon,
            record.latitude,
            record.longitude,
          ) > approximateLimit
        )
          continue;
        // The awareness disk is projected onto the ground. Confirm candidates
        // with an exact ellipsoidal surface distance.
        const distanceM = surfaceDistance(centerCartographic, {
          lon: toRadians(record.longitude),
          lat: toRadians(record.latitude),
        });
        if (!Number.isFinite(distanceM) || distanceM > range) continue;
        nearby.push({
          ...record,
          position: fromDegrees(
            record.longitude,
            record.latitude,
            parts.rendering.installationSurfaceHeightM(record),
          ),
          distanceM,
        });
      }
      nearby.sort((a, b) => a.distanceM - b.distanceM);
      return nearby.slice(
        0,
        analystRecordLimit(maxCount, { fallback: 50, min: 1 }),
      );
    },

    /**
     * A loaded mapped installation by id, as `getNearby` returns it (with its
     * drawn `position`), or null while the layer is off or the id is not
     * loaded. Read-only: nothing is selected.
     * @param {string} id Source-backed installation id.
     * @returns {object|null}
     */
    getById(id) {
      if (!layerState.enabled || id === null || id === undefined) return null;
      const record = layerState.recordById.get(String(id));
      if (!record || record.kind !== 'installation') return null;
      return {
        ...record,
        installationType: typeLabel(record.class),
        position: fromDegrees(
          record.longitude,
          record.latitude,
          parts.rendering.installationSurfaceHeightM(record),
        ),
      };
    },

    /**
     * A mapped installation's outline for its card: its footprint polygons;
     * null for one without a footprint or not loaded.
     * @param {{id: string}} record An analyst record.
     * @returns {{area: Array, at: null} | null}
     */
    contextOutline(record) {
      const site = layerState.recordById?.get(String(record?.id));
      const area =
        site?.footprints ||
        (site?.footprint?.length ? [[site.footprint]] : null);
      return area?.length ? { area, at: null } : null;
    },

    /**
     * The mapped installation a query port's pick landed on: a site's dot,
     * outline or fill, or a named marker, each naming its installation in
     * its `meta`, as this layer's own click selection reads them. Null for
     * anything else.
     * @param {object|null|undefined} hit A query port `Hit`.
     * @returns {object|null} As {@link getById}.
     */
    findByPick(hit) {
      const id =
        hit?.set === parts.namedMarkers?.setId ||
        parts.rendering.ownsSet(hit?.set)
          ? hit.meta?.installationId
          : null;
      return id ? methods.getById(id) : null;
    },

    /**
     * The mapped installation whose label box the shared overlay paints at a
     * canvas position: what a click lands on from far out, where the dot is
     * 7 px. Another layer's card or label that takes clicks there wins, so
     * this answers null. The dot, outline and fill themselves are query port
     * hits, read with {@link findByPick}. Null for anything else.
     * @param {{x: number, y: number}|null|undefined} position Canvas CSS px.
     * @returns {object|null} As {@link getById}.
     */
    findAt(position) {
      if (!Number.isFinite(position?.x) || !Number.isFinite(position?.y))
        return null;
      let top = null;
      try {
        top = overlayHost?.hitTest?.(position.x, position.y) ?? null;
      } catch {
        top = null;
      }
      if (top) return null;
      const id = parts.namedMarkers?.labelAt?.(position) ?? null;
      return id ? methods.getById(id) : null;
    },

    /**
     * Find a loaded mapped installation by its exact id or OSM element key
     * (reconciling bundled `osm:military:r123`, Overpass `osm:relation:123`,
     * and merged `aliasIds` / `namedMembers`). Never matches by free-text name.
     * @param {string} query Source-backed id or OSM element key.
     * @returns {object|null}
     */
    findByQuery(query) {
      if (!layerState.enabled || query === null || query === undefined)
        return null;
      const needle = String(query).trim();
      if (!needle) return null;
      const direct = layerState.recordById?.get(needle);
      if (direct && direct.kind === 'installation') return direct;
      const wantedKey = rememberedKey(needle);
      if (!wantedKey) return null;
      for (const record of layerState.records || []) {
        if (record.kind !== 'installation') continue;
        if (
          rememberedKey(record.id) === wantedKey ||
          record.osmKey === wantedKey ||
          (record.aliasIds || []).some(
            (alias) => rememberedKey(alias) === wantedKey,
          ) ||
          (record.namedMembers || []).some(
            (member) =>
              member?.osmKey === wantedKey ||
              rememberedKey(member?.id) === wantedKey,
          ) ||
          (record.sources || []).some(
            (src) =>
              src?.id === wantedKey || militaryOsmKey(src?.id) === wantedKey,
          )
        )
          return record;
      }
      return null;
    },

    /**
     * Select a mapped installation on the map without moving the camera.
     * @param {string} id Source-backed installation id.
     * @returns {boolean} True when the installation was selected.
     */
    selectById(id) {
      const record =
        layerState.recordById?.get(String(id)) || methods.findByQuery(id);
      if (!record || !layerState.sets) return false;
      return parts.selection.selectRecord(record.id);
    },

    /**
     * Pick a loaded mapped installation by id (for entity lookup and Context
     * row selection), selecting its draped footprint and optionally framing it.
     * @param {string} id Source-backed installation id or OSM key.
     * @param {{origin?: string, center?: boolean}} [options]
     * @returns {boolean}
     */
    pickById(id, { center = true } = {}) {
      if (!layerState.enabled) return false;
      const record =
        layerState.recordById?.get(String(id)) || methods.findByQuery(id);
      if (!record) return false;
      return center === false
        ? methods.selectById(record.id)
        : methods.focusById(record.id);
    },

    /**
     * Select and frame a mapped installation from another contextual UI.
     * @param {string} id Source-backed installation id.
     * @returns {boolean} True when an available installation was focused.
     */
    focusById(id) {
      const record = layerState.recordById.get(String(id));
      if (!record || !layerState.viewer) return false;
      // No camera flight without a real selection: a flight plus a stale subject
      // reads as success to Context navigation and strands NEXT on this item.
      if (!parts.selection.selectRecord(record.id)) return false;
      const fly = () => {
        if (!layerState.enabled || !layerState.viewer) return;
        cameraOf(layerState.viewer).flyToBounds(
          {
            center: fromDegrees(
              record.longitude,
              record.latitude,
              parts.rendering.installationSurfaceHeightM(record),
            ),
            radius: 18000,
          },
          { durationS: 1.4, easing: 'cubicInOut' },
        );
      };
      if (parts.namedMarkers?.attachHandoff) {
        parts.namedMarkers.attachHandoff(record.id, fly);
      } else {
        fly();
      }
      return true;
    },

    /** Installations loaded earlier this session, as getAnalystRecords gives them. */
    getSeenRecords() {
      if (
        !layerState.enabled ||
        !layerState.seen ||
        layerState.seenRevision !== source.revision
      )
        return [];
      const result = [];
      for (const record of layerState.seen.values())
        if (
          Number.isFinite(record.latitude) &&
          Number.isFinite(record.longitude)
        )
          result.push(analystRow(record));
      return result;
    },

    /**
     * Snapshot loaded mapped installations as plain JSON-safe records for the analyst
     * query engine. On demand only (once per spoken query); [] while the
     * layer is off.
     * @param {number} [maxCount=Infinity] Most records to return.
     * @returns {Array<Object>} {id, name, class, kind, lat, lon, originalName}, and a mapped
     *   site's `localNames` for its card.
     */
    getAnalystRecords(maxCount = Infinity) {
      if (!layerState.enabled) return [];
      const result = [];
      for (const record of layerState.records || []) {
        if (result.length >= maxCount) break;
        if (
          !Number.isFinite(record.latitude) ||
          !Number.isFinite(record.longitude)
        )
          continue;
        result.push(analystRow(record));
      }
      return result;
    },

    /**
     * Detection-overlay seam: exposes visible named installations as pooled
     * site fixtures (`type: 'SITE'`, `tier: 'site'`) coordinated with
     * `military-installations` overlay cards so brackets never double-label.
     * @param {{maxCount?: number}} [options]
     * @returns {Array<object>}
     */
    getDetectableObjects(options = {}) {
      detectResult.length = 0;
      if (!layerState.enabled || !parts.namedMarkers?.visit) {
        return detectResult;
      }
      const maxCount = Number.isFinite(options.maxCount)
        ? Math.max(1, Math.floor(options.maxCount))
        : 400;
      parts.namedMarkers.visit((recordId, point) => {
        if (detectResult.length >= maxCount) return;
        if (!point?.position || point.show === false) return;
        // From a wide view only the sites the eye's altitude leaves a callout
        // are detected (ambientLabelCapFor); the rest stay dots. The selected
        // site is always detected: its bracket takes the overlay's card.
        if (point.ambientLabel === false && recordId !== layerState.selectedId)
          return;
        const record = layerState.recordById.get(recordId);
        const shortName = record
          ? installationDisplayName(record)
          : String(recordId);
        const metric = record?.class
          ? installationClassLabel(record.class)
          : '';
        const slot = detectResult.length;
        let obj = detectPool[slot];
        if (!obj) {
          obj = {
            sourceId: '',
            position: null,
            id: '',
            metric: '',
            type: 'SITE',
            tier: 'site',
            cardSourceId: LAYER_ID,
            cardEntryId: '',
            skipLabel: false,
          };
          detectPool[slot] = obj;
        }
        obj.sourceId = String(recordId);
        obj.position = point.position;
        obj.id = shortName;
        obj.metric = metric;
        obj.type = 'SITE';
        obj.tier = 'site';
        obj.cardSourceId = LAYER_ID;
        obj.cardEntryId = String(recordId);
        obj.skipLabel = recordId === layerState.selectedId;
        detectResult.push(obj);
      });
      return detectResult;
    },

    getStats() {
      const namedMarkers = parts.namedMarkers?.stats();
      const subjectWindow =
        layerState.coverage?.kind === 'subject' &&
        layerState.contextPosition &&
        Number.isFinite(layerState.coverage.radiusM);
      const mappedCount = subjectWindow
        ? methods.getNearby(
            layerState.contextPosition,
            layerState.coverage.radiusM,
            layerState.records.length || 1,
          ).length
        : layerState.wide && namedMarkers
          ? namedMarkers.pointsOnScreen
          : layerState.records.filter(
              (record) => record.kind === 'installation',
            ).length;
      return {
        count:
          subjectWindow || layerState.wide
            ? mappedCount
            : layerState.records.length,
        namedInView: layerState.namedInView || 0,
        wide: Boolean(layerState.wide),
        ...namedMarkers,
        lastUpdate: layerState.lastUpdate,
        stale: layerState.stale,
        saturated: layerState.saturated,
        error: layerState.error,
        status: layerState.status,
        loading: layerState.loading,
        retryAt: layerState.retryAt,
        retrying: layerState.loading && Boolean(layerState.failureReason),
        failureReason: layerState.failureReason,
        // English: the analyst reads it as is; displays translate it.
        statusMessage: installationFeedback({
          ...layerState,
          count: layerState.lastUpdate ? mappedCount : undefined,
          retrying: layerState.loading && Boolean(layerState.failureReason),
        }),
        loadingLabel: layerState.loading
          ? t('loading mapped installation context')
          : '',
        coverage: layerState.coverage,
        coverageLabel:
          layerState.coverage?.kind === 'subject'
            ? `WITHIN ${Math.round(layerState.coverage.radiusM / 1000)} KM`
            : 'CURRENT VIEWPORT ONLY',
      };
    },
  };

  return { methods };
}
