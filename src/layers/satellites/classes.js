/**
 * @file Satellite classes: which of seven KSP-style classes an object in orbit
 * belongs to, who owns it and who operates it.
 *
 * Classes, in legend order:
 * - stations: crewed stations and the craft that visit them (ISS, Tiangong,
 *   Soyuz, Shenzhou, Dragon, Progress, Cygnus…), by name. The CubeSats
 *   CelesTrak's stations group also carries after their deployment from the
 *   ISS are classed like any other satellite. Retired stations and the
 *   shuttles have re-entered, so they have no orbit to show.
 * - imaging: Earth observation of every kind (optical, radar, multispectral,
 *   hyperspectral, weather, Earth science, surveillance).
 * - telecom: communications and navigation (GEO comsats, Iridium, OneWeb,
 *   GPS, GLONASS, Galileo, BeiDou…), Starlink excepted.
 * - starlink: the Starlink constellation.
 * - probes: other working payloads (space science, technology development and
 *   demonstration, education, unknown purpose).
 * - debris: rocket bodies, fragments, unknown objects and payloads that no
 *   longer work. Shown and tracked on request, never ridden in the Cockpit.
 * - classified: military and intelligence satellites no official catalog
 *   lists, from amateur observers' element sets (the `classified` group),
 *   whatever their mission. Their rocket bodies and shrouds are debris.
 *
 * The evidence, strongest first: CelesTrak SATCAT's object type and
 * operational status (current, so it overrules UCS on a satellite that has
 * died since), the UCS Satellite Database's purpose (May 2023), name patterns
 * for satellites launched after it, and the CelesTrak group the TLE came in.
 * Pure: no Cesium, no fetches, so the tables are unit-tested directly.
 *
 * @module satelliteClasses
 */

import { msg, t } from '../../i18n/index.js';

/** Class ids in legend order. */
export const SATELLITE_CLASS_IDS = Object.freeze([
  'stations',
  'imaging',
  'nav',
  'telecom',
  'starlink',
  'probes',
  'debris',
  'classified',
]);

/**
 * Which classes show when nobody has chosen: everything the layer showed
 * before classes existed. Starlink stays off, as the DENSE switch was.
 */
export const DEFAULT_SATELLITE_CLASSES = Object.freeze({
  stations: true,
  imaging: true,
  nav: true,
  telecom: true,
  starlink: false,
  probes: true,
  debris: true,
  classified: true,
});

/**
 * Point colour and the legend and chip text for each class. Colours reuse the
 * layer's established palette (src/data/satelliteClass.js); debris recedes.
 */
export const SATELLITE_CLASS_DISPLAY = Object.freeze({
  stations: Object.freeze({
    color: '#fff6e5',
    label: msg('STATIONS'),
    blurb: msg('Crewed stations and the craft that visit them'),
  }),
  imaging: Object.freeze({
    color: '#4fd8ff',
    label: msg('IMAGING'),
    blurb: msg('Earth observation: optical, radar, weather and science'),
  }),
  nav: Object.freeze({
    color: '#5fe3c0',
    label: msg('NAV'),
    blurb: msg('Navigation · GPS, GLONASS, Galileo, BeiDou'),
  }),
  telecom: Object.freeze({
    color: '#c89bff',
    label: msg('TELECOM'),
    blurb: msg('Communications satellites, Starlink excepted'),
  }),
  starlink: Object.freeze({
    color: '#54697f',
    label: msg('STARLINK'),
    blurb: msg('The Starlink constellation (thousands of extra points)'),
  }),
  probes: Object.freeze({
    color: '#9fb3c4',
    label: msg('PROBES'),
    blurb: msg('Space science, technology demonstration and other payloads'),
  }),
  debris: Object.freeze({
    color: '#7d7468',
    label: msg('DEBRIS'),
    blurb: msg('Rocket bodies, fragments and dead satellites'),
  }),
  classified: Object.freeze({
    color: '#ff7aa8',
    label: msg('CLASSIFIED'),
    blurb: msg(
      'Military and intelligence satellites no official catalog lists, tracked by amateur observers',
    ),
  }),
});

/**
 * Each class's name on its Data Layers chip, in sentence case as every chip
 * reads (chip.css). `label` above stays in capitals for the map labels, the
 * cards and the cockpit, which write a class that way.
 */
export const SATELLITE_CLASS_CHIP = Object.freeze({
  stations: () => t('Stations', { context: 'satellite class' }),
  imaging: () => t('Imaging', { context: 'satellite class' }),
  nav: () => t('Nav', { context: 'satellite class' }),
  telecom: () => t('Telecom', { context: 'satellite class' }),
  starlink: () => t('Starlink', { context: 'satellite class' }),
  probes: () => t('Probes', { context: 'satellite class' }),
  debris: () => t('Debris', { context: 'satellite class' }),
  classified: () => t('Classified', { context: 'satellite class' }),
});

export { classifySatellite, PRESUMED_DEAD_AFTER_YEARS } from './classify.js';

/** Whether a class may be ridden in the Cockpit's orbital view. */
export function satelliteClassEnterable(satelliteClass) {
  return (
    SATELLITE_CLASS_IDS.includes(satelliteClass) && satelliteClass !== 'debris'
  );
}

/**
 * Merge a partial class-visibility request into the current choice.
 * Unknown keys and non-boolean values are ignored.
 * @param {Record<string, unknown>|null|undefined} request
 * @param {Record<string, boolean>} [current]
 * @returns {Record<string, boolean>}
 */
export function mergeClassVisibility(
  request,
  current = DEFAULT_SATELLITE_CLASSES,
) {
  const next = {};
  for (const id of SATELLITE_CLASS_IDS) {
    const value = request?.[id];
    next[id] = typeof value === 'boolean' ? value : current[id] === true;
  }
  return next;
}

// ISO 3166-1 alpha-2 code → short English name, for every owner below.
const COUNTRY_NAMES = Object.freeze({
  AE: 'United Arab Emirates',
  AM: 'Armenia',
  AO: 'Angola',
  AR: 'Argentina',
  AT: 'Austria',
  AU: 'Australia',
  AZ: 'Azerbaijan',
  BD: 'Bangladesh',
  BE: 'Belgium',
  BG: 'Bulgaria',
  BH: 'Bahrain',
  BM: 'Bermuda',
  BO: 'Bolivia',
  BR: 'Brazil',
  BT: 'Bhutan',
  BW: 'Botswana',
  BY: 'Belarus',
  CA: 'Canada',
  CH: 'Switzerland',
  CL: 'Chile',
  CN: 'China',
  CO: 'Colombia',
  CR: 'Costa Rica',
  CZ: 'Czechia',
  DE: 'Germany',
  DJ: 'Djibouti',
  DK: 'Denmark',
  DZ: 'Algeria',
  EC: 'Ecuador',
  EE: 'Estonia',
  EG: 'Egypt',
  ES: 'Spain',
  ET: 'Ethiopia',
  FI: 'Finland',
  FR: 'France',
  GB: 'United Kingdom',
  GH: 'Ghana',
  GR: 'Greece',
  GT: 'Guatemala',
  HR: 'Croatia',
  HU: 'Hungary',
  ID: 'Indonesia',
  IE: 'Ireland',
  IL: 'Israel',
  IN: 'India',
  IQ: 'Iraq',
  IR: 'Iran',
  IT: 'Italy',
  JO: 'Jordan',
  JP: 'Japan',
  KE: 'Kenya',
  KP: 'North Korea',
  KR: 'South Korea',
  KW: 'Kuwait',
  KZ: 'Kazakhstan',
  LA: 'Laos',
  LK: 'Sri Lanka',
  LT: 'Lithuania',
  LU: 'Luxembourg',
  MA: 'Morocco',
  MC: 'Monaco',
  MD: 'Moldova',
  ME: 'Montenegro',
  MM: 'Myanmar',
  MN: 'Mongolia',
  MU: 'Mauritius',
  MX: 'Mexico',
  MY: 'Malaysia',
  NG: 'Nigeria',
  NL: 'Netherlands',
  NO: 'Norway',
  NP: 'Nepal',
  NZ: 'New Zealand',
  PE: 'Peru',
  PH: 'Philippines',
  PK: 'Pakistan',
  PL: 'Poland',
  PT: 'Portugal',
  PY: 'Paraguay',
  QA: 'Qatar',
  RO: 'Romania',
  RU: 'Russia',
  RW: 'Rwanda',
  SA: 'Saudi Arabia',
  SB: 'Solomon Islands',
  SD: 'Sudan',
  SE: 'Sweden',
  SG: 'Singapore',
  SI: 'Slovenia',
  SN: 'Senegal',
  TH: 'Thailand',
  TM: 'Turkmenistan',
  TN: 'Tunisia',
  TR: 'Türkiye',
  TW: 'Taiwan',
  UA: 'Ukraine',
  US: 'United States',
  UY: 'Uruguay',
  VA: 'Vatican City',
  VE: 'Venezuela',
  VN: 'Vietnam',
  ZA: 'South Africa',
  ZW: 'Zimbabwe',
});

/**
 * Every owner country a satellite can be marked with, sorted: the flags
 * `scripts/build-owner-flags.mjs` draws into the owner flag sheet.
 */
export const OWNER_COUNTRY_CODES = Object.freeze(
  Object.keys(COUNTRY_NAMES).sort(),
);

// UCS "Country of Operator/Owner" → ISO code. Joint owners ("USA/Japan") and
// organisations are not countries and resolve through ORGANISATIONS or as a
// joint label.
const UCS_COUNTRIES = Object.freeze({
  Algeria: 'DZ',
  Angola: 'AO',
  Argentina: 'AR',
  Australia: 'AU',
  Austria: 'AT',
  Azerbaijan: 'AZ',
  Bangladesh: 'BD',
  Belarus: 'BY',
  Belgium: 'BE',
  Bolivia: 'BO',
  Brazil: 'BR',
  Bulgaria: 'BG',
  Canada: 'CA',
  Chile: 'CL',
  China: 'CN',
  Colombia: 'CO',
  'Czech Republic': 'CZ',
  Denmark: 'DK',
  Ecuador: 'EC',
  Egypt: 'EG',
  Estonia: 'EE',
  Ethiopia: 'ET',
  Finland: 'FI',
  France: 'FR',
  Germany: 'DE',
  Greece: 'GR',
  Hungary: 'HU',
  India: 'IN',
  Indonesia: 'ID',
  Iran: 'IR',
  Iraq: 'IQ',
  Israel: 'IL',
  Italy: 'IT',
  Japan: 'JP',
  Jordan: 'JO',
  Kazakhstan: 'KZ',
  Kenya: 'KE',
  Kuwait: 'KW',
  Laos: 'LA',
  Lithuania: 'LT',
  Luxembourg: 'LU',
  Malaysia: 'MY',
  Mexico: 'MX',
  Monaco: 'MC',
  Morocco: 'MA',
  Nepal: 'NP',
  Netherlands: 'NL',
  'New Zealand': 'NZ',
  Nigeria: 'NG',
  Norway: 'NO',
  Pakistan: 'PK',
  Peru: 'PE',
  Poland: 'PL',
  Russia: 'RU',
  'Saudi Arabia': 'SA',
  Sinapore: 'SG',
  Singapore: 'SG',
  Slovenia: 'SI',
  'South Africa': 'ZA',
  'South Korea': 'KR',
  Spain: 'ES',
  Sudan: 'SD',
  Sweden: 'SE',
  Switzerland: 'CH',
  Taiwan: 'TW',
  Thailand: 'TH',
  Tunisia: 'TN',
  Turkey: 'TR',
  UK: 'GB',
  USA: 'US',
  Ukraine: 'UA',
  'United Arab Emirates': 'AE',
  'United Kingdom': 'GB',
  Venezuela: 'VE',
  Vietnam: 'VN',
});

// CelesTrak SATCAT OWNER code → ISO code (https://celestrak.org/satcat/sources.php).
// CIS (former USSR) is filed under Russia, its continuing state.
const SATCAT_COUNTRIES = Object.freeze({
  ALG: 'DZ',
  ANG: 'AO',
  ARGN: 'AR',
  ARM: 'AM',
  ASRA: 'AT',
  AUS: 'AU',
  AZER: 'AZ',
  BEL: 'BE',
  BELA: 'BY',
  BERM: 'BM',
  BGD: 'BD',
  BHR: 'BH',
  BHUT: 'BT',
  BOL: 'BO',
  BRAZ: 'BR',
  BUL: 'BG',
  BWA: 'BW',
  CA: 'CA',
  CHLE: 'CL',
  CIS: 'RU',
  COL: 'CO',
  CRI: 'CR',
  CZCH: 'CZ',
  DEN: 'DK',
  DJI: 'DJ',
  ECU: 'EC',
  EGYP: 'EG',
  EST: 'EE',
  ETH: 'ET',
  FIN: 'FI',
  FR: 'FR',
  GER: 'DE',
  GHA: 'GH',
  GREC: 'GR',
  GUAT: 'GT',
  HRV: 'HR',
  HUN: 'HU',
  IND: 'IN',
  INDO: 'ID',
  IRAN: 'IR',
  IRAQ: 'IQ',
  IRL: 'IE',
  ISRA: 'IL',
  ISRO: 'IN',
  IT: 'IT',
  JPN: 'JP',
  KAZ: 'KZ',
  KEN: 'KE',
  LAOS: 'LA',
  LKA: 'LK',
  LTU: 'LT',
  LUXE: 'LU',
  MA: 'MA',
  MALA: 'MY',
  MCO: 'MC',
  MDA: 'MD',
  MEX: 'MX',
  MMR: 'MM',
  MNE: 'ME',
  MNG: 'MN',
  MUS: 'MU',
  NETH: 'NL',
  NIG: 'NG',
  NKOR: 'KP',
  NOR: 'NO',
  NPL: 'NP',
  NZ: 'NZ',
  PAKI: 'PK',
  PERU: 'PE',
  POL: 'PL',
  POR: 'PT',
  PRC: 'CN',
  PRY: 'PY',
  QAT: 'QA',
  ROC: 'TW',
  ROM: 'RO',
  RP: 'PH',
  RWA: 'RW',
  SAFR: 'ZA',
  SAUD: 'SA',
  SDN: 'SD',
  SEN: 'SN',
  SING: 'SG',
  SKOR: 'KR',
  SLB: 'SB',
  SPN: 'ES',
  SVN: 'SI',
  SWED: 'SE',
  SWTZ: 'CH',
  THAI: 'TH',
  TUN: 'TN',
  TURK: 'TR',
  UAE: 'AE',
  UK: 'GB',
  UKR: 'UA',
  URY: 'UY',
  US: 'US',
  VAT: 'VA',
  VENZ: 'VE',
  VTNM: 'VN',
  ZWE: 'ZW',
});

// Organisations, by SATCAT code and by UCS name: no flag, a short label.
const ORGANISATIONS = Object.freeze({
  AB: 'Arabsat',
  ABS: 'ABS',
  AC: 'AsiaSat',
  ESA: 'ESA',
  ESRO: 'ESRO',
  EUME: 'EUMETSAT',
  EUTE: 'Eutelsat',
  GLOB: 'Globalstar',
  IM: 'Inmarsat',
  IRID: 'Iridium',
  ISS: 'ISS partners',
  ITSO: 'Intelsat',
  NATO: 'NATO',
  NICO: 'New ICO',
  O3B: 'O3b',
  ORB: 'ORBCOMM',
  RASC: 'RascomStar-QAF',
  SEAL: 'Sea Launch',
  SES: 'SES',
  Multinational: 'Multinational',
});

// SATCAT codes for joint ownership, as their parts.
const SATCAT_JOINT = Object.freeze({
  CHBZ: ['CN', 'BR'],
  CHTU: ['CN', 'TR'],
  FGER: ['FR', 'DE'],
  FRIT: ['FR', 'IT'],
  GRSA: ['GR', 'SA'],
  PRES: ['CN', 'ESA'],
  SGJP: ['SG', 'JP'],
  STCT: ['SG', 'TW'],
  TMMC: ['TM', 'MC'],
  USBZ: ['US', 'BR'],
});

function country(code) {
  return COUNTRY_NAMES[code]
    ? { countryCode: code, label: COUNTRY_NAMES[code] }
    : null;
}

function joint(parts) {
  const labels = parts.map(
    (part) => COUNTRY_NAMES[part] || ORGANISATIONS[part] || part,
  );
  return { countryCode: null, label: labels.join(' / ') };
}

/**
 * Normalise a UCS owner country ("USA", "China/France", "ESA",
 * "Multinational") to `{ countryCode, label }`.
 * @param {string|null|undefined} text
 * @returns {{countryCode: string|null, label: string}|null}
 */
export function ownerFromUcs(text) {
  const value = String(text || '').trim();
  if (!value) return null;
  if (UCS_COUNTRIES[value]) return country(UCS_COUNTRIES[value]);
  if (ORGANISATIONS[value])
    return { countryCode: null, label: ORGANISATIONS[value] };
  if (value.includes('/'))
    return joint(
      value
        .split('/')
        .map((part) => part.trim())
        .map((part) => UCS_COUNTRIES[part] || part),
    );
  return { countryCode: null, label: value };
}

/**
 * Normalise a CelesTrak SATCAT OWNER code ("US", "PRC", "CIS", "ITSO") to
 * `{ countryCode, label }`; null for TBD, UNK and blanks.
 * @param {string|null|undefined} code
 * @returns {{countryCode: string|null, label: string}|null}
 */
export function ownerFromSatcat(code) {
  const value = String(code || '')
    .trim()
    .toUpperCase();
  if (!value || value === 'TBD' || value === 'UNK') return null;
  if (SATCAT_COUNTRIES[value]) return country(SATCAT_COUNTRIES[value]);
  if (ORGANISATIONS[value])
    return { countryCode: null, label: ORGANISATIONS[value] };
  if (SATCAT_JOINT[value]) return joint(SATCAT_JOINT[value]);
  return null;
}

/**
 * Who owns a satellite: UCS names the operator's country, SATCAT the
 * registering owner; UCS wins where both exist. Starlink without either is
 * SpaceX's, so United States.
 * @returns {{countryCode: string|null, label: string}|null}
 */
export function satelliteOwner({
  ucs = null,
  satcat = null,
  satelliteClass,
} = {}) {
  return (
    ownerFromUcs(ucs?.operatorCountry) ||
    ownerFromSatcat(satcat?.owner) ||
    (satelliteClass === 'starlink' ? country('US') : null)
  );
}

/** Who operates a satellite: UCS's operator, or SpaceX for Starlink. */
export function satelliteOperator({ ucs = null, satelliteClass } = {}) {
  if (ucs?.operator) return ucs.operator;
  return satelliteClass === 'starlink' ? 'SpaceX' : null;
}

/**
 * The international designator (COSPAR id) from TLE line 1, columns 10–17:
 * `98067A` → `1998-067A`. Two-digit years below 57 are 20xx.
 * @param {string|null|undefined} line1
 * @returns {string|null}
 */
export function cosparIdFromTleLine1(line1) {
  const field = String(line1 || '')
    .slice(9, 17)
    .trim();
  const match = /^(\d{2})(\d{3})([A-Z]{1,3})$/.exec(field);
  if (!match) return null;
  const yy = Number(match[1]);
  return `${yy < 57 ? 2000 + yy : 1900 + yy}-${match[2]}${match[3]}`;
}

/**
 * The TLE's epoch as epoch milliseconds, from satellite.js's Julian date.
 * @param {{jdsatepoch?: number, jdsatepochF?: number}|null|undefined} satrec
 * @returns {number|null}
 */
export function tleEpochMs(satrec) {
  const jd = Number(satrec?.jdsatepoch) + (Number(satrec?.jdsatepochF) || 0);
  return Number.isFinite(jd) && jd > 0
    ? Math.round((jd - 2440587.5) * 86_400_000)
    : null;
}

/** Split one RFC 4180 CSV line (quoted fields may hold commas). */
function csvFields(line) {
  const fields = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      fields.push(field);
      field = '';
    } else field += ch;
  }
  fields.push(field);
  return fields;
}

/**
 * Parse CelesTrak SATCAT CSV into records keyed by NORAD number.
 * @param {string} text `records.php?…&FORMAT=CSV` body.
 * @returns {Map<number, {objectType: string, opsStatus: string,
 *   owner: string, cosparId: string|null, launchDate: string|null}>}
 */
export function parseSatcatCsv(text) {
  const records = new Map();
  const lines = String(text || '')
    .split(/\r?\n/)
    .filter((line) => line.trim());
  if (!lines.length) return records;
  const header = csvFields(lines[0]).map((name) => name.trim());
  const at = (name) => header.indexOf(name);
  const col = {
    norad: at('NORAD_CAT_ID'),
    type: at('OBJECT_TYPE'),
    status: at('OPS_STATUS_CODE'),
    owner: at('OWNER'),
    id: at('OBJECT_ID'),
    launch: at('LAUNCH_DATE'),
  };
  if (col.norad < 0 || col.type < 0) return records;
  for (const line of lines.slice(1)) {
    const fields = csvFields(line);
    const noradId = Number(fields[col.norad]);
    if (!Number.isInteger(noradId) || noradId <= 0) continue;
    const text = (index) => (index < 0 ? '' : (fields[index] ?? '').trim());
    records.set(noradId, {
      objectType: text(col.type).toUpperCase(),
      opsStatus: text(col.status),
      owner: text(col.owner),
      cosparId: text(col.id) || null,
      launchDate: text(col.launch) || null,
    });
  }
  return records;
}
