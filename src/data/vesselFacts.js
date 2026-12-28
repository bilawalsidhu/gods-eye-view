/**
 * @module vesselFacts
 * @description The facts a vessel is shown with (type, speed, course,
 * destination, MMSI, IMO number, size, position time), read the
 * same way for the map callout, the Context card and the Nearby rows, so all
 * three agree. Reads a layer record (`type`, `speed`, `course`,
 * `lastPositionEpoch`) or its Context record (`shipType`, `speedKts`,
 * `courseDeg`, `positionEpochSec`).
 */

import {
  nonVesselKind,
  normalizeMmsi,
  normalizeVesselType,
  typeTextFitsMark,
} from './vesselTypes.js';
import { sentenceCase } from './sentenceCase.js';
import { roundHeadingDegrees } from './headingDegrees.js';
import { formatNumber, msg, t } from '../i18n/index.js';

// Card text for the AIS type tokens (normalizeVesselType). The tokens stay English: the vessel
// kinds (`vesselKind`) and tests match on them.
const TYPE_DISPLAY_KEYS = Object.freeze({
  FISHING: msg('FISHING'),
  TOWING: msg('TOWING'),
  DREDGER: msg('DREDGER'),
  'DIVE OPS': msg('DIVE OPS'),
  MILITARY: msg('MILITARY'),
  SAILING: msg('SAILING'),
  PLEASURE: msg('PLEASURE'),
  PILOT: msg('PILOT'),
  SAR: msg('SAR'),
  TUG: msg('TUG'),
  'PORT TENDER': msg('PORT TENDER'),
  'ANTI-POLLUTION': msg('ANTI-POLLUTION'),
  'LAW ENFORCE': msg('LAW ENFORCE'),
  MEDICAL: msg('MEDICAL'),
  'HIGH-SPEED': msg('HIGH-SPEED'),
  PASSENGER: msg('PASSENGER'),
  CARGO: msg('CARGO'),
  TANKER: msg('TANKER'),
  OTHER: msg('OTHER'),
});

/**
 * Card-display form of a normalized AIS type: known tokens translate through
 * the catalog; free-text types and unknown codes render unchanged.
 * @param {string} type Raw AIS type.
 * @returns {string}
 */
export function displayVesselType(type) {
  const normalized = normalizeVesselType(type);
  const key = TYPE_DISPLAY_KEYS[normalized.toUpperCase()];
  return key ? t(key) : normalized;
}

const finite = (value) =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const positive = (value) => (finite(value) > 0 ? value : null);
const text = (value) => String(value ?? '').trim();

/**
 * A ship's IMO number ("IMO 9811000", 9811000) as its seven digits, or ''
 * when its check digit does not fit: crews type it into the transponder, and
 * a mistyped one names another ship or none.
 * @param {*} value
 * @returns {string}
 */
export function imoNumber(value) {
  const digits = text(value).replace(/^IMO\s*/i, '');
  if (!/^\d{7}$/.test(digits)) return '';
  let sum = 0;
  for (let i = 0; i < 6; i += 1) sum += (7 - i) * Number(digits[i]);
  return sum > 0 && sum % 10 === Number(digits[6]) ? digits : '';
}

/** A speed below this many knots is not moving. */
const VESSEL_MOVING_KN = 0.5;

/** A card's word for a record that is not a vessel and names no type. */
export const MARK_WORDS = Object.freeze({
  aid: msg('AID TO NAVIGATION'),
  station: msg('COAST STATION'),
  platform: msg('PLATFORM'),
  aircraft: msg('SAR AIRCRAFT'),
  beacon: msg('DISTRESS BEACON'),
});

/** The device a distress beacon's MMSI prefix names (ITU-R M.585). */
const BEACON_DEVICES = Object.freeze({
  970: 'AIS-SART',
  972: 'MOB',
  974: 'EPIRB',
});

export const beaconDevice = ({ mark, mmsi }) =>
  mark === 'beacon'
    ? (BEACON_DEVICES[normalizeMmsi(mmsi).slice(0, 3)] ?? '')
    : '';

/**
 * A vessel's facts, unknown ones null or ''. Speed is rounded to a tenth of
 * a knot and the course to whole degrees, as they are shown.
 * @param {Object} [record]
 * @returns {{typeToken: string, speedKn: number|null, courseDeg: number|null,
 *   destination: string, mmsi: string, imo: string, lengthM: number|null,
 *   beamM: number|null, positionTime: string, mark: string|null}}
 */
export function vesselFacts(record = {}) {
  const speed = finite(record?.speed ?? record?.speedKts);
  const rawType = record?.type ?? record?.shipType;
  const mark = nonVesselKind({ ...record, type: rawType });
  const epoch = finite(record?.lastPositionEpoch ?? record?.positionEpochSec);
  const date = epoch === null ? null : new Date(epoch * 1000);
  return {
    mark,
    typeToken:
      mark && !typeTextFitsMark(rawType, mark)
        ? ''
        : normalizeVesselType(rawType),
    speedKn: speed === null ? null : Math.round(speed * 10) / 10,
    // Course over ground only. Map callouts lead with heading (layers/vessels/cards.js).
    courseDeg: roundHeadingDegrees(finite(record?.course ?? record?.courseDeg)),
    destination: text(record?.destination),
    mmsi: text(record?.mmsi),
    imo: imoNumber(record?.imo),
    lengthM: positive(record?.length),
    beamM: positive(record?.beam),
    positionTime:
      date && !Number.isNaN(date.getTime())
        ? date.toISOString().slice(11, 19)
        : '',
  };
}

/**
 * What a vessels-layer Context card is when it is not a vessel: `aid`,
 * `station`, `platform`, `aircraft` or `beacon` ({@link nonVesselKind}), read
 * from the card's `modelSubject`. A card built without its record has none:
 * its MMSI then says, from its facts or its vessel id, so an aid's or a
 * station's card is never taken for a ship's. Null for a vessel and for
 * another layer's card.
 * @param {?{layerId?: string, modelSubject?: ?object, facts?: Array<object>,
 *   identity?: ?{id?: *, vesselId?: *}}} card
 * @returns {'aid'|'station'|'platform'|'aircraft'|'beacon'|null}
 */
export function cardNonVesselKind(card) {
  if (card?.layerId !== 'ais-live-vessels') return null;
  if (card.modelSubject) return nonVesselKind(card.modelSubject);
  const mmsi =
    card.facts?.find((fact) => fact.field === 'mmsi')?.value ??
    card.identity?.vesselId ??
    card.identity?.id;
  return nonVesselKind({ mmsi });
}

/** A mark's kind, worded by `word`, and a distress beacon's device: "Distress beacon · EPIRB". */
export function markLabel(facts, word) {
  const kind = word(MARK_WORDS[facts.mark]);
  const device = beaconDevice(facts);
  return device ? `${kind} · ${device}` : kind;
}

export function vesselTypeFact(facts) {
  if (facts.typeToken) {
    const key = TYPE_DISPLAY_KEYS[facts.typeToken.toUpperCase()];
    const value = sentenceCase(facts.typeToken);
    return key ? { value, words: { text: key, sentence: true } } : { value };
  }
  if (!facts.mark) return null;
  const kind = { text: MARK_WORDS[facts.mark], sentence: true };
  const device = beaconDevice(facts);
  return {
    value: markLabel(facts, sentenceCase),
    words: device
      ? { text: '{kind} · {device}', values: { kind, device } }
      : kind,
  };
}

/** The type or mark name in the active language for a Nearby row. */
export function vesselTypeLabel(facts) {
  if (facts.typeToken) return sentenceCase(displayVesselType(facts.typeToken));
  if (!facts.mark) return '';
  return markLabel(facts, (kind) => sentenceCase(t(kind)));
}

/** A speed in knots for the card and the rows ("8.3 kt"). */
function vesselSpeedText(speedKn) {
  return t('{n} kt', {
    n: formatNumber(speedKn, { maximumFractionDigits: 1 }),
  });
}

/** A vessel's size in metres: "144 × 23 m", or its length alone. */
export function vesselSizeFact({ lengthM, beamM }) {
  if (lengthM === null) return null;
  const en = (n) => n.toLocaleString('en-US', { maximumFractionDigits: 1 });
  return beamM === null
    ? {
        value: `${en(lengthM)} m`,
        words: { text: msg('{n} m'), values: { n: lengthM } },
      }
    : {
        value: `${en(lengthM)} × ${en(beamM)} m`,
        words: {
          text: msg('{length} × {beam} m'),
          values: { length: lengthM, beam: beamM },
        },
      };
}

/**
 * The second line of a vessel's Nearby row: its type, its speed when moving
 * and where it is
 * bound ("Cargo · 8 kt · → GR JSY"). '' when none is known.
 */
export function vesselRowNote(record) {
  const facts = vesselFacts(record);
  const moving = facts.speedKn !== null && facts.speedKn >= VESSEL_MOVING_KN;
  return [
    vesselTypeLabel(facts),
    moving ? vesselSpeedText(facts.speedKn) : '',
    facts.destination ? `→ ${facts.destination}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
