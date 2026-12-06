import { msg } from '../i18n/marker.js';
import { SENSOR_WARP_GLSL } from './sensorWarp.js';

/**
 * An RGB aperture-grille CRT seen through a camera. Pixelation sets the
 * phosphor pitch, distortion sets the shared lens, and instability controls
 * the captured raster's exposure, chroma phase and phosphor noise.
 */
export const retroShader = {
  name: 'retro',
  timeHz: 15,
  uniforms: {
    pixelation: { default: 2.8, min: 1, max: 10, label: msg('Pixelation') },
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
    const vec3 LUMA = vec3(0.299, 0.587, 0.114);
    const float TAU = 6.2831853;

    float hash(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    vec3 phosphorEmission(vec2 uv) {
      vec3 sampleColor = texture(colorTexture, uv).rgb;
      float peak = max(sampleColor.r, max(sampleColor.g, sampleColor.b));
      return sampleColor * smoothstep(0.45, 0.95, peak);
    }

    void main() {
      vec2 uv = v_textureCoordinates;
      vec2 dims = colorTextureDimensions;
      float curve = distortion * intensity;
      vec2 distUV = sensorBarrel(uv, SENSOR_CRT_K1 * curve, SENSOR_CRT_K2 * curve);

      // Signed distance to the inside of the tube face, in render pixels.
      float radius = min(dims.x, dims.y) * 0.025;
      vec2 corner = (abs(distUV - 0.5) - 0.5) * dims + radius;
      float edge = length(max(corner, 0.0)) + min(max(corner.x, corner.y), 0.0) - radius;
      float bezel = 1.0 - smoothstep(-1.5 * czm_pixelRatio, 0.0, edge);
      if (bezel <= 0.0) {
        out_FragColor = vec4(texture(colorTexture, uv).rgb * (1.0 - intensity), 1.0);
        return;
      }

      // Lay out the glass in CSS pixels, then snap strips and rows to whole
      // framebuffer pixels. At the factory pitch one triad spans 6 CSS px.
      float pixSize = pixelation;
      float stripeWidth = max(1.0, round(round(pixSize * 0.65) * czm_pixelRatio));
      float rowPitch = max(2.0, round(round(pixSize * 1.5) * czm_pixelRatio));
      vec2 pitchUV = vec2(3.0 * stripeWidth, rowPitch) / dims;
      float samplePitch = max(1.0, pixSize * czm_pixelRatio);
      vec2 pixUV = (floor(distUV * dims / samplePitch) + 0.5) * samplePitch / dims;

      // Keep fine map strokes between cell centres. Convergence falls off
      // toward the centre and stays within a phosphor strip at the edges.
      vec2 fromCentre = distUV * 2.0 - 1.0;
      vec2 fringe = fromCentre * dot(fromCentre, fromCentre) * 0.35 * stripeWidth / dims;
      vec3 signal = vec3(texture(colorTexture, pixUV + fringe).r,
                         texture(colorTexture, pixUV).g,
                         texture(colorTexture, pixUV - fringe).b);
      vec3 warpedOriginal = texture(colorTexture, distUV).rgb;
      vec3 color = mix(warpedOriginal, signal, 0.72);

      // Scatter each lit phosphor's emission into the space between triads.
      // Interpolating the four surrounds gives isolated highlights a soft
      // tail across the glass; the wider horizontal pitch sets its shape.
      vec2 cell = distUV / pitchUV - 0.5;
      vec2 centre = (floor(cell) + 0.5) * pitchUV;
      vec2 weight = smoothstep(0.0, 1.0, fract(cell));
      vec3 halo = mix(
        mix(phosphorEmission(centre), phosphorEmission(centre + vec2(pitchUV.x, 0.0)), weight.x),
        mix(phosphorEmission(centre + vec2(0.0, pitchUV.y)), phosphorEmission(centre + pitchUV), weight.x),
        weight.y
      );
      color += 0.28 * halo * (1.0 - color);

      // A small rotation of the signal's I/Q chroma changes its hue while
      // leaving luminance and the location of a scan unchanged.
      float frame = mod(floor(time * 15.0 + 0.5), 251.0);
      float phase = (hash(vec2(frame, 7.0)) - 0.5) * 0.065 * instability;
      float i = dot(color, vec3(0.596, -0.274, -0.322));
      float q = dot(color, vec3(0.211, -0.523, 0.312));
      color += phase * (i * vec3(0.621, -0.647, 1.703) - q * vec3(0.956, -0.272, -1.106));

      // Unity mean per channel across each RGB triplet, and unity mean
      // exposure across each row including its dark scanline trough.
      float strip = floor(gl_FragCoord.x / stripeWidth);
      float channel = mod(strip, 3.0);
      vec3 grille = vec3(equal(vec3(channel), vec3(0.0, 1.0, 2.0)));
      color *= 0.83 + 0.51 * grille;
      float troughWidth = max(1.0, round(rowPitch * 0.25));
      float trough = step(rowPitch - troughWidth, mod(gl_FragCoord.y, rowPitch));
      color *= (1.0 - 0.30 * trough) / (1.0 - 0.30 * troughWidth / rowPitch);

      // A camera shutter drifts through the raster refresh. The squared lobe
      // averages 3/8 per revolution; removing its mean keeps exposure stable.
      float roll = 0.5 + 0.5 * cos(TAU * (distUV.y + fract(time * 0.16)));
      float flicker = hash(vec2(frame, 19.0)) - 0.5;
      vec2 phosphor = vec2(strip, floor(gl_FragCoord.y / rowPitch));
      float noise = hash(phosphor + frame * vec2(5.0, 13.0)) - 0.5;
      color *= 1.0 + instability * (0.085 * (roll * roll - 0.375) + 0.028 * flicker + 0.035 * noise);

      // Curved glass darkens at grazing angles and picks up a broad,
      // stationary reflection near the upper edge.
      float rim = smoothstep(0.3, 1.85, dot(fromCentre, fromCentre));
      color *= vec3(1.01, 1.0, 0.98) * (1.0 - 0.18 * rim);
      float sheen = smoothstep(0.50, 1.03, distUV.y - 0.18 * distUV.x);
      color += vec3(0.012, 0.016, 0.020) * sheen * (1.0 - clamp(dot(color, LUMA), 0.0, 1.0));
      color *= bezel;

      // The fade, the pick and the brackets share the same lens.
      out_FragColor = vec4(mix(warpedOriginal, clamp(color, 0.0, 1.0), intensity), 1.0);
    }
  `,
};
