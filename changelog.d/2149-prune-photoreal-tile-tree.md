- Google 3D no longer grows the page's memory with every place visited.
  Cesium kept every tile of every nested tileset it had loaded for good, so
  a long session held hundreds of thousands of empty tiles (about 1 GB on a
  desktop). Nested tilesets with nothing drawn, loading or recently used
  under them are now unloaded between frames, a few milliseconds at a time,
  and load again when the view returns (Sameh Khamis, #2149).
