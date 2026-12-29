import {
  CONTEXT_AREA,
  CONTEXT_LINES,
  contextLine,
} from '../../data/contextGeometry.js';
import { analystRecordLimit } from '../../data/analystRecordLimit.js';
import { isTrackingSelectionGesture } from '../../data/trackingClickGesture.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { msg, t, tn } from '../../i18n/index.js';
import { inputFor as defaultInputFor } from '../../input/dispatcher.js';
import { SELECTED_CARD_SOURCE_OPTIONS } from '../../overlays/worldOverlayTokens.js';
import { cssColor, withAlpha } from '../../render/color.js';
import { drawOf } from '../../render/rendererOf.js';
import { droneAirspaceAnchorDegrees } from '../droneAirspace/cards.js';
import {
  TFR_STATUSES,
  US_TFR_OVERLAY_SOURCE_ID,
  buildUsTfrCard,
  usTfrRecord,
} from './cards.js';
import {
  TFR_STALE_MAX_MS,
  tfrNextChange,
  tfrNoticeUrl,
  tfrStatus,
} from './records.js';
export { createUsTfrSource } from './source.js';

const PICK_PREFIX = 'us-tfr:';
/** Each layer's draw sets have their own ids, so several can share a renderer. */
let instances = 0;

const ringDegrees = (ring) => ring.map(([lon, lat]) => ({ lon, lat }));

/**
 * Own one display of US temporary flight restrictions, its refresh lifecycle
 * and click selection. Each area is a ground-clamped fill with a draped
 * boundary: solid while in force, faint and dashed while upcoming. It is drawn
 * again when an area next starts or stops being in force.
 */
export function createUsTfrLayer({
  source,
  overlayHost = null,
  inputFor = defaultInputFor,
  picking = null,
  openContextCard = null,
  now = () => Date.now(),
} = {}) {
  if (typeof source?.getSnapshot !== 'function')
    throw new TypeError('US TFR requires a snapshot source');
  let _viewer = null;
  let _panel = null;
  let _timer = null;
  let _request = null;
  let _snapshot = null;
  let _signature = null;
  let _fills = null;
  let _lines = null;
  let _setIds = new Set();
  let _lastUpdate = null;
  let _lastError = null;
  let _stale = false;
  let _enabled = false;
  let _clickSubscription = null;
  let _selectedId = null;
  /** The areas drawn now, by id. */
  const _areas = new Map();

  /** An area drawn and not over: one can end before the next draw. */
  const liveArea = (id) => {
    const area = _areas.get(id);
    return area && tfrStatus(area.row, now()) !== 'ended' ? area : null;
  };

  const canSelect = () => overlayHost && inputFor && picking;

  function publishSelectedCard() {
    if (!canSelect()) return;
    const area = _selectedId ? liveArea(_selectedId) : null;
    if (!area) _selectedId = null;
    overlayHost.setEntries(
      US_TFR_OVERLAY_SOURCE_ID,
      area
        ? [
            {
              ...buildUsTfrCard(area.row, now()),
              position: fromDegrees(area.anchor.lon, area.anchor.lat),
            },
          ]
        : [],
      SELECTED_CARD_SOURCE_OPTIONS,
    );
  }

  function pickedAreaId(hit) {
    if (!hit || hit.surface || !_setIds.has(hit.set)) return null;
    if (typeof hit.id !== 'string' || !hit.id.startsWith(PICK_PREFIX))
      return null;
    const id = hit.id.slice(PICK_PREFIX.length).split(':')[0];
    return liveArea(id) ? id : null;
  }

  function installClickHandler() {
    if (!canSelect() || _clickSubscription || !_viewer) return;
    // Not in the pick-ownership registry, as the permanent zones are not:
    // these large areas are background to other layers' items and cards.
    _clickSubscription = inputFor(_viewer).onClick((event) => {
      if (picking.clickCard(event)) return;
      const picked = event.topHit;
      const id = picked ? pickedAreaId(event.drawHit) : null;
      if (id) {
        // A camera drag that ends near its start is not a selection.
        if (!isTrackingSelectionGesture(event.gesture)) return;
        _selectedId = id;
        publishSelectedCard();
        openContextCard?.({ layerId: layer.id, id });
        return;
      }
      if (picked) {
        const pickId = picking.resolvePickId(picked);
        if (pickId && picking.isOwnedByOtherLayer(layer.id, pickId)) return;
      }
      layer.clearSelection();
    });
  }

  function release() {
    clearTimeout(_timer);
    _timer = null;
    _request?.abort();
    _request = null;
    _enabled = false;
    _clickSubscription?.();
    _clickSubscription = null;
    _selectedId = null;
    overlayHost?.clearSource(US_TFR_OVERLAY_SOURCE_ID);
    overlayHost?.setVisible(US_TFR_OVERLAY_SOURCE_ID, false);
  }

  /**
   * Wake at the next start or end, or when the snapshot is a day old. So no
   * wait is longer than a browser timer can hold (about 24 days).
   */
  function scheduleDraw(nowMs) {
    clearTimeout(_timer);
    _timer = null;
    if (!_snapshot) return;
    const expiry = _snapshot.fetchedAt + TFR_STALE_MAX_MS + 1;
    const next = tfrNextChange(_snapshot.rows, nowMs) ?? expiry;
    _timer = setTimeout(
      () => {
        draw();
        _panel?.invalidate();
      },
      Math.min(next, expiry) - nowMs,
    );
  }

  /**
   * Draw the held snapshot as it stands now; areas that are over are left out,
   * and so is a snapshot more than a day old. Only while the layer is on.
   */
  function draw() {
    const nowMs = now();
    if (_snapshot && nowMs - _snapshot.fetchedAt > TFR_STALE_MAX_MS)
      _snapshot = null;
    const shown = (_snapshot?.rows ?? [])
      .map((row) => ({ row, status: tfrStatus(row, nowMs) }))
      .filter(({ status }) => status !== 'ended');
    const signature = JSON.stringify(shown);
    if (signature !== _signature) {
      const fills = [];
      const lines = [];
      _areas.clear();
      for (const { row, status } of shown) {
        const color = cssColor(TFR_STATUSES[status].color);
        const upcoming = status === 'upcoming';
        const contextPaths = [];
        for (const [index, rings] of row.polygons.entries()) {
          const id = `${PICK_PREFIX}${row.stableId}:${index}`;
          const degrees = rings.map(ringDegrees);
          contextPaths.push(contextLine(degrees[0]));
          fills.push({
            id,
            geometry: { kind: 'polygon', rings: degrees },
            fill: withAlpha(color, upcoming ? 0.1 : 0.25),
            height: 'clampGround',
          });
          lines.push({
            id,
            positions: rings[0].map(([lon, lat]) => fromDegrees(lon, lat)),
            widthPx: 2,
            mode: 'draped',
            style: upcoming
              ? { kind: 'dash', color: withAlpha(color, 0.9), length: 16 }
              : { kind: 'solid', color: withAlpha(color, 0.9) },
          });
        }
        _areas.set(row.stableId, {
          row,
          status,
          contextPaths,
          anchor: droneAirspaceAnchorDegrees(row.polygons),
        });
      }
      _fills.set(fills);
      _lines.set(lines);
      _signature = signature;
    }
    if (_selectedId) publishSelectedCard();
    scheduleDraw(nowMs);
  }

  const layer = {
    id: 'us-tfr',
    name: 'Temporary Flight Restrictions (US)',
    icon: 'block',
    source: 'FAA TFR',
    updateInterval: 5 * 60_000,

    init(viewer, { panel = null } = {}) {
      if (_viewer) throw new Error('US TFR layer is already initialized');
      const port = drawOf(viewer);
      const prefix = `us-tfr:${++instances}`;
      const options = { clampTo: 'both', show: false };
      _fills = port.shapes({ id: `${prefix}:fills`, ...options });
      _lines = port.lines({ id: `${prefix}:lines`, ...options });
      _setIds = new Set([_fills.id, _lines.id]);
      _viewer = viewer;
      _panel = panel;
    },

    enable() {
      _enabled = true;
      if (_fills) _fills.show = _lines.show = true;
      overlayHost?.setVisible(US_TFR_OVERLAY_SOURCE_ID, true);
      installClickHandler();
      if (_fills) draw();
    },

    disable() {
      release();
      if (_fills) _fills.show = _lines.show = false;
    },

    async update() {
      if (!_enabled || !_fills) return false;
      _request?.abort();
      const request = new AbortController();
      _request = request;
      const superseded = () =>
        request.signal.aborted || _request !== request || !_enabled;
      try {
        const snapshot = await source.getSnapshot({ signal: request.signal });
        if (superseded()) return false;
        _snapshot = snapshot;
        _stale = snapshot.stale === true;
        // A stale snapshot is as old as its fetch, not this poll.
        _lastUpdate = _stale ? snapshot.fetchedAt : now();
        _lastError = null;
        draw();
        return true;
      } catch (e) {
        if (superseded()) return false;
        console.warn('[Data:UsTfr] Fetch error:', e);
        _lastError = e?.message || msg('Flight restriction source unavailable');
        _stale = false;
        draw();
        return false;
      } finally {
        if (_request === request) _request = null;
      }
    },

    destroy() {
      release();
      _areas.clear();
      _snapshot = _signature = null;
      _viewer = _panel = null;
      _fills?.dispose();
      _lines?.dispose();
      _fills = _lines = null;
      _setIds = new Set();
      _lastUpdate = _lastError = null;
      _stale = false;
    },

    /** Select an area picked elsewhere (a Context row), as a click on it does. */
    selectById(id) {
      const key = String(id ?? '');
      if (!liveArea(key)) return false;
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
      if (!_enabled) return [];
      const limit = analystRecordLimit(maxCount, { fallback: 2000, min: 1 });
      const nowMs = now();
      return [..._areas.values()]
        .filter(({ row }) => tfrStatus(row, nowMs) !== 'ended')
        .slice(0, limit)
        .map(({ row, anchor, contextPaths }) =>
          Object.defineProperties(
            { ...usTfrRecord(row, nowMs), lat: anchor.lat, lon: anchor.lon },
            {
              sourceLink: { value: tfrNoticeUrl(row.noticeId) },
              sourceLinkLabel: { value: msg('FAA notice') },
              [CONTEXT_LINES]: { value: contextPaths },
              [CONTEXT_AREA]: { value: row.polygons },
            },
          ),
        );
    },

    getRowControls() {
      const counts = { active: 0, upcoming: 0, setHours: 0, unknown: 0 };
      for (const { status } of _areas.values()) counts[status] += 1;
      const missing = _snapshot?.notFullyShown ?? 0;
      return {
        chips: [],
        legend: Object.entries(TFR_STATUSES)
          .filter(
            ([status]) =>
              status === 'active' || status === 'upcoming' || counts[status],
          )
          .map(([status, { label, color }]) => ({
            label: t(label),
            color,
            count: counts[status],
          })),
        info: [
          missing > 0 &&
            tn(
              missing,
              '{count} FAA notice not fully shown on the map',
              '{count} FAA notices not fully shown on the map',
            ),
          t('May be incomplete · not for flight planning'),
        ]
          .filter(Boolean)
          .join(' · '),
        infoTitle: t(
          'US only. The FAA warns that the restrictions it depicts may not be a complete listing. Check the official notices before you fly.',
        ),
      };
    },

    getStats() {
      return {
        count: _areas.size,
        lastUpdate: _lastUpdate,
        error: _lastError,
        stale: _stale,
      };
    },
  };
  return layer;
}
