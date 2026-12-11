- Datacenters draw building footprints only for halls in view, from 30 km
  down (once drawn, they keep updating up to 34.5 km), and markers only
  from farther out. Turned on far from the ground with no hall selected,
  the layer now adds about 24 MB less JS heap and starts no Cesium
  geometry workers (German Khokhlov, #2293).
