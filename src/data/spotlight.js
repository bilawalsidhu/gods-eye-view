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
import { isAircraftLayer } from './aircraftLayerIds.js';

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
  /^(?:(?:please|highlight|spotlight|show|find|filter|only|all|every|the)\s+)+/;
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
  super: Object.freeze(['quadjet', 'super']),
  widebody: Object.freeze(['widebody', 'quadjet']),
  quadjet: Object.freeze(['quadjet']),
  airliner: Object.freeze(['airliner']),
  helicopter: Object.freeze(['helicopter']),
  heli: Object.freeze(['helicopter']),
  chopper: Object.freeze(['helicopter']),
  bizjet: Object.freeze(['bizjet']),
  'business jet': Object.freeze(['bizjet']),
  turboprop: Object.freeze(['turboprop']),
  light: Object.freeze(['light']),
  glider: Object.freeze(['glider']),
  fastjet: Object.freeze(['fastjet']),
  fighter: Object.freeze(['fastjet']),
  uav: Object.freeze(['uav']),
  drone: Object.freeze(['uav']),
});

function readRecordField(record, field) {
  if (!record || typeof record !== 'object') return undefined;
  const direct = record[field];
  if (direct !== undefined) return direct;
  // Bridge analyst field names <-> live internal layer record names.
  switch (field) {
    case 'operator':
      return record.airline;
    case 'airline':
      return record.operator;
    case 'aircraftClass':
      return record.klass;
    case 'klass':
      return record.aircraftClass;
    case 'altitudeM':
      return record.altitude;
    case 'speedMps':
      return record.velocity;
    case 'verticalRateMps':
      return record.verticalRate;
    case 'heading':
      return record.true_track;
    case 'routeOrigin':
      return record.origin ?? record.route?.origin?.code;
    case 'routeDestination':
      return record.destination ?? record.route?.destination?.code;
    default:
      return undefined;
  }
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

function matchesClass(layerId, record, targetClasses) {
  const klass =
    readRecordField(record, 'aircraftClass') ||
    (isAircraftLayer(layerId) &&
      (record.typeCode || record.category != null) &&
      classifyAircraft(record));
  if (typeof klass !== 'string') return false;
  for (let i = 0; i < targetClasses.length; i += 1) {
    if (equalsTrimmedIgnoreCase(klass, targetClasses[i])) return true;
  }
  return false;
}

/**
 * Compile a zero-allocation `(layerId, record) => boolean` predicate from a
 * spotlight spec so newly ingested live contacts match immediately (including
 * airline callsign prefix matching before adsbdb operator enrichment).
 *
 * @param {object} [spec]
 * @returns {((layerId: string, record: object) => boolean)|null}
 */
export function buildSpotlightPredicate(spec = {}) {
  if (!spec || typeof spec !== 'object') return null;

  const targetLayer =
    typeof spec.layerKey === 'string' && spec.layerKey.trim()
      ? spec.layerKey.trim()
      : typeof spec.layer === 'string' && spec.layer.trim()
        ? spec.layer.trim()
        : null;
  const allowedLayers =
    Array.isArray(spec.layers) && spec.layers.length > 0
      ? new Set(spec.layers.map((k) => String(k).trim()).filter(Boolean))
      : targetLayer
        ? new Set([targetLayer])
        : null;

  const checks = [];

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
    checks.push((layerId, record) => matchesClass(layerId, record, targets));
  }

  // 3) Analyst-style structured filters
  if (Array.isArray(spec.filters)) {
    for (const f of spec.filters) {
      if (!f || typeof f !== 'object' || !f.field || !f.op) continue;
      const field = String(f.field);
      const op = String(f.op);
      const rawVal = f.value;

      if (typeof rawVal === 'boolean') {
        checks.push((_layerId, record) => {
          const got = readRecordField(record, field);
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
        checks.push((_layerId, record) => {
          const value = readRecordField(record, field);
          if (value === null || value === undefined) return false;
          const got = Number(value);
          if (!Number.isFinite(got)) return false;
          if (op === 'gt') return got > rawVal;
          if (op === 'gte') return got >= rawVal;
          if (op === 'lt') return got < rawVal;
          if (op === 'lte') return got <= rawVal;
          if (op === 'eq') return got === rawVal;
          return got !== rawVal;
        });
      } else if (typeof rawVal === 'string' && rawVal.trim() !== '') {
        const lowerVal = rawVal.trim().toLowerCase();
        const isFlightOperator =
          (field === 'operator' || field === 'airline') &&
          (op === 'contains' || op === 'eq');
        const airlinePrefixes = isFlightOperator
          ? resolveAirlinePrefixes(rawVal).map((p) => p.toLowerCase())
          : [];
        const canonical = isFlightOperator ? resolveAirlineName(rawVal) : null;
        const lowerCanonical =
          canonical && canonical.toLowerCase() !== lowerVal
            ? canonical.toLowerCase()
            : null;
        checks.push((_layerId, record) => {
          const got = readRecordField(record, field);
          if (typeof got === 'string') {
            if (op === 'contains' && includesIgnoreCase(got, lowerVal))
              return true;
            if (op === 'eq' && equalsTrimmedIgnoreCase(got, lowerVal))
              return true;
            if (op === 'neq') return !equalsTrimmedIgnoreCase(got, lowerVal);
            if (
              lowerCanonical &&
              op === 'contains' &&
              includesIgnoreCase(got, lowerCanonical)
            )
              return true;
          }
          if (airlinePrefixes.length > 0) {
            if (matchesAnyPrefix(record.callsign, airlinePrefixes)) return true;
          }
          return false;
        });
      }
    }
  }

  // 4) Free-text query fallback when no structured filters/operator/prefix/class were added
  if (
    checks.length === 0 &&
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
    const stripped = lowerQuery
      .replace(QUERY_LEAD_NOISE, '')
      .replace(QUERY_VEHICLE_TAIL, '')
      .replace(QUERY_CARRIER_TAIL, '')
      .trim();
    const classTargets = classTargetsFor(stripped);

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
      const knownType = classifyAircraft({ typeCode: needle }) !== 'unknown';
      checks.push((layerId, record) => {
        if (knownType && isAircraftLayer(layerId))
          return equalsTrimmedIgnoreCase(record.typeCode, needle);
        if (includesIgnoreCase(record.callsign, needle)) return true;
        if (includesIgnoreCase(record.name, needle)) return true;
        if (includesIgnoreCase(readRecordField(record, 'operator'), needle))
          return true;
        if (includesIgnoreCase(record.shipType, needle)) return true;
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

  return (layerId, record) => {
    if (!record || typeof record !== 'object') return false;
    if (allowedLayers && layerId && !allowedLayers.has(layerId)) return false;
    for (let i = 0; i < checks.length; i += 1) {
      if (!checks[i](layerId, record)) return false;
    }
    return true;
  };
}

/* ---------------- singleton spotlight state ---------------- */

let _active = false;
let _revision = 0;
let _label = '';
let _labelWords = null;
let _layerKey = null;
let _matchField = null;
let _matchValue = null;
let _spec = null;
let _predicate = null;
let _matchCount = 0;

/** @type {Map<string, Set<string>>} */
const _matchIdsByLayer = new Map();
/** @type {Set<(state: object) => void>} */
const _listeners = new Set();

function freezeStateSnapshot() {
  return Object.freeze({
    active: _active,
    revision: _revision,
    label: _label,
    labelWords: _labelWords,
    layerKey: _layerKey,
    matchField: _matchField,
    matchValue: _matchValue,
    matchCount: _matchCount,
    spec: _spec,
  });
}

let _cachedState = freezeStateSnapshot();

function deepFreezeShallowSpec(spec) {
  if (!spec || typeof spec !== 'object') return null;
  if (Array.isArray(spec))
    return Object.freeze(spec.map(deepFreezeShallowSpec));
  const out = {};
  for (const [k, v] of Object.entries(spec)) {
    out[k] = v && typeof v === 'object' ? deepFreezeShallowSpec(v) : v;
  }
  return Object.freeze(out);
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

function notifyListeners() {
  _cachedState = freezeStateSnapshot();
  for (const listener of _listeners) {
    try {
      listener(_cachedState);
    } catch {
      /* Subscribers must not break spotlight updates. */
    }
  }
}

/**
 * Activate or replace the active semantic spotlight.
 *
 * @param {object} [input]
 * @param {string} [input.label] Human-readable HUD chip text (e.g. `"Delta flights"`).
 * @param {string|null} [input.layerKey] Targeted layer id, or `null` for multi-layer.
 * @param {Map<string, Iterable<string|number>>|Record<string, Iterable<string|number>>|null} [input.matchIdsByLayer]
 * @param {string|null} [input.matchField]
 * @param {string|null} [input.matchValue]
 * @param {((layerId: string, record: object) => boolean)|null} [input.predicate]
 * @param {object|null} [input.spec]
 * @returns {object} Frozen spotlight state summary.
 */
export function setSpotlight({
  label = '',
  layerKey = null,
  matchIdsByLayer = null,
  matchField = null,
  matchValue = null,
  predicate = null,
  spec = null,
} = {}) {
  _active = true;
  _revision += 1;
  _labelWords = null;
  _label = typeof label === 'string' ? label.trim() : String(label ?? '');
  _layerKey =
    typeof layerKey === 'string' && layerKey.trim() ? layerKey.trim() : null;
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
  _matchCount = populateMatchIds(matchIdsByLayer);
  notifyListeners();
  return _cachedState;
}

/**
 * Clear the active spotlight and restore full emphasis everywhere.
 * Idempotent: returns `false` without bumping revision if already inactive.
 * @returns {boolean} True when an active spotlight was cleared.
 */
export function clearSpotlight() {
  if (!_active) return false;
  _active = false;
  _revision += 1;
  _label = '';
  _labelWords = null;
  _layerKey = null;
  _matchField = null;
  _matchValue = null;
  _spec = null;
  _predicate = null;
  _matchCount = 0;
  clearAllLayerSets();
  notifyListeners();
  return true;
}

/** @returns {boolean} True when a semantic spotlight is active. */
export function isSpotlightActive() {
  return _active;
}

/** @returns {number} Monotonic counter bumped on every set, clear, or refresh. */
export function getSpotlightRevision() {
  return _revision;
}

/**
 * Read-only frozen snapshot of the current spotlight state. Cached across
 * reads for zero-allocation polling.
 */
export function getSpotlightState() {
  return _cachedState;
}

/**
 * True when spotlight is active AND either applies across all layers
 * (`layerKey === null`) or specifically targets `layerId`.
 *
 * @param {string} layerId
 * @returns {boolean}
 */
export function hasLayerSpotlight(layerId) {
  if (!_active) return false;
  if (_layerKey === null) return true;
  return _layerKey === layerId;
}

/**
 * Zero-allocation O(1) membership test for hot render and label loops.
 *
 * Checks the per-layer canonical ID `Set` first, then falls back to the
 * optional compiled zero-allocation record predicate so newly ingested
 * contacts highlight immediately.
 *
 * @param {string} layerId
 * @param {string|number|null|undefined} entityId
 * @param {object} [record]
 * @returns {boolean}
 */
export function isSpotlightMatch(layerId, entityId, record) {
  if (!_active) return false;
  if (_layerKey !== null && _layerKey !== layerId) return false;
  const set = _matchIdsByLayer.get(layerId);
  if (set && entityId !== null && entityId !== undefined) {
    if (typeof entityId === 'string') {
      if (set.has(entityId)) return true;
    } else if (set.has(String(entityId))) {
      return true;
    }
  }
  if (_predicate && record) {
    return Boolean(_predicate(layerId, record));
  }
  return false;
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

  let resolvedLayerKey;
  if ('layerKey' in meta) {
    resolvedLayerKey = explicitLayerKey;
  } else if (Array.isArray(meta.layers)) {
    resolvedLayerKey =
      meta.layers.length === 1 ? String(meta.layers[0]).trim() || null : null;
  } else if (layersSeen.size === 1) {
    resolvedLayerKey = layersSeen.values().next().value;
  } else if (layersSeen.size > 1) {
    resolvedLayerKey = null;
  } else {
    resolvedLayerKey = _active ? _layerKey : null;
  }

  _active = true;
  _revision += 1;
  _layerKey = resolvedLayerKey;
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
        ? deepFreezeShallowSpec(meta.spec)
        : null;
  }
  if ('predicate' in meta) {
    _predicate = typeof meta.predicate === 'function' ? meta.predicate : null;
  } else if ('spec' in meta) {
    _predicate = _spec ? buildSpotlightPredicate(_spec) : null;
  }
  _matchCount = itemCount;
  notifyListeners();
  return _cachedState;
}

/**
 * Subscribe to spotlight state changes.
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
