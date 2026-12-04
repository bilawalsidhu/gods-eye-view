- Load the landing while a far globe jump or the opening flies there: Cesium's
  flight-destination pre-load for the photoreal tiles or, on a base map, the
  map and terrain tiles around the landing, requested at the lowest priority,
  so less is left to load when the camera arrives. Map tiles a layer fetches
  through `fetchTile` (keyless Esri among them) now wait for a free slot like
  other map tiles (at most 18 at a time per server), so tiles the jump flew
  past no longer queue ahead of the landing. The orbital look-ahead no longer
  asks the public OpenStreetMap tile server either (gekh, #2133).
