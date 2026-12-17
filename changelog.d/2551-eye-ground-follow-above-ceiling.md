- With the camera above 100 km over 3D tiles, Cesium no longer reads the
  ground under the camera again each time a new tile loads under it. Each
  such read copied tile geometry back from the GPU and waited for it, and
  nothing above that height used the answer. The first frame below 100 km
  reads the ground afresh, as before. What is drawn is the same as before
  (samehkhamis, #2551).
