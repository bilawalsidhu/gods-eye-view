- Import ESRI Shapefiles. UTILITIES ▸ Import now reads a zipped Shapefile, a
  `.shp` picked or dropped with its `.dbf`, `.prj` and `.cpg`, or a lone
  `.shp`. Each shape takes its name from the `.dbf`, else its layer and number
  (`roads 3`), as unnamed GeoJSON, KML and GPX features now do; projected
  coordinates are refused with a message saying so rather than reprojected
  (Meet-1010, #2189).
