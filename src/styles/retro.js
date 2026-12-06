import { msg } from '../i18n/marker.js';
import { SENSOR_WARP_GLSL } from './sensorWarp.js';

/**
 * An RGB aperture-grille CRT. Pixelation sets the signal sampling resolution.
 * Distortion curves the glass. Instability controls tracking and phosphor noise.
 */
export const retroShader = {
  name: 'retro',
  timeHz: 30,
  uniforms: {
    pixelation: { default: 1.8, min: 1, max: 10, label: msg('Pixelation') },
    distortion: { default: 0.12, min: 0, max: 1, label: msg('Distortion') },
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
    const vec3 LUMA = vec3(0.299, 0.587, 0.114);

    float hash(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    vec3 phosphorEmission(vec2 uv) {
      vec3 sampleColor = texture(colorTexture, clamp(uv, 0.0, 1.0)).rgb;
      float peak = max(sampleColor.r, max(sampleColor.g, sampleColor.b));
      return sampleColor * smoothstep(0.45, 0.95, peak);
    }

    void main() {
      vec2 uv = v_textureCoordinates;
      vec2 dims = colorTextureDimensions;
      float curve = distortion * intensity;
      vec2 distUV = sensorBarrel(uv, SENSOR_CRT_K1 * curve, SENSOR_CRT_K2 * curve);

      // Signed distance to the inside of the tube face, in render pixels.
      float radius = min(dims.x, dims.y) * 0.04;
      vec2 corner = (abs(distUV - 0.5) - 0.5) * dims + radius;
      float edge = length(max(corner, 0.0)) + min(max(corner.x, corner.y), 0.0) - radius;
      float feather = min(dims.x, dims.y) * 0.012;
      float bezel = 1.0 - smoothstep(-feather, 0.0, edge);
      if (bezel <= 0.0) {
        out_FragColor = vec4(texture(colorTexture, uv).rgb * (1.0 - intensity), 1.0);
        return;
      }

      // The grille is fixed to the glass at 6 by 4 CSS pixels per triad.
      float stripeWidth = max(1.0, round(2.0 * czm_pixelRatio));
      float rowPitch = max(2.0, round(4.0 * czm_pixelRatio));
      vec2 pitchUV = vec2(3.0 * stripeWidth, rowPitch) / dims;

      // One tracking band moves down the raster, delaying the signal by row.
      float row = floor(gl_FragCoord.y / rowPitch);
      float y01 = gl_FragCoord.y / dims.y;
      float d = fract(y01 + time * 0.07) - 0.5;
      float band = exp(-d * d / (2.0 * 0.03 * 0.03));
      float comb = 0.75 + 0.25 * (2.0 * hash(vec2(row, 3.0)) - 1.0);
      float shear = instability * intensity * 7.0 * czm_pixelRatio * band * comb;
      vec2 sigUV = clamp(distUV + vec2(shear / dims.x, 0.0), 0.0, 1.0);
      float samplePitch = max(1.0, pixelation * czm_pixelRatio);
      vec2 pixUV = (floor(sigUV * dims / samplePitch) + 0.5) * samplePitch / dims;
      pixUV = clamp(pixUV, 0.0, 1.0);

      // Delay red and blue while retaining the sampled signal's luminance.
      vec2 fromCentre = distUV * 2.0 - 1.0;
      float r2 = dot(fromCentre, fromCentre);
      vec2 fringe = fromCentre * r2 * 0.35 * stripeWidth / dims;
      fringe.x += band * instability * 1.5 * stripeWidth / dims.x;
      vec3 sampled = texture(colorTexture, pixUV).rgb;
      vec3 signal = vec3(texture(colorTexture, clamp(pixUV + fringe, 0.0, 1.0)).r,
                         sampled.g,
                         texture(colorTexture, clamp(pixUV - fringe, 0.0, 1.0)).b);
      signal += dot(sampled - signal, LUMA);
      vec3 warpedOriginal = texture(colorTexture, sigUV).rgb;
      vec3 color = mix(warpedOriginal, signal, 0.72);

      // Scatter each lit phosphor's emission into the space between triads.
      // Interpolating the four surrounds gives isolated highlights a soft
      // tail across the glass; the wider horizontal pitch sets its shape.
      vec2 cell = sigUV / pitchUV - 0.5;
      vec2 centre = (floor(cell) + 0.5) * pitchUV;
      vec2 weight = smoothstep(0.0, 1.0, fract(cell));
      vec3 halo = mix(
        mix(phosphorEmission(centre), phosphorEmission(centre + vec2(pitchUV.x, 0.0)), weight.x),
        mix(phosphorEmission(centre + vec2(0.0, pitchUV.y)), phosphorEmission(centre + pitchUV), weight.x),
        weight.y
      );
      color += 0.28 * halo * (1.0 - color);

      // Unity mean per channel across each RGB triplet, and unity mean
      // exposure across each row including its dark scanline trough.
      float strip = floor(gl_FragCoord.x / stripeWidth);
      float channel = mod(strip, 3.0);
      vec3 grille = vec3(equal(vec3(channel), vec3(0.0, 1.0, 2.0)));
      color *= 0.83 + 0.51 * grille;
      float troughWidth = max(1.0, round(rowPitch * 0.25));
      float trough = step(rowPitch - troughWidth, mod(gl_FragCoord.y, rowPitch));
      color *= (1.0 - 0.30 * trough) / (1.0 - 0.30 * troughWidth / rowPitch);

      // Each phosphor carries its own zero-mean grain.
      float frame = mod(floor(time * 15.0 + 0.5), 251.0);
      float noise = hash(vec2(strip, row) + frame * vec2(5.0, 13.0)) - 0.5;
      color *= 1.0 + 0.025 * instability * noise;

      // Curved glass darkens at grazing angles and picks up a broad,
      // stationary reflection near the upper edge.
      float rim = smoothstep(0.55, 2.0, r2);
      color *= vec3(1.01, 1.0, 0.98) * (1.0 - 0.12 * rim);
      float sheen = smoothstep(0.50, 1.03, distUV.y - 0.18 * distUV.x);
      color += vec3(0.012, 0.016, 0.020) * sheen * (1.0 - clamp(dot(color, LUMA), 0.0, 1.0));
      color *= bezel;

      // The fade, the pick and the brackets share the same lens.
      out_FragColor = vec4(mix(warpedOriginal, clamp(color, 0.0, 1.0), intensity), 1.0);
    }
  `,
};
