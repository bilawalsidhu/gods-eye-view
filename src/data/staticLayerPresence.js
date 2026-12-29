/**
 * @module data/staticLayerPresence
 * @description Pure, zero-DOM tracker for whether any static point/infrastructure
 * layer is enabled and the resulting altitude-dependent flight subordination
 * strength `s(h)` in `[0, 1]` (smoothstep in log altitude across 250-800 km,
 * quantised to 8 steps).
 */

export const STATIC_LAYER_IDS = Object.freeze([
  'cctv',
  'alpr-cameras',
  'local-datacenters',
  'local-dams',
  'military-installations',
]);

const STATIC_LAYER_SET = new Set(STATIC_LAYER_IDS);

export const FLIGHT_SUBORDINATION_MIN_M = 250_000;
export const FLIGHT_SUBORDINATION_MAX_M = 800_000;
export const FLIGHT_SUBORDINATION_STEPS = 8;

const LOG_RATIO = Math.log(
  FLIGHT_SUBORDINATION_MAX_M / FLIGHT_SUBORDINATION_MIN_M,
);

const activeStaticLayers = new Set();
const listeners = new Set();

/**
 * Altitude-dependent flight subordination strength `s(h)` in `[0, 1]`.
 * Returns `0` when no static layer is active or at/below 250 km, `1` at/above
 * 800 km, and a smoothstep in log altitude quantised to 8 steps in between.
 * @param {number} heightM Camera eye height (m).
 * @param {boolean} [staticLayerActive=hasActiveStaticLayer()]
 * @returns {number}
 */
export function flightSubordinationStrength(
  heightM,
  staticLayerActive = activeStaticLayers.size > 0,
) {
  if (!staticLayerActive || !Number.isFinite(heightM)) return 0;
  if (heightM <= FLIGHT_SUBORDINATION_MIN_M) return 0;
  if (heightM >= FLIGHT_SUBORDINATION_MAX_M) return 1;
  const t = Math.log(heightM / FLIGHT_SUBORDINATION_MIN_M) / LOG_RATIO;
  const smooth = t * t * (3 - 2 * t);
  return (
    Math.round(smooth * FLIGHT_SUBORDINATION_STEPS) / FLIGHT_SUBORDINATION_STEPS
  );
}

/** Whether a layer id belongs to the five static layers that trigger subordination. */
export function isStaticLayerId(layerId) {
  return STATIC_LAYER_SET.has(layerId);
}

/** Whether at least one of the five static layers is currently enabled. */
export function hasActiveStaticLayer() {
  return activeStaticLayers.size > 0;
}

/** Record whether one static layer is enabled; notifies on empty <-> non-empty flips. */
export function setStaticLayerEnabled(layerId, enabled) {
  if (!STATIC_LAYER_SET.has(layerId)) return false;
  const hadAny = activeStaticLayers.size > 0;
  if (enabled) activeStaticLayers.add(layerId);
  else activeStaticLayers.delete(layerId);
  const hasAny = activeStaticLayers.size > 0;
  if (hadAny !== hasAny) {
    for (const listener of listeners) listener(hasAny);
  }
  return hadAny !== hasAny;
}

/** Subscribe to changes in whether any static layer is active. */
export function subscribeStaticLayerPresence(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Clear all tracked static layers (for tests and full teardown). */
export function resetStaticLayerPresence() {
  const hadAny = activeStaticLayers.size > 0;
  activeStaticLayers.clear();
  if (hadAny) {
    for (const listener of listeners) listener(false);
  }
}
