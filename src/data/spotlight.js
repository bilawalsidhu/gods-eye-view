/**
 * Zero-allocation semantic spotlight state, airline designator expansion,
 * reusable slot bitset, and camera-independent flight interest scoring.
 *
 * Pure portable module: no Cesium, Vue, DOM, Node, or server imports.
 * @module data/spotlight
 */

import {
  aircraftCategory,
  AIRCRAFT_CATEGORIES,
  AIRCRAFT_CLASS_LABELS,
  classifyAircraft,
} from './aircraftClass.js';
import { recordFrameTest } from '../geo/viewFrame.js';
import { isAircraftLayer } from './aircraftLayerIds.js';
import { aircraftCountryCode, countryCodeForName } from './aircraftCountry.js';
import {
  hasNoVesselType,
  isVessel,
  normalizeVesselType,
  vesselCategory,
  vesselKind,
} from './vesselTypes.js';

// Kept in sync with src/layers/satellites/classes.js (verified by spotlight.test.mjs)
// so data-only packages importing spotlight do not pull in i18n locale bundles.
const SATELLITE_CLASS_IDS = Object.freeze([
  'stations',
  'imaging',
  'telecom',
  'starlink',
  'probes',
  'debris',
  'classified',
]);

const EMPTY_PREFIXES = Object.freeze([]);

/**
 * Curated major airline names, aliases, and IATA 2-letter codes mapped to
 * canonical uppercase ICAO 3-letter callsign designators.
 *
 * Enables zero-latency ADS-B callsign matching (e.g. "Delta" -> "DAL*")
 * before asynchronous adsbdb operator enrichment has settled.
 */
const AIRLINE_ENTRIES = Object.freeze([
  Object.freeze({
    name: 'Delta',
    prefixes: Object.freeze(['DAL']),
    names: Object.freeze(['delta', 'delta air lines', 'delta airlines']),
    iata: Object.freeze(['dl']),
  }),
  Object.freeze({
    name: 'United',
    prefixes: Object.freeze(['UAL']),
    names: Object.freeze(['united', 'united airlines']),
    iata: Object.freeze(['ua']),
  }),
  Object.freeze({
    name: 'American',
    prefixes: Object.freeze(['AAL']),
    names: Object.freeze(['american', 'american airlines']),
    iata: Object.freeze(['aa']),
  }),
  Object.freeze({
    name: 'Southwest',
    prefixes: Object.freeze(['SWA']),
    names: Object.freeze(['southwest', 'southwest airlines']),
    iata: Object.freeze(['wn']),
  }),
  Object.freeze({
    name: 'JetBlue',
    prefixes: Object.freeze(['JBU']),
    names: Object.freeze(['jetblue', 'jet blue', 'jetblue airways']),
    iata: Object.freeze(['b6']),
  }),
  Object.freeze({
    name: 'Alaska',
    prefixes: Object.freeze(['ASA']),
    names: Object.freeze(['alaska', 'alaska airlines']),
    iata: Object.freeze(['as']),
  }),
  Object.freeze({
    name: 'Spirit',
    prefixes: Object.freeze(['NKS']),
    names: Object.freeze(['spirit', 'spirit airlines']),
    iata: Object.freeze(['nk']),
  }),
  Object.freeze({
    name: 'Frontier',
    prefixes: Object.freeze(['FFT']),
    names: Object.freeze(['frontier', 'frontier airlines']),
    iata: Object.freeze(['f9']),
  }),
  Object.freeze({
    name: 'Air Canada',
    prefixes: Object.freeze(['ACA']),
    names: Object.freeze(['air canada']),
    iata: Object.freeze(['ac']),
  }),
  Object.freeze({
    name: 'British Airways',
    prefixes: Object.freeze(['BAW']),
    names: Object.freeze(['british airways']),
    iata: Object.freeze(['ba']),
  }),
  Object.freeze({
    name: 'Lufthansa',
    prefixes: Object.freeze(['DLH']),
    names: Object.freeze(['lufthansa']),
    iata: Object.freeze(['lh']),
  }),
  Object.freeze({
    name: 'Air France',
    prefixes: Object.freeze(['AFR']),
    names: Object.freeze(['air france']),
    iata: Object.freeze(['af']),
  }),
  Object.freeze({
    name: 'KLM',
    prefixes: Object.freeze(['KLM']),
    names: Object.freeze([
      'klm',
      'klm royal dutch',
      'klm royal dutch airlines',
    ]),
    iata: Object.freeze(['kl']),
  }),
  Object.freeze({
    name: 'Emirates',
    prefixes: Object.freeze(['UAE']),
    names: Object.freeze(['emirates']),
    iata: Object.freeze(['ek']),
  }),
  Object.freeze({
    name: 'Qatar',
    prefixes: Object.freeze(['QTR']),
    names: Object.freeze(['qatar', 'qatar airways']),
    iata: Object.freeze(['qr']),
  }),
  Object.freeze({
    name: 'Singapore',
    prefixes: Object.freeze(['SIA']),
    names: Object.freeze(['singapore', 'singapore airlines']),
    iata: Object.freeze(['sq']),
  }),
  Object.freeze({
    name: 'Qantas',
    prefixes: Object.freeze(['QFA']),
    names: Object.freeze(['qantas', 'qantas airways']),
    iata: Object.freeze(['qf']),
  }),
  Object.freeze({
    name: 'Ryanair',
    prefixes: Object.freeze(['RYR']),
    names: Object.freeze(['ryanair']),
    iata: Object.freeze(['fr']),
  }),
  Object.freeze({
    name: 'easyJet',
    prefixes: Object.freeze(['EZY']),
    names: Object.freeze(['easyjet', 'easy jet']),
    iata: Object.freeze(['u2']),
  }),
  Object.freeze({
    name: 'FedEx',
    prefixes: Object.freeze(['FDX']),
    names: Object.freeze([
      'fedex',
      'fed ex',
      'federal express',
      'fedex express',
    ]),
    iata: Object.freeze(['fx']),
  }),
  Object.freeze({
    name: 'UPS',
    prefixes: Object.freeze(['UPS']),
    names: Object.freeze(['ups', 'ups airlines', 'united parcel service']),
    iata: Object.freeze(['5x']),
  }),
  Object.freeze({
    name: 'DHL',
    prefixes: Object.freeze(['DHK', 'BCS']),
    names: Object.freeze(['dhl', 'dhl air', 'dhl express']),
    iata: Object.freeze([]),
  }),
  Object.freeze({
    name: 'Turkish',
    prefixes: Object.freeze(['THY']),
    names: Object.freeze(['turkish', 'turkish airlines']),
    iata: Object.freeze(['tk']),
  }),
  Object.freeze({
    name: 'ANA',
    prefixes: Object.freeze(['ANA']),
    names: Object.freeze(['ana', 'all nippon', 'all nippon airways']),
    iata: Object.freeze(['nh']),
  }),
  Object.freeze({
    name: 'JAL',
    prefixes: Object.freeze(['JAL']),
    names: Object.freeze(['jal', 'japan airlines']),
    iata: Object.freeze(['jl']),
  }),
  Object.freeze({
    name: 'Cathay Pacific',
    prefixes: Object.freeze(['CPA']),
    names: Object.freeze(['cathay', 'cathay pacific']),
    iata: Object.freeze(['cx']),
  }),
  Object.freeze({
    name: 'Korean Air',
    prefixes: Object.freeze(['KAL']),
    names: Object.freeze(['korean', 'korean air']),
    iata: Object.freeze(['ke']),
  }),
  Object.freeze({
    name: 'SWISS',
    prefixes: Object.freeze(['SWR']),
    names: Object.freeze([
      'swiss',
      'swiss international',
      'swiss international air lines',
    ]),
    iata: Object.freeze(['lx']),
  }),
  Object.freeze({
    name: 'Iberia',
    prefixes: Object.freeze(['IBE']),
    names: Object.freeze(['iberia']),
    iata: Object.freeze(['ib']),
  }),
  Object.freeze({
    name: 'Aeromexico',
    prefixes: Object.freeze(['AMX']),
    names: Object.freeze(['aeromexico', 'aero mexico', 'aeroméxico']),
    iata: Object.freeze(['am']),
  }),
  Object.freeze({
    name: 'LATAM',
    prefixes: Object.freeze(['LAN']),
    names: Object.freeze(['latam', 'latam airlines']),
    iata: Object.freeze(['la']),
  }),
  Object.freeze({
    name: 'Virgin Atlantic',
    prefixes: Object.freeze(['VIR']),
    names: Object.freeze(['virgin atlantic']),
    iata: Object.freeze(['vs']),
  }),
  Object.freeze({
    name: 'SAS',
    prefixes: Object.freeze(['SAS']),
    names: Object.freeze(['scandinavian', 'scandinavian airlines', 'sas']),
    iata: Object.freeze(['sk']),
  }),
  Object.freeze({
    name: 'Etihad',
    prefixes: Object.freeze(['ETD']),
    names: Object.freeze(['etihad', 'etihad airways']),
    iata: Object.freeze(['ey']),
  }),
  Object.freeze({
    name: 'Hawaiian',
    prefixes: Object.freeze(['HAL']),
    names: Object.freeze(['hawaiian', 'hawaiian airlines']),
    iata: Object.freeze(['ha']),
  }),
  Object.freeze({
    name: 'Allegiant',
    prefixes: Object.freeze(['AAY']),
    names: Object.freeze(['allegiant', 'allegiant air']),
    iata: Object.freeze(['g4']),
  }),
  Object.freeze({
    name: 'Sun Country',
    prefixes: Object.freeze(['SCX']),
    names: Object.freeze(['sun country', 'sun country airlines']),
    iata: Object.freeze(['sy']),
  }),
  Object.freeze({
    name: 'WestJet',
    prefixes: Object.freeze(['WJA']),
    names: Object.freeze(['westjet', 'west jet']),
    iata: Object.freeze(['ws']),
  }),
  Object.freeze({
    name: 'Porter',
    prefixes: Object.freeze(['POE']),
    names: Object.freeze(['porter', 'porter airlines']),
    iata: Object.freeze(['pd']),
  }),
]);

/** Exact normalized lookup: name or alias -> entry. */
const _airlineByName = new Map();
/** Exact normalized lookup: 2-char IATA -> entry (only matched on standalone query). */
const _airlineByIata = new Map();
/** Exact normalized lookup: 3-char ICAO -> entry. */
const _airlineByIcao = new Map();
/** Phrase matchers sorted longest-first for natural-language queries ("all British Airways flights"). */
const _airlinePhraseMatchers = [];

for (const entry of AIRLINE_ENTRIES) {
  for (const alias of entry.names) {
    _airlineByName.set(alias, entry);
    _airlinePhraseMatchers.push({
      alias,
      entry,
      pattern: new RegExp(
        `(?:^|[^a-z0-9])${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^a-z0-9])`,
      ),
    });
  }
  for (const code of entry.iata) {
    _airlineByIata.set(code, entry);
  }
  for (const prefix of entry.prefixes) {
    _airlineByIcao.set(prefix.toLowerCase(), entry);
  }
}
_airlinePhraseMatchers.sort((a, b) => b.alias.length - a.alias.length);

/** Exported immutable name/IATA -> ICAO prefixes map for inspection and tests. */
export const AIRLINE_DESIGNATORS = Object.freeze(
  Object.fromEntries([
    ...Array.from(_airlineByName.entries(), ([key, entry]) => [
      key,
      entry.prefixes,
    ]),
    ...Array.from(_airlineByIata.entries(), ([key, entry]) => [
      key.toUpperCase(),
      entry.prefixes,
    ]),
  ]),
);

const QUERY_LEAD_NOISE =
  /^(?:(?:please|highlight|spotlight|show|find|filter|only|all|every|the|me)\s+)+/;
const QUERY_VEHICLE_TAIL =
  /(?:\s+(?:flights?|planes?|aircraft|jets?|airliners?))+$/;
const QUERY_CARRIER_TAIL =
  /(?:\s+(?:airlines?|airline|air\s+lines?|airways?))+$/;

function lookupAirlineEntry(queryText) {
  if (typeof queryText !== 'string') return null;
  const raw = queryText.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!raw) return null;

  const exactDirect =
    _airlineByName.get(raw) ||
    _airlineByIcao.get(raw) ||
    _airlineByIata.get(raw);
  if (exactDirect) return exactDirect;

  // Strip wrapper noise first while preserving carrier suffixes ("British Airways").
  const withoutVehicle = raw
    .replace(QUERY_LEAD_NOISE, '')
    .replace(QUERY_VEHICLE_TAIL, '')
    .trim();
  if (withoutVehicle) {
    const exactVehicle =
      _airlineByName.get(withoutVehicle) ||
      _airlineByIcao.get(withoutVehicle) ||
      _airlineByIata.get(withoutVehicle);
    if (exactVehicle) return exactVehicle;
  }

  // Then try stripping carrier suffixes ("Delta Air Lines" -> "delta").
  const stripped = (withoutVehicle || raw)
    .replace(QUERY_CARRIER_TAIL, '')
    .trim();
  if (stripped) {
    const exactStripped =
      _airlineByName.get(stripped) ||
      _airlineByIcao.get(stripped) ||
      _airlineByIata.get(stripped);
    if (exactStripped) return exactStripped;
  }

  // Phrase match on full names only (never 2-letter IATA codes inside sentences
  // like "planes as high as possible" or "flights near LA").
  const candidate = withoutVehicle || raw;
  for (let i = 0; i < _airlinePhraseMatchers.length; i += 1) {
    if (_airlinePhraseMatchers[i].pattern.test(candidate)) {
      return _airlinePhraseMatchers[i].entry;
    }
  }
  return null;
}

/**
 * Resolve canonical uppercase ICAO 3-letter callsign prefixes for an airline
 * name, IATA 2-letter code, ICAO 3-letter designator, or phrase like
 * `"Delta flights"`. Returns a frozen empty array when no airline matches.
 *
 * @param {string} queryText
 * @returns {readonly string[]}
 */
export function resolveAirlinePrefixes(queryText) {
  const entry = lookupAirlineEntry(queryText);
  return entry ? entry.prefixes : EMPTY_PREFIXES;
}

/**
 * Resolve the canonical human-readable airline display name (e.g. `"Delta"`,
 * `"British Airways"`), or `null` when the query does not name a known airline.
 *
 * @param {string} queryText
 * @returns {string|null}
 */
export function resolveAirlineName(queryText) {
  const entry = lookupAirlineEntry(queryText);
  return entry ? entry.name : null;
}

/* ---------------- zero-allocation ASCII string matchers ---------------- */

function toLowerAscii(code) {
  return code >= 65 && code <= 90 ? code + 32 : code;
}

/**
 * Zero-allocation leading-whitespace-skipping case-insensitive prefix test.
 * `lowerPrefix` MUST already be lowercased ASCII.
 */
function startsWithIgnoreCase(text, lowerPrefix) {
  if (typeof text !== 'string') return false;
  const pLen = lowerPrefix.length;
  if (pLen === 0) return false;
  const tLen = text.length;
  let start = 0;
  while (start < tLen && text.charCodeAt(start) <= 32) start += 1;
  if (tLen - start < pLen) return false;
  for (let i = 0; i < pLen; i += 1) {
    if (
      toLowerAscii(text.charCodeAt(start + i)) !== lowerPrefix.charCodeAt(i)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Zero-allocation case-insensitive substring test.
 * `lowerNeedle` MUST already be lowercased ASCII.
 */
function includesIgnoreCase(text, lowerNeedle) {
  if (typeof text !== 'string') return false;
  const nLen = lowerNeedle.length;
  if (nLen === 0) return false;
  const tLen = text.length;
  if (tLen < nLen) return false;
  const first = lowerNeedle.charCodeAt(0);
  const limit = tLen - nLen;
  for (let i = 0; i <= limit; i += 1) {
    if (toLowerAscii(text.charCodeAt(i)) !== first) continue;
    let j = 1;
    while (
      j < nLen &&
      toLowerAscii(text.charCodeAt(i + j)) === lowerNeedle.charCodeAt(j)
    ) {
      j += 1;
    }
    if (j === nLen) return true;
  }
  return false;
}

/**
 * Zero-allocation case-insensitive trimmed equality test.
 * `lowerTarget` MUST already be lowercased ASCII.
 */
function equalsTrimmedIgnoreCase(text, lowerTarget) {
  if (typeof text !== 'string') return false;
  const len = text.length;
  let start = 0;
  while (start < len && text.charCodeAt(start) <= 32) start += 1;
  let end = len;
  while (end > start && text.charCodeAt(end - 1) <= 32) end -= 1;
  const trimmedLen = end - start;
  if (trimmedLen !== lowerTarget.length) return false;
  for (let i = 0; i < trimmedLen; i += 1) {
    if (
      toLowerAscii(text.charCodeAt(start + i)) !== lowerTarget.charCodeAt(i)
    ) {
      return false;
    }
  }
  return true;
}

function hasInformativeCallsign(callsign) {
  if (typeof callsign !== 'string') return false;
  const len = callsign.length;
  let start = 0;
  while (start < len && callsign.charCodeAt(start) <= 32) start += 1;
  let end = len;
  while (end > start && callsign.charCodeAt(end - 1) <= 32) end -= 1;
  const count = end - start;
  if (count < 2) return false;
  // Reject all-zero or "N/A" placeholders.
  if (equalsTrimmedIgnoreCase(callsign, 'n/a')) return false;
  for (let i = start; i < end; i += 1) {
    const ch = callsign.charCodeAt(i);
    if (ch !== 48 && ch !== 45 && ch !== 95) return true; // not '0', '-', '_'
  }
  return false;
}

/* ---------------- reusable slot bitset ---------------- */

/**
 * Compact reusable slot bitset backed by a `Uint32Array`.
 * 3,000 rows fit in `Math.ceil(3000 / 32) * 4 = 376` bytes with zero
 * per-frame allocations once capacity is established.
 */
export class SpotlightBitset {
  /** @param {number} [initialCapacity=0] */
  constructor(initialCapacity = 0) {
    this._capacity = 0;
    this._words = new Uint32Array(0);
    if (initialCapacity > 0) this.ensureCapacity(initialCapacity);
  }

  /** @returns {number} Current slot capacity. */
  get capacity() {
    return this._capacity;
  }

  /** @returns {number} Backing buffer size in bytes. */
  get byteLength() {
    return this._words.byteLength;
  }

  /**
   * Ensure the bitset can address slots `[0, n)`. Only reallocates when `n`
   * exceeds current capacity; existing bits are preserved on growth.
   * @param {number} n
   */
  ensureCapacity(n) {
    const needed = Number.isFinite(n) && n > 0 ? Math.ceil(n) : 0;
    if (needed <= this._capacity) return;
    const wordCount = Math.ceil(needed / 32);
    if (wordCount > this._words.length) {
      const next = new Uint32Array(wordCount);
      if (this._words.length > 0) next.set(this._words);
      this._words = next;
    }
    this._capacity = needed;
  }

  /** Clear every bit in place with zero allocations. */
  clear() {
    this._words.fill(0);
  }

  /**
   * Mark `slot` as matched.
   * @param {number} slot
   */
  set(slot) {
    if (slot < 0 || slot >= this._capacity) return;
    this._words[slot >>> 5] |= 1 << (slot & 31);
  }

  /**
   * Clear `slot`.
   * @param {number} slot
   */
  unset(slot) {
    if (slot < 0 || slot >= this._capacity) return;
    this._words[slot >>> 5] &= ~(1 << (slot & 31));
  }

  /**
   * Zero-allocation O(1) membership test.
   * @param {number} slot
   * @returns {boolean}
   */
  has(slot) {
    if (slot < 0 || slot >= this._capacity) return false;
    return (this._words[slot >>> 5] & (1 << (slot & 31))) !== 0;
  }
}

/* ---------------- compiled zero-allocation predicates ---------------- */

const AIRCRAFT_CLASS_SYNONYMS = Object.freeze({
  heavy: Object.freeze(['widebody', 'quadjet', 'heavy']),
  heavies: Object.freeze(['widebody', 'quadjet', 'heavy']),
  super: Object.freeze(['quadjet', 'super']),
  widebody: Object.freeze(['widebody', 'quadjet']),
  widebodies: Object.freeze(['widebody', 'quadjet']),
  quadjet: Object.freeze(['quadjet']),
  quadjets: Object.freeze(['quadjet']),
  airliner: Object.freeze(['airliner']),
  helicopter: Object.freeze(['helicopter']),
  helicopters: Object.freeze(['helicopter']),
  heli: Object.freeze(['helicopter']),
  helis: Object.freeze(['helicopter']),
  helo: Object.freeze(['helicopter']),
  helos: Object.freeze(['helicopter']),
  chopper: Object.freeze(['helicopter']),
  choppers: Object.freeze(['helicopter']),
  rotorcraft: Object.freeze(['helicopter']),
  bizjet: Object.freeze(['bizjet']),
  'business jet': Object.freeze(['bizjet']),
  'business jets': Object.freeze(['bizjet']),
  'business flight': Object.freeze(['bizjet']),
  'business flights': Object.freeze(['bizjet']),
  'private jet': Object.freeze(['bizjet']),
  'private jets': Object.freeze(['bizjet']),
  'executive jet': Object.freeze(['bizjet']),
  'executive jets': Object.freeze(['bizjet']),
  'corporate jet': Object.freeze(['bizjet']),
  'corporate jets': Object.freeze(['bizjet']),
  turboprop: Object.freeze(['turboprop']),
  turboprops: Object.freeze(['turboprop']),
  light: Object.freeze(['light']),
  glider: Object.freeze(['glider']),
  gliders: Object.freeze(['glider']),
  fastjet: Object.freeze(['fastjet']),
  'fast jet': Object.freeze(['fastjet']),
  'fast jets': Object.freeze(['fastjet']),
  fighter: Object.freeze(['fastjet']),
  fighters: Object.freeze(['fastjet']),
  'fighter jet': Object.freeze(['fastjet']),
  'fighter jets': Object.freeze(['fastjet']),
  uav: Object.freeze(['uav']),
  uavs: Object.freeze(['uav']),
  drone: Object.freeze(['uav']),
  drones: Object.freeze(['uav']),
  unmanned: Object.freeze(['uav']),
  tr3b: Object.freeze(['tr3b']),
});

const FOOT_TO_M = 0.3048;

const EMERGENCY_BROADCAST_LABELS = Object.freeze({
  general: 'general emergency',
  unlawful: 'unlawful interference',
  nordo: 'radio failure',
  downed: 'downed aircraft',
  minfuel: 'minimum fuel',
  lifeguard: 'lifeguard (medical priority)',
});

function spotlightEmergencyBroadcastPhrase(status) {
  if (!status || typeof status !== 'object') return null;
  const label = EMERGENCY_BROADCAST_LABELS[status.kind];
  if (!label) return null;
  return status.source === 'squawk' && status.squawk
    ? `broadcasting squawk ${status.squawk} (${label})`
    : `ADS-B reports ${label}`;
}

/**
 * Shared field-accessor / bridge table reading any analyst manifest field
 * identically on both raw layer render records and mapped analyst records.
 *
 * @param {object} record
 * @param {string} field
 * @param {string|null} [layerId=null]
 * @returns {*}
 */
export function readSpotlightRecordField(
  record,
  field,
  layerId = null,
  refNowMs = null,
) {
  if (!record || typeof record !== 'object') return undefined;
  switch (field) {
    case 'lat':
      return record.lat ?? record.rawLat ?? record.latitude;
    case 'lon':
      return record.lon ?? record.rawLon ?? record.longitude ?? record.lng;
    case 'operator':
      return record.operator ?? record.airline;
    case 'airline':
      return record.airline ?? record.operator;
    case 'aircraftClass': {
      const explicitClass = record.aircraftClass ?? record.klass;
      if (explicitClass !== undefined && explicitClass !== null)
        return explicitClass;
      if (!isAircraftLayer(layerId)) return undefined;
      const typeCode = record.typeCode ?? record.type;
      if (typeCode || record.category != null) {
        return classifyAircraft({ ...record, typeCode });
      }
      return undefined;
    }
    case 'klass':
      return record.klass ?? record.aircraftClass;
    case 'typeCode':
      return (
        record.typeCode ?? (isAircraftLayer(layerId) ? record.type : undefined)
      );
    case 'altitudeM':
      if (record.altitudeM !== undefined) return record.altitudeM;
      if (record.onGround === true) {
        return layerId === 'military' ? (record.groundAltitudeM ?? null) : 0;
      }
      if (Number.isFinite(record.altitude)) return record.altitude;
      if (Number.isFinite(record.altitudeFt))
        return record.altitudeFt * FOOT_TO_M;
      return undefined;
    case 'speedMps':
      return record.speedMps ?? record.velocity;
    case 'verticalRateMps':
      return record.verticalRateMps ?? record.verticalRate;
    case 'heading':
      return record.heading ?? record.true_track ?? record.track;
    case 'military':
      if (typeof record.military === 'boolean') return record.military;
      if (typeof record.isMilitary === 'boolean') return record.isMilitary;
      if (layerId === 'military') return true;
      return undefined;
    case 'onGround':
      if (typeof record.onGround === 'boolean') return record.onGround;
      return isAircraftLayer(layerId) ? false : undefined;
    case 'emergency':
      if (record.emergency && typeof record.emergency === 'object') {
        return record.emergency.severity === 'emergency';
      }
      if (record.emergency !== undefined) return record.emergency;
      return isAircraftLayer(layerId) ? false : undefined;
    case 'emergencyKind':
      return (
        record.emergencyKind ??
        (record.emergency && typeof record.emergency === 'object'
          ? (record.emergency.kind ?? null)
          : undefined)
      );
    case 'emergencySource':
      return (
        record.emergencySource ??
        (record.emergency && typeof record.emergency === 'object'
          ? (record.emergency.source ?? null)
          : undefined)
      );
    case 'emergencyBroadcast':
      return (
        record.emergencyBroadcast ??
        (record.emergency && typeof record.emergency === 'object'
          ? spotlightEmergencyBroadcastPhrase(record.emergency)
          : undefined)
      );
    case 'lastContactAtMs':
      return record.lastContactAtMs ?? record.lastContactEpochMs;
    case 'routeOrigin':
      return record.routeOrigin ?? record.origin ?? record.route?.origin?.code;
    case 'routeDestination':
      return (
        record.routeDestination ??
        record.route?.destination?.code ??
        (isAircraftLayer(layerId) ? record.destination : undefined)
      );
    case 'speedKts':
      return record.speedKts ?? record.speed;
    case 'lengthM':
      // 0 is AIS for not reported.
      return record.length > 0 ? record.length : null;
    case 'courseDeg':
      return record.courseDeg ?? record.course;
    case 'shipType':
      if (record.shipType !== undefined) return namedShipType(record.shipType);
      if (record.vesselType !== undefined)
        return namedShipType(record.vesselType);
      return record.type !== undefined && record.type !== 'SEA'
        ? namedShipType(record.type)
        : undefined;
    case 'vesselCategory':
      if (typeof record.vesselCategory === 'string' && record.vesselCategory) {
        return record.vesselCategory;
      }
      return resolveVesselCategoryForRecord(record);
    case 'flag':
      if (typeof record.flag === 'string' && record.flag.trim()) {
        return record.flag;
      }
      return resolveRecordFlagIso(layerId, record);
    case 'mmsi':
      if (record.mmsi === null || record.mmsi === undefined) return undefined;
      return String(record.mmsi).trim() || null;
    case 'noradId':
      if (record.noradId === null || record.noradId === undefined)
        return undefined;
      return Number.isFinite(Number(record.noradId))
        ? String(Math.trunc(Number(record.noradId)))
        : String(record.noradId).trim() || null;
    case 'magnitude':
      return record.magnitude ?? record.mag;
    case 'mag':
      return record.mag ?? record.magnitude;
    case 'timeMs':
      return record.timeMs ?? record.time;
    case 'frp':
      return record.frp ?? record.frpMw;
    case 'acqTime':
      if (record.acqTime !== undefined) return record.acqTime;
      return Number.isFinite(record.acqMs) && record.acqMs > 0
        ? record.acqMs
        : null;
    case 'ageHours': {
      if (Number.isFinite(record.ageHours)) return record.ageHours;
      const ts =
        layerId === 'local-firms'
          ? readSpotlightRecordField(record, 'acqTime', layerId)
          : layerId === 'earthquakes'
            ? readSpotlightRecordField(record, 'timeMs', layerId)
            : (record.timeMs ??
              record.time ??
              record.acqTime ??
              (Number.isFinite(record.acqMs) && record.acqMs > 0
                ? record.acqMs
                : null) ??
              record.lastContactAtMs ??
              record.timestamp);
      if (!Number.isFinite(ts)) return null;
      const ref = Number.isFinite(refNowMs) ? refNowMs : Date.now();
      return Math.round(((ref - ts) / 3_600_000) * 10) / 10;
    }
    case 'satellite': {
      const sat =
        typeof record.satellite === 'string' ? record.satellite.trim() : '';
      if (sat) return sat;
      const sensor =
        typeof record.sensor === 'string' ? record.sensor.trim() : '';
      return sensor || undefined;
    }
    default:
      return record[field];
  }
}

/** A ship type as its feed sends it, or null for a code that names no type. */
function namedShipType(type) {
  if (type === undefined || type === null) return type;
  return normalizeVesselType(type) ? type : null;
}

/**
 * Whether a ship type passes a text filter. Live feeds send AIS codes ("80")
 * and people ask for "tankers", so a code matches as itself and in words.
 * @param {string|number|null|undefined} type
 * @param {string} op `eq`, `neq` or `contains`.
 * @param {string[]} lowerValues Lowercase values, any of which may match.
 */
export function matchesShipType(type, op, lowerValues) {
  if (type === null || type === undefined) return false;
  const raw = typeof type === 'string' ? type : String(type);
  const words = normalizeVesselType(raw);
  const matches =
    op === 'contains' ? includesIgnoreCase : equalsTrimmedIgnoreCase;
  for (const value of lowerValues) {
    if (matches(raw, value) || matches(words, value)) return op !== 'neq';
  }
  return op === 'neq';
}

function readRecordField(record, field, layerId = null, refNowMs = null) {
  return readSpotlightRecordField(record, field, layerId, refNowMs);
}

/** Canonical aircraft class / category values accepted by semantic filters. */
export const ALLOWED_AIRCRAFT_CLASS_VALUES = Object.freeze([
  ...new Set([...AIRCRAFT_CATEGORIES, ...Object.keys(AIRCRAFT_CLASS_LABELS)]),
]);

/**
 * Resolve an aircraft class, category, or synonym to canonical target class
 * ids, or `null` when unrecognized.
 * @param {string} value
 * @returns {readonly string[]|null}
 */
export function canonicalAircraftClassTargets(value) {
  if (typeof value !== 'string') return null;
  const norm = value.trim().toLowerCase();
  if (!norm) return null;
  return classTargetsFor(norm);
}

/** Canonical satellite class ids accepted by semantic filters. */
export const ALLOWED_SATELLITE_CLASS_VALUES = Object.freeze([
  'stations',
  'imaging',
  'telecom',
  'starlink',
  'probes',
  'debris',
  'classified',
]);

const SATELLITE_CLASS_ALIASES = Object.freeze({
  stations: 'stations',
  station: 'stations',
  imaging: 'imaging',
  nav: 'nav',
  navigation: 'nav',
  gnss: 'nav',
  telecom: 'telecom',
  starlink: 'starlink',
  probes: 'probes',
  probe: 'probes',
  debris: 'debris',
  classified: 'classified',
});

/** Display subtype tokens still allowed for `satelliteClass contains ...`. */
export const SATELLITE_CLASS_SUBTYPE_TOKENS = Object.freeze(
  new Set([
    'nav',
    'gps',
    'glonass',
    'galileo',
    'beidou',
    'oneweb',
    'kuiper',
    'qianfan',
    'iridium',
    'spire',
    'noaa',
    'goes',
    'iss',
    'tiangong',
    'geo',
    'visual',
    'comms',
    'station',
  ]),
);

/**
 * Canonicalize a satellite class value (or `'STATIONS · ISS'` display label
 * prefix), or return `null` when unrecognized.
 * @param {string} value
 * @returns {string|null}
 */
export function canonicalSatelliteClass(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return null;
  const sep = trimmed.indexOf('·');
  const head = (sep >= 0 ? trimmed.slice(0, sep) : trimmed).trim();
  return Object.hasOwn(SATELLITE_CLASS_ALIASES, head)
    ? SATELLITE_CLASS_ALIASES[head]
    : null;
}

/**
 * Test whether a satellite record (raw catalog or analyst shape) belongs to
 * canonical `targetClass`.
 * @param {object} record
 * @param {string} targetClass
 * @returns {boolean}
 */
export function matchesSatelliteClass(record, targetClass) {
  if (!record || typeof record !== 'object' || !targetClass) return false;
  const raw = record.satelliteClass;
  if (typeof raw !== 'string' || !raw.trim()) return false;
  return canonicalSatelliteClass(raw) === targetClass;
}

/**
 * Match an operator/airline filter against a record, folding in canonical
 * airline ICAO callsign prefixes on aircraft layers so analyst counts and live
 * Spotlight stay 1:1.
 *
 * @param {string|null} layerId
 * @param {object} record
 * @param {'eq'|'neq'|'contains'} op
 * @param {string} rawVal
 * @returns {boolean}
 */
export function matchesSpotlightOperator(layerId, record, op, rawVal) {
  if (typeof rawVal !== 'string') return false;
  const trimmed = rawVal.trim();
  if (!trimmed) return false;
  const lowerVal = trimmed.toLowerCase();
  const aircraft = isAircraftLayer(layerId);
  const airlinePrefixes = aircraft
    ? resolveAirlinePrefixes(trimmed).map((p) => p.toLowerCase())
    : [];
  const canonical = aircraft ? resolveAirlineName(trimmed) : null;
  const lowerCanonical =
    canonical && canonical.toLowerCase() !== lowerVal
      ? canonical.toLowerCase()
      : null;

  const got = readSpotlightRecordField(record, 'operator', layerId);
  let matched = false;
  if (typeof got === 'string' && got.trim()) {
    if (op === 'contains') {
      matched =
        includesIgnoreCase(got, lowerVal) ||
        Boolean(lowerCanonical && includesIgnoreCase(got, lowerCanonical));
    } else {
      matched =
        equalsTrimmedIgnoreCase(got, lowerVal) ||
        Boolean(lowerCanonical && equalsTrimmedIgnoreCase(got, lowerCanonical));
    }
  }
  if (!matched && airlinePrefixes.length > 0) {
    matched = matchesAnyPrefix(record.callsign, airlinePrefixes);
  }
  if (op === 'neq') {
    // Missing operator and non-matching callsign is still not equal if a
    // record carries either an operator or a callsign; rows with neither stay
    // excluded for aircraft unless callsign is present.
    if (
      (got === null || got === undefined || got === '') &&
      !(typeof record.callsign === 'string' && record.callsign.trim())
    ) {
      return false;
    }
    return !matched;
  }
  return matched;
}

function matchesAnyPrefix(text, lowerPrefixes) {
  if (typeof text !== 'string' || !lowerPrefixes.length) return false;
  for (let i = 0; i < lowerPrefixes.length; i += 1) {
    if (startsWithIgnoreCase(text, lowerPrefixes[i])) return true;
  }
  return false;
}

// Expand the Flights category once when compiling the predicate.
function classTargetsFor(name) {
  if (AIRCRAFT_CATEGORIES.includes(name))
    return Object.keys(AIRCRAFT_CLASS_LABELS).filter(
      (klass) => aircraftCategory(klass) === name,
    );
  if (Object.hasOwn(AIRCRAFT_CLASS_SYNONYMS, name))
    return AIRCRAFT_CLASS_SYNONYMS[name];
  return Object.hasOwn(AIRCRAFT_CLASS_LABELS, name) ? [name] : null;
}

/**
 * The aircraft class or Flights category a spotlight's `aircraftClass` names,
 * lower-cased (`'helicopters'`, `'heavy'`, `'bizjet'`), or null when the
 * predicate would only compare it as free text.
 * @param {unknown} name
 * @returns {string|null}
 */
export function canonicalSpotlightAircraftClass(name) {
  if (typeof name !== 'string') return null;
  const lower = name.trim().toLowerCase();
  return classTargetsFor(lower) ? lower : null;
}

function matchesClass(layerId, record, targetClasses) {
  const klass = readRecordField(record, 'aircraftClass', layerId);
  if (typeof klass !== 'string') return false;
  for (let i = 0; i < targetClasses.length; i += 1) {
    if (equalsTrimmedIgnoreCase(klass, targetClasses[i])) return true;
  }
  return false;
}

/* ---------------- maritime flag, vessel category & region matchers ---------------- */

/** Supported semantic spotlight modes. */
export const SPOTLIGHT_MODES = Object.freeze([
  'spotlight',
  'isolate',
  'exclude',
]);

/**
 * Canonical spotlight match highlight color matching GEV's global `--ui-good`
 * palette token (`#3bff7a`). Visually unmistakable from normal semantic colors
 * and clearly distinct from clicked/tracked cyan (`#39d0ff`).
 */
export const SPOTLIGHT_MATCH_COLOR_CSS = '#3bff7a';

/** Frozen normalized RGBA tuple `[r, g, b, 1]` for GPU icon/dot/disc tinting. */
export const SPOTLIGHT_MATCH_RGBA = Object.freeze([
  59 / 255,
  255 / 255,
  122 / 255,
  1,
]);

/** Subtle scale lift applied to spotlight-highlighted icons in `spotlight` mode. */
export const SPOTLIGHT_MATCH_SCALE_FACTOR = 1.12;

const LAYER_ALIASES = Object.freeze({
  vessels: ['ais-live-vessels'],
  'ais-live-vessels': ['vessels'],
  firms: ['local-firms'],
  'local-firms': ['firms'],
});

const CANONICAL_LAYER_NAMES = Object.freeze({
  fires: 'firms',
  'active-fires': 'firms',
  wildfires: 'firms',
});

function canonicalizeSpotlightLayerId(layerId) {
  if (typeof layerId !== 'string') return '';
  const trimmed = layerId.trim();
  if (!trimmed) return '';
  return CANONICAL_LAYER_NAMES[trimmed.toLowerCase()] ?? trimmed;
}

function layerAliasesOf(layerId) {
  return typeof layerId === 'string' ? (LAYER_ALIASES[layerId] ?? null) : null;
}

function normalizeLayerList(input) {
  if (!input) return [];
  const raw = Array.isArray(input) ? input : [input];
  const out = [];
  for (let i = 0; i < raw.length; i += 1) {
    const id = canonicalizeSpotlightLayerId(raw[i]);
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

function buildTargetLayerSet(layers) {
  if (!layers || layers.length === 0) return null;
  const set = new Set();
  for (let i = 0; i < layers.length; i += 1) {
    const id = canonicalizeSpotlightLayerId(layers[i]);
    if (!id) continue;
    set.add(id);
    const aliases = layerAliasesOf(id);
    if (aliases) {
      for (let j = 0; j < aliases.length; j += 1) set.add(aliases[j]);
    }
  }
  return set.size > 0 ? set : null;
}

function normalizeSpotlightMode(mode, hasExplicitLayers) {
  const raw = typeof mode === 'string' ? mode.trim().toLowerCase() : '';
  if (raw === 'isolate' || raw === 'exclude') {
    // Safety invariant: hiding non-matches or matches requires explicit target layers.
    return hasExplicitLayers ? raw : 'spotlight';
  }
  return 'spotlight';
}

const COUNTRY_DEMONYM_TO_ISO = Object.freeze({
  russian: 'RU',
  russia: 'RU',
  'russian federation': 'RU',
  chinese: 'CN',
  china: 'CN',
  prc: 'CN',
  iranian: 'IR',
  iran: 'IR',
  american: 'US',
  usa: 'US',
  'united states': 'US',
  us: 'US',
  british: 'GB',
  uk: 'GB',
  'united kingdom': 'GB',
  panamanian: 'PA',
  panama: 'PA',
  liberian: 'LR',
  liberia: 'LR',
  marshallese: 'MH',
  'marshall islands': 'MH',
  singaporean: 'SG',
  singapore: 'SG',
  maltese: 'MT',
  malta: 'MT',
  bahamian: 'BS',
  bahamas: 'BS',
  greek: 'GR',
  greece: 'GR',
  norwegian: 'NO',
  norway: 'NO',
  japanese: 'JP',
  japan: 'JP',
  korean: 'KR',
  'south korean': 'KR',
  'south korea': 'KR',
  'north korean': 'KP',
  'north korea': 'KP',
  turkish: 'TR',
  turkey: 'TR',
  german: 'DE',
  germany: 'DE',
  french: 'FR',
  france: 'FR',
  italian: 'IT',
  italy: 'IT',
  spanish: 'ES',
  spain: 'ES',
  dutch: 'NL',
  netherlands: 'NL',
  danish: 'DK',
  denmark: 'DK',
  swedish: 'SE',
  sweden: 'SE',
  finnish: 'FI',
  finland: 'FI',
  polish: 'PL',
  poland: 'PL',
  ukrainian: 'UA',
  ukraine: 'UA',
  israeli: 'IL',
  israel: 'IL',
  saudi: 'SA',
  'saudi arabia': 'SA',
  emirati: 'AE',
  uae: 'AE',
  'united arab emirates': 'AE',
  indian: 'IN',
  india: 'IN',
  australian: 'AU',
  australia: 'AU',
  canadian: 'CA',
  canada: 'CA',
  brazilian: 'BR',
  brazil: 'BR',
  cypriot: 'CY',
  cyprus: 'CY',
  'hong kong': 'HK',
  taiwanese: 'TW',
  taiwan: 'TW',
  vietnamese: 'VN',
  vietnam: 'VN',
  indonesian: 'ID',
  indonesia: 'ID',
  mexican: 'MX',
  mexico: 'MX',
  estonian: 'EE',
  estonia: 'EE',
  latvian: 'LV',
  latvia: 'LV',
  lithuanian: 'LT',
  lithuania: 'LT',
  belgian: 'BE',
  belgium: 'BE',
  portuguese: 'PT',
  portugal: 'PT',
  irish: 'IE',
  ireland: 'IE',
  swiss: 'CH',
  switzerland: 'CH',
  egyptian: 'EG',
  egypt: 'EG',
  qatari: 'QA',
  qatar: 'QA',
  kuwaiti: 'KW',
  kuwait: 'KW',
  omani: 'OM',
  oman: 'OM',
  bahraini: 'BH',
  bahrain: 'BH',
  yemeni: 'YE',
  yemen: 'YE',
  syrian: 'SY',
  syria: 'SY',
  venezuelan: 'VE',
  venezuela: 'VE',
  antiguan: 'AG',
  'antigua and barbuda': 'AG',
  belizean: 'BZ',
  belize: 'BZ',
  palauan: 'PW',
  palau: 'PW',
  gabonese: 'GA',
  gabon: 'GA',
  cameroonian: 'CM',
  cameroon: 'CM',
  tanzanian: 'TZ',
  tanzania: 'TZ',
  comorian: 'KM',
  comoros: 'KM',
  cook: 'CK',
  'cook islands': 'CK',
  bermudian: 'BM',
  bermuda: 'BM',
  cayman: 'KY',
  'cayman islands': 'KY',
  'isle of man': 'IM',
  gibraltar: 'GI',
});

/** Compact ITU-R M.585 MID -> ISO 3166-1 alpha-2 table indexed directly by MID (0..999). */
const MID_CODE_LIST = [''];
const MID_CODE_INDEX = new Map();
const MMSI_MID_TO_IDX = new Uint8Array(1000);

function registerMids(iso, mids) {
  let idx = MID_CODE_INDEX.get(iso);
  if (idx === undefined) {
    idx = MID_CODE_LIST.length;
    MID_CODE_LIST.push(iso);
    MID_CODE_INDEX.set(iso, idx);
  }
  for (let i = 0; i < mids.length; i += 1) {
    const mid = mids[i];
    if (mid >= 200 && mid <= 799) MMSI_MID_TO_IDX[mid] = idx;
  }
}

registerMids('RU', [273]);
registerMids('CN', [412, 413, 414]);
registerMids('IR', [422]);
registerMids('US', [303, 338, 366, 367, 368, 369]);
registerMids('GB', [232, 233, 234, 235]);
registerMids(
  'PA',
  [351, 352, 353, 354, 355, 356, 357, 370, 371, 372, 373, 374],
);
registerMids('LR', [636, 637]);
registerMids('MH', [538]);
registerMids('SG', [563, 564, 565, 566]);
registerMids('MT', [215, 229, 248, 249, 256]);
registerMids('BS', [308, 309, 311]);
registerMids('GR', [237, 239, 240, 241]);
registerMids('NO', [257, 258, 259]);
registerMids('JP', [431, 432]);
registerMids('KR', [440, 441]);
registerMids('KP', [445]);
registerMids('TR', [271]);
registerMids('DE', [211, 218]);
registerMids('FR', [226, 227, 228]);
registerMids('IT', [247]);
registerMids('ES', [224, 225]);
registerMids('NL', [244, 245, 246]);
registerMids('DK', [219, 220]);
registerMids('SE', [265, 266]);
registerMids('FI', [230]);
registerMids('PL', [261]);
registerMids('UA', [272]);
registerMids('IL', [428]);
registerMids('SA', [403]);
registerMids('AE', [470, 471]);
registerMids('IN', [419]);
registerMids('AU', [503]);
registerMids('CA', [316]);
registerMids('BR', [710]);
registerMids('CY', [209, 210, 212]);
registerMids('HK', [477]);
registerMids('TW', [416]);
registerMids('VN', [574]);
registerMids('ID', [525]);
registerMids('MX', [345]);
registerMids('EE', [276]);
registerMids('LV', [275]);
registerMids('LT', [277]);
registerMids('BE', [205]);
registerMids('PT', [255, 263]);
registerMids('IE', [250]);
registerMids('CH', [269]);
registerMids('EG', [622]);
registerMids('QA', [466]);
registerMids('KW', [447]);
registerMids('OM', [461]);
registerMids('BH', [408]);
registerMids('YE', [473, 475]);
registerMids('SY', [468]);
registerMids('VE', [775]);
registerMids('AG', [304, 305]);
registerMids('BZ', [312]);
registerMids('PW', [511]);
registerMids('GA', [626]);
registerMids('CM', [613]);
registerMids('TZ', [674, 677]);
registerMids('KM', [616]);
registerMids('CK', [518]);
registerMids('BM', [310]);
registerMids('KY', [319]);
registerMids('GI', [236]);
// The other countries' digits, as `<ISO><MID>`. 306 is shared by Bonaire,
// Curaçao and Sint Maarten, so it names none.
for (const entry of `
AL201 AD202 AT203 PT204 BY206 BG207 VA208 GE213 MD214 AM216 FO231 HR238
MA242 HU243 IS251 LI252 LU253 MC254 ME262 RO264 SK267 SM268 CZ270 MK274
SI278 RS279 AI301 AW307 BB314 CR321 CU323 DM325 DO327 GP329 GD330 GL331
GT332 HN334 HT336 JM339 KN341 LC343 MQ347 MS348 NI350 PR358 SV359 PM361
TT362 TC364 VC375 VC376 VC377 VG378 VI379 AF401 BD405 BT410 LK417 AZ423
IQ425 TM434 KZ436 UZ437 JO438 PS443 LB450 KG451 MO453 MV455 MN457 NP459
PK463 TJ472 BA478 MM506 BN508 FM510 NZ512 KH514 KH515 CX516 FJ520 CC523
KI529 LA531 MY533 MP536 NC540 NU542 NR544 PF546 PH548 TL550 PG553 PN555
SB557 AS559 WS561 TH567 TO570 TV572 VU576 VU577 WF578 ZA601 AO603 DZ605
SH608 BI609 BJ610 BW611 CF612 CG615 CV617 CI619 KM620 DJ621 ET624 ER625
GH627 GM629 GW630 GQ631 GN632 BF633 KE634 SS638 LY642 LS644 MU645 MG647
ML649 MZ650 MR654 MW655 NE656 NG657 NA659 RE660 RW661 SD662 SN663 SC664
SH665 SO666 SL667 ST668 SZ669 TD670 TG671 TN672 UG675 CD676 ZM678 ZW679
AR701 BO720 CL725 CO730 EC735 FK740 GF745 GY750 PY755 PE760 SR765 UY770
TF501 TF607 TF618 TF635
`
  .trim()
  .split(/\s+/))
  registerMids(entry.slice(0, 2), [Number(entry.slice(2))]);

/** Every country an MMSI can name (ISO 3166-1 alpha-2), sorted. */
export const MMSI_COUNTRY_CODES = Object.freeze(MID_CODE_LIST.slice(1).sort());

/**
 * Resolve a country name, demonym (e.g. "Russian"), or 2-letter ISO code into
 * an uppercase ISO 3166-1 alpha-2 code, or null when unrecognized.
 */
export function resolveSpotlightCountryCode(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (Object.hasOwn(COUNTRY_DEMONYM_TO_ISO, lower)) {
    return COUNTRY_DEMONYM_TO_ISO[lower];
  }
  if (trimmed.length === 2 && /^[a-zA-Z]{2}$/.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  return countryCodeForName(trimmed);
}

/**
 * Zero-allocation ISO 3166-1 alpha-2 country lookup from a 9-digit vessel MMSI
 * (ITU-R M.585 MID in digits 0..2).
 */
export function countryCodeForMmsi(mmsi) {
  if (typeof mmsi === 'number') {
    if (!Number.isInteger(mmsi) || mmsi < 200_000_000 || mmsi >= 800_000_000) {
      return null;
    }
    const mid = Math.floor(mmsi / 1_000_000);
    const idx = MMSI_MID_TO_IDX[mid];
    return idx ? MID_CODE_LIST[idx] : null;
  }
  if (typeof mmsi !== 'string') return null;
  const len = mmsi.length;
  let start = 0;
  while (start < len && mmsi.charCodeAt(start) <= 32) start += 1;
  let end = len;
  while (end > start && mmsi.charCodeAt(end - 1) <= 32) end -= 1;
  if (end - start !== 9) return null;
  for (let i = start; i < end; i += 1) {
    const ch = mmsi.charCodeAt(i);
    if (ch < 48 || ch > 57) return null;
  }
  const d0 = mmsi.charCodeAt(start) - 48;
  const d1 = mmsi.charCodeAt(start + 1) - 48;
  const d2 = mmsi.charCodeAt(start + 2) - 48;
  if (d0 < 2 || d0 > 7) return null;
  const mid = d0 * 100 + d1 * 10 + d2;
  const idx = MMSI_MID_TO_IDX[mid];
  return idx ? MID_CODE_LIST[idx] : null;
}

const VESSEL_CATEGORY_ALIASES = Object.freeze({
  tanker: 'tankers',
  tankers: 'tankers',
  cargo: 'cargo',
  container: 'cargo',
  containers: 'cargo',
  bulk: 'cargo',
  freighter: 'cargo',
  freighters: 'cargo',
  passenger: 'passenger',
  passengers: 'passenger',
  ferry: 'passenger',
  ferries: 'passenger',
  cruise: 'passenger',
  fishing: 'fishing',
  trawler: 'fishing',
  trawlers: 'fishing',
  service: 'service',
  tug: 'service',
  tugs: 'service',
  leisure: 'leisure',
  yacht: 'leisure',
  yachts: 'leisure',
  sailing: 'leisure',
  pleasure: 'leisure',
  other: 'other',
  // The part of `other` that reports no type at all.
  unspecified: 'unspecified',
  unknown: 'unspecified',
  military: 'military',
  naval: 'military',
  navy: 'military',
  warship: 'military',
  warships: 'military',
  patrol: 'military',
  'coast guard': 'military',
});

/**
 * The vessel category a spotlight's `vesselCategory` names (`'tanker'` and
 * `'tankers'` are both `'tankers'`), or null when it names none.
 * @param {unknown} name
 * @returns {string|null}
 */
export function canonicalSpotlightVesselCategory(name) {
  if (typeof name !== 'string') return null;
  const lower = name.trim().toLowerCase();
  return Object.hasOwn(VESSEL_CATEGORY_ALIASES, lower)
    ? VESSEL_CATEGORY_ALIASES[lower]
    : null;
}

/**
 * The satellite class a spotlight's `satelliteClass` names (one of
 * SATELLITE_CLASS_IDS, such as `'starlink'`), or null.
 * @param {unknown} name
 * @returns {string|null}
 */
export function canonicalSpotlightSatelliteClass(name) {
  if (typeof name !== 'string') return null;
  const lower = name.trim().toLowerCase();
  return SATELLITE_CLASS_IDS.includes(lower) ? lower : null;
}

/** Canonical vessel categories accepted by semantic filters. */
export const ALLOWED_VESSEL_CATEGORY_VALUES = Object.freeze([
  'tankers',
  'cargo',
  'passenger',
  'fishing',
  'service',
  'leisure',
  'military',
  'other',
  'unspecified',
]);

/**
 * Canonicalize a vessel category or synonym (e.g. "tanker" -> "tankers",
 * "warship" -> "military"), or return `null` when unrecognized.
 * @param {string} value
 * @returns {string|null}
 */
export function canonicalVesselCategory(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim().toLowerCase();
  if (!raw) return null;
  return Object.hasOwn(VESSEL_CATEGORY_ALIASES, raw)
    ? VESSEL_CATEGORY_ALIASES[raw]
    : null;
}
const _vesselCatScratch = {
  type: undefined,
  typeBroad: undefined,
  virtual: false,
  sarAircraft: false,
  altitudeM: undefined,
  mmsi: undefined,
  destination: undefined,
};

/**
 * Derive the canonical vessel category (`'military'` or a `VESSEL_CATEGORIES`
 * key) from either a raw render record or an analyst vessel record.
 * @param {object|null|undefined} record
 * @returns {string|null}
 */
export function resolveVesselCategoryForRecord(record) {
  if (!record || typeof record !== 'object') return null;
  if (typeof record.vesselCategory === 'string' && record.vesselCategory) {
    return canonicalVesselCategory(record.vesselCategory);
  }
  const resolvedType =
    record.shipType ??
    record.vesselType ??
    (record.type && record.type !== 'SEA' ? record.type : record.klass);
  if (
    resolvedType !== undefined &&
    resolvedType !== null &&
    resolvedType !== ''
  ) {
    if (vesselKind(resolvedType) === 'military') return 'military';
  }
  if (record.typeBroad && vesselKind(record.typeBroad) === 'military') {
    return 'military';
  }
  if (record.type !== undefined && record.type !== 'SEA') {
    return vesselCategory(record);
  }
  if (
    resolvedType !== undefined ||
    record.typeBroad !== undefined ||
    record.virtual === true ||
    record.sarAircraft === true ||
    Number.isFinite(record.altitudeM) ||
    record.mmsi !== undefined
  ) {
    _vesselCatScratch.type = resolvedType;
    _vesselCatScratch.typeBroad = record.typeBroad;
    _vesselCatScratch.virtual = Boolean(record.virtual);
    _vesselCatScratch.sarAircraft = Boolean(record.sarAircraft);
    _vesselCatScratch.altitudeM = record.altitudeM;
    _vesselCatScratch.mmsi = record.mmsi;
    _vesselCatScratch.destination = record.destination;
    return vesselCategory(_vesselCatScratch);
  }
  return null;
}

export function matchesVesselCategory(record, targetCat) {
  if (!record || typeof record !== 'object' || !targetCat) return false;
  if (
    targetCat !== 'unspecified' &&
    typeof record.vesselCategory === 'string' &&
    record.vesselCategory
  ) {
    return canonicalVesselCategory(record.vesselCategory) === targetCat;
  }
  const resolvedType =
    record.shipType ??
    record.vesselType ??
    (record.type && record.type !== 'SEA' ? record.type : record.klass);
  if (targetCat === 'unspecified')
    return (
      hasNoVesselType({ type: resolvedType, typeBroad: record.typeBroad }) &&
      isVessel(record)
    );
  if (targetCat === 'military') {
    if (vesselKind(resolvedType) === 'military') return true;
    if (record.typeBroad && vesselKind(record.typeBroad) === 'military') {
      return true;
    }
    return false;
  }
  if (record.type !== undefined && record.type !== 'SEA') {
    return vesselCategory(record) === targetCat;
  }
  _vesselCatScratch.type = resolvedType;
  _vesselCatScratch.typeBroad = record.typeBroad;
  _vesselCatScratch.virtual = Boolean(record.virtual);
  _vesselCatScratch.sarAircraft = Boolean(record.sarAircraft);
  _vesselCatScratch.altitudeM = record.altitudeM;
  _vesselCatScratch.mmsi = record.mmsi;
  _vesselCatScratch.destination = record.destination;
  return vesselCategory(_vesselCatScratch) === targetCat;
}

/**
 * Resolve a record's canonical uppercase ISO 3166-1 alpha-2 country/flag code,
 * checking explicit flag/country fields, vessel MMSI MID, and aircraft ICAO24.
 * @param {string|null} layerId
 * @param {object|null|undefined} record
 * @returns {string|null}
 */
export function resolveRecordFlagIso(layerId, record) {
  if (!record || typeof record !== 'object') return null;
  const fields = [
    record.flagCode,
    record.countryCode,
    record.flag,
    record.flagCountry,
    record.country,
    record.originCountry,
  ];
  for (let i = 0; i < fields.length; i += 1) {
    const val = fields[i];
    if (typeof val !== 'string' || !val.trim()) continue;
    const resolved = resolveSpotlightCountryCode(val);
    if (resolved) return resolved;
  }
  if (record.mmsi !== undefined && record.mmsi !== null) {
    const fromMmsi = countryCodeForMmsi(record.mmsi);
    if (fromMmsi) return fromMmsi;
  }
  if (isAircraftLayer(layerId)) {
    const fromIcao = aircraftCountryCode(record);
    if (fromIcao) return fromIcao;
  }
  return null;
}

export function matchesSpotlightClass(layerId, record, targetClasses) {
  return matchesClass(layerId, record, targetClasses);
}

export function matchesFlag(layerId, record, targetIso, lowerRawFlag) {
  // 1) Explicit flag/country fields on vessel or aircraft records
  const fields = [
    record.flagCode,
    record.countryCode,
    record.flag,
    record.flagCountry,
    record.country,
    record.originCountry,
  ];
  for (let i = 0; i < fields.length; i += 1) {
    const val = fields[i];
    if (typeof val !== 'string' || !val) continue;
    if (targetIso && equalsTrimmedIgnoreCase(val, targetIso.toLowerCase())) {
      return true;
    }
    if (lowerRawFlag && equalsTrimmedIgnoreCase(val, lowerRawFlag)) {
      return true;
    }
    if (targetIso) {
      const resolved = resolveSpotlightCountryCode(val);
      if (resolved === targetIso) return true;
    }
  }
  if (!targetIso) return false;
  // 2) Vessel MMSI MID lookup (zero allocation)
  if (
    record.mmsi !== undefined &&
    record.mmsi !== null &&
    countryCodeForMmsi(record.mmsi) === targetIso
  ) {
    return true;
  }
  // 3) Aircraft ICAO24 allocation / originCountry lookup
  if (isAircraftLayer(layerId) && aircraftCountryCode(record) === targetIso) {
    return true;
  }
  return false;
}

/* ---------------- compiled spatial region matcher (zero alloc per test) ---------------- */

const DEG_TO_RAD = Math.PI / 180;
const EARTH_RADIUS_KM = 6371.0088;

function unwrapLonNear(lon, refLon) {
  let u = lon;
  while (u - refLon > 180) u -= 360;
  while (u - refLon < -180) u += 360;
  return u;
}

function compileRing(ring, anchorLon = null) {
  if (!Array.isArray(ring) || ring.length < 3) return null;
  const n = ring.length;
  const coords = new Float64Array(n * 2);
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let valid = 0;
  let prevLon = Number.isFinite(anchorLon) ? anchorLon : null;
  for (let i = 0; i < n; i += 1) {
    const pt = ring[i];
    if (!Array.isArray(pt) || pt.length < 2) continue;
    const rawLon = Number(pt[0]);
    const lat = Number(pt[1]);
    if (!Number.isFinite(rawLon) || !Number.isFinite(lat)) continue;
    const lon = prevLon === null ? rawLon : unwrapLonNear(rawLon, prevLon);
    prevLon = lon;
    coords[valid * 2] = lon;
    coords[valid * 2 + 1] = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    valid += 1;
  }
  if (valid < 3) return null;
  return {
    coords: valid === n ? coords : coords.subarray(0, valid * 2),
    count: valid,
    minLon,
    maxLon,
    minLat,
    maxLat,
  };
}

function pointInRingSingle(lon, lat, ring) {
  if (
    lat < ring.minLat ||
    lat > ring.maxLat ||
    lon < ring.minLon ||
    lon > ring.maxLon
  ) {
    return false;
  }
  const c = ring.coords;
  const n = ring.count;
  let inside = false;
  let xj = c[(n - 1) * 2];
  let yj = c[(n - 1) * 2 + 1];
  for (let i = 0; i < n; i += 1) {
    const xi = c[i * 2];
    const yi = c[i * 2 + 1];
    if (
      yi > lat !== yj > lat &&
      lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi
    ) {
      inside = !inside;
    }
    xj = xi;
    yj = yi;
  }
  return inside;
}

function pointInRing(lon, lat, ring) {
  if (lat < ring.minLat || lat > ring.maxLat) return false;
  return (
    pointInRingSingle(lon, lat, ring) ||
    pointInRingSingle(lon + 360, lat, ring) ||
    pointInRingSingle(lon - 360, lat, ring)
  );
}

function normalizePolygonsInput(raw) {
  if (!raw) return [];
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    if (raw.type === 'Polygon' && Array.isArray(raw.coordinates)) {
      return [raw.coordinates];
    }
    if (raw.type === 'MultiPolygon' && Array.isArray(raw.coordinates)) {
      return raw.coordinates;
    }
    return [];
  }
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const first = raw[0];
  if (!Array.isArray(first) || first.length === 0) return [];
  // Single ring: [[lon, lat], ...]
  if (typeof first[0] === 'number') return [[raw]];
  // Single polygon (array of rings): [[[lon, lat], ...], ...]
  if (Array.isArray(first[0]) && typeof first[0][0] === 'number') return [raw];
  // MultiPolygon: [[[[lon, lat], ...]], ...]
  return raw;
}

function compileSpotlightRegion(region) {
  if (!region || typeof region !== 'object') return null;

  // 1) Polygons (with holes, unwrapped continuously across the antimeridian)
  const rawPolys = normalizePolygonsInput(region.polygons ?? region.geometry);
  const compiledPolys = [];
  for (let p = 0; p < rawPolys.length; p += 1) {
    const poly = rawPolys[p];
    if (!Array.isArray(poly) || poly.length === 0) continue;
    const outer = compileRing(poly[0]);
    if (!outer) continue;
    const outerAnchorLon = (outer.minLon + outer.maxLon) / 2;
    const holes = [];
    for (let h = 1; h < poly.length; h += 1) {
      const hole = compileRing(poly[h], outerAnchorLon);
      if (hole) holes.push(hole);
    }
    compiledPolys.push({ outer, holes });
  }

  // 2) Bbox [west, south, east, north] (antimeridian-safe)
  let bbox = null;
  if (Array.isArray(region.bbox) && region.bbox.length === 4) {
    const west = Number(region.bbox[0]);
    const south = Number(region.bbox[1]);
    const east = Number(region.bbox[2]);
    const north = Number(region.bbox[3]);
    if (
      Number.isFinite(west) &&
      Number.isFinite(south) &&
      Number.isFinite(east) &&
      Number.isFinite(north) &&
      north >= south
    ) {
      bbox = { west, south, east, north, crossesDateline: west > east };
    }
  }

  // 3) Center + radiusKm (or radiusM)
  let circle = null;
  const center = region.center;
  const radiusKm = Number.isFinite(Number(region.radiusKm))
    ? Number(region.radiusKm)
    : Number.isFinite(Number(region.radiusM))
      ? Number(region.radiusM) / 1000
      : null;
  if (
    center &&
    typeof center === 'object' &&
    Number.isFinite(Number(center.lat)) &&
    Number.isFinite(Number(center.lon)) &&
    radiusKm !== null &&
    radiusKm > 0
  ) {
    const lat = Number(center.lat);
    const lon = Number(center.lon);
    const latRad = lat * DEG_TO_RAD;
    const cosLat = Math.cos(latRad);
    const latSpan = radiusKm / 110.574;
    const maxAbsLat = Math.min(90, Math.abs(lat) + latSpan);
    const cosMaxLat = Math.cos(maxAbsLat * DEG_TO_RAD);
    const lonSpan =
      maxAbsLat < 80 && cosMaxLat > 0.02
        ? radiusKm / (111.32 * cosMaxLat)
        : 360;
    circle = {
      lat,
      lon,
      latRad,
      cosLat,
      radiusKm,
      latSpan,
      lonSpan,
    };
  }

  const inFrame = recordFrameTest(region.frame);
  if ('frame' in region && !inFrame) return () => false;
  if (compiledPolys.length === 0 && !bbox && !circle && !inFrame) return null;
  const framePoint = inFrame ? { lat: 0, lon: 0 } : null;

  return (record, layerId, entityId) => {
    const lat =
      typeof record.lat === 'number'
        ? record.lat
        : typeof record.rawLat === 'number'
          ? record.rawLat
          : typeof record.latitude === 'number'
            ? record.latitude
            : NaN;
    const lon =
      typeof record.lon === 'number'
        ? record.lon
        : typeof record.rawLon === 'number'
          ? record.rawLon
          : typeof record.longitude === 'number'
            ? record.longitude
            : typeof record.lng === 'number'
              ? record.lng
              : NaN;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;

    if (inFrame) {
      framePoint.lat = lat;
      framePoint.lon = lon;
      if (!inFrame(layerId, record, entityId, framePoint)) return false;
    }
    if (circle) {
      if (Math.abs(lat - circle.lat) > circle.latSpan) return false;
      let dLon = Math.abs(lon - circle.lon);
      if (dLon > 180) dLon = 360 - dLon;
      if (dLon > circle.lonSpan) return false;
      const dLatRad = (lat - circle.lat) * DEG_TO_RAD;
      const dLonRad = dLon * DEG_TO_RAD;
      const sinDLat = Math.sin(dLatRad * 0.5);
      const sinDLon = Math.sin(dLonRad * 0.5);
      const a =
        sinDLat * sinDLat +
        circle.cosLat * Math.cos(lat * DEG_TO_RAD) * sinDLon * sinDLon;
      const distKm =
        2 *
        EARTH_RADIUS_KM *
        Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
      if (distKm > circle.radiusKm) return false;
    }

    if (bbox && compiledPolys.length === 0) {
      if (lat < bbox.south || lat > bbox.north) return false;
      const inLon = bbox.crossesDateline
        ? lon >= bbox.west || lon <= bbox.east
        : lon >= bbox.west && lon <= bbox.east;
      if (!inLon) return false;
    }

    if (compiledPolys.length > 0) {
      for (let p = 0; p < compiledPolys.length; p += 1) {
        const poly = compiledPolys[p];
        if (!pointInRing(lon, lat, poly.outer)) continue;
        let inHole = false;
        for (let h = 0; h < poly.holes.length; h += 1) {
          if (pointInRing(lon, lat, poly.holes[h])) {
            inHole = true;
            break;
          }
        }
        if (!inHole) return true;
      }
      return false;
    }

    return true;
  };
}

/** Maximum number of OR text values allowed in a single spotlight filter. */
export const MAX_SPOTLIGHT_TEXT_VALUES = 16;

/**
 * Known non-text (numeric, time, and boolean) spotlight fields that must never
 * accept array-valued string filters (matching analystEngine & viewCodec).
 */
export const NON_TEXT_SPOTLIGHT_FIELDS = Object.freeze(
  new Set([
    'lat',
    'lon',
    'altitudeM',
    'altitudeKm',
    'speedMps',
    'speedKts',
    'verticalRateMps',
    'heading',
    'courseDeg',
    'lengthM',
    'magnitude',
    'mag',
    'depthKm',
    'timeMs',
    'acqTime',
    'ageHours',
    'frp',
    'frpMw',
    'brightness',
    'inclinationDeg',
    'periodMin',
    'lastContactAtMs',
    'military',
    'onGround',
    'emergency',
    'tsunami',
    'night',
    'virtual',
    'live',
  ]),
);

/**
 * Validate and normalize a text filter value (either a single non-empty string
 * or a flat array of 1..16 non-empty strings) into a deduplicated string array,
 * or `null` when invalid (empty, blank, nested, mixed-type, or oversized).
 * @param {unknown} rawVal
 * @returns {string[]|null}
 */
export function normalizeSpotlightTextValues(rawVal) {
  if (typeof rawVal === 'string') {
    const trimmed = rawVal.trim();
    return trimmed ? [trimmed] : null;
  }
  if (!Array.isArray(rawVal)) return null;
  if (rawVal.length === 0 || rawVal.length > MAX_SPOTLIGHT_TEXT_VALUES) {
    return null;
  }
  const out = [];
  const seen = new Set();
  for (let i = 0; i < rawVal.length; i += 1) {
    const item = rawVal[i];
    if (typeof item !== 'string') return null;
    const trimmed = item.trim();
    if (!trimmed) return null;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out.length > 0 ? out : null;
}

/** The clock each predicate from buildSpotlightPredicate reads ages against, when it reads one. */
const predicateClocks = new WeakMap();

/**
 * Compile a zero-allocation `(layerId, record) => boolean` predicate from a
 * spotlight spec so newly ingested live contacts match immediately (including
 * airline callsign prefix matching before adsbdb operator enrichment, vessel
 * category and flag/MMSI MID matching, earthquake magnitude thresholds, and
 * spatial region scoping).
 *
 * @param {object} [spec]
 * @returns {((layerId: string, record: object) => boolean)|null}
 */
export function buildSpotlightPredicate(spec = {}) {
  if (!spec || typeof spec !== 'object') return null;

  const targetLayers = normalizeLayerList(
    Array.isArray(spec.layers) && spec.layers.length > 0
      ? spec.layers
      : spec.layerKey || spec.layer || null,
  );
  const allowedLayers = buildTargetLayerSet(targetLayers);
  const isVesselLayerId = (id) => id === 'ais-live-vessels' || id === 'vessels';
  const hasAircraftTargets =
    allowedLayers !== null &&
    (allowedLayers.has('flights') || allowedLayers.has('military'));
  const hasVesselTargets =
    allowedLayers !== null &&
    (allowedLayers.has('ais-live-vessels') || allowedLayers.has('vessels'));
  const spansAircraftAndVessels = hasAircraftTargets && hasVesselTargets;

  const checks = [];

  // 0) Spatial region scoping (compiled polygon/bbox/radius)
  const regionCheck = compileSpotlightRegion(spec.region);
  if (regionCheck) {
    checks.push((layerId, record, entityId) =>
      regionCheck(record, layerId, entityId),
    );
  }

  // 0b) Military-only aircraft guard (for multi-layer ['military', 'flights'] queries;
  //     when paired with vessels, applies only to aircraft layers).
  if (spec.militaryOnly === true) {
    checks.push((layerId, record) => {
      if (spansAircraftAndVessels && !isAircraftLayer(layerId)) return true;
      return (
        layerId === 'military' ||
        record.military === true ||
        record.isMilitary === true
      );
    });
  }

  // 1) Operator + airline callsign prefix expansion (zero-latency ADS-B match)
  const operatorText =
    typeof spec.operator === 'string' ? spec.operator.trim() : '';
  const explicitPrefixes = [];
  if (typeof spec.callsignPrefix === 'string' && spec.callsignPrefix.trim()) {
    explicitPrefixes.push(spec.callsignPrefix.trim().toLowerCase());
  }
  if (Array.isArray(spec.callsignPrefixes)) {
    for (const p of spec.callsignPrefixes) {
      const cleaned = String(p ?? '')
        .trim()
        .toLowerCase();
      if (cleaned && !explicitPrefixes.includes(cleaned)) {
        explicitPrefixes.push(cleaned);
      }
    }
  }

  if (operatorText) {
    const lowerOp = operatorText.toLowerCase();
    const resolved = resolveAirlinePrefixes(operatorText);
    const prefixes = [...explicitPrefixes];
    for (let i = 0; i < resolved.length; i += 1) {
      const lp = resolved[i].toLowerCase();
      if (!prefixes.includes(lp)) prefixes.push(lp);
    }
    const canonicalName = resolveAirlineName(operatorText);
    const lowerCanonical =
      canonicalName && canonicalName.toLowerCase() !== lowerOp
        ? canonicalName.toLowerCase()
        : null;

    checks.push((_layerId, record) => {
      const op = readRecordField(record, 'operator');
      if (typeof op === 'string') {
        if (includesIgnoreCase(op, lowerOp)) return true;
        if (lowerCanonical && includesIgnoreCase(op, lowerCanonical))
          return true;
      }
      if (prefixes.length > 0) {
        const cs = record.callsign;
        if (matchesAnyPrefix(cs, prefixes)) return true;
      }
      return false;
    });
  } else if (explicitPrefixes.length > 0) {
    checks.push((_layerId, record) =>
      matchesAnyPrefix(record.callsign, explicitPrefixes),
    );
  }

  // 2) Aircraft class match (including synonyms like "heavy" -> widebody/quadjet)
  if (typeof spec.aircraftClass === 'string' && spec.aircraftClass.trim()) {
    const normClass = spec.aircraftClass.trim().toLowerCase();
    const targets = classTargetsFor(normClass) || [normClass];
    checks.push((layerId, record) => {
      if (spansAircraftAndVessels && !isAircraftLayer(layerId)) return true;
      return matchesClass(layerId, record, targets);
    });
  }

  // 2b) Vessel category match (aligned with vesselTypes.js)
  if (typeof spec.vesselCategory === 'string' && spec.vesselCategory.trim()) {
    const rawCat = spec.vesselCategory.trim().toLowerCase();
    const targetCat = VESSEL_CATEGORY_ALIASES[rawCat] || rawCat;
    checks.push((layerId, record) => {
      if (spansAircraftAndVessels && !isVesselLayerId(layerId)) return true;
      return matchesVesselCategory(record, targetCat);
    });
  }

  // 2b') Satellite class (the satellites layer's legend classes)
  if (typeof spec.satelliteClass === 'string' && spec.satelliteClass.trim()) {
    const lowerClass = spec.satelliteClass.trim().toLowerCase();
    checks.push((_layerId, record) =>
      equalsTrimmedIgnoreCase(record.satelliteClass, lowerClass),
    );
  }

  // 2c) Country / maritime flag match (ISO / demonym + 9-digit MMSI MID + ICAO24)
  if (typeof spec.flag === 'string' && spec.flag.trim()) {
    const rawFlag = spec.flag.trim();
    const targetIso = resolveSpotlightCountryCode(rawFlag);
    const lowerRaw = rawFlag.toLowerCase();
    checks.push((layerId, record) =>
      matchesFlag(layerId, record, targetIso, lowerRaw),
    );
  }

  // 2d) Earthquake minimum / maximum magnitude thresholds
  if (
    spec.minMagnitude !== undefined &&
    spec.minMagnitude !== null &&
    Number.isFinite(Number(spec.minMagnitude))
  ) {
    const minMag = Number(spec.minMagnitude);
    const exclusive = spec.minMagnitudeExclusive === true;
    checks.push((_layerId, record) => {
      const mag = Number(record.mag ?? record.magnitude);
      if (!Number.isFinite(mag)) return false;
      return exclusive ? mag > minMag : mag >= minMag;
    });
  }
  if (
    spec.maxMagnitude !== undefined &&
    spec.maxMagnitude !== null &&
    Number.isFinite(Number(spec.maxMagnitude))
  ) {
    const maxMag = Number(spec.maxMagnitude);
    const exclusive = spec.maxMagnitudeExclusive === true;
    checks.push((_layerId, record) => {
      const mag = Number(record.mag ?? record.magnitude);
      if (!Number.isFinite(mag)) return false;
      return exclusive ? mag < maxMag : mag <= maxMag;
    });
  }

  // 2e) Active fires minimum / maximum FRP (MW) thresholds
  if (
    spec.minFrpMw !== undefined &&
    spec.minFrpMw !== null &&
    Number.isFinite(Number(spec.minFrpMw))
  ) {
    const minFrp = Number(spec.minFrpMw);
    const exclusive = spec.minFrpExclusive === true;
    checks.push((_layerId, record) => {
      const frp = Number(record.frp ?? record.frpMw);
      if (!Number.isFinite(frp)) return false;
      return exclusive ? frp > minFrp : frp >= minFrp;
    });
  }
  if (
    spec.maxFrpMw !== undefined &&
    spec.maxFrpMw !== null &&
    Number.isFinite(Number(spec.maxFrpMw))
  ) {
    const maxFrp = Number(spec.maxFrpMw);
    const exclusive = spec.maxFrpExclusive === true;
    checks.push((_layerId, record) => {
      const frp = Number(record.frp ?? record.frpMw);
      if (!Number.isFinite(frp)) return false;
      return exclusive ? frp < maxFrp : frp <= maxFrp;
    });
  }

  // 3) Analyst-style structured filters
  let clock = null;
  if (Array.isArray(spec.filters)) {
    for (const f of spec.filters) {
      if (!f || typeof f !== 'object' || !f.field || !f.op) continue;
      const field = String(f.field);
      const op = String(f.op);
      const rawVal = f.value;

      if (typeof rawVal === 'boolean') {
        checks.push((layerId, record) => {
          const got = readRecordField(record, field, layerId);
          if (got === null || got === undefined) return false;
          return op === 'eq'
            ? Boolean(got) === rawVal
            : Boolean(got) !== rawVal;
        });
      } else if (
        typeof rawVal === 'number' &&
        Number.isFinite(rawVal) &&
        ['gt', 'gte', 'lt', 'lte', 'eq', 'neq'].includes(op)
      ) {
        const refNowFn =
          typeof spec.clockNow === 'function' ? spec.clockNow : null;
        const staticRefNow = Number.isFinite(spec.referenceTimeMs)
          ? spec.referenceTimeMs
          : null;
        if (field === 'ageHours' && (refNowFn || staticRefNow === null))
          clock = refNowFn ?? (() => Date.now());
        checks.push((layerId, record) => {
          const refNow = refNowFn ? refNowFn() : staticRefNow;
          const rawGot = readRecordField(record, field, layerId, refNow);
          if (rawGot === null || rawGot === undefined || rawGot === '')
            return false;
          const got = Number(rawGot);
          if (!Number.isFinite(got)) return false;
          if (op === 'gt') return got > rawVal;
          if (op === 'gte') return got >= rawVal;
          if (op === 'lt') return got < rawVal;
          if (op === 'lte') return got <= rawVal;
          if (op === 'eq') return got === rawVal;
          return got !== rawVal;
        });
      } else if (typeof rawVal === 'string' || Array.isArray(rawVal)) {
        const isArrayVal = Array.isArray(rawVal);
        if (
          isArrayVal &&
          (NON_TEXT_SPOTLIGHT_FIELDS.has(field) ||
            !['eq', 'neq', 'contains'].includes(op))
        ) {
          checks.push(() => false);
          continue;
        }
        const textValues = normalizeSpotlightTextValues(rawVal);
        if (!textValues) {
          checks.push(() => false);
          continue;
        }
        const lowerValues = textValues.map((v) => v.toLowerCase());
        const singleVal = textValues.length === 1 ? textValues[0] : null;
        if (field === 'vesselCategory') {
          const targetCats = [];
          let valid = true;
          for (let i = 0; i < textValues.length; i += 1) {
            const targetCat = canonicalVesselCategory(textValues[i]);
            if (!targetCat) {
              valid = false;
              break;
            }
            if (!targetCats.includes(targetCat)) targetCats.push(targetCat);
          }
          if (!valid || targetCats.length === 0) {
            checks.push(() => false);
          } else {
            checks.push((_layerId, record) => {
              let matched = false;
              for (let i = 0; i < targetCats.length; i += 1) {
                if (matchesVesselCategory(record, targetCats[i])) {
                  matched = true;
                  break;
                }
              }
              return op === 'neq' ? !matched : matched;
            });
          }
          continue;
        }
        if (field === 'aircraftClass') {
          const mergedTargets = [];
          let valid = true;
          for (let i = 0; i < textValues.length; i += 1) {
            const targets = canonicalAircraftClassTargets(textValues[i]);
            if (!targets) {
              valid = false;
              break;
            }
            for (let j = 0; j < targets.length; j += 1) {
              if (!mergedTargets.includes(targets[j])) {
                mergedTargets.push(targets[j]);
              }
            }
          }
          if (!valid || mergedTargets.length === 0) {
            checks.push(() => false);
          } else {
            checks.push((layerId, record) => {
              const matched = matchesClass(layerId, record, mergedTargets);
              return op === 'neq' ? !matched : matched;
            });
          }
          continue;
        }
        if (field === 'satelliteClass') {
          const targetClasses = [];
          let allCanonical = true;
          for (let i = 0; i < textValues.length; i += 1) {
            const targetClass = canonicalSatelliteClass(textValues[i]);
            if (!targetClass) {
              allCanonical = false;
              break;
            }
            if (!targetClasses.includes(targetClass)) {
              targetClasses.push(targetClass);
            }
          }
          if (allCanonical && targetClasses.length > 0) {
            checks.push((_layerId, record) => {
              let matched = false;
              for (let i = 0; i < targetClasses.length; i += 1) {
                if (matchesSatelliteClass(record, targetClasses[i])) {
                  matched = true;
                  break;
                }
              }
              return op === 'neq' ? !matched : matched;
            });
            continue;
          }
          if (op !== 'contains') {
            checks.push(() => false);
            continue;
          }
          checks.push((layerId, record) => {
            if (!record) return false;
            const rawClass = readRecordField(record, 'satelliteClass', layerId);
            const rawClassLower =
              typeof rawClass === 'string' ? rawClass.toLowerCase() : '';
            const isDebris = canonicalSatelliteClass(rawClass) === 'debris';
            const constellation =
              typeof record.constellation === 'string'
                ? record.constellation.toLowerCase()
                : '';
            const groups = Array.isArray(record.groups)
              ? record.groups
              : typeof record.group === 'string'
                ? [record.group]
                : [];
            for (let i = 0; i < lowerValues.length; i += 1) {
              const needle = lowerValues[i];
              const canonical = canonicalSatelliteClass(textValues[i]);
              if (canonical && matchesSatelliteClass(record, canonical)) {
                return true;
              }
              if (rawClassLower && rawClassLower.includes(needle)) return true;
              if (isDebris) continue;
              if (constellation && constellation.includes(needle)) return true;
              if (
                (needle === 'nav' || needle === 'gnss') &&
                ['gps', 'galileo', 'glonass', 'beidou'].includes(constellation)
              ) {
                return true;
              }
              if (
                groups.some(
                  (group) =>
                    typeof group === 'string' &&
                    group.toLowerCase().includes(needle),
                )
              ) {
                return true;
              }
            }
            return false;
          });
          continue;
        }
        if (field === 'flag') {
          const targets = [];
          let valid = true;
          for (let i = 0; i < textValues.length; i += 1) {
            const targetIso = resolveSpotlightCountryCode(textValues[i]);
            if (!targetIso) {
              valid = false;
              break;
            }
            targets.push([targetIso, lowerValues[i]]);
          }
          if (!valid || targets.length === 0) {
            checks.push(() => false);
          } else {
            checks.push((layerId, record) => {
              let matched = false;
              for (let i = 0; i < targets.length; i += 1) {
                if (
                  matchesFlag(layerId, record, targets[i][0], targets[i][1])
                ) {
                  matched = true;
                  break;
                }
              }
              return op === 'neq' ? !matched : matched;
            });
          }
          continue;
        }
        if (
          (field === 'operator' || field === 'airline') &&
          (op === 'contains' || op === 'eq' || op === 'neq')
        ) {
          if (singleVal) {
            checks.push((layerId, record) =>
              matchesSpotlightOperator(layerId, record, op, singleVal),
            );
          } else if (op === 'neq') {
            checks.push((layerId, record) => {
              const got = readSpotlightRecordField(record, 'operator', layerId);
              if (
                (got === null || got === undefined || got === '') &&
                !(typeof record.callsign === 'string' && record.callsign.trim())
              ) {
                return false;
              }
              for (let i = 0; i < textValues.length; i += 1) {
                if (
                  matchesSpotlightOperator(layerId, record, 'eq', textValues[i])
                ) {
                  return false;
                }
              }
              return true;
            });
          } else {
            checks.push((layerId, record) => {
              for (let i = 0; i < textValues.length; i += 1) {
                if (
                  matchesSpotlightOperator(layerId, record, op, textValues[i])
                ) {
                  return true;
                }
              }
              return false;
            });
          }
          continue;
        }
        if (['gt', 'gte', 'lt', 'lte'].includes(op)) {
          if (!singleVal) {
            checks.push(() => false);
            continue;
          }
          const parsedMs = Date.parse(singleVal);
          if (Number.isFinite(parsedMs)) {
            checks.push((layerId, record) => {
              const rawGot = readRecordField(record, field, layerId);
              if (rawGot === null || rawGot === undefined || rawGot === '')
                return false;
              const got =
                typeof rawGot === 'number'
                  ? rawGot
                  : Number.isFinite(Number(rawGot))
                    ? Number(rawGot)
                    : Date.parse(String(rawGot));
              if (!Number.isFinite(got)) return false;
              if (op === 'gt') return got > parsedMs;
              if (op === 'gte') return got >= parsedMs;
              if (op === 'lt') return got < parsedMs;
              return got <= parsedMs;
            });
            continue;
          }
        }
        if (field === 'shipType' && ['eq', 'neq', 'contains'].includes(op)) {
          checks.push((layerId, record) =>
            matchesShipType(
              readRecordField(record, field, layerId),
              op,
              lowerValues,
            ),
          );
          continue;
        }
        checks.push((layerId, record) => {
          const rawGot = readRecordField(record, field, layerId);
          const groupTags =
            field === 'group' && Array.isArray(record.groups)
              ? record.groups
              : null;
          if (groupTags && groupTags.length > 0) {
            if (op === 'eq' || op === 'neq') {
              let matched = false;
              for (let i = 0; i < lowerValues.length; i += 1) {
                const lv = lowerValues[i];
                if (
                  (typeof rawGot === 'string' &&
                    equalsTrimmedIgnoreCase(rawGot, lv)) ||
                  groupTags.some(
                    (tag) =>
                      typeof tag === 'string' &&
                      equalsTrimmedIgnoreCase(tag, lv),
                  )
                ) {
                  matched = true;
                  break;
                }
              }
              return op === 'neq' ? !matched : matched;
            }
            if (op === 'contains') {
              for (let i = 0; i < lowerValues.length; i += 1) {
                const lv = lowerValues[i];
                if (
                  (typeof rawGot === 'string' &&
                    includesIgnoreCase(rawGot, lv)) ||
                  groupTags.some(
                    (tag) =>
                      typeof tag === 'string' && includesIgnoreCase(tag, lv),
                  )
                ) {
                  return true;
                }
              }
              return false;
            }
          }
          if (rawGot === null || rawGot === undefined) return false;
          const got = typeof rawGot === 'string' ? rawGot : String(rawGot);
          if (op === 'contains') {
            for (let i = 0; i < lowerValues.length; i += 1) {
              if (includesIgnoreCase(got, lowerValues[i])) return true;
            }
            return false;
          }
          if (op === 'eq') {
            for (let i = 0; i < lowerValues.length; i += 1) {
              if (equalsTrimmedIgnoreCase(got, lowerValues[i])) return true;
            }
            return false;
          }
          if (op === 'neq') {
            for (let i = 0; i < lowerValues.length; i += 1) {
              if (equalsTrimmedIgnoreCase(got, lowerValues[i])) return false;
            }
            return true;
          }
          return false;
        });
      }
    }
  }

  // 4) Free-text query fallback when no structured checks (other than region) were added
  const hasNonRegionCheck = regionCheck ? checks.length > 1 : checks.length > 0;
  if (
    !hasNonRegionCheck &&
    typeof spec.query === 'string' &&
    spec.query.trim()
  ) {
    const rawQuery = spec.query.trim();
    const lowerQuery = rawQuery.toLowerCase();
    const airlinePrefixes = resolveAirlinePrefixes(rawQuery).map((p) =>
      p.toLowerCase(),
    );
    const canonicalName = resolveAirlineName(rawQuery);
    const lowerCanonical = canonicalName ? canonicalName.toLowerCase() : null;
    const withoutLead = lowerQuery.replace(QUERY_LEAD_NOISE, '').trim();
    const stripped = withoutLead
      .replace(QUERY_VEHICLE_TAIL, '')
      .replace(QUERY_CARRIER_TAIL, '')
      .trim();
    const classTargets =
      classTargetsFor(lowerQuery) ||
      classTargetsFor(withoutLead) ||
      classTargetsFor(stripped);

    if (airlinePrefixes.length > 0) {
      const opNeedle = lowerCanonical || stripped || lowerQuery;
      checks.push((_layerId, record) => {
        const op = readRecordField(record, 'operator');
        if (typeof op === 'string' && includesIgnoreCase(op, opNeedle))
          return true;
        return matchesAnyPrefix(record.callsign, airlinePrefixes);
      });
    } else if (classTargets) {
      checks.push((layerId, record) =>
        matchesClass(layerId, record, classTargets),
      );
    } else {
      const needle = stripped || lowerQuery;
      const needles = [needle];
      const knownType = classifyAircraft({ typeCode: needle }) !== 'unknown';
      checks.push((layerId, record) => {
        if (knownType && isAircraftLayer(layerId))
          return equalsTrimmedIgnoreCase(record.typeCode, needle);
        if (includesIgnoreCase(record.callsign, needle)) return true;
        if (includesIgnoreCase(record.name, needle)) return true;
        if (includesIgnoreCase(readRecordField(record, 'operator'), needle))
          return true;
        if (matchesShipType(record.shipType, 'contains', needles)) return true;
        if (includesIgnoreCase(record.destination, needle)) return true;
        if (includesIgnoreCase(record.typeCode, needle)) return true;
        if (
          includesIgnoreCase(readRecordField(record, 'aircraftClass'), needle)
        )
          return true;
        if (includesIgnoreCase(record.id, needle)) return true;
        return false;
      });
    }
  }

  if (checks.length === 0) return null;

  const predicate = (layerId, record, entityId) => {
    if (!record || typeof record !== 'object') return false;
    if (allowedLayers && layerId && !allowedLayers.has(layerId)) return false;
    for (let i = 0; i < checks.length; i += 1) {
      if (!checks[i](layerId, record, entityId)) return false;
    }
    return true;
  };
  if (clock) predicateClocks.set(predicate, clock);
  return predicate;
}

/* ---------------- singleton spotlight state ---------------- */

let _active = false;
let _revision = 0;
let _clearEpoch = 0;
let _mode = 'spotlight';
let _label = '';
let _labelWords = null;
let _layerKey = null;
let _layers = null;
let _targetLayerSet = null;
let _matchField = null;
let _matchValue = null;
let _spec = null;
let _predicate = null;
let _matchCount = 0;
let _liveMatchCount = null;

/** @type {Map<string, Set<string>>} */
const _matchIdsByLayer = new Map();
/** @type {Map<string, number>} */
const _liveCountByLayer = new Map();
/**
 * Per-canonical-layer reusable double-buffered reconcile state:
 * `scratch*` sets are filled during `beginSpotlightReconcile`..`endSpotlightReconcile`
 * and swapped in O(1) into `committed*` on `endSpotlightReconcile` so readers
 * (e.g. `detection.js`) always see a complete evaluation from the layer's full records.
 * @type {Map<string, {
 *   scratchCountIds: Set<string>,
 *   scratchVisited: Set<string>,
 *   scratchMatched: Set<string>,
 *   committedVisited: Set<string>,
 *   committedMatched: Set<string>,
 *   committedRevision: number,
 * }>}
 */
const _reconcileStateByLayer = new Map();
/** @type {Set<(state: object) => void>} */
const _listeners = new Set();
/** @type {Set<(countState: object) => void>} */
const _countListeners = new Set();
/** @type {Set<() => void>} */
const _clearListeners = new Set();

function effectiveCount() {
  return _liveMatchCount !== null ? _liveMatchCount : _matchCount;
}

function freezeStateSnapshot() {
  return Object.freeze({
    active: _active,
    revision: _revision,
    mode: _mode,
    label: _label,
    labelWords: _labelWords,
    layerKey: _layerKey,
    layers: _layers,
    matchField: _matchField,
    matchValue: _matchValue,
    matchCount: effectiveCount(),
    spec: _spec,
  });
}

let _cachedState = freezeStateSnapshot();

function deepFreezeValue(val) {
  if (!val || typeof val !== 'object') return val;
  if (Array.isArray(val)) return Object.freeze(val.map(deepFreezeValue));
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    out[k] = deepFreezeValue(v);
  }
  return Object.freeze(out);
}

function deepFreezeShallowSpec(spec) {
  if (!spec || typeof spec !== 'object') return null;
  return deepFreezeValue(spec);
}

function getOrCreateLayerSet(layerId) {
  let set = _matchIdsByLayer.get(layerId);
  if (!set) {
    set = new Set();
    _matchIdsByLayer.set(layerId, set);
  }
  return set;
}

function clearAllLayerSets() {
  for (const set of _matchIdsByLayer.values()) set.clear();
}

function getOrCreateReconcileSlot(canonical) {
  let slot = _reconcileStateByLayer.get(canonical);
  if (!slot) {
    slot = {
      scratchCountIds: new Set(),
      scratchVisited: new Set(),
      scratchMatched: new Set(),
      committedVisited: new Set(),
      committedMatched: new Set(),
      committedRevision: -1,
    };
    _reconcileStateByLayer.set(canonical, slot);
  }
  return slot;
}

function clearReconcileSlot(slot) {
  slot.scratchCountIds.clear();
  slot.scratchVisited.clear();
  slot.scratchMatched.clear();
  slot.committedVisited.clear();
  slot.committedMatched.clear();
  slot.committedRevision = -1;
}

function resetLiveReconcileCounts() {
  _liveMatchCount = null;
  _liveCountByLayer.clear();
  for (const slot of _reconcileStateByLayer.values()) clearReconcileSlot(slot);
}

function populateMatchIds(matchIdsByLayer) {
  clearAllLayerSets();
  let total = 0;
  if (!matchIdsByLayer) return 0;

  const entries =
    matchIdsByLayer instanceof Map
      ? matchIdsByLayer.entries()
      : Object.entries(matchIdsByLayer);

  for (const [layerId, ids] of entries) {
    if (!layerId || !ids) continue;
    const set = getOrCreateLayerSet(String(layerId));
    for (const rawId of ids) {
      if (rawId === null || rawId === undefined) continue;
      const key = typeof rawId === 'string' ? rawId : String(rawId);
      if (!key) continue;
      if (!set.has(key)) {
        set.add(key);
        total += 1;
      }
    }
  }
  return total;
}

function notifyCountListeners() {
  if (_countListeners.size === 0) return;
  const payload = Object.freeze({
    active: _active,
    revision: _revision,
    mode: _mode,
    label: _label,
    matchCount: effectiveCount(),
  });
  for (const listener of _countListeners) {
    try {
      listener(payload);
    } catch {
      /* Subscribers must not break live count notifications. */
    }
  }
}

function notifyListeners() {
  _cachedState = freezeStateSnapshot();
  for (const listener of _listeners) {
    try {
      listener(_cachedState);
    } catch {
      /* Subscribers must not break spotlight updates. */
    }
  }
  notifyCountListeners();
}

function resolveLayerTargeting(layerKey, layers) {
  const cleanLayers = normalizeLayerList(layers);
  const cleanKey =
    typeof layerKey === 'string' && layerKey.trim() ? layerKey.trim() : null;
  if (cleanLayers.length > 0) {
    return {
      layerKey: cleanLayers.length === 1 ? cleanLayers[0] : null,
      layers: Object.freeze(cleanLayers),
      targetSet: buildTargetLayerSet(cleanLayers),
    };
  }
  if (cleanKey) {
    return {
      layerKey: cleanKey,
      layers: Object.freeze([cleanKey]),
      targetSet: buildTargetLayerSet([cleanKey]),
    };
  }
  return { layerKey: null, layers: null, targetSet: null };
}

/**
 * Activate or replace the active semantic spotlight.
 *
 * @param {object} [input]
 * @param {'spotlight'|'isolate'|'exclude'} [input.mode='spotlight']
 * @param {string} [input.label] Human-readable HUD chip text (e.g. `"Delta flights"`).
 * @param {string|null} [input.layerKey] Targeted layer id, or `null` for multi-layer.
 * @param {string[]|null} [input.layers] Explicit targeted layer ids.
 * @param {Map<string, Iterable<string|number>>|Record<string, Iterable<string|number>>|null} [input.matchIdsByLayer]
 * @param {string|null} [input.matchField]
 * @param {string|null} [input.matchValue]
 * @param {((layerId: string, record: object) => boolean)|null} [input.predicate]
 * @param {object|null} [input.spec]
 * @returns {object} Frozen spotlight state summary.
 */
export function setSpotlight({
  mode = 'spotlight',
  label = '',
  labelWords = null,
  layerKey = null,
  layers = null,
  matchIdsByLayer = null,
  matchField = null,
  matchValue = null,
  predicate = null,
  spec = null,
} = {}) {
  const targeting = resolveLayerTargeting(
    layerKey ?? spec?.layerKey ?? spec?.layer ?? null,
    layers ?? spec?.layers ?? null,
  );
  const resolvedMode = normalizeSpotlightMode(
    mode ?? spec?.mode,
    Boolean(targeting.targetSet),
  );
  _active = true;
  _revision += 1;
  _mode = resolvedMode;
  _labelWords = deepFreezeShallowSpec(labelWords);
  _label = typeof label === 'string' ? label.trim() : String(label ?? '');
  _layerKey = targeting.layerKey;
  _layers = targeting.layers;
  _targetLayerSet = targeting.targetSet;
  _matchField =
    typeof matchField === 'string' && matchField.trim()
      ? matchField.trim()
      : null;
  _matchValue =
    matchValue !== null && matchValue !== undefined && String(matchValue).trim()
      ? String(matchValue).trim()
      : null;
  _spec = spec && typeof spec === 'object' ? deepFreezeShallowSpec(spec) : null;
  _predicate =
    typeof predicate === 'function'
      ? predicate
      : _spec
        ? buildSpotlightPredicate(_spec)
        : null;
  resetLiveReconcileCounts();
  _matchCount = populateMatchIds(matchIdsByLayer);
  notifyListeners();
  return _cachedState;
}

/**
 * Apply a replayable plain-JSON spotlight spec (e.g. from view history or a
 * client-side OmniBar/Voice command). Passing `null` or `undefined` clears any
 * active spotlight.
 *
 * @param {object|null} spec
 * @returns {object} Frozen spotlight state summary.
 */
export function applySpotlight(spec) {
  if (!spec || typeof spec !== 'object') {
    clearSpotlight();
    return _cachedState;
  }
  const targeting = resolveLayerTargeting(
    spec.layerKey ?? spec.layer ?? null,
    spec.layers ?? null,
  );
  const mode = normalizeSpotlightMode(spec.mode, Boolean(targeting.targetSet));
  const normalizedSpec = {
    ...spec,
    mode,
    ...(targeting.layers ? { layers: [...targeting.layers] } : {}),
    ...(targeting.layerKey ? { layerKey: targeting.layerKey } : {}),
  };
  const predicate = buildSpotlightPredicate(normalizedSpec);
  return setSpotlight({
    mode,
    label: typeof spec.label === 'string' ? spec.label : '',
    labelWords:
      spec.labelWords && typeof spec.labelWords === 'object'
        ? spec.labelWords
        : null,
    layerKey: targeting.layerKey,
    layers: targeting.layers ? [...targeting.layers] : null,
    matchField: typeof spec.matchField === 'string' ? spec.matchField : null,
    matchValue:
      spec.matchValue !== undefined && spec.matchValue !== null
        ? String(spec.matchValue)
        : null,
    predicate,
    spec: normalizedSpec,
  });
}

/**
 * Monotonic counter bumped on every explicit `clearSpotlight()` call, even
 * when Spotlight was already inactive, so in-flight async queries can detect
 * and abort before writing a stale Spotlight back.
 * @returns {number}
 */
export function getSpotlightClearEpoch() {
  return _clearEpoch;
}

/**
 * Subscribe to explicit `clearSpotlight()` calls (even when already inactive).
 * @param {() => void} listener
 * @returns {() => void}
 */
export function subscribeSpotlightClear(listener) {
  if (typeof listener !== 'function') return () => {};
  _clearListeners.add(listener);
  return () => {
    _clearListeners.delete(listener);
  };
}

/**
 * Clear the active spotlight and restore full emphasis everywhere.
 * Idempotent: returns `false` without bumping revision if already inactive.
 * @returns {boolean} True when an active spotlight was cleared.
 */
export function clearSpotlight() {
  _clearEpoch += 1;
  for (const listener of [..._clearListeners]) {
    try {
      listener();
    } catch {
      /* Clear listeners never block spotlight cleanup. */
    }
  }
  if (!_active) return false;
  _active = false;
  _revision += 1;
  _mode = 'spotlight';
  _label = '';
  _labelWords = null;
  _layerKey = null;
  _layers = null;
  _targetLayerSet = null;
  _matchField = null;
  _matchValue = null;
  _spec = null;
  _predicate = null;
  _matchCount = 0;
  resetLiveReconcileCounts();
  clearAllLayerSets();
  notifyListeners();
  return true;
}

/** @returns {boolean} True when a semantic spotlight is active. */
export function isSpotlightActive() {
  return _active;
}

/** @returns {'spotlight'|'isolate'|'exclude'} Current spotlight mode. */
export function getSpotlightMode() {
  return _mode;
}

/** @returns {number} Monotonic counter bumped on every set, clear, or refresh. */
export function getSpotlightRevision() {
  return _revision;
}

/**
 * The clock the active Spotlight's predicate reads ages against
 * (`ageHours`): what it matches changes as that clock moves. Null when
 * it matches the same records whatever the time.
 * @returns {(() => number) | null}
 */
export function getSpotlightClock() {
  return _active && _predicate
    ? (predicateClocks.get(_predicate) ?? null)
    : null;
}

/** @returns {number} Current live (or seeded) matched entity count. */
export function getSpotlightLiveCount() {
  return effectiveCount();
}

/**
 * Read-only frozen snapshot of the current spotlight state. Cached across
 * reads for zero-allocation polling.
 */
export function getSpotlightState() {
  return _cachedState;
}

/**
 * True when spotlight is active and targets `layerId` regardless of mode
 * (including `exclude`). Used by layer reconcile passes.
 *
 * @param {string} layerId
 * @returns {boolean}
 */
export function layerMatchesSpotlightTarget(layerId) {
  if (!_active) return false;
  if (_targetLayerSet === null) return true;
  return _targetLayerSet.has(layerId);
}

/**
 * True when spotlight is active, dims/emphasizes non-matches (`spotlight` or
 * `isolate` — never `exclude`), AND applies to `layerId`.
 *
 * @param {string} layerId
 * @returns {boolean}
 */
export function hasLayerSpotlight(layerId) {
  if (!_active || _mode === 'exclude') return false;
  if (_targetLayerSet === null) return true;
  return _targetLayerSet.has(layerId);
}

function matchesRawSpotlight(layerId, entityId, record) {
  if (_targetLayerSet !== null && !_targetLayerSet.has(layerId)) return false;
  if (_predicate && record) {
    return Boolean(_predicate(layerId, record, entityId));
  }
  if (entityId !== null && entityId !== undefined) {
    const key = typeof entityId === 'string' ? entityId : String(entityId);
    const set = _matchIdsByLayer.get(layerId);
    if (set && set.has(key)) return true;
    const aliases = layerAliasesOf(canonicalizeSpotlightLayerId(layerId));
    if (aliases) {
      for (let i = 0; i < aliases.length; i += 1) {
        const aliasSet = _matchIdsByLayer.get(aliases[i]);
        if (aliasSet && aliasSet.has(key)) return true;
      }
    }
  }
  return false;
}

/**
 * Zero-allocation O(1) membership test for emphasis & thinning pinning.
 * Returns `false` in `exclude` mode so excluded contacts never receive label
 * priority boosts or thinning pins, and non-matches never dim.
 *
 * @param {string} layerId
 * @param {string|number|null|undefined} entityId
 * @param {object} [record]
 * @returns {boolean}
 */
export function isSpotlightMatch(layerId, entityId, record) {
  if (!_active || _mode === 'exclude') return false;
  return matchesRawSpotlight(layerId, entityId, record);
}

/**
 * Zero-allocation O(1) highlight predicate for `spotlight` mode tint & scale
 * lift. Returns `true` ONLY when spotlight is active in `'spotlight'` mode
 * (never `'isolate'` or `'exclude'`), targets `layerId`, and matches the
 * entity. Callers must check clicked/selected/tracked and emergency overrides
 * first so those states always take precedence over spotlight highlight.
 *
 * @param {string} layerId
 * @param {string|number|null|undefined} entityId
 * @param {object} [record]
 * @returns {boolean}
 */
export function isSpotlightHighlighted(layerId, entityId, record) {
  if (!_active || _mode !== 'spotlight') return false;
  return matchesRawSpotlight(layerId, entityId, record);
}

/**
 * Zero-allocation O(1) visibility suppression predicate for `isolate` and
 * `exclude` modes. Always `false` in `spotlight` mode or on non-targeted layers.
 *
 * @param {string} layerId
 * @param {string|number|null|undefined} entityId
 * @param {object} [record]
 * @returns {boolean}
 */
export function isSpotlightHidden(layerId, entityId, record) {
  if (!_active || _mode === 'spotlight') return false;
  if (_targetLayerSet === null || !_targetLayerSet.has(layerId)) return false;
  const matched = matchesRawSpotlight(layerId, entityId, record);
  return _mode === 'isolate' ? !matched : matched;
}

/**
 * A layer's committed match for an entity, or null where its record must be
 * tested: a contact not visited yet, or a satellite in an area spotlight.
 */
function committedMatch(layerId, entityId) {
  if (_targetLayerSet !== null && !_targetLayerSet.has(layerId)) return false;
  if (entityId === null || entityId === undefined) return null;
  const canonical = canonicalCountLayerId(layerId);
  // Satellites reconcile catalog records without propagated lat/lon while
  // detection receives live propagated coordinates, so spatial satellite
  // spotlights must stay live-evaluated rather than trusting catalog misses.
  if (canonical === 'satellites' && _spec?.region) return null;
  const slot = _reconcileStateByLayer.get(canonical);
  if (!slot || slot.committedRevision !== _revision) return null;
  const key = typeof entityId === 'string' ? entityId : String(entityId);
  return slot.committedVisited.has(key) ? slot.committedMatched.has(key) : null;
}

function matchesReconciledOrLive(layerId, entityId, record) {
  return (
    committedMatch(layerId, entityId) ??
    matchesRawSpotlight(layerId, entityId, record)
  );
}

/**
 * True when `layerId` has a committed reconcile buffer for the active
 * spotlight revision (becomes `false` after `clearSpotlightLayerCount` or a
 * spotlight revision bump, preventing stale layer-local memo skips on re-enable).
 *
 * @param {string} layerId
 * @returns {boolean}
 */
export function hasReconciledSpotlight(layerId) {
  if (!_active || !layerId) return false;
  const slot = _reconcileStateByLayer.get(canonicalCountLayerId(layerId));
  return Boolean(slot && slot.committedRevision === _revision);
}

/**
 * Single-evaluation membership test for downstream consumers (such as
 * `detection.js`) that receive slimmed detectable objects. Reads the layer's
 * committed `spotlightVisit()` evaluation when available for the current
 * revision and visited entity ID, falling back seamlessly to the live
 * predicate for unvisited or not-yet-reconciled contacts.
 *
 * @param {string} layerId
 * @param {string|number|null|undefined} entityId
 * @param {object} [record]
 * @returns {boolean}
 */
export function isSpotlightReconciledMatch(layerId, entityId, record) {
  if (!_active || _mode === 'exclude') return false;
  return matchesReconciledOrLive(layerId, entityId, record);
}

/**
 * Single-evaluation highlight test (`'spotlight'` mode only) preferring the
 * layer's committed `spotlightVisit()` result for the current revision.
 *
 * @param {string} layerId
 * @param {string|number|null|undefined} entityId
 * @param {object} [record]
 * @returns {boolean}
 */
export function isSpotlightReconciledHighlighted(layerId, entityId, record) {
  if (!_active || _mode !== 'spotlight') return false;
  return matchesReconciledOrLive(layerId, entityId, record);
}

/**
 * Single-evaluation hide test (`'isolate'` / `'exclude'`) preferring the
 * layer's committed `spotlightVisit()` result for the current revision.
 *
 * @param {string} layerId
 * @param {string|number|null|undefined} entityId
 * @param {object} [record]
 * @returns {boolean}
 */
export function isSpotlightReconciledHidden(layerId, entityId, record) {
  if (!_active || _mode === 'spotlight') return false;
  if (_targetLayerSet === null || !_targetLayerSet.has(layerId)) return false;
  const matched = matchesReconciledOrLive(layerId, entityId, record);
  return _mode === 'isolate' ? !matched : matched;
}

/**
 * `isSpotlightReconciledMatch` for a row whose record costs something to make:
 * `read(source, slot)` makes it, called only when no committed result answers.
 * @template S
 * @param {string} layerId
 * @param {string|number|null|undefined} entityId
 * @param {(source: S, slot: number) => object|null} read
 * @param {S} source
 * @param {number} slot
 * @returns {boolean}
 */
export function isSpotlightReconciledMatchAt(
  layerId,
  entityId,
  read,
  source,
  slot,
) {
  if (!_active || _mode === 'exclude') return false;
  return (
    committedMatch(layerId, entityId) ??
    matchesRawSpotlight(layerId, entityId, read(source, slot))
  );
}

/**
 * `isSpotlightReconciledHidden`, reading the row's record only when needed
 * (`isSpotlightReconciledMatchAt`).
 * @template S
 * @param {string} layerId
 * @param {string|number|null|undefined} entityId
 * @param {(source: S, slot: number) => object|null} read
 * @param {S} source
 * @param {number} slot
 * @returns {boolean}
 */
export function isSpotlightReconciledHiddenAt(
  layerId,
  entityId,
  read,
  source,
  slot,
) {
  if (!_active || _mode === 'spotlight') return false;
  if (_targetLayerSet === null || !_targetLayerSet.has(layerId)) return false;
  const matched =
    committedMatch(layerId, entityId) ??
    matchesRawSpotlight(layerId, entityId, read(source, slot));
  return _mode === 'isolate' ? !matched : matched;
}

/**
 * Begin a layer's slow-pass live match count reconciliation.
 * Does NOT bump `_revision` or trigger `subscribeSpotlight` listeners.
 * @param {string} layerId
 */
function canonicalCountLayerId(layerId) {
  const norm = canonicalizeSpotlightLayerId(layerId);
  if (norm === 'vessels') return 'ais-live-vessels';
  if (norm === 'local-firms') return 'firms';
  return norm;
}

export function beginSpotlightReconcile(layerId) {
  if (!_active || !layerId || !layerMatchesSpotlightTarget(layerId)) return;
  const slot = getOrCreateReconcileSlot(canonicalCountLayerId(layerId));
  slot.scratchCountIds.clear();
  slot.scratchVisited.clear();
  slot.scratchMatched.clear();
}

/**
 * Visit one rendered record during a layer's reconcile pass.
 * Always evaluates the live predicate on `record` (never reads the prior
 * committed reconcile cache) so moving or updated contacts stay fresh.
 * Records primary `entityId` (plus optional `aliasId`, e.g. detection key or
 * MMSI, without double-counting) for single-evaluation parity with `detection.js`.
 *
 * @param {string} layerId
 * @param {string|number|null|undefined} entityId
 * @param {object} [record]
 * @param {string|number|null|undefined} [aliasId]
 * @returns {boolean} Whether the record matched the raw spotlight predicate.
 */
export function spotlightVisit(layerId, entityId, record, aliasId = null) {
  if (!_active || !layerId || !layerMatchesSpotlightTarget(layerId)) {
    return false;
  }
  let matched = matchesRawSpotlight(layerId, entityId, record);
  // In ID-only spotlights (no predicate), matchIdsByLayer may hold only the
  // alias identifier (e.g. a FIRMS detection key or vessel MMSI).
  if (!matched && !_predicate && aliasId !== null && aliasId !== undefined) {
    matched = matchesRawSpotlight(layerId, aliasId, null);
  }
  const slot = _reconcileStateByLayer.get(canonicalCountLayerId(layerId));
  if (slot) {
    if (entityId !== null && entityId !== undefined) {
      const key = typeof entityId === 'string' ? entityId : String(entityId);
      if (key) {
        slot.scratchVisited.add(key);
        if (matched) {
          slot.scratchCountIds.add(key);
          slot.scratchMatched.add(key);
        }
      }
    }
    if (aliasId !== null && aliasId !== undefined) {
      const aliasKey = typeof aliasId === 'string' ? aliasId : String(aliasId);
      if (aliasKey) {
        slot.scratchVisited.add(aliasKey);
        if (matched) slot.scratchMatched.add(aliasKey);
      }
    }
  }
  return matched;
}

/**
 * Commit a layer's reconciled match count and visited/matched ID buffers, and
 * notify `subscribeSpotlightCount` listeners if the total changed (without
 * bumping `_revision`).
 * @param {string} layerId
 */
export function endSpotlightReconcile(layerId) {
  if (!_active || !layerId || !layerMatchesSpotlightTarget(layerId)) return;
  const canonical = canonicalCountLayerId(layerId);
  const slot = _reconcileStateByLayer.get(canonical);
  if (!slot) return;
  const prevVisited = slot.committedVisited;
  const prevMatched = slot.committedMatched;
  // The layer's first count for this spotlight: a count shown as loading
  // until now reads as counted, even when it is still zero.
  const firstCommit = slot.committedRevision !== _revision;
  slot.committedVisited = slot.scratchVisited;
  slot.committedMatched = slot.scratchMatched;
  slot.scratchVisited = prevVisited;
  slot.scratchMatched = prevMatched;
  slot.committedRevision = _revision;
  _liveCountByLayer.set(canonical, slot.scratchCountIds.size);
  let total = 0;
  for (const count of _liveCountByLayer.values()) total += count;
  if (_liveMatchCount !== total) {
    _liveMatchCount = total;
    _cachedState = freezeStateSnapshot();
    notifyCountListeners();
  } else if (firstCommit) notifyCountListeners();
}

/**
 * Remove a disabled or destroyed layer's reconciled spotlight match count and
 * committed ID buffers so turning off a layer never leaves stale state.
 * @param {string} layerId
 */
export function clearSpotlightLayerCount(layerId) {
  if (!layerId) return;
  const canonical = canonicalCountLayerId(layerId);
  const slot = _reconcileStateByLayer.get(canonical);
  if (slot) clearReconcileSlot(slot);
  const had = _liveCountByLayer.delete(canonical);
  if (!had) return;
  let total = 0;
  for (const count of _liveCountByLayer.values()) total += count;
  if (_liveMatchCount !== total) {
    _liveMatchCount = total;
    _cachedState = freezeStateSnapshot();
    notifyCountListeners();
  } else {
    notifyCountListeners();
  }
}

/**
 * Populate spotlight membership directly from `analystEngine.query()` items
 * (`Array<{ layerKey, id, icao24?, vesselId?, mmsi?, noradId? }>`).
 *
 * Indexes both the display `id` and layer canonical keys (`icao24`, `mmsi`,
 * `vesselId`, `noradId`) so renderer sprite loops match in O(1) while
 * `matchCount` accurately counts unique matched items.
 *
 * @param {Array<object>} items
 * @param {object} [meta]
 * @returns {object} Frozen spotlight state summary.
 */
export function refreshSpotlightFromAnalystItems(items, meta = {}) {
  const list = Array.isArray(items) ? items : [];
  clearAllLayerSets();

  const layersSeen = new Set();
  const explicitLayerKey =
    typeof meta.layerKey === 'string' && meta.layerKey.trim()
      ? meta.layerKey.trim()
      : null;

  const shouldSeedIds = meta.seedIds !== false;
  let itemCount = 0;
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (!item || typeof item !== 'object') continue;
    const layerId =
      (typeof item.layerKey === 'string' && item.layerKey.trim()) ||
      explicitLayerKey ||
      (_active ? _layerKey : null);
    if (!layerId) continue;
    layersSeen.add(layerId);
    if (!shouldSeedIds) {
      itemCount += 1;
      continue;
    }
    const set = getOrCreateLayerSet(layerId);
    let addedAny = false;
    const addKey = (val) => {
      if (val === null || val === undefined) return;
      const str = typeof val === 'string' ? val.trim() : String(val).trim();
      if (!str) return;
      set.add(str);
      addedAny = true;
    };
    addKey(item.id);
    if (item.icao24 !== undefined && item.icao24 !== null) {
      const hex = String(item.icao24).trim();
      if (hex) {
        set.add(hex);
        const lower = hex.toLowerCase();
        if (lower !== hex) set.add(lower);
        addedAny = true;
      }
    }
    addKey(item.vesselId);
    addKey(item.mmsi);
    addKey(item.noradId);
    if (addedAny) itemCount += 1;
  }

  let resolvedLayers = null;
  let resolvedLayerKey;
  if (Array.isArray(meta.layers) && meta.layers.length > 0) {
    resolvedLayers = normalizeLayerList(meta.layers);
    resolvedLayerKey = resolvedLayers.length === 1 ? resolvedLayers[0] : null;
  } else if ('layerKey' in meta) {
    resolvedLayerKey = explicitLayerKey;
    resolvedLayers = explicitLayerKey ? [explicitLayerKey] : null;
  } else if (layersSeen.size === 1) {
    resolvedLayerKey = layersSeen.values().next().value;
    resolvedLayers = [resolvedLayerKey];
  } else if (layersSeen.size > 1) {
    resolvedLayerKey = null;
    resolvedLayers = [...layersSeen];
  } else {
    resolvedLayerKey = _active ? _layerKey : null;
    resolvedLayers = _active && _layers ? [..._layers] : null;
  }

  const targetSet = buildTargetLayerSet(resolvedLayers);
  const resolvedMode = normalizeSpotlightMode(
    'mode' in meta ? meta.mode : (meta.spec?.mode ?? 'spotlight'),
    Boolean(targetSet),
  );

  _active = true;
  _revision += 1;
  _mode = resolvedMode;
  _layerKey = resolvedLayerKey;
  _layers = resolvedLayers ? Object.freeze(resolvedLayers) : null;
  _targetLayerSet = targetSet;
  _label =
    'label' in meta
      ? typeof meta.label === 'string'
        ? meta.label.trim()
        : String(meta.label ?? '')
      : _label;
  if ('label' in meta || 'labelWords' in meta)
    _labelWords = deepFreezeShallowSpec(meta.labelWords);
  _matchField =
    'matchField' in meta
      ? typeof meta.matchField === 'string' && meta.matchField.trim()
        ? meta.matchField.trim()
        : null
      : _matchField;
  _matchValue =
    'matchValue' in meta
      ? meta.matchValue !== null &&
        meta.matchValue !== undefined &&
        String(meta.matchValue).trim()
        ? String(meta.matchValue).trim()
        : null
      : _matchValue;
  if ('spec' in meta) {
    _spec =
      meta.spec && typeof meta.spec === 'object'
        ? deepFreezeShallowSpec({ ...meta.spec, mode: resolvedMode })
        : null;
  }
  if ('predicate' in meta) {
    _predicate = typeof meta.predicate === 'function' ? meta.predicate : null;
  } else if ('spec' in meta) {
    _predicate = _spec ? buildSpotlightPredicate(_spec) : null;
  }
  resetLiveReconcileCounts();
  _matchCount = itemCount;
  notifyListeners();
  return _cachedState;
}

/**
 * Subscribe to spotlight state changes (set, refresh, clear).
 * @param {(state: object) => void} listener
 * @returns {() => void} Unsubscribe callback.
 */
export function subscribeSpotlight(listener) {
  if (typeof listener !== 'function') return () => {};
  _listeners.add(listener);
  return () => {
    _listeners.delete(listener);
  };
}

/**
 * Subscribe to live spotlight match count updates without triggering heavy
 * layer thinning/visibility invalidations.
 * @param {(state: {active: boolean, revision: number, mode: string, label: string, matchCount: number}) => void} listener
 * @returns {() => void} Unsubscribe callback.
 */
export function subscribeSpotlightCount(listener) {
  if (typeof listener !== 'function') return () => {};
  _countListeners.add(listener);
  return () => {
    _countListeners.delete(listener);
  };
}

/* ---------------- camera-independent flight interest score ---------------- */

const FL300_METERS = 9144; // 30,000 ft in meters

const SUPER_RARE_TYPES = Object.freeze([
  'a388',
  'a225',
  'a124',
  'c5m',
  'b52',
  'b748',
  'b744',
  'b74s',
  'conc',
  'sr71',
  'tr3b',
  'u2',
  'an22',
]);

const SPECIAL_CALLSIGN_PREFIXES = Object.freeze([
  'medevac',
  'lifeguard',
  'rescue',
  'ambul',
  'reach',
  'mercy',
  'angel',
  'guard',
  'uscg',
  'navy',
  'army',
  'usaf',
  'nato',
  'spar',
  'exec',
  'evac',
  'life',
  'hosp',
  'rch',
  'sam',
  'af1',
  'af2',
  'rrr',
]);

function matchesTypeList(typeCode, list) {
  if (typeof typeCode !== 'string') return false;
  for (let i = 0; i < list.length; i += 1) {
    if (equalsTrimmedIgnoreCase(typeCode, list[i])) return true;
  }
  return false;
}

/**
 * Camera-independent flight interest score in integer range `[0, 15]`.
 * Pure and zero-allocation so label arbitration can rank contacts without
 * camera thrashing or per-frame heap churn.
 *
 * Scoring:
 * - Heavy/widebody (`+4`), quadjet (`+5`), super/rare/fastjet/uav (`+6`)
 * - Active/long-haul route known (`+2`)
 * - Strong climb/descent (`|verticalRate| > 5 m/s`, `+2`)
 * - High cruise (`>= FL300` / 9,144 m, `+1`)
 * - Military / emergency / special / lifeguard / medevac callsign (`+3`)
 * - Informative callsign present (`+2`)
 * - Penalties: `onGround` (`-4`), `stale` (`-4`)
 * - Clamped to integer `[0, 15]`.
 *
 * @param {object|null|undefined} info Flight record (internal or analyst shape).
 * @returns {number} Integer in `[0, 15]`.
 */
export function computeFlightInterestScore(info) {
  if (!info || typeof info !== 'object') return 0;
  let score = 0;

  // 1. Heavy / widebody / super / rare type (+4 to +6)
  const klass =
    typeof info.aircraftClass === 'string'
      ? info.aircraftClass
      : typeof info.klass === 'string'
        ? info.klass
        : '';
  const typeCode = typeof info.typeCode === 'string' ? info.typeCode : '';

  if (
    matchesTypeList(typeCode, SUPER_RARE_TYPES) ||
    equalsTrimmedIgnoreCase(klass, 'fastjet') ||
    equalsTrimmedIgnoreCase(klass, 'uav') ||
    equalsTrimmedIgnoreCase(klass, 'tr3b') ||
    equalsTrimmedIgnoreCase(klass, 'super')
  ) {
    score += 6;
  } else if (equalsTrimmedIgnoreCase(klass, 'quadjet')) {
    score += 5;
  } else if (
    equalsTrimmedIgnoreCase(klass, 'widebody') ||
    equalsTrimmedIgnoreCase(klass, 'heavy') ||
    info.category === 6 ||
    equalsTrimmedIgnoreCase(info.category, 'a5')
  ) {
    score += 4;
  }

  // 2. Long-haul or active route known (+2)
  const hasRoute = Boolean(
    (info.route && (info.route.origin || info.route.destination)) ||
    info.routeOrigin ||
    info.routeDestination ||
    info.origin ||
    info.destination,
  );
  if (hasRoute) score += 2;

  // 3. Strong climb/descent (|verticalRate| > 5 m/s -> +2)
  const vrate = Number.isFinite(info.verticalRateMps)
    ? info.verticalRateMps
    : info.verticalRate;
  if (Number.isFinite(vrate) && Math.abs(vrate) > 5) score += 2;

  // 4. High cruise (>= FL300 -> +1)
  const altM = Number.isFinite(info.altitudeM) ? info.altitudeM : info.altitude;
  if (Number.isFinite(altM) && altM >= FL300_METERS) score += 1;

  // 5. Military / special / lifeguard / medevac callsign (+3)
  const callsign = typeof info.callsign === 'string' ? info.callsign : '';
  const isSpecial =
    info.military === true ||
    info.emergency === true ||
    (info.emergency && typeof info.emergency === 'object') ||
    equalsTrimmedIgnoreCase(info.emergencyKind, 'lifeguard') ||
    matchesAnyPrefix(callsign, SPECIAL_CALLSIGN_PREFIXES);
  if (isSpecial) score += 3;

  // 6. Informative callsign present (+2)
  if (hasInformativeCallsign(callsign)) score += 2;

  // 7. Ground / stale penalties
  if (info.onGround === true) score -= 4;
  if (info.stale === true) score -= 4;

  if (score <= 0) return 0;
  if (score >= 15) return 15;
  return score | 0;
}
