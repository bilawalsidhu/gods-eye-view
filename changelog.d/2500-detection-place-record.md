- Place a detection row's record number by number rather than through a typed
  array's `set`, which cost more than the copies at a region view's thousands
  of rows a paint; a region bench (`scripts/bench-detection-region.mjs`) puts
  it at 0.41 to 0.61 ms a frame before and 0.08 to 0.15 ms after (samehkhamis,
  #2500).
