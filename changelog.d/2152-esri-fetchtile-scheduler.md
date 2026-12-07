- After a far globe jump, keyless Esri imagery at the landing loads sooner:
  tiles the camera flew past no longer queue in the browser ahead of the
  landing's. Tiles a layer fetches through `fetchTile` now wait for a free
  slot in Cesium's request scheduler like other map tiles, at most 18 at a
  time per server (gekh, #2152).
