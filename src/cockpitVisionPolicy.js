import { STYLE_ORDER } from './ui/styleOrder.js';

const COCKPIT_MODE_BY_STYLE = Object.freeze({
  normal: 'optical',
  retro: 'crt',
  surveillance: 'nvg',
  thermal: 'thermal',
  anime: 'anime',
  noir: 'noir',
});

const TARGET_STYLE_BY_MODE = Object.freeze(
  Object.fromEntries(
    Object.entries(COCKPIT_MODE_BY_STYLE)
      .filter(([style]) => style !== 'normal')
      .map(([style, mode]) => [mode, style]),
  ),
);

/**
 * Cockpit's vision modes in the map styles' one order (`STYLE_ORDER`), so
 * < PREV | NEXT > steps through them as the Look panel and the 1-6 keys do.
 */
export const COCKPIT_VISION_MODES = Object.freeze(
  STYLE_ORDER.map((style) => COCKPIT_MODE_BY_STYLE[style]),
);

/** Normalize a requested Cockpit vision mode to the unfiltered Normal entry. */
export function normalizeCockpitVisionMode(mode) {
  return COCKPIT_VISION_MODES.includes(mode) ? mode : 'optical';
}

/** Start Cockpit on the equivalent supported map preset. */
export function cockpitVisionModeForStyle(style) {
  return COCKPIT_MODE_BY_STYLE[String(style || '').toLowerCase()] || 'optical';
}

/** The map look a Cockpit vision mode shows, as the look picker names it. */
export function styleForCockpitVisionMode(mode) {
  return TARGET_STYLE_BY_MODE[mode] || 'normal';
}

/** Settle pending map-style crossfades and return their intended final intensities. */
export function captureCockpitVisionBaseline(stages, transitions) {
  const baseline = {};
  for (const [name, stage] of Object.entries(stages)) {
    const intensity = transitions?.get(name)?.to ?? stage.uniforms.intensity;
    stage.uniforms.intensity = intensity;
    transitions?.delete(name);
    baseline[name] = intensity;
  }
  return baseline;
}

/** The map style a Cockpit vision mode draws, or null for Normal. */
export function cockpitVisionTargetStyle(mode) {
  return TARGET_STYLE_BY_MODE[normalizeCockpitVisionMode(mode)] || null;
}

/**
 * Apply Cockpit-only stage intensities without changing any shader parameters
 * (the caller applies the style's canonical ones, as the map styles do).
 * Returns the temporary style whose parameters should be shown, or null.
 */
export function applyCockpitVisionStageIntensities(stages, mode) {
  const next = normalizeCockpitVisionMode(mode);
  if (next === 'optical') {
    for (const stage of Object.values(stages)) stage.uniforms.intensity = 0;
    return null;
  }

  for (const stage of Object.values(stages)) stage.uniforms.intensity = 0;
  const target = TARGET_STYLE_BY_MODE[next] || null;
  if (target && stages[target]) stages[target].uniforms.intensity = 1;
  return target;
}
