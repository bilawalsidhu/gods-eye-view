- Bridge view fixes. Exiting a vessel's bridge returns to the ship's follow
  view at its usual range instead of leaving the camera inside the hull. The
  decorative window frame and its BRIDGE WINDOW label are gone. Live Signals
  lists the radar's nearest ships (name, type, distance), read-only, so a row
  never changes the selected vessel. The radar adds a 1 NM range, and a
  right-click on its range steps back. The Local page adds the reading of each
  field layer that is on (wind, air quality) at the ship. In every cockpit the
  top-left HUD block, Data Layers and the bottom-left coordinates keep their
  normal-view size and place, so the left column no longer shifts or overlaps.
  The radar draws a heading-up nautical chart under its rings and echoes:
  water and land from OpenFreeMap, plus OpenSeaMap sea marks and the loaded
  submarine cables while those layers are on. A CHART button (on) turns it
  off; a NAMES button (off) names the nearest contacts that fit, and an echo
  shows its name on hover. The chart's sources are credited under the radar
  (Denis Groshev, @ZloyS, #0).
