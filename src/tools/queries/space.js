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
import { defineTool, fromSourceError, ToolError } from '../catalog.js';
import { LIMIT_SCHEMA, capRows, countNoun, isoTime } from '../results.js';
import { roundHeadingDegrees } from '../../data/headingDegrees.js';
import { classifySatellite } from '../../layers/satellites/classify.js';
import {
  elevationAtGroundKm,
  findPasses,
  incidenceAtGroundKm,
  meanAltitudeKm,
  offNadirAtGroundKm,
  passCoverage,
  passTrack,
  trackSpan,
  placeAcrossKm,
  sensorField,
} from '../../data/satellitePasses.js';
import { greatCircleKm } from '../../geoDistance.js';
import { loadImagingSensors } from '../../data/imagingSensors.js';
import { matchImagingSensor } from '../../layers/satellites/sensors.js';

const text = (value) => (typeof value === 'string' && value ? value : null);

/** `date_known_to` for a launch whose date is only a month or a quarter; nothing for a dated one. */
function vagueDate(launch) {
  const precision = String(launch?.net_precision?.name ?? '').toLowerCase();
  if (precision === 'month') return { date_known_to: 'month' };
  if (precision.startsWith('quarter')) return { date_known_to: 'quarter' };
  return {};
}

/** As far as the upcoming launches are asked for (spaceProviderRequests.js). */
const MAX_LAUNCH_DAYS_AHEAD = 30;

export const getRecentLaunches = defineTool({
  name: 'get_recent_launches',
  title: 'Recent and upcoming launches',
  description:
    'Rocket launches from Launch Library 2 over the last 30 days, newest ' +
    'first, with provider, rocket, pad, mission and outcome. With days_ahead, ' +
    'the launches planned for that many days from now instead, soonest first.',
  inputSchema: {
    type: 'object',
    properties: {
      days_ahead: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_LAUNCH_DAYS_AHEAD,
      },
      limit: LIMIT_SCHEMA,
    },
    additionalProperties: false,
  },
  requires: ['launches'],
  async run(args, { services, signal }) {
    const ahead = args.days_ahead;
    if (ahead && !services.launches.getUpcomingSnapshot)
      throw new ToolError(
        'unsupported',
        'Upcoming launches cannot be read here',
      );
    const { payload, stale } = ahead
      ? await services.launches.getUpcomingSnapshot({ signal })
      : services.launches.getLaunchSnapshot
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
        ...vagueDate(launch),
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
    if (ahead) {
      const from = Date.now();
      const to = from + ahead * 86_400_000;
      const soonest = [...rows].reverse();
      const planned = soonest.filter(
        ({ time, date_known_to }) =>
          !date_known_to && Date.parse(time) >= from && Date.parse(time) <= to,
      );
      // A launch with only a month or a quarter carries that period's last day as its time.
      const undated = soonest
        .filter(({ time, date_known_to }) => {
          const end = new Date(time);
          if (!date_known_to || !(end.getTime() + 86_400_000 >= from))
            return false;
          const months = date_known_to === 'quarter' ? 2 : 0;
          return (
            Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - months, 1) <= to
          );
        })
        .map((row) => ({ ...row, time: row.time.slice(0, 7) }));
      return {
        summary:
          `${countNoun(planned.length, 'launch', 'launches')} planned in the next ${countNoun(ahead, 'day')}` +
          (planned[0]
            ? `; next ${planned[0].name} at ${planned[0].time}. Times can still change`
            : '') +
          (undated.length
            ? `. ${undated.length} more may fall in them, with only a month or quarter given`
            : '') +
          (stale ? ' (data may be stale).' : '.'),
        // No view: the Space Missions layer draws past launches only.
        data: { ...capRows([...planned, ...undated], args.limit), stale },
      };
    }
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
// Several of the categories at once, searched together; in place of category.
const CATEGORIES_SCHEMA = Object.freeze({
  type: 'array',
  items: { type: 'string', enum: Object.keys(CATEGORY_GROUPS) },
  minItems: 1,
  description:
    "Several of the Satellites layer's categories, searched together (in place of category).",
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
export const LEO_MIN_REVS_PER_DAY = 11.25;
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

// A stretch within this of rise and set counts as the whole pass.
const SEEN_ALL_MS = 10_000;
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
  const unread = () =>
    new ToolError(
      'unavailable',
      `The satellite list (${group}) could not be read. Try again in a moment.`,
    );
  let result;
  try {
    result = await services.satellites.readGroup(group, { signal });
  } catch (error) {
    const known = fromSourceError(error);
    if (signal?.aborted || known?.name === 'ToolError') throw known;
    throw unread(); // the connection dropped
  }
  if (!result.ok) throw unread();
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
  // A page, an error body or a cut-off answer sent as a success is no list;
  // only `[]` is an empty one.
  if (!entries.length && !/^\s*\[\s*\]\s*$/.test(result.text)) throw unread();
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

/** When and where a pass can first be seen by eye (nulls when it cannot),
 * whether it is seen again later, and whether the sky is dark at any point. */
function visibleFields(pass) {
  const seen = Number.isFinite(pass.visibleFromMs);
  return {
    visible_from: seen ? isoTime(pass.visibleFromMs) : null,
    visible_to: seen ? isoTime(pass.visibleToMs) : null,
    visible_from_direction: seen ? compass(pass.visibleFromAzDeg) : null,
    visible_to_direction: seen ? compass(pass.visibleToAzDeg) : null,
    visible_max_elevation_deg: seen ? round(pass.visibleMaxElevDeg, 1) : null,
    visible_again_later: Boolean(pass.visibleAgain),
    ever_dark: Boolean(pass.everDark),
  };
}

/** The summary's words on seeing a pass: throughout, or only part of it. */
function visibleSummary(pass) {
  if (!pass.visible) return '';
  if (!Number.isFinite(pass.visibleFromMs)) return '; visible to the naked eye';
  if (
    !pass.visibleAgain &&
    pass.visibleFromMs - pass.riseMs <= SEEN_ALL_MS &&
    pass.setMs - pass.visibleToMs <= SEEN_ALL_MS
  )
    return '; visible to the naked eye throughout';
  const stretch =
    `from ${isoTime(pass.visibleFromMs)} (${compass(pass.visibleFromAzDeg)})` +
    ` to ${isoTime(pass.visibleToMs)} (${compass(pass.visibleToAzDeg)}), up to ${Math.round(pass.visibleMaxElevDeg)}°`;
  return pass.visibleAgain
    ? `; visible to the naked eye ${stretch}, and again later`
    : `; visible to the naked eye only ${stretch}`;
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
    ...visibleFields(pass),
    sunlit: pass.sunlit,
    observer_dark: pass.observerDark,
    up_now: upNow,
    rises_before_window: before,
    sets_after_window: after,
    ...trackFields(
      passTrack(entry.satrec, point.lat, point.lon, pass, stepS),
      pass,
    ),
  };
}

/** The categories a request names (`categories`, else `category`), in the
 * Satellites layer's order. */
function categoriesOf(args) {
  const named = Array.isArray(args.categories)
    ? args.categories
    : args.category
      ? [args.category]
      : [];
  return Object.keys(CATEGORY_GROUPS).filter((key) => named.includes(key));
}
/** "a", "a and b", "a, b and c". */
const andList = (items) =>
  items.length < 2
    ? items.join('')
    : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/**
 * A pass's `track` as `[lon, lat]` points and `track_view`, the first and
 * last index of the points from its rise to its set (null without any).
 */
function trackFields(track, pass) {
  return {
    track: track.map(({ lat, lon }) => [round(lon, 3), round(lat, 3)]),
    track_view: trackSpan(track, pass.riseMs, pass.setMs),
  };
}

/**
 * The satellites a request is about: those its name means, in the category
 * or group it gives, else in every group; with no name, every satellite of
 * the category or group (other than `stations`, the ISS's default); with
 * neither, the ISS. Exported as `satelliteCandidates` (../index.js) for a
 * host that searches passes its own way.
 * @returns {Promise<{entries: Array<{name: string, norad: number, group: string, satrec: object}>, stale: boolean, where: string, missing: string}>}
 */
export async function candidatesFor(args, services, signal) {
  const wanted = args.satellite == null ? '' : String(args.satellite).trim();
  const categories = categoriesOf(args);
  // Several categories: each searched as it would be alone, then together,
  // each entry marked with its category. One whose catalog is unavailable is
  // skipped while another answers, as readCatalogs does with groups.
  if (categories.length > 1) {
    const reads = await Promise.allSettled(
      categories.map((category) =>
        candidatesFor(
          { ...args, categories: undefined, category },
          services,
          signal,
        ),
      ),
    );
    if (signal?.aborted) throw signal.reason;
    const read = categories.filter((_, i) => reads[i].status === 'fulfilled');
    if (!read.length) throw reads[0].reason;
    const parts = reads.flatMap((outcome, i) =>
      outcome.status === 'fulfilled'
        ? [{ ...outcome.value, category: categories[i] }]
        : [],
    );
    const seen = new Set();
    const where =
      read.length > 1
        ? `the ${andList(read)} categories`
        : `the ${read[0]} category`;
    return {
      entries: parts
        .flatMap((part) =>
          part.entries.map((entry) => ({ ...entry, category: part.category })),
        )
        .filter((entry) => !seen.has(entry.norad) && seen.add(entry.norad)),
      stale: parts.some((part) => part.stale),
      where,
      missing: wanted
        ? `No satellite matching "${wanted}" is in ${where}`
        : `No satellite in ${where} passes over a place: all are in high orbits`,
    };
  }
  const constellation = CONSTELLATIONS[squash(wanted)];
  const category = categories[0] ?? null;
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
  // A name in a category keeps to it as the globe draws it: the stations
  // group's CubeSats are no stations, the observers' rocket bodies and
  // covers are debris.
  if (category)
    found = found.filter(
      (entry) =>
        classifySatellite({
          noradId: entry.norad,
          name: entry.name,
          group: entry.group,
        }) === category,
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
  title: 'Satellite overhead pass',
  description:
    'When a satellite next rises over an observer, with rise, peak and set ' +
    'times, peak elevation, rise direction and naked-eye visibility. Defaults ' +
    'to the International Space Station. A name matching several satellites ' +
    '(Sentinel-2), a constellation (GPS, Galileo) or a category without a name ' +
    'gives the one that rises first. passes lists every pass in the window ' +
    '(up to 24, soonest first, across all the matching satellites; one already ' +
    'under way included, from its true rise) with rise, peak and set times, ' +
    'directions, visibility and ground track.',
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
      categories: CATEGORIES_SCHEMA,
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
    const fromMs = nowMs(services);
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
    // With every pass listed under way, none is still to rise; it is no
    // answer to say there is none.
    const under = list.found.every(({ upNow }) => upNow)
      ? [...new Set(list.found.map(({ entry }) => entry.name))]
      : [];
    if (!found)
      return {
        summary: under.length
          ? `${andList(under)} ${under.length === 1 ? 'is' : 'are'} over ${point.label} now; no other ${args.visible_only ? 'visible ' : ''}pass starts in the next ${hours} hours${staleNote}.`
          : `${only ? `${only.name} has no` : `No satellite in ${candidates.where} has a`} ${args.visible_only ? 'visible ' : ''}pass over ${point.label} in the next ${hours} hours${staleNote}.`,
        data: {
          view: only ? followSatellite(services, point, only) : null,
          stale,
          location: point,
          satellite: only?.name ?? null,
          norad: only?.norad ?? null,
          searched,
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
        `${visibleSummary(pass)}${staleNote}.` +
        listed,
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
          ...visibleFields(pass),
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
/**
 * The most a passes answer gives each side: Imaging passes asks for every
 * satellite it finds and shows them 20 at a time.
 */
const PASS_ROWS_MAX = 1000;

export const satellitePasses = defineTool({
  name: 'satellite_passes',
  title: 'Imaging passes',
  description:
    'The low-orbit satellites of a category (default imaging) or matching a ' +
    'name that can image a place, coming up and in the recent past, from ' +
    "each sensor's swath, pointing reach or radar look side: one row per " +
    'satellite with its constellation, operator and sensor type, its next ' +
    'pass (or, for recent, its ' +
    'last), its coverage (swath: the place is in its swath; reach: it can ' +
    'point or look at it within the angles its operators usually use; edge: ' +
    'only past those, at the furthest they allow; -dark: an optical sensor ' +
    'with the sun below 5°; overhead: no sensor data, only how high it ' +
    'rises), closest approach time and distance, where it would look (the ' +
    "place's ground nearest its track inside its field: distance, side, " +
    'off-nadir angle and, for a radar, incidence), the sun then, rise and ' +
    'set, and the ground track. A radar on a standing plan (Sentinel-1) has ' +
    'a swath, not a reach. With `area` the place is judged by its outline, ' +
    'not a circle. Default window 24 hours each way; show "all" adds edge ' +
    'and dark passes and satellites without sensor data.',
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
      categories: CATEGORIES_SCHEMA,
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
      area: {
        type: 'array',
        minItems: 1,
        maxItems: 256,
        items: {
          type: 'array',
          minItems: 2,
          maxItems: 2,
          items: { type: 'number' },
        },
        description:
          "The place's outline as [lon, lat] points (a shape's or a box's corners); each pass is judged by the ground they cover across its track rather than by a circle round location.",
      },
      show: {
        type: 'string',
        enum: ['imaging', 'all'],
        description:
          'imaging (default): passes that can image the place within the angles operators usually use, in light where the sensor needs it; all: also passes at the edge of reach, dark passes, and satellites without sensor data that rise min_elevation_deg above it.',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: PASS_ROWS_MAX,
        description: `Most satellites each side lists (default ${PASS_ROWS}, at most ${PASS_ROWS_MAX}).`,
      },
    },
    required: ['location'],
    additionalProperties: false,
  },
  requires: ['satellites'],
  async run(args, { services, signal }) {
    const point = await resolvePoint(args.location, { services, signal });
    // The outline's points, and how far the farthest is from the point.
    const outline = (args.area ?? [])
      .filter(
        ([lon, lat]) =>
          Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lat) <= 90,
      )
      .map(([lon, lat]) => ({ lat, lon }));
    const radiusKm = Math.min(
      1000,
      Math.max(
        args.radius_km ?? 0,
        ...outline.map((each) => greatCircleKm(point, each)),
      ),
    );
    const sensors = await loadImagingSensors().catch(() => null);
    const named = categoriesOf(args);
    const candidates = await candidatesFor(
      {
        satellite: args.satellite,
        categories: named.length || args.satellite ? named : ['imaging'],
      },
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
    // With no sensor data for any satellite of a category (the space
    // stations), what they image cannot be said: that category is listed by
    // how high they rise instead, whatever the others show.
    const known = new Set(
      lowOrbitEntries
        .filter((entry) => sensorField(sensorOf(entry), altitudes.get(entry)))
        .map((entry) => entry.category),
    );
    const noneKnown = known.size === 0;
    const show = noneKnown ? 'all' : (args.show ?? 'imaging');
    const showOf = (entry) => (known.has(entry.category) ? show : 'all');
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
      const shown = showOf(entry);
      if (!field && shown !== 'all') continue;
      searched += 1;
      // Search out to the field's edge past the place's own edge, with room
      // for the orbit's height to vary; "all" also to the lowest peak.
      const fieldElevDeg = field
        ? Math.max(
            0,
            elevationAtGroundKm(altKm, (field.outerKm + radiusKm) * 1.05 + 5),
          )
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
            : shown === 'all'
              ? Math.min(fieldElevDeg, minElevDeg)
              : fieldElevDeg,
        withTrack: false,
      });
      const judged = [];
      let edgeSeen = false;
      for (const pass of passes) {
        const acrossKm = placeAcrossKm({
          closestKm: pass.closestKm,
          side: pass.side,
          radiusKm,
          ground: pass.ground,
          points: outline,
        });
        const verdict = passCoverage({
          field,
          sensor,
          sunDeg: sunAt(pass.closestMs),
          acrossKm,
        });
        let coverage = verdict?.coverage ?? null;
        if (shown === 'all' && coverage === null) coverage = 'overhead';
        if (coverage === 'overhead' && pass.maxElevDeg < minElevDeg)
          coverage = null;
        if (
          coverage === null ||
          (shown !== 'all' && coverage !== 'swath' && coverage !== 'reach')
        ) {
          if (coverage === 'edge') edgeSeen = true;
          continue;
        }
        judged.push({
          pass,
          coverage,
          acrossKm,
          aimKm: coverage === 'overhead' ? null : verdict.aimKm,
          ring: coverage === 'overhead' ? null : verdict.ring,
          fieldSide: field?.side ?? null,
        });
      }
      if (edgeSeen && !judged.length) edgeOnly += 1;
      const coming = judged.filter(({ pass }) => pass.setMs >= now);
      const gone = judged.filter(({ pass }) => pass.setMs < now);
      if (coming.length && ahead > 0)
        upcoming.push({
          entry,
          sensor,
          field,
          ...coming[0],
          count: coming.length,
        });
      if (gone.length && back > 0)
        recent.push({
          entry,
          sensor,
          field,
          ...gone.at(-1),
          count: gone.length,
        });
      if (Date.now() - started > SLICE_MS) {
        await yieldToPage();
        started = Date.now();
      }
    }
    upcoming.sort((a, b) => a.pass.riseMs - b.pass.riseMs);
    recent.sort((a, b) => b.pass.setMs - a.pass.setMs);
    const limit = args.limit ?? PASS_ROWS;
    const rowOf = ({
      entry,
      sensor,
      pass,
      coverage,
      count,
      aimKm,
      ring,
      fieldSide,
      field,
      acrossKm,
    }) => {
      // Where it would look: the place's ground nearest its track inside its
      // field, or with no field the near edge of a place with a radius.
      const aim = Number.isFinite(aimKm)
        ? Math.abs(aimKm)
        : Math.max(0, pass.closestKm - radiusKm);
      const aimSide = aimKm > 0 ? 'right' : aimKm < 0 ? 'left' : null;
      return {
        satellite: entry.name,
        norad: entry.norad,
        category: classifySatellite({
          noradId: entry.norad,
          name: entry.name,
          group: entry.group,
        }),
        sensor: sensor?.label ?? null,
        constellation: sensor?.constellation ?? null,
        operator: sensor?.operator ?? null,
        sensor_type: sensor?.type ?? null,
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
        // How far its track passes the place's ground: 0 when it crosses it.
        track_km: round(
          acrossKm[0] <= 0 && acrossKm[1] >= 0
            ? 0
            : Math.min(Math.abs(acrossKm[0]), Math.abs(acrossKm[1])),
          0,
        ),
        // Where it would look, as far from its track.
        edge_km: round(aim, 0),
        off_nadir_deg: round(offNadirAtGroundKm(pass.altKm, aim), 1),
        ...(sensor?.imagingMode === 'side_looking_sar' &&
          ring && {
            incidence_deg: round(incidenceAtGroundKm(pass.altKm, aim), 1),
          }),
        aim_side: aimSide,
        // What the sensor covers beside its track: the ring the verdict is
        // about, on the side it would look to (both ways for a field centred
        // on the track), else its whole field; null without sensor data.
        field: ring
          ? {
              kind: field?.kind ?? null,
              inner_km: round(ring.innerKm, 0),
              outer_km: round(ring.outerKm, 0),
              side: fieldSide ?? (ring.innerKm > 0 ? aimSide : null),
            }
          : field
            ? {
                kind: field.kind,
                inner_km: round(field.innerKm, 0),
                outer_km: round(field.outerKm, 0),
                side: field.side,
              }
            : null,
        sun_elevation_deg: round(sunAt(pass.closestMs), 0),
        side: pass.side,
        altitude_km: round(pass.altKm, 0),
        passes: count,
        ...trackFields(
          passTrack(entry.satrec, point.lat, point.lon, pass),
          pass,
        ),
      };
    };
    // Every row draws its track: with hundreds of satellites the page gets
    // a turn between them, as it does in the search above.
    const rowsOf = async (list) => {
      const rows = [];
      for (const item of list.slice(0, limit)) {
        if (signal?.aborted) throw signal.reason;
        rows.push(rowOf(item));
        if (Date.now() - started > SLICE_MS) {
          await yieldToPage();
          started = Date.now();
        }
      }
      return rows;
    };
    const soon = { total: upcoming.length, rows: await rowsOf(upcoming) };
    const past = { total: recent.length, rows: await rowsOf(recent) };
    const staleNote = stale ? ' (orbit data may be stale)' : '';
    const first = upcoming[0];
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
        upcoming: { total: soon.total, coverage: coming, rows: soon.rows },
        recent: { total: past.total, coverage: tally(recent), rows: past.rows },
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
