/**
 * @module vesselLabels
 * @description AIS type formatting and shared world-overlay policy retained
 * after the vessel cards moved out of their dedicated canvas renderer.
 */

import { cardClearance } from '../overlays/worldOverlayTokens.js';
import {
  normalizeVesselType,
  vesselKind,
  VESSEL_KIND_STYLES,
} from './vesselTypes.js';

export { normalizeVesselType };

export const VESSEL_OVERLAY_SOURCE_ID = 'ais-live-vessels';
/** Existing selector grid size; one ambient winner is retained per cell. */
export const VESSEL_LABEL_GRID_PX = 118;
/** Existing environment-default ceiling for ambient vessel rows. */
const VESSEL_DEFAULT_LABEL_LIMIT = 900;
/** Existing ambient vessel-card distance fade reaches zero at 5000 km. */
export const VESSEL_CARD_FADE_DISTANCE_M = 5_000_000;
/** Share of VESSEL_CARD_FADE_DISTANCE_M at which ambient cards begin to fade. */
const VESSEL_CARD_FADE_START_RATIO = 0.7;

/**
 * An aid to navigation's buoy and card accent: a bone white apart from every
 * ship type's colour.
 */
export const AID_TO_NAVIGATION_STYLE = Object.freeze({
  css: '#d9d2c0',
  accent: '217, 210, 192',
});

/** A distress beacon's mark and card accent: an alarm red. */
export const DISTRESS_BEACON_STYLE = Object.freeze({
  css: '#ff3030',
  accent: '255, 48, 48',
});

/**
 * The colour of each kind of record that is not a vessel (`nonVesselKind`):
 * stations and platforms share the aids' bone white, a search-and-rescue aircraft takes
 * the government vessels' grey and a distress beacon its alarm red.
 */
export const NON_VESSEL_STYLES = Object.freeze({
  aid: AID_TO_NAVIGATION_STYLE,
  station: AID_TO_NAVIGATION_STYLE,
  platform: AID_TO_NAVIGATION_STYLE,
  aircraft: VESSEL_KIND_STYLES.military,
  beacon: DISTRESS_BEACON_STYLE,
});

// The card text of a ship type lives with the other vessel facts.
export { displayVesselType } from './vesselFacts.js';

/**
 * AIS ship type → CSS hex colour its sprite is tinted with. The sprite and
 * the card take it from the vessel's kind (`vesselKind`), so they cannot
 * drift apart.
 */
export function vesselTypeCss(type) {
  return VESSEL_KIND_STYLES[vesselKind(type)].css;
}

/** AIS ship type → "r, g, b" accent string for the host card. */
export function accentForVesselType(type) {
  return VESSEL_KIND_STYLES[vesselKind(type)].accent;
}

/**
 * Derive the source's ambient cohort from the shipped selector grid. This is
 * an upper bound; the existing greedy 150 px separation usually yields fewer.
 * Selected vessels are protected and do not consume this budget.
 * @param {number} width CSS viewport width.
 * @param {number} height CSS viewport height.
 * @param {number} [rowLimit=900] Configured source row ceiling.
 * @returns {number}
 */
export function vesselOverlayCohortLimit(
  width,
  height,
  rowLimit = VESSEL_DEFAULT_LABEL_LIMIT,
) {
  const w = Number(width);
  const h = Number(height);
  const requested = Number(rowLimit);
  if (!(w > 0) || !(h > 0) || !(requested > 0)) return 0;
  const gridCapacity =
    Math.ceil(w / VESSEL_LABEL_GRID_PX) * Math.ceil(h / VESSEL_LABEL_GRID_PX);
  return Math.min(
    VESSEL_DEFAULT_LABEL_LIMIT,
    Math.floor(requested),
    gridCapacity,
  );
}

/**
 * Add host-owned layout, fade, collision and paint-lane fields to a formatted
 * vessel card. Ambient and selected cards share `ambient-card`, so the host's
 * protected selected rectangle excludes ambient cards while bypassing quotas.
 * @param {Object} card Source-formatted vessel card.
 * @param {number} [fadeDistance=5000000] Ambient distance-fade endpoint.
 * @returns {Object}
 */
export function applyVesselOverlayPolicy(
  card,
  fadeDistance = VESSEL_CARD_FADE_DISTANCE_M,
) {
  const selected = card?.selected === true;
  return {
    ...card,
    variant: selected ? 'selected' : 'card',
    protected: selected,
    collisionGroup: 'ambient-card',
    cardStyle: 'tactical',
    // Selected detail cards may move beside the contact to clear solid panels.
    // A selected card's leader starts close to its tight renderer-owned bracket.
    ...cardClearance(Number(card?.gapPx) || 10, {
      minGapPx: selected ? 20 : 12,
      verticalOnly: !selected,
      leaderInsetPx: selected ? 10 : 6,
    }),
    maxDistance: selected ? Number.POSITIVE_INFINITY : fadeDistance,
    distanceFadeStartRatio: VESSEL_CARD_FADE_START_RATIO,
    edgeFade: 'keyhole',
    horizonCull: true,
    terrainOcclusion: false,
    // Only keyed cards can resolve back to one actionable vessel.
    interactive: card?.actionable === true,
  };
}
