- Add two read-only MCP tools over existing layers: `get_air_quality` lists
  the air-quality stations in an area with the US AQI the Air quality layer
  computes from OpenAQ (the app server needs an OpenAQ key), and
  `get_gnss_integrity` reports navigation-integrity cells from one adsb.lol
  aircraft snapshot around a point. An anomalous cell shows low aircraft-reported
  accuracy or readsb-inferred GPS loss, not confirmed interference. Neither is
  offered on voice yet (dvilrgamerz, #1550).
