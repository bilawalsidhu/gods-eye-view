export const LAYER_ID = 'military-installations';

export const REQUEST_DEBOUNCE_MS = 180;

/** How far the view moves before the layer looks again (camera `changed`). */
export const CAMERA_CHANGED_THRESHOLD = 0.01;

export const MAX_RENDERED = 700;

export const GOOGLE_MILITARY_PLACE_TYPES = new Set(['military_base']);

export const COLOR_BY_CLASS = {
  airfield: '#5aa9ff',
  naval_base: '#48c7d5',
  range: '#d9a85d',
  military_land: '#9ca6b0',
  places_candidate: '#c58cff',
};

export const DISTANCE_PREFILTER_MARGIN_M = 5000;

/** A Contacts subject must move this far before its installation window moves. */
export const ANCHOR_REFRESH_M = 20_000;

/**
 * How many ambient installation callouts the Detection overlay may label at
 * an eye altitude, as `[altitudeM, cap]` stops from near to far. At or under
 * the first stop every named site in view may be labelled; at or over the
 * last none is, so from a country-wide view out to the globe the dots stand
 * alone under the country, state and city names. Between stops the cap is
 * interpolated in log altitude, so sites are named a few at a time, largest
 * first, as the eye descends.
 */
export const AMBIENT_LABEL_CAP_STOPS = Object.freeze([
  Object.freeze([75_000, Number.POSITIVE_INFINITY]),
  Object.freeze([120_000, 16]),
  Object.freeze([200_000, 10]),
  Object.freeze([350_000, 6]),
  Object.freeze([600_000, 3]),
  Object.freeze([1_000_000, 0]),
]);

/** The cap under the first stop's altitude, joined to the first finite cap. */
const AMBIENT_LABEL_NEAR_CAP = 24;

/**
 * Capped ambient callouts keep at least this far apart on screen (CSS px), so
 * the few a wide view names never pile up over one metro.
 */
export const AMBIENT_LABEL_MIN_SEPARATION_PX = 180;

/** The altitude ratio the eye must move before the cap is worked out again. */
export const AMBIENT_LABEL_HYSTERESIS_RATIO = 1.08;

/**
 * The most ambient installation callouts to label from `altitudeM`.
 * @param {number} altitudeM Eye altitude over the ellipsoid, metres.
 * @returns {number} A whole number, or Infinity where every site may be named.
 */
export function ambientLabelCapFor(altitudeM) {
  const altitude = Number(altitudeM);
  // An eye with no altitude names nothing rather than everything.
  if (!Number.isFinite(altitude)) return 0;
  const stops = AMBIENT_LABEL_CAP_STOPS;
  if (altitude <= stops[0][0]) return stops[0][1];
  const last = stops.length - 1;
  if (altitude >= stops[last][0]) return stops[last][1];
  for (let i = 0; i < last; i++) {
    const [nearM, nearCap] = stops[i];
    const [farM, farCap] = stops[i + 1];
    if (altitude > farM) continue;
    const from = Number.isFinite(nearCap) ? nearCap : AMBIENT_LABEL_NEAR_CAP;
    const t = Math.log(altitude / nearM) / Math.log(farM / nearM);
    return Math.max(0, Math.round(from + (farCap - from) * t));
  }
  return stops[last][1];
}

/**
 * The cap as a zoom holds it: worked out again only once the eye's altitude
 * has moved by AMBIENT_LABEL_HYSTERESIS_RATIO since it was last worked out,
 * so an eye resting on a step neither adds nor drops a callout frame to frame.
 * @returns {{capFor: function(number): number, reset: function(): void}}
 */
export function createAmbientLabelGate() {
  let heldAltitude = Number.NaN;
  let heldCap = 0;
  return {
    capFor(altitudeM) {
      const altitude = Number(altitudeM);
      if (!Number.isFinite(altitude) || altitude <= 0) {
        heldAltitude = Number.NaN;
        return (heldCap = ambientLabelCapFor(altitude));
      }
      const ratio = altitude / heldAltitude;
      if (
        ratio < AMBIENT_LABEL_HYSTERESIS_RATIO &&
        ratio > 1 / AMBIENT_LABEL_HYSTERESIS_RATIO
      )
        return heldCap;
      heldAltitude = altitude;
      return (heldCap = ambientLabelCapFor(altitude));
    },
    reset() {
      heldAltitude = Number.NaN;
      heldCap = 0;
    },
  };
}
