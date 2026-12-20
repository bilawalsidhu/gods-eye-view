- Add a keyless Surface Temperature layer from NASA GIBS: MODIS Terra monthly
  land-surface-temperature means (MOD11C3) played back a year at a time. All of
  a year's months load at once and crossfade continuously with the overlay's
  total opacity held constant. An on-map panel, which minimizes to a pill, names
  the month, holds play/pause, NASA's colour scale and year and month scales;
  a clicked point reads NASA's own colour map back to a temperature range,
  states the product's 0.05° source grid, and re-reads each month. GIBS tile
  URLs for this layer and Recent Imagery now come from one helper (Udaydsmls,
  #875).

- When photoreal 3D tiles hide the globe-only filmstrip, the layer row shows
  map-source guidance instead of a false ready state, while retaining the
  playback state for globe maps (Udaydsmls, KnottyDyes and kvnloo, #875).
