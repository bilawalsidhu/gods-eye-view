import {
  CONTEXT_AREA,
  CONTEXT_LINES,
  contextLine,
} from '../../data/contextGeometry.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { drawOf } from '../../render/rendererOf.js';
import { cssColor, withAlpha } from '../../render/color.js';
import { inputFor as defaultInputFor } from '../../input/dispatcher.js';
import { SELECTED_CARD_SOURCE_OPTIONS } from '../../overlays/worldOverlayTokens.js';
import { clampOpacity, dimColor } from '../sceneOpacity.js';
import { msg, t } from '../../i18n/index.js';
import { isTrackingSelectionGesture } from '../../data/trackingClickGesture.js';
import {
  DRONE_AIRSPACE_OVERLAY_SOURCE_ID,
  droneAirspaceAnchorDegrees,
  buildDroneAirspaceCard,
  droneAirspaceAccent,
} from './cards.js';
import { analystRecordLimit } from '../../data/analystRecordLimit.js';
import { fnv1a } from '../../data/fnv1a.js';
export { normalizeDroneAirspaceSnapshot } from './records.js';
export { createDroneAirspaceSource } from './source.js';
export * from './cards.js';

/** Fill/line colour for a zone by TYPE_CODE, as a renderer colour `[r, g, b, a]`. */
function droneAirspaceColor(typeCode) {
  return cssColor(droneAirspaceAccent(typeCode));
}

const ringDegrees = (ring) => ring.map(([lon, lat]) => ({ lon, lat }));

/**
 * The draw sets the zones are drawn in start with this; each layer has its
 * own (`drone-airspace:1:fills`, …), so several can share a renderer. Picks
 * name them as `Hit.set`.
 */
const DRONE_AIRSPACE_SET_PREFIX = 'drone-airspace';
let instances = 0;

/**
 * FNV-1a over a zone's rings: a short, deterministic fingerprint so a
 * boundary change with unchanged attributes still alters the refresh signature.
 */
function geometryHash(polygons) {
  return fnv1a(JSON.stringify(polygons)).toString(36);
}

const PICK_PREFIX = 'drone-airspace:';

/**
 * Own one drone-restriction display, its refresh lifecycle, and click selection.
 *
 * Each zone polygon is a ground-clamped fill in one renderer draw set and
 * its boundary a draped line in another (`drawOf(viewer)`), made at `init`.
 * Given a Cesium viewer with no renderer bound, the
 * caller loads the package's `./render/cesium/unbound` export first.
 */
export function createDroneAirspaceLayer({
  source,
  overlayHost = null,
  inputFor = defaultInputFor,
  picking = null,
  openContextCard = null,
} = {}) {
  if (typeof source?.getSnapshot !== 'function')
    throw new TypeError('Drone airspace requires a snapshot source');
  let _viewer = null;
  let _request = null;
  let _snapshotSignature = null;
  let _fills = null;
  let _lines = null;
  let _setIds = new Set();
  let _count = 0;
  let _lastUpdate = null;
  let _lastError = null;
  let _stale = false;
  let _enabled = false;
  let _clickSubscription = null;
  // The layer-panel opacity slider; kept across disable and re-init.
  let _opacity = 1;
  // The fills and outlines as the layer draws them, before the slider dims
  // them; the drawn ones are these at `_opacity`.
  let _fillItems = [];
  let _lineItems = [];
  let _selectedId = null;
  let _selectedCardId = null;
  /** @type {Map<string, {stableId: string, anchor: {lon: number, lat: number}}>} */
  const _rowById = new Map();

  const canSelect = () => overlayHost && inputFor && picking;

  function publishSelectedCard() {
    if (!canSelect()) return;
    const row = _selectedId ? _rowById.get(_selectedId) : null;
    if (!row) {
      _selectedId = null;
      _selectedCardId = null;
      overlayHost.setEntries(
        DRONE_AIRSPACE_OVERLAY_SOURCE_ID,
        [],
        SELECTED_CARD_SOURCE_OPTIONS,
      );
      return;
    }
    const card = {
      ...buildDroneAirspaceCard(row),
      position: fromDegrees(row.anchor.lon, row.anchor.lat),
    };
    _selectedCardId = card.id;
    overlayHost.setEntries(
      DRONE_AIRSPACE_OVERLAY_SOURCE_ID,
      [card],
      SELECTED_CARD_SOURCE_OPTIONS,
    );
  }

  /**
   * The zone a click's draw hit (`Hit`, query.d.ts) belongs to: an item of
   * this layer's own sets, for a zone drawn now; else null.
   */
  function pickedZoneId(hit) {
    if (!hit || hit.surface || !_setIds.has(hit.set)) return null;
    if (typeof hit.id !== 'string' || !hit.id.startsWith(PICK_PREFIX))
      return null;
    const zoneId = hit.id.slice(PICK_PREFIX.length).split(':')[0];
    return _rowById.has(zoneId) ? zoneId : null;
  }

  function installClickHandler() {
    if (!canSelect() || _clickSubscription || !_viewer) return;
    // Deliberately NOT registered in the pick-ownership registry: sibling
    // layers yield to owned picks before their own overlay-card hit-tests,
    // so claiming these large ground polygons would make FIRMS/vessel/CCTV
    // cards inert anywhere over a zone. Unowned, our picks read as
    // "empty space" to siblings — the same contract as fire perimeters.
    _clickSubscription = inputFor(_viewer).onClick((event) => {
      // The card or label painted on top takes the click, read once per
      // click so every layer agrees: this area's shapes are background to
      // another layer's card or label painted over them, and a click on our
      // own card leaves the selection as it is.
      if (picking.clickCard(event)) return;
      const picked = event.topHit;
      const zoneId = picked ? pickedZoneId(event.drawHit) : null;
      if (zoneId) {
        // A camera drag that ends near its start is not a selection.
        if (!isTrackingSelectionGesture(event.gesture)) return;
        _selectedId = zoneId;
        publishSelectedCard();
        openContextCard?.({ layerId: layer.id, id: zoneId });
        return;
      }
      if (picked) {
        const pickId = picking.resolvePickId(picked);
        if (pickId && picking.isOwnedByOtherLayer(layer.id, pickId)) return;
      }
      if (_selectedId) {
        _selectedId = null;
        publishSelectedCard();
      }
    });
  }

  function removeClickHandler() {
    _clickSubscription?.();
    _clickSubscription = null;
  }

  function clearSelection() {
    _selectedId = null;
    _selectedCardId = null;
    if (overlayHost) {
      overlayHost.clearSource(DRONE_AIRSPACE_OVERLAY_SOURCE_ID);
      overlayHost.setVisible(DRONE_AIRSPACE_OVERLAY_SOURCE_ID, false);
    }
  }

  /**
   * Draw the zones at the slider's opacity: the colours the layer drew,
   * scaled. The items are copied, so the colours above stay as they are and
   * a repeated slider move is exact.
   */
  function paintOpacity() {
    if (!_fills || !_lines) return;
    _fills.set(
      _fillItems.map((item) => ({
        ...item,
        fill: dimColor(item.fill, _opacity),
      })),
    );
    _lines.set(
      _lineItems.map((item) => ({
        ...item,
        style: { ...item.style, color: dimColor(item.style?.color, _opacity) },
      })),
    );
  }

  const layer = {
    id: 'drone-airspace',
    name: 'Prohibited & Restricted Airspace',
    icon: '🚫',
    source: 'FAA SUA',
    updateInterval: 3600000,

    init(viewer) {
      if (_viewer)
        throw new Error('Drone airspace layer is already initialized');
      const draw = drawOf(viewer);
      const prefix = `${DRONE_AIRSPACE_SET_PREFIX}:${++instances}`;
      _fills = draw.shapes({
        id: `${prefix}:fills`,
        clampTo: 'both',
        show: false,
      });
      _lines = draw.lines({
        id: `${prefix}:lines`,
        clampTo: 'both',
        show: false,
      });
      _setIds = new Set([_fills.id, _lines.id]);
      _viewer = viewer;
      console.log('[Data:DroneAirspace] Initialized');
    },

    enable() {
      _enabled = true;
      if (_fills) _fills.show = _lines.show = true;
      overlayHost?.setVisible(DRONE_AIRSPACE_OVERLAY_SOURCE_ID, true);
      installClickHandler();
    },

    disable() {
      _request?.abort();
      _request = null;
      _enabled = false;
      if (_fills) _fills.show = _lines.show = false;
      removeClickHandler();
      clearSelection();
    },

    async update() {
      if (!_enabled || !_fills) return false;
      _request?.abort();
      const request = new AbortController();
      _request = request;
      try {
        const snapshot = await source.getSnapshot({ signal: request.signal });
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;
        const { rows } = snapshot;
        _stale = snapshot.stale === true;
        // A stale snapshot is as old as its fetch, not this poll.
        const updatedAt =
          _stale && Number.isFinite(snapshot.fetchedAt)
            ? snapshot.fetchedAt
            : Date.now();

        // FAA amends boundaries in its 8-week cycle without any attribute
        // changing, so the geometry is part of the signature.
        const signature = JSON.stringify(
          rows
            .map(({ polygons, ...facts }) => ({
              ...facts,
              geometry: geometryHash(polygons),
            }))
            .sort((a, b) => a.stableId.localeCompare(b.stableId)),
        );
        if (signature === _snapshotSignature) {
          if (_selectedId) publishSelectedCard();
          _lastUpdate = updatedAt;
          _lastError = null;
          return true;
        }
        const nextFills = [];
        const nextLines = [];
        _rowById.clear();
        for (const row of rows) {
          const color = droneAirspaceColor(row.typeCode);
          const contextPaths = [];
          for (const [index, rings] of row.polygons.entries()) {
            const id = `${PICK_PREFIX}${row.stableId}:${index}`;
            const degrees = rings.map(ringDegrees);
            contextPaths.push(contextLine(degrees[0]));
            // Each exterior keeps its own holes.
            nextFills.push({
              id,
              geometry: { kind: 'polygon', rings: degrees },
              fill: withAlpha(color, 0.25),
              height: 'clampGround',
            });
            // The boundary: the exterior ring draped on the ground (lines
            // take ECEF, draw.d.ts `LineItem`).
            nextLines.push({
              id,
              positions: rings[0].map(([lon, lat]) => fromDegrees(lon, lat)),
              widthPx: 2,
              mode: 'draped',
              style: { kind: 'solid', color: withAlpha(color, 0.9) },
            });
          }
          const { polygons, ...facts } = row;
          _rowById.set(row.stableId, {
            ...facts,
            anchor: droneAirspaceAnchorDegrees(polygons),
            contextPaths,
            contextArea: polygons,
          });
        }

        // The zones as the layer draws them; the slider dims their colours.
        _fillItems = nextFills;
        _lineItems = nextLines;
        paintOpacity();
        _snapshotSignature = signature;
        if (_selectedId) publishSelectedCard();
        _count = rows.length;
        _lastUpdate = updatedAt;
        _lastError = null;
        console.log(
          `[Data:DroneAirspace] Updated: ${_count} zones, ${nextFills.length} polygons`,
        );
        return true;
      } catch (e) {
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;
        console.warn('[Data:DroneAirspace] Fetch error:', e);
        _lastError =
          e?.message || msg('Restricted airspace source unavailable');
        // A failure now outranks the stale snapshot still drawn.
        _stale = false;
        return false;
      } finally {
        if (_request === request) _request = null;
      }
    },

    /** Dim the polygons and outlines: the colours this layer draws them in. */
    setOpacity(fraction) {
      _opacity = clampOpacity(fraction);
      paintOpacity();
    },

    destroy() {
      _request?.abort();
      _request = null;
      removeClickHandler();
      clearSelection();
      _rowById.clear();
      _snapshotSignature = null;
      _viewer = null;
      _enabled = false;
      _fills?.dispose();
      _lines?.dispose();
      _fills = _lines = null;
      _fillItems = [];
      _lineItems = [];
      _setIds = new Set();
      _count = 0;
      _lastUpdate = null;
      _lastError = null;
      _stale = false;
    },

    /**
     * Select a zone picked elsewhere (a Context row), as a click on it does:
     * its outline lit and its label on the map. Whether it is selected.
     */
    selectById(id) {
      const key = String(id ?? '');
      if (!_rowById.has(key)) return false;
      _selectedId = key;
      publishSelectedCard();
      return true;
    },
    isSelected(id) {
      return _selectedId !== null && _selectedId === String(id ?? '');
    },
    clearSelection() {
      if (!_selectedId) return;
      _selectedId = null;
      publishSelectedCard();
    },

    /** Its analyst records are every item it holds, for the nearest beyond the view. */
    listsSeen: true,

    getAnalystRecords(maxCount = 2000) {
      if (!_fills || !_fills.show) return [];
      const limit = analystRecordLimit(maxCount, { fallback: 2000, min: 1 });
      const result = [];
      for (const row of _rowById.values()) {
        if (result.length >= limit) break;
        const { anchor, stableId, contextPaths, contextArea, ...facts } = row;
        const record = {
          id: stableId,
          ...facts,
          lat: anchor.lat,
          lon: anchor.lon,
        };
        Object.defineProperty(record, CONTEXT_LINES, { value: contextPaths });
        Object.defineProperty(record, CONTEXT_AREA, { value: contextArea });
        result.push(record);
      }
      return result;
    },

    getRowControls() {
      const bands = [
        { label: t('Prohibited (P)'), color: droneAirspaceAccent('P') },
        { label: t('Restricted (R)'), color: droneAirspaceAccent('R') },
      ];
      return {
        chips: [],
        legend: bands.map((band, index) => ({
          ...band,
          count: [..._rowById.values()].filter(
            (row) => droneAirspaceAccent(row.typeCode) === band.color,
          ).length,
          ...(index === 0
            ? {
                blurb: t(
                  'FAA prohibited and restricted special-use airspace only, not the UAS Facility Map or UAS flight restrictions. Informational only — not a substitute for official UAS flight-planning tools (B4UFLY / LAANC).',
                ),
              }
            : {}),
        })),
      };
    },

    getStats() {
      return {
        count: _count,
        lastUpdate: _lastUpdate,
        error: _lastError,
        stale: _stale,
      };
    },
  };
  return layer;
}
