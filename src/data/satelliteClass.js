

/**
 * Class registry. `label` is the card/legend token, `color` the point color,
 * `blurb` the plain-language gloss for the legend tooltip.
 * @type {Readonly<Record<string, { label: string, color: string, blurb: string }>>}
 */
export const SATELLITE_CLASSES = Object.freeze({
  station: Object.freeze({
    label: 'STATION',

    color: '#fff6e5',
    blurb: 'Crewed stations and their visiting vehicles',
  }),
  nav: Object.freeze({
    label: 'NAV',

    color: '#4fd8ff',
    blurb: 'GNSS navigation — GPS, GLONASS, Galileo',
  }),
  geo: Object.freeze({
    label: 'GEO',

    color: '#c89bff',
    blurb: 'Geostationary belt — comms and weather, fixed over the equator',
  }),
  visual: Object.freeze({
    label: 'VISUAL',

    color: '#9fb3c4',
    blurb: 'Brightest naked-eye objects — CelesTrak visual group',
  }),
  comms: Object.freeze({
    label: 'COMMS',

    color: '#54697f',
    blurb: 'Broadband constellation shell — shown only in DENSE mode',
  }),
});

export const SATELLITE_CLASS_ORDER = Object.freeze(['station', 'nav', 'geo', 'visual', 'comms']);

const GROUP_CLASS = Object.freeze({
  stations: Object.freeze({ klass: 'station', subtype: null }),
  visual: Object.freeze({ klass: 'visual', subtype: null }),
  'gps-ops': Object.freeze({ klass: 'nav', subtype: 'GPS' }),
  glonass: Object.freeze({ klass: 'nav', subtype: 'GLONASS' }),
  galileo: Object.freeze({ klass: 'nav', subtype: 'GALILEO' }),
  geo: Object.freeze({ klass: 'geo', subtype: null }),
  dense: Object.freeze({ klass: 'comms', subtype: 'STARLINK' }),
});

const FALLBACK = Object.freeze({ klass: 'visual', subtype: null });

const ISS_CLASS = Object.freeze({ klass: 'station', subtype: 'ISS' });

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
 * @param {{ isIss?: boolean }} [options] Whether this is the ISS.
 * @returns {string} Display label.
 */
export function satelliteClassLabel(group, { isIss = false } = {}) {
  const { klass, subtype } = satelliteClassOf(group, { isIss });
  const base = SATELLITE_CLASSES[klass].label;
  return subtype ? `${base} · ${subtype}` : base;
}

/**
 * Tally satellites into a class → count record.
 * Split from the legend builder so the counting rule stays independent of how
 * the legend is presented. Entries may be bare group tags, or `{ group, isIss }`
 * descriptors when the caller can identify the ISS — the tally classifies
 * through satelliteClassOf, so the legend and the card always agree.
 * @param {Iterable<string|undefined|null|{group?: string, isIss?: boolean}>} entries
 *   One entry per satellite.
 * @returns {Record<string, number>} Class key → count.
 */
export function tallySatelliteClasses(entries) {
  const counts = Object.create(null);
  for (const entry of entries || []) {
    const descriptor = entry && typeof entry === 'object' ? entry : { group: entry };
    const { klass } = satelliteClassOf(descriptor.group, { isIss: descriptor.isIss });
    counts[klass] = (counts[klass] || 0) + 1;
  }
  return counts;
}

/**
 * Build the layer-row legend from a class tally.
 * Classes with no members are omitted so the legend never advertises a class
 * that is not on screen (COMMS only appears once DENSE is on).
 * @param {Record<string, number>} counts Class key → count (see tallySatelliteClasses).
 * @returns {Array<{ klass: string, label: string, color: string, blurb: string, count: number }>}
 *   Present classes in legend order.
 */
export function satelliteClassLegend(counts) {
  const result = [];
  for (const klass of SATELLITE_CLASS_ORDER) {
    const count = counts?.[klass];
    if (!(count > 0)) continue;
    const spec = SATELLITE_CLASSES[klass];
    result.push({ klass, label: spec.label, color: spec.color, blurb: spec.blurb, count });
  }
  return result;
}
