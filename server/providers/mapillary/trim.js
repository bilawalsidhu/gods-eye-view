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

/**
 * A layer's name without touching its features: its first field 1 (empty when
 * that is not a string, or absent). Throws `MalformedTile` when the layer is
 * malformed before it.
 */
function layerName(layerBytes) {
  let name = null;
  const c = cursor(layerBytes);
  while (name === null && c.pos < layerBytes.length) {
    const key = c.varint();
    if (key < 8) throw new MalformedTile('field number 0');
    const payload = c.skip(key % 8);
    if (Math.floor(key / 8) === LAYER_NAME_FIELD)
      name =
        key % 8 === 2
          ? new TextDecoder().decode(layerBytes.subarray(payload, c.pos))
          : '';
  }
  return name ?? '';
}

/** A tile that is not a well-formed vector tile. */
class MalformedTile extends Error {}

/**
 * A cursor over protobuf bytes that allocates nothing per field: `varint`
 * reads at `pos` and moves it on. Varints keep their full value up to 2^53.
 */
function cursor(bytes) {
  const c = {
    pos: 0,
    varint() {
      let value = 0;
      let scale = 1;
      for (let i = 0; i < 10; i++) {
        if (c.pos >= bytes.length) throw new MalformedTile('truncated varint');
        const byte = bytes[c.pos++];
        value += (byte & 0x7f) * scale;
        if (byte < 0x80) return value;
        scale *= 128;
      }
      throw new MalformedTile('varint too long');
    },
    /** Skip a field's value of wire type `wire`; returns its payload start for wire 2. */
    skip(wire) {
      if (wire === 0) c.varint();
      else if (wire === 1) c.pos += 8;
      else if (wire === 5) c.pos += 4;
      else if (wire === 2) {
        const length = c.varint();
        const start = c.pos;
        c.pos += length;
        if (c.pos > bytes.length) throw new MalformedTile('field past the end');
        return start;
      } else throw new MalformedTile('unknown wire type');
      if (c.pos > bytes.length) throw new MalformedTile('field past the end');
      return -1;
    },
  };
  return c;
}

/**
 * Walk a message's fields: `visit(field, wire, start, end, payload)` with the
 * whole field's bytes `[start, end)` and, for wire 2, the payload's start.
 * Field number 0 is malformed.
 */
function eachField(bytes, from, to, visit) {
  const c = cursor(bytes.subarray(0, to));
  c.pos = from;
  while (c.pos < to) {
    const start = c.pos;
    const key = c.varint();
    const field = Math.floor(key / 8);
    if (field === 0) throw new MalformedTile('field number 0');
    const payload = c.skip(key & 7);
    visit(field, key & 7, start, c.pos, payload);
  }
}

const zigzag = (n) => (n % 2 ? -(n + 1) / 2 : n / 2);

/**
 * A vector-tile `Value` (bytes `[from, to)`) as a number and as a bool. The
 * last numeric field wins for the number (a bool counts 0 or 1, a string
 * leaves it, anything not finite is 0); the last bool field decides the bool
 * (set when not 0). Any other implementation of this thinning must read
 * them the same way (see the fixture in trim.test.mjs).
 */
function valueOf(bytes, from, to) {
  let number = 0;
  let flag = false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const c = cursor(bytes.subarray(0, to));
  c.pos = from;
  while (c.pos < to) {
    const key = c.varint();
    const field = Math.floor(key / 8);
    const wire = key % 8;
    if (field === 0) throw new MalformedTile('field number 0');
    if (wire === 0 && field >= 4 && field <= 7) {
      const raw = c.varint();
      if (field === 4) number = raw >= 2 ** 63 ? raw - 2 ** 64 : raw;
      else if (field === 6) number = zigzag(raw);
      else if (field === 7) {
        flag = raw !== 0;
        number = flag ? 1 : 0;
      } else number = raw;
      continue;
    }
    const start = c.pos;
    c.skip(wire);
    if (field === 2 && wire === 5) number = view.getFloat32(start, true);
    else if (field === 3 && wire === 1) number = view.getFloat64(start, true);
  }
  return { number: Number.isFinite(number) ? number : 0, flag };
}

/** A growable byte buffer with protobuf writes. */
function output(size) {
  let buf = new Uint8Array(Math.max(16, size));
  let pos = 0;
  const room = (n) => {
    if (pos + n <= buf.length) return;
    let length = buf.length * 2;
    while (length < pos + n) length *= 2;
    const grown = new Uint8Array(length);
    grown.set(buf.subarray(0, pos));
    buf = grown;
  };
  const out = {
    varint(value) {
      room(10);
      while (value >= 0x80) {
        buf[pos++] = (value % 128) | 0x80;
        value = Math.floor(value / 128);
      }
      buf[pos++] = value;
    },
    raw(bytes) {
      room(bytes.length);
      buf.set(bytes, pos);
      pos += bytes.length;
    },
    bytesField(field, bytes) {
      out.varint(field * 8 + 2);
      out.varint(bytes.length);
      out.raw(bytes);
    },
    finish: () => buf.subarray(0, pos),
    reset() {
      pos = 0;
    },
  };
  return out;
}

/**
 * The `image` layer with only `IMAGE_FIELDS`, and in each `IMAGE_CELL_UNITS`
 * cell only its newest photo and its newest 360° photo (of two taken at the
 * same time, the first in the layer), in layer order. The same bytes always
 * give the same layer, byte for byte (pinned by trim.test.mjs's fixture).
 *
 * It streams: features are walked in place and only their offsets kept, so a
 * dense layer (150k photos) costs a few typed arrays, not an object each.
 * @param {Uint8Array} layer  One layer's payload.
 * @returns {Uint8Array}
 */
export function thinImageLayer(layer) {
  // Pass 1: where everything is.
  const keys = [];
  const keyAt = [];
  const others = [];
  let featureCount = 0;
  let valueCount = 0;
  eachField(layer, 0, layer.length, (field, wire) => {
    if (wire === 2 && field === LAYER_FEATURE_FIELD) featureCount++;
    else if (wire === 2 && field === LAYER_VALUE_FIELD) valueCount++;
  });
  const featureAt = new Int32Array(featureCount * 2);
  const valueAt = new Int32Array(valueCount * 2);
  let f = 0;
  let v = 0;
  eachField(layer, 0, layer.length, (field, wire, start, end, payload) => {
    if (wire === 2 && field === LAYER_FEATURE_FIELD) {
      featureAt[f++] = payload;
      featureAt[f++] = end;
    } else if (wire === 2 && field === LAYER_VALUE_FIELD) {
      valueAt[v++] = payload;
      valueAt[v++] = end;
    } else if (wire === 2 && field === LAYER_KEY_FIELD) {
      keys.push(new TextDecoder().decode(layer.subarray(payload, end)));
      keyAt.push([payload, end]);
    } else others.push([start, end]);
  });
  const capturedKey = keys.indexOf('captured_at');
  const panoKey = keys.indexOf('is_pano');
  const keptKey = new Int32Array(keys.length).fill(-1);
  let keptKeys = 0;
  for (const [i, key] of keys.entries())
    if (IMAGE_FIELDS.includes(key)) keptKey[i] = keptKeys++;

  // Pass 2: the newest photo of each cell and kind.
  const cells = new Map();
  const bestFeature = [];
  const bestCaptured = [];
  for (let index = 0; index < featureCount; index++) {
    let tagsFrom = -1;
    let tagsTo = -1;
    let x = null;
    let y = null;
    eachField(
      layer,
      featureAt[index * 2],
      featureAt[index * 2 + 1],
      (field, wire, _start, end, payload) => {
        if (wire !== 2) return;
        if (field === FEATURE_TAGS_FIELD) {
          tagsFrom = payload;
          tagsTo = end;
        } else if (field === FEATURE_GEOMETRY_FIELD && end - payload >= 3) {
          // Only the first point: a MoveTo of at least one point.
          const g = cursor(layer.subarray(0, end));
          g.pos = payload;
          const command = g.varint();
          if (command % 8 === 1 && command >= 8) {
            x = zigzag(g.varint());
            y = zigzag(g.varint());
          }
        }
      },
    );
    if (x === null) continue;
    let captured = 0;
    let pano = false;
    if (tagsFrom >= 0) {
      const tags = cursor(layer.subarray(0, tagsTo));
      tags.pos = tagsFrom;
      while (tags.pos < tagsTo) {
        const key = tags.varint();
        if (tags.pos >= tagsTo) break;
        const value = tags.varint();
        if (value >= valueCount) continue;
        const from = valueAt[value * 2];
        const to = valueAt[value * 2 + 1];
        if (key === capturedKey) captured = valueOf(layer, from, to).number;
        else if (key === panoKey) pano = valueOf(layer, from, to).flag;
      }
    }
    const cell = `${Math.floor(x / IMAGE_CELL_UNITS)}/${Math.floor(y / IMAGE_CELL_UNITS)}/${pano ? 1 : 0}`;
    const at = cells.get(cell);
    if (at === undefined) {
      cells.set(cell, bestFeature.length);
      bestFeature.push(index);
      bestCaptured.push(captured);
    } else if (captured > bestCaptured[at]) {
      bestFeature[at] = index;
      bestCaptured[at] = captured;
    }
  }
  const kept = new Uint8Array(featureCount);
  for (const index of bestFeature) kept[index] = 1;

  // Pass 3: write the layer.
  const out = output(bestFeature.length * 64);
  for (const [start, end] of others) out.raw(layer.subarray(start, end));
  const valueTo = new Int32Array(valueCount).fill(-1);
  const keptValues = [];
  const feature = output(256);
  const packed = output(64);
  for (let index = 0; index < featureCount; index++) {
    if (!kept[index]) continue;
    const from = featureAt[index * 2];
    const to = featureAt[index * 2 + 1];
    const body = output(to - from + 16);
    let hasTags = false;
    eachField(layer, from, to, (field, wire, start, end, payload) => {
      if (field === FEATURE_TAGS_FIELD && wire === 2) {
        const pairs = output(end - payload);
        const tags = cursor(layer.subarray(0, end));
        tags.pos = payload;
        while (tags.pos < end) {
          const key = tags.varint();
          if (tags.pos >= end) break;
          const value = tags.varint();
          if (key >= keys.length || keptKey[key] < 0 || value >= valueCount)
            continue;
          if (valueTo[value] < 0) {
            valueTo[value] = keptValues.length;
            keptValues.push(value);
          }
          pairs.varint(keptKey[key]);
          pairs.varint(valueTo[value]);
        }
        const written = pairs.finish();
        if (written.length) {
          hasTags = true;
          packed.bytesField(FEATURE_TAGS_FIELD, written);
        }
        return;
      }
      body.raw(layer.subarray(start, end));
    });
    if (hasTags) feature.raw(packed.finish());
    feature.raw(body.finish());
    out.bytesField(LAYER_FEATURE_FIELD, feature.finish());
    feature.reset();
    packed.reset();
  }
  for (const [i, [from, to]] of keyAt.entries())
    if (keptKey[i] >= 0)
      out.bytesField(LAYER_KEY_FIELD, layer.subarray(from, to));
  for (const value of keptValues)
    out.bytesField(
      LAYER_VALUE_FIELD,
      layer.subarray(valueAt[value * 2], valueAt[value * 2 + 1]),
    );
  return out.finish();
}

/** Zoom of the only tiles that carry the `image` layer. */
export const IMAGE_ZOOM = 14;

/**
 * A coverage tile as served: below z14 the `image` layer goes; at z14 it
 * stays, thinned (`thinImageLayer`). Other layers are copied as they are. A
 * z14 tile whose photos cannot be read loses its `image` layer instead, and a
 * tile that cannot be read at all throws: the whole, unthinned tile is never
 * served or kept.
 * @param {Buffer|Uint8Array} bytes
 * @param {number} z
 * @returns {Buffer|Uint8Array}
 */
export function trimCoverageTile(bytes, z) {
  if (!bytes?.length) return bytes;
  const layers = [];
  eachField(bytes, 0, bytes.length, (field, wire, start, end, payload) => {
    const image =
      field === TILE_LAYER_FIELD &&
      wire === 2 &&
      layerName(bytes.subarray(payload, end)) === 'image';
    layers.push({ start, end, payload, image });
  });
  const out = output(z === IMAGE_ZOOM ? bytes.length / 4 : bytes.length);
  for (const { start, end, payload, image } of layers) {
    if (!image) out.raw(bytes.subarray(start, end));
    else if (z === IMAGE_ZOOM) {
      let thinned = null;
      try {
        thinned = thinImageLayer(bytes.subarray(payload, end));
      } catch (error) {
        if (!(error instanceof MalformedTile)) throw error;
      }
      if (thinned) out.bytesField(TILE_LAYER_FIELD, thinned);
    }
  }
  return Buffer.from(out.finish());
}
