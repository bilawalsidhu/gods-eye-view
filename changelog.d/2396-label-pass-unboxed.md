- The detection label pass hands its per-contact numbers to helpers through
  kept typed arrays instead of arguments, and its scratch points, rects,
  sector and opacity counts are classes. Numbers passed to or returned from a
  call the optimizer does not inline were boxed into a new heap number for
  every contact, label and bracket of every frame. New slot forms:
  `keyholeLabelAlphaAt`, `detectionBracketAlphaAt` (the aircraft floor worked
  out again only when the outside opacity changes), `worldCellKeyOf` and
  `DetectionBracketGroups.sampleAt`; the bracket groups' glyphs are a class
  and their `append` receives the glyph. For 1,500 moving contacts in a Node
  rig the pass went from about 265 KB to 64 KB allocated per frame; every
  frame of six seeded scenes draws the same as before (Sameh Khamis).
