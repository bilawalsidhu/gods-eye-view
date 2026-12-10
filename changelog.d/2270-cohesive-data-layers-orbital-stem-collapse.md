- Cohesive Data Layers colour legend, orbital/continental marker tuning,
  altitude-gated flight subordination, and smooth stem-collapse-then-zoom across
  CCTV, ALPR, installations, datacenters and dams: adds single-accent swatch and
  feed-chip wiring (`cctv.atlas.accent`, `alpr.atlas.accent`,
  `installations.badgeAccent`), rimmed `ATLAS_ORB_RECIPES` sprites and 5 px
  dark-rimmed infrastructure globe dots, raises CCTV's orbital threshold to
  7,000 km and fixes stale CCTV view-icon persistence across disable/re-enable,
  subordinates ambient flights over 250–800 km camera altitude when any static
  layer is enabled (`staticLayerPresence.js`), and adds a shared 240 ms
  collapse / 160 ms handoff / 220 ms bloom selection transition with
  `cubicInOut` flights (`createAtlasSelectionCollapse`) (Bilawal Sidhu,
  @bilawalsidhu, #2270).
