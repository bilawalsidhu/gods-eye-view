/**
 * @module render/cesium/earthShadow
 * @description Markers that darken while the Earth is between them and the
 * Sun (`SetSpec.earthShadow`, for points and GPU icons).
 *
 * Each marker works it out in the vertex shader that places it: how far its
 * horizon dips at its height, and whether the Sun is above or below that
 * horizon. So an airliner keeps the light for a few degrees past sunset on
 * the ground, and a satellite goes dark only inside the Earth's shadow. It
 * costs a few instructions a marker, and nothing on the CPU per marker.
 *
 * It belongs to the day and night seen from far out: full above 2,600 km of
 * camera height, gone below 600 km, and off while Sun lighting is off.
 */
import * as Cesium from 'cesium';
import { pointUniforms } from './internals.js';

/** Share of its brightness a marker loses in full shadow. */
export const SHADOW_DEPTH = 0.5;
/** The Earth's mean radius, as the shader takes it. */
const EARTH_RADIUS_M = 6_371_000;
/** Camera distance from the Earth's centre where the darkening starts. */
const FADE_FROM_M = 6_978_000;
const FADE_OVER_M = 2_000_000;
/**
 * Half the width of the shadow's edge, radians: 5 degrees near the ground,
 * where the air scatters the last light, and about the Sun's own disc from
 * 300 km up.
 */
const EDGE_AIR = 0.0873;
const EDGE_SPACE = 0.0093;

/**
 * The share of brightness taken in full shadow this frame, 0 for none.
 * @param {object} scene Cesium Scene.
 * @returns {number}
 */
export function shadowAmount(scene) {
  const eye = scene?.camera?.positionWC;
  if (!eye || scene.globe?.enableLighting !== true) return 0;
  const distance = Math.hypot(eye.x, eye.y, eye.z);
  return (
    SHADOW_DEPTH *
    Math.min(1, Math.max(0, (distance - FADE_FROM_M) / FADE_OVER_M))
  );
}

/** `earthShadowLight(world)`: a marker's brightness at `world`, 1 in sunlight. */
export const EARTH_SHADOW_GLSL = /* glsl */ `
uniform float u_earthShadow; // share of brightness taken in full shadow
float earthShadowLight(vec3 world) {
  float radius = length(world);
  if (u_earthShadow <= 0.0 || radius <= 0.0) return 1.0;
  float sunHeight = asin(clamp(dot(world / radius, czm_sunDirectionWC), -1.0, 1.0));
  float dip = acos(clamp(${EARTH_RADIUS_M.toFixed(1)} / radius, 0.0, 1.0));
  float edge = mix(${EDGE_AIR}, ${EDGE_SPACE},
    smoothstep(50000.0, 300000.0, radius - ${EARTH_RADIUS_M.toFixed(1)}));
  return 1.0 - u_earthShadow * (1.0 - smoothstep(-edge, edge, sunHeight + dip));
}
`;

const MAIN = /void\s+main\s*\(\s*\)/;
const COLOURS_SET = /v_innerPercent = 1\.0 - outlinePercent;/;
let warned = false;

/**
 * Cesium's point shader with the shadow on its colours, or the source as
 * given, with a warning, when Cesium has changed it.
 * @param {object} source A Cesium ShaderSource.
 */
export function shadowedPointSource(source) {
  const text = source.sources.join('\n');
  if (!MAIN.test(text) || !COLOURS_SET.test(text)) {
    if (!warned)
      console.warn(
        '[render] Cesium’s point shader changed; points keep their colours in Earth’s shadow',
      );
    warned = true;
    return source;
  }
  const next = source.clone();
  next.sources = [
    text.replace(MAIN, `${EARTH_SHADOW_GLSL}\n$&`).replace(
      COLOURS_SET,
      `float earthShadowLit = earthShadowLight(positionHigh + positionLow);
    v_color.rgb *= earthShadowLit;
    v_outlineColor.rgb *= earthShadowLit;
    $&`,
    ),
  ];
  return next;
}

/**
 * Darken a point collection's points in Earth's shadow. Cesium has no public
 * shader hook for points, so while this collection updates, and only then,
 * the program it asks for is built from `shadowedPointSource`.
 * @param {object} points Cesium PointPrimitiveCollection.
 * @param {() => number} amount `shadowAmount` of its scene.
 * @returns {object} `points`.
 */
export function shadowPoints(points, amount) {
  pointUniforms(points).u_earthShadow = amount;
  const update = points.update;
  points.update = function (frameState) {
    const { ShaderProgram } = Cesium;
    const { replaceCache } = ShaderProgram;
    ShaderProgram.replaceCache = (options) =>
      replaceCache.call(ShaderProgram, {
        ...options,
        vertexShaderSource: shadowedPointSource(options.vertexShaderSource),
      });
    try {
      return update.call(this, frameState);
    } finally {
      ShaderProgram.replaceCache = replaceCache;
    }
  };
  return points;
}
