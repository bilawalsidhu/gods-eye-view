- Keep static and ambient world-overlay labels (Data Centers, Dams,
  Earthquakes, Military Installations, Submarine Cables, FIRMS/Wildfires,
  Perimeters, Air Quality, Ghost Maps, Shipwrecks, Drone Airspace, Directions,
  News, OSM Places, Wildlife Sightings, Bikeshare, Radio, Transit, and CCTV
  cards) at pure subpixel precision during camera pan and drag instead of
  integer-snapping their placement rects and leader offsets, eliminating pan
  wobble with zero stop-frame jump (Bilawal Sidhu, @bilawalsidhu, #2235).
