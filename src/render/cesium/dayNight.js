/**
 * @module render/cesium/dayNight
 * @description A day and night as a camera in orbit sees them, on the
 * application viewer. Cesium's own day/night shading keeps the night side at
 * 30% of daylight and turns itself off below ~3,600 km
 * (`Globe#lightingFadeOutDistance`), so the night side reads as dusk, and
 * only from far away. Once per viewer, `attachDayNight`:
 *
 * - darkens the night side to ~4% from far out, fading back to the ordinary
 *   imagery as the camera comes within ~600 km, on both of Cesium's lighting
 *   paths (terrain with and without vertex normals), through a string edit
 *   of Cesium's `GlobeFS`;
 * - shows NASA Black Marble city lights on the night side (VIIRS 2016, NASA
 *   GIBS), drawn unlit, and keeps the ground atmosphere dark there;
 * - gives the photorealistic 3D tiles, which are unlit, the same day, night
 *   and city lights with a custom shader, and dissolves them into a NASA Blue
 *   Marble globe between 2,500 and 6,000 km, so the far-out Earth carries the
 *   day/night shading too;
 * - draws the Sun as a white disc in a soft glare, brightens the Moon, and
 *   fades the Milky Way and stars while the Sun or the sunlit Earth is in
 *   view, as a camera exposed for daylight would;
 * - turns the Display panel's sun lighting on unless the user saved a choice.
 *
 * The GIBS layers come through its geographic (EPSG:4326) WMS: the Web
 * Mercator tiles stop at 85.05°, and Cesium smears that edge into a streaked
 * disc over each pole. The shader edits are exact-text matches against
 * Cesium's `GlobeFS`; if Cesium changes a line, that edit is skipped with a
 * warning and Cesium's own shading stays (`dayNight.test.mjs` checks them
 * against the installed Cesium). Revalidate on engine upgrades.
 */
import * as Cesium from 'cesium';
import { EARTH_AT_NIGHT_URL } from '../../sky/assets.js';
import {
  dropGlobeSurfaceShaders,
  globeSurfaceShaderSet,
  moonMaterial,
  sunTextureCommand,
} from './internals.js';

const GIBS_WMS = 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi';
/** Where the Display panel keeps the sky switches (src/viewSky.js). */
const SKY_KEY = 'godsEyeView.viewSky';
/** Daylight share left on the night side (Cesium: 0.3). */
export const NIGHT_FLOOR = 0.04;
/**
 * The night side shows from far out only: in full above 2,600 km, gone
 * below 600 km, so zooming in on a night-side place gives the ordinary
 * imagery. GLSL, 0 close and 1 far, by the camera's distance from the
 * Earth's centre (6,378 km + 600 km, over 2,000 km).
 */
const NIGHT_ZOOM_FADE =
  'clamp((length(czm_viewerPositionWC) - 6978000.0) / 2000000.0, 0.0, 1.0)';
/** Camera heights (m) of the 3D tiles to globe crossfade. */
export const BLEND_NEAR_M = 2_500_000;
export const BLEND_FAR_M = 6_000_000;
/** Globe tile error while the far-out map shows (the app's quality is ~4.6). */
const FAR_MAP_SSE = 1.5;

const GEODETIC_UP_EC =
  'czm_normal3D * czm_geodeticSurfaceNormal(v_positionMC, vec3(0.0), vec3(1.0))';

/**
 * Edits to Cesium's `GlobeFS`, `[from, to]`, applied in order. Day/night
 * layer alphas also apply on the vertex-lighting path (terrain with normals),
 * the night blend uses the ellipsoid normal so it is defined on both paths,
 * and both paths keep NIGHT_FLOOR of daylight at night, no fade to full
 * daylight up close, and draw night imagery (the city lights) unlit. On the
 * vertex path the terrain's own relief stays as a 0.6–1.25× modulation.
 */
export const GLOBE_SHADER_EDITS = [
  [
    /#if defined\(APPLY_DAY_NIGHT_ALPHA\) && defined\(ENABLE_DAYNIGHT_SHADING\)/g,
    '#if defined(APPLY_DAY_NIGHT_ALPHA) && (defined(ENABLE_DAYNIGHT_SHADING) || defined(ENABLE_VERTEX_LIGHTING))',
  ],
  [
    'float nightBlend = 1.0 - clamp(czm_getLambertDiffuse(czm_lightDirectionEC, normalEC) * 5.0, 0.0, 1.0);',
    `float nightBlend = (1.0 - clamp(czm_getLambertDiffuse(czm_lightDirectionEC, ${GEODETIC_UP_EC}) * 5.0, 0.0, 1.0)) * ${NIGHT_ZOOM_FADE};`,
  ],
  [
    'float diffuseIntensity = clamp(czm_getLambertDiffuse(czm_lightDirectionEC, normalize(v_normalEC)) * u_lambertDiffuseMultiplier + u_vertexShadowDarkness, 0.0, 1.0);',
    `float dayNightSun = czm_getLambertDiffuse(czm_lightDirectionEC, ${GEODETIC_UP_EC});
    float dayNightRelief = clamp(czm_getLambertDiffuse(czm_lightDirectionEC, normalize(v_normalEC)) / max(dayNightSun, 0.05), 0.6, 1.25);
    float diffuseIntensity = clamp(dayNightSun * 5.0 * dayNightRelief + ${NIGHT_FLOOR.toFixed(3)}, 0.0, 1.0);
    diffuseIntensity = mix(1.0, diffuseIntensity, ${NIGHT_ZOOM_FADE});
    // dayNight.js: night imagery (city lights) is its own light.
    diffuseIntensity = mix(diffuseIntensity, 1.0, nightBlend);`,
  ],
  [
    'float diffuseIntensity = clamp(czm_getLambertDiffuse(czm_lightDirectionEC, normalEC) * 5.0 + 0.3, 0.0, 1.0);\n    diffuseIntensity = mix(1.0, diffuseIntensity, fade);',
    `float diffuseIntensity = clamp(czm_getLambertDiffuse(czm_lightDirectionEC, normalEC) * 5.0 + ${NIGHT_FLOOR.toFixed(3)}, 0.0, 1.0);
    // dayNight.js: dark at night from far out (NIGHT_ZOOM_FADE), and night
    // imagery (city lights) is its own light.
    diffuseIntensity = mix(1.0, diffuseIntensity, ${NIGHT_ZOOM_FADE});
    diffuseIntensity = mix(diffuseIntensity, 1.0, nightBlend);`,
  ],
];

/**
 * Apply GLOBE_SHADER_EDITS to one shader text.
 * @param {string} text
 * @returns {{text: string, applied: number}} the edited text and how many
 *   edits matched.
 */
export function editGlobeShader(text) {
  let applied = 0;
  let out = text;
  for (const [from, to] of GLOBE_SHADER_EDITS) {
    const next = out.replace(from, to);
    if (next !== out) applied += 1;
    out = next;
  }
  return { text: out, applied };
}

function editSource(source) {
  if (!source?.sources) return source;
  let applied = 0;
  let edited = false;
  source.sources = source.sources.map((text) => {
    if (typeof text !== 'string') return text;
    if (text.includes('dayNight.js:')) edited = true;
    const result = editGlobeShader(text);
    applied += result.applied;
    return result.text;
  });
  if (!edited && applied < GLOBE_SHADER_EDITS.length)
    console.warn(
      `[dayNight] Cesium's GlobeFS changed: ${applied} of ${GLOBE_SHADER_EDITS.length} shading edits applied`,
    );
  return source;
}

/** Edit the globe's fragment shader now and whenever Cesium rebuilds it. */
function editGlobeShaders(globe) {
  const set = globeSurfaceShaderSet(globe);
  if (!set || set.dayNightEdited) return;
  set.dayNightEdited = true;
  let current = editSource(set.baseFragmentShaderSource);
  Object.defineProperty(set, 'baseFragmentShaderSource', {
    configurable: true,
    get: () => current,
    set: (value) => {
      current = editSource(value);
    },
  });
  // Programs built before the edit (none, normally) are dropped.
  dropGlobeSurfaceShaders(set);
}

function savedLightingChoice(storage) {
  try {
    const saved = JSON.parse(storage?.getItem(SKY_KEY) ?? 'null');
    return typeof saved?.lighting === 'boolean' ? saved.lighting : undefined;
  } catch {
    return undefined;
  }
}

/** A GIBS layer, whole-Earth including the poles, ~500 m at level 8. */
function gibsProvider(layers, time, format, credit) {
  return new Cesium.WebMapServiceImageryProvider({
    url: GIBS_WMS,
    layers,
    parameters: { format, transparent: false, time, version: '1.1.1' },
    tilingScheme: new Cesium.GeographicTilingScheme(),
    tileWidth: 512,
    tileHeight: 512,
    maximumLevel: 8,
    credit: new Cesium.Credit(credit),
  });
}

/**
 * Keep the city lights directly above the base map: the lowest imagery layer
 * other than `extra` (the far-out map), or above `extra` if it is the only one.
 */
function keepAboveBase(layers, lights, extra) {
  let moving = false;
  const place = () => {
    if (moving || !layers.contains(lights)) return;
    let base;
    for (let i = 0; i < layers.length; i++) {
      const layer = layers.get(i);
      if (layer === lights) continue;
      if (layer !== extra) {
        base = layer;
        break;
      }
      base ??= layer;
    }
    const at = layers.indexOf(lights);
    const want = base
      ? layers.indexOf(base) + (at < layers.indexOf(base) ? 0 : 1)
      : 0;
    if (at === want) return;
    moving = true;
    try {
      layers.remove(lights, false);
      layers.add(lights, base ? layers.indexOf(base) + 1 : 0);
    } finally {
      moving = false;
    }
  };
  layers.layerAdded.addEventListener(place);
  layers.layerRemoved.addEventListener(place);
  layers.layerMoved.addEventListener(place);
  place();
}

/**
 * The Sun's sprite: Cesium draws a yellow halo with a six-ray burst. This is
 * a white disc, slightly oversized as a camera saturates past the Sun's
 * edge, in a glare that falls off like scattered light (~1/r²), warm away
 * from the disc.
 */
const SUN_TEXTURE_FS = `
uniform float u_radiusTS;
in vec2 v_textureCoordinates;
void main()
{
    vec2 position = v_textureCoordinates - vec2(0.5);
    float radius = length(position) * (2.0 / sqrt(2.0));
    float x = radius / u_radiusTS;
    float disc = 1.0 - smoothstep(1.2, 1.5, x);
    float glare = 1.0 / (1.0 + 0.05 * x * x) + 0.6 / (1.0 + 0.006 * x * x);
    glare *= 1.0 - smoothstep(0.3, 0.7, radius);
    float alpha = clamp(disc + glare, 0.0, 1.0);
    vec3 warm = vec3(1.0, 0.94, 0.84);
    vec3 color = mix(warm, vec3(1.0), clamp(disc + 0.6 / (1.0 + 0.3 * x * x), 0.0, 1.0));
    out_FragColor = vec4(color, alpha);
}
`;

/** Swap the shader the Sun builds its sprite with, each time it rebuilds it. */
function restyleSun(sun) {
  if (!sun || sun.dayNightStyled) return;
  sun.dayNightStyled = true;
  const update = sun.update;
  sun.update = function (...args) {
    const result = update.apply(this, args);
    const compute = sunTextureCommand(this);
    if (compute && compute.fragmentShaderSource !== SUN_TEXTURE_FS)
      compute.fragmentShaderSource = SUN_TEXTURE_FS;
    return result;
  };
  // A wider sprite, so the glare has room to fade out.
  sun.glowFactor = 2.2;
}

/**
 * The photorealistic tiles' day and night: sunlit by the angle of the sun at
 * each spot, as dark at night as the globe, with city lights from the
 * bundled Earth at night (EARTH_AT_NIGHT_URL). Up close one light pixel
 * (~5 km) covers a district, so the tiles' own bright surfaces (roads,
 * roofs) carry the glow there. `u_fade` dissolves the tiles into the globe
 * with a stable per-pixel threshold; `u_sunlit` 0 leaves their colours as
 * the tiles have them.
 */
function tilesDayNightShader() {
  return new Cesium.CustomShader({
    mode: Cesium.CustomShaderMode.MODIFY_MATERIAL,
    lightingModel: Cesium.LightingModel.UNLIT,
    uniforms: {
      u_nightLights: {
        type: Cesium.UniformType.SAMPLER_2D,
        value: new Cesium.TextureUniform({ url: EARTH_AT_NIGHT_URL.href }),
      },
      u_sunlit: { type: Cesium.UniformType.FLOAT, value: 1 },
      u_fade: { type: Cesium.UniformType.FLOAT, value: 1 },
    },
    fragmentShaderText: `
void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material)
{
    float dither = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    if (dither >= u_fade) discard;
    if (u_sunlit < 0.5) return;
    vec3 up = normalize(fsInput.attributes.positionWC);
    float sun = max(dot(up, czm_sunDirectionWC), 0.0);
    // Linear light: 0.008 shows on screen like the globe's 4% night.
    float zoomNight = clamp((length(czm_viewerPositionWC) - 6978000.0) / 2000000.0, 0.0, 1.0);
    float lit = mix(1.0, clamp(sun * 5.0 + 0.008, 0.0, 1.0), zoomNight);
    float night = (1.0 - clamp(sun * 5.0, 0.0, 1.0)) * zoomNight;
    vec2 uv = vec2(atan(up.y, up.x) / czm_twoPi + 0.5, asin(clamp(up.z, -1.0, 1.0)) / czm_pi + 0.5);
    vec3 lights = texture(u_nightLights, uv).rgb;
    float grey = dot(lights, vec3(0.2125, 0.7154, 0.0721));
    lights = clamp((mix(vec3(grey), lights, 0.6) - 0.5) * 1.15 + 0.5, 0.0, 1.0);
    lights = czm_srgbToLinear(pow(lights, vec3(1.0 / 0.9)));
    float detail = dot(material.diffuse, vec3(0.2125, 0.7154, 0.0721));
    float far = smoothstep(20000.0, 300000.0, length(czm_viewerPositionWC) - 6371000.0);
    lights *= mix(0.15 + 2.5 * detail, 1.0, far);
    material.diffuse = material.diffuse * lit + lights * night;
}
`,
  });
}

function isPhotorealisticTileset(tileset) {
  const url = String(tileset?.resource?.url ?? '');
  return /tile\.googleapis\.com|\/3dtiles\//i.test(url);
}

function eachTileset(collection, visit) {
  const n = collection?.length ?? 0;
  for (let i = 0; i < n; i++) {
    const primitive = collection.get(i);
    if (primitive instanceof Cesium.Cesium3DTileset) visit(primitive);
    else if (typeof primitive?.get === 'function' && 'length' in primitive)
      eachTileset(primitive, visit);
  }
}

/**
 * Share of the photorealistic tiles drawn at a camera height: 1 below
 * BLEND_NEAR_M, 0 above BLEND_FAR_M, smoothstep between.
 * @param {number} heightM
 */
export function tilesFade(heightM) {
  const t = Math.min(
    1,
    Math.max(0, (heightM - BLEND_NEAR_M) / (BLEND_FAR_M - BLEND_NEAR_M)),
  );
  return 1 - t * t * (3 - 2 * t);
}

/**
 * The tiles up close, the globe with its day/night shading far out. Only
 * while the base is photorealistic tiles with the globe hidden: the globe and
 * `map` show underneath during the blend and above it, and are handed back
 * hidden below it; any other base keeps the globe as it set it.
 */
function blendTilesWithGlobe(scene, globe, map) {
  let shader;
  let ownGlobe = false;
  let baseSse;
  // Give the quality setting back, unless it changed meanwhile.
  const restoreSse = () => {
    if (
      baseSse !== undefined &&
      globe.maximumScreenSpaceError === Math.min(baseSse, FAR_MAP_SSE)
    )
      globe.maximumScreenSpaceError = baseSse;
    baseSse = undefined;
  };
  scene.preRender.addEventListener(() => {
    let tiles;
    eachTileset(scene.primitives, (tileset) => {
      if (
        !tiles &&
        !tileset.isDestroyed?.() &&
        tileset.show &&
        isPhotorealisticTileset(tileset)
      )
        tiles = tileset;
    });
    if (!tiles || (globe.show && !ownGlobe)) {
      if (ownGlobe) restoreSse();
      ownGlobe = false;
      map.show = false;
      return;
    }
    shader ??= tilesDayNightShader();
    if (tiles.customShader !== shader) tiles.customShader = shader;
    shader.setUniform('u_sunlit', globe.enableLighting ? 1 : 0);
    const fade = tilesFade(scene.camera.positionCartographic?.height ?? 0);
    shader.setUniform('u_fade', fade);
    if (fade < 1) {
      if (!globe.show) {
        globe.show = true;
        ownGlobe = true;
        baseSse = globe.maximumScreenSpaceError;
        globe.maximumScreenSpaceError = Math.min(baseSse, FAR_MAP_SSE);
      }
      map.show = true;
      if (scene.imageryLayers.indexOf(map) !== 0)
        scene.imageryLayers.lowerToBottom(map);
    } else {
      if (ownGlobe) {
        globe.show = false;
        restoreSse();
      }
      ownGlobe = false;
      map.show = false;
    }
  });
}

function smoothstep(edge0, edge1, x) {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * A daylight exposure for the sky, 0..1 (1 leaves it as set): low while the
 * Sun is near the view's centre or the sunlit Earth fills the view.
 * @param {{sunAngle: number, halfFov: number, earthRadius: number,
 *   earthAngle: number, sunUp: number}} view angles in radians: the Sun and
 *   the Earth's centre from the view direction, the view's half field of
 *   view, the Earth's angular radius, and `sunUp` the cosine of the Sun's
 *   angle from the camera's zenith (above 0 over the day side).
 */
export function skyExposure({
  sunAngle,
  halfFov,
  earthRadius,
  earthAngle,
  sunUp,
}) {
  const sunGlare = 1 - smoothstep(halfFov * 0.4, halfFov + 0.35, sunAngle);
  const earthInView =
    1 - smoothstep(earthRadius, earthRadius + halfFov, earthAngle);
  const earthGlare =
    earthInView *
    smoothstep(0, 0.6, Math.max(0, sunUp)) *
    Math.min(1, (earthRadius / halfFov) * 0.9);
  return 1 - 0.85 * Math.max(sunGlare, 0.8 * earthGlare);
}

/** Fade the Milky Way and stars with skyExposure, each drawn frame. */
function exposeSky(scene) {
  const sky = scene.skyBox;
  if (!sky || !('milkyWayIntensity' in sky)) return;
  const base = sky.milkyWayIntensity;
  const toSun = new Cesium.Cartesian3();
  const up = new Cesium.Cartesian3();
  const angle = (a, b) =>
    Math.acos(Math.min(1, Math.max(-1, Cesium.Cartesian3.dot(a, b))));
  scene.preRender.addEventListener(() => {
    const camera = scene.camera;
    const sunWC = scene.context?.uniformState?.sunPositionWC;
    if (!sunWC || !camera?.positionWC) return;
    Cesium.Cartesian3.normalize(
      Cesium.Cartesian3.subtract(sunWC, camera.positionWC, toSun),
      toSun,
    );
    const r = Cesium.Cartesian3.magnitude(camera.positionWC);
    Cesium.Cartesian3.normalize(camera.positionWC, up);
    const exposure = skyExposure({
      sunAngle: angle(camera.directionWC, toSun),
      halfFov: (camera.frustum.fov ?? 1) / 2,
      earthRadius: Math.asin(
        Math.min(1, Cesium.Ellipsoid.WGS84.minimumRadius / r),
      ),
      earthAngle: Math.PI - angle(camera.directionWC, up),
      sunUp: Cesium.Cartesian3.dot(up, toSun),
    });
    sky.milkyWayIntensity = base * exposure;
    if ('starVisibility' in sky) sky.starVisibility = 0.25 + 0.75 * exposure;
  });
}

/**
 * Give `viewer` the day and night this module describes.
 * @param {Cesium.Viewer} viewer
 * @param {{storage?: Storage}} [options] where the Display panel's saved sky
 *   choice is read from.
 */
export function attachDayNight(
  viewer,
  { storage = globalThis.localStorage } = {},
) {
  const { scene } = viewer;
  const globe = scene.globe;
  if (!globe) return;
  editGlobeShaders(globe);
  restyleSun(scene.sun);
  exposeSky(scene);
  // Cesium's Moon reads as dull grey; a camera exposed for the sunlit Earth
  // sees it about this much brighter (same texture, same phase).
  const moon = moonMaterial(scene.moon);
  if (moon?.uniforms && 'color' in moon.uniforms)
    moon.uniforms.color = new Cesium.Color(1.7, 1.7, 1.7, 1);

  // The ground atmosphere stays dark at night however far the camera is.
  globe.nightFadeOutDistance = 1e12;
  globe.nightFadeInDistance = 2e12;
  globe.dynamicAtmosphereLighting = true;
  globe.dynamicAtmosphereLightingFromSun = true;
  if (savedLightingChoice(storage) === undefined) globe.enableLighting = true;

  const lights = new Cesium.ImageryLayer(
    gibsProvider(
      'VIIRS_Black_Marble',
      '2016-01-01',
      'image/png',
      'City lights: NASA Black Marble (VIIRS 2016, NASA GIBS)',
    ),
    {
      dayAlpha: 0,
      nightAlpha: 1,
      // Black Marble's land and sea are a moonlit navy: dim but visible,
      // with the lights carrying the night side.
      contrast: 1.15,
      gamma: 0.9,
      saturation: 0.6,
    },
  );
  // Day/night alpha only applies with lighting on; without it the layer
  // would cover the whole globe, so it shows only while the sun lights it.
  lights.show = globe.enableLighting;
  scene.preRender.addEventListener(() => {
    if (lights.show !== globe.enableLighting)
      lights.show = globe.enableLighting;
  });
  const map = new Cesium.ImageryLayer(
    gibsProvider(
      'BlueMarble_ShadedRelief_Bathymetry',
      '2004-08-01',
      'image/jpeg',
      'Blue Marble: NASA Earth Observatory (GIBS)',
    ),
    // Matched by sampled pixels to the photorealistic tiles at the hand-off.
    // Gamma and saturation only: with brightness, contrast and gamma all set
    // on this layer, real GPUs (Apple Metal, AMD) drew the city-light layer
    // above it in daylight too; SwiftShader did not.
    { gamma: 1.3, saturation: 0.9 },
  );
  map.show = false;
  scene.imageryLayers.add(map, 0);
  scene.imageryLayers.add(lights);
  keepAboveBase(scene.imageryLayers, lights, map);
  blendTilesWithGlobe(scene, globe, map);
  scene.requestRender();
}
