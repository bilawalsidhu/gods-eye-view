/** Space queries: launches, satellite passes, imaging overpasses and satellites overhead. */

import { suggestView } from '../views.js';
import { twoline2satrec } from 'satellite.js';
import {
  findNextSatellitePass,
  lookAnglesAt,
  observerSolarElevation,
} from '../../data/satellitePass.js';
import { parseTleText, tleCatalogNumber } from '../../sources/tle.js';
import { POINT_SCHEMA, resolvePoint } from '../area.js';
import { defineTool, ToolError } from '../catalog.js';
import { LIMIT_SCHEMA, capRows, countNoun, isoTime } from '../results.js';
import { roundHeadingDegrees } from '../../data/headingDegrees.js';

const text = (value) => (typeof value === 'string' && value ? value : null);

export const getRecentLaunches = defineTool({
  name: 'get_recent_launches',
  title: 'Recent launches',
  description:
    'Orbital launches from Launch Library 2 over the last 30 days, newest ' +
    'first, with provider, rocket, pad, mission and outcome.',
  inputSchema: {
    type: 'object',
    properties: { limit: LIMIT_SCHEMA },
    additionalProperties: false,
  },
  requires: ['launches'],
  async run(args, { services, signal }) {
    const { payload, stale } = services.launches.getLaunchSnapshot
      ? await services.launches.getLaunchSnapshot({ signal })
      : {
          payload: await services.launches.getLaunches({ signal }),
          stale: false,
        };
    const launches = Array.isArray(payload) ? payload : payload.results;
    if (!Array.isArray(launches))
      throw new ToolError('malformed', 'The launch feed returned no launches');
    const rows = launches
      .map((launch) => ({
        id: text(launch?.id),
        name: text(launch?.name),
        time: text(launch?.net),
        status: text(launch?.status?.name),
        provider: text(launch?.launch_service_provider?.name),
        rocket: text(
          launch?.rocket?.configuration?.full_name ??
            launch?.rocket?.configuration?.name,
        ),
        pad: text(launch?.pad?.name),
        location: text(launch?.pad?.location?.name),
        mission: text(launch?.mission?.name),
        orbit: text(launch?.mission?.orbit?.name),
      }))
      .filter((launch) => launch.name)
      .sort((a, b) => String(b.time).localeCompare(String(a.time)));
    const result = capRows(rows, args.limit);
    return {
      summary:
        `${countNoun(rows.length, 'launch', 'launches')} in the last 30 days${rows[0] ? `; latest ${rows[0].name}` : ''}` +
        (stale ? ' (data may be stale).' : '.'),
      data: {
        view: suggestView(services, {
          point: { lat: 20, lon: 0 },
          altitudeM: 15_000_000,
          layers: ['rocket-launches'],
        }),
        ...result,
        stale,
      },
    };
  },
});

// Groups served by the satellite catalog route; `stations` includes the ISS.
const GROUPS = [
  'stations',
  'visual',
  'gps-ops',
  'glo-ops',
  'galileo',
  'geo',
  'starlink',
  'resource',
];
const ISS_NORAD = 25544;
const COMPASS = [
  'N',
  'NNE',
  'NE',
  'ENE',
  'E',
  'ESE',
  'SE',
  'SSE',
  'S',
  'SSW',
  'SW',
  'WSW',
  'W',
  'WNW',
  'NW',
  'NNW',
];
const GROUP_SCHEMA = {
  type: 'string',
  enum: GROUPS,
  description: 'CelesTrak group to search (default "stations").',
};

const compass = (degrees) =>
  COMPASS[Math.round((((degrees % 360) + 360) % 360) / 22.5) % 16];
const round = (value, digits) =>
  Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
const nowMs = (services) => services.clock?.now() ?? Date.now();

/** A view following a satellite from above an observer. */
function followSatellite(services, point, satellite) {
  return satellite.norad
    ? suggestView(services, {
        point,
        altitudeM: 3_000_000,
        follow: { kind: 'satellite', id: String(satellite.norad) },
      })
    : null;
}

async function readCatalog(services, group, signal) {
  const result = await services.satellites.readGroup(group, { signal });
  if (!result.ok)
    throw new ToolError(
      'unavailable',
      `The ${group} satellite catalog is unavailable (HTTP ${result.status})`,
    );
  const entries = parseTleText(result.text).flatMap((entry) => {
    try {
      return [
        {
          ...entry,
          norad: tleCatalogNumber(entry.line1),
          satrec: twoline2satrec(entry.line1, entry.line2),
        },
      ];
    } catch {
      return [];
    }
  });
  // The proxy serves its last copy when CelesTrak is down; old orbital
  // elements make predictions drift.
  return { entries, stale: result.stale === true };
}

function matchSatellite(entries, wanted) {
  if (wanted == null)
    return entries.find((entry) => entry.norad === ISS_NORAD) ?? null;
  const text = String(wanted).trim().toUpperCase();
  const number = /^\d+$/.test(text) ? Number(text) : null;
  return (
    entries.find((entry) => number != null && entry.norad === number) ??
    entries.find((entry) => entry.name.toUpperCase() === text) ??
    entries.find((entry) => entry.name.toUpperCase().includes(text)) ??
    null
  );
}

export const nextSatellitePass = defineTool({
  name: 'next_satellite_pass',
  title: 'Next satellite pass',
  description:
    'When a satellite next rises over an observer, with rise, peak and set ' +
    'times, peak elevation, rise direction and naked-eye visibility. Defaults ' +
    'to the International Space Station.',
  inputSchema: {
    type: 'object',
    properties: {
      location: POINT_SCHEMA,
      satellite: {
        type: 'string',
        minLength: 1,
        maxLength: 80,
        description:
          'Satellite name or NORAD catalog number (default the ISS).',
      },
      group: GROUP_SCHEMA,
      min_elevation_deg: { type: 'number', minimum: 0, maximum: 80 },
      visible_only: {
        type: 'boolean',
        description: 'Only passes visible to the naked eye.',
      },
      hours: { type: 'number', minimum: 1, maximum: 72 },
    },
    required: ['location'],
    additionalProperties: false,
  },
  requires: ['satellites'],
  async run(args, { services, signal }) {
    const point = await resolvePoint(args.location, { services, signal });
    const group = args.group ?? 'stations';
    const { entries, stale } = await readCatalog(services, group, signal);
    const staleNote = stale ? ' (orbit data may be stale)' : '';
    const satellite = matchSatellite(entries, args.satellite);
    if (!satellite)
      throw new ToolError(
        'invalid_arguments',
        `No satellite matching "${args.satellite ?? 'ISS'}" is in the ${group} group`,
      );
    const hours = args.hours ?? 24;
    const pass = findNextSatellitePass({
      satrec: satellite.satrec,
      latDeg: point.lat,
      lonDeg: point.lon,
      fromMs: nowMs(services),
      minElevDeg: args.min_elevation_deg ?? 10,
      horizonHours: hours,
      requireVisible: args.visible_only === true,
    });
    const name = satellite.name;
    if (!pass)
      return {
        summary: `${name} has no ${args.visible_only ? 'visible ' : ''}pass over ${point.label} in the next ${hours} hours${staleNote}.`,
        data: {
          view: followSatellite(services, point, satellite),
          stale,
          location: point,
          satellite: name,
          norad: satellite.norad,
          pass: null,
        },
      };
    return {
      summary:
        `${name} next rises over ${point.label} at ${isoTime(pass.riseMs)} in the ${compass(pass.riseAzDeg)}, ` +
        `peaking at ${Math.round(pass.maxElevDeg)}°` +
        `${pass.visible ? '; visible to the naked eye' : ''}${staleNote}.`,
      data: {
        view: followSatellite(services, point, satellite),
        stale,
        location: point,
        satellite: name,
        norad: satellite.norad,
        pass: {
          rise: isoTime(pass.riseMs),
          peak: isoTime(pass.maxElevMs),
          set: isoTime(pass.setMs),
          max_elevation_deg: round(pass.maxElevDeg, 1),
          rise_azimuth_deg: roundHeadingDegrees(pass.riseAzDeg),
          rise_direction: compass(pass.riseAzDeg),
          visible: pass.visible,
        },
      },
    };
  },
});

/**
 * Open-data optical imagers whose scenes the Recent Imagery layer shows, with
 * the swath each images and its nominal orbit height.
 */
export const OPEN_IMAGERS = Object.freeze([
  {
    match: /^SENTINEL-2[A-D]$/,
    product: 'HLS S30',
    swathKm: 290,
    altitudeKm: 786,
  },
  {
    match: /^LANDSAT [89]$/,
    product: 'HLS L30',
    swathKm: 185,
    altitudeKm: 705,
  },
]);
const EARTH_RADIUS_KM = 6371;
const PASS_SEARCH_WINDOW_HOURS = 72;
const PASS_SEARCH_ELEVATION_DEG = 60;
/** The sun must be this high at the target for a usable optical image. */
const IMAGING_MIN_SUN_ELEVATION_DEG = 10;

/**
 * The lowest peak elevation at which a point is still inside a nadir imager's
 * swath: the elevation of the satellite seen from the swath edge.
 */
export function swathEdgeElevationDeg({ swathKm, altitudeKm }) {
  const central = swathKm / 2 / EARTH_RADIUS_KM;
  return (
    (Math.atan(
      (Math.cos(central) - EARTH_RADIUS_KM / (EARTH_RADIUS_KM + altitudeKm)) /
        Math.sin(central),
    ) *
      180) /
    Math.PI
  );
}

/**
 * Daylight passes of one imager that put a point inside its swath.
 * @returns {Array<{peakMs: number, maxElevDeg: number, sunElevDeg: number}>}
 */
export function imagingOverpasses({
  satrec,
  imager,
  latDeg,
  lonDeg,
  fromMs,
  hours,
  maxPasses = 6,
}) {
  const untilMs = fromMs + hours * 3_600_000;
  const swathElevDeg = swathEdgeElevationDeg(imager);
  const passes = [];
  let cursor = fromMs;
  while (cursor < untilMs && passes.length < maxPasses) {
    // The pass finder looks at most three days ahead, so search in windows.
    const windowHours = Math.min(
      PASS_SEARCH_WINDOW_HOURS,
      (untilMs - cursor) / 3_600_000,
    );
    // Search at a lower elevation than the swath needs: a pass that only
    // clips the swath edge is above that edge for seconds and would slip
    // between coarse samples.
    const pass = findNextSatellitePass({
      satrec,
      latDeg,
      lonDeg,
      fromMs: cursor,
      minElevDeg: PASS_SEARCH_ELEVATION_DEG,
      horizonHours: windowHours,
    });
    if (!pass) {
      cursor += windowHours * 3_600_000;
      continue;
    }
    const sunElevDeg = observerSolarElevation(latDeg, lonDeg, pass.maxElevMs);
    if (
      pass.maxElevDeg >= swathElevDeg &&
      sunElevDeg >= IMAGING_MIN_SUN_ELEVATION_DEG
    )
      passes.push({
        peakMs: pass.maxElevMs,
        maxElevDeg: pass.maxElevDeg,
        sunElevDeg,
      });
    // Step past this pass; the next overhead pass is at least an orbit away.
    cursor = Math.max(pass.setMs, cursor) + 10 * 60_000;
  }
  return passes;
}

export const nextImagingOverpass = defineTool({
  name: 'next_imaging_overpass',
  title: 'Next imaging satellite overpass',
  description:
    'When the open-data optical imaging satellites (Sentinel-2A/B/C and ' +
    'Landsat 8/9, the sources of the Recent Imagery layer) will next pass ' +
    'with a location inside their swath in daylight, soonest first. This is ' +
    'an orbit prediction, not a tasking schedule: it does not know about ' +
    'cloud cover or whether the satellite records that pass, and processed ' +
    'imagery reaches Recent Imagery days later.',
  inputSchema: {
    type: 'object',
    properties: {
      location: POINT_SCHEMA,
      days: { type: 'number', minimum: 1, maximum: 10 },
      limit: LIMIT_SCHEMA,
    },
    required: ['location'],
    additionalProperties: false,
  },
  requires: ['satellites'],
  async run(args, { services, signal }) {
    const point = await resolvePoint(args.location, { services, signal });
    const days = args.days ?? 5;
    const fromMs = nowMs(services);
    const { entries, stale } = await readCatalog(services, 'resource', signal);
    const rows = [];
    for (const entry of entries) {
      const imager = OPEN_IMAGERS.find(({ match }) =>
        match.test(entry.name.trim().toUpperCase()),
      );
      if (!imager) continue;
      signal?.throwIfAborted();
      for (const pass of imagingOverpasses({
        satrec: entry.satrec,
        imager,
        latDeg: point.lat,
        lonDeg: point.lon,
        fromMs,
        hours: days * 24,
      }))
        rows.push({
          satellite: entry.name.trim(),
          norad: entry.norad,
          product: imager.product,
          time: isoTime(pass.peakMs),
          peak_elevation_deg: round(pass.maxElevDeg, 1),
          sun_elevation_deg: round(pass.sunElevDeg, 0),
          peakMs: pass.peakMs,
        });
    }
    rows.sort((a, b) => a.peakMs - b.peakMs);
    const staleNote = stale ? ' (orbit data may be stale)' : '';
    const next = rows[0];
    return {
      summary: next
        ? `${next.satellite} next images ${point.label} at ${next.time}; ${countNoun(rows.length, 'daylight overpass', 'daylight overpasses')} in the next ${days} days${staleNote}. Orbit prediction only.`
        : `No Sentinel-2 or Landsat daylight overpass of ${point.label} in the next ${days} days${staleNote}.`,
      data: {
        view: suggestView(services, {
          point,
          altitudeM: 400_000,
          layers: ['recent-imagery'],
        }),
        ...capRows(
          rows.map(({ peakMs, ...row }) => row),
          args.limit,
        ),
        stale,
        location: point,
        days,
      },
    };
  },
});

export const satellitesOverhead = defineTool({
  name: 'satellites_overhead',
  title: 'Satellites overhead',
  description:
    'Satellites in a group that are above an observer right now, highest first, ' +
    'with elevation and direction.',
  inputSchema: {
    type: 'object',
    properties: {
      location: POINT_SCHEMA,
      group: GROUP_SCHEMA,
      min_elevation_deg: { type: 'number', minimum: 0, maximum: 90 },
      limit: LIMIT_SCHEMA,
    },
    required: ['location'],
    additionalProperties: false,
  },
  requires: ['satellites'],
  async run(args, { services, signal }) {
    const point = await resolvePoint(args.location, { services, signal });
    const group = args.group ?? 'stations';
    const minimum = args.min_elevation_deg ?? 10;
    const at = nowMs(services);
    const { entries, stale } = await readCatalog(services, group, signal);
    const rows = entries
      .flatMap((entry) => {
        const look = lookAnglesAt(entry.satrec, at, point.lat, point.lon);
        return look && look.elevDeg >= minimum
          ? [
              {
                name: entry.name,
                norad: entry.norad,
                elevation_deg: round(look.elevDeg, 1),
                azimuth_deg: roundHeadingDegrees(look.azDeg),
                direction: compass(look.azDeg),
              },
            ]
          : [];
      })
      .sort((a, b) => b.elevation_deg - a.elevation_deg);
    return {
      summary:
        `${countNoun(rows.length, 'satellite')} from the ${group} group ${rows.length === 1 ? 'is' : 'are'} at least ${minimum}° above ${point.label} at ${isoTime(at)}` +
        (stale ? ' (orbit data may be stale).' : '.'),
      data: {
        view: suggestView(services, {
          point,
          altitudeM: 3_000_000,
          layers: ['satellites'],
        }),
        ...capRows(rows, args.limit),
        stale,
        location: point,
        group,
        at: isoTime(at),
      },
    };
  },
});
