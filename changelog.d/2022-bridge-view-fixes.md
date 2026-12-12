- Bridge view fixes and a nautical chart under the bridge radar. Exiting a
  vessel's bridge returns to the ship's follow view at its usual range instead
  of leaving the camera inside the hull. The decorative window frame and its
  BRIDGE WINDOW label are gone. The radar draws a heading-up chart under its
  rings and echoes: water and land from OpenFreeMap, plus OpenSeaMap sea marks
  and the loaded submarine cables while those layers are on. A CHART button
  (on) turns it off; a NAMES button (off) names the nearest contacts that fit,
  and an echo shows its name on hover. The chart's sources are credited under
  the radar. Nothing is fetched until a bridge opens, and the tiles are freed
  when it closes (Denis Groshev, @ZloyS, #2022).
