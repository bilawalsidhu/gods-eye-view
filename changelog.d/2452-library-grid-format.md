- Data Library: a `grid` dataset format for fields of values on a regular
  lattice, JSON `[lon, lat, value]` records such as NOAA SWPC's OVATION
  aurora forecast. The grid drapes as one smooth image on the globe or the
  3D tiles, coloured along a manifest ramp from a threshold up, above Active
  Fires' heat and the air-quality field and under wind, clouds, radar and
  lightning. Longitudes on 0–359 wrap with no seam at the antimeridian, and a
  grid over its cell cap, or too sparse for its box, is refused rather than
  cut. Nothing downloads while the map source has nowhere to drape. The row
  counts the cells drawn, and `library:probe` fails a grid with nothing at or
  above its threshold (Kaj Obst, @Kajjan7610, #2452).
