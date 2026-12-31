- Cut WebGL and mobile memory overhead across startup, 3D Tiles, and layer
  restoration: disable redundant default canvas `antialias` (Cesium already
  renders through its own MSAA framebuffer), set `scene3DOnly: true` on the 3D
  globe viewer and conformance renderer, lower constrained-device Google 3D
  Tiles cache budgets to 160 MiB + 32 MiB overflow while disabling mobile
  `preloadFlightDestinations`, and serialize layer enables (concurrency 1) in
  `LayerStateCoordinator` on constrained devices (bilawalsidhu, #2265).
