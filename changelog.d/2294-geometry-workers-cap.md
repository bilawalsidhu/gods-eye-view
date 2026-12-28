- Touch-only phones and tablets, and devices reporting 4 GB of memory or
  less, build Cesium's primitive geometry (outlines, perimeters, ground
  fills) in at most two workers instead of one fewer than the CPU cores. In
  an 8-core phone emulation with Datacenters, Fire Perimeters and Earthquakes
  on, the tab runs 5–6 workers in all instead of 11 (2 of them for geometry
  instead of 7), and their heap grows by about 9 MB instead of 27 MB; other
  devices keep Cesium's count (German Khokhlov, #2294).
