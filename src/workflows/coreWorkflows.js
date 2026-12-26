/**
 * The workflows Core offers without a server or a key. Text a run shows is
 * either data (a camera's name), kept as a string, or English source text
 * kept to be worded where it is shown: `{text, values}` (msg()), or
 * `{text, one, count, values}` (msgn()) for a count with its plural. A
 * summary worded with tn() when the run ends (cameras, found passes) stays
 * in that language.
 */
import { ToolError } from '../tools/catalog.js';
import { formatNumber, msg, msgn, t, tn } from '../i18n/index.js';
import { defineWorkflow } from './registry.js';
import { listedUntil } from './runText.js';
import { greatCircleKm } from '../geoDistance.js';
import { imageSatelliteByNorad } from '../data/archiveSatellites.js';
import { placeOf, placePoints } from './place.js';

/** The point a run is about: the entity, the drawn point or shape's centre, the view's centre. */
export function scopePoint(scope) {
  if (scope.kind === 'entity') return scope.position ?? null;
  if (scope.kind === 'aoi') {
    const { positions } = scope;
    if (scope.geometry === 'point') return positions[0];
    const box = boxOf(positions);
    return centreOf(box);
  }
  if (scope.kind === 'scene') return centreOf(scope.bounds);
  return null;
}

/** The box a run searches: a drawn line or shape's, or the view's; null for a point. */
export function scopeBox(scope) {
  if (scope.kind === 'aoi' && scope.geometry !== 'point')
    return boxOf(scope.positions);
  // A run placed by its own fields (Directions' From and To): round them.
  if (
    scope.kind === 'global' &&
    Array.isArray(scope.positions) &&
    scope.positions.length > 1
  )
    return boxOf(scope.positions);
  if (scope.kind === 'scene') return { ...scope.bounds };
  return null;
}

/** Far enough to see a pass's path beside the place, never closer than this. */
const PATH_FRAME_MIN_M = 400_000;
const PATH_FRAME_MAX_M = 8_000_000;

/**
 * The first and last index of a track's points from rise to set, as a pass
 * row gives them (`track_view`); null when it gives none. Core draws no more
 * than the track; a host may mark this stretch (Path's marks).
 */
const spanOf = (span) =>
  Array.isArray(span) &&
  span.length === 2 &&
  Number.isInteger(span[0]) &&
  Number.isInteger(span[1]) &&
  span[0] <= span[1]
    ? [span[0], span[1]]
    : null;

/**
 * Where the camera looks to show a pass's path (`track`, `[{lat, lon}]`,
 * longitudes possibly past ±180°) with the run's place: above the place,
 * from far enough out that the track's nearest point is in view. Null
 * without a place or a track.
 */
export function pathFrame(scope, track) {
  const at = scope ? scopePoint(scope) : null;
  if (!at || !Array.isArray(track) || track.length < 2) return null;
  let nearestKm = Infinity;
  for (const point of track) {
    const lon = ((((point.lon + 180) % 360) + 360) % 360) - 180;
    nearestKm = Math.min(nearestKm, greatCircleKm(at, { lat: point.lat, lon }));
  }
  if (!Number.isFinite(nearestKm)) return null;
  // About 2.5 times the distance keeps the nearest point well inside the view.
  const rangeM = Math.min(
    PATH_FRAME_MAX_M,
    Math.max(PATH_FRAME_MIN_M, Math.round(nearestKm * 2_500)),
  );
  return { lat: at.lat, lon: at.lon, rangeM };
}

// Loops, not Math.min(...list): a route's geometry can pass the engine's
// argument limit (about 100,000 points).
function boxOf(positions) {
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  // A shape across the antimeridian: its box runs east from the western
  // half's westmost point to the eastern half's eastmost.
  let westOfEast = Infinity;
  let eastOfWest = -Infinity;
  for (const { lat, lon } of positions) {
    if (lon < west) west = lon;
    if (lon > east) east = lon;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
    if (lon >= 0 && lon < westOfEast) westOfEast = lon;
    if (lon < 0 && lon > eastOfWest) eastOfWest = lon;
  }
  if (east - west > 180) {
    west = westOfEast;
    east = eastOfWest;
  }
  return { west, south, east, north };
}

function centreOf({ west, south, east, north }) {
  const span = east >= west ? east - west : east + 360 - west;
  let lon = west + span / 2;
  if (lon > 180) lon -= 360;
  return { lat: (south + north) / 2, lon };
}

const pointOrFail = (scope) => {
  const point = scopePoint(scope);
  if (!point)
    throw new ToolError(
      'invalid_arguments',
      'This item has no position to search around.',
    );
  return point;
};

/**
 * A drawn polygon's rings for find_cctv_cameras's `outline`; null for any
 * other scope, or a shape past the tool's limits, which its box stands for.
 */
function outlineRings(scope) {
  const { type, coordinates } = scope?.outline ?? {};
  const rings =
    type === 'Polygon'
      ? coordinates
      : type === 'MultiPolygon'
        ? coordinates.flat()
        : null;
  return rings?.length &&
    rings.length <= 64 &&
    rings.every((ring) => ring.length >= 3 && ring.length <= 2_000)
    ? rings.map((ring) => ring.map(([lon, lat]) => [lon, lat]))
    : null;
}

const finite = (value, fallback) => (Number.isFinite(value) ? value : fallback);

export const liveCamerasWorkflow = defineWorkflow({
  workflowId: 'live_cameras',
  frame: 'district',
  tool: 'find_cctv_cameras',
  title: msg('Live cameras here'),
  summary: msg('Public live cameras in the area, or around a point.'),
  icon: 'videocam',
  phrases: [
    'live cameras',
    'cameras',
    'webcams',
    'traffic cameras',
    'cctv',
    'cctv cameras',
  ],
  group: 'verify',
  section: 'cameras',
  appliesTo: { scopes: ['entity', 'aoi', 'scene'] },
  controls: [
    {
      param: 'radiusKm',
      kind: 'number',
      label: msg('Radius around a point (km)'),
      // A buffered pin searches its buffer instead.
      unbuffered: true,
      min: 0.1,
      max: 50,
      step: 0.1,
      default: 2,
    },
    {
      param: 'limit',
      kind: 'number',
      label: msg('Most cameras'),
      min: 1,
      max: 200,
      step: 1,
      default: 25,
    },
  ],
  toArgs(params, scope) {
    const limit = Math.round(finite(params.limit, 25));
    // A buffered pin is a disc: the radius search, its buffer the radius.
    const { km, original } = scope?.buffer ?? {};
    if (original?.type === 'Point') {
      const [lon, lat] = original.coordinates;
      return { area: { lat, lon, radius_km: km }, limit };
    }
    const box = scopeBox(scope);
    if (box) {
      const outline = outlineRings(scope);
      return {
        area: { bbox: [box.west, box.south, box.east, box.north] },
        ...(outline && { outline }),
        limit,
      };
    }
    const { lat, lon } = pointOrFail(scope);
    return {
      area: { lat, lon, radius_km: finite(params.radiusKm, 2) },
      limit,
    };
  },
  collect(result) {
    const data = result?.data ?? {};
    const rows = Array.isArray(data.rows) ? data.rows : [];
    const fallbacks = [];
    if (!rows.length && data.complete !== false)
      fallbacks.push({
        text: msg(
          'The camera catalog has no cameras here. It covers selected regions only.',
        ),
        tone: 'warning',
      });
    if (data.truncated)
      fallbacks.push(
        msgn(
          data.returned,
          'Showing the nearest {returned} of {total} cameras.',
          'Showing the nearest {returned} of {total} cameras.',
          { returned: data.returned, total: data.total },
        ),
      );
    for (const entry of data.catalog_trimmed ?? [])
      fallbacks.push(
        msgn(
          entry.served,
          '{pack} serves {served} of its {available} cameras.',
          '{pack} serves {served} of its {available} cameras.',
          {
            pack: entry.pack,
            served: entry.served,
            available: entry.available,
          },
        ),
      );
    return {
      summary: rows.length
        ? tn(data.total ?? rows.length, '{count} camera', '{count} cameras', {
            count: formatNumber(data.total ?? rows.length),
          })
        : { text: msg('No cameras found') },
      evidence: rows.map((row) => ({
        label: row.name || row.id,
        detail: [row.city, row.provider].filter(Boolean).join(' · '),
        at: { lat: row.lat, lon: row.lon },
        distanceKm: row.distance_km,
        open: { layerId: 'cctv', id: row.id },
      })),
      fallbacks,
      artifacts: rows.map((row) => ({
        kind: 'marker',
        position: { lat: row.lat, lon: row.lon },
        label: row.name || row.id,
      })),
    };
  },
});

// The Satellites layer's categories (src/layers/satellites/classes.js).
const SATELLITE_CATEGORIES = [
  { value: 'stations', label: msg('Space stations') },
  { value: 'imaging', label: msg('Imaging') },
  { value: 'nav', label: msg('Navigation') },
  { value: 'telecom', label: msg('Telecom') },
  { value: 'probes', label: msg('Probes') },
  { value: 'classified', label: msg('Classified') },
  { value: 'starlink', label: 'Starlink' }, // i18n-ignore: constellation name
];

/** The longest satellite name the pass searches take (tools/queries/space.js). */
const SATELLITE_NAME_MAX = 80;
/** The satellite typed in Setup, trimmed; one too long to search is refused. */
function satelliteTyped(params) {
  const typed = String(params.satellite ?? '').trim();
  if ([...typed].length > SATELLITE_NAME_MAX)
    throw new ToolError(
      'invalid_arguments',
      `That satellite name is too long: use ${SATELLITE_NAME_MAX} characters or fewer.`,
    );
  return typed;
}

/** What a Category asked for: a list, or one word from a run saved before. */
const asked = (value) =>
  (Array.isArray(value) ? value : typeof value === 'string' ? [value] : [])
    .length > 0;
/** The categories ticked, kept to `options` in their order. */
function categoriesPicked(value, options) {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  return options.map((option) => option.value).filter((v) => list.includes(v));
}
/** Next pass's categories: nothing ticked searches every one, as all ticked. */
function passCategories(value) {
  const picked = categoriesPicked(value, SATELLITE_CATEGORIES);
  return picked.length
    ? picked
    : SATELLITE_CATEGORIES.map((option) => option.value);
}
/**
 * What Next pass searches: a typed ISS among the stations, whatever is
 * ticked; another name alone with Setup's starting tick (Imaging) or every
 * category, as the name may be in any; otherwise the name within the ticks.
 */
function passSearch(params) {
  const typed = String(params.satellite ?? '').trim();
  if (/^iss$/i.test(typed)) return { satellite: 'ISS', picked: ['stations'] };
  const picked = passCategories(params.category);
  const open =
    picked.length === SATELLITE_CATEGORIES.length ||
    (picked.length === 1 && picked[0] === 'imaging');
  return { satellite: typed, picked: typed && open ? [] : picked };
}
/** One category goes as `category`, several as `categories`. */
const categoryArgs = (picked) =>
  picked.length === 1
    ? { category: picked[0] }
    : picked.length
      ? { categories: picked }
      : {};

/**
 * How many satellites a pass search over the `picked` categories checks, read
 * from the catalogs as the run reads them (`services.satellites`, else the
 * app's satellite source); null when `signal` aborts or any category cannot be
 * read. The run skips such a category, and a count without it would sit under
 * words about it.
 */
async function countPassCandidates(picked, signal, services) {
  if (signal?.aborted) return null;
  try {
    const [{ candidatesFor }, { createSatelliteSource }] = await Promise.all([
      import('../tools/queries/space.js'),
      import('../layers/satellites/source.js'),
    ]);
    if (signal?.aborted) return null;
    const source = services?.satellites
      ? services
      : { satellites: createSatelliteSource() };
    const parts = await Promise.all(
      picked.map((category) => candidatesFor({ category }, source, signal)),
    );
    if (signal?.aborted) return null;
    return new Set(parts.flatMap((part) => part.entries.map((e) => e.norad)))
      .size;
  } catch {
    return null;
  }
}

export const satellitePassWorkflow = defineWorkflow({
  workflowId: 'satellite_pass',
  frame: 'orbit',
  // Only the place's centre counts, so a buffer would change nothing.
  buffer: false,
  tool: 'next_satellite_pass',
  title: msg('Satellite overhead pass'),
  summary: msg(
    'Every pass of a satellite over the place in the time window: rise, peak and set.',
  ),
  icon: 'satellite_alt',
  phrases: [
    'next satellite pass',
    'satellite pass',
    'satellite passes',
    'next pass',
    // Its former title still finds it, and a run kept under it still reads
    // in the person's language (the catalogs keep the key).
    msg('Next pass of a satellite').toLowerCase(),
  ],
  phraseParams: {
    'iss pass': { satellite: 'ISS', category: ['stations'] },
    'next iss pass': { satellite: 'ISS', category: ['stations'] },
  },
  group: 'monitor',
  section: 'imagery',
  // The observer stands still: a selected aircraft or satellite is not one.
  appliesTo: { scopes: ['entity', 'aoi', 'scene'], moving: false },
  controls: [
    {
      param: 'category',
      kind: 'picks',
      label: msg('Category'),
      options: SATELLITE_CATEGORIES,
      default: ['imaging'],
    },
    {
      param: 'satellite',
      kind: 'text',
      label: msg('Satellite name or NORAD number (empty: any in the category)'),
      // Empty, so ticking categories is one step.
      default: '',
    },
    {
      param: 'minElevationDeg',
      kind: 'number',
      label: msg('Lowest peak elevation (°)'),
      min: 0,
      max: 80,
      step: 5,
      default: 10,
    },
    {
      param: 'visibleOnly',
      kind: 'toggle',
      label: msg('Only passes visible to the naked eye'),
      default: false,
    },
    {
      param: 'hours',
      kind: 'number',
      label: msg('Hours ahead'),
      min: 1,
      max: 72,
      step: 1,
      default: 24,
    },
  ],
  toArgs(params, scope) {
    const { lat, lon } = pointOrFail(scope);
    satelliteTyped(params);
    const { satellite, picked } = passSearch(params);
    return {
      location: { lat, lon },
      ...(satellite ? { satellite } : {}),
      ...categoryArgs(picked),
      min_elevation_deg: finite(params.minElevationDeg, 10),
      visible_only: Boolean(params.visibleOnly),
      hours: finite(params.hours, 24),
    };
  },
  warning(params) {
    const { satellite, picked } = passSearch(params);
    if (satellite) return null;
    const every = picked.length === SATELLITE_CATEGORIES.length;
    if (!every && !picked.includes('starlink')) return null;
    return {
      title: t('This run checks thousands of satellites'),
      detail: every
        ? t(
            'Any category checks every tracked satellite · this run can take a minute or more.',
          )
        : t(
            'Starlink alone holds thousands of satellites · this run can take a minute or more.',
          ),
      // The card shows at once; the count follows from the catalog the run reads.
      async exact(signal, services) {
        const n = await countPassCandidates(picked, signal, services);
        return n
          ? {
              title: tn(
                n,
                'This run checks {n} satellite',
                'This run checks {n} satellites',
                { n: formatNumber(n) },
              ),
            }
          : null;
      },
    };
  },
  collect(result, { params, scope }) {
    const data = result?.data ?? {};
    const observer = data.location
      ? { lat: data.location.lat, lon: data.location.lon }
      : null;
    // A selected item or a drawn shape already shows where the observer is;
    // a typed place gets a pin with its name, the view an unnamed one.
    const typed = scope?.kind === 'aoi' && !scope.drawn;
    const pinned = observer && (typed || scope?.kind === 'scene');
    const fallbacks = [];
    if (data.stale)
      fallbacks.push({
        text: msg('Orbits come from an older copy of the satellite catalog.'),
        tone: 'warning',
      });
    const passes = Array.isArray(data.passes) ? data.passes : [];
    const hours = finite(params.hours, 24);
    const satellites = new Set(passes.map((pass) => pass.norad)).size;
    // One row per pass, soonest first; the card above the rows shows one in
    // full and its rows the rest (RunPassList.vue).
    const evidence = passes.map((pass) => ({
      section: 'upcoming',
      label: pass.satellite,
      time: pass.rise,
      window: { from: pass.rise, to: pass.set },
      track: (pass.track ?? []).map(([lon, lat]) => ({ lat, lon })),
      trackView: spanOf(pass.track_view),
      open: Number.isFinite(pass.norad)
        ? { layerId: 'satellites', id: String(pass.norad) }
        : null,
      at: observer,
      pass: {
        peak: pass.peak,
        set: pass.set,
        maxDeg: pass.max_elevation_deg,
        riseDir: pass.rise_direction,
        setDir: pass.set_direction,
        visible: Boolean(pass.visible),
        // When and where it can be seen (null when it cannot).
        visibleFrom: pass.visible_from ?? null,
        visibleTo: pass.visible_to ?? null,
        visibleFromDir: pass.visible_from_direction ?? null,
        visibleToDir: pass.visible_to_direction ?? null,
        visibleMaxDeg: pass.visible_max_elevation_deg ?? null,
        everDark: Boolean(pass.ever_dark),
        sunlit: Boolean(pass.sunlit),
        observerDark: Boolean(pass.observer_dark),
        before: Boolean(pass.rises_before_window),
        after: Boolean(pass.sets_after_window),
      },
    }));
    if (data.searched > 1 && passes.length)
      fallbacks.push(
        tn(
          data.searched,
          'Passes of {count} matching satellite, soonest first.',
          'Passes of {count} matching satellites, soonest first.',
          { count: formatNumber(data.searched) },
        ),
      );
    // With "Only visible passes" on, a pass may well come, just not one to see.
    const visibleOnly = Boolean(params.visibleOnly);
    const noPass = { deg: finite(params.minElevationDeg, 10), hours };
    if (!passes.length)
      fallbacks.push({
        ...(visibleOnly
          ? msgn(
              hours,
              'No visible pass above {deg}° in the next {hours} hour.',
              'No visible pass above {deg}° in the next {hours} hours.',
              noPass,
            )
          : msgn(
              hours,
              'No pass above {deg}° in the next {hours} hour.',
              'No pass above {deg}° in the next {hours} hours.',
              noPass,
            )),
        tone: 'warning',
      });
    const n = passes.length;
    // tn() takes one count: word each counted clause apart, then join them.
    const passCount = tn(n, '{count} pass', '{count} passes', {
      count: formatNumber(n),
    });
    const nextHours = tn(
      hours,
      'in the next {hours} hour',
      'in the next {hours} hours',
      {
        hours: formatNumber(hours),
      },
    );
    const ofSatellites = tn(
      data.searched,
      'of {m} satellite',
      'of {m} satellites',
      {
        m: formatNumber(data.searched),
      },
    );
    let summary;
    if (!n)
      summary = visibleOnly
        ? msgn(
            hours,
            'No visible pass in the next {hours} hour',
            'No visible pass in the next {hours} hours',
            { hours },
          )
        : msgn(
            hours,
            'No pass in the next {hours} hour',
            'No pass in the next {hours} hours',
            { hours },
          );
    else if (data.searched <= 1)
      summary = data.capped
        ? tn(
            n,
            '{satellite} · first {count} pass, until {time}',
            '{satellite} · first {count} passes, until {time}',
            {
              count: formatNumber(n),
              satellite: passes[0].satellite,
              time: listedUntil(passes[n - 1].rise, data.window?.from),
            },
          )
        : t('{satellite} · {passes} {window}', {
            satellite: passes[0].satellite,
            passes: passCount,
            window: nextHours,
          });
    else if (data.capped)
      summary = t('{passes} {satellites}, until {time}', {
        passes: tn(n, 'First {count} pass', 'First {count} passes', {
          count: formatNumber(n),
        }),
        satellites: ofSatellites,
        time: listedUntil(passes[n - 1].rise, data.window?.from),
      });
    else
      summary = t('{passes} {satellites} {window}', {
        passes: passCount,
        satellites: ofSatellites,
        window: nextHours,
      });
    return {
      summary,
      layout: 'passList',
      evidence,
      fallbacks,
      artifacts: pinned
        ? [
            {
              kind: 'marker',
              position: observer,
              ...(typed && scope.name ? { label: scope.name } : {}),
            },
          ]
        : [],
    };
  },
});

// A passes list searches whole categories in low orbit; Starlink's
// thousands are left to Satellite overhead pass, and Telecom (GPS, Galileo,
// GLONASS, geostationary) has no satellite low enough.
const PASS_LIST_CATEGORIES = SATELLITE_CATEGORIES.filter(
  (option) => !['starlink', 'nav', 'telecom'].includes(option.value),
);

/** What a pass row says it can do for the place, by its coverage. */
const COVERAGE_TEXT = {
  swath: msg('In its swath · {km} km from its track · sun {sun}°'),
  reach: msg('In reach · {deg}° off nadir · {km} km from its track'),
  edge: msg('Edge of reach · {deg}° off nadir · {km} km from its track'),
  'swath-dark': msg('In its swath, in the dark · sun {sun}°'),
  'reach-dark': msg('In reach, in the dark · sun {sun}°'),
  'edge-dark': msg('Edge of reach, in the dark · sun {sun}°'),
};

/**
 * A radar row's text, by its coverage and the side of its track it would
 * look to: the incidence there, and for a pointed radar the off-nadir angle.
 */
const RADAR_COVERAGE_TEXT = {
  swath: {
    right: msg('In its swath · {inc}° incidence · {km} km right of its track'),
    left: msg('In its swath · {inc}° incidence · {km} km left of its track'),
  },
  reach: {
    right: msg(
      'In reach · {inc}° incidence, {deg}° off nadir · {km} km right of its track',
    ),
    left: msg(
      'In reach · {inc}° incidence, {deg}° off nadir · {km} km left of its track',
    ),
  },
  edge: {
    right: msg(
      'Edge of reach · {inc}° incidence, {deg}° off nadir · {km} km right of its track',
    ),
    left: msg(
      'Edge of reach · {inc}° incidence, {deg}° off nadir · {km} km left of its track',
    ),
  },
};

/**
 * How far a run's place reaches from its point, in km: a drawn line or
 * shape's or the view's farthest corner, at most 1,000; 0 for a point.
 */
function scopeRadiusKm(scope) {
  const box = scopeBox(scope);
  const centre = scopePoint(scope);
  if (!box || !centre) return 0;
  const corners = [
    { lat: box.south, lon: box.west },
    { lat: box.south, lon: box.east },
    { lat: box.north, lon: box.west },
    { lat: box.north, lon: box.east },
  ];
  const km = Math.max(
    ...corners.map((corner) => greatCircleKm(centre, corner)),
  );
  return Number.isFinite(km) ? Math.min(1000, Math.round(km * 10) / 10) : 0;
}

/**
 * The sun's lowest angle for a daylight picture, in degrees: the pass
 * list's own (DAYLIGHT_SUN_DEG, src/data/satellitePasses.js), kept here so
 * workflows don't load the orbit library.
 */
const IMAGE_SUN_DEG = 5;

/**
 * Satellites an Imaging passes run asks for: every one it finds, as its
 * list shows them 20 at a time (the tool's most).
 */
const EVERY_SATELLITE = 1000;

/** Items by their `time`, soonest first (`order` 1) or newest first (-1). */
const byTime = (items, order) =>
  items.sort((a, b) => order * (Date.parse(a.time) - Date.parse(b.time)));

/**
 * One satellite's row of an Imaging passes run (its next pass, or its last
 * one in `section` 'recent'), seen from `observer`, and the path it draws.
 */
function passEvidence(row, section, observer) {
  const radarText = Number.isFinite(row.incidence_deg)
    ? RADAR_COVERAGE_TEXT[row.coverage]?.[row.aim_side]
    : null;
  const covered = radarText ?? COVERAGE_TEXT[row.coverage];
  // A past daylight pass with the place in the swath of a satellite whose
  // images are open: Recent Imagery can show that day's image. A sensor that
  // also images at night (VIIRS) is in its swath in the dark too, but the
  // picture Recent Imagery shows is the day one.
  const archive =
    section === 'recent' &&
    row.coverage === 'swath' &&
    row.sun_elevation_deg >= IMAGE_SUN_DEG
      ? imageSatelliteByNorad(row.norad)
      : null;
  const track = (row.track ?? []).map(([lon, lat]) => ({ lat, lon }));
  // What its sensor can do there; a satellite without sensor data only
  // rises and sets.
  const imaging = row.field && row.coverage !== 'overhead';
  return {
    section,
    label: row.satellite,
    // An imaging pass is about its closest approach; one only overhead
    // about its rise (or, past, its peak).
    time: covered ? row.closest : section === 'recent' ? row.peak : row.rise,
    // The pass's span, for its countdown.
    window: { from: row.rise, to: row.set },
    detail: covered
      ? {
          text: covered,
          values: {
            // Where it would look, as far from its track.
            km: Math.round(row.edge_km ?? row.closest_km),
            deg: Math.round(row.off_nadir_deg),
            sun: Math.round(row.sun_elevation_deg),
            ...(radarText && { inc: Math.round(row.incidence_deg) }),
          },
        }
      : {
          text: msg('Peak {deg}° · {from} to {to} · {minutes} min'),
          values: {
            deg: Math.round(row.max_elevation_deg),
            // Compass codes (NNE), translated where they are shown.
            from: { text: row.rise_direction },
            to: { text: row.set_direction },
            minutes: Math.max(1, Math.round(row.duration_s / 60)),
          },
        },
    open: Number.isFinite(row.norad)
      ? { layerId: 'satellites', id: String(row.norad) }
      : null,
    // What Group by groups it by: its sensor's constellation, operator and
    // type; none without sensor data (it goes under Others).
    groups: {
      constellation: row.constellation ?? null,
      operator: row.operator ?? null,
      type: row.sensor_type ?? null,
    },
    track,
    trackView: spanOf(row.track_view),
    at: observer,
    // The card's facts (RunPassList.vue), with how many passes the
    // satellite has in the window.
    pass: {
      peak: row.peak,
      set: row.set,
      maxDeg: row.max_elevation_deg,
      riseDir: row.rise_direction,
      setDir: row.set_direction,
      passes: row.passes,
      ...(imaging
        ? {
            imaging: {
              coverage: row.coverage,
              closest: row.closest,
              // How far its track passes the place.
              km: row.track_km ?? row.edge_km ?? row.closest_km,
              offNadir: row.off_nadir_deg,
              sun: row.sun_elevation_deg,
              daylight: row.sun_elevation_deg >= IMAGE_SUN_DEG,
              sensor: row.sensor,
              field: row.field,
            },
          }
        : {}),
    },
    ...(archive && {
      imagery: { satellite: archive, day: String(row.closest).slice(0, 10) },
    }),
  };
}

/** Imaging passes' Show all; a run saved before the tick had Show ▸ Every pass overhead. */
const showsAll = (params) =>
  typeof params.showAll === 'boolean' ? params.showAll : params.show === 'all';

export const satellitePassesWorkflow = defineWorkflow({
  workflowId: 'satellite_passes',
  frame: 'orbit',
  tool: 'satellite_passes',
  title: msg('Imaging passes'),
  summary: msg(
    'The satellites that can image the place, from each sensor’s swath and reach, coming up and recent, each with its path.',
  ),
  icon: 'radar',
  // Its name before it was Imaging passes still finds it.
  phrases: ['satellite passes over', 'satellite passes', 'satellites passing'],
  group: 'monitor',
  section: 'imagery',
  appliesTo: { scopes: ['entity', 'aoi', 'scene'], moving: false },
  controls: [
    {
      param: 'category',
      kind: 'picks',
      label: msg('Category'),
      options: PASS_LIST_CATEGORIES,
      default: ['imaging'],
    },
    // Off: the satellites that can image the place. On: every pass
    // overhead, satellites without sensor data too.
    {
      param: 'showAll',
      kind: 'toggle',
      label: msg('Show all'),
      default: false,
    },
    {
      param: 'satellite',
      kind: 'text',
      label: msg('Satellite (optional)'),
      default: '',
    },
    {
      param: 'hoursAhead',
      kind: 'number',
      label: msg('Hours ahead'),
      min: 0,
      max: 72,
      step: 1,
      default: 24,
    },
    {
      param: 'hoursBack',
      kind: 'number',
      label: msg('Hours back'),
      min: 0,
      max: 72,
      step: 1,
      default: 24,
    },
    {
      param: 'minElevationDeg',
      kind: 'number',
      label: msg('Lowest peak elevation (°)'),
      min: 0,
      max: 80,
      step: 5,
      default: 10,
      when: { param: 'showAll', value: true },
    },
  ],
  toArgs(params, scope) {
    const { lat, lon } = pointOrFail(scope);
    const satellite = satelliteTyped(params);
    // A shape or a box is judged by its outline, not a circle round its centre.
    const area = placePoints(placeOf(scope));
    // Nothing ticked is all of them; one it cannot list is imaging, as before.
    let picked = categoriesPicked(params.category, PASS_LIST_CATEGORIES);
    if (!picked.length)
      picked = asked(params.category)
        ? ['imaging']
        : PASS_LIST_CATEGORIES.map((option) => option.value);
    return {
      location: { lat, lon },
      ...categoryArgs(picked),
      ...(satellite ? { satellite } : {}),
      hours_ahead: finite(params.hoursAhead, 24),
      hours_back: finite(params.hoursBack, 24),
      min_elevation_deg: finite(params.minElevationDeg, 10),
      radius_km: scopeRadiusKm(scope),
      ...(area.length >= 2 && { area }),
      show: showsAll(params) ? 'all' : 'imaging',
      limit: EVERY_SATELLITE,
    };
  },
  collect(result, { params, scope }) {
    const data = result?.data ?? {};
    const upcoming = data.upcoming ?? { total: 0, rows: [] };
    const recent = data.recent ?? { total: 0, rows: [] };
    const ahead = finite(params.hoursAhead, 24);
    const back = finite(params.hoursBack, 24);
    const fallbacks = [];
    if (data.stale)
      fallbacks.push({
        text: msg('Orbits come from an older copy of the satellite catalog.'),
        tone: 'warning',
      });
    // It changes the answer (passes by height, not by what they image), so
    // it shows above the results.
    if (data.no_sensor_data)
      fallbacks.push({
        text: msg(
          'None of these satellites has sensor data, so they are listed by how high they rise.',
        ),
        tone: 'warning',
      });
    else if (data.show !== 'all' && data.without_sensor_data > 0)
      fallbacks.push(
        msgn(
          data.without_sensor_data,
          '{n} satellite has no sensor data and is left out; Show all lists it.',
          '{n} satellites have no sensor data and are left out; Show all lists them.',
          { n: data.without_sensor_data },
        ),
      );
    if (data.show !== 'all' && data.edge_only > 0)
      fallbacks.push(
        msgn(
          data.edge_only,
          '{n} satellite reaches the place only at the edge, past the angles its operator usually uses; Show all lists it.',
          '{n} satellites reach the place only at the edge, past the angles their operators usually use; Show all lists them.',
          { n: data.edge_only },
        ),
      );
    const observer = data.location
      ? { lat: data.location.lat, lon: data.location.lon }
      : null;
    const typed = scope?.kind === 'aoi' && !scope.drawn;
    const pinned = observer && (typed || scope?.kind === 'scene');
    // msgn() takes one count: each counted clause is its own, joined by the summary's text.
    const values = {
      ahead: upcoming.total,
      back: recent.total,
      swath: upcoming.coverage?.swath ?? 0,
      reach: upcoming.coverage?.reach ?? 0,
      hoursAhead: ahead,
      hoursBack: back,
    };
    return {
      summary:
        data.show === 'all'
          ? {
              text: msg('{upcoming}; {recent}'),
              values: {
                upcoming: msgn(
                  values.ahead,
                  '{ahead} satellite passes over in the next {hoursAhead} h',
                  '{ahead} satellites pass over in the next {hoursAhead} h',
                  values,
                ),
                recent: msgn(
                  values.back,
                  '{back} passed in the last {hoursBack} h',
                  '{back} passed in the last {hoursBack} h',
                  values,
                ),
              },
            }
          : {
              text: msg('{inSwath} and {inReach}; {recent}'),
              values: {
                inSwath: msgn(
                  values.swath,
                  'In the next {hoursAhead} h {swath} satellite has the place in its swath',
                  'In the next {hoursAhead} h {swath} satellites have the place in their swath',
                  values,
                ),
                inReach: msgn(
                  values.reach,
                  '{reach} can point or look at it',
                  '{reach} can point or look at it',
                  values,
                ),
                recent: msgn(
                  values.back,
                  '{back} could in the last {hoursBack} h',
                  '{back} could in the last {hoursBack} h',
                  values,
                ),
              },
            },
      layout: 'passList',
      // By the time each row shows (when it images the place, or rises),
      // so the times under the names run in order.
      evidence: [
        ...byTime(
          upcoming.rows.map((row) => passEvidence(row, 'upcoming', observer)),
          1,
        ),
        ...byTime(
          recent.rows.map((row) => passEvidence(row, 'recent', observer)),
          -1,
        ),
      ],
      fallbacks,
      artifacts: pinned
        ? [
            {
              kind: 'marker',
              position: observer,
              ...(typed && scope.name ? { label: scope.name } : {}),
            },
          ]
        : [],
    };
  },
});

/** Core's workflows, in the order the panel lists them. */
export const CORE_WORKFLOWS = Object.freeze([
  liveCamerasWorkflow,
  satellitePassesWorkflow,
  satellitePassWorkflow,
]);
