/**
 * Pure, zero-DOM runtime tuning hook for Flights screen-space overlap thinning
 * and GPU height-shrink scale (`HAL-1237`).
 *
 * Exposes `globalThis.__gevFlightThinTuning` with `{ get, set, reset, stats }`
 * so external dev tools or console inspection can tune plane density and globe
 * scale live with zero reload while shipping zero debug DOM UI.
 *
 * @module layers/flights/thinTuning
 */
import {
  FLEET_FAR_SCALE,
  FLEET_HEIGHT_SHRINK,
  THIN_OVERLAP,
  THIN_SHRINK_FROM_M,
  THIN_SHRINK_MIN,
  THIN_SHRINK_POWER,
  THIN_SIZE_STRENGTH,
} from './policy.js';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export const FLIGHT_THIN_TUNING_DEFAULTS = Object.freeze({
  sizeStrength: THIN_SIZE_STRENGTH,
  overlap: THIN_OVERLAP,
  farScale: FLEET_FAR_SCALE,
});

/** Subordinated targets at s = 1 (when any static layer is active >= 800 km). */
export const FLIGHT_SUBORDINATION_TARGETS = Object.freeze({
  sizeStrength: 0.8,
  overlap: 2.4,
  farScale: 0.5,
  fleetAlpha: 0.5,
});

const lerp = (a, b, t) => a + (b - a) * t;

/**
 * Compute GPU height-shrink parameters for a drawn `sizeStrength` in `[0, 1]`:
 * `0` keeps full size (`shrinkPower = 0, shrinkFloor = 1`), `1` draws icons as
 * small as the thinning pass reads them.
 *
 * @param {number} sizeStrength
 * @returns {Readonly<{shrinkFromM: number, shrinkPower: number, shrinkFloor: number}>}
 */
export function drawnHeightShrink(sizeStrength) {
  const s = clamp(
    Number.isFinite(sizeStrength) ? sizeStrength : THIN_SIZE_STRENGTH,
    0,
    1,
  );
  if (s === THIN_SIZE_STRENGTH) return FLEET_HEIGHT_SHRINK;
  return Object.freeze({
    shrinkFromM: THIN_SHRINK_FROM_M,
    shrinkPower: THIN_SHRINK_POWER * s,
    shrinkFloor: THIN_SHRINK_MIN ** s,
  });
}

/**
 * Create a pure runtime flight-thinning tuning controller.
 */
export function createFlightThinTuning() {
  let baseSizeStrength = FLIGHT_THIN_TUNING_DEFAULTS.sizeStrength;
  let baseOverlap = FLIGHT_THIN_TUNING_DEFAULTS.overlap;
  let baseFarScale = FLIGHT_THIN_TUNING_DEFAULTS.farScale;
  let subordination = 0;

  let sizeStrength = baseSizeStrength;
  let overlap = baseOverlap;
  let farScale = baseFarScale;
  let fleetAlpha = 1;
  let heightShrink = FLEET_HEIGHT_SHRINK;
  let version = 0;

  /** @type {Set<{stats: () => {drawn: number, total: number, thinned: number, heightM: number}, onChange?: () => void}>} */
  const providers = new Set();

  function notify() {
    for (const entry of providers) {
      entry.onChange?.();
    }
  }

  function recomputeEffective() {
    const nextSizeStrength =
      subordination === 0
        ? baseSizeStrength
        : lerp(
            baseSizeStrength,
            FLIGHT_SUBORDINATION_TARGETS.sizeStrength,
            subordination,
          );
    const nextOverlap =
      subordination === 0
        ? baseOverlap
        : lerp(
            baseOverlap,
            FLIGHT_SUBORDINATION_TARGETS.overlap,
            subordination,
          );
    const nextFarScale =
      subordination === 0
        ? baseFarScale
        : lerp(
            baseFarScale,
            FLIGHT_SUBORDINATION_TARGETS.farScale,
            subordination,
          );
    const nextFleetAlpha =
      subordination === 0
        ? 1
        : lerp(1, FLIGHT_SUBORDINATION_TARGETS.fleetAlpha, subordination);
    const changed =
      nextSizeStrength !== sizeStrength ||
      nextOverlap !== overlap ||
      nextFarScale !== farScale ||
      nextFleetAlpha !== fleetAlpha;
    if (changed) {
      sizeStrength = nextSizeStrength;
      overlap = nextOverlap;
      farScale = nextFarScale;
      fleetAlpha = nextFleetAlpha;
      heightShrink = drawnHeightShrink(sizeStrength);
    }
    return changed;
  }

  function apply(next) {
    if (!next || typeof next !== 'object') return;
    let baseChanged = false;
    if (Number.isFinite(next.sizeStrength)) {
      const clamped = clamp(next.sizeStrength, 0, 1);
      if (clamped !== baseSizeStrength) {
        baseSizeStrength = clamped;
        baseChanged = true;
      }
    }
    if (Number.isFinite(next.overlap)) {
      const clamped = clamp(next.overlap, 0, 3);
      if (clamped !== baseOverlap) {
        baseOverlap = clamped;
        baseChanged = true;
      }
    }
    if (Number.isFinite(next.farScale)) {
      const clamped = clamp(next.farScale, 0.15, 2);
      if (clamped !== baseFarScale) {
        baseFarScale = clamped;
        baseChanged = true;
      }
    }
    if (baseChanged && recomputeEffective()) {
      version += 1;
      notify();
    }
  }

  function setSubordination(next) {
    const clamped = clamp(Number.isFinite(next) ? next : 0, 0, 1);
    if (clamped === subordination) return false;
    subordination = clamped;
    if (recomputeEffective()) {
      version += 1;
      notify();
      return true;
    }
    return false;
  }

  const controller = {
    get sizeStrength() {
      return sizeStrength;
    },
    get overlap() {
      return overlap;
    },
    get farScale() {
      return farScale;
    },
    get fleetAlpha() {
      return fleetAlpha;
    },
    get subordination() {
      return subordination;
    },
    get heightShrink() {
      return heightShrink;
    },
    get version() {
      return version;
    },

    /** Return current effective tuning parameters. */
    get() {
      return { sizeStrength, overlap, farScale };
    },

    /** Update one or more base tuning parameters and trigger an immediate refresh. */
    set(values) {
      apply(values);
    },

    /** Apply altitude-dependent flight subordination strength `s` in `[0, 1]`. */
    setSubordination,

    /** Restore default tuned values (`sizeStrength: 0.5, overlap: 0.8, farScale: 0.75`). */
    reset() {
      apply(FLIGHT_THIN_TUNING_DEFAULTS);
    },

    /** Return live thinning statistics from the active Flights layer. */
    stats() {
      let active = null;
      for (const entry of providers) active = entry;
      if (!active)
        return { drawn: 0, total: 0, thinned: 0, heightM: Number.NaN };
      const snap = active.stats();
      return {
        drawn: snap.drawn,
        total: snap.total,
        thinned: snap.thinned,
        heightM: snap.heightM,
      };
    },

    /**
     * Attach an active Flights thinning provider (`stats` reader + `onChange`
     * notifier). Returns a detach function for layer disable/destroy cleanup.
     */
    attachProvider(statsFn, onChangeFn) {
      const entry = { stats: statsFn, onChange: onChangeFn };
      providers.add(entry);
      return () => {
        providers.delete(entry);
      };
    },
  };

  return controller;
}

/** Shared singleton runtime tuning controller for Flights. */
export const flightThinTuning = createFlightThinTuning();

// Expose the pure runtime tuning API on `globalThis.__gevFlightThinTuning`
// with zero DOM dependencies.
const publicHook = Object.freeze({
  get: () => flightThinTuning.get(),
  set: (values) => flightThinTuning.set(values),
  reset: () => flightThinTuning.reset(),
  stats: () => flightThinTuning.stats(),
});

try {
  globalThis.__gevFlightThinTuning = publicHook;
} catch {
  // Read-only global in restricted sandboxes.
}
