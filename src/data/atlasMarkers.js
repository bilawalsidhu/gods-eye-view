/**
 * @module data/atlasMarkers
 * @description Atlas marker sprites: pre-baked SVG icons for point layers that
 * stand a luminous head on a fine gradient stem above its ground anchor.
 *
 * Every sprite is built once per visual key and cached, so a layer rasterises
 * each into the shared GPU icon atlas once and never redraws a canvas per
 * frame. A stemmed sprite is symmetric about its ground point: the head and
 * stem fill its upper half and its lower half is transparent (never drawn
 * or picked). It is drawn centred on the ground position with
 * `rotationMode: 'axis'` along the local vertical (`atlasUpAxis`), so the
 * rotation turns it about the ground point and the stem leans with
 * perspective as a world-vertical line would, while the GPU
 * `scaleByDistance` curve shrinks head and stem together. Three shapes share the geometry:
 * - `atlasGlowStemSvg`: a rimless luminous glow head on a stem (metro views).
 *   Only this head is drawn turned: it is rotationally symmetric, so the turn
 *   never shows in it.
 * - `atlasBadgeStemSvg`: a dark circular badge with a fine coloured rim and
 *   a white glyph, optionally with focus brackets for the selected item.
 *   Street views and selected items draw it flat on the ground point
 *   (`stemUnits: 0`), never turned, so its glyph always stands upright.
 * - `atlasStemVariant`: which stem length a view uses, from its height and
 *   pitch, with hysteresis so a view near a threshold does not flicker.
 */

/** Sprite width in SVG units; heads are drawn in the top 48 x 48 square. */
const UNITS = 48;
/** Raster scale over SVG units: a 48-unit sprite rasterises at 96 px. */
const RASTER = 2;

/**
 * Stem lengths in SVG units below the head centre, by variant. A sprite
 * drawn 24 CSS px wide shows half a unit per pixel, so `full` stands the
 * head 48 px above its ground point, `short` 30 px and `rise` 15 px: the
 * steps a stem grows through as the view descends into the metro tier.
 */
export const ATLAS_STEM_UNITS = Object.freeze({
  none: 0,
  rise: 30,
  short: 60,
  full: 96,
});

/** Street badge stem length in SVG units below the badge centre. */
export const ATLAS_BADGE_STEM_UNITS = 50;

/**
 * The Atlas visual tiers, by eye height (m): globe and continental views
 * above `metroM` draw plain rimless dots; the metro tier below it stands
 * heads on stems; the street tier below `streetM` draws circular badges flat
 * on their ground points, with no stem.
 */
export const ATLAS_TIERS = Object.freeze({
  /** Globe <-> metro: stems start growing below this height. */
  metroM: 25_000,
  /** Metro <-> street: circular badges below this height. */
  streetM: 2_500,
});

/**
 * The camera `changed` threshold a layer re-reads its tier at while the view
 * moves: a 1 % change of eye height or of half the field of view, well inside
 * every tier's hysteresis band, so a continuous zoom crosses each tier as it
 * passes instead of when the camera settles.
 */
export const ATLAS_TIER_CHANGED_THRESHOLD = 0.01;

/**
 * Eye heights (m) and camera pitches (radians below the horizon) where stems
 * grow, shorten or disappear. There is no stem above the metro tier; a stem
 * grows from `rise` to `full` as the view descends, and shortens or drops as
 * the view steepens toward straight down.
 */
export const ATLAS_STEM_LIMITS = Object.freeze({
  /** At or above this height every stem is flush (no stem): the metro tier. */
  noneAboveM: ATLAS_TIERS.metroM,
  /** Above this height (and up to `noneAboveM`) stems are just rising. */
  riseAboveM: 19_000,
  /** Above this height (and up to `riseAboveM`) stems are short. */
  shortAboveM: 13_000,
  /** Views steeper than this pitch below the horizon draw no stem. */
  noneSteeperRad: (78 * Math.PI) / 180,
  /** Views steeper than this (up to `noneSteeperRad`) draw short stems. */
  shortSteeperRad: (62 * Math.PI) / 180,
  /** Fractional height hysteresis around each height threshold. */
  heightHysteresis: 0.06,
  /** Pitch hysteresis (radians) around each pitch threshold. */
  pitchHysteresisRad: (3 * Math.PI) / 180,
});

const ORDER = ['none', 'rise', 'short', 'full'];

/**
 * The stem variant a view draws, from its eye height and pitch, holding the
 * previous variant inside each threshold's hysteresis band.
 * @param {number} heightM Eye height above the ellipsoid (m).
 * @param {number} pitchRad Camera pitch (radians; -π/2 looks straight down).
 *   Not finite: judged by height alone.
 * @param {'none'|'rise'|'short'|'full'|null} [previous] The variant last
 *   drawn.
 * @returns {'none'|'rise'|'short'|'full'} The variant to draw.
 */
export function atlasStemVariant(heightM, pitchRad, previous = null) {
  const limits = ATLAS_STEM_LIMITS;
  const h = Number.isFinite(heightM) ? Math.max(0, heightM) : Infinity;
  const steep = Number.isFinite(pitchRad) ? Math.max(0, -pitchRad) : 0;
  const prev = ORDER.indexOf(previous);
  // A threshold leans toward the previous variant by its hysteresis: a view
  // already short stays short a little past the line, and so on.
  const heightLimit = (limit, rank) =>
    prev < 0
      ? limit
      : prev >= rank
        ? limit * (1 + limits.heightHysteresis)
        : limit * (1 - limits.heightHysteresis);
  const pitchLimit = (limit, rank) =>
    prev < 0
      ? limit
      : prev >= rank
        ? limit + limits.pitchHysteresisRad
        : limit - limits.pitchHysteresisRad;
  let rank = 3;
  if (h > heightLimit(limits.shortAboveM, 3)) rank = 2;
  if (h > heightLimit(limits.riseAboveM, 2)) rank = 1;
  // At or above the metro line: flat (an exact 25 km cold start included).
  if (h >= heightLimit(limits.noneAboveM, 1)) rank = 0;
  if (steep > pitchLimit(limits.shortSteeperRad, 3)) rank = Math.min(rank, 2);
  if (steep > pitchLimit(limits.noneSteeperRad, 1)) rank = 0;
  return ORDER[rank];
}

/**
 * Whether a view is in the street tier (circular badges), holding the
 * previous answer inside a ±12 % band around `streetM`.
 * @param {number} heightM Eye height above the ellipsoid (m).
 * @param {boolean} [previous=false] Whether the last view was.
 * @param {number} [streetM=ATLAS_TIERS.streetM] The street tier's ceiling.
 * @returns {boolean} Whether the view draws street badges.
 */
export function atlasStreetTier(
  heightM,
  previous = false,
  streetM = ATLAS_TIERS.streetM,
) {
  if (!Number.isFinite(heightM)) return false;
  return heightM < streetM * (previous ? 1.12 : 0.88);
}

/**
 * A pose's pitch in radians below the local horizon (negative looking down):
 * its own `pitch` when given, else from its view direction and position.
 * @param {{pitch?: number, position?: {x: number, y: number, z: number},
 *   direction?: {x: number, y: number, z: number}}} pose A camera pose.
 * @returns {number} Pitch (radians), NaN when the pose has neither.
 */
export function atlasPosePitch(pose) {
  if (Number.isFinite(pose?.pitch)) return pose.pitch;
  const p = pose?.position;
  const d = pose?.direction;
  if (!p || !d) return Number.NaN;
  const pLen = Math.hypot(p.x, p.y, p.z);
  const dLen = Math.hypot(d.x, d.y, d.z);
  if (!(pLen > 0) || !(dLen > 0)) return Number.NaN;
  const sine = (p.x * d.x + p.y * d.y + p.z * d.z) / (pLen * dLen);
  return Math.asin(Math.max(-1, Math.min(1, sine)));
}

/**
 * The local vertical at a geodetic position: the unit ECEF ellipsoid normal,
 * frozen so a layer can hand the same axis to every write.
 * @param {number} lonDeg Longitude (degrees).
 * @param {number} latDeg Latitude (degrees).
 * @returns {Readonly<{x: number, y: number, z: number}>} Unit ECEF axis.
 */
export function atlasUpAxis(lonDeg, latDeg) {
  const lon = (lonDeg * Math.PI) / 180;
  const lat = (latDeg * Math.PI) / 180;
  const c = Math.cos(lat);
  return Object.freeze({
    x: c * Math.cos(lon),
    y: c * Math.sin(lon),
    z: Math.sin(lat),
  });
}

/**
 * A baked atlas sprite: its icon `image` (an SVG image reference the GPU icon
 * atlas rasterises once), the stem length below the head centre and the
 * sprite's height, both in SVG units (the sprite is 48 units wide). A stemmed
 * sprite's ground point is its centre.
 * @typedef {Readonly<{image: Readonly<{svg: string}>, stemUnits: number,
 *   heightUnits: number}>} AtlasSprite
 */

/**
 * The drawn CSS size of a sprite at a given width, keeping its aspect.
 * @param {AtlasSprite} sprite A sprite from this module.
 * @param {number} widthPx Drawn width (CSS px).
 * @returns {[number, number]} Width and height (CSS px).
 */
export function atlasSpriteSize(sprite, widthPx) {
  return [widthPx, (widthPx * sprite.heightUnits) / UNITS];
}

const SPRITES = new Map();

/** A cached frozen sprite for `key`, built by `make` the first time. */
function cached(key, make) {
  let sprite = SPRITES.get(key);
  if (!sprite) {
    sprite = Object.freeze(make());
    SPRITES.set(key, sprite);
  }
  return sprite;
}

/**
 * The root of a sprite `height` units tall, rasterised at twice its size (the
 * atlas caps a raster at 256 px).
 */
function svgRoot(height, body) {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${UNITS * RASTER}" ` +
    `height="${height * RASTER}" viewBox="0 0 ${UNITS} ${height}">` +
    body +
    `</svg>`
  );
}

/**
 * A tapering stem from `top` to the bottom of the sprite, fading toward the
 * ground, with a faint contact pip where it meets the anchor.
 */
function stemMarkup(id, color, top, bottom, { opacity, width }) {
  const half = width / 2;
  const foot = Math.max(0.3, half * 0.45);
  return (
    `<linearGradient id="${id}" x1="0" y1="${top}" x2="0" y2="${bottom}" ` +
    `gradientUnits="userSpaceOnUse">` +
    `<stop offset="0" stop-color="${color}" stop-opacity="${opacity}"/>` +
    `<stop offset="0.55" stop-color="${color}" ` +
    `stop-opacity="${(opacity * 0.6).toFixed(3)}"/>` +
    `<stop offset="1" stop-color="${color}" ` +
    `stop-opacity="${(opacity * 0.22).toFixed(3)}"/>` +
    `</linearGradient>` +
    `<path d="M${24 - half} ${top} L${24 + half} ${top} L${24 + foot} ` +
    `${bottom - 1.2} L${24 - foot} ${bottom - 1.2} Z" fill="url(#${id})"/>` +
    `<circle cx="24" cy="${bottom - 1.4}" r="1.4" fill="${color}" ` +
    `fill-opacity="${(opacity * 0.7).toFixed(3)}"/>`
  );
}

/**
 * Cached rimless luminous glow head standing on a fine gradient stem. With
 * `stem: 'none'` it is a plain 48 x 48 glow dot drawn centred on its anchor.
 * @param {object} options
 * @param {string} options.color Head and stem colour (`#rrggbb`).
 * @param {'none'|'short'|'full'} [options.stem='full'] Stem length.
 * @param {number} [options.coreRadius=7.2] Solid core radius (units).
 * @param {number} [options.haloRadius=16] Halo radius (units).
 * @param {number} [options.haloOpacity=0.8] Halo opacity at the core.
 * @param {boolean} [options.pip=false] A white hot-spot in the core.
 * @param {number} [options.stemOpacity=0.78] Stem opacity under the head.
 * @param {number} [options.stemWidth=1.5] Stem width under the head (units).
 * @param {boolean} [options.hollow=false] Draw the head as a clean ring.
 * @returns {AtlasSprite} The sprite.
 */
export function atlasGlowStemSvg({
  color,
  stem = 'full',
  coreRadius = 7.2,
  haloRadius = 16,
  haloOpacity = 0.8,
  pip = false,
  stemOpacity = 0.78,
  stemWidth = 1.5,
  hollow = false,
} = {}) {
  const stemUnits = ATLAS_STEM_UNITS[stem] ?? ATLAS_STEM_UNITS.full;
  const key =
    `glow-stem:${color}:${stemUnits}:${coreRadius}:${haloRadius}:` +
    `${haloOpacity}:${pip ? 1 : 0}:${stemOpacity}:${stemWidth}:${hollow ? 1 : 0}`;
  return cached(key, () => {
    // Stemmed: the ground at 24 + stemUnits, mirrored by a transparent half.
    const groundUnits = 24 + stemUnits;
    const heightUnits = stemUnits ? 2 * groundUnits : UNITS;
    const corePct = Math.round((coreRadius / haloRadius) * 100);
    const head =
      `<radialGradient id="h" cx="50%" cy="50%" r="50%">` +
      `<stop offset="0%" stop-color="${color}" stop-opacity="${haloOpacity}"/>` +
      `<stop offset="${corePct}%" stop-color="${color}" ` +
      `stop-opacity="${haloOpacity}"/>` +
      `<stop offset="${Math.min(99, corePct + 30)}%" stop-color="${color}" ` +
      `stop-opacity="${(haloOpacity * 0.44).toFixed(3)}"/>` +
      `<stop offset="100%" stop-color="${color}" stop-opacity="0"/>` +
      `</radialGradient>` +
      `<circle cx="24" cy="24" r="${haloRadius}" fill="url(#h)"/>` +
      (hollow
        ? `<circle cx="24" cy="24" r="${coreRadius}" fill="none" ` +
          `stroke="${color}" stroke-opacity="0.65" stroke-width="1.4"/>`
        : `<circle cx="24" cy="24" r="${coreRadius}" fill="${color}"/>`) +
      (pip
        ? `<circle cx="24" cy="24" r="1.9" fill="#ffffff" fill-opacity="0.92"/>`
        : '');
    const body = stemUnits
      ? stemMarkup('s', color, 24 + coreRadius + 0.6, groundUnits, {
          opacity: stemOpacity,
          width: stemWidth,
        }) + head
      : head;
    return {
      image: Object.freeze({
        svg: svgRoot(heightUnits, `<defs></defs>${body}`),
      }),
      stemUnits,
      heightUnits,
    };
  });
}

/** Minimal white glyph markup centred on (24, 24) in a 48-unit square. */
function glyphMarkup(glyph, color) {
  if (glyph === 'camera') {
    // A solid video camera: a rounded body and a lens wedge, filled so it
    // reads as a camera at 25 CSS px.
    return (
      `<rect x="14.2" y="18.6" width="13.4" height="10.8" rx="2.4" ` +
      `fill="${color}"/>` +
      `<path d="M28.6 22.6 L33.6 19.6 L33.6 28.4 L28.6 25.4 Z" ` +
      `fill="${color}" stroke="${color}" stroke-width="1.2" ` +
      `stroke-linejoin="round"/>`
    );
  }
  if (glyph === 'plate') {
    // A licence plate reader: a plate outline with a solid reading bar.
    return (
      `<rect x="14.4" y="18.4" width="19.2" height="11.2" rx="2" ` +
      `fill="none" stroke="${color}" stroke-width="1.6"/>` +
      `<rect x="18.6" y="22.9" width="10.8" height="2.2" rx="1.1" ` +
      `fill="${color}"/>`
    );
  }
  return `<circle cx="24" cy="24" r="4.6" fill="${color}"/>`;
}

/** Corner focus brackets around a badge of radius `r`. */
function bracketMarkup(color, r) {
  const o = r + 3.4;
  const l = 5.2;
  const corner = (sx, sy) => {
    const x = 24 + sx * o;
    const y = 24 + sy * o;
    return `M${x} ${y - sy * l} L${x} ${y} L${x - sx * l} ${y}`;
  };
  return (
    `<path d="${corner(-1, -1)} ${corner(1, -1)} ${corner(1, 1)} ` +
    `${corner(-1, 1)}" fill="none" stroke="${color}" stroke-width="2" ` +
    `stroke-linecap="round" stroke-linejoin="round"/>`
  );
}

/**
 * Cached dark circular badge with a fine coloured rim and a white glyph,
 * standing on a short gradient stem. The rim is 3.2 units (about 1.7 CSS px
 * at 25 px wide) inside a tight dark halo, so the feed colour reads at 1x DPR
 * on bright imagery; `brackets` adds corner focus brackets in `bracketColor`.
 * @param {object} options
 * @param {string} options.rim Rim and stem colour (`#rrggbb`).
 * @param {'camera'|'plate'|'dot'} [options.glyph='camera'] Inner glyph.
 * @param {string} [options.glyphMarkup] SVG markup drawn instead of `glyph`,
 *   centred on (24, 24) (a tactical glyph, `tacticalGlyphMarkup`).
 * @param {string} [options.glyphColor='#ffffff'] Glyph colour.
 * @param {string} [options.disc='#0b1118'] Disc fill.
 * @param {number} [options.discOpacity=0.9] Disc opacity.
 * @param {boolean} [options.brackets=false] Draw focus brackets.
 * @param {string} [options.bracketColor] Bracket colour (default the rim).
 * @param {number} [options.stemUnits=ATLAS_BADGE_STEM_UNITS] Stem length
 *   below the badge centre (units); 0 draws the badge alone, centred, as
 *   every Atlas layer does (a badge with a glyph is never turned).
 * @returns {AtlasSprite} The sprite.
 */
export function atlasBadgeStemSvg({
  rim,
  glyph = 'camera',
  glyphMarkup: customGlyph = null,
  glyphColor = '#ffffff',
  disc = '#0b1118',
  discOpacity = 0.9,
  brackets = false,
  bracketColor = rim,
  stemUnits = ATLAS_BADGE_STEM_UNITS,
} = {}) {
  const key =
    `badge-stem:${rim}:${customGlyph ?? glyph}:${glyphColor}:${disc}:` +
    `${discOpacity}:` +
    `${brackets ? bracketColor : '-'}:${stemUnits}`;
  return cached(key, () => {
    const r = 15.6;
    const groundUnits = 24 + stemUnits;
    const heightUnits = stemUnits ? 2 * groundUnits : UNITS;
    const head =
      // A tight dark halo outside the rim keeps the feed colour separated from
      // bright imagery at 1x DPR, then the disc and its rim (3.2 units: about
      // 1.7 CSS px at 25 px wide).
      `<circle cx="24" cy="24" r="${r + 3}" fill="none" stroke="#04070b" ` +
      `stroke-opacity="0.55" stroke-width="2.8"/>` +
      `<circle cx="24" cy="24" r="${r}" fill="${disc}" ` +
      `fill-opacity="${discOpacity}" stroke="${rim}" stroke-opacity="1" ` +
      `stroke-width="3.2"/>` +
      (customGlyph ?? glyphMarkup(glyph, glyphColor)) +
      (brackets ? bracketMarkup(bracketColor, r) : '');
    const body = stemUnits
      ? stemMarkup('s', rim, 24 + r + 1.2, groundUnits, {
          opacity: 0.85,
          width: 1.6,
        }) + head
      : head;
    return {
      image: Object.freeze({
        svg: svgRoot(heightUnits, `<defs></defs>${body}`),
      }),
      stemUnits,
      heightUnits,
    };
  });
}
