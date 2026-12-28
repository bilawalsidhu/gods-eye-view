import { retroShader } from '../styles/retro.js';
import { animeShader } from '../styles/anime.js';
import { noirShader } from '../styles/noir.js';
import { nightVisionShader } from '../styles/surveillance.js';
import { thermalShader } from '../styles/thermal.js';
import { BLOOM_INTENSITY_DEFAULT } from '../bloom.js';
import { msg } from '../i18n/marker.js';
import { STYLE_ORDER } from './styleOrder.js';

/** Duration (ms) for shader intensity crossfade between style presets. */
export const TRANSITION_DURATION_MS = 500;
/** Map of style name to its GLSL shader module for post-process stages. */
export const STYLES = {
  retro: retroShader,
  surveillance: nightVisionShader,
  thermal: thermalShader,
  anime: animeShader,
  noir: noirShader,
};

export { STYLE_ORDER, STYLE_KEYS } from './styleOrder.js';

/**
 * The Look panel's buttons, in STYLE_ORDER. English source text: render
 * through t().
 */
export const STYLE_PRESET_BUTTONS = Object.freeze(
  [
    {
      name: 'normal',
      icon: 'circle',
      label: msg('Normal'),
      title: msg('Show the globe without a visual filter.'),
    },
    {
      name: 'thermal',
      icon: 'thermostat',
      label: msg('FLIR'),
      title: msg(
        'Simulate FLIR-style thermal contrast. Turn up Ironbow for color.',
      ),
    },
    {
      name: 'surveillance',
      icon: 'nightlight',
      label: msg('NVG'),
      title: msg(
        'Simulate night-vision goggles with green intensification and a tube vignette.',
      ),
    },
    {
      name: 'retro',
      icon: 'tv',
      label: msg('CRT'),
      title: msg(
        'Emulate a green phosphor CRT with scanlines and screen curvature.',
      ),
    },
    {
      name: 'noir',
      icon: 'contrast',
      label: msg('Noir'),
      title: msg('Apply high-contrast monochrome film-noir grading.'),
    },
    {
      name: 'anime',
      icon: 'brush',
      label: msg('Anime'),
      title: msg('Apply bright cel-shaded color and illustrated outlines.'),
    },
  ]
    .sort((a, b) => STYLE_ORDER.indexOf(a.name) - STYLE_ORDER.indexOf(b.name))
    .map((button) =>
      Object.freeze({
        ...button,
        key: String(STYLE_ORDER.indexOf(button.name) + 1),
      }),
    ),
);

/**
 * A style's canonical parameters: its shader's defaults. Every way into a
 * style (the Look panel, the 1-6 keys, Cockpit's vision selector) starts
 * from these, so the picture never depends on how it was entered.
 * @param {string} styleName
 * @returns {Record<string, number>}
 */
export function canonicalStyleParams(styleName) {
  const uniforms = STYLES[styleName]?.uniforms;
  if (!uniforms) return {};
  return Object.fromEntries(
    Object.entries(uniforms).map(([key, meta]) => [key, meta.default]),
  );
}

/**
 * The parameters a style shows on entry: its canonical ones, with the
 * values the user set by hand (a slider, a share link) kept.
 * @param {string} styleName
 * @param {Record<string, number> | null | undefined} overrides
 * @returns {Record<string, number>}
 */
export function resolveStyleParams(styleName, overrides) {
  const params = canonicalStyleParams(styleName);
  for (const [key, value] of Object.entries(overrides || {}))
    if (Object.hasOwn(params, key) && Number.isFinite(value))
      params[key] = value;
  return params;
}

/**
 * The tactical detection look: Dense at 75%.
 *
 * Fade and outside opacity live in GLOBAL_POST_DEFAULTS.
 *
 * ONE object, shared by the first-load baseline below, by every military style,
 * AND by the Contacts context mode (which OWNS detection while active and
 * restores the prior state on exit — see contactsDetectionPolicy.js). Cockpit
 * deliberately does NOT touch detection: entering it with SPARSE selected leaves
 * SPARSE. Declared ahead of GLOBAL_POST_DEFAULTS because that baseline now reads
 * from it.
 */
export const MILITARY_DETECTION_PRESET = Object.freeze({
  mode: 'dense',
  densityPct: 75,
});

/** Baseline post-processing settings applied on first load (before share-link restore). */
export const GLOBAL_POST_DEFAULTS = {
  bloom: { enabled: false, intensity: BLOOM_INTENSITY_DEFAULT },
  sharpen: { enabled: true, intensity: 49 },
  hudVariant: 'tactical',
  hudVisible: true,
  // Detection is on for every style on a first run, Normal included. It is the
  // same preset object the military styles and Contacts already apply, so there
  // is one tactical look, not several that can drift.
  //
  // This is a first-LOAD baseline, not an override: `_applyGlobalPostDefaults`
  // runs before any share-link restore, so a link's `dm`/`dd` still lands on top
  // of it. It also deliberately leaves `_detectionUserOverridden` alone — the
  // flag means the OPERATOR hand-edited detection, and a factory default is not
  // that. Turning detection off by hand therefore still sets the flag and still
  // suppresses the military-style auto-enable for the rest of the session.
  detectionMode: MILITARY_DETECTION_PRESET.mode.toUpperCase(),
  detectionDensity: MILITARY_DETECTION_PRESET.densityPct,
  detectionAllocation: 'WEIGHTED',
  detectionFadePct: 7,
  detectionOutsideOpacityPct: 1,
  celestialRing: false,
};

// Tactical style defaults applied when users select military style presets.
// Their parameters are the shaders' own defaults (`canonicalStyleParams`), so
// a style looks the same however it is entered.
export const STYLE_PRESET_DEFAULTS = {
  retro: {
    bloom: { enabled: false, intensity: BLOOM_INTENSITY_DEFAULT },
    sharpen: { enabled: true, intensity: 49 },
    styleParams: { retro: canonicalStyleParams('retro') },
    hudVariant: 'tactical',
    hudVisible: true,
    detection: MILITARY_DETECTION_PRESET,
  },
  surveillance: {
    bloom: { enabled: false, intensity: BLOOM_INTENSITY_DEFAULT },
    sharpen: { enabled: true, intensity: 49 },
    styleParams: { surveillance: canonicalStyleParams('surveillance') },
    hudVariant: 'tactical',
    hudVisible: true,
    detection: MILITARY_DETECTION_PRESET,
  },
  thermal: {
    bloom: { enabled: false, intensity: BLOOM_INTENSITY_DEFAULT },
    sharpen: { enabled: true, intensity: 49 },
    styleParams: { thermal: canonicalStyleParams('thermal') },
    hudVariant: 'tactical',
    hudVisible: true,
    detection: MILITARY_DETECTION_PRESET,
  },
};

/**
 * GLSL fragment shader implementing an unsharp-mask sharpening filter.
 * Samples a 3x3 neighborhood, computes box blur, then adds the
 * difference (center - blur) scaled by `amount` for edge enhancement.
 */
export const SHARPEN_SHADER = /* glsl */ `
  uniform sampler2D colorTexture;
  uniform vec2 colorTextureDimensions;
  uniform float amount;
  in vec2 v_textureCoordinates;

  void main() {
    vec2 uv = v_textureCoordinates;
    vec2 texel = 1.0 / colorTextureDimensions;
    vec4 center = texture(colorTexture, uv);
    vec4 blur = (
      texture(colorTexture, uv + vec2(-texel.x, -texel.y)) +
      texture(colorTexture, uv + vec2( 0.0,     -texel.y)) +
      texture(colorTexture, uv + vec2( texel.x, -texel.y)) +
      texture(colorTexture, uv + vec2(-texel.x,  0.0))     +
      center +
      texture(colorTexture, uv + vec2( texel.x,  0.0))     +
      texture(colorTexture, uv + vec2(-texel.x,  texel.y)) +
      texture(colorTexture, uv + vec2( 0.0,      texel.y)) +
      texture(colorTexture, uv + vec2( texel.x,  texel.y))
    ) / 9.0;
    vec4 sharpened = center + (center - blur) * amount;
    out_FragColor = vec4(clamp(sharpened.rgb, 0.0, 1.0), center.a);
  }
`;

/**
 * Stable display labels for the active style and inherited Cockpit vision.
 * English source text: render through t().
 */
export const STYLE_STATUS_LABELS = {
  normal: msg('NORMAL'),
  retro: msg('CRT'),
  surveillance: msg('NVG'),
  thermal: msg('FLIR'),
  anime: msg('ANIME'),
  noir: msg('NOIR'),
};
