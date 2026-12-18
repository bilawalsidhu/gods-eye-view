/**
 * Test doubles shared by the Recent Imagery tests: manual timers, fetch
 * responses, and the Cesium/viewer/document fakes the box tool needs.
 */
import { deflateSync, inflateSync, crc32 } from 'node:zlib';
import { lonLatToUtm, utmFromEpsg, centralMeridian } from './utm.js';
import { thumbnailOrder } from './model.js';
import {
  FAKE_EVENT_TYPES as EVENT_TYPES,
  FakeScreenSpaceEventHandler,
  fakeInput,
} from '../../input/testDoubles.mjs';

export const BOX = Object.freeze({
  west: -97.8,
  south: 30.2,
  east: -97.7,
  north: 30.3,
});

export const FIJI_BOX = Object.freeze({
  west: 179,
  south: -18,
  east: -177,
  north: -17,
});

export const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Timers that fire only when the test says so. */
export function manualTimers() {
  const pending = new Map();
  const cleared = [];
  let nextId = 1;
  return {
    pending,
    cleared,
    setTimeoutImpl(fn, ms) {
      const id = nextId++;
      pending.set(id, { fn, ms });
      return id;
    },
    clearTimeoutImpl(id) {
      cleared.push(id);
      pending.delete(id);
    },
    /** Fire every armed timer, in order. */
    flush() {
      const entries = [...pending.values()];
      pending.clear();
      for (const entry of entries) entry.fn();
    },
    armed: () => pending.size,
  };
}

/** A `fetch` response with case-insensitive headers. */
export function response({
  ok = true,
  status = ok ? 200 : 500,
  json = {},
  headers = {},
  blob = { size: 1 },
} = {}) {
  const lower = new Map(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
  );
  return {
    ok,
    status,
    headers: { get: (name) => lower.get(name.toLowerCase()) ?? null },
    json: async () => json,
    blob: async () => blob,
  };
}

/**
 * Cesium, viewer and document fakes for `initImageryBoxTool`. The canvas is
 * 1000 × 500 px mapped linearly onto 0.2° near Austin; y < 40 px is sky.
 */
export function boxToolFakes() {
  class CustomDataSource {
    constructor(name) {
      this.name = name;
      const values = [];
      this.entities = {
        values,
        add: (entity) => (values.push(entity), entity),
        removeAll: () => values.splice(0),
      };
    }
  }
  const color = { withAlpha: (alpha) => ({ alpha }) };
  const cesium = {
    CustomDataSource,
    CallbackProperty: class {},
    PolylineDashMaterialProperty: class {},
    ClassificationType: { BOTH: 'both' },
    Color: { fromCssColorString: () => color },
    Rectangle: { fromDegrees: () => ({}) },
    Cartesian3: { fromDegreesArray: (values) => values },
  };

  const stock = new FakeScreenSpaceEventHandler();
  const originalClick = () => 'select';
  const originalDouble = () => 'track';
  stock.setInputAction(originalClick, EVENT_TYPES.LEFT_CLICK);
  stock.setInputAction(originalDouble, EVENT_TYPES.LEFT_DOUBLE_CLICK);
  const sources = [];
  const viewer = {
    renders: 0,
    get canvas() {
      return this.scene.canvas;
    },
    scene: {
      canvas: { clientWidth: 1000, clientHeight: 500 },
      screenSpaceCameraController: { enableInputs: true },
      requestRender: () => {
        viewer.renders += 1;
      },
    },
    screenSpaceEventHandler: stock,
    dataSources: {
      sources,
      add: (source) => (sources.push(source), Promise.resolve(source)),
      remove: (source) => sources.splice(sources.indexOf(source), 1),
    },
  };

  const listeners = [];
  const classes = new Set();
  const documentRef = {
    listeners,
    classes,
    addEventListener: (type, fn) => listeners.push([type, fn]),
    removeEventListener: (type, fn) => {
      const index = listeners.findIndex((entry) => entry[1] === fn);
      if (index >= 0) listeners.splice(index, 1);
    },
    body: {
      classList: {
        add: (name) => classes.add(name),
        remove: (name) => classes.delete(name),
      },
    },
  };

  const input = fakeInput(viewer);

  const pickWorld = (_viewer, nx, ny) =>
    ny * 500 < 40 ? null : { lon: -97.9 + nx * 0.2, lat: 30.4 - ny * 0.2 };
  /** Whether the tool has pointer input bound on the scene's dispatcher. */
  const bound = () => input.input.subscriberCount() > 0;
  const fire = (type, event) => input.handler.fire(EVENT_TYPES[type], event);
  /** Dispatch a keydown to the tool's document listener. */
  const key = (name) => {
    const event = {
      key: name,
      prevented: false,
      stopped: false,
      preventDefault() {
        this.prevented = true;
      },
      stopImmediatePropagation() {
        this.stopped = true;
      },
    };
    listeners.find(([type]) => type === 'keydown')?.[1](event);
    return event;
  };
  return {
    cesium,
    viewer,
    documentRef,
    pickWorld,
    input: input.input,
    stockEnabled: input.stockEnabled,
    bound,
    fire,
    key,
    types: EVENT_TYPES,
    originalClick,
    originalDouble,
  };
}

// ---- the layer's injected parts --------------------------------------

export function candidate(product, day, cloud = 5) {
  const granules =
    product === 'VIIRS'
      ? []
      : [
          {
            id: `${product}-${day}`,
            product,
            timeStart: `${day}T17:12:00Z`,
            timeEnd: `${day}T17:14:00Z`,
            cloud,
          },
        ];
  return {
    key: `${product}:${day}`,
    product,
    day,
    granules,
    cloud: granules.length ? { min: cloud, max: cloud } : null,
    timeRange: granules.length
      ? { start: granules[0].timeStart, end: granules[0].timeEnd }
      : null,
    availability: granules.length ? 'present' : 'unknown',
    coverage: 'full',
  };
}

// Strip order, newest first: V21 (unprobed), S18 (clear), L16 (cloudy), V15.
export const CANDIDATES = Object.freeze([
  candidate('VIIRS', '2026-09-21'),
  candidate('S30', '2026-09-18', 12),
  candidate('L30', '2026-09-16', 60),
  candidate('VIIRS', '2026-09-15'),
]);

export function fakeRenderer() {
  const calls = [];
  const owned = { a: null, b: null };
  let host = { kind: 'none' };
  let peak = 0;
  /** Every host the renderer was bound to, as given. */
  const hosts = [];
  const exports = [];
  return {
    calls,
    hosts,
    /** The candidate each slot last drew, as given (an hour's carries its minute). */
    drawn: { a: null, b: null },
    /** Every `exportImage` call: `{ candidate, box, options }`. */
    exports,
    /** What `exportImage` answers. */
    exportAnswer: {
      bytes: new ArrayBuffer(8),
      drawn: true,
      metresPerPixel: 10,
    },
    async exportImage(candidate, box, options) {
      exports.push({ candidate, box, options });
      return this.exportAnswer;
    },
    rebind(next) {
      calls.push(['rebind', next.kind]);
      hosts.push(next);
      host = next;
      for (const slot of ['a', 'b'])
        if (owned[slot]) owned[slot] = { ...owned[slot], kind: next.kind };
    },
    showSlot(slot, cand, box, look) {
      this.drawn[slot] = cand;
      if (owned[slot]?.key !== cand.key) calls.push(['show', slot, cand.key]);
      owned[slot] = { key: cand.key, kind: host.kind, ...look };
      peak = Math.max(peak, this.ownedCount());
      return true;
    },
    hideSlot(slot) {
      owned[slot] = null;
    },
    setAlpha(slot, alpha) {
      calls.push(['alpha', slot, alpha]);
    },
    getOwned: () => ({ ...owned }),
    ownedCount: () => ['a', 'b'].filter((slot) => owned[slot]).length,
    peak: () => peak,
    destroy() {
      calls.push(['destroy']);
    },
  };
}

/**
 * A site cloud loader the test answers by hand: `requests` holds every
 * `[key, priority]` asked, `answer(key, result)` and `fail(key)` settle a day
 * and notify, `resets` counts resets.
 */
export function fakeSiteCloud() {
  const listeners = new Set();
  const statuses = new Map();
  const requests = [];
  const retained = [];
  let resets = 0;
  const settle = (key, state) => {
    statuses.set(key, state);
    for (const listener of [...listeners]) listener(key);
  };
  return {
    requests,
    retained,
    statuses,
    get resets() {
      return resets;
    },
    get(key) {
      return (
        statuses.get(key) ?? {
          status: 'unknown',
          cloudPct: null,
          snowPct: null,
        }
      );
    },
    request(candidate, box, priority = 1) {
      requests.push([candidate.key, priority]);
      if (!statuses.has(candidate.key))
        statuses.set(candidate.key, {
          status: 'loading',
          cloudPct: null,
          snowPct: null,
        });
    },
    retain(keys) {
      retained.push([...keys]);
    },
    reset() {
      resets += 1;
      statuses.clear();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {
      listeners.clear();
    },
    /** Asked keys in order, each once. */
    asked() {
      return [...new Set(requests.map(([key]) => key))];
    },
    answer(key, { cloudPct, snowPct = 0, mask }) {
      settle(key, {
        status: cloudPct === null ? 'none' : 'measured',
        cloudPct,
        snowPct: cloudPct === null ? null : snowPct,
        ...(mask && { mask }),
      });
    },
    fail(key) {
      settle(key, { status: 'error', cloudPct: null, snowPct: null });
    },
  };
}

export function fakeThumbnails() {
  const calls = [];
  const listeners = new Set();
  const statuses = new Map();
  /** Every key the layer asked to probe, in the order it asked. */
  const requested = [];
  /** Direct `request` calls: `[key, priority]`. */
  const requests = [];
  const retained = [];
  const ask = (key) => {
    if (!requested.includes(key)) requested.push(key);
  };
  return {
    calls,
    requested,
    requests,
    retained,
    requestOrdered(candidates, box, window) {
      calls.push(['ordered', candidates.map((c) => c.key), window]);
      const { focusIndex, firstVisible, lastVisible, extra } = window;
      const order = thumbnailOrder(
        focusIndex,
        firstVisible,
        lastVisible,
        candidates.length,
        extra,
      );
      const keys = order.map((index) => candidates[index].key);
      keys.forEach(ask);
      return keys;
    },
    request(candidate, box, priority) {
      ask(candidate.key);
      requests.push([candidate.key, priority]);
    },
    retain(keys) {
      retained.push([...keys]);
    },
    /** Settle every requested key still unknown, as the loader would. */
    probeRequested(status = 'present') {
      for (const key of requested)
        if (!statuses.has(key)) this.probe(key, status);
    },
    clear() {
      calls.push(['clear']);
    },
    get: (key) => ({ status: statuses.get(key) || 'unknown' }),
    /** Record a probe result and tell the layer, as the loader does. */
    probe(key, status) {
      statuses.set(key, status);
      for (const listener of listeners) listener(key);
    },
    /** Record a probe result without telling anyone yet. */
    setStatus: (key, status) => statuses.set(key, status),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {
      calls.push(['destroy']);
    },
  };
}

export function fakeCatalog() {
  const searches = [];
  return {
    searches,
    search(request) {
      return new Promise((resolve, reject) => {
        request.signal?.addEventListener('abort', () =>
          reject(new Error('aborted')),
        );
        searches.push({ request, resolve, reject });
      });
    },
    resolveLast(candidates = CANDIDATES) {
      searches.at(-1).resolve({ candidates, truncated: false, errors: [] });
    },
  };
}

/** A map controller whose lease settles when the test says so. */
export function fakeController({ refuse = false } = {}) {
  const calls = [];
  const controller = {
    calls,
    getActiveId: () => null,
    getSwitchGeneration: () => null,
    getSwitchOrigin: () => 'manual',
    acquireImageryComparison(options) {
      calls.push(['acquire', options.owner, options.switchPolicy]);
      if (refuse) throw new Error('held by bhote');
      let settle;
      const ready = new Promise((resolve) => {
        settle = resolve;
      });
      controller.lease = {
        ready,
        release: () => {
          calls.push(['release']);
          return Promise.resolve();
        },
        settle: (result = { status: 'ready' }) => settle(result),
      };
      return controller.lease;
    },
  };
  return controller;
}

/** A fake GeoTIFF image: only what the worker asks of one. */
export function fakeImage({
  width,
  height,
  resolution = [10, -10, 0],
  origin = [0, 0, 0],
  geoKeys = { GTRasterTypeGeoKey: 1 },
  subfileType,
  bands,
  gate,
  // A Sentinel-2 reflectance band: one 16-bit sample.
  uint16 = false,
  // A Sentinel-2 scene classification (SCL) raster: one 8-bit sample, its
  // class at each pixel from classAt(col, row).
  classAt,
  fail,
}) {
  const reads = [];
  return {
    reads,
    fileDirectory: {
      ImageLength: height,
      ...(subfileType !== undefined && { NewSubfileType: subfileType }),
      ...(uint16 && { SamplesPerPixel: 1, BitsPerSample: [16] }),
      ...(classAt && { SamplesPerPixel: 1, BitsPerSample: [8] }),
    },
    getWidth: () => width,
    getResolution: () => resolution,
    getOrigin: () => origin,
    getGeoKeys: () => geoKeys,
    async readRasters(options) {
      if (gate) await gate;
      reads.push(options);
      options.signal?.throwIfAborted();
      if (fail) throw new Error(fail);
      const [x0, y0, x1, y1] = options.window;
      const w = x1 - x0;
      const h = y1 - y0;
      const Typed = uint16 ? Uint16Array : Uint8Array;
      const out = classAt
        ? [
            Uint8Array.from({ length: w * h }, (_, k) =>
              classAt(x0 + (k % w), y0 + Math.floor(k / w)),
            ),
          ]
        : (bands ?? [1, 2, 3]).map((v) => new Typed(w * h).fill(v));
      out.width = w;
      out.height = h;
      return out;
    },
  };
}

/** A fake GeoTIFF over a list of images, the first the full resolution. */
export function fakeTiff(images) {
  return {
    getImageCount: async () => images.length,
    getImage: async (i = 0) => images[i],
  };
}

/** XYZ tile holding a lon/lat at zoom z. */
export function tileAt(lon, lat, z) {
  const n = 2 ** z;
  const rad = (lat * Math.PI) / 180;
  return {
    x: Math.floor(((lon + 180) / 360) * n),
    y: Math.floor(
      ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n,
    ),
    z,
  };
}

export function utmScene({ epsg, lon, lat, sizeM }) {
  const utm = utmFromEpsg(epsg);
  const [cx, cy] = lonLatToUtm(lon, lat, utm);
  const origin = [cx - sizeM / 2, cy + sizeM / 2];
  const ring = [
    [0, 0],
    [sizeM, 0],
    [sizeM, sizeM],
    [0, sizeM],
    [0, 0],
  ].map(([dx, dy]) => utmToLonLat(origin[0] + dx, origin[1] - dy, utm));
  return { origin, ring };
}

/** Invert the production projection for synthetic test pixels. */
export function utmToLonLat(x, y, utm) {
  let lon = centralMeridian(utm.zone),
    lat = (y - (utm.south ? 10000000 : 0)) / 110574;
  const step = 1e-7;
  for (let i = 0; i < 10; i++) {
    const [ex, ny] = lonLatToUtm(lon, lat, utm);
    const [x1, y1] = lonLatToUtm(lon + step, lat, utm),
      [x2, y2] = lonLatToUtm(lon, lat + step, utm);
    const a = (x1 - ex) / step,
      b = (x2 - ex) / step,
      c = (y1 - ny) / step,
      d = (y2 - ny) / step;
    const det = a * d - b * c;
    const dl = (d * (x - ex) - b * (y - ny)) / det,
      dp = (a * (y - ny) - c * (x - ex)) / det;
    lon += dl;
    lat += dp;
    if (Math.max(Math.abs(dl), Math.abs(dp)) < 1e-10) break;
  }
  return [((((lon + 180) % 360) + 360) % 360) - 180, lat];
}

/** CMR answers with no granules; Earth Search with `stac(url, init)`. */
export function splitFetch(stac, cmr = () => ({ hits: 0, items: [] })) {
  const requests = [];
  const fetchImpl = async (url, init = {}) => {
    requests.push({ url: String(url), init });
    if (String(url).startsWith('https://cmr.earthdata.nasa.gov/'))
      return new Response(JSON.stringify(cmr(url)));
    return stac(url, init);
  };
  const stacRequests = () =>
    requests.filter(({ url }) => url.includes('earth-search'));
  return { fetchImpl, stacRequests };
}

/** Baseline RGB TIFF whose last strip ends at byte stripEnd (exclusive). */
export function tiffEndingAt(
  stripEnd,
  origin,
  { width = 16, stripRows = 16, strips = 1 } = {},
) {
  const stripBytes = width * stripRows * 3;
  const stripOffset = stripEnd - strips * stripBytes;
  const bytes = new Uint8Array(stripEnd + 4096);
  const view = new DataView(bytes.buffer);
  bytes.set([0x49, 0x49]);
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  const entries = [
    [256, 4, 1, width],
    [257, 4, 1, stripRows * strips],
    [258, 3, 3, 0], // offset filled below
    [259, 3, 1, 1],
    [262, 3, 1, 2],
    [273, 4, strips, strips === 1 ? stripOffset : 512],
    [277, 3, 1, 3],
    [278, 4, 1, stripRows],
    [279, 4, strips, strips === 1 ? stripBytes : 512 + 4 * strips],
    [284, 3, 1, 1],
  ];
  if (origin) {
    entries.push([33550, 12, 3, 300], [33922, 12, 6, 340], [34735, 3, 8, 400]);
    [300, 300, 0].forEach((v, i) => view.setFloat64(300 + i * 8, v, true));
    [0, 0, 0, ...origin, 0].forEach((v, i) =>
      view.setFloat64(340 + i * 8, v, true),
    );
    [1, 1, 0, 1, 3072, 0, 1, 32639].forEach((v, i) =>
      view.setUint16(400 + i * 2, v, true),
    );
  }
  const ifd = 8;
  view.setUint16(ifd, entries.length, true);
  const bpsOffset = ifd + 2 + entries.length * 12 + 4;
  entries.forEach(([tag, type, count, value], i) => {
    const o = ifd + 2 + i * 12;
    view.setUint16(o, tag, true);
    view.setUint16(o + 2, type, true);
    view.setUint32(o + 4, count, true);
    if (tag === 258) view.setUint32(o + 8, bpsOffset, true);
    else if (type === 3) view.setUint16(o + 8, value, true);
    else view.setUint32(o + 8, value, true);
  });
  view.setUint32(ifd + 2 + entries.length * 12, 0, true);
  for (let k = 0; k < 3; k++) view.setUint16(bpsOffset + 2 * k, 8, true);
  for (let i = 0; i < strips && strips > 1; i++) {
    view.setUint32(512 + 4 * i, stripOffset + i * stripBytes, true);
    view.setUint32(512 + 4 * (strips + i), stripBytes, true);
  }
  for (let i = stripOffset; i < stripEnd; i += 3) {
    bytes[i] = 10;
    bytes[i + 1] = 20;
    bytes[i + 2] = 30;
  }
  return bytes;
}

export function serveRanges(files, { onRange, exposeRange = true } = {}) {
  return async (url, init = {}) => {
    const file = files[String(url)];
    const range = /bytes=(\d+)-(\d+)/.exec(
      new Headers(init.headers).get('range') ?? '',
    );
    const start = Number(range[1]);
    const end = Math.min(Number(range[2]), file.length - 1);
    if (onRange) await onRange(end - start + 1);
    return new Response(file.slice(start, end + 1), {
      status: 206,
      headers: exposeRange
        ? { 'Content-Range': `bytes ${start}-${end}/${file.length}` }
        : {},
    });
  };
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** Encode filter-0 RGBA scanlines as a PNG for the in-process worker. */
export function encodePng(rgba, width, height) {
  function chunk(name, data) {
    const bytes = Buffer.alloc(12 + data.length);
    bytes.writeUInt32BE(data.length, 0);
    bytes.write(name, 4, 'ascii');
    bytes.set(data, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const stride = 4 * width;
  const rows = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    rows.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const png = Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return Uint8Array.from(png).buffer;
}

/** Decode the filter-0 RGBA PNGs produced by the in-process worker. */
export function decodePng(bytes) {
  const png = Buffer.from(bytes);
  if (!png.subarray(0, 8).equals(PNG_SIGNATURE))
    throw new Error('Invalid PNG signature');
  let width, height;
  const data = [];
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset);
    const name = png.toString('ascii', offset + 4, offset + 8);
    const chunk = png.subarray(offset + 8, offset + 8 + length);
    if (name === 'IHDR') {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      if (chunk[8] !== 8 || chunk[9] !== 6)
        throw new Error('Expected 8-bit RGBA');
    } else if (name === 'IDAT') data.push(chunk);
    offset += 12 + length;
  }
  const rows = inflateSync(Buffer.concat(data));
  const stride = width * 4;
  if (rows.length !== height * (stride + 1))
    throw new Error('Invalid PNG scanlines');
  const rgba = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1);
    if (rows[start] !== 0) throw new Error('Expected unfiltered row');
    rgba.set(rows.subarray(start + 1, start + 1 + stride), y * stride);
  }
  return { width, height, rgba };
}
