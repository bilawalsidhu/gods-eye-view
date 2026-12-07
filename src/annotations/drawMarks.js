/**
 * The shapes drawn by hand, as TOOLS ▸ Draw lists them: one row per shape
 * with its colour, its name, and show/hide, fly-to and remove, the way Import
 * lists its files. The board is the annotation engine's; voice marks are not
 * listed, only `manual` ones.
 */
import { msg, t } from '../i18n/index.js';
import { wrapLongitude } from '../geo/vector.js';
import { greatCircleKm } from '../geoDistance.js';
import { areaParts, distanceParts } from '../data/distanceFormat.js';
import { formatQuantity } from '../ui/unitLabels.js';
import {
  ANNOTATION_COLORS,
  ANNOTATION_COLOR_CSS,
} from './annotationPalette.js';

export const DRAW_COLORS = ANNOTATION_COLORS;
/** Each colour as drawn: the preview, the swatches and the drawn shape. */
export const DRAW_COLOR_CSS = ANNOTATION_COLOR_CSS;
export const DRAW_COLOR_NAMES = Object.freeze({
  primary: msg('Primary'),
  amber: msg('Amber'),
  cyan: msg('Cyan'),
  green: msg('Green'),
  red: msg('Red'),
});
const SHAPE_NAMES = Object.freeze({
  area: msg('Area'),
  route: msg('Line'),
  pin: msg('Pin'),
});

// A new shape's name: its kind and a number.
const NUMBERED_NAMES = Object.freeze({
  area: msg('Area {n}'),
  route: msg('Line {n}'),
  pin: msg('Point {n}'),
});

/**
 * A new shape's name, "Area 3", "Line 1", "Point 2": its kind and one past
 * the highest number among the board's shapes of that kind so named, so no
 * two shapes share a name and the map never shows a blank label.
 * @param {'area'|'route'|'pin'} type
 * @param {object[]} marks The board's marks.
 * @returns {string}
 */
export function nextDrawMarkName(type, marks = []) {
  const pattern = NUMBERED_NAMES[type] || NUMBERED_NAMES.pin;
  // The name around its number in the page's language: "Area " and "".
  const [before, after = ''] = t(pattern, { n: '\u0000' }).split('\u0000');
  let highest = 0;
  for (const mark of marks) {
    if (mark?.type !== type) continue;
    const name = String(mark.name ?? mark.label ?? '');
    if (!name.startsWith(before) || !name.endsWith(after)) continue;
    const digits = name.slice(before.length, name.length - after.length);
    if (/^[0-9]{1,6}$/.test(digits))
      highest = Math.max(highest, Number(digits));
  }
  return t(pattern, { n: String(highest + 1) });
}

/** What a row calls a shape that has no name of its own: its kind. Its size is on the row's measure line. */
export function drawMarkFallbackName(mark) {
  return t(SHAPE_NAMES[mark?.type] || SHAPE_NAMES.pin);
}

/** A number and its unit in the page's language, at the parts' precision. */
const quantity = (parts) =>
  parts
    ? formatQuantity(parts.value, parts.unit, {
        minimumFractionDigits: parts.digits,
        maximumFractionDigits: parts.digits,
      })
    : null;

/** Whole metres below 100 m (a 3 m line is not "0 m"), tens to 1 km. */
const lengthText = (m) =>
  quantity(distanceParts(m, { metreStep: 10, exactBelowM: 100 }));

/**
 * A shape's size for its row, kept after drawing: a line's length, a drawn
 * area's size and perimeter. Empty for a pin and for a voice area handle,
 * which the engine does not measure.
 */
export function drawMarkMeasure(mark) {
  if (mark?.type === 'route') return lengthText(mark.distanceM) ?? '';
  if (mark?.type !== 'area') return '';
  const area = quantity(areaParts(mark.areaM2));
  if (!area) return '';
  const perimeter = lengthText(mark.perimeterM);
  return perimeter
    ? t('{area} · perimeter {length}', { area, length: perimeter })
    : area;
}

/** The kind of shape a row action is offered for: `area` or `line`. */
const ACTION_SHAPES = Object.freeze({ area: 'area', route: 'line' });

const lonLat = (point) =>
  Array.isArray(point)
    ? [Number(point[0]), Number(point[1])]
    : [Number(point?.lon), Number(point?.lat)];
const finitePairs = (points) =>
  (Array.isArray(points) ? points : [])
    .map(lonLat)
    .filter(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat));
/** A longitude in [-180, 180]; an unwrapped outline can carry ±540. */
const wrapLon = (lon) => (lon >= -180 && lon <= 180 ? lon : wrapLongitude(lon));
/** Whether consecutive positions step across the antimeridian once wrapped. */
const crossesAntimeridian = (points) =>
  points.some(
    (point, index) =>
      index > 0 && Math.abs(point[0] - points[index - 1][0]) > 180,
  );
/** Positions wrapped into range, or null when the sequence crosses ±180°. */
const inRange = (points) => {
  if (points.some(([, lat]) => Math.abs(lat) > 90)) return null;
  const wrapped = points.map(([lon, lat]) => [wrapLon(lon), lat]);
  return crossesAntimeridian(wrapped) ? null : wrapped;
};
const closed = (ring) => {
  if (ring.length < 3) return ring;
  const [first, last] = [ring[0], ring[ring.length - 1]];
  return first[0] === last[0] && first[1] === last[1] ? ring : [...ring, first];
};

/**
 * A drawn shape's geometry as GeoJSON in `[lon, lat]` degrees, longitudes in
 * [-180, 180]: an area is a closed `Polygon` (a `MultiPolygon` when an area
 * handle has several parts), a line a `LineString`. A pin, a shape too small
 * to be one, or one that crosses the antimeridian has none, so it is offered
 * no action rather than a shape that wraps the wrong way round the world.
 */
export function drawMarkGeometry(mark) {
  if (mark?.type === 'route') {
    const path = inRange(finitePairs(mark.path));
    return path?.length >= 2 ? { type: 'LineString', coordinates: path } : null;
  }
  if (mark?.type !== 'area') return null;
  const ringOf = (points) => {
    const ring = inRange(closed(finitePairs(points)));
    return ring?.length >= 4 ? ring : null;
  };
  if (Array.isArray(mark.polygons) && mark.polygons.length) {
    const polygons = [];
    for (const rings of mark.polygons) {
      const parts = (Array.isArray(rings) ? rings : []).map(ringOf);
      // A part that cannot be given whole is no part: never a hole dropped.
      if (!parts.length || parts.some((ring) => !ring)) return null;
      polygons.push(parts);
    }
    return polygons.length > 1
      ? { type: 'MultiPolygon', coordinates: polygons }
      : { type: 'Polygon', coordinates: polygons[0] };
  }
  const ring = ringOf(mark.ring);
  return ring ? { type: 'Polygon', coordinates: [ring] } : null;
}

/**
 * A drawn area's or line's figures for its Context card: its kind, its
 * points (a ring's closing point not counted), the box it fills and that
 * box's centre, width and height on the ground, and the size the engine
 * measured. Null for a pin and for a shape with no geometry
 * (drawMarkGeometry).
 */
export function drawMarkSummary(mark) {
  const geometry = drawMarkGeometry(mark);
  if (!geometry) return null;
  const line = geometry.type === 'LineString';
  const rings = line
    ? [geometry.coordinates]
    : geometry.type === 'Polygon'
      ? geometry.coordinates
      : geometry.coordinates.flat();
  let points = 0;
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const ring of rings) {
    points += line ? ring.length : ring.length - 1;
    for (const [lon, lat] of ring) {
      west = Math.min(west, lon);
      east = Math.max(east, lon);
      south = Math.min(south, lat);
      north = Math.max(north, lat);
    }
  }
  const centre = { lat: (south + north) / 2, lon: (west + east) / 2 };
  const metres = (from, to) => greatCircleKm(from, to) * 1000;
  const size = (value) => (Number.isFinite(value) && value >= 0 ? value : null);
  return {
    kind: line ? 'line' : 'area',
    points,
    centre,
    extent: { west, south, east, north },
    widthM: metres(
      { lat: centre.lat, lon: west },
      { lat: centre.lat, lon: east },
    ),
    heightM: metres(
      { lat: south, lon: centre.lon },
      { lat: north, lon: centre.lon },
    ),
    areaM2: line ? null : size(mark.areaM2),
    perimeterM: line ? null : size(mark.perimeterM),
    lengthM: line ? size(mark.distanceM) : null,
  };
}

/**
 * The actions an application adds to Draw's rows, checked once: each has an
 * `id`, a Material Symbols `icon`, a `label(name)` worded by the application,
 * the `shapes` it is for (`area`, `line`), an optional `accepts(geometry)` and
 * `run({ id, shape, name, title, geometry })` (`name` the person's own, `title`
 * as the row shows it). Malformed or repeated ids are dropped.
 */
export function drawMarkActions(actions = []) {
  const kept = new Map();
  for (const action of Array.isArray(actions) ? actions : []) {
    const wellFormed =
      typeof action?.id === 'string' &&
      /^[a-z][a-z0-9-]{0,39}$/.test(action.id) &&
      typeof action.icon === 'string' &&
      typeof action.label === 'function' &&
      typeof action.run === 'function' &&
      Array.isArray(action.shapes);
    if (!wellFormed || kept.has(action.id)) continue;
    kept.set(
      action.id,
      Object.freeze({
        id: action.id,
        icon: action.icon,
        label: action.label,
        shapes: Object.freeze(
          action.shapes.filter((shape) =>
            Object.values(ACTION_SHAPES).includes(shape),
          ),
        ),
        accepts:
          typeof action.accepts === 'function' ? action.accepts : () => true,
        run: action.run,
      }),
    );
  }
  return Object.freeze([...kept.values()]);
}

/** The actions from `drawMarkActions` that `mark` is offered, with its geometry. */
export function drawMarkActionsFor(mark, actions = []) {
  const shape = ACTION_SHAPES[mark?.type];
  if (!shape || !actions.length) return { shape, geometry: null, actions: [] };
  const geometry = drawMarkGeometry(mark);
  if (!geometry) return { shape, geometry, actions: [] };
  return {
    shape,
    geometry,
    actions: actions.filter((action) => {
      if (!action.shapes.includes(shape)) return false;
      try {
        return action.accepts(geometry, shape) === true;
      } catch {
        return false;
      }
    }),
  };
}

/** An action's words for a row; an application's label that throws shows its id. */
function actionLabel(action, title) {
  try {
    const text = action.label(title);
    return typeof text === 'string' && text.trim() ? text.trim() : action.id;
  } catch {
    return action.id;
  }
}

/**
 * The rows for the hand-drawn marks on the board, in board order. Text is
 * worded here, in the current language; the view only lays it out.
 * @param {object[]} marks The engine's `list()`.
 * @param {ReturnType<typeof drawMarkActions>} [actions] The application's row actions.
 * @param {Map<string, {busy: boolean, text: string}>} [notes] What an action said on a shape.
 */
export function presentDrawMarks(marks = [], actions = [], notes = new Map()) {
  return marks
    .filter((mark) => mark?.manual === true)
    .map((mark) => {
      const fallback = drawMarkFallbackName(mark);
      const title = mark.name || fallback;
      const visible = !mark.hidden;
      const offered = drawMarkActionsFor(mark, actions).actions;
      return {
        id: mark.id,
        title,
        name: mark.name || '',
        placeholder: fallback,
        color: DRAW_COLORS.includes(mark.color) ? mark.color : 'primary',
        hidden: !visible,
        measure: drawMarkMeasure(mark),
        summary: drawMarkSummary(mark),
        busy: notes.get(mark.id)?.busy === true,
        note: offered.length ? notes.get(mark.id)?.text || '' : '',
        actions: offered.map((action) => ({
          id: action.id,
          icon: action.icon,
          label: actionLabel(action, title),
        })),
        labels: {
          name: t('Name of {name}', { name: title }),
          swatch: t('Change the colour of {name}', { name: title }),
          colors: t('Colour of {name}', { name: title }),
          toggle: visible
            ? t('Hide {name}', { name: title })
            : t('Show {name}', { name: title }),
          fly: t('Fly to {name}', { name: title }),
          details: t('Details of {name}', { name: title }),
          remove: t('Remove {name}', { name: title }),
        },
      };
    });
}
