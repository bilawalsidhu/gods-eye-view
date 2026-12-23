- Import ESRI Shapefiles. UTILITIES ▸ Import now reads a zipped Shapefile, a
  `.shp` picked or dropped with its `.dbf`, `.prj` and `.cpg`, or a lone
  `.shp`. Each shape takes its name from the `.dbf`, else its layer and number
  (`roads 3`), as unnamed GeoJSON, KML and GPX features now do. Projected
  coordinates are converted to longitude and latitude from the `.prj`, and
  the Import line and the file's group in Areas name the system they came
  from; projected coordinates without a `.prj` are refused (Meet-1010, #2189).
