import {
  satelliteClassText,
  satelliteOrbitClass,
} from '../../data/satelliteClass.js';
import { toLonLatH } from '../../geo/ellipsoid.js';
import { ISS_NORAD } from './policy.js';
import { analystRecordLimit } from '../../data/analystRecordLimit.js';
import {
  cosparIdFromTleLine1,
  satelliteOperator,
  satelliteOwner,
} from './classes.js';
import { answerIndex } from './positionsClient.js';

/**
 * The least wall time between two worker answers for a moving world time,
 * ms: Nearby reads again when one arrives, and a faster clock must not keep
 * the worker busy.
 */
const NEARBY_REFRESH_MS = 1000;

/**
 * Map one catalog satellite to a JSON-safe analyst record (analyst query
 * engine seam). Pure — no Cesium types. Missing/unknown fields are null,
 * never NaN/undefined. `id` is the display name (same convention as
 * vessels); `noradId` is the track_entity key. `source` is set only for a
 * satellite whose elements do not come from CelesTrak (the `classified`
 * group's amateur observers), and is what its card names as the source.
 * @param {Object|null|undefined} raw - {noradId, name, group, source, lat, lon, altitudeM, speedMps}.
 * @returns {{id: string, noradId: string|null, name: string|null,
 *   lat: number|null, lon: number|null, altitudeM: number|null,
 *   speedMps: number|null, satelliteClass: string|null, group: string|null,
 *   source?: string}}
 */
export function mapAnalystRecord(raw) {
  const num = (v) => (Number.isFinite(v) ? v : null);
  const text = (v) => {
    const t = String(v ?? '').trim();
    return t || null;
  };
  const noradNum =
    raw?.noradId == null || raw.noradId === '' ? NaN : Number(raw.noradId);
  const noradId = Number.isFinite(noradNum)
    ? String(Math.trunc(noradNum))
    : text(raw?.noradId);
  const name = text(raw?.name);
  const group = text(raw?.group);
  const groups = Array.isArray(raw?.groups)
    ? raw.groups.map(text).filter(Boolean)
    : null;
  const source = text(raw?.source);
  const isIss = noradNum === ISS_NORAD;
  return {
    id: name || (noradId ? `SAT-${noradId}` : 'SAT-00000'),
    noradId,
    name,
    lat: num(raw?.lat),
    lon: num(raw?.lon),
    altitudeM: num(raw?.altitudeM),
    speedMps: num(raw?.speedMps),
    // Empty records stay class-less; the class table's fallback is VISUAL and
    // must not leak onto a row that has no satellite identity.
    satelliteClass:
      noradId || group
        ? satelliteClassText(text(raw?.satelliteClass), group, {
            isIss,
            localize: false,
            constellation: text(raw?.constellation),
          })
        : null,
    group,
    ...(groups && groups.length ? { groups } : {}),
    ...(source ? { source } : {}),
  };
}

/** Create on-demand analyst snapshots owned by one layer instance. */
export function createRecords({ state, parts }) {
  // A class the user hid stays out of answers too; the tracked one stays.
  function isVisible(noradId) {
    return (
      noradId === state._trackedNorad ||
      parts.controls?._classVisible?.(noradId) !== false
    );
  }

  function catalogRecord(noradId, sat, position) {
    return mapAnalystRecord({
      noradId,
      name: sat?.name,
      group: sat?.group,
      constellation: sat?.constellation,
      ...(Array.isArray(sat?.groups) && sat.groups.length
        ? { groups: sat.groups }
        : {}),
      source: sat?.source,
      satelliteClass: sat?.satelliteClass,
      ...position,
    });
  }

  function analystGeo(noradId, sat, now) {
    const pos = sat?.satrec
      ? parts.orbits.propagatePosition(sat.satrec, now)
      : null;
    return positionGeo(noradId, pos);
  }

  /**
   * A record's position from a propagated one (`propagatePosition`'s, or the
   * positions worker's, which gives the same numbers), else from the drawn
   * dot.
   */
  function positionGeo(noradId, pos) {
    if (
      pos &&
      Number.isFinite(pos.latitude) &&
      Number.isFinite(pos.longitude)
    ) {
      return {
        lat: pos.latitude,
        lon: pos.longitude,
        altitudeM: pos.altitude,
        speedMps: Number.isFinite(pos.speedMps) ? pos.speedMps : null,
      };
    }
    const position = parts.rendering._pointPosition(noradId);
    if (!position) return null;
    const carto = toLonLatH(position);
    if (!carto) return null;
    return {
      lat: carto.lat,
      lon: carto.lon,
      altitudeM: carto.height,
      speedMps: null,
    };
  }

  /**
   * Visit the shown satellites, the tracked one first, then the core
   * catalog, then the dense extras, until `take(noradId, sat)` has said
   * true (taken) `maxCount` times. `sat` is read for `take` after the
   * visibility check (which reads the catalog), and is valid only during it.
   */
  function eachShown(maxCount, take) {
    const limit = analystRecordLimit(maxCount, { fallback: 2000, min: 1 });
    let taken = 0;
    const emit = (noradId) => {
      if (taken >= limit) return false;
      if (!isVisible(noradId)) return true;
      if (take(noradId, state._catalog.get(noradId))) taken++;
      return taken < limit;
    };
    const trackedId = state._trackedNorad;
    if (
      trackedId !== null &&
      trackedId !== undefined &&
      state._catalog.has(trackedId)
    )
      emit(trackedId);
    // forEach, not for...of: an entry pair a satellite was made on each read.
    let open = true;
    state._catalog.forEach((sat, noradId) => {
      if (!open || noradId === trackedId || sat?.group === 'dense') return;
      open = emit(noradId);
    });
    if (taken < limit) {
      open = true;
      state._catalog.forEach((sat, noradId) => {
        if (!open || noradId === trackedId || sat?.group !== 'dense') return;
        open = emit(noradId);
      });
    }
  }

  /**
   * The shown satellites' records, in `eachShown`'s order, each placed by
   * `geoOf(noradId, sat)` (null leaves it out).
   */
  function collectRecords(maxCount, geoOf) {
    const result = [];
    eachShown(maxCount, (noradId, sat) => {
      const pos = geoOf(noradId, sat);
      if (!pos) return false;
      result.push(catalogRecord(noradId, sat, pos));
      return true;
    });
    return result;
  }

  function getAnalystRecords(maxCount = 2000) {
    if (!state._enabled || !state._catalog.size) return [];
    const now = new Date(state.now());
    return collectRecords(maxCount, (noradId, sat) =>
      analystGeo(noradId, sat, now),
    );
  }

  /**
   * Nearby's light points, one per catalog satellite, made once for the
   * catalog (and revision) they are for and updated in place by each read:
   * `{noradId, lat, lon, altitudeM, speedMps}`. A point keeps the NORAD id,
   * not the catalog entry, which is valid only until the catalog's next read. Every number stays a
   * number (NaN for none), so writing one changes the point in place.
   */
  const nearbyPoints = new Map();
  let nearbyCatalog = null;
  let nearbyCatalogRevision;
  /**
   * The points the last getNearbyRecords handed out: the list is reused,
   * written by index and cut to length at the end, so its storage stays.
   */
  const nearbyPointList = [];
  let nearbyPointCount = 0;
  /** The answer getNearbyRecords is reading, and whether it lacked one. */
  let readingAnswer = null;
  let answerLacked = false;

  /** Builds a light point's record: the one collectRecords would make. */
  const nearbySource = {
    recordForPoint(point) {
      return catalogRecord(point.noradId, state._catalog.get(point.noradId), {
        lat: point.lat,
        lon: point.lon,
        altitudeM: point.altitudeM,
        speedMps: Number.isFinite(point.speedMps) ? point.speedMps : null,
      });
    },
  };

  /** A satellite's light point, made the first time it is asked for. */
  function nearbyPoint(noradId) {
    let point = nearbyPoints.get(noradId);
    if (point === undefined) {
      point = {
        noradId,
        lat: NaN,
        lon: NaN,
        altitudeM: NaN,
        speedMps: NaN,
      };
      nearbyPoints.set(noradId, point);
    }
    nearbyPointList[nearbyPointCount++] = point;
    return point;
  }

  // mapAnalystRecord reads any number that is not finite as null: a point
  // keeps NaN for those, so its fields only ever hold numbers.
  const numberOrNaN = (value) => (Number.isFinite(value) ? value : NaN);

  /**
   * `eachShown`'s step for Nearby: places a satellite as collectRecords
   * would from the answer (positionGeo: the worker's position, else the
   * drawn dot), and lists its point when that record has a position.
   */
  function takeNearbyPoint(noradId, sat) {
    if (sat?.satrec) {
      const answer = readingAnswer;
      const i = answerIndex(answer, noradId);
      if (i === undefined) {
        answerLacked = true;
        return false;
      }
      if (
        i >= 0 &&
        Number.isFinite(answer.lat[i]) &&
        Number.isFinite(answer.lon[i])
      ) {
        // Copied from the answer's arrays straight into the point.
        const point = nearbyPoint(noradId);
        point.lat = answer.lat[i];
        point.lon = answer.lon[i];
        point.altitudeM = numberOrNaN(answer.altitudeM[i]);
        point.speedMps = numberOrNaN(answer.speedMps[i]);
        return true;
      }
    }
    const geo = positionGeo(noradId, null);
    if (!geo) return false;
    // A record without a position is counted but not measured.
    if (Number.isFinite(geo.lat) && Number.isFinite(geo.lon)) {
      const point = nearbyPoint(noradId);
      point.lat = geo.lat;
      point.lon = geo.lon;
      point.altitudeM = numberOrNaN(geo.altitudeM);
      point.speedMps = NaN;
    }
    return true;
  }

  /**
   * What Nearby reads, placed by the positions worker's latest answer
   * instead of propagating on the main thread: light points, one for each
   * record with a position that getAnalystRecords gives for the time the
   * answer was computed for (`atMs`), in the same order, and a `source`
   * whose `recordForPoint(point)` builds that record. The points and their
   * list are reused and updated by the next call: read them before calling
   * again. Asks the worker again when the answer is for another catalog,
   * leaves out a shown satellite, or is for another time and at least
   * NEARBY_REFRESH_MS old; the records revision moves when it answers.
   * `{pending: true}` until a first answer; null where no worker runs, for
   * the caller to read getAnalystRecords instead.
   * @param {number} [maxCount]
   * @returns {?({source: {recordForPoint: (point: object) => object},
   *   points: Array<object>, atMs: number}|{pending: true})}
   */
  function getNearbyRecords(maxCount = 2000) {
    const positions = parts.positions;
    if (!positions?.available() || !state._enabled || !state._catalog.size)
      return null;
    const answer = positions.latest();
    if (
      nearbyCatalog !== state._catalog ||
      nearbyCatalogRevision !== state._catalogRevision
    ) {
      nearbyPoints.clear();
      nearbyCatalog = state._catalog;
      nearbyCatalogRevision = state._catalogRevision;
    }
    nearbyPointCount = 0;
    answerLacked = false;
    if (answer) {
      readingAnswer = answer;
      try {
        eachShown(maxCount, takeNearbyPoint);
      } finally {
        readingAnswer = null;
      }
    }
    if (nearbyPointList.length !== nearbyPointCount)
      nearbyPointList.length = nearbyPointCount;
    const now = state.now();
    if (
      !answer ||
      answerLacked ||
      !positions.isCurrent(answer) ||
      (answer.atMs !== now &&
        Date.now() - answer.receivedAtMs >= NEARBY_REFRESH_MS)
    )
      positions.request(now, isVisible);
    if (!positions.available()) return null;
    return answer
      ? { source: nearbySource, points: nearbyPointList, atMs: answer.atMs }
      : { pending: true };
  }

  // The names that read as a number, of the catalog (and revision) listed:
  // the list a card is found in matches a name as it does a NORAD id.
  const numberNames = new Set();
  let numberNamesCatalog = null;
  let numberNamesRevision;
  function namedAsNumber(key) {
    if (
      numberNamesCatalog !== state._catalog ||
      numberNamesRevision !== state._catalogRevision
    ) {
      numberNames.clear();
      state._catalog.forEach((sat) => {
        const name = String(sat?.name ?? '').trim();
        if (/^\d+$/.test(name)) numberNames.add(name);
      });
      numberNamesCatalog = state._catalog;
      numberNamesRevision = state._catalogRevision;
    }
    return numberNames.has(key);
  }

  /**
   * One satellite's record for its card, by its NORAD id: the one
   * `getAnalystRecords` lists for it, without making every other's
   * (`findRecord` asks for it first, on each of an open card's reads).
   * Undefined, left to that list, wherever it could answer otherwise: a key
   * that is no NORAD id held, a satellite not shown or not placed, or one
   * another satellite's name reads as.
   * @param {string|number} key
   * @returns {Object|undefined}
   */
  function getContextRecord(key) {
    try {
      if (!state._enabled || !state._catalog.size) return undefined;
      const noradId = Number(key);
      if (String(noradId) !== String(key) || !state._catalog.has(noradId))
        return undefined;
      if (!isVisible(noradId) || namedAsNumber(String(key))) return undefined;
      const sat = state._catalog.get(noradId);
      const pos = analystGeo(noradId, sat, new Date(state.now()));
      if (!pos) return undefined;
      const record = catalogRecord(noradId, sat, pos);
      return record.lat !== null && record.lon !== null ? record : undefined;
    } catch {
      // The list handles a satellite that fails to read.
      return undefined;
    }
  }

  /** The widest standard swath of a sensor-pack entry, in km, or null. */
  function widestSwathKm(sensor) {
    const widths = (sensor?.modes || [])
      .map((mode) => mode.swathKm)
      .filter((km) => Number.isFinite(km) && km > 0);
    return widths.length ? Math.max(...widths) : null;
  }

  /**
   * What a satellite is and where it came from, for its Context card: its
   * orbit (class and inclination, from its elements) and its launch and type
   * (from the SATCAT and UCS records the layer read). Fields not known are
   * null. Null for a satellite the layer does not hold.
   * @param {string|number} noradId
   * @returns {?{orbitClass: ?string, inclinationDeg: ?number,
   *   launchDate: ?string, owner: ?string, ownerCountryCode: ?string,
   *   operator: ?string, objectType: ?string, cosparId: ?string,
   *   opsStatus: ?string, sensor: ?{label: ?string, swathKm: ?number,
   *   imaging: import('./sensors.js').ImagingSensor}}}
   */
  function describeSatellite(noradId) {
    const sat = state._catalog.get(Number(noradId));
    if (!sat) return null;
    const satrec = sat.satrec || null;
    const inclination = Number(satrec?.inclo);
    const orbitClass = sat.orbitClass ?? satelliteOrbitClass(satrec);
    const owner = satelliteOwner({
      ucs: sat.ucs,
      satcat: sat.satcat,
      satelliteClass: sat.satelliteClass,
    });
    const text = (value) => {
      const shown = String(value ?? '').trim();
      return shown || null;
    };
    return {
      orbitClass,
      inclinationDeg: Number.isFinite(inclination)
        ? (inclination * 180) / Math.PI
        : null,
      launchDate: text(sat.satcat?.launchDate),
      owner: text(owner?.label),
      ownerCountryCode: text(owner?.countryCode) || text(sat.countryCode),
      operator: text(
        satelliteOperator({ ucs: sat.ucs, satelliteClass: sat.satelliteClass }),
      ),
      objectType: text(sat.satcat?.objectType),
      cosparId:
        text(sat.satcat?.cosparId) ||
        text(sat.cosparId) ||
        cosparIdFromTleLine1(sat.line1),
      opsStatus: text(sat.satcat?.opsStatus),
      // Its imaging sensor, when the bundled pack knows it: the widest
      // standard swath is the ground it can image as it passes.
      sensor: sat.sensor
        ? {
            label: text(sat.sensor.sensor) || text(sat.sensor.label),
            swathKm: widestSwathKm(sat.sensor),
            // The pack entry itself, for drawing what it images
            // (src/satelliteSensorVolume.js).
            imaging: sat.sensor,
          }
        : null,
    };
  }
  /**
   * A satellite's ground track around a time, for its Context preview: a
   * half orbit behind and one and a quarter ahead of `atMs` (orbits.js
   * `computeGroundTrack`), keyed by the satellite and the time it is for,
   * so a reader can tell a track for another satellite or instant.
   * @param {string|number} noradId
   * @param {number} [atMs] Epoch ms; the layer's world time by default.
   * @returns {?{noradId: number, atMs: number,
   *   points: Array<{latitude: number, longitude: number, atMs: number}>}}
   *   Null for a satellite the layer does not hold, or with under two points.
   */
  function describeGroundTrack(noradId, atMs) {
    const id = Number(noradId);
    const sat = state._catalog.get(id);
    if (!sat?.satrec || !parts.orbits?.computeGroundTrack) return null;
    const at = Number.isFinite(atMs) ? atMs : state.now();
    const points = parts.orbits.computeGroundTrack(sat.satrec, at);
    return points.length >= 2 ? { noradId: id, atMs: at, points } : null;
  }

  /**
   * In-view records use the drawn standalone points. When points are hidden,
   * use current orbital positions with the caller's record limit.
   * @param {number} [maxCount] Limit for the analytic fallback.
   * @returns {Array<object>}
   */
  function getViewRecords(maxCount) {
    if (state._params?.showPoints === false) return getAnalystRecords(maxCount);
    if (!state._enabled || !state._catalog.size) return [];
    const result = [];
    for (const [noradId] of state._catalog) {
      if (!isVisible(noradId)) continue;
      const position = parts.rendering._pointPosition?.(noradId);
      const carto = position ? toLonLatH(position) : null;
      if (!carto || !Number.isFinite(carto.lat) || !Number.isFinite(carto.lon))
        continue;
      // Read after the visibility check, which reads the catalog.
      result.push(
        catalogRecord(noradId, state._catalog.get(noradId), {
          lat: carto.lat,
          lon: carto.lon,
          altitudeM: carto.height,
          speedMps: null,
        }),
      );
    }
    return result;
  }

  return {
    getAnalystRecords,
    getContextRecord,
    getNearbyRecords,
    getViewRecords,
    describeSatellite,
    describeGroundTrack,
  };
}
