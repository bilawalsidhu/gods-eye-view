- Load the landing while a far globe jump or the opening flies there: Cesium's
  flight-destination pre-load for the photoreal tiles or, on a base map, the
  map and terrain tiles around the landing, requested at the lowest priority,
  so less is left to load when the camera arrives. The orbital look-ahead no
  longer asks the public OpenStreetMap tile server either (gekh, #2133).
