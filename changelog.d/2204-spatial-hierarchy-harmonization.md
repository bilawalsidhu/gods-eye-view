- Harmonize data-layer spatial hierarchy, markers, and HUD callouts across
  Datacenters, Dams, Earthquakes, and CCTV. Add a shared log-distance stem
  attenuation curve (`spatialHierarchy.js`) that collapses flush at street and
  orbit zoom while lifting gently across regional and city plateaus, GPU-instanced
  circular badges with `imageLod` micro-dot transitions, translucent smoked-glass
  HUD callouts, a lazy z4 `#world-overlay-surface-canvas` keeping CCTV count
  pills and street-only ambient thumbnails strictly below detection brackets and
  live flights/vessels/satellites, and honest CCTV video/still/unknown micro-dot
  styling driven by real upstream `feedKind` metadata (Bilawal Sidhu, #2204).
