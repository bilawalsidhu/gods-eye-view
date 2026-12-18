

import { contextLayerEnableBlockReason } from '../contextModePolicy.js';

export const SCENE_TRACKING_PARAM_KEYS = Object.freeze([
  'selectedFlightsTrackingId',
  'selectedMilitaryTrackingId',
  'selectedSatTrackingId',
]);

export const SCENE_KEPT_SELECTION_PARAM_KEYS = Object.freeze([
  'selectedCameraId',
]);

export const SCENE_SELECTION_PARAM_PATTERN =
  /^(?:selected|tracked)[A-Z0-9]|TrackingId$|(?:Mmsi|Norad|Icao|Callsign)$/;

/**
 * Drop every camera-tracking key from one shot's layer params.
 *
 * @param {Object|undefined} params Params as stored on the shot.
 * @returns {Object|undefined} Params safe to push at the layer, or undefined
 *   when nothing survives (a params bag that was tracking and nothing else).
 */
export function stripSceneTrackingParams(params) {
  if (!params || typeof params !== 'object') return undefined;
  if (!SCENE_TRACKING_PARAM_KEYS.some((key) => Object.hasOwn(params, key))) return params;

  const kept = {};
  for (const [key, value] of Object.entries(params)) {
    if (SCENE_TRACKING_PARAM_KEYS.includes(key)) continue;
    kept[key] = value;
  }
  return Object.keys(kept).length ? kept : undefined;
}

export const SCENE_EXCLUSIVITY_PROBE_LAYER_ID = '__scene-exclusivity-probe__';

/**
 * Whether an active Context mode must be exited before a shot's layers can be
 * applied.
 *
 * Space Missions is the shipped case: it isolates replay data, so its guard
 * (contextLayerEnableBlockReason) refuses every enable outside its own bundle.
 * A recipe declaring only flights/satellites/earthquakes/traffic would have
 * those enables refused outright — and Orbital Watch, whose satellites the
 * guard does permit, would still play over the mode's rocket-launches replay
 * it never declared. Either way the shot is not the composition it describes.
 *
 * The verdict is read off the guard itself rather than a mode name: a mode
 * that refuses an arbitrary unrelated layer is by definition isolating, so a
 * future isolating mode is covered the day its branch is added to the policy.
 *
 * @param {string|null} contextMode Active (or entering) Context mode.
 * @returns {boolean} Whether playback must leave the mode first.
 */
export function sceneRequiresContextModeExit(contextMode) {
  if (!contextMode) return false;
  return contextLayerEnableBlockReason({
    contextMode,
    change: { layerId: SCENE_EXCLUSIVITY_PROBE_LAYER_ID, enabled: true },
  }) !== null;
}

/**
 * Build the ordered layer reconcile plan for one shot.
 *
 * Only layers the shot explicitly declares are touched. Declared layers that
 * are no longer registered (an imported or long-stored project referencing a
 * retired layer) are skipped rather than pushed at the data manager. Camera
 * tracking params are stripped here, on the way out — see
 * SCENE_TRACKING_PARAM_KEYS.
 *
 * @param {Object.<string, { enabled: boolean, params?: Object }>} targetStates
 *   The shot's normalized layer map.
 * @param {Set<string>|Iterable<string>} [registeredIds] Layer ids the data
 *   manager currently knows about. Omit to skip the registration filter.
 * @returns {Array<{ id: string, enabled: boolean, params: Object|undefined }>}
 */
export function sceneLayerPlan(targetStates, registeredIds) {
  const known = registeredIds instanceof Set
    ? registeredIds
    : (registeredIds ? new Set(registeredIds) : null);

  const plan = [];
  for (const [id, target] of Object.entries(targetStates || {})) {
    if (known && !known.has(id)) continue;
    plan.push({
      id,
      enabled: !!(target && target.enabled),
      params: target && target.params ? stripSceneTrackingParams(target.params) : undefined,
    });
  }
  return plan;
}
