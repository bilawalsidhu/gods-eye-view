import { msg } from '../i18n/marker.js';

/**
 * Noir — panchromatic black-and-white film.
 *
 * Panchromatic luminance, a filmic S-curve (a rich shadow toe, crisp midtone
 * separation and a smooth highlight shoulder), a cool silver-neutral tone, a
 * soft round lens vignette and clumped silver-halide grain weighted toward
 * the shadows and midtones. The grain re-rolls on the style's clock,
 * which steps 15 times a second (`timeHz`), so an idle scene redraws at 15 Hz
 * and not every frame.
 *
 * Exposed uniforms:
 *   contrastAmt (0-2) — strength of the S-curve
 *   grainAmt (0-2)    — film grain
 *   vignetteAmt (0-1) — lens vignette
 */
export const noirShader = {
  name: 'noir',
  timeHz: 15,
  uniforms: {
    contrastAmt: { default: 1.0, min: 0, max: 2, label: msg('Contrast') },
    grainAmt: { default: 0.42, min: 0, max: 2, digits: 2, label: msg('Grain') },
    vignetteAmt: { default: 0.5, min: 0, max: 1, label: msg('Vignette') },
  },
  fragmentShader: /* glsl */ `
    uniform sampler2D colorTexture;
    uniform vec2 colorTextureDimensions;
    uniform float intensity;
    uniform float time;
    uniform float contrastAmt;
    uniform float grainAmt;
    uniform float vignetteAmt;
    in vec2 v_textureCoordinates;

    float hash(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    // Smoothly interpolate the density of four neighbouring grain clusters.
    float clumpedGrain(vec2 p) {
      vec2 cell = floor(p);
      vec2 f = fract(p);
      vec2 weight = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash(cell), hash(cell + vec2(1.0, 0.0)), weight.x),
                 mix(hash(cell + vec2(0.0, 1.0)), hash(cell + vec2(1.0)), weight.x),
                 weight.y);
    }

    // Filmic S-curve: x^a / (x^a + (1 - x)^a) pivots on mid-grey, so the toe
    // and the shoulder roll off smoothly instead of clipping; the ends are
    // kept off pure black and pure white like a print's.
    float filmic(float x, float strength) {
      x = clamp(x, 0.0, 1.0);
      float a = 1.0 + strength * 0.85;
      float xa = pow(x, a);
      float ya = pow(1.0 - x, a);
      float s = xa / max(xa + ya, 1e-5);
      return mix(0.012, 0.975, s);
    }

    void main() {
      vec2 uv = v_textureCoordinates;
      vec2 dims = colorTextureDimensions;
      vec4 color = texture(colorTexture, uv);

      // Panchromatic film: red and green carry most of the tone.
      float luma = dot(color.rgb, vec3(0.32, 0.57, 0.11));
      // A touch of exposure lift into the curve keeps shadows legible.
      float exposed = pow(luma, 0.92);
      float tone = filmic(exposed, contrastAmt * intensity);

      // A new exposure changes both the particles and the positions of their
      // clusters. Scale both octaves to CSS pixels so Retina 2x keeps organic
      // silver-halide clumping instead of single-device-pixel static.
      float frame = mod(floor(time * 15.0 + 0.5), 251.0);
      vec2 cssPx = gl_FragCoord.xy / max(1.0, czm_pixelRatio);
      float fine = hash(floor(cssPx * 1.15) + frame * vec2(23.0, 71.0));
      float clump = clumpedGrain(cssPx * 0.45 + frame * vec2(5.37, 13.61));
      float clumpSigned = clamp((clump - 0.5) * 1.35, -0.5, 0.5);
      float grain = mix(fine - 0.5, clumpSigned, 0.58);
      // Leave the print's black and white points quiet. At equal distance
      // from either end of the curve the darker tone carries more texture.
      float density = 4.0 * tone * (1.0 - tone) * (1.2 - 0.4 * tone);
      float strength = grainAmt * (0.20 + 0.035 * grainAmt);
      tone += grain * strength * density * intensity;

      // ── Lens vignette: soft and round, corrected for aspect ──
      vec2 c = uv * 2.0 - 1.0;
      c.x *= dims.x / dims.y;
      float r = length(c);
      float vig = 1.0 - vignetteAmt * 0.6 * smoothstep(0.45, 1.75, r) * intensity;
      tone *= vig;

      // Cool silver-neutral monochrome.
      vec3 silver = tone * vec3(0.965, 0.995, 1.035);
      vec3 result = clamp(silver, 0.0, 1.0);
      out_FragColor = vec4(mix(color.rgb, result, intensity), color.a);
    }
  `,
};
