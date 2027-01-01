// Restore labels are marked with msg(); ui/shareRestoration.js translates them.
// Local, not i18n/marker.js: the token-ledger tests run this file in isolation.
const msg = (text) => text;
import { normalizeIdSwitches, patchRequestedIdSwitches } from './idSwitches.js';
import { normalizeSatelliteClassMask } from './satelliteClassMask.js';
import { imageryExtensions } from './imageryExtensions.js';
import reservationRows from './layerStateTokenReservations.json' with { type: 'json' };

const VALID_DISPOSITIONS = new Set([
  'enabled-only',
  'enabled+options',
  'enabled+mirrored-options',
]);

export const LAYER_STATE_VERSION = 2;
export const LAYER_STATE_TOKEN_ALPHABET =
  '0123456789abcdefghijklmnopqrstuvwxyz';
const LAYER_STATE_TOKEN_PATTERN = /^[a-z0-9]{1,2}$/;
const NEW_SINGLE_CHARACTER_TOKEN_PATTERN = /^[0-9]$/;
/**
 * A tracking ID is a transponder address, not free text: 6 hex digits for an
 * ICAO24, with slack for TIS-B (`~abc123`) and similar prefixed forms. Bounding
 * it at the codec keeps an arbitrarily long string out of durable state, the
 * generated URL, and local storage. Identity is never TRUNCATED to fit — an
 * out-of-grammar ID is rejected outright, because half an address is a
 * DIFFERENT aircraft, not a shorter name for the same one.
 */
export const TRACKING_ID_GRAMMAR = /^[0-9a-z~_-]{1,16}$/;
/**
 * Ceilings for the untrusted v2 layer fields. The layer ceiling covers the
 * complete reserved one-character space plus every two-character base-36
 * allocation, while the option ceiling covers a dozen short assignments.
 * Reject the WHOLE payload, matching the unknown-token rule — never salvage a
 * prefix.
 */
const MAX_ENABLED_LAYERS_CHARS = 4_096;
const MAX_LAYER_OPTIONS_CHARS = 512;
export const LAYER_STATE_STORAGE_KEY = 'gev:layer-state:v2';
export const LAYER_RESTORE_ORIGINS = Object.freeze({
  share: 'share-restore',
  local: 'local-restore',
});
/** Non-explicit origin for Smart Layers automatic enables and retires. */
export const SMART_LAYER_ORIGIN = 'smart';

const RADIO_FILTER_CODES = Object.freeze({
  all: 'a',
  news: 'n',
  talk: 't',
  weather: 'w',
  'public-safety': 'p',
  'aviation-marine': 'v',
  'traffic-transit': 'x',
  music: 'm',
  other: 'o',
});
const RADIO_CODE_FILTERS = Object.freeze(
  Object.fromEntries(
    Object.entries(RADIO_FILTER_CODES).map(([key, value]) => [value, key]),
  ),
);

function normalizeBoolean(value) {
  return typeof value === 'boolean' ? value : null;
}

function normalizeEnum(values, value) {
  return values.includes(value) ? value : null;
}

export function normalizeRadioFilter(value) {
  const normalized = String(value || '')
    .trim()
    .toLowerCase();
  if (Object.hasOwn(RADIO_FILTER_CODES, normalized)) return normalized;
  if (/^genre:[a-z0-9][a-z0-9 &-]{0,31}$/.test(normalized)) return normalized;
  return null;
}

function encodeRadioFilter(value) {
  return RADIO_FILTER_CODES[value] || `g-${value.slice('genre:'.length)}`;
}

function decodeRadioFilter(value) {
  if (Object.hasOwn(RADIO_CODE_FILTERS, value))
    return RADIO_CODE_FILTERS[value];
  if (/^g-[a-z0-9][a-z0-9 &-]{0,31}$/.test(value))
    return `genre:${value.slice(2)}`;
  return null;
}

function normalizeVolume(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return null;
  return Math.round(Math.max(0, Math.min(1, numeric)) * 100) / 100;
}

function booleanOption(
  key,
  token,
  defaultValue,
  { absentValue = defaultValue } = {},
) {
  return Object.freeze({
    key,
    token,
    defaultValue,
    absentValue,
    normalize: normalizeBoolean,
    encode: (value) => (value ? '1' : '0'),
    decode: (value) => (value === '1' ? true : value === '0' ? false : null),
  });
}

/**
 * What an ABSENT token means for this option inside the CURRENT schema version.
 *
 * Usually that is simply the default: the encoder omits default-valued fields to
 * keep the URL short and the decoder fills the default back in. But a DEFAULT CAN
 * MOVE while the schema version does not, and every link already in the wild was
 * authored under the old one. `absentValue` is that frozen historical meaning —
 * what an omitted token meant when links like it were being written — so a
 * default flip cannot silently rewrite what an existing link SAYS. A share link
 * is authored state; the only honest reading of `v=2&l=f` is the one its author
 * saw.
 *
 * The consequence is not cosmetic: once `absentValue` and `defaultValue` differ,
 * the NEW default has to be emitted EXPLICITLY, or one omission would mean two
 * different things inside a single schema version. Both sides of the codec read
 * this function so they cannot disagree about which it is.
 *
 * (This is the same rule `scf` follows in sharelink.js by hand. `models3d` is the
 * first option in THIS codec to need it — flipped to default-ON on 2026-08-22.)
 */
function absentTokenValue(spec) {
  return Object.hasOwn(spec, 'absentValue')
    ? spec.absentValue
    : spec.defaultValue;
}

function trackingIdOption(key, token, defaultValue = null) {
  const bounded = (candidate) => {
    if (candidate === null || candidate === undefined) return null;
    const raw =
      typeof candidate === 'number' && Number.isFinite(candidate)
        ? String(candidate)
        : typeof candidate === 'string'
          ? candidate
          : null;
    if (raw === null) return null;
    const normalized = raw.trim().toLowerCase();
    return TRACKING_ID_GRAMMAR.test(normalized) ? normalized : null;
  };
  return Object.freeze({
    key,
    token,
    defaultValue,
    normalize: bounded,
    encode: (value) => String(value),
    decode: bounded,
  });
}

/**
 * A list of codes kept as one canonical string: upper case, each once, in
 * the order given, joined by `-` (`DAL-UAL`); '' is none. Takes the list or
 * its string. A value that is not a list of valid codes (or has more than
 * `max`) normalizes to '' and does not decode.
 */
function codeListOption(key, token, pattern, { max = 20 } = {}) {
  const read = (value) => {
    const list =
      typeof value === 'string'
        ? value === ''
          ? []
          : value.split('-')
        : Array.isArray(value)
          ? value
          : null;
    if (!list) return null;
    const codes = [];
    for (const item of list) {
      if (typeof item !== 'string') return null;
      const code = item.trim().toUpperCase();
      if (!pattern.test(code)) return null;
      if (!codes.includes(code)) codes.push(code);
    }
    return codes.length > max ? null : codes.join('-');
  };
  return Object.freeze({
    key,
    token,
    defaultValue: '',
    normalize: (value) => read(value) ?? '',
    encode: (value) => value,
    decode: (value) => (typeof value === 'string' ? read(value) : null),
  });
}

function enumOption(
  key,
  token,
  defaultValue,
  values,
  codes,
  { absentValue = defaultValue } = {},
) {
  const reverse = Object.fromEntries(
    Object.entries(codes).map(([name, code]) => [code, name]),
  );
  return Object.freeze({
    key,
    token,
    defaultValue,
    absentValue,
    normalize: (value) => normalizeEnum(values, value),
    encode: (value) => codes[value],
    decode: (value) => reverse[value] || null,
  });
}

/**
 * An enum an app can extend at start-up (Recent Imagery extensions):
 * `entries()` gives `[value, code]` pairs and is read on every call, so a
 * value registered after this module loaded still round-trips.
 */
function dynamicEnumOption(key, token, defaultValue, entries) {
  const find = (value, side) =>
    entries().find((pair) => pair[side] === value) ?? null;
  return Object.freeze({
    key,
    token,
    defaultValue,
    normalize: (value) => find(value, 0)?.[0] ?? null,
    encode: (value) => find(value, 0)?.[1],
    decode: (value) => find(value, 1)?.[0] ?? null,
  });
}

/**
 * Recent Imagery's ticked satellites: 'any', or their ids joined by `,` in
 * the order `entries()` gives (`S2C,L9`); a link carries their codes joined
 * by `-` (`2c-l9`). Takes one id, the joined ids or a list. Any unknown id
 * or code makes the whole value invalid.
 */
function satelliteListOption(key, token, entries) {
  const ids = (list) => {
    const known = entries();
    if (!list.every((id) => known.some((pair) => pair[0] === id))) return null;
    return known.map((pair) => pair[0]).filter((id) => list.includes(id));
  };
  return Object.freeze({
    key,
    token,
    defaultValue: 'any',
    normalize: (value) => {
      if (value === 'any') return 'any';
      const list = Array.isArray(value)
        ? value
        : typeof value === 'string' && value
          ? value.split(',')
          : null;
      const picked = list && ids(list);
      return picked?.length ? picked.join(',') : null;
    },
    encode: (value) =>
      value
        .split(',')
        .map((id) => entries().find((pair) => pair[0] === id)?.[1])
        .join('-'),
    decode: (value) => {
      if (value === 'a') return 'any'; // older links spelled Any out
      const codes = typeof value === 'string' ? value.split('-') : [];
      const list = codes.map(
        (code) => entries().find((pair) => pair[1] === code)?.[0],
      );
      if (!list.length || list.some((id) => !id)) return null;
      return ids(list).join(',');
    },
  });
}

function integerOption(key, token, defaultValue) {
  return Object.freeze({
    key,
    token,
    defaultValue,
    normalize: (value) => {
      if (typeof value === 'number' && Number.isInteger(value) && value > 0)
        return value;
      const candidate = typeof value === 'string' ? value.trim() : '';
      const parsed = Number(candidate);
      if (!candidate || !Number.isInteger(parsed) || parsed <= 0) return null;
      return parsed;
    },
    encode: (value) => String(Math.trunc(value)),
    decode: (value) => {
      const candidate = Number(value);
      if (!Number.isInteger(candidate) || candidate <= 0) return null;
      return candidate;
    },
  });
}

/**
 * A share-link-only option: the whole-state codec carries it, but the stored
 * local blob always holds its default.
 */
function shareOnlyOption(spec) {
  return Object.freeze({ ...spec, shareOnly: true });
}

/**
 * A signed integer in `[min, max]`, rejected (never clamped) outside it: a
 * clamped box edge would be a different box, not a shorter spelling.
 */
function boundedIntegerOption(key, token, defaultValue, { min, max }) {
  const parse = (value) => {
    const number =
      typeof value === 'number'
        ? value
        : /^-?\d{1,9}$/.test(String(value).trim())
          ? Number(String(value).trim())
          : NaN;
    return Number.isInteger(number) && number >= min && number <= max
      ? number
      : null;
  };
  return Object.freeze({
    key,
    token,
    defaultValue,
    normalize: parse,
    encode: (value) => String(value),
    decode: parse,
  });
}

/**
 * Recent Imagery day: runtime key `S30:2026-09-18`, URL form `S20260918`; Sentinel-2 10 m uses `E`.
 * An app's registered products bring their own letters. The calendar is
 * checked both ways, and "today" is never consulted, so a link decodes the
 * same whenever it is opened.
 */
const IMAGERY_LETTERS = Object.freeze({
  S30: 'S',
  L30: 'L',
  VIIRS: 'V',
  S2: 'E',
});
// A day, or an hour of frames (`T14`): `X1:2026-12-10T14` ↔ `X20261210T14`.
const IMAGERY_KEY = /^([A-Z0-9]{2,6}):(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}))?$/;
const IMAGERY_PIN = /^([A-Z])(\d{4})(\d{2})(\d{2})(?:T(\d{2}))?$/;

function imageryLetter(product) {
  if (Object.hasOwn(IMAGERY_LETTERS, product)) return IMAGERY_LETTERS[product];
  const { products } = imageryExtensions();
  return Object.hasOwn(products, product) ? products[product].linkLetter : null;
}

function imageryProduct(letter) {
  const pairs = [
    ...Object.entries(IMAGERY_LETTERS),
    ...Object.entries(imageryExtensions().products).map(([name, spec]) => [
      name,
      spec.linkLetter,
    ]),
  ];
  return pairs.find((pair) => pair[1] === letter)?.[0] ?? null;
}

function imageryKey(product, year, month, day, hour) {
  const time = Date.UTC(Number(year), Number(month) - 1, Number(day));
  const iso = Number.isFinite(time)
    ? new Date(time).toISOString().slice(0, 10)
    : '';
  if (!product || iso !== `${year}-${month}-${day}`) return null;
  if (hour === undefined) return `${product}:${iso}`;
  return Number(hour) <= 23 ? `${product}:${iso}T${hour}` : null;
}

function imageryPinOption(key, token) {
  return Object.freeze({
    key,
    token,
    defaultValue: null,
    normalize: (value) => {
      const match = IMAGERY_KEY.exec(
        typeof value === 'string' ? value.trim() : '',
      );
      return match && imageryLetter(match[1])
        ? imageryKey(match[1], match[2], match[3], match[4], match[5])
        : null;
    },
    encode: (value) => {
      const [product, ...rest] = value.split(':');
      const day = rest.join(':');
      return `${imageryLetter(product)}${day.replaceAll('-', '')}`;
    },
    decode: (value) => {
      const match = IMAGERY_PIN.exec(typeof value === 'string' ? value : '');
      return match
        ? imageryKey(
            imageryProduct(match[1]),
            match[2],
            match[3],
            match[4],
            match[5],
          )
        : null;
    },
  });
}

function satelliteFilterOption() {
  const percentage = boundedIntegerOption('infrared', 'i', 100, {
    min: 0,
    max: 100,
  });
  return Object.freeze({
    ...percentage,
    normalize: (value) =>
      value === 'filtered'
        ? 100
        : value === 'full'
          ? 0
          : percentage.normalize(value),
    decode: (value) =>
      value === 'f' ? 100 : value === 'a' ? 0 : percentage.decode(value),
  });
}

const OPTION_GROUPS = Object.freeze({
  // One view for every station network together: the US AQI (default) or
  // one rated pollutant. Providers are not part of the state.
  'air-quality': Object.freeze([
    enumOption(
      'view',
      'v',
      'aqi',
      ['aqi', 'PM2.5', 'PM10', 'O3', 'NO2', 'SO2', 'CO'],
      {
        aqi: 'a',
        'PM2.5': 'p',
        PM10: 'q',
        O3: 'o',
        NO2: 'n',
        SO2: 's',
        CO: 'c',
      },
    ),
  ]),
  // Vessel category toggles: every category shown. The keys mirror VESSEL_CATEGORIES in vesselTypes.js
  // (pinned by the vessel category tests); spelled out here because this
  // file runs in isolation in the token-ledger tests.
  'ais-live-vessels': Object.freeze([
    booleanOption('tankers', 't', true),
    booleanOption('cargo', 'c', true),
    booleanOption('passenger', 'p', true),
    booleanOption('fishing', 'f', true),
    booleanOption('service', 's', true),
    booleanOption('leisure', 'l', true),
    booleanOption('other', 'x', true),
  ]),
  // Active Fires intensity filter. `minFrp` is whole megawatts on
  // the codec side; the panel's log slider rounds to it. Both default to
  // "show everything": many of the strongest fires are rated low confidence.
  // The bounds and modes mirror MIN_FRP_MW_MAX / FIRMS_CONFIDENCE_MODES in
  // firmsIntensity.js (pinned by layerState.test); spelled out here because
  // this file runs in isolation in the token-ledger tests.
  'local-firms': Object.freeze([
    boundedIntegerOption('minFrp', 'f', 0, { min: 0, max: 10000 }),
    enumOption('confidence', 'c', 'all', ['all', 'nominal', 'high'], {
      all: 'a',
      nominal: 'n',
      high: 'h',
    }),
  ]),
  // Transit category toggles (layers/transit/categories.js), all shown by
  // default. The keys mirror TRANSIT_CATEGORIES (pinned by the transit
  // category tests); spelled out here because this file runs in isolation in
  // the token-ledger tests.
  transit: Object.freeze([
    booleanOption('bus', 'b', true),
    booleanOption('tram', 't', true),
    booleanOption('metro', 'm', true),
    booleanOption('rail', 'r', true),
    booleanOption('ferry', 'f', true),
    booleanOption('cable', 'c', true),
    booleanOption('other', 'o', true),
  ]),
  // Rail category toggles (RAIL_CATEGORIES). `t` was the urban rail
  // category, now drawn by Transit: a link that carries it still opens, with
  // the token ignored, so `t` is never given to another rail option.
  rail: Object.freeze([
    booleanOption('local', 'l', true),
    booleanOption('regional', 'r', true),
    booleanOption('national', 'n', true),
    booleanOption('international', 'i', true),
  ]),
  'wildlife-sightings': Object.freeze([
    booleanOption('confirmed', 'c', false),
    enumOption(
      'taxa',
      't',
      'all',
      ['all', 'Aves', 'Mammalia', 'whales', 'Insecta', 'Plantae'],
      {
        all: 'a',
        Aves: 'b',
        Mammalia: 'm',
        whales: 'w',
        Insecta: 'i',
        Plantae: 'p',
      },
    ),
  ]),
  traffic: Object.freeze([
    enumOption('roadMode', 'r', null, ['tomtom', 'osm', 'hybrid'], {
      tomtom: 't',
      osm: 'o',
      hybrid: 'h',
    }),
    // Street Traffic row toggles: glowing flow-colored road lines, moving markers.
    booleanOption('lines', 'l', false),
    booleanOption('dots', 'd', true),
    enumOption('dotStyle', 's', 'vehicles', ['vehicles', 'dots'], {
      vehicles: 'v',
      dots: 'd',
    }),
  ]),
  'weather-lightning': Object.freeze([
    enumOption('opacity', 'o', 'strong', ['light', 'strong'], {
      light: 'l',
      strong: 's',
    }),
  ]),
  'weather-radar': Object.freeze([
    enumOption('opacity', 'o', 'strong', ['light', 'strong'], {
      light: 'l',
      strong: 's',
    }),
  ]),
  'weather-satellite': Object.freeze([
    satelliteFilterOption(),
    enumOption('opacity', 'o', 'strong', ['light', 'strong'], {
      light: 'l',
      strong: 's',
    }),
    enumOption(
      'product',
      'p',
      'clouds-regional',
      ['clouds', 'clouds-regional'],
      { clouds: 'g', 'clouds-regional': 'r' },
    ),
  ]),
  wind: Object.freeze([
    enumOption('model', 'm', 'gfs', ['gfs', 'ifs'], { gfs: 'g', ifs: 'i' }),
    enumOption(
      'overlay',
      'o',
      'none',
      ['none', 'speed', 'temperature', 'pressure'],
      { none: 'n', speed: 's', temperature: 't', pressure: 'p' },
      { absentValue: 'speed' },
    ),
    enumOption('units', 'u', 'km/h', ['km/h', 'm/s', 'mph'], {
      'km/h': 'k',
      'm/s': 'm',
      mph: 'i',
    }),
    booleanOption('paused', 'p', false),
  ]),
  flights: Object.freeze([
    // Fleet 3D models default to proximity mode. Only nearby contacts get models once the
    // camera is close, so the default costs nothing at globe scale.
    //
    // Fresh boots skip restoration. This default must match both flight layers' state.js,
    // src/ui/aircraftDisplay.js and the pressed state of #models3d-toggle in
    // DisplayPanel.vue. layerState.test.mjs checks the layers and displayPanel.test.mjs
    // checks the panel.
    //
    // In schema v2 an omitted models3d means off. absentValue: false preserves existing
    // links, and on is written explicitly (f.e.1). See absentTokenValue.
    booleanOption('models3d', 'e', true, { absentValue: false }),
    enumOption('models3dMode', 'm', 'proximity', ['proximity', 'all'], {
      proximity: 'p',
      all: 'a',
    }),
    trackingIdOption('selectedFlightsTrackingId', 't', null),
    trackingIdOption('selectedMilitaryTrackingId', 'u', null),
    // Flights category toggles (layers/flights/categories.js), all shown by
    // default.
    booleanOption('airliners', 'a', true),
    booleanOption('regional', 'r', true),
    booleanOption('bizjets', 'b', true),
    booleanOption('light', 'l', true),
    booleanOption('helicopters', 'h', true),
    booleanOption('ground', 'g', true),
    booleanOption('other', 'o', true),
    // The airline and type filter (layers/flights/categories.js): ICAO
    // airline and type designators; none by default, so a link from before
    // it filters nothing.
    codeListOption('airlines', 'c', /^[A-Z]{3}$/),
    codeListOption('types', 'y', /^[A-Z0-9]{2,4}$/),
  ]),
  satellites: Object.freeze([
    enumOption('catalog', 'c', 'core', ['core', 'dense'], {
      core: 'c',
      dense: 'd',
    }),
    integerOption('selectedSatTrackingId', 't', null),
    // Every class but Starlink shows by default (satellites/classes.js).
    Object.freeze({
      key: 'classes',
      token: 'k',
      defaultValue: 'sintpd',
      normalize: normalizeSatelliteClassMask,
      encode: (value) => value,
      decode: (value) =>
        typeof value === 'string' ? normalizeSatelliteClassMask(value) : null,
    }),
  ]),
  cctv: Object.freeze([
    enumOption('coverageMode', 'c', 'on', ['off', 'on', 'viewshed'], {
      off: '0',
      on: '1',
      viewshed: 'v',
    }),
    booleanOption('showProjection', 'p', true),
    booleanOption('autoHop', 'a', false),
  ]),
  'recent-imagery': Object.freeze([
    // Box edges in degrees × 100000; latitudes stop at the Web-Mercator limit.
    boundedIntegerOption('west', 'w', null, { min: -18000000, max: 18000000 }),
    boundedIntegerOption('south', 's', null, { min: -8505110, max: 8505110 }),
    boundedIntegerOption('east', 'e', null, { min: -18000000, max: 18000000 }),
    boundedIntegerOption('north', 'n', null, { min: -8505110, max: 8505110 }),
    imageryPinOption('a', 'a'),
    imageryPinOption('b', 'b'),
    // 0 one image, 1 image against the basemap, 2 two images A / B.
    boundedIntegerOption('mode', 'm', 0, { min: 0, max: 2 }),
    // The swipe position is one comparison's framing, not a preference: a
    // stored split resurfaced in the next session's first comparison.
    shareOnlyOption(
      boundedIntegerOption('split', 'p', 50, { min: 0, max: 100 }),
    ),
    // Older links enable the 250 m tier with this flag.
    booleanOption('viirs', 'v', false),
    // A picked DETAIL tier or the exact sources a voice request chose.
    shareOnlyOption(
      enumOption(
        'detail',
        'd',
        'auto',
        [
          'auto',
          '10m',
          '30m',
          '250m',
          'hls',
          'viirs',
          's2+viirs',
          'hls+viirs',
          'none',
        ],
        {
          auto: 'a',
          '10m': '10',
          '30m': '30',
          '250m': '250',
          hls: 'h',
          viirs: 'v',
          's2+viirs': 'ev',
          'hls+viirs': 'hv',
          none: 'n',
        },
      ),
    ),
    // The Max cloud limit on listed days, in percent.
    shareOnlyOption(
      enumOption('maxCloud', 'c', 'any', ['any', '50', '20', '10'], {
        any: 'a',
        50: '50',
        20: '20',
        10: '10',
      }),
    ),
    // The satellite filter on listed days (src/data/archiveSatellites.js);
    // an app's registered satellites bring their own codes.
    shareOnlyOption(
      satelliteListOption('satellite', 'k', () => [
        ['S2A', '2a'],
        ['S2B', '2b'],
        ['S2C', '2c'],
        ['L8', 'l8'],
        ['L9', 'l9'],
        ['N21', 'n21'],
        ...Object.entries(imageryExtensions().satellites).map(([id, spec]) => [
          id,
          spec.code,
        ]),
      ]),
    ),
    // The kind of imagery on screen; only an app that registered other
    // kinds (radar) has more than optical.
    dynamicEnumOption('kind', 'o', 'optical', () =>
      ['optical', ...imageryExtensions().kinds].map((kind) => [kind, kind]),
    ),
    // The display preset on screen ('' = the kind's default view).
    dynamicEnumOption('show', 'h', '', () =>
      ['', ...imageryExtensions().displays.map((display) => display.id)].map(
        (id) => [id, id],
      ),
    ),
  ]),
  'street-level': Object.freeze([
    // Preserve the published Mapillary token; custom switches use stable IDs.
    booleanOption('mapillary', 'm', true),
    Object.freeze({
      key: 'providerSwitches',
      patchRequested: patchRequestedIdSwitches,
      token: 'r',
      defaultValue: '',
      normalize: (value) => normalizeIdSwitches(value, ['mapillary']),
      encode: normalizeIdSwitches,
      decode: (value) => normalizeIdSwitches(value, ['mapillary']),
    }),
    enumOption('pano', 'p', 'all', ['all', 'pano', 'flat'], {
      all: 'a',
      pano: 'p',
      flat: 'f',
    }),
    // Relative days, so a link means the same next year. The max matches
    // MAX_SINCE_DAYS in streetLevel/policy.js (pinned by layerState.test).
    boundedIntegerOption('sinceDays', 's', 0, { min: 0, max: 36500 }),
  ]),
  radio: Object.freeze([
    Object.freeze({
      key: 'filter',
      token: 'f',
      defaultValue: 'all',
      normalize: normalizeRadioFilter,
      encode: encodeRadioFilter,
      decode: decodeRadioFilter,
    }),
    Object.freeze({
      key: 'volume',
      token: 'v',
      defaultValue: 0.8,
      normalize: normalizeVolume,
      encode: (value) => String(Math.round(value * 100)),
      decode: (value) =>
        /^\d{1,3}$/.test(value) ? normalizeVolume(Number(value) / 100) : null,
    }),
    // What Radio plays: the internet station directory, or a local USB
    // receiver (RTL-SDR) with no stations fetched or drawn.
    enumOption('source', 's', 'internet', ['internet', 'local'], {
      internet: 'i',
      local: 'l',
    }),
  ]),
});

export const SHARE_TRACKING_RESTORE_POLICIES = Object.freeze({
  flights: Object.freeze({
    optionOwner: 'flights',
    optionKey: 'selectedFlightsTrackingId',
    expiryWindowMs: 90_000,
    label: msg('flight'),
  }),
  military: Object.freeze({
    optionOwner: 'flights',
    optionKey: 'selectedMilitaryTrackingId',
    expiryWindowMs: 45_000,
    label: msg('military flight'),
  }),
  satellites: Object.freeze({
    optionOwner: 'satellites',
    optionKey: 'selectedSatTrackingId',
    expiryWindowMs: 300_000,
    label: msg('satellite'),
  }),
});

/**
 * The original single-character assignments are a closed compatibility set.
 * Keep their exact mapping pinned by the independent snapshot in the tests.
 */
export const LEGACY_LAYER_STATE_TOKENS = Object.freeze({
  'ais-live-vessels': 'a',
  'alpr-cameras': 'p',
  'bhote-koshi-2026': 'h',
  'bhote-koshi-locator': 'z',
  bikeshare: 'b',
  cctv: 'c',
  directions: 'n',
  earthquakes: 'e',
  'fire-perimeters': '2',
  flights: 'f',
  'local-dams': 'q',
  'local-datacenters': 'd',
  'local-firms': 'w',
  military: 'm',
  'military-awareness': 'g',
  'military-installations': 'i',
  radio: 'r',
  'recent-imagery': '1',
  'rocket-launches': 'x',
  satellites: 's',
  'telegeography-submarine-cables': 'u',
  traffic: 't',
  transit: 'j',
  'weather-cyclones': 'y',
  'weather-lightning': 'l',
  'weather-radar': 'v',
  'weather-satellite': 'o',
  wind: 'k',
});

/**
 * Permanent token ownership. Existing share links are public authored state,
 * so an allocation stays here even if its layer is later removed. The JSON
 * ledger is also read directly from the published Git base by the checker.
 */
export function parseLayerStateTokenReservations(rows) {
  if (!Array.isArray(rows)) {
    throw new Error('Layer-state token ledger must be an array');
  }
  const reservations = Object.create(null);
  const reservedIdsByToken = new Map();
  for (const row of rows) {
    if (
      !Array.isArray(row) ||
      row.length !== 2 ||
      typeof row[0] !== 'string' ||
      typeof row[1] !== 'string'
    ) {
      throw new Error('Invalid layer-state token ledger row');
    }
    const [id, token] = row;
    if (!/^[a-z0-9-]+$/.test(id) || !LAYER_STATE_TOKEN_PATTERN.test(token)) {
      throw new Error(`Invalid layer-state token reservation: ${id}`);
    }
    if (Object.hasOwn(reservations, id)) {
      throw new Error(`Duplicate layer-state token reservation id: ${id}`);
    }
    if (reservedIdsByToken.has(token)) {
      throw new Error(`Duplicate layer-state token reservation: ${token}`);
    }
    if (
      (Object.hasOwn(LEGACY_LAYER_STATE_TOKENS, id) &&
        token !== LEGACY_LAYER_STATE_TOKENS[id]) ||
      (token.length === 1 &&
        !NEW_SINGLE_CHARACTER_TOKEN_PATTERN.test(token) &&
        LEGACY_LAYER_STATE_TOKENS[id] !== token)
    ) {
      throw new Error(`Legacy layer-state token is immutable: ${id}`);
    }
    reservations[id] = token;
    reservedIdsByToken.set(token, id);
  }
  for (const [id, token] of Object.entries(LEGACY_LAYER_STATE_TOKENS)) {
    if (reservations[id] !== token) {
      throw new Error(`Missing or changed legacy layer-state token: ${id}`);
    }
  }
  return Object.freeze(reservations);
}

export const LAYER_STATE_TOKEN_RESERVATIONS =
  parseLayerStateTokenReservations(reservationRows);

/**
 * Canonical serialization registry. Its order, not runtime registration order,
 * owns stable URL ordering.
 */
export const LAYER_STATE_REGISTRY = Object.freeze([
  Object.freeze({
    id: 'air-quality',
    token: '4',
    disposition: 'enabled+options',
    optionOwner: 'air-quality',
  }),
  Object.freeze({
    id: 'ais-live-vessels',
    token: 'a',
    disposition: 'enabled+options',
    optionOwner: 'ais-live-vessels',
  }),
  Object.freeze({
    id: 'alpr-cameras',
    token: 'p',
    disposition: 'enabled-only',
  }),
  Object.freeze({
    id: 'bhote-koshi-2026',
    token: 'h',
    disposition: 'enabled-only',
  }),
  Object.freeze({
    id: 'bhote-koshi-locator',
    token: 'z',
    disposition: 'enabled-only',
  }),
  Object.freeze({ id: 'bikeshare', token: 'b', disposition: 'enabled-only' }),
  Object.freeze({
    id: 'cctv',
    token: 'c',
    disposition: 'enabled+options',
    optionOwner: 'cctv',
  }),
  Object.freeze({ id: 'directions', token: 'n', disposition: 'enabled-only' }),
  Object.freeze({
    id: 'drone-airspace',
    token: '8',
    disposition: 'enabled-only',
  }),
  Object.freeze({ id: 'earthquakes', token: 'e', disposition: 'enabled-only' }),
  Object.freeze({
    id: 'fire-perimeters',
    token: '2',
    disposition: 'enabled-only',
  }),
  Object.freeze({
    id: 'flights',
    token: 'f',
    disposition: 'enabled+options',
    optionOwner: 'flights',
  }),
  Object.freeze({
    id: 'gnss-integrity',
    token: '3',
    disposition: 'enabled-only',
  }),
  Object.freeze({ id: 'local-dams', token: 'q', disposition: 'enabled-only' }),
  Object.freeze({
    id: 'local-datacenters',
    token: 'd',
    disposition: 'enabled-only',
  }),
  Object.freeze({
    id: 'local-firms',
    token: 'w',
    disposition: 'enabled+options',
    optionOwner: 'local-firms',
  }),
  Object.freeze({
    id: 'military',
    token: 'm',
    disposition: 'enabled+mirrored-options',
    optionOwner: 'flights',
  }),
  Object.freeze({
    id: 'military-awareness',
    token: 'g',
    disposition: 'enabled-only',
  }),
  Object.freeze({
    id: 'military-installations',
    token: 'i',
    disposition: 'enabled-only',
  }),
  Object.freeze({ id: 'news', token: '00', disposition: 'enabled-only' }),
  Object.freeze({
    id: 'radio',
    token: 'r',
    disposition: 'enabled+options',
    optionOwner: 'radio',
  }),
  Object.freeze({
    id: 'rail',
    token: '02',
    disposition: 'enabled+options',
    optionOwner: 'rail',
  }),
  Object.freeze({
    id: 'recent-imagery',
    token: '1',
    disposition: 'enabled+options',
    optionOwner: 'recent-imagery',
  }),
  Object.freeze({
    id: 'rocket-launches',
    token: 'x',
    disposition: 'enabled-only',
  }),
  Object.freeze({
    id: 's2-ghostmaps',
    token: '5',
    disposition: 'enabled-only',
  }),
  Object.freeze({
    id: 'satellites',
    token: 's',
    disposition: 'enabled+options',
    optionOwner: 'satellites',
  }),
  Object.freeze({ id: 'sea-marks', token: '6', disposition: 'enabled-only' }),
  Object.freeze({ id: 'shipwrecks', token: '01', disposition: 'enabled-only' }),
  Object.freeze({ id: 'ski-pistes', token: '7', disposition: 'enabled-only' }),
  Object.freeze({
    id: 'street-level',
    token: '0',
    disposition: 'enabled+options',
    optionOwner: 'street-level',
  }),
  Object.freeze({
    id: 'telegeography-submarine-cables',
    token: 'u',
    disposition: 'enabled-only',
  }),
  Object.freeze({
    id: 'traffic',
    token: 't',
    disposition: 'enabled+options',
    optionOwner: 'traffic',
  }),
  Object.freeze({
    id: 'transit',
    token: 'j',
    disposition: 'enabled+options',
    optionOwner: 'transit',
  }),
  Object.freeze({ id: 'us-tfr', token: '03', disposition: 'enabled-only' }),
  Object.freeze({
    id: 'weather-cyclones',
    token: 'y',
    disposition: 'enabled-only',
  }),
  Object.freeze({
    id: 'weather-lightning',
    token: 'l',
    disposition: 'enabled+options',
    optionOwner: 'weather-lightning',
  }),
  Object.freeze({
    id: 'weather-radar',
    token: 'v',
    disposition: 'enabled+options',
    optionOwner: 'weather-radar',
  }),
  Object.freeze({
    id: 'weather-satellite',
    token: 'o',
    disposition: 'enabled+options',
    optionOwner: 'weather-satellite',
  }),
  Object.freeze({
    id: 'wildlife-sightings',
    token: '9',
    disposition: 'enabled+options',
    optionOwner: 'wildlife-sightings',
  }),
  Object.freeze({
    id: 'wind',
    token: 'k',
    disposition: 'enabled+options',
    optionOwner: 'wind',
  }),
]);

export const REGISTERED_LAYER_IDS = Object.freeze(
  LAYER_STATE_REGISTRY.map((entry) => entry.id),
);

/** Consume unreserved digits before the two-character base-36 namespace. */
export function nextLayerStateToken(
  reservations = LAYER_STATE_TOKEN_RESERVATIONS,
) {
  const occupied = new Set(Object.values(reservations || {}));
  for (const digit of '0123456789') {
    if (!occupied.has(digit)) return digit;
  }
  for (const first of LAYER_STATE_TOKEN_ALPHABET) {
    for (const second of LAYER_STATE_TOKEN_ALPHABET) {
      const candidate = `${first}${second}`;
      if (!occupied.has(candidate)) return candidate;
    }
  }
  throw new Error('Layer-state token namespace exhausted');
}

function allocationRank(token) {
  if (NEW_SINGLE_CHARACTER_TOKEN_PATTERN.test(token)) return Number(token);
  if (typeof token !== 'string' || token.length !== 2) return Infinity;
  const first = LAYER_STATE_TOKEN_ALPHABET.indexOf(token[0]);
  const second = LAYER_STATE_TOKEN_ALPHABET.indexOf(token[1]);
  return first < 0 || second < 0 ? Infinity : 10 + first * 36 + second;
}

/** Check a proposed ledger against the published merge-time base. */
export function validateLayerStateAllocations(
  baseReservations,
  reservations = LAYER_STATE_TOKEN_RESERVATIONS,
) {
  if (!baseReservations || typeof baseReservations !== 'object') {
    throw new Error('Base layer-state token reservations are required');
  }
  for (const [id, token] of Object.entries(baseReservations)) {
    if (reservations[id] !== token) {
      throw new Error(`Published layer-state token changed or removed: ${id}`);
    }
  }
  const newlyReserved = Object.entries(reservations)
    .filter(([id]) => !Object.hasOwn(baseReservations, id))
    .sort((left, right) => allocationRank(left[1]) - allocationRank(right[1]));
  const occupied = { ...baseReservations };
  for (const [id, token] of newlyReserved) {
    const expected = nextLayerStateToken(occupied);
    if (token !== expected) {
      throw new Error(
        `Layer-state token for ${id} must be the next free token ${expected}`,
      );
    }
    occupied[id] = token;
  }
  return true;
}

export const REGISTRY_BY_ID = new Map(
  LAYER_STATE_REGISTRY.map((entry) => [entry.id, entry]),
);
const REGISTRY_BY_TOKEN = new Map(
  LAYER_STATE_REGISTRY.map((entry) => [entry.token, entry]),
);
const OPTION_OWNER_IDS = Object.freeze([
  ...new Set(
    LAYER_STATE_REGISTRY.map((entry) => entry.optionOwner).filter(Boolean),
  ),
]);

export function optionSpecs(ownerId) {
  return OPTION_GROUPS[ownerId] || [];
}

function defaultsForOwner(ownerId) {
  return Object.fromEntries(
    optionSpecs(ownerId).map((spec) => [spec.key, spec.defaultValue]),
  );
}

function normalizeOwnerOptions(ownerId, candidate = {}) {
  const input = candidate && typeof candidate === 'object' ? candidate : {};
  const normalized = {};
  for (const spec of optionSpecs(ownerId)) {
    const value = Object.hasOwn(input, spec.key)
      ? spec.normalize(input[spec.key])
      : null;
    normalized[spec.key] = value === null ? spec.defaultValue : value;
  }
  return normalized;
}

/** Return whether an event origin represents durable direct intent. */
export function isExplicitLayerStateOrigin(origin) {
  return origin === 'user' || origin === 'voice' || origin === 'tool';
}

/** Validate the static registry itself before it is used to seal a manager. */
export function validateLayerStateRegistry(
  registry = LAYER_STATE_REGISTRY,
  reservations = LAYER_STATE_TOKEN_RESERVATIONS,
) {
  if (!Array.isArray(registry) || registry.length === 0) {
    throw new Error('Layer-state registry must be a non-empty array');
  }
  if (
    !reservations ||
    typeof reservations !== 'object' ||
    Array.isArray(reservations)
  ) {
    throw new Error('Layer-state token reservations must be an object');
  }
  const reservedIdsByToken = new Map();
  for (const [id, token] of Object.entries(reservations)) {
    if (!/^[a-z0-9-]+$/.test(id) || !LAYER_STATE_TOKEN_PATTERN.test(token)) {
      throw new Error(`Invalid layer-state token reservation: ${id}`);
    }
    if (
      (Object.hasOwn(LEGACY_LAYER_STATE_TOKENS, id) &&
        token !== LEGACY_LAYER_STATE_TOKENS[id]) ||
      (token.length === 1 &&
        !NEW_SINGLE_CHARACTER_TOKEN_PATTERN.test(token) &&
        LEGACY_LAYER_STATE_TOKENS[id] !== token)
    ) {
      throw new Error(`Legacy layer-state token is immutable: ${id}`);
    }
    if (reservedIdsByToken.has(token)) {
      throw new Error(`Duplicate layer-state token reservation: ${token}`);
    }
    reservedIdsByToken.set(token, id);
  }
  const ids = new Set();
  const tokens = new Set();
  for (const entry of registry) {
    if (!entry || typeof entry.id !== 'string' || !entry.id)
      throw new Error('Layer-state entry missing id');
    if (!/^[a-z0-9-]+$/.test(entry.id))
      throw new Error(`Invalid layer-state id: ${entry.id}`);
    if (ids.has(entry.id))
      throw new Error(`Duplicate layer-state id: ${entry.id}`);
    ids.add(entry.id);
    if (!LAYER_STATE_TOKEN_PATTERN.test(entry.token || ''))
      throw new Error(`Invalid layer-state token: ${entry.id}`);
    if (reservations[entry.id] !== entry.token) {
      throw new Error(`Unreserved layer-state token: ${entry.id}`);
    }
    if (reservedIdsByToken.get(entry.token) !== entry.id) {
      throw new Error(`Layer-state token reservation mismatch: ${entry.token}`);
    }
    if (tokens.has(entry.token))
      throw new Error(`Duplicate layer-state token: ${entry.token}`);
    tokens.add(entry.token);
    if (!VALID_DISPOSITIONS.has(entry.disposition)) {
      throw new Error(`Invalid layer-state disposition: ${entry.id}`);
    }
    if (entry.disposition !== 'enabled-only') {
      if (!entry.optionOwner || optionSpecs(entry.optionOwner).length === 0) {
        throw new Error(`Layer-state option owner missing: ${entry.id}`);
      }
    } else if (entry.optionOwner) {
      throw new Error(`Enabled-only layer cannot own options: ${entry.id}`);
    }
  }
  return true;
}

validateLayerStateRegistry();

/* ------------------------------------------------------------------ *
 * Operator-supplied ("user") layers
 *
 * A built-in layer owns a one-character share token (`^[a-z0-9]$`) — 36
 * slots, globally contended. A locally added layer must not spend one: it
 * would collide with whatever upstream assigns next, and the collision only
 * surfaces on someone's next rebase.
 *
 * So user layers are addressed by **id** in their own `ul` share field
 * instead of by token in `l`. Nothing below consumes the token namespace.
 *
 * This lives in layerState.js rather than its own module on purpose: eight
 * package boundaries already own this file, and a new sibling module would
 * have to be declared in every one of them.
 * ------------------------------------------------------------------ */

/** Same grammar the built-in registry enforces for ids. */
const USER_LAYER_ID_GRAMMAR = /^[a-z0-9-]+$/;

/** Bound the registry so a runaway loader cannot produce unusable links. */
export const MAX_USER_LAYERS = 16;

let entries = Object.freeze([]);

/**
 * Seal the set of user layers. Replaces any previous set.
 *
 * `reservedIds` is supplied by the caller (the built-in layer ids) so this
 * module needs no knowledge of them. Throws rather than silently dropping a
 * bad entry: a layer that vanishes quietly is far harder to diagnose than one
 * that refuses to load.
 */
function sealUserLayers(candidates, { reservedIds = [] } = {}) {
  const list = Array.isArray(candidates) ? candidates : [];
  if (list.length > MAX_USER_LAYERS)
    throw new Error(`Too many user layers (max ${MAX_USER_LAYERS})`);
  const reserved = new Set(reservedIds);
  const seen = new Set();
  const normalized = list.map((entry) => {
    const id = entry?.id;
    if (typeof id !== 'string' || !USER_LAYER_ID_GRAMMAR.test(id))
      throw new Error(`Invalid user-layer id: ${String(id)}`);
    if (reserved.has(id))
      throw new Error(`User-layer id collides with a built-in layer: ${id}`);
    if (seen.has(id)) throw new Error(`Duplicate user-layer id: ${id}`);
    seen.add(id);
    if (typeof entry.createLayer !== 'function')
      throw new Error(`User layer "${id}" must supply a createLayer function`);
    return Object.freeze({
      id,
      label: typeof entry.label === 'string' && entry.label ? entry.label : id,
      createLayer: entry.createLayer,
    });
  });
  // Sorted so enabled-id order — and therefore the encoded link — is stable
  // regardless of the order the loader happened to discover files in.
  normalized.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  entries = Object.freeze(normalized);
  return entries;
}

/** Every registered user layer, id-sorted. */
export function userLayerEntries() {
  return entries;
}

/**
 * Serialization metadata for the registered user layers.
 *
 * `DataLayerManager.finalizeRegistrations` seals the registered layers against
 * this metadata and refuses any layer that has no disposition, so a user layer
 * has to appear here as well as in the codec or the application will not
 * start. User layers are enabled/disabled only — the option codec (`lo`) is
 * keyed by built-in tokens, which user layers deliberately do not have.
 */
export function userLayerMetadata() {
  return entries.map((entry) =>
    Object.freeze({ id: entry.id, disposition: 'enabled-only' }),
  );
}

/** Ids only, id-sorted — what the layer-state codec works in. */
export function userLayerIds() {
  return entries.map((entry) => entry.id);
}

/** True when `id` belongs to a registered user layer. */
export function isUserLayerId(id) {
  return entries.some((entry) => entry.id === id);
}

/** Test hook: drop every registered user layer. */
export function resetUserLayersForTest() {
  entries = Object.freeze([]);
}

/** Bound the `ul` field the same way `l` is bounded. */
const MAX_USER_LAYERS_CHARS = 256;

/**
 * Register operator-supplied layers with the state machinery.
 *
 * This is the one public door: it owns the built-in-id collision check,
 * because this module owns the built-in id list. Call it once at startup,
 * before any state is decoded or restored.
 */
export function registerUserLayers(entries) {
  return sealUserLayers(entries, { reservedIds: REGISTERED_LAYER_IDS });
}

/** Produce the complete durable default state. */
export function createDefaultLayerState() {
  return {
    version: LAYER_STATE_VERSION,
    enabledLayerIds: [],
    options: Object.fromEntries(
      OPTION_OWNER_IDS.map((ownerId) => [ownerId, defaultsForOwner(ownerId)]),
    ),
  };
}

/** Sanitize and canonicalize an externally supplied layer-state object. */
export function normalizeLayerState(candidate) {
  const input = candidate && typeof candidate === 'object' ? candidate : {};
  const requestedEnabled = new Set(
    Array.isArray(input.enabledLayerIds)
      ? input.enabledLayerIds.map(String)
      : [],
  );
  // Built-ins first in registry order, then user layers in id order, so the
  // canonical form stays deterministic no matter what order callers supply.
  const enabledLayerIds = [
    ...REGISTERED_LAYER_IDS.filter((id) => requestedEnabled.has(id)),
    ...userLayerIds().filter((id) => requestedEnabled.has(id)),
  ];
  const enabled = new Set(enabledLayerIds);
  const options = Object.fromEntries(
    OPTION_OWNER_IDS.map((ownerId) => [
      ownerId,
      normalizeOwnerOptions(ownerId, input.options?.[ownerId]),
    ]),
  );
  // A selected entity cannot outlive an explicitly disabled owner layer.
  // Keeping these IDs would resurrect tracking when that layer is enabled
  // later, even though OFF was newer explicit intent.
  if (!enabled.has('flights')) options.flights.selectedFlightsTrackingId = null;
  if (!enabled.has('military'))
    options.flights.selectedMilitaryTrackingId = null;
  if (!enabled.has('satellites'))
    options.satellites.selectedSatTrackingId = null;
  // The codec has no cross-family recency field, so multiple tracking IDs are
  // ambiguous rather than an ordered handoff. Fail closed instead of letting
  // asynchronous feed arrival decide which tracker and camera owner wins.
  const trackingSelectionCount = [
    options.flights.selectedFlightsTrackingId,
    options.flights.selectedMilitaryTrackingId,
    options.satellites.selectedSatTrackingId,
  ].filter((value) => value !== null).length;
  if (trackingSelectionCount > 1) {
    options.flights.selectedFlightsTrackingId = null;
    options.flights.selectedMilitaryTrackingId = null;
    options.satellites.selectedSatTrackingId = null;
  }
  return {
    version: LAYER_STATE_VERSION,
    enabledLayerIds,
    options,
  };
}

export function cloneLayerState(state) {
  const normalized = normalizeLayerState(state);
  return {
    ...normalized,
    enabledLayerIds: [...normalized.enabledLayerIds],
    options: Object.fromEntries(
      Object.entries(normalized.options).map(([id, options]) => [
        id,
        { ...options },
      ]),
    ),
  };
}

/** Append the compact v2 layer fields to an existing URLSearchParams object. */
export function encodeLayerStateParams(params, state) {
  const normalized = normalizeLayerState(state);
  const enabled = new Set(normalized.enabledLayerIds);
  params.set(
    'l',
    LAYER_STATE_REGISTRY.filter((entry) => enabled.has(entry.id))
      .map((entry) => entry.token)
      .join('.'),
  );
  // User layers ride in their own field, addressed by id, so they never spend
  // a share token. Absent when none are on, exactly like `lo`.
  const enabledUserLayerIds = userLayerIds().filter((id) => enabled.has(id));
  if (enabledUserLayerIds.length)
    params.set('ul', enabledUserLayerIds.join('.'));
  else params.delete('ul');
  const encodedOptions = [];
  for (const ownerId of OPTION_OWNER_IDS) {
    const ownerEntry = REGISTRY_BY_ID.get(ownerId);
    const ownerOptions = normalized.options[ownerId];
    for (const spec of optionSpecs(ownerId)) {
      // Omit against what an ABSENT token means to a DECODER, not against the
      // current default — those are the same thing for every option whose
      // default never moved, and deliberately different for one whose did.
      if (ownerOptions[spec.key] === absentTokenValue(spec)) continue;
      encodedOptions.push(
        `${ownerEntry.token}.${spec.token}.${spec.encode(ownerOptions[spec.key])}`,
      );
    }
  }
  if (encodedOptions.length) params.set('lo', encodedOptions.join('_'));
  else params.delete('lo');
  return params;
}

/** Decode v2 fields. Null means that the layer payload is absent. */
export function decodeLayerStateParams(params) {
  const layerFields = params.getAll('l');
  if (
    params.get('v') !== String(LAYER_STATE_VERSION) ||
    layerFields.length !== 1
  )
    return null;
  const rawLayers = layerFields[0];
  const rawOptionsField = String(params.get('lo') || '');
  // Fail closed on an oversized payload rather than decoding a truncated one.
  if (rawLayers.length > MAX_ENABLED_LAYERS_CHARS) return null;
  if (rawOptionsField.length > MAX_LAYER_OPTIONS_CHARS) return null;
  const layerTokens = rawLayers ? rawLayers.split('.') : [];
  // `l=` is the one valid explicit-empty representation. Reject repeated
  // fields, empty members, duplicate members, or unknown members; silently
  // removing one would turn a malformed share into a different state.
  if (
    layerTokens.some((token) => !token || !REGISTRY_BY_TOKEN.has(token)) ||
    new Set(layerTokens).size !== layerTokens.length
  )
    return null;
  const enabledLayerIds = layerTokens.map(
    (token) => REGISTRY_BY_TOKEN.get(token).id,
  );
  // `ul` deliberately does NOT fail the payload on an unknown id, unlike `l`.
  // An unknown TOKEN means a corrupt or future link and must fail closed. An
  // unknown user-layer id just means the link came from someone whose local
  // layers differ from yours — the built-in half of their link is still
  // perfectly valid, so drop what we do not have and restore the rest.
  const rawUserLayers = String(params.get('ul') || '');
  if (rawUserLayers.length > MAX_USER_LAYERS_CHARS) return null;
  const knownUserLayerIds = new Set(userLayerIds());
  for (const id of rawUserLayers.split('.').filter(Boolean))
    if (knownUserLayerIds.has(id)) enabledLayerIds.push(id);
  const rawOptions = {};
  for (const assignment of rawOptionsField.split('_')) {
    if (!assignment) continue;
    const [layerToken, optionToken, encodedValue, ...extra] =
      assignment.split('.');
    if (extra.length) continue;
    const entry = REGISTRY_BY_TOKEN.get(layerToken);
    const ownerId = entry?.optionOwner || null;
    if (!ownerId) continue;
    const spec = optionSpecs(ownerId).find(
      (candidate) => candidate.token === optionToken,
    );
    if (!spec) continue;
    const decoded = spec.decode(encodedValue);
    if (decoded === null) continue;
    if (!rawOptions[ownerId]) rawOptions[ownerId] = {};
    rawOptions[ownerId][spec.key] = decoded;
  }
  // Fill every token the link did NOT carry with its absent-meaning before
  // normalization, which would otherwise substitute the CURRENT default. For all
  // but one option those are identical and this is a no-op; for `models3d` it is
  // the whole point — an omitted `e` is a v2 author saying OFF, not a v2 author
  // saying "whatever the default happens to be today". See `absentTokenValue`.
  for (const ownerId of OPTION_OWNER_IDS) {
    for (const spec of optionSpecs(ownerId)) {
      if (rawOptions[ownerId] && Object.hasOwn(rawOptions[ownerId], spec.key))
        continue;
      if (!rawOptions[ownerId]) rawOptions[ownerId] = {};
      rawOptions[ownerId][spec.key] = absentTokenValue(spec);
    }
  }
  return normalizeLayerState({ enabledLayerIds, options: rawOptions });
}

/** Options with share-link-only values reset to their defaults. */
function withoutShareOnlyOptions(options) {
  const out = {};
  for (const ownerId of OPTION_OWNER_IDS) {
    out[ownerId] = { ...(options?.[ownerId] || {}) };
    for (const spec of optionSpecs(ownerId)) {
      if (spec.shareOnly) out[ownerId][spec.key] = spec.defaultValue;
    }
  }
  return out;
}

/**
 * Stable local-storage representation (full IDs for debuggability), with
 * share-link-only options at their defaults.
 */
export function serializeStoredLayerState(state) {
  const normalized = normalizeLayerState(state);
  return JSON.stringify({
    v: LAYER_STATE_VERSION,
    l: normalized.enabledLayerIds,
    o: withoutShareOnlyOptions(normalized.options),
  });
}

export function parseStoredLayerState(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.v !== LAYER_STATE_VERSION || !Array.isArray(parsed.l))
      return null;
    return normalizeLayerState({
      enabledLayerIds: parsed.l,
      options: withoutShareOnlyOptions(parsed.o),
    });
  } catch {
    return null;
  }
}

/** Return sanitized options to apply to one registered module. */
export function layerOptionsForRestore(state, layerId) {
  const entry = REGISTRY_BY_ID.get(layerId);
  if (!entry?.optionOwner) return null;
  return { ...normalizeLayerState(state).options[entry.optionOwner] };
}
