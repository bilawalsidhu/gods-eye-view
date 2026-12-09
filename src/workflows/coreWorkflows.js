/**
 * The workflows Core offers without a server or a key. Text a run shows is
 * either data (a camera's name), kept as a string, or English source text
 * with values, `{text, values}`, translated where it is shown.
 */
import { ToolError } from '../tools/catalog.js';
import { formatNumber, msg, tn } from '../i18n/index.js';
import { defineWorkflow } from './registry.js';
import { listedUntil } from './runText.js';
import { greatCircleKm } from '../geoDistance.js';
import { archiveSatelliteByNorad } from '../data/archiveSatellites.js';
import { loadImagingSensors, sensorForTyped } from '../data/imagingSensors.js';
import { passBands } from './passBand.js';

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
  if (scope.kind === 'scene') return { ...scope.bounds };
  return null;
}

/** Far enough to see a pass's path beside the place, never closer than this. */
const PATH_FRAME_MIN_M = 400_000;
const PATH_FRAME_MAX_M = 8_000_000;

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

function boxOf(positions) {
  const lats = positions.map((p) => p.lat);
  const lons = positions.map((p) => p.lon);
  let west = Math.min(...lons);
  let east = Math.max(...lons);
  // A shape across the antimeridian: its box runs east from the western
  // half's westmost point to the eastern half's eastmost.
  if (east - west > 180) {
    west = Math.min(...lons.filter((lon) => lon >= 0));
    east = Math.max(...lons.filter((lon) => lon < 0));
  }
  return {
    west,
    south: Math.min(...lats),
    east,
    north: Math.max(...lats),
  };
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
  appliesTo: { scopes: ['entity', 'aoi', 'scene'] },
  controls: [
    {
      param: 'radiusKm',
      kind: 'number',
      label: msg('Radius around a point (km)'),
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
    const box = scopeBox(scope);
    if (box)
      return {
        area: { bbox: [box.west, box.south, box.east, box.north] },
        limit,
      };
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
      });
    if (data.truncated)
      fallbacks.push({
        text: msg('Showing the nearest {returned} of {total} cameras.'),
        values: { returned: data.returned, total: data.total },
      });
    for (const entry of data.catalog_trimmed ?? [])
      fallbacks.push({
        text: msg('{pack} serves {served} of its {available} cameras.'),
        values: {
          pack: entry.pack,
          served: entry.served,
          available: entry.available,
        },
      });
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
  { value: 'any', label: msg('Any category') },
  { value: 'stations', label: msg('Space stations') },
  { value: 'imaging', label: msg('Imaging') },
  { value: 'nav', label: msg('Navigation') },
  { value: 'telecom', label: msg('Telecom') },
  { value: 'probes', label: msg('Probes') },
  { value: 'classified', label: msg('Classified') },
  { value: 'starlink', label: 'Starlink' }, // i18n-ignore: constellation name
];

// The sensor pack once Setup has loaded it (prepare): which names typed in
// Setup are imaging satellites.
let sensorIndex = null;
/** Setup's values pick an imaging satellite: the Imaging category, or a name or number with sensor data. */
const imagingSatellite = (values) =>
  values.category === 'imaging' ||
  Boolean(sensorForTyped(sensorIndex, values.satellite));
/** Setup's values search every pass overhead, by how high it rises. */
const overhead = (values) => !imagingSatellite(values) || values.show === 'all';
/** An imaging satellite's passes that can image the place: 72 hours by default. */
const imagingOnly = (values) =>
  imagingSatellite(values) && values.show !== 'all';

export const satellitePassWorkflow = defineWorkflow({
  workflowId: 'satellite_pass',
  frame: 'orbit',
  tool: 'next_satellite_pass',
  title: msg('Next satellite pass'),
  summary: msg(
    'When a satellite next rises over the place: rise, peak and set.',
  ),
  icon: 'satellite_alt',
  phrases: [
    'next satellite pass',
    'satellite pass',
    'satellite passes',
    'next pass',
    'iss pass',
    'next iss pass',
  ],
  group: 'monitor',
  // The observer stands still: a selected aircraft or satellite is not one.
  appliesTo: { scopes: ['entity', 'aoi', 'scene'], moving: false },
  controls: [
    {
      param: 'category',
      kind: 'select',
      label: msg('Category'),
      options: SATELLITE_CATEGORIES,
      default: 'any',
    },
    {
      param: 'satellite',
      kind: 'text',
      label: msg('Satellite name or NORAD number (empty: any in the category)'),
      // Empty, so picking a category is one step; a grey ISS says what
      // runs when nothing is typed and no category is picked.
      default: '',
      // i18n-ignore: a satellite name the search matches, not UI copy
      placeholder: 'ISS',
    },
    {
      // An imaging satellite is judged by what it can image; every pass
      // overhead brings the elevation fields back.
      param: 'show',
      kind: 'select',
      label: msg('Show'),
      options: [
        { value: 'imaging', label: msg('Can image it') },
        { value: 'all', label: msg('Every pass overhead') },
      ],
      default: 'imaging',
      when: imagingSatellite,
    },
    {
      param: 'minElevationDeg',
      kind: 'number',
      label: msg('Lowest peak elevation (°)'),
      min: 0,
      max: 80,
      step: 5,
      default: 10,
      when: overhead,
    },
    {
      param: 'visibleOnly',
      kind: 'toggle',
      label: msg('Only passes visible to the naked eye'),
      default: false,
      when: overhead,
    },
    {
      param: 'hours',
      kind: 'number',
      label: msg('Hours ahead'),
      min: 1,
      max: 72,
      step: 1,
      default: 24,
      when: overhead,
    },
    {
      // A swath comes back over a place every few days, not every few hours.
      param: 'imagingHours',
      kind: 'number',
      label: msg('Hours ahead'),
      min: 1,
      max: 72,
      step: 1,
      default: 72,
      when: imagingOnly,
    },
  ],
  prepare: () =>
    loadImagingSensors().then(
      (index) => {
        sensorIndex = index;
      },
      () => {},
    ),
  toArgs(params, scope) {
    const { lat, lon } = pointOrFail(scope);
    const typed = String(params.satellite ?? '').trim();
    const category =
      params.category && params.category !== 'any' ? params.category : null;
    // Nothing typed and no category (Setup's grey ISS, or a host's own
    // start) is the ISS. An ISS typed with a category other than stations
    // is dropped: the ISS is in no other, so the category was asked for.
    const satellite =
      !typed && !category
        ? 'ISS'
        : category && category !== 'stations' && /^iss$/i.test(typed)
          ? ''
          : typed;
    return {
      location: { lat, lon },
      ...(satellite ? { satellite } : {}),
      ...(category ? { category } : {}),
      min_elevation_deg: finite(params.minElevationDeg, 10),
      visible_only: Boolean(params.visibleOnly),
      hours: imagingOnly(params)
        ? finite(params.imagingHours, 72)
        : finite(params.hours, 24),
      // The test Setup's fields are for: by elevation wherever it shows the
      // elevation fields.
      show: imagingOnly(params) ? 'imaging' : 'all',
      radius_km: scopeRadiusKm(scope),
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
      });
    const passes = Array.isArray(data.passes) ? data.passes : [];
    // The searched window's length; an older answer without one, Setup's.
    const searchedMs =
      Date.parse(data.window?.to) - Date.parse(data.window?.from);
    const hours =
      searchedMs > 0
        ? Math.round(searchedMs / 3_600_000)
        : finite(params.hours, 24);
    // Judged by what it can image (a satellite with sensor data), each pass
    // says what it can do for the place and draws its band with its path.
    const imaging = data.test === 'imaging';
    // One row per pass, soonest first; the card above the rows shows one in
    // full and its rows the rest (RunPassList.vue).
    const evidence = passes.map((pass) => {
      const track = (pass.track ?? []).map(([lon, lat]) => ({ lat, lon }));
      return {
        section: 'upcoming',
        label: pass.satellite,
        time: imaging ? pass.closest : pass.rise,
        window: { from: pass.rise, to: pass.set },
        track,
        ...(imaging && observer && pass.field
          ? {
              band: passBands(track, pass.field, observer, data.radius_km ?? 0),
            }
          : {}),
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
          sunlit: Boolean(pass.sunlit),
          observerDark: Boolean(pass.observer_dark),
          before: Boolean(pass.rises_before_window),
          after: Boolean(pass.sets_after_window),
          ...(imaging
            ? {
                imaging: {
                  coverage: pass.coverage,
                  closest: pass.closest,
                  km: pass.closest_km,
                  offNadir: pass.off_nadir_deg,
                  sun: pass.sun_elevation_deg,
                  daylight: pass.sun_elevation_deg >= IMAGE_SUN_DEG,
                  sensor: pass.sensor,
                  field: pass.field,
                },
              }
            : {}),
        },
      };
    });
    if (data.searched > 1 && passes.length)
      fallbacks.push(
        tn(
          data.searched,
          'Passes of {count} matching satellite, soonest first.',
          'Passes of {count} matching satellites, soonest first.',
          { count: formatNumber(data.searched) },
        ),
      );
    if (imaging) {
      fallbacks.push({
        text: msg(
          'Only passes that can image the place are listed: in its swath or reach, in daylight where the sensor needs it. Show: Every pass overhead lists every pass.',
        ),
      });
      if (data.without_sensor_data > 0)
        fallbacks.push(
          tn(
            data.without_sensor_data,
            '{count} matching satellite without sensor data was not searched.',
            '{count} matching satellites without sensor data were not searched.',
            { count: formatNumber(data.without_sensor_data) },
          ),
        );
    }
    // With "Only visible passes" on, a pass may well come, just not one to see.
    const visibleOnly = Boolean(params.visibleOnly) && !imaging;
    if (!passes.length && !imaging)
      fallbacks.push({
        text: visibleOnly
          ? msg('No visible pass above {deg}° in the next {hours} hours.')
          : msg('No pass above {deg}° in the next {hours} hours.'),
        values: { deg: finite(params.minElevationDeg, 10), hours },
      });
    const n = passes.length;
    const values = { count: formatNumber(n), hours: formatNumber(hours) };
    let summary;
    if (!n && imaging)
      summary = {
        text: msg('No pass can image it in the next {hours} hours'),
        values: { hours },
      };
    else if (!n)
      summary = {
        text: visibleOnly
          ? msg('No visible pass in the next {hours} hours')
          : msg('No pass in the next {hours} hours'),
        values: { hours },
      };
    else if (data.searched <= 1 && imaging)
      summary = tn(
        n,
        '{satellite} · {count} pass can image it in the next {hours} hours',
        '{satellite} · {count} passes can image it in the next {hours} hours',
        { ...values, satellite: passes[0].satellite },
      );
    else if (data.searched <= 1)
      summary = tn(
        n,
        '{satellite} · {count} pass in the next {hours} hours',
        '{satellite} · {count} passes in the next {hours} hours',
        { ...values, satellite: passes[0].satellite },
      );
    else if (data.capped)
      summary = tn(
        n,
        'First {count} pass of {m} satellites, until {time}',
        'First {count} passes of {m} satellites, until {time}',
        {
          ...values,
          m: formatNumber(data.searched),
          time: listedUntil(passes[n - 1].rise, data.window?.from),
        },
      );
    else
      summary = tn(
        n,
        '{count} pass of {m} satellites in the next {hours} hours',
        '{count} passes of {m} satellites in the next {hours} hours',
        { ...values, m: formatNumber(data.searched) },
      );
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

// A passes list searches a whole category in low orbit; Starlink's
// thousands and "any" are left to Next satellite pass, and Telecom (GPS,
// Galileo, GLONASS, geostationary) has no satellite low enough.
const PASS_LIST_CATEGORIES = SATELLITE_CATEGORIES.filter(
  (option) => !['any', 'starlink', 'nav', 'telecom'].includes(option.value),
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
 * A section's rows with each constellation's passes together, in the order
 * its first pass comes; a satellite of no known constellation stands alone.
 */
function byConstellation(rows) {
  const clusters = new Map();
  rows.forEach((row, index) => {
    const key = row.constellation ? `c:${row.constellation}` : `r:${index}`;
    if (!clusters.has(key)) clusters.set(key, []);
    clusters.get(key).push(row);
  });
  return [...clusters.values()].flat();
}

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

/** One pass row of a Satellite passes run, and the path it draws. */
function passEvidence(row, section) {
  const covered = COVERAGE_TEXT[row.coverage];
  // A past daylight pass with the place in the swath of a satellite whose
  // images are open: Recent Imagery can show that day's image. A sensor that
  // also images at night (VIIRS) is in its swath in the dark too, but the
  // picture Recent Imagery shows is the day one.
  const archive =
    section === 'recent' &&
    row.coverage === 'swath' &&
    row.sun_elevation_deg >= IMAGE_SUN_DEG
      ? archiveSatelliteByNorad(row.norad)
      : null;
  return {
    section,
    label: row.satellite,
    ...(row.constellation && { group: row.constellation }),
    // An imaging pass is about its closest approach; one only overhead
    // about its rise (or, past, its peak).
    time: covered ? row.closest : section === 'recent' ? row.peak : row.rise,
    // The pass's span, for its countdown.
    window: { from: row.rise, to: row.set },
    detail: covered
      ? {
          text: covered,
          values: {
            // The place's near edge, where the angle points.
            km: Math.round(row.edge_km ?? row.closest_km),
            deg: Math.round(row.off_nadir_deg),
            sun: Math.round(row.sun_elevation_deg),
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
    track: (row.track ?? []).map(([lon, lat]) => ({ lat, lon })),
    ...(archive && {
      imagery: { satellite: archive, day: String(row.closest).slice(0, 10) },
    }),
  };
}

export const satellitePassesWorkflow = defineWorkflow({
  workflowId: 'satellite_passes',
  frame: 'orbit',
  tool: 'satellite_passes',
  title: msg('Satellite passes'),
  summary: msg(
    'The satellites that can image the place, from each sensor’s swath and reach, coming up and recent, each with its path.',
  ),
  icon: 'radar',
  phrases: ['satellite passes over', 'satellites passing', 'imaging passes'],
  group: 'monitor',
  appliesTo: { scopes: ['entity', 'aoi', 'scene'], moving: false },
  controls: [
    {
      param: 'category',
      kind: 'select',
      label: msg('Category'),
      options: PASS_LIST_CATEGORIES,
      default: 'imaging',
    },
    {
      param: 'show',
      kind: 'select',
      label: msg('Show'),
      options: [
        { value: 'imaging', label: msg('Can image it') },
        { value: 'all', label: msg('Every pass overhead') },
      ],
      default: 'imaging',
    },
    {
      param: 'satellite',
      kind: 'text',
      label: msg('Only satellites named (optional)'),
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
      when: { param: 'show', value: 'all' },
    },
  ],
  toArgs(params, scope) {
    const { lat, lon } = pointOrFail(scope);
    const satellite = String(params.satellite ?? '').trim();
    const category = PASS_LIST_CATEGORIES.some(
      (option) => option.value === params.category,
    )
      ? params.category
      : 'imaging';
    return {
      location: { lat, lon },
      category,
      ...(satellite ? { satellite } : {}),
      hours_ahead: finite(params.hoursAhead, 24),
      hours_back: finite(params.hoursBack, 24),
      min_elevation_deg: finite(params.minElevationDeg, 10),
      radius_km: scopeRadiusKm(scope),
      show: params.show === 'all' ? 'all' : 'imaging',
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
      });
    for (const [side, label] of [
      [upcoming, msg('Coming up')],
      [recent, msg('Recent passes')],
    ])
      if (side.total > side.rows.length)
        fallbacks.push({
          text: msg('{section}: the first {shown} of {total} satellites.'),
          values: {
            section: { text: label },
            shown: side.rows.length,
            total: side.total,
          },
        });
    if (data.no_sensor_data)
      fallbacks.push({
        text: msg(
          'None of these satellites has sensor data, so they are listed by how high they rise.',
        ),
      });
    else if (data.show !== 'all' && data.without_sensor_data > 0)
      fallbacks.push({
        text: msg(
          '{n} satellites have no sensor data and are left out; Show ▸ Every pass overhead lists them.',
        ),
        values: { n: data.without_sensor_data },
      });
    if (data.show !== 'all' && data.edge_only > 0)
      fallbacks.push({
        text: msg(
          '{n} satellites reach the place only at the edge, past the angles their operators usually use; Show ▸ Every pass overhead lists them.',
        ),
        values: { n: data.edge_only },
      });
    const observer = data.location
      ? { lat: data.location.lat, lon: data.location.lon }
      : null;
    const typed = scope?.kind === 'aoi' && !scope.drawn;
    const pinned = observer && (typed || scope?.kind === 'scene');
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
              text: msg(
                '{ahead} satellites pass over in the next {hoursAhead} h; {back} passed in the last {hoursBack} h',
              ),
              values,
            }
          : {
              text: msg(
                'In the next {hoursAhead} h {swath} satellites have the place in their swath and {reach} can point or look at it; {back} could in the last {hoursBack} h',
              ),
              values,
            },
      evidence: [
        ...byConstellation(upcoming.rows).map((row) =>
          passEvidence(row, 'upcoming'),
        ),
        ...byConstellation(recent.rows).map((row) =>
          passEvidence(row, 'recent'),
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
