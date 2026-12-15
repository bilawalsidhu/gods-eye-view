- Datacenters build a hall's building footprint only while it is in view and
  at least half a pixel across on screen (the median hall from about 430 km
  straight down), so no footprint that would show is left out. A footprint
  rebuild waits for the one still building, so a long pan on a slow device
  still brings new halls in. Turned on far from the ground with no hall
  selected, the layer now adds about 25 MB less JS heap and starts no Cesium
  geometry workers (German Khokhlov, #2293).
