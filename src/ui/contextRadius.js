import { ref } from 'vue';

// How far out Context looks for what is "nearby": one distance for every
// nearby block (flights, vessels, hazards, alerts, other loaded items). The
// control in the Context panel steps through a few distances; the choice is
// kept for the next visit.
const KEY = 'gev.contextRadiusKm';
const OVERHEAD_KEY = 'gev.overheadRangeKm';
const RING_KEY = 'gev.contextRadiusVisible';

/** The distances the control steps through, in km. */
export const CONTEXT_RADIUS_STEPS = Object.freeze([
  25, 50, 100, 250, 500, 1000,
]);
export const DEFAULT_CONTEXT_RADIUS_KM = 250;

/** The step closest to a distance; the default for anything unusable. */
function nearestRadiusStep(km) {
  const value = Number(km);
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_CONTEXT_RADIUS_KM;
  return CONTEXT_RADIUS_STEPS.reduce((best, step) =>
    Math.abs(step - value) < Math.abs(best - value) ? step : best,
  );
}

function read(key) {
  try {
    const saved = globalThis.localStorage?.getItem(key);
    return saved === null || saved === undefined
      ? DEFAULT_CONTEXT_RADIUS_KM
      : nearestRadiusStep(saved);
  } catch {
    return DEFAULT_CONTEXT_RADIUS_KM;
  }
}

/** The radius every nearby block uses, in km. */
export const contextRadiusKm = ref(read(KEY));
export const overheadRangeKm = ref(read(OVERHEAD_KEY));

function readRingVisible() {
  try {
    return globalThis.localStorage?.getItem(RING_KEY) !== 'false';
  } catch {
    return true;
  }
}

export const contextRadiusVisible = ref(readRingVisible());

export function toggleContextRadiusVisible() {
  contextRadiusVisible.value = !contextRadiusVisible.value;
  try {
    globalThis.localStorage?.setItem(
      RING_KEY,
      String(contextRadiusVisible.value),
    );
  } catch {
    // Without storage the choice lasts for this visit.
  }
}

function setRadius(radius, key, km) {
  radius.value = nearestRadiusStep(km);
  try {
    globalThis.localStorage?.setItem(key, String(radius.value));
  } catch {
    // Without storage the choice lasts for this visit.
  }
}

export const setContextRadiusKm = (km) => setRadius(contextRadiusKm, KEY, km);
export const setOverheadRangeKm = (km) =>
  setRadius(overheadRangeKm, OVERHEAD_KEY, km);

// The cards (by key) whose radius was changed this visit: their slider
// stays though the new radius lists nothing.
const radiusChangedOn = new Set();
export const radiusChangedFor = (key) => radiusChangedOn.has(key);
export function markRadiusChanged(key) {
  if (!key) return;
  radiusChangedOn.delete(key);
  radiusChangedOn.add(key);
  if (radiusChangedOn.size > 50)
    radiusChangedOn.delete(radiusChangedOn.values().next().value);
}
