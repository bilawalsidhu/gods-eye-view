- Load the landing while a far globe jump or the opening flies there: Cesium's
  flight-destination pre-load runs for the photoreal tiles, and the base map
  and terrain tiles around the landing are requested at the lowest priority,
  so less is left to load when the camera arrives (gekh, #2133).
