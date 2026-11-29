// src/data/aircraftIcons.js
/**
 * Nose-up white aircraft silhouettes, one per classifyAircraft() kind, as SVG
 * data URIs for Cesium billboards.
 *
 * FIDELITY NOTE (2026-07-02): redrawn at a 96×96 viewBox (glyph centered at
 * 48,48) instead of the old 32×32. The billboards themselves are still added at
 * width/height 20 (24 tracked) in flights.js / militaryFlights.js, so Cesium
 * DOWN-samples this larger, higher-precision source to the same on-screen
 * footprint — crisp anti-aliased edges instead of an upscaled 32px bitmap. The
 * on-screen size is unchanged (the billboard's explicit width/height, not the
 * SVG's, sets the pixel size — the intrinsic SVG size only controls raster
 * fidelity).
 *
 * All glyphs are nose-up (nose toward -Y at rotation 0; the screen-projected
 * rotation pipeline in iconOrientation.js spins the whole glyph). Fill is white
 * with a subtle dark hairline stroke so the tint pipeline (billboard.color =
 * white / cyan-tracked / amber-military, plus .withAlpha fades) keeps working —
 * no per-glyph hardcoded colors that would fight the tint.
 *
 * MIXED-SET UPDATE (2026-08-15, owner Hangar picks): airliner/widebody/
 * turboprop/helicopter use the "refined" recognition-chart redraw;
 * quadjet/glider use the "bold" chart-symbol redraw; light/fastjet keep the
 * original drawings. Raster fidelity doubled (192px source, same 96 coords).
 *
 * The helicopter is a top-down body under a four-blade rotor drawn in three
 * frames (`aircraftIcon('helicopter', px, frame)`, turned by
 * `rotorFrames.js`). Two kinds are not aircraft: `vehicle`, one sprite for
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

const _b64 = (s) =>
  typeof btoa === 'function'
    ? btoa(s)
    : Buffer.from(s, 'utf8').toString('base64');

/** Fleet raster: billboards render at ~40–58 DEVICE px (width 20–24 CSS ×
 *  Retina × class scale). Cesium's billboard atlas has no mipmaps, so a big
 *  texture gets GPU-minified into mush (192 px ÷ 40 = 4.8× — the owner's
 *  "soft" glyphs; the pre-2026-08-15 96 px raster aliased instead). Rastering
 *  NEAR the display size lets the browser's SVG AA do the work: crisp AND
 *  smooth. 64 covers the 40–58 px fleet band with ≤1.6× minification. */
const FLEET_RASTER_PX = 64;
/** Raster size of the default fleet glyph. */
export const FLEET_ICON_PX = FLEET_RASTER_PX;
/** Tracked raster: the tracked billboard is the one SUSTAINED large 2D glyph
 *  (close-zoom fleet flybys hand off to 3D models). Keep the 192 px texture so
 *  it stays crisp at its biggest on-screen sizes. */
const TRACKED_RASTER_PX = 192;

/** Raster size of the tracked glyph and every glyph's near image. */
export const TRACKED_ICON_PX = TRACKED_RASTER_PX;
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
export function aircraftIcon(kind, px = FLEET_RASTER_PX, frame) {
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
    uri = 'data:image/svg+xml;base64,' + _b64(svg);
    _iconCache.set(key, uri);
  }
  return uri;
}
