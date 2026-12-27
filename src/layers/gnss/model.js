/**
 * Pure, H3-independent GNSS navigation-integrity model and record helpers.
 *
 * Aircraft broadcasting DO-260 version 1/2 ADS-B report how much they trust
 * their own position: NIC (integrity containment radius) and NACp (position
 * accuracy). A cluster of aircraft reporting low values in one area is a
 * navigation-integrity anomaly. Jamming or spoofing is one common cause, so
 * such clusters are a well-known public proxy for GNSS interference, but
 * avionics faults and old transponders also report low values: suspected
 * interference is a second, unvalidated interpretation, never the primary
 * state.
 *
 * Three separately sourced parts make up the method (see `gnssProvenance`):
 * - Per-aircraft classifier, defined by GEV: aircraft-reported NIC < 7
 *   (except unknown NIC 0 with NACp >= 10) or NACp < 8 (borrowed
 *   from the US 14 CFR 91.227(c) ADS-B Out performance minima, which are not
 *   a published interference classifier) or the readsb/tar1090 `gpsOkBefore`
 *   flag. gpsjam.org does not publish its per-aircraft threshold.
 * - Cell aggregation: gpsjam.org's published formula, 2% / 10% bands and
 *   hex grid (H3 resolution 4). Every cell with an aircraft is shown, as on
 *   gpsjam.org; the one-aircraft discount is the only small-sample guard.
 * - Window: a GEV-defined rolling 30 minutes over the views the user visits.
 *
 * Functions that need H3 cell indexing (`gnssCellKey`,
 * `accumulateGnssObservations`, `binGnssCells`) are constructed by
 * `createGnssH3Records(h3)` so cold-start graphs that only read constants,
 * classifiers or area cards never evaluate `h3-js`.
 */
import {
  CONTEXT_AREA,
  CONTEXT_LINES,
  CONTEXT_STATIC,
  contextLine,
} from '../../data/contextGeometry.js';

/** Position source can switch to MLAT after GPS loss; quality must remain aircraft-reported. */
const QUALIFYING_TYPES = new Set(['adsb_icao', 'mlat']);
/** Restrict to decoded DO-260A/B quality fields; readsb does not decode v3 quality as v3. */
const QUALIFYING_VERSIONS = new Set([1, 2]);
/** NIC below 7: containment radius of 0.2 NM or more (below the US 91.227 ADS-B Out minimum). GEV threshold. */
const GNSS_NIC_THRESHOLD = 7;
/** NACp below 8: position uncertainty of 93 m or more (below the US 91.227 minimum). GEV threshold. */
const GNSS_NACP_THRESHOLD = 8;
/** Positions older than this are not current evidence of the local sky. */
const MAX_POSITION_AGE_S = 60;
/** H3 resolution of the cells, gpsjam.org's grid: hexagons of about 1,770 km² (22.6 km edge). */
export const GNSS_H3_RESOLUTION = 4;
/** Rolling window over which aircraft seen in a cell are counted. */
export const GNSS_WINDOW_MS = 30 * 60_000;
/** gpsjam.org band edges, in percent of aircraft (after discounting one). */
export const GNSS_MEDIUM_PERCENT = 2;
export const GNSS_HIGH_PERCENT = 10;

/** Primary cell state: what the data shows (low navigation accuracy). */
const GNSS_ANOMALY_STATE = 'navigation-integrity-anomaly';
const GNSS_NOMINAL_STATE = 'nominal';
/** Secondary, unvalidated reading of an anomaly cell. */
const GNSS_INTERPRETATION = 'suspected-gnss-interference';

/** The per-aircraft rule; GEV-defined and not validated against known events. */
export const GNSS_CLASSIFIER = Object.freeze({
  id: 'gev-nic-nacp-v2',
  rule: `gpsOkBefore set || aircraft-reported NACp < ${GNSS_NACP_THRESHOLD} || (aircraft-reported NIC < ${GNSS_NIC_THRESHOLD} && !(NIC === 0 && NACp >= 10))`,
  basis: '14 CFR 91.227(c) ADS-B Out performance minima (US regulation)',
  definedBy: 'GEV',
  validated: false,
});

/**
 * Machine-readable provenance of the cell output: which part of the method
 * comes from where, and which parts are unvalidated.
 *
 * @param {{windowMs?: number, scope?: string}} [options] The window's duration
 *   and scope: 'visited-view' for the layer, 'single-snapshot' for one snapshot.
 */
export function gnssProvenance({
  windowMs = GNSS_WINDOW_MS,
  scope = 'visited-view',
} = {}) {
  return Object.freeze({
    classifier: GNSS_CLASSIFIER,
    aggregation: Object.freeze({
      id: 'gpsjam-cell-bands',
      formula: '100 * max(0, bad - 1) / total',
      bands: Object.freeze([GNSS_MEDIUM_PERCENT, GNSS_HIGH_PERCENT]),
      grid: 'h3',
      h3Resolution: GNSS_H3_RESOLUTION,
      source: 'https://gpsjam.org/faq',
      definedBy: 'gpsjam.org',
    }),
    window: Object.freeze({
      minutes: windowMs / 60_000,
      scope,
      definedBy: 'GEV',
    }),
    state: Object.freeze({
      id: GNSS_ANOMALY_STATE,
      meaning: 'low navigation accuracy reported by ADS-B aircraft',
    }),
    interpretation: Object.freeze({
      id: GNSS_INTERPRETATION,
      validated: false,
      note: 'one possible cause of an anomaly cell; avionics faults also report low values',
    }),
  });
}

const HEX_PATTERN = /^~?[0-9a-f]{6}$/;

const finite = (value) => typeof value === 'number' && Number.isFinite(value);

/**
 * Reduce one adsb.lol / readsb `aircraft.json`-style payload to the integrity
 * facts the layer needs. Returns null when the payload has no aircraft array.
 *
 * @param {{ac?: object[], now?: number}} payload - readsb-style snapshot.
 * @returns {{hex: string, lat: number, lon: number, nic: number|null, nacp: number|null, gpsLost: boolean, degraded: boolean}[]|null}
 */
export function normalizeGnssAircraft(payload) {
  if (!Array.isArray(payload?.ac)) return null;
  const rows = [];
  const seen = new Set();
  for (const aircraft of payload.ac) {
    if (!aircraft || typeof aircraft !== 'object') continue;
    const hex = typeof aircraft.hex === 'string' ? aircraft.hex : '';
    if (!HEX_PATTERN.test(hex) || seen.has(hex)) continue;
    if (!QUALIFYING_TYPES.has(aircraft.type)) continue;
    if (!QUALIFYING_VERSIONS.has(aircraft.version)) continue;
    if (aircraft.alt_baro === 'ground' || !finite(aircraft.alt_baro)) continue;
    let { lat, lon } = aircraft;
    const derived = (field) =>
      aircraft.tisb?.includes(field) || aircraft.mlat?.includes(field);
    const nic = finite(aircraft.nic) && !derived('nic') ? aircraft.nic : null;
    const nacp =
      finite(aircraft.nac_p) && !derived('nac_p') ? aircraft.nac_p : null;
    if (!finite(lat) || Math.abs(lat) > 90) continue;
    if (!finite(lon) || Math.abs(lon) > 180) continue;
    // Only a position confirmed within the last minute is current evidence; a
    // missing, invalid or negative age confirms nothing.
    const age = aircraft.seen_pos;
    if (!finite(age) || age < 0 || age > MAX_POSITION_AGE_S) continue;
    // readsb exposes the flag while GPS is lost (15 s–15 min after the
    // last good position), and removes it on recovery. Locate that evidence
    // at the last good GNSS position, rather than a later MLAT estimate.
    const gpsLost = finite(aircraft.gpsOkBefore) && aircraft.gpsOkBefore > 0;
    if (nic === null && nacp === null && !gpsLost) continue;
    if (
      gpsLost &&
      finite(aircraft.gpsOkLat) &&
      Math.abs(aircraft.gpsOkLat) <= 90 &&
      finite(aircraft.gpsOkLon) &&
      Math.abs(aircraft.gpsOkLon) <= 180
    ) {
      lat = aircraft.gpsOkLat;
      lon = aircraft.gpsOkLon;
    }
    seen.add(hex);
    rows.push({
      hex,
      lat,
      lon,
      nic,
      nacp,
      gpsLost,
      degraded:
        gpsLost ||
        (nacp !== null && nacp < GNSS_NACP_THRESHOLD) ||
        (nic !== null &&
          nic < GNSS_NIC_THRESHOLD &&
          !(nic === 0 && nacp !== null && nacp >= 10)),
    });
  }
  return rows;
}

/**
 * The ring to draw for a cell, as flat `[lon, lat, lon, lat, ...]` degrees.
 * Longitudes are unwrapped to within 180° of the cell centre, so a cell
 * across the antimeridian stays one narrow polygon (some longitudes then lie
 * just outside ±180°) instead of spanning the globe. A cell around a pole
 * keeps its full turn of longitudes; drawn on the globe it is still small.
 *
 * @param {{lat: number, lon: number, boundary: {lat: number, lon: number}[]}} cell
 * @returns {number[]}
 */
export function gnssCellRing(cell) {
  const ring = [];
  for (const { lat, lon } of cell.boundary) {
    let unwrapped = lon;
    while (unwrapped - cell.lon > 180) unwrapped -= 360;
    while (unwrapped - cell.lon < -180) unwrapped += 360;
    ring.push(unwrapped, lat);
  }
  return ring;
}

/**
 * Drop observations older than the window and degraded evidence older than
 * the window, without adding anything. Used when no fresh snapshot arrives.
 *
 * @param {Map<string, {cell: string, seenAt: number, degradedAt: number|null}>} store
 * @param {number} nowMs
 * @param {{windowMs?: number}} [options]
 * @returns {Map} The same store.
 */
export function pruneGnssObservations(
  store,
  nowMs,
  { windowMs = GNSS_WINDOW_MS } = {},
) {
  for (const [key, entry] of store) {
    if (nowMs - entry.seenAt > windowMs) store.delete(key);
    else if (entry.degradedAt != null && nowMs - entry.degradedAt > windowMs)
      store.set(key, { ...entry, degradedAt: null });
  }
  return store;
}

/**
 * Navigation-integrity level of a cell, using gpsjam.org's published cell
 * formula and bands: the first degraded aircraft is discounted to limit false
 * positives, then under 2% is low, 2–10% medium and over 10% high. Medium and
 * high cells are navigation-integrity anomalies.
 */
export function gnssIntegrityLevel(total, degraded) {
  const raw = total > 0 ? (100 * Math.max(0, degraded - 1)) / total : 0;
  // Classify the unrounded score. Show a hundredth when a tenth would cross a band edge.
  const level =
    raw > GNSS_HIGH_PERCENT
      ? 'high'
      : raw >= GNSS_MEDIUM_PERCENT
        ? 'medium'
        : 'low';
  let percent = Math.round(raw * 10) / 10;
  if (level === 'low' && percent >= GNSS_MEDIUM_PERCENT)
    percent = Math.floor(raw * 100) / 100;
  if (level === 'high' && percent <= GNSS_HIGH_PERCENT)
    percent = Math.ceil(raw * 100) / 100;
  const anomaly = level !== 'low';
  return {
    percent,
    level,
    state: anomaly ? GNSS_ANOMALY_STATE : GNSS_NOMINAL_STATE,
    interpretation: anomaly ? GNSS_INTERPRETATION : null,
  };
}

/** Cells whose Context geometry is kept at once (`contextGeometryOf`). */
const CONTEXT_GEOMETRY_KEPT = 4096;
/**
 * Each read cell's Context area and outline, by record: let go with its
 * record (a window replaced, the layer off), and past CONTEXT_GEOMETRY_KEPT
 * for the cells read longest ago (`keptOrder`, weakly held, oldest first).
 */
const contextGeometry = new WeakMap();
const keptOrder = [];
let keptStart = 0;

/**
 * A cell's Context area (its ring as `[lon, lat]` pairs, closed) and outline
 * (`contextLine` of the ring), made from its `boundary` when first read and
 * kept for the most recently made cells only: a window of tens of thousands
 * of cells kept four copies of every hexagon for Context.
 * @param {{boundary: {lat: number, lon: number}[]}} cell
 */
function contextGeometryOf(cell) {
  let geometry = contextGeometry.get(cell);
  if (geometry) return geometry;
  // Inspect intersects the drawn cell even when its centre is outside the view.
  const ring = [...cell.boundary, cell.boundary[0]];
  geometry = {
    area: ring.map(({ lon, lat }) => [lon, lat]),
    lines: [contextLine(ring)],
  };
  contextGeometry.set(cell, geometry);
  keptOrder.push(new WeakRef(cell));
  if (keptOrder.length - keptStart > CONTEXT_GEOMETRY_KEPT) {
    const oldest = keptOrder[keptStart].deref();
    keptOrder[keptStart++] = undefined;
    if (oldest) contextGeometry.delete(oldest);
    // Compacted now and then, so the queue stays near its size.
    if (keptStart > CONTEXT_GEOMETRY_KEPT) {
      keptOrder.splice(0, keptStart);
      keptStart = 0;
    }
  }
  return geometry;
}

/** A cell record (`binGnssCells`): its Context geometry made when read. */
class GnssCellRecord {
  get [CONTEXT_AREA]() {
    return contextGeometryOf(this).area;
  }

  get [CONTEXT_LINES]() {
    return contextGeometryOf(this).lines;
  }

  /** A cell never moves: Context keeps its bounds. */
  get [CONTEXT_STATIC]() {
    return true;
  }
}

/**
 * Construct the H3-backed GNSS cell indexing and binning functions against an
 * injected H3 implementation (`cellToBoundary`, `cellToLatLng`,
 * `latLngToCell`), allowing callers to defer loading `h3-js` until first use.
 *
 * @param {{cellToBoundary: Function, cellToLatLng: Function, latLngToCell: Function}} h3
 */
export function createGnssH3Records({
  cellToBoundary,
  cellToLatLng,
  latLngToCell,
}) {
  /** Stable key of the cell containing a position: its H3 index. */
  function gnssCellKey(lat, lon, resolution = GNSS_H3_RESOLUTION) {
    return latLngToCell(lat, lon, resolution);
  }

  /**
   * Fold one snapshot into a rolling observation store. Each aircraft counts
   * once per cell per window. Presence and degraded evidence age separately: a
   * degraded report keeps the aircraft degraded in that cell for one window
   * after the report itself, however many healthy reports follow, so an
   * aircraft that loses GNSS mid-cell is not averaged away and a recovered one
   * is not held degraded forever.
   *
   * Every row is dated by when the snapshot was observed, not when it arrived:
   * replaying a cached or stale snapshot never makes its evidence younger, and
   * a snapshot older than the window adds nothing.
   *
   * @param {Map<string, {cell: string, seenAt: number, degradedAt: number|null}>} store
   * @param {ReturnType<typeof normalizeGnssAircraft>} rows
   * @param {number} nowMs
   * @param {{windowMs?: number, resolution?: number, observedAt?: number}} [options]
   *   `observedAt` is the snapshot's observation time (defaults to `nowMs`;
   *   a future time is clamped to `nowMs`, a non-finite one adds nothing).
   * @returns {Map} The same store, pruned to the window.
   */
  function accumulateGnssObservations(
    store,
    rows,
    nowMs,
    {
      windowMs = GNSS_WINDOW_MS,
      resolution = GNSS_H3_RESOLUTION,
      observedAt = nowMs,
    } = {},
  ) {
    const at = Number.isFinite(observedAt) ? Math.min(observedAt, nowMs) : NaN;
    if (Number.isFinite(at) && nowMs - at <= windowMs) {
      for (const row of rows || []) {
        if (!Number.isFinite(row?.lat) || !Number.isFinite(row?.lon)) continue;
        const cell = gnssCellKey(row.lat, row.lon, resolution);
        const key = `${row.hex}|${cell}`;
        const previous = store.get(key);
        const previousDegradedAt = previous?.degradedAt ?? null;
        store.set(key, {
          cell,
          seenAt: Math.max(previous?.seenAt ?? at, at),
          degradedAt: row.degraded
            ? Math.max(previousDegradedAt ?? at, at)
            : previousDegradedAt,
        });
      }
    }
    return pruneGnssObservations(store, nowMs, { windowMs });
  }

  /**
   * Aggregate the observation store into displayable cells, one per H3 cell
   * with at least one aircraft (gpsjam.org has no minimum count). Expects a
   * store already pruned to the window by `accumulateGnssObservations` or
   * `pruneGnssObservations`. `lat`/`lon` is the cell centre and `boundary` its
   * vertices in order (six for a hexagon, five for a pentagon), with
   * longitudes in -180..180; `gnssCellRing` gives the ring to draw.
   *
   * @returns {{id: string, lat: number, lon: number, boundary: {lat: number, lon: number}[], observedAt: number, aircraft: number, degraded: number, percentDegraded: number, level: 'low'|'medium'|'high', state: string, interpretation: string|null}[]}
   */
  function binGnssCells(store) {
    const tallies = new Map();
    for (const { cell, seenAt, degradedAt } of store.values()) {
      const tally = tallies.get(cell) || {
        aircraft: 0,
        degraded: 0,
        observedAt: seenAt,
      };
      tally.observedAt = Math.max(tally.observedAt, seenAt);
      tally.aircraft += 1;
      if (degradedAt != null) tally.degraded += 1;
      tallies.set(cell, tally);
    }
    const cells = [];
    for (const [id, { aircraft, degraded, observedAt }] of tallies) {
      const [lat, lon] = cellToLatLng(id);
      const { percent, level, state, interpretation } = gnssIntegrityLevel(
        aircraft,
        degraded,
      );
      const boundary = cellToBoundary(id).map(([lat, lon]) => ({ lat, lon }));
      // Its Context area and outline are made from `boundary` when read
      // (`GnssCellRecord`).
      const cell = Object.assign(new GnssCellRecord(), {
        id,
        lat,
        lon,
        boundary,
        aircraft,
        degraded,
        observedAt,
        percentDegraded: percent,
        level,
        state,
        interpretation,
      });
      cells.push(cell);
    }
    return cells.sort((a, b) => a.id.localeCompare(b.id));
  }

  return Object.freeze({
    gnssCellKey,
    accumulateGnssObservations,
    binGnssCells,
  });
}

/**
 * A sampled cell as the record its card is built from: the score and band
 * its legend names, the aircraft it rests on, the window they were sampled
 * over and when it was last sampled. It is a sample of the aircraft that
 * reported, not a measurement of the area.
 *
 * @param {ReturnType<ReturnType<typeof createGnssH3Records>['binGnssCells']>[number]} cell
 * @param {{windowMs?: number, source?: string}} [options]
 */
export function gnssAreaRecord(
  cell,
  { windowMs = GNSS_WINDOW_MS, source = 'adsb.lol' } = {},
) {
  return {
    id: cell.id,
    lat: cell.lat,
    lon: cell.lon,
    lowAccuracyPct: cell.percentDegraded,
    scoreBand: cell.level,
    sampledAircraft: cell.aircraft,
    lowAccuracyAircraft: cell.degraded,
    h3Cell: cell.id,
    sampleWindowMin: windowMs / 60_000,
    observedAtMs: cell.observedAt,
    source,
  };
}

/** Legend colors: gpsjam's green / amber / red convention. */
export const GNSS_LEVEL_COLORS = Object.freeze({
  low: '#3fb950',
  medium: '#e3b341',
  high: '#f85149',
});
