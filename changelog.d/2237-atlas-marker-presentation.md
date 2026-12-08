- Atlas marker presentation for hosts (`layerPresentation`) on shared eye-height
  tiers: rimless glow dots above 25 km, heads on fine fading stems that grow
  as the view descends through the metro tier, and dark circular street badges
  with 1.7 px rims below 2.5 km, for CCTV glow mode (`cctv.atlas`), ALPR
  (`alpr.atlas`, with rose city dots, accent wedges and
  `ambientDetection: false`), installations (`installations.atlas`) and
  datacenters and dams (`atlasTiers`); finer `gossamer` infrastructure stems
  that keep the static line batch.
  Axis-rotated icons now lean by their projected vertical, perspective
  included, as the stub renderer and canvas overlays do, and always draw on
  the GPU icon set; the query port's `project` takes an optional `out`. Stemmed sprites turn
  about their ground point, are picked only where drawn, need WebGL 2 (WebGL 1
  keeps the classic markers), and write nothing on a steady pan. Glow-mode
  video is now cyan and stills coral-amber. Open Core's default markers are
  unchanged (bilawalsidhu, #2237).
