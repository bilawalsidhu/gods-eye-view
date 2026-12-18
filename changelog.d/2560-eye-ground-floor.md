- Dragging the camera well clear of the ground over 3D tiles no longer reads
  the tiles under it. That read copied tile geometry back from the GPU and
  waited for it, on many frames of a drag. Above 10 km, or more than about
  1 km over the cached terrain, no ground can be over the camera, so it is
  not underground whatever a read finds. Closer to the ground the tiles are
  read as before. What is drawn and how the camera moves are the same as
  before (samehkhamis, #2560).
