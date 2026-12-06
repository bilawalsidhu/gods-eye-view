/** Space queries: launches, satellite passes and satellites overhead. */

import { suggestView } from '../views.js';
import {
  findNextSatellitePass,
  lookAnglesAt,
} from '../../data/satellitePass.js';
import {
  elementsCatalogNumber,
  parseOrbitalElements,
  satrecFromElements,
} from '../../sources/orbitalElements.js';
import { POINT_SCHEMA, resolvePoint } from '../area.js';
import { defineTool, ToolError } from '../catalog.js';
import { LIMIT_SCHEMA, capRows, countNoun, isoTime } from '../results.js';
import { roundHeadingDegrees } from '../../data/headingDegrees.js';
import { classifySatellite } from '../../layers/satellites/classify.js';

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

// Groups served by the satellite catalog route, the ones the Satellites layer
// loads; `stations` includes the ISS.
const GROUPS = [
  'stations',
  'visual',
  'gps-ops',
  'glo-ops',
  'galileo',
  'geo',
  'starlink',
  'resource',
  'weather',
  'planet',
  'sar',
  'science',
];
// The Satellites layer's categories and the groups their members come in.
const CATEGORY_GROUPS = Object.freeze({
  stations: ['stations'],
  imaging: ['resource', 'weather', 'planet', 'sar'],
  telecom: ['gps-ops', 'glo-ops', 'galileo', 'geo'],
  probes: ['science'],
  starlink: ['starlink'],
});
// A constellation's name, typed as the satellite, means its whole group.
const CONSTELLATIONS = Object.freeze({
  GPS: 'gps-ops',
  GLONASS: 'glo-ops',
  GALILEO: 'galileo',
  STARLINK: 'starlink',
});
// A name is looked up everywhere but Starlink's thousands, unless it says so.
const NAME_GROUPS = GROUPS.filter((group) => group !== 'starlink');
const ISS_NORAD = 25544;
// Fewer revolutions a day than this is a geostationary or other high orbit:
// it hangs in the sky, so "any satellite rises first" never means it.
const MIN_REVS_PER_DAY = 1.5;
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
  const entries = parseOrbitalElements(result.text).flatMap((entry) => {
    try {
      return [
        {
          ...entry,
          norad: elementsCatalogNumber(entry),
          satrec: satrecFromElements(entry),
        },
      ];
    } catch {
      return [];
    }
  });
  // The proxy serves its last copy when CelesTrak is down; old orbital
  // elements make predictions drift.
  return {
    entries: entries.map((entry) => ({ ...entry, group })),
    stale: result.stale === true,
  };
}

/**
 * Several groups' entries, each satellite once. A group whose catalog is
 * unavailable is skipped while another one answers.
 */
async function readCatalogs(services, groups, signal) {
  const reads = await Promise.allSettled(
    groups.map((group) => readCatalog(services, group, signal)),
  );
  if (signal?.aborted) throw signal.reason;
  const read = reads.filter((outcome) => outcome.status === 'fulfilled');
  if (!read.length) throw reads[0].reason;
  const seen = new Set();
  const entries = [];
  for (const { value } of read)
    for (const entry of value.entries) {
      if (seen.has(entry.norad)) continue;
      seen.add(entry.norad);
      entries.push(entry);
    }
  return { entries, stale: read.some(({ value }) => value.stale) };
}

// "Sentinel-2", "sentinel 2" and "SENTINEL-2A" compare as SENTINEL2…
const squash = (text) =>
  String(text)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
// … and "ISS (ZARYA)" is also called ISS.
const baseName = (name) => squash(String(name).replace(/\s*\(.*$/, ''));

/** Every entry the name or NORAD number means, best matches only. */
function matchSatellites(entries, wanted) {
  const text = String(wanted).trim();
  if (/^\d+$/.test(text))
    return entries.filter((entry) => entry.norad === Number(text));
  const want = squash(text);
  if (!want) return [];
  if (want === 'ISS')
    return entries.filter((entry) => entry.norad === ISS_NORAD);
  for (const test of [
    (entry) => squash(entry.name) === want,
    (entry) => baseName(entry.name) === want,
    (entry) => squash(entry.name).includes(want),
  ]) {
    const found = entries.filter(test);
    if (found.length) return found;
  }
  return [];
}

const revsPerDay = (entry) => ((entry.satrec?.no ?? 0) * 1440) / (2 * Math.PI);

// A long search gives the page a frame every so often.
const SLICE_MS = 12;
const yieldToPage = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * The satellite of `candidates` that rises first, and its pass. Among several,
 * one already overhead does not count as rising: its next pass does. Each
 * search stops where the soonest rise so far is, so a large group costs
 * little more than its first few satellites; the winner's pass is then
 * followed in full, as a search cut short ends a pass at its edge.
 */
async function soonestPass(candidates, options, signal) {
  const { fromMs, horizonHours, requireVisible } = options;
  const endMs = fromMs + horizonHours * 3_600_000;
  const several = candidates.length > 1;
  const search = (satrec, startMs, untilMs) =>
    untilMs > startMs
      ? findNextSatellitePass({
          ...options,
          satrec,
          fromMs: startMs,
          horizonHours: (untilMs - startMs) / 3_600_000,
        })
      : null;
  let best = null;
  let started = Date.now();
  for (const entry of candidates) {
    if (signal?.aborted) throw signal.reason;
    const untilMs = best
      ? Math.min(
          endMs,
          best.pass.riseMs +
            // Room for a visible stretch that comes late in a pass.
            (requireVisible ? 1_800_000 : 60_000),
        )
      : endMs;
    let startMs = fromMs;
    let pass = search(entry.satrec, startMs, untilMs);
    if (several && pass && pass.riseMs <= fromMs) {
      startMs = pass.setMs + 1000;
      pass = search(entry.satrec, startMs, untilMs);
    }
    if (pass && (!best || pass.riseMs < best.pass.riseMs))
      best = { entry, pass, startMs };
    if (Date.now() - started > SLICE_MS) {
      await yieldToPage();
      started = Date.now();
    }
  }
  if (!best || !several) return best;
  return {
    entry: best.entry,
    pass: search(best.entry.satrec, best.startMs, endMs) ?? best.pass,
  };
}

/**
 * The satellites a request is about: those its name means, in the category
 * or group it gives, else in every group; with no name, every satellite of
 * the category or group (other than `stations`, the ISS's default); with
 * neither, the ISS.
 */
async function candidatesFor(args, services, signal) {
  const wanted = args.satellite == null ? '' : String(args.satellite).trim();
  const constellation = CONSTELLATIONS[squash(wanted)];
  const category = args.category ?? null;
  let groups;
  let anyOf = false;
  if (constellation && !category) {
    groups = [constellation];
    anyOf = true;
  } else if (category) {
    groups = CATEGORY_GROUPS[category];
    anyOf = !wanted;
  } else if (!wanted && args.group && args.group !== 'stations') {
    groups = [args.group];
    anyOf = true;
  } else if (!wanted) {
    groups = ['stations'];
  } else if (args.group) {
    groups = [args.group];
  } else {
    groups = squash(wanted).includes('STARLINK')
      ? [...NAME_GROUPS, 'starlink']
      : NAME_GROUPS;
  }
  let where = category
    ? `the ${category} category`
    : groups === NAME_GROUPS || groups.length > 2
      ? 'any group'
      : `the ${groups.join(' and ')} group${groups.length > 1 ? 's' : ''}`;
  let { entries, stale } = await readCatalogs(services, groups, signal);
  if (anyOf) {
    const inCategory = category
      ? entries.filter(
          (entry) =>
            classifySatellite({
              noradId: entry.norad,
              name: entry.name,
              group: entry.group,
            }) === category,
        )
      : entries;
    return {
      entries: inCategory.filter(
        (entry) => revsPerDay(entry) >= MIN_REVS_PER_DAY,
      ),
      stale,
      where,
      missing: `No satellite in ${where} passes over a place: all are in high orbits`,
    };
  }
  if (!wanted)
    return {
      entries: entries.filter((entry) => entry.norad === ISS_NORAD),
      stale,
      where,
      missing: 'The ISS is not in the stations catalog right now',
    };
  let found = matchSatellites(entries, wanted);
  // Not in the group asked for: the name may well be in another.
  if (!found.length && args.group && !category) {
    const wider = await readCatalogs(
      services,
      [
        ...NAME_GROUPS,
        ...(squash(wanted).includes('STARLINK') ? ['starlink'] : []),
      ].filter((group) => group !== args.group),
      signal,
    );
    found = matchSatellites(wider.entries, wanted);
    stale ||= wider.stale;
    where = 'any group';
  }
  return {
    entries: found,
    stale,
    where,
    missing: `No satellite matching "${wanted}" is in ${where}`,
  };
}

export const nextSatellitePass = defineTool({
  name: 'next_satellite_pass',
  title: 'Next satellite pass',
  description:
    'When a satellite next rises over an observer, with rise, peak and set ' +
    'times, peak elevation, rise direction and naked-eye visibility. Defaults ' +
    'to the International Space Station. A name matching several satellites ' +
    '(Sentinel-2), a constellation (GPS, Galileo) or a category without a name ' +
    'gives the one that rises first.',
  inputSchema: {
    type: 'object',
    properties: {
      location: POINT_SCHEMA,
      satellite: {
        type: 'string',
        minLength: 1,
        maxLength: 80,
        description:
          'Satellite name or NORAD catalog number (default the ISS); searched in every group unless group or category is given.',
      },
      category: {
        type: 'string',
        enum: Object.keys(CATEGORY_GROUPS),
        description:
          "The Satellites layer's category to search; without a satellite, any satellite in it.",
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
    const candidates = await candidatesFor(args, services, signal);
    const { stale } = candidates;
    const staleNote = stale ? ' (orbit data may be stale)' : '';
    if (!candidates.entries.length)
      throw new ToolError('invalid_arguments', candidates.missing);
    const hours = args.hours ?? 24;
    const found = await soonestPass(
      candidates.entries,
      {
        latDeg: point.lat,
        lonDeg: point.lon,
        fromMs: nowMs(services),
        minElevDeg: args.min_elevation_deg ?? 10,
        horizonHours: hours,
        requireVisible: args.visible_only === true,
      },
      signal,
    );
    const searched = candidates.entries.length;
    const only = searched === 1 ? candidates.entries[0] : null;
    if (!found)
      return {
        summary: `${only ? only.name : `No satellite in ${candidates.where}`} has no ${args.visible_only ? 'visible ' : ''}pass over ${point.label} in the next ${hours} hours${staleNote}.`,
        data: {
          view: only ? followSatellite(services, point, only) : null,
          stale,
          location: point,
          satellite: only?.name ?? null,
          norad: only?.norad ?? null,
          searched,
          pass: null,
        },
      };
    const { entry: satellite, pass } = found;
    const name = satellite.name;
    const among = searched > 1 ? ` (the first of ${searched} satellites)` : '';
    return {
      summary:
        `${name}${among} next rises over ${point.label} at ${isoTime(pass.riseMs)} in the ${compass(pass.riseAzDeg)}, ` +
        `peaking at ${Math.round(pass.maxElevDeg)}°` +
        `${pass.visible ? '; visible to the naked eye' : ''}${staleNote}.`,
      data: {
        view: followSatellite(services, point, satellite),
        stale,
        location: point,
        satellite: name,
        norad: satellite.norad,
        searched,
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
