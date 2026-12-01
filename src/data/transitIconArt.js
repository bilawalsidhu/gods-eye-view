// Generated with the rest of the map icon art from one source: do not edit by
// hand. Change the art at its source and copy it here again.

/**
 * The transit vehicle glyphs: front-up plan views, one per mode, each drawn in a
 * centred frame (origin = glyph centre) of a 96-unit box, front toward -Y,
 * white with a dark hairline edge and panel lines. The first path of each glyph
 * is its outline; what follows is panel ink.
 */

/** The glyph's box edge, SVG units. */
export const TRANSIT_ICON_VIEW = 96;

/** Hairline dark edge, matching the aircraft glyph weight at this box size. */
const STROKE =
  'stroke="rgba(0,0,0,0.34)" stroke-width="1.5" stroke-linejoin="round"';
/** Interior panel lines: the same ink, thinner, capped so joints read cleanly. */
const DETAIL =
  'stroke="rgba(0,0,0,0.30)" stroke-width="1.5" stroke-linecap="round" fill="none"';

/**
 * What a vehicle with a known course wears: every outline has a front that
 * cannot be mistaken for its back at fleet size (a nose, a bow or a chamfered
 * cab), part of the OUTLINE so it survives the tint, the halo and the sensor
 * profiles.
 */
export const TRANSIT_HEADING_BODIES = Object.freeze({
  // Bus: short, broad, square-shouldered behind an arrow-like nose. The shape
  // everything else reads against, and the one most people will see most often,
  // so it carries the boldest front.
  bus: `
    <path d="M0,-41 L17,-25 L17,28 C17,32 14,34 0,34 C-14,34 -17,32 -17,28
             L-17,-25 Z"
          fill="white" ${STROKE}/>
    <path d="M-11,-21 L11,-21" ${DETAIL}/>
    <path d="M-11,20 L11,20" ${DETAIL}/>`,

  // Tram / light rail: longer and slimmer than a bus, a short pointed cab and
  // the two articulation joints of a modern low-floor tram.
  tram: `
    <path d="M0,-44 L10,-33 L10,38 C10,41 8,42.5 0,42.5 C-8,42.5 -10,41 -10,38
             L-10,-33 Z"
          fill="white" ${STROKE}/>
    <path d="M-10,-13 L10,-13" ${DETAIL}/>
    <path d="M-10,13 L10,13" ${DETAIL}/>
    <path d="M-8,-29 L8,-29" ${DETAIL}/>`,

  // Metro / subway: squared off and wider than a tram, the cab end chamfered to
  // a narrow flat face; the rear stays square.
  subway: `
    <path d="M-4,-40 L4,-40 L11.5,-30 L11.5,40 L-11.5,40 L-11.5,-30 Z"
          fill="white" ${STROKE}/>
    <path d="M-11.5,-26 L11.5,-26" ${DETAIL}/>
    <path d="M-11.5,0 L11.5,0" ${DETAIL}/>
    <path d="M-11.5,32 L11.5,32" ${DETAIL}/>`,

  // Mainline / commuter rail: the tapered nose of an intercity set, longer than
  // anything else in the set.
  rail: `
    <path d="M0,-45 C5,-45 9.5,-41 10.5,-34 L10.5,40
             C10.5,43 8.5,44.5 0,44.5 C-8.5,44.5 -10.5,43 -10.5,40
             L-10.5,-34 C-9.5,-41 -5,-45 0,-45 Z"
          fill="white" ${STROKE}/>
    <path d="M-9,-30 L9,-30" ${DETAIL}/>
    <path d="M-10.5,6 L10.5,6" ${DETAIL}/>`,

  // Ferry: a hull. Pointed bow, square stern, superstructure amidships — the
  // only glyph in the set that is not a box on rails or rubber.
  ferry: `
    <path d="M0,-44 C6,-38 12,-26 12.5,-14 L12.5,34
             C12.5,37 11,38 0,38 C-11,38 -12.5,37 -12.5,34
             L-12.5,-14 C-12,-26 -6,-38 0,-44 Z"
          fill="white" ${STROKE}/>
    <path d="M-7.5,-6 L7.5,-6 L7.5,20 L-7.5,20 Z" ${DETAIL}/>`,

  // Trolleybus: a bus a little narrower, trailing the two trolley poles that
  // reach back to its wires. Body and poles are one outline, so no edge is
  // drawn across the body.
  trolleybus: `
    <path d="M0,-41 L15,-26 L15,25 C15,28.5 13,30 9,30 L7.5,30 L7.5,42 L4,42
             L4,30 L-4,30 L-4,42 L-7.5,42 L-7.5,30 L-9,30 C-13,30 -15,28.5 -15,25
             L-15,-26 Z"
          fill="white" ${STROKE}/>
    <path d="M-10,-21 L10,-21" ${DETAIL}/>`,

  // Cable car (street cable railway): a short single car, under half a tram,
  // with open platforms at both ends.
  cable_tram: `
    <path d="M0,-30 L11,-21 L11,26 C11,28 9,29 0,29 C-9,29 -11,28 -11,26
             L-11,-21 Z"
          fill="white" ${STROKE}/>
    <path d="M-11,-12 L11,-12" ${DETAIL}/>
    <path d="M-11,18 L11,18" ${DETAIL}/>`,

  // Monorail: the slimmest train in the set, a rounded bullet nose over its
  // beam.
  monorail: `
    <path d="M0,-45 C3,-45 8.5,-36 8.5,-22 L8.5,42 L-8.5,42 L-8.5,-22
             C-8.5,-36 -3,-45 0,-45 Z"
          fill="white" ${STROKE}/>
    <path d="M0,-18 L0,38" ${DETAIL}/>`,

  // Funicular: a squat car hauled by the rope at its upper end.
  funicular: `
    <path d="M-6,-30 L6,-30 L11,-24 L11,36 L-11,36 L-11,-24 Z
             M-1.75,-46 L1.75,-46 L1.75,-30 L-1.75,-30 Z"
          fill="white" ${STROKE}/>
    <path d="M-11,-8 L11,-8" ${DETAIL}/>
    <path d="M-11,14 L11,14" ${DETAIL}/>`,

  // Gondola (aerial lift): a cabin hung on the cable that runs through it; the
  // cabin's nose is its front.
  aerial_lift: `
    <path d="M0,-18 L12,-7 L12,14 C12,16 10,17 0,17 C-10,17 -12,16 -12,14
             L-12,-7 Z
             M-2.5,-40 L2.5,-40 L2.5,46 L-2.5,46 Z"
          fill="white" ${STROKE}/>`,

  // Unknown: a plain marker with a nose and nothing else, so an unclassified
  // vehicle never pretends to be a mode it is not.
  unknown: `
    <path d="M0,-38 L10,-24 L10,26 C10,30 7,32 0,32 C-7,32 -10,30 -10,26
             L-10,-24 Z"
          fill="white" ${STROKE}/>`,
});

/**
 * What a vehicle with NO known course wears: the same footprints, symmetric end
 * to end, so an unrotated billboard claims no direction.
 */
export const TRANSIT_NEUTRAL_BODIES = Object.freeze({
  bus: `
    <path d="M-17,-28 C-17,-32 -14,-34 0,-34 C14,-34 17,-32 17,-28
             L17,28 C17,32 14,34 0,34 C-14,34 -17,32 -17,28 Z"
          fill="white" ${STROKE}/>
    <path d="M-11,-20 L11,-20" ${DETAIL}/>
    <path d="M-11,20 L11,20" ${DETAIL}/>`,

  tram: `
    <path d="M-10,-38 C-10,-41 -8,-42.5 0,-42.5 C8,-42.5 10,-41 10,-38
             L10,38 C10,41 8,42.5 0,42.5 C-8,42.5 -10,41 -10,38 Z"
          fill="white" ${STROKE}/>
    <path d="M-10,-13 L10,-13" ${DETAIL}/>
    <path d="M-10,13 L10,13" ${DETAIL}/>`,

  subway: `
    <path d="M-11.5,-40 L11.5,-40 L11.5,40 L-11.5,40 Z"
          fill="white" ${STROKE}/>
    <path d="M-11.5,-32 L11.5,-32" ${DETAIL}/>
    <path d="M-11.5,0 L11.5,0" ${DETAIL}/>
    <path d="M-11.5,32 L11.5,32" ${DETAIL}/>`,

  rail: `
    <path d="M-10.5,-40 C-10.5,-43 -8.5,-44.5 0,-44.5 C8.5,-44.5 10.5,-43 10.5,-40
             L10.5,40 C10.5,43 8.5,44.5 0,44.5 C-8.5,44.5 -10.5,43 -10.5,40 Z"
          fill="white" ${STROKE}/>
    <path d="M-10.5,-6 L10.5,-6" ${DETAIL}/>
    <path d="M-10.5,6 L10.5,6" ${DETAIL}/>`,

  ferry: `
    <path d="M-12.5,-30 C-12.5,-36 -8,-38 0,-38 C8,-38 12.5,-36 12.5,-30
             L12.5,30 C12.5,36 8,38 0,38 C-8,38 -12.5,36 -12.5,30 Z"
          fill="white" ${STROKE}/>
    <path d="M-7.5,-13 L7.5,-13 L7.5,13 L-7.5,13 Z" ${DETAIL}/>`,

  trolleybus: `
    <path d="M-15,-26 C-15,-30 -13,-32 -9,-32 L-7.5,-32 L-7.5,-42 L-4,-42
             L-4,-32 L4,-32 L4,-42 L7.5,-42 L7.5,-32 L9,-32 C13,-32 15,-30 15,-26
             L15,26 C15,30 13,32 9,32 L7.5,32 L7.5,42 L4,42 L4,32 L-4,32 L-4,42
             L-7.5,42 L-7.5,32 L-9,32 C-13,32 -15,30 -15,26 Z"
          fill="white" ${STROKE}/>`,

  cable_tram: `
    <path d="M-11,-25 C-11,-27 -9,-28 0,-28 C9,-28 11,-27 11,-25
             L11,25 C11,27 9,28 0,28 C-9,28 -11,27 -11,25 Z"
          fill="white" ${STROKE}/>
    <path d="M-11,-17 L11,-17" ${DETAIL}/>
    <path d="M-11,17 L11,17" ${DETAIL}/>`,

  monorail: `
    <path d="M0,-44 C5,-44 8.5,-38 8.5,-28 L8.5,28 C8.5,38 5,44 0,44
             C-5,44 -8.5,38 -8.5,28 L-8.5,-28 C-8.5,-38 -5,-44 0,-44 Z"
          fill="white" ${STROKE}/>
    <path d="M0,-24 L0,24" ${DETAIL}/>`,

  funicular: `
    <path d="M-11,-30 L11,-30 L11,30 L-11,30 Z
             M-1.75,-46 L1.75,-46 L1.75,-30 L-1.75,-30 Z
             M-1.75,30 L1.75,30 L1.75,46 L-1.75,46 Z"
          fill="white" ${STROKE}/>
    <path d="M-11,-10 L11,-10" ${DETAIL}/>
    <path d="M-11,10 L11,10" ${DETAIL}/>`,

  aerial_lift: `
    <path d="M-12,-14 C-12,-16 -10,-17 0,-17 C10,-17 12,-16 12,-14
             L12,14 C12,16 10,17 0,17 C-10,17 -12,16 -12,14 Z
             M-2.5,-46 L2.5,-46 L2.5,46 L-2.5,46 Z"
          fill="white" ${STROKE}/>`,

  unknown: `
    <path d="M-10,-26 C-10,-30 -7,-32 0,-32 C7,-32 10,-30 10,-26
             L10,26 C10,30 7,32 0,32 C-7,32 -10,30 -10,26 Z"
          fill="white" ${STROKE}/>`,
});
