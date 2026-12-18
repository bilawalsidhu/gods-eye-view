- Dragging the camera well clear of the ground over 3D tiles no longer reads
  the tiles under it. That read copied tile geometry back from the GPU and
  waited for it, on many frames of a drag. Above 10 km, or more than about
  1.6 km over the terrain cached under the camera, no ground can be over the
  camera, so it is not underground whatever a read finds. Closer to the
  ground, with the globe shown, or before the terrain there is cached, the
  tiles are read as before. What is drawn and how the camera moves are the
  same as before. News report markers, OSM Places results, tropical cyclone
  storm and forecast points and mapped installation dots stand on the
  ground floor the app already keeps for their place while the camera is
  more than about 2 km from them, drawn over everything, instead of
  clamping to the drawn scene, which read the tiles under each one every
  time a tile loaded there. Closer in they clamp to the drawn surface as
  before, so they sit exactly on it; the switch glides each from one height
  to the other over 0.4 s, never hiding it, and their names and cards move
  with them. A point whose floor is not read yet waits off the map,
  never at sea level. A Street Level photo dot waiting for its floor is
  hidden, and a map click does not find it (samehkhamis, #2560).
