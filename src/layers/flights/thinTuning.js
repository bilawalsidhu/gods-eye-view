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
  let sizeStrength = FLIGHT_THIN_TUNING_DEFAULTS.sizeStrength;
  let overlap = FLIGHT_THIN_TUNING_DEFAULTS.overlap;
  let farScale = FLIGHT_THIN_TUNING_DEFAULTS.farScale;
  let heightShrink = FLEET_HEIGHT_SHRINK;
  let version = 0;

  /** @type {Set<{stats: () => {drawn: number, total: number, thinned: number, heightM: number}, onChange?: () => void}>} */
  const providers = new Set();

  function notify() {
    for (const entry of providers) {
      entry.onChange?.();
    }
  }

  function apply(next) {
    if (!next || typeof next !== 'object') return;
    let changed = false;
    if (Number.isFinite(next.sizeStrength)) {
      const clamped = clamp(next.sizeStrength, 0, 1);
      if (clamped !== sizeStrength) {
        sizeStrength = clamped;
        heightShrink = drawnHeightShrink(sizeStrength);
        changed = true;
      }
    }
    if (Number.isFinite(next.overlap)) {
      const clamped = clamp(next.overlap, 0, 3);
      if (clamped !== overlap) {
        overlap = clamped;
        changed = true;
      }
    }
    if (Number.isFinite(next.farScale)) {
      const clamped = clamp(next.farScale, 0.15, 2);
      if (clamped !== farScale) {
        farScale = clamped;
        changed = true;
      }
    }
    if (changed) {
      version += 1;
      notify();
    }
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
    get heightShrink() {
      return heightShrink;
    },
    get version() {
      return version;
    },

    /** Return current tuning parameters. */
    get() {
      return { sizeStrength, overlap, farScale };
    },

    /** Update one or more tuning parameters and trigger an immediate refresh. */
    set(values) {
      apply(values);
    },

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
