- Fire Perimeters no longer blink out between timeline steps, and a step
  redraws only the newest fills and the edges of the fires that changed.
  Each fire draws as one bright orange area with a light amber edge over a
  dark halo, with no lines between its growth bands. From 80 km out each
  fire has a flame marker sized by its acres, drawn under aircraft. From 80
  to 1,200 km it also has a "name · acres" label; at most 64 labels show at
  once, the largest fires in view. The legend is one row, Burned area.
  Ground draw sets now stack by `drawOrder` too; trails and rail routes
  still draw over other ground sets. Renderers can advertise `setDrawn`.
  Their shape and line sets (`DrawnSet`) notify `on('drawn')` listeners
  once the latest write is drawn. The `draw.sets.drawn` check covers it.
  **Breaking:**
  `gods-eye-view/layers/perimeters` no longer exports
  `PERIMETER_AGE_BANDS`; use `PERIMETER_LEGEND` (German, @gekh, #1969).
