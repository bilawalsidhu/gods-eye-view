/**
 * Canonical tactical annotation palette shared by world geometry, screen
 * callouts, Draw swatches, and annotation engine validation.
 *
 * Pure dependency-free leaf so UI-only draw controls, world renderers, and
 * screen overlays share one source of truth without cross-layer imports.
 *
 * Key names (`primary`, `amber`, `cyan`, `green`, `red`) are preserved for
 * schema and voice-action compatibility; `primary` is Optical Ice so default
 * reference geometry never collides with cyan civil aircraft (`#22e0ff`) and
 * reads cleanly across photoreal 3D tiles, satellite, Thermal, NVG, and Noir.
 */

export const ANNOTATION_COLORS = Object.freeze([
  'primary',
  'amber',
  'cyan',
  'green',
  'red',
]);

export const ANNOTATION_COLOR_CSS = Object.freeze({
  primary: '#e6f1fa',
  amber: '#f59e0b',
  cyan: '#22d3ee',
  green: '#22c55e',
  red: '#ef4444',
});

/**
 * What GEV itself points at: the same green as a Spotlight match
 * (`SPOTLIGHT_MATCH_COLOR_CSS`, spotlight.js). Not a Draw swatch, so a shape
 * drawn by hand never looks like an answer.
 */
export const HIGHLIGHT_COLOR = 'highlight';

/** Every colour a mark can be drawn in: Draw's swatches and the highlight. */
export const MARK_COLOR_CSS = Object.freeze({
  ...ANNOTATION_COLOR_CSS,
  [HIGHLIGHT_COLOR]: '#3bff7a',
});

/** Dark optical casing laid beneath 3D perimeters, routes, and anchor dots. */
export const ANNOTATION_CASING_CSS = '#05080c';

/** Resolve an annotation colour key to its canonical CSS hex string. */
export function annotationColorCss(key) {
  return MARK_COLOR_CSS[key] || MARK_COLOR_CSS.primary;
}
