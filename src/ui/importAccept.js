/**
 * What Import's pickers offer: the geodata formats (`GEO_FILE_ACCEPT` in
 * src/data/geoFileImport.js, which the views do not load), and pictures while
 * an application takes them.
 */
export const importAccept = (pictures) =>
  `.geojson,.json,.kml,.kmz,.gpx,.zip,.shp,.shx,.dbf,.prj,.cpg${
    pictures ? ',.png,.jpg,.jpeg,.webp' : ''
  }`;
