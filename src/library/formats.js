/**
 * Turn what a Data Library upstream returns into bounded GeoJSON features,
 * or, for a `grid` entry, into one dense raster of values.
 *
 * Shared by the browser (browser-direct entries) and the server's generic
 * proxy (proxied entries), so a dataset looks the same whichever way it is
 * fetched. Pure: no fetch, no DOM. Callers own transport, caps on bytes and
 * cancellation; this module owns shape, coordinate sanity and feature and
 * cell caps.
 */
import {
  DEFAULT_GRID_MAX_CELLS,
  MAX_GRID_CELL_DEG,
  MIN_GRID_CELL_DEG,
} from './manifest.js';

const GEOMETRY_TYPES = new Set([
  'Point',
  'MultiPoint',
  'LineString',
  'MultiLineString',
  'Polygon',
  'MultiPolygon',
]);
const LAT_COLUMNS = ['lat', 'latitude', 'y'];
const LON_COLUMNS = ['lon', 'lng', 'long', 'longitude', 'x'];
const MAX_DETAIL_CHARS = 80;
const MAX_NAME_CHARS = 120;

/** Error for an upstream body that is not the declared format. */
export class LibraryFormatError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LibraryFormatError';
    this.code = 'malformed';
  }
}

const validPosition = (position) =>
  Array.isArray(position) &&
  position.length >= 2 &&
  Number.isFinite(position[0]) &&
  Number.isFinite(position[1]) &&
  Math.abs(position[0]) <= 180 &&
  Math.abs(position[1]) <= 90;

function validCoordinates(type, coordinates, depth = 0) {
  if (!Array.isArray(coordinates) || depth > 4) return false;
  if (type === 'Point') return validPosition(coordinates);
  if (type === 'MultiPoint' || type === 'LineString')
    return coordinates.length > 0 && coordinates.every(validPosition);
  if (type === 'MultiLineString' || type === 'Polygon')
    return (
      coordinates.length > 0 &&
      coordinates.every((ring) => validCoordinates('LineString', ring))
    );
  if (type === 'MultiPolygon')
    return (
      coordinates.length > 0 &&
      coordinates.every((polygon) => validCoordinates('Polygon', polygon))
    );
  return false;
}

/** Only real, in-range geometries survive; everything else is dropped. */
export function validLibraryGeometry(geometry) {
  return (
    Boolean(geometry) &&
    GEOMETRY_TYPES.has(geometry.type) &&
    validCoordinates(geometry.type, geometry.coordinates)
  );
}

function cleanValue(value, max) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return '';
  const text = String(value).replace(/\s+/g, ' ').trim();
  if (!text || text === 'null' || text === 'undefined') return '';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function readPath(properties, path) {
  let value = properties;
  for (const part of String(path).split('.')) {
    if (!value || typeof value !== 'object') return undefined;
    value = value[part];
  }
  return value;
}

/**
 * Give a feature the presentation fields the map reads: `name` for its label
 * and `__gevDetails` (up to two lines) for its card. Upstream properties are
 * kept as they are; feed data is never translated.
 * @param {object} properties
 * @param {{ label?: string, fields?: string[] }} display
 * @returns {object}
 */
export function presentLibraryProperties(properties, display = {}) {
  const source =
    properties && typeof properties === 'object' && !Array.isArray(properties)
      ? properties
      : {};
  const result = { ...source };
  const label = display.label
    ? cleanValue(readPath(source, display.label), MAX_NAME_CHARS)
    : cleanValue(source.name ?? source.title, MAX_NAME_CHARS);
  if (label) result.name = label;
  else delete result.name;
  const details = [];
  for (const field of display.fields || []) {
    const value = cleanValue(readPath(source, field), MAX_DETAIL_CHARS);
    if (value) details.push(`${field.split('.').pop()}: ${value}`);
    if (details.length === 2) break;
  }
  result.__gevDetails = details;
  // The value a colorBy legend groups on, flattened so nested fields
  // (EONET's categories.0.title) colour the same in every renderer.
  if (display.colorBy)
    result.__gevColorKey = cleanValue(
      readPath(source, display.colorBy.field),
      MAX_NAME_CHARS,
    );
  return result;
}

/** Highest importance a manifest rank can add (below the named/unnamed gap). */
export const LIBRARY_RANK_MAX = 600;

function rankValue(properties, field) {
  const raw = readPath(properties, field);
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const number = Number(raw);
  if (Number.isFinite(number)) return number;
  const time = Date.parse(raw);
  return Number.isFinite(time) ? time : null;
}

/**
 * Order candidates by the manifest's importance field, most important first,
 * so a capped dataset keeps its top features and the map's level of detail
 * can prefer them. Features without a value keep their order, last.
 * @param {object[]} features
 * @param {{ field: string, order?: 'desc'|'asc' }} rank
 * @returns {Array<{ feature: object, value: number|null }>}
 */
function rankCandidates(features, rank) {
  const sign = rank.order === 'asc' ? 1 : -1;
  return features
    .map((feature, index) => ({
      feature,
      index,
      value: rankValue(feature?.properties, rank.field),
    }))
    .sort((a, b) => {
      if (a.value === null || b.value === null)
        return (a.value === null) - (b.value === null) || a.index - b.index;
      return sign * (a.value - b.value) || a.index - b.index;
    });
}

/**
 * Bound and present a list of candidate features.
 * @param {unknown[]} candidates
 * @param {{ maxFeatures: number, display?: object, fromProxy?: boolean }} options
 * @param {boolean} [options.fromProxy] The proxy moved Feature.id into
 * __gevSourceId. Only trust that property on a proxied response.
 * @returns {{ features: object[], dropped: number, truncated: boolean }}
 */
export function boundLibraryFeatures(
  candidates,
  { maxFeatures, display, fromProxy = false },
) {
  const valid = [];
  let dropped = 0;
  for (const candidate of candidates) {
    if (validLibraryGeometry(candidate?.geometry)) valid.push(candidate);
    else dropped += 1;
  }
  const ranked = display?.rank
    ? rankCandidates(valid, display.rank)
    : valid.map((feature) => ({ feature, value: null }));
  const kept = ranked.slice(0, maxFeatures);
  const scored = kept.filter(({ value }) => value !== null).length;
  const features = kept.map(({ feature, value }, position) => {
    const properties = presentLibraryProperties(feature.properties, display);
    // Keep the feed id separate from the drawn identity so duplicate ids draw separately.
    const id =
      feature.id ??
      (fromProxy && Object.hasOwn(properties, '__gevSourceId')
        ? properties.__gevSourceId
        : null);
    delete properties.__gevSourceId;
    if ((typeof id === 'string' && id.trim()) || Number.isFinite(id))
      properties.__gevSourceId = String(id);
    // Importance for the map's level of detail: the top feature earns the
    // most, the least important ranked feature none.
    if (display?.rank)
      properties.__gevRank =
        value === null || scored < 2
          ? 0
          : Math.round(LIBRARY_RANK_MAX * (1 - position / (scored - 1)));
    return { type: 'Feature', geometry: feature.geometry, properties };
  });
  return { features, dropped, truncated: ranked.length > maxFeatures };
}

function geojsonCandidates(payload) {
  if (Array.isArray(payload)) return payload;
  if (payload?.type === 'FeatureCollection' && Array.isArray(payload.features))
    return payload.features;
  if (payload?.type === 'Feature') return [payload];
  throw new LibraryFormatError('not a GeoJSON FeatureCollection');
}

/** Parse JSON text, reporting a format error rather than a SyntaxError. */
export function parseLibraryJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new LibraryFormatError('response is not JSON');
  }
}

/**
 * Split CSV text into rows (RFC 4180: quoted fields, doubled quotes, CRLF).
 * @param {string} text
 * @returns {string[][]}
 */
export function parseCsvRows(text) {
  const rows = [];
  let row = [];
  const raw = String(text);
  const input = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const len = input.length;
  let index = 0;
  let fieldStart = 0;
  let hasContent = false;

  const pushRow = () => {
    if (hasContent) rows.push(row);
    row = [];
    hasContent = false;
  };

  while (index < len) {
    const code = input.charCodeAt(index);
    if (code === 34 /* " */ && index === fieldStart) {
      // Quoted field: slice spans between doubled quotes instead of char-by-char concat.
      index += 1;
      let start = index;
      let built = null;
      let closed = false;
      while (index < len) {
        const nextQuote = input.indexOf('"', index);
        if (nextQuote === -1) break;
        if (input.charCodeAt(nextQuote + 1) === 34 /* "" */) {
          built = (built ?? '') + input.slice(start, nextQuote + 1);
          index = nextQuote + 2;
          start = index;
        } else {
          const field =
            built === null
              ? input.slice(start, nextQuote)
              : built + input.slice(start, nextQuote);
          index = nextQuote + 1;
          // Consume any trailing characters before delimiter/newline (matches previous state machine).
          const tailStart = index;
          while (index < len) {
            const c = input.charCodeAt(index);
            if (c === 44 /* , */ || c === 10 /* \n */ || c === 13 /* \r */)
              break;
            index += 1;
          }
          const value =
            index > tailStart ? field + input.slice(tailStart, index) : field;
          if (value.length > 0) hasContent = true;
          row.push(value);
          closed = true;
          break;
        }
      }
      if (!closed)
        throw new LibraryFormatError('unterminated quoted CSV field');
      if (index < len) {
        const delim = input.charCodeAt(index);
        if (delim === 44 /* , */) {
          index += 1;
          fieldStart = index;
          if (index === len) {
            row.push('');
            pushRow();
            return rows;
          }
        } else if (delim === 10 /* \n */ || delim === 13 /* \r */) {
          if (delim === 13 && input.charCodeAt(index + 1) === 10) index += 2;
          else index += 1;
          pushRow();
          fieldStart = index;
        }
      } else {
        pushRow();
        return rows;
      }
      continue;
    }

    // Unquoted field: scan ahead to the next delimiter/newline and slice once.
    while (index < len) {
      const c = input.charCodeAt(index);
      if (c === 44 /* , */ || c === 10 /* \n */ || c === 13 /* \r */) break;
      index += 1;
    }
    const value = input.slice(fieldStart, index);
    if (value.length > 0) hasContent = true;
    row.push(value);
    if (index < len) {
      const delim = input.charCodeAt(index);
      if (delim === 44 /* , */) {
        index += 1;
        fieldStart = index;
        if (index === len) {
          row.push('');
          pushRow();
          return rows;
        }
      } else {
        if (delim === 13 && input.charCodeAt(index + 1) === 10) index += 2;
        else index += 1;
        pushRow();
        fieldStart = index;
      }
    } else {
      pushRow();
      return rows;
    }
  }

  return rows;
}

function csvCandidates(text, columns) {
  const rows = parseCsvRows(text);
  if (rows.length < 1) throw new LibraryFormatError('CSV has no header');
  const header = rows[0].map((name) => name.trim());
  const lower = header.map((name) => name.toLowerCase());
  const find = (explicit, fallbacks) =>
    explicit
      ? header.indexOf(explicit)
      : lower.findIndex((name) => fallbacks.includes(name));
  const latIndex = find(columns?.lat, LAT_COLUMNS);
  const lonIndex = find(columns?.lon, LON_COLUMNS);
  if (latIndex < 0 || lonIndex < 0)
    throw new LibraryFormatError('CSV has no latitude/longitude columns');
  return rows.slice(1).map((values) => {
    const properties = {};
    header.forEach((name, index) => {
      if (index !== latIndex && index !== lonIndex && name)
        properties[name] = values[index] ?? '';
    });
    const lat = Number.parseFloat(values[latIndex]);
    const lon = Number.parseFloat(values[lonIndex]);
    return {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [lon, lat] },
      properties,
    };
  });
}

/**
 * Point features from a JSON array of records (an API that answers
 * `{ "stations": [{ "lat": …, "lng": … }] }` rather than GeoJSON).
 * @param {unknown} payload Parsed JSON.
 * @param {{ records?: string, columns?: { lat: string, lon: string } }} source
 */
function jsonCandidates(payload, { records, columns } = {}) {
  const list = records ? readPath(payload, records) : payload;
  if (!Array.isArray(list))
    throw new LibraryFormatError('JSON has no record list at source.records');
  const pick = (record, explicit, fallbacks) => {
    if (explicit) return explicit;
    return Object.keys(record).find((key) =>
      fallbacks.includes(key.toLowerCase()),
    );
  };
  return list.map((record) => {
    if (!record || typeof record !== 'object' || Array.isArray(record))
      return { geometry: null };
    const latKey = pick(record, columns?.lat, LAT_COLUMNS);
    const lonKey = pick(record, columns?.lon, LON_COLUMNS);
    const properties = {};
    for (const [key, value] of Object.entries(record))
      if (key !== latKey && key !== lonKey) properties[key] = value;
    return {
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [
          Number.parseFloat(record[lonKey]),
          Number.parseFloat(record[latKey]),
        ],
      },
      properties,
    };
  });
}

/**
 * A grid's box may hold this many cells per cell its manifest allows, and
 * per cell with a value: room for the cells a model leaves without a value,
 * not for scattered points read as a lattice.
 */
export const GRID_DENSE_FACTOR = 4;
/** How far a record may sit from its lattice node, in cells, to be read. */
const GRID_LATTICE_TOLERANCE = 0.25;
/** Slack for a grid's box sums, in degrees. */
const GRID_EPSILON_DEG = 1e-9;
/** A cell size read from the records: one a manifest could set. */
const inferableStep = (step) =>
  step > MIN_GRID_CELL_DEG && step <= MAX_GRID_CELL_DEG;

/**
 * A longitude in [−180, 180): a grid published on 0–359 (NOAA's OVATION)
 * reads as a ±180 one. A longitude already in range is kept as sent.
 * @param {number} lon
 * @returns {number}
 */
export function wrapGridLongitude(lon) {
  return lon >= -180 && lon < 180
    ? lon
    : ((((lon + 180) % 360) + 360) % 360) - 180;
}

/**
 * The gap found most often between neighbouring distinct values, to 1e-6
 * (of gaps found as often, the smallest), or null with one value. Each
 * distinct value counts once, however many records hold it, so records off
 * the lattice at nearly as many distinct positions as it has can change
 * the gap: `source.cellDegrees` fixes it for such data.
 */
function commonGap(values) {
  const sorted = [...new Set(values)].sort((a, b) => a - b);
  const counts = new Map();
  let gap = null;
  let most = 0;
  for (let i = 1; i < sorted.length; i++) {
    const step = Math.round((sorted[i] - sorted[i - 1]) * 1e6) / 1e6;
    if (!(step > 0)) continue;
    const seen = (counts.get(step) ?? 0) + 1;
    counts.set(step, seen);
    if (seen > most || (seen === most && step < gap)) {
      most = seen;
      gap = step;
    }
  }
  return gap;
}

/**
 * Whether a grid's columns go once round the world, so that its east edge
 * meets its west one at the antimeridian.
 * @param {number} width Columns.
 * @param {number} lonStep Their width, in degrees.
 * @returns {boolean}
 */
export function gridWrapsRound(width, lonStep) {
  return Math.abs(width * lonStep - 360) < lonStep / 2;
}

/**
 * The columns once round the world on a lattice of `lonStep`, or 0 when its
 * columns do not meet again at the antimeridian within the quarter cell a
 * record may sit off its node: only then does a record wrapped by 360°
 * land on the lattice.
 * @param {number} lonStep
 * @returns {number}
 */
function gridColumnsRound(lonStep) {
  const columns = Math.round(360 / lonStep);
  return Math.abs(columns * lonStep - 360) <= GRID_LATTICE_TOLERANCE * lonStep
    ? columns
    : 0;
}

/**
 * The columns a grid's values span: its box, or on a lattice once round the
 * world, the arc round the antimeridian holding every column in use (the
 * world but the longest run of empty columns between two in use) where that
 * is narrower, so a regional grid across ±180 is measured by its values,
 * not by the world or by the gap between its two sides.
 * @param {Uint8Array} used 1 for each of the box's columns with a value.
 * @param {number} round Columns once round the world, or 0
 *   (`gridColumnsRound`).
 * @returns {number}
 */
function gridArc(used, round) {
  const width = used.length;
  if (!round || width > round) return width;
  let gap = 0;
  let run = 0;
  let seen = false;
  for (let column = 0; column < width; column++) {
    if (!used[column]) {
      run += 1;
      continue;
    }
    if (seen) gap = Math.max(gap, run);
    seen = true;
    run = 0;
  }
  return Math.min(width, round - gap);
}

/** A box of `arc` × `height` cells too sparse for its values, refused. */
function sparseGrid(arc, height) {
  return new LibraryFormatError(
    `grid is too sparse: fewer than 1 in ${GRID_DENSE_FACTOR} of its ${arc} × ${height} cells has a value (check source.cellDegrees)`,
  );
}

/**
 * Where positions on one axis sit on a lattice of `step`: each one's index
 * counted from the lattice line most of them share, which records off it do
 * not move, or NaN when it is further than GRID_LATTICE_TOLERANCE of a step
 * from every line, or the node it is nearest is not one `inside` takes.
 * @param {Float64Array} positions
 * @param {number} step
 * @param {(node: number) => boolean} inside Whether a node is on the globe.
 * @returns {{ index: Float64Array, origin: number }} `origin` is index 0.
 */
function latticeIndices(positions, step, inside) {
  let low = Infinity;
  for (const position of positions) low = Math.min(low, position);
  // The phase past the lowest position, in thousandths of a step, that
  // most positions share (a phase of 1 is a phase of 0).
  const counts = new Map();
  let phase = 0;
  let most = 0;
  for (const position of positions) {
    const offset = (position - low) / step;
    const key = Math.round((offset - Math.floor(offset)) * 1000) % 1000;
    const seen = (counts.get(key) ?? 0) + 1;
    counts.set(key, seen);
    if (seen > most) {
      most = seen;
      phase = key / 1000;
    }
  }
  const origin = low + phase * step;
  const index = new Float64Array(positions.length);
  for (let i = 0; i < positions.length; i++) {
    const at = (positions[i] - origin) / step;
    const nearest = Math.round(at);
    index[i] =
      Math.abs(at - nearest) > GRID_LATTICE_TOLERANCE ||
      !inside(origin + nearest * step)
        ? NaN
        : nearest;
  }
  return { index, origin };
}

/** A column's centre the globe has: [−180, 180), as longitudes wrap. */
const onLongitudes = (centre) =>
  centre >= -180 - GRID_EPSILON_DEG && centre < 180 - GRID_EPSILON_DEG;
/** A row's centre the globe has: [−90, 90]. */
const onLatitudes = (centre) => Math.abs(centre) <= 90 + GRID_EPSILON_DEG;

/**
 * A grid as one dense raster.
 * @typedef {object} LibraryGrid
 * @property {'grid'} type
 * @property {number} west The first column's western edge: half a cell west
 *   of its centre, so a column centred on −180 starts at −180.5.
 * @property {number} south
 * @property {number} east `west + width × cellDegrees[0]`.
 * @property {number} north The first row's northern edge.
 * @property {number} width Columns, west to east.
 * @property {number} height Rows, north to south.
 * @property {number[]} cellDegrees `[lonStep, latStep]`.
 * @property {number[]} values Row-major from the north-west cell; NaN (null
 *   in JSON) where the grid has no value.
 * @property {number} cells Cells with a value.
 * @property {number} above Cells at or above `display.threshold`: what draws.
 * @property {number} skipped Records that were not cells of the lattice.
 */

/**
 * Read a grid body as one dense raster: the `[lon, lat, value]` records at
 * `source.records` (or the body itself, when it is the list) on a regular
 * lattice of `source.cellDegrees`, or of the gap most common between
 * distinct positions on each axis. Longitudes wrap into [−180, 180), and
 * on a lattice that goes once round the world, a grid whose values sit
 * closer together round the antimeridian than across their box (a regional
 * one across or touching ±180) spans the whole world. A record that does
 * not start with three finite numbers (more elements are ignored), has a
 * latitude beyond ±90 or sits off the lattice most records share (or on one
 * of its nodes beyond the globe's edge) is skipped and counted; a later
 * record for a cell replaces an earlier one. Refused rather than cut short:
 * more records than `source.maxCells`, a box of more than four times that
 * many cells, or values filling less than a quarter of their box (round
 * the antimeridian, the narrowest one); and an inferred cell size a
 * manifest could not set, or an inferred lattice that fewer than half the
 * records sit on.
 * @param {unknown} payload Parsed JSON.
 * @param {{ source?: object, display?: object }} [entry] A grid entry: its
 *   `records`, `cellDegrees`, `maxCells` and `display.threshold`.
 * @returns {LibraryGrid}
 */
export function parseLibraryGrid(payload, { source = {}, display = {} } = {}) {
  const { records, cellDegrees } = source;
  const maxCells = source.maxCells ?? DEFAULT_GRID_MAX_CELLS;
  const list = records ? readPath(payload, records) : payload;
  if (!Array.isArray(list))
    throw new LibraryFormatError(
      records
        ? 'JSON has no record list at source.records'
        : 'grid JSON is not a list of [lon, lat, value] records',
    );
  const size = Math.min(list.length, maxCells);
  const lons = new Float64Array(size);
  const lats = new Float64Array(size);
  const read = new Float64Array(size);
  let count = 0;
  let skipped = 0;
  for (const record of list) {
    if (
      !Array.isArray(record) ||
      !Number.isFinite(record[0]) ||
      !Number.isFinite(record[1]) ||
      !Number.isFinite(record[2]) ||
      Math.abs(record[1]) > 90
    ) {
      skipped += 1;
      continue;
    }
    if (count === maxCells)
      throw new LibraryFormatError(
        `grid has more than ${maxCells} records (source.maxCells)`,
      );
    lons[count] = wrapGridLongitude(record[0]);
    lats[count] = record[1];
    read[count] = record[2];
    count += 1;
  }
  if (!count)
    throw new LibraryFormatError('grid has no [lon, lat, value] records');
  const lonStep = cellDegrees ?? commonGap(lons.subarray(0, count));
  const latStep = cellDegrees ?? commonGap(lats.subarray(0, count));
  if (!lonStep || !latStep)
    throw new LibraryFormatError(
      'grid cell size cannot be inferred from a single row or column (set source.cellDegrees)',
    );
  // Two meridians 100° apart are not a 100° lattice.
  if (
    cellDegrees === undefined &&
    !(inferableStep(lonStep) && inferableStep(latStep))
  )
    throw new LibraryFormatError(
      `inferred grid cell size ${lonStep}° × ${latStep}° is not in (${MIN_GRID_CELL_DEG}, ${MAX_GRID_CELL_DEG}] (set source.cellDegrees)`,
    );
  const across = latticeIndices(lons.subarray(0, count), lonStep, onLongitudes);
  const up = latticeIndices(lats.subarray(0, count), latStep, onLatitudes);
  // The box: the lattice cells the records on the lattice fill.
  let placed = 0;
  let first = Infinity;
  let last = -Infinity;
  let bottom = Infinity;
  let top = -Infinity;
  for (let i = 0; i < count; i++) {
    const x = across.index[i];
    const y = up.index[i];
    if (Number.isNaN(x) || Number.isNaN(y)) continue;
    placed += 1;
    first = Math.min(first, x);
    last = Math.max(last, x);
    bottom = Math.min(bottom, y);
    top = Math.max(top, y);
  }
  // An inferred lattice most records miss is not the data's.
  if (cellDegrees === undefined && placed * 2 < count)
    throw new LibraryFormatError(
      `only ${placed} of ${count} grid records sit on one lattice (set source.cellDegrees)`,
    );
  if (!placed)
    throw new LibraryFormatError('grid records are not on one lattice');
  const skippedOff = count - placed;
  let width = last - first + 1;
  const height = top - bottom + 1;
  const oversized = () =>
    new LibraryFormatError(
      `grid box of ${width} × ${height} cells exceeds ${GRID_DENSE_FACTOR} × source.maxCells`,
    );
  if (width * height > GRID_DENSE_FACTOR * maxCells) throw oversized();
  const used = new Uint8Array(width);
  for (let i = 0; i < count; i++) {
    const x = across.index[i];
    if (!Number.isNaN(x) && !Number.isNaN(up.index[i])) used[x - first] = 1;
  }
  const round = gridColumnsRound(lonStep);
  let arc = gridArc(used, round);
  if (arc < width) {
    // Closer together round the antimeridian than across the box: the box
    // goes once round the world, from its westmost column on the globe.
    let start = Math.ceil((-180 - across.origin) / lonStep);
    while (!onLongitudes(across.origin + start * lonStep)) start += 1;
    while (onLongitudes(across.origin + (start - 1) * lonStep)) start -= 1;
    if (last < start + round) {
      first = start;
      width = round;
      if (width * height > GRID_DENSE_FACTOR * maxCells) throw oversized();
    } else arc = width;
  }
  // Too sparse for its box, before the box is made: a few scattered
  // points must not become a big image.
  if (arc * height > GRID_DENSE_FACTOR * placed) throw sparseGrid(arc, height);
  // NaN, not null, marks a cell with no value: the array stays one of
  // numbers, and JSON still writes it as null.
  const values = new Array(width * height).fill(NaN);
  for (let i = 0; i < count; i++) {
    const x = across.index[i];
    const y = up.index[i];
    if (Number.isNaN(x) || Number.isNaN(y)) continue;
    values[(top - y) * width + (x - first)] = read[i];
  }
  const threshold = display.threshold ?? -Infinity;
  let cells = 0;
  let above = 0;
  for (const value of values) {
    if (Number.isNaN(value)) continue;
    cells += 1;
    if (value >= threshold) above += 1;
  }
  // Counted by cell, as `checkLibraryGrid` counts a proxied grid, so a
  // grid loads the same either way.
  if (arc * height > GRID_DENSE_FACTOR * cells) throw sparseGrid(arc, height);
  const west = across.origin + (first - 0.5) * lonStep;
  const north = up.origin + (top + 0.5) * latStep;
  return {
    type: 'grid',
    west,
    south: north - height * latStep,
    east: west + width * lonStep,
    north,
    width,
    height,
    cellDegrees: [lonStep, latStep],
    values,
    cells,
    above,
    skipped: skipped + skippedOff,
  };
}

/**
 * Check a grid a library server sent (`/data/<id>`) before it is drawn: the
 * shape `parseLibraryGrid` writes, the manifest's cell size (or without
 * one, a size the parser would infer), a box of whole cells whose centres
 * are on the globe, values dense enough for it,
 * and its counts made again under this page's manifest, as proxied
 * features are bounded again, so the page never draws a grid its manifest
 * would refuse.
 * @param {unknown} body Parsed JSON.
 * @param {{ source?: object, display?: object }} [entry] A grid entry.
 * @returns {LibraryGrid}
 */
export function checkLibraryGrid(body, { source = {}, display = {} } = {}) {
  const maxCells = source.maxCells ?? DEFAULT_GRID_MAX_CELLS;
  if (body?.type !== 'grid') throw new LibraryFormatError('not a library grid');
  const { west, south, east, north, width, height, values } = body;
  const [lonStep, latStep] = Array.isArray(body.cellDegrees)
    ? body.cellDegrees
    : [];
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width * height > GRID_DENSE_FACTOR * maxCells
  )
    throw new LibraryFormatError('grid size is out of bounds');
  const near = (a, b) =>
    Math.abs(a - b) <= GRID_EPSILON_DEG * Math.max(1, Math.abs(b));
  if (
    ![west, south, east, north, lonStep, latStep].every(Number.isFinite) ||
    !(lonStep > 0 && latStep > 0)
  )
    throw new LibraryFormatError('grid box and cell size must be numbers');
  // The manifest's cell size, or one the parser would infer.
  if (source.cellDegrees === undefined) {
    if (!(inferableStep(lonStep) && inferableStep(latStep)))
      throw new LibraryFormatError('grid cell size is out of bounds');
  } else if (!(
    near(lonStep, source.cellDegrees) && near(latStep, source.cellDegrees)
  ))
    throw new LibraryFormatError('grid cell size is not source.cellDegrees');
  if (
    !near(east - west, width * lonStep) ||
    !near(north - south, height * latStep) ||
    west + lonStep / 2 < -180 - GRID_EPSILON_DEG ||
    east - lonStep / 2 >= 180 + GRID_EPSILON_DEG ||
    south + latStep / 2 < -90 - GRID_EPSILON_DEG ||
    north - latStep / 2 > 90 + GRID_EPSILON_DEG
  )
    throw new LibraryFormatError('grid box is not whole cells on the globe');
  if (!Array.isArray(values) || values.length !== width * height)
    throw new LibraryFormatError('grid values are not one per cell');
  const threshold = display.threshold ?? -Infinity;
  const checked = new Array(values.length);
  const used = new Uint8Array(width);
  let cells = 0;
  let above = 0;
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (value === null || Number.isNaN(value)) {
      checked[i] = NaN;
      continue;
    }
    if (!Number.isFinite(value))
      throw new LibraryFormatError('grid values are numbers or null');
    checked[i] = value;
    used[i % width] = 1;
    cells += 1;
    if (value >= threshold) above += 1;
  }
  if (cells > maxCells)
    throw new LibraryFormatError(
      `grid has more than ${maxCells} cells (source.maxCells)`,
    );
  // Measured as the parser measures it: round the antimeridian, where that
  // is narrower than the box.
  const arc = gridArc(used, gridColumnsRound(lonStep));
  if (arc * height > GRID_DENSE_FACTOR * cells) throw sparseGrid(arc, height);
  return {
    type: 'grid',
    west,
    south,
    east,
    north,
    width,
    height,
    cellDegrees: [lonStep, latStep],
    values: checked,
    cells,
    above,
    skipped:
      Number.isInteger(body.skipped) && body.skipped >= 0 ? body.skipped : 0,
  };
}

/**
 * What `library:probe` reports for a grid body: the cells it read, those
 * at or above the threshold (what draws) and the records skipped. A grid
 * with nothing to draw is not ok, however well it parsed; a body that is
 * not a grid is not ok either, and says why, with no counts.
 * @param {string} text
 * @param {{ source: object, display: object }} entry A grid entry.
 * @returns {{ ok: boolean, cells?: number, above?: number, skipped?: number, error?: string }}
 */
export function probeLibraryGrid(text, entry) {
  let grid;
  try {
    grid = parseLibraryBody('grid', text, entry.source, entry.display);
  } catch (error) {
    if (!(error instanceof LibraryFormatError)) throw error;
    return { ok: false, error: error.message };
  }
  const { cells, above, skipped } = grid;
  return {
    ok: above > 0,
    cells,
    above,
    skipped,
    ...(above > 0 ? {} : { error: 'empty' }),
  };
}

/**
 * Parse one upstream body in a declared format: candidate features, or for
 * `grid` the grid itself (`parseLibraryGrid`).
 * @param {'geojson'|'geojsonl'|'csv'|'json'|'arcgis'|'grid'} format
 * @param {string} text
 * @param {{ columns?: { lat: string, lon: string }, records?: string, cellDegrees?: number, maxCells?: number }} [source]
 * @param {{ threshold?: number }} [display] A grid's threshold, for `above`.
 * @returns {{ candidates: unknown[], exceededTransferLimit: boolean } | LibraryGrid}
 */
export function parseLibraryBody(format, text, source = {}, display = {}) {
  if (format === 'csv')
    return {
      candidates: csvCandidates(text, source.columns),
      exceededTransferLimit: false,
    };
  if (format === 'geojsonl') {
    const candidates = String(text)
      .split('\n')
      .filter((line) => line.trim())
      .map(parseLibraryJson);
    return { candidates, exceededTransferLimit: false };
  }
  const payload = parseLibraryJson(text);
  if (format === 'grid') return parseLibraryGrid(payload, { source, display });
  if (format === 'json')
    return {
      candidates: jsonCandidates(payload, source),
      exceededTransferLimit: false,
    };
  if (format === 'arcgis' && payload?.error)
    throw new LibraryFormatError('ArcGIS service returned an error');
  return {
    candidates: geojsonCandidates(payload),
    exceededTransferLimit:
      format === 'arcgis' &&
      (payload?.exceededTransferLimit === true ||
        payload?.properties?.exceededTransferLimit === true),
  };
}

/**
 * The ArcGIS FeatureServer query URL for one page. The manifest's query may
 * set `where` and `outFields`; geometry is always WGS84 GeoJSON.
 * @param {string} layerUrl `.../FeatureServer/<n>` or `.../MapServer/<n>`.
 * @param {Record<string,string>|undefined} query
 * @param {number} offset
 * @param {number} pageSize
 * @returns {string}
 */
export function arcgisPageUrl(
  layerUrl,
  query = {},
  offset = 0,
  pageSize = 2000,
  bbox = null,
) {
  const url = new URL(`${String(layerUrl).replace(/\/+$/, '')}/query`);
  const params = new URLSearchParams({
    where: '1=1',
    outFields: '*',
    ...query,
    outSR: '4326',
    f: 'geojson',
    resultOffset: String(offset),
    resultRecordCount: String(pageSize),
    // A view-bounded load asks for what intersects the camera's box only.
    ...(bbox
      ? {
          geometry: bbox.map((value) => value.toFixed(6)).join(','),
          geometryType: 'esriGeometryEnvelope',
          inSR: '4326',
          spatialRel: 'esriSpatialRelIntersects',
        }
      : {}),
  });
  url.search = params.toString();
  return url.href;
}

/**
 * The URL to request for a non-ArcGIS dataset: the manifest URL plus its
 * declared query parameters.
 * @param {{ url: string, query?: Record<string,string> }} source
 * @returns {string}
 */
export function datasetRequestUrl(source) {
  const url = new URL(source.url);
  for (const [name, value] of Object.entries(source.query || {}))
    url.searchParams.set(name, value);
  return url.href;
}

/**
 * Fetch and normalize a whole dataset through a caller-supplied page reader,
 * following ArcGIS paging. The reader returns one page's text and owns byte
 * caps, redirects and cancellation. A `grid` entry's one body becomes its
 * grid (`parseLibraryGrid`), not features.
 * @param {object} entry A validated library entry (kind dataset).
 * @param {(url: string, budget: { remainingBytes: number }) => Promise<string>} readPage
 * @param {{ bbox?: number[]|null }} [options] A view-bounded ArcGIS load's
 *   `[west, south, east, north]`.
 * @returns {Promise<{ type: 'FeatureCollection', features: object[], dropped: number, truncated: boolean } | LibraryGrid>}
 */
export async function loadLibraryDataset(
  entry,
  readPage,
  { bbox = null } = {},
) {
  const { source, display } = entry;
  const budget = { remainingBytes: source.maxBytes };
  if (source.format === 'grid')
    return parseLibraryBody(
      'grid',
      await readPage(datasetRequestUrl(source), budget),
      source,
      display,
    );
  const candidates = [];
  let truncated = false;
  if (source.format === 'arcgis') {
    for (let page = 0; page < source.maxPages; page++) {
      const url = arcgisPageUrl(
        source.url,
        source.query,
        candidates.length,
        2000,
        bbox,
      );
      const parsed = parseLibraryBody('arcgis', await readPage(url, budget));
      candidates.push(...parsed.candidates);
      if (!parsed.exceededTransferLimit || !parsed.candidates.length) break;
      // The upstream holds more than was read: stopping here, at the
      // feature cap or the last page, leaves the dataset partial.
      if (
        candidates.length >= source.maxFeatures ||
        page === source.maxPages - 1
      ) {
        truncated = true;
        break;
      }
    }
  } else {
    const parsed = parseLibraryBody(
      source.format,
      await readPage(datasetRequestUrl(source), budget),
      source,
    );
    candidates.push(...parsed.candidates);
  }
  const bounded = boundLibraryFeatures(candidates, {
    maxFeatures: source.maxFeatures,
    display,
  });
  return {
    type: 'FeatureCollection',
    features: bounded.features,
    dropped: bounded.dropped,
    truncated: truncated || bounded.truncated,
  };
}
