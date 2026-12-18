---
type: perf
---

A long flight over 3D Photorealistic Tiles no longer grows memory without end. Tile content Cesium still caches (up to 1.5 GB on desktop) kept the nested tilesets holding it, and every tile header in them, in the tree. So a flight round the world kept hundreds of thousands of tiles and over a gigabyte of heap, and frame rate fell as garbage collection worked through it. Once the tree holds more than 50,000 tiles, cached content nothing has reached for a minute is unloaded as Cesium unloads it over budget, and its nested tileset is pruned. A session in one area never reaches the limit and works as before.
