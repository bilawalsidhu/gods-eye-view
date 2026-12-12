- Atlas marker presentation for hosts (`layerPresentation`) on shared eye-height
  tiers: rimless glow dots above 25 km, heads on fine fading stems that grow
  as the view descends through the metro tier, and dark circular street badges
  with 1.7 px rims flat on their ground points below 2.5 km (and for the
  selected or active item at any height), for CCTV glow mode (`cctv.atlas`), ALPR
  (`alpr.atlas`, with rose city dots, accent wedges and
  `ambientDetection: false`), installations (`installations.atlas`) and
  datacenters and dams (`atlasTiers`); finer `gossamer` infrastructure stems
  that keep the static line batch.
  Axis-rotated icons now lean by their projected vertical, perspective
  included, as the stub renderer and canvas overlays do, and always draw on
  the GPU icon set; the query port's `project` takes an optional `out`. Only the
  rimless luminous glow head (shared across CCTV, ALPR, installations,
  datacenters and dams) stands on a stem and turns with it, so a badge's glyph
  is upright in every view; stems remain upright across oblique views
  (shortening only near nadir), selected infrastructure badges anchor flat on
  the ground site with their stem hidden, and ALPR badges draw a crisp
  license-plate glyph in their own accent.
  Tiers follow the view while it moves (the camera's `changed` event), not only
  when it settles, and so does the ALPR close-in overlay, so a camera's
  direction wedge draws on arrival and through an orbit. Street-tier badge
  handoffs ease smoothly (~200 ms scale and alpha ramp on both zoom-in and
  zoom-out) anchored on the ground point, with zero steady-frame allocations
  once settled. Mapped Installations now expose `selectById` for Context
  selection, preserve viewport marker clamping during subject anchor updates,
  offset unselected oblique labels cleanly above the stemmed orb, and highlight
  selected footprints with an amber fill and warm-white perimeter alongside the
  ground-anchored focus badge and target brackets. A selected CCTV camera shows
  one title, clear of its video plane and badge in every view. Stemmed sprites
  turn about their ground point, are picked only where drawn, need WebGL 2
  (WebGL 1 keeps the classic markers), and write nothing on a steady pan.
  Glow-mode CCTV renders luminous cyan-blue radial-glow orbs with white inner
  pips for video and unverified feeds (coral-amber for stills). Open Core's
  default markers are unchanged (bilawalsidhu, #2237).
