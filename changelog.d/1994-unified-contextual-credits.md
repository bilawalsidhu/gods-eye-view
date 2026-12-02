### Changed

- Unified Cesium and WorldFX map attribution into a single quiet bottom-left `#gev-credits` bar (`CreditsView.vue`) with predictable single-line width, hover/focus popover for clipped supplier lists, and a bottom-left split "Map & Data Sources" drawer separating active view sources ("On the map now") from the startup catalog ("All sources").
- Displayed Google Photorealistic 3D Tiles per-tile copyright attributions (`showCreditsOnScreen: true`) and Esri World Imagery's mandatory "Powered by Esri" credit inline while those basemaps are active.
