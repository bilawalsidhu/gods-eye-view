- A whole-project cleanup removes about 19,400 lines of dead code, duplicate
  helpers and tests that only restated constants, and fixes a few small bugs:
  Local ADS-B lookups retry after a temporary failure, adsb.lol categories
  C1-C5 map to their OpenSky codes, a level CCTV camera sends 0 degrees pitch,
  the Rail prompt shows its real activation altitude, the launch landing label
  follows the current language, the HUD sun elevation uses the real sun
  position, and an oversized key-setup request gets 413. Voice context no
  longer guesses a country from overlapping boxes: without reverse geocoding,
  or above 750 km, it describes the view by latitude and longitude. Google
  Places searches and the HUD summary give up after 10 s and read at most
  256 KiB, and the HUD summary refuses redirects. Panoramax asset links must
  be public HTTPS, and AIS reports only `live` as healthy. Vessel search
  matches upper-case UUIDs and needs a 1-10 digit MMSI, shipwreck links with
  embedded credentials are no longer links, Retry-After parsing is stricter
  for Panoramax and GNSS, and cyclone diagnostics count `items` instead of
  `entities`. Package subpaths drop helpers nothing imported, such as
  `pointInRing`, `kartaViewZoomFor`, `panoramaxZoomFor` and
  `getSnapshotDetail` (gekh, #1974).
