- Datacenters draw building footprints only for halls in view that are big
  enough on screen to show: 6 px where the hall lies under its marker (the
  median hall near 30 km up, straight down), and 1 px where, tilted, it shows
  beside its stem. A footprint rebuild waits for the one still building, so a
  long pan on a slow device still brings new halls in. Turned on far from the
  ground with no hall selected, the layer now adds about 24 MB less JS heap
  and starts no Cesium geometry workers (German Khokhlov, #2293).
