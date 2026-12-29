import {
  PRODUCTS,
  S2_BAND_ASSETS,
  addProducts,
  isBuiltInProduct,
  resetProductsForTests,
} from './model.js';
import {
  addArchiveSatellites,
  isBuiltInArchiveSatellite,
  resetArchiveSatellitesForTests,
} from '../../data/archiveSatellites.js';
import {
  hasImageryExtensions,
  resetImageryExtensionsForTests,
  setImageryExtensions,
} from '../../data/imageryExtensions.js';

/**
 * How an app adds to Recent Imagery: more imagery products (each of a kind,
 * such as another sensor type), the satellites behind them, and display
 * presets for the run's SHOW row. Call once at start-up, before any link or
 * saved state is read. With nothing registered, Recent Imagery is optical
 * only, with no kind switch and no SHOW row.
 *
 * A product takes the fields of Core's own (model.js PRODUCTS) plus:
 * - `kind`: `'optical'` (default) or another kind; more than one kind shows
 *   a switch in the run.
 * - `cloud`: false when its days carry no cloud figure (cards show the pass
 *   time; Max cloud does not hide them; no cloud button).
 * - `linkLetter`: one capital letter for its days in links.
 * - `credit`: the map credit line for its days. `{year}` in it becomes the
 *   day's year, as Sentinel-2 credits carry it: "Contains modified
 *   Copernicus Sentinel data {year} · …". No other placeholder is allowed.
 * - `satelliteOf(umm)`: optional; names the satellite of a CMR granule.
 * - `wms: { url, layer }` in place of `gibsLayer`: the days come from a
 *   keyless WMS server (https) as GetMap requests with `TIME` the day, for
 *   tiles, thumbnails and EXPORT; a thumbnail with no opaque pixel is a day
 *   with no data over the box. A `layer` recipe names another layer there.
 *   `wms.time` (`HH:MM`, UTC; not on frames) asks for that instant of each
 *   day instead of the bare date, for a server that snaps a time to its
 *   nearest pass; a day is listed once that instant plus
 *   `wms.latencyMinutes` (0-1440, needs `time`) has passed.
 * - `overview: true` with `cmrCollection: null`: a daily global mosaic; its
 *   days are listed one a UTC date, as Core's daily overview is, under the
 *   satellite ids in `satellites` (optional).
 * - `frames: { stepMinutes, hours, latencyMinutes }` on a daily mosaic: it
 *   has a picture every `stepMinutes` (5, 10, 15, 30 or 60). A run lists its
 *   last `hours` (1-24), one an hour, keyed `PRODUCT:YYYY-MM-DDTHH`; the
 *   newest is the hour of now less `latencyMinutes` (0-180). Tiles,
 *   thumbnails and EXPORT ask for the time of the open step.
 * - `footprint: { lon, maxDeg }` on a frames product: a geostationary
 *   satellite's longitude and how far (degrees of arc) from the point under
 *   it a box's centre may be. Of the frames products whose disc holds the
 *   box, only the nearest is listed.
 *
 * A display preset is `{ id, label, kinds, products, key?, notes?,
 * unavailable?, unavailableHint?, default?, recipe }`, with a `key`, `notes`
 * or both for "What am I seeing"; the key is shown when there is one.
 * - `key: { rows: [{ swatch, sees, means }], caveat? }`: one to three rows,
 *   each a colour (`'#rrggbb'`), its name ("Bright") and what it is ("Rough:
 *   ships, buildings"), then one line on what could be misread. A preset
 *   whose recipe has a `ramp` leaves out `swatch`: its colour bar shows the
 *   colours.
 * - `notes`: one text in place of the key.
 *
 * `unavailable` is the full reason a day cannot use it; `unavailableHint`, a
 * few words for the SHOW row. Recipes: `{ type: 'tile' }`, `{ type: 'layer',
 * gibsLayer, maxLevel? }` (`gibsLayer` one layer, or `{ [product]: layer }`
 * naming one for each of its products; `maxLevel`, one level or
 * `{ [product]: level }`, for a layer published to another tile grid than
 * its product's), `{ type: 'channels', expr }` with `expr` `{ grey: 'r'|'g'|'b' }`
 * or `{ ratio: [a, b] }`, and, for Sentinel-2 10 m days, `{ type: 'bands',
 * bands, op: 'rgb'|'nd', ramp? }` (`ramp`: `[value, '#rrggbb']` stops over
 * -1…1, needed for `nd`).
 */

const PRODUCT_KEY = /^[A-Z0-9]{2,6}$/;
const KIND = /^[a-z][a-z0-9-]{0,15}$/;
const SOURCE = /^[a-z][a-z0-9-]{0,15}$/;
const DISPLAY_ID = /^[a-z0-9-]{1,12}$/;
const SATELLITE_CODE = /^[a-z0-9]{2,4}$/;
const BUILT_IN_LETTERS = ['S', 'L', 'V', 'E'];
const BUILT_IN_SOURCES = ['s2', 'hls', 'viirs'];
const RESERVED_SATELLITE_CODES = ['a', '2a', '2b', '2c', 'l8', 'l9', 'n21'];
const CHANNELS = ['r', 'g', 'b'];

const isText = (value) =>
  (typeof value === 'string' && value.trim() !== '') ||
  (value !== null && typeof value === 'object');
const fail = (message) => {
  throw new TypeError(`Recent imagery extensions: ${message}`);
};

/** A keyless WMS server's https address and the layer a day draws. */
function isWms(wms) {
  if (!wms || typeof wms !== 'object') return false;
  if (typeof wms.layer !== 'string' || !wms.layer) return false;
  try {
    return new URL(wms.url).protocol === 'https:';
  } catch {
    return false;
  }
}

const STEP_MINUTES = [5, 10, 15, 30, 60];
const inRange = (value, low, high) =>
  Number.isFinite(value) && value >= low && value <= high;

const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The product's frozen WMS, or a failure naming what is wrong. */
function checkWms(key, spec) {
  const { wms } = spec;
  if (!isWms(wms)) fail(`product ${key} wms needs an https url and a layer`);
  const { time, latencyMinutes } = wms;
  if (time === undefined && latencyMinutes !== undefined)
    fail(`product ${key} wms latencyMinutes needs a time`);
  if (time !== undefined) {
    if (typeof time !== 'string' || !TIME_OF_DAY.test(time))
      fail(`product ${key} wms time needs HH:MM in UTC`);
    if (spec.frames !== undefined)
      fail(`product ${key} wms time does not apply to frames`);
    if (
      latencyMinutes !== undefined &&
      !(Number.isInteger(latencyMinutes) && inRange(latencyMinutes, 0, 1440))
    )
      fail(`product ${key} wms latencyMinutes needs 0-1440`);
  }
  return Object.freeze({
    url: wms.url,
    layer: wms.layer,
    ...(time === undefined
      ? {}
      : { time, latencyMinutes: latencyMinutes ?? 0 }),
  });
}

/** The checked, frozen `frames` and `footprint` of a product, or {}. */
function checkFrames(key, spec) {
  const { frames, footprint } = spec;
  if (frames === undefined) {
    if (footprint !== undefined) fail(`product ${key} footprint needs frames`);
    return {};
  }
  if (!spec.overview || spec.cmrCollection !== null)
    fail(`product ${key} frames need overview: true and cmrCollection: null`);
  const latency = frames?.latencyMinutes ?? 0;
  if (
    !STEP_MINUTES.includes(frames?.stepMinutes) ||
    !(Number.isInteger(frames.hours) && inRange(frames.hours, 1, 24)) ||
    !inRange(latency, 0, 180)
  )
    fail(
      `product ${key} frames need stepMinutes 5/10/15/30/60, hours 1-24 and latencyMinutes 0-180`,
    );
  if (
    footprint !== undefined &&
    !(inRange(footprint?.lon, -180, 180) && inRange(footprint.maxDeg, 1, 90))
  )
    fail(`product ${key} footprint needs lon -180..180 and maxDeg 1-90`);
  return {
    frames: Object.freeze({
      stepMinutes: frames.stepMinutes,
      hours: frames.hours,
      latencyMinutes: latency,
    }),
    ...(footprint
      ? {
          footprint: Object.freeze({
            lon: footprint.lon,
            maxDeg: footprint.maxDeg,
          }),
        }
      : {}),
  };
}

function checkProduct(key, spec, letters) {
  if (!PRODUCT_KEY.test(key)) fail(`bad product key ${key}`);
  if (isBuiltInProduct(key)) fail(`product ${key} is one of Core's own`);
  if (!spec || typeof spec !== 'object')
    fail(`product ${key} is not an object`);
  for (const field of ['label', 'name', 'sensor', 'credit'])
    if (!isText(spec[field])) fail(`product ${key} needs ${field}`);
  if (
    typeof spec.credit === 'string' &&
    /\{(?!year\})[^}]*\}/.test(spec.credit)
  )
    fail(`product ${key} credit has a placeholder other than {year}`);
  if (!SOURCE.test(spec.source ?? '') || BUILT_IN_SOURCES.includes(spec.source))
    fail(`product ${key} has a bad source ${spec.source}`);
  const kind = spec.kind ?? 'optical';
  if (!KIND.test(kind)) fail(`product ${key} has a bad kind ${kind}`);
  if (!(Number.isFinite(spec.resolutionM) && spec.resolutionM > 0))
    fail(`product ${key} needs resolutionM`);
  if (!(
    Number.isInteger(spec.maxLevel) &&
    spec.maxLevel >= 0 &&
    spec.maxLevel <= 22
  ))
    fail(`product ${key} needs maxLevel 0-22`);
  if (spec.format !== 'png' && spec.format !== 'jpg')
    fail(`product ${key} format must be png or jpg`);
  const hasGibs = typeof spec.gibsLayer === 'string' && spec.gibsLayer !== '';
  if (spec.wms !== undefined && spec.gibsLayer !== undefined)
    fail(`product ${key} needs gibsLayer or wms, not both`);
  if (spec.wms === undefined && !hasGibs)
    fail(`product ${key} needs gibsLayer or wms`);
  const wms = spec.wms === undefined ? undefined : checkWms(key, spec);
  if (spec.cmrCollection !== null && typeof spec.cmrCollection !== 'string')
    fail(`product ${key} cmrCollection must be a string or null`);
  if (spec.satelliteOf !== undefined && typeof spec.satelliteOf !== 'function')
    fail(`product ${key} satelliteOf must be a function`);
  if (
    spec.satellites !== undefined &&
    !(
      Array.isArray(spec.satellites) &&
      spec.satellites.every((id) => typeof id === 'string' && id)
    )
  )
    fail(`product ${key} satellites must be a list of satellite ids`);
  const letter = spec.linkLetter;
  if (typeof letter !== 'string' || !/^[A-Z]$/.test(letter))
    fail(`product ${key} needs a capital linkLetter`);
  if (BUILT_IN_LETTERS.includes(letter) || letters.has(letter))
    fail(`product ${key} link letter ${letter} is taken`);
  letters.add(letter);
  const timing = checkFrames(key, spec);
  return {
    ...spec,
    kind,
    cloud: spec.cloud ?? true,
    overview: Boolean(spec.overview),
    cmrCollection: spec.cmrCollection ?? null,
    ...(wms ? { wms } : {}),
    ...(spec.satellites
      ? { satellites: Object.freeze([...spec.satellites]) }
      : {}),
    ...timing,
    cog: false,
  };
}

function checkSatellite(id, satellite, codes) {
  if (!PRODUCT_KEY.test(id)) fail(`bad satellite id ${id}`);
  if (isBuiltInArchiveSatellite(id))
    fail(`satellite ${id} is one of Core's own`);
  if (typeof satellite?.name !== 'string' || !satellite.name)
    fail(`satellite ${id} needs a name`);
  if (!(Number.isInteger(satellite.norad) && satellite.norad > 0))
    fail(`satellite ${id} needs a NORAD number`);
  if (typeof satellite.family !== 'string' || !satellite.family)
    fail(`satellite ${id} needs a family`);
  if (satellite.short != null && typeof satellite.short !== 'string')
    fail(`satellite ${id} short name must be text`);
  if (satellite.mission != null && typeof satellite.mission !== 'string')
    fail(`satellite ${id} mission must be text`);
  const code = satellite.code;
  if (
    !SATELLITE_CODE.test(code ?? '') ||
    RESERVED_SATELLITE_CODES.includes(code) ||
    codes.has(code)
  )
    fail(`satellite ${id} link code ${code} is taken or malformed`);
  codes.add(code);
  return {
    name: satellite.name,
    ...(satellite.short ? { short: satellite.short } : {}),
    norad: satellite.norad,
    family: satellite.family,
    ...(satellite.mission ? { mission: satellite.mission } : {}),
    code,
  };
}

function checkRecipe(display, products) {
  const recipe = display.recipe;
  const where = `display ${display.id}`;
  switch (recipe?.type) {
    case 'tile':
      return;
    case 'layer': {
      const layer = recipe.gibsLayer;
      const named = (value) => typeof value === 'string' && value !== '';
      const perProduct =
        layer !== null &&
        typeof layer === 'object' &&
        !Array.isArray(layer) &&
        products.every((key) => named(layer[key])) &&
        Object.keys(layer).every((key) => products.includes(key));
      if (!named(layer) && !perProduct)
        fail(`${where} needs gibsLayer, or one for each of its products`);
      const level = recipe.maxLevel;
      const isLevel = (value) =>
        Number.isInteger(value) && value >= 0 && value <= 22;
      const levels =
        level === undefined ||
        isLevel(level) ||
        (level !== null &&
          typeof level === 'object' &&
          !Array.isArray(level) &&
          Object.entries(level).every(
            ([key, value]) => products.includes(key) && isLevel(value),
          ));
      if (!levels)
        fail(`${where} maxLevel must be 0-22, or one for some of its products`);
      return;
    }
    case 'channels': {
      const expr = recipe.expr;
      const grey = CHANNELS.includes(expr?.grey);
      const ratio =
        Array.isArray(expr?.ratio) &&
        expr.ratio.length === 2 &&
        expr.ratio.every((c) => CHANNELS.includes(c));
      if (grey === ratio) fail(`${where} channels need grey or ratio`);
      return;
    }
    case 'bands': {
      if (!products.every((key) => PRODUCTS[key]?.cog))
        fail(`${where} bands work on Sentinel-2 10 m days only`);
      const { bands, op, ramp } = recipe;
      const wanted = op === 'rgb' ? 3 : op === 'nd' ? 2 : 0;
      if (!wanted) fail(`${where} op must be rgb or nd`);
      if (
        !Array.isArray(bands) ||
        bands.length !== wanted ||
        !bands.every((b) => Object.hasOwn(S2_BAND_ASSETS, b))
      )
        fail(
          `${where} needs ${wanted} of ${Object.keys(S2_BAND_ASSETS).join(', ')}`,
        );
      if (op === 'nd') {
        const ok =
          Array.isArray(ramp) &&
          ramp.length >= 2 &&
          ramp.every(
            (stop) =>
              Array.isArray(stop) &&
              Number.isFinite(stop[0]) &&
              /^#[0-9a-f]{6}$/i.test(stop[1] ?? ''),
          );
        if (!ok) fail(`${where} needs a ramp of [value, '#rrggbb'] stops`);
      }
      return;
    }
    default:
      fail(`${where} has an unknown recipe`);
  }
}

const COLOUR = /^#[0-9a-f]{6}$/i;

/** The display's colour key, checked and frozen; undefined without one. */
function checkKey({ id, key, recipe }) {
  if (key == null) return undefined;
  const where = `display ${id} key`;
  const { rows, caveat } = key;
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 3)
    fail(`${where} needs 1-3 rows`);
  if (caveat != null && !isText(caveat)) fail(`${where} caveat must be text`);
  const checked = rows.map((row, index) => {
    const at = `${where} row ${index + 1}`;
    for (const field of ['sees', 'means'])
      if (!isText(row?.[field])) fail(`${at} needs ${field}`);
    const { swatch, sees, means } = row;
    if (recipe?.ramp) {
      if (swatch != null)
        fail(`${at} swatch repeats the colour bar of the ramp`);
      return Object.freeze({ sees, means });
    }
    if (!COLOUR.test(swatch ?? '')) fail(`${at} swatch must be '#rrggbb'`);
    return Object.freeze({ swatch, sees, means });
  });
  return Object.freeze({
    rows: Object.freeze(checked),
    ...(caveat == null ? {} : { caveat }),
  });
}

function checkDisplays(displays, kinds) {
  if (!Array.isArray(displays)) fail('displays must be an array');
  const ids = new Set();
  const defaults = new Set();
  return displays.map((display) => {
    const id = display?.id;
    if (typeof id !== 'string' || !DISPLAY_ID.test(id)) fail(`Bad id ${id}`);
    if (ids.has(id)) fail(`display ${id} is listed twice`);
    ids.add(id);
    if (!isText(display.label)) fail(`display ${id} needs a label`);
    if (display.notes == null && display.key == null)
      fail(`display ${id} needs notes or a key`);
    if (display.notes != null && !isText(display.notes))
      fail(`display ${id} notes must be text`);
    const key = checkKey(display);
    // The SHOW list's two-word hint, short reason, group heading and swatch.
    for (const field of ['hint', 'unavailableHint', 'group'])
      if (display[field] != null && !isText(display[field]))
        fail(`display ${id} ${field} must be text`);
    if (display.swatch != null && !COLOUR.test(display.swatch))
      fail(`display ${id} swatch must be '#rrggbb'`);
    if (!Array.isArray(display.kinds) || !display.kinds.length)
      fail(`display ${id} needs kinds`);
    for (const kind of display.kinds)
      if (!kinds.has(kind)) fail(`display ${id} names an unknown kind ${kind}`);
    if (!Array.isArray(display.products) || !display.products.length)
      fail(`display ${id} needs products`);
    for (const key of display.products)
      if (!Object.hasOwn(PRODUCTS, key))
        fail(`display ${id} names an unknown product ${key}`);
    if (display.default)
      for (const kind of display.kinds) {
        if (defaults.has(kind)) fail(`two default displays for kind ${kind}`);
        defaults.add(kind);
      }
    checkRecipe(display, display.products);
    return Object.freeze({
      ...display,
      ...(key && { key }),
      kinds: Object.freeze([...display.kinds]),
      products: Object.freeze([...display.products]),
      default: Boolean(display.default),
      recipe: Object.freeze({ ...display.recipe }),
    });
  });
}

/**
 * Registers an app's products, satellites and display presets. Throws a
 * TypeError naming the first bad entry (nothing is registered then), or an
 * Error when called a second time.
 * @param {{
 *   products?: Record<string, object>,
 *   satellites?: Record<string, {name: string, short?: string, norad: number, family: string, mission?: string, code: string}>,
 *   displays?: Array<object>,
 *   kindLabels?: Record<string, string>,
 * }} [extensions]
 */
export function registerRecentImageryExtensions({
  products = {},
  satellites = {},
  displays = [],
  kindLabels = {},
} = {}) {
  if (hasImageryExtensions())
    throw new Error('Recent imagery extensions are already registered');
  const letters = new Set();
  const checkedProducts = Object.fromEntries(
    Object.entries(products).map(([key, spec]) => [
      key,
      checkProduct(key, spec, letters),
    ]),
  );
  const codes = new Set();
  const checkedSatellites = Object.fromEntries(
    Object.entries(satellites).map(([id, satellite]) => [
      id,
      checkSatellite(id, satellite, codes),
    ]),
  );
  for (const [key, spec] of Object.entries(checkedProducts))
    for (const id of spec.satellites ?? [])
      if (!isBuiltInArchiveSatellite(id) && !checkedSatellites[id])
        fail(`product ${key} names an unknown satellite ${id}`);
  const kinds = [
    ...new Set(
      Object.values(checkedProducts)
        .map((spec) => spec.kind)
        .filter((kind) => kind !== 'optical'),
    ),
  ];
  // Displays may name the new products, so they are checked once those
  // are in the table; a bad display takes them out again.
  addProducts(checkedProducts);
  let checkedDisplays;
  try {
    checkedDisplays = checkDisplays(displays, new Set(['optical', ...kinds]));
  } catch (error) {
    resetProductsForTests();
    throw error;
  }
  addArchiveSatellites(checkedSatellites);
  setImageryExtensions({
    products: checkedProducts,
    satellites: checkedSatellites,
    displays: checkedDisplays,
    kinds,
    kindLabels,
  });
}

/** Removes everything registered; for tests. */
export function resetRecentImageryExtensionsForTests() {
  resetProductsForTests();
  resetArchiveSatellitesForTests();
  resetImageryExtensionsForTests();
}
