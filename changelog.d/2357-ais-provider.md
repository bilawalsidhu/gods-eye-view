- Live Vessels read their feed from `AIS_PROVIDER`. With no AISStream key (it
  closed to new keys and stops on 31 Dec 2026) the default is Fintraffic
  Digitraffic: keyless, CC BY 4.0, Finland and the Baltic only, and the layer
  row says so. `AIS_PROVIDER=openwaters` reads an Open Waters token's box over
  the same socket adapter; a box over `OPENWATERS_MAX_AREA_SQ_DEG` or one Open
  Waters refuses reads `feed settings rejected` instead of reconnecting. An
  existing AISStream key keeps AISStream until it shuts down, then Digitraffic
  takes over. A new provider or box starts with an empty map instead of the last
  feed's vessels (daikaginza, #2357, for issue #2253).
