- Datacenters draw building footprints only for halls in view that are at
  least 6 px across on screen, so each hall switches by its own size: the
  median hall near 30 km up, large campuses from much higher. A footprint
  rebuild waits for the one still building, so a long pan on a slow device
  still brings new halls in. Turned on far from the ground with no hall
  selected, the layer now adds about 24 MB less JS heap and starts no Cesium
  geometry workers (German Khokhlov, #2293).
