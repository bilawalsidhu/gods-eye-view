import {
  presetSpriteScale,
  presetSpriteOutlinePx,
  transitStyleProfile,
} from './transitPresetStyle.js';
import {
  TRANSIT_HEADING_BODIES,
  TRANSIT_ICON_VIEW,
  TRANSIT_NEUTRAL_BODIES,
} from './transitIconArt.js';
// src/data/transitIcons.js
/**
 * Front-up transit-vehicle silhouettes, one per mode, as SVG data URIs for
 * Cesium billboards.
 *
 * Same house language as `aircraftIcons.js`: a 96-unit viewBox with the glyph
 * centred at (48,48), drawn nose toward -Y so the screen-projected rotation in
 * `iconOrientation.js` can spin the whole glyph, filled WHITE with a dark
 * hairline edge so the tint pipeline (billboard.color = the mode colour, plus
 * `.withAlpha` fades) keeps working. No glyph carries a colour of its own; a
 * hardcoded fill would fight the tint that tells a person what they are looking
 * at.
 *
 * These are plan views, the way a vehicle reads from a camera above a street —
 * not side elevations. Each mode has a DISTINCT outline so it is recognisable
 * at the ~18 px the fleet renders at, by shape and not only by colour: a bus is
 * short and blunt, a tram is long and slender with articulation joints, a metro
 * car is squared off, a mainline train has a tapered nose, and a ferry is a
 * hull with a bow. A trolleybus trails its two poles, a cable car is a short
 * single car, a monorail the slimmest bullet, a funicular hangs off its rope,
 * and a gondola is a cabin on its cable.
 *
 * Interior detail is drawn with the same dark hairline as the edge — windscreen
 * lines, articulation joints, a deck line — because a solid dark panel would
 * darken the tint and a white-on-white panel would vanish.
 */

const VIEW = TRANSIT_ICON_VIEW;
const C = VIEW / 2; // 48 — glyph centre

/**
 * The glyphs come from `transitIconArt.js`. Each body is drawn in a centred
 * frame (origin 0,0 = glyph centre), front toward -Y, in the 96-unit space
 * (half-extent up to ~45).
 *
 * Two sets. `HEADING_BODIES` is what a vehicle with a known course wears: every
 * outline has a front that cannot be mistaken for its back at fleet size — a
 * nose, a bow or a chamfered cab — because at twenty pixels a bus drawn as a
 * near-symmetric box gives no hint which way it is going, and a hairline
 * windscreen is far below one pixel. The front is part of the OUTLINE, not
 * interior ink, so it survives the tint, the halo (which strokes the outline)
 * and the sensor profiles (which keep only the outline).
 *
 * `NEUTRAL_BODIES` is what a vehicle with NO known course wears. Its billboard
 * sits at rotation 0, so a pointed glyph would claim it is heading north; these
 * outlines are the same footprint, symmetric end to end, and claim nothing.
 */
/**
 * Upright front-view bus glyph for buses with no known course: compact rounded
 * bus body with symmetric mirror ears (vertical row-width symmetry preserved so
 * an unrotated billboard never implies a compass heading), panoramic dark
 * windshield, destination header strip, twin headlights, center grille, and
 * subtle twin tire silhouettes. Reads unmistakably as a transit bus at 16–20 px
 * instead of a flat rounded rectangle.
 */
const NEUTRAL_BUS_BODY = `
    <path d="M-17,-34 L17,-34 C22.5,-34 26,-30.5 26,-25 L26,-11 L29.5,-11 C31,-11 32,-9.8 32,-8 L32,8 C32,9.8 31,11 29.5,11 L26,11 L26,25 C26,30.5 22.5,34 17,34 L-17,34 C-22.5,34 -26,30.5 -26,25 L-26,11 L-29.5,11 C-31,11 -32,9.8 -32,8 L-32,-8 C-32,-9.8 -31,-11 -29.5,-11 L-26,-11 L-26,-25 C-26,-30.5 -22.5,-34 -17,-34 Z"
          fill="white" stroke="rgba(0,0,0,0.34)" stroke-width="1.5" stroke-linejoin="round"/>
    <rect x="-14" y="-28" width="28" height="5.5" rx="2.5" fill="#08121a" fill-opacity="0.78"/>
    <rect x="-20.5" y="-18" width="41" height="24" rx="4" fill="#08121a" fill-opacity="0.9"/>
    <circle cx="-14" cy="19" r="4.6" fill="#08121a" fill-opacity="0.88"/>
    <circle cx="14" cy="19" r="4.6" fill="#08121a" fill-opacity="0.88"/>
    <rect x="-5.5" y="17" width="11" height="4" rx="2" fill="#08121a" fill-opacity="0.55"/>
    <rect x="-22" y="33" width="10.5" height="6.5" rx="2.5" fill="#05080C" fill-opacity="0.95"/>
    <rect x="11.5" y="33" width="10.5" height="6.5" rx="2.5" fill="#05080C" fill-opacity="0.95"/>`;

const HEADING_BODIES = TRANSIT_HEADING_BODIES;
const NEUTRAL_BODIES = Object.freeze({
  ...TRANSIT_NEUTRAL_BODIES,
  bus: NEUTRAL_BUS_BODY,
});

/** The modes this module can draw. */
export const TRANSIT_ICON_KINDS = Object.freeze(Object.keys(HEADING_BODIES));

const _iconCache = new Map();

const _b64 = (s) =>
  typeof btoa === 'function'
    ? btoa(s)
    : Buffer.from(s, 'utf8').toString('base64');

/**
 * Fleet raster size. Same reasoning as the aircraft fleet glyphs: Cesium's
 * billboard atlas has no mipmaps, so a texture far larger than its on-screen
 * footprint is GPU-minified into mush. Transit billboards render around 14–20
 * CSS px, so 48 px of source covers the band on a Retina display with very
 * little minification.
 */
const FLEET_RASTER_PX = 48;
/**
 * Source size for the selected vehicle: drawn at the fleet's size, from a
 * crisper raster under its wider halo.
 */
export const SELECTED_ICON_PX = 96;

/**
 * On-screen size the fleet glyph is authored for. A halo width asked for in
 * screen pixels is converted to viewBox units against this, so "two pixels of
 * ring" means two pixels on an eighteen-pixel billboard.
 */
export const FLEET_SCREEN_PX = 20;

/**
 * How a halo changes the glyph's frame. A thick outer stroke would clip at
 * the 96-unit box (the tram already reaches 42.5 of 48), so the viewBox is
 * padded by the stroke and the billboard has to grow by the same ratio to
 * keep the body its shipped size on screen.
 *
 * @param {number} haloScreenPx Ring width in final screen pixels (0 = none).
 * @param {number} [screenPx] Billboard size the ring is specified against.
 * @returns {{units: number, pad: number, ratio: number}} Stroke width in
 *   viewBox units (the visible ring is half of it, outside the body), the
 *   padding added on every side, and the frame growth factor to apply to the
 *   billboard's width and height.
 */
export function haloFrame(haloScreenPx, screenPx = FLEET_SCREEN_PX) {
  const ring = Number.isFinite(haloScreenPx) ? Math.max(0, haloScreenPx) : 0;
  if (ring === 0) return { units: 0, pad: 0, ratio: 1 };
  // Half the stroke lies outside the body, so a ring of R px needs 2R of
  // stroke. One screen pixel is VIEW/screenPx units.
  const units = (2 * ring * VIEW) / Math.max(1, screenPx);
  const pad = Math.ceil(units / 2) + 1;
  return { units, pad, ratio: (VIEW + 2 * pad) / VIEW };
}

/** Number of raster variants ever built — a bound a test can hold the cache to. */
export function transitIconCacheSize() {
  return _iconCache.size;
}

const _pipCache = new Map();

/**
 * The hollow halo a vehicle placed from its timetable wears: an open ring
 * round the glyph, white (so the mode tint colours it) on a dark edge, inside
 * the 96-unit box so the billboard keeps its size. Drawn under the body, so
 * a long glyph's ends sit over it.
 */
export const TIMETABLE_RING =
  '<circle cx="0" cy="0" r="42" fill="none" stroke="rgba(4,12,20,0.6)" stroke-width="8"/>' +
  '<circle cx="0" cy="0" r="42" fill="none" stroke="white" stroke-width="4.5"/>';

// Two open arcs mark a projected subterranean location without depth.
// Leave the ends of the heading glyph clear and reserve the full ring for timetable positions.
const LOCATION_ARCS = 'M-29,-26 A39,39 0 0 0 -29,26 M29,-26 A39,39 0 0 1 29,26';
const PROJECTED_LOCATION =
  `<path d="${LOCATION_ARCS}" fill="none" stroke="rgba(4,12,20,0.7)" stroke-width="9"/>` +
  `<path d="${LOCATION_ARCS}" fill="none" stroke="white" stroke-width="5"/>`;

/**
 * Soft, borderless luminous corridor glow pip used above silhouette range
 * (`imageLod` far image and far-zoom `ViewRef` fallback). White fill + radial
 * gradient glow halo with zero dark rim so mode-colour tinting works
 * identically to `transitIcon` and harmonises with luminous globe orbs across
 * Normal, CRT, NVG, FLIR, and Noir presets.
 *
 * @param {string} [style='normal'] Active visual preset id.
 * @returns {string} `data:image/svg+xml;base64,...`
 */
export function transitPipIcon(style = 'normal') {
  const profile = transitStyleProfile(style);
  let uri = _pipCache.get(profile);
  if (!uri) {
    const haloInner =
      profile === 'crt' ? '0.78' : profile === 'mono' ? '0.68' : '0.72';
    const haloEdge =
      profile === 'crt' ? '0.66' : profile === 'mono' ? '0.56' : '0.60';
    const haloMid =
      profile === 'crt' ? '0.30' : profile === 'mono' ? '0.24' : '0.26';
    const coreR = profile === 'normal' ? 21 : 23;
    const coreOpacity = profile === 'normal' ? '0.96' : '0.98';
    const pinR = profile === 'normal' ? 10 : 11;
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${FLEET_RASTER_PX}" height="${FLEET_RASTER_PX}" viewBox="0 0 ${VIEW} ${VIEW}">` +
      `<defs>` +
      `<radialGradient id="g" cx="50%" cy="50%" r="50%">` +
      `<stop offset="0%" stop-color="white" stop-opacity="${haloInner}"/>` +
      `<stop offset="46%" stop-color="white" stop-opacity="${haloEdge}"/>` +
      `<stop offset="72%" stop-color="white" stop-opacity="${haloMid}"/>` +
      `<stop offset="100%" stop-color="white" stop-opacity="0"/>` +
      `</radialGradient>` +
      `</defs>` +
      `<circle cx="${C}" cy="${C}" r="44" fill="url(#g)"/>` +
      `<circle cx="${C}" cy="${C}" r="${coreR}" fill="white" fill-opacity="${coreOpacity}"/>` +
      `<circle cx="${C}" cy="${C}" r="${pinR}" fill="white" fill-opacity="0.95"/>` +
      `</svg>`;
    uri = 'data:image/svg+xml;base64,' + _b64(svg);
    _pipCache.set(profile, uri);
  }
  return uri;
}

/**
 * Data URI for one mode's silhouette, lazily built and cached per kind, size,
 * halo and whether the vehicle has a known course.
 *
 * With a halo, the body is drawn twice: first as a wide dark stroke, then as
 * the shipped white fill with its hairline edge on top, so the ring sits
 * OUTSIDE the silhouette and the interior detail is untouched. The dark ring
 * is what survives NVG's auto-gain and FLIR's luma mapping when the bright
 * core alone would merge with a bright road.
 *
 * @param {string} kind One of TRANSIT_ICON_KINDS; anything else draws `unknown`.
 * @param {number} [px] Raster size.
 * @param {{haloScreenPx?: number, screenPx?: number, style?: string,
 *   heading?: boolean, timetable?: boolean, projected?: boolean}} [options] `heading: false` draws
 *   the symmetric outline for a vehicle whose course is unknown (its
 *   billboard is not rotated, so a front would point north for no reason).
 *   `timetable: true` rings the glyph with a hollow halo, for a vehicle placed
 *   from its timetable rather than reported ({@link TIMETABLE_RING}).
 *   `projected: true` marks a reported subterranean location with no depth.
 * @returns {string} `data:image/svg+xml;base64,...`
 */
export function transitIcon(kind, px = FLEET_RASTER_PX, options = {}) {
  const k = HEADING_BODIES[kind] ? kind : 'unknown';
  const selected = px > FLEET_RASTER_PX;
  px = selected ? SELECTED_ICON_PX : FLEET_RASTER_PX;
  const profile = transitStyleProfile(
    options.style ||
      (options.haloScreenPx >= 2
        ? 'thermal'
        : options.haloScreenPx === 1.25
          ? 'retro'
          : 'normal'),
  );
  const style =
    profile === 'mono' ? 'thermal' : profile === 'crt' ? 'retro' : 'normal';
  // Selected or not, the glyph is drawn at the fleet's size.
  const displayPx = FLEET_SCREEN_PX * presetSpriteScale(style, selected);
  const frame = haloFrame(presetSpriteOutlinePx(style, selected), displayPx);
  const heading = options.heading !== false;
  const timetable = options.timetable === true;
  const projected = !timetable && options.projected === true;
  const bodies = heading ? HEADING_BODIES : NEUTRAL_BODIES;
  const key = `${k}:${selected ? 1 : 0}:${profile}:${heading ? 'h' : 'n'}${timetable ? ':t' : projected ? ':p' : ''}`;
  let uri = _iconCache.get(key);
  if (!uri) {
    const size = VIEW + 2 * frame.pad;
    // Reuse the exact outer path. Sensors fill its interior without panel ink.
    const silhouette = bodies[k].match(/<path d="([^"]+)"/)[1];
    const body =
      profile === 'mono'
        ? `<path d="${silhouette}" fill="white" />`
        : bodies[k];
    const halo =
      frame.units > 0
        ? `<path d="${silhouette}" fill="none" stroke="#05080C" stroke-opacity="${profile === 'mono' ? '1' : '0.95'}" stroke-width="${frame.units.toFixed(2)}" stroke-linejoin="round"/>`
        : '';
    const cue = timetable
      ? TIMETABLE_RING
      : projected
        ? PROJECTED_LOCATION
        : '';
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(px * frame.ratio)}" height="${Math.round(px * frame.ratio)}" viewBox="${-frame.pad} ${-frame.pad} ${size} ${size}">` +
      `<g transform="translate(${C},${C})">${cue}${halo}${body}</g></svg>`;
    uri = 'data:image/svg+xml;base64,' + _b64(svg);
    _iconCache.set(key, uri);
  }
  return uri;
}
