### Performance

- A detectable object may carry `positionXYZ`, a `Float64Array` of its
  position that its layer keeps equal to `position`; the label pass reads it
  in place of `position` when present. That line reads the points of every
  layer, where a position stored as a class has its numbers boxed; a typed
  array's are not (Sameh Khamis).
