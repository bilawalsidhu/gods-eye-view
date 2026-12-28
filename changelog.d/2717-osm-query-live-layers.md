- Let voice and typed chat ask for mapped places in relation to live layers:
  "hospitals near active fires in Portugal", "airports with no fire within
  50 km", and the other way round, "fires within 5 km of a power plant".
  `near`, `farFrom` and `what` in `osm_query` take active fires and
  earthquakes, with conditions on them in `liveFilters`. The answer names both
  sources and the time of the live data. A layer that is off, loading or failed
  is said so and never reads as "none near" (Denis Groshev, @ZloyS, #2717).
