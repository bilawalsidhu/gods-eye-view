- A selected Mapped Installation keeps its highlighted footprint fill and
  outline when the view zooms out past the 16-tile cap, where the layer loads
  bundled name points without footprints. The layer keeps the selected site's
  geometry, reads a footprint a closer view clipped (or a site selected from a
  wide view) once from the tile window around it, and drops it at once on
  deselect, on another selection or when the layer is turned off
  (Bilawal Sidhu, @bilawalsidhu, #2242).
