- Demand-load fleet view sheets and release stale `iconAtlas` /
  `IconSetPrimitive` GPU textures and buffers. Registering a view sheet with
  `draw.views()` now stores layout metadata only without fetching, decoding,
  or uploading a WebGL texture until an active visible icon row references it,
  and ref-counted view sheet entries abort in-flight loads and destroy their
  GPU texture as soon as the last referencing set is disabled, cleared,
  switched to flat icons, or destroyed (reloading cleanly on demand behind the
  fallback glyph). Replaced `iconAtlas` backing canvases are zeroed on resize
  and freed when no GPU icon primitive is active without losing static slot
  caching, while hidden, empty, and destroyed primitives immediately release
  stale atlas textures, VAOs, vertex/index buffers, and extras float textures
  and recover cleanly across layer toggles (Bilawal Sidhu, #2272).
