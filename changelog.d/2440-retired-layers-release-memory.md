- Releasing Street Traffic's memory now also empties the shared cache of
  decoded road tiles (8 MB of JS heap over New York). That happens when Smart
  Layers retires the layer on a phone, and after the layer has been off for 2
  minutes on any device. Installations, outlines, the card map and the cockpit
  chart's water keep the slices they already read and fetch a tile again only
  if they need it. A retired Rain radar, Lightning density, Cyclone advisories
  or Satellite clouds layer no longer counts toward the session budget
  (German Khokhlov, #2440).
