/**
 * The workflows Core offers without a server or a key. Text a run shows is
 * either data (a camera's name), kept as a string, or English source text
 * with values, `{text, values}`, translated where it is shown.
 */
import { ToolError } from '../tools/catalog.js';
import { formatNumber, msg, tn } from '../i18n/index.js';
import { defineWorkflow } from './registry.js';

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
  tool: 'find_cctv_cameras',
  title: msg('Live cameras here'),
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
  { value: 'telecom', label: msg('Telecom') },
  { value: 'probes', label: msg('Probes') },
  { value: 'starlink', label: 'Starlink' }, // i18n-ignore: constellation name
];

export const satellitePassWorkflow = defineWorkflow({
  workflowId: 'satellite_pass',
  tool: 'next_satellite_pass',
  title: msg('Next satellite pass'),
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
      default: 'ISS',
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
    // No setting given (a host's own start) is the ISS; an emptied box is not.
    const satellite = String(params.satellite ?? 'ISS').trim();
    const category =
      params.category && params.category !== 'any' ? params.category : null;
    if (!satellite && !category)
      throw new ToolError(
        'invalid_arguments',
        'Give a satellite name or pick a category.',
      );
    return {
      location: { lat, lon },
      ...(satellite ? { satellite } : {}),
      ...(category ? { category } : {}),
      min_elevation_deg: finite(params.minElevationDeg, 10),
      visible_only: Boolean(params.visibleOnly),
      hours: finite(params.hours, 24),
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
    const evidence = [];
    if (data.satellite)
      evidence.push({
        label: data.satellite,
        detail: Number.isFinite(data.norad) ? `NORAD ${data.norad}` : '',
        open: Number.isFinite(data.norad)
          ? { layerId: 'satellites', id: String(data.norad) }
          : null,
      });
    if (data.searched > 1 && data.pass)
      fallbacks.push({
        text: msg('The first of the matching satellites to rise.'),
      });
    const pass = data.pass;
    // With "Only visible passes" on, a pass may well come, just not one to see.
    const visibleOnly = Boolean(params.visibleOnly);
    if (!pass)
      fallbacks.push({
        text: visibleOnly
          ? msg('No visible pass above {deg}° in the next {hours} hours.')
          : msg('No pass above {deg}° in the next {hours} hours.'),
        values: {
          deg: finite(params.minElevationDeg, 10),
          hours: finite(params.hours, 24),
        },
      });
    else
      evidence.push(
        {
          label: { text: msg('Rises') },
          time: pass.rise,
          detail: {
            text: msg('in the {direction}'),
            // A compass code (NNE), translated where it is shown.
            values: { direction: { text: pass.rise_direction } },
          },
          at: observer,
        },
        {
          label: { text: msg('Highest') },
          time: pass.peak,
          detail: {
            text: pass.visible
              ? msg('{deg}° above the horizon, visible')
              : msg('{deg}° above the horizon'),
            values: { deg: pass.max_elevation_deg },
          },
          at: observer,
        },
        { label: { text: msg('Sets') }, time: pass.set, at: observer },
      );
    return {
      summary: pass
        ? {
            text: msg('{satellite} rises at {time}'),
            values: { satellite: data.satellite, time: { time: pass.rise } },
          }
        : {
            text: visibleOnly
              ? msg('No visible pass in the next {hours} hours')
              : msg('No pass in the next {hours} hours'),
            values: { hours: finite(params.hours, 24) },
          },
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

/** Core's workflows, in the order the panel lists them. */
export const CORE_WORKFLOWS = Object.freeze([
  liveCamerasWorkflow,
  satellitePassWorkflow,
]);
