/**
 * Bundled administrative boundaries — countries and states/provinces (Natural
 * Earth admin-0/admin-1), US counties (US Census Bureau cartographic boundaries)
 * and Argentine departments, partidos and comunas (IGN),
 * so "outline Texas", "outline Bavaria" or "outline Travis County" draws the
 * real boundary without a network lookup.
 *
 * Data: `local_data/natural_earth/{countries,states_provinces}.json` and
 * `local_data/us_census_counties/counties.json`, public domain and built
 * by `scripts/build-admin-packs.mjs` (provenance in each folder's README).
 * Argentine admin-2: `local_data/argentina_admin/departments.json`, under
 * IGN reuse terms; built by `scripts/build-argentina-admin.mjs`.
 * Countries of a few hundred km² or less take their outline from
 * `local_data/geoboundaries/small_countries.json` (geoBoundaries, built by
 * `scripts/build-small-countries.mjs`): Natural Earth draws Monaco eight times
 * its size.
 * Rings are delta-encoded integers; see `decodeRing`.
 *
 * PURE data module — no Cesium, node-testable. Each pack is fetched through
 * `loadBundledJson` on the first lookup that needs it (never at app start),
 * indexed once, and kept; a failed load is retried later rather than cached
 * (`createRetryableLoader`). The county pack is only loaded for asks that
 * name a county (or a county-equivalent city) or that a geocoder typed as one.
 *
 * Two entry points:
 *   - `findAdminArea(query, { near })` — name-only. Resolves asks that are
 *     unambiguous from the words alone ("Texas", "TX", "State of Texas",
 *     "Bavaria", "Travis County, Texas", "Orleans Parish"); duplicates are
 *     settled by a state/country qualifier, then by the camera (`near`).
 *     Country/state homonyms such as Georgia use the qualifier or camera;
 *     city/state homonyms such as New York still defer to the geocoder.
 *   - `findAdminAreaAt(names, lat, lon, scope)` — geocoder-confirmed. The
 *     geocoder already typed the place as a country, state or county; the unit must
 *     carry one of the names AND contain the geocoded point.
 */

import { loadBundledJson } from './bundledJson.js';
import { createRetryableLoader } from './retryableLoad.js';
import { pointInRing } from '../geoDistance.js';

export { pointInRing };

const FOLD = {
  ß: 'ss',
  ø: 'o',
  æ: 'ae',
  ł: 'l',
  đ: 'd',
  ı: 'i',
  œ: 'oe',
  þ: 'th',
};

/** Fold a name for matching: case, accents, punctuation, "the", "saint". */
export function normalizeAdminName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[ßøæłđıœþ]/g, (c) => FOLD[c])
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/^the /, '')
    .replace(/\bsaint\b/g, 'st')
    .replace(/\bsainte\b/g, 'ste');
}

const PACKS = {
  countries: {
    url: new URL('./local_data/natural_earth/countries.json', import.meta.url),
  },
  admin1: {
    url: new URL(
      './local_data/natural_earth/states_provinces.json',
      import.meta.url,
    ),
  },
  counties: {
    url: new URL(
      './local_data/us_census_counties/counties.json',
      import.meta.url,
    ),
  },
  argentina: {
    url: new URL(
      './local_data/argentina_admin/departments.json',
      import.meta.url,
    ),
  },
};

/** Test seam: count pack loads (lazy-loading contract). */
export const packLoads = { admin1: 0, counties: 0, countries: 0, argentina: 0 };

const EARTH_RADIUS_KM = 6371;
const toRad = (d) => (d * Math.PI) / 180;

/** Spherical ring area (km²) — same formula as naturalEarthRegions.js. */
function ringAreaKm2(ring) {
  const n = ring.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const [lon1, lat1] = ring[i];
    const [lon2, lat2] = ring[(i + 1) % n];
    sum +=
      toRad(lon2 - lon1) * (2 + Math.sin(toRad(lat1)) + Math.sin(toRad(lat2)));
  }
  return Math.abs((sum * EARTH_RADIUS_KM * EARTH_RADIUS_KM) / 2);
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Decode one packed ring: integers in units of 10^-decimals degrees, the
 * first vertex absolute and each later one a delta from the previous.
 * @param {number[]} encoded
 * @param {number} decimals
 * @returns {Array<[number, number]>} open ring of [lon, lat]
 */
export function decodeRing(encoded, decimals) {
  const factor = 10 ** decimals;
  const ring = [];
  let x = 0;
  let y = 0;
  for (let i = 0; i + 1 < encoded.length; i += 2) {
    x += encoded[i];
    y += encoded[i + 1];
    ring.push([x / factor, y / factor]);
  }
  return ring;
}

/**
 * Whether polygons ([outer, ...holes][]) contain the point: inside an outer
 * ring and not inside any of that part's holes.
 */
export function polygonsContain(polygons, lat, lon) {
  for (const [outer, ...holes] of polygons || []) {
    if (!pointInRing(outer, lat, lon)) continue;
    if (!holes.some((hole) => pointInRing(hole, lat, lon))) return true;
  }
  return false;
}

/**
 * Whether polygons contain a point. A part whose outer ring crosses the
 * antimeridian ([179.99, …], [-179.99, …]) is read contiguously in its own
 * longitude frame, with the point moved into that frame; every other part,
 * including one genuinely wider than 180°, is tested as stored. Crossing is
 * read from an edge jumping more than 180°, which assumes densely noded rings
 * (OSM, Nominatim, tiles); a ring that is both wider than 180° and crossing, or
 * a non-crossing ring with a single edge over 180°, is not supported.
 */
export function containsAnchor(polygons, lat, lon) {
  if (!Number.isFinite(lon)) return false;
  for (const part of polygons || []) {
    const outer = part?.[0];
    if (!Array.isArray(outer) || !outer.length) continue;
    const reference = outer[0][0];
    const shift = (x) => x - 360 * Math.round((x - reference) / 360);
    const span = (ring, f) => {
      let west = Infinity;
      let east = -Infinity;
      for (const [x] of ring) {
        west = Math.min(west, f(x));
        east = Math.max(east, f(x));
      }
      return east - west;
    };
    // An edge jumping more than 180° wraps the line; a polar ring whose
    // edges run along ±180 collapses when reframed and is read as stored.
    const jumps = outer.some(
      ([x], i) => i > 0 && Math.abs(x - outer[i - 1][0]) > 180,
    );
    const framedSpan = jumps ? span(outer, shift) : 0;
    const crosses = framedSpan > 0 && framedSpan < 180;
    const framed = crosses
      ? part.map((ring) => ring.map(([x, y]) => [shift(x), y]))
      : part;
    if (polygonsContain([framed], lat, crosses ? shift(lon) : lon)) return true;
  }
  return false;
}

/**
 * A unit's geometry, decoded on first use. Longitudes are unwrapped around
 * the largest part for the box so units cut at the antimeridian (Alaska,
 * Chukotka) get a box on the right side of the globe. An entry from another
 * encoding supplies `decode()` returning the same `[outer, ...holes][]`.
 */
export function geometryOf(entry) {
  if (entry.geometry) return entry.geometry;
  const decimals = entry.feature.d ?? entry.decimals;
  const polygons = entry.decode
    ? entry.decode()
    : entry.feature.polygons.map((poly) =>
        poly.map((ring) => decodeRing(ring, decimals)),
      );
  const ref = polygons[0]?.[0]?.[0]?.[0] ?? 0;
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  let areaKm2 = 0;
  for (const [outer, ...holes] of polygons) {
    areaKm2 += ringAreaKm2(outer);
    for (const hole of holes) areaKm2 -= ringAreaKm2(hole);
    for (const [lon, lat] of outer) {
      const x = lon - 360 * Math.round((lon - ref) / 360);
      if (x < west) west = x;
      if (x > east) east = x;
      if (lat < south) south = lat;
      if (lat > north) north = lat;
    }
  }
  const label = Array.isArray(entry.feature.label)
    ? { lon: entry.feature.label[0], lat: entry.feature.label[1] }
    : ringCentroid(polygons[0][0]);
  entry.geometry = {
    polygons,
    bbox: [west, south, east, north],
    areaKm2: Math.max(0, areaKm2),
    label,
  };
  return entry.geometry;
}

/** Area-weighted centroid of an open ring (planar; fine at unit scale). */
function ringCentroid(ring) {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [x0, y0] = ring[j];
    const [x1, y1] = ring[i];
    const f = x0 * y1 - x1 * y0;
    a += f;
    cx += (x0 + x1) * f;
    cy += (y0 + y1) * f;
  }
  if (!a) return { lon: ring[0][0], lat: ring[0][1] };
  return { lon: cx / (3 * a), lat: cy / (3 * a) };
}

/** Km from a point to a unit's box (0 inside it). */
export function boxDistanceKm(bbox, lat, lon) {
  const [west, south, east, north] = bbox;
  const mid = (west + east) / 2;
  const x = lon - 360 * Math.round((lon - mid) / 360);
  const clampedLon = Math.min(east, Math.max(west, x));
  const clampedLat = Math.min(north, Math.max(south, lat));
  return haversineKm(lat, x, clampedLat, clampedLon);
}

/**
 * Natural Earth `min_label` (the zoom at which a unit is labelled) up to which
 * a unit may be named alone: every US state, Canadian province, Mexican and
 * German state; not English counties, French départements or small districts.
 */
const BARE_NAME_MAX_RANK = 7;

/**
 * Words that name a unit somewhere (Cameroon's "North", Paraguay's
 * "Central") but, said alone, name a direction or a feature.
 */
const GENERIC_NAMES = new Set([
  'north',
  'south',
  'east',
  'west',
  'northern',
  'southern',
  'eastern',
  'western',
  'north east',
  'north west',
  'south east',
  'south west',
  'northeast',
  'northwest',
  'southeast',
  'southwest',
  'far north',
  'far west',
  'central',
  'centre',
  'center',
  'capital',
  'coast',
  'island',
  'islands',
  'lakes',
  'highland',
  'highlands',
  'interior',
  'upper',
  'lower',
  'valley',
  'plateau',
  'plateaux',
  'littoral',
  'oriental',
  'occidental',
]);

/** State codes that, alone, more often mean a city ("LA", "NY"). */
const CITY_ABBREVIATIONS = new Set(['la', 'ny']);

/** Postal abbreviations accepted alone ("TX", "ON"): US states and Canada. */
const POSTAL_COUNTRIES = new Set(['US', 'CA']);

function addKey(index, key, entry, tier) {
  if (!key) return;
  entry.keys?.add(key);
  const list = index.get(key);
  const item = { entry, tier };
  if (!list) index.set(key, [item]);
  else if (!list.some((i) => i.entry === entry)) list.push(item);
}

/**
 * The true outlines, or null: without them the units are Natural Earth's. The
 * URL is built here, not as the module loads, so a runtime with no
 * `import.meta.url` loses only these.
 */
async function loadSmallCountries() {
  try {
    return await loadBundledJson(
      new URL(
        './local_data/geoboundaries/small_countries.json',
        import.meta.url,
      ),
    );
  } catch {
    return null;
  }
}

/** A country's record with its true outline, where Natural Earth's is too coarse. */
function withTrueOutline(feature, small) {
  const polygons = small?.countries?.[feature.iso2];
  return polygons
    ? { ...feature, polygons, d: small.meta.decimals, source: 'geoboundaries' }
    : feature;
}

const loadAdmin1 = createRetryableLoader(async () => {
  packLoads.admin1 += 1;
  const [pack, small] = await Promise.all([
    loadBundledJson(PACKS.admin1.url),
    loadSmallCountries(),
  ]);
  const decimals = pack.meta?.decimals ?? 3;
  const index = new Map();
  for (const drawn of pack.features || []) {
    // A state that is the whole country (Monaco) is drawn as the country.
    const feature =
      drawn.name === drawn.country ? withTrueOutline(drawn, small) : drawn;
    const entry = {
      kind: 'state',
      feature,
      decimals,
      amb: new Set(feature.amb || []),
      ambAbroad: new Set(feature.ambAbroad || []),
      keys: new Set(),
      country: normalizeAdminName(feature.country),
      iso2: String(feature.iso2 || '').toLowerCase(),
    };
    addKey(index, normalizeAdminName(feature.name), entry, 0);
    addKey(index, normalizeAdminName(feature.nameEn), entry, 1);
    for (const alt of feature.alt || [])
      addKey(index, normalizeAdminName(alt), entry, 2);
    if (feature.postal && POSTAL_COUNTRIES.has(feature.iso2))
      addKey(index, `postal:${feature.postal.toLowerCase()}`, entry, 2);
  }
  return { index };
});

const loadCounties = createRetryableLoader(async () => {
  packLoads.counties += 1;
  const pack = await loadBundledJson(PACKS.counties.url);
  const decimals = pack.meta?.decimals ?? 4;
  const byFull = new Map();
  const byName = new Map();
  const states = new Map();
  for (const feature of pack.features || []) {
    const entry = {
      kind: 'county',
      feature,
      decimals,
      state: normalizeAdminName(feature.state),
      st: String(feature.st || '').toLowerCase(),
    };
    addKey(byFull, normalizeAdminName(feature.full), entry, 0);
    addKey(byName, normalizeAdminName(feature.name), entry, 1);
    states.set(entry.state, entry.st);
  }
  return { byFull, byName, states };
});

const loadArgentina = createRetryableLoader(async () => {
  packLoads.argentina += 1;
  const pack = await loadBundledJson(PACKS.argentina.url);
  const index = new Map();
  for (const feature of pack.features || []) {
    const entry = {
      kind: 'county',
      source: 'ign-argentina',
      feature,
      decimals: pack.meta.decimals,
      region: normalizeAdminName(feature.region),
      unitType: normalizeAdminName(feature.type),
    };
    addKey(index, normalizeAdminName(feature.full), entry, 0);
    addKey(index, normalizeAdminName(feature.name), entry, 1);
    // The official Comuna name repeats the type ("Comuna 1").
    if (entry.unitType === 'comuna')
      addKey(
        index,
        normalizeAdminName(feature.name).replace(/^comuna /, ''),
        entry,
        1,
      );
  }
  return { index };
});

/** Argentine admin-2 only: foreign or unknown qualifiers never match. */
async function argentinaCandidates(parsed) {
  const { index } = await loadArgentina();
  const list = index.get(parsed.full) || index.get(parsed.name) || [];
  // The official province name itself contains a comma. Keep that pair as
  // one qualifier without treating arbitrary trailing words as a province.
  const qualifiers = [];
  for (let i = 0; i < parsed.qualifiers.length; i += 1) {
    let q = parsed.qualifiers[i];
    if (
      q.replace(/^provincia de /, '') === 'tierra del fuego' &&
      parsed.qualifiers[i + 1] === 'antartida e islas del atlantico sur'
    )
      q += ` ${parsed.qualifiers[++i]}`;
    qualifiers.push(q);
  }
  const aliases = new Map([
    ['caba', 'ciudad autonoma de buenos aires'],
    ['ciudad de buenos aires', 'ciudad autonoma de buenos aires'],
    [
      'tierra del fuego',
      'tierra del fuego antartida e islas del atlantico sur',
    ],
  ]);
  return list.filter(
    ({ entry }) =>
      (!parsed.argentinaWord || entry.unitType === parsed.argentinaWord) &&
      qualifiers.every(
        (q) =>
          ['argentina', 'ar', 'arg', 'republica argentina'].includes(q) ||
          entry.region ===
            (aliases.get(q) || q.replace(/^provincia de /, '')) ||
          entry.feature.regionCode === q,
      ),
  );
}

const loadCountries = createRetryableLoader(async () => {
  packLoads.countries += 1;
  const [pack, small] = await Promise.all([
    loadBundledJson(PACKS.countries.url),
    loadSmallCountries(),
  ]);
  const index = new Map();
  for (const drawn of pack.features || []) {
    const feature = withTrueOutline(drawn, small);
    const entry = {
      kind: 'country',
      feature,
      decimals: pack.meta.decimals,
      keys: new Set(),
      country: normalizeAdminName(feature.country),
      iso2: feature.iso2?.toLowerCase(),
    };
    for (const name of [feature.name, ...(feature.alt || [])])
      addKey(index, normalizeAdminName(name), entry, 0);
  }
  return { index };
});

/**
 * The countries that carry an ISO 3166-1 code ("SE"). Usually one, but a
 * country's outlying territory can have its code (Australia's islands).
 * England and the other parts of the United Kingdom are left out: the code
 * names the whole.
 * @param {string} code
 * @returns {Promise<AdminArea[]>}
 */
export async function findCountriesByCode(code) {
  const wanted = String(code || '').toLowerCase();
  if (!/^[a-z]{2}$/.test(wanted)) return [];
  const { index } = await loadCountries();
  const entries = new Set([...index.values()].flat().map(({ entry }) => entry));
  const found = [...entries].filter(
    ({ iso2, feature }) =>
      iso2 === wanted && feature.type !== 'Constituent country',
  );
  return found.map((entry) => toResult({ entry }, found.length));
}

async function countryCandidates(parsed) {
  if (!['any', 'country'].includes(parsed.kind)) return [];
  const { index } = await loadCountries();
  const key = COUNTRY_TARGET_ALIASES.get(parsed.name) || parsed.name;
  return (index.get(key) || []).filter(({ entry }) =>
    parsed.qualifiers.every((q) => qualifierMatches(entry, q)),
  );
}

/** Country target aliases never broaden constituent-country requests. */
const COUNTRY_TARGET_ALIASES = new Map([
  ['usa', 'united states of america'],
  ['us', 'united states of america'],
  ['u s', 'united states of america'],
  ['u s a', 'united states of america'],
  ['united states', 'united states of america'],
  ['america', 'united states of america'],
  ['uk', 'united kingdom'],
  ['u k', 'united kingdom'],
  ['great britain', 'united kingdom'],
  ['britain', 'united kingdom'],
  ['russian federation', 'russia'],
  ['korea', 'south korea'],
  ['czechia', 'czech republic'],
  ['tanzania', 'united republic of tanzania'],
  ['drc', 'democratic republic of the congo'],
]);

/**
 * Country aliases that are another name for the very same unit. "Great
 * Britain" and "Britain" are islands, "America" is also two continents and
 * "Korea" two countries, so those find a country without naming it.
 */
const COUNTRY_IDENTITY_ALIASES = new Set([
  'usa',
  'us',
  'u s',
  'u s a',
  'united states',
  'uk',
  'u k',
  'russian federation',
  'czechia',
  'tanzania',
  'drc',
]);

/**
 * The unit an ask names in the matcher's own terms, when its words differ
 * from the unit's name: "State of Texas" names Texas at admin level 1, and
 * "USA" or "Country of USA" names United States of America. Null when the
 * ask is just a name. Names are folded with `normalizeAdminName`.
 * @param {string} text
 * @returns {{name: string, level: 'country'|'admin1'}|null}
 */
export function adminQueryIdentity(text) {
  const parsed = parseAdminQuery(text);
  if (!parsed?.name) return null;
  if (parsed.kind === 'state' && parsed.form === 'prefix')
    return { name: parsed.name, level: 'admin1' };
  if (parsed.kind !== 'country' && parsed.kind !== 'any') return null;
  if (COUNTRY_IDENTITY_ALIASES.has(parsed.name))
    return {
      name: COUNTRY_TARGET_ALIASES.get(parsed.name),
      level: 'country',
    };
  return parsed.kind === 'country'
    ? { name: parsed.name, level: 'country' }
    : null;
}

const COUNTRY_ALIASES = new Map([
  ...COUNTRY_TARGET_ALIASES,
  ['england', 'united kingdom'],
  ['scotland', 'united kingdom'],
  ['wales', 'united kingdom'],
  ['northern ireland', 'united kingdom'],
]);

/** County-equivalent words, longest first so "city and borough" wins. */
const COUNTY_WORDS = [
  'city and borough',
  'planning region',
  'census area',
  'municipality',
  'municipio',
  'borough',
  'parish',
  'county',
];
const COUNTY_WORD_RE = new RegExp(`\\b(${COUNTY_WORDS.join('|')})\\b`);
const STATE_PREFIX_RE =
  /^(free state|state|commonwealth|province|territory|prefecture|region|land|canton|department) of (.+)$/;
const STATE_SUFFIX_RE = /^(.+) (state|province|prefecture|territory)$/;

/**
 * Split an ask into what it names and how.
 * @param {string} text
 * @returns {{kind:'country'|'county'|'state'|'any', name:string, qualifiers:string[],
 *   postal:string|null, countyWord:string|null}|null}
 */
export function parseAdminQuery(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const segments = raw.split(',').map(normalizeAdminName).filter(Boolean);
  if (!segments.length) return null;
  const head = segments[0];
  const country =
    /^(?:country|nation) of (.+)$/.exec(head) ||
    /^(.+) (?:country|nation)$/.exec(head);
  if (country)
    return {
      kind: 'country',
      name: country[1],
      qualifiers: segments.slice(1),
      postal: null,
      countyWord: null,
      full: head,
    };
  const qualifiers = segments.slice(1);
  const postal = /^[A-Za-z]{2}$/.test(raw) ? raw.toLowerCase() : null;
  // "TX", "DC", "D.C.": written as an abbreviation, not a short word.
  const abbreviation = /^[A-Z]{2,3}$/.test(raw.replace(/[.\s]/g, ''));

  // Explicit Spanish administrative wording; bare city names keep their
  // existing geocoder path. A geocoder-confirmed county can omit the wording.
  const arPrefix = /^(departamento|partido|comuna) (?:de )?(.+)$/.exec(head);
  const arSuffix = /^(.+) (departamento|partido|comuna)$/.exec(head);
  if (arPrefix || arSuffix) {
    const word = arPrefix ? arPrefix[1] : arSuffix[2];
    return {
      kind: 'county',
      name: arPrefix ? arPrefix[2] : arSuffix[1],
      qualifiers,
      postal: null,
      countyWord: word,
      argentinaWord: word,
      full: head,
    };
  }

  // "County Cork", "County of Los Angeles"
  const countyPrefix = /^county (?:of )?(.+)$/.exec(head);
  if (countyPrefix)
    return {
      kind: 'county',
      name: countyPrefix[1],
      qualifiers,
      postal: null,
      countyWord: 'county',
      full: head,
    };
  // "Travis County", "Travis County Texas", "Orleans Parish, LA"
  const county = COUNTY_WORD_RE.exec(head);
  if (county && county.index > 0) {
    const name = head.slice(0, county.index).trim();
    const rest = head.slice(county.index + county[1].length).trim();
    if (rest) qualifiers.unshift(rest);
    return {
      kind: 'county',
      name,
      qualifiers,
      postal: null,
      countyWord: county[1],
      full: head.slice(0, county.index + county[1].length),
    };
  }
  const prefix = STATE_PREFIX_RE.exec(head);
  if (prefix)
    return {
      kind: 'state',
      name: prefix[2],
      qualifiers,
      postal: null,
      countyWord: null,
      full: head,
      form: 'prefix',
      adminType: prefix[1],
    };
  // South Africa's canonical province name is literally "Free State"; do not
  // strip its final word as though the ask explicitly named an admin type.
  const suffix = head === 'free state' ? null : STATE_SUFFIX_RE.exec(head);
  if (suffix)
    return {
      kind: 'state',
      name: suffix[1],
      qualifiers,
      postal: null,
      countyWord: null,
      full: head,
      form: 'suffix',
      adminType: suffix[2],
    };
  return {
    kind: 'any',
    name: head,
    qualifiers,
    postal,
    abbreviation,
    countyWord: null,
  };
}

/** Explicit wording is stronger than a stale same-name geometry. */
function explicitStateTypeFits(entry, parsed) {
  if (!parsed.adminType) return true;
  const words = new Set(
    normalizeAdminName(entry.feature?.type)
      .split(/[^a-z]+/)
      .filter(Boolean),
  );
  const accepted =
    {
      'free state': ['state'],
      state: ['state'],
      commonwealth: ['state'],
      province: ['province'],
      territory: ['territory'],
      prefecture: ['prefecture'],
      region: ['region'],
      land: ['state'],
      canton: ['canton'],
      department: ['department', 'departamento'],
    }[parsed.adminType] || [];
  return accepted.some((word) => words.has(word));
}

/** A qualifier names the unit's country ("Bavaria, Germany") or the unit
 * itself ("Washington, DC"). */
function qualifierMatches(entry, qualifier) {
  const q = COUNTRY_ALIASES.get(qualifier) || qualifier;
  return (
    entry.country === q ||
    entry.iso2 === q ||
    entry.keys.has(qualifier) ||
    entry.keys.has(`postal:${qualifier}`)
  );
}

/**
 * Rank candidates: a unit containing `near` first, then the match tier,
 * then distance from `near`, then larger area. Returns the ranked list.
 */
export function rank(candidates, near) {
  const hasNear = Number.isFinite(near?.lat) && Number.isFinite(near?.lon);
  const scored = candidates.map(({ entry, tier }) => {
    const geometry = geometryOf(entry);
    const contains = hasNear
      ? polygonsContain(geometry.polygons, near.lat, near.lon)
      : false;
    const distanceKm = hasNear
      ? contains
        ? 0
        : boxDistanceKm(geometry.bbox, near.lat, near.lon)
      : 0;
    return { entry, tier, contains, distanceKm, areaKm2: geometry.areaKm2 };
  });
  scored.sort(
    (a, b) =>
      Number(b.contains) - Number(a.contains) ||
      a.tier - b.tier ||
      a.distanceKm - b.distanceKm ||
      b.areaKm2 - a.areaKm2,
  );
  return scored;
}

function toResult(scored, candidateCount) {
  const { entry } = scored;
  const { feature } = entry;
  const geometry = geometryOf(entry);
  // Parts are stored largest first, so polygons[0][0] is the main outline.
  const polygons = geometry.polygons;
  if (entry.source === 'ign-argentina') {
    return {
      kind: 'county',
      name: feature.full,
      type: feature.type,
      region: feature.region,
      regionCode: feature.regionCode,
      country: 'Argentina',
      id: feature.id,
      source: entry.source,
      polygons,
      ring: polygons[0][0],
      bbox: geometry.bbox,
      areaKm2: geometry.areaKm2,
      label: geometry.label,
      candidates: candidateCount,
    };
  }
  if (entry.kind === 'county') {
    return {
      kind: 'county',
      name: feature.full,
      region: feature.state,
      regionCode: feature.st,
      country: 'United States of America',
      id: feature.geoid,
      source: 'us-census',
      polygons,
      ring: polygons[0][0],
      bbox: geometry.bbox,
      areaKm2: geometry.areaKm2,
      label: geometry.label,
      candidates: candidateCount,
    };
  }
  return {
    kind: entry.kind,
    name: feature.nameEn || feature.name,
    localName: feature.name,
    type: feature.type,
    region: null,
    regionCode: feature.postal || null,
    country: feature.country,
    // The other names the pack gives a country ("Serbia" for the Republic of
    // Serbia).
    ...(entry.kind === 'country' ? { altNames: feature.alt || [] } : {}),
    id: feature.iso || null,
    source: feature.source || 'natural-earth',
    polygons,
    ring: polygons[0][0],
    bbox: geometry.bbox,
    areaKm2: geometry.areaKm2,
    label: geometry.label,
    candidates: candidateCount,
  };
}

async function countyCandidates(parsed) {
  const { byFull, byName, states } = await loadCounties();
  // An exact full name ("Orleans Parish") wins outright; without one, the
  // name with ANY county-equivalent word ("Anchorage Borough" finds
  // Anchorage Municipality). An independent city is only ever its full name
  // ("Fairfax city", "Carson City").
  let list = parsed.countyWord
    ? [
        ...(byFull.get(parsed.full || `${parsed.name} ${parsed.countyWord}`) ||
          byName.get(parsed.name) ||
          []),
      ]
    : [...(byFull.get(parsed.name) || [])];
  if (!list.length) return [];
  // Every qualifier must be a state or the US: "Travis County, TX, USA"
  // qualifies, "Travis County Courthouse, Texas" names something else.
  const stateByCode = new Map([...states].map(([name, st]) => [st, name]));
  const stateQualifiers = [];
  for (const q of parsed.qualifiers) {
    const state = states.has(q) ? q : stateByCode.get(q);
    if (state) stateQualifiers.push(state);
    else if (!isUnitedStates(q)) return [];
  }
  if (stateQualifiers.length)
    list = list.filter((i) => stateQualifiers.includes(i.entry.state));
  return list;
}

function isUnitedStates(qualifier) {
  return (
    (COUNTRY_ALIASES.get(qualifier) || qualifier) === 'united states of america'
  );
}

async function stateCandidates(parsed, { allowAmbiguous = false } = {}) {
  const { index } = await loadAdmin1();
  const keys = [];
  if (parsed.full) keys.push(parsed.full);
  keys.push(parsed.name);
  if (parsed.postal) keys.push(`postal:${parsed.postal}`);
  const seen = new Set();
  let list = [];
  for (const key of keys) {
    for (const item of index.get(key) || []) {
      if (seen.has(item.entry)) continue;
      seen.add(item.entry);
      list.push({ ...item, key, tier: key === parsed.full ? 0 : item.tier });
    }
  }
  // Every qualifier must place the unit: "Bavaria, Germany", "Washington,
  // DC" — not "Santa Barbara, California" (a city the pack does not hold).
  if (parsed.qualifiers.length)
    list = list.filter((i) =>
      parsed.qualifiers.every((q) => qualifierMatches(i.entry, q)),
    );
  // Preserve explicit identity at the selector seam. In particular,
  // "Bagmati Province" must not select Natural Earth's historical NP-BA
  // Bagmati Zone merely because the point and normalized name overlap.
  list = list.filter((i) => explicitStateTypeFits(i.entry, parsed));
  if (allowAmbiguous) return list;
  // A bare name answers alone only for a prominent unit — a US state, a
  // Canadian province, Bavaria — never a French département, an English
  // county or a Bahamas district ("Long Island", "Santa Barbara", "Kent" are
  // likelier the places a geocoder knows). It must not also be a country or
  // a large city ("Georgia", "New York"), and a short code must be written
  // as one ("TX", not "tx"). Otherwise a qualifier, admin wording or the
  // geocoder decides.
  // A country qualifier places a name without making it a state: "New York,
  // USA" and "Madrid, Spain" stay the geocoder's; "Washington, DC" names the
  // unit itself.
  if (parsed.kind === 'any') {
    const short = parsed.name.replace(/ /g, '').length <= 3;
    if (short && (!parsed.abbreviation || CITY_ABBREVIATIONS.has(parsed.name)))
      return [];
    const namesUnit = (entry) =>
      parsed.qualifiers.some(
        (q) => entry.keys.has(q) || entry.keys.has(`postal:${q}`),
      );
    if (!parsed.qualifiers.length) {
      if (GENERIC_NAMES.has(parsed.name)) return [];
      return list.filter(
        (i) =>
          !i.entry.amb.has(i.key) &&
          !i.entry.ambAbroad.has(i.key) &&
          ((i.entry.feature.rank ?? Infinity) <= BARE_NAME_MAX_RANK ||
            i.entry.feature.cityState),
      );
    }
    // Qualified: a shared name abroad is settled by the country ("Victoria,
    // Australia"); one shared at home only by the unit's own name.
    return list.filter((i) => !i.entry.amb.has(i.key) || namesUnit(i.entry));
  }
  // "X State" only settles a name that is ambiguous on its own ("New York
  // State"); otherwise it is as likely a university ("Ohio State") and a
  // geocoder decides. A unit literally named so ("Free State") matches.
  if (parsed.form === 'suffix')
    return list.filter((i) => i.key === parsed.full || i.entry.amb.has(i.key));
  return list;
}

/**
 * Resolve an administrative unit from the ask's words alone.
 *
 * @param {string} query e.g. "Texas", "TX", "State of Texas", "Bavaria",
 *   "Bavaria, Germany", "Travis County", "Travis County, TX", "Orleans Parish"
 * @param {{near?: {lat:number, lon:number}|null}} [options] the camera's
 *   view centre — the tie-break between same-named units
 * @returns {Promise<AdminArea|null>}
 *
 * @typedef {{kind:'country'|'state'|'county', name:string, region:string|null,
 *   regionCode:string|null, country:string, id:string|null,
 *   source:'natural-earth'|'us-census'|'ign-argentina',
 *   source:'natural-earth'|'geoboundaries'|'us-census',
 *   polygons:Array<Array<Array<[number,number]>>>, ring:Array<[number,number]>,
 *   bbox:number[], areaKm2:number, label:{lat:number, lon:number},
 *   candidates:number, altNames?:string[]}} AdminArea
 */
export async function findAdminArea(query, { near = null } = {}) {
  const parsed = parseAdminQuery(query);
  if (!parsed || !parsed.name) return null;
  let candidates = [];
  if (parsed.kind === 'country') {
    candidates = await countryCandidates(parsed);
  } else if (parsed.argentinaWord) {
    candidates = await argentinaCandidates(parsed);
  } else if (parsed.kind === 'county') {
    // County wording also names admin-1 units abroad. Neither pack gets
    // first refusal: qualifiers exclude ineligible countries before ranking.
    const [counties, admin1] = await Promise.all([
      countyCandidates(parsed),
      stateCandidates({ ...parsed, kind: 'state' }),
    ]);
    candidates = [...counties, ...admin1];
  } else {
    candidates = await stateCandidates(parsed);
    if (!candidates.length || COUNTRY_TARGET_ALIASES.has(parsed.name)) {
      const countries = await countryCandidates(parsed);
      if (countries.length) {
        const states = await stateCandidates(parsed, { allowAmbiguous: true });
        if (
          states.length &&
          !Number.isFinite(near?.lat) &&
          !parsed.qualifiers.length
        )
          return null;
        candidates = [...countries, ...states];
      }
    }
    // A county-equivalent city: "Baltimore city", "Fairfax city, Virginia".
    if (!candidates.length && / city$/.test(parsed.name))
      candidates = await countyCandidates(parsed);
  }
  if (!candidates.length) return null;
  const ranked = rank(candidates, near);
  return toResult(ranked[0], candidates.length);
}

/**
 * Every prominent unit an ask's words could mean — countries, and states or
 * provinces that would answer a bare name (see `stateCandidates`) — for a
 * caller that asks the user which one ("Georgia", "Punjab") instead of
 * letting the camera decide. Qualifiers narrow the list as in
 * `findAdminArea`; minor units ("Kent", "Santa Barbara") are left out.
 *
 * @param {string} query
 * @returns {Promise<AdminArea[]>} Largest first; empty when none.
 */
export async function findAdminCandidates(query) {
  const parsed = parseAdminQuery(query);
  if (!parsed?.name || parsed.kind === 'county') return [];
  const prominent = ({ entry }) =>
    entry.kind === 'country' ||
    (entry.feature.rank ?? Infinity) <= BARE_NAME_MAX_RANK ||
    Boolean(entry.feature.cityState);
  const candidates = [
    ...(await countryCandidates(parsed)),
    ...(parsed.kind === 'country'
      ? []
      : await stateCandidates(parsed, { allowAmbiguous: true })),
  ].filter(prominent);
  const seen = new Set();
  return rank(candidates, null)
    .filter(({ entry }) => !seen.has(entry) && seen.add(entry))
    .map((scored) => toResult(scored, candidates.length));
}

/**
 * Geocoder-confirmed lookup: the geocoder typed a country, state or
 * county, so the unit must carry one of `names` AND contain the geocoded
 * point. Ambiguity marks do not apply — the geocoder already chose.
 *
 * @param {string[]} names  the ask and the geocoder's own name for it
 * @param {number} lat
 * @param {number} lon
 * @param {'country'|'state'|'county'} scope
 * @returns {Promise<AdminArea|null>}
 */
export async function findAdminAreaAt(names, lat, lon, scope) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const parsedList = [...new Set((names || []).filter(Boolean))]
    .map(parseAdminQuery)
    .filter((p) => p?.name);
  if (!parsedList.length) return null;
  // If the ask explicitly names an admin type, do not let the geocoder's
  // untyped alias reopen an incompatible historical same-name boundary.
  const explicitStates = parsedList.filter(
    (parsed) => parsed.kind === 'state' && parsed.adminType,
  );
  const stateParses = explicitStates.length ? explicitStates : parsedList;
  const containing = (items) => {
    const out = [];
    for (const item of items)
      if (
        !out.some((c) => c.entry === item.entry) &&
        polygonsContain(geometryOf(item.entry).polygons, lat, lon)
      )
        out.push(item);
    return out;
  };
  if (scope === 'country') {
    const countries = [];
    for (const parsed of parsedList)
      countries.push(
        ...(await countryCandidates({
          ...parsed,
          kind: 'country',
          qualifiers: [],
        })),
      );
    const found = containing(countries);
    return found.length
      ? toResult(rank(found, { lat, lon })[0], found.length)
      : null;
  }
  // Same county-equivalent contract as the US pack. Containment is mandatory:
  // "Capital" may be a department in several provinces, or a city elsewhere.
  if (
    scope === 'county' &&
    lat <= -21 &&
    lat >= -90 &&
    lon >= -75 &&
    lon <= -25
  ) {
    const departments = [];
    for (const parsed of parsedList)
      departments.push(
        ...(await argentinaCandidates({ ...parsed, qualifiers: [] })),
      );
    const found = containing(departments);
    if (found.length)
      return toResult(rank(found, { lat, lon })[0], found.length);
  }
  // The geocoder's scope says what kind of unit this is; the ask's wording
  // may omit it ("Travis" typed as a county). A US county that matches wins
  // outright — "New York County" is Manhattan, not the state.
  if (scope === 'county' && inUnitedStatesBox(lat, lon)) {
    const counties = [];
    for (const parsed of parsedList)
      counties.push(
        ...(await countyCandidates({
          ...parsed,
          kind: 'county',
          countyWord: parsed.countyWord || 'county',
          qualifiers: [],
        })),
      );
    const found = containing(counties);
    if (found.length)
      return toResult(rank(found, { lat, lon })[0], found.length);
  }
  const states = [];
  for (const parsed of stateParses)
    states.push(
      ...(await stateCandidates(
        { ...parsed, qualifiers: [] },
        { allowAmbiguous: true },
      )),
    );
  const found = containing(states);
  if (!found.length) return null;
  return toResult(rank(found, { lat, lon })[0], found.length);
}

/** Rough box around the US and its territories (skips the county pack elsewhere). */
function inUnitedStatesBox(lat, lon) {
  return (
    (lat >= 13 && lat <= 72 && (lon <= -64 || lon >= 144)) ||
    (lat >= -15 && lat <= -10 && lon <= -168)
  );
}
