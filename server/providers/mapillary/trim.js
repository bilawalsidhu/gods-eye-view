import { PbfReader, PbfWriter } from 'pbf';

/** Field number of `layers` in a Mapbox Vector Tile, and of `name` in a layer. */
const TILE_LAYER_FIELD = 3;
const LAYER_NAME_FIELD = 1;
/** A layer's `features`, `keys` and `values` fields. */
const LAYER_FEATURE_FIELD = 2;
const LAYER_KEY_FIELD = 3;
const LAYER_VALUE_FIELD = 4;
/** A feature's `tags` and `geometry` fields. */
const FEATURE_TAGS_FIELD = 2;
const FEATURE_GEOMETRY_FIELD = 4;

/** The photo fields the street-level layer reads; the rest of the `image` layer goes. */
export const IMAGE_FIELDS = Object.freeze([
  'id',
  'captured_at',
  'is_pano',
  'sequence_id',
  'compass_angle',
]);
/**
 * Photos kept per grid cell this many tile units a side (of 4096): about
 * 20 m at the equator at z14. In each cell the newest photo and the newest
 * 360° photo stay, so a dense city's ~150k photos come down to ~8k dots.
 */
export const IMAGE_CELL_UNITS = 32;

/** Read a layer's name without touching its features. */
function layerName(layerBytes) {
  const pbf = new PbfReader(layerBytes);
  let name = '';
  pbf.readFields((tag, _result, reader) => {
    if (tag !== LAYER_NAME_FIELD) return;
    name = reader.readString();
    reader.pos = reader.length; // the name is all we need
  }, null);
  return name;
}

/**
 * Drop whole layers from a vector tile without decoding kept layers, so a
 * 12 MB tile trims in milliseconds. Returns the input when nothing was dropped.
 * @param {Buffer|Uint8Array} bytes
 * @param {Iterable<string>} dropNames
 */
export function stripTileLayers(bytes, dropNames) {
  const drop = new Set(dropNames || []);
  if (!bytes?.length || !drop.size) return bytes;
  const reader = new PbfReader(bytes);
  const writer = new PbfWriter();
  let dropped = false;
  reader.readFields((tag, _result, pbf) => {
    if (tag !== TILE_LAYER_FIELD) return;
    const end = pbf.readVarint() + pbf.pos;
    const layerBytes = bytes.subarray(pbf.pos, end);
    pbf.pos = end;
    if (drop.has(layerName(layerBytes))) {
      dropped = true;
      return;
    }
    writer.writeBytesField(TILE_LAYER_FIELD, layerBytes);
  }, null);
  return dropped ? Buffer.from(writer.finish()) : bytes;
}

/**
 * Each field of a protobuf message: its number, the whole field's bytes
 * (key included) and, for a length-delimited field, its payload.
 */
function rawFields(bytes) {
  const pbf = new PbfReader(bytes);
  const fields = [];
  while (pbf.pos < pbf.length) {
    const start = pbf.pos;
    const key = pbf.readVarint();
    let payload = null;
    if ((key & 7) === 2) {
      const end = pbf.readVarint() + pbf.pos;
      payload = bytes.subarray(pbf.pos, end);
      pbf.pos = end;
    } else pbf.skip(key);
    fields.push({
      field: key >> 3,
      raw: bytes.subarray(start, pbf.pos),
      payload,
    });
  }
  return fields;
}

/** A vector-tile `Value`'s number or boolean; null for a string. */
function valueOf(bytes) {
  let value = null;
  new PbfReader(bytes).readFields((tag, _result, pbf) => {
    if (tag === 2) value = pbf.readFloat();
    else if (tag === 3) value = pbf.readDouble();
    else if (tag === 4) value = pbf.readVarint(true);
    else if (tag === 5) value = pbf.readVarint();
    else if (tag === 6) value = pbf.readSVarint();
    else if (tag === 7) value = pbf.readBoolean();
  }, null);
  return value;
}

/** Packed varints of a length-delimited payload. */
function packed(payload) {
  const pbf = new PbfReader(payload);
  const out = [];
  while (pbf.pos < pbf.length) out.push(pbf.readVarint());
  return out;
}

/** A feature geometry's first point in tile units, or null. */
function firstPoint(geometry) {
  if (geometry.length < 3 || (geometry[0] & 7) !== 1 || geometry[0] >> 3 < 1)
    return null;
  const unzig = (n) => (n >>> 1) ^ -(n & 1);
  return [unzig(geometry[1]), unzig(geometry[2])];
}

/** Append whole fields' bytes as they are. */
function writeRaw(writer, raw) {
  writer.realloc(raw.length);
  writer.buf.set(raw, writer.pos);
  writer.pos += raw.length;
}

/**
 * The `image` layer with only `IMAGE_FIELDS`, and in each `IMAGE_CELL_UNITS`
 * cell only its newest photo and its newest 360° photo (of two taken at the
 * same time, the first in the layer), in layer order. The same bytes always
 * give the same layer.
 * @param {Uint8Array} layerBytes  One layer's payload.
 * @returns {Uint8Array}
 */
export function thinImageLayer(layerBytes) {
  const keys = [];
  const values = [];
  const features = [];
  const other = [];
  for (const field of rawFields(layerBytes)) {
    if (field.field === LAYER_KEY_FIELD)
      keys.push(new TextDecoder().decode(field.payload));
    else if (field.field === LAYER_VALUE_FIELD) values.push(field.payload);
    else if (field.field === LAYER_FEATURE_FIELD) features.push(field.payload);
    else other.push(field.raw);
  }
  const keptKeys = new Map();
  for (const [i, key] of keys.entries())
    if (IMAGE_FIELDS.includes(key)) keptKeys.set(i, keptKeys.size);
  const capturedKey = keys.indexOf('captured_at');
  const panoKey = keys.indexOf('is_pano');
  const newest = new Map();
  const parsed = features.map((bytes, index) => {
    let tags = [];
    const rest = [];
    let point = null;
    for (const field of rawFields(bytes)) {
      if (field.field === FEATURE_TAGS_FIELD && field.payload) {
        tags = packed(field.payload);
        continue;
      }
      if (field.field === FEATURE_GEOMETRY_FIELD && field.payload)
        point = firstPoint(packed(field.payload));
      rest.push(field.raw);
    }
    let captured = 0;
    let pano = false;
    for (let i = 0; i + 1 < tags.length; i += 2) {
      const value = values[tags[i + 1]];
      if (!value) continue;
      if (tags[i] === capturedKey) captured = Number(valueOf(value)) || 0;
      else if (tags[i] === panoKey) pano = valueOf(value) === true;
    }
    if (point) {
      const cell = `${Math.floor(point[0] / IMAGE_CELL_UNITS)}/${Math.floor(point[1] / IMAGE_CELL_UNITS)}/${pano}`;
      const held = newest.get(cell);
      if (!held || captured > held.captured)
        newest.set(cell, { index, captured });
    }
    return { tags, rest };
  });
  const kept = new Set([...newest.values()].map(({ index }) => index));
  const writer = new PbfWriter();
  for (const raw of other) writeRaw(writer, raw);
  const valueAt = new Map();
  const keptValues = [];
  parsed.forEach(({ tags, rest }, index) => {
    if (!kept.has(index)) return;
    const out = [];
    for (let i = 0; i + 1 < tags.length; i += 2) {
      if (!keptKeys.has(tags[i]) || !values[tags[i + 1]]) continue;
      let at = valueAt.get(tags[i + 1]);
      if (at === undefined) {
        at = keptValues.length;
        valueAt.set(tags[i + 1], at);
        keptValues.push(values[tags[i + 1]]);
      }
      out.push(keptKeys.get(tags[i]), at);
    }
    const feature = new PbfWriter();
    if (out.length) feature.writePackedVarint(FEATURE_TAGS_FIELD, out);
    for (const raw of rest) writeRaw(feature, raw);
    writer.writeBytesField(LAYER_FEATURE_FIELD, feature.finish());
  });
  for (const [i, key] of keys.entries())
    if (keptKeys.has(i)) writer.writeStringField(LAYER_KEY_FIELD, key);
  for (const bytes of keptValues)
    writer.writeBytesField(LAYER_VALUE_FIELD, bytes);
  return writer.finish();
}

/** Zoom of the only tiles that carry the `image` layer. */
export const IMAGE_ZOOM = 14;

/**
 * A coverage tile as served: below z14 the `image` layer goes; at z14 it
 * stays, thinned (`thinImageLayer`). Other layers are copied as they are.
 * @param {Buffer|Uint8Array} bytes
 * @param {number} z
 * @returns {Buffer|Uint8Array}
 */
export function trimCoverageTile(bytes, z) {
  if (z !== IMAGE_ZOOM) return stripTileLayers(bytes, ['image']);
  if (!bytes?.length) return bytes;
  const writer = new PbfWriter();
  for (const field of rawFields(bytes)) {
    if (
      field.field === TILE_LAYER_FIELD &&
      field.payload &&
      layerName(field.payload) === 'image'
    )
      writer.writeBytesField(TILE_LAYER_FIELD, thinImageLayer(field.payload));
    else writeRaw(writer, field.raw);
  }
  return Buffer.from(writer.finish());
}
