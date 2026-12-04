- Keyless Esri map tiles, and other tiles a layer fetches through
  `fetchTile`, now wait for a free slot in Cesium's request scheduler like
  other map tiles (at most 18 at a time per server), so during a far globe
  jump the tiles the camera flew past no longer queue in the browser ahead of
  the landing's (gekh, #2152).
