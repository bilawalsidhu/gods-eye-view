/** Maritime queries over the live vessel source (src/sources/live). */

import { suggestView } from '../views.js';
import { defineTool, ToolError } from '../catalog.js';
import {
  AREA_SCHEMA,
  areaCenter,
  areaContains,
  areaRadiusKm,
  countedOver,
  countedWhere,
  distanceKm,
  resolveArea,
} from '../area.js';
import {
  LIMIT_SCHEMA,
  breakdown,
  breakdownPhrase,
  capRows,
  countNoun,
  isoTime,
  numericSummary,
  thinEvenly,
} from '../results.js';
import { roundHeadingDegrees } from '../../data/headingDegrees.js';
import { isVessel, normalizeVesselType } from '../../data/vesselTypes.js';

const MMSI_SCHEMA = Object.freeze({
  type: 'string',
  pattern: '^\\d{5,10}$',
  description: 'Maritime Mobile Service Identity, such as "366999712".',
});
const VESSEL_ID_SCHEMA = Object.freeze({
  type: 'string',
  minLength: 1,
  maxLength: 128,
  description:
    'The vessel id a vessel search returned. Vessels can share an MMSI; ' +
    'the id names one of them.',
});
const MAX_TRACK_POINTS = 200;
const ALL_VESSELS = 1_000_000;

const round = (value, digits) =>
  Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
const text = (value) => (typeof value === 'string' && value ? value : null);
// AIS sends ship types as ITU-R M.1371 codes ("70" to "79" are all cargo), so
// a code reads as its family ("CARGO"), which is what group_by counts and the
// type filter matches; text types pass through. Type 0 is "not available" and
// reads as unknown.
const vesselType = (value) => normalizeVesselType(text(value) ?? '') || null;

// Crews type the destination by hand; one with no letters ("0", "---") names
// no port and reads as unknown.
const vesselDestination = (value) => {
  const destination = text(value);
  return destination && /\p{L}/u.test(destination) ? destination : null;
};

// `id` is the vessel's key; `mmsi` is its MMSI when known (vessels can share
// one), else null.
function vesselRow(record, from) {
  const point = { lat: record.latitude, lon: record.longitude };
  return {
    id: record.id,
    mmsi: text(record.mmsi),
    name: text(record.name),
    imo: text(record.imo),
    type: vesselType(record.type),
    destination: vesselDestination(record.destination),
    lat: round(record.latitude, 5),
    lon: round(record.longitude, 5),
    speed_mps: round(record.speedMps, 1),
    course_deg: roundHeadingDegrees(record.courseDeg),
    heading_deg: roundHeadingDegrees(record.headingDeg),
    observed_at: isoTime(record.observedAtMs),
    ...(from ? { distance_km: round(distanceKm(from, point), 1) } : {}),
  };
}

/**
 * Every vessel the source retains, or with `area`, every vessel around it.
 * The source's default is the newest few thousand, which can leave out a
 * vessel the server still holds; asking for more than any server keeps lets
 * the server return all of them. The area lets a server answer for that
 * place alone; callers still keep only the vessels inside it.
 */
async function readVessels(services, signal, area) {
  const center = area ? areaCenter(area) : null;
  const snapshot = await services.vessels.getSnapshot(
    {
      maxRows: ALL_VESSELS,
      ...(center
        ? {
            area: {
              lat: center.lat,
              lon: center.lon,
              radiusKm: areaRadiusKm(area),
            },
          }
        : {}),
    },
    { signal },
  );
  if (snapshot.transportStatus === 'config-error')
    throw new ToolError(
      'unavailable',
      `The ship feed is not set up: ${snapshot.feedError}`,
    );
  return snapshot;
}

/**
 * The circle a feed that reads by area has read, when that is less than all of
 * `area`, else null. Throws when it read none of it: what it holds is of other
 * places.
 */
function partRead(snapshot, area) {
  const read = snapshot.areaRead;
  if (read === undefined) return null;
  if (!read)
    throw new ToolError(
      'unavailable',
      'Ships in this area could not be read just now. Try again in a minute',
    );
  // The radius is asked for in tenths of a kilometre.
  return read.radiusKm + 0.1 < areaRadiusKm(area) ? read : null;
}

function snapshotInfo(snapshot) {
  return {
    source: snapshot.source ?? null,
    coverage: snapshot.coverage ?? null,
    observed_at: isoTime(snapshot.observedAtMs),
    freshness: snapshot.freshness ?? 'unknown',
    ...(snapshot.areaRead && {
      read_within: {
        lat: round(snapshot.areaRead.lat, 4),
        lon: round(snapshot.areaRead.lon, 4),
        radius_km: round(snapshot.areaRead.radiusKm, 1),
      },
    }),
  };
}

export const vesselsInArea = defineTool({
  name: 'vessels_in_area',
  title: 'Vessels in an area',
  description:
    'Ships currently reported by AIS inside an area, nearest the center ' +
    'first, optionally filtered by vessel type. A place name is counted over ' +
    'a box around it, not its outline; say so in the answer. Buoys, beacons and other ' +
    'aids to navigation are not ships and are left out. group_by counts every matched ' +
    'ship by type or destination, and stats summarizes their speed; both ' +
    'cover all matches, not just the rows returned.',
  inputSchema: {
    type: 'object',
    properties: {
      area: AREA_SCHEMA,
      type: {
        type: 'string',
        minLength: 1,
        maxLength: 40,
        description: 'Vessel type to match, such as "tanker" or "cargo".',
      },
      group_by: {
        type: 'string',
        enum: ['type', 'destination'],
        description: 'Count matched vessels by this field, largest first.',
      },
      stats: {
        type: 'boolean',
        description: 'Summarize speed over matched vessels.',
      },
      limit: LIMIT_SCHEMA,
    },
    required: ['area'],
    additionalProperties: false,
  },
  requires: ['vessels'],
  async run(args, { services, signal }) {
    const area = await resolveArea(args.area, { services, signal });
    const center = areaCenter(area);
    const snapshot = await readVessels(services, signal, area);
    const part = partRead(snapshot, area);
    const wanted = args.type?.toLowerCase();
    const rows = snapshot.records
      .filter(
        (record) =>
          // A buoy, station, SAR aircraft or distress beacon in the feed is
          // not a ship to count.
          isVessel(record) &&
          areaContains(area, { lat: record.latitude, lon: record.longitude }) &&
          // Ships held from another read are not a count of this place.
          (!part ||
            distanceKm(part, { lat: record.latitude, lon: record.longitude }) <=
              part.radiusKm) &&
          (!wanted ||
            (vesselType(record.type) ?? '').toLowerCase().includes(wanted)),
      )
      .map((record) => vesselRow(record, center))
      .sort((a, b) => a.distance_km - b.distance_km);
    const kind = args.type ? `${args.type} vessel` : 'vessel';
    const isPlace = args.area.place != null;
    const groups = args.group_by ? breakdown(rows, args.group_by) : null;
    return {
      summary:
        `${countNoun(rows.length, kind)} in ${countedWhere(area, isPlace)}` +
        (groups ? breakdownPhrase(groups, args.group_by) : '') +
        (snapshot.freshness === 'stale' ? ' (data may be stale).' : '.') +
        (part
          ? ` Only ships within ${Math.round(part.radiusKm)} km of its center were read: ask about a smaller area for all of them.`
          : ''),
      data: {
        view: suggestView(services, { area, layers: ['ais-live-vessels'] }),
        counted_over: countedOver(area, isPlace),
        ...capRows(rows, args.limit),
        ...(groups ? { breakdown: groups } : {}),
        ...(args.stats
          ? { stats: { speed_mps: numericSummary(rows, 'speed_mps') } }
          : {}),
        ...snapshotInfo(snapshot),
      },
    };
  },
});

export const findVessel = defineTool({
  name: 'find_vessel',
  title: 'Find a vessel',
  description:
    'Find ships currently reported by MMSI, IMO number or name. ' +
    'Names match when they contain the given text. Some feeds are read only ' +
    'around places already looked at; the answer says so.',
  inputSchema: {
    type: 'object',
    properties: {
      mmsi: MMSI_SCHEMA,
      imo: { type: 'string', pattern: '^\\d{7}$' },
      name: { type: 'string', minLength: 2, maxLength: 60 },
      limit: LIMIT_SCHEMA,
    },
    additionalProperties: false,
  },
  requires: ['vessels'],
  async run(args, { services, signal }) {
    const given = ['mmsi', 'imo', 'name'].filter((key) => args[key] != null);
    if (given.length !== 1)
      throw new ToolError(
        'invalid_arguments',
        'Give exactly one of mmsi, imo or name',
      );
    const [key] = given;
    const wanted = args[key].trim().toUpperCase();
    const matches = {
      mmsi: (record) => String(record.mmsi ?? '') === wanted,
      imo: (record) => String(record.imo).replace(/^IMO/i, '') === wanted,
      name: (record) => String(record.name).toUpperCase().includes(wanted),
    }[key];
    const snapshot = await readVessels(services, signal);
    const rows = snapshot.records
      // What is not a ship is not a vessel to find.
      .filter((record) => isVessel(record) && matches(record))
      .map((record) => vesselRow(record));
    return {
      summary: rows.length
        ? `Found ${countNoun(rows.length, 'vessel')} with ${key} ${args[key]}.`
        : snapshot.areaRead === undefined
          ? `No vessel with ${key} ${args[key]} is currently reported.`
          : `No vessel with ${key} ${args[key]} is among the ships loaded so far. Ships load only around places looked at, so it may be elsewhere.`,
      data: {
        // Ships cannot be followed from a link; one match is framed closely.
        view:
          rows.length === 1
            ? suggestView(services, {
                point: { lat: rows[0].lat, lon: rows[0].lon },
                layers: ['ais-live-vessels'],
                altitudeM: 5_000,
              })
            : null,
        ...capRows(rows, args.limit),
        ...snapshotInfo(snapshot),
      },
    };
  },
});

export const getVesselTrack = defineTool({
  name: 'get_vessel_track',
  title: 'Vessel track',
  description:
    'Recent positions of one ship by its vessel id or MMSI, oldest first. ' +
    `Long tracks are evenly thinned to at most ${MAX_TRACK_POINTS} points.`,
  inputSchema: {
    type: 'object',
    properties: { id: VESSEL_ID_SCHEMA, mmsi: MMSI_SCHEMA },
    additionalProperties: false,
  },
  requires: ['vessels'],
  async run(args, { services, signal }) {
    const given = ['id', 'mmsi'].filter((key) => args[key] != null);
    if (given.length !== 1)
      throw new ToolError(
        'invalid_arguments',
        'Give exactly one of id or mmsi',
      );
    const [key] = given;
    const wanted = String(args[key]).trim();
    // A track is asked for by the source's reference for the vessel, which
    // for an id is the reported vessel's; an MMSI is passed as it is.
    let reference = wanted;
    if (key === 'id') {
      const snapshot = await readVessels(services, signal);
      const record = snapshot.records.find((item) => item.id === wanted);
      reference = record?.reference ?? wanted;
    }
    const track = await services.vessels.getTrack(reference, { signal });
    const points = track.records
      .filter((point) => Number.isFinite(point.observedAtMs))
      .sort((a, b) => a.observedAtMs - b.observedAtMs);
    const kept = thinEvenly(points, MAX_TRACK_POINTS);
    return {
      summary: points.length
        ? `${countNoun(points.length, 'position')} for ${wanted} from ${isoTime(points[0].observedAtMs)} to ${isoTime(points.at(-1).observedAtMs)}.`
        : `No recent track is available for ${wanted}.`,
      data: {
        view: kept.length
          ? suggestView(services, {
              point: { lat: kept.at(-1).latitude, lon: kept.at(-1).longitude },
              layers: ['ais-live-vessels'],
              altitudeM: 20_000,
            })
          : null,
        ...(key === 'id' ? { id: wanted } : { mmsi: wanted }),
        total: points.length,
        returned: kept.length,
        thinned: kept.length < points.length,
        points: kept.map((point) => ({
          time: isoTime(point.observedAtMs),
          lat: round(point.latitude, 5),
          lon: round(point.longitude, 5),
        })),
      },
    };
  },
});
