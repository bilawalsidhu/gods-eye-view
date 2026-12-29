- Add cartographic base-plane draw-order slots (`CARTOGRAPHIC_BORDER_DRAW_ORDER`,
  `CARTOGRAPHIC_LABEL_DRAW_ORDER`) below `TRAIL_DRAW_ORDER`, batched static
  `clampTo: 'overlay'` polyline runs in Cesium `draw.js`, render-only
  `Pass.VOXELS` base sorting in `setBlend.js`, per-feature decimal precision in
  `landPolygons()`, and lazy Natural Earth pack loaders on
  `createApplicationScene` (bilawal, #2202).
