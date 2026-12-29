- Add a 3-state single-click north-lock compass (`#north-up-view`) backed by
  the `northLock` renderer capability (`controls.northLocked`). Explore mode
  starts unlocked by default and persists the user's lock preference; clicking
  when rotated eases smoothly to North (`350ms`) while staying unlocked,
  clicking when already north-up locks North, and clicking when locked unlocks.
  Adds `Shift+N` to toggle north-lock (keeping `N`, voice, and omnibar
  "North up" strictly one-shot), a subtle `600ms` compass pulse when rotation
  is blocked while locked, and automatic yields during Follow, Cockpit/Orbital
  View, Scene playback, polar crossings, and share links carrying an explicit
  non-zero heading (bilawalsidhu, #2205).
- Make Reset to Full Globe View (`#reset-globe-view`) consistently camera-only
  across AIS vessels, civil/military aircraft, satellites, and rocket launches:
  exits Cockpit/Follow/orbit and returns to full globe view while preserving the
  selected entity, its Context card, and its selection-owned visuals (trails,
  orbit path, radius ring, sensor cone) until explicitly cleared, while
  continuing to dispatch `gev:globe-reset` on completed full reset
  (bilawalsidhu, #2205).
