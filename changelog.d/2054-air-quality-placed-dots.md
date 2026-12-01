- Turning Air quality on no longer holds the page for seconds with 3D tiles
  on. The layer reads the ground under the station dots in view one at a time,
  keeps each height, and stands the dots and their labels on it, instead of
  each clamped dot reading the ground from the GPU as it is added and again as
  tiles stream in (samehkhamis, #2054).
