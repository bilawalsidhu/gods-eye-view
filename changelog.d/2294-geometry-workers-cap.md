- Phones, tablets and devices with 4 GB of memory or less build Cesium's
  primitive geometry (outlines, perimeters, ground fills) in at most two
  workers instead of one per core but one. In an 8-core phone emulation
  with Datacenters, Fire Perimeters and Earthquakes on, 5–6 workers run
  instead of 11 and their heap grows by about 9 MB instead of 27 MB; other
  devices keep Cesium's count (German Khokhlov, #2294).
