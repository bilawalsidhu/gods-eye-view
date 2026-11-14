import {
  distanceKm,
  distanceToSegmentKm,
  headingDelta,
  ringBounds,
  ringContains,
  validPoint,
} from './geometry.js';

/** Every kind of alert, in the order the panel lists them. */
export const ALERT_KINDS = Object.freeze([
  'emergency-squawk',
  'airspace-incursion',
  'orbiting-aircraft',
  'vessel-over-cable',
  'hazard-camera',
  'camera-cue',
  'watch-zone',
]);
const FEET_PER_METER = 1 / 0.3048;

/** The three transponder codes reserved worldwide for emergencies. */
export const EMERGENCY_SQUAWKS = Object.freeze({
  7500: 'unlawful interference',
  7600: 'radio failure',
  7700: 'general emergency',
});

const aircraftName = (aircraft) =>
  aircraft.callsign || aircraft.id || aircraft.icao24;

/**
 * Aircraft currently transmitting an emergency transponder code.
 * @param {Array<object>} aircraft Flight analyst records (need `squawk`).
 */
export function detectEmergencySquawks(aircraft) {
  const alerts = [];
  for (const row of aircraft ?? []) {
    const meaning = EMERGENCY_SQUAWKS[row?.squawk];
    if (!meaning || !row.icao24 || !validPoint(row)) continue;
    alerts.push({
      id: `squawk:${row.icao24}:${row.squawk}`,
      kind: 'emergency-squawk',
      severity: row.squawk === '7600' ? 2 : 3,
      title: `${aircraftName(row)} squawking ${row.squawk}`,
      detail: `Transponder code ${row.squawk}: ${meaning}.`,
      lat: row.lat,
      lon: row.lon,
      altitudeM: Number.isFinite(row.altitudeM) ? row.altitudeM : null,
      subject: { layer: row.military ? 'military' : 'flights', id: row.icao24 },
    });
  }
  return alerts;
}

/**
 * Airborne aircraft inside a flight restriction in effect.
 *
 * Deliberately conservative: an aircraft is reported only when its altitude is
 * known and lies inside limits that are themselves known. A ceiling given
 * above ground level is compared as if the ground were at sea level, so over
 * high terrain a low restriction is under-reported rather than over-reported.
 * Restrictions that bind unmanned aircraft only are skipped. An aircraft
 * inside a restriction may well be authorised (firefighting, law enforcement,
 * the protected flight itself); this reports position, not a violation.
 * @param {Array<object>} aircraft Flight analyst records.
 * @param {Array<object>} restrictions Rows in effect from the airspace layer.
 */
export function detectAirspaceIncursions(aircraft, restrictions) {
  const zones = [];
  for (const row of restrictions ?? []) {
    if (
      row?.type === 'UAS PUBLIC GATHERING' ||
      !Array.isArray(row?.ring) ||
      !Number.isFinite(row.upperFt)
    )
      continue;
    zones.push({ row, bounds: ringBounds(row.ring) });
  }
  const alerts = [];
  if (!zones.length) return alerts;
  for (const plane of aircraft ?? []) {
    if (
      !plane?.icao24 ||
      plane.onGround ||
      !validPoint(plane) ||
      !Number.isFinite(plane.altitudeM)
    )
      continue;
    const altitudeFt = plane.altitudeM * FEET_PER_METER;
    for (const { row, bounds } of zones) {
      if (
        plane.lon < bounds[0] ||
        plane.lon > bounds[2] ||
        plane.lat < bounds[1] ||
        plane.lat > bounds[3] ||
        altitudeFt > row.upperFt ||
        (row.lowerRef === 'MSL' && altitudeFt < row.lowerFt) ||
        !ringContains(row.ring, plane)
      )
        continue;
      alerts.push({
        id: `tfr:${plane.icao24}:${row.stableId}`,
        kind: 'airspace-incursion',
        severity: 2,
        // i18n-ignore: alert records are English data, read by analyst_query
        title: `${aircraftName(plane)} inside ${row.type} TFR ${row.notamId}`,
        detail: `${Math.round(altitudeFt / 100) * 100} ft inside a restriction to ${row.upperFt} ft ${row.upperRef}. May be authorised.`,
        lat: plane.lat,
        lon: plane.lon,
        altitudeM: plane.altitudeM,
        subject: {
          layer: plane.military ? 'military' : 'flights',
          id: plane.icao24,
        },
        related: { layer: 'airspace', id: row.stableId },
      });
    }
  }
  return alerts;
}

/**
 * Remember each aircraft's recent turning so sustained orbits can be reported.
 *
 * An orbit is at least `minTurnDeg` of turning in one direction within
 * `windowMs`, flown inside a circle of `maxRadiusKm`. Holding patterns near
 * airports qualify; that is intended, the alert says what the aircraft is
 * doing and not why.
 */
export function createOrbitTracker({
  windowMs = 15 * 60_000,
  minTurnDeg = 720,
  maxRadiusKm = 20,
  maxGapMs = 120_000,
  maxAircraft = 20_000,
} = {}) {
  /** @type {Map<string, {heading: number, at: number, turns: Array<number[]>}>} */
  const tracks = new Map();

  return {
    /** Feed one snapshot of aircraft; returns the orbit alerts it supports. */
    observe(aircraft, nowMs) {
      const alerts = [];
      for (const row of aircraft ?? []) {
        if (
          !row?.icao24 ||
          row.onGround ||
          !validPoint(row) ||
          !Number.isFinite(row.heading)
        )
          continue;
        let track = tracks.get(row.icao24);
        if (!track || nowMs - track.at > maxGapMs) {
          if (!track && tracks.size >= maxAircraft) continue;
          track = { heading: row.heading, at: nowMs, turns: [] };
          tracks.set(row.icao24, track);
          continue;
        }
        if (nowMs <= track.at) continue;
        const delta = headingDelta(track.heading, row.heading);
        track.heading = row.heading;
        track.at = nowMs;
        // Straight flight needs no memory.
        if (Math.abs(delta) >= 2)
          track.turns.push([nowMs, delta, row.lat, row.lon]);
        while (track.turns.length && nowMs - track.turns[0][0] > windowMs)
          track.turns.shift();
        if (track.turns.length < 4) continue;
        const total = track.turns.reduce((sum, turn) => sum + turn[1], 0);
        if (Math.abs(total) < minTurnDeg) continue;
        const centre = {
          lat:
            track.turns.reduce((sum, turn) => sum + turn[2], 0) /
            track.turns.length,
          lon:
            track.turns.reduce((sum, turn) => sum + turn[3], 0) /
            track.turns.length,
        };
        if (
          track.turns.some(
            (turn) =>
              distanceKm(centre, { lat: turn[2], lon: turn[3] }) > maxRadiusKm,
          )
        )
          continue;
        const minutes = Math.max(
          1,
          Math.round((nowMs - track.turns[0][0]) / 60_000),
        );
        alerts.push({
          id: `orbit:${row.icao24}`,
          kind: 'orbiting-aircraft',
          severity: 1,
          title: `${aircraftName(row)} orbiting`,
          detail: `${(Math.abs(total) / 360).toFixed(1)} turns ${total > 0 ? 'right' : 'left'} in ${minutes} min.`,
          lat: row.lat,
          lon: row.lon,
          altitudeM: Number.isFinite(row.altitudeM) ? row.altitudeM : null,
          subject: {
            layer: row.military ? 'military' : 'flights',
            id: row.icao24,
          },
        });
      }
      for (const [id, track] of tracks)
        if (nowMs - track.at > windowMs) tracks.delete(id);
      return alerts;
    },
    get size() {
      return tracks.size;
    },
    clear() {
      tracks.clear();
    },
  };
}

/**
 * Index submarine cable segments on a coarse grid so a vessel is compared only
 * with cables near it.
 * @param {Array<{id: string, name: string|null, paths: number[][][]}>} cables
 *   Each path is a list of [lon, lat] vertices.
 * @param {{endpointExclusionKm?: number}} [options] Vessels this close to
 *   either end of a cable path are ignored: cables end at landing stations,
 *   where ships anchor and berth for ordinary reasons.
 */
export function createCableIndex(
  cables,
  { cellDeg = 0.25, endpointExclusionKm = 25 } = {},
) {
  const cells = new Map();
  const key = (lon, lat) =>
    `${Math.floor(lon / cellDeg)}:${Math.floor(lat / cellDeg)}`;
  let segments = 0;
  for (const cable of cables ?? []) {
    for (const path of cable?.paths ?? []) {
      if (!Array.isArray(path) || path.length < 2) continue;
      const ends = [
        { lon: path[0][0], lat: path[0][1] },
        { lon: path.at(-1)[0], lat: path.at(-1)[1] },
      ];
      for (let i = 1; i < path.length; i += 1) {
        const a = { lon: path[i - 1][0], lat: path[i - 1][1] };
        const b = { lon: path[i][0], lat: path[i][1] };
        // A segment crossing the antimeridian is skipped, not unwrapped.
        if (!validPoint(a) || !validPoint(b) || Math.abs(a.lon - b.lon) > 180)
          continue;
        const segment = { cable, a, b, ends };
        segments += 1;
        const steps = Math.max(
          1,
          Math.ceil(
            Math.max(Math.abs(a.lon - b.lon), Math.abs(a.lat - b.lat)) /
              (cellDeg / 2),
          ),
        );
        const seen = new Set();
        for (let step = 0; step <= steps; step += 1) {
          const cell = key(
            a.lon + ((b.lon - a.lon) * step) / steps,
            a.lat + ((b.lat - a.lat) * step) / steps,
          );
          if (seen.has(cell)) continue;
          seen.add(cell);
          if (!cells.has(cell)) cells.set(cell, []);
          cells.get(cell).push(segment);
        }
      }
    }
  }
  return {
    segments,
    /** Nearest cable within `withinKm` of a point, or null. */
    nearest(point, withinKm) {
      let best = null;
      const cx = Math.floor(point.lon / cellDeg);
      const cy = Math.floor(point.lat / cellDeg);
      for (let dx = -1; dx <= 1; dx += 1)
        for (let dy = -1; dy <= 1; dy += 1)
          for (const segment of cells.get(`${cx + dx}:${cy + dy}`) ?? []) {
            const km = distanceToSegmentKm(point, segment.a, segment.b);
            if (km > withinKm || (best && km >= best.km)) continue;
            if (
              segment.ends.some(
                (end) => distanceKm(point, end) < endpointExclusionKm,
              )
            )
              continue;
            best = { cable: segment.cable, km };
          }
      return best;
    },
  };
}

/**
 * Remember how long each slow vessel has stayed over a submarine cable.
 *
 * A vessel is reported once it has stayed under `maxSpeedKts` within
 * `withinKm` of the same cable for `minDwellMs`, away from the cable's ends.
 * Cable repair ships, fishing and anchoring all look like this; the alert
 * reports the behaviour, not intent.
 */
export function createCableLoiterTracker({
  withinKm = 1,
  maxSpeedKts = 2,
  minDwellMs = 20 * 60_000,
  maxGapMs = 10 * 60_000,
} = {}) {
  /** @type {Map<string, {cableId: string, since: number, at: number}>} */
  const dwell = new Map();
  return {
    observe(vessels, index, nowMs) {
      const alerts = [];
      const seen = new Set();
      if (index?.segments)
        for (const vessel of vessels ?? []) {
          if (
            !vessel?.mmsi ||
            !validPoint(vessel) ||
            !Number.isFinite(vessel.speedKts) ||
            vessel.speedKts > maxSpeedKts
          )
            continue;
          const near = index.nearest(vessel, withinKm);
          if (!near) continue;
          seen.add(vessel.mmsi);
          const cableId = String(near.cable.id);
          let entry = dwell.get(vessel.mmsi);
          if (
            !entry ||
            entry.cableId !== cableId ||
            nowMs - entry.at > maxGapMs
          ) {
            entry = { cableId, since: nowMs, at: nowMs };
            dwell.set(vessel.mmsi, entry);
          }
          entry.at = nowMs;
          if (nowMs - entry.since < minDwellMs) continue;
          alerts.push({
            id: `cable:${vessel.mmsi}:${cableId}`,
            kind: 'vessel-over-cable',
            severity: 1,
            // i18n-ignore: alert records are English data, read by analyst_query
            title: `${vessel.name || vessel.mmsi} holding over ${near.cable.name || 'a submarine cable'}`,
            detail: `Under ${maxSpeedKts} kn within ${withinKm} km of the cable for ${Math.round((nowMs - entry.since) / 60_000)} min.`,
            lat: vessel.lat,
            lon: vessel.lon,
            altitudeM: null,
            subject: { layer: 'ais-live-vessels', id: vessel.mmsi },
            related: {
              layer: 'telegeography-submarine-cables',
              id: cableId,
            },
          });
        }
      // A vessel that sped up, moved off or left the feed starts over.
      for (const [mmsi, entry] of dwell)
        if (!seen.has(mmsi) && nowMs - entry.at > maxGapMs) dwell.delete(mmsi);
      return alerts;
    },
    get size() {
      return dwell.size;
    },
    clear() {
      dwell.clear();
    },
  };
}
