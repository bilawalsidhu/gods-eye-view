/**
 * Satellite labels and colours by CelesTrak source group, beneath the seven
 * classes.
 *
 * The class a satellite is filed under (STATIONS, IMAGING, TELECOM,
 * STARLINK, PROBES, DEBRIS or CLASSIFIED) is decided in src/layers/satellites/classes.js
 * from SATCAT, the UCS database, names and the group, and that module owns
 * each class's colour, legend label and toggle. This module keeps the
 * group-based layer: the constellation subtype a card adds to the class
 * (`TELECOM · GPS`, `STATIONS · ISS`; satelliteClassText), the group's own
 * label for a satellite with no class (satelliteClassLabel), and the colour
 * per group (satelliteClassColor), which the layer's base point styles use
 * where a satellite has no class (src/layers/satellites/policy.js).
 *
 * Deliberately Cesium-free: colors are CSS hex strings that the layer
 * converts once at module load, so this file stays unit-testable.
 */

import { t, msg } from '../i18n/index.js';
import {
  SATELLITE_CLASS_DISPLAY,
  satelliteOwner,
} from '../layers/satellites/classes.js';

/**
 * Class registry: the point color of each class. The card and legend text is
 * in CLASS_DISPLAY_KEYS.
 * @type {Readonly<Record<string, { color: string }>>}
 */
export const SATELLITE_CLASSES = Object.freeze({
  station: Object.freeze({
    // Warm white — "crewed", and the brightest class in the sky. Deliberately
    // NOT amber: 40-48deg amber is the app's known-military convention
    // (flights.js MIL_TINT / militaryFlights.js MIL_ICON_COLOR) and must not
    // leak into another domain. Slightly warm so it also separates from the
    // pure white the civilian air fleet draws in.
    color: '#fff6e5',
  }),
  nav: Object.freeze({
    // Cyan — the strongest accent goes to the class users actually name
    // ("how many GPS satellites are up?"). Takes over the slot the catch-all
    // VISUAL group used to occupy, so this adds no new hue to the app.
    color: '#4fd8ff',
  }),
  geo: Object.freeze({
    // Violet, unchanged. Already the app's "space" semantic (the detection
    // overlay paints the SAT tier #bda4ff), and the geostationary belt draws
    // as one clean equatorial ring at globe scale.
    color: '#c89bff',
  }),
  visual: Object.freeze({
    // Muted blue-gray. This is the catch-all bucket, so it gives up the bright
    // cyan it used to hold and recedes behind the three classes that mean
    // something. Still well clear of the dense shell by luminance.
    color: '#9fb3c4',
  }),
  comms: Object.freeze({
    // Dim slate — thousands of these appear in DENSE mode. They must read as
    // texture behind the core catalog, never compete with it. Rec.601 luma
    // ~0.40 against VISUAL's ~0.69 keeps the two separable even when the
    // NVG/FLIR shaders collapse the scene to a single channel.
    color: '#54697f',
  }),
});

// What the card and legend show for each class.
const CLASS_DISPLAY_KEYS = Object.freeze({
  station: Object.freeze({
    label: msg('STATION'),
    blurb: msg('Crewed stations and their visiting vehicles'),
  }),
  nav: Object.freeze({
    label: msg('NAV'),
    blurb: msg('GNSS navigation — GPS, GLONASS, Galileo'),
  }),
  geo: Object.freeze({
    label: msg('GEO'),
    blurb: msg(
      'Geostationary belt — comms and weather, fixed over the equator',
    ),
  }),
  visual: Object.freeze({
    label: msg('VISUAL'),
    blurb: msg('Brightest naked-eye objects — CelesTrak visual group'),
  }),
  comms: Object.freeze({
    label: msg('COMMS'),
    blurb: msg('Broadband constellation shell — shown only in DENSE mode'),
  }),
});

/**
 * CelesTrak group tag → { class, subtype }. Subtype names the specific
 * constellation so the card can read "NAV · GPS" rather than a bare "NAV".
 * Keys must stay in sync with CATALOG_GROUPS + the 'dense' tag in satellites.js.
 */
const GROUP_CLASS = Object.freeze({
  stations: Object.freeze({ klass: 'station', subtype: null }),
  visual: Object.freeze({ klass: 'visual', subtype: null }),
  'gps-ops': Object.freeze({ klass: 'nav', subtype: 'GPS' }),
  glonass: Object.freeze({ klass: 'nav', subtype: 'GLONASS' }),
  'glo-ops': Object.freeze({ klass: 'nav', subtype: 'GLONASS' }),
  galileo: Object.freeze({ klass: 'nav', subtype: 'GALILEO' }),
  beidou: Object.freeze({ klass: 'nav', subtype: 'BEIDOU' }),
  geo: Object.freeze({ klass: 'geo', subtype: null }),
  dense: Object.freeze({ klass: 'comms', subtype: 'STARLINK' }),
  starlink: Object.freeze({ klass: 'comms', subtype: 'STARLINK' }),
  oneweb: Object.freeze({ klass: 'comms', subtype: 'ONEWEB' }),
  kuiper: Object.freeze({ klass: 'comms', subtype: 'KUIPER' }),
  qianfan: Object.freeze({ klass: 'comms', subtype: 'QIANFAN' }),
  'iridium-NEXT': Object.freeze({ klass: 'comms', subtype: 'IRIDIUM' }),
  spire: Object.freeze({ klass: 'visual', subtype: 'SPIRE' }),
  noaa: Object.freeze({ klass: 'visual', subtype: 'NOAA' }),
  goes: Object.freeze({ klass: 'visual', subtype: 'GOES' }),
  military: Object.freeze({ klass: 'visual', subtype: null }),
  // New launches: nothing is known of them yet beyond the class their name
  // and SATCAT record give, so the group adds no subtype.
  'last-30-days': Object.freeze({ klass: 'visual', subtype: null }),
});

/** GNSS constellations that trigger sibling constellation highlighting on selection. */
export const GNSS_CONSTELLATIONS = Object.freeze(
  new Set(['gps', 'galileo', 'glonass', 'beidou']),
);

/** Whether a canonical constellation slug is one of the four global GNSS constellations. */
export function isGnssConstellation(constellation) {
  return (
    typeof constellation === 'string' && GNSS_CONSTELLATIONS.has(constellation)
  );
}

/** Group tag or CelesTrak path → canonical constellation slug. */
const GROUP_CONSTELLATION = Object.freeze({
  'gps-ops': 'gps',
  glonass: 'glonass',
  'glo-ops': 'glonass',
  galileo: 'galileo',
  beidou: 'beidou',
  dense: 'starlink',
  starlink: 'starlink',
  oneweb: 'oneweb',
  kuiper: 'kuiper',
  qianfan: 'qianfan',
  'iridium-NEXT': 'iridium',
  spire: 'spire',
  noaa: 'noaa',
  goes: 'goes',
  planet: 'planet',
});

/** Name patterns for constellation resolution regardless of which CelesTrak group won dedupe. */
const CONSTELLATION_NAME_PATTERNS = Object.freeze([
  ['gps', /^(?:GPS\b|NAVSTAR\b)/i],
  ['glonass', /^(?:GLONASS\b|COSMOS\s+\d+\s*\(?GLONASS)/i],
  ['galileo', /^(?:GALILEO\b|GSAT0\d)/i],
  ['beidou', /^BEIDOU\b/i],
  ['starlink', /^STARLINK\b/i],
  ['oneweb', /^ONEWEB\b/i],
  ['kuiper', /^KUIPER\b/i],
  ['qianfan', /^QIANFAN\b/i],
  ['iridium', /^IRIDIUM\b/i],
  ['spire', /^(?:LEMUR|SPIRE)\b/i],
  ['noaa', /^NOAA[ -]?\d/i],
  ['goes', /^GOES[ -]?\d/i],
  ['planet', /^(?:FLOCK|SKYSAT|PELICAN|SUPERDOVE|DOVE\b)/i],
]);

/** Canonical constellation slug → uppercase card subtype text. */
const CONSTELLATION_SUBTYPE = Object.freeze({
  gps: 'GPS',
  glonass: 'GLONASS',
  galileo: 'GALILEO',
  beidou: 'BEIDOU',
  starlink: 'STARLINK',
  oneweb: 'ONEWEB',
  kuiper: 'KUIPER',
  qianfan: 'QIANFAN',
  iridium: 'IRIDIUM',
  spire: 'SPIRE',
  noaa: 'NOAA',
  goes: 'GOES',
  planet: 'PLANET',
  iss: 'ISS',
  tiangong: 'TIANGONG',
});

/**
 * Fallback ISO 3166-1 alpha-2 country code for constellations whose satellites
 * may lack UCS/SATCAT records (for example newly launched groups with `satcat: false`).
 * Multinational constellations (Galileo/ESA, ISS) intentionally stay null.
 */
const CONSTELLATION_COUNTRY_CODE = Object.freeze({
  gps: 'US',
  glonass: 'RU',
  beidou: 'CN',
  starlink: 'US',
  oneweb: 'GB',
  kuiper: 'US',
  qianfan: 'CN',
  iridium: 'US',
  spire: 'US',
  noaa: 'US',
  goes: 'US',
  planet: 'US',
  tiangong: 'CN',
});

/**
 * Mission-group aliases passed in a temporary array to `classifySatellite()`
 * for extra groups not listed in `classes.js` `GROUP_CLASS`. Preserves real
 * `sat.groups` on the catalog entry while preventing unnamed members of
 * telecom/imaging constellations from falling back to `probes`.
 */
const EXTRA_GROUP_CLASS_ALIAS = Object.freeze({
  beidou: 'galileo',
  oneweb: 'geo',
  kuiper: 'geo',
  qianfan: 'geo',
  'iridium-NEXT': 'geo',
  spire: 'resource',
  noaa: 'weather',
  goes: 'weather',
});

/**
 * Resolve a satellite's canonical constellation slug (e.g. `'gps'`, `'beidou'`,
 * `'oneweb'`) from all real group memberships and its name so dedupe priority
 * (e.g. a BeiDou satellite also appearing in `visual` or `geo`) never loses its
 * constellation identity.
 * @param {{noradId?: number, name?: string, group?: string|null, groups?: string[]|null}} input
 * @returns {string|null}
 */
export function resolveSatelliteConstellation({
  noradId,
  name = '',
  group = null,
  groups = null,
} = {}) {
  if (noradId === 25544) return 'iss';
  if (noradId === 48274) return 'tiangong';
  const memberships = Array.isArray(groups) && groups.length ? groups : [group];
  for (const membership of memberships) {
    if (membership && GROUP_CONSTELLATION[membership]) {
      return GROUP_CONSTELLATION[membership];
    }
  }
  const label = String(name || '').trim();
  if (label) {
    for (const [slug, pattern] of CONSTELLATION_NAME_PATTERNS) {
      if (pattern.test(label)) return slug;
    }
  }
  return null;
}

/**
 * Resolve a satellite's ISO 3166-1 alpha-2 country code using `satelliteOwner()`
 * precedence (UCS → SATCAT → Starlink) with constellation fallback when neither
 * catalog carries a record yet.
 * @param {{ucs?: object|null, satcat?: object|null, satelliteClass?: string|null, constellation?: string|null}} input
 * @returns {string|null}
 */
export function resolveSatelliteCountryCode({
  ucs = null,
  satcat = null,
  satelliteClass = null,
  constellation = null,
} = {}) {
  const owner = satelliteOwner({ ucs, satcat, satelliteClass });
  if (owner?.countryCode) return owner.countryCode;
  // An explicit multinational/organisation owner from UCS or SATCAT (e.g. ESA)
  // is authoritative and must not be overwritten with a fallback country.
  if (owner?.label) return null;
  return constellation
    ? (CONSTELLATION_COUNTRY_CODE[constellation] ?? null)
    : null;
}

/**
 * Compute orbit class (`'LEO'|'MEO'|'GEO'|'HEO'`) from a `satellite.js` satrec,
 * matching `describeSatellite()` in `records.js`.
 * @param {{no?: number, ecco?: number}|null|undefined} satrec
 * @returns {'LEO'|'MEO'|'GEO'|'HEO'|null}
 */
export function satelliteOrbitClass(satrec) {
  const meanMotion = Number(satrec?.no); // radians per minute
  const eccentricity = Number(satrec?.ecco);
  const periodMin = meanMotion > 0 ? (2 * Math.PI) / meanMotion : Number.NaN;
  if (!Number.isFinite(periodMin)) return null;
  if (Number.isFinite(eccentricity) && eccentricity > 0.25) return 'HEO';
  if (periodMin < 128) return 'LEO';
  if (Math.abs(periodMin - 1436) < 30) return 'GEO';
  if (periodMin <= 1406) return 'MEO';
  return null;
}

/**
 * Build the temporary group-membership list passed to `classifySatellite()`,
 * appending recognized mission-group aliases for extra groups without mutating
 * the satellite's real `groups` array.
 * @param {string[]|null|undefined} groups
 * @returns {string[]}
 */
export function classificationGroupsFor(groups) {
  if (!Array.isArray(groups) || !groups.length) return [];
  let expanded = null;
  for (const tag of groups) {
    const alias = EXTRA_GROUP_CLASS_ALIAS[tag];
    if (alias && !groups.includes(alias)) {
      expanded ??= [...groups];
      if (!expanded.includes(alias)) expanded.push(alias);
    }
  }
  return expanded ?? groups;
}

/** Unknown groups fall back to the neutral bucket rather than vanishing. */
const FALLBACK = Object.freeze({ klass: 'visual', subtype: null });

/**
 * The ISS is always a STATION, whichever group ingested it. CelesTrak lists it
 * in `visual` as well as `stations`, and a catalog rebuild survives a partial
 * group outage — so a dropped stations feed would otherwise file the ISS under
 * VISUAL in both its label and the legend tally.
 */
const ISS_CLASS = Object.freeze({ klass: 'station', subtype: 'ISS' });

// Options made once: the overlay asks for every satellite's class per paint.
const IS_ISS = Object.freeze({ isIss: true });
const NOT_ISS = Object.freeze({ isIss: false });
const ISS_LOCALIZED = Object.freeze({ isIss: true, localize: true });
const ISS_RAW = Object.freeze({ isIss: true, localize: false });
const OTHER_LOCALIZED = Object.freeze({ isIss: false, localize: true });
const OTHER_RAW = Object.freeze({ isIss: false, localize: false });

/**
 * Resolve a satellite to its class key and constellation subtype. This is the
 * ONLY place the ISS special case lives; the label and the legend tally both
 * route through here so they can never disagree about what the ISS is.
 * @param {string|undefined|null} group CelesTrak group tag (see GROUP_CLASS).
 * @param {{ isIss?: boolean }} [options] Whether this satellite is the ISS.
 * @returns {{ klass: string, subtype: string|null }} Class key and subtype.
 */
export function satelliteClassOf(group, { isIss = false } = {}) {
  if (isIss) return ISS_CLASS;
  return GROUP_CLASS[group] || FALLBACK;
}

/**
 * Point color for a catalog group, as a CSS hex string.
 * @param {string|undefined|null} group CelesTrak group tag.
 * @returns {string} CSS hex color.
 */
export function satelliteClassColor(group) {
  return SATELLITE_CLASSES[satelliteClassOf(group).klass].color;
}

/**
 * Operator-facing class label for a satellite — the text field shown on the
 * tracked card and the detection overlay ("NAV · GPS", "GEO", "STATION · ISS").
 * The ISS is the one object named individually: it is the reason most people
 * open this layer, and its dot is already styled apart from its class.
 *
 * The ISS is always a STATION regardless of which group ingested it — see
 * satelliteClassOf, which owns that rule for every consumer.
 * @param {string|undefined|null} group CelesTrak group tag.
 * @param {{ isIss?: boolean, localize?: boolean }} [options] isIss: the ISS;
 *   localize: false keeps the English label (data for the AI tools).
 * @returns {string} Display label.
 */
export function satelliteClassLabel(
  group,
  { isIss = false, localize = true } = {},
) {
  const { klass, subtype } = satelliteClassOf(group, isIss ? IS_ISS : NOT_ISS);
  const label = CLASS_DISPLAY_KEYS[klass].label;
  const base = localize ? t(label) : label;
  return subtype ? joinedClassText(base, subtype) : base;
}

/**
 * `${base} · ${subtype}`, built once per pair: the detection overlay asks for
 * every satellite's class on every paint, and the pairs are few.
 */
const _joinedClassText = new Map();
function joinedClassText(base, subtype) {
  let bySubtype = _joinedClassText.get(base);
  if (!bySubtype) _joinedClassText.set(base, (bySubtype = new Map()));
  let text = bySubtype.get(subtype);
  if (text === undefined)
    bySubtype.set(subtype, (text = `${base} · ${subtype}`));
  return text;
}

/**
 * The class a satellite shows on its card, label, overlay and orbital
 * readout: its class (src/layers/satellites/classes.js) with the CelesTrak group's
 * subtype where one says more ("TELECOM · GPS", "STATIONS · ISS"). A subtype
 * that only repeats the class ("STARLINK · STARLINK") is dropped. Without a
 * class the group's label stands (satelliteClassLabel).
 * @param {string|null|undefined} satelliteClass Six-class id.
 * @param {string|undefined|null} group CelesTrak group tag.
 * @param {{ isIss?: boolean, localize?: boolean }} [options] As for
 *   satelliteClassLabel.
 * @returns {string} Display label.
 */
export function satelliteClassText(
  satelliteClass,
  group,
  { isIss = false, localize = true, constellation = null } = {},
) {
  const display = SATELLITE_CLASS_DISPLAY[satelliteClass];
  if (!display)
    return satelliteClassLabel(
      group,
      isIss
        ? localize
          ? ISS_LOCALIZED
          : ISS_RAW
        : localize
          ? OTHER_LOCALIZED
          : OTHER_RAW,
    );
  const base = localize ? t(display.label) : display.label;
  // Dead/debris objects show DEBRIS alone without a live constellation subtype.
  if (satelliteClass === 'debris') return base;
  const groupInfo = satelliteClassOf(group, isIss ? IS_ISS : NOT_ISS);
  const subtype =
    (isIss ? 'ISS' : null) ||
    groupInfo.subtype ||
    (constellation ? (CONSTELLATION_SUBTYPE[constellation] ?? null) : null);
  const isGnss =
    !isIss && (isGnssConstellation(constellation) || groupInfo.klass === 'nav');
  const displayLabel = isGnss ? CLASS_DISPLAY_KEYS.nav.label : display.label;
  const displayBase = isGnss
    ? localize
      ? t(displayLabel)
      : displayLabel
    : base;
  return subtype && subtype !== displayLabel
    ? joinedClassText(displayBase, subtype)
    : displayBase;
}
