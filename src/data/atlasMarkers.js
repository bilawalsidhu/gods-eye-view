/**
 * @module data/atlasMarkers
 * @description Atlas marker sprites: pre-baked SVG icons for point layers that
 * stand a luminous head on a fine gradient stem above its ground anchor.
 *
 * Every sprite is built once per visual key and cached, so a layer rasterises
 * each into the shared GPU icon atlas once and never redraws a canvas per
 * frame. A stemmed sprite is symmetric about its ground point: the head and
 * stem fill its upper half and its lower half is transparent (never drawn
 * or picked). It is drawn centred on the ground position with
 * `rotationMode: 'axis'` along the local vertical (`atlasUpAxis`), so the
 * rotation turns it about the ground point and the stem leans with
 * perspective as a world-vertical line would, while the GPU
 * `scaleByDistance` curve shrinks head and stem together. Three shapes share the geometry:
 * - `atlasGlowStemSvg`: a rimless luminous glow head on a stem (metro views).
 *   Only this head is drawn turned: it is rotationally symmetric, so the turn
 *   never shows in it.
 * - `atlasBadgeStemSvg`: a dark circular badge with a fine coloured rim and
 *   a white glyph, optionally with focus brackets for the selected item.
 *   Street views and selected items draw it flat on the ground point
 *   (`stemUnits: 0`), never turned, so its glyph always stands upright.
 * - `atlasStemVariant`: which named stem length a view uses, from its height
 *   and pitch, with hysteresis so a view near a threshold does not flicker.
 *
 * A stem never pops. `atlasStemFactor` is a continuous curve of eye height
 * and pitch: 0 above the metro tier, rising to 1 through it, and back to 0
 * before the street tier takes over, so the flat street badge replaces a head
 * already on the ground. `createAtlasStemAnimator` eases the drawn stem toward
 * that curve over about a quarter of a second, so a layer switched on, a
 * flight's arrival and a wheel detent grow or sink the stem instead of jumping
 * it. Sprite layers draw the eased stem from a ladder of `ATLAS_STEM_STEPS`
 * baked lengths (`atlasStemUnits`): the shared GPU icon atlas holds a fixed
 * number of images and rasterises each once, so the ladder is short and each
 * length is built only when a view first draws it.
 */

import { hypot3 } from '../geo/vector.js';

/** Sprite width in SVG units; heads are drawn in the top 48 x 48 square. */
const UNITS = 48;
/** Raster scale over SVG units: a 48-unit sprite rasterises at 96 px. */
const RASTER = 2;

/**
 * How many baked stem lengths a sprite layer draws between flat and full.
 * Each is one image in the shared GPU icon atlas per accent (176 images in
 * all, never evicted), so this stays small: 12 lengths step a 24 px wide
 * sprite's stem by 4 CSS px.
 */
export const ATLAS_STEM_STEPS = 12;
/** A full stem's length in SVG units below the head centre. */
const FULL_STEM_UNITS = 96;
/** SVG units between two neighbouring baked stem lengths. */
export const ATLAS_STEM_STEP_UNITS = FULL_STEM_UNITS / ATLAS_STEM_STEPS;

/**
 * Stem lengths in SVG units below the head centre, by named variant, each one
 * of the baked lengths. A sprite drawn 24 CSS px wide shows half a unit per
 * pixel, so `full` stands the head 48 px above its ground point, `short`
 * 32 px and `rise` 16 px.
 */
export const ATLAS_STEM_UNITS = Object.freeze({
  none: 0,
  rise: 4 * ATLAS_STEM_STEP_UNITS,
  short: 8 * ATLAS_STEM_STEP_UNITS,
  full: FULL_STEM_UNITS,
});

/**
 * The baked stem length nearest a stem factor or a length in SVG units.
 * @param {number} value A factor (0..1) with `fromFactor`, else SVG units.
 * @param {boolean} [fromFactor=false] Whether `value` is a factor.
 * @returns {number} A baked length (SVG units), 0 for none.
 */
export function atlasStemUnits(value, fromFactor = false) {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const steps = fromFactor
    ? value * ATLAS_STEM_STEPS
    : value / ATLAS_STEM_STEP_UNITS;
  return (
    Math.min(ATLAS_STEM_STEPS, Math.max(0, Math.round(steps))) *
    ATLAS_STEM_STEP_UNITS
  );
}

/** Street badge stem length in SVG units below the badge centre. */
export const ATLAS_BADGE_STEM_UNITS = 50;

/**
 * The Atlas visual tiers, by eye height (m): globe and continental views
 * above `metroM` draw plain rimless dots; the metro tier below it stands
 * heads on stems; the street tier below `streetM` draws circular badges flat
 * on their ground points, with no stem.
 */
export const ATLAS_TIERS = Object.freeze({
  /** Globe <-> metro: stems start growing below this height. */
  metroM: 25_000,
  /** Metro <-> street: circular badges below this height. */
  streetM: 2_500,
});

/**
 * The camera `changed` threshold a layer re-reads its tier at while the view
 * moves: a 1 % change of eye height or of half the field of view, well inside
 * every tier's hysteresis band, so a continuous zoom crosses each tier as it
 * passes instead of when the camera settles.
 */
export const ATLAS_TIER_CHANGED_THRESHOLD = 0.01;

/**
 * Eye heights (m) and camera pitches (radians below the horizon) where stems
 * grow, shorten or disappear. There is no stem above the metro tier; a stem
 * grows from `rise` to `full` as the view descends, and shortens or drops as
 * the view steepens toward straight down.
 */
export const ATLAS_STEM_LIMITS = Object.freeze({
  /** At or above this height every stem is flush (no stem): the metro tier. */
  noneAboveM: ATLAS_TIERS.metroM,
  /** Above this height (and up to `noneAboveM`) stems are just rising. */
  riseAboveM: 19_000,
  /** Above this height (and up to `riseAboveM`) stems are short. */
  shortAboveM: 13_000,
  /** Views steeper than this pitch below the horizon draw no stem. */
  noneSteeperRad: (74 * Math.PI) / 180,
  /** Views steeper than this (up to `noneSteeperRad`) draw short stems. */
  shortSteeperRad: (58 * Math.PI) / 180,
  /** Fractional height hysteresis around each height threshold. */
  heightHysteresis: 0.06,
  /** Pitch hysteresis (radians) around each pitch threshold. */
  pitchHysteresisRad: (3 * Math.PI) / 180,
});

const ORDER = ['none', 'rise', 'short', 'full'];

/**
 * The stem variant a view draws, from its eye height and pitch, holding the
 * previous variant inside each threshold's hysteresis band.
 * @param {number} heightM Eye height above the ellipsoid (m).
 * @param {number} pitchRad Camera pitch (radians; -π/2 looks straight down).
 *   Not finite: judged by height alone.
 * @param {'none'|'rise'|'short'|'full'|null} [previous] The variant last
 *   drawn.
 * @returns {'none'|'rise'|'short'|'full'} The variant to draw.
 */
export function atlasStemVariant(heightM, pitchRad, previous = null) {
  const limits = ATLAS_STEM_LIMITS;
  const h = Number.isFinite(heightM) ? Math.max(0, heightM) : Infinity;
  const steep = Number.isFinite(pitchRad) ? Math.max(0, -pitchRad) : 0;
  const prev = ORDER.indexOf(previous);
  // A threshold leans toward the previous variant by its hysteresis: a view
  // already short stays short a little past the line, and so on.
  const heightLimit = (limit, rank) =>
    prev < 0
      ? limit
      : prev >= rank
        ? limit * (1 + limits.heightHysteresis)
        : limit * (1 - limits.heightHysteresis);
  const pitchLimit = (limit, rank) =>
    prev < 0
      ? limit
      : prev >= rank
        ? limit + limits.pitchHysteresisRad
        : limit - limits.pitchHysteresisRad;
  let rank = 3;
  if (h > heightLimit(limits.shortAboveM, 3)) rank = 2;
  if (h > heightLimit(limits.riseAboveM, 2)) rank = 1;
  // At or above the metro line: flat (an exact 25 km cold start included).
  if (h >= heightLimit(limits.noneAboveM, 1)) rank = 0;
  if (steep > pitchLimit(limits.shortSteeperRad, 3)) rank = Math.min(rank, 2);
  if (steep > pitchLimit(limits.noneSteeperRad, 1)) rank = 0;
  return ORDER[rank];
}

/**
 * Whether a view is in the street tier (circular badges), holding the
 * previous answer inside a ±12 % band around `streetM`.
 * @param {number} heightM Eye height above the ellipsoid (m).
 * @param {boolean} [previous=false] Whether the last view was.
 * @param {number} [streetM=ATLAS_TIERS.streetM] The street tier's ceiling.
 * @returns {boolean} Whether the view draws street badges.
 */
export function atlasStreetTier(
  heightM,
  previous = false,
  streetM = ATLAS_TIERS.streetM,
) {
  if (!Number.isFinite(heightM)) return false;
  return heightM < streetM * (previous ? 1.12 : 0.88);
}

/** Hermite ease of `x` from `from` (0) to `to` (1), clamped outside. */
function smoothstep(from, to, x) {
  const t = Math.max(0, Math.min(1, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

/**
 * Where the continuous stem curve (`atlasStemFactor`) rises and collapses.
 * The collapse ends at the height the street tier lets go of (`streetM` plus
 * its hysteresis), so a stem is on the ground at every height the flat street
 * badge can be drawn at, in either direction.
 */
export const ATLAS_STEM_CURVE = Object.freeze({
  /** Stems are full at and below this height (m), down to the collapse. */
  fullBelowM: 11_000,
  /** The collapse starts at this multiple of the street tier's ceiling. */
  collapseFromStreet: 1.8,
  /** ...and is complete at this multiple: the street tier's release line. */
  collapseToStreet: 1.12,
  /** Views steeper than this pitch below the horizon start to shorten. */
  shortenSteeperRad: (48 * Math.PI) / 180,
  /** Views at least this steep draw no stem (before the nadir singularity). */
  noneSteeperRad: (74 * Math.PI) / 180,
});

/**
 * How much of its full stem a view draws, 0..1, as a continuous function of
 * eye height and pitch: 0 at and above the metro tier, rising smoothly to 1
 * by `fullBelowM`, collapsing smoothly back to 0 on the approach to the
 * street tier, and attenuated smoothly to 0 as the view steepens toward
 * straight down. There is no height or pitch where it jumps.
 * @param {number} heightM Eye height above the ellipsoid (m).
 * @param {number} pitchRad Camera pitch (radians; -π/2 looks straight down).
 *   Not finite: judged by height alone.
 * @param {object} [options]
 * @param {number} [options.streetM=ATLAS_TIERS.streetM] The street tier's
 *   ceiling (m).
 * @param {boolean} [options.collapse=true] Collapse toward the street tier;
 *   false for a layer that draws no street badge and keeps its stems.
 * @returns {number} The stem factor, 0..1.
 */
export function atlasStemFactor(
  heightM,
  pitchRad,
  { streetM = ATLAS_TIERS.streetM, collapse = true } = {},
) {
  if (!Number.isFinite(heightM)) return 0;
  const curve = ATLAS_STEM_CURVE;
  const h = Math.max(0, heightM);
  let factor = 1 - smoothstep(curve.fullBelowM, ATLAS_TIERS.metroM, h);
  if (collapse)
    factor *= smoothstep(
      streetM * curve.collapseToStreet,
      streetM * curve.collapseFromStreet,
      h,
    );
  if (Number.isFinite(pitchRad))
    factor *=
      1 - smoothstep(curve.shortenSteeperRad, curve.noneSteeperRad, -pitchRad);
  return factor;
}

/** The stem animation's time constant (ms): 95 % of a move in about 250 ms. */
export const ATLAS_STEM_EASE_MS = 85;
/** Street badge scale/alpha ease-in/out duration (ms): smooth ~220 ms handoff. */
export const ATLAS_BADGE_EASE_MS = 220;
/** Quantized steps across the street badge handoff ramp (12 steps ≈ 60 fps). */
export const ATLAS_BADGE_STEPS = 12;
/** Starting scale of a street badge emerging from a ground glow orb. */
const BADGE_MIN_SCALE = 0.42;
/** Starting alpha of a street badge emerging from a ground glow orb. */
const BADGE_MIN_ALPHA = 0.5;
/** Largest frame gap (ms) one step eases over, so a still view never jumps. */
const STEM_EASE_MAX_STEP_MS = 50;
/** A drawn factor this close to its target has arrived. */
const STEM_EASE_EPSILON = 0.004;

/** Selection stem-collapse duration before blooming into the flat badge (ms). */
export const ATLAS_SELECT_COLLAPSE_MS = 240;
/** Elapsed time (ms) from click at which the camera flight is requested. */
export const ATLAS_SELECT_HANDOFF_MS = 160;
/** Deselection stem-regrowth duration back to the view's stem length (ms). */
export const ATLAS_SELECT_RELEASE_MS = 160;
/** Street-tier badge scale-up duration when already flat on the ground (ms). */
export const ATLAS_SELECT_STREET_SCALE_MS = 120;

/** Smoothstep [0, 1] -> [0, 1] for badge handoff easing. */
function easeBadge(t) {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/** Cubic ease-in-out [0, 1] -> [0, 1] matching the camera handoff curve. */
function easeInOutCubic(t) {
  const c = Math.max(0, Math.min(1, t));
  return c < 0.5 ? 4 * c * c * c : 1 - (-2 * c + 2) ** 3 / 2;
}

/** Cubic ease-out [0, 1] -> [0, 1] for deselection stem regrowth. */
function easeOutCubic(t) {
  const c = Math.max(0, Math.min(1, t));
  return 1 - (1 - c) ** 3;
}

function defaultReducedMotion() {
  try {
    return (
      globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ===
      true
    );
  } catch {
    return false;
  }
}

const IDLE_COLLAPSE_STATE = Object.freeze({
  phase: 'idle',
  factor: 0,
  units: 0,
  scale: 1,
  alpha: 1,
  badgeStep: 0,
});

/**
 * Per-layer selection collapse controller (`IDLE -> COLLAPSING -> BLOOMING -> HELD`
 * and `RELEASING -> IDLE`), shared by all four Atlas marker layer families.
 *
 * Holds at most two markers at a time: the newly selected marker descending its
 * stem (or blooming flat on the ground) and the previously selected marker
 * regrowing its stem back to the view's height. The camera flight callback
 * (`onHandoff`) fires once at `ATLAS_SELECT_HANDOFF_MS` (160 ms) from the
 * frame step, gated by a monotonic selection token so a cancelled or superseded
 * selection can never fly.
 *
 * @param {object} [options]
 * @param {() => number} [options.now] Clock (ms).
 * @param {() => boolean} [options.reducedMotion] Motion-reduction predicate.
 * @param {number} [options.bloomMs=ATLAS_BADGE_EASE_MS] Badge bloom duration (ms).
 * @param {number} [options.selectedScale=1] Settled selected badge scale.
 * @param {number} [options.streetStartScale=1] Initial scale when clicking a street badge.
 */
export function createAtlasSelectionCollapse({
  now = () => globalThis.performance?.now?.() ?? Date.now(),
  reducedMotion = defaultReducedMotion,
  bloomMs = ATLAS_BADGE_EASE_MS,
  selectedScale = 1,
  streetStartScale = 1,
} = {}) {
  let tokenCounter = 0;
  let active = null;
  let releasing = null;

  function activeSnapshot(a) {
    return {
      phase: a.phase,
      factor: a.factor,
      units: a.units,
      scale: a.scale,
      alpha: a.alpha,
      badgeStep: a.badgeStep,
    };
  }

  function releaseActive(tNow) {
    if (!active) return;
    const prev = active;
    prev.onHandoff = null;
    active = null;
    if (reducedMotion()) {
      releasing = null;
      return;
    }
    releasing = {
      id: prev.id,
      startMs: tNow,
      startFactor: prev.phase === 'collapsing' ? prev.factor : 0,
      startUnits: prev.phase === 'collapsing' ? prev.units : 0,
      factor: prev.phase === 'collapsing' ? prev.factor : 0,
      units: prev.phase === 'collapsing' ? prev.units : 0,
    };
  }

  return {
    /**
     * Begin or re-trigger selection for `id`.
     * @param {string} id Marker identifier.
     * @param {object} [options]
     * @param {number} [options.stemFactor=0] Current view stem factor (0..1).
     * @param {number} [options.stemUnits] Current view stem length (SVG units).
     * @param {boolean} [options.street=false] Whether the marker is a flat street badge.
     * @param {(() => void)|null} [options.onHandoff=null] Camera flight callback.
     * @param {boolean} [options.instant=false] Skip straight to HELD (e.g., off-screen pick).
     * @returns {{ignored: boolean, token: number}}
     */
    select(
      id,
      {
        stemFactor = 0,
        stemUnits,
        street = false,
        onHandoff = null,
        instant = false,
      } = {},
    ) {
      const tNow = now();
      if (active && active.id === id) {
        if (active.phase === 'collapsing' || active.phase === 'blooming') {
          return { ignored: true, token: active.token };
        }
        // Re-click in HELD: fire handoff immediately, nothing animates.
        if (typeof onHandoff === 'function') onHandoff();
        return { ignored: false, token: active.token };
      }

      // If `id` was regrowing, pick up from its current stem length.
      let effectiveFactor = Number.isFinite(stemFactor)
        ? Math.max(0, Math.min(1, stemFactor))
        : 0;
      let effectiveUnits =
        stemUnits !== undefined
          ? atlasStemUnits(stemUnits)
          : atlasStemUnits(effectiveFactor, true);
      if (releasing && releasing.id === id) {
        effectiveFactor = releasing.factor;
        effectiveUnits = releasing.units;
        releasing = null;
      }

      if (active) releaseActive(tNow);

      const token = ++tokenCounter;
      const reduced = instant || reducedMotion();
      const hasStem = !street && (effectiveFactor > 0 || effectiveUnits > 0);

      if (reduced) {
        active = {
          id,
          token,
          phase: 'held',
          startMs: tNow,
          startFactor: 0,
          startUnits: 0,
          factor: 0,
          units: 0,
          scale: selectedScale,
          alpha: 1,
          badgeStep: ATLAS_BADGE_STEPS,
          bloomDurationMs: 0,
          startScale: selectedScale,
          startAlpha: 1,
          handoffFired: true,
          onHandoff: null,
        };
        if (typeof onHandoff === 'function') onHandoff();
        return { ignored: false, token };
      }

      if (hasStem) {
        active = {
          id,
          token,
          phase: 'collapsing',
          startMs: tNow,
          startFactor:
            effectiveFactor > 0
              ? effectiveFactor
              : effectiveUnits / FULL_STEM_UNITS,
          startUnits: effectiveUnits,
          factor:
            effectiveFactor > 0
              ? effectiveFactor
              : effectiveUnits / FULL_STEM_UNITS,
          units: effectiveUnits,
          scale: 1,
          alpha: 1,
          badgeStep: 0,
          bloomDurationMs: bloomMs,
          startScale: BADGE_MIN_SCALE,
          startAlpha: BADGE_MIN_ALPHA,
          handoffFired: false,
          onHandoff: typeof onHandoff === 'function' ? onHandoff : null,
        };
        return { ignored: false, token };
      }

      // No stem (above 25 km, steep view, or street badge): skip collapse and
      // hand off at t = 0, then bloom into the selected badge.
      const isStreet = Boolean(street);
      const startScale = isStreet ? streetStartScale : BADGE_MIN_SCALE;
      const startAlpha = isStreet ? 1 : BADGE_MIN_ALPHA;
      const duration = isStreet ? ATLAS_SELECT_STREET_SCALE_MS : bloomMs;
      active = {
        id,
        token,
        phase: duration > 0 ? 'blooming' : 'held',
        startMs: tNow,
        startFactor: 0,
        startUnits: 0,
        factor: 0,
        units: 0,
        scale: duration > 0 ? startScale : selectedScale,
        alpha: duration > 0 ? startAlpha : 1,
        badgeStep: duration > 0 ? 0 : ATLAS_BADGE_STEPS,
        bloomDurationMs: duration,
        startScale,
        startAlpha,
        handoffFired: typeof onHandoff === 'function',
        onHandoff: null,
      };
      if (typeof onHandoff === 'function') onHandoff();
      return { ignored: false, token };
    },

    /**
     * Attach or update a flight handoff callback for the active selection
     * (used when focus is requested right after activation, e.g., via an event).
     * If no handoff has run yet for a stemless/blooming selection, or the marker
     * is already held, runs immediately. Ignores duplicates once a real handoff
     * has already run during collapsing/blooming.
     */
    attachHandoff(id, onHandoff) {
      if (typeof onHandoff !== 'function') return false;
      if (!active || active.id !== id) {
        onHandoff();
        return true;
      }
      if (active.phase === 'collapsing' && !active.handoffFired) {
        active.onHandoff = onHandoff;
        return true;
      }
      if (active.phase === 'held' || !active.handoffFired) {
        active.handoffFired = true;
        onHandoff();
        return true;
      }
      // Already fired a real handoff during collapsing or blooming: ignore duplicate.
      return false;
    },

    /** Deselect the active marker (or `id` if given), cancelling any pending handoff. */
    deselect(id = null) {
      if (!active || (id != null && active.id !== id)) return false;
      releaseActive(now());
      return true;
    },

    /** Reset all state and cancel any unfired handoff (layer disable / eviction). */
    reset() {
      if (active) active.onHandoff = null;
      active = null;
      releasing = null;
    },

    /**
     * Advance collapse, handoff, bloom, and release by one frame.
     * @param {number} [nowMs] Current frame clock (ms).
     * @param {number} [viewStemFactor=0] Current view stem factor (0..1).
     * @param {number} [viewStemUnits] Current view stem length (SVG units).
     * @returns {boolean} True if visual state changed this frame.
     */
    step(
      nowMs = now(),
      viewStemFactor = 0,
      viewStemUnits = atlasStemUnits(viewStemFactor, true),
    ) {
      let changed = false;
      const clampedViewFactor = Number.isFinite(viewStemFactor)
        ? Math.max(0, Math.min(1, viewStemFactor))
        : 0;
      const clampedViewUnits = atlasStemUnits(viewStemUnits);

      if (active && active.phase === 'collapsing') {
        const currentToken = active.token;
        const elapsed = Math.max(0, nowMs - active.startMs);
        if (!active.handoffFired && elapsed >= ATLAS_SELECT_HANDOFF_MS) {
          const cb = active.onHandoff;
          active.onHandoff = null;
          if (typeof cb === 'function') {
            active.handoffFired = true;
            cb();
          }
        }
        // Re-check active in case the handoff callback changed selection.
        if (active && active.token === currentToken) {
          if (elapsed >= ATLAS_SELECT_COLLAPSE_MS) {
            active.phase = active.bloomDurationMs > 0 ? 'blooming' : 'held';
            active.startMs = active.startMs + ATLAS_SELECT_COLLAPSE_MS;
            active.factor = 0;
            active.units = 0;
            active.badgeStep = active.phase === 'held' ? ATLAS_BADGE_STEPS : 0;
            active.scale =
              active.phase === 'held' ? selectedScale : active.startScale;
            active.alpha = active.phase === 'held' ? 1 : active.startAlpha;
            changed = true;
          } else {
            const e = easeInOutCubic(elapsed / ATLAS_SELECT_COLLAPSE_MS);
            const nextFactor = Math.min(
              clampedViewFactor,
              active.startFactor * (1 - e),
            );
            const nextUnits = Math.min(
              clampedViewUnits,
              atlasStemUnits(active.startUnits * (1 - e)),
            );
            if (nextFactor !== active.factor || nextUnits !== active.units) {
              active.factor = nextFactor;
              active.units = nextUnits;
              changed = true;
            }
          }
        }
      }

      if (active && active.phase === 'blooming') {
        const elapsed = Math.max(0, nowMs - active.startMs);
        if (elapsed >= active.bloomDurationMs) {
          active.phase = 'held';
          active.badgeStep = ATLAS_BADGE_STEPS;
          active.scale = selectedScale;
          active.alpha = 1;
          changed = true;
        } else {
          const raw = elapsed / active.bloomDurationMs;
          const nextStep = Math.round(raw * ATLAS_BADGE_STEPS);
          const eased = easeBadge(nextStep / ATLAS_BADGE_STEPS);
          const nextScale =
            active.startScale + (selectedScale - active.startScale) * eased;
          const nextAlpha = active.startAlpha + (1 - active.startAlpha) * eased;
          if (
            nextStep !== active.badgeStep ||
            nextScale !== active.scale ||
            nextAlpha !== active.alpha
          ) {
            active.badgeStep = nextStep;
            active.scale = nextScale;
            active.alpha = nextAlpha;
            changed = true;
          }
        }
      }

      if (releasing) {
        const elapsed = Math.max(0, nowMs - releasing.startMs);
        if (
          elapsed >= ATLAS_SELECT_RELEASE_MS ||
          (clampedViewFactor <= releasing.startFactor &&
            clampedViewUnits <= releasing.startUnits)
        ) {
          releasing = null;
          changed = true;
        } else {
          const e = easeOutCubic(elapsed / ATLAS_SELECT_RELEASE_MS);
          const nextFactor =
            releasing.startFactor +
            (clampedViewFactor - releasing.startFactor) * e;
          const nextUnits = atlasStemUnits(
            releasing.startUnits +
              (clampedViewUnits - releasing.startUnits) * e,
          );
          if (
            nextFactor !== releasing.factor ||
            nextUnits !== releasing.units
          ) {
            releasing.factor = nextFactor;
            releasing.units = nextUnits;
            changed = true;
          }
        }
      }

      return changed;
    },

    /** Visual state for `id` (IDLE when not tracked by this controller). */
    stateFor(id) {
      if (active && active.id === id) return activeSnapshot(active);
      if (releasing && releasing.id === id) {
        return {
          phase: 'releasing',
          factor: releasing.factor,
          units: releasing.units,
          scale: 1,
          alpha: 1,
          badgeStep: 0,
        };
      }
      return IDLE_COLLAPSE_STATE;
    },

    /** IDs currently tracked (at most 2: active and/or releasing). */
    trackedIds() {
      const ids = [];
      if (active) ids.push(active.id);
      if (releasing) ids.push(releasing.id);
      return ids;
    },

    get activeId() {
      return active?.id ?? null;
    },

    get releasingId() {
      return releasing?.id ?? null;
    },

    get animating() {
      return Boolean((active && active.phase !== 'held') || releasing);
    },
  };
}

/**
 * One layer's stem and street-badge animation: the drawn stem eases toward the
 * view's stem factor (`atlasStemFactor`) over time, and the street badge eases
 * smoothly in and out (~200 ms scale + alpha ramp anchored on the ground point)
 * only while the stem is on the ground (`units === 0`), so nothing pops in a
 * single frame in either direction (zoom-in, zoom-out, wheel detent, flight,
 * or layer toggle).
 *
 * `step` is called from a frame hook with the view and a clock; it costs a
 * few multiplications. While `animating` the layer asks for another frame;
 * once it is false the layer asks for nothing and a still view does no work.
 * @param {object} [options]
 * @param {number} [options.streetM=ATLAS_TIERS.streetM] Street tier ceiling.
 * @param {boolean} [options.stems=true] Whether the layer draws stems.
 * @param {boolean} [options.streetBadges=true] Whether it has a street tier.
 * @param {number} [options.easeMs=ATLAS_STEM_EASE_MS] Stem time constant (ms).
 * @param {number} [options.badgeEaseMs=ATLAS_BADGE_EASE_MS] Street badge ease duration (ms).
 * @returns {{step: (heightM: number, pitchRad: number, nowMs: number) =>
 *   boolean, reset: () => void, readonly factor: number, readonly units:
 *   number, readonly street: boolean, readonly badgeFactor: number,
 *   readonly badgeStep: number, readonly badgeScale: number,
 *   readonly badgeAlpha: number, readonly animating: boolean}}
 */
export function createAtlasStemAnimator({
  streetM = ATLAS_TIERS.streetM,
  stems = true,
  streetBadges = true,
  easeMs = ATLAS_STEM_EASE_MS,
  badgeEaseMs = ATLAS_BADGE_EASE_MS,
} = {}) {
  const curve = Object.freeze({ streetM, collapse: streetBadges });
  let factor = 0;
  let target = 0;
  let units = 0;
  /** The view's street tier, and the drawn badge ramp (0..1, held while stems sink). */
  let streetView = false;
  let street = false;
  let badge = 0;
  let badgeTarget = 0;
  let badgeStep = 0;
  let lastMs = Number.NaN;
  return {
    step(heightM, pitchRad, nowMs) {
      streetView =
        streetBadges && atlasStreetTier(heightM, streetView, streetM);
      // Stems wait in the ground until a departing street badge has contracted.
      target =
        stems && !streetView && badge === 0
          ? atlasStemFactor(heightM, pitchRad, curve)
          : 0;
      const elapsed = nowMs - lastMs;
      const dt = Number.isFinite(elapsed)
        ? Math.min(Math.max(elapsed, 0), STEM_EASE_MAX_STEP_MS)
        : 1000 / 60;
      if (factor !== target) {
        factor += (target - factor) * (1 - Math.exp(-dt / easeMs));
        if (Math.abs(target - factor) <= STEM_EASE_EPSILON) factor = target;
      }
      // Never lag behind the live pitch envelope during fast tilts into nadir:
      // stems must be flush (`0`) by `noneSteeperRad` even on rapid flips to -90°.
      if (Number.isFinite(pitchRad)) {
        const pitchCap =
          1 -
          smoothstep(
            ATLAS_STEM_CURVE.shortenSteeperRad,
            ATLAS_STEM_CURVE.noneSteeperRad,
            -pitchRad,
          );
        if (factor > pitchCap) factor = pitchCap;
      }
      const nextUnits = atlasStemUnits(factor, true);
      // A street badge blooms only from a ground orb (`nextUnits === 0`) and
      // contracts smoothly back to the orb before stems rise again.
      badgeTarget = streetView && nextUnits === 0 ? 1 : 0;
      if (badge !== badgeTarget) {
        const delta = badgeEaseMs > 0 ? dt / badgeEaseMs : 1;
        badge =
          badgeTarget > badge
            ? Math.min(1, badge + delta)
            : Math.max(0, badge - delta);
      }
      lastMs = nowMs;
      const nextStreet = badge > 0;
      const nextBadgeStep = Math.round(badge * ATLAS_BADGE_STEPS);
      const changed =
        nextUnits !== units ||
        nextStreet !== street ||
        nextBadgeStep !== badgeStep;
      units = nextUnits;
      street = nextStreet;
      badgeStep = nextBadgeStep;
      return changed;
    },
    reset() {
      factor = target = 0;
      units = 0;
      streetView = street = false;
      badge = badgeTarget = 0;
      badgeStep = 0;
      lastMs = Number.NaN;
    },
    get factor() {
      return factor;
    },
    get units() {
      return units;
    },
    get street() {
      return street;
    },
    get badgeFactor() {
      return badge;
    },
    get badgeStep() {
      return badgeStep;
    },
    get badgeScale() {
      if (!street) return 1;
      const eased = easeBadge(badgeStep / ATLAS_BADGE_STEPS);
      return BADGE_MIN_SCALE + (1 - BADGE_MIN_SCALE) * eased;
    },
    get badgeAlpha() {
      if (!street) return 1;
      const eased = easeBadge(badgeStep / ATLAS_BADGE_STEPS);
      return BADGE_MIN_ALPHA + (1 - BADGE_MIN_ALPHA) * eased;
    },
    get animating() {
      return (
        factor !== target || badge !== badgeTarget || street !== streetView
      );
    },
  };
}

/**
 * A pose's pitch in radians below the local horizon (negative looking down):
 * its own `pitch` when given, else from its view direction and position.
 * @param {{pitch?: number, position?: {x: number, y: number, z: number},
 *   direction?: {x: number, y: number, z: number}}} pose A camera pose.
 * @returns {number} Pitch (radians), NaN when the pose has neither.
 */
export function atlasPosePitch(pose) {
  if (Number.isFinite(pose?.pitch)) return pose.pitch;
  const p = pose?.position;
  const d = pose?.direction;
  if (!p || !d) return Number.NaN;
  const pLen = hypot3(p.x, p.y, p.z);
  const dLen = hypot3(d.x, d.y, d.z);
  if (!(pLen > 0) || !(dLen > 0)) return Number.NaN;
  const sine = (p.x * d.x + p.y * d.y + p.z * d.z) / (pLen * dLen);
  return Math.asin(Math.max(-1, Math.min(1, sine)));
}

/**
 * The local vertical at a geodetic position: the unit ECEF ellipsoid normal,
 * frozen so a layer can hand the same axis to every write.
 * @param {number} lonDeg Longitude (degrees).
 * @param {number} latDeg Latitude (degrees).
 * @returns {Readonly<{x: number, y: number, z: number}>} Unit ECEF axis.
 */
export function atlasUpAxis(lonDeg, latDeg) {
  const lon = (lonDeg * Math.PI) / 180;
  const lat = (latDeg * Math.PI) / 180;
  const c = Math.cos(lat);
  return Object.freeze({
    x: c * Math.cos(lon),
    y: c * Math.sin(lon),
    z: Math.sin(lat),
  });
}

/**
 * A baked atlas sprite: its icon `image` (an SVG image reference the GPU icon
 * atlas rasterises once), the stem length below the head centre and the
 * sprite's height, both in SVG units (the sprite is 48 units wide). A stemmed
 * sprite's ground point is its centre.
 * @typedef {Readonly<{image: Readonly<{svg: string}>, stemUnits: number,
 *   heightUnits: number}>} AtlasSprite
 */

/**
 * The drawn CSS size of a sprite at a given width, keeping its aspect.
 * @param {AtlasSprite} sprite A sprite from this module.
 * @param {number} widthPx Drawn width (CSS px).
 * @returns {[number, number]} Width and height (CSS px).
 */
export function atlasSpriteSize(sprite, widthPx) {
  return [widthPx, (widthPx * sprite.heightUnits) / UNITS];
}

const SPRITES = new Map();

/** A cached frozen sprite for `key`, built by `make` the first time. */
function cached(key, make) {
  let sprite = SPRITES.get(key);
  if (!sprite) {
    sprite = Object.freeze(make());
    SPRITES.set(key, sprite);
  }
  return sprite;
}

/**
 * The root of a sprite `height` units tall, rasterised at twice its size (the
 * atlas caps a raster at 256 px).
 */
function svgRoot(height, body) {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${UNITS * RASTER}" ` +
    `height="${height * RASTER}" viewBox="0 0 ${UNITS} ${height}">` +
    body +
    `</svg>`
  );
}

/**
 * A tapering stem from `top` to the bottom of the sprite, fading toward the
 * ground, with a faint contact pip where it meets the anchor.
 */
function stemMarkup(id, color, top, bottom, { opacity, width }) {
  const half = width / 2;
  const foot = Math.max(0.45, half * 0.55);
  return (
    `<linearGradient id="${id}" x1="0" y1="${top}" x2="0" y2="${bottom}" ` +
    `gradientUnits="userSpaceOnUse">` +
    `<stop offset="0" stop-color="${color}" stop-opacity="${opacity}"/>` +
    `<stop offset="0.55" stop-color="${color}" ` +
    `stop-opacity="${(opacity * 0.68).toFixed(3)}"/>` +
    `<stop offset="1" stop-color="${color}" ` +
    `stop-opacity="${(opacity * 0.35).toFixed(3)}"/>` +
    `</linearGradient>` +
    `<path d="M${24 - half} ${top} L${24 + half} ${top} L${24 + foot} ` +
    `${bottom - 1.5} L${24 - foot} ${bottom - 1.5} Z" fill="url(#${id})"/>` +
    `<circle cx="24" cy="${bottom - 1.7}" r="1.7" fill="${color}" ` +
    `fill-opacity="${(opacity * 0.78).toFixed(3)}"/>`
  );
}

/**
 * Default contact-rim parameters for `ATLAS_ORB_RECIPES`.
 * Option A (`rim: false, rimOpacity: 0`): pure borderless luminous glow.
 * Option B (`rim: true, rimWidth: 1.0, rimOpacity: 0.16`): subtle dark contact rim.
 */
const ATLAS_ORB_RIM = Object.freeze({
  rim: false,
  rimWidth: 1.0,
  rimOpacity: 0,
});
/** Default contact rim opacity when a caller explicitly passes `rim: true`. */
const EXPLICIT_RIM_OPACITY = 0.16;

/**
 * Per-altitude-band luminous orb recipes shared across static point layers.
 * Units are SVG units in the 48-unit sprite (drawn 24 CSS px wide = 0.5 px/u).
 */
export const ATLAS_ORB_RECIPES = Object.freeze({
  orbital: Object.freeze({
    coreRadius: 4.5,
    coreOpacity: 0.95,
    rim: ATLAS_ORB_RIM.rim,
    rimWidth: ATLAS_ORB_RIM.rimWidth,
    rimOpacity: ATLAS_ORB_RIM.rimOpacity,
    haloRadius: 13.5,
    haloOpacity: 0.56,
    haloMidOpacity: 0.22,
    pip: false,
    cellPitchPx: 16,
    maxScale: 1.0,
  }),
  continental: Object.freeze({
    coreRadius: 6.0,
    coreOpacity: 0.95,
    rim: ATLAS_ORB_RIM.rim,
    rimWidth: ATLAS_ORB_RIM.rimWidth,
    rimOpacity: ATLAS_ORB_RIM.rimOpacity,
    haloRadius: 15.5,
    haloOpacity: 0.64,
    haloMidOpacity: 0.25,
    pip: true,
    cellPitchPx: 12,
    maxScale: 1.2,
  }),
  regional: Object.freeze({
    coreRadius: 6.4,
    coreOpacity: 0.96,
    rim: ATLAS_ORB_RIM.rim,
    rimWidth: ATLAS_ORB_RIM.rimWidth,
    rimOpacity: ATLAS_ORB_RIM.rimOpacity,
    haloRadius: 16.5,
    haloOpacity: 0.72,
    haloMidOpacity: 0.3,
    pip: true,
    cellPitchPx: 9,
    maxScale: 1.0,
  }),
  metro: Object.freeze({
    coreRadius: 6.4,
    coreOpacity: 0.96,
    rim: ATLAS_ORB_RIM.rim,
    rimWidth: ATLAS_ORB_RIM.rimWidth,
    rimOpacity: ATLAS_ORB_RIM.rimOpacity,
    haloRadius: 17,
    haloOpacity: 0.78,
    haloMidOpacity: 0.34,
    pip: true,
    cellPitchPx: null,
    maxScale: 1.0,
  }),
});

/**
 * Cached luminous glow head standing on a fine gradient stem, with an optional
 * hairline contact rim (`rim` / `rimOpacity`). With `stem: 'none'` it is a
 * plain 48 x 48 glow dot drawn centred on its anchor.
 * @param {object} options
 * @param {string} options.color Head and stem colour (`#rrggbb`).
 * @param {'none'|'rise'|'short'|'full'} [options.stem='full'] Stem length,
 *   by named variant.
 * @param {number} [options.stemUnits] Stem length in SVG units, over `stem`:
 *   drawn at the nearest baked length (`atlasStemUnits`).
 * @param {number} [options.coreRadius=6.4] Core radius (units).
 * @param {number} [options.coreOpacity=0.96] Core fill opacity.
 * @param {number} [options.haloRadius=17] Halo radius (units).
 * @param {number} [options.haloOpacity=0.78] Halo opacity at the core edge.
 * @param {number} [options.haloMidOpacity] Optional mid-stop halo opacity.
 * @param {boolean} [options.rim] Optional dark contact ring (`#04070b`);
 *   defaults to `ATLAS_ORB_RECIPES.metro.rim`.
 * @param {number} [options.rimWidth=1.0] Contact ring stroke width (units).
 * @param {number} [options.rimOpacity] Contact ring stroke opacity (0..1);
 *   defaults to `ATLAS_ORB_RECIPES.metro.rimOpacity` (or 0.16 when `rim: true`
 *   is passed without an explicit opacity).
 * @param {boolean} [options.pip=false] A white hot-spot in the core.
 * @param {number} [options.stemOpacity=0.85] Stem opacity under the head.
 * @param {number} [options.stemWidth=2] Stem width under the head (units).
 * @param {boolean} [options.hollow=false] Draw an unverified soft translucent
 *   filled tinted core with a subtle inner highlight and full radial halo.
 * @returns {AtlasSprite} The sprite.
 */
export function atlasGlowStemSvg({
  color,
  stem = 'full',
  stemUnits: givenUnits,
  coreRadius = ATLAS_ORB_RECIPES.metro.coreRadius,
  coreOpacity = ATLAS_ORB_RECIPES.metro.coreOpacity,
  haloRadius = ATLAS_ORB_RECIPES.metro.haloRadius,
  haloOpacity = ATLAS_ORB_RECIPES.metro.haloOpacity,
  haloMidOpacity = null,
  rim,
  rimWidth = ATLAS_ORB_RECIPES.metro.rimWidth,
  rimOpacity,
  pip = false,
  stemOpacity = 0.85,
  stemWidth = 2,
  hollow = false,
} = {}) {
  const stemUnits =
    givenUnits === undefined
      ? (ATLAS_STEM_UNITS[stem] ?? ATLAS_STEM_UNITS.full)
      : atlasStemUnits(givenUnits);
  const midOpacity = Number.isFinite(haloMidOpacity)
    ? haloMidOpacity
    : Number((haloOpacity * 0.436).toFixed(3));
  const useRim = rim === undefined ? ATLAS_ORB_RECIPES.metro.rim : Boolean(rim);
  const resolvedRimOpacity =
    rimOpacity !== undefined
      ? Number.isFinite(rimOpacity)
        ? Math.max(0, Math.min(1, rimOpacity))
        : 0
      : rim === true
        ? EXPLICIT_RIM_OPACITY
        : ATLAS_ORB_RECIPES.metro.rimOpacity;
  const effectiveRimWidth =
    useRim && rimWidth > 0 && resolvedRimOpacity > 0 ? rimWidth : 0;
  const effectiveRimOpacity = effectiveRimWidth > 0 ? resolvedRimOpacity : 0;
  const key =
    `glow-stem:${color}:${stemUnits}:${coreRadius}:${coreOpacity}:` +
    `${haloRadius}:${haloOpacity}:${midOpacity}:${effectiveRimWidth}:` +
    `${effectiveRimOpacity}:${pip ? 1 : 0}:${stemOpacity}:${stemWidth}:` +
    `${hollow ? 1 : 0}`;
  return cached(key, () => {
    // Stemmed: the ground at 24 + stemUnits, mirrored by a transparent half.
    const groundUnits = 24 + stemUnits;
    const heightUnits = stemUnits ? 2 * groundUnits : UNITS;
    const corePct = Math.round((coreRadius / haloRadius) * 100);
    const rimCircle = effectiveRimWidth
      ? `<circle cx="24" cy="24" r="${coreRadius + effectiveRimWidth / 2}" ` +
        `fill="none" stroke="#04070b" stroke-opacity="${effectiveRimOpacity}" ` +
        `stroke-width="${effectiveRimWidth}"/>`
      : '';
    const innerHighlightR = Math.max(
      1.4,
      Number((coreRadius * 0.42).toFixed(1)),
    );
    const head =
      `<radialGradient id="h" cx="50%" cy="50%" r="50%">` +
      `<stop offset="0%" stop-color="${color}" stop-opacity="${haloOpacity}"/>` +
      `<stop offset="${corePct}%" stop-color="${color}" ` +
      `stop-opacity="${haloOpacity}"/>` +
      `<stop offset="${Math.min(99, corePct + 30)}%" stop-color="${color}" ` +
      `stop-opacity="${midOpacity}"/>` +
      `<stop offset="100%" stop-color="${color}" stop-opacity="0"/>` +
      `</radialGradient>` +
      `<circle cx="24" cy="24" r="${haloRadius}" fill="url(#h)"/>` +
      rimCircle +
      (hollow
        ? `<circle cx="24" cy="24" r="${coreRadius}" fill="${color}" ` +
          `fill-opacity="0.56" stroke="${color}" stroke-opacity="${coreOpacity}" ` +
          `stroke-width="1.1"/>` +
          `<circle cx="24" cy="24" r="${innerHighlightR}" ` +
          `fill="#ffffff" fill-opacity="0.34"/>`
        : `<circle cx="24" cy="24" r="${coreRadius}" fill="${color}" ` +
          `fill-opacity="${coreOpacity}"/>`) +
      (pip
        ? `<circle cx="24" cy="24" r="2.0" fill="#ffffff" fill-opacity="0.94"/>`
        : '');
    const body = stemUnits
      ? stemMarkup('s', color, 24 + coreRadius + 0.6, groundUnits, {
          opacity: stemOpacity,
          width: stemWidth,
        }) + head
      : head;
    return {
      image: Object.freeze({
        svg: svgRoot(heightUnits, `<defs></defs>${body}`),
      }),
      stemUnits,
      heightUnits,
    };
  });
}

/** Minimal white glyph markup centred on (24, 24) in a 48-unit square. */
function glyphMarkup(glyph, color) {
  if (glyph === 'camera') {
    // A solid video camera: a rounded body and a lens wedge, filled so it
    // reads as a camera at 25 CSS px.
    return (
      `<rect x="14.2" y="18.6" width="13.4" height="10.8" rx="2.4" ` +
      `fill="${color}"/>` +
      `<path d="M28.6 22.6 L33.6 19.6 L33.6 28.4 L28.6 25.4 Z" ` +
      `fill="${color}" stroke="${color}" stroke-width="1.2" ` +
      `stroke-linejoin="round"/>`
    );
  }
  if (glyph === 'plate') {
    // A licence plate reader: a plate outline with a solid reading bar.
    return (
      `<rect x="14.4" y="18.4" width="19.2" height="11.2" rx="2" ` +
      `fill="none" stroke="${color}" stroke-width="2"/>` +
      `<rect x="18.4" y="22.8" width="11.2" height="2.4" rx="1.2" ` +
      `fill="${color}"/>`
    );
  }
  return `<circle cx="24" cy="24" r="4.6" fill="${color}"/>`;
}

/** Corner focus brackets around a badge of radius `r`. */
function bracketMarkup(color, r) {
  const o = r + 3.4;
  const l = 5.2;
  const corner = (sx, sy) => {
    const x = 24 + sx * o;
    const y = 24 + sy * o;
    return `M${x} ${y - sy * l} L${x} ${y} L${x - sx * l} ${y}`;
  };
  return (
    `<path d="${corner(-1, -1)} ${corner(1, -1)} ${corner(1, 1)} ` +
    `${corner(-1, 1)}" fill="none" stroke="${color}" stroke-width="2" ` +
    `stroke-linecap="round" stroke-linejoin="round"/>`
  );
}

/**
 * Cached dark circular badge with a fine coloured rim and a white glyph,
 * standing on a short gradient stem. The rim is 3.2 units (about 1.7 CSS px
 * at 25 px wide) inside a tight dark halo, so the feed colour reads at 1x DPR
 * on bright imagery; `brackets` adds corner focus brackets in `bracketColor`.
 * @param {object} options
 * @param {string} options.rim Rim and stem colour (`#rrggbb`).
 * @param {'camera'|'plate'|'dot'} [options.glyph='camera'] Inner glyph.
 * @param {string} [options.glyphMarkup] SVG markup drawn instead of `glyph`,
 *   centred on (24, 24) (a tactical glyph, `tacticalGlyphMarkup`).
 * @param {string} [options.glyphColor='#ffffff'] Glyph colour.
 * @param {string} [options.disc='#0b1118'] Disc fill.
 * @param {number} [options.discOpacity=0.9] Disc opacity.
 * @param {boolean} [options.brackets=false] Draw focus brackets.
 * @param {string} [options.bracketColor] Bracket colour (default the rim).
 * @param {number} [options.stemUnits=ATLAS_BADGE_STEM_UNITS] Stem length
 *   below the badge centre (units); 0 draws the badge alone, centred, as
 *   every Atlas layer does (a badge with a glyph is never turned).
 * @returns {AtlasSprite} The sprite.
 */
export function atlasBadgeStemSvg({
  rim,
  glyph = 'camera',
  glyphMarkup: customGlyph = null,
  glyphColor = '#ffffff',
  disc = '#0b1118',
  discOpacity = 0.9,
  brackets = false,
  bracketColor = rim,
  stemUnits = ATLAS_BADGE_STEM_UNITS,
} = {}) {
  const key =
    `badge-stem:${rim}:${customGlyph ?? glyph}:${glyphColor}:${disc}:` +
    `${discOpacity}:` +
    `${brackets ? bracketColor : '-'}:${stemUnits}`;
  return cached(key, () => {
    const r = 15.6;
    const groundUnits = 24 + stemUnits;
    const heightUnits = stemUnits ? 2 * groundUnits : UNITS;
    const head =
      // A tight dark halo outside the rim keeps the feed colour separated from
      // bright imagery at 1x DPR, then the disc and its rim (3.2 units: about
      // 1.7 CSS px at 25 px wide).
      `<circle cx="24" cy="24" r="${r + 3}" fill="none" stroke="#04070b" ` +
      `stroke-opacity="0.55" stroke-width="2.8"/>` +
      `<circle cx="24" cy="24" r="${r}" fill="${disc}" ` +
      `fill-opacity="${discOpacity}" stroke="${rim}" stroke-opacity="1" ` +
      `stroke-width="3.2"/>` +
      (customGlyph ?? glyphMarkup(glyph, glyphColor)) +
      (brackets ? bracketMarkup(bracketColor, r) : '');
    const body = stemUnits
      ? stemMarkup('s', rim, 24 + r + 1.2, groundUnits, {
          opacity: 0.85,
          width: 1.6,
        }) + head
      : head;
    return {
      image: Object.freeze({
        svg: svgRoot(heightUnits, `<defs></defs>${body}`),
      }),
      stemUnits,
      heightUnits,
    };
  });
}
