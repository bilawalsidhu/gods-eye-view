import {
  CONTEXT_AREA,
  CONTEXT_LINES,
  contextLine,
} from '../../data/contextGeometry.js';
import { analystRecordLimit } from '../../data/analystRecordLimit.js';
import { isTrackingSelectionGesture } from '../../data/trackingClickGesture.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { pointInRing } from '../../geoDistance.js';
import { formatList, msg, t, tn } from '../../i18n/index.js';
import { inputFor as defaultInputFor } from '../../input/dispatcher.js';
import { SELECTED_CARD_SOURCE_OPTIONS } from '../../overlays/worldOverlayTokens.js';
import { cssColor, withAlpha } from '../../render/color.js';
import { drawOf, findCamera } from '../../render/rendererOf.js';
import { droneAirspaceAnchorDegrees } from '../droneAirspace/cards.js';
import {
  DRONE_ZONES_OVERLAY_SOURCE_ID,
  ZONE_CLASSES,
  buildDroneZoneCard,
  droneZoneRecord,
  zoneClassOf,
} from './cards.js';
import { DRONE_ZONE_COUNTRIES, countriesInView } from './countries/index.js';
import { ZONES_STALE_MAX_MS, zoneStatus, zonesNextChange } from './records.js';
export { createDroneZonesSource } from './source.js';

const PICK_PREFIX = 'drone-zones:';
/** Zones are read below this camera height: higher, they are too small to see. */
export const MAX_LOAD_HEIGHT_M = 3_000_000;
/** How long a country that could not be read is left alone. */
const RETRY_MS = 60_000;
/** Each layer's draw sets have their own ids, so several can share a renderer. */
let instances = 0;

const ringDegrees = (ring) => ring.map(([lon, lat]) => ({ lon, lat }));

/**
 * Where a zone's card stands: its middle, or for a zone that bends around its
 * middle (a coast) the point of its outline nearest to that.
 */
function anchorOf(polygons) {
  const middle = droneAirspaceAnchorDegrees(polygons);
  if (polygons.some(([outer]) => pointInRing(outer, middle.lat, middle.lon)))
    return middle;
  let best = null;
  let bestDistance = Infinity;
  const scale = Math.cos((middle.lat * Math.PI) / 180);
  for (const [outer] of polygons)
    for (const [lon, lat] of outer) {
      const distance = Math.hypot((lon - middle.lon) * scale, lat - middle.lat);
      if (distance >= bestDistance) continue;
      bestDistance = distance;
      best = { lon, lat };
    }
  return best;
}

/**
 * Own one display of the drone zones countries publish, its refresh lifecycle
 * and click selection. A country is read when the view first reaches it, and
 * drawn in its own sets, so one that fails or changes leaves the others alone.
 * Each zone is a ground-clamped fill with a draped boundary in the colour of
 * its class: solid while in force, faint and dashed while it is not.
 */
export function createDroneZonesLayer({
  source,
  overlayHost = null,
  inputFor = defaultInputFor,
  picking = null,
  openContextCard = null,
  now = () => Date.now(),
} = {}) {
  if (typeof source?.getSnapshot !== 'function')
    throw new TypeError('Drone zones require a snapshot source');
  let _viewer = null;
  let _panel = null;
  let _timer = null;
  let _enabled = false;
  let _clickSubscription = null;
  let _offCamera = null;
  let _selectedId = null;
  /** Where the selected zone was clicked; null when picked elsewhere. */
  let _selectedAt = null;
  let _setIds = new Set();
  /** Each country's zones, draw sets and read, by country id. */
  const _held = new Map();
  /** The zones drawn now, by id. */
  const _zones = new Map();

  const canSelect = () => overlayHost && inputFor && picking;

  function publishSelectedCard() {
    if (!canSelect()) return;
    const zone = _selectedId ? _zones.get(_selectedId) : null;
    if (!zone) _selectedId = _selectedAt = null;
    overlayHost.setEntries(
      DRONE_ZONES_OVERLAY_SOURCE_ID,
      zone
        ? [
            {
              ...buildDroneZoneCard(zone.row, now()),
              position:
                _selectedAt ?? fromDegrees(zone.anchor.lon, zone.anchor.lat),
            },
          ]
        : [],
      SELECTED_CARD_SOURCE_OPTIONS,
    );
  }

  function pickedZoneId(hit) {
    if (!hit || hit.surface || !_setIds.has(hit.set)) return null;
    if (typeof hit.id !== 'string' || !hit.id.startsWith(PICK_PREFIX))
      return null;
    const id = hit.id.slice(PICK_PREFIX.length, hit.id.lastIndexOf(':'));
    return _zones.has(id) ? id : null;
  }

  function installClickHandler() {
    if (!canSelect() || _clickSubscription || !_viewer) return;
    // Not in the pick-ownership registry, as the aircraft zones are not:
    // these areas are background to other layers' items and cards.
    _clickSubscription = inputFor(_viewer).onClick((event) => {
      if (picking.clickCard(event)) return;
      const picked = event.topHit;
      const id = picked ? pickedZoneId(event.drawHit) : null;
      if (id) {
        // A camera drag that ends near its start is not a selection.
        if (!isTrackingSelectionGesture(event.gesture)) return;
        _selectedId = id;
        _selectedAt = event.ground?.() ?? null;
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
    for (const held of _held.values()) {
      held.request?.abort();
      held.request = null;
    }
    _enabled = false;
    _clickSubscription?.();
    _clickSubscription = null;
    _offCamera?.();
    _offCamera = null;
    _selectedId = _selectedAt = null;
    overlayHost?.clearSource(DRONE_ZONES_OVERLAY_SOURCE_ID);
    overlayHost?.setVisible(DRONE_ZONES_OVERLAY_SOURCE_ID, false);
  }

  /** The countries the view reaches; null from too high to see a zone. */
  function countriesReached() {
    const camera = _viewer && findCamera(_viewer);
    const height = camera?.pose()?.height;
    if (!Number.isFinite(height) || height > MAX_LOAD_HEIGHT_M) return null;
    const view = camera.viewRectangle();
    return view ? countriesInView(view) : [];
  }

  const heldInView = () =>
    (countriesReached() ?? []).map(({ id }) => _held.get(id));

  function drawCountry(held, nowMs) {
    if (held.snapshot && nowMs - held.snapshot.fetchedAt > ZONES_STALE_MAX_MS)
      held.snapshot = null;
    const rows = held.snapshot?.rows ?? [];
    const signature = held.snapshot
      ? held.snapshot.version +
        rows
          .filter(({ periods }) => periods)
          .map((row) => zoneStatus(row, nowMs))
          .join()
      : null;
    if (signature === held.signature) return;
    held.signature = signature;
    for (const id of held.zoneIds) _zones.delete(id);
    held.zoneIds = [];
    const fills = [];
    const lines = [];
    for (const row of rows) {
      const color = cssColor(ZONE_CLASSES[zoneClassOf(row)].color);
      const active = zoneStatus(row, nowMs) === 'active';
      const contextPaths = [];
      for (const [index, rings] of row.polygons.entries()) {
        const id = `${PICK_PREFIX}${row.stableId}:${index}`;
        const degrees = rings.map(ringDegrees);
        contextPaths.push(contextLine(degrees[0]));
        fills.push({
          id,
          geometry: { kind: 'polygon', rings: degrees },
          fill: withAlpha(color, active ? 0.25 : 0.08),
          height: 'clampGround',
        });
        lines.push({
          id,
          positions: rings[0].map(([lon, lat]) => fromDegrees(lon, lat)),
          widthPx: 2,
          mode: 'draped',
          style: active
            ? { kind: 'solid', color: withAlpha(color, 0.9) }
            : { kind: 'dash', color: withAlpha(color, 0.9), length: 16 },
        });
      }
      _zones.set(row.stableId, {
        row,
        country: held.country,
        contextPaths,
        anchor: anchorOf(row.polygons),
      });
      held.zoneIds.push(row.stableId);
    }
    held.fills.set(fills);
    held.lines.set(lines);
  }

  /**
   * Draw what is held as it stands now, and wake at the next start or end,
   * when a country's zones are a day old, or to ask again for a country in
   * view that could not be read. So no wait is longer than a browser timer can
   * hold (about 24 days). Only while the layer is on.
   */
  function draw() {
    clearTimeout(_timer);
    _timer = null;
    const nowMs = now();
    let next = Infinity;
    const inView = heldInView();
    for (const held of _held.values()) {
      drawCountry(held, nowMs);
      if (!held.snapshot) {
        if (held.failedAt !== null && !held.request && inView.includes(held))
          next = Math.min(next, held.failedAt + RETRY_MS);
        continue;
      }
      next = Math.min(
        next,
        held.snapshot.fetchedAt + ZONES_STALE_MAX_MS + 1,
        zonesNextChange(held.snapshot.rows, nowMs) ?? Infinity,
      );
    }
    if (_selectedId) publishSelectedCard();
    if (Number.isFinite(next))
      _timer = setTimeout(
        () => {
          readNewlyReached();
          draw();
        },
        Math.max(0, next - nowMs),
      );
  }

  /** Read one country again; a failed read keeps the zones it had. */
  async function readCountry(held) {
    held.request?.abort();
    const request = new AbortController();
    held.request = request;
    const superseded = () => request.signal.aborted || !_enabled;
    try {
      const snapshot = await source.getSnapshot({
        country: held.country.id,
        signal: request.signal,
      });
      if (superseded()) return;
      held.snapshot = snapshot;
      // A stale snapshot is as old as its fetch, not this poll.
      held.readAt = snapshot.stale ? snapshot.fetchedAt : now();
      held.failedAt = null;
    } catch (e) {
      if (superseded()) return;
      console.warn(`[Data:DroneZones] ${held.country.id} fetch error:`, e);
      held.failedAt = now();
    } finally {
      if (held.request === request) held.request = null;
      if (!superseded()) {
        draw();
        _panel?.invalidate();
      }
    }
  }

  /** Read the countries in view that are not held, once the camera stops. */
  function readNewlyReached() {
    if (!_enabled) return;
    for (const { id } of countriesReached() ?? []) {
      const held = _held.get(id);
      const waiting =
        held.failedAt !== null && now() - held.failedAt < RETRY_MS;
      if (!held.snapshot && !held.request && !waiting) void readCountry(held);
    }
    _panel?.invalidate();
  }

  const layer = {
    id: 'drone-zones',
    name: 'Drone Zones',
    icon: '🛸',
    source: 'FAA · FOCA · CAA Norway',
    updateInterval: 30 * 60_000,

    init(viewer, { panel = null } = {}) {
      if (_viewer) throw new Error('Drone zones layer is already initialized');
      const port = drawOf(viewer);
      const prefix = `drone-zones:${++instances}`;
      const options = { clampTo: 'both', show: false };
      for (const country of DRONE_ZONE_COUNTRIES)
        _held.set(country.id, {
          country,
          fills: port.shapes({
            id: `${prefix}:${country.id}:fills`,
            ...options,
          }),
          lines: port.lines({
            id: `${prefix}:${country.id}:lines`,
            ...options,
          }),
          snapshot: null,
          signature: null,
          zoneIds: [],
          request: null,
          failedAt: null,
          readAt: null,
        });
      _setIds = new Set(
        [..._held.values()].flatMap(({ fills, lines }) => [fills.id, lines.id]),
      );
      _viewer = viewer;
      _panel = panel;
    },

    enable() {
      _enabled = true;
      for (const { fills, lines } of _held.values())
        fills.show = lines.show = true;
      overlayHost?.setVisible(DRONE_ZONES_OVERLAY_SOURCE_ID, true);
      installClickHandler();
      _offCamera ??=
        (_viewer && findCamera(_viewer)?.on('moveEnd', readNewlyReached)) ??
        null;
      if (_viewer) draw();
    },

    disable() {
      release();
      for (const { fills, lines } of _held.values())
        fills.show = lines.show = false;
    },

    /**
     * Read every country in view again. One that fails is named in the row and
     * in `getStats`; the layer stays on for the others.
     */
    async update() {
      if (!_enabled || !_viewer) return false;
      await Promise.all(heldInView().map(readCountry));
      return _enabled;
    },

    destroy() {
      release();
      for (const { fills, lines } of _held.values()) {
        fills.dispose();
        lines.dispose();
      }
      _held.clear();
      _zones.clear();
      _setIds = new Set();
      _viewer = _panel = null;
    },

    /** Select a zone picked elsewhere (a Context row), as a click on it does. */
    selectById(id) {
      const key = String(id ?? '');
      if (!_zones.has(key)) return false;
      if (_selectedId !== key) _selectedAt = null;
      _selectedId = key;
      publishSelectedCard();
      return true;
    },
    isSelected(id) {
      return _selectedId !== null && _selectedId === String(id ?? '');
    },
    clearSelection() {
      if (!_selectedId) return;
      _selectedId = _selectedAt = null;
      publishSelectedCard();
    },

    /** Its analyst records are every item it holds, for the nearest beyond the view. */
    listsSeen: true,

    getAnalystRecords(maxCount = 2000) {
      if (!_enabled) return [];
      const limit = analystRecordLimit(maxCount, { fallback: 2000, min: 1 });
      const nowMs = now();
      const records = [];
      for (const { row, country, anchor, contextPaths } of _zones.values()) {
        if (records.length >= limit) break;
        records.push(
          Object.defineProperties(
            {
              ...droneZoneRecord(row, nowMs),
              lat: anchor.lat,
              lon: anchor.lon,
            },
            {
              sourceLink: { value: country.mapUrl },
              sourceLinkLabel: { value: msg('Official map') },
              [CONTEXT_LINES]: { value: contextPaths },
              [CONTEXT_AREA]: { value: row.polygons },
            },
          ),
        );
      }
      return records;
    },

    getRowControls() {
      const nowMs = now();
      const counts = {
        prohibited: 0,
        permission: 0,
        conditions: 0,
        unknown: 0,
      };
      let inactive = 0;
      for (const { row } of _zones.values()) {
        counts[zoneClassOf(row)] += 1;
        if (zoneStatus(row, nowMs) !== 'active') inactive += 1;
      }
      const reached = countriesReached();
      const all = [..._held.values()];
      const loading = all.filter(({ request }) => request);
      const failed = all.filter(
        ({ request, failedAt }) => !request && failedAt !== null,
      );
      const names = (list) =>
        formatList(list.map(({ country }) => t(country.name)));
      let notShown = 0;
      for (const { snapshot } of all) notShown += snapshot?.notShown ?? 0;
      const covered = DRONE_ZONE_COUNTRIES.map(({ covers }) => t(covers));
      return {
        chips: [],
        legend: Object.entries(ZONE_CLASSES)
          .filter(([zoneClass]) => zoneClass !== 'unknown' || counts.unknown)
          .map(([zoneClass, { label, color }]) => ({
            label: t(label),
            color,
            count: counts[zoneClass],
          })),
        info: [
          reached === null && t('Zoom in to load drone zones'),
          reached?.length === 0 && t('No drone zone data for this area'),
          loading.length > 0 &&
            t('Loading: {countries}', { countries: names(loading) }),
          failed.length > 0 &&
            t('Could not read: {countries}', {
              countries: names(failed),
            }),
          inactive > 0 &&
            tn(
              inactive,
              '{count} zone not active now (dashed)',
              '{count} zones not active now (dashed)',
            ),
          notShown > 0 &&
            tn(
              notShown,
              '{count} published zone could not be drawn',
              '{count} published zones could not be drawn',
            ),
          t('Covers only: {countries}', { countries: formatList(covered) }),
          t('No zone shown does not mean flying is allowed'),
          t('Not for flight planning'),
        ]
          .filter(Boolean)
          .join(' · '),
        infoTitle: t(
          'US: national security zones only, not airports, temporary restrictions or local rules. Norway: updated daily, newer notices are missing. Outlines are simplified. Check the official map before you fly.',
        ),
      };
    },

    getStats() {
      const inView = heldInView();
      const read = inView.filter(({ snapshot }) => snapshot);
      return {
        count: _zones.size,
        // As old as the oldest zones in view.
        lastUpdate: read.length
          ? Math.min(...read.map(({ readAt }) => readAt))
          : null,
        // The row names each country that failed; the layer has failed only
        // when all it needed did.
        error:
          inView.length > 0 && inView.every(({ failedAt }) => failedAt !== null)
            ? msg('Drone zone source unavailable')
            : null,
        stale: read.some(({ snapshot }) => snapshot.stale),
      };
    },
  };
  return layer;
}
