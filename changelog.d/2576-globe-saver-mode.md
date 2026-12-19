- Saver mode: the globe can start on keyless imagery without requesting
  Google Photorealistic 3D Tiles, so a visit that never picks Google 3D makes
  no Google 3D root tileset request. Visual ▸ Map source ▸ Start without
  Google 3D keeps it for the next start, and `?globe=lite` in the address
  turns it on without storing it (`?globe=3d` off). The Google 3D chip still
  loads 3D when chosen; a shared view link opened at the start stays on the
  keyless globe (Kaj Obst, @Kajjan7610, #0000).
