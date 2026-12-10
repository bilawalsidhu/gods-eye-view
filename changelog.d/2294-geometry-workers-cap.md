- Phones, tablets and devices with 4 GB of memory or less build Cesium's
  primitive geometry (outlines, perimeters, ground fills) in two workers
  instead of one per core. With Datacenters, Fire Perimeters and Earthquakes
  on, an 8-core phone runs 6 workers instead of 11 and keeps about 18 MB
  less worker heap; desktops are unchanged (German Khokhlov, #2294).
