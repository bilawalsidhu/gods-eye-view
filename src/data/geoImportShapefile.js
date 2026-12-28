/**
 * ESRI Shapefile reading for the session-local file import, with no
 * dependency: geometry from the `.shp`, a feature name from the `.dbf`, the
 * text encoding from the `.cpg`, and from the `.prj` whether the coordinates
 * are longitude and latitude or projected. Projected ones are converted
 * (geoImportProjection.js); without a `.prj` they are refused. The `.shx`
 * index is not needed: records are read in order.
 */
import {
  GeoImportError,
  IMPORT_FIELDS,
  importFields,
} from './geoImportShared.js';
import {
  projectionName,
  projectionToLonLat,
  unreadableSystemError,
} from './geoImportProjection.js';
import { msg } from '../i18n/marker.js';

/** The files of one Shapefile, by extension. */
export const SHAPEFILE_PARTS = Object.freeze([
  'shp',
  'shx',
  'dbf',
  'prj',
  'cpg',
]);

// Indexes and metadata ArcGIS and QGIS write beside a `.shp`, which the
// import does not read: `roads.sbn`, `roads.shp.xml`, `roads.NAME.atx`.
const SIDECAR =
  /(?:\.(?:sbn|sbx|qix|fix|aih|ain|qpj|qmd)|\.shp\.xml|\.[^.]+\.atx)$/i;

const PROJECTED = msg(
  'That Shapefile uses projected coordinates but has no .prj file to convert them from. Import it with its .prj file, or zip them together.',
);
const LONE_PART = msg(
  'That file is part of a Shapefile: import it with its .shp file, or zip them together.',
);

// Shape types by their kind of geometry. Z and M variants add measures after
// the same x/y layout, which the import does not use.
const SHAPE_KINDS = new Map([
  [1, 'point'],
  [11, 'point'],
  [21, 'point'],
  [8, 'multipoint'],
  [18, 'multipoint'],
  [28, 'multipoint'],
  [3, 'line'],
  [13, 'line'],
  [23, 'line'],
  [5, 'polygon'],
  [15, 'polygon'],
  [25, 'polygon'],
]);

/**
 * The Shapefile part a file name ends in, or null.
 * @param {string} name
 * @returns {string|null}
 */
export function shapefilePart(name) {
  const ext = /\.([a-z]+)$/i.exec(String(name || ''))?.[1]?.toLowerCase();
  return SHAPEFILE_PARTS.includes(ext) ? ext : null;
}

/** The refusal for a `.dbf`, `.shx`, `.prj` or `.cpg` chosen without its `.shp`. */
export function lonePartError() {
  return new GeoImportError(LONE_PART);
}

/**
 * Fold the parts of each Shapefile among `files` into one item, so a person
 * can pick or drop the `.shp` with its `.dbf` and `.prj` together. A `.shp`
 * with companions becomes `{name, size, shapefileParts}`; a lone `.shp`, a
 * part without its `.shp` and every other file pass through unchanged. The
 * sidecars of a `.shp` among them (`.sbn`, `.qix`, ...) are left out.
 * @param {Array<File>} files
 * @returns {Array<File|{name: string, size: number, shapefileParts: object}>}
 */
export function bundleShapefileFiles(files) {
  const groups = new Map();
  const baseOf = (file) =>
    String(file?.name || '')
      .slice(0, -4)
      .toLowerCase();
  for (const file of files) {
    const part = shapefilePart(file?.name);
    if (!part) continue;
    const base = baseOf(file);
    if (!groups.has(base)) groups.set(base, {});
    groups.get(base)[part] ??= file;
  }
  return files.flatMap((file) => {
    const part = shapefilePart(file?.name);
    if (!part) {
      const name = String(file?.name || '');
      const base = name.replace(SIDECAR, '').toLowerCase();
      return SIDECAR.test(name) && groups.get(base)?.shp ? [] : [file];
    }
    const parts = groups.get(baseOf(file));
    if (!parts.shp || Object.keys(parts).length === 1) return [file];
    if (parts[part] !== file) return [];
    if (part !== 'shp') return [];
    return [
      {
        name: parts.shp.name,
        size: Object.values(parts).reduce((sum, item) => sum + item.size, 0),
        shapefileParts: parts,
      },
    ];
  });
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++)
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * The parts of a Shapefile picked together (`bundleShapefileFiles`) as one
 * file: a stored zip of them under the `.shp`'s name. The import reads it as
 * a zip, and a host that keeps the person's files across a reload keeps
 * these bytes like any other file's.
 * @param {{name: string, shapefileParts: object}} bundle
 * @returns {Promise<File>}
 */
export async function shapefilePartsFile({ name, shapefileParts }) {
  const encoder = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const part of Object.values(shapefileParts)) {
    const data = new Uint8Array(await part.arrayBuffer());
    const path = encoder.encode(String(part.name));
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, path.length, true);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    entry.setUint16(6, 20, true);
    entry.setUint16(8, 0x0800, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, data.length, true);
    entry.setUint32(24, data.length, true);
    entry.setUint16(28, path.length, true);
    entry.setUint32(42, offset, true);
    chunks.push(local, path, data);
    central.push(entry, path);
    offset += 30 + path.length + data.length;
  }
  const size = central.reduce((n, chunk) => n + chunk.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  const count = central.length / 2;
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, count, true);
  end.setUint16(10, count, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new File([...chunks, ...central, end], name);
}

/**
 * The Shapefiles in a zip archive's entries, each as its parts' bytes. Mac
 * resource forks (`__MACOSX/`, `._name`) are skipped.
 * @param {Map<string, Uint8Array>} entries Entry path → contents.
 * @returns {Array<{name: string, shp: Uint8Array, dbf?: Uint8Array, prj?: Uint8Array, cpg?: Uint8Array}>}
 *   `name`: the layer, the `.shp`'s file name without its folder or extension.
 */
export function shapefilesInZip(entries) {
  const byLowerPath = new Map();
  const original = new Map();
  for (const [path, bytes] of entries) {
    if (/(^|\/)(__MACOSX\/|\._)/.test(path)) continue;
    byLowerPath.set(path.toLowerCase(), bytes);
    original.set(path.toLowerCase(), path);
  }
  const found = [];
  for (const [path, shp] of byLowerPath) {
    if (!path.endsWith('.shp')) continue;
    const base = path.slice(0, -4);
    const name = original.get(path).slice(0, -4).split('/').pop();
    const parts = { name, shp };
    for (const part of ['dbf', 'prj', 'cpg']) {
      const bytes = byLowerPath.get(`${base}.${part}`);
      if (bytes) parts[part] = bytes;
    }
    found.push(parts);
  }
  return found;
}

const WKT_KINDS = new Map([
  ['PROJCS', 'projected'],
  ['PROJCRS', 'projected'],
  ['PROJECTEDCRS', 'projected'],
  ['GEOGCS', 'geographic'],
  ['GEOGCRS', 'geographic'],
  ['GEOGRAPHICCRS', 'geographic'],
  ['GEODCRS', 'geographic'],
  ['GEODETICCRS', 'geographic'],
]);
/** Wrappers proj4 reads as the system they hold. */
const WKT_WRAPPERS = new Set(['COMPD_CS', 'COMPOUNDCRS', 'BOUNDCRS']);

/**
 * What a `.prj` says about its coordinates: `absent` with no text,
 * `projected` or `geographic` for such a system, also as the first system in
 * a wrapper proj4 reads (COMPD_CS, BOUNDCRS), and `unrecognised` for
 * anything else (LOCAL_CS).
 * @param {string} text Well-known text, with `[` or `(` brackets.
 * @returns {'absent'|'geographic'|'projected'|'unrecognised'}
 */
export function prjKind(text) {
  const head = String(text || '')
    .replace(/^﻿/, '')
    .trim()
    .toUpperCase();
  if (!head) return 'absent';
  const keywords = head.match(/\b\w+(?=\s*[[(])/g) || [];
  const systems = WKT_WRAPPERS.has(keywords[0])
    ? keywords
    : keywords.slice(0, 1);
  for (const keyword of systems)
    if (WKT_KINDS.has(keyword)) return WKT_KINDS.get(keyword);
  return 'unrecognised';
}

/**
 * Read the geometries of a `.shp`, one per record (null for a null shape),
 * as GeoJSON geometries in longitude and latitude, each point converted by
 * `toLonLat` when given. Stops once more than `maxPositions` points have been
 * read and reports `over`. A malformed file throws a plain Error; without
 * `toLonLat`, coordinates outside longitude and latitude throw the
 * projected-coordinates refusal.
 * @param {Uint8Array} bytes
 * @param {{maxPositions?: number,
 *   toLonLat?: (x: number, y: number) => number[]|null}} [options]
 * @returns {{geometries: Array<object|null>, positions: number, over: boolean}}
 */
export function readShpGeometries(
  bytes,
  { maxPositions = Infinity, toLonLat } = {},
) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 100 || view.getInt32(0, false) !== 9994)
    throw new Error('Not a Shapefile');
  const fileType = view.getInt32(32, true);
  if (fileType !== 0 && !SHAPE_KINDS.has(fileType))
    throw new Error(`Unsupported shape type ${fileType}`);
  const end = view.getInt32(24, false) * 2;
  if (end > bytes.length) throw new Error('Truncated file');
  const geometries = [];
  let positions = 0;
  let offset = 100;
  while (offset + 8 <= end) {
    const start = offset + 8;
    const length = view.getInt32(offset + 4, false) * 2;
    offset = start + length;
    if (length < 4 || offset > end) throw new Error('Truncated record');
    const type = view.getInt32(start, true);
    if (type === 0) {
      geometries.push(null);
      continue;
    }
    const kind = SHAPE_KINDS.get(type);
    if (!kind) throw new Error(`Unsupported shape type ${type}`);
    const readPoints = (at, count) => {
      if (count < 0 || at + count * 16 > offset)
        throw new Error('Truncated points');
      positions += count;
      const points = new Array(count);
      for (let i = 0; i < count; i++) {
        points[i] = position(view, at + i * 16, toLonLat);
        // A point without numbers leaves its whole shape out, not the file.
        if (!points[i]) return null;
      }
      return points;
    };
    let geometry;
    if (kind === 'point') {
      const point = readPoints(start + 4, 1);
      geometry = point && { type: 'Point', coordinates: point[0] };
    } else if (kind === 'multipoint') {
      if (start + 40 > offset) throw new Error('Truncated record');
      const points = readPoints(start + 40, view.getInt32(start + 36, true));
      geometry = points?.length
        ? { type: 'MultiPoint', coordinates: points }
        : null;
    } else {
      if (start + 44 > offset) throw new Error('Truncated record');
      const partCount = view.getInt32(start + 36, true);
      const pointCount = view.getInt32(start + 40, true);
      const pointsAt = start + 44 + partCount * 4;
      if (partCount < 0 || pointsAt > offset) throw new Error('Bad parts');
      const starts = [];
      for (let i = 0; i < partCount; i++)
        starts.push(view.getInt32(start + 44 + i * 4, true));
      const points = readPoints(pointsAt, pointCount);
      const parts = points
        ? starts.map((from, i) => {
            const to = i + 1 < starts.length ? starts[i + 1] : pointCount;
            if (from < 0 || to < from || to > pointCount)
              throw new Error('Bad parts');
            return points.slice(from, to);
          })
        : [];
      // A shape with no parts is an empty shape: nothing to draw.
      geometry = !parts.length
        ? null
        : kind === 'line'
          ? lineGeometry(parts)
          : polygonGeometry(parts);
    }
    if (positions > maxPositions) return { geometries, positions, over: true };
    geometries.push(geometry);
  }
  if (offset < end) throw new Error('Truncated record');
  return { geometries, positions, over: false };
}

/**
 * How far past ±180/±90 a coordinate may round (about a centimetre) before
 * it counts as projected. Natural Earth writes 180.00000000000006.
 */
const ROUNDING = 1e-7;

/**
 * One x/y pair, converted by `toLonLat` when given, checked to be longitude
 * and latitude and clamped to their range, or null when either number is
 * missing (NaN, infinite) or a conversion fails.
 */
function position(view, at, toLonLat) {
  let x = view.getFloat64(at, true);
  let y = view.getFloat64(at + 8, true);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (toLonLat) {
    [x, y] = toLonLat(x, y) ?? [];
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  }
  if (Math.abs(x) > 180 + ROUNDING || Math.abs(y) > 90 + ROUNDING) {
    if (toLonLat) return null;
    throw new GeoImportError(PROJECTED);
  }
  return [Math.max(-180, Math.min(180, x)), Math.max(-90, Math.min(90, y))];
}

function lineGeometry(parts) {
  const lines = parts.filter((part) => part.length >= 2);
  if (!lines.length) return null;
  return lines.length === 1
    ? { type: 'LineString', coordinates: lines[0] }
    : { type: 'MultiLineString', coordinates: lines };
}

/** Twice the signed area: positive counter-clockwise, negative clockwise. */
function signedArea(ring) {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
    sum += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
  return sum;
}

function ringContains(ring, [x, y]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)
      inside = !inside;
  }
  return inside;
}

/** A ring's `[west, south, east, north]`. */
function ringBox(ring) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of ring) {
    if (x < box[0]) box[0] = x;
    if (y < box[1]) box[1] = y;
    if (x > box[2]) box[2] = x;
    if (y > box[3]) box[3] = y;
  }
  return box;
}

/**
 * Shapefile rings are clockwise outside and counter-clockwise for holes.
 * Each hole joins the first outer ring that contains it; a hole inside none
 * is drawn as an outer ring. An outer ring inside another, and not in one of
 * its holes, is a hole written the other way round (as RFC 7946 orders
 * rings): it joins that ring. Rings come out in GeoJSON's (RFC 7946) order:
 * outer counter-clockwise, holes clockwise.
 */
function polygonGeometry(parts) {
  const outers = [];
  const holes = [];
  for (const ring of parts) {
    if (ring.length < 4) continue;
    const area = signedArea(ring);
    if (area < 0) outers.push([ring.slice().reverse()]);
    else if (area > 0) holes.push(ring);
  }
  const clockwise = outers.length;
  for (const hole of holes) {
    const owner = outers.find((polygon) => ringContains(polygon[0], hole[0]));
    if (owner) owner.push(hole.slice().reverse());
    else outers.push([hole]);
  }
  // Every counter-clockwise ring a hole: the winding is the format's own.
  // Otherwise a clockwise ring may be a hole written the other way round.
  if (outers.length === clockwise) return polygonResult(outers);
  const boxes = new Map(
    outers.map((polygon) => [polygon, ringBox(polygon[0])]),
  );
  for (let i = clockwise - 1; i >= 0; i--) {
    const [ring, ...inner] = outers[i];
    const [x, y] = ring[0];
    const owner = outers.find((polygon, j) => {
      const box = boxes.get(polygon);
      if (
        j === i ||
        !box ||
        x < box[0] ||
        x > box[2] ||
        y < box[1] ||
        y > box[3]
      )
        return false;
      return (
        ringContains(polygon[0], ring[0]) &&
        !polygon.slice(1).some((hole) => ringContains(hole, ring[0]))
      );
    });
    if (!owner) continue;
    outers.splice(i, 1);
    owner.push(ring.slice().reverse());
    // What it held as holes were islands in that hole.
    for (const hole of inner) outers.push([hole.slice().reverse()]);
  }
  return polygonResult(outers);
}

function polygonResult(outers) {
  if (!outers.length) return null;
  return outers.length === 1
    ? { type: 'Polygon', coordinates: outers[0] }
    : { type: 'MultiPolygon', coordinates: outers };
}

/** Windows code pages by number, as TextDecoder labels. */
const CODE_PAGES = new Map([
  [866, 'ibm866'],
  [874, 'windows-874'],
  [932, 'shift_jis'],
  [936, 'gbk'],
  [949, 'euc-kr'],
  [950, 'big5'],
  [65001, 'utf-8'],
]);
for (let page = 1250; page <= 1258; page++)
  CODE_PAGES.set(page, `windows-${page}`);

/**
 * The code page a `.dbf`'s language driver byte names (where the platform
 * decodes it), for a file without a `.cpg`. The Windows-1252 ones are left
 * out: without a `.cpg` text falls back to Windows-1252 anyway.
 */
const DRIVER_CODE_PAGES = new Map([
  [0x13, 932],
  [0x26, 866],
  [0x4d, 936],
  [0x4e, 949],
  [0x4f, 950],
  [0x50, 874],
  [0x65, 866],
  [0x78, 950],
  [0x79, 949],
  [0x7a, 936],
  [0x7b, 932],
  [0x7c, 874],
  [0xc8, 1250],
  [0xc9, 1251],
  [0xca, 1254],
  [0xcb, 1253],
  [0xcc, 1257],
]);

/**
 * The `.cpg` encoding label as a TextDecoder: a code page by its number
 * (`1252`, `CP936`) or a label as given (`UTF-8`). Without a `.cpg`, the
 * code page `driver` names, if any.
 */
function decoderFor(cpg, driver) {
  const label = new TextDecoder().decode(cpg || new Uint8Array()).trim();
  const codePage = label
    ? /^(?:ANSI\s*|CP\s*)?(\d{3,5})$/i.exec(label)?.[1]
    : DRIVER_CODE_PAGES.get(driver);
  try {
    if (codePage) {
      const name = CODE_PAGES.get(Number(codePage));
      return name ? new TextDecoder(name) : null;
    }
    if (label) return new TextDecoder(label);
  } catch {
    // An encoding the platform does not know: guess as below.
  }
  return null;
}

/**
 * The text field a feature's name is read from: `NAME` itself, else the
 * first character field with NAME in it (`LGA_NAME24`, `NAME_EN`), else
 * `LABEL` or `TITLE`.
 */
function nameField(fields) {
  const text = fields.filter((field) => field.type === 'C');
  return (
    text.find((field) => /^name$/i.test(field.name)) ||
    text.find((field) => /name/i.test(field.name)) ||
    text.find((field) => /^(label|title)$/i.test(field.name)) ||
    null
  );
}

/**
 * Read each record's name from a `.dbf`, and which records are deleted;
 * `record(i, max)` reads record `i`'s fields when asked, so a file fitted to
 * the limits reads only the ones it keeps. Without a `.cpg`, text is read in
 * the code page the language driver byte names, else as UTF-8, or as
 * Windows-1252 when it is not valid UTF-8. A record's fields are its
 * non-empty values (`importFields`, keeping `max`): numbers as numbers
 * (integers too large for one as their digits), dates as `YYYY-MM-DD`.
 * `records` reads every record's. A header that does not fit its file throws
 * a plain Error.
 * @param {Uint8Array} bytes
 * @param {Uint8Array} [cpg]
 * @returns {{names: Array<string|undefined>, deleted: boolean[],
 *   record: (i: number, max?: number) => Array<[string, string|number]>|null,
 *   records: Array<Array<[string, string|number]>|null>}}
 */
export function readDbfNames(bytes, cpg) {
  const names = [];
  const deleted = [];
  if (!bytes || bytes.length < 32)
    return { names, deleted, record: () => null, records: [] };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(4, true);
  const headerLength = view.getUint16(8, true);
  const recordLength = view.getUint16(10, true);
  if (headerLength < 32 || headerLength > bytes.length)
    throw new Error('Bad .dbf header');
  const given = decoderFor(cpg, bytes[29]);
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  const latin = new TextDecoder('windows-1252');
  const decode = (value) => {
    if (given) return given.decode(value);
    try {
      return utf8.decode(value);
    } catch {
      return latin.decode(value);
    }
  };
  const fields = [];
  let at = 1;
  for (
    let offset = 32;
    offset + 32 <= headerLength && bytes[offset] !== 0x0d;
    offset += 32
  ) {
    const raw = bytes.subarray(offset, offset + 11);
    const nul = raw.indexOf(0);
    const name = decode(nul < 0 ? raw : raw.subarray(0, nul));
    const length = bytes[offset + 16];
    fields.push({
      name,
      type: String.fromCharCode(bytes[offset + 11]),
      at,
      length,
    });
    at += length;
  }
  // Every field inside its record, so no value reads the next record's bytes.
  if (recordLength < at) throw new Error('Bad .dbf header');
  const field = nameField(fields);
  const read = (record, { at, length }) =>
    decode(bytes.subarray(record + at, record + at + length))
      .replace(/\u0000/g, '')
      .trim();
  const stored = Math.min(
    count,
    Math.floor((bytes.length - headerLength) / recordLength),
  );
  for (let i = 0; i < stored; i++) {
    const record = headerLength + i * recordLength;
    deleted.push(bytes[record] === 0x2a);
    names.push((field && read(record, field)) || undefined);
  }
  const record = (i, max) =>
    i >= 0 && i < stored
      ? importFields(
          dbfValues(headerLength + i * recordLength, fields, read),
          max,
        )
      : null;
  return {
    names,
    deleted,
    record,
    get records() {
      return names.map((_, i) => record(i));
    },
  };
}

/** A record's non-empty values as `[field, value]`. */
function* dbfValues(record, fields, read) {
  for (const field of fields) {
    const text = read(record, field);
    if (!text) continue;
    if (field.type === 'N' || field.type === 'F') {
      // An overflowing number is written as asterisks: no value.
      const number = Number(text);
      if (Number.isInteger(number) && !Number.isSafeInteger(number))
        yield [field.name, text];
      else if (Number.isFinite(number)) yield [field.name, number];
    } else if (field.type === 'D' && /^\d{8}$/.test(text))
      yield [
        field.name,
        `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6)}`,
      ];
    else if (field.type !== 'L' || text !== '?') yield [field.name, text];
  }
}

/**
 * Give each Shapefile whose `.prj` names a projected system its conversion
 * to longitude and latitude (`toLonLat`). Loads proj4 only for such a file.
 * Refuses, naming it, a system proj4 cannot read or a `.prj` that names
 * neither a projected nor a geographic system (`prjKind`).
 * @param {Array<{prj?: Uint8Array}>} shapefiles
 * @returns {Promise<{shapefiles: Array<object>, systems: string[]}>}
 *   `systems`: the converted systems' names, each once.
 */
export async function convertProjectedShapefiles(shapefiles) {
  const systems = new Set();
  const out = [];
  for (const shapefile of shapefiles) {
    const text = new TextDecoder().decode(shapefile.prj || new Uint8Array());
    const kind = prjKind(text);
    if (kind === 'unrecognised')
      throw unreadableSystemError(projectionName(text));
    if (kind !== 'projected') {
      out.push(shapefile);
      continue;
    }
    const { system, toLonLat } = await projectionToLonLat(text);
    systems.add(system);
    out.push({ ...shapefile, toLonLat });
  }
  return { shapefiles: out, systems: [...systems] };
}

/**
 * Convert Shapefiles to one GeoJSON FeatureCollection, the feature names
 * read from each `.dbf`; a shape with none is named after its layer and
 * record number ("roads 3"). A Shapefile with `toLonLat`
 * (`convertProjectedShapefiles`) is converted; any other whose `.prj` names
 * a projected system, or none it knows, is refused naming it before reading
 * any geometry. Stops at `maxPositions` points in all and reports `over`.
 * @param {Array<{name?: string, shp: Uint8Array, dbf?: Uint8Array, prj?: Uint8Array, cpg?: Uint8Array, toLonLat?: Function}>} shapefiles
 * @param {{maxPositions?: number}} [options]
 * @returns {{geojson: object, over: boolean}}
 */
export function shapefilesToGeoJson(
  shapefiles,
  { maxPositions = Infinity } = {},
) {
  for (const { prj, toLonLat } of shapefiles) {
    const text = new TextDecoder().decode(prj || new Uint8Array());
    if (!toLonLat && ['projected', 'unrecognised'].includes(prjKind(text)))
      throw unreadableSystemError(projectionName(text));
  }
  const features = [];
  let remaining = maxPositions;
  for (const { name: layer, shp, dbf, cpg, toLonLat } of shapefiles) {
    const read = readShpGeometries(shp, { maxPositions: remaining, toLonLat });
    if (read.over)
      return { geojson: { type: 'FeatureCollection', features }, over: true };
    remaining -= read.positions;
    const { names, deleted, record } = readDbfNames(dbf, cpg);
    read.geometries.forEach((geometry, i) => {
      if (!geometry || deleted[i]) return;
      const name = names[i] || (layer ? `${layer} ${i + 1}` : null);
      features.push({
        type: 'Feature',
        properties: name ? { name } : {},
        geometry,
        // Read once the file is fitted to the limits (see IMPORT_FIELDS).
        [IMPORT_FIELDS]: (max) => record(i, max),
      });
    });
  }
  return { geojson: { type: 'FeatureCollection', features }, over: false };
}
