/** Space queries: launches, satellite passes and satellites overhead. */

import { suggestView } from '../views.js';
import {
  findNextSatellitePass,
  lookAnglesAt,
  observerSolarElevation,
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
import {
  coverageOf,
  elevationAtGroundKm,
  findPasses,
  meanAltitudeKm,
  offNadirAtGroundKm,
  passTrack,
  sensorField,
} from '../../data/satellitePasses.js';
import { loadImagingSensors } from '../../data/imagingSensors.js';
import { matchImagingSensor } from '../../layers/satellites/sensors.js';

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

// Groups served by the satellite catalog routes, the ones the Satellites layer
// loads; `stations` includes the ISS. `classified` is last, so CelesTrak's
// sets win for a satellite both carry: classified satellites from amateur
// observers' element sets (Amateur Optical Tracking, SeeSat-L).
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
  'classified',
];
// The Satellites layer's categories and the groups their members come in.
const CATEGORY_GROUPS = Object.freeze({
  stations: ['stations'],
  imaging: ['resource', 'weather', 'planet', 'sar'],
  nav: ['gps-ops', 'glo-ops', 'galileo'],
  telecom: ['geo'],
  probes: ['science'],
  starlink: ['starlink'],
  classified: ['classified'],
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
// Low Earth orbit, a period under 128 minutes. A higher satellite stays up
// for hours at a time, so a list of passes tells little about it.
const LEO_MIN_REVS_PER_DAY = 11.25;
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
  description:
    'Satellite group to search (default "stations"): a CelesTrak group, or "classified" for classified satellites tracked by amateur observers.',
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

/**
 * The amateur observers' entries CelesTrak does not also carry: as in the
 * Satellites layer, where a CelesTrak set wins, one it carries is that group's
 * satellite, not a classified one. CelesTrak groups that fail to read are
 * skipped, so their satellites stay.
 */
async function withoutCelesTrak(services, entries, signal) {
  const reads = await Promise.allSettled(
    NAME_GROUPS.filter((group) => group !== 'classified').map((group) =>
      readCatalog(services, group, signal),
    ),
  );
  if (signal?.aborted) throw signal.reason;
  const carried = new Set();
  for (const outcome of reads)
    if (outcome.status === 'fulfilled')
      for (const entry of outcome.value.entries) carried.add(entry.norad);
  return entries.filter((entry) => !carried.has(entry.norad));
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

/** Passes a list of passes holds at most. */
const PASS_LIST_MAX = 24;
// How far back a pass already up is followed to its rise; one still up
// then (a geostationary satellite) rose "before" the window.
const RISE_LOOKBACK_MS = 12 * 3_600_000;

/**
 * When a satellite up at `fromMs` rose above `minElevDeg`, to the second:
 * `{riseMs, before: false}`, or `{riseMs: fromMs, before: true}` when it was
 * up all of the 12 hours before.
 */
function riseOf(satrec, latDeg, lonDeg, fromMs, minElevDeg) {
  const up = (ms) =>
    (lookAnglesAt(satrec, ms, latDeg, lonDeg)?.elevDeg ?? -90) >= minElevDeg;
  let upMs = fromMs;
  while (up(upMs - 60_000)) {
    upMs -= 60_000;
    if (fromMs - upMs >= RISE_LOOKBACK_MS)
      return { riseMs: fromMs, before: true };
  }
  let downMs = upMs - 60_000;
  while (upMs - downMs > 1000) {
    const mid = Math.round((upMs + downMs) / 2);
    if (up(mid)) upMs = mid;
    else downMs = mid;
  }
  return { riseMs: upMs, before: false };
}

/**
 * Every pass of `candidates` in the window, soonest first, up to
 * PASS_LIST_MAX: one already up counts, from its true rise. Each search stops
 * at the rise of the soonest pass the list cannot hold, so a large group
 * costs little more than its first few satellites; a pass cut there, or
 * under way, is then followed in full. Keeps one more than it lists, to know
 * whether the list is `capped`.
 * @returns {Promise<{found: Array<{entry: object, pass: object, upNow: boolean, before: boolean, after: boolean}>, capped: boolean}>}
 */
async function passList(candidates, options, signal) {
  const { fromMs, horizonHours, latDeg, lonDeg, minElevDeg } = options;
  const endMs = fromMs + horizonHours * 3_600_000;
  const kept = [];
  const cutoff = () =>
    kept.length > PASS_LIST_MAX ? kept[PASS_LIST_MAX].pass.riseMs : endMs;
  const search = (satrec, startMs, untilMs) =>
    findNextSatellitePass({
      ...options,
      satrec,
      fromMs: startMs,
      horizonHours: (untilMs - startMs) / 3_600_000,
    });
  let started = Date.now();
  // A turn for the page once a slice is used, also after a satellite that
  // had no pass: most of a large group ends there.
  const breathe = async () => {
    if (Date.now() - started <= SLICE_MS) return;
    await yieldToPage();
    started = Date.now();
  };
  const keep = (item) => {
    const at = kept.findIndex((other) => other.pass.riseMs > item.pass.riseMs);
    kept.splice(at < 0 ? kept.length : at, 0, item);
    if (kept.length > PASS_LIST_MAX + 1) kept.pop();
  };
  const upAtStart = (satrec) =>
    (lookAnglesAt(satrec, fromMs, latDeg, lonDeg)?.elevDeg ?? -90) >=
    minElevDeg;
  for (const entry of candidates) {
    if (signal?.aborted) throw signal.reason;
    let startMs = fromMs;
    // Up at the start: where it rose decides whether it makes the list, and
    // its pass is searched once, from there. Visible-only takes the path
    // below, where the rest of the pass has to be visible.
    if (!options.requireVisible && upAtStart(entry.satrec)) {
      const rise = riseOf(entry.satrec, latDeg, lonDeg, fromMs, minElevDeg);
      if (rise.riseMs >= cutoff()) {
        await breathe();
        continue;
      }
      const pass = search(
        entry.satrec,
        rise.before ? fromMs : rise.riseMs - 1000,
        endMs,
      );
      if (pass && pass.riseMs <= fromMs) {
        keep({
          entry,
          pass,
          upNow: true,
          before: rise.before,
          after: pass.setMs >= endMs - 1000,
        });
        startMs = pass.setMs + 1000;
      }
    }
    for (;;) {
      if (signal?.aborted) throw signal.reason;
      const untilMs = Math.min(endMs, cutoff());
      if (untilMs <= startMs) break;
      let pass = search(entry.satrec, startMs, untilMs);
      if (!pass) break;
      const upNow = pass.riseMs <= fromMs;
      const rise = upNow
        ? riseOf(entry.satrec, latDeg, lonDeg, fromMs, minElevDeg)
        : null;
      const before = Boolean(rise?.before);
      const followFrom =
        upNow && !before
          ? rise.riseMs - 1000
          : pass.setMs >= untilMs - 1000 && untilMs < endMs
            ? startMs
            : null;
      if (followFrom !== null) {
        const followed = search(entry.satrec, followFrom, endMs);
        // Under way, the pass followed is the one up now, not a later one.
        if (followed && (!upNow || followed.riseMs <= fromMs)) pass = followed;
      }
      keep({
        entry,
        pass,
        upNow,
        before,
        after: pass.setMs >= endMs - 1000,
      });
      startMs = pass.setMs + 1000;
      await breathe();
    }
    await breathe();
  }
  return {
    found: kept.slice(0, PASS_LIST_MAX),
    capped: kept.length > PASS_LIST_MAX,
  };
}

/**
 * The elevation a pass must reach for the place (`radiusKm` across) to come
 * within `field` of the ground track, with room for the orbit's height to
 * vary: a search from there follows no pass that could not image it.
 */
const fieldElevationDeg = (field, altKm, radiusKm) =>
  Math.max(
    0,
    elevationAtGroundKm(altKm, (field.outerKm + radiusKm) * 1.05 + 5),
  );

/**
 * The satellites of `entries` a pass can be judged for by what it images:
 * those in low orbit with sensor data that gives a field (Imaging passes'
 * rule), and how many others there were.
 * @returns {{judged: Array<{entry: object, sensor: object, field: object, altKm: number}>, without: number}}
 */
function imagingSatellites(entries, sensors) {
  const judged = [];
  let without = 0;
  for (const entry of entries) {
    const altKm = meanAltitudeKm(entry.satrec);
    const sensor = matchImagingSensor(sensors, {
      noradId: entry.norad,
      name: entry.name,
    });
    const field =
      revsPerDay(entry) >= LEO_MIN_REVS_PER_DAY
        ? sensorField(sensor, altKm)
        : null;
    if (field) judged.push({ entry, sensor, field, altKm });
    else without += 1;
  }
  return { judged, without };
}

/**
 * Every pass of `judged` in the window that can image the place, soonest
 * first, up to PASS_LIST_MAX: the place inside the field (swath or the
 * reach operators usually keep to), in light where the sensor needs it.
 * Each search starts at the field's edge elevation and stops at the rise of
 * the soonest pass the list cannot hold; a pass under way is followed from
 * its rise.
 */
async function imagingPassList(judged, options, signal) {
  const { fromMs, endMs, latDeg, lonDeg, radiusKm } = options;
  const kept = [];
  const cutoff = () =>
    kept.length > PASS_LIST_MAX ? kept[PASS_LIST_MAX].pass.riseMs : endMs;
  let started = Date.now();
  for (const { entry, sensor, field, altKm } of judged) {
    if (signal?.aborted) throw signal.reason;
    const toMs = Math.min(endMs, cutoff());
    const passes =
      toMs > fromMs
        ? findPasses({
            satrec: entry.satrec,
            lat: latDeg,
            lon: lonDeg,
            fromMs,
            toMs,
            minElevDeg: fieldElevationDeg(field, altKm, radiusKm),
            withTrack: false,
          })
        : [];
    for (const pass of passes) {
      const sunDeg = observerSolarElevation(latDeg, lonDeg, pass.closestMs);
      const coverage = coverageOf({
        field,
        sensor,
        closestKm: pass.closestKm,
        radiusKm,
        sunDeg,
        side: pass.side,
      });
      if (coverage !== 'swath' && coverage !== 'reach') continue;
      const item = { entry, sensor, field, pass, coverage, sunDeg };
      const at = kept.findIndex((other) => other.pass.riseMs > pass.riseMs);
      kept.splice(at < 0 ? kept.length : at, 0, item);
      if (kept.length > PASS_LIST_MAX + 1) kept.pop();
    }
    if (Date.now() - started > SLICE_MS) {
      await yieldToPage();
      started = Date.now();
    }
  }
  return {
    found: kept.slice(0, PASS_LIST_MAX),
    capped: kept.length > PASS_LIST_MAX,
  };
}

/**
 * One pass of an imaging list: a pass row (rise and set where the place
 * comes into and leaves its field) with what it can do for the place: its
 * coverage, closest approach, distance from the track, the off-nadir angle
 * there, the sun, the side the place is on, the sensor and its field.
 */
function imagingRow(item, point, { fromMs, endMs, radiusKm }) {
  const { entry, sensor, field, pass, coverage, sunDeg } = item;
  return {
    ...passRow(entry, { ...pass, maxElevMs: pass.peakMs }, point, {
      upNow: pass.riseMs <= fromMs,
      before: false,
      after: pass.setMs >= endMs - 1000,
    }),
    coverage,
    closest: isoTime(Math.round(pass.closestMs / 1000) * 1000),
    closest_km: round(pass.closestKm, 0),
    off_nadir_deg: round(
      offNadirAtGroundKm(pass.altKm, Math.max(0, pass.closestKm - radiusKm)),
      1,
    ),
    sun_elevation_deg: round(sunDeg, 0),
    side: pass.side,
    sensor: sensor.label,
    field: {
      kind: field.kind,
      inner_km: round(field.innerKm, 0),
      outer_km: round(field.outerKm, 0),
      side: field.side,
    },
  };
}

/**
 * Next satellite pass's answer for satellites judged by what they image:
 * the passes that can image the place, the first in `pass`, the rest as
 * `passes`, with how many matching satellites had no sensor data.
 */
async function imagingAnswer(
  { judged, without, candidates, point, hours, fromMs, args },
  { services, signal },
) {
  const radiusKm = args.radius_km ?? 0;
  const endMs = fromMs + hours * 3_600_000;
  const list = await imagingPassList(
    judged,
    { fromMs, endMs, latDeg: point.lat, lonDeg: point.lon, radiusKm },
    signal,
  );
  const passes = list.found.map((item) =>
    imagingRow(item, point, { fromMs, endMs, radiusKm }),
  );
  const { stale } = candidates;
  const staleNote = stale ? ' (orbit data may be stale)' : '';
  const only = judged.length === 1 ? judged[0].entry : null;
  const first = list.found[0] ?? null;
  const row = passes[0] ?? null;
  const among =
    judged.length > 1 ? ` (the first of ${judged.length} satellites)` : '';
  const listed = ` ${passes.length} pass${passes.length === 1 ? '' : 'es'} in the next ${hours} hours can image it${list.capped ? ` (the first ${PASS_LIST_MAX} listed)` : ''}.`;
  const left = without
    ? ` ${countNoun(without, 'matching satellite')} without sensor data ${without === 1 ? 'was' : 'were'} not searched.`
    : '';
  const summary = row
    ? `${row.satellite}${among} can next image ${point.label} at ${row.closest} ` +
      `(${row.coverage === 'swath' ? 'in its swath' : 'in reach'}, ${row.closest_km} km from its track, sun ${row.sun_elevation_deg}°)${staleNote}.` +
      listed +
      left
    : `${only ? only.name : `No satellite with sensor data in ${candidates.where}`} has no pass that can image ${point.label} in the next ${hours} hours${staleNote}.${left}`;
  const satellite = first?.entry ?? only;
  return {
    summary,
    data: {
      view: satellite ? followSatellite(services, point, satellite) : null,
      stale,
      location: point,
      satellite: satellite?.name ?? null,
      norad: satellite?.norad ?? null,
      searched: judged.length,
      without_sensor_data: without,
      test: 'imaging',
      show: 'imaging',
      radius_km: radiusKm,
      pass: row
        ? {
            rise: row.rise,
            peak: row.peak,
            set: row.set,
            closest: row.closest,
            coverage: row.coverage,
            closest_km: row.closest_km,
            max_elevation_deg: row.max_elevation_deg,
            rise_azimuth_deg: row.rise_azimuth_deg,
            rise_direction: row.rise_direction,
          }
        : null,
      passes,
      capped: list.capped,
      window: { from: isoTime(fromMs), to: isoTime(endMs) },
    },
  };
}

/**
 * One pass of a list as the tool gives it: ISO times, directions, whether
 * it is up now, rose before the window or sets after it, and its ground
 * track (`[lon, lat]`), at most about 120 points however long the pass.
 */
function passRow(entry, pass, point, { upNow, before, after }) {
  const setLook = lookAnglesAt(entry.satrec, pass.setMs, point.lat, point.lon);
  const stepS = Math.max(20, (pass.setMs - pass.riseMs) / 1000 / 120);
  return {
    satellite: entry.name,
    norad: entry.norad,
    rise: isoTime(pass.riseMs),
    peak: isoTime(pass.maxElevMs),
    set: isoTime(pass.setMs),
    max_elevation_deg: round(pass.maxElevDeg, 1),
    rise_direction: compass(pass.riseAzDeg),
    set_direction: compass(setLook?.azDeg ?? 0),
    rise_azimuth_deg: roundHeadingDegrees(pass.riseAzDeg),
    visible: pass.visible,
    sunlit: pass.sunlit,
    observer_dark: pass.observerDark,
    up_now: upNow,
    rises_before_window: before,
    sets_after_window: after,
    track: passTrack(entry.satrec, point.lat, point.lon, pass, stepS).map(
      ({ lat, lon }) => [round(lon, 3), round(lat, 3)],
    ),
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
  if (groups.length === 1 && groups[0] === 'classified')
    entries = await withoutCelesTrak(services, entries, signal);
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
  // The observers' rocket bodies and covers are debris, as on the globe.
  if (category === 'classified')
    found = found.filter(
      (entry) =>
        classifySatellite({
          noradId: entry.norad,
          name: entry.name,
          group: entry.group,
        }) === 'classified',
    );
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
    'gives the one that rises first. passes lists every pass in the window ' +
    '(up to 24, soonest first, across all the matching satellites; one already ' +
    'under way included, from its true rise) with rise, peak and set times, ' +
    'directions, visibility and ground track. A satellite with sensor data ' +
    '(show "imaging", the default unless min_elevation_deg or visible_only ' +
    'is given) is judged as Imaging passes judges it: ' +
    'only passes that can image the place, in its swath or usual reach and ' +
    'in daylight where the sensor needs it, with their coverage, closest ' +
    'approach, distance from the track, sun and field; show "all", or a ' +
    'satellite without sensor data, lists every pass above ' +
    'min_elevation_deg.',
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
      show: {
        type: 'string',
        enum: ['imaging', 'all'],
        description:
          'imaging (default, unless min_elevation_deg or visible_only is given): a satellite with sensor data lists only the passes that can image the place; all: every pass above min_elevation_deg.',
      },
      radius_km: {
        type: 'number',
        minimum: 0,
        maximum: 1000,
        description:
          "How far the place reaches from its point (a shape's farthest corner); default 0. Counts for imaging.",
      },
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
    const fromMs = nowMs(services);
    // A caller that asks for a lowest peak or naked-eye passes asks how high
    // it rises; otherwise a satellite with sensor data is judged by what it
    // can image.
    const show =
      args.show === 'all' || args.show === 'imaging'
        ? args.show
        : args.visible_only === true || args.min_elevation_deg !== undefined
          ? 'all'
          : 'imaging';
    if (show === 'imaging') {
      const sensors = await loadImagingSensors().catch(() => null);
      const { judged, without } = sensors
        ? imagingSatellites(candidates.entries, sensors)
        : { judged: [], without: 0 };
      if (judged.length)
        return imagingAnswer(
          { judged, without, candidates, point, hours, fromMs, args },
          { services, signal },
        );
    }
    const options = {
      latDeg: point.lat,
      lonDeg: point.lon,
      fromMs,
      minElevDeg: args.min_elevation_deg ?? 10,
      horizonHours: hours,
      requireVisible: args.visible_only === true,
    };
    const found = await soonestPass(candidates.entries, options, signal);
    const list = await passList(candidates.entries, options, signal);
    const passes = list.found.map(({ entry, pass, upNow, before, after }) =>
      passRow(entry, pass, point, { upNow, before, after }),
    );
    const span = {
      from: isoTime(fromMs),
      to: isoTime(fromMs + hours * 3_600_000),
    };
    const listed = ` ${passes.length} pass${passes.length === 1 ? '' : 'es'} in the next ${hours} hours${list.capped ? ` (the first ${PASS_LIST_MAX} listed)` : ''}.`;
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
          test: 'elevation',
          show,
          pass: null,
          passes,
          capped: list.capped,
          window: span,
        },
      };
    const { entry: satellite, pass } = found;
    const name = satellite.name;
    const among = searched > 1 ? ` (the first of ${searched} satellites)` : '';
    return {
      summary:
        `${name}${among} next rises over ${point.label} at ${isoTime(pass.riseMs)} in the ${compass(pass.riseAzDeg)}, ` +
        `peaking at ${Math.round(pass.maxElevDeg)}°` +
        `${pass.visible ? '; visible to the naked eye' : ''}${staleNote}.` +
        listed,
      data: {
        view: followSatellite(services, point, satellite),
        stale,
        location: point,
        satellite: name,
        norad: satellite.norad,
        searched,
        test: 'elevation',
        show,
        pass: {
          rise: isoTime(pass.riseMs),
          peak: isoTime(pass.maxElevMs),
          set: isoTime(pass.setMs),
          max_elevation_deg: round(pass.maxElevDeg, 1),
          rise_azimuth_deg: roundHeadingDegrees(pass.riseAzDeg),
          rise_direction: compass(pass.riseAzDeg),
          visible: pass.visible,
        },
        passes,
        capped: list.capped,
        window: span,
      },
    };
  },
});

/** Rows each side of a passes answer keeps unless asked for fewer. */
const PASS_ROWS = 60;

export const satellitePasses = defineTool({
  name: 'satellite_passes',
  title: 'Satellite passes',
  description:
    'The low-orbit satellites of a category (default imaging) or matching a ' +
    'name that can image a place, coming up and in the recent past, from ' +
    "each sensor's swath, pointing reach or radar look side: one row per " +
    'satellite with its constellation, its next pass (or, for recent, its ' +
    'last), its coverage (swath: the place is in its swath; reach: it can ' +
    'point or look at it within the angles its operators usually use; edge: ' +
    'only past those, at the furthest they allow; -dark: an optical sensor ' +
    'with the sun below 5°; overhead: no sensor data, only how high it ' +
    'rises), closest approach time and distance, the off-nadir angle it ' +
    'needs, the sun then, rise and set, and the ground track. Default window ' +
    '24 hours each way; show "all" adds edge and dark passes and satellites ' +
    'without sensor data.',
  inputSchema: {
    type: 'object',
    properties: {
      location: POINT_SCHEMA,
      category: {
        type: 'string',
        enum: Object.keys(CATEGORY_GROUPS),
        description:
          "The Satellites layer's category (default imaging unless a satellite is named).",
      },
      satellite: {
        type: 'string',
        minLength: 1,
        maxLength: 80,
        description:
          'Satellite name, NORAD number or constellation; with a category, only matching satellites in it.',
      },
      hours_ahead: { type: 'number', minimum: 0, maximum: 72 },
      hours_back: { type: 'number', minimum: 0, maximum: 72 },
      min_elevation_deg: { type: 'number', minimum: 0, maximum: 80 },
      radius_km: {
        type: 'number',
        minimum: 0,
        maximum: 1000,
        description:
          "How far the place reaches from its point (a shape's farthest corner); default 0.",
      },
      show: {
        type: 'string',
        enum: ['imaging', 'all'],
        description:
          'imaging (default): passes that can image the place within the angles operators usually use, in light where the sensor needs it; all: also passes at the edge of reach, dark passes, and satellites without sensor data that rise min_elevation_deg above it.',
      },
      limit: LIMIT_SCHEMA,
    },
    required: ['location'],
    additionalProperties: false,
  },
  requires: ['satellites'],
  async run(args, { services, signal }) {
    const point = await resolvePoint(args.location, { services, signal });
    const radiusKm = args.radius_km ?? 0;
    const sensors = await loadImagingSensors().catch(() => null);
    const category = args.category ?? (args.satellite ? null : 'imaging');
    const candidates = await candidatesFor(
      { satellite: args.satellite, category },
      services,
      signal,
    );
    const { stale } = candidates;
    if (!candidates.entries.length)
      throw new ToolError('invalid_arguments', candidates.missing);
    const now = nowMs(services);
    const ahead = args.hours_ahead ?? 24;
    const back = args.hours_back ?? 24;
    const minElevDeg = args.min_elevation_deg ?? 10;
    const lowOrbitEntries = candidates.entries.filter(
      (entry) => revsPerDay(entry) >= LEO_MIN_REVS_PER_DAY,
    );
    if (!lowOrbitEntries.length)
      throw new ToolError(
        'invalid_arguments',
        args.satellite
          ? `${args.satellite} is not in low Earth orbit: it stays up for hours, so it has no passes to list`
          : `No satellite in ${candidates.where} is in low Earth orbit, so none has passes to list`,
      );
    const sensorOf = (entry) =>
      matchImagingSensor(sensors, { noradId: entry.norad, name: entry.name });
    const altitudes = new Map(
      lowOrbitEntries.map((entry) => [entry, meanAltitudeKm(entry.satrec)]),
    );
    // With no sensor data for any of them (the space stations), what they
    // image cannot be said: list them by how high they rise instead.
    const noneKnown = !lowOrbitEntries.some((entry) =>
      sensorField(sensorOf(entry), altitudes.get(entry)),
    );
    const show = noneKnown ? 'all' : (args.show ?? 'imaging');
    const upcoming = [];
    const recent = [];
    let searched = 0;
    // Satellites left out because they reach the place only at the edge.
    let edgeOnly = 0;
    let started = Date.now();
    const sunAt = (ms) => observerSolarElevation(point.lat, point.lon, ms);
    for (const entry of lowOrbitEntries) {
      if (signal?.aborted) throw signal.reason;
      const altKm = altitudes.get(entry);
      const sensor = sensorOf(entry);
      const field = sensorField(sensor, altKm);
      // Without sensor data there is no saying what it images.
      if (!field && show !== 'all') continue;
      searched += 1;
      // Search out to the field's edge past the place's own edge, with room
      // for the orbit's height to vary; "all" also to the lowest peak.
      const fieldElevDeg = field
        ? fieldElevationDeg(field, altKm, radiusKm)
        : null;
      const passes = findPasses({
        satrec: entry.satrec,
        lat: point.lat,
        lon: point.lon,
        fromMs: now - back * 3_600_000,
        toMs: now + ahead * 3_600_000,
        minElevDeg:
          fieldElevDeg === null
            ? minElevDeg
            : show === 'all'
              ? Math.min(fieldElevDeg, minElevDeg)
              : fieldElevDeg,
        withTrack: false,
      });
      const judged = [];
      let edgeSeen = false;
      for (const pass of passes) {
        let coverage = field
          ? coverageOf({
              field,
              sensor,
              closestKm: pass.closestKm,
              radiusKm,
              sunDeg: sunAt(pass.closestMs),
              side: pass.side,
            })
          : 'overhead';
        if (show === 'all' && coverage === null) coverage = 'overhead';
        if (coverage === 'overhead' && pass.maxElevDeg < minElevDeg)
          coverage = null;
        if (
          coverage === null ||
          (show !== 'all' && coverage !== 'swath' && coverage !== 'reach')
        ) {
          if (coverage === 'edge') edgeSeen = true;
          continue;
        }
        judged.push({ pass, coverage });
      }
      if (edgeSeen && !judged.length) edgeOnly += 1;
      const coming = judged.filter(({ pass }) => pass.setMs >= now);
      const gone = judged.filter(({ pass }) => pass.setMs < now);
      if (coming.length && ahead > 0)
        upcoming.push({ entry, sensor, ...coming[0], count: coming.length });
      if (gone.length && back > 0)
        recent.push({ entry, sensor, ...gone.at(-1), count: gone.length });
      if (Date.now() - started > SLICE_MS) {
        await yieldToPage();
        started = Date.now();
      }
    }
    upcoming.sort((a, b) => a.pass.riseMs - b.pass.riseMs);
    recent.sort((a, b) => b.pass.setMs - a.pass.setMs);
    const limit = args.limit ?? PASS_ROWS;
    const rowOf = ({ entry, sensor, pass, coverage, count }) => ({
      satellite: entry.name,
      norad: entry.norad,
      category: classifySatellite({
        noradId: entry.norad,
        name: entry.name,
        group: entry.group,
      }),
      sensor: sensor?.label ?? null,
      constellation: sensor?.constellation ?? null,
      coverage,
      rise: isoTime(pass.riseMs),
      closest: isoTime(Math.round(pass.closestMs / 1000) * 1000),
      peak: isoTime(pass.peakMs),
      set: isoTime(pass.setMs),
      up_now: pass.riseMs <= now && now <= pass.setMs,
      duration_s: Math.round((pass.setMs - pass.riseMs) / 1000),
      max_elevation_deg: round(pass.maxElevDeg, 1),
      rise_direction: compass(pass.riseAzDeg),
      set_direction: compass(pass.setAzDeg),
      closest_km: round(pass.closestKm, 0),
      // To the near edge of a place with a radius: the ground the angle
      // is pointed at.
      edge_km: round(Math.max(0, pass.closestKm - radiusKm), 0),
      off_nadir_deg: round(
        offNadirAtGroundKm(pass.altKm, Math.max(0, pass.closestKm - radiusKm)),
        1,
      ),
      sun_elevation_deg: round(sunAt(pass.closestMs), 0),
      side: pass.side,
      altitude_km: round(pass.altKm, 0),
      passes: count,
      track: passTrack(entry.satrec, point.lat, point.lon, pass).map(
        ({ lat, lon }) => [round(lon, 3), round(lat, 3)],
      ),
    });
    const soon = capRows(upcoming, limit);
    const past = capRows(recent, limit);
    const staleNote = stale ? ' (orbit data may be stale)' : '';
    const first = soon.rows[0];
    const tally = (list) => {
      const counts = { swath: 0, reach: 0, edge: 0 };
      for (const { coverage } of list)
        counts[coverage] = (counts[coverage] ?? 0) + 1;
      return counts;
    };
    const coming = tally(upcoming);
    const verb = show === 'all' ? 'pass over' : 'can image';
    return {
      summary:
        `${upcoming.length} of ${searched} satellites in ${candidates.where} ${verb} ${point.label} in the next ${ahead} hours ` +
        `(${coming.swath} with it in their swath, ${coming.reach} able to point or look at it)` +
        `${first ? `, first ${first.entry.name} at ${isoTime(Math.round(first.pass.closestMs / 1000) * 1000)}` : ''}; ` +
        `${recent.length} in the last ${back} hours${staleNote}.`,
      data: {
        stale,
        location: point,
        radius_km: radiusKm,
        show,
        no_sensor_data: noneKnown,
        searched,
        without_sensor_data: lowOrbitEntries.length - searched,
        edge_only: edgeOnly,
        window: {
          from: isoTime(now - back * 3_600_000),
          now: isoTime(now),
          to: isoTime(now + ahead * 3_600_000),
        },
        min_elevation_deg: minElevDeg,
        upcoming: {
          total: soon.total,
          coverage: coming,
          rows: soon.rows.map(rowOf),
        },
        recent: {
          total: past.total,
          coverage: tally(recent),
          rows: past.rows.map(rowOf),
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
