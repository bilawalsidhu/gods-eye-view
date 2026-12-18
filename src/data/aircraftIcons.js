// src/data/aircraftIcons.js
/**
 * Nose-up white aircraft silhouettes, one per classifyAircraft() kind, as SVG
 * data URIs for Cesium billboards.
 *
 * Glyphs are centred at (48,48) in a 96-unit viewBox and rastered at the requested px.
 * Billboard dimensions set the on-screen size. Raster size controls fidelity. Airliner,
 * widebody, turboprop and helicopter use refined recognition-chart drawings. Quadjet and
 * glider use the bold chart symbols.
 *
 * All glyphs are nose-up (nose toward -Y at rotation 0; the screen-projected
 * rotation pipeline in iconOrientation.js spins the whole glyph). Fill is white
 * with a subtle dark hairline stroke so the tint pipeline (billboard.color =
 * white / cyan-tracked / amber-military, plus .withAlpha fades) keeps working —
 * no per-glyph hardcoded colors that would fight the tint.
 *
 * The helicopter is a top-down body under a four-blade rotor drawn in three
 * frames (`aircraftIcon('helicopter', px, frame)`, turned by
 * `spriteFrames.js`). Two kinds are not aircraft: `vehicle`, one sprite for
 * every airport vehicle, and `station`, a mast for ground stations, drawn
 * upright.
 *
 * Silhouette language follows skylight's type-aware glyphs (MIT,
 * https://github.com/cpaczek/skylight): slender fuselages, swept wings for
 * jets, long high-aspect wings for the glider, straight wings + prop discs for
 * props, a rotor disc + tail boom + tail-rotor for the helicopter, and a delta
 * for the fast jet. Each class has a DISTINCT planform so it reads at ~20px by
 * shape alone: every glyph is fitted to the same extent, so none is bigger
 * than another.
 */

import {
  AIRCRAFT_BODIES,
  AIRCRAFT_ICON_VIEW,
  BODY_HALF_EXTENT,
  GLYPH_HALF_EXTENT,
  HELICOPTER_FRAMES,
} from './aircraftIconArt.js';

const VIEW = AIRCRAFT_ICON_VIEW;
const C = VIEW / 2; // 48 — glyph centre

// The glyphs come from aircraftIconArt.js. Each body is drawn in a centred
// coordinate frame (origin 0,0 = glyph centre), nose toward -Y. Numbers are in
// the 96-unit space (half-extent up to ~45).
const BODIES = AIRCRAFT_BODIES;

/** How many rotor frames the helicopter turns through. */
export const ROTOR_FRAMES = HELICOPTER_FRAMES.length;
/** The frame a helicopter holds when its rotor does not turn. */
export const ROTOR_STILL_FRAME = 1;

/** A supported helicopter rotor frame, or the still frame. */
export function rotorFrameIndex(frame) {
  return Number.isInteger(frame) && frame >= 0 && frame < ROTOR_FRAMES
    ? frame
    : ROTOR_STILL_FRAME;
}

/**
 * The helicopter, seen from above: a cabin, tail boom and tail plane under a
 * four-blade main rotor. The rotor turns in {@link ROTOR_FRAMES} frames 30°
 * apart; four blades repeat every 90°, so the third frame steps back onto
 * the first and the loop is seamless. The middle frame (blades as an X) is
 * the still one.
 *
 * One rotor frame: the disc, two crossed blades, the body over them.
 */
function helicopterBody(frame) {
  return HELICOPTER_FRAMES[frame] ?? HELICOPTER_FRAMES[ROTOR_STILL_FRAME];
}

const _iconCache = new Map();

/** Raster size of the default fleet glyph. Billboards draw at about 40–58 device px.
 *  The atlas has no mipmaps, so ≤1.6× minification keeps the glyphs crisp. */
export const FLEET_ICON_PX = 64;
/** Raster size of the tracked glyph and every glyph's near image. The tracked
 *  billboard is the sustained large 2D glyph, so it keeps a 192 px texture. */
export const TRACKED_ICON_PX = 192;
/** Classes drawn with another class's glyph. */
const ICON_KIND_ALIASES = Object.freeze({
  regionaljet: 'airliner',
  testtransmitter: 'station',
});

/**
 * Data URI for a class silhouette (lazily built, cached per kind, size and
 * frame). The default size serves the fleet; pass
 * `aircraftIcon(kind, TRACKED_ICON_PX)` for the near image.
 * @param {string} kind A `classifyAircraft()` class, or a TR-3B kind.
 * @param {number} [px] Raster size.
 * @param {number} [frame] A helicopter's rotor frame, 0 to `ROTOR_FRAMES - 1`
 *   (the still frame by default); other kinds have one image.
 * @returns {string}
 */
export function aircraftIcon(kind, px = FLEET_ICON_PX, frame) {
  kind = ICON_KIND_ALIASES[kind] ?? kind;
  const heli = kind === 'helicopter';
  const k = heli || BODIES[kind] ? kind : 'airliner';
  const f = heli ? rotorFrameIndex(frame) : 0;
  const key = `${k}@${px}#${f}`;
  let uri = _iconCache.get(key);
  if (!uri) {
    const body = heli ? helicopterBody(f) : BODIES[k];
    // Every sprite draws at one size. The bodies were drawn at different spans
    // (a light aircraft's half-extent is 32.8 units, a quadjet's 47), so each
    // is scaled until its farthest painted edge, stroke included, sits
    // GLYPH_HALF_EXTENT units from the centre. BODY_HALF_EXTENT holds each
    // body's measured half-extent; aircraftIcons.test.mjs re-measures the
    // rasters.
    const fit = +(GLYPH_HALF_EXTENT / BODY_HALF_EXTENT[k]).toFixed(4);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${VIEW} ${VIEW}"><g transform="translate(${C},${C}) scale(${fit})">${body}</g></svg>`;
    uri = 'data:image/svg+xml;base64,' + btoa(svg);
    _iconCache.set(key, uri);
  }
  return uri;
}
