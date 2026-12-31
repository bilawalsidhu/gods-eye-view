- The News list can keep to an area: an application sets `filters.area`
  (`{name, geometry}`, a GeoJSON Polygon or MultiPolygon) and the list shows
  only the reports pinned inside it (a roundup counts when any of its places
  is inside; a report placed only at a country does not), its head reads the
  area's name, markers outside dim, and "Show news from everywhere" clears
  it. Turning News off, picking another hotspot or clicking a country badge
  drops it (Denis Groshev, @ZloyS, #2504).
- A host can open a list in Context with `showContextList(id)`
  (Denis Groshev, @ZloyS, #2504).
- The News panel takes Context's look: Sources is a switch (Conflicts |
  Local), Hotspot a dropdown, and the list a plain Latest label over the
  category bar, four named before Other. Each report is a plain row (severity
  dot, headline, severity · category · place, age); opened, it shows the
  picture, sources, sides, chips and time as before. The services the reports
  came through are credited once under the list (Denis Groshev, @ZloyS,
  #2504).
