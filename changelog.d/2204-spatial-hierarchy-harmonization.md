- Harmonize data-layer spatial hierarchy, markers, and HUD callouts across
  Datacenters, Dams, Mapped Military Installations, Earthquakes, and CCTV. Add a
  shared log-distance stem attenuation curve (`spatialHierarchy.js`) that stays
  strictly world-vertical (with Y-only vertical badge stagger on collision),
  globe-dot breadth decoupling above 1,500 km for Datacenters and Dams, unified
  dark-glass circular tactical badges with `imageLod` transitions across
  facilities and military installations (plus regional-only installation label
  gating), pure WebGL luminous CCTV glow dots with 4-band altitude thinning,
  hover cluster summaries, and Data Layers `VIDEO`/`STILL`/`UNKNOWN` filter
  pills, plus translucent smoked-glass callouts and z4 ambient-label dimming
  under live aircraft contacts (Bilawal Sidhu, #2204).
