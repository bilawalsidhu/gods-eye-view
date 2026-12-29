import { msg } from '../i18n/marker.js';
import { SENSOR_WARP_GLSL } from './sensorWarp.js';

/**
 * Night Vision / NVG — Gen-3 image intensifier tube.
 *
 * A GaAs photocathode (more sensitive to red and near-infrared than the eye),
 * a micro-channel plate that multiplies the signal and a P43 phosphor screen
 * that lights it back up in yellow-green. The picture keeps deep blacks and
 * readable midtones, and only point sources (fires, runway lights, aircraft
 * strobes) bloom into the tube's halation. The intensifier's scintillation is
 * fine per-pixel grain that steps 15 times a second (the style's `timeHz`),
 * heavier in the dark where the tube has fewer photons to work with. The
 * eyepiece's barrel lens and the round aperture come from `sensorWarp.js`,
 * which the overlays and the click pick read too.
 *
 * Exposed uniforms:
 *   gain (0-1)        — intensifier gain: brightness, and grain with it
 *   bloom (0-1)       — halation around bright sources
 *   scanlineStr (0-1) — the eyepiece display's faint raster lines
 *   pixelation (1-6)  — tube resolution (1 = full detail)
 */

/**
 * Halation is an 11x11 Gaussian over samples four texels apart. Its weight
 * exp(-(x² + y²) / 18) is a row weight times a column weight and the stage
 * reads its input with nearest sampling, so this pass sums each row once per
 * texel and the main pass sums eleven of those rows: 22 reads where one
 * pass took 121, with the same result. The row sum is written across two
 * 8-bit channels (whole 255ths in red, the remainder in green) so the pass
 * keeps the default render target.
 */
const NVG_BLOOM_ROWS_SHADER = /* glsl */ `
    uniform sampler2D colorTexture;
    uniform vec2 colorTextureDimensions;
    uniform float gain;
    in vec2 v_textureCoordinates;

    void main() {
      vec2 texel = 1.0 / colorTextureDimensions;
      float exposure = mix(1.1, 3.4, gain);
      float rowSum = 0.0;
      float rowW = 0.0;
      for (int x = -5; x <= 5; x++) {
        vec2 offset = vec2(float(x), 0.0) * texel * 4.0;
        vec3 s = texture(colorTexture, v_textureCoordinates + offset).rgb;
        float lum = dot(s, vec3(0.42, 0.45, 0.13)) * exposure;
        float bright = smoothstep(0.55, 1.15, lum);
        float w = exp(-float(x * x) / 18.0);
        rowSum += bright * w;
        rowW += w;
      }
      float scaled = rowSum / rowW * 255.0;
      out_FragColor = vec4(floor(scaled) / 255.0, fract(scaled), 0.0, 1.0);
    }
  `;

export const nightVisionShader = {
  name: 'surveillance',
  // The grain and scintillation step at this rate, and an idle scene is
  // redrawn at it while the style draws.
  timeHz: 15,
  passes: [
    {
      name: 'bloomRows',
      texture: 'bloomRowsTexture',
      uniforms: ['gain'],
      fragmentShader: NVG_BLOOM_ROWS_SHADER,
    },
  ],
  uniforms: {
    gain: { default: 0.5, min: 0, max: 1, label: msg('Gain') },
    bloom: { default: 0.4, min: 0, max: 1, label: msg('Bloom') },
    scanlineStr: { default: 0.15, min: 0, max: 1, label: msg('Scanlines') },
    pixelation: { default: 1.0, min: 1, max: 6, label: msg('Pixelation') },
  },
  fragmentShader: /* glsl */ `
    uniform sampler2D colorTexture;
    uniform sampler2D bloomRowsTexture;
    uniform vec2 colorTextureDimensions;
    uniform float intensity;
    uniform float time;
    uniform float gain;
    uniform float bloom;
    uniform float scanlineStr;
    uniform float pixelation;
    in vec2 v_textureCoordinates;
${SENSOR_WARP_GLSL}
    float hash(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    // The micro-channel plate's hexagonal fibre bundle, a few pixels across.
    float channelPlate(vec2 px) {
      vec2 r = vec2(1.0, 1.732);
      vec2 p = px / 3.0;
      vec2 a = mod(p, r) - r * 0.5;
      vec2 b = mod(p - r * 0.5, r) - r * 0.5;
      vec2 g = dot(a, a) < dot(b, b) ? a : b;
      return smoothstep(0.18, 0.32, dot(g, g));
    }

    void main() {
      vec2 uv = v_textureCoordinates;
      vec2 dims = colorTextureDimensions;
      vec2 texel = 1.0 / dims;
      vec3 original = texture(colorTexture, uv).rgb;

      // ── Eyepiece lens and tube aperture (sensorWarp.js) ──
      vec2 distUV = sensorBarrel(uv, SENSOR_NVG_K1 * intensity, SENSOR_NVG_K2 * intensity);
      float radius = sensorApertureRadius(uv, dims);
      float tubeMask = sensorTubeMask(radius);
      if (tubeMask <= 0.0 || distUV.x < 0.0 || distUV.x > 1.0 || distUV.y < 0.0 || distUV.y > 1.0) {
        out_FragColor = vec4(original * (1.0 - intensity), 1.0);
        return;
      }

      // ── Tube resolution ──
      float pixSize = mix(1.0, pixelation, intensity);
      vec2 snappedUV = floor(distUV * dims / pixSize) * pixSize / dims;
      vec2 sampleUV = mix(distUV, snappedUV, intensity);
      vec3 scene = texture(colorTexture, sampleUV).rgb;

      // ── Photocathode: GaAs sees red and near-IR better than the eye ──
      float lum = dot(scene, vec3(0.42, 0.45, 0.13));
      float exposure = mix(0.65, 2.15, gain);

      // ── Tube response: a toe that keeps the blacks deep, a long linear
      //    midtone and an exponential shoulder, so lit terrain stays textured
      //    instead of clipping into flat neon ──
      float signal = lum * exposure;
      float response = 1.0 - exp(-1.25 * signal);
      response = pow(response, 1.32);

      // Local contrast: a light unsharp step keeps the phosphor crisp.
      float lumN = dot(texture(colorTexture, sampleUV + vec2(0.0, texel.y)).rgb, vec3(0.42, 0.45, 0.13));
      float lumS = dot(texture(colorTexture, sampleUV - vec2(0.0, texel.y)).rgb, vec3(0.42, 0.45, 0.13));
      float lumE = dot(texture(colorTexture, sampleUV + vec2(texel.x, 0.0)).rgb, vec3(0.42, 0.45, 0.13));
      float lumW = dot(texture(colorTexture, sampleUV - vec2(texel.x, 0.0)).rgb, vec3(0.42, 0.45, 0.13));
      float detail = lum - 0.25 * (lumN + lumS + lumE + lumW);
      response = clamp(response + detail * exposure * 0.35, 0.0, 1.2);

      // ── Halation: the rows pass summed each row, the columns sum here ──
      float halo = 0.0;
      float haloW = 0.0;
      for (int y = -5; y <= 5; y++) {
        vec2 rows = texture(bloomRowsTexture, distUV + vec2(0.0, float(y)) * texel * 4.0).rg;
        float w = exp(-float(y * y) / 18.0);
        halo += (rows.r + rows.g / 255.0) * w;
        haloW += w;
      }
      halo /= haloW;
      response += halo * bloom * 1.25 * (1.0 - 0.45 * clamp(response, 0.0, 1.0));

      // ── Scintillation: photon-limited grain, strongest in the shadows,
      //    re-rolled each clock step; plus rare single-pixel sparkles ──
      // The clock's step, wrapped so the hash seeds stay precise for hours.
      float frame = mod(floor(time * 15.0), 251.0);
      vec2 grainPx = floor(gl_FragCoord.xy);
      float grain = hash(grainPx + frame * vec2(37.0, 17.0)) +
                    hash(grainPx * 1.618 + frame * vec2(11.0, 53.0)) - 1.0;
      float shadow = 1.0 - smoothstep(0.0, 0.85, response);
      response += grain * mix(0.055, 0.135, gain) * (0.4 + 0.6 * shadow) * intensity;
      float sparkle = step(0.9988 - 0.0008 * gain, hash(grainPx * 0.731 + frame * vec2(91.0, 7.0)));
      response += sparkle * shadow * 0.45 * gain * intensity;
      response = max(response, 0.0);

      // ── Micro-channel plate and the eyepiece display's raster ──
      response *= 1.0 - channelPlate(gl_FragCoord.xy) * 0.045 * intensity;
      float raster = mod(floor(gl_FragCoord.y), 2.0);
      response *= 1.0 - raster * scanlineStr * 0.22 * intensity;

      // ── P43 phosphor: near-black green in the shadows, yellow-green
      //    midtones, pale mint only where the screen genuinely saturates ──
      vec3 phosphor = vec3(0.24, 1.0, 0.30);
      vec3 phosphorHot = vec3(0.72, 1.0, 0.62);
      float hot = smoothstep(0.76, 1.25, response);
      vec3 nvg = response * mix(phosphor, phosphorHot, hot);
      nvg = nvg / (1.0 + 0.18 * nvg);
      nvg += vec3(0.004, 0.014, 0.007); // the screen's own faint glow

      // ── Tube shading: the centre is brightest, the rim vignettes out ──
      nvg *= 1.0 - radius * radius * 0.12;
      nvg *= tubeMask;

      // Blend against the same warped scene coordinate so fades never double-image.
      vec3 warpedOriginal = texture(colorTexture, distUV).rgb;
      out_FragColor = vec4(mix(warpedOriginal, clamp(nvg, 0.0, 1.0), intensity), 1.0);
    }
  `,
};
