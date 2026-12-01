/**
 * @module vesselFacts
 * @description The facts a vessel is shown with (type, speed, course,
 * destination, MMSI, size, position time and navigational status), read the
 * same way for the map callout, the Context card and the Nearby rows, so all
 * three agree. Reads a layer record (`type`, `speed`, `course`, `heading`,
 * `lastPositionEpoch`) or its Context record (`shipType`, `speedKts`,
 * `courseDeg`, `headingDeg`, `positionEpochSec`).
 */

import { normalizeVesselType } from './vesselTypes.js';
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

/** A speed below this many knots is not moving. */
export const VESSEL_MOVING_KN = 0.5;

/** AIS navigational status (ITU-R M.1371) as `anchor`, `moored` or ''. */
function navState(value) {
  if (value === 1 || value === '1' || /anchor/i.test(text(value)))
    return 'anchor';
  if (value === 5 || value === '5' || /moored/i.test(text(value)))
    return 'moored';
  return '';
}

/**
 * A vessel's facts, unknown ones null or ''. Speed is rounded to a tenth of
 * a knot and the course to whole degrees, as they are shown.
 * @param {Object} [record]
 * @returns {{typeToken: string, speedKn: number|null, courseDeg: number|null,
 *   destination: string, mmsi: string, lengthM: number|null,
 *   beamM: number|null, positionTime: string, navState: string}}
 */
export function vesselFacts(record = {}, { headingFirst = false } = {}) {
  const speed = finite(record?.speed ?? record?.speedKts);
  const heading = record?.heading ?? record?.headingDeg;
  const course = record?.course ?? record?.courseDeg;
  // The card's Course is the course over ground; the map callout points the
  // way the ship faces when it says.
  const direction = finite(
    headingFirst ? (heading ?? course) : (course ?? heading),
  );
  const epoch = finite(record?.lastPositionEpoch ?? record?.positionEpochSec);
  const date = epoch === null ? null : new Date(epoch * 1000);
  return {
    typeToken: normalizeVesselType(record?.type ?? record?.shipType),
    speedKn: speed === null ? null : Math.round(speed * 10) / 10,
    courseDeg: roundHeadingDegrees(direction),
    destination: text(record?.destination),
    mmsi: text(record?.mmsi),
    lengthM: positive(record?.length),
    beamM: positive(record?.beam),
    positionTime:
      date && !Number.isNaN(date.getTime())
        ? date.toISOString().slice(11, 19)
        : '',
    navState: navState(record?.navStatus),
  };
}

/** An all-capitals label in sentence case ("HIGH-SPEED" → "High-speed"). */
export function sentenceCase(label) {
  const shown = text(label);
  if (!/\p{Lu}/u.test(shown) || shown !== shown.toLocaleUpperCase())
    return shown;
  const lower = shown.toLocaleLowerCase();
  return lower[0].toLocaleUpperCase() + lower.slice(1);
}

/**
 * The type a vessel is shown as, in the active language: capitals on the
 * map callout, sentence case on the card and the rows. '' when unknown.
 */
export function vesselTypeLabel(facts, { capitals = false } = {}) {
  const shown = facts.typeToken ? displayVesselType(facts.typeToken) : '';
  return capitals ? shown.toUpperCase() : sentenceCase(shown);
}

/** A speed in knots for the card and the rows ("8.3 kt"). */
export function vesselSpeedText(speedKn) {
  return t('{n} kt', {
    n: formatNumber(speedKn, { maximumFractionDigits: 1 }),
  });
}

/** A vessel's size in metres: "144 × 23 m", or its length alone. */
export function vesselSizeText({ lengthM, beamM }) {
  if (lengthM === null) return '';
  const n = (value) => formatNumber(value, { maximumFractionDigits: 1 });
  return beamM === null
    ? t('{n} m', { n: n(lengthM) })
    : t('{length} × {beam} m', { length: n(lengthM), beam: n(beamM) });
}

const NAV_STATE_WORDS = Object.freeze({
  anchor: msg('At anchor'),
  moored: msg('Moored'),
});

/** "At anchor" or "Moored" in the active language, '' for anything else. */
export function vesselNavStateText(state) {
  return NAV_STATE_WORDS[state] ? t(NAV_STATE_WORDS[state]) : '';
}

/**
 * The second line of a vessel's Nearby row: its type, its speed when moving
 * (else whether it is at anchor or moored, when it says), and where it is
 * bound ("Cargo · 8 kt · → GR JSY"). '' when none is known.
 */
export function vesselRowNote(record) {
  const facts = vesselFacts(record);
  const moving = facts.speedKn !== null && facts.speedKn >= VESSEL_MOVING_KN;
  return [
    vesselTypeLabel(facts),
    moving
      ? vesselSpeedText(facts.speedKn)
      : vesselNavStateText(facts.navState),
    facts.destination ? `→ ${facts.destination}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
