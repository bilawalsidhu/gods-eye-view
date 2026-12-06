import { msg } from '../i18n/marker.js';
import { SENSOR_WARP_GLSL } from './sensorWarp.js';

/**
 * CRT — a modern tactical CRT monitor.
 *
 * Fine pixels behind an aperture grille, gentle tube curvature with rounded
 * screen corners, thin scanlines, a touch of convergence fringe and phosphor
 * glow, and only rare signal instability. Sharp enough to read the world,
 * unmistakably glass. The curvature is the CRT lens in `sensorWarp.js`, which
 * the overlays and the click pick follow; the clock steps 15 times a second
 * (`timeHz`), so an idle scene redraws at 15 Hz.
 *
 * Exposed uniforms:
 *   pixelation (1-10)  — pixel grid size
 *   distortion (0-1)   — tube curvature
 *   instability (0-1)  — jitter, flicker and glitch lines
 */
export const retroShader = {
  name: 'retro',
  timeHz: 15,
  uniforms: {
    pixelation: { default: 2.0, min: 1, max: 10, label: msg('Pixelation') },
    distortion: { default: 0.22, min: 0, max: 1, label: msg('Distortion') },
    instability: { default: 0.3, min: 0, max: 1, label: msg('Instability') },
  },
  fragmentShader: /* glsl */ `
    uniform sampler2D colorTexture;
    uniform vec2 colorTextureDimensions;
    uniform float intensity;
    uniform float pixelation;
    uniform float distortion;
    uniform float instability;
    uniform float time;
    in vec2 v_textureCoordinates;
${SENSOR_WARP_GLSL}
    float hash(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    // 4x4 Bayer threshold, 0..1.
    float bayer4(vec2 pos) {
      ivec2 p = ivec2(mod(pos, 4.0));
      int index = p.x + p.y * 4;
      int bayer[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
      return float(bayer[index]) / 16.0;
    }

    void main() {
      vec2 uv = v_textureCoordinates;
      vec2 dims = colorTextureDimensions;
      vec2 texel = 1.0 / dims;
      vec3 original = texture(colorTexture, uv).rgb;
      // The clock's step, wrapped so the hash seeds stay precise for hours.
      float frame = mod(floor(time * 15.0), 251.0);

      // ── Tube curvature (sensorWarp.js CRT lens) ──
      float curve = distortion * intensity;
      vec2 distUV = sensorBarrel(uv, SENSOR_CRT_K1 * curve, SENSOR_CRT_K2 * curve);

      // Rounded screen corners: a soft bezel edge instead of a hard cut.
      vec2 edgeDist = min(distUV, 1.0 - distUV) * dims / min(dims.x, dims.y);
      float bezel = smoothstep(0.0, 0.004 + 0.01 * curve, min(edgeDist.x, edgeDist.y));
      if (bezel <= 0.0) {
        out_FragColor = vec4(original * (1.0 - intensity), 1.0);
        return;
      }

      // ── Signal instability: a few lines slip sideways now and then ──
      float lineY = floor(distUV.y * dims.y);
      float slip = step(0.985 - instability * 0.02, hash(vec2(lineY, floor(frame / 2.0))));
      float jitter = (hash(vec2(lineY * 7.0, frame)) - 0.5) * 0.006 * instability * slip * intensity;
      vec2 jUV = distUV + vec2(jitter, 0.0);

      // ── Pixel grid ──
      float pixSize = mix(1.0, pixelation, intensity);
      vec2 snappedUV = floor(jUV * dims / pixSize) * pixSize / dims;
      vec2 pixUV = mix(jUV, snappedUV, intensity);

      // ── Convergence fringe: red and blue land a hair off at the edges ──
      vec2 fromCentre = pixUV - 0.5;
      vec2 fringe = fromCentre * length(fromCentre) * 0.006 * intensity;
      vec3 color = vec3(
        texture(colorTexture, pixUV + fringe).r,
        texture(colorTexture, pixUV).g,
        texture(colorTexture, pixUV - fringe).b
      );

      // ── Phosphor glow: highlights bleed a little along the scan ──
      vec3 glow = texture(colorTexture, pixUV - vec2(texel.x * pixSize, 0.0)).rgb +
                  texture(colorTexture, pixUV + vec2(texel.x * pixSize, 0.0)).rgb;
      float glowLuma = dot(glow * 0.5, vec3(0.299, 0.587, 0.114));
      color += glow * 0.5 * smoothstep(0.55, 1.0, glowLuma) * 0.18 * intensity;

      // ── A video signal's limited levels, dithered so gradients stay smooth ──
      float levels = mix(256.0, 48.0, intensity);
      color += (bayer4(gl_FragCoord.xy) - 0.5) / levels;
      color = floor(color * levels + 0.5) / levels;

      // A slightly richer picture, as a tube's phosphors give.
      float gray = dot(color, vec3(0.299, 0.587, 0.114));
      color = mix(vec3(gray), color, 1.0 + 0.18 * intensity);

      // ── Aperture grille: fine vertical RGB stripes, one triad per three
      //    device pixels, brightness kept ──
      float stripe = mod(floor(gl_FragCoord.x), 3.0);
      vec3 grille = vec3(stripe == 0.0 ? 1.0 : 0.62, stripe == 1.0 ? 1.0 : 0.62, stripe == 2.0 ? 1.0 : 0.62);
      color *= mix(vec3(1.0), grille * 1.28, 0.32 * intensity);

      // ── Scanlines: one thin dark device row between rows of the grid ──
      float scanPeriod = max(3.0, floor(pixSize * 1.5 + 0.5));
      float gap = step(scanPeriod - 1.0, mod(floor(gl_FragCoord.y), scanPeriod));
      color *= 1.0 - gap * 0.2 * intensity;

      // ── Refresh: a faint band rolls down the glass ──
      float bandPhase = fract(distUV.y + time * 0.12);
      float band = smoothstep(0.0, 0.08, bandPhase) * (1.0 - smoothstep(0.08, 0.16, bandPhase));
      color *= 1.0 + band * 0.025 * intensity;

      // ── Flicker and rare glitch lines, stepped with the clock ──
      color *= 1.0 - hash(vec2(frame, 3.0)) * 0.025 * instability * intensity;
      if (hash(vec2(frame, 0.0)) > 0.96 - instability * 0.04) {
        float glitchY = hash(vec2(frame, 1.0));
        float glitch = 1.0 - smoothstep(0.0, 0.0025, abs(distUV.y - glitchY));
        color += glitch * 0.22 * instability * intensity;
      }

      // ── Warm phosphor white, curved-glass vignette and the bezel edge ──
      color *= mix(vec3(1.0), vec3(1.02, 1.0, 0.95), 0.5 * intensity);
      vec2 vigUV = distUV * (1.0 - distUV);
      float vig = clamp(pow(vigUV.x * vigUV.y * 18.0, 0.22), 0.0, 1.0);
      color *= mix(1.0, vig, 0.45 * intensity);
      color *= mix(1.0, bezel, intensity);

      // Blend against the same warped scene coordinate so fades never double-image.
      vec3 warpedOriginal = texture(colorTexture, distUV).rgb;
      out_FragColor = vec4(mix(warpedOriginal, clamp(color, 0.0, 1.0), intensity), 1.0);
    }
  `,
};
